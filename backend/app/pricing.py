"""Tabela de preços do plano por ciclo e forma de pagamento (fonte da verdade: backend)."""
from __future__ import annotations

import os
from decimal import ROUND_CEILING, Decimal, InvalidOperation

PAYMENT_METHODS = ("PIX", "CREDIT_CARD", "BOLETO")
BILLING_CYCLES = ("MONTHLY", "ANNUAL")

# Preço-base por ciclo (valor cobrado no Pix).
DEFAULT_BASE_PRICES: dict[str, str] = {
    "MONTHLY": "60.00",
    "ANNUAL": "600.00",
}

# Custos padrão do gateway por cobrança recebida: valor fixo (R$) e percentual (%).
# Podem ser sobrescritos por variáveis de ambiente.
DEFAULT_METHOD_COSTS: dict[str, tuple[str, str]] = {
    "PIX": ("1.99", "0"),
    "BOLETO": ("1.99", "0"),
    "CREDIT_CARD": ("0.49", "2.99"),
}

_ENV_COST_KEYS: dict[str, tuple[str, str]] = {
    "PIX": ("ASAAS_COST_PIX_FIXED", "ASAAS_COST_PIX_PERCENT"),
    "BOLETO": ("ASAAS_COST_BOLETO_FIXED", "ASAAS_COST_BOLETO_PERCENT"),
    "CREDIT_CARD": ("ASAAS_COST_CARD_FIXED", "ASAAS_COST_CARD_PERCENT"),
}
_ENV_BASE_KEYS: dict[str, str] = {
    "MONTHLY": "PLAN_BASE_PRICE_MONTHLY",
    "ANNUAL": "PLAN_BASE_PRICE_ANNUAL",
}

_CENT = Decimal("0.01")


def _env_decimal(name: str, default: str) -> Decimal:
    raw = (os.environ.get(name) or "").strip().replace(",", ".")
    if not raw:
        return Decimal(default)
    try:
        value = Decimal(raw)
    except InvalidOperation:
        return Decimal(default)
    return value if value >= 0 else Decimal(default)


def base_price(billing_cycle: str) -> Decimal:
    cycle = billing_cycle if billing_cycle in BILLING_CYCLES else "MONTHLY"
    return _env_decimal(_ENV_BASE_KEYS[cycle], DEFAULT_BASE_PRICES[cycle]).quantize(_CENT)


def method_cost(payment_method: str) -> tuple[Decimal, Decimal]:
    method = payment_method if payment_method in PAYMENT_METHODS else "PIX"
    fixed_default, pct_default = DEFAULT_METHOD_COSTS[method]
    fixed_key, pct_key = _ENV_COST_KEYS[method]
    return _env_decimal(fixed_key, fixed_default), _env_decimal(pct_key, pct_default)


def price_for(billing_cycle: str, payment_method: str) -> Decimal:
    """Preço cobrado = ceil_cent((base - custo_pix + custo_fixo) / (1 - percentual))."""
    base = base_price(billing_cycle)
    if payment_method == "PIX" or payment_method not in PAYMENT_METHODS:
        return base
    pix_fixed, pix_pct = method_cost("PIX")
    reference_net = base - (pix_fixed + base * pix_pct / Decimal(100))
    fixed, pct = method_cost(payment_method)
    ratio = Decimal(1) - pct / Decimal(100)
    if ratio <= 0:
        return base
    raw = (reference_net + fixed) / ratio
    price = raw.quantize(_CENT, rounding=ROUND_CEILING)
    return max(price, base)


def prices_by_method() -> dict[str, dict[str, str]]:
    return {
        cycle: {method: f"{price_for(cycle, method):.2f}" for method in PAYMENT_METHODS}
        for cycle in BILLING_CYCLES
    }
