import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Info,
  Lock,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { evaluateBudgetEngine } from "../lib/budgetEngine";
import {
  finalizeBudgetWithGate,
  INTEGRITY_CHECK_LABELS,
  type IntegrityCheckCode,
  type IntegritySeverity,
} from "../lib/budgetIntegrity";
import { formatBRL } from "../lib/decimal";
import { useHydratedBases } from "../lib/cloudBaseHydrator";

export const IntegridadeView: React.FC = () => {
  const {
    activeBudget,
    allBases,
    updateActiveBudget,
    setActiveTab,
    currentUserEmail,
    logAudit,
    apiConfig,
    saas,
  } = useApp();
  const { hydratedBases, isHydrating, usingCloudOfficial } = useHydratedBases(
    activeBudget,
    allBases,
    apiConfig.baseUrl,
    saas.cloudSession?.accessToken
  );

  const [severityFilter, setSeverityFilter] = useState<"ALL" | IntegritySeverity>("ALL");
  const [categoryFilter, setCategoryFilter] = useState<"ALL" | IntegrityCheckCode>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const engine = useMemo(
    () => evaluateBudgetEngine(activeBudget, hydratedBases),
    [activeBudget, hydratedBases]
  );

  const report = engine.integrityReport;
  const completionStatus = activeBudget.completionStatus ?? "DRAFT";
  const isFinalized = completionStatus === "FINALIZED";

  const filteredFindings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return report.findings.filter((f) => {
      if (severityFilter !== "ALL" && f.severity !== severityFilter) return false;
      if (categoryFilter !== "ALL" && f.code !== categoryFilter) return false;
      if (q) {
        const hay = [
          f.title,
          f.reason,
          f.recommendation,
          f.stageName ?? "",
          f.itemCode ?? "",
          f.itemDescription ?? "",
          f.categoryLabel,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [report.findings, severityFilter, categoryFilter, searchQuery]);

  const handleFinalizeBudget = () => {
    setFeedback(null);
    if (!report.canFinalize) {
      setFeedback({
        type: "error",
        text:
          report.finalizeGate.reason ??
          "Corrija todos os bloqueios antes de concluir o orçamento.",
      });
      return;
    }
    try {
      updateActiveBudget((b) =>
        finalizeBudgetWithGate(b, report, currentUserEmail || "usuario@local")
      );
      logAudit(
        "FINALIZE_BUDGET",
        "budget",
        `Orçamento "${activeBudget.name}" concluído com pontuação de integridade ${report.score}% (0 bloqueios).`,
        activeBudget.id
      );
      setFeedback({
        type: "success",
        text: "Orçamento marcado como Concluído com sucesso! Todas as travas de integridade foram atendidas.",
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Não foi possível concluir o orçamento.",
      });
    }
  };

  const handleReopenBudget = () => {
    setFeedback(null);
    updateActiveBudget((b) => ({
      ...b,
      completionStatus: "DRAFT",
      finalizedAt: null,
      finalizedBy: null,
      updatedAt: new Date().toISOString(),
    }));
    logAudit(
      "REOPEN_BUDGET",
      "budget",
      `Orçamento "${activeBudget.name}" reaberto para edição (Rascunho).`,
      activeBudget.id
    );
    setFeedback({
      type: "success",
      text: "Orçamento reaberto para edição (status Rascunho).",
    });
  };

  const scoreColor =
    report.blockerCount > 0
      ? "text-rose-600"
      : report.warningCount > 0
        ? "text-amber-600"
        : "text-emerald-600";

  const scoreBarColor =
    report.blockerCount > 0
      ? "bg-rose-500"
      : report.warningCount > 0
        ? "bg-amber-500"
        : "bg-emerald-500";

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1 text-xs font-bold text-brand-700">
              <ShieldCheck className="h-3.5 w-3.5" />
              Motor Único v{engine.engineVersion} • 10 Verificações
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                isFinalized
                  ? "bg-emerald-100 text-emerald-800"
                  : report.canFinalize
                    ? "bg-sky-100 text-sky-800"
                    : "bg-rose-100 text-rose-800"
              }`}
            >
              {isFinalized
                ? "Concluído"
                : report.canFinalize
                  ? "Pronto para Conclusão"
                  : "Rascunho com Bloqueios"}
            </span>
          </div>
          <h1 className="mt-2 text-xl font-bold text-slate-900">
            Painel de Integridade do Orçamento
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Auditoria automática em tempo real de{" "}
            <strong className="text-slate-700">{activeBudget.name}</strong> • Total com BDI:{" "}
            <strong className="font-mono text-slate-800">{formatBRL(engine.totals.sale)}</strong> •{" "}
            {engine.totals.itemCount} itens ({engine.totals.manualPriceCount} com preço manual).
          </p>
        </div>

        {/* Completion Action */}
        <div className="flex flex-col items-end gap-2">
          {isFinalized ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800">
                <CheckCircle2 className="h-4 w-4" />
                Concluído
                {activeBudget.finalizedBy ? ` por ${activeBudget.finalizedBy}` : ""}
              </span>
              <button
                type="button"
                onClick={handleReopenBudget}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reabrir Orçamento
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleFinalizeBudget}
              disabled={!report.canFinalize}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold shadow-xs transition-colors ${
                report.canFinalize
                  ? "bg-emerald-600 text-white hover:bg-emerald-700"
                  : "cursor-not-allowed bg-slate-200 text-slate-500"
              }`}
              title={
                report.canFinalize
                  ? "Marcar orçamento como concluído"
                  : report.finalizeGate.reason ?? "Existem bloqueios pendentes"
              }
            >
              {report.canFinalize ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : (
                <Lock className="h-4 w-4" />
              )}
              Concluir Orçamento
            </button>
          )}
          {!report.canFinalize && (
            <span className="text-[11px] font-medium text-rose-600">
              Bloqueado: corrija {report.blockerCount} pendência(s) crítica(s) abaixo.
            </span>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-700">
        <strong>Referência de validação:</strong>{" "}
        {isHydrating
          ? "Consultando base SINAPI oficial na nuvem..."
          : usingCloudOfficial
            ? "Base SINAPI oficial da nuvem"
            : "Recorte local (conecte-se na nuvem para validar contra a SINAPI completa)"}
      </div>

      {feedback && (
        <div
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-xs font-medium ${
            feedback.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <ShieldAlert className="h-4 w-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {isFinalized && report.blockerCount > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              <strong>Atenção:</strong> o orçamento foi concluído anteriormente, mas agora apresenta{" "}
              <strong>{report.blockerCount} bloqueio(s) ativo(s)</strong> após edições recentes.
              Reabra e corrija antes de emitir para licitação.
            </span>
          </div>
          <button
            type="button"
            onClick={handleReopenBudget}
            className="shrink-0 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
          >
            Reabrir agora
          </button>
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Pontuação de Integridade
          </div>
          <div className={`mt-1.5 text-3xl font-extrabold tabular-nums ${scoreColor}`}>
            {report.score}%
          </div>
          <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-full rounded-full transition-all ${scoreBarColor}`}
              style={{ width: `${report.score}%` }}
            />
          </div>
        </div>

        <button
          type="button"
          onClick={() => setSeverityFilter(severityFilter === "BLOCKER" ? "ALL" : "BLOCKER")}
          className={`rounded-2xl border p-4 text-left shadow-2xs transition-colors ${
            severityFilter === "BLOCKER"
              ? "border-rose-400 bg-rose-50"
              : "border-slate-200 bg-white hover:border-rose-200"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-rose-700">
            <span>Bloqueios (BLOCKER)</span>
            <AlertCircle className="h-4 w-4" />
          </div>
          <div className="mt-1.5 text-3xl font-extrabold tabular-nums text-rose-700">
            {report.blockerCount}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Impedem a conclusão do orçamento
          </div>
        </button>

        <button
          type="button"
          onClick={() => setSeverityFilter(severityFilter === "WARNING" ? "ALL" : "WARNING")}
          className={`rounded-2xl border p-4 text-left shadow-2xs transition-colors ${
            severityFilter === "WARNING"
              ? "border-amber-400 bg-amber-50"
              : "border-slate-200 bg-white hover:border-amber-200"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-amber-700">
            <span>Alertas (WARNING)</span>
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div className="mt-1.5 text-3xl font-extrabold tabular-nums text-amber-700">
            {report.warningCount}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Recomenda-se revisar antes da entrega
          </div>
        </button>

        <button
          type="button"
          onClick={() => setSeverityFilter(severityFilter === "INFO" ? "ALL" : "INFO")}
          className={`rounded-2xl border p-4 text-left shadow-2xs transition-colors ${
            severityFilter === "INFO"
              ? "border-sky-400 bg-sky-50"
              : "border-slate-200 bg-white hover:border-sky-200"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-sky-700">
            <span>Avisos (INFO)</span>
            <Info className="h-4 w-4" />
          </div>
          <div className="mt-1.5 text-3xl font-extrabold tabular-nums text-sky-700">
            {report.infoCount}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Observações informativas de consistência
          </div>
        </button>
      </div>

      {/* Checklist Overview of all 10 checks */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
        <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-600">
          Checklist das Verificações de Integridade
        </h2>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {report.checksSummary.map((chk) => {
            const active = categoryFilter === chk.code;
            return (
              <button
                key={chk.code}
                type="button"
                onClick={() =>
                  setCategoryFilter(active ? "ALL" : chk.code)
                }
                className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors ${
                  active
                    ? "border-brand-500 bg-brand-50"
                    : "border-slate-200 bg-slate-50/70 hover:bg-slate-100"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  {chk.blockerCount > 0 ? (
                    <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                  ) : chk.warningCount > 0 ? (
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                  )}
                  <span className="truncate font-medium text-slate-800">{chk.label}</span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {chk.blockerCount > 0 && (
                    <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                      {chk.blockerCount}B
                    </span>
                  )}
                  {chk.warningCount > 0 && (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                      {chk.warningCount}A
                    </span>
                  )}
                  {chk.infoCount > 0 && (
                    <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-700">
                      {chk.infoCount}I
                    </span>
                  )}
                  {chk.blockerCount === 0 && chk.warningCount === 0 && chk.infoCount === 0 && (
                    <span className="text-[10px] font-bold text-emerald-700">OK</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Filters & Findings List */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(["ALL", "BLOCKER", "WARNING", "INFO"] as const).map((sev) => (
              <button
                key={sev}
                type="button"
                onClick={() => setSeverityFilter(sev)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  severityFilter === sev
                    ? "bg-slate-900 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {sev === "ALL"
                  ? `Todos (${report.totalFindings})`
                  : sev === "BLOCKER"
                    ? `Bloqueios (${report.blockerCount})`
                    : sev === "WARNING"
                      ? `Alertas (${report.warningCount})`
                      : `Avisos (${report.infoCount})`}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as "ALL" | IntegrityCheckCode)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-brand-500 focus:outline-none"
            >
              <option value="ALL">Todas as categorias</option>
              {(Object.keys(INTEGRITY_CHECK_LABELS) as IntegrityCheckCode[]).map((code) => (
                <option key={code} value={code}>
                  {INTEGRITY_CHECK_LABELS[code]}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar item, etapa ou motivo..."
                className="w-56 rounded-lg border border-slate-200 py-1.5 pl-8 pr-3 text-xs focus:border-brand-500 focus:outline-none"
              />
            </div>
          </div>
        </div>

        {filteredFindings.length === 0 ? (
          <div className="rounded-xl border border-dashed border-emerald-200 bg-emerald-50/50 p-8 text-center">
            <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" />
            <h3 className="mt-2 text-sm font-bold text-emerald-900">
              {report.totalFindings === 0
                ? "Orçamento 100% íntegro!"
                : "Nenhuma ocorrência para o filtro selecionado"}
            </h3>
            <p className="mt-1 text-xs text-emerald-700">
              {report.totalFindings === 0
                ? "Todas as 10 verificações técnicas passaram sem bloqueios ou alertas."
                : "Limpe os filtros acima para visualizar as demais ocorrências."}
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredFindings.map((f) => {
              const sevStyles =
                f.severity === "BLOCKER"
                  ? "border-rose-200 bg-rose-50/40"
                  : f.severity === "WARNING"
                    ? "border-amber-200 bg-amber-50/40"
                    : "border-sky-200 bg-sky-50/30";
              const badgeStyles =
                f.severity === "BLOCKER"
                  ? "bg-rose-100 text-rose-800"
                  : f.severity === "WARNING"
                    ? "bg-amber-100 text-amber-800"
                    : "bg-sky-100 text-sky-800";

              return (
                <div
                  key={f.id}
                  className={`flex flex-col justify-between gap-3 rounded-xl border p-3.5 sm:flex-row sm:items-center ${sevStyles}`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${badgeStyles}`}>
                        {f.severity}
                      </span>
                      <span className="rounded bg-white/80 px-2 py-0.5 text-[10px] font-semibold text-slate-600 border border-slate-200">
                        {f.categoryLabel}
                      </span>
                      {f.stageName && (
                        <span className="text-[11px] font-medium text-slate-500">
                          Etapa: <strong className="text-slate-700">{f.stageName}</strong>
                        </span>
                      )}
                      {f.itemCode && (
                        <span className="font-mono text-[11px] font-semibold text-slate-700">
                          [{f.itemCode}]
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-bold text-slate-900">{f.title}</div>
                    <p className="text-xs text-slate-700">{f.reason}</p>
                    <p className="text-[11px] text-slate-500">
                      <strong>Ação recomendada:</strong> {f.recommendation}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setActiveTab(f.targetTab)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    <span>Corrigir</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
