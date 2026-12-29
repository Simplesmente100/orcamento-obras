"""Fila assíncrona de jobs sobre Redis (LPUSH/BRPOP) com fallback inline para dev/testes (Sprint B3 #19/#20)."""
from __future__ import annotations

import argparse
import csv
import io
import json
import logging
import re
import signal
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

# Garante importação de 'app.*' quando executado via python -m worker.queue
BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import Settings, load_settings  # noqa: E402
from app.database import build_engine, build_session_factory  # noqa: E402
from app.models import BackgroundJob, BudgetItem, BudgetStage, CloudBudget, MediaAsset, Organization, utcnow  # noqa: E402
from app.plans import enforce_budget_quota  # noqa: E402
from app.routers.budgets import (  # noqa: E402
    _begin_storage_check,
    _encode_budget_payload_checked,
    _extract_bdi_multiplier,
    _finish_storage_check,
    compute_item_bdi_totals_from_payload,
    sync_budget_normalized_tables,
)
from app.storage import MediaStorage  # noqa: E402
from app.webhooks_service import dispatch_outbound_webhook  # noqa: E402

logger = logging.getLogger("orcaobras.worker.queue")

JOB_QUEUE_KEY = "orcaobras:jobs"


def _to_decimal(val: Any, default: str = "0") -> Decimal:
    if val is None or val == "":
        return Decimal(default)
    if isinstance(val, Decimal):
        return val
    s = str(val).strip()
    # Normaliza formato brasileiro (1.234,56 -> 1234.56) quando há vírgula
    if "," in s and "." in s:
        s = s.replace(".", "").replace(",", ".")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        return Decimal(s)
    except (InvalidOperation, ValueError):
        return Decimal(default)


def _escape_spreadsheet_cell(val: Any) -> Any:
    """S7: Neutraliza injeção de fórmulas em CSV/XLSX (células iniciadas com =, +, -, @, tab ou CR)."""
    if not isinstance(val, str) or not val:
        return val
    stripped = val.lstrip(" \t\r\n")
    if stripped and stripped[0] in ("=", "+", "-", "@") or val[0] in ("\t", "\r"):
        return f"'{val}"
    return val


def _resolve_item_bdi_total(
    it: BudgetItem,
    bdi_mult: Decimal,
    item_bdi_totals: dict[tuple[str, str, str], list[Decimal]] | None,
) -> Decimal:
    if item_bdi_totals is not None:
        bucket = item_bdi_totals.get((it.stage_code, it.item_code, it.description))
        if bucket:
            return bucket.pop(0).quantize(Decimal("0.01"))
    return (it.total_price * bdi_mult).quantize(Decimal("0.01"))


def _safe_filename(text: str, ext: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", text or "orcamento").strip("_")[:64] or "orcamento"
    return f"{slug}.{ext}"


def _build_xlsx_bytes(
    budget: CloudBudget,
    stages: list[BudgetStage],
    items: list[BudgetItem],
    bdi_mult: Decimal,
    include_bdi: bool,
    item_bdi_totals: dict[tuple[str, str, str], list[Decimal]] | None = None,
) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    wb = Workbook()

    header_fill = PatternFill(start_color="1E3A5F", end_color="1E3A5F", fill_type="solid")
    header_font = Font(color="FFFFFF", bold=True, size=11)
    bold_font = Font(bold=True, size=11)

    total_direct = sum((s.total_direct for s in stages), Decimal("0"))
    total_with_bdi = sum((s.total_with_bdi for s in stages), Decimal("0"))
    if not stages and items:
        total_direct = sum((it.total_price for it in items), Decimal("0"))
        total_with_bdi = (total_direct * bdi_mult).quantize(Decimal("0.0001"))

    bdi_pct = ((bdi_mult - Decimal("1")) * Decimal("100")).quantize(Decimal("0.01"))

    # Aba 1: Capa
    ws_capa = wb.active
    ws_capa.title = "Capa"
    capa_rows = [
        ("OrçaObras Pro — Pacote Orçamentário", ""),
        ("Obra / Orçamento", budget.name),
        ("Código do Orçamento", budget.id),
        ("UF", budget.uf),
        ("Base Padrão", budget.default_source_key),
        ("Regime de Encargos", budget.default_regime),
        ("Versão", budget.version),
        ("BDI Aplicado (%)", float(bdi_pct) if include_bdi else 0.0),
        ("Total Custo Direto (R$)", float(total_direct)),
        ("Total com BDI (R$)", float(total_with_bdi if include_bdi else total_direct)),
        ("Quantidade de Etapas", len(stages)),
        ("Quantidade de Itens", len(items)),
        ("Gerado em (UTC)", utcnow().isoformat()),
    ]
    for r_idx, (k, v) in enumerate(capa_rows, start=1):
        c1 = ws_capa.cell(row=r_idx, column=1, value=_escape_spreadsheet_cell(k))
        c2 = ws_capa.cell(row=r_idx, column=2, value=_escape_spreadsheet_cell(v))
        if r_idx == 1:
            c1.fill = header_fill
            c1.font = header_font
            c2.fill = header_fill
        else:
            c1.font = bold_font
    ws_capa.column_dimensions["A"].width = 32
    ws_capa.column_dimensions["B"].width = 48

    # Aba 2: Planilha Orçamentária
    ws_plan = wb.create_sheet("Planilha Orçamentária")
    plan_headers = [
        "Etapa",
        "Código",
        "Fonte",
        "Descrição",
        "Unid.",
        "Quantidade",
        "Preço Unit. (R$)",
        "Total Direto (R$)",
    ]
    if include_bdi:
        plan_headers.append("Total c/ BDI (R$)")

    for col_idx, title in enumerate(plan_headers, start=1):
        cell = ws_plan.cell(row=1, column=col_idx, value=title)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center")

    for r_idx, it in enumerate(items, start=2):
        ws_plan.cell(row=r_idx, column=1, value=_escape_spreadsheet_cell(it.stage_code))
        ws_plan.cell(row=r_idx, column=2, value=_escape_spreadsheet_cell(it.item_code))
        ws_plan.cell(row=r_idx, column=3, value=_escape_spreadsheet_cell(it.source_key))
        ws_plan.cell(row=r_idx, column=4, value=_escape_spreadsheet_cell(it.description))
        ws_plan.cell(row=r_idx, column=5, value=_escape_spreadsheet_cell(it.unit))
        ws_plan.cell(row=r_idx, column=6, value=float(it.quantity))
        ws_plan.cell(row=r_idx, column=7, value=float(it.unit_price))
        ws_plan.cell(row=r_idx, column=8, value=float(it.total_price))
        if include_bdi:
            ws_plan.cell(row=r_idx, column=9, value=float(_resolve_item_bdi_total(it, bdi_mult, item_bdi_totals)))

    # Aba 3: Resumo de Etapas
    ws_res = wb.create_sheet("Resumo de Etapas")
    res_headers = ["Código", "Etapa", "Total Direto (R$)"]
    if include_bdi:
        res_headers.append("Total c/ BDI (R$)")
    for col_idx, title in enumerate(res_headers, start=1):
        cell = ws_res.cell(row=1, column=col_idx, value=title)
        cell.fill = header_fill
        cell.font = header_font

    for r_idx, st in enumerate(stages, start=2):
        ws_res.cell(row=r_idx, column=1, value=_escape_spreadsheet_cell(st.stage_code))
        ws_res.cell(row=r_idx, column=2, value=_escape_spreadsheet_cell(st.name))
        ws_res.cell(row=r_idx, column=3, value=float(st.total_direct))
        if include_bdi:
            ws_res.cell(row=r_idx, column=4, value=float(st.total_with_bdi))

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _run_export_budget(
    db: Session,
    job: BackgroundJob,
    payload: dict[str, Any],
    storage: MediaStorage,
) -> dict[str, Any]:
    budget_id = str(payload.get("budget_id") or "").strip()
    fmt = str(payload.get("format") or "xlsx").strip().lower()
    include_bdi = bool(payload.get("include_bdi", True))

    if fmt not in ("xlsx", "csv", "json"):
        raise ValueError(f"Formato de exportação não suportado: {fmt}")

    budget = db.execute(
        select(CloudBudget).where(
            CloudBudget.organization_id == job.organization_id,
            CloudBudget.id == budget_id,
        )
    ).scalar_one_or_none()
    if budget is None:
        raise ValueError(f"Orçamento '{budget_id}' não encontrado na organização.")

    stages = (
        db.execute(
            select(BudgetStage)
            .where(
                BudgetStage.organization_id == job.organization_id,
                BudgetStage.budget_id == budget.id,
            )
            .order_by(BudgetStage.sort_order.asc(), BudgetStage.stage_code.asc())
        )
        .scalars()
        .all()
    )
    items = (
        db.execute(
            select(BudgetItem)
            .where(
                BudgetItem.organization_id == job.organization_id,
                BudgetItem.budget_id == budget.id,
            )
            .order_by(BudgetItem.stage_code.asc(), BudgetItem.id.asc())
        )
        .scalars()
        .all()
    )

    try:
        budget_payload = json.loads(budget.payload_json or "{}")
    except json.JSONDecodeError:
        budget_payload = {}
    bdi_mult = _extract_bdi_multiplier(budget_payload) if include_bdi else Decimal("1")
    item_bdi_totals = compute_item_bdi_totals_from_payload(budget_payload) if include_bdi else None

    if fmt == "xlsx":
        data = _build_xlsx_bytes(budget, stages, items, bdi_mult, include_bdi, item_bdi_totals)
        content_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    elif fmt == "csv":
        out = io.StringIO()
        writer = csv.writer(out, delimiter=";")
        headers = ["etapa", "codigo", "fonte", "descricao", "unidade", "quantidade", "preco_unitario", "total_direto"]
        if include_bdi:
            headers.append("total_com_bdi")
        writer.writerow(headers)
        for it in items:
            row = [
                _escape_spreadsheet_cell(it.stage_code),
                _escape_spreadsheet_cell(it.item_code),
                _escape_spreadsheet_cell(it.source_key),
                _escape_spreadsheet_cell(it.description),
                _escape_spreadsheet_cell(it.unit),
                str(it.quantity),
                str(it.unit_price),
                str(it.total_price),
            ]
            if include_bdi:
                row.append(str(_resolve_item_bdi_total(it, bdi_mult, item_bdi_totals)))
            writer.writerow(row)
        data = out.getvalue().encode("utf-8-sig")
        content_type = "text/csv; charset=utf-8"
    else:
        total_direct = sum((s.total_direct for s in stages), Decimal("0"))
        total_with_bdi = sum((s.total_with_bdi for s in stages), Decimal("0"))
        doc = {
            "budget": {
                "id": budget.id,
                "name": budget.name,
                "uf": budget.uf,
                "default_source_key": budget.default_source_key,
                "default_regime": budget.default_regime,
                "version": budget.version,
                "include_bdi": include_bdi,
                "total_direct": str(total_direct),
                "total_with_bdi": str(total_with_bdi if include_bdi else total_direct),
            },
            "stages": [
                {
                    "stage_code": s.stage_code,
                    "name": s.name,
                    "total_direct": str(s.total_direct),
                    "total_with_bdi": str(s.total_with_bdi if include_bdi else s.total_direct),
                }
                for s in stages
            ],
            "items": [
                {
                    "stage_code": it.stage_code,
                    "item_code": it.item_code,
                    "source_key": it.source_key,
                    "description": it.description,
                    "unit": it.unit,
                    "quantity": str(it.quantity),
                    "unit_price": str(it.unit_price),
                    "total_price": str(it.total_price),
                    "total_with_bdi": str(_resolve_item_bdi_total(it, bdi_mult, item_bdi_totals))
                    if include_bdi
                    else str(it.total_price),
                }
                for it in items
            ],
        }
        data = json.dumps(doc, ensure_ascii=False, indent=2).encode("utf-8")
        content_type = "application/json; charset=utf-8"

    filename = _safe_filename(f"{budget.name}_v{budget.version}", fmt)
    asset_id = str(uuid4())
    storage_key = f"org/{job.organization_id}/exports/{asset_id}_{filename}"
    storage.put_object(storage_key, data, content_type)

    asset = MediaAsset(
        id=asset_id,
        org_id=job.organization_id,
        budget_id=budget.id,
        rdo_id=None,
        storage_key=storage_key,
        filename=filename,
        content_type=content_type,
        size_bytes=len(data),
        created_by=job.created_by,
    )
    db.add(asset)
    db.flush()

    job.result_media_id = asset.id
    return {
        "media_id": asset.id,
        "download_url": f"/api/v1/media/{asset.id}",
        "filename": filename,
        "format": fmt,
        "size_bytes": len(data),
        "budget_id": budget.id,
    }


def _parse_csv_budget(content: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    text = (content or "").strip()
    if not text:
        raise ValueError("Conteúdo CSV vazio.")

    first_line = text.splitlines()[0]
    if "\t" in first_line or "	" in first_line:
        delim = "	"
    elif first_line.count(";") >= first_line.count(","):
        delim = ";"
    else:
        delim = ","

    reader = csv.DictReader(io.StringIO(text), delimiter=delim)
    if not reader.fieldnames:
        raise ValueError("Cabeçalho CSV ausente.")

    stages_map: dict[str, dict[str, Any]] = {}
    items: list[dict[str, Any]] = []

    for idx, raw_row in enumerate(reader, start=1):
        row = {(k or "").strip().lower(): (v or "").strip() for k, v in raw_row.items()}
        etapa_raw = row.get("etapa") or row.get("stage") or row.get("stage_code") or "01"
        codigo = row.get("codigo") or row.get("code") or row.get("item_code") or f"ITEM-{idx:03d}"
        descricao = row.get("descricao") or row.get("description") or row.get("nome") or ""
        unidade = row.get("unidade") or row.get("unit") or "UN"
        qty = _to_decimal(row.get("quantidade") or row.get("qty") or row.get("quantity") or "0")
        unit_price = _to_decimal(
            row.get("preco_unitario")
            or row.get("unit_price")
            or row.get("preco")
            or row.get("valor_unitario")
            or "0"
        )
        if not descricao:
            continue

        # Permite etapa no formato "01 - Serviços Preliminares" ou "01"
        if " - " in etapa_raw:
            st_code, st_name = [p.strip() for p in etapa_raw.split(" - ", 1)]
        else:
            st_code = etapa_raw[:64]
            st_name = f"Etapa {st_code}"

        if st_code not in stages_map:
            stages_map[st_code] = {
                "stage_code": st_code,
                "name": st_name,
                "sort_order": len(stages_map),
            }

        items.append(
            {
                "stage_code": st_code,
                "item_code": codigo,
                "source_key": row.get("fonte") or row.get("source_key") or "importado",
                "description": descricao,
                "unit": unidade,
                "quantity": float(qty),
                "unit_price": float(unit_price),
                "total_price": float((qty * unit_price).quantize(Decimal("0.0001"))),
            }
        )

    if not items:
        raise ValueError("Nenhum item válido encontrado no CSV de importação.")

    return list(stages_map.values()), items


def _run_import_budget(
    db: Session,
    job: BackgroundJob,
    payload: dict[str, Any],
) -> dict[str, Any]:
    title = str(payload.get("title") or "Orçamento Importado").strip()[:255]
    fmt = str(payload.get("format") or "csv").strip().lower()
    content = payload.get("content")
    uf = str(payload.get("uf") or "CE").strip().upper()[:10]
    source_key = str(payload.get("default_source_key") or "sinapi").strip()[:64]
    regime = str(payload.get("default_regime") or "SEM_DESONERACAO").strip()[:32]
    bdi_percent = _to_decimal(payload.get("bdi_percent", "25"))

    if fmt not in ("csv", "json"):
        raise ValueError(f"Formato de importação não suportado: {fmt}")

    org = db.get(Organization, job.organization_id)
    if org is None:
        raise ValueError("Organização não encontrada.")

    current_count = db.execute(
        select(func.count()).select_from(CloudBudget).where(CloudBudget.organization_id == org.id)
    ).scalar_one()
    enforce_budget_quota(org.plan_key, current_count)

    if fmt == "csv":
        if not isinstance(content, str):
            raise ValueError("Conteúdo CSV deve ser texto.")
        stages_list, items_list = _parse_csv_budget(content)
        budget_payload: dict[str, Any] = {
            "bdi_percent": float(bdi_percent),
            "stages": stages_list,
            "items": items_list,
        }
    else:
        if isinstance(content, str):
            try:
                parsed = json.loads(content)
            except json.JSONDecodeError as exc:
                raise ValueError(f"JSON de importação inválido: {exc}") from exc
        elif isinstance(content, dict):
            parsed = content
        else:
            raise ValueError("Conteúdo JSON deve ser objeto ou string JSON.")

        if not isinstance(parsed, dict):
            raise ValueError("JSON de importação deve ser um objeto com 'stages' e/ou 'items'.")
        if not parsed.get("items") and not parsed.get("stages"):
            raise ValueError("JSON de importação não contém 'stages' nem 'items'.")
        budget_payload = parsed
        if "bdi_percent" not in budget_payload and "bdiPercent" not in budget_payload:
            budget_payload["bdi_percent"] = float(bdi_percent)

    storage_before = _begin_storage_check(db, org.id)
    budget_id = f"imp-{uuid4().hex[:12]}"
    budget = CloudBudget(
        id=budget_id,
        organization_id=org.id,
        name=title,
        uf=uf,
        default_source_key=source_key,
        default_regime=regime,
        version=1,
        payload_json=_encode_budget_payload_checked(budget_payload),
        updated_by_user_id=job.created_by,
    )
    db.add(budget)
    db.flush()
    _finish_storage_check(db, org.id, storage_before)

    total_direct, total_with_bdi = sync_budget_normalized_tables(db, budget)
    db.flush()

    stages_count = db.execute(
        select(func.count())
        .select_from(BudgetStage)
        .where(BudgetStage.organization_id == org.id, BudgetStage.budget_id == budget.id)
    ).scalar_one()
    items_count = db.execute(
        select(func.count())
        .select_from(BudgetItem)
        .where(BudgetItem.organization_id == org.id, BudgetItem.budget_id == budget.id)
    ).scalar_one()

    return {
        "budget_id": budget.id,
        "title": budget.name,
        "stages_count": int(stages_count),
        "items_count": int(items_count),
        "total_direct": str(total_direct),
        "total_with_bdi": str(total_with_bdi),
    }


def execute_job(
    db: Session,
    job_id: str,
    storage: MediaStorage,
    settings: Settings | None = None,
) -> BackgroundJob:
    """Executa um BackgroundJob persistido, atualizando status, resultado e disparando webhook."""
    job = db.get(BackgroundJob, job_id)
    if job is None:
        raise ValueError(f"Job '{job_id}' não encontrado.")

    job.status = "RUNNING"
    job.started_at = utcnow()
    job.attempts = (job.attempts or 0) + 1
    job.error_message = None
    db.commit()

    try:
        payload = json.loads(job.payload_json or "{}")
        if job.job_type == "export_budget":
            result = _run_export_budget(db, job, payload, storage)
        elif job.job_type == "import_budget":
            result = _run_import_budget(db, job, payload)
        else:
            raise ValueError(f"Tipo de job desconhecido: {job.job_type}")

        job.result_json = json.dumps(result, ensure_ascii=False)
        job.status = "COMPLETED"
        job.finished_at = utcnow()
        db.commit()
        db.refresh(job)

        dispatch_outbound_webhook(
            db,
            job.organization_id,
            "job.completed",
            {
                "job_id": job.id,
                "job_type": job.job_type,
                "status": job.status,
                "result": result,
            },
            settings=settings,
        )
        return job
    except Exception as exc:
        db.rollback()
        job = db.get(BackgroundJob, job_id)
        if job is not None:
            job.status = "FAILED"
            job.error_message = str(exc)[:2000]
            job.finished_at = utcnow()
            db.commit()
            db.refresh(job)
        logger.warning("Job %s falhou: %s", job_id, exc)
        return job  # type: ignore[return-value]


def _get_redis_client(redis_url: str | None) -> Any | None:
    if not redis_url:
        return None
    try:
        import redis  # type: ignore

        client = redis.Redis.from_url(
            redis_url,
            decode_responses=True,
            socket_connect_timeout=2.0,
            socket_timeout=5.0,
        )
        client.ping()
        return client
    except Exception as exc:
        logger.warning("Redis indisponível para fila de jobs (%s); usando execução inline.", exc)
        return None


def enqueue_job(
    db: Session,
    job: BackgroundJob,
    storage: MediaStorage,
    settings: Settings,
) -> BackgroundJob:
    """Enfileira job no Redis (LPUSH orcaobras:jobs) ou executa inline se REDIS_URL não estiver configurado."""
    r = _get_redis_client(settings.redis_url)
    if r is not None:
        r.lpush(JOB_QUEUE_KEY, job.id)
        return job
    return execute_job(db, job.id, storage, settings=settings)


def run_worker_loop(once: bool = False, poll_timeout: int = 5) -> None:
    """Runner CLI do worker Redis (BRPOP orcaobras:jobs)."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    settings = load_settings()
    if not settings.redis_url:
        raise RuntimeError("REDIS_URL é obrigatório para executar worker.queue em modo daemon.")

    import redis  # type: ignore

    r = redis.Redis.from_url(settings.redis_url, decode_responses=True)
    r.ping()

    engine = build_engine(settings.database_url, pool_size=settings.db_pool_size, max_overflow=settings.db_max_overflow, pool_recycle=settings.db_pool_recycle, pool_timeout=settings.db_pool_timeout)
    session_factory = build_session_factory(engine)
    storage = MediaStorage(settings)

    running = True

    def _stop(_signum: int, _frame: Any) -> None:
        nonlocal running
        logger.info("Sinal de parada recebido; encerrando worker de jobs...")
        running = False

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    logger.info("Worker de jobs iniciado (fila=%s, storage=%s)", JOB_QUEUE_KEY, storage.mode)
    while running:
        item = r.brpop(JOB_QUEUE_KEY, timeout=poll_timeout)
        if item is None:
            if once:
                break
            continue
        _, job_id = item
        logger.info("Processando job %s...", job_id)
        db = session_factory()
        try:
            execute_job(db, job_id, storage, settings=settings)
        finally:
            db.close()
        if once:
            break


def main() -> None:
    parser = argparse.ArgumentParser(description="Worker assíncrono de jobs do OrçaObras Pro (Redis BRPOP).")
    parser.add_argument("--once", action="store_true", help="Processa no máximo um job (ou sai após timeout) e encerra.")
    parser.add_argument("--timeout", type=int, default=5, help="Timeout do BRPOP em segundos.")
    args = parser.parse_args()
    run_worker_loop(once=args.once, poll_timeout=args.timeout)


if __name__ == "__main__":
    main()
