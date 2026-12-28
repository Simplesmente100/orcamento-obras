"""Rotinas de manutenção periódica: retenção de audit_logs por plano (Sprint B3 #22)."""
from __future__ import annotations

import argparse
import logging
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import load_settings  # noqa: E402
from app.database import build_engine, build_session_factory  # noqa: E402
from app.models import AuditLog, Organization  # noqa: E402
from app.plans import get_plan  # noqa: E402

logger = logging.getLogger("orcaobras.worker.maintenance")


def purge_expired_audit_logs(
    db: Session,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Expurga audit_logs além de PlanLimits.audit_retention_days de cada organização."""
    ref_now = now or datetime.now(UTC)
    if ref_now.tzinfo is None:
        ref_now = ref_now.replace(tzinfo=UTC)

    orgs = db.execute(select(Organization)).scalars().all()
    purged_total = 0
    by_org: dict[str, int] = {}

    for org in orgs:
        plan = get_plan(org.plan_key)
        retention_days = max(1, int(plan.audit_retention_days))
        cutoff = ref_now - timedelta(days=retention_days)
        res = db.execute(
            delete(AuditLog).where(
                AuditLog.organization_id == org.id,
                AuditLog.created_at < cutoff,
            )
        )
        deleted = int(res.rowcount or 0)
        if deleted > 0:
            by_org[org.id] = deleted
            purged_total += deleted

    db.commit()
    return {
        "purged_total": purged_total,
        "organizations_affected": len(by_org),
        "by_organization": by_org,
        "executed_at": ref_now.isoformat(),
    }


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    parser = argparse.ArgumentParser(description="Manutenção periódica do OrçaObras Pro.")
    parser.add_argument(
        "--purge-audit-logs",
        action="store_true",
        help="Remove registros de auditoria mais antigos que o período de retenção do plano.",
    )
    args = parser.parse_args()

    settings = load_settings()
    engine = build_engine(settings.database_url)
    session_factory = build_session_factory(engine)
    db = session_factory()
    try:
        if args.purge_audit_logs:
            summary = purge_expired_audit_logs(db)
            logger.info("Expurgo de audit_logs concluído: %s", summary)
        else:
            parser.print_help()
    finally:
        db.close()


if __name__ == "__main__":
    main()
