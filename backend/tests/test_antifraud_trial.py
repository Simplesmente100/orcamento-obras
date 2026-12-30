"""Suíte dedicada para cadastro antifraude, trava de 12 meses e trial de 7 dias -> Premium."""
from __future__ import annotations

from datetime import timedelta
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.antifraud import (
    check_and_build_trial_fingerprint,
    validate_and_canonicalize_email,
    validate_and_fingerprint_card,
    validate_brazil_phone,
)
from app.config import Settings
from app.main import create_app
from app.models import AuditLog, Organization, TrialFingerprint, utcnow
from tests.helpers import make_register_payload, make_valid_card_number, make_valid_cpf, make_valid_phone


def _make_client(tmp_path: Path, **overrides) -> TestClient:
    db_file = tmp_path / "antifraud.db"
    bases_dir = tmp_path / "bases"
    bases_dir.mkdir(parents=True, exist_ok=True)
    base = {
        "database_url": f"sqlite:///{db_file}",
        "bases_dir": bases_dir,
        "bases_pg_url": None,
        "jwt_secret": "antifraud-test-secret-key-with-at-least-32-bytes",
        "jwt_access_ttl_seconds": 3600,
        "jwt_refresh_ttl_seconds": 86400,
        "cors_origins": ["http://localhost:5173"],
        "auth_rate_limit_per_min": 500,
        "asaas_api_key": None,
        "asaas_api_url": "https://sandbox.asaas.com/api/v3",
        "asaas_webhook_token": "tok",
        "app_base_url": "http://localhost:5173",
        "media_local_dir": tmp_path / "media",
        "email_provider": "dev",
        "orcaobras_env": "dev",
        "auto_create_tables": True,
    }
    base.update(overrides)
    app = create_app(Settings(**base))
    return TestClient(app)


def test_disposable_and_untrusted_emails_are_blocked(tmp_path: Path):
    client = _make_client(tmp_path)
    blocked_emails = [
        "teste@mailinator.com",
        "temp@guerrillamail.com",
        "abc@10minutemail.com",
        "user@yopmail.com",
        "fake@trashmail.com",
        "alguem@temp-mail.org",
        "pessoa@dominio-qualquer.tk",
        "joao@x.gmail.com",
        "maria@sub.hotmail.com",
    ]
    for idx, email in enumerate(blocked_emails, start=100):
        payload = make_register_payload(email=email, org_name=f"Org {idx}", seed=idx)
        resp = client.post("/api/v1/auth/register", json=payload)
        assert resp.status_code == 400, f"Esperava 400 para {email}, obteve {resp.status_code}: {resp.text}"


def test_email_dot_plus_alias_and_subdomain_canonicalization_blocked(tmp_path: Path):
    client = _make_client(tmp_path)

    # 1. Cadastro inicial com joao.silva@gmail.com
    p1 = make_register_payload(email="joao.silva@gmail.com", org_name="Construtora Silva", seed=201)
    r1 = client.post("/api/v1/auth/register", json=p1)
    assert r1.status_code == 201, r1.text
    assert r1.json()["organization"]["plan_key"] == "PREMIUM"
    assert r1.json()["organization"]["subscription_status"] == "TRIALING"
    assert r1.json()["organization"]["trial_days_remaining"] == 7
    assert r1.json()["card_verification_mode"] == "local_strict"

    # 2. Tentativa com pontos diferentes: j.o.a.o.silva@gmail.com (mesmo com outro CPF/telefone/cartão/titular)
    p2 = make_register_payload(email="j.o.a.o.silva@gmail.com", org_name="Outra Obra", seed=202)
    r2 = client.post("/api/v1/auth/register", json=p2)
    assert r2.status_code == 409, r2.text

    # 3. Tentativa com +alias: joaosilva+teste2@gmail.com
    p3 = make_register_payload(email="joaosilva+teste2@gmail.com", org_name="Obra Alias", seed=203)
    r3 = client.post("/api/v1/auth/register", json=p3)
    assert r3.status_code == 409, r3.text

    # 4. Tentativa com googlemail.com equivalente a gmail.com
    p4 = make_register_payload(email="joao.silva@googlemail.com", org_name="Obra Googlemail", seed=204)
    r4 = client.post("/api/v1/auth/register", json=p4)
    assert r4.status_code == 409, r4.text

    # 5. Subdomínio corporativo: eng@sub.engenhariaforte.com.br vs eng@engenhariaforte.com.br
    p5 = make_register_payload(email="eng@sub.engenhariaforte.com.br", org_name="Engenharia Forte", seed=205)
    r5 = client.post("/api/v1/auth/register", json=p5)
    assert r5.status_code == 201, r5.text

    p6 = make_register_payload(email="eng@outro.engenhariaforte.com.br", org_name="Engenharia Forte 2", seed=206)
    r6 = client.post("/api/v1/auth/register", json=p6)
    assert r6.status_code == 409, r6.text

    p7 = make_register_payload(email="eng@engenhariaforte.com.br", org_name="Engenharia Forte 3", seed=207)
    r7 = client.post("/api/v1/auth/register", json=p7)
    assert r7.status_code == 409, r7.text


def test_cpf_phone_card_holder_and_device_12_month_lock(tmp_path: Path):
    client = _make_client(tmp_path)

    # CPF inválido bloqueado
    bad_cpf = make_register_payload(email="cpf.ruim@gmail.com", org_name="Org CPF", cpf="111.111.111-11", seed=301)
    assert client.post("/api/v1/auth/register", json=bad_cpf).status_code == 400

    bad_cpf2 = make_register_payload(email="cpf.ruim2@gmail.com", org_name="Org CPF2", cpf="123.456.789-00", seed=302)
    assert client.post("/api/v1/auth/register", json=bad_cpf2).status_code == 400

    # Telefone inválido bloqueado
    bad_phone = make_register_payload(email="tel.ruim@gmail.com", org_name="Org Tel", phone="(00) 99999-9999", seed=303)
    assert client.post("/api/v1/auth/register", json=bad_phone).status_code == 400

    # Cadastro legítimo
    cpf_orig = make_valid_cpf(310)
    phone_orig = make_valid_phone(310)
    card_orig = make_valid_card_number(310, brand="visa")
    p_ok = make_register_payload(
        email="titular.real@gmail.com",
        org_name="Construtora Real",
        cpf=cpf_orig,
        phone=phone_orig,
        card_holder_name="Lucas Moreira Nascimento",
        card_number=card_orig,
        device_fingerprint="dev-hash-abc-123456",
        seed=310,
    )
    r_ok = client.post("/api/v1/auth/register", json=p_ok)
    assert r_ok.status_code == 201, r_ok.text

    # Verifica PCI-DSS: PAN e CVV NUNCA são armazenados no banco (nem em trial_fingerprints nem em audit_logs)
    with client.app.state.session_factory() as db:
        fp = db.execute(select(TrialFingerprint)).scalars().first()
        assert fp is not None
        assert card_orig not in fp.card_fingerprint
        assert fp.card_last4 == card_orig[-4:]
        assert fp.card_brand == "visa"
        assert (fp.blocked_until - fp.created_at).days >= 364

        logs = db.execute(select(AuditLog)).scalars().all()
        for lg in logs:
            assert card_orig not in (lg.details_json or "")
            assert cpf_orig not in (lg.details_json or "")

    # 1. Mesmo CPF com outro e-mail/telefone/cartão/titular -> 409
    p_dup_cpf = make_register_payload(email="outro1@outlook.com", org_name="Org 1", cpf=cpf_orig, seed=311)
    r_dup_cpf = client.post("/api/v1/auth/register", json=p_dup_cpf)
    assert r_dup_cpf.status_code == 409
    assert "12 meses" in r_dup_cpf.json()["detail"]

    # 2. Mesmo telefone com outro e-mail/CPF/cartão/titular -> 409
    p_dup_phone = make_register_payload(email="outro2@outlook.com", org_name="Org 2", phone=phone_orig, seed=312)
    r_dup_phone = client.post("/api/v1/auth/register", json=p_dup_phone)
    assert r_dup_phone.status_code == 409
    assert "telefone" in r_dup_phone.json()["detail"].lower()

    # 3. Mesmo cartão com outro e-mail/CPF/telefone/titular -> 409
    p_dup_card = make_register_payload(email="outro3@outlook.com", org_name="Org 3", card_number=card_orig, seed=313)
    r_dup_card = client.post("/api/v1/auth/register", json=p_dup_card)
    assert r_dup_card.status_code == 409
    assert "cartão" in r_dup_card.json()["detail"].lower()

    # 4. Cartão DIFERENTE mas MESMO proprietário (variação de acento/maiúsculas no titular + mesmo CPF) -> 409
    p_same_owner = make_register_payload(
        email="outro4@outlook.com",
        org_name="Org 4",
        cpf=cpf_orig,
        card_holder_name="LÚCAS  moreira   NASCIMENTO",
        card_number=make_valid_card_number(399, brand="mastercard"),
        seed=314,
    )
    r_same_owner = client.post("/api/v1/auth/register", json=p_same_owner)
    assert r_same_owner.status_code == 409
    assert "titular" in r_same_owner.json()["detail"].lower()

    # 5. Mesmo dispositivo (device_fingerprint) -> 409
    p_same_dev = make_register_payload(
        email="outro5@outlook.com",
        org_name="Org 5",
        device_fingerprint="dev-hash-abc-123456",
        seed=315,
    )
    r_same_dev = client.post("/api/v1/auth/register", json=p_same_dev)
    assert r_same_dev.status_code == 409
    assert "dispositivo" in r_same_dev.json()["detail"].lower()


def test_generated_and_test_credit_cards_are_rejected(tmp_path: Path):
    client = _make_client(tmp_path)
    bad_cards = [
        ("4242424242424242", 12, 2030, "123"),  # Visa de teste de gateway
        ("4111111111111111", 12, 2030, "123"),  # Universal test card
        ("5555555555554444", 12, 2030, "123"),  # Mastercard test
        ("4000000000000002", 12, 2030, "123"),  # Visa test
        ("5105105105105100", 12, 2030, "123"),  # Mastercard de teste
        (make_valid_card_number(410), 1, 2020, "123"),  # Cartão vencido
        (make_valid_card_number(411), 12, 2030, "000"),  # CVV inválido
        ("4539821234567891", 12, 2030, "123"),  # Sequência 123456
    ]
    for idx, (num, m, y, cvv) in enumerate(bad_cards, start=400):
        payload = make_register_payload(
            email=f"card{idx}@gmail.com",
            org_name=f"Org Card {idx}",
            card_number=num,
            card_exp_month=m,
            card_exp_year=y,
            card_cvv=cvv,
            seed=idx,
        )
        resp = client.post("/api/v1/auth/register", json=payload)
        assert resp.status_code == 400, f"Esperava 400 para cartão {num}, obteve {resp.status_code}: {resp.text}"


def test_trial_7_days_active_vs_expired_402_and_premium_activation(tmp_path: Path):
    client = _make_client(tmp_path)
    p = make_register_payload(email="trial.owner@gmail.com", org_name="Trial Obras", seed=501)
    r = client.post("/api/v1/auth/register", json=p)
    assert r.status_code == 201, r.text
    token = r.json()["access_token"]
    org_id = r.json()["organization"]["id"]
    headers = {"Authorization": f"Bearer {token}"}

    # Durante os 7 dias de trial: acesso completo liberado
    assert client.get("/api/v1/budgets", headers=headers).status_code == 200
    assert client.get("/api/v1/auth/me", headers=headers).json()["organization"]["trial_expired"] is False

    # Expira o trial no banco (trial_ends_at no passado)
    with client.app.state.session_factory() as db:
        org = db.get(Organization, org_id)
        org.trial_ends_at = utcnow() - timedelta(minutes=5)
        db.commit()

    # Rotas protegidas devem retornar 402 Payment Required com code TRIAL_EXPIRED_PREMIUM_REQUIRED
    r_budgets = client.get("/api/v1/budgets", headers=headers)
    assert r_budgets.status_code == 402
    assert r_budgets.json()["detail"]["code"] == "TRIAL_EXPIRED_PREMIUM_REQUIRED"

    r_audit = client.get("/api/v1/audit-logs", headers=headers)
    assert client.get("/api/bases", headers=headers).status_code == 402
    assert r_audit.status_code == 402

    # Rotas de conta/billing continuam liberadas para o usuário assinar o Premium
    r_me = client.get("/api/v1/auth/me", headers=headers)
    assert r_me.status_code == 200
    assert r_me.json()["organization"]["trial_expired"] is True

    r_sub = client.get("/api/v1/billing/subscription", headers=headers)
    assert r_sub.status_code == 200
    assert r_sub.json()["trial_expired"] is True

    # Sem chave do Asaas o checkout não ativa nada.
    r_chk = client.post(
        "/api/v1/billing/checkout",
        headers=headers,
        json={"plan_key": "PREMIUM", "billing_cycle": "MONTHLY", "provider": "ASAAS", "payment_method": "CREDIT_CARD"},
    )
    assert r_chk.status_code == 503, r_chk.text
    assert client.get("/api/v1/budgets", headers=headers).status_code == 402

    # Pagamento confirmado pelo webhook do Asaas -> volta a liberar tudo!
    r_wh = client.post(
        "/api/v1/billing/webhooks/asaas",
        headers={"asaas-access-token": "tok"},
        json={
            "id": "evt_trial_paid",
            "event": "PAYMENT_CONFIRMED",
            "payment": {"id": "pay_trial_paid", "externalReference": org_id},
        },
    )
    assert r_wh.status_code == 200, r_wh.text

    assert client.get("/api/v1/budgets", headers=headers).status_code == 200
    assert client.get("/api/v1/auth/me", headers=headers).json()["organization"]["subscription_status"] == "ACTIVE"


def test_card_setup_intent_endpoint_local_mode(tmp_path: Path):
    client = _make_client(tmp_path)
    resp = client.post("/api/v1/auth/card-setup-intent", json={"email": "eng@gmail.com"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["mode"] == "local_strict"
    assert data["setup_intent_id"] is None


def test_payment_gateway_routing_rules():
    from decimal import Decimal

    from app.routers.billing import select_payment_provider

    # 1. Cartão de crédito -> ASAAS (qualquer valor)
    assert select_payment_provider("CREDIT_CARD", "60.00") == "ASAAS"
    assert select_payment_provider("CREDIT_CARD", "600.00") == "ASAAS"

    # 2. PIX de qualquer valor -> ASAAS
    assert select_payment_provider("PIX", Decimal("159.90")) == "ASAAS"
    assert select_payment_provider("PIX", Decimal("160.00")) == "ASAAS"
    assert select_payment_provider("PIX", "60.00") == "ASAAS"

    # 3. PIX de valores maiores -> ASAAS
    assert select_payment_provider("PIX", Decimal("160.01")) == "ASAAS"
    assert select_payment_provider("PIX", "619.00") == "ASAAS"
    assert select_payment_provider("PIX", "600.00") == "ASAAS"

    # 4. Boleto -> ASAAS
    assert select_payment_provider("BOLETO", "60.00") == "ASAAS"
    assert select_payment_provider("BOLETO", "600.00") == "ASAAS"


def test_checkout_auto_gateway_routing_end_to_end(tmp_path: Path):
    client = _make_client(tmp_path)
    p = make_register_payload(email="router.billing@gmail.com", org_name="Router Obras", seed=601)
    r = client.post("/api/v1/auth/register", json=p)
    assert r.status_code == 201, r.text
    headers = {"Authorization": f"Bearer {r.json()['access_token']}"}

    # PIX mensal -> ASAAS
    r_pix_low = client.post(
        "/api/v1/billing/checkout",
        headers=headers,
        json={"plan_key": "PREMIUM", "billing_cycle": "MONTHLY", "payment_method": "PIX"},
    )
    assert r_pix_low.status_code == 503, r_pix_low.text

    # PIX anual -> ASAAS
    r_pix_high = client.post(
        "/api/v1/billing/checkout",
        headers=headers,
        json={"plan_key": "PREMIUM", "billing_cycle": "ANNUAL", "payment_method": "PIX"},
    )
    assert r_pix_high.status_code == 503, r_pix_high.text

    # Cartão de crédito mensal -> ASAAS
    r_card = client.post(
        "/api/v1/billing/checkout",
        headers=headers,
        json={"plan_key": "PREMIUM", "billing_cycle": "MONTHLY", "payment_method": "CREDIT_CARD"},
    )
    assert r_card.status_code == 503, r_card.text

    # Boleto mensal -> ASAAS
    r_boleto = client.post(
        "/api/v1/billing/checkout",
        headers=headers,
        json={"plan_key": "PREMIUM", "billing_cycle": "MONTHLY", "payment_method": "BOLETO"},
    )
    assert r_boleto.status_code == 503, r_boleto.text

def _register(client: TestClient, seed: int, **overrides):
    payload = make_register_payload(
        email=overrides.pop("email", f"pessoa{seed}b8@gmail.com"),
        org_name=f"Org B8 {seed}",
        seed=seed,
        **overrides,
    )
    return payload, client.post("/api/v1/auth/register", json=payload)


def test_same_cardholder_name_with_different_identifiers_allows_trial(tmp_path: Path):
    client = _make_client(tmp_path)
    first, r1 = _register(client, 701, card_holder_name="Joao da Silva", device_fingerprint="device-b8-first")
    assert r1.status_code == 201, r1.text

    second, r2 = _register(
        client, 702,
        email="outro.homonimo@outlook.com",
        card_holder_name="JOÃO  DA   SILVA",
        device_fingerprint="device-b8-second",
    )
    assert r2.status_code == 201, r2.text
    for field in ("email", "cpf", "phone", "card_number", "device_fingerprint"):
        assert first[field] != second[field]

    # A ausência de dispositivo também não transforma o nome em motivo de bloqueio.
    _, r3 = _register(client, 703, email="terceiro.homonimo@hotmail.com", card_holder_name="Joao da Silva")
    assert r3.status_code == 201, r3.text

    # Cada homônimo continua protegido pelos próprios identificadores.
    _, r4 = _register(client, 704, card_holder_name="Joao da Silva", cpf=second["cpf"])
    assert r4.status_code == 409, r4.text
    with client.app.state.session_factory() as db:
        assert len(db.execute(select(TrialFingerprint)).scalars().all()) == 3


@pytest.mark.parametrize(
    ("field", "expected_reason"),
    [
        ("cpf", "CPF"),
        ("phone", "telefone"),
        ("card_number", "cartão de crédito"),
        ("device_fingerprint", "dispositivo"),
    ],
)
@pytest.mark.parametrize("same_name", [True, False])
def test_repeated_identifier_blocks_trial_with_same_or_different_cardholder(
    tmp_path: Path, field: str, expected_reason: str, same_name: bool
):
    client = _make_client(tmp_path)
    first, r1 = _register(client, 711, card_holder_name="Joao da Silva", device_fingerprint="device-b8-original")
    assert r1.status_code == 201, r1.text

    overrides = {
        "email": "segunda.tentativa@outlook.com",
        "card_holder_name": "JOÃO DA SILVA" if same_name else "Pedro Henrique Albuquerque",
        "device_fingerprint": "device-b8-new",
        field: first[field],
    }
    _, r2 = _register(client, 712, **overrides)
    assert r2.status_code == 409, r2.text
    assert expected_reason.lower() in r2.json()["detail"].lower()
    with client.app.state.session_factory() as db:
        assert len(db.execute(select(TrialFingerprint)).scalars().all()) == 1


@pytest.mark.parametrize("holder", ["João da Silva", "Pedro Henrique Albuquerque"])
def test_antifraud_blocks_normalized_email_until_12_months_expire(tmp_path: Path, holder: str):
    client = _make_client(tmp_path)
    first, r1 = _register(client, 721, email="joao.emailb8@gmail.com", card_holder_name="Joao da Silva")
    assert r1.status_code == 201, r1.text

    # Mantém o histórico antifraude e verifica diretamente, sem depender da existência da conta.
    settings = client.app.state.settings
    with client.app.state.session_factory() as db:
        card = validate_and_fingerprint_card(
            settings=settings,
            card_holder_name=holder,
            card_number=make_valid_card_number(722, brand="visa"),
            card_exp_month=11,
            card_exp_year=2030,
            card_cvv="357",
        )
        other = make_register_payload(email="semuso@outlook.com", org_name="Org", seed=722)
        with pytest.raises(HTTPException) as exc:
            check_and_build_trial_fingerprint(
                db,
                settings=settings,
                email_canonical=validate_and_canonicalize_email("joaoemailb8+novo@googlemail.com").canonical_email,
                cpf_digits=other["cpf"],
                phone_e164=validate_brazil_phone(other["phone"]),
                card=card,
            )
        assert exc.value.status_code == 409
        assert "e-mail" in exc.value.detail

        # Após os 12 meses, a trava antifraude expira.
        fp = db.execute(select(TrialFingerprint)).scalars().one()
        fp.blocked_until = utcnow() - timedelta(days=1)
        db.commit()
        allowed = check_and_build_trial_fingerprint(
            db,
            settings=settings,
            email_canonical=first["email"],
            cpf_digits=other["cpf"],
            phone_e164=validate_brazil_phone(other["phone"]),
            card=card,
        )
        assert allowed.cardholder_name_hash
