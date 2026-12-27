import React, { useState } from "react";
import { Check, CreditCard, QrCode, ShieldCheck, Sparkles, AlertTriangle } from "lucide-react";
import { useApp } from "../context/AppContext";
import type { BillingCycle, BillingProvider, PaymentMethod, PlanKey } from "../types";
import { SAAS_PLANS } from "../lib/saasEngine";
import { createCloudCheckout } from "../lib/saasApi";

export const PlanosView: React.FC = () => {
  const {
    saas,
    budgets,
    importedBases,
    isCloudMode,
    apiConfig,
    quotaStatus,
    can,
    setPlanLocalOrCloud,
  } = useApp();

  const [cycle, setCycle] = useState<BillingCycle>(saas.billingCycle || "MONTHLY");
  const [provider, setProvider] = useState<BillingProvider>("ASAAS");
  const [method, setMethod] = useState<PaymentMethod>("PIX");
  const [busyPlan, setBusyPlan] = useState<PlanKey | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const currentPlanKey: PlanKey = saas.cloudSession?.planKey ?? saas.planKey;

  const handleSelectPlan = async (planKey: PlanKey) => {
    if (!can("billing:manage")) {
      setFeedback("Seu papel RBAC atual não tem permissão para alterar planos ou cobrança.");
      return;
    }
    setBusyPlan(planKey);
    setFeedback(null);
    try {
      if (isCloudMode && saas.cloudSession) {
        const res = await createCloudCheckout(apiConfig.baseUrl, saas.cloudSession.accessToken, {
          planKey,
          billingCycle: cycle,
          provider,
          paymentMethod: method,
        });
        setPlanLocalOrCloud(planKey, provider, cycle);
        setFeedback(
          res.message ||
            `Checkout ${res.provider} criado (${res.mode}) — R$ ${res.amount_brl}. Status: ${res.status}.`
        );
      } else {
        setPlanLocalOrCloud(planKey, provider, cycle);
        setFeedback(
          `Plano ${SAAS_PLANS[planKey].name} ativado em Modo Local/Preview (${provider} • ${method}). Conecte o backend FastAPI para cobrança real.`
        );
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Erro ao processar checkout.");
    } finally {
      setBusyPlan(null);
    }
  };

  const meters = [
    {
      label: "Obras Ativas",
      used: budgets.length,
      max: quotaStatus.plan.maxBudgets,
      pct: quotaStatus.budgetsPercent,
    },
    {
      label: "Membros da Equipe",
      used: saas.members.length,
      max: quotaStatus.plan.maxMembers,
      pct: quotaStatus.membersPercent,
    },
    {
      label: "Bases SQLite Importadas",
      used: importedBases.length,
      max: quotaStatus.plan.maxCustomBases,
      pct: quotaStatus.basesPercent,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Planos &amp; Assinatura Comercial</h1>
          <p className="text-sm text-slate-600">
            Cotas da organização, comparativo comercial e checkout integrado com Asaas (Pix/Boleto/Cartão) e Stripe.
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1 text-xs font-semibold">
          <button
            onClick={() => setCycle("MONTHLY")}
            className={`rounded-md px-3 py-1.5 ${
              cycle === "MONTHLY" ? "bg-brand-600 text-white" : "text-slate-600"
            }`}
          >
            Mensal
          </button>
          <button
            onClick={() => setCycle("ANNUAL")}
            className={`rounded-md px-3 py-1.5 ${
              cycle === "ANNUAL" ? "bg-brand-600 text-white" : "text-slate-600"
            }`}
          >
            Anual (2 meses grátis)
          </button>
        </div>
      </div>

      {/* Medidores de uso */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {meters.map((m) => (
          <div key={m.label} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
              <span>{m.label}</span>
              <span className="text-slate-900">
                {m.used} / {m.max}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className={`h-full rounded-full transition-all ${
                  m.pct >= 90 ? "bg-rose-500" : m.pct >= 70 ? "bg-amber-500" : "bg-brand-600"
                }`}
                style={{ width: `${m.pct}%` }}
              />
            </div>
          </div>
        ))}
      </div>

      {quotaStatus.warnings.length > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
          <div className="space-y-1">
            {quotaStatus.warnings.map((w) => (
              <div key={w}>{w}</div>
            ))}
          </div>
        </div>
      )}

      {/* Preferências de gateway */}
      <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm text-xs">
        <div className="flex items-center gap-2 font-semibold text-slate-700">
          <CreditCard className="h-4 w-4 text-brand-600" />
          Gateway de Pagamento:
        </div>
        <select
          value={provider}
          onChange={(e) => setProvider(e.target.value as BillingProvider)}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold"
        >
          <option value="ASAAS">Asaas (Brasil — Pix, Boleto e Cartão)</option>
          <option value="STRIPE">Stripe (Cartão Internacional)</option>
        </select>

        <div className="flex items-center gap-2 font-semibold text-slate-700">
          <QrCode className="h-4 w-4 text-emerald-600" />
          Forma:
        </div>
        <select
          value={method}
          onChange={(e) => setMethod(e.target.value as PaymentMethod)}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold"
        >
          <option value="PIX">Pix (aprovação imediata)</option>
          <option value="CREDIT_CARD">Cartão de Crédito</option>
          <option value="BOLETO">Boleto Bancário</option>
        </select>

        <span className="ml-auto inline-flex items-center gap-1 text-slate-500">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          Webhooks HMAC/Token verificados no backend
        </span>
      </div>

      {feedback && (
        <div className="rounded-xl border border-brand-200 bg-brand-50 p-4 text-sm font-medium text-brand-900">
          {feedback}
        </div>
      )}

      {/* Cards de planos */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {(["FREE", "PRO", "EMPRESA"] as PlanKey[]).map((key) => {
          const plan = SAAS_PLANS[key];
          const isCurrent = currentPlanKey === key;
          const price = cycle === "ANNUAL" ? plan.priceAnnualBrl : plan.priceMonthlyBrl;
          return (
            <div
              key={key}
              className={`flex flex-col rounded-2xl border p-6 shadow-sm bg-white ${
                plan.highlighted ? "border-brand-500 ring-2 ring-brand-500/20" : "border-slate-200"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-slate-900">{plan.name}</h2>
                {plan.highlighted && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-brand-100 px-2.5 py-0.5 text-[11px] font-semibold text-brand-700">
                    <Sparkles className="h-3 w-3" /> Mais Popular
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-500">{plan.tagline}</p>

              <div className="mt-5 flex items-baseline gap-1">
                <span className="text-3xl font-extrabold text-slate-900">
                  {price === 0 ? "R$ 0" : `R$ ${price.toLocaleString("pt-BR")}`}
                </span>
                <span className="text-xs text-slate-500">/{cycle === "ANNUAL" ? "ano" : "mês"}</span>
              </div>

              <ul className="mt-5 flex-1 space-y-2.5 text-xs text-slate-700">
                {plan.features.map((feat) => (
                  <li key={feat} className="flex items-start gap-2">
                    <Check className="h-4 w-4 shrink-0 text-emerald-600" />
                    <span>{feat}</span>
                  </li>
                ))}
              </ul>

              <button
                onClick={() => handleSelectPlan(key)}
                disabled={isCurrent || busyPlan === key || !can("billing:manage")}
                className={`mt-6 w-full rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors ${
                  isCurrent
                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-default"
                    : plan.highlighted
                    ? "bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
                    : "bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                }`}
              >
                {isCurrent
                  ? "Plano Atual"
                  : busyPlan === key
                  ? "Processando..."
                  : `Selecionar ${plan.name}`}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
