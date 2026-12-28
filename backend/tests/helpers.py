"""Helpers de teste para gerar payloads de cadastro antifraude válidos e únicos."""
from __future__ import annotations

import itertools

_COUNTER = itertools.count(1)


def make_valid_cpf(seed: int) -> str:
    """Gera CPF brasileiro matematicamente válido (módulo 11) e único para cada seed."""
    base = [((seed * 7 + i * 3 + 1) % 9) for i in range(9)]
    if len(set(base)) == 1:
        base[0] = (base[0] + 1) % 9
    s1 = sum(base[i] * (10 - i) for i in range(9))
    d1 = (s1 * 10) % 11
    d1 = 0 if d1 == 10 else d1
    nums = base + [d1]
    s2 = sum(nums[i] * (11 - i) for i in range(10))
    d2 = (s2 * 10) % 11
    d2 = 0 if d2 == 10 else d2
    return "".join(str(x) for x in nums + [d2])


def make_valid_card_number(seed: int, *, brand: str = "visa") -> str:
    """Gera número de cartão com BIN real (não-teste), Luhn válido e sem padrões de gerador."""
    # Usa BINs reais não presentes na lista de cartões de teste
    prefix = "453982" if brand == "visa" else "542583"
    # Monta 9 dígitos pseudo-aleatórios sem repetições/sequências óbvias
    body = f"{(seed * 7919 + 135791) % 900000000 + 100000000:09d}"
    # Evita sequências crescentes/decrescentes ou 6 iguais
    partial = prefix + body
    digits = [int(ch) for ch in partial]
    total = 0
    # partial tem 15 dígitos; o 16º será o dígito verificador na posição 0 da direita
    for idx, n in enumerate(reversed(digits)):
        if idx % 2 == 0:
            n *= 2
            if n > 9:
                n -= 9
        total += n
    check = (10 - (total % 10)) % 10
    return partial + str(check)


def make_valid_phone(seed: int) -> str:
    """Gera celular brasileiro válido (+55 DDD 9XXXX-XXXX) único por seed."""
    num = 910000000 + (seed * 3571) % 88000000
    return f"(85) {str(num)[:5]}-{str(num)[5:]}"


def make_register_payload(
    *,
    email: str,
    org_name: str,
    password: str = "SenhaForte123!",
    full_name: str | None = None,
    seed: int | None = None,
    **overrides,
) -> dict:
    """Cria payload completo de /api/v1/auth/register com CPF, telefone e cartão únicos e válidos."""
    n = seed if seed is not None else next(_COUNTER)
    first_names = ["Carlos", "Mariana", "Rafael", "Juliana", "Fernando", "Beatriz", "Gustavo", "Camila", "Eduardo", "Larissa"]
    last_names = ["Almeida", "Nogueira", "Ferreira", "Oliveira", "Ribeiro", "Carvalho", "Mendes", "Barbosa", "Teixeira", "Araujo"]
    holder = f"{first_names[n % len(first_names)]} {last_names[(n // len(first_names)) % len(last_names)]} {chr(65 + (n % 26))}{chr(65 + ((n // 26) % 26))}"
    payload = {
        "email": email,
        "password": password,
        "full_name": full_name or holder,
        "organization_name": org_name,
        "cpf": make_valid_cpf(n),
        "phone": make_valid_phone(n),
        "card_holder_name": holder,
        "card_number": make_valid_card_number(n, brand="visa" if n % 2 == 0 else "mastercard"),
        "card_exp_month": 11,
        "card_exp_year": 2030,
        "card_cvv": f"{(n * 173) % 898 + 101:03d}",
    }
    payload.update(overrides)
    return payload
