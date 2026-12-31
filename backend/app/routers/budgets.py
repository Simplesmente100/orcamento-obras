"""CRUD multi-tenant de orçamentos, normalização SQL, analytics, revisões, sync, lixeira e backup (Seção 6)."""
from __future__ import annotations

import base64
import gzip
import hashlib
import json
import time
import unicodedata
from datetime import timedelta
from decimal import ROUND_DOWN, ROUND_HALF_UP, ROUND_UP, Decimal, InvalidOperation
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import LargeBinary, cast, delete, func, or_, select
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..config import Settings
from ..deps import AuthContext, get_current_context, get_db, get_settings, require_active_subscription
from ..models import (
    BudgetBackup,
    BudgetItem,
    BudgetRevision,
    BudgetStage,
    CloudBudget,
    Organization,
    SyncIdempotencyKey,
    utcnow,
)
from ..plans import enforce_budget_quota
from ..security import require_role_permission
from ..webhooks_service import dispatch_outbound_webhook

router = APIRouter(prefix="/api/v1/budgets", tags=["budgets"])

MAX_BUDGET_PAYLOAD_BYTES = 2 * 1024 * 1024  # 2 MB (margem segura p/ Vercel 4,5 MB e Neon Free)
_GZ_PREFIX = "gz:"


def _encode_budget_payload_checked(payload: dict[str, Any]) -> str:
    """Serializa payload de orçamento e impõe teto de 2 MB com erro 413 claro (A-SYNC-002)."""
    raw = json.dumps(payload, ensure_ascii=False)
    byte_len = len(raw.encode("utf-8"))
    if byte_len > MAX_BUDGET_PAYLOAD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"Orçamento excede o limite máximo de {MAX_BUDGET_PAYLOAD_BYTES // (1024 * 1024)} MB "
                f"({byte_len / (1024 * 1024):.2f} MB). Reduza anexos embutidos ou divida em obras menores."
            ),
        )
    return raw


def _compress_json_text(raw_json: str) -> str:
    """Compacta JSON com gzip + base64 para economizar espaço em revisões e backups no Neon Free."""
    if raw_json.startswith(_GZ_PREFIX):
        return raw_json
    compressed = gzip.compress(raw_json.encode("utf-8"), compresslevel=6)
    return _GZ_PREFIX + base64.b64encode(compressed).decode("ascii")


def _decompress_json_text(stored: str) -> str:
    """Descompacta JSON comprimido com prefixo 'gz:' mantendo compatibilidade retroativa com JSON puro."""
    if not stored:
        return "{}"
    if stored.startswith(_GZ_PREFIX):
        raw_bytes = base64.b64decode(stored[len(_GZ_PREFIX):].encode("ascii"))
        return gzip.decompress(raw_bytes).decode("utf-8")
    return stored


MAX_REVISIONS_PER_BUDGET = 25
MAX_BACKUPS_PER_ORG = 10
BACKUP_SCHEMA_VERSION = "2.0"


class BudgetCreateInput(BaseModel):
    id: str | None = Field(default=None, max_length=120)
    name: str = Field(..., min_length=1, max_length=255)
    uf: str = Field(default="CE", max_length=10)
    default_source_key: str = Field(default="sinapi", max_length=64)
    default_regime: str = Field(default="SEM_DESONERACAO", max_length=32)
    payload: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = Field(default=None, max_length=128)


class BudgetUpdateInput(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    uf: str = Field(default="CE", max_length=10)
    default_source_key: str = Field(default="sinapi", max_length=64)
    default_regime: str = Field(default="SEM_DESONERACAO", max_length=32)
    version: int | None = Field(default=None, ge=0)
    base_revision: int | None = Field(default=None, ge=0)
    force: bool = False
    payload: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = Field(default=None, max_length=128)


class BudgetUpsertInput(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    uf: str = Field(default="CE", max_length=10)
    default_source_key: str = Field(default="sinapi", max_length=64)
    default_regime: str = Field(default="SEM_DESONERACAO", max_length=32)
    base_revision: int = Field(default=0, ge=0)
    force: bool = False
    payload: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = Field(default=None, max_length=128)


class SyncBudgetItem(BaseModel):
    id: str = Field(..., min_length=1, max_length=120)
    name: str = Field(..., min_length=1, max_length=255)
    uf: str = Field(default="CE", max_length=10)
    default_source_key: str = Field(default="sinapi", max_length=64)
    default_regime: str = Field(default="SEM_DESONERACAO", max_length=32)
    version: int = Field(default=0, ge=0)
    base_revision: int | None = Field(default=None, ge=0)
    payload: dict[str, Any] = Field(default_factory=dict)


class SyncDeletionItem(BaseModel):
    id: str = Field(..., min_length=1, max_length=120)
    deleted_at: str | None = None
    base_revision: int | None = Field(default=None, ge=0)


class SyncRequest(BaseModel):
    budgets: list[SyncBudgetItem] = Field(default_factory=list)
    deleted_ids: list[SyncDeletionItem] = Field(default_factory=list)
    include_deleted: bool = True
    idempotency_key: str | None = Field(default=None, max_length=128)


class BudgetRevisionCreateInput(BaseModel):
    revision_code: str | None = Field(default=None, max_length=32)
    label: str = Field(default="", max_length=255)
    notes: str = Field(default="", max_length=4000)


class ServerBackupCreateInput(BaseModel):
    label: str = Field(default="", max_length=255)
    include_trash: bool = True


class ServerBackupRestoreInput(BaseModel):
    backup_id: str | None = Field(default=None, max_length=64)
    envelope: dict[str, Any] | None = None
    mode: str = Field(default="merge", pattern="^(merge|replace)$")
    confirm_overwrite: bool = False


def _to_decimal(value: Any, default: str = "0") -> Decimal:
    """Converte número ou string (inclusive formato pt-BR '1.234,56' / 'R$ 12.345,67') em Decimal."""
    if value is None or value == "":
        return Decimal(default)
    if isinstance(value, Decimal):
        return value if value.is_finite() else Decimal(default)
    raw = str(value).strip()
    if not raw or raw in ("-", "—"):
        return Decimal(default)
    normalized = raw.replace("R$", "").replace(" ", "").replace("\u00a0", "")
    if "," in normalized and "." in normalized:
        normalized = normalized.replace(".", "").replace(",", ".")
    elif "," in normalized:
        normalized = normalized.replace(",", ".")
    try:
        parsed = Decimal(normalized)
        return parsed if parsed.is_finite() else Decimal(default)
    except (InvalidOperation, ValueError):
        return Decimal(default)


def _extract_rounding_config(payload: dict[str, Any]) -> tuple[str, Decimal, Decimal]:
    """Extrai configuração de arredondamento compatível com src/lib/budgetCalc.ts (HALF_UP/DOWN/UP)."""
    raw_cfg = payload.get("roundingConfig") or payload.get("rounding_config") or {}
    if not isinstance(raw_cfg, dict):
        raw_cfg = {}
    mode_str = str(raw_cfg.get("mode") or "HALF_UP").upper()
    if mode_str == "DOWN":
        r_mode = ROUND_DOWN
    elif mode_str == "UP":
        r_mode = ROUND_UP
    else:
        r_mode = ROUND_HALF_UP

    def _safe_places(val: Any, fallback: int = 2) -> int:
        try:
            n = int(val)
            return max(0, min(6, n))
        except (TypeError, ValueError):
            return fallback

    unit_dec = _safe_places(raw_cfg.get("unitPriceDecimals", raw_cfg.get("unit_price_decimals", 2)), 2)
    total_dec = _safe_places(raw_cfg.get("totalDecimals", raw_cfg.get("total_decimals", 2)), 2)
    unit_q = Decimal(10) ** (-unit_dec)
    total_q = Decimal(10) ** (-total_dec)
    return r_mode, unit_q, total_q


def _resolve_discount_group_key(raw: dict[str, Any]) -> str:
    """Mapeia categoria livre do item para a chave padrão de desconto por grupo (idêntico a budgetCalc.ts, B4)."""
    cat_raw = str(raw.get("category") or "")
    normalized = "".join(
        ch for ch in unicodedata.normalize("NFD", cat_raw) if unicodedata.category(ch) != "Mn"
    ).strip().upper()

    if normalized in ("MATERIAL", "MATERIAIS") or "MATERIAL" in normalized:
        return "MATERIAL"
    if normalized in ("MAO_DE_OBRA", "MAO DE OBRA") or "MAO DE OBRA" in normalized or "MAO_DE_OBRA" in normalized:
        return "MAO_DE_OBRA"
    if normalized in ("EQUIPAMENTO", "EQUIPAMENTOS") or "EQUIP" in normalized:
        return "EQUIPAMENTO"
    if normalized in ("SERVICO", "SERVICOS") or "SERVIC" in normalized:
        return "SERVICO"
    if normalized in ("OUTROS", "OUTRO"):
        return "OUTROS"

    kind = str(raw.get("kind") or "").strip().upper()
    if kind == "COMPOSICAO":
        return "SERVICO"
    if kind == "INSUMO":
        return "MATERIAL"
    return "OUTROS"


def _resolve_item_discount_percent(raw: dict[str, Any], group_discounts: dict[str, Any] | None) -> Decimal:
    """Resolve desconto percentual do item ou do grupo/categoria (B4), limitado a 100%."""
    for key in ("discountPercent", "discount_percent"):
        if key in raw and raw[key] is not None and raw[key] != "":
            disc = _to_decimal(raw[key])
            if disc > 0:
                return min(disc, Decimal("100"))
    if isinstance(group_discounts, dict):
        cat = raw.get("category")
        if cat is not None and str(cat) in group_discounts:
            disc = _to_decimal(group_discounts[str(cat)])
            if disc > 0:
                return min(disc, Decimal("100"))
        norm_key = _resolve_discount_group_key(raw)
        if norm_key in group_discounts:
            disc = _to_decimal(group_discounts[norm_key])
            if disc > 0:
                return min(disc, Decimal("100"))
    return Decimal("0")


def compute_item_bdi_totals_from_payload(payload: dict[str, Any]) -> dict[tuple[str, str, str], list[Decimal]]:
    """B5: Calcula o total com BDI de cada item respeitando BDI diferenciado, isento e arredondamento CAIXA/TCU."""
    if not isinstance(payload, dict):
        return {}
    bdi_padrao_pct, bdi_diff_pct = _extract_bdi_rates(payload)
    bdi_padrao_mult = Decimal("1") + (bdi_padrao_pct / Decimal("100"))
    bdi_diff_mult = Decimal("1") + (bdi_diff_pct / Decimal("100"))
    r_mode, unit_q, total_q = _extract_rounding_config(payload)
    group_discounts = payload.get("groupDiscounts") or payload.get("group_discounts")

    stage_code_by_id: dict[str, str] = {}
    raw_stages = payload.get("stages")
    if isinstance(raw_stages, list):
        for idx, st in enumerate(raw_stages, start=1):
            if not isinstance(st, dict):
                continue
            code = str(st.get("code") or st.get("stage_code") or st.get("codePath") or f"{idx:02d}")[:64]
            if st.get("id"):
                stage_code_by_id[str(st["id"])] = code

    result: dict[tuple[str, str, str], list[Decimal]] = {}

    def _add(raw: dict[str, Any], fallback_stage_code: str) -> None:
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
        description = str(raw.get("description") or raw.get("name") or "")
        qty = _to_decimal(raw.get("quantity") if "quantity" in raw else raw.get("qty"))
        gross_unit_price = _resolve_item_unit_price(raw)
        discount_pct = _resolve_item_discount_percent(raw, group_discounts)
        if discount_pct > 0:
            unit_price = (gross_unit_price * (Decimal("1") - discount_pct / Decimal("100"))).quantize(unit_q, rounding=r_mode)
        else:
            unit_price = gross_unit_price.quantize(unit_q, rounding=r_mode)

        use_diff_bdi = bool(raw.get("useDifferentiatedBdi") or raw.get("use_differentiated_bdi"))
        bdi_type = str(raw.get("bdiType") or raw.get("bdi_type") or ("DIFERENCIADO" if use_diff_bdi else "PADRAO")).upper()
        if bdi_type == "ISENTO":
            item_bdi_mult = Decimal("1")
        elif bdi_type == "DIFERENCIADO":
            item_bdi_mult = bdi_diff_mult
        else:
            item_bdi_mult = bdi_padrao_mult

        unit_price_with_bdi = (unit_price * item_bdi_mult).quantize(unit_q, rounding=r_mode)
        if "total_price" in raw and raw["total_price"] is not None:
            item_total_with_bdi = (_to_decimal(raw["total_price"]).quantize(total_q, rounding=r_mode) * item_bdi_mult).quantize(total_q, rounding=r_mode)
        elif "totalPrice" in raw and raw["totalPrice"] is not None:
            item_total_with_bdi = (_to_decimal(raw["totalPrice"]).quantize(total_q, rounding=r_mode) * item_bdi_mult).quantize(total_q, rounding=r_mode)
        elif "total" in raw and raw["total"] is not None:
            item_total_with_bdi = (_to_decimal(raw["total"]).quantize(total_q, rounding=r_mode) * item_bdi_mult).quantize(total_q, rounding=r_mode)
        else:
            item_total_with_bdi = (unit_price_with_bdi * qty).quantize(total_q, rounding=r_mode)

        key = (st_code, item_code, description)
        result.setdefault(key, []).append(item_total_with_bdi)

    if isinstance(raw_stages, list):
        for idx, st in enumerate(raw_stages, start=1):
            if not isinstance(st, dict):
                continue
            code = str(st.get("code") or st.get("stage_code") or st.get("codePath") or f"{idx:02d}")[:64]
            if isinstance(st.get("items"), list):
                for raw_it in st["items"]:
                    _add(raw_it, code)

    raw_items = payload.get("items")
    if isinstance(raw_items, list):
        for raw_it in raw_items:
            _add(raw_it, "01")

    return result


def _extract_bdi_rates(payload: dict[str, Any]) -> tuple[Decimal, Decimal]:
    """Extrai BDI padrão e diferenciado e rejeita valores negativos (nunca zera em silêncio)."""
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
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="BDI padrão não pode ser negativo.",
        )

    bdi_diff: Decimal | None = None
    for key in ("bdiDiferenciado", "bdi_diferenciado", "bdiDiff", "bdi_diff"):
        if key in payload and payload[key] is not None:
            bdi_diff = _to_decimal(payload[key])
            break
    if bdi_diff is None:
        bdi_diff = bdi_padrao
    elif bdi_diff < 0:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="BDI diferenciado não pode ser negativo.",
        )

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
    r_mode, unit_q, total_q = _extract_rounding_config(payload)
    group_discounts = payload.get("groupDiscounts") or payload.get("group_discounts")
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
        gross_unit_price = _resolve_item_unit_price(raw)
        discount_pct = _resolve_item_discount_percent(raw, group_discounts)
        if discount_pct > 0:
            discount_mult = Decimal("1") - (discount_pct / Decimal("100"))
            unit_price = (gross_unit_price * discount_mult).quantize(unit_q, rounding=r_mode)
        else:
            unit_price = gross_unit_price.quantize(unit_q, rounding=r_mode)

        use_diff_bdi = bool(raw.get("useDifferentiatedBdi") or raw.get("use_differentiated_bdi"))
        bdi_type = str(raw.get("bdiType") or raw.get("bdi_type") or ("DIFERENCIADO" if use_diff_bdi else "PADRAO")).upper()
        if bdi_type == "ISENTO":
            item_bdi_mult = Decimal("1")
        elif bdi_type == "DIFERENCIADO":
            item_bdi_mult = bdi_diff_mult
        else:
            item_bdi_mult = bdi_padrao_mult

        # Regra CAIXA/TCU idêntica a src/lib/budgetCalc.ts:
        # unitário com BDI arredondado em 2 casas ANTES de multiplicar pela quantidade.
        unit_price_with_bdi = (unit_price * item_bdi_mult).quantize(unit_q, rounding=r_mode)

        if "total_price" in raw and raw["total_price"] is not None:
            total_price = _to_decimal(raw["total_price"]).quantize(total_q, rounding=r_mode)
            item_total_with_bdi = (total_price * item_bdi_mult).quantize(total_q, rounding=r_mode)
        elif "totalPrice" in raw and raw["totalPrice"] is not None:
            total_price = _to_decimal(raw["totalPrice"]).quantize(total_q, rounding=r_mode)
            item_total_with_bdi = (total_price * item_bdi_mult).quantize(total_q, rounding=r_mode)
        elif "total" in raw and raw["total"] is not None:
            total_price = _to_decimal(raw["total"]).quantize(total_q, rounding=r_mode)
            item_total_with_bdi = (total_price * item_bdi_mult).quantize(total_q, rounding=r_mode)
        else:
            total_price = (unit_price * qty).quantize(total_q, rounding=r_mode)
            item_total_with_bdi = (unit_price_with_bdi * qty).quantize(total_q, rounding=r_mode)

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
        ).quantize(total_q, rounding=r_mode)
        if meta["explicit_bdi"] is not None:
            total_with_bdi = meta["explicit_bdi"].quantize(total_q, rounding=r_mode)
        elif meta["explicit_direct"] is not None:
            total_with_bdi = (total_direct * bdi_padrao_mult).quantize(total_q, rounding=r_mode)
        else:
            total_with_bdi = computed_bdi.quantize(total_q, rounding=r_mode)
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



def _budget_id_owned_by_other_org(db: Session, budget_id: str, org_id: str) -> bool:
    """N6: um ID de orçamento já usado por outra organização não pode ser gravado nesta."""
    return (
        db.execute(
            select(CloudBudget.id).where(
                CloudBudget.id == budget_id,
                CloudBudget.organization_id != org_id,
            ).limit(1)
        ).first()
        is not None
    )


def _canonical_json(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _compute_sha256(data: Any) -> str:
    raw = _canonical_json(data).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _summarize_payload(payload: dict[str, Any], total_direct: Decimal, total_with_bdi: Decimal) -> dict[str, Any]:
    stages = payload.get("stages")
    stage_count = len(stages) if isinstance(stages, list) else 0
    item_count = 0
    if isinstance(stages, list):
        for st in stages:
            if isinstance(st, dict) and isinstance(st.get("items"), list):
                item_count += len(st["items"])
    return {
        "stage_count": stage_count,
        "item_count": item_count,
        "total_direct": float(total_direct),
        "total_with_bdi": float(total_with_bdi),
    }


def _serialize_budget(row: CloudBudget, include_payload: bool = True) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": row.id,
        "organization_id": row.organization_id,
        "name": row.name,
        "uf": row.uf,
        "default_source_key": row.default_source_key,
        "default_regime": row.default_regime,
        "version": row.version,
        "revision": row.version,
        "updated_by_user_id": row.updated_by_user_id,
        "updated_by_email": row.updated_by_email,
        "created_at": row.created_at.isoformat(),
        "updated_at": row.updated_at.isoformat(),
        "deleted_at": row.deleted_at.isoformat() if row.deleted_at else None,
    }
    if include_payload:
        out["payload"] = json.loads(row.payload_json)
    return out


def _serialize_revision(rev: BudgetRevision, include_payload: bool = False) -> dict[str, Any]:
    try:
        summary = json.loads(rev.summary_json or "{}")
    except (ValueError, TypeError):
        summary = {}
    out: dict[str, Any] = {
        "id": rev.id,
        "organization_id": rev.organization_id,
        "budget_id": rev.budget_id,
        "revision_code": rev.revision_code,
        "version": rev.version,
        "source": rev.source or "MANUAL",
        "label": rev.label,
        "notes": rev.notes,
        "summary": summary,
        "total_direct": float(rev.total_direct),
        "total_with_bdi": float(rev.total_with_bdi),
        "created_by": rev.created_by,
        "created_at": rev.created_at.isoformat(),
    }
    if include_payload:
        out["payload"] = json.loads(_decompress_json_text(rev.payload_json))
    return out


def _serialize_backup(bk: BudgetBackup) -> dict[str, Any]:
    return {
        "id": bk.id,
        "organization_id": bk.organization_id,
        "created_by": bk.created_by,
        "schema_version": bk.schema_version,
        "label": bk.label,
        "budget_count": bk.budget_count,
        "sha256_checksum": bk.sha256_checksum,
        "size_bytes": bk.size_bytes,
        "created_at": bk.created_at.isoformat(),
    }


def _resolve_idempotency_key(header_key: str | None, body_key: str | None) -> str | None:
    key = (header_key or body_key or "").strip()
    if not key:
        return None
    return key[:128]


# N-002 & N-003: limites de armazenamento por empresa (Neon Free) e TTL das chaves de idempotência
MAX_ORG_STORAGE_BYTES = 15 * 1024 * 1024  # 15 MB por organização (orçamentos + revisões + backups)
MAX_ORG_BACKUP_STORAGE_BYTES = 5 * 1024 * 1024  # 5 MB dedicados a backups por organização
IDEMPOTENCY_TTL_DAYS = 7
IDEMPOTENCY_PRUNE_INTERVAL_SEC = 3600
_last_idempotency_prune_ts = 0.0


def compute_org_storage_usage(db: Session, org_id: str) -> dict[str, int]:
    """Calcula o armazenamento usado pela organização em bytes (orçamentos, revisões e backups)."""
    db.flush()
    dialect = db.get_bind().dialect.name
    if dialect not in ("postgresql", "sqlite"):
        values = []
        for model in (CloudBudget, BudgetRevision, BudgetBackup):
            values.append(
                sum(
                    len((p or "").encode("utf-8"))
                    for (p,) in db.execute(
                        select(model.payload_json).where(model.organization_id == org_id)
                    ).all()
                )
            )
    else:
        sums = []
        for model in (CloudBudget, BudgetRevision, BudgetBackup):
            col = model.payload_json
            size = func.octet_length(col) if dialect == "postgresql" else func.length(cast(col, LargeBinary))
            sums.append(
                select(func.coalesce(func.sum(size), 0))
                .where(model.organization_id == org_id)
                .scalar_subquery()
            )
        values = [int(v or 0) for v in db.execute(select(*sums)).one()]
    budgets_bytes, revisions_bytes, backups_bytes = values
    return {
        "budgets_bytes": budgets_bytes,
        "revisions_bytes": revisions_bytes,
        "backups_bytes": backups_bytes,
        "total_bytes": budgets_bytes + revisions_bytes + backups_bytes,
    }


def _begin_storage_check(db: Session, org_id: str) -> int:
    """Serializa gravações da mesma empresa no PostgreSQL e registra o uso inicial."""
    if db.get_bind().dialect.name == "postgresql":
        db.execute(select(Organization.id).where(Organization.id == org_id).with_for_update(key_share=True))
    return compute_org_storage_usage(db, org_id)["total_bytes"]


def _finish_storage_check(db: Session, org_id: str, initial_bytes: int) -> None:
    """Rejeita a transação inteira se a gravação fizer a empresa ultrapassar o limite."""
    final_bytes = compute_org_storage_usage(db, org_id)["total_bytes"]
    if final_bytes > MAX_ORG_STORAGE_BYTES and final_bytes > initial_bytes:
        db.rollback()
        limit_mb = MAX_ORG_STORAGE_BYTES / (1024 * 1024)
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"Limite de armazenamento na nuvem atingido para a empresa ({limit_mb:.1f} MB). "
                "Sua cópia local continua preservada neste dispositivo. Remova backups antigos ou obras da lixeira para liberar espaço."
            ),
        )


def enforce_org_storage_quota(
    db: Session,
    org_id: str,
    incoming_bytes: int,
    *,
    is_backup: bool = False,
    max_total_bytes: int = MAX_ORG_STORAGE_BYTES,
    max_backup_bytes: int = MAX_ORG_BACKUP_STORAGE_BYTES,
) -> dict[str, int]:
    """Recusa gravação na nuvem se ultrapassar o teto por empresa, preservando a cópia local (N-002)."""
    usage = compute_org_storage_usage(db, org_id)
    if is_backup and usage["backups_bytes"] + incoming_bytes > max_backup_bytes:
        limit_mb = max_backup_bytes / (1024 * 1024)
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"Limite de armazenamento de backups na nuvem atingido ({limit_mb:.1f} MB por empresa). "
                "Sua cópia local continua preservada neste dispositivo. Exclua backups antigos para liberar espaço."
            ),
        )
    if usage["total_bytes"] + incoming_bytes > max_total_bytes:
        limit_mb = max_total_bytes / (1024 * 1024)
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"Limite de armazenamento na nuvem atingido para a empresa ({limit_mb:.1f} MB). "
                "Sua cópia local continua preservada neste dispositivo. Remova backups antigos ou obras da lixeira para liberar espaço."
            ),
        )
    return usage


def prune_expired_idempotency_keys(
    db: Session,
    *,
    ttl_days: int = IDEMPOTENCY_TTL_DAYS,
    force: bool = False,
) -> int:
    """Remove chaves de idempotência expiradas com throttle de 1x/hora sem acordar o Neon via cron (N-003)."""
    global _last_idempotency_prune_ts
    now_ts = time.time()
    if not force and (now_ts - _last_idempotency_prune_ts) < IDEMPOTENCY_PRUNE_INTERVAL_SEC:
        return 0
    _last_idempotency_prune_ts = now_ts
    cutoff = utcnow() - timedelta(days=ttl_days)
    res = db.execute(delete(SyncIdempotencyKey).where(SyncIdempotencyKey.created_at < cutoff))
    return int(res.rowcount or 0)


def _lookup_idempotency(db: Session, org_id: str, key: str | None) -> SyncIdempotencyKey | None:
    if not key:
        return None
    prune_expired_idempotency_keys(db)
    cutoff = utcnow() - timedelta(days=IDEMPOTENCY_TTL_DAYS)
    return db.execute(
        select(SyncIdempotencyKey).where(
            SyncIdempotencyKey.organization_id == org_id,
            SyncIdempotencyKey.idempotency_key == key,
            SyncIdempotencyKey.created_at >= cutoff,
        )
    ).scalar_one_or_none()


def _store_idempotency(
    db: Session,
    *,
    org_id: str,
    key: str | None,
    operation: str,
    resource_id: str | None,
    response_status: int,
    response_body: dict[str, Any],
) -> None:
    if not key:
        return
    existing = _lookup_idempotency(db, org_id, key)
    if existing is not None:
        return
    db.add(
        SyncIdempotencyKey(
            organization_id=org_id,
            idempotency_key=key,
            operation=operation,
            resource_id=resource_id,
            response_status=response_status,
            response_json=json.dumps(response_body, ensure_ascii=False),
        )
    )


def _prune_budget_revisions(db: Session, org_id: str, budget_id: str, max_count: int = MAX_REVISIONS_PER_BUDGET) -> None:
    revs = (
        db.execute(
            select(BudgetRevision)
            .where(
                BudgetRevision.organization_id == org_id,
                BudgetRevision.budget_id == budget_id,
            )
            .order_by(BudgetRevision.created_at.desc())
        )
        .scalars()
        .all()
    )
    if len(revs) <= max_count:
        return
    # Preserva revisões manuais primeiro e remove as mais antigas automáticas
    excess = len(revs) - max_count
    auto_oldest = [r for r in reversed(revs) if (r.source or "MANUAL") != "MANUAL"]
    to_delete = auto_oldest[:excess]
    if len(to_delete) < excess:
        remaining = [r for r in reversed(revs) if r not in to_delete]
        to_delete.extend(remaining[: excess - len(to_delete)])
    for r in to_delete:
        db.delete(r)


def _create_internal_revision(
    db: Session,
    *,
    budget: CloudBudget,
    user_id: str | None,
    source: str,
    label: str,
    notes: str = "",
    total_direct: Decimal = Decimal("0"),
    total_with_bdi: Decimal = Decimal("0"),
) -> BudgetRevision:
    prefix = {
        "AUTO_SYNC": "A",
        "PRE_RESTORE": "P",
        "CONFLICT_BACKUP": "C",
    }.get(source, "R")
    suffix = uuid4().hex[:6].upper()
    rev_code = f"{prefix}{budget.version:03d}-{suffix}"
    try:
        payload_dict = json.loads(budget.payload_json)
    except (ValueError, TypeError):
        payload_dict = {}
    summary = _summarize_payload(payload_dict, total_direct, total_with_bdi)
    rev = BudgetRevision(
        organization_id=budget.organization_id,
        budget_id=budget.id,
        revision_code=rev_code,
        version=budget.version,
        source=source,
        label=label[:255],
        notes=notes[:4000],
        summary_json=json.dumps(summary, ensure_ascii=False),
        total_direct=total_direct,
        total_with_bdi=total_with_bdi,
        payload_json=_compress_json_text(budget.payload_json),
        created_by=user_id,
    )
    db.add(rev)
    db.flush()
    _prune_budget_revisions(db, budget.organization_id, budget.id)
    return rev


def _conflict_response(row: CloudBudget, base_revision: int, code: str = "VERSION_CONFLICT") -> JSONResponse:
    msg = (
        f"Conflito de versão: esperado v{row.version}, recebido v{base_revision}. "
        "Escolha manter local, manter servidor ou duplicar como cópia."
        if code == "VERSION_CONFLICT"
        else "Este orçamento foi movido para a lixeira em outro dispositivo."
    )
    return JSONResponse(
        status_code=status.HTTP_409_CONFLICT,
        content={
            "detail": msg,
            "code": code,
            "budget_id": row.id,
            "base_revision": base_revision,
            "server_revision": row.version,
            "server_updated_at": row.updated_at.isoformat(),
            "server_updated_by": row.updated_by_email or row.updated_by_user_id,
            "server_deleted_at": row.deleted_at.isoformat() if row.deleted_at else None,
            "server_budget": _serialize_budget(row, include_payload=True),
        },
    )


@router.get("")
def list_budgets(
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    search: str = Query(""),
    include_payload: bool = Query(False),
    include_deleted: bool = Query(False),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:read")
    filters = [CloudBudget.organization_id == ctx.organization.id]
    if not include_deleted:
        filters.append(CloudBudget.deleted_at.is_(None))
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



@router.get("/trash")
def list_trash_budgets(
    include_payload: bool = Query(False),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    """Lista orçamentos na lixeira (soft delete) da organização."""
    require_role_permission(ctx.membership.role, "budget:read")
    rows = (
        db.execute(
            select(CloudBudget)
            .where(
                CloudBudget.organization_id == ctx.organization.id,
                CloudBudget.deleted_at.is_not(None),
            )
            .order_by(CloudBudget.deleted_at.desc())
        )
        .scalars()
        .all()
    )
    return {
        "items": [_serialize_budget(r, include_payload=include_payload) for r in rows],
        "total": len(rows),
    }


@router.get("/backups")
def list_server_backups(
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    """Lista snapshots de backup salvos no servidor para a organização."""
    require_role_permission(ctx.membership.role, "budget:read")
    rows = (
        db.execute(
            select(BudgetBackup)
            .where(BudgetBackup.organization_id == ctx.organization.id)
            .order_by(BudgetBackup.created_at.desc())
        )
        .scalars()
        .all()
    )
    return {"items": [_serialize_backup(r) for r in rows], "total": len(rows)}


@router.post("/backups", status_code=status.HTTP_201_CREATED)
def create_server_backup(
    body: ServerBackupCreateInput,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Cria backup completo com checksum SHA-256 no servidor (com limite por organização)."""
    require_role_permission(ctx.membership.role, "budget:write")
    require_active_subscription(ctx.organization, settings)
    storage_before = _begin_storage_check(db, ctx.organization.id)

    filters = [CloudBudget.organization_id == ctx.organization.id]
    if not body.include_trash:
        filters.append(CloudBudget.deleted_at.is_(None))

    rows = (
        db.execute(select(CloudBudget).where(*filters).order_by(CloudBudget.updated_at.desc()))
        .scalars()
        .all()
    )
    budgets_data = [_serialize_budget(r, include_payload=True) for r in rows]
    data_section = {"budgets": budgets_data}
    checksum = _compute_sha256(data_section)
    envelope = {
        "format": "orcaobras-backup",
        "schema_version": BACKUP_SCHEMA_VERSION,
        "exported_at": utcnow().isoformat(),
        "organization_id": ctx.organization.id,
        "budget_count": len(budgets_data),
        "include_trash": body.include_trash,
        "checksum_algorithm": "SHA-256",
        "sha256": checksum,
        "data": data_section,
    }
    raw_json = json.dumps(envelope, ensure_ascii=False)
    compressed_payload = _compress_json_text(raw_json)
    enforce_org_storage_quota(
        db,
        ctx.organization.id,
        len(compressed_payload.encode("utf-8")),
        is_backup=True,
    )
    bk = BudgetBackup(
        organization_id=ctx.organization.id,
        created_by=ctx.user.id,
        schema_version=BACKUP_SCHEMA_VERSION,
        label=(body.label or "").strip() or f"Backup {utcnow().strftime('%Y-%m-%d %H:%M UTC')}",
        budget_count=len(budgets_data),
        sha256_checksum=checksum,
        payload_json=compressed_payload,
        size_bytes=len(raw_json.encode("utf-8")),
    )
    db.add(bk)
    db.flush()

    # Retenção por organização para caber no Neon Free
    existing_backups = (
        db.execute(
            select(BudgetBackup)
            .where(BudgetBackup.organization_id == ctx.organization.id)
            .order_by(BudgetBackup.created_at.desc())
        )
        .scalars()
        .all()
    )
    for old_bk in existing_backups[MAX_BACKUPS_PER_ORG:]:
        db.delete(old_bk)

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BACKUP_CREATE",
        resource_type="budget_backup",
        resource_id=bk.id,
        details={"budget_count": bk.budget_count, "sha256": bk.sha256_checksum[:16]},
        ip_address=ctx.ip_address,
    )
    _finish_storage_check(db, ctx.organization.id, storage_before)
    db.commit()
    db.refresh(bk)
    return _serialize_backup(bk)


@router.get("/backups/{backup_id}/download")
def download_server_backup(
    backup_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:read")
    bk = db.execute(
        select(BudgetBackup).where(
            BudgetBackup.id == backup_id,
            BudgetBackup.organization_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    if bk is None:
        raise HTTPException(status_code=404, detail="Backup não encontrado.")
    return json.loads(_decompress_json_text(bk.payload_json))


@router.post("/backups/restore")
def restore_server_backup(
    body: ServerBackupRestoreInput,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Valida checksum SHA-256 e schema do backup e restaura orçamentos na organização."""
    require_role_permission(ctx.membership.role, "budget:write")
    require_active_subscription(ctx.organization, settings)
    storage_before = _begin_storage_check(db, ctx.organization.id)

    envelope: dict[str, Any] | None = None
    if body.backup_id:
        bk = db.execute(
            select(BudgetBackup).where(
                BudgetBackup.id == body.backup_id,
                BudgetBackup.organization_id == ctx.organization.id,
            )
        ).scalar_one_or_none()
        if bk is None:
            raise HTTPException(status_code=404, detail="Backup não encontrado.")
        envelope = json.loads(_decompress_json_text(bk.payload_json))
    elif isinstance(body.envelope, dict):
        envelope = body.envelope
    else:
        raise HTTPException(status_code=400, detail="Informe backup_id ou envelope de backup.")

    if envelope.get("format") != "orcaobras-backup":
        raise HTTPException(status_code=400, detail="Formato de backup inválido.")
    schema_ver = str(envelope.get("schema_version") or envelope.get("schemaVersion") or "")
    if schema_ver not in ("1.0", "2.0"):
        raise HTTPException(status_code=400, detail=f"Versão de schema não suportada: {schema_ver or 'desconhecida'}.")

    data_section = envelope.get("data")
    if not isinstance(data_section, dict) or not isinstance(data_section.get("budgets"), list):
        raise HTTPException(status_code=400, detail="Estrutura interna do backup corrompida (campo data.budgets ausente).")

    expected_sha = str(envelope.get("sha256") or envelope.get("sha256_checksum") or "").strip().lower()
    if not expected_sha:
        raise HTTPException(status_code=400, detail="Checksum SHA-256 ausente no arquivo de backup.")
    actual_sha = _compute_sha256(data_section)
    if actual_sha != expected_sha:
        raise HTTPException(
            status_code=400,
            detail="Integridade comprometida: checksum SHA-256 não confere. O arquivo de backup está corrompido ou adulterado.",
        )

    budgets_list = data_section["budgets"]
    existing_rows = (
        db.execute(select(CloudBudget).where(CloudBudget.organization_id == ctx.organization.id))
        .scalars()
        .all()
    )
    by_id = {r.id: r for r in existing_rows}

    overlapping_ids = [
        str(b.get("id") or "")
        for b in budgets_list
        if isinstance(b, dict) and str(b.get("id") or "") in by_id
    ]
    if (body.mode == "replace" or overlapping_ids) and not body.confirm_overwrite and body.mode == "replace":
        raise HTTPException(
            status_code=409,
            detail="Confirmação explícita (confirm_overwrite=true) necessária para sobrescrever orçamentos existentes.",
        )

    restored_count = 0
    updated_count = 0
    skipped_count = 0
    removed_count = 0
    backup_ids: set[str] = set()

    for item in budgets_list:
        if not isinstance(item, dict):
            continue
        raw_payload = item.get("payload") if isinstance(item.get("payload"), dict) else item
        bid = str(item.get("id") or raw_payload.get("id") or uuid4())
        backup_ids.add(bid)
        bname = str(item.get("name") or raw_payload.get("name") or "Orçamento Restaurado").strip()
        uf = str(item.get("uf") or raw_payload.get("uf") or "CE").strip().upper()[:10]
        src_key = str(item.get("default_source_key") or raw_payload.get("defaultSourceKey") or "sinapi").strip()[:64]
        regime = str(item.get("default_regime") or raw_payload.get("defaultRegime") or "SEM_DESONERACAO").strip()[:32]

        existing = by_id.get(bid)
        if existing is not None:
            if not body.confirm_overwrite:
                skipped_count += 1
                continue
            d_tot, b_tot = sync_budget_normalized_tables(db, existing)
            _create_internal_revision(
                db,
                budget=existing,
                user_id=ctx.user.id,
                source="PRE_RESTORE",
                label=f"Backup pré-restauração (v{existing.version})",
                total_direct=d_tot,
                total_with_bdi=b_tot,
            )
            existing.name = bname
            existing.uf = uf
            existing.default_source_key = src_key
            existing.default_regime = regime
            existing.payload_json = _encode_budget_payload_checked(raw_payload)
            existing.deleted_at = None
            existing.version += 1
            existing.updated_by_user_id = ctx.user.id
            existing.updated_by_email = ctx.user.email
            existing.updated_at = utcnow()
            sync_budget_normalized_tables(db, existing)
            updated_count += 1
        elif _budget_id_owned_by_other_org(db, bid, ctx.organization.id):
            skipped_count += 1
            continue
        else:
            new_row = CloudBudget(
                id=bid,
                organization_id=ctx.organization.id,
                name=bname,
                uf=uf,
                default_source_key=src_key,
                default_regime=regime,
                version=1,
                payload_json=_encode_budget_payload_checked(raw_payload),
                updated_by_user_id=ctx.user.id,
                updated_by_email=ctx.user.email,
            )
            db.add(new_row)
            db.flush()
            sync_budget_normalized_tables(db, new_row)
            by_id[bid] = new_row
            restored_count += 1

    # B7: no modo replace, remove (soft-delete) obras existentes que não fazem parte do backup
    if body.mode == "replace":
        for ex in existing_rows:
            if ex.id not in backup_ids and ex.deleted_at is None:
                ex.deleted_at = utcnow()
                ex.version += 1
                ex.updated_by_user_id = ctx.user.id
                ex.updated_by_email = ctx.user.email
                ex.updated_at = utcnow()
                removed_count += 1

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BACKUP_RESTORE",
        resource_type="budget_backup",
        resource_id=body.backup_id,
        details={
            "mode": body.mode,
            "restored": restored_count,
            "updated": updated_count,
            "skipped": skipped_count,
            "removed": removed_count,
        },
        ip_address=ctx.ip_address,
    )
    _finish_storage_check(db, ctx.organization.id, storage_before)
    db.commit()
    return {
        "status": "ok",
        "mode": body.mode,
        "restored": restored_count,
        "updated": updated_count,
        "skipped": skipped_count,
        "removed": removed_count,
        "sha256_verified": True,
    }


@router.delete("/backups/{backup_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_server_backup(
    backup_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:delete")
    bk = db.execute(
        select(BudgetBackup).where(
            BudgetBackup.id == backup_id,
            BudgetBackup.organization_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    if bk is None:
        raise HTTPException(status_code=404, detail="Backup não encontrado.")
    db.delete(bk)
    db.commit()


@router.post("", status_code=status.HTTP_201_CREATED)
def create_budget(
    body: BudgetCreateInput,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_role_permission(ctx.membership.role, "budget:write")
    require_active_subscription(ctx.organization, settings)

    idem_key = _resolve_idempotency_key(idempotency_key, body.idempotency_key)
    cached = _lookup_idempotency(db, ctx.organization.id, idem_key)
    if cached is not None:
        return JSONResponse(status_code=cached.response_status, content=json.loads(cached.response_json))

    active_count = db.execute(
        select(func.count(CloudBudget.id)).where(
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one()
    storage_before = _begin_storage_check(db, ctx.organization.id)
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
    if body.id and _budget_id_owned_by_other_org(db, budget_id, ctx.organization.id):
        raise HTTPException(status_code=409, detail="Este identificador de orçamento não pode ser usado nesta organização.")

    row = CloudBudget(
        id=budget_id,
        organization_id=ctx.organization.id,
        name=body.name.strip(),
        uf=body.uf.strip().upper(),
        default_source_key=body.default_source_key.strip(),
        default_regime=body.default_regime.strip(),
        version=1,
        payload_json=_encode_budget_payload_checked(body.payload),
        updated_by_user_id=ctx.user.id,
        updated_by_email=ctx.user.email,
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
    serialized = _serialize_budget(row)
    _store_idempotency(
        db,
        org_id=ctx.organization.id,
        key=idem_key,
        operation="budget_create",
        resource_id=row.id,
        response_status=status.HTTP_201_CREATED,
        response_body=serialized,
    )
    _finish_storage_check(db, ctx.organization.id, storage_before)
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


@router.post("/sync")
def sync_budgets(
    body: SyncRequest,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Sincronização bidirecional Local <-> Nuvem com conflitos, tombstones e idempotência."""
    require_role_permission(ctx.membership.role, "budget:read")
    can_write = ctx.membership.role in ("OWNER", "ADMIN", "ORCAMENTISTA", "ENGENHEIRO")

    all_rows = db.execute(
        select(CloudBudget).where(CloudBudget.organization_id == ctx.organization.id)
    ).scalars().all()
    by_id = {r.id: r for r in all_rows}

    # N1 + S3: ignora tombstones já aplicados (ou inexistentes) antes de exigir budget:delete;
    # qualquer tentativa de apagar uma obra ainda ativa continua bloqueada com 403 para quem não tem permissão.
    effective_deletions = [
        del_item
        for del_item in body.deleted_ids
        if (existing := by_id.get(del_item.id)) is not None and existing.deleted_at is None
    ]
    if effective_deletions:
        require_role_permission(ctx.membership.role, "budget:delete")
    if (body.budgets or effective_deletions) and can_write:
        require_active_subscription(ctx.organization, settings)

    idem_key = _resolve_idempotency_key(idempotency_key, body.idempotency_key)
    cached = _lookup_idempotency(db, ctx.organization.id, idem_key)
    if cached is not None:
        return JSONResponse(status_code=cached.response_status, content=json.loads(cached.response_json))

    storage_before = _begin_storage_check(db, ctx.organization.id) if can_write and body.budgets else 0

    pushed: list[str] = []
    deleted_propagated: list[str] = []
    conflicts: list[dict[str, Any]] = []
    active_count = sum(1 for r in all_rows if r.deleted_at is None)

    # 1. Propagar exclusões (tombstones) enviadas pelo cliente (S3: exige budget:delete e respeita base_revision)
    if effective_deletions:
        for del_item in effective_deletions:
            existing = by_id.get(del_item.id)
            if existing is not None and existing.deleted_at is None:
                if del_item.base_revision is not None and del_item.base_revision != existing.version:
                    conflicts.append(
                        {
                            "budget_id": existing.id,
                            "name": existing.name,
                            "code": "VERSION_CONFLICT",
                            "client_version": del_item.base_revision,
                            "server_version": existing.version,
                            "server_updated_at": existing.updated_at.isoformat(),
                            "server_updated_by": existing.updated_by_email or existing.updated_by_user_id,
                            "server_budget": _serialize_budget(existing, include_payload=True),
                        }
                    )
                    continue
                existing.deleted_at = utcnow()
                existing.version += 1
                existing.updated_at = utcnow()
                existing.updated_by_user_id = ctx.user.id
                existing.updated_by_email = ctx.user.email
                active_count = max(0, active_count - 1)
                deleted_propagated.append(existing.id)

    # 2. Upsert de orçamentos enviados pelo cliente
    for item in body.budgets:
        existing = by_id.get(item.id)
        base_rev = item.base_revision if item.base_revision is not None else item.version
        if existing is None:
            if not can_write:
                continue
            if _budget_id_owned_by_other_org(db, item.id, ctx.organization.id):
                # N6: recusa gravar obra cujo ID pertence a outra organização, sem revelar dados dela.
                conflicts.append(
                    {
                        "budget_id": item.id,
                        "name": item.name,
                        "code": "ID_OWNED_BY_OTHER_ORGANIZATION",
                        "client_version": base_rev,
                        "server_version": 0,
                        "server_updated_at": utcnow().isoformat(),
                        "server_updated_by": None,
                        "server_budget": None,
                    }
                )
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
                payload_json=_encode_budget_payload_checked(item.payload),
                updated_by_user_id=ctx.user.id,
                updated_by_email=ctx.user.email,
            )
            db.add(new_row)
            db.flush()
            d_tot, b_tot = sync_budget_normalized_tables(db, new_row)
            _create_internal_revision(
                db,
                budget=new_row,
                user_id=ctx.user.id,
                source="AUTO_SYNC",
                label="Sincronização inicial (v1)",
                total_direct=d_tot,
                total_with_bdi=b_tot,
            )
            by_id[new_row.id] = new_row
            active_count += 1
            pushed.append(new_row.id)
        elif existing.deleted_at is not None:
            conflicts.append(
                {
                    "budget_id": existing.id,
                    "name": existing.name,
                    "code": "DELETED_ON_SERVER",
                    "client_version": base_rev,
                    "server_version": existing.version,
                    "server_updated_at": existing.updated_at.isoformat(),
                    "server_updated_by": existing.updated_by_email or existing.updated_by_user_id,
                    "server_deleted_at": existing.deleted_at.isoformat(),
                    "server_budget": _serialize_budget(existing, include_payload=True),
                }
            )
        else:
            if base_rev == existing.version and can_write:
                existing.name = item.name.strip()
                existing.uf = item.uf.strip().upper()
                existing.default_source_key = item.default_source_key.strip()
                existing.default_regime = item.default_regime.strip()
                existing.version += 1
                existing.payload_json = _encode_budget_payload_checked(item.payload)
                existing.updated_by_user_id = ctx.user.id
                existing.updated_by_email = ctx.user.email
                existing.updated_at = utcnow()
                d_tot, b_tot = sync_budget_normalized_tables(db, existing)
                _create_internal_revision(
                    db,
                    budget=existing,
                    user_id=ctx.user.id,
                    source="AUTO_SYNC",
                    label=f"Sincronização automática (v{existing.version})",
                    total_direct=d_tot,
                    total_with_bdi=b_tot,
                )
                pushed.append(existing.id)
            elif base_rev != existing.version:
                conflicts.append(
                    {
                        "budget_id": existing.id,
                        "name": existing.name,
                        "code": "VERSION_CONFLICT",
                        "client_version": base_rev,
                        "server_version": existing.version,
                        "server_updated_at": existing.updated_at.isoformat(),
                        "server_updated_by": existing.updated_by_email or existing.updated_by_user_id,
                        "server_budget": _serialize_budget(existing, include_payload=True),
                    }
                )

    active_rows = [r for r in by_id.values() if r.deleted_at is None]
    deleted_rows = [r for r in by_id.values() if r.deleted_at is not None]

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_SYNC",
        resource_type="budget",
        resource_id=None,
        details={
            "pushed": len(pushed),
            "deleted": len(deleted_propagated),
            "conflicts": len(conflicts),
            "total_cloud": len(active_rows),
        },
        ip_address=ctx.ip_address,
    )

    response_body: dict[str, Any] = {
        "pushed_ids": pushed,
        "deleted_ids": deleted_propagated,
        "conflicts": conflicts,
        "synced_at": utcnow().isoformat(),
        "budgets": [_serialize_budget(r, include_payload=True) for r in active_rows],
    }
    if body.include_deleted:
        response_body["deleted_budgets"] = [
            {
                "id": r.id,
                "name": r.name,
                "version": r.version,
                "deleted_at": r.deleted_at.isoformat() if r.deleted_at else None,
                "updated_at": r.updated_at.isoformat(),
            }
            for r in deleted_rows
        ]

    _store_idempotency(
        db,
        org_id=ctx.organization.id,
        key=idem_key,
        operation="budget_sync",
        resource_id=None,
        response_status=200,
        response_body=response_body,
    )
    if can_write and body.budgets:
        _finish_storage_check(db, ctx.organization.id, storage_before)
    db.commit()
    return response_body


@router.get("/{budget_id}")
def get_budget(
    budget_id: str,
    include_deleted: bool = Query(False),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:read")
    filters = [
        CloudBudget.id == budget_id,
        CloudBudget.organization_id == ctx.organization.id,
    ]
    if not include_deleted:
        filters.append(CloudBudget.deleted_at.is_(None))
    row = db.execute(select(CloudBudget).where(*filters)).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")
    return _serialize_budget(row, include_payload=True)


@router.put("/{budget_id}/upsert")
def upsert_budget(
    budget_id: str,
    body: BudgetUpsertInput,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Upsert idempotente por UUID do cliente com detecção de conflito 409 via base_revision."""
    require_role_permission(ctx.membership.role, "budget:write")
    require_active_subscription(ctx.organization, settings)

    idem_key = _resolve_idempotency_key(idempotency_key, body.idempotency_key)
    cached = _lookup_idempotency(db, ctx.organization.id, idem_key)
    if cached is not None:
        return JSONResponse(status_code=cached.response_status, content=json.loads(cached.response_json))
    storage_before = _begin_storage_check(db, ctx.organization.id)

    row = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
        )
    ).scalar_one_or_none()

    if row is None:
        if _budget_id_owned_by_other_org(db, budget_id, ctx.organization.id):
            raise HTTPException(status_code=409, detail="Este identificador de orçamento não pode ser usado nesta organização.")
        active_count = db.execute(
            select(func.count(CloudBudget.id)).where(
                CloudBudget.organization_id == ctx.organization.id,
                CloudBudget.deleted_at.is_(None),
            )
        ).scalar_one()
        enforce_budget_quota(ctx.organization.plan_key, active_count)

        row = CloudBudget(
            id=budget_id,
            organization_id=ctx.organization.id,
            name=body.name.strip(),
            uf=body.uf.strip().upper(),
            default_source_key=body.default_source_key.strip(),
            default_regime=body.default_regime.strip(),
            version=1,
            payload_json=_encode_budget_payload_checked(body.payload),
            updated_by_user_id=ctx.user.id,
            updated_by_email=ctx.user.email,
        )
        db.add(row)
        db.flush()
        d_tot, b_tot = sync_budget_normalized_tables(db, row)
        _create_internal_revision(
            db,
            budget=row,
            user_id=ctx.user.id,
            source="AUTO_SYNC",
            label="Versão inicial (v1)",
            total_direct=d_tot,
            total_with_bdi=b_tot,
        )
        serialized = _serialize_budget(row)
        _store_idempotency(
            db,
            org_id=ctx.organization.id,
            key=idem_key,
            operation="budget_upsert",
            resource_id=row.id,
            response_status=200,
            response_body=serialized,
        )
        _finish_storage_check(db, ctx.organization.id, storage_before)
        db.commit()
        return serialized

    if row.deleted_at is not None and not body.force:
        return _conflict_response(row, body.base_revision, code="DELETED_ON_SERVER")

    if body.base_revision != row.version and not body.force:
        return _conflict_response(row, body.base_revision, code="VERSION_CONFLICT")

    if body.force and (body.base_revision != row.version or row.deleted_at is not None):
        d_old, b_old = sync_budget_normalized_tables(db, row)
        _create_internal_revision(
            db,
            budget=row,
            user_id=ctx.user.id,
            source="CONFLICT_BACKUP",
            label=f"Backup de conflito (v{row.version} do servidor)",
            notes=f"Substituído por resolução de conflito (manter local) de {ctx.user.email}.",
            total_direct=d_old,
            total_with_bdi=b_old,
        )

    row.name = body.name.strip()
    row.uf = body.uf.strip().upper()
    row.default_source_key = body.default_source_key.strip()
    row.default_regime = body.default_regime.strip()
    row.deleted_at = None
    row.version += 1
    row.payload_json = _encode_budget_payload_checked(body.payload)
    row.updated_by_user_id = ctx.user.id
    row.updated_by_email = ctx.user.email
    row.updated_at = utcnow()
    d_tot, b_tot = sync_budget_normalized_tables(db, row)
    _create_internal_revision(
        db,
        budget=row,
        user_id=ctx.user.id,
        source="AUTO_SYNC",
        label=f"Salvamento sincronizado (v{row.version})",
        total_direct=d_tot,
        total_with_bdi=b_tot,
    )
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_UPSERT",
        resource_type="budget",
        resource_id=row.id,
        details={"name": row.name, "version": row.version, "force": body.force},
        ip_address=ctx.ip_address,
    )
    serialized = _serialize_budget(row)
    _store_idempotency(
        db,
        org_id=ctx.organization.id,
        key=idem_key,
        operation="budget_upsert",
        resource_id=row.id,
        response_status=200,
        response_body=serialized,
    )
    _finish_storage_check(db, ctx.organization.id, storage_before)
    db.commit()
    return serialized


@router.put("/{budget_id}")
def update_budget(
    budget_id: str,
    body: BudgetUpdateInput,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_role_permission(ctx.membership.role, "budget:write")
    require_active_subscription(ctx.organization, settings)

    idem_key = _resolve_idempotency_key(idempotency_key, body.idempotency_key)
    cached = _lookup_idempotency(db, ctx.organization.id, idem_key)
    if cached is not None:
        return JSONResponse(status_code=cached.response_status, content=json.loads(cached.response_json))
    storage_before = _begin_storage_check(db, ctx.organization.id)

    row = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")

    expected_rev = body.base_revision if body.base_revision is not None else (body.version or 0)
    if expected_rev != row.version and not body.force:
        return _conflict_response(row, expected_rev, code="VERSION_CONFLICT")

    if body.force and expected_rev != row.version:
        d_old, b_old = sync_budget_normalized_tables(db, row)
        _create_internal_revision(
            db,
            budget=row,
            user_id=ctx.user.id,
            source="CONFLICT_BACKUP",
            label=f"Backup de conflito (v{row.version})",
            total_direct=d_old,
            total_with_bdi=b_old,
        )

    row.name = body.name.strip()
    row.uf = body.uf.strip().upper()
    row.default_source_key = body.default_source_key.strip()
    row.default_regime = body.default_regime.strip()
    row.version += 1
    row.payload_json = _encode_budget_payload_checked(body.payload)
    row.updated_by_user_id = ctx.user.id
    row.updated_by_email = ctx.user.email
    row.updated_at = utcnow()
    d_tot, b_tot = sync_budget_normalized_tables(db, row)
    _create_internal_revision(
        db,
        budget=row,
        user_id=ctx.user.id,
        source="AUTO_SYNC",
        label=f"Atualização (v{row.version})",
        total_direct=d_tot,
        total_with_bdi=b_tot,
    )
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
    serialized = _serialize_budget(row)
    _store_idempotency(
        db,
        org_id=ctx.organization.id,
        key=idem_key,
        operation="budget_update",
        resource_id=row.id,
        response_status=200,
        response_body=serialized,
    )
    _finish_storage_check(db, ctx.organization.id, storage_before)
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
    row.version += 1
    row.updated_at = utcnow()
    row.updated_by_user_id = ctx.user.id
    row.updated_by_email = ctx.user.email
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_DELETE",
        resource_type="budget",
        resource_id=row.id,
        details={"name": row.name, "soft_delete": True},
        ip_address=ctx.ip_address,
    )
    db.commit()


@router.post("/{budget_id}/restore")
def restore_budget(
    budget_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Restaura um orçamento da lixeira (limpa deleted_at e incrementa versão)."""
    require_role_permission(ctx.membership.role, "budget:write")
    require_active_subscription(ctx.organization, settings)
    row = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_not(None),
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado na lixeira.")

    active_count = db.execute(
        select(func.count(CloudBudget.id)).where(
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one()
    enforce_budget_quota(ctx.organization.plan_key, active_count)

    row.deleted_at = None
    row.version += 1
    row.updated_at = utcnow()
    row.updated_by_user_id = ctx.user.id
    row.updated_by_email = ctx.user.email
    sync_budget_normalized_tables(db, row)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_RESTORE",
        resource_type="budget",
        resource_id=row.id,
        details={"name": row.name, "version": row.version},
        ip_address=ctx.ip_address,
    )
    db.commit()
    db.refresh(row)
    return _serialize_budget(row)


@router.delete("/{budget_id}/purge", status_code=status.HTTP_204_NO_CONTENT)
def purge_budget(
    budget_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    """Remove permanentemente um orçamento (da lixeira) e suas tabelas associadas."""
    require_role_permission(ctx.membership.role, "budget:delete")
    row = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")
    if row.deleted_at is None:
        raise HTTPException(
            status_code=400,
            detail="Mova o orçamento para a lixeira antes de realizar a exclusão definitiva.",
        )

    db.execute(
        delete(BudgetItem).where(
            BudgetItem.organization_id == ctx.organization.id,
            BudgetItem.budget_id == budget_id,
        )
    )
    db.execute(
        delete(BudgetStage).where(
            BudgetStage.organization_id == ctx.organization.id,
            BudgetStage.budget_id == budget_id,
        )
    )
    db.execute(
        delete(BudgetRevision).where(
            BudgetRevision.organization_id == ctx.organization.id,
            BudgetRevision.budget_id == budget_id,
        )
    )
    name = row.name
    db.delete(row)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_PURGE",
        resource_type="budget",
        resource_id=budget_id,
        details={"name": name, "permanent": True},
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


@router.get("/{budget_id}/revisions/{revision_id}")
def get_budget_revision(
    budget_id: str,
    revision_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:read")
    rev = db.execute(
        select(BudgetRevision).where(
            BudgetRevision.id == revision_id,
            BudgetRevision.budget_id == budget_id,
            BudgetRevision.organization_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    if rev is None:
        raise HTTPException(status_code=404, detail="Revisão não encontrada.")
    return _serialize_revision(rev, include_payload=True)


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
    storage_before = _begin_storage_check(db, ctx.organization.id)
    budget = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if budget is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")

    manual_count = db.execute(
        select(func.count(BudgetRevision.id)).where(
            BudgetRevision.organization_id == ctx.organization.id,
            BudgetRevision.budget_id == budget_id,
            BudgetRevision.source == "MANUAL",
        )
    ).scalar_one()

    rev_code = (body.revision_code or f"R{int(manual_count):02d}").strip().upper()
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

    try:
        payload_dict = json.loads(budget.payload_json)
    except (ValueError, TypeError):
        payload_dict = {}
    t_direct = _to_decimal(stage_totals[0])
    t_bdi = _to_decimal(stage_totals[1])

    rev = BudgetRevision(
        organization_id=ctx.organization.id,
        budget_id=budget.id,
        revision_code=rev_code,
        version=budget.version,
        source="MANUAL",
        label=body.label.strip() or f"Revisão {rev_code}",
        notes=body.notes.strip(),
        summary_json=json.dumps(_summarize_payload(payload_dict, t_direct, t_bdi), ensure_ascii=False),
        total_direct=t_direct,
        total_with_bdi=t_bdi,
        payload_json=_compress_json_text(budget.payload_json),
        created_by=ctx.user.id,
    )
    db.add(rev)
    db.flush()
    _prune_budget_revisions(db, ctx.organization.id, budget.id)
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
    _finish_storage_check(db, ctx.organization.id, storage_before)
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


@router.post("/{budget_id}/revisions/{revision_id}/restore")
def restore_budget_revision(
    budget_id: str,
    revision_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Restaura um orçamento para o estado de uma revisão anterior (salvando snapshot PRE_RESTORE)."""
    require_role_permission(ctx.membership.role, "budget:write")
    require_active_subscription(ctx.organization, settings)
    storage_before = _begin_storage_check(db, ctx.organization.id)

    budget = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if budget is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")

    rev = db.execute(
        select(BudgetRevision).where(
            BudgetRevision.id == revision_id,
            BudgetRevision.budget_id == budget_id,
            BudgetRevision.organization_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    if rev is None:
        raise HTTPException(status_code=404, detail="Revisão não encontrada.")

    # Salva estado atual antes de restaurar
    d_old, b_old = sync_budget_normalized_tables(db, budget)
    _create_internal_revision(
        db,
        budget=budget,
        user_id=ctx.user.id,
        source="PRE_RESTORE",
        label=f"Snapshot pré-restauração (v{budget.version} -> {rev.revision_code})",
        total_direct=d_old,
        total_with_bdi=b_old,
    )

    restored_raw = _decompress_json_text(rev.payload_json)
    restored_payload = json.loads(restored_raw)
    budget.payload_json = restored_raw
    if isinstance(restored_payload, dict) and restored_payload.get("name"):
        budget.name = str(restored_payload["name"]).strip()[:255]
    budget.version += 1
    budget.updated_at = utcnow()
    budget.updated_by_user_id = ctx.user.id
    budget.updated_by_email = ctx.user.email
    sync_budget_normalized_tables(db, budget)

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_REVISION_RESTORE",
        resource_type="budget",
        resource_id=budget.id,
        details={"restored_revision_id": rev.id, "revision_code": rev.revision_code, "new_version": budget.version},
        ip_address=ctx.ip_address,
    )
    _finish_storage_check(db, ctx.organization.id, storage_before)
    db.commit()
    db.refresh(budget)
    return _serialize_budget(budget)
