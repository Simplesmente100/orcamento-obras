import React, { useRef, useState } from "react";
import {
  Cloud,
  CloudOff,
  Copy,
  RefreshCw,
  Download,
  Edit3,
  FolderOpen,
  Plus,
  Search,
  Trash2,
  Upload,
  FileSpreadsheet,
  X,
} from "lucide-react";
import type { Budget, RegimeType } from "../types";
import { useApp } from "../context/AppContext";
import { calculateBudget } from "../lib/budgetCalc";
import { calculateTcuBdi, createDefaultBdiParams, TCU_BDI_PRESETS } from "../lib/bdi";
import { createEncargosPreset } from "../lib/encargos";
import { formatBRL, formatNumber } from "../lib/decimal";
import { ImportPlanilhaModal } from "./ImportPlanilhaModal";
import { generateStableUuid } from "../lib/budgetRepository";

const UFS = ["AC","AL","AP","AM","BA","CE","DF","ES","GO","MA","MT","MS","MG","PA","PB","PR","PE","PI","RJ","RN","RS","RO","RR","SC","SP","SE","TO"];

export const BudgetsView: React.FC = () => {
  const {
    budgets,
    activeBudget,
    setActiveBudgetId,
    createBudget,
    updateBudget,
    duplicateBudget,
    deleteBudget,
    importBudgetJson,
    bases,
    company,
    setActiveTab,
    can,
    quotaStatus,
    getBudgetSyncMeta,
    toggleBudgetSync,
    trashRecords,
    pendingSyncCount,
    conflicts,
    setSyncCenterOpen,
  } = useApp();

  const [query, setQuery] = useState("");
  const [modalOpen, setModalOpen] = useState(false);

  React.useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModalOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalOpen]);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [importExcelOpen, setImportExcelOpen] = useState(false);
  const [editing, setEditing] = useState<Budget | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [form, setForm] = useState({
    name: "",
    client: "",
    city: "",
    uf: "CE",
    obraType: "EDIFICIOS",
    areaM2: "",
    responsavelTecnico: company.responsavelTecnico,
    creaCau: company.creaCau,
    defaultSourceKey: bases[0]?.source_key ?? "sinapi",
    defaultReferenceKey: bases[0]?.references[0]?.reference_key ?? "2026-11|BR|ALL",
    defaultRegion: "CE",
    defaultRegime: "SEM_DESONERACAO" as RegimeType,
    bdiPadrao: "22.12",
    bdiDiferenciado: "14.02",
    notes: "",
  });

  const openNewModal = () => {
    if (!can("budget:write")) {
      setNotice("Seu papel RBAC atual não permite criar novas obras.");
      return;
    }
    if (!quotaStatus.canCreateBudget) {
      setNotice(`Limite de obras do plano ${quotaStatus.plan.name} atingido (${budgets.length}/${quotaStatus.plan.maxBudgets}). Acesse Planos & Assinatura para fazer upgrade.`);
      return;
    }
    const firstBase = bases[0];
    const bdiStd = calculateTcuBdi(createDefaultBdiParams("EDIFICIOS")).bdiPercent.toFixed(2);
    const bdiDiff = calculateTcuBdi(createDefaultBdiParams("FORNECIMENTO_MATERIAIS")).bdiPercent.toFixed(2);
    setEditing(null);
    setForm({
      name: "",
      client: "",
      city: "",
      uf: "CE",
      obraType: "EDIFICIOS",
      areaM2: "",
      responsavelTecnico: company.responsavelTecnico,
      creaCau: company.creaCau,
      defaultSourceKey: firstBase?.source_key ?? "sinapi",
      defaultReferenceKey: firstBase?.references[0]?.reference_key ?? "",
      defaultRegion: firstBase?.regions[0] ?? "CE",
      defaultRegime: "SEM_DESONERACAO",
      bdiPadrao: bdiStd,
      bdiDiferenciado: bdiDiff,
      notes: "",
    });
    setModalOpen(true);
  };

  const openEditModal = (b: Budget) => {
    if (!can("budget:write")) {
      setNotice("Seu papel RBAC atual não permite editar obras.");
      return;
    }
    setEditing(b);
    setForm({
      name: b.name,
      client: b.client,
      city: b.city,
      uf: b.uf,
      obraType: b.obraType,
      areaM2: b.areaM2,
      responsavelTecnico: b.responsavelTecnico,
      creaCau: b.creaCau,
      defaultSourceKey: b.defaultSourceKey,
      defaultReferenceKey: b.defaultReferenceKey,
      defaultRegion: b.defaultRegion,
      defaultRegime: b.defaultRegime,
      bdiPadrao: b.bdiPadrao,
      bdiDiferenciado: b.bdiDiferenciado,
      notes: b.notes ?? "",
    });
    setModalOpen(true);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;

    if (editing) {
      updateBudget({
        ...editing,
        ...form,
      });
    } else {
      const bdiParams = createDefaultBdiParams(form.obraType);
      const bdiDiffParams = createDefaultBdiParams("FORNECIMENTO_MATERIAIS");
      const newBudget: Budget = {
        id: generateStableUuid(),
        ...form,
        bdiParams,
        bdiDiffParams,
        encargos: createEncargosPreset(form.defaultRegime),
        stages: [
          {
            id: `st-${Date.now()}-1`,
            parentId: null,
            name: "Serviços Preliminares",
            order: 1,
            items: [],
          },
        ],
        scheduleMonths: 6,
        schedule: {},
        measurements: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      createBudget(newBudget);
    }
    setModalOpen(false);
  };

  const handleExportJson = (b: Budget) => {
    const blob = new Blob([JSON.stringify(b, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${b.name.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Budget;
      if (!parsed.name || !Array.isArray(parsed.stages)) {
        setNotice("Arquivo JSON inválido para orçamento.");
        return;
      }
      importBudgetJson(parsed);
    } catch {
      setNotice("Não foi possível ler o arquivo JSON.");
    } finally {
      e.target.value = "";
    }
  };

  const selectedBase = bases.find((b) => b.source_key === form.defaultSourceKey);

  const filtered = budgets.filter((b) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      b.name.toLowerCase().includes(q) ||
      b.client.toLowerCase().includes(q) ||
      b.city.toLowerCase().includes(q) ||
      b.uf.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Gestão de Obras e Orçamentos
          </h1>
          <p className="text-sm text-slate-500">
            Cadastre, duplique, edite e faça backup JSON dos seus orçamentos de engenharia.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".json"
            onChange={handleImportJson}
            className="hidden"
          />
          <button
            onClick={() => setSyncCenterOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-brand-300 bg-brand-50 px-3.5 py-2 text-sm font-semibold text-brand-800 hover:bg-brand-100"
          >
            <RefreshCw className="h-4 w-4" />
            Sincronização, Lixeira ({trashRecords.length}) & Backup
            {(pendingSyncCount > 0 || conflicts.length > 0) && (
              <span className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                {pendingSyncCount + conflicts.length}
              </span>
            )}
          </button>
          {can("budget:write") ? (
            <>
              <button
                onClick={() => setImportExcelOpen(true)}
                className="inline-flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                <FileSpreadsheet className="h-4 w-4" />
                Importar Excel / CSV
              </button>
              <button
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Upload className="h-4 w-4" />
                Importar Backup JSON
              </button>
              <button
                onClick={openNewModal}
                className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700"
              >
                <Plus className="h-4 w-4" />
                Novo Orçamento
              </button>
            </>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600">
              Modo somente leitura (Visualizador)
            </span>
          )}
        </div>
      </div>

      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar por nome da obra, cliente ou cidade..."
          className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
        />
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {filtered.map((b) => {
          const sum = calculateBudget(b);
          const isActive = b.id === activeBudget.id;
          const meta = getBudgetSyncMeta(b.id);
          return (
            <div
              key={b.id}
              className={`flex flex-col justify-between rounded-xl border bg-white p-5 shadow-sm transition-all ${
                isActive ? "border-brand-500 ring-2 ring-brand-500/15" : "border-slate-200"
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">{b.name}</h3>
                    <p className="text-xs text-slate-500">
                      {b.client || "Cliente não informado"} • {b.city}/{b.uf}
                    </p>
                  </div>
                  {isActive && (
                    <span className="shrink-0 rounded-full bg-brand-100 px-2.5 py-0.5 text-[11px] font-semibold text-brand-800">
                      Ativo
                    </span>
                  )}
                </div>

                <div className="mt-4 grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3 text-xs">
                  <div>
                    <span className="text-slate-500">Total c/ BDI</span>
                    <div className="font-bold text-slate-900 tabular-nums">
                      {formatBRL(sum.totalWithBdi)}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500">Custo / m²</span>
                    <div className="font-bold text-brand-700 tabular-nums">
                      {formatBRL(sum.costPerM2WithBdi)}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500">Área</span>
                    <div className="font-semibold text-slate-700">
                      {formatNumber(b.areaM2, 2)} m²
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500">Base / Regime</span>
                    <div className="font-semibold text-slate-700 truncate">
                      {b.defaultSourceKey.toUpperCase()} • {b.defaultRegime === "DESONERADA" ? "Deson." : "Não Des."}
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span>RT: {b.responsavelTecnico} ({b.creaCau}) • BDI {b.bdiPadrao}%</span>
                  {meta && (
                    <button
                      type="button"
                      onClick={() => void toggleBudgetSync(b.id, !meta.syncEnabled)}
                      title={
                        meta.syncEnabled
                          ? "Clique para manter apenas localmente neste dispositivo"
                          : "Clique para ativar sincronização em nuvem"
                      }
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
                        meta.conflict
                          ? "border-red-300 bg-red-50 text-red-700"
                          : !meta.syncEnabled
                            ? "border-slate-300 bg-slate-100 text-slate-600"
                            : meta.dirty
                              ? "border-amber-300 bg-amber-50 text-amber-800"
                              : "border-emerald-300 bg-emerald-50 text-emerald-700"
                      }`}
                    >
                      {meta.syncEnabled ? <Cloud className="h-3 w-3" /> : <CloudOff className="h-3 w-3" />}
                      {meta.conflict
                        ? "Conflito"
                        : !meta.syncEnabled
                          ? "Apenas local"
                          : meta.dirty
                            ? "Pendente"
                            : `Nuvem v${meta.baseRevision}`}
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                <button
                  onClick={() => {
                    setActiveBudgetId(b.id);
                    setActiveTab("planilha");
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Abrir Planilha
                </button>
                <div className="flex items-center gap-1">
                  {can("budget:write") && (
                    <>
                      <button
                        onClick={() => openEditModal(b)}
                        title="Editar dados"
                        aria-label={`Editar orçamento ${b.name}`}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                      >
                        <Edit3 className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => duplicateBudget(b.id)}
                        title="Duplicar orçamento"
                        aria-label={`Duplicar orçamento ${b.name}`}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                      >
                        <Copy className="h-4 w-4" />
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => handleExportJson(b)}
                    title="Exportar backup JSON"
                    aria-label={`Exportar backup JSON de ${b.name}`}
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                  >
                    <Download className="h-4 w-4" />
                  </button>
                  {can("budget:delete") && (pendingDeleteId === b.id ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          deleteBudget(b.id);
                          setPendingDeleteId(null);
                        }}
                        aria-label={`Confirmar exclusão de ${b.name}`}
                        className="rounded-lg bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                      >
                        Confirmar
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingDeleteId(null)}
                        aria-label="Cancelar exclusão"
                        className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
                      >
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setPendingDeleteId(b.id)}
                      title="Excluir orçamento"
                      aria-label={`Excluir orçamento ${b.name}`}
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-lg font-bold text-slate-900">
                {editing ? "Editar Orçamento" : "Novo Orçamento de Obra"}
              </h2>
              <button
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSave} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700">Nome da Obra *</label>
                  <input
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="Ex: Edifício Residencial Vista Mar"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Cliente / Contratante</label>
                  <input
                    value={form.client}
                    onChange={(e) => setForm({ ...form, client: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="block text-xs font-semibold text-slate-700">Cidade</label>
                    <input
                      value={form.city}
                      onChange={(e) => setForm({ ...form, city: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">UF</label>
                    <select
                      value={form.uf}
                      onChange={(e) => setForm({ ...form, uf: e.target.value, defaultRegion: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-sm"
                    >
                      {UFS.map((uf) => (
                        <option key={uf} value={uf}>{uf}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Tipo de Obra (TCU)</label>
                  <select
                    value={form.obraType}
                    onChange={(e) => setForm({ ...form, obraType: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {TCU_BDI_PRESETS.filter((p) => p.obraType !== "FORNECIMENTO_MATERIAIS").map((p) => (
                      <option key={p.obraType} value={p.obraType}>{p.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Área Construída (m²)</label>
                  <input
                    value={form.areaM2}
                    onChange={(e) => setForm({ ...form, areaM2: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Responsável Técnico</label>
                  <input
                    value={form.responsavelTecnico}
                    onChange={(e) => setForm({ ...form, responsavelTecnico: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">CREA / CAU</label>
                  <input
                    value={form.creaCau}
                    onChange={(e) => setForm({ ...form, creaCau: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Base Padrão</label>
                  <select
                    value={form.defaultSourceKey}
                    onChange={(e) => {
                      const nextBase = bases.find((b) => b.source_key === e.target.value);
                      setForm({
                        ...form,
                        defaultSourceKey: e.target.value,
                        defaultReferenceKey: nextBase?.references[0]?.reference_key ?? "",
                        defaultRegion: nextBase?.regions[0] ?? form.uf,
                      });
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {bases.map((b) => (
                      <option key={b.source_key} value={b.source_key}>{b.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Competência / Referência</label>
                  <select
                    value={form.defaultReferenceKey}
                    onChange={(e) => setForm({ ...form, defaultReferenceKey: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {(selectedBase?.references ?? []).map((r) => (
                      <option key={r.reference_key} value={r.reference_key}>
                        {r.reference_code} ({r.reference_key})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Regime Tributário</label>
                  <select
                    value={form.defaultRegime}
                    onChange={(e) => setForm({ ...form, defaultRegime: e.target.value as RegimeType })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="SEM_DESONERACAO">Sem Desoneração</option>
                    <option value="DESONERADA">Desonerada</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">BDI Padrão (%)</label>
                    <input
                      value={form.bdiPadrao}
                      onChange={(e) => setForm({ ...form, bdiPadrao: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">BDI Dif. (%)</label>
                    <input
                      value={form.bdiDiferenciado}
                      onChange={(e) => setForm({ ...form, bdiDiferenciado: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700"
                >
                  {editing ? "Salvar Alterações" : "Criar Orçamento"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <ImportPlanilhaModal open={importExcelOpen} onClose={() => setImportExcelOpen(false)} />
    </div>
  );
};
