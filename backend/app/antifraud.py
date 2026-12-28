"""Módulo antifraude para cadastro com teste grátis de 7 dias e trava de 12 meses (PCI-DSS safe).

Regras implementadas:
- Validação e canonicalização rigorosa de e-mail (bloqueio de domínios temporários/descartáveis,
  remoção de pontos e +alias na parte local, normalização de subdomínios para o domínio registrável raiz).
- Validação real de CPF (algoritmo módulo 11) + hash HMAC-SHA256 com pepper do servidor.
- Validação de telefone brasileiro (DDD válido + E.164 +55...) + hash HMAC-SHA256.
- Validação de cartão de crédito contra geradores (Stripe SetupIntent quando STRIPE_SECRET_KEY
  estiver configurado; modo local_strict com Luhn + BIN/IIN real + bloqueio de cartões de teste/geradores
  + validade/CVV + fingerprint HMAC-SHA256 sem NUNCA persistir ou logar o número puro do cartão ou CVV).
- Detecção de cartões diferentes do mesmo proprietário (CPF, telefone, e-mail canônico,
  card_fingerprint, nome normalizado do titular e device_fingerprint) com bloqueio de 12 meses (365 dias).
"""
from __future__ import annotations

import hashlib
import hmac
import re
import unicodedata
from dataclasses import dataclass
from datetime import timedelta

import httpx
from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .config import Settings
from .models import TrialFingerprint, utcnow

TRIAL_DAYS = 7
FINGERPRINT_BLOCK_DAYS = 365

# Provedores públicos confiáveis de e-mail
TRUSTED_PUBLIC_PROVIDERS: frozenset[str] = frozenset({
    "gmail.com",
    "googlemail.com",
    "outlook.com",
    "outlook.com.br",
    "hotmail.com",
    "hotmail.com.br",
    "live.com",
    "live.com.br",
    "msn.com",
    "icloud.com",
    "me.com",
    "mac.com",
    "yahoo.com",
    "yahoo.com.br",
    "uol.com.br",
    "bol.com.br",
    "terra.com.br",
    "globo.com",
    "globomail.com",
    "ig.com.br",
    "r7.com",
    "proton.me",
    "protonmail.com",
    "zoho.com",
    "zohomail.com",
    "fastmail.com",
    "aol.com",
})

# Aliases de provedores que apontam para a mesma caixa/provedor
PROVIDER_ALIASES: dict[str, str] = {
    "googlemail.com": "gmail.com",
    "hotmail.com.br": "hotmail.com",
    "live.com.br": "live.com",
    "outlook.com.br": "outlook.com",
    "me.com": "icloud.com",
    "mac.com": "icloud.com",
    "protonmail.com": "proton.me",
    "globomail.com": "globo.com",
}

# Domínios temporários / descartáveis / relay anônimo / teste
DISPOSABLE_DOMAINS: frozenset[str] = frozenset({
    "mailinator.com",
    "mailinator.net",
    "mailinator.org",
    "guerrillamail.com",
    "guerrillamail.net",
    "guerrillamail.org",
    "guerrillamail.biz",
    "guerrillamail.de",
    "guerrillamail.info",
    "guerrillamailblock.com",
    "sharklasers.com",
    "grr.la",
    "pokemail.net",
    "spam4.me",
    "tempmail.com",
    "tempmail.net",
    "tempmail.org",
    "temp-mail.org",
    "temp-mail.io",
    "temp-mail.ru",
    "tempmailo.com",
    "tmpmail.org",
    "tmpmail.net",
    "10minutemail.com",
    "10minutemail.net",
    "10minutemail.org",
    "10minemail.com",
    "yopmail.com",
    "yopmail.fr",
    "yopmail.net",
    "trashmail.com",
    "trashmail.net",
    "trashmail.me",
    "trashmail.org",
    "getnada.com",
    "nada.email",
    "dispostable.com",
    "mohmal.com",
    "fakemail.net",
    "fakeinbox.com",
    "emailfake.com",
    "burnermail.io",
    "maildrop.cc",
    "throwawaymail.com",
    "throwaway.email",
    "mailnesia.com",
    "mintemail.com",
    "mytemp.email",
    "tempinbox.com",
    "mailcatch.com",
    "emailondeck.com",
    "discard.email",
    "getairmail.com",
    "harakirimail.com",
    "inboxkitten.com",
    "jetable.org",
    "moakt.com",
    "mt2015.com",
    "spamgourmet.com",
    "tempail.com",
    "tempr.email",
    "wegwerfmail.de",
    "crazymailing.com",
    "generator.email",
    "mailtemp.net",
    "dropmail.me",
    "33mail.com",
    "anonaddy.com",
    "addy.io",
    "simplelogin.com",
    "simplelogin.co",
    "relay.firefox.com",
    "duck.com",
    "privaterelay.appleid.com",
    "example.com",
    "example.org",
    "example.net",
    "test.com",
    "invalid.com",
    "localhost",
})

DISPOSABLE_KEYWORDS: tuple[str, ...] = (
    "tempmail",
    "temp-mail",
    "guerrilla",
    "mailinator",
    "yopmail",
    "trashmail",
    "throwaway",
    "fakemail",
    "burnermail",
    "disposable",
    "10minute",
    "minutemail",
    "spambox",
    "dropmail",
)

SUSPICIOUS_TLDS: frozenset[str] = frozenset({
    "tk",
    "ml",
    "ga",
    "cf",
    "gq",
    "xyz",
    "top",
    "click",
    "loan",
    "work",
    "pw",
    "buzz",
    "icu",
    "cfd",
    "sbs",
    "invalid",
    "test",
    "local",
})

COMPOUND_PUBLIC_SUFFIXES: frozenset[str] = frozenset({
    "com.br",
    "org.br",
    "net.br",
    "gov.br",
    "edu.br",
    "eng.br",
    "arq.br",
    "ind.br",
    "adv.br",
    "inf.br",
    "adm.br",
    "cnt.br",
    "eco.br",
    "co.uk",
    "org.uk",
    "com.au",
    "com.ar",
    "com.mx",
    "com.pt",
    "co.jp",
})

VALID_BR_DDDS: frozenset[str] = frozenset({
    "11", "12", "13", "14", "15", "16", "17", "18", "19",
    "21", "22", "24", "27", "28",
    "31", "32", "33", "34", "35", "37", "38",
    "41", "42", "43", "44", "45", "46", "47", "48", "49",
    "51", "53", "54", "55",
    "61", "62", "63", "64", "65", "66", "67", "68", "69",
    "71", "73", "74", "75", "77", "79",
    "81", "82", "83", "84", "85", "86", "87", "88", "89",
    "91", "92", "93", "94", "95", "96", "97", "98", "99",
})

# Prefixos / BINs de cartões de teste de gateways e geradores conhecidos
KNOWN_TEST_CARD_PREFIXES: tuple[str, ...] = (
    "424242",  # Stripe Visa test
    "400000",  # Stripe / generic Visa test
    "400005",  # Stripe Visa debit test
    "400002",  # Stripe Visa decline test
    "400010",  # Generic Visa test
    "401288",  # Visa test
    "411111",  # Universal Visa test (Asaas, PagSeguro, Cielo, 4Devs)
    "422222",  # Visa test
    "444433",  # Visa test
    "555555",  # Mastercard test
    "510510",  # Stripe Mastercard test
    "520082",  # Mastercard test
    "510008",  # Mastercard test
    "543111",  # Mastercard test
    "222300",  # Mastercard 2-series test
    "222100",  # Mastercard 2-series test
    "378282",  # Amex test
    "371449",  # Amex test
    "378734",  # Amex test
    "601111",  # Discover test
    "601100",  # Discover test
    "305693",  # Diners test
    "385200",  # Diners test
    "353011",  # JCB test
    "356600",  # JCB test
)

# Prefixos BIN oficiais Elo Brasil (principais faixas)
ELO_PREFIXES: tuple[str, ...] = (
    "401178", "401179", "431274", "438935", "451416", "457393", "457631", "457632",
    "504175", "627780", "636297", "636368", "650031", "650032", "650033", "650035",
    "650036", "650037", "650038", "650039", "650040", "650041", "650042", "650043",
    "650044", "650045", "650046", "650047", "650048", "650049", "650050", "650051",
    "650405", "650406", "650407", "650408", "650409", "650410", "650411", "650412",
    "650413", "650414", "650415", "650416", "650417", "650418", "650419", "650420",
    "650485", "650486", "650487", "650488", "650489", "650490", "650491", "650492",
    "650493", "650494", "650495", "650496", "650497", "650498", "650499", "650500",
    "650541", "650542", "650598", "650700", "650701", "650720", "650721", "650901",
    "650902", "650920", "651652", "651653", "655000", "655001", "655021", "655022",
)

EMAIL_REGEX = re.compile(r"^[a-z0-9._%+-]{1,64}@[a-z0-9.-]+\.[a-z]{2,24}$")
INVALID_TEST_HOLDER_NAMES: frozenset[str] = frozenset({
    "teste teste",
    "test test",
    "test card",
    "cartao teste",
    "cartao de teste",
    "fake name",
    "fake card",
    "gerador cartao",
    "fulano de tal",
    "nome teste",
    "usuario teste",
})


@dataclass(frozen=True)
class EmailValidationResult:
    raw_email: str
    canonical_email: str
    registrable_domain: str


@dataclass(frozen=True)
class CardVerificationResult:
    fingerprint: str
    brand: str
    last4: str
    exp_month: int
    exp_year: int
    holder_name_normalized: str
    verification_mode: str  # "asaas_live" | "stripe_live" | "local_strict"


def hash_identifier(value: str, pepper: str, namespace: str) -> str:
    """Gera HMAC-SHA256 irreversível com pepper do servidor (nunca armazena dado sensível puro)."""
    key = (pepper or "orcaobras-antifraud-pepper").encode("utf-8")
    msg = f"{namespace}:{value}".encode("utf-8")
    return hmac.new(key, msg, hashlib.sha256).hexdigest()


def extract_registrable_domain(domain: str) -> str:
    """Extrai o domínio registrável raiz (ex.: sub.empresa.com.br -> empresa.com.br)."""
    labels = [lbl for lbl in domain.strip().lower().split(".") if lbl]
    if len(labels) <= 2:
        return ".".join(labels)
    last_two = ".".join(labels[-2:])
    if last_two in COMPOUND_PUBLIC_SUFFIXES and len(labels) >= 3:
        return ".".join(labels[-3:])
    return last_two


def validate_and_canonicalize_email(raw_email: str) -> EmailValidationResult:
    """Valida e-mail contra provedores descartáveis/temporários e canonicaliza pontos, +alias e subdomínios."""
    email = (raw_email or "").strip().lower()
    if not email or "@" not in email or not EMAIL_REGEX.match(email):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Informe um endereço de e-mail válido.",
        )

    local, domain = email.split("@", 1)
    if ".." in domain or domain.startswith(".") or domain.endswith(".") or ".." in local:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Endereço de e-mail malformado.",
        )

    labels = domain.split(".")
    if any(not lbl or lbl.startswith("-") or lbl.endswith("-") for lbl in labels):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Domínio de e-mail inválido.",
        )

    tld = labels[-1]
    if tld in SUSPICIOUS_TLDS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="E-mails com domínios descartáveis ou pouco confiáveis não são permitidos.",
        )

    registrable = extract_registrable_domain(domain)

    # Bloqueia domínios descartáveis/temporários (exatos ou por palavra-chave)
    if (
        domain in DISPOSABLE_DOMAINS
        or registrable in DISPOSABLE_DOMAINS
        or any(kw in domain for kw in DISPOSABLE_KEYWORDS)
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "E-mails temporários ou descartáveis não são permitidos. "
                "Utilize um e-mail pessoal confiável (Gmail, Outlook, iCloud, Yahoo, UOL, Proton) ou corporativo."
            ),
        )

    # Rejeita subdomínios falsos de provedores públicos (ex.: joao@x.gmail.com)
    if domain != registrable and registrable in TRUSTED_PUBLIC_PROVIDERS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Subdomínios de provedores públicos de e-mail não são permitidos.",
        )

    # Para domínios corporativos (fora da lista de provedores públicos), exige domínio legítimo mínimo
    if registrable not in TRUSTED_PUBLIC_PROVIDERS:
        root_name = registrable.split(".")[0]
        if len(root_name) < 3 or root_name.isdigit():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Domínio de e-mail pouco confiável ou inválido. Use um provedor conhecido ou domínio corporativo.",
            )

    # Canonicalização anti-alias, anti-ponto e anti-subdomínio:
    # - sub.empresa.com.br -> empresa.com.br
    # - googlemail.com -> gmail.com
    # - j.o.a.o+teste@gmail.com -> joao@gmail.com
    canonical_domain = PROVIDER_ALIASES.get(registrable, registrable)
    local_base = local.split("+", 1)[0]
    canonical_local = local_base.replace(".", "")
    if not canonical_local:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Parte local do e-mail inválida.",
        )

    canonical_email = f"{canonical_local}@{canonical_domain}"
    return EmailValidationResult(
        raw_email=email,
        canonical_email=canonical_email,
        registrable_domain=canonical_domain,
    )


def validate_cpf(raw_cpf: str) -> tuple[str, str]:
    """Valida CPF real pelo algoritmo módulo 11 e retorna (digits_11, cpf_mascarado)."""
    digits = re.sub(r"\D+", "", raw_cpf or "")
    if len(digits) != 11 or len(set(digits)) == 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="CPF inválido. Informe um CPF brasileiro válido com 11 dígitos.",
        )

    nums = [int(ch) for ch in digits]
    s1 = sum(nums[i] * (10 - i) for i in range(9))
    d1 = (s1 * 10) % 11
    d1 = 0 if d1 == 10 else d1
    if nums[9] != d1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="CPF inválido (dígito verificador incorreto).",
        )

    s2 = sum(nums[i] * (11 - i) for i in range(10))
    d2 = (s2 * 10) % 11
    d2 = 0 if d2 == 10 else d2
    if nums[10] != d2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="CPF inválido (dígito verificador incorreto).",
        )

    masked = f"***.***.{digits[6:9]}-{digits[9:11]}"
    return digits, masked


def validate_brazil_phone(raw_phone: str) -> str:
    """Valida telefone brasileiro (DDD válido + 10 ou 11 dígitos) e normaliza para E.164 (+55...)."""
    digits = re.sub(r"\D+", "", raw_phone or "")
    if digits.startswith("55") and len(digits) in (12, 13):
        digits = digits[2:]

    if len(digits) not in (10, 11):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Telefone inválido. Informe DDD + número brasileiro válido (ex.: (85) 99999-9999).",
        )

    ddd = digits[:2]
    local_number = digits[2:]
    if ddd not in VALID_BR_DDDS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"DDD brasileiro inválido ({ddd}).",
        )

    if len(digits) == 11 and not local_number.startswith("9"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Número de celular brasileiro com 11 dígitos deve iniciar com 9 após o DDD.",
        )

    if len(set(local_number)) == 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Número de telefone inválido (sequência repetida).",
        )

    return f"+55{digits}"


def normalize_person_name(raw_name: str) -> str:
    """Normaliza nome do titular (sem acentos, minúsculo, espaços colapsados) para detecção do mesmo proprietário."""
    text = unicodedata.normalize("NFKD", (raw_name or "").strip())
    ascii_text = "".join(ch for ch in text if not unicodedata.combining(ch))
    cleaned = re.sub(r"[^a-zA-Z\s]+", " ", ascii_text).lower()
    normalized = re.sub(r"\s+", " ", cleaned).strip()
    parts = [p for p in normalized.split(" ") if p]
    if len(parts) < 2 or len(normalized.replace(" ", "")) < 5:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Informe o nome completo do titular do cartão (nome e sobrenome).",
        )
    if normalized in INVALID_TEST_HOLDER_NAMES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nome do titular do cartão inválido.",
        )
    return normalized


def _luhn_valid(digits: str) -> bool:
    total = 0
    reverse = digits[::-1]
    for idx, ch in enumerate(reverse):
        n = int(ch)
        if idx % 2 == 1:
            n *= 2
            if n > 9:
                n -= 9
        total += n
    return total % 10 == 0


def detect_card_brand(digits: str) -> str | None:
    """Detecta a bandeira por BIN/IIN real e valida o comprimento padrão."""
    length = len(digits)
    if digits.startswith(ELO_PREFIXES) and length == 16:
        return "elo"
    if (digits.startswith("606282") or digits.startswith("3841")) and length in (13, 16, 19):
        return "hipercard"
    if (digits.startswith("34") or digits.startswith("37")) and length == 15:
        return "amex"
    if digits.startswith("4") and length in (13, 16, 19):
        return "visa"
    if length == 16:
        first2 = int(digits[:2])
        first4 = int(digits[:4])
        if (51 <= first2 <= 55) or (2221 <= first4 <= 2720):
            return "mastercard"
    if (digits.startswith("36") or digits.startswith("38") or digits.startswith("300") or digits.startswith("305")) and length == 14:
        return "diners"
    if (digits.startswith("6011") or digits.startswith("65")) and length == 16:
        return "discover"
    return None


def _looks_like_generated_or_test_card(digits: str) -> bool:
    """Detecta cartões de teste conhecidos de gateways e padrões sintéticos de geradores."""
    if digits.startswith(KNOWN_TEST_CARD_PREFIXES):
        return True
    # 6+ dígitos idênticos seguidos (ex.: 4532000000123456)
    if re.search(r"(\d)\1{5,}", digits):
        return True
    # Sequências crescentes ou decrescentes de 6+ dígitos
    for seq in ("012345", "123456", "234567", "345678", "456789", "987654", "876543", "765432", "654321", "543210"):
        if seq in digits:
            return True
    # Padrão alternado de 2 dígitos repetido 4+ vezes (ex.: 42424242, 51515151)
    if re.search(r"(\d\d)\1{3,}", digits):
        return True
    return False


def create_stripe_setup_intent(settings: Settings, customer_email: str | None = None) -> dict:
    """Informa o modo de validação de cartão (Asaas, Stripe SetupIntent R$ 0 ou local_strict)."""
    if settings.asaas_api_key and not settings.stripe_secret_key:
        return {
            "mode": "asaas_live",
            "provider": "ASAAS",
            "setup_intent_id": None,
            "client_secret": None,
            "message": "Validação e tokenização online de cartão via Asaas ativa.",
        }
    if not settings.stripe_secret_key:
        return {
            "mode": "local_strict",
            "provider": "ASAAS",
            "setup_intent_id": None,
            "client_secret": None,
            "message": (
                "Validação local rigorosa ativa (Luhn + BIN/IIN + bloqueio de cartões de teste/geradores + "
                "fingerprint HMAC sem armazenar o número do cartão). "
                "Configure ASAAS_API_KEY (cartão/Boleto/Pix > R$ 160) ou STRIPE_SECRET_KEY (Pix <= R$ 160) "
                "na Vercel para validação online junto às bandeiras."
            ),
        }

    form_data: dict[str, str] = {
        "payment_method_types[0]": "card",
        "usage": "off_session",
        "description": "OrçaObras Pro — Validação de cartão para teste grátis de 7 dias (R$ 0,00)",
    }
    if customer_email:
        form_data["metadata[customer_email]"] = customer_email.strip().lower()

    resp = httpx.post(
        "https://api.stripe.com/v1/setup_intents",
        headers={"Authorization": f"Bearer {settings.stripe_secret_key}"},
        data=form_data,
        timeout=15.0,
    )
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Falha ao iniciar validação do cartão no Stripe ({resp.status_code}).",
        )
    data = resp.json()
    return {
        "mode": "stripe_live",
        "setup_intent_id": str(data.get("id") or ""),
        "client_secret": str(data.get("client_secret") or ""),
        "status": str(data.get("status") or ""),
    }


def _verify_stripe_setup_intent(
    settings: Settings,
    *,
    setup_intent_id: str,
    holder_name: str,
) -> CardVerificationResult:
    """Consulta o SetupIntent confirmado no Stripe e extrai o card.fingerprint oficial (sem nunca ver o PAN)."""
    resp = httpx.get(
        f"https://api.stripe.com/v1/setup_intents/{setup_intent_id}",
        params={"expand[]": "payment_method"},
        headers={"Authorization": f"Bearer {settings.stripe_secret_key}"},
        timeout=15.0,
    )
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Não foi possível confirmar a validação do cartão junto à bandeira (Stripe).",
        )
    data = resp.json()
    if data.get("status") != "succeeded":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="O cartão foi recusado na validação junto à bandeira. Utilize um cartão de crédito válido.",
        )

    pm = data.get("payment_method")
    if not isinstance(pm, dict) or not isinstance(pm.get("card"), dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Método de pagamento do cartão não encontrado no SetupIntent.",
        )

    card = pm["card"]
    fingerprint = str(card.get("fingerprint") or "").strip()
    if not fingerprint:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Fingerprint do cartão não retornado pelo gateway.",
        )

    billing_name = ((pm.get("billing_details") or {}).get("name") or "").strip()
    normalized_holder = normalize_person_name(holder_name or billing_name)

    return CardVerificationResult(
        fingerprint=f"stripe:{fingerprint}",
        brand=str(card.get("brand") or "unknown").lower(),
        last4=str(card.get("last4") or "0000")[-4:],
        exp_month=int(card.get("exp_month") or 1),
        exp_year=int(card.get("exp_year") or 2030),
        holder_name_normalized=normalized_holder,
        verification_mode="stripe_live",
    )


def validate_and_fingerprint_card(
    *,
    settings: Settings,
    card_holder_name: str,
    card_number: str | None = None,
    card_exp_month: int | None = None,
    card_exp_year: int | None = None,
    card_cvv: str | None = None,
    stripe_setup_intent_id: str | None = None,
) -> CardVerificationResult:
    """Valida cartão de crédito e gera fingerprint seguro sem nunca persistir PAN ou CVV."""
    # Caminho 1: Stripe SetupIntent já confirmado no frontend (modo produção com bandeira real)
    if stripe_setup_intent_id and settings.stripe_secret_key:
        return _verify_stripe_setup_intent(
            settings,
            setup_intent_id=stripe_setup_intent_id.strip(),
            holder_name=card_holder_name,
        )

    # Caminho 2: Validação local rigorosa (Luhn + BIN/IIN + bloqueio de geradores/cartões de teste + validade/CVV)
    normalized_holder = normalize_person_name(card_holder_name)

    pan_digits = re.sub(r"\D+", "", card_number or "")
    cvv_digits = re.sub(r"\D+", "", card_cvv or "")

    if not pan_digits or not (13 <= len(pan_digits) <= 19):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Número do cartão de crédito inválido.",
        )

    brand = detect_card_brand(pan_digits)
    if brand is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Bandeira ou BIN do cartão não reconhecido. Utilize Visa, Mastercard, Elo, Amex ou Hipercard.",
        )

    if not _luhn_valid(pan_digits):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Número do cartão de crédito inválido (falha na verificação de integridade).",
        )

    if _looks_like_generated_or_test_card(pan_digits):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Cartão recusado: identificamos um cartão de teste ou criado por gerador. "
                "Informe um cartão de crédito real e válido."
            ),
        )

    # Validade
    if card_exp_month is None or card_exp_year is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Informe a data de validade do cartão (mês e ano).",
        )
    exp_month = int(card_exp_month)
    exp_year = int(card_exp_year)
    if exp_year < 100:
        exp_year += 2000

    now = utcnow()
    if exp_month < 1 or exp_month > 12 or exp_year > now.year + 15:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Data de validade do cartão inválida.",
        )
    if (exp_year, exp_month) < (now.year, now.month):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cartão de crédito vencido. Informe um cartão dentro da validade.",
        )

    # CVV
    expected_cvv_len = 4 if brand == "amex" else 3
    if len(cvv_digits) != expected_cvv_len or cvv_digits in ("000", "0000"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Código de segurança (CVV) inválido ({expected_cvv_len} dígitos obrigatórios).",
        )

    verification_mode = "local_strict"
    # Caminho Asaas online: quando ASAAS_API_KEY estiver configurado, valida/tokeniza o cartão no Asaas
    if settings.asaas_api_key:
        asaas_base = settings.asaas_api_url.rstrip("/")
        tok_resp = httpx.post(
            f"{asaas_base}/creditCard/tokenize",
            headers={
                "access_token": settings.asaas_api_key,
                "Content-Type": "application/json",
            },
            json={
                "creditCard": {
                    "holderName": card_holder_name.strip(),
                    "number": pan_digits,
                    "expiryMonth": f"{exp_month:02d}",
                    "expiryYear": str(exp_year),
                    "ccv": cvv_digits,
                }
            },
            timeout=15.0,
        )
        if tok_resp.status_code >= 400:
            del pan_digits
            del cvv_digits
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cartão recusado na validação online junto à bandeira (Asaas). Informe um cartão válido.",
            )
        verification_mode = "asaas_live"

    # Gera fingerprint irreversível e descarta PAN/CVV imediatamente
    fingerprint = hash_identifier(pan_digits, settings.jwt_secret, "card_pan")
    last4 = pan_digits[-4:]
    del pan_digits
    del cvv_digits

    return CardVerificationResult(
        fingerprint=fingerprint,
        brand=brand,
        last4=last4,
        exp_month=exp_month,
        exp_year=exp_year,
        holder_name_normalized=normalized_holder,
        verification_mode=verification_mode,
    )


def check_and_build_trial_fingerprint(
    db: Session,
    *,
    settings: Settings,
    email_canonical: str,
    cpf_digits: str,
    phone_e164: str,
    card: CardVerificationResult,
    device_fingerprint: str | None = None,
    organization_id: str | None = None,
    user_id: str | None = None,
) -> TrialFingerprint:
    """Verifica trava de 12 meses contra reutilização de e-mail, CPF, telefone, cartão, titular ou dispositivo."""
    now = utcnow()
    pepper = settings.jwt_secret

    email_hash = hash_identifier(email_canonical, pepper, "email_canonical")
    cpf_hash = hash_identifier(cpf_digits, pepper, "cpf")
    phone_hash = hash_identifier(phone_e164, pepper, "phone_e164")
    holder_hash = hash_identifier(card.holder_name_normalized, pepper, "cardholder_name")
    device_hash = (
        hash_identifier(device_fingerprint.strip(), pepper, "device_fp")
        if device_fingerprint and device_fingerprint.strip()
        else None
    )

    conditions = [
        TrialFingerprint.email_canonical_hash == email_hash,
        TrialFingerprint.cpf_hash == cpf_hash,
        TrialFingerprint.phone_hash == phone_hash,
        TrialFingerprint.card_fingerprint == card.fingerprint,
        TrialFingerprint.cardholder_name_hash == holder_hash,
    ]
    if device_hash is not None:
        conditions.append(TrialFingerprint.device_fingerprint_hash == device_hash)

    existing = db.execute(
        select(TrialFingerprint).where(
            TrialFingerprint.blocked_until > now,
            or_(*conditions),
        )
    ).scalars().first()

    if existing is not None:
        reasons: list[str] = []
        if existing.email_canonical_hash == email_hash:
            reasons.append("e-mail ou variação equivalente")
        if existing.cpf_hash == cpf_hash:
            reasons.append("CPF")
        if existing.phone_hash == phone_hash:
            reasons.append("telefone")
        if existing.card_fingerprint == card.fingerprint:
            reasons.append("cartão de crédito")
        elif existing.cardholder_name_hash == holder_hash:
            reasons.append("mesmo titular do cartão")
        if device_hash is not None and existing.device_fingerprint_hash == device_hash:
            reasons.append("mesmo dispositivo")
        reason_text = ", ".join(reasons) if reasons else "dados já utilizados"
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Identificamos um teste grátis já utilizado nos últimos 12 meses com estes dados ({reason_text}). "
                "Para continuar, assine o plano Premium."
            ),
        )

    return TrialFingerprint(
        organization_id=organization_id,
        user_id=user_id,
        email_canonical_hash=email_hash,
        cpf_hash=cpf_hash,
        phone_hash=phone_hash,
        card_fingerprint=card.fingerprint,
        cardholder_name_hash=holder_hash,
        device_fingerprint_hash=device_hash,
        card_brand=card.brand,
        card_last4=card.last4,
        card_verification_mode=card.verification_mode,
        blocked_until=now + timedelta(days=FINGERPRINT_BLOCK_DAYS),
    )
