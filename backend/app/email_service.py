"""Serviço de e-mail transacional com fila assíncrona, retry e sanitização de metadados."""
from __future__ import annotations

import json
import logging
import queue
import smtplib
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.message import EmailMessage as StdEmailMessage
from html import escape
from typing import Any

import httpx

from .config import Settings

logger = logging.getLogger("orcaobras.email")

_SENSITIVE_META_KEYS = frozenset(
    {
        "token",
        "reset_token",
        "invite_token",
        "verification_token",
        "raw_token",
        "password",
        "secret",
        "api_key",
    }
)


def _sanitize_metadata(metadata: dict[str, Any] | None) -> dict[str, Any]:
    if not metadata:
        return {}
    return {k: v for k, v in metadata.items() if k.lower() not in _SENSITIVE_META_KEYS}


@dataclass
class SentEmail:
    to: str
    subject: str
    html: str
    text: str
    provider: str
    sent_at: str
    metadata: dict[str, Any] = field(default_factory=dict)


class EmailService:
    """Envia e-mails transacionais via Resend, SMTP (em fila assíncrona com retry) ou outbox dev."""

    def __init__(self, settings: Settings, max_retries: int = 3) -> None:
        self.settings = settings
        self.max_retries = max_retries
        # Outbox restrito a dev/testes e limitado a 200 registros para evitar vazamento de memória
        self.outbox: deque[SentEmail] = deque(maxlen=200)
        self._queue: queue.Queue[tuple[str, str, str, str, dict[str, Any]]] = queue.Queue(maxsize=500)
        self._worker_started = False
        self._worker_lock = threading.Lock()

    @property
    def provider(self) -> str:
        return (self.settings.email_provider or "dev").lower()

    def _ensure_worker(self) -> None:
        if self._worker_started:
            return
        with self._worker_lock:
            if self._worker_started:
                return
            t = threading.Thread(target=self._worker_loop, name="orcaobras-email-worker", daemon=True)
            t.start()
            self._worker_started = True

    def _worker_loop(self) -> None:  # pragma: no cover
        while True:
            item = self._queue.get()
            try:
                to, subject, html, plain, safe_meta = item
                self._deliver_with_retry(to=to, subject=subject, html=html, plain=plain, safe_meta=safe_meta)
            except Exception as exc:
                logger.error(json.dumps({"event": "email_worker_error", "error": str(exc)}))
            finally:
                self._queue.task_done()

    def _deliver_once(self, *, to: str, subject: str, html: str, plain: str) -> None:
        provider = self.provider
        if provider == "resend":
            if not self.settings.resend_api_key:
                raise RuntimeError("RESEND_API_KEY não configurada para EMAIL_PROVIDER=resend.")
            resp = httpx.post(
                "https://api.resend.com/emails",
                headers={
                    "Authorization": f"Bearer {self.settings.resend_api_key}",
                    "Content-Type": "application/json",
                },
                json={
                    "from": self.settings.email_from,
                    "to": [to],
                    "subject": subject,
                    "html": html,
                    "text": plain,
                },
                timeout=15.0,
            )
            resp.raise_for_status()
        elif provider == "smtp":
            if not self.settings.smtp_host:
                raise RuntimeError("SMTP_HOST não configurado para EMAIL_PROVIDER=smtp.")
            msg = StdEmailMessage()
            msg["Subject"] = subject
            msg["From"] = self.settings.email_from
            msg["To"] = to
            msg.set_content(plain)
            msg.add_alternative(html, subtype="html")
            with smtplib.SMTP(self.settings.smtp_host, self.settings.smtp_port, timeout=15) as server:
                if self.settings.smtp_use_tls:
                    server.starttls()
                if self.settings.smtp_user and self.settings.smtp_password:
                    server.login(self.settings.smtp_user, self.settings.smtp_password)
                server.send_message(msg)

    def _deliver_with_retry(
        self,
        *,
        to: str,
        subject: str,
        html: str,
        plain: str,
        safe_meta: dict[str, Any],
    ) -> None:
        backoffs = (0.5, 1.5, 3.0)
        last_exc: Exception | None = None
        for attempt in range(self.max_retries):
            try:
                self._deliver_once(to=to, subject=subject, html=html, plain=plain)
                logger.info(
                    json.dumps(
                        {
                            "event": "email_delivered",
                            "provider": self.provider,
                            "to": to,
                            "subject": subject,
                            "attempt": attempt + 1,
                            "metadata": safe_meta,
                        }
                    )
                )
                return
            except Exception as exc:
                last_exc = exc
                logger.warning(
                    json.dumps(
                        {
                            "event": "email_retry",
                            "provider": self.provider,
                            "to": to,
                            "attempt": attempt + 1,
                            "error": str(exc),
                        }
                    )
                )
                if attempt + 1 < self.max_retries:
                    time.sleep(backoffs[min(attempt, len(backoffs) - 1)])
        if last_exc is not None:
            logger.error(
                json.dumps(
                    {
                        "event": "email_delivery_failed",
                        "provider": self.provider,
                        "to": to,
                        "subject": subject,
                        "error": str(last_exc),
                        "metadata": safe_meta,
                    }
                )
            )

    def send(
        self,
        *,
        to: str,
        subject: str,
        html: str,
        text: str | None = None,
        metadata: dict[str, Any] | None = None,
        sync: bool = False,
    ) -> SentEmail:
        plain = text or subject
        sent_at = datetime.now(timezone.utc).isoformat()
        provider = self.provider
        safe_meta = _sanitize_metadata(metadata)

        if provider in ("resend", "smtp"):
            if sync:
                self._deliver_with_retry(to=to, subject=subject, html=html, plain=plain, safe_meta=safe_meta)
            else:
                self._ensure_worker()
                try:
                    self._queue.put_nowait((to, subject, html, plain, safe_meta))
                except queue.Full:  # pragma: no cover
                    logger.error(json.dumps({"event": "email_queue_full", "to": to, "subject": subject}))
        else:
            logger.info(
                json.dumps(
                    {
                        "event": "email_dev_capture",
                        "to": to,
                        "subject": subject,
                        "metadata": safe_meta,
                    }
                )
            )

        record = SentEmail(
            to=to,
            subject=subject,
            html=html,
            text=plain,
            provider=provider,
            sent_at=sent_at,
            metadata=safe_meta,
        )
        # Apenas mantém outbox em memória fora de produção (ou em provider dev)
        if not self.settings.is_production or provider == "dev":
            self.outbox.append(record)
        return record


def _wrap_template(title: str, body_html: str) -> str:
    return f"""<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><title>{escape(title)}</title></head>
<body style="margin:0;padding:24px;background:#f8fafc;font-family:Inter,Arial,sans-serif;color:#0f172a;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <div style="background:#0f172a;padding:20px 24px;color:#ffffff;">
      <strong style="font-size:16px;letter-spacing:0.2px;">OrçaObras Pro</strong>
      <span style="display:block;font-size:12px;color:#94a3b8;margin-top:2px;">Engenharia de Custos &amp; Orçamentação</span>
    </div>
    <div style="padding:24px;line-height:1.6;font-size:14px;">
      {body_html}
    </div>
    <div style="padding:14px 24px;background:#f1f5f9;font-size:12px;color:#64748b;border-top:1px solid #e2e8f0;">
      Este e-mail foi enviado automaticamente pelo OrçaObras Pro. Se você não solicitou esta ação, ignore esta mensagem.
    </div>
  </div>
</body>
</html>"""


def render_verification_email(
    *,
    user_name: str,
    token: str,
    app_base_url: str,
) -> tuple[str, str, str]:
    verify_url = f"{app_base_url.rstrip('/')}/#verify-email={token}"
    subject = "Confirme seu e-mail — OrçaObras Pro"
    html = _wrap_template(
        subject,
        f"""<h2 style="margin:0 0 12px;font-size:18px;color:#0f172a;">Confirme seu endereço de e-mail</h2>
        <p>Olá, <strong>{escape(user_name)}</strong>. Para ativar convites pendentes e proteger sua conta, confirme seu e-mail:</p>
        <p style="margin:20px 0;">
          <a href="{escape(verify_url)}" style="display:inline-block;padding:10px 18px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">Confirmar e-mail</a>
        </p>
        <p style="font-size:12px;color:#475569;">Token de verificação (válido por 24 horas):<br><code style="background:#f1f5f9;padding:4px 8px;border-radius:6px;">{escape(token)}</code></p>""",
    )
    text = (
        f"Olá, {user_name}. Confirme seu e-mail no OrçaObras Pro (válido por 24 horas):\n"
        f"Link: {verify_url}\nToken: {token}"
    )
    return subject, html, text


def render_invite_email(
    *,
    org_name: str,
    inviter_name: str,
    role: str,
    token: str,
    app_base_url: str,
) -> tuple[str, str, str]:
    invite_url = f"{app_base_url.rstrip('/')}/#accept-invite={token}"
    subject = f"Convite para a equipe {org_name} no OrçaObras Pro"
    html = _wrap_template(
        subject,
        f"""<h2 style="margin:0 0 12px;font-size:18px;color:#0f172a;">Você foi convidado para uma equipe</h2>
        <p><strong>{escape(inviter_name)}</strong> convidou você para ingressar na organização <strong>{escape(org_name)}</strong> com o papel <strong>{escape(role)}</strong>.</p>
        <p style="margin:20px 0;">
          <a href="{escape(invite_url)}" style="display:inline-block;padding:10px 18px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">Aceitar convite</a>
        </p>
        <p style="font-size:12px;color:#475569;">Ou use o token abaixo na tela de Conta &amp; Equipe (válido por 7 dias):<br><code style="background:#f1f5f9;padding:4px 8px;border-radius:6px;">{escape(token)}</code></p>""",
    )
    text = (
        f"{inviter_name} convidou você para a organização {org_name} (papel {role}) no OrçaObras Pro.\n"
        f"Link: {invite_url}\nToken: {token}"
    )
    return subject, html, text


def render_password_reset_email(
    *,
    user_name: str,
    token: str,
    app_base_url: str,
) -> tuple[str, str, str]:
    reset_url = f"{app_base_url.rstrip('/')}/#reset-password={token}"
    subject = "Recuperação de senha — OrçaObras Pro"
    html = _wrap_template(
        subject,
        f"""<h2 style="margin:0 0 12px;font-size:18px;color:#0f172a;">Redefinição de senha</h2>
        <p>Olá, <strong>{escape(user_name)}</strong>. Recebemos uma solicitação para redefinir a senha da sua conta.</p>
        <p style="margin:20px 0;">
          <a href="{escape(reset_url)}" style="display:inline-block;padding:10px 18px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">Redefinir minha senha</a>
        </p>
        <p style="font-size:12px;color:#475569;">Ou cole este token na tela de login (expira em 1 hora):<br><code style="background:#f1f5f9;padding:4px 8px;border-radius:6px;">{escape(token)}</code></p>""",
    )
    text = (
        f"Olá, {user_name}. Use o token abaixo (válido por 1 hora) para redefinir sua senha no OrçaObras Pro:\n"
        f"Link: {reset_url}\nToken: {token}"
    )
    return subject, html, text


def render_portal_share_email(
    *,
    budget_name: str,
    sender_name: str,
    portal_url: str,
) -> tuple[str, str, str]:
    subject = f"Portal do Cliente — {budget_name}"
    html = _wrap_template(
        subject,
        f"""<h2 style="margin:0 0 12px;font-size:18px;color:#0f172a;">Orçamento compartilhado</h2>
        <p><strong>{escape(sender_name)}</strong> compartilhou o acompanhamento executivo da obra <strong>{escape(budget_name)}</strong> com você.</p>
        <p style="margin:20px 0;">
          <a href="{escape(portal_url)}" style="display:inline-block;padding:10px 18px;background:#0f766e;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">Abrir Portal do Cliente</a>
        </p>""",
    )
    text = f"{sender_name} compartilhou o Portal do Cliente da obra {budget_name}: {portal_url}"
    return subject, html, text
