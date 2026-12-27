"""Rotas de planos comerciais, assinaturas, checkout e webhooks Asaas/Stripe."""
from __future__ import annotations

import hashlib
import hmac
import json
from datetime import timedelta
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..config import Settings
from ..deps import AuthContext, get_current_context, get_db, get_settings
from ..models import CloudBudget, Organization, OrganizationMember, utcnow
from ..plans import PLANS, get_plan, list_plans_dict
from ..security import require_role_permission

router = APIRouter(prefix="/api/v1/billing", tags=["billing"])


class CheckoutInput(BaseModel):
    plan_key: str = Field(..., pattern="^(FREE|PRO|EMPRESA)$")
    billing_cycle: str = Field(default="MONTHLY", pattern="^(MONTHLY|ANNUAL)$")
    provider: str = Field(default="ASAAS", pattern="^(ASAAS|STRIPE)$")
    payment_method: str = Field(default="PIX", pattern="^(PIX|BOLETO|CREDIT_CARD)$")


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

    return {
        "organization_id": ctx.organization.id,
        "plan_key": plan.key,
        "plan_name": plan.name,
        "subscription_status": ctx.organization.subscription_status,
        "billing_provider": ctx.organization.billing_provider,
        "current_period_end": (
            ctx.organization.current_period_end.isoformat() if ctx.organization.current_period_end else None
        ),
        "usage": {
            "budgets": budget_count,
            "max_budgets": plan.max_budgets,
            "members": member_count,
            "max_members": plan.max_members,
        },
    }


@router.post("/checkout")
def create_checkout(
    body: CheckoutInput,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_role_permission(ctx.membership.role, "billing:manage")
    plan = PLANS[body.plan_key]
    amount = plan.price_annual_brl if body.billing_cycle == "ANNUAL" else plan.price_monthly_brl

    # Downgrade imediato para FREE
    if body.plan_key == "FREE":
        ctx.organization.plan_key = "FREE"
        ctx.organization.subscription_status = "ACTIVE"
        ctx.organization.billing_provider = None
        record_audit(
            db,
            organization_id=ctx.organization.id,
            user_id=ctx.user.id,
            user_email=ctx.user.email,
            action="BILLING_PLAN_CHANGE",
            resource_type="subscription",
            resource_id=ctx.organization.id,
            details={"plan_key": "FREE", "mode": "immediate"},
            ip_address=ctx.ip_address,
        )
        db.commit()
        return {
            "mode": "immediate",
            "provider": body.provider,
            "plan_key": "FREE",
            "amount_brl": "0.00",
            "status": "ACTIVE",
            "checkout_url": None,
        }

    # Modo sandbox/fallback quando chaves de produção Asaas/Stripe não estão configuradas
    has_live_key = (
        (body.provider == "ASAAS" and bool(settings.asaas_api_key))
        or (body.provider == "STRIPE" and bool(settings.stripe_secret_key))
    )
    checkout_id = f"chk_{body.provider.lower()}_{uuid4().hex[:12]}"
    days = 365 if body.billing_cycle == "ANNUAL" else 30

    if not has_live_key:
        ctx.organization.plan_key = body.plan_key
        ctx.organization.subscription_status = "ACTIVE"
        ctx.organization.billing_provider = f"{body.provider}_SANDBOX"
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
                "plan_key": body.plan_key,
                "provider": body.provider,
                "payment_method": body.payment_method,
                "amount_brl": amount,
            },
            ip_address=ctx.ip_address,
        )
        db.commit()
        return {
            "mode": "sandbox",
            "provider": body.provider,
            "payment_method": body.payment_method,
            "checkout_id": checkout_id,
            "plan_key": body.plan_key,
            "amount_brl": amount,
            "status": "ACTIVE",
            "checkout_url": f"{settings.app_base_url}?checkout_sandbox={checkout_id}",
            "message": (
                f"Plano {plan.name} ativado em modo sandbox ({body.provider}). "
                "Configure ASAAS_API_KEY ou STRIPE_SECRET_KEY no servidor para cobrança real."
            ),
        }

    # Modo produção configurado (retorna payload pronto para redirecionamento)
    checkout_url = (
        f"https://www.asaas.com/c/{checkout_id}"
        if body.provider == "ASAAS"
        else f"https://checkout.stripe.com/c/pay/{checkout_id}"
    )
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BILLING_CHECKOUT_CREATED",
        resource_type="subscription",
        resource_id=checkout_id,
        details={"plan_key": body.plan_key, "provider": body.provider, "amount_brl": amount},
        ip_address=ctx.ip_address,
    )
    db.commit()
    return {
        "mode": "live",
        "provider": body.provider,
        "payment_method": body.payment_method,
        "checkout_id": checkout_id,
        "plan_key": body.plan_key,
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

    payload = await request.json()
    event = str(payload.get("event") or "")
    payment = payload.get("payment") or {}
    org_id = payment.get("externalReference") or payload.get("organization_id")
    plan_key = str(payload.get("plan_key") or "PRO").upper()
    if plan_key not in PLANS:
        plan_key = "PRO"

    org = db.get(Organization, org_id) if org_id else None
    if org is not None:
        if event in ("PAYMENT_CONFIRMED", "PAYMENT_RECEIVED"):
            org.plan_key = plan_key
            org.subscription_status = "ACTIVE"
            org.billing_provider = "ASAAS"
            org.current_period_end = utcnow() + timedelta(days=30)
        elif event in ("PAYMENT_OVERDUE",):
            org.subscription_status = "PAST_DUE"
        elif event in ("SUBSCRIPTION_DELETED", "PAYMENT_REFUNDED"):
            org.plan_key = "FREE"
            org.subscription_status = "CANCELED"

        record_audit(
            db,
            organization_id=org.id,
            user_id=None,
            user_email="webhook@asaas.com",
            action=f"WEBHOOK_ASAAS_{event or 'EVENT'}",
            resource_type="subscription",
            resource_id=str(payment.get("id") or org.id),
            details={"event": event, "plan_key": org.plan_key, "status": org.subscription_status},
        )
        db.commit()

    return {"received": True, "event": event, "organization_updated": org is not None}


def verify_stripe_signature(raw_body: bytes, sig_header: str, secret: str) -> bool:
    """Verifica assinatura HMAC-SHA256 no padrão Stripe-Signature: t=...,v1=..."""
    if not sig_header:
        return False
    parts = {}
    for item in sig_header.split(","):
        if "=" in item:
            k, v = item.split("=", 1)
            parts[k.strip()] = v.strip()
    timestamp = parts.get("t")
    signature = parts.get("v1")
    if not timestamp or not signature:
        return False
    signed_payload = f"{timestamp}.".encode("utf-8") + raw_body
    expected = hmac.new(secret.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)


@router.post("/webhooks/stripe")
async def stripe_webhook(
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    raw_body = await request.body()
    sig_header = request.headers.get("stripe-signature") or ""
    if not verify_stripe_signature(raw_body, sig_header, settings.stripe_webhook_secret):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Assinatura Stripe inválida.")

    payload = json.loads(raw_body.decode("utf-8"))
    event_type = str(payload.get("type") or "")
    obj = (payload.get("data") or {}).get("object") or {}
    metadata = obj.get("metadata") or {}
    org_id = metadata.get("organization_id")
    plan_key = str(metadata.get("plan_key") or "PRO").upper()
    if plan_key not in PLANS:
        plan_key = "PRO"

    org = db.get(Organization, org_id) if org_id else None
    if org is not None:
        if event_type in ("checkout.session.completed", "invoice.paid"):
            org.plan_key = plan_key
            org.subscription_status = "ACTIVE"
            org.billing_provider = "STRIPE"
            org.current_period_end = utcnow() + timedelta(days=30)
        elif event_type in ("invoice.payment_failed",):
            org.subscription_status = "PAST_DUE"
        elif event_type in ("customer.subscription.deleted",):
            org.plan_key = "FREE"
            org.subscription_status = "CANCELED"

        record_audit(
            db,
            organization_id=org.id,
            user_id=None,
            user_email="webhook@stripe.com",
            action=f"WEBHOOK_STRIPE_{event_type.upper().replace('.', '_')}",
            resource_type="subscription",
            resource_id=str(obj.get("id") or org.id),
            details={"event": event_type, "plan_key": org.plan_key, "status": org.subscription_status},
        )
        db.commit()

    return {"received": True, "type": event_type, "organization_updated": org is not None}
