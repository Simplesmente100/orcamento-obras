import React, { useState } from "react";
import { AlertTriangle, Check, Copy, CreditCard, ExternalLink, FileText, QrCode, ShieldCheck, Sparkles } from "lucide-react";
import { useApp } from "../context/AppContext";
import type { BillingCycle, PaymentMethod, PlanKey } from "../types";
import { COMMERCIAL_PLANS, PAYMENT_METHOD_LABELS, SAAS_PLANS, formatBrlPrice } from "../lib/saasEngine";
import { usePlanPrices } from "../lib/planPricing";
import { createCloudCheckout } from "../lib/saasApi";
import { getGatewayRoutingLabel, selectPaymentProvider } from "../lib/antifraud";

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
    setCloudSession,
  } = useApp();

  const [cycle, setCycle] = useState<BillingCycle>(saas.billingCycle || "MONTHLY");
  const [method, setMethod] = useState<PaymentMethod>("PIX");
  const [payerDoc, setPayerDoc] = useState<string>("");
  const [busyPlan, setBusyPlan] = useState<PlanKey | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [checkoutLink, setCheckoutLink] = useState<{
    url: string;
    provider: string;
    amount: number;
    blockedPopup: boolean;
  } | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const pricesByMethod = usePlanPrices(apiConfig.baseUrl);

  const cloudSession = saas.cloudSession;
  const currentPlanKey: PlanKey = cloudSession?.planKey ?? saas.planKey;
  const isTrialing = cloudSession?.subscriptionStatus === "TRIALING" && !cloudSession?.trialExpired;
  const isTrialExpired = Boolean(cloudSession?.trialExpired || cloudSession?.subscriptionStatus === "TRIAL_EXPIRED");

  const handleSelectPlan = async (planKey: PlanKey) => {
    if (!can("billing:manage")) {
      setFeedback("Seu papel RBAC atual não tem permissão para alterar planos ou cobrança.");
      return;
    }
    setBusyPlan(planKey);
    setFeedback(null);
    setCheckoutLink(null);
    setCopiedLink(false);
    const plan = SAAS_PLANS[planKey];
    const amount = pricesByMethod[cycle][method];
    const routedProvider = selectPaymentProvider(method, amount);

    // N4: abre a aba no gesto síncrono do clique para evitar bloqueio de pop-up no celular
    let pendingWindow: Window | null = null;
    if (isCloudMode && cloudSession && typeof window !== "undefined") {
      try {
        pendingWindow = window.open("", "_blank");
        if (pendingWindow) {
          pendingWindow.opener = null;
        }
      } catch {
        pendingWindow = null;
      }
    }

    try {
      if (isCloudMode && cloudSession) {
        const res = await createCloudCheckout(apiConfig.baseUrl, cloudSession.accessToken, {
          planKey,
          billingCycle: cycle,
          provider: "AUTO",
          paymentMethod: method,
          cpfCnpj: payerDoc.trim() || undefined,
        });
        if (res.status === "ACTIVE" && res.mode !== "sandbox") {
          setPlanLocalOrCloud(planKey, res.provider, cycle);
        }
        if (res.status === "ACTIVE" && res.mode !== "sandbox") {
          setCloudSession({
            ...cloudSession,
            planKey,
            subscriptionStatus: "ACTIVE",
            trialExpired: false,
            trialDaysRemaining: 0,
          });
        }
        if (res.checkout_url && res.mode === "live") {
          let blockedPopup = false;
          if (pendingWindow && !pendingWindow.closed) {
            pendingWindow.location.href = res.checkout_url;
          } else {
            const fallbackWin = window.open(res.checkout_url, "_blank", "noopener,noreferrer");
            blockedPopup = !fallbackWin;
          }
          setCheckoutLink({
            url: res.checkout_url,
            provider: res.provider,
            amount: Number(res.amount_brl) || amount,
            blockedPopup,
          });
        } else if (pendingWindow && !pendingWindow.closed) {
          pendingWindow.close();
        }
        setFeedback(
          res.message ||
            `Checkout ${res.provider} criado (${res.mode}) — R$ ${res.amount_brl}. Status: ${res.status}.`
        );
      } else {
        setPlanLocalOrCloud(planKey, routedProvider, cycle);
        setFeedback(
          `Plano ${plan.name} ativado em modo local (${routedProvider} • ${method}). Conecte a API em nuvem para cobrança real.`
        );
      }
    } catch (err) {
      if (pendingWindow && !pendingWindow.closed) {
        pendingWindow.close();
      }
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
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Planos &amp; Assinatura Premium</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Teste grátis de 7 dias com acesso completo; após o período, assinatura do Plano Premium.
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => setCycle("MONTHLY")}
            className={`rounded-md px-3 py-1.5 transition ${
              cycle === "MONTHLY"
                ? "bg-brand-600 text-white"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
            }`}
          >
            Mensal
          </button>
          <button
            type="button"
            onClick={() => setCycle("ANNUAL")}
            className={`rounded-md px-3 py-1.5 transition ${
              cycle === "ANNUAL"
                ? "bg-brand-600 text-white"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
            }`}
          >
            Anual
          </button>
        </div>
      </div>

      {/* Status do Trial */}
      {isTrialing && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-amber-600" />
            <span>
              Você está no <strong>Teste Grátis de 7 dias</strong> ({cloudSession?.trialDaysRemaining ?? 7} dia(s) restante(s)).
              Assine o Plano Premium antes do vencimento para não perder acesso às suas obras.
            </span>
          </div>
        </div>
      )}

      {isTrialExpired && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-red-600" />
            <span>
              <strong>Seu período de teste de 7 dias encerrou.</strong> Escolha o método de pagamento abaixo e ative o Plano Premium para reabrir imediatamente o acesso completo.
            </span>
          </div>
        </div>
      )}

      {/* Consumo de Cotas */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {meters.map((m) => (
          <div key={m.label} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-400">
              <span>{m.label}</span>
              <span className="text-slate-900 dark:text-white">
                {m.used} / {m.max}
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div
                className={`h-full rounded-full transition-all ${
                  m.pct >= 90 ? "bg-red-500" : m.pct >= 70 ? "bg-amber-500" : "bg-brand-600"
                }`}
                style={{ width: `${Math.min(100, m.pct)}%` }}
              />
            </div>
          </div>
        ))}
      </div>

      {/* Método de pagamento e Roteamento Automático de Gateway */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Forma de Pagamento</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Pagamentos processados pelo Asaas. Escolha Pix, cartão de crédito (à vista) ou boleto.
            </p>
          </div>
          <div className="inline-flex flex-wrap gap-2">
            {(
              [
                { id: "PIX", label: "Pix", icon: QrCode },
                { id: "CREDIT_CARD", label: "Cartão de Crédito", icon: CreditCard },
                { id: "BOLETO", label: "Boleto Bancário", icon: FileText },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = method === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMethod(opt.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                    active
                      ? "border-brand-600 bg-brand-50 text-brand-700 dark:bg-brand-950/40 dark:text-brand-300"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {isCloudMode && (
          <div className="mt-3 flex flex-col gap-1 sm:max-w-sm">
            <label htmlFor="checkout-cpf-cnpj" className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              CPF ou CNPJ do pagador (obrigatório na primeira cobrança se a empresa não tiver CNPJ)
            </label>
            <input
              id="checkout-cpf-cnpj"
              type="text"
              inputMode="numeric"
              value={payerDoc}
              onChange={(e) => setPayerDoc(e.target.value)}
              placeholder="000.000.000-00 ou 00.000.000/0001-00"
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
          </div>
        )}

        <div className="mt-3 grid grid-cols-1 gap-2 rounded-lg bg-slate-50 p-3 text-[11px] text-slate-600 dark:bg-slate-950 dark:text-slate-400 sm:grid-cols-3">
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span><strong>Cartão:</strong> Asaas</span>
          </div>
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span><strong>Pix:</strong> Asaas</span>
          </div>
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span><strong>Boleto:</strong> Asaas</span>
          </div>
        </div>
      </div>

      {feedback && (
        <div className="rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-xs font-medium text-brand-900">
          {feedback}
        </div>
      )}

      {checkoutLink && (
        <div
          data-testid="checkout-payment-link-box"
          className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3.5 text-xs text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-100"
        >
          <p className="font-semibold">
            {checkoutLink.blockedPopup
              ? "Seu navegador bloqueou a abertura automática da cobrança. Use o botão abaixo para abrir a página de pagamento:"
              : "Link de pagamento pronto! Caso a nova aba não tenha aberto no seu aparelho, toque no botão abaixo:"}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <a
              href={checkoutLink.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-emerald-700"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>Abrir página de pagamento ({checkoutLink.provider})</span>
            </a>
            <button
              type="button"
              onClick={() => {
                if (typeof navigator !== "undefined" && navigator.clipboard) {
                  void navigator.clipboard.writeText(checkoutLink.url).then(() => setCopiedLink(true));
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400 bg-white px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-200"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>{copiedLink ? "Link copiado!" : "Copiar link"}</span>
            </button>
          </div>
        </div>
      )}

      {/* Cards dos planos comerciais (sem plano gratuito perpétuo) */}
      <div className="mx-auto grid max-w-2xl grid-cols-1 gap-6">
        {COMMERCIAL_PLANS.map((plan) => {
          const price = pricesByMethod[cycle][method];
          const routingLabel = getGatewayRoutingLabel(method, price);
          const isCurrentActive =
            currentPlanKey === plan.key && cloudSession?.subscriptionStatus === "ACTIVE";

          return (
            <div
              key={plan.key}
              className={`flex flex-col justify-between rounded-2xl border p-6 shadow-sm transition ${
                plan.highlighted
                  ? "border-brand-500 bg-white ring-2 ring-brand-500/15 dark:bg-slate-900"
                  : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
              }`}
            >
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">{plan.name}</h3>
                  {plan.highlighted && (
                    <span className="rounded-full bg-brand-100 px-2.5 py-0.5 text-[11px] font-bold text-brand-700">
                      Recomendado
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{plan.tagline}</p>

                <div className="mt-4 flex items-baseline gap-1">
                  <span className="text-3xl font-extrabold text-slate-900 dark:text-white">
                    {formatBrlPrice(price)}
                  </span>
                  <span className="text-xs text-slate-500">/{cycle === "ANNUAL" ? "ano" : "mês"}</span>
                </div>

                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  {PAYMENT_METHOD_LABELS[method]} • {cycle === "ANNUAL" ? "cobrança anual" : "cobrança mensal"}
                </p>
                <div
                  className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400"
                  data-testid="plan-prices-by-method"
                >
                  {(["PIX", "CREDIT_CARD", "BOLETO"] as const).map((m) => (
                    <span key={m} className={m === method ? "font-bold text-slate-900 dark:text-white" : undefined}>
                      {PAYMENT_METHOD_LABELS[m]} {formatBrlPrice(pricesByMethod[cycle][m])}
                    </span>
                  ))}
                </div>

                <div className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                  <span>{routingLabel}</span>
                </div>

                <ul className="mt-5 space-y-2.5 text-xs text-slate-700 dark:text-slate-300">
                  {plan.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                disabled={busyPlan === plan.key || isCurrentActive}
                onClick={() => handleSelectPlan(plan.key)}
                className={`mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold transition disabled:opacity-60 ${
                  plan.highlighted
                    ? "bg-brand-600 text-white hover:bg-brand-700"
                    : "bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600"
                }`}
              >
                {busyPlan === plan.key
                  ? "Gerando checkout..."
                  : isCurrentActive
                  ? "Plano ativo"
                  : `Assinar ${plan.name}`}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
