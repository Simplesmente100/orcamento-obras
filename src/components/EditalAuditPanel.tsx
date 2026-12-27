import React, { useMemo } from "react";
import {
  ShieldCheck,
  AlertOctagon,
  AlertTriangle,
  Info,
  CheckCircle2,
  ArrowRight,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { auditBudgetForEdital } from "../lib/editalAudit";

export const EditalAuditPanel: React.FC = () => {
  const { activeBudget, bases, company, setActiveTab } = useApp();

  const report = useMemo(
    () => auditBudgetForEdital(activeBudget, bases, company),
    [activeBudget, bases, company]
  );

  const scoreColor =
    report.score >= 85
      ? "text-emerald-700 bg-emerald-50 border-emerald-200"
      : report.score >= 60
      ? "text-amber-700 bg-amber-50 border-amber-200"
      : "text-red-700 bg-red-50 border-red-200";

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Auditoria Pré-Licitação (Conformidade CAIXA / TCU 2622/2013)
            </h2>
            <p className="text-xs text-slate-500">
              Verificação automática de preços, quantitativos, faixas de BDI, cronograma, ciclos e rastreabilidade.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className={`rounded-lg border px-3.5 py-1.5 text-center ${scoreColor}`}>
            <div className="text-[10px] font-semibold uppercase tracking-wider">Índice Edital</div>
            <div className="text-xl font-extrabold">{report.score}/100</div>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-xs font-bold ${
              report.readyForBidding
                ? "bg-emerald-100 text-emerald-800"
                : "bg-red-100 text-red-800"
            }`}
          >
            {report.readyForBidding ? "Apto para Exportação" : `${report.errorCount} Bloqueio(s)`}
          </span>
        </div>
      </div>

      {/* Findings */}
      <div className="mt-4 space-y-2.5">
        {report.findings.map((f) => {
          const isErr = f.severity === "ERROR";
          const isWarn = f.severity === "WARNING";
          return (
            <div
              key={f.id}
              className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs ${
                isErr
                  ? "border-red-200 bg-red-50/70 text-red-900"
                  : isWarn
                  ? "border-amber-200 bg-amber-50/70 text-amber-900"
                  : "border-blue-200 bg-blue-50/70 text-blue-900"
              }`}
            >
              <div className="flex items-start gap-2.5">
                {isErr ? (
                  <AlertOctagon className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                ) : isWarn ? (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                ) : (
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
                )}
                <div>
                  <div className="font-bold">{f.title}</div>
                  <div className="mt-0.5 opacity-90">{f.detail}</div>
                </div>
              </div>
              <button
                onClick={() => setActiveTab(f.targetTab)}
                className="inline-flex items-center gap-1 rounded-md bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-800 shadow-sm ring-1 ring-slate-200 hover:bg-slate-50"
              >
                Ir corrigir
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        {report.passedChecks.length > 0 && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3">
            <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-800">
              Verificações Aprovadas ({report.passedChecks.length})
            </div>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {report.passedChecks.map((check, i) => (
                <div key={i} className="flex items-center gap-1.5 text-xs text-emerald-900">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  <span>{check}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
