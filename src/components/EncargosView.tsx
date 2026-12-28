import React, { useRef, useState } from "react";
import { CheckCircle2, RotateCcw, Save } from "lucide-react";
import type { EncargosConfig, RegimeType } from "../types";
import { useApp } from "../context/AppContext";
import {
  calculateEncargosTotals,
  computeEncargosTableTotal,
  createEncargosPreset,
  createEncargosTableFromConfig,
  DEFAULT_ENCARGOS_TABLES,
  parseEncargosTableCsv,
  parseEncargosTablesJson,
  serializeEncargosTableCsv,
  serializeEncargosTablesJson,
  type EncargosRegime,
  type EncargosTable,
  type EncargosWorkerType,
} from "../lib/encargos";
import { loadEncargosTables, saveEncargosTables } from "../lib/storage";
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
  const [tables, setTables] = useState<EncargosTable[]>(() => loadEncargosTables(DEFAULT_ENCARGOS_TABLES));
  const [newTableName, setNewTableName] = useState("");
  const [newTableUf, setNewTableUf] = useState(activeBudget.uf || "CE");
  const [newTableRef, setNewTableRef] = useState("2026-11");
  const [newTableRegime, setNewTableRegime] = useState<EncargosRegime>("NAO_DESONERADO");
  const [newTableWorker, setNewTableWorker] = useState<EncargosWorkerType>("HORISTA");
  const [newTableSource, setNewTableSource] = useState("Tabela Própria / Convenção Coletiva");
  const [tableMsg, setTableMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  const persistTables = (next: EncargosTable[]) => {
    setTables(next);
    saveEncargosTables(next);
  };

  const handleSaveCurrentAsTable = () => {
    const name = newTableName.trim() || `Encargos ${newTableUf.toUpperCase()} ${newTableRef} (${newTableRegime})`;
    const created = createEncargosTableFromConfig({
      id: `enc-${Date.now()}`,
      name,
      uf: newTableUf || "CE",
      reference: newTableRef || "2026-11",
      regime: newTableRegime,
      workerType: newTableWorker,
      effectiveDate: new Date().toISOString().slice(0, 10),
      source: newTableSource.trim() || "Configuração do Usuário",
      config,
    });
    persistTables([created, ...tables]);
    setNewTableName("");
    setTableMsg({ tone: "ok", text: `Tabela "${created.name}" (${created.totalPercent}%) salva.` });
  };

  const handleApplyTable = (t: EncargosTable) => {
    const baseRegime = t.regime === "DESONERADO" ? "DESONERADA" : "SEM_DESONERACAO";
    const nextItems = config.items.map((item) => {
      const match = t.components.find((c) => c.code === item.code);
      if (!match) return item;
      return t.workerType === "HORISTA"
        ? { ...item, horista: match.percent }
        : { ...item, mensalista: match.percent };
    });
    setConfig({ regime: baseRegime, items: nextItems });
    setTableMsg({ tone: "ok", text: `Tabela "${t.name}" aplicada à grade (${t.workerType}, total ${t.totalPercent}%).` });
  };

  const handleExportJson = () => {
    const blob = new Blob([serializeEncargosTablesJson(tables)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "orcaobras-encargos-sociais.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportCsv = (t: EncargosTable) => {
    const blob = new Blob([serializeEncargosTableCsv(t)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `encargos-${t.uf.toLowerCase()}-${t.reference}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      if (file.name.toLowerCase().endsWith(".json")) {
        const imported = parseEncargosTablesJson(text);
        persistTables([...imported, ...tables]);
        setTableMsg({ tone: "ok", text: `${imported.length} tabela(s) de encargos importada(s) via JSON.` });
      } else {
        const imported = parseEncargosTableCsv(text, {
          name: file.name.replace(/\.[^.]+$/, ""),
          uf: newTableUf || "CE",
          reference: newTableRef || "IMPORT",
          regime: newTableRegime,
          workerType: newTableWorker,
          effectiveDate: new Date().toISOString().slice(0, 10),
          source: `Importação CSV (${file.name})`,
        });
        persistTables([imported, ...tables]);
        setTableMsg({ tone: "ok", text: `Tabela "${imported.name}" (${computeEncargosTableTotal(imported.components).toFixed(2)}%) importada via CSV.` });
      }
    } catch (err) {
      setTableMsg({ tone: "err", text: err instanceof Error ? err.message : "Erro ao importar tabela de encargos." });
    }
  };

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
    
      {/* Tabelas Configuráveis & Importáveis de Encargos Sociais (1.7) */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Biblioteca de Tabelas de Encargos Sociais (UF / Referência / Vigência)
            </h2>
            <p className="text-xs text-slate-500">
              Crie, salve, importe (JSON/CSV) ou exporte tabelas por UF, regime e categoria sem depender de valores fixos no código.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              ref={importInputRef}
              type="file"
              accept=".json,.csv"
              className="hidden"
              onChange={(e) => void handleImportFile(e)}
            />
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Importar JSON / CSV
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Exportar JSON
            </button>
          </div>
        </div>

        {tableMsg && (
          <div
            className={`rounded-lg border px-3 py-2 text-xs font-medium ${
              tableMsg.tone === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-rose-200 bg-rose-50 text-rose-800"
            }`}
          >
            {tableMsg.text}
          </div>
        )}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-6 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <input
            type="text"
            value={newTableName}
            onChange={(e) => setNewTableName(e.target.value)}
            placeholder="Nome da tabela (ex.: SINAPI SP 2026-11)"
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs sm:col-span-2"
          />
          <input
            type="text"
            value={newTableUf}
            onChange={(e) => setNewTableUf(e.target.value.toUpperCase().slice(0, 2))}
            placeholder="UF"
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          />
          <input
            type="text"
            value={newTableRef}
            onChange={(e) => setNewTableRef(e.target.value)}
            placeholder="Referência"
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          />
          <select
            value={newTableRegime}
            onChange={(e) => setNewTableRegime(e.target.value as EncargosRegime)}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
          >
            <option value="NAO_DESONERADO">Não Desonerado</option>
            <option value="DESONERADO">Desonerado</option>
          </select>
          <select
            value={newTableWorker}
            onChange={(e) => setNewTableWorker(e.target.value as EncargosWorkerType)}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
          >
            <option value="HORISTA">Horista</option>
            <option value="MENSALISTA">Mensalista</option>
          </select>
          <input
            type="text"
            value={newTableSource}
            onChange={(e) => setNewTableSource(e.target.value)}
            placeholder="Fonte / Vigência"
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs sm:col-span-4"
          />
          <button
            type="button"
            onClick={handleSaveCurrentAsTable}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 sm:col-span-2"
          >
            Salvar Grade Atual como Tabela
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-left font-semibold text-slate-600">
              <tr>
                <th className="px-3 py-2">Tabela</th>
                <th className="px-3 py-2">UF / Ref.</th>
                <th className="px-3 py-2">Regime / Tipo</th>
                <th className="px-3 py-2">Vigência / Fonte</th>
                <th className="px-3 py-2 text-right">Total (%)</th>
                <th className="px-3 py-2 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {tables.map((t) => (
                <tr key={t.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-800">{t.name}</td>
                  <td className="px-3 py-2 text-slate-600">{t.uf} · {t.reference}</td>
                  <td className="px-3 py-2 text-slate-600">{t.regime} · {t.workerType}</td>
                  <td className="px-3 py-2 text-slate-500">{t.effectiveDate} · {t.source}</td>
                  <td className="px-3 py-2 text-right font-mono font-bold text-slate-900">{t.totalPercent}%</td>
                  <td className="px-3 py-2 text-right space-x-2">
                    <button
                      type="button"
                      onClick={() => handleApplyTable(t)}
                      className="rounded bg-brand-50 px-2 py-1 text-[11px] font-semibold text-brand-700 hover:bg-brand-100"
                    >
                      Aplicar
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExportCsv(t)}
                      className="rounded bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-200"
                    >
                      CSV
                    </button>
                    {!t.isPreset && (
                      <button
                        type="button"
                        onClick={() => persistTables(tables.filter((x) => x.id !== t.id))}
                        className="rounded bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                      >
                        Excluir
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
