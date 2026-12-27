import React, { useState } from "react";
import { CheckCircle2, RotateCcw, Save } from "lucide-react";
import type { EncargosConfig, RegimeType } from "../types";
import { useApp } from "../context/AppContext";
import { calculateEncargosTotals, createEncargosPreset } from "../lib/encargos";
import { formatNumber } from "../lib/decimal";

const GROUP_LABELS: Record<"A" | "B" | "C" | "D", string> = {
  A: "Grupo A — Encargos Sociais Básicos",
  B: "Grupo B — Encargos que Recebem Incidência de A",
  C: "Grupo C — Encargos que Não Recebem Incidência de A",
  D: "Grupo D — Taxas de Reincidência",
};

export const EncargosView: React.FC = () => {
  const { activeBudget, updateBudget } = useApp();
  const [config, setConfig] = useState<EncargosConfig>(activeBudget.encargos);
  const [saved, setSaved] = useState(false);

  const totals = calculateEncargosTotals(config);

  const applyPreset = (regime: RegimeType) => {
    setConfig(createEncargosPreset(regime));
  };

  const updateItem = (id: string, field: "horista" | "mensalista", value: string) => {
    setConfig({
      ...config,
      items: config.items.map((it) => (it.id === id ? { ...it, [field]: value } : it)),
    });
  };

  const handleSave = () => {
    updateBudget({
      ...activeBudget,
      defaultRegime: config.regime,
      encargos: config,
    });
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Encargos Sociais sobre Mão de Obra
          </h1>
          <p className="text-sm text-slate-500">
            Grupos A, B, C e D para Horistas e Mensalistas — presets Desonerado e Não Desonerado editáveis.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => applyPreset("SEM_DESONERACAO")}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold ${
              config.regime === "SEM_DESONERACAO"
                ? "border-brand-600 bg-brand-50 text-brand-800"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Preset Não Desonerado
          </button>
          <button
            onClick={() => applyPreset("DESONERADA")}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold ${
              config.regime === "DESONERADA"
                ? "border-brand-600 bg-brand-50 text-brand-800"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Preset Desonerado
          </button>
          <button
            onClick={handleSave}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700"
          >
            <Save className="h-4 w-4" />
            Salvar no Orçamento
          </button>
        </div>
      </div>

      {saved && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          Tabela de Encargos Sociais salva no orçamento ativo!
        </div>
      )}

      {/* Totals Banner */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-brand-200 bg-brand-50 p-5">
          <div className="text-xs font-semibold uppercase text-brand-800">
            Total Encargos — Horista ({config.regime === "DESONERADA" ? "Desonerado" : "Não Desonerado"})
          </div>
          <div className="mt-1 text-3xl font-extrabold tabular-nums text-brand-900">
            {formatNumber(totals.total.horista, 2)}%
          </div>
          <div className="mt-2 flex flex-wrap gap-3 text-xs text-brand-700">
            <span>A: {formatNumber(totals.groupA.horista)}%</span>
            <span>B: {formatNumber(totals.groupB.horista)}%</span>
            <span>C: {formatNumber(totals.groupC.horista)}%</span>
            <span>D: {formatNumber(totals.groupD.horista)}%</span>
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-semibold uppercase text-slate-500">
            Total Encargos — Mensalista ({config.regime === "DESONERADA" ? "Desonerado" : "Não Desonerado"})
          </div>
          <div className="mt-1 text-3xl font-extrabold tabular-nums text-slate-900">
            {formatNumber(totals.total.mensalista, 2)}%
          </div>
          <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-600">
            <span>A: {formatNumber(totals.groupA.mensalista)}%</span>
            <span>B: {formatNumber(totals.groupB.mensalista)}%</span>
            <span>C: {formatNumber(totals.groupC.mensalista)}%</span>
            <span>D: {formatNumber(totals.groupD.mensalista)}%</span>
          </div>
        </div>
      </div>

      {/* Groups Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 uppercase">
              <th className="px-4 py-3 w-20">Código</th>
              <th className="px-4 py-3">Descrição do Encargo</th>
              <th className="px-4 py-3 text-right w-32">Horista (%)</th>
              <th className="px-4 py-3 text-right w-32">Mensalista (%)</th>
            </tr>
          </thead>
          <tbody>
            {(["A", "B", "C", "D"] as const).map((group) => {
              const groupItems = config.items.filter((i) => i.group === group);
              const gTot = totals[`group${group}` as "groupA" | "groupB" | "groupC" | "groupD"];
              return (
                <React.Fragment key={group}>
                  <tr className="bg-slate-800 text-white font-bold">
                    <td colSpan={2} className="px-4 py-2">{GROUP_LABELS[group]}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{formatNumber(gTot.horista, 2)}%</td>
                    <td className="px-4 py-2 text-right tabular-nums">{formatNumber(gTot.mensalista, 2)}%</td>
                  </tr>
                  {groupItems.map((it) => (
                    <tr key={it.id} className="border-b border-slate-100 hover:bg-slate-50">
                      <td className="px-4 py-2 font-mono font-semibold text-slate-700">{it.code}</td>
                      <td className="px-4 py-2 text-slate-800">{it.description}</td>
                      <td className="px-4 py-2 text-right">
                        <input
                          value={it.horista}
                          onChange={(e) => updateItem(it.id, "horista", e.target.value)}
                          className="w-20 rounded border border-slate-300 px-2 py-1 text-right tabular-nums"
                        />
                      </td>
                      <td className="px-4 py-2 text-right">
                        <input
                          value={it.mensalista}
                          onChange={(e) => updateItem(it.id, "mensalista", e.target.value)}
                          className="w-20 rounded border border-slate-300 px-2 py-1 text-right tabular-nums"
                        />
                      </td>
                    </tr>
                  ))}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
