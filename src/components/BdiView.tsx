import React, { useState } from "react";
import { CheckCircle2, AlertTriangle, Calculator } from "lucide-react";
import type { BdiParams } from "../types";
import { useApp } from "../context/AppContext";
import { calculateTcuBdi, TCU_BDI_PRESETS } from "../lib/bdi";
import { formatNumber } from "../lib/decimal";

export const BdiView: React.FC = () => {
  const { activeBudget, updateBudget } = useApp();
  const [mode, setMode] = useState<"PADRAO" | "DIFERENCIADO">("PADRAO");
  const [params, setParams] = useState<BdiParams>(activeBudget.bdiParams);
  const [diffParams, setDiffParams] = useState<BdiParams>(activeBudget.bdiDiffParams);
  const [savedNotice, setSavedNotice] = useState(false);

  const current = mode === "PADRAO" ? params : diffParams;
  const setCurrent = (next: BdiParams) => {
    if (mode === "PADRAO") setParams(next);
    else setDiffParams(next);
  };

  const calc = calculateTcuBdi(current);
  const stdCalc = calculateTcuBdi(params);
  const diffCalc = calculateTcuBdi(diffParams);
  const canApplyBdi = stdCalc.valid && diffCalc.valid;

  const handleSelectPreset = (obraType: string) => {
    const preset = TCU_BDI_PRESETS.find((p) => p.obraType === obraType);
    if (!preset) return;
    setCurrent({ obraType: preset.obraType, ...preset.defaults });
  };

  const handleApplyToBudget = () => {
    const stdResult = calculateTcuBdi(params);
    const diffResult = calculateTcuBdi(diffParams);
    if (!stdResult.valid || !diffResult.valid || !stdResult.bdiPercentOrNull || !diffResult.bdiPercentOrNull) {
      return;
    }
    updateBudget({
      ...activeBudget,
      obraType: params.obraType,
      bdiParams: params,
      bdiDiffParams: diffParams,
      bdiPadrao: stdResult.bdiPercent.toFixed(2),
      bdiDiferenciado: diffResult.bdiPercent.toFixed(2),
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
  };

  // Visual gauge position between 0 and max(40, q3 + 8)
  const maxScale = Math.max(40, calc.range.q3 + 8);
  const pctPos = (v: number) => Math.min(100, Math.max(0, (v / maxScale) * 100));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Calculadora de BDI — Acórdão TCU nº 2.622/2013
          </h1>
          <p className="text-sm text-slate-500">
            Fórmula oficial do Tribunal de Contas da União com precisão Decimal e verificação das faixas referenciais.
          </p>
        </div>
        <button
          onClick={handleApplyToBudget}
          disabled={!canApplyBdi}
          title={!canApplyBdi ? "Corrija os erros matemáticos do BDI antes de aplicar." : undefined}
          className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-slate-400"
        >
          <Calculator className="h-4 w-4" />
          Aplicar BDI ao Orçamento Ativo
        </button>
      </div>

      {(!calc.valid || !canApplyBdi) && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900 space-y-1.5">
          <div className="flex items-center gap-2 font-bold">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            BDI matematicamente inválido — aplicação bloqueada
          </div>
          <ul className="list-disc pl-5 text-xs space-y-0.5">
            {[...stdCalc.errors, ...diffCalc.errors].map((err, idx) => (
              <li key={`${err.field}-${idx}`}>{err.message}</li>
            ))}
          </ul>
          <div className="text-[11px] font-mono text-rose-800 pt-1">
            Fórmula TCU: BDI = [((1 + AC + S+G + R) × (1 + DF) × (1 + L)) / (1 − T)] − 1 · Numerador = {calc.numerator.toFixed(6)} · Denominador (1 − T) = {calc.denominator.toFixed(6)}
          </div>
        </div>
      )}

      {savedNotice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          BDI Padrão ({stdCalc.valid ? `${stdCalc.bdiPercent.toFixed(2)}%` : "Inválido"}) e BDI Diferenciado (
          {calculateTcuBdi(diffParams).bdiPercent.toFixed(2)}%) aplicados ao orçamento ativo!
        </div>
      )}

      {/* Mode toggle */}
      <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1">
        <button
          onClick={() => setMode("PADRAO")}
          className={`rounded-md px-4 py-1.5 text-sm font-semibold transition-colors ${
            mode === "PADRAO" ? "bg-brand-600 text-white" : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          BDI Padrão ({calculateTcuBdi(params).bdiPercent.toFixed(2)}%)
        </button>
        <button
          onClick={() => setMode("DIFERENCIADO")}
          className={`rounded-md px-4 py-1.5 text-sm font-semibold transition-colors ${
            mode === "DIFERENCIADO" ? "bg-purple-600 text-white" : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          BDI Diferenciado ({diffCalc.valid ? `${diffCalc.bdiPercent.toFixed(2)}%` : "Inválido"})
        </button>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Inputs */}
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-5">
          <div>
            <label className="block text-xs font-semibold text-slate-700">
              Tipo de Obra / Preset TCU 2622/2013
            </label>
            <select
              aria-label="Tipologia da obra para preset de BDI"
              value={current.obraType}
              onChange={(e) => handleSelectPreset(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {TCU_BDI_PRESETS.map((p) => (
                <option key={p.obraType} value={p.obraType}>
                  {p.label} (Q1: {p.q1}% | Médio: {p.medio}% | Q3: {p.q3}%)
                </option>
              ))}
            </select>
          </div>

          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
              Custos Indiretos e Remuneração (%)
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {[
                { key: "ac", label: "Administração Central (AC)" },
                { key: "sg", label: "Seguro e Garantia (S + G)" },
                { key: "r", label: "Risco (R)" },
                { key: "df", label: "Despesas Financeiras (DF)" },
                { key: "l", label: "Lucro (L)" },
              ].map((field) => (
                <div key={field.key}>
                  <label className="block text-xs font-medium text-slate-700">{field.label}</label>
                  <div className="relative mt-1">
                    <input
                      value={current[field.key as keyof BdiParams]}
                      onChange={(e) =>
                        setCurrent({ ...current, [field.key]: e.target.value })
                      }
                      aria-label={field.label}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 pr-8 text-sm tabular-nums"
                    />
                    <span className="pointer-events-none absolute right-3 top-1.5 text-xs text-slate-400">%</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
              Tributos sobre o Faturamento — I (%)
            </h3>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                { key: "pis", label: "PIS" },
                { key: "cofins", label: "COFINS" },
                { key: "iss", label: "ISS" },
                { key: "cprb", label: "CPRB (Deson.)" },
              ].map((field) => (
                <div key={field.key}>
                  <label className="block text-xs font-medium text-slate-700">{field.label}</label>
                  <div className="relative mt-1">
                    <input
                      value={current[field.key as keyof BdiParams]}
                      onChange={(e) =>
                        setCurrent({ ...current, [field.key]: e.target.value })
                      }
                      aria-label={field.label}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 pr-7 text-sm tabular-nums"
                    />
                    <span className="pointer-events-none absolute right-2.5 top-1.5 text-xs text-slate-400">%</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Result & Compliance */}
        <div className="lg:col-span-5 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              BDI Calculado ({mode === "PADRAO" ? "Padrão" : "Diferenciado"})
            </div>
            <div className="mt-2 text-5xl font-extrabold tabular-nums text-brand-700">
              {formatNumber(calc.bdiPercent, 2)}%
            </div>
            <div className="mt-2 text-xs text-slate-500">
              Total de Tributos (I): <strong>{formatNumber(calc.totalTributosPercent, 2)}%</strong>
            </div>

            {/* Compliance Badge */}
            <div className="mt-4">
              {calc.compliance === "DENTRO_FAIXA" ? (
                <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />
                  <div>
                    <strong>Conforme Acórdão TCU 2622/2013:</strong> valor dentro da faixa referencial
                    entre o 1º quartil ({calc.range.q1}%) e o 3º quartil ({calc.range.q3}%).
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                  <div>
                    <strong>
                      {calc.compliance === "ABAIXO_Q1" ? "Abaixo do 1º Quartil" : "Acima do 3º Quartil"}:
                    </strong>{" "}
                    a faixa TCU para {calc.range.label} é de {calc.range.q1}% a {calc.range.q3}% (médio{" "}
                    {calc.range.medio}%). Justifique tecnicamente no memorial de cálculo.
                  </div>
                </div>
              )}
            </div>

            {/* Visual Quartile Range Bar */}
            <div className="mt-6">
              <div className="flex justify-between text-[11px] text-slate-500 mb-1">
                <span>0%</span>
                <span>Q1: {calc.range.q1}%</span>
                <span>Médio: {calc.range.medio}%</span>
                <span>Q3: {calc.range.q3}%</span>
              </div>
              <div className="relative h-4 w-full rounded-full bg-slate-100">
                <div
                  className="absolute top-0 h-4 rounded-full bg-emerald-200 border border-emerald-400"
                  style={{
                    left: `${pctPos(calc.range.q1)}%`,
                    width: `${pctPos(calc.range.q3) - pctPos(calc.range.q1)}%`,
                  }}
                />
                <div
                  className="absolute -top-1 h-6 w-1.5 -translate-x-1/2 rounded bg-brand-700 shadow"
                  style={{ left: `${pctPos(calc.bdiPercent.toNumber())}%` }}
                  title={`BDI Atual: ${calc.bdiPercent.toFixed(2)}%`}
                />
              </div>
            </div>

            <div className="mt-6 rounded-lg bg-slate-50 p-3 font-mono text-[11px] text-slate-600">
              BDI = [ ((1 + AC + S + R + G) × (1 + DF) × (1 + L)) / (1 - I) ] - 1
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
