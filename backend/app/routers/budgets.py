"""CRUD multi-tenant de orçamentos, normalização SQL, analytics, revisões e sync (Sprint B2)."""
from __future__ import annotations

import json
from decimal import Decimal, InvalidOperation
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..config import Settings
from ..deps import AuthContext, get_current_context, get_db, get_settings, require_active_subscription
from ..models import BudgetItem, BudgetRevision, BudgetStage, CloudBudget, utcnow
from ..plans import enforce_budget_quota
from ..security import require_role_permission
from ..webhooks_service import dispatch_outbound_webhook

router = APIRouter(prefix="/api/v1/budgets", tags=["budgets"])


class BudgetCreateInput(BaseModel):
    id: str | None = Field(default=None, max_length=120)
    name: str = Field(..., min_length=1, max_length=255)
    uf: str = Field(default="CE", max_length=10)
    default_source_key: str = Field(default="sinapi", max_length=64)
    default_regime: str = Field(default="SEM_DESONERACAO", max_length=32)
    payload: dict[str, Any] = Field(default_factory=dict)


class BudgetUpdateInput(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    uf: str = Field(default="CE", max_length=10)
    default_source_key: str = Field(default="sinapi", max_length=64)
    default_regime: str = Field(default="SEM_DESONERACAO", max_length=32)
    version: int = Field(..., ge=1)
    payload: dict[str, Any] = Field(default_factory=dict)


class SyncBudgetItem(BaseModel):
    id: str = Field(..., min_length=1, max_length=120)
    name: str = Field(..., min_length=1, max_length=255)
    uf: str = Field(default="CE", max_length=10)
    default_source_key: str = Field(default="sinapi", max_length=64)
    default_regime: str = Field(default="SEM_DESONERACAO", max_length=32)
    version: int = Field(default=0, ge=0)
    payload: dict[str, Any] = Field(default_factory=dict)


class SyncRequest(BaseModel):
    budgets: list[SyncBudgetItem] = Field(default_factory=list)


class BudgetRevisionCreateInput(BaseModel):
    revision_code: str | None = Field(default=None, max_length=32)
    label: str = Field(default="", max_length=255)
    notes: str = Field(default="", max_length=4000)


def _to_decimal(value: Any, default: str = "0") -> Decimal:
    if value is None or value == "":
        return Decimal(default)
    if isinstance(value, Decimal):
        return value
    try:
        s = str(value).strip().replace(",", ".")
        return Decimal(s)
    except (InvalidOperation, ValueError):
        return Decimal(default)


def _extract_bdi_rates(payload: dict[str, Any]) -> tuple[Decimal, Decimal]:
    """Extrai BDI padrão e diferenciado suportando contrato frontend (bdiPadrao/bdiDiferenciado) e legado."""
    bdi_padrao = Decimal("0")
    for key in ("bdiPadrao", "bdi_padrao", "bdi_percent", "bdiPercent", "bdiRate", "bdi_rate"):
        if key in payload and payload[key] is not None:
            bdi_padrao = _to_decimal(payload[key])
            break
    else:
        bdi_obj = payload.get("bdi")
        if isinstance(bdi_obj, dict):
            for key in ("total", "percent", "rate", "bdiPercent"):
                if key in bdi_obj and bdi_obj[key] is not None:
                    bdi_padrao = _to_decimal(bdi_obj[key])
                    break
        elif isinstance(bdi_obj, (int, float, str)):
            bdi_padrao = _to_decimal(bdi_obj)

    if bdi_padrao < 0:
        bdi_padrao = Decimal("0")

    bdi_diff: Decimal | None = None
    for key in ("bdiDiferenciado", "bdi_diferenciado", "bdiDiff", "bdi_diff"):
        if key in payload and payload[key] is not None:
            bdi_diff = _to_decimal(payload[key])
            break
    if bdi_diff is None:
        bdi_diff = bdi_padrao
    elif bdi_diff < 0:
        bdi_diff = Decimal("0")

    return bdi_padrao, bdi_diff


def _extract_bdi_multiplier(payload: dict[str, Any]) -> Decimal:
    bdi_padrao, _ = _extract_bdi_rates(payload)
    return Decimal("1") + (bdi_padrao / Decimal("100"))


def _resolve_item_unit_price(raw: dict[str, Any]) -> Decimal:
    """Resolve preço unitário respeitando manualUnitPrice ?? unit_price ?? baseUnitPrice."""
    for key in ("manualUnitPrice", "manual_unit_price"):
        if key in raw and raw[key] is not None and raw[key] != "":
            return _to_decimal(raw[key])
    for key in ("unit_price", "unitPrice", "unitCost", "baseUnitPrice", "base_unit_price"):
        if key in raw and raw[key] is not None and raw[key] != "":
            return _to_decimal(raw[key])
    return Decimal("0")


def sync_budget_normalized_tables(db: Session, budget: CloudBudget) -> tuple[Decimal, Decimal]:
    """Sincroniza budget_stages e budget_items a partir de budget.payload_json."""
    db.execute(
        delete(BudgetStage).where(
            BudgetStage.organization_id == budget.organization_id,
            BudgetStage.budget_id == budget.id,
        )
    )
    db.execute(
        delete(BudgetItem).where(
            BudgetItem.organization_id == budget.organization_id,
            BudgetItem.budget_id == budget.id,
        )
    )

    try:
        payload = json.loads(budget.payload_json) if budget.payload_json else {}
    except Exception:
        payload = {}
    if not isinstance(payload, dict):
        return Decimal("0"), Decimal("0")

    bdi_padrao_pct, bdi_diff_pct = _extract_bdi_rates(payload)
    bdi_padrao_mult = Decimal("1") + (bdi_padrao_pct / Decimal("100"))
    bdi_diff_mult = Decimal("1") + (bdi_diff_pct / Decimal("100"))
    raw_stages = payload.get("stages")
    raw_items = payload.get("items")

    stage_totals: dict[str, Decimal] = {}
    stage_bdi_totals: dict[str, Decimal] = {}
    stage_meta: list[dict[str, Any]] = []
    stage_code_by_id: dict[str, str] = {}
    extracted_items: list[dict[str, Any]] = []

    def _collect_item(raw: dict[str, Any], fallback_stage_code: str) -> None:
        if not isinstance(raw, dict):
            return
        st_code = str(
            raw.get("stage_code")
            or raw.get("stageCode")
            or stage_code_by_id.get(str(raw.get("stageId") or raw.get("stage_id") or ""), "")
            or fallback_stage_code
            or "01"
        )[:64]
        item_code = str(raw.get("item_code") or raw.get("code") or raw.get("compositionCode") or "")[:64]
        source_key = str(
            raw.get("source_key")
            or raw.get("sourceKey")
            or raw.get("source")
            or raw.get("origin")
            or budget.default_source_key
            or ""
        )[:64]
        reference_key = str(raw.get("reference_key") or raw.get("referenceKey") or raw.get("reference") or "")[:128]
        description = str(raw.get("description") or raw.get("name") or "")
        unit = str(raw.get("unit") or raw.get("unidade") or "")[:32]
        qty = _to_decimal(raw.get("quantity") if "quantity" in raw else raw.get("qty"))
        unit_price = _resolve_item_unit_price(raw)

        if "total_price" in raw and raw["total_price"] is not None:
            total_price = _to_decimal(raw["total_price"])
        elif "totalPrice" in raw and raw["totalPrice"] is not None:
            total_price = _to_decimal(raw["totalPrice"])
        elif "total" in raw and raw["total"] is not None:
            total_price = _to_decimal(raw["total"])
        else:
            total_price = (qty * unit_price).quantize(Decimal("0.0001"))

        use_diff_bdi = bool(raw.get("useDifferentiatedBdi") or raw.get("use_differentiated_bdi"))
        bdi_type = str(raw.get("bdiType") or raw.get("bdi_type") or ("DIFERENCIADO" if use_diff_bdi else "PADRAO")).upper()
        if bdi_type == "ISENTO":
            item_bdi_mult = Decimal("1")
        elif bdi_type == "DIFERENCIADO":
            item_bdi_mult = bdi_diff_mult
        else:
            item_bdi_mult = bdi_padrao_mult
        item_total_with_bdi = (total_price * item_bdi_mult).quantize(Decimal("0.0001"))

        raw_status = raw.get("price_status") or raw.get("priceStatus")
        if raw_status:
            price_status = str(raw_status).upper()[:32]
        else:
            price_status = "AVAILABLE" if unit_price > 0 else "SEM_CUSTO"

        stage_totals[st_code] = stage_totals.get(st_code, Decimal("0")) + total_price
        stage_bdi_totals[st_code] = stage_bdi_totals.get(st_code, Decimal("0")) + item_total_with_bdi
        extracted_items.append(
            {
                "stage_code": st_code,
                "item_code": item_code,
                "source_key": source_key,
                "reference_key": reference_key,
                "description": description,
                "unit": unit,
                "quantity": qty,
                "unit_price": unit_price,
                "total_price": total_price,
                "price_status": price_status,
            }
        )

    if isinstance(raw_stages, list):
        for idx, st in enumerate(raw_stages):
            if not isinstance(st, dict):
                continue
            st_code = str(st.get("stage_code") or st.get("code") or f"{idx + 1:02d}")[:64]
            if st.get("id") is not None:
                stage_code_by_id[str(st["id"])] = st_code
            st_name = str(st.get("name") or st.get("title") or f"Etapa {st_code}")[:255]
            explicit_direct = (
                _to_decimal(st["total_direct"])
                if "total_direct" in st and st["total_direct"] is not None
                else (_to_decimal(st["totalDirect"]) if "totalDirect" in st and st["totalDirect"] is not None else None)
            )
            explicit_bdi = (
                _to_decimal(st["total_with_bdi"])
                if "total_with_bdi" in st and st["total_with_bdi"] is not None
                else (
                    _to_decimal(st["totalWithBdi"])
                    if "totalWithBdi" in st and st["totalWithBdi"] is not None
                    else None
                )
            )
            stage_meta.append(
                {
                    "stage_code": st_code,
                    "name": st_name,
                    "sort_order": int(st.get("sort_order") if st.get("sort_order") is not None else idx),
                    "explicit_direct": explicit_direct,
                    "explicit_bdi": explicit_bdi,
                }
            )
            nested_items = st.get("items")
            if isinstance(nested_items, list):
                for it in nested_items:
                    _collect_item(it, st_code)

    if isinstance(raw_items, list):
        for it in raw_items:
            _collect_item(it, "01")

    known_codes = {m["stage_code"] for m in stage_meta}
    for st_code in sorted(stage_totals.keys()):
        if st_code not in known_codes:
            stage_meta.append(
                {
                    "stage_code": st_code,
                    "name": f"Etapa {st_code}",
                    "sort_order": len(stage_meta),
                    "explicit_direct": None,
                    "explicit_bdi": None,
                }
            )

    grand_direct = Decimal("0")
    grand_bdi = Decimal("0")

    for meta in stage_meta:
        st_code = meta["stage_code"]
        computed_direct = stage_totals.get(st_code, Decimal("0"))
        computed_bdi = stage_bdi_totals.get(st_code, computed_direct * bdi_padrao_mult)
        total_direct = (
            meta["explicit_direct"] if meta["explicit_direct"] is not None else computed_direct
        ).quantize(Decimal("0.0001"))
        if meta["explicit_bdi"] is not None:
            total_with_bdi = meta["explicit_bdi"].quantize(Decimal("0.0001"))
        elif meta["explicit_direct"] is not None:
            total_with_bdi = (total_direct * bdi_padrao_mult).quantize(Decimal("0.0001"))
        else:
            total_with_bdi = computed_bdi.quantize(Decimal("0.0001"))
        grand_direct += total_direct
        grand_bdi += total_with_bdi
        db.add(
            BudgetStage(
                organization_id=budget.organization_id,
                budget_id=budget.id,
                stage_code=st_code,
                name=meta["name"],
                total_direct=total_direct,
                total_with_bdi=total_with_bdi,
                sort_order=meta["sort_order"],
            )
        )

    for it in extracted_items:
        db.add(
            BudgetItem(
                organization_id=budget.organization_id,
                budget_id=budget.id,
                stage_code=it["stage_code"],
                item_code=it["item_code"],
                source_key=it["source_key"],
                reference_key=it["reference_key"],
                description=it["description"],
                unit=it["unit"],
                quantity=it["quantity"],
                unit_price=it["unit_price"],
                total_price=it["total_price"],
                price_status=it["price_status"],
            )
        )

    return grand_direct.quantize(Decimal("0.0001")), grand_bdi.quantize(Decimal("0.0001"))


def _serialize_budget(row: CloudBudget, include_payload: bool = True) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": row.id,
        "organization_id": row.organization_id,
        "name": row.name,
        "uf": row.uf,
        "default_source_key": row.default_source_key,
        "default_regime": row.default_regime,
        "version": row.version,
        "updated_by_user_id": row.updated_by_user_id,
        "created_at": row.created_at.isoformat(),
        "updated_at": row.updated_at.isoformat(),
    }
    if include_payload:
        out["payload"] = json.loads(row.payload_json)
    return out


def _serialize_revision(rev: BudgetRevision, include_payload: bool = False) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": rev.id,
        "organization_id": rev.organization_id,
        "budget_id": rev.budget_id,
        "revision_code": rev.revision_code,
        "version": rev.version,
        "label": rev.label,
        "notes": rev.notes,
        "total_direct": float(rev.total_direct),
        "total_with_bdi": float(rev.total_with_bdi),
        "created_by": rev.created_by,
        "created_at": rev.created_at.isoformat(),
    }
    if include_payload:
        out["payload"] = json.loads(rev.payload_json)
    return out


@router.get("")
def list_budgets(
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    search: str = Query(""),
    include_payload: bool = Query(False),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:read")
    filters = [
        CloudBudget.organization_id == ctx.organization.id,
        CloudBudget.deleted_at.is_(None),
    ]
    q = search.strip()
    if q:
        like_pat = f"%{q}%"
        filters.append(or_(CloudBudget.name.ilike(like_pat), CloudBudget.id.ilike(like_pat)))

    total = db.execute(select(func.count(CloudBudget.id)).where(*filters)).scalar_one()
    rows = (
        db.execute(
            select(CloudBudget)
            .where(*filters)
            .order_by(CloudBudget.updated_at.desc())
            .limit(limit)
            .offset(offset)
        )
        .scalars()
        .all()
    )
    return {
        "items": [_serialize_budget(r, include_payload=include_payload) for r in rows],
        "total": int(total),
        "limit": limit,
        "offset": offset,
    }


@router.get("/analytics/summary")
def budgets_analytics_summary(
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    """Resumo analítico do portfólio de obras da organização via tabelas normalizadas."""
    require_role_permission(ctx.membership.role, "budget:read")

    active_ids_subq = (
        select(CloudBudget.id)
        .where(
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
        .subquery()
    )

    budgets_count = db.execute(select(func.count()).select_from(active_ids_subq)).scalar_one()

    totals_row = db.execute(
        select(
            func.coalesce(func.sum(BudgetStage.total_direct), 0),
            func.coalesce(func.sum(BudgetStage.total_with_bdi), 0),
        ).where(
            BudgetStage.organization_id == ctx.organization.id,
            BudgetStage.budget_id.in_(select(active_ids_subq.c.id)),
        )
    ).one()

    top_stage_rows = db.execute(
        select(
            BudgetStage.stage_code,
            BudgetStage.name,
            func.coalesce(func.sum(BudgetStage.total_direct), 0).label("total_direct"),
            func.coalesce(func.sum(BudgetStage.total_with_bdi), 0).label("total_with_bdi"),
            func.count(BudgetStage.id).label("budgets_occurrences"),
        )
        .where(
            BudgetStage.organization_id == ctx.organization.id,
            BudgetStage.budget_id.in_(select(active_ids_subq.c.id)),
        )
        .group_by(BudgetStage.stage_code, BudgetStage.name)
        .order_by(func.sum(BudgetStage.total_with_bdi).desc())
        .limit(10)
    ).all()

    source_rows = db.execute(
        select(
            BudgetItem.source_key,
            func.count(BudgetItem.id).label("items_count"),
            func.coalesce(func.sum(BudgetItem.total_price), 0).label("total_price"),
        )
        .where(
            BudgetItem.organization_id == ctx.organization.id,
            BudgetItem.budget_id.in_(select(active_ids_subq.c.id)),
        )
        .group_by(BudgetItem.source_key)
        .order_by(func.count(BudgetItem.id).desc())
    ).all()

    missing_price_count = db.execute(
        select(func.count(BudgetItem.id)).where(
            BudgetItem.organization_id == ctx.organization.id,
            BudgetItem.budget_id.in_(select(active_ids_subq.c.id)),
            or_(BudgetItem.price_status != "AVAILABLE", BudgetItem.unit_price <= 0),
        )
    ).scalar_one()

    return {
        "organization_id": ctx.organization.id,
        "budgets_count": int(budgets_count),
        "total_direct": float(totals_row[0] or 0),
        "total_with_bdi": float(totals_row[1] or 0),
        "top_stages": [
            {
                "stage_code": r.stage_code,
                "name": r.name,
                "total_direct": float(r.total_direct or 0),
                "total_with_bdi": float(r.total_with_bdi or 0),
                "occurrences": int(r.budgets_occurrences),
            }
            for r in top_stage_rows
        ],
        "items_by_source": [
            {
                "source_key": r.source_key or "custom",
                "count": int(r.items_count),
                "total_price": float(r.total_price or 0),
            }
            for r in source_rows
        ],
        "missing_price_count": int(missing_price_count),
    }


@router.post("", status_code=status.HTTP_201_CREATED)
def create_budget(
    body: BudgetCreateInput,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_role_permission(ctx.membership.role, "budget:write")
    require_active_subscription(ctx.organization, settings)

    active_count = db.execute(
        select(func.count(CloudBudget.id)).where(
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one()
    enforce_budget_quota(ctx.organization.plan_key, active_count)

    budget_id = body.id or str(uuid4())
    existing = db.execute(
        select(CloudBudget).where(
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.id == budget_id,
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(status_code=409, detail="Já existe um orçamento com este identificador nesta organização.")

    row = CloudBudget(
        id=budget_id,
        organization_id=ctx.organization.id,
        name=body.name.strip(),
        uf=body.uf.strip().upper(),
        default_source_key=body.default_source_key.strip(),
        default_regime=body.default_regime.strip(),
        version=1,
        payload_json=json.dumps(body.payload, ensure_ascii=False),
        updated_by_user_id=ctx.user.id,
    )
    db.add(row)
    db.flush()
    sync_budget_normalized_tables(db, row)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_CREATE",
        resource_type="budget",
        resource_id=row.id,
        details={"name": row.name, "uf": row.uf, "version": row.version},
        ip_address=ctx.ip_address,
    )
    db.commit()
    db.refresh(row)
    dispatch_outbound_webhook(
        db,
        ctx.organization.id,
        "budget.saved",
        {"budget_id": row.id, "name": row.name, "version": row.version, "action": "created"},
        settings=settings,
    )
    return _serialize_budget(row)


@router.get("/{budget_id}")
def get_budget(
    budget_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:read")
    row = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")
    return _serialize_budget(row, include_payload=True)


@router.put("/{budget_id}")
def update_budget(
    budget_id: str,
    body: BudgetUpdateInput,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_role_permission(ctx.membership.role, "budget:write")
    require_active_subscription(ctx.organization, settings)
    row = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")

    if body.version != row.version:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Conflito de versão: esperado v{row.version}, recebido v{body.version}. "
                "Sincronize o orçamento antes de salvar."
            ),
        )

    row.name = body.name.strip()
    row.uf = body.uf.strip().upper()
    row.default_source_key = body.default_source_key.strip()
    row.default_regime = body.default_regime.strip()
    row.version += 1
    row.payload_json = json.dumps(body.payload, ensure_ascii=False)
    row.updated_by_user_id = ctx.user.id
    row.updated_at = utcnow()

    sync_budget_normalized_tables(db, row)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_UPDATE",
        resource_type="budget",
        resource_id=row.id,
        details={"name": row.name, "version": row.version},
        ip_address=ctx.ip_address,
    )
    db.commit()
    db.refresh(row)
    dispatch_outbound_webhook(
        db,
        ctx.organization.id,
        "budget.saved",
        {"budget_id": row.id, "name": row.name, "version": row.version, "action": "updated"},
        settings=settings,
    )
    return _serialize_budget(row)


@router.delete("/{budget_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_budget(
    budget_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:delete")
    row = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")

    row.deleted_at = utcnow()
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_DELETE",
        resource_type="budget",
        resource_id=row.id,
        details={"name": row.name},
        ip_address=ctx.ip_address,
    )
    db.commit()


@router.get("/{budget_id}/revisions")
def list_budget_revisions(
    budget_id: str,
    include_payload: bool = Query(False),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:read")
    budget = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if budget is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")

    revs = (
        db.execute(
            select(BudgetRevision)
            .where(
                BudgetRevision.organization_id == ctx.organization.id,
                BudgetRevision.budget_id == budget_id,
            )
            .order_by(BudgetRevision.created_at.desc(), BudgetRevision.revision_code.desc())
        )
        .scalars()
        .all()
    )
    return [_serialize_revision(r, include_payload=include_payload) for r in revs]


@router.post("/{budget_id}/revisions", status_code=status.HTTP_201_CREATED)
def create_budget_revision(
    budget_id: str,
    body: BudgetRevisionCreateInput,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Cria snapshot imutável de revisão (R00, R01, ...) no servidor."""
    require_role_permission(ctx.membership.role, "budget:write")
    require_active_subscription(ctx.organization, settings)
    budget = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if budget is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")

    existing_count = db.execute(
        select(func.count(BudgetRevision.id)).where(
            BudgetRevision.organization_id == ctx.organization.id,
            BudgetRevision.budget_id == budget_id,
        )
    ).scalar_one()

    rev_code = (body.revision_code or f"R{int(existing_count):02d}").strip().upper()
    dup = db.execute(
        select(BudgetRevision.id).where(
            BudgetRevision.organization_id == ctx.organization.id,
            BudgetRevision.budget_id == budget_id,
            BudgetRevision.revision_code == rev_code,
        )
    ).scalar_one_or_none()
    if dup is not None:
        raise HTTPException(status_code=409, detail=f"Revisão '{rev_code}' já existe para este orçamento.")

    stage_totals = db.execute(
        select(
            func.coalesce(func.sum(BudgetStage.total_direct), 0),
            func.coalesce(func.sum(BudgetStage.total_with_bdi), 0),
        ).where(
            BudgetStage.organization_id == ctx.organization.id,
            BudgetStage.budget_id == budget_id,
        )
    ).one()

    rev = BudgetRevision(
        organization_id=ctx.organization.id,
        budget_id=budget.id,
        revision_code=rev_code,
        version=budget.version,
        label=body.label.strip() or f"Revisão {rev_code}",
        notes=body.notes.strip(),
        total_direct=_to_decimal(stage_totals[0]),
        total_with_bdi=_to_decimal(stage_totals[1]),
        payload_json=budget.payload_json,
        created_by=ctx.user.id,
    )
    db.add(rev)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_REVISION_CREATE",
        resource_type="budget_revision",
        resource_id=rev.id,
        details={"budget_id": budget.id, "revision_code": rev.revision_code, "version": rev.version},
        ip_address=ctx.ip_address,
    )
    db.commit()
    db.refresh(rev)
    dispatch_outbound_webhook(
        db,
        ctx.organization.id,
        "budget.revision.created",
        {
            "budget_id": budget.id,
            "revision_id": rev.id,
            "revision_code": rev.revision_code,
            "version": rev.version,
        },
        settings=settings,
    )
    return _serialize_revision(rev, include_payload=True)


@router.post("/sync")
def sync_budgets(
    body: SyncRequest,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Sincronização bidirecional Local <-> Nuvem com detecção de conflitos otimista."""
    require_role_permission(ctx.membership.role, "budget:read")
    can_write = ctx.membership.role in ("OWNER", "ADMIN", "ORCAMENTISTA", "ENGENHEIRO")
    if body.budgets and can_write:
        require_active_subscription(ctx.organization, settings)

    existing_rows = db.execute(
        select(CloudBudget).where(
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalars().all()
    by_id = {r.id: r for r in existing_rows}

    pushed: list[str] = []
    conflicts: list[dict[str, Any]] = []
    active_count = len(existing_rows)

    for item in body.budgets:
        existing = by_id.get(item.id)
        if existing is None:
            if not can_write:
                continue
            enforce_budget_quota(ctx.organization.plan_key, active_count)
            new_row = CloudBudget(
                id=item.id,
                organization_id=ctx.organization.id,
                name=item.name.strip(),
                uf=item.uf.strip().upper(),
                default_source_key=item.default_source_key.strip(),
                default_regime=item.default_regime.strip(),
                version=1,
                payload_json=json.dumps(item.payload, ensure_ascii=False),
                updated_by_user_id=ctx.user.id,
            )
            db.add(new_row)
            db.flush()
            sync_budget_normalized_tables(db, new_row)
            by_id[new_row.id] = new_row
            active_count += 1
            pushed.append(new_row.id)
        else:
            if item.version == existing.version and can_write:
                existing.name = item.name.strip()
                existing.uf = item.uf.strip().upper()
                existing.default_source_key = item.default_source_key.strip()
                existing.default_regime = item.default_regime.strip()
                existing.version += 1
                existing.payload_json = json.dumps(item.payload, ensure_ascii=False)
                existing.updated_by_user_id = ctx.user.id
                existing.updated_at = utcnow()
                sync_budget_normalized_tables(db, existing)
                pushed.append(existing.id)
            elif item.version < existing.version:
                conflicts.append(
                    {
                        "budget_id": existing.id,
                        "name": existing.name,
                        "client_version": item.version,
                        "server_version": existing.version,
                    }
                )

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_SYNC",
        resource_type="budget",
        resource_id=None,
        details={"pushed": len(pushed), "conflicts": len(conflicts), "total_cloud": len(by_id)},
        ip_address=ctx.ip_address,
    )
    db.commit()

    return {
        "pushed_ids": pushed,
        "conflicts": conflicts,
        "synced_at": utcnow().isoformat(),
        "budgets": [_serialize_budget(r, include_payload=True) for r in by_id.values()],
    }
