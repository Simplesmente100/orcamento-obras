import React, { useRef, useState } from "react";
import {
  CheckCircle2,
  Database,
  FileJson,
  HardDriveUpload,
  Server,
  Trash2,
  AlertCircle,
} from "lucide-react";
import type { CatalogJson } from "../types";
import { useApp } from "../context/AppContext";
import { parseCatalogJsonFile, parseSqliteFile } from "../lib/sqliteImporter";
import { apiListBases } from "../lib/apiClient";

export const BasesView: React.FC = () => {
  const { bases, addImportedBase, removeImportedBase, apiConfig, updateApiConfig } = useApp();
  const sqliteRef = useRef<HTMLInputElement>(null);
  const catalogRef = useRef<HTMLInputElement>(null);

  const [importing, setImporting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [catalog, setCatalog] = useState<CatalogJson | null>(null);

  const [apiUrl, setApiUrl] = useState(apiConfig.baseUrl);
  const [apiEnabled, setApiEnabled] = useState(apiConfig.enabled);
  const [apiTestStatus, setApiTestStatus] = useState<string | null>(null);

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
      const list = await apiListBases(apiUrl);
      updateApiConfig({ enabled: apiEnabled, baseUrl: apiUrl });
      setApiTestStatus(`Conectado! ${list.length} base(s) disponível(is) no servidor FastAPI.`);
    } catch (err) {
      setApiTestStatus(
        err instanceof Error ? `Falha: ${err.message}` : "Não foi possível conectar à API."
      );
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Bases de Dados & Importador <code>extrator_multi_bases_v1_1</code>
        </h1>
        <p className="text-sm text-slate-500">
          Importe bancos <code>.sqlite</code> / <code>.db</code> diretamente no navegador (WebAssembly + IndexedDB)
          ou conecte ao backend FastAPI. Cada <code>source_key</code> permanece estritamente isolado.
        </p>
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
              disabled={importing}
              onClick={() => sqliteRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
            >
              <Database className="h-4 w-4" />
              {importing ? "Lendo SQLite..." : "Selecionar arquivo .sqlite"}
            </button>
            <button
              onClick={() => catalogRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              <FileJson className="h-4 w-4" />
              Ler catalog.json
            </button>
          </div>

          {catalog && (
            <div className="rounded-lg bg-slate-50 p-3 text-xs space-y-1">
              <div className="font-bold text-slate-700">
                Catálogo carregado (schema {catalog.schema_version}):
              </div>
              {catalog.bases.map((b) => (
                <div key={b.source_key} className="flex justify-between text-slate-600">
                  <span>
                    <code>{b.source_key}</code> — {b.label}
                  </span>
                  <span>{b.references.length} ref(s)</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Optional FastAPI Server Config */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-slate-100 p-2.5 text-slate-700">
              <Server className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Modo Servidor — API REST FastAPI (Opcional)
              </h2>
              <p className="text-xs text-slate-500">
                Conecte ao backend em <code>/backend/main.py</code> para bancos grandes (SINAPI completo).
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700">URL da API</label>
              <input
                value={apiUrl}
                onChange={(e) => setApiUrl(e.target.value)}
                placeholder="http://localhost:8000"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
              />
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={apiEnabled}
                onChange={(e) => {
                  setApiEnabled(e.target.checked);
                  updateApiConfig({ enabled: e.target.checked, baseUrl: apiUrl });
                }}
              />
              Ativar integração com servidor FastAPI
            </label>
            <div className="flex items-center gap-3">
              <button
                onClick={handleTestApi}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Testar /api/bases
              </button>
              {apiTestStatus && <span className="text-xs text-slate-600">{apiTestStatus}</span>}
            </div>
          </div>
        </div>
      </div>

      {/* Loaded Bases Table */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-5 py-3 text-sm font-bold text-slate-800">
          Bases Ativas no Aplicativo ({bases.length})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 uppercase">
                <th className="px-4 py-3">source_key</th>
                <th className="px-4 py-3">Descrição</th>
                <th className="px-4 py-3">Origem</th>
                <th className="px-4 py-3">Referências</th>
                <th className="px-4 py-3">UFs</th>
                <th className="px-4 py-3 text-right">Insumos</th>
                <th className="px-4 py-3 text-right">Composições</th>
                <th className="px-4 py-3 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {bases.map((b) => (
                <tr key={b.source_key} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-mono font-bold text-brand-700">{b.source_key}</td>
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
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                        Demonstração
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
