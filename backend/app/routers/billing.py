"""Rotas de planos comerciais, assinaturas, checkout real Asaas e webhooks idempotentes."""
from __future__ import annotations

import calendar
import hashlib
import hmac
import json
import re
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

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


def _is_valid_cpf(digits: str) -> bool:
    if len(digits) != 11 or len(set(digits)) == 1:
        return False
    s1 = sum(int(digits[i]) * (10 - i) for i in range(9))
    d1 = (s1 * 10) % 11
    d1 = 0 if d1 == 10 else d1
    if d1 != int(digits[9]):
        return False
    s2 = sum(int(digits[i]) * (11 - i) for i in range(10))
    d2 = (s2 * 10) % 11
    d2 = 0 if d2 == 10 else d2
    return d2 == int(digits[10])


def _is_valid_cnpj(digits: str) -> bool:
    if len(digits) != 14 or len(set(digits)) == 1:
        return False
    w1 = (5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2)
    r1 = sum(int(digits[i]) * w1[i] for i in range(12)) % 11
    d1 = 0 if r1 < 2 else 11 - r1
    if d1 != int(digits[12]):
        return False
    w2 = (6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2)
    r2 = sum(int(digits[i]) * w2[i] for i in range(13)) % 11
    d2 = 0 if r2 < 2 else 11 - r2
    return d2 == int(digits[13])


def normalize_cpf_cnpj(raw: str | None) -> str | None:
    """Normaliza e valida CPF (11 dígitos) ou CNPJ (14 dígitos). Retorna None se vazio."""
    if not raw or not raw.strip():
        return None
    digits = re.sub(r"\D", "", raw)
    if not digits:
        return None
    if len(digits) == 11 and _is_valid_cpf(digits):
        return digits
    if len(digits) == 14 and _is_valid_cnpj(digits):
        return digits
    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        detail="CPF ou CNPJ inválido para emissão da cobrança no Asaas.",
    )


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


class CheckoutInput(BaseModel):
    plan_key: str = Field(..., pattern="^(PREMIUM|PRO|EMPRESA)$")
    billing_cycle: str = Field(default="MONTHLY", pattern="^(MONTHLY|ANNUAL)$")
    provider: str = Field(default="AUTO", pattern="^(AUTO|ASAAS)$")
    payment_method: str = Field(default="PIX", pattern="^(PIX|BOLETO|CREDIT_CARD)$")
    cpf_cnpj: str | None = Field(default=None, max_length=24)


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
def get_subscription(
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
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
    period_end = _as_utc(ctx.organization.current_period_end)
    now = datetime.now(UTC)
    sub_status = (ctx.organization.subscription_status or "ACTIVE").strip().upper()
    grace_days = max(0, settings.subscription_grace_days)
    subscription_expired = False
    if sub_status in ("ACTIVE", "PAST_DUE") and plan.key != "FREE" and period_end is not None:
        subscription_expired = now > (period_end + timedelta(days=grace_days))
    elif sub_status in ("CANCELED", "CANCELLED", "EXPIRED", "SUSPENDED"):
        subscription_expired = period_end is None or now > period_end

    return {
        "organization_id": ctx.organization.id,
        "plan_key": plan.key,
        "plan_name": plan.name,
        "subscription_status": ctx.organization.subscription_status,
        "subscription_expired": subscription_expired,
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


ASAAS_USER_AGENT = "OrcaObrasPro-Backend/1.0"
ASAAS_TIMEOUT_SECONDS = 20.0

_OPEN_PAYMENT_STATUSES = ("PENDING", "OVERDUE", "AWAITING_RISK_ANALYSIS")
_PAID_PAYMENT_STATUSES = (
    "CONFIRMED",
    "RECEIVED",
    "RECEIVED_IN_CASH",
    "DUNNING_RECEIVED",
)


def _asaas_headers(settings: Settings) -> dict[str, str]:
    return {
        "access_token": settings.asaas_api_key or "",
        "Content-Type": "application/json",
        "User-Agent": ASAAS_USER_AGENT,
    }


def _asaas_request(
    method: str,
    url: str,
    *,
    settings: Settings,
    json_body: dict | None = None,
) -> httpx.Response:
    """Executa uma chamada HTTP ao Asaas com User-Agent, timeout e erro de rede tratado em português."""
    headers = _asaas_headers(settings)
    try:
        if method == "GET":
            return httpx.get(url, headers=headers, timeout=ASAAS_TIMEOUT_SECONDS)
        if method == "PUT":
            return httpx.put(url, headers=headers, json=json_body, timeout=ASAAS_TIMEOUT_SECONDS)
        return httpx.post(url, headers=headers, json=json_body, timeout=ASAAS_TIMEOUT_SECONDS)
    except httpx.TimeoutException as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="O Asaas demorou para responder. Tente novamente em alguns instantes.",
        ) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Não foi possível conectar ao Asaas. Tente novamente em alguns instantes.",
        ) from exc


def _asaas_json(resp: httpx.Response) -> dict:
    try:
        data = resp.json()
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _asaas_error_detail(resp: httpx.Response) -> str:
    errors = _asaas_json(resp).get("errors")
    if isinstance(errors, list):
        parts = [
            str(e.get("description") or "").strip()
            for e in errors
            if isinstance(e, dict) and str(e.get("description") or "").strip()
        ]
        if parts:
            return " ".join(parts)[:300]
    return ""


def _asaas_failure(action: str, resp: httpx.Response) -> HTTPException:
    detail = f"Falha ao {action} no Asaas ({resp.status_code})."
    extra = _asaas_error_detail(resp)
    if extra:
        detail = f"{detail} {extra}"
    code = status.HTTP_502_BAD_GATEWAY
    if resp.status_code == 400:
        # Erro de validação do próprio pedido (ex.: CPF/CNPJ recusado pelo Asaas)
        code = status.HTTP_422_UNPROCESSABLE_ENTITY
    return HTTPException(status_code=code, detail=detail)


def _query(value: str) -> str:
    from urllib.parse import quote

    return quote(value, safe="")


def _ensure_customer_notifications_disabled(settings: Settings, base_url: str, customer: dict) -> None:
    """Desliga as notificações pagas de cobrança (e-mail/SMS/WhatsApp/voz) de um cliente já existente."""
    if customer.get("notificationDisabled") is True:
        return
    customer_id = str(customer.get("id") or "")
    if not customer_id:
        return
    resp = _asaas_request(
        "PUT",
        f"{base_url}/customers/{customer_id}",
        settings=settings,
        json_body={"notificationDisabled": True},
    )
    if resp.status_code >= 400:
        raise _asaas_failure("desativar as notificações pagas do cliente", resp)


def _resolve_asaas_customer(
    *,
    settings: Settings,
    base_url: str,
    org: Organization,
    user_email: str,
    cpf_cnpj: str | None,
) -> str:
    """Reutiliza o cliente Asaas da empresa (por ID salvo ou externalReference) ou cria um novo."""
    if org.external_customer_id:
        resp = _asaas_request("GET", f"{base_url}/customers/{org.external_customer_id}", settings=settings)
        if resp.status_code == 200:
            data = _asaas_json(resp)
            if data.get("id") and not data.get("deleted"):
                _ensure_customer_notifications_disabled(settings, base_url, data)
                return str(data["id"])
        elif resp.status_code not in (400, 404):
            raise _asaas_failure("consultar o cliente", resp)

    resp = _asaas_request(
        "GET",
        f"{base_url}/customers?externalReference={_query(org.id)}&limit=10",
        settings=settings,
    )
    if resp.status_code >= 400:
        raise _asaas_failure("consultar clientes", resp)
    rows = _asaas_json(resp).get("data")
    if isinstance(rows, list):
        for row in rows:
            if isinstance(row, dict) and row.get("id") and not row.get("deleted"):
                _ensure_customer_notifications_disabled(settings, base_url, row)
                return str(row["id"])

    resolved_doc = normalize_cpf_cnpj(cpf_cnpj) or normalize_cpf_cnpj(org.cnpj)
    if not resolved_doc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                "Informe um CPF ou CNPJ válido para criar o cadastro de cobrança no Asaas "
                "(o documento é repassado direto ao gateway e não é armazenado em texto claro)."
            ),
        )
    cust_resp = _asaas_request(
        "POST",
        f"{base_url}/customers",
        settings=settings,
        json_body={
            "name": org.name,
            "email": user_email,
            "cpfCnpj": resolved_doc,
            "externalReference": org.id,
            # Desativa notificações pagas de cobrança para clientes criados pelo site.
            "notificationDisabled": True,
        },
    )
    if cust_resp.status_code >= 400:
        raise _asaas_failure("criar cliente", cust_resp)
    customer_id = str(_asaas_json(cust_resp).get("id") or "")
    if not customer_id:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Resposta inválida do Asaas ao criar cliente.",
        )
    return customer_id


def _subscription_payments(settings: Settings, base_url: str, subscription_id: str) -> list[dict]:
    resp = _asaas_request("GET", f"{base_url}/subscriptions/{subscription_id}/payments", settings=settings)
    if resp.status_code >= 400:
        raise _asaas_failure("consultar cobranças da assinatura", resp)
    rows = _asaas_json(resp).get("data")
    return [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []


def _invoice_url_from_payments(payments: list[dict]) -> str | None:
    ordered = sorted(
        payments,
        key=lambda p: 0 if str(p.get("status") or "").upper() in _OPEN_PAYMENT_STATUSES else 1,
    )
    for p in ordered:
        if p.get("deleted"):
            continue
        url = p.get("invoiceUrl") or p.get("bankSlipUrl")
        if url:
            return str(url)
    return None


def _find_reusable_subscription(
    *,
    settings: Settings,
    base_url: str,
    org: Organization,
    customer_id: str,
) -> tuple[dict | None, list[dict]]:
    """Procura assinatura já existente da empresa no Asaas para não criar cobrança recorrente duplicada.

    Retorna (assinatura_reutilizável, cobranças). Se houver assinatura ativa já paga e vigente, bloqueia (409).
    """
    candidates: list[dict] = []
    seen: set[str] = set()

    def _add(row: object) -> None:
        if isinstance(row, dict) and row.get("id") and str(row["id"]) not in seen and not row.get("deleted"):
            seen.add(str(row["id"]))
            candidates.append(row)

    if org.external_subscription_id and not str(org.external_subscription_id).startswith("chk_"):
        resp = _asaas_request("GET", f"{base_url}/subscriptions/{org.external_subscription_id}", settings=settings)
        if resp.status_code == 200:
            _add(_asaas_json(resp))
        elif resp.status_code not in (400, 404):
            raise _asaas_failure("consultar a assinatura", resp)

    resp = _asaas_request(
        "GET",
        f"{base_url}/subscriptions?externalReference={_query(org.id)}&limit=20",
        settings=settings,
    )
    if resp.status_code >= 400:
        raise _asaas_failure("consultar assinaturas", resp)
    rows = _asaas_json(resp).get("data")
    if isinstance(rows, list):
        for row in rows:
            _add(row)

    for sub in candidates:
        if str(sub.get("status") or "").upper() != "ACTIVE":
            continue
        if str(sub.get("customer") or customer_id) != customer_id:
            continue
        payments = _subscription_payments(settings, base_url, str(sub["id"]))
        statuses = [str(p.get("status") or "").upper() for p in payments if not p.get("deleted")]
        if any(s in _OPEN_PAYMENT_STATUSES for s in statuses):
            return sub, payments
        if any(s in _PAID_PAYMENT_STATUSES for s in statuses):
            period_end = _as_utc(org.current_period_end)
            still_paid = (
                (org.subscription_status or "").upper() in ("ACTIVE", "PAST_DUE")
                and period_end is not None
                and period_end + timedelta(days=max(0, settings.subscription_grace_days)) > utcnow()
            )
            if still_paid:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        "Esta empresa já possui uma assinatura ativa no Asaas. "
                        "As próximas cobranças são geradas automaticamente pela assinatura existente."
                    ),
                )
            # Assinatura paga anteriormente, mas sem acesso vigente: reutiliza se houver cobrança aberta;
            # se não houver, a próxima cobrança da recorrência será usada.
            url = _invoice_url_from_payments(payments)
            if url:
                return sub, payments
    return None, []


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
    cpf_cnpj: str | None = None,
) -> tuple[str, str, str]:
    """Chama a API real do Asaas (v3) para obter cliente, assinatura e link de pagamento sem duplicar assinaturas."""
    base_url = settings.asaas_api_url.rstrip("/")

    customer_id = _resolve_asaas_customer(
        settings=settings,
        base_url=base_url,
        org=org,
        user_email=user_email,
        cpf_cnpj=cpf_cnpj,
    )

    asaas_cycle = "YEARLY" if billing_cycle == "ANNUAL" else "MONTHLY"
    billing_type = payment_method if payment_method in ("PIX", "BOLETO", "CREDIT_CARD") else "PIX"

    existing, payments = _find_reusable_subscription(
        settings=settings,
        base_url=base_url,
        org=org,
        customer_id=customer_id,
    )
    if existing is not None:
        subscription_id = str(existing["id"])
        same_terms = (
            str(existing.get("billingType") or "").upper() == billing_type
            and str(existing.get("cycle") or "").upper() == asaas_cycle
            and Decimal(str(existing.get("value") or "0")).quantize(Decimal("0.01")) == Decimal(amount_brl)
        )
        if not same_terms:
            upd = _asaas_request(
                "PUT",
                f"{base_url}/subscriptions/{subscription_id}",
                settings=settings,
                json_body={
                    "billingType": billing_type,
                    "value": float(Decimal(amount_brl)),
                    "cycle": asaas_cycle,
                    "updatePendingPayments": True,
                },
            )
            if upd.status_code >= 400:
                raise _asaas_failure("atualizar a assinatura pendente", upd)
            payments = _subscription_payments(settings, base_url, subscription_id)
        checkout_url = _invoice_url_from_payments(payments)
        if not checkout_url:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Resposta do Asaas não retornou URL de pagamento para a assinatura.",
            )
        return customer_id, subscription_id, checkout_url

    # Data de vencimento obrigatória no Asaas (YYYY-MM-DD no fuso do Brasil, UTC-3)
    next_due_date = (datetime.now(UTC) - timedelta(hours=3)).date().isoformat()
    sub_resp = _asaas_request(
        "POST",
        f"{base_url}/subscriptions",
        settings=settings,
        json_body={
            "customer": customer_id,
            "billingType": billing_type,
            "value": float(Decimal(amount_brl)),
            "nextDueDate": next_due_date,
            "cycle": asaas_cycle,
            "description": f"OrçaObras Pro — Plano {plan_name} ({billing_cycle})",
            "externalReference": org.id,
        },
    )
    if sub_resp.status_code >= 400:
        raise _asaas_failure("criar assinatura", sub_resp)
    sub_data = _asaas_json(sub_resp)
    subscription_id = str(sub_data.get("id") or "")
    if not subscription_id:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Resposta do Asaas não retornou ID de assinatura.",
        )

    # Normalmente a resposta de POST /v3/subscriptions não traz invoiceUrl; o link fica nas cobranças geradas.
    checkout_url = sub_data.get("invoiceUrl") or None
    for _attempt in range(2):
        if checkout_url:
            break
        payments = _subscription_payments(settings, base_url, subscription_id)
        checkout_url = _invoice_url_from_payments(payments)
        if checkout_url:
            break

    if not checkout_url:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Resposta do Asaas não retornou URL de pagamento para a assinatura.",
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
        # Sem chave do Asaas nenhuma assinatura é ativada, em nenhum ambiente.
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Gateway de cobrança Asaas não está configurado neste ambiente. "
                "Configure ASAAS_API_KEY."
            ),
        )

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
        cpf_cnpj=body.cpf_cnpj,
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
            "payment_method": body.payment_method,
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


def _add_months(d: date, months: int) -> date:
    month_index = d.month - 1 + months
    year = d.year + month_index // 12
    month = month_index % 12 + 1
    day = min(d.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)


def _period_end_for_payment(payment: dict, billing_cycle: str) -> datetime:
    """Fim do período pago: vencimento da cobrança + 1 ciclo (mensal ou anual), fim do dia no horário de Brasília."""
    raw_due = str(payment.get("dueDate") or "")[:10]
    try:
        due = date.fromisoformat(raw_due)
    except ValueError:
        due = (datetime.now(UTC) - timedelta(hours=3)).date()
    end = _add_months(due, 12 if billing_cycle == "ANNUAL" else 1)
    # 23:59:59 em UTC-3 == 02:59:59 UTC do dia seguinte
    return datetime(end.year, end.month, end.day, 2, 59, 59, tzinfo=UTC) + timedelta(days=1)


def _payment_already_credited(db: Session, payment_key: str) -> bool:
    row = db.execute(
        select(WebhookEvent).where(
            WebhookEvent.provider == "ASAAS_PAYMENT",
            WebhookEvent.event_id == payment_key,
        )
    ).scalar_one_or_none()
    return row is not None


def _find_org_for_asaas_webhook(
    db: Session,
    *,
    subscription_id: str | None,
    external_reference: str | None,
    customer_id: str | None,
) -> Organization | None:
    """Localiza a organização por ID da assinatura Asaas (prioritário), externalReference ou ID de cliente."""
    if subscription_id:
        org = db.execute(
            select(Organization).where(Organization.external_subscription_id == subscription_id)
        ).scalar_one_or_none()
        if org is not None:
            return org
    if external_reference:
        org = db.get(Organization, external_reference)
        if org is not None:
            return org
    if customer_id:
        org = db.execute(
            select(Organization).where(Organization.external_customer_id == customer_id)
        ).scalar_one_or_none()
        if org is not None:
            return org
    return None


@router.post("/webhooks/asaas")
async def asaas_webhook(
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    token = request.headers.get("asaas-access-token") or ""
    expected_token = settings.asaas_webhook_token or ""
    if not expected_token or not hmac.compare_digest(token.encode("utf-8"), expected_token.encode("utf-8")):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token webhook Asaas inválido.")

    raw_body = await request.body()
    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Payload de webhook inválido.") from exc
    if not isinstance(payload, dict):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Payload de webhook inválido.")
    event = str(payload.get("event") or "")
    payment = payload.get("payment") if isinstance(payload.get("payment"), dict) else {}
    subscription_obj = payload.get("subscription") if isinstance(payload.get("subscription"), dict) else {}

    sub_id = str(payment.get("subscription") or subscription_obj.get("id") or "").strip() or None
    customer_id = str(payment.get("customer") or subscription_obj.get("customer") or "").strip() or None
    ext_ref = str(
        payment.get("externalReference")
        or subscription_obj.get("externalReference")
        or payload.get("organization_id")
        or ""
    ).strip() or None

    org = _find_org_for_asaas_webhook(
        db,
        subscription_id=sub_id,
        external_reference=ext_ref,
        customer_id=customer_id,
    )

    event_id = str(
        payload.get("id")
        or f"{event}:{payment.get('id') or subscription_obj.get('id') or hashlib.sha256(raw_body).hexdigest()[:16]}"
    )

    if not _record_webhook_idempotency(
        db,
        provider="ASAAS",
        event_id=event_id,
        event_type=event or "UNKNOWN",
        organization_id=org.id if org is not None else ext_ref,
        raw_body=raw_body,
    ):
        return {"status": "duplicate_ignored", "received": True, "event": event, "organization_updated": False}

    updated = False
    if org is not None:
        current_sub = (org.external_subscription_id or "").strip()
        stale_subscription = bool(
            sub_id and current_sub and not current_sub.startswith("chk_") and sub_id != current_sub
        )
        raw_cycle = payload.get("billing_cycle") or payment.get("cycle") or subscription_obj.get("cycle")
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

        if stale_subscription:
            # Evento de uma assinatura antiga substituída por outra: não altera o acesso.
            pass
        elif event in ("PAYMENT_CONFIRMED", "PAYMENT_RECEIVED"):
            payment_id = str(payment.get("id") or "").strip()
            payment_key = f"paid:{payment_id}" if payment_id else f"paid-event:{event_id}"
            if not _payment_already_credited(db, payment_key):
                _record_webhook_idempotency(
                    db,
                    provider="ASAAS_PAYMENT",
                    event_id=payment_key,
                    event_type=event,
                    organization_id=org.id,
                    raw_body=raw_body,
                )
                org.plan_key = plan_key
                org.subscription_status = "ACTIVE"
                org.billing_provider = "ASAAS"
                if sub_id and (not current_sub or current_sub.startswith("chk_")):
                    org.external_subscription_id = sub_id
                if customer_id and not org.external_customer_id:
                    org.external_customer_id = customer_id
                new_end = _period_end_for_payment(payment, billing_cycle)
                current_end = _as_utc(org.current_period_end)
                if current_end is None or new_end > current_end:
                    org.current_period_end = new_end
                updated = True
        elif event in (
            "PAYMENT_OVERDUE",
            "PAYMENT_CHARGEBACK_REQUESTED",
            "PAYMENT_REPROVED_BY_RISK_ANALYSIS",
            "PAYMENT_CREDIT_CARD_CAPTURE_REFUSED",
        ):
            # N3: somente assinantes pagantes (ACTIVE/PAST_DUE) entram em carência PAST_DUE.
            # Contas em teste grátis (TRIALING/TRIAL_EXPIRED) ou já canceladas nunca ganham carência de assinante.
            current_status = (org.subscription_status or "").strip().upper()
            if current_status in ("ACTIVE", "PAST_DUE"):
                org.subscription_status = "PAST_DUE"
                updated = True
            elif current_status in ("TRIALING", "TRIAL_EXPIRED"):
                trial_state = compute_trial_state(org)
                if trial_state["trial_expired"] and current_status != "TRIAL_EXPIRED":
                    org.subscription_status = "TRIAL_EXPIRED"
                    updated = True
        elif event in ("SUBSCRIPTION_DELETED", "SUBSCRIPTION_INACTIVATED", "PAYMENT_REFUNDED"):
            current_status = (org.subscription_status or "").strip().upper()
            if current_status in ("TRIALING", "TRIAL_EXPIRED") and event != "PAYMENT_REFUNDED":
                trial_state = compute_trial_state(org)
                if trial_state["trial_expired"] and current_status != "TRIAL_EXPIRED":
                    org.subscription_status = "TRIAL_EXPIRED"
                    updated = True
            else:
                org.subscription_status = "CANCELED"
                updated = True

        record_audit(
            db,
            organization_id=org.id,
            user_id=None,
            user_email="webhook@asaas.com",
            action=f"WEBHOOK_ASAAS_{event or 'EVENT'}",
            resource_type="subscription",
            resource_id=str(payment.get("id") or sub_id or org.id),
            details={
                "event": event,
                "event_id": event_id,
                "plan_key": org.plan_key,
                "billing_cycle": billing_cycle,
                "status": org.subscription_status,
                "ignored_stale_subscription": stale_subscription,
            },
        )
    db.commit()

    return {"received": True, "event": event, "organization_updated": updated}
