"""Catálogo de planos comerciais SaaS (Teste Grátis 7 dias -> Plano Premium) e verificação de cotas."""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

from fastapi import HTTPException, status


@dataclass(frozen=True)
class PlanSpec:
    key: str
    name: str
    description: str
    price_monthly_brl: str
    price_annual_brl: str
    max_budgets: int
    max_members: int
    max_custom_bases: int
    cloud_sync: bool
    monthly_auto_bases: bool
    audit_retention_days: int
    api_access: bool
    bases_rate_limit_per_min: int
    trial_days: int
    features: list[str]


PLANS: dict[str, PlanSpec] = {
    "PREMIUM": PlanSpec(
        key="PREMIUM",
        name="Premium",
        description="Teste grátis por 7 dias com acesso completo; após o período, assinatura Premium.",
        price_monthly_brl="149.00",
        price_annual_brl="1490.00",
        max_budgets=50,
        max_members=10,
        max_custom_bases=20,
        cloud_sync=True,
        monthly_auto_bases=True,
        audit_retention_days=365,
        api_access=True,
        bases_rate_limit_per_min=300,
        trial_days=7,
        features=[
            "7 dias de teste grátis com acesso total",
            "Até 50 obras ativas sincronizadas na nuvem",
            "Até 10 membros com papéis RBAC",
            "Base oficial SINAPI 27 UFs e SEINFRA atualizadas",
            "Importação BIM/IFC, Gantt CPM, RDO, Compras e Financeiro",
            "Trilha de auditoria de 1 ano e pacote licitação CAIXA/TCU",
        ],
    ),
    "EMPRESA": PlanSpec(
        key="EMPRESA",
        name="Empresa",
        description="Para construtoras multi-obras, órgãos públicos e licitações em escala.",
        price_monthly_brl="399.00",
        price_annual_brl="3990.00",
        max_budgets=500,
        max_members=100,
        max_custom_bases=100,
        cloud_sync=True,
        monthly_auto_bases=True,
        audit_retention_days=1825,
        api_access=True,
        bases_rate_limit_per_min=1200,
        trial_days=7,
        features=[
            "Até 500 obras ativas e 100 usuários com RBAC completo",
            "Todas as bases oficiais em PostgreSQL multi-schema",
            "API REST dedicada e webhooks de integração",
            "Trilha de auditoria de 5 anos para compliance TCU",
            "Suporte prioritário e implantação com domínio próprio",
        ],
    ),
}

# Compatibilidade interna para organizações legadas ou testes de retenção/cota antigos
LEGACY_PLANS: dict[str, PlanSpec] = {
    "PRO": PLANS["PREMIUM"],
    "FREE": PlanSpec(
        key="FREE",
        name="Legado",
        description="Plano legado descontinuado.",
        price_monthly_brl="0.00",
        price_annual_brl="0.00",
        max_budgets=3,
        max_members=1,
        max_custom_bases=2,
        cloud_sync=True,
        monthly_auto_bases=False,
        audit_retention_days=30,
        api_access=False,
        bases_rate_limit_per_min=60,
        trial_days=0,
        features=[],
    ),
}


def normalize_plan_key(plan_key: str) -> str:
    key = (plan_key or "PREMIUM").strip().upper()
    if key == "PRO":
        return "PREMIUM"
    return key


def get_plan(plan_key: str) -> PlanSpec:
    key = (plan_key or "PREMIUM").strip().upper()
    if key in PLANS:
        return PLANS[key]
    if key in LEGACY_PLANS:
        return LEGACY_PLANS[key]
    return PLANS["PREMIUM"]


def list_plans_dict() -> list[dict[str, Any]]:
    return [asdict(p) for p in PLANS.values()]


def enforce_budget_quota(plan_key: str, active_budget_count: int) -> None:
    plan = get_plan(plan_key)
    if active_budget_count >= plan.max_budgets:
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail=(
                f"Limite do plano {plan.name} atingido ({plan.max_budgets} obras ativas). "
                "Faça upgrade em Planos & Assinatura para criar mais obras."
            ),
        )


def enforce_member_quota(plan_key: str, active_member_count: int) -> None:
    plan = get_plan(plan_key)
    if active_member_count >= plan.max_members:
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail=(
                f"Limite de membros do plano {plan.name} atingido ({plan.max_members} usuários). "
                "Faça upgrade para adicionar mais membros."
            ),
        )


def get_bases_rate_limit(plan_key: str) -> int:
    return get_plan(plan_key).bases_rate_limit_per_min
