import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Cloud,
  Database,
  FileJson,
  HardDriveUpload,
  Search,
  Server,
  Trash2,
  AlertCircle,
} from "lucide-react";
import type { CatalogJson, CompositionItem } from "../types";
import { useApp } from "../context/AppContext";
import { getCloudBasesStatus, type CloudBasesCatalogStatus } from "../lib/cloudApi";
import { parseCatalogJsonFile, parseSqliteFile } from "../lib/sqliteImporter";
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

export const BasesView: React.FC = () => {
  const { bases, addImportedBase, removeImportedBase, apiConfig, updateApiConfig, saas } = useApp();
  const sqliteRef = useRef<HTMLInputElement>(null);
  const catalogRef = useRef<HTMLInputElement>(null);
  const accessToken = saas.cloudSession?.accessToken ?? null;

  const [importing, setImporting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [catalog, setCatalog] = useState<CatalogJson | null>(null);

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

  const handleSqliteUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setStatusMsg(null);
    try {
      const dataset = await parseSqliteFile(file);
      await addImportedBase(dataset);
      setStatusMsg({
        tone: "ok",
        text: `Base "${dataset.label}" (${dataset.source_key}) importada e salva no IndexedDB! ${dataset.items.length} insumos, ${dataset.compositions.length} composições e ${dataset.references.length} referência(s).`,
      });
    } catch (err) {
      setStatusMsg({
        tone: "err",
        text: err instanceof Error ? err.message : "Erro ao importar arquivo SQLite.",
      });
    } finally {
      setImporting(false);
      e.target.value = "";
    }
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

  const sinapiCloud = cloudCatalog?.sources.find((s) => s.source_key === "sinapi");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Bases de Dados & SINAPI 2026-11 Oficial
        </h1>
        <p className="text-sm text-slate-500">
          Consulte a base completa <strong>SINAPI 2026-11</strong> em nuvem (
          {SINAPI_CLOUD_TOTAL_ITEMS.toLocaleString("pt-BR")} insumos e{" "}
          {SINAPI_CLOUD_TOTAL_COMPOSITIONS.toLocaleString("pt-BR")} composições nas 27 UFs) ou
          importe bancos <code>.sqlite</code> diretamente no navegador.
        </p>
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
            sinapiCloud
              ? "bg-emerald-600 text-white"
              : "bg-amber-200 text-amber-900"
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
            <p className="text-xs font-medium text-rose-700">{cloudSearchErr}</p>
          )}

          {(cloudItems.length > 0 || cloudComps.length > 0) && (
            <div className="max-h-80 overflow-y-auto rounded-lg border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <thead className="sticky top-0 bg-slate-50 text-left font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2 w-24">Código</th>
                    <th className="px-3 py-2">Descrição</th>
                    <th className="px-3 py-2 w-14 text-center">Un.</th>
                    <th className="px-3 py-2 w-28 text-right">
                      Preço ({cloudUf})
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cloudItems.map((it) => (
                    <tr key={it.code} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono font-semibold text-slate-800">{it.code}</td>
                      <td className="px-3 py-2 text-slate-700">{it.description}</td>
                      <td className="px-3 py-2 text-center font-mono text-slate-500">{it.unit}</td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900">
                        {it.unit_price ? formatBRL(it.unit_price) : "—"}
                      </td>
                    </tr>
                  ))}
                  {cloudComps.map((c) => (
                    <React.Fragment key={c.code}>
                      <tr
                        onClick={() => void handleToggleCompItems(c.code)}
                        className="cursor-pointer hover:bg-blue-50/50"
                        title="Clique para ver os itens analíticos da composição"
                      >
                        <td className="px-3 py-2 font-mono font-semibold text-blue-700">{c.code}</td>
                        <td className="px-3 py-2 text-slate-700">{c.description}</td>
                        <td className="px-3 py-2 text-center font-mono text-slate-500">{c.unit}</td>
                        <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900">
                          {c.base_unit_cost ? formatBRL(c.base_unit_cost) : "—"}
                        </td>
                      </tr>
                      {expandedCompCode === c.code && (
                        <tr className="bg-slate-50">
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

      {/* Importer Cards */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-brand-100 p-2.5 text-brand-700">
              <HardDriveUpload className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Importar Banco SQLite (.sqlite / .db)
              </h2>
              <p className="text-xs text-slate-500">
                Processado localmente no navegador com <code>sql.js</code> e persistido em IndexedDB.
              </p>
            </div>
          </div>

          <input
            ref={sqliteRef}
            type="file"
            accept=".sqlite,.sqlite3,.db"
            onChange={handleSqliteUpload}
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
              onClick={() => sqliteRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
            >
              <Database className="h-4 w-4" />
              {importing ? "Importando SQLite..." : "Selecionar .sqlite"}
            </button>
            <button
              type="button"
              onClick={() => catalogRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <FileJson className="h-4 w-4" />
              Carregar catalog.json
            </button>
          </div>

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
                    <div key={src.source_key} className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-900">
                      <span className="flex items-center gap-1.5">
                        <strong>{src.display_name}</strong> ({src.reference_code ?? "—"})
                        {isDemo ? (
                          <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-950">
                            Base Demonstrativa — não usar como tabela oficial completa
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

      {/* Installed Local Bases Table */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-bold text-slate-900">
            Bases Disponíveis no Navegador (Offline / IndexedDB)
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-left font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Fonte</th>
                <th className="px-4 py-2.5">Origem</th>
                <th className="px-4 py-2.5">Referências</th>
                <th className="px-4 py-2.5">UFs</th>
                <th className="px-4 py-2.5 text-right">Insumos</th>
                <th className="px-4 py-2.5 text-right">Composições</th>
                <th className="px-4 py-2.5 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {bases.map((b) => (
                <tr key={b.source_key} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-medium text-slate-800">{b.label}</td>
                  <td className="px-4 py-3">
                    {b.isImportedSqlite ? (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                        SQLite Oficial
                      </span>
                    ) : b.isCustom ? (
                      <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-800">
                        Base Própria
                      </span>
                    ) : (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                        Base Demonstrativa (Offline — não oficial completa)
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {b.references.map((r) => r.reference_code).join(", ")}
                  </td>
                  <td className="px-4 py-3 text-slate-600">{b.regions.join(", ")}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{b.items.length}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{b.compositions.length}</td>
                  <td className="px-4 py-3 text-right">
                    {b.isImportedSqlite && (
                      <button
                        onClick={() => removeImportedBase(b.source_key)}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-rose-600 hover:bg-rose-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remover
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
