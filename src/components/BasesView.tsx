import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Cloud,
  Database,
  Download,
  FileJson,
  GitCompare,
  HardDriveUpload,
  PauseCircle,
  PlayCircle,
  Search,
  Server,
  Trash2,
} from "lucide-react";
import type {
  BaseImportAuditReport,
  BaseImportProgress,
  BaseOriginType,
  CatalogJson,
  CompositionItem,
  ItemKind,
} from "../types";
import { useApp } from "../context/AppContext";
import { getCloudBasesStatus, type CloudBasesCatalogStatus } from "../lib/cloudApi";
import { parseCatalogJsonFile } from "../lib/sqliteImporter";
import {
  BR_UFS,
  apiGetCompositionItems,
  apiListBases,
  apiSearchCompositions,
  apiSearchItems,
  type ApiSearchCompositionRow,
  type ApiSearchItemRow,
} from "../lib/apiClient";
import {
  SINAPI_CLOUD_TOTAL_COMPOSITIONS,
  SINAPI_CLOUD_TOTAL_ITEMS,
  SINAPI_REF_2026_11,
} from "../data/sinapi202611Excerpt";
import { formatBRL, formatNumber } from "../lib/decimal";
import {
  exportImportReportCsv,
  exportImportReportJson,
  formatRegimeLabel,
  getDatasetKey,
  resolveOriginType,
  type UniversalImportResumeState,
} from "../lib/universalBaseImporter";
import { runBaseImport } from "../lib/baseImportRunner";
import {
  compareReferences,
  listReferenceSnapshots,
} from "../lib/referenceHistory";

function triggerTextDownload(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const STAGE_LABELS: Record<string, string> = {
  HASHING: "Calculando SHA-256",
  PARSING: "Lendo arquivo",
  VALIDATING: "Validando lotes",
  DEDUPLICATING: "Verificando duplicidades",
  COMMITTING: "Consolidando base",
  DONE: "Concluído",
  CANCELLED: "Pausado / Cancelado",
  ERROR: "Erro",
};

export const BasesView: React.FC = () => {
  const { bases, importedBases, addImportedBase, removeImportedBase, apiConfig, updateApiConfig, saas } = useApp();
  const universalFileRef = useRef<HTMLInputElement>(null);
  const catalogRef = useRef<HTMLInputElement>(null);
  const abortCtrlRef = useRef<AbortController | null>(null);
  const pendingFileBytesRef = useRef<{ fileName: string; bytes: Uint8Array } | null>(null);
  const accessToken = saas.cloudSession?.accessToken ?? null;

  const [activeSubTab, setActiveSubTab] = useState<"catalog" | "history">("catalog");

  // Universal Importer state (Section 3.1, 3.2, 3.3)
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<BaseImportProgress | null>(null);
  const [resumeState, setResumeState] = useState<UniversalImportResumeState | null>(null);
  const [lastReport, setLastReport] = useState<BaseImportAuditReport | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [catalog, setCatalog] = useState<CatalogJson | null>(null);

  // Metadata overrides for universal import
  const [metaSourceKey, setMetaSourceKey] = useState<string>("");
  const [metaUf, setMetaUf] = useState<string>("CE");
  const [metaRefCode, setMetaRefCode] = useState<string>("");
  const [metaRegime, setMetaRegime] = useState<string>("SEM_DESONERACAO");
  const [metaOrigin, setMetaOrigin] = useState<BaseOriginType>("USER_IMPORT");
  const [metaBatchSize, setMetaBatchSize] = useState<number>(500);

  // Separated catalog filters (Section 3.2)
  const [filterSearch, setFilterSearch] = useState<string>("");
  const [filterBase, setFilterBase] = useState<string>("ALL");
  const [filterUf, setFilterUf] = useState<string>("ALL");
  const [filterRegime, setFilterRegime] = useState<string>("ALL");
  const [filterOrigin, setFilterOrigin] = useState<string>("ALL");

  // Reference History & Comparison state (Section 3.4)
  const snapshots = useMemo(() => listReferenceSnapshots(bases), [bases]);
  const [snapIdA, setSnapIdA] = useState<string>("");
  const [snapIdB, setSnapIdB] = useState<string>("");
  const [cmpRegion, setCmpRegion] = useState<string>("ALL");
  const [cmpRegime, setCmpRegime] = useState<string>("ALL");
  const [cmpKind, setCmpKind] = useState<"ALL" | ItemKind>("ALL");
  const [cmpSearch, setCmpSearch] = useState<string>("");

  useEffect(() => {
    if (snapshots.length >= 2) {
      if (!snapIdA || !snapshots.some((s) => s.snapshotId === snapIdA)) {
        setSnapIdA(snapshots[1].snapshotId);
      }
      if (!snapIdB || !snapshots.some((s) => s.snapshotId === snapIdB)) {
        setSnapIdB(snapshots[0].snapshotId);
      }
    } else if (snapshots.length === 1) {
      setSnapIdA(snapshots[0].snapshotId);
      setSnapIdB(snapshots[0].snapshotId);
    }
  }, [snapshots, snapIdA, snapIdB]);

  const comparison = useMemo(() => {
    const sA = snapshots.find((s) => s.snapshotId === snapIdA);
    const sB = snapshots.find((s) => s.snapshotId === snapIdB);
    if (!sA || !sB) return null;
    return compareReferences(sA.dataset, sB.dataset, {
      referenceKeyA: sA.reference_key,
      referenceKeyB: sB.reference_key,
      region: cmpRegion,
      regime: cmpRegime,
      kind: cmpKind,
      search: cmpSearch,
      topLimit: 8,
    });
  }, [snapshots, snapIdA, snapIdB, cmpRegion, cmpRegime, cmpKind, cmpSearch]);

  // Cloud API state
  const [apiUrl, setApiUrl] = useState(apiConfig.baseUrl);
  const [apiEnabled, setApiEnabled] = useState(apiConfig.enabled);
  const [apiTestStatus, setApiTestStatus] = useState<string | null>(null);
  const [cloudCatalog, setCloudCatalog] = useState<CloudBasesCatalogStatus | null>(null);
  const [cloudCatalogErr, setCloudCatalogErr] = useState<string | null>(null);

  // Live SINAPI 2026-11 Cloud Explorer state
  const [cloudKind, setCloudKind] = useState<"COMPOSICAO" | "INSUMO">("COMPOSICAO");
  const [cloudUf, setCloudUf] = useState<string>("CE");
  const [cloudRegime, setCloudRegime] = useState<string>("SEM_DESONERACAO");
  const [cloudQuery, setCloudQuery] = useState<string>("PEDREIRO");
  const [cloudSearching, setCloudSearching] = useState(false);
  const [cloudSearchErr, setCloudSearchErr] = useState<string | null>(null);
  const [cloudItems, setCloudItems] = useState<ApiSearchItemRow[]>([]);
  const [cloudComps, setCloudComps] = useState<ApiSearchCompositionRow[]>([]);
  const [expandedCompCode, setExpandedCompCode] = useState<string | null>(null);
  const [expandedCompItems, setExpandedCompItems] = useState<CompositionItem[]>([]);
  const [loadingCompItems, setLoadingCompItems] = useState(false);

  const loadCloudCatalog = async (url: string, token: string | null) => {
    setCloudCatalogErr(null);
    if (!token) {
      setCloudCatalog(null);
      return;
    }
    try {
      const st = await getCloudBasesStatus(url, token);
      setCloudCatalog(st);
    } catch (err) {
      setCloudCatalog(null);
      setCloudCatalogErr(
        err instanceof Error ? err.message : "Não foi possível consultar /api/bases/catalog/status."
      );
    }
  };

  useEffect(() => {
    if (apiConfig.enabled && apiConfig.baseUrl) {
      void loadCloudCatalog(apiConfig.baseUrl, accessToken);
    }
  }, [apiConfig.enabled, apiConfig.baseUrl, accessToken]);

  const executeImport = async (
    fileName: string,
    bytes: Uint8Array,
    resume?: UniversalImportResumeState
  ) => {
    setImporting(true);
    setStatusMsg(null);
    const controller = new AbortController();
    abortCtrlRef.current = controller;

    const existingHashes = importedBases
      .map((b) => b.file_sha256)
      .filter((h): h is string => Boolean(h));

    try {
      const res = await runBaseImport({
        fileName,
        bytes,
        options: {
          sourceKey: metaSourceKey.trim() || undefined,
          uf: metaUf || undefined,
          referenceCode: metaRefCode.trim() || undefined,
          regime: metaRegime || undefined,
          originType: metaOrigin,
          batchSize: Math.max(50, metaBatchSize || 500),
          existingHashes,
        },
        signal: controller.signal,
        resumeState: resume,
        onProgress: (p) => setImportProgress(p),
      });

      if (res.status === "CANCELLED") {
        setResumeState(res.resumeState);
        setStatusMsg({
          tone: "err",
          text: `Importação pausada no lote ${res.checkpoint.nextBatchIndex + 1}/${res.checkpoint.totalBatches} (${res.checkpoint.processed}/${res.checkpoint.expected} registros). Clique em "Retomar importação" para continuar de onde parou.`,
        });
      } else {
        setResumeState(null);
        pendingFileBytesRef.current = null;
        setLastReport(res.report);
        await addImportedBase(res.dataset);
        setStatusMsg({
          tone: "ok",
          text: `Base "${res.dataset.label}" importada via ${res.report.source_format} e salva no IndexedDB! ${res.report.imported_records}/${res.report.expected_records} registro(s), ${res.report.duplicate_count} duplicidade(s), ${res.report.error_count} erro(s).${res.report.identical_file_detected ? " (Atenção: SHA-256 idêntico a um arquivo já importado anteriormente.)" : ""}`,
        });
      }
    } catch (err) {
      setStatusMsg({
        tone: "err",
        text: err instanceof Error ? err.message : "Erro ao importar arquivo de base.",
      });
    } finally {
      setImporting(false);
      abortCtrlRef.current = null;
    }
  };

  const handleUniversalUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    pendingFileBytesRef.current = { fileName: file.name, bytes };
    setResumeState(null);
    setLastReport(null);
    await executeImport(file.name, bytes);
    e.target.value = "";
  };

  const handleCancelImport = () => {
    abortCtrlRef.current?.abort();
  };

  const handleResumeImport = async () => {
    if (!resumeState || !pendingFileBytesRef.current) return;
    await executeImport(
      pendingFileBytesRef.current.fileName,
      pendingFileBytesRef.current.bytes,
      resumeState
    );
  };

  const handleCatalogUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await parseCatalogJsonFile(file);
      setCatalog(parsed);
      setStatusMsg({
        tone: "ok",
        text: `catalog.json carregado com ${parsed.bases.length} base(s) catalogada(s). Agora importe os arquivos .sqlite correspondentes.`,
      });
    } catch (err) {
      setStatusMsg({
        tone: "err",
        text: err instanceof Error ? err.message : "Erro ao ler catalog.json.",
      });
    } finally {
      e.target.value = "";
    }
  };

  const handleTestApi = async () => {
    setApiTestStatus("Testando conexão...");
    try {
      const list = await apiListBases(apiUrl, accessToken);
      updateApiConfig({ enabled: apiEnabled, baseUrl: apiUrl });
      await loadCloudCatalog(apiUrl, accessToken);
      setApiTestStatus(`Conectado! ${list.length} base(s) disponível(is) no servidor FastAPI.`);
    } catch (err) {
      setApiTestStatus(
        err instanceof Error ? `Falha: ${err.message}` : "Não foi possível conectar à API."
      );
    }
  };

  const handleCloudSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!apiConfig.baseUrl || !accessToken) return;
    setCloudSearching(true);
    setCloudSearchErr(null);
    setExpandedCompCode(null);
    setExpandedCompItems([]);
    try {
      if (cloudKind === "INSUMO") {
        const rows = await apiSearchItems(
          apiConfig.baseUrl,
          "sinapi",
          {
            reference_key: SINAPI_REF_2026_11,
            region: cloudUf,
            regime: cloudRegime,
            q: cloudQuery,
            limit: 40,
          },
          accessToken
        );
        setCloudItems(rows);
        setCloudComps([]);
      } else {
        const rows = await apiSearchCompositions(
          apiConfig.baseUrl,
          "sinapi",
          {
            reference_key: SINAPI_REF_2026_11,
            region: cloudUf,
            regime: cloudRegime,
            q: cloudQuery,
            limit: 40,
          },
          accessToken
        );
        setCloudComps(rows);
        setCloudItems([]);
      }
    } catch (err) {
      setCloudSearchErr(err instanceof Error ? err.message : "Falha na consulta SINAPI em nuvem.");
    } finally {
      setCloudSearching(false);
    }
  };

  const handleToggleCompItems = async (code: string) => {
    if (expandedCompCode === code) {
      setExpandedCompCode(null);
      setExpandedCompItems([]);
      return;
    }
    if (!apiConfig.baseUrl || !accessToken) return;
    setExpandedCompCode(code);
    setLoadingCompItems(true);
    try {
      const rows = await apiGetCompositionItems(
        apiConfig.baseUrl,
        "sinapi",
        code,
        SINAPI_REF_2026_11,
        accessToken
      );
      setExpandedCompItems(rows);
    } catch {
      setExpandedCompItems([]);
    } finally {
      setLoadingCompItems(false);
    }
  };

  // Distinct filter options for separated local bases table (Section 3.2)
  const distinctBases = useMemo(
    () => Array.from(new Set(bases.map((b) => b.source_key))).sort(),
    [bases]
  );
  const distinctUfs = useMemo(
    () =>
      Array.from(
        new Set(bases.flatMap((b) => (b.uf ? [b.uf] : b.regions)))
      ).sort(),
    [bases]
  );
  const distinctRegimes = useMemo(
    () =>
      Array.from(
        new Set(bases.flatMap((b) => (b.regime ? [b.regime] : b.regimes)))
      ).sort(),
    [bases]
  );

  const filteredBases = useMemo(() => {
    const q = filterSearch.trim().toLowerCase();
    return bases.filter((b) => {
      const origin = resolveOriginType(b);
      if (filterBase !== "ALL" && b.source_key !== filterBase) return false;
      if (filterOrigin !== "ALL" && origin !== filterOrigin) return false;
      if (filterUf !== "ALL") {
        const ufs = b.uf ? [b.uf, ...b.regions] : b.regions;
        if (!ufs.includes(filterUf)) return false;
      }
      if (filterRegime !== "ALL") {
        const regs = b.regime ? [b.regime, ...b.regimes] : b.regimes;
        if (!regs.includes(filterRegime)) return false;
      }
      if (q) {
        const hay = `${b.label} ${b.source_key} ${b.reference_code ?? ""} ${b.uf ?? ""} ${b.file_sha256 ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [bases, filterBase, filterOrigin, filterUf, filterRegime, filterSearch]);

  const sinapiCloud = cloudCatalog?.sources.find((s) => s.source_key === "sinapi");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Bases de Dados, Importador Universal & Histórico
          </h1>
          <p className="text-sm text-slate-500">
            Consulte a base <strong>SINAPI 2026-11</strong> em nuvem (
            {SINAPI_CLOUD_TOTAL_ITEMS.toLocaleString("pt-BR")} insumos e{" "}
            {SINAPI_CLOUD_TOTAL_COMPOSITIONS.toLocaleString("pt-BR")} composições), importe bases em{" "}
            <strong>XLSX, CSV, XML, JSON ou SQLite</strong> com separação total por Base/UF/Referência/Regime e compare evolução de preços.
          </p>
        </div>

        {/* Sub-tabs */}
        <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setActiveSubTab("catalog")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              activeSubTab === "catalog"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            Catálogo & Importador
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab("history")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              activeSubTab === "history"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <GitCompare className="h-3.5 w-3.5" />
            Histórico & Comparação ({snapshots.length})
          </button>
        </div>
      </div>

      {/* Mode Banner: Cloud Full vs Local Excerpt */}
      <div
        className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 text-sm ${
          sinapiCloud
            ? "border-emerald-200 bg-emerald-50 text-emerald-950"
            : "border-amber-200 bg-amber-50 text-amber-950"
        }`}
      >
        <div className="flex items-center gap-3">
          <Cloud className={`h-5 w-5 shrink-0 ${sinapiCloud ? "text-emerald-600" : "text-amber-600"}`} />
          <div>
            {sinapiCloud ? (
              <>
                <div className="font-bold">
                  Base Completa em Nuvem Ativa — SINAPI {sinapiCloud.reference_code ?? "2026-11"} (27 UFs)
                </div>
                <div className="text-xs text-emerald-800">
                  {sinapiCloud.items_count.toLocaleString("pt-BR")} insumos ·{" "}
                  {sinapiCloud.compositions_count.toLocaleString("pt-BR")} composições · Referência{" "}
                  <code>{sinapiCloud.latest_reference_key ?? SINAPI_REF_2026_11}</code> · Regimes{" "}
                  <code>SEM_DESONERACAO</code>, <code>DESONERADA</code> e <code>SEM_ENCARGOS</code>
                </div>
              </>
            ) : (
              <>
                <div className="font-bold">
                  Modo Recorte Local Offline — SINAPI 2026-11 (Amostra Real)
                </div>
                <div className="text-xs text-amber-800">
                  {accessToken
                    ? "Conecte ou clique em 'Testar e Salvar' abaixo para sincronizar o catálogo completo em nuvem."
                    : "Faça login na sua conta em nuvem para consultar todos os 5.038 insumos e 10.757 composições do SINAPI 2026-11 nas 27 UFs."}
                </div>
              </>
            )}
          </div>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-xs font-bold ${
            sinapiCloud ? "bg-emerald-600 text-white" : "bg-amber-200 text-amber-900"
          }`}
        >
          {sinapiCloud ? "NUVEM · COMPLETA" : "OFFLINE · RECORTE LOCAL"}
        </span>
      </div>

      {statusMsg && (
        <div
          className={`flex items-start gap-2 rounded-xl border p-4 text-sm ${
            statusMsg.tone === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-900"
          }`}
        >
          {statusMsg.tone === "ok" ? (
            <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
          ) : (
            <AlertCircle className="h-5 w-5 shrink-0 text-rose-600" />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {activeSubTab === "catalog" && (
        <>
          {/* Live SINAPI 2026-11 Cloud Explorer */}
          {apiConfig.enabled && apiConfig.baseUrl && accessToken && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Consulta ao Vivo — SINAPI 2026-11 (Base Completa em Nuvem)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Pesquise diretamente nos 5.038 insumos e 10.757 composições da API Vercel em todas as 27 UFs.
                  </p>
                </div>
                <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                  ref: {SINAPI_REF_2026_11}
                </span>
              </div>

              <form onSubmit={handleCloudSearch} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <select
                  value={cloudKind}
                  onChange={(e) => setCloudKind(e.target.value as "COMPOSICAO" | "INSUMO")}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs sm:col-span-2"
                >
                  <option value="COMPOSICAO">Composições (10.757)</option>
                  <option value="INSUMO">Insumos (5.038)</option>
                </select>
                <select
                  value={cloudUf}
                  onChange={(e) => setCloudUf(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs sm:col-span-2"
                >
                  {BR_UFS.map((uf) => (
                    <option key={uf} value={uf}>
                      UF: {uf}
                    </option>
                  ))}
                </select>
                <select
                  value={cloudRegime}
                  onChange={(e) => setCloudRegime(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs sm:col-span-3"
                >
                  <option value="SEM_DESONERACAO">Não Desonerada (SEM_DESONERACAO)</option>
                  <option value="DESONERADA">Desonerada (DESONERADA)</option>
                  <option value="SEM_ENCARGOS">Sem Encargos (SEM_ENCARGOS)</option>
                </select>
                <input
                  type="text"
                  value={cloudQuery}
                  onChange={(e) => setCloudQuery(e.target.value)}
                  placeholder="Ex: CIMENTO, 1379, PEDREIRO, 88309..."
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs sm:col-span-3"
                />
                <button
                  type="submit"
                  disabled={cloudSearching}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50 sm:col-span-2"
                >
                  <Search className="h-3.5 w-3.5" />
                  {cloudSearching ? "Buscando..." : "Consultar"}
                </button>
              </form>

              {cloudSearchErr && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                  {cloudSearchErr}
                </div>
              )}

              {cloudItems.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="min-w-full divide-y divide-slate-200 text-xs">
                    <thead className="bg-slate-50 text-left font-semibold text-slate-600">
                      <tr>
                        <th className="px-3 py-2">Código</th>
                        <th className="px-3 py-2">Descrição</th>
                        <th className="px-3 py-2">Unid.</th>
                        <th className="px-3 py-2 text-right">Preço ({cloudUf})</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {cloudItems.map((it) => (
                        <tr key={it.code} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-mono font-semibold text-slate-700">{it.code}</td>
                          <td className="px-3 py-2 text-slate-800">{it.description}</td>
                          <td className="px-3 py-2 text-slate-500">{it.unit}</td>
                          <td className="px-3 py-2 text-right font-mono font-semibold text-emerald-700">
                            {it.unit_price != null ? formatBRL(it.unit_price) : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {cloudComps.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="min-w-full divide-y divide-slate-200 text-xs">
                    <thead className="bg-slate-50 text-left font-semibold text-slate-600">
                      <tr>
                        <th className="px-3 py-2">Código</th>
                        <th className="px-3 py-2">Descrição</th>
                        <th className="px-3 py-2">Unid.</th>
                        <th className="px-3 py-2 text-right">Custo ({cloudUf})</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {cloudComps.map((c) => (
                        <React.Fragment key={c.code}>
                          <tr
                            onClick={() => void handleToggleCompItems(c.code)}
                            className="cursor-pointer hover:bg-slate-50"
                          >
                            <td className="px-3 py-2 font-mono font-semibold text-brand-700">{c.code}</td>
                            <td className="px-3 py-2 text-slate-800">{c.description}</td>
                            <td className="px-3 py-2 text-slate-500">{c.unit}</td>
                            <td className="px-3 py-2 text-right font-mono font-semibold text-emerald-700">
                              {c.base_unit_cost != null ? formatBRL(c.base_unit_cost) : "—"}
                            </td>
                          </tr>
                          {expandedCompCode === c.code && (
                            <tr className="bg-slate-50/80">
                              <td colSpan={4} className="px-4 py-2.5">
                                {loadingCompItems ? (
                                  <span className="text-slate-500">Carregando itens analíticos...</span>
                                ) : expandedCompItems.length === 0 ? (
                                  <span className="text-slate-500">Sem itens analíticos cadastrados.</span>
                                ) : (
                                  <div className="space-y-1">
                                    <div className="text-[11px] font-bold uppercase text-slate-500">
                                      Composição Analítica ({expandedCompItems.length} itens)
                                    </div>
                                    {expandedCompItems.map((ci) => (
                                      <div
                                        key={`${ci.sequence_no}-${ci.item_code}`}
                                        className="flex items-center justify-between gap-2 text-[11px] text-slate-700"
                                      >
                                        <span>
                                          <span className="mr-1.5 rounded bg-slate-200 px-1 py-0.5 font-mono text-[10px]">
                                            {ci.item_type}
                                          </span>
                                          <strong className="font-mono">{ci.item_code}</strong> —{" "}
                                          {ci.description}
                                        </span>
                                        <span className="shrink-0 font-mono text-slate-600">
                                          coef. {formatNumber(ci.coefficient, 4)} {ci.unit}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Universal Importer + Cloud API Cards */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Section 3.1 & 3.3 Universal Importer Card */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
              <div className="flex items-center gap-3">
                <div className="rounded-lg bg-brand-100 p-2.5 text-brand-700">
                  <HardDriveUpload className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Importador Universal de Bases (5 Formatos)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Suporta <code>.xlsx</code>, <code>.csv</code>, <code>.xml</code>, <code>.json</code> e{" "}
                    <code>.sqlite/.db</code> em lotes via Web Worker com SHA-256, deduplicação e auditoria.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">
                    Base (ex: SINAPI, ORSE)
                  </label>
                  <input
                    type="text"
                    value={metaSourceKey}
                    onChange={(e) => setMetaSourceKey(e.target.value)}
                    placeholder="Auto do arquivo"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">UF</label>
                  <select
                    value={metaUf}
                    onChange={(e) => setMetaUf(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="BR">BR (Nacional)</option>
                    {BR_UFS.map((uf) => (
                      <option key={uf} value={uf}>
                        {uf}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">
                    Referência (ex: 01/2026)
                  </label>
                  <input
                    type="text"
                    value={metaRefCode}
                    onChange={(e) => setMetaRefCode(e.target.value)}
                    placeholder="Auto do arquivo"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">Regime</label>
                  <select
                    value={metaRegime}
                    onChange={(e) => setMetaRegime(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="SEM_DESONERACAO">Não desonerado</option>
                    <option value="DESONERADA">Desonerado</option>
                    <option value="CONFORME_PUBLICACAO">Conforme publicação</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">Origem</label>
                  <select
                    value={metaOrigin}
                    onChange={(e) => setMetaOrigin(e.target.value as BaseOriginType)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="USER_IMPORT">Importação do Usuário</option>
                    <option value="OFFICIAL">Base Oficial</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">
                    Lote (registros)
                  </label>
                  <input
                    type="number"
                    min={50}
                    max={5000}
                    step={50}
                    value={metaBatchSize}
                    onChange={(e) => setMetaBatchSize(Number(e.target.value) || 500)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>

              <input
                ref={universalFileRef}
                type="file"
                accept=".xlsx,.xls,.csv,.xml,.json,.sqlite,.sqlite3,.db"
                onChange={handleUniversalUpload}
                className="hidden"
              />
              <input
                ref={catalogRef}
                type="file"
                accept=".json"
                onChange={handleCatalogUpload}
                className="hidden"
              />

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => universalFileRef.current?.click()}
                  className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  <Database className="h-4 w-4" />
                  {importing ? "Importando em lotes..." : "Selecionar arquivo (XLSX/CSV/XML/JSON/SQLite)"}
                </button>
                {importing && (
                  <button
                    type="button"
                    onClick={handleCancelImport}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                  >
                    <PauseCircle className="h-4 w-4" />
                    Cancelar
                  </button>
                )}
                {!importing && resumeState && (
                  <button
                    type="button"
                    onClick={() => void handleResumeImport()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-700"
                  >
                    <PlayCircle className="h-4 w-4" />
                    Retomar importação (Lote {resumeState.checkpoint.nextBatchIndex + 1}/
                    {resumeState.checkpoint.totalBatches})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => catalogRef.current?.click()}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <FileJson className="h-4 w-4" />
                  catalog.json
                </button>
              </div>

              {/* Live progress bar */}
              {importProgress && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-800">
                      {STAGE_LABELS[importProgress.stage] ?? importProgress.stage}
                    </span>
                    <span className="font-mono text-slate-600">
                      {importProgress.percent}% · {importProgress.processed}/{importProgress.expected}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                    <div
                      className={`h-full transition-all ${
                        importProgress.stage === "CANCELLED"
                          ? "bg-amber-500"
                          : importProgress.stage === "ERROR"
                            ? "bg-rose-500"
                            : "bg-brand-600"
                      }`}
                      style={{ width: `${Math.min(100, Math.max(0, importProgress.percent))}%` }}
                    />
                  </div>
                  {importProgress.message && (
                    <div className="text-[11px] text-slate-500">{importProgress.message}</div>
                  )}
                </div>
              )}

              {/* Detailed Audit Report after import */}
              {lastReport && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-slate-900">
                      Relatório de Importação — {lastReport.label}
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          triggerTextDownload(
                            exportImportReportJson(lastReport),
                            `relatorio-importacao-${lastReport.source_key}.json`,
                            "application/json"
                          )
                        }
                        className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        <Download className="h-3 w-3" /> JSON
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          triggerTextDownload(
                            exportImportReportCsv(lastReport),
                            `erros-importacao-${lastReport.source_key}.csv`,
                            "text/csv;charset=utf-8"
                          )
                        }
                        className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        <Download className="h-3 w-3" /> CSV Erros
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded bg-white p-2 border border-slate-200">
                      <div className="text-[10px] text-slate-500">Esperados × Importados</div>
                      <div className="font-mono font-bold text-slate-900">
                        {lastReport.imported_records} / {lastReport.expected_records}
                      </div>
                    </div>
                    <div className="rounded bg-white p-2 border border-slate-200">
                      <div className="text-[10px] text-slate-500">Duplicidades</div>
                      <div className="font-mono font-bold text-amber-700">
                        {lastReport.duplicate_count}
                      </div>
                    </div>
                    <div className="rounded bg-white p-2 border border-slate-200">
                      <div className="text-[10px] text-slate-500">Erros</div>
                      <div className="font-mono font-bold text-rose-700">
                        {lastReport.error_count}
                      </div>
                    </div>
                    <div className="rounded bg-white p-2 border border-slate-200">
                      <div className="text-[10px] text-slate-500">SHA-256</div>
                      <div className="font-mono font-bold text-slate-700" title={lastReport.file_sha256}>
                        {lastReport.file_sha256.slice(0, 12)}…
                      </div>
                    </div>
                  </div>
                  {lastReport.identical_file_detected && (
                    <div className="rounded bg-amber-100 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900">
                      Aviso: arquivo com hash SHA-256 idêntico já foi importado anteriormente.
                    </div>
                  )}
                  {lastReport.errors.length > 0 && (
                    <div className="max-h-32 overflow-y-auto rounded border border-rose-200 bg-white p-2 space-y-1">
                      <div className="text-[10px] font-bold uppercase text-rose-700">
                        Primeiros erros encontrados ({lastReport.errors.length})
                      </div>
                      {lastReport.errors.slice(0, 8).map((er, i) => (
                        <div key={i} className="text-[11px] text-slate-700">
                          <span className="font-mono text-rose-700">L{er.row}</span> [{er.field}]{" "}
                          {er.code ? <strong>{er.code}: </strong> : null}
                          {er.reason}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {catalog && (
                <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
                  Catálogo local carregado: <strong>{catalog.bases.length}</strong> base(s).
                </div>
              )}
            </div>

            {/* Cloud API Card */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
              <div className="flex items-center gap-3">
                <div className="rounded-lg bg-emerald-100 p-2.5 text-emerald-700">
                  <Server className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    API FastAPI em Nuvem (Bases Oficiais)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Endpoint padrão: <code>https://orcaobras-api.vercel.app</code>
                  </p>
                </div>
              </div>

              <div className="space-y-2.5">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={apiEnabled}
                    onChange={(e) => setApiEnabled(e.target.checked)}
                    className="rounded border-slate-300 text-brand-600"
                  />
                  Ativar consulta às bases oficiais em nuvem
                </label>
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={apiUrl}
                    onChange={(e) => setApiUrl(e.target.value)}
                    placeholder="https://orcaobras-api.vercel.app"
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => void handleTestApi()}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    Testar e Salvar
                  </button>
                </div>
                {apiTestStatus && (
                  <p className="text-xs font-medium text-slate-700">{apiTestStatus}</p>
                )}
                {cloudCatalogErr && (
                  <p className="text-xs font-medium text-rose-700">{cloudCatalogErr}</p>
                )}
                {cloudCatalog && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-950 space-y-1">
                    <div className="font-bold">
                      Catálogo em Nuvem: {cloudCatalog.sources_count} base(s) ·{" "}
                      {cloudCatalog.total_items.toLocaleString("pt-BR")} insumos ·{" "}
                      {cloudCatalog.total_compositions.toLocaleString("pt-BR")} composições
                    </div>
                    {cloudCatalog.sources.map((src) => {
                      const isDemo = src.is_demo ?? src.origin_type === "DEMO";
                      return (
                        <div
                          key={src.source_key}
                          className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-900"
                        >
                          <span className="flex items-center gap-1.5">
                            <strong>{src.display_name}</strong> ({src.reference_code ?? "—"})
                            {isDemo ? (
                              <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-950">
                                Base Demonstrativa
                              </span>
                            ) : (
                              <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">
                                Base Oficial
                              </span>
                            )}
                          </span>
                          <span className="font-mono">
                            {src.items_count.toLocaleString("pt-BR")} ins. /{" "}
                            {src.compositions_count.toLocaleString("pt-BR")} comp.
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Section 3.2 — Separated Databases Catalog Table */}
          <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Bancos de Dados Separados por Base / UF / Referência / Regime ({filteredBases.length})
                  </h2>
                  <p className="text-xs text-slate-500">
                    Cada competência, UF e regime permanece isolado sem sobrescrever referências anteriores.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                <input
                  type="text"
                  value={filterSearch}
                  onChange={(e) => setFilterSearch(e.target.value)}
                  placeholder="Filtrar por nome, referência ou SHA..."
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                />
                <select
                  value={filterBase}
                  onChange={(e) => setFilterBase(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="ALL">Todas as bases</option>
                  {distinctBases.map((k) => (
                    <option key={k} value={k}>
                      {k.toUpperCase()}
                    </option>
                  ))}
                </select>
                <select
                  value={filterUf}
                  onChange={(e) => setFilterUf(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="ALL">Todas as UFs</option>
                  {distinctUfs.map((u) => (
                    <option key={u} value={u}>
                      UF: {u}
                    </option>
                  ))}
                </select>
                <select
                  value={filterRegime}
                  onChange={(e) => setFilterRegime(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="ALL">Todos os regimes</option>
                  {distinctRegimes.map((r) => (
                    <option key={r} value={r}>
                      {formatRegimeLabel(r)}
                    </option>
                  ))}
                </select>
                <select
                  value={filterOrigin}
                  onChange={(e) => setFilterOrigin(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="ALL">Todas as origens</option>
                  <option value="OFFICIAL">Oficial</option>
                  <option value="USER_IMPORT">Importada</option>
                  <option value="DEMO">Demonstrativa</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <thead className="bg-slate-50 text-left font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">Base</th>
                    <th className="px-4 py-2.5">UF</th>
                    <th className="px-4 py-2.5">Referência</th>
                    <th className="px-4 py-2.5">Regime</th>
                    <th className="px-4 py-2.5">Origem</th>
                    <th className="px-4 py-2.5 text-right">Registros</th>
                    <th className="px-4 py-2.5">SHA-256</th>
                    <th className="px-4 py-2.5 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBases.map((b) => {
                    const dsKey = getDatasetKey(b);
                    const origin = resolveOriginType(b);
                    const isImported = Boolean(b.source_format || b.isImportedSqlite);
                    const displayUf = b.uf ?? b.regions.join(", ");
                    const displayRef =
                      b.reference_code ?? b.references.map((r) => r.reference_code).join(", ");
                    const displayRegime = b.regime
                      ? formatRegimeLabel(b.regime)
                      : b.regimes.map((r) => formatRegimeLabel(r)).join(", ");
                    return (
                      <tr key={dsKey} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">
                            {b.source_key.toUpperCase()}
                          </div>
                          <div className="text-[11px] text-slate-500">{b.label}</div>
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-700">{displayUf}</td>
                        <td className="px-4 py-3 text-slate-700">{displayRef}</td>
                        <td className="px-4 py-3 text-slate-700">{displayRegime}</td>
                        <td className="px-4 py-3">
                          {origin === "OFFICIAL" ? (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                              Oficial {b.source_format ? `(${b.source_format})` : ""}
                            </span>
                          ) : b.isCustom ? (
                            <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-800">
                              Base Própria
                            </span>
                          ) : origin === "USER_IMPORT" ? (
                            <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-800">
                              Importada ({b.source_format ?? "SQLITE"})
                            </span>
                          ) : (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                              Demo (Offline)
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-slate-700">
                          <div>{b.items.length.toLocaleString("pt-BR")} ins.</div>
                          <div className="text-[11px] text-slate-500">
                            {b.compositions.length.toLocaleString("pt-BR")} comp.
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-500" title={b.file_sha256 ?? ""}>
                          {b.file_sha256 ? `${b.file_sha256.slice(0, 10)}…` : "—"}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {isImported && (
                            <button
                              type="button"
                              onClick={() => void removeImportedBase(dsKey)}
                              className="inline-flex items-center gap-1 rounded px-2 py-1 text-rose-600 hover:bg-rose-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Remover
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Section 3.4 — Reference History & Price Evolution Comparator */}
      {activeSubTab === "history" && (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Histórico de Referências & Comparador de Evolução de Preços
              </h2>
              <p className="text-xs text-slate-500">
                Selecione duas competências/referências (ex.: <code>SINAPI 2026-01</code> ×{" "}
                <code>SINAPI 2026-02</code> ou duas bases importadas) para auditar variações absolutas,
                percentuais, novos itens e itens removidos.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-4">
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  Referência A (Anterior)
                </label>
                <select
                  value={snapIdA}
                  onChange={(e) => setSnapIdA(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  {snapshots.map((s) => (
                    <option key={s.snapshotId} value={s.snapshotId}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-4">
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  Referência B (Atual)
                </label>
                <select
                  value={snapIdB}
                  onChange={(e) => setSnapIdB(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  {snapshots.map((s) => (
                    <option key={s.snapshotId} value={s.snapshotId}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">Tipo</label>
                <select
                  value={cmpKind}
                  onChange={(e) => setCmpKind(e.target.value as "ALL" | ItemKind)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="ALL">Todos</option>
                  <option value="INSUMO">Insumos</option>
                  <option value="COMPOSICAO">Composições</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">Regime</label>
                <select
                  value={cmpRegime}
                  onChange={(e) => setCmpRegime(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="ALL">Todos</option>
                  <option value="SEM_DESONERACAO">Não desonerado</option>
                  <option value="DESONERADA">Desonerado</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-3">
                <select
                  value={cmpRegion}
                  onChange={(e) => setCmpRegion(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="ALL">UF: Todas</option>
                  {BR_UFS.map((uf) => (
                    <option key={uf} value={uf}>
                      UF: {uf}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-9">
                <input
                  type="text"
                  value={cmpSearch}
                  onChange={(e) => setCmpSearch(e.target.value)}
                  placeholder="Filtrar por código ou descrição (ex: CIMENTO, PEDREIRO, 88309)..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
          </div>

          {comparison && (
            <>
              {/* Summary KPIs */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="text-[11px] font-medium text-slate-500">Itens em Comum</div>
                  <div className="mt-1 text-xl font-bold text-slate-900 tabular-nums">
                    {comparison.commonCount}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="text-[11px] font-medium text-slate-500">Novos Itens</div>
                  <div className="mt-1 text-xl font-bold text-sky-700 tabular-nums">
                    +{comparison.newCount}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="text-[11px] font-medium text-slate-500">Removidos</div>
                  <div className="mt-1 text-xl font-bold text-slate-600 tabular-nums">
                    -{comparison.removedCount}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="text-[11px] font-medium text-slate-500">Variação Média</div>
                  <div
                    className={`mt-1 text-xl font-bold tabular-nums ${
                      comparison.averagePctChange > 0
                        ? "text-rose-600"
                        : comparison.averagePctChange < 0
                          ? "text-emerald-600"
                          : "text-slate-800"
                    }`}
                  >
                    {comparison.averagePctChange > 0 ? "+" : ""}
                    {comparison.averagePctChange.toFixed(2)}%
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="text-[11px] font-medium text-slate-500">Altas / Quedas</div>
                  <div className="mt-1 text-sm font-bold tabular-nums">
                    <span className="text-rose-600">▲ {comparison.increasedCount}</span>
                    {" · "}
                    <span className="text-emerald-600">▼ {comparison.decreasedCount}</span>
                  </div>
                </div>
              </div>

              {/* Top Increases & Top Decreases */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold text-rose-700">
                    <ArrowUpRight className="h-4 w-4" />
                    Maiores Altas ({comparison.topIncreases.length})
                  </div>
                  {comparison.topIncreases.length === 0 ? (
                    <p className="text-xs text-slate-500">Nenhuma alta registrada no recorte.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 text-xs">
                      {comparison.topIncreases.map((r) => (
                        <div
                          key={`inc-${r.kind}-${r.code}`}
                          className="flex items-center justify-between gap-2 py-1.5"
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-semibold text-slate-700">{r.code}</span>{" "}
                            <span className="truncate text-slate-600">{r.description}</span>
                          </div>
                          <span className="shrink-0 font-mono font-bold text-rose-600">
                            +{(r.pctDelta ?? 0).toFixed(2)}%
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-700">
                    <ArrowDownRight className="h-4 w-4" />
                    Maiores Quedas ({comparison.topDecreases.length})
                  </div>
                  {comparison.topDecreases.length === 0 ? (
                    <p className="text-xs text-slate-500">Nenhuma queda registrada no recorte.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 text-xs">
                      {comparison.topDecreases.map((r) => (
                        <div
                          key={`dec-${r.kind}-${r.code}`}
                          className="flex items-center justify-between gap-2 py-1.5"
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-semibold text-slate-700">{r.code}</span>{" "}
                            <span className="truncate text-slate-600">{r.description}</span>
                          </div>
                          <span className="shrink-0 font-mono font-bold text-emerald-600">
                            {(r.pctDelta ?? 0).toFixed(2)}%
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Detailed Comparison Table */}
              <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
                <div className="border-b border-slate-200 px-5 py-3 text-xs font-bold text-slate-900">
                  Comparativo Detalhado ({comparison.rows.length} itens)
                </div>
                <div className="overflow-x-auto max-h-[420px]">
                  <table className="min-w-full divide-y divide-slate-200 text-xs">
                    <thead className="sticky top-0 bg-slate-50 text-left font-semibold text-slate-600">
                      <tr>
                        <th className="px-3 py-2">Código</th>
                        <th className="px-3 py-2">Tipo</th>
                        <th className="px-3 py-2">Descrição</th>
                        <th className="px-3 py-2">Un.</th>
                        <th className="px-3 py-2 text-right">Preço A</th>
                        <th className="px-3 py-2 text-right">Preço B</th>
                        <th className="px-3 py-2 text-right">Var. (R$)</th>
                        <th className="px-3 py-2 text-right">Var. (%)</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {comparison.rows.slice(0, 200).map((r) => (
                        <tr key={`${r.kind}-${r.code}`} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-mono font-semibold text-slate-700">{r.code}</td>
                          <td className="px-3 py-2 text-[11px] text-slate-500">{r.kind}</td>
                          <td className="px-3 py-2 text-slate-800">{r.description}</td>
                          <td className="px-3 py-2 text-slate-500">{r.unit}</td>
                          <td className="px-3 py-2 text-right font-mono text-slate-700">
                            {r.priceA !== null ? formatBRL(r.priceA) : "—"}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-slate-700">
                            {r.priceB !== null ? formatBRL(r.priceB) : "—"}
                          </td>
                          <td className="px-3 py-2 text-right font-mono">
                            {r.absDelta !== null
                              ? `${r.absDelta > 0 ? "+" : ""}${formatBRL(r.absDelta)}`
                              : "—"}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono font-semibold ${
                              (r.pctDelta ?? 0) > 0
                                ? "text-rose-600"
                                : (r.pctDelta ?? 0) < 0
                                  ? "text-emerald-600"
                                  : "text-slate-600"
                            }`}
                          >
                            {r.pctDelta !== null
                              ? `${r.pctDelta > 0 ? "+" : ""}${r.pctDelta.toFixed(2)}%`
                              : "—"}
                          </td>
                          <td className="px-3 py-2">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                r.status === "INCREASED"
                                  ? "bg-rose-100 text-rose-800"
                                  : r.status === "DECREASED"
                                    ? "bg-emerald-100 text-emerald-800"
                                    : r.status === "NEW"
                                      ? "bg-sky-100 text-sky-800"
                                      : r.status === "REMOVED"
                                        ? "bg-slate-200 text-slate-700"
                                        : "bg-slate-100 text-slate-600"
                              }`}
                            >
                              {r.status === "INCREASED"
                                ? "ALTA"
                                : r.status === "DECREASED"
                                  ? "QUEDA"
                                  : r.status === "NEW"
                                    ? "NOVO"
                                    : r.status === "REMOVED"
                                      ? "REMOVIDO"
                                      : "ESTÁVEL"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
