"""Rotas de planos comerciais, assinaturas, checkout real Asaas e webhooks idempotentes."""
from __future__ import annotations

import hashlib
import hmac
import json
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..config import Settings
from ..deps import AuthContext, compute_trial_state, get_current_context, get_db, get_settings
from ..models import AuditLog, CloudBudget, Organization, OrganizationMember, WebhookEvent, utcnow
from ..plans import PLANS, get_plan, list_plans_dict, normalize_plan_key
from ..pricing import price_for
from ..security import require_role_permission

router = APIRouter(prefix="/api/v1/billing", tags=["billing"])


def select_payment_provider(payment_method: str, amount_brl: str | Decimal | float) -> str:
    """Gateway único de pagamento: cartão de crédito, Pix (qualquer valor) e boleto -> ASAAS."""
    return "ASAAS"


class CheckoutInput(BaseModel):
    plan_key: str = Field(..., pattern="^(PREMIUM|PRO|EMPRESA)$")
    billing_cycle: str = Field(default="MONTHLY", pattern="^(MONTHLY|ANNUAL)$")
    provider: str = Field(default="AUTO", pattern="^(AUTO|ASAAS)$")
    payment_method: str = Field(default="PIX", pattern="^(PIX|BOLETO|CREDIT_CARD)$")


def _record_webhook_idempotency(
    db: Session,
    *,
    provider: str,
    event_id: str,
    event_type: str,
    organization_id: str | None,
    raw_body: bytes,
) -> bool:
    """Retorna True se evento é novo e foi registrado; False se já foi processado (duplicata)."""
    existing = db.execute(
        select(WebhookEvent).where(
            WebhookEvent.provider == provider,
            WebhookEvent.event_id == event_id,
        )
    ).scalar_one_or_none()
    if existing is not None:
        return False

    row = WebhookEvent(
        provider=provider,
        event_id=event_id,
        event_type=event_type,
        organization_id=organization_id,
        payload_hash=hashlib.sha256(raw_body).hexdigest(),
    )
    db.add(row)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        return False
    return True


def _resolve_checkout_metadata(
    db: Session,
    org_id: str,
    *,
    fallback_plan: str | None = None,
    fallback_cycle: str | None = None,
) -> tuple[str, str]:
    """Deriva plan_key e billing_cycle do último checkout registrado da organização quando ausentes no webhook."""
    plan_key = normalize_plan_key(fallback_plan) if fallback_plan else ""
    billing_cycle = (fallback_cycle or "").upper()

    if plan_key in PLANS and billing_cycle in ("MONTHLY", "ANNUAL"):
        return plan_key, billing_cycle

    last_checkout = db.execute(
        select(AuditLog)
        .where(
            AuditLog.organization_id == org_id,
            AuditLog.action.in_(("BILLING_CHECKOUT_CREATED", "BILLING_CHECKOUT_SANDBOX")),
        )
        .order_by(AuditLog.created_at.desc())
    ).scalars().first()

    if last_checkout is not None:
        try:
            details = json.loads(last_checkout.details_json or "{}")
            cand = normalize_plan_key(str(details.get("plan_key", ""))) if details.get("plan_key") else ""
            if plan_key not in PLANS and cand in PLANS:
                plan_key = cand
            if billing_cycle not in ("MONTHLY", "ANNUAL") and str(details.get("billing_cycle", "")).upper() in (
                "MONTHLY",
                "ANNUAL",
            ):
                billing_cycle = str(details["billing_cycle"]).upper()
        except Exception:
            pass

    if plan_key not in PLANS:
        plan_key = "PREMIUM"
    if billing_cycle not in ("MONTHLY", "ANNUAL"):
        billing_cycle = "MONTHLY"
    return plan_key, billing_cycle


@router.get("/plans")
def get_plans():
    return {"plans": list_plans_dict()}


@router.get("/subscription")
def get_subscription(ctx: AuthContext = Depends(get_current_context), db: Session = Depends(get_db)):
    plan = get_plan(ctx.organization.plan_key)
    budget_count = db.execute(
        select(func.count(CloudBudget.id)).where(
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one()
    member_count = db.execute(
        select(func.count(OrganizationMember.id)).where(
            OrganizationMember.organization_id == ctx.organization.id
        )
    ).scalar_one()

    trial_state = compute_trial_state(ctx.organization)
    return {
        "organization_id": ctx.organization.id,
        "plan_key": plan.key,
        "plan_name": plan.name,
        "subscription_status": ctx.organization.subscription_status,
        "billing_provider": ctx.organization.billing_provider,
        "current_period_end": (
            ctx.organization.current_period_end.isoformat() if ctx.organization.current_period_end else None
        ),
        "trial_ends_at": trial_state["trial_ends_at"],
        "trial_days_remaining": trial_state["trial_days_remaining"],
        "trial_expired": trial_state["trial_expired"],
        "usage": {
            "budgets": budget_count,
            "max_budgets": plan.max_budgets,
            "members": member_count,
            "max_members": plan.max_members,
        },
    }


def _create_asaas_checkout(
    *,
    settings: Settings,
    org: Organization,
    user_email: str,
    plan_key: str,
    plan_name: str,
    billing_cycle: str,
    payment_method: str,
    amount_brl: str,
) -> tuple[str, str, str | None]:
    """Chama a API real do Asaas (v3) para criar cliente (se necessário) e assinatura/link de pagamento."""
    base_url = settings.asaas_api_url.rstrip("/")
    headers = {
        "access_token": settings.asaas_api_key or "",
        "Content-Type": "application/json",
    }

    customer_id = org.external_customer_id
    if not customer_id:
        cust_resp = httpx.post(
            f"{base_url}/customers",
            headers=headers,
            json={
                "name": org.name,
                "email": user_email,
                "cpfCnpj": org.cnpj or None,
                "externalReference": org.id,
            },
            timeout=15.0,
        )
        if cust_resp.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Falha ao criar cliente no Asaas ({cust_resp.status_code}).",
            )
        customer_id = str(cust_resp.json().get("id") or "")
        if not customer_id:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Resposta inválida do Asaas ao criar cliente.",
            )

    asaas_cycle = "YEARLY" if billing_cycle == "ANNUAL" else "MONTHLY"
    billing_type = payment_method if payment_method in ("PIX", "BOLETO", "CREDIT_CARD") else "PIX"
    sub_resp = httpx.post(
        f"{base_url}/subscriptions",
        headers=headers,
        json={
            "customer": customer_id,
            "billingType": billing_type,
            "value": float(Decimal(amount_brl)),
            "cycle": asaas_cycle,
            "description": f"OrçaObras Pro — Plano {plan_name} ({billing_cycle})",
            "externalReference": org.id,
        },
        timeout=15.0,
    )
    if sub_resp.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Falha ao criar assinatura no Asaas ({sub_resp.status_code}).",
        )
    sub_data = sub_resp.json()
    subscription_id = str(sub_data.get("id") or "")
    checkout_url = sub_data.get("invoiceUrl") or sub_data.get("paymentLink") or sub_data.get("url")
    if not subscription_id or not checkout_url:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Resposta do Asaas não retornou ID de assinatura ou URL de checkout.",
        )
    return customer_id, subscription_id, str(checkout_url)


@router.post("/checkout")
def create_checkout(
    body: CheckoutInput,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_role_permission(ctx.membership.role, "billing:manage")
    resolved_plan_key = normalize_plan_key(body.plan_key)
    plan = PLANS[resolved_plan_key]
    amount = f"{price_for(body.billing_cycle, body.payment_method):.2f}"
    resolved_provider = select_payment_provider(body.payment_method, amount)

    has_live_key = bool(settings.asaas_api_key)

    if not has_live_key:
        # Sprint B1 (#4): NUNCA ativar plano pago em produção sem credenciais do gateway!
        if settings.is_production or settings.orcaobras_env.strip().lower() != "dev":
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=(
                    "Gateway de cobrança Asaas não está configurado neste ambiente. "
                    "Configure ASAAS_API_KEY."
                ),
            )

        checkout_id = f"chk_{resolved_provider.lower()}_{uuid4().hex[:12]}"
        days = 365 if body.billing_cycle == "ANNUAL" else 30
        ctx.organization.plan_key = resolved_plan_key
        ctx.organization.subscription_status = "ACTIVE"
        ctx.organization.billing_provider = f"{resolved_provider}_SANDBOX"
        ctx.organization.external_subscription_id = checkout_id
        ctx.organization.current_period_end = utcnow() + timedelta(days=days)
        record_audit(
            db,
            organization_id=ctx.organization.id,
            user_id=ctx.user.id,
            user_email=ctx.user.email,
            action="BILLING_CHECKOUT_SANDBOX",
            resource_type="subscription",
            resource_id=checkout_id,
            details={
                "plan_key": resolved_plan_key,
                "billing_cycle": body.billing_cycle,
                "provider": resolved_provider,
                "payment_method": body.payment_method,
                "amount_brl": amount,
            },
            ip_address=ctx.ip_address,
        )
        db.commit()
        return {
            "mode": "sandbox",
            "provider": resolved_provider,
            "payment_method": body.payment_method,
            "checkout_id": checkout_id,
            "plan_key": resolved_plan_key,
            "amount_brl": amount,
            "status": "ACTIVE",
            "checkout_url": f"{settings.app_base_url}?checkout_sandbox={checkout_id}",
            "message": (
                f"Plano {plan.name} ativado em modo sandbox ({resolved_provider}). "
                "Configure ASAAS_API_KEY no servidor para cobrança real."
            ),
        }

    # Integração real com o Asaas via httpx
    customer_id, subscription_id, checkout_url = _create_asaas_checkout(
        settings=settings,
        org=ctx.organization,
        user_email=ctx.user.email,
        plan_key=resolved_plan_key,
        plan_name=plan.name,
        billing_cycle=body.billing_cycle,
        payment_method=body.payment_method,
        amount_brl=amount,
    )
    ctx.organization.external_customer_id = customer_id
    ctx.organization.external_subscription_id = subscription_id
    ctx.organization.billing_provider = "ASAAS"
    checkout_id = subscription_id

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BILLING_CHECKOUT_CREATED",
        resource_type="subscription",
        resource_id=checkout_id,
        details={
            "plan_key": resolved_plan_key,
            "billing_cycle": body.billing_cycle,
            "provider": resolved_provider,
            "amount_brl": amount,
        },
        ip_address=ctx.ip_address,
    )
    db.commit()
    return {
        "mode": "live",
        "provider": resolved_provider,
        "payment_method": body.payment_method,
        "checkout_id": checkout_id,
        "plan_key": resolved_plan_key,
        "amount_brl": amount,
        "status": "PENDING",
        "checkout_url": checkout_url,
    }


@router.post("/webhooks/asaas")
async def asaas_webhook(
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    token = request.headers.get("asaas-access-token") or ""
    if not hmac.compare_digest(token, settings.asaas_webhook_token):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token webhook Asaas inválido.")

    raw_body = await request.body()
    payload = json.loads(raw_body.decode("utf-8"))
    event = str(payload.get("event") or "")
    payment = payload.get("payment") or {}
    org_id = payment.get("externalReference") or payload.get("organization_id")

    event_id = str(
        payload.get("id")
        or f"{event}:{payment.get('id') or hashlib.sha256(raw_body).hexdigest()[:16]}"
    )

    if not _record_webhook_idempotency(
        db,
        provider="ASAAS",
        event_id=event_id,
        event_type=event or "UNKNOWN",
        organization_id=org_id,
        raw_body=raw_body,
    ):
        return {"status": "duplicate_ignored", "received": True, "event": event, "organization_updated": False}

    org = db.get(Organization, org_id) if org_id else None
    if org is not None:
        raw_cycle = payload.get("billing_cycle") or payment.get("cycle")
        if str(raw_cycle or "").upper() in ("YEARLY", "ANNUAL"):
            norm_cycle = "ANNUAL"
        elif str(raw_cycle or "").upper() == "MONTHLY":
            norm_cycle = "MONTHLY"
        else:
            norm_cycle = None

        plan_key, billing_cycle = _resolve_checkout_metadata(
            db,
            org.id,
            fallback_plan=payload.get("plan_key"),
            fallback_cycle=norm_cycle,
        )
        period_days = 365 if billing_cycle == "ANNUAL" else 30

        if event in ("PAYMENT_CONFIRMED", "PAYMENT_RECEIVED"):
            org.plan_key = plan_key
            org.subscription_status = "ACTIVE"
            org.billing_provider = "ASAAS"
            org.current_period_end = utcnow() + timedelta(days=period_days)
        elif event in ("PAYMENT_OVERDUE",):
            org.subscription_status = "PAST_DUE"
        elif event in ("SUBSCRIPTION_DELETED", "PAYMENT_REFUNDED"):
            org.subscription_status = "CANCELED"

        record_audit(
            db,
            organization_id=org.id,
            user_id=None,
            user_email="webhook@asaas.com",
            action=f"WEBHOOK_ASAAS_{event or 'EVENT'}",
            resource_type="subscription",
            resource_id=str(payment.get("id") or org.id),
            details={
                "event": event,
                "event_id": event_id,
                "plan_key": org.plan_key,
                "billing_cycle": billing_cycle,
                "status": org.subscription_status,
            },
        )
    db.commit()

    return {"received": True, "event": event, "organization_updated": org is not None}
