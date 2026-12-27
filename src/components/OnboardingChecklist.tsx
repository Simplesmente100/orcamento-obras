import React from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Sparkles,
  X,
} from "lucide-react";
import type { ActiveTab } from "../types";
import type { OnboardingChecklistResult } from "../lib/onboarding";

interface OnboardingChecklistProps {
  checklist: OnboardingChecklistResult;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onDismiss: () => void;
  onNavigate: (tab: ActiveTab) => void;
  onOpenWizard: () => void;
}

export const OnboardingChecklist: React.FC<OnboardingChecklistProps> = ({
  checklist,
  collapsed,
  onToggleCollapse,
  onDismiss,
  onNavigate,
  onOpenWizard,
}) => {
  return (
    <div className="overflow-hidden rounded-xl border border-brand-200 bg-white shadow-sm dark:border-brand-900/60 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-gradient-to-r from-brand-50/80 via-white to-amber-50/60 px-5 py-3.5 dark:border-slate-800 dark:from-brand-950/60 dark:via-slate-900 dark:to-slate-900">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-white shadow-sm">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Primeiros Passos no OrçaObras Pro
              </h2>
              <span className="rounded-full bg-brand-100 px-2 py-0.5 font-mono text-[11px] font-bold text-brand-700 dark:bg-brand-950 dark:text-brand-300">
                {checklist.completedCount}/{checklist.totalCount} ({checklist.percent}%)
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {checklist.allDone
                ? "Parabéns! Você concluiu todos os marcos essenciais de orçamentação."
                : "Complete os marcos abaixo para dominar todo o fluxo do orçamento ao edital."}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenWizard}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            Assistente
          </button>
          <button
            type="button"
            onClick={onToggleCollapse}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            aria-label={collapsed ? "Expandir checklist" : "Recolher checklist"}
          >
            {collapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            aria-label="Dispensar checklist"
            title="Ocultar checklist (pode reabrir na Central de Ajuda)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Progress Bar */}
      <div className="h-1.5 w-full bg-slate-100 dark:bg-slate-800">
        <div
          className="h-full bg-gradient-to-r from-brand-600 to-emerald-500 transition-all duration-300"
          style={{ width: `${checklist.percent}%` }}
        />
      </div>

      {!collapsed && (
        <div className="grid grid-cols-1 gap-2.5 p-4 md:grid-cols-2 xl:grid-cols-3">
          {checklist.items.map((item) => (
            <div
              key={item.id}
              className={`flex flex-col justify-between gap-3 rounded-xl border p-3.5 transition-colors ${
                item.completed
                  ? "border-emerald-200 bg-emerald-50/50 dark:border-emerald-900/50 dark:bg-emerald-950/20"
                  : "border-slate-200 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-950/50"
              }`}
            >
              <div className="flex items-start gap-2.5">
                {item.completed ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Circle className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                )}
                <div className="min-w-0">
                  <div
                    className={`text-xs font-bold ${
                      item.completed
                        ? "text-emerald-900 line-through decoration-emerald-500/60 dark:text-emerald-200"
                        : "text-slate-900 dark:text-white"
                    }`}
                  >
                    {item.title}
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                    {item.description}
                  </p>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => onNavigate(item.targetTab)}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors ${
                    item.completed
                      ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200 dark:bg-emerald-950 dark:text-emerald-300"
                      : "bg-brand-600 text-white hover:bg-brand-700"
                  }`}
                >
                  <span>{item.completed ? "Revisar" : item.actionLabel}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
