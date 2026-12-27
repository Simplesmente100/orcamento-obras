import React, { useMemo, useState } from "react";
import { Download, Filter, History, RefreshCw, Search } from "lucide-react";
import { useApp } from "../context/AppContext";
import { exportAuditCsv, exportAuditJson, filterAuditLogs } from "../lib/saasEngine";
import { fetchCloudAuditLogs } from "../lib/saasApi";

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const AuditoriaView: React.FC = () => {
  const { saas, isCloudMode, apiConfig, can, mergeCloudAuditLogs } = useApp();

  const [actionFilter, setActionFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [cloudErr, setCloudErr] = useState<string | null>(null);

  const uniqueActions = useMemo(() => {
    const set = new Set(saas.auditLogs.map((l) => l.action));
    return ["ALL", ...Array.from(set).sort()];
  }, [saas.auditLogs]);

  const filtered = useMemo(
    () => filterAuditLogs(saas.auditLogs, { action: actionFilter, search, fromDate, toDate }),
    [saas.auditLogs, actionFilter, search, fromDate, toDate]
  );

  const handleRefreshCloud = async () => {
    if (!isCloudMode || !saas.cloudSession) return;
    setLoadingCloud(true);
    setCloudErr(null);
    try {
      const items = await fetchCloudAuditLogs(apiConfig.baseUrl, saas.cloudSession.accessToken);
      mergeCloudAuditLogs(items);
    } catch (err) {
      setCloudErr(err instanceof Error ? err.message : "Erro ao buscar auditoria da nuvem.");
    } finally {
      setLoadingCloud(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <History className="h-6 w-6 text-brand-600" />
            Trilha de Auditoria
          </h1>
          <p className="text-sm text-slate-600">
            Registro imutável de ações críticas (obras, bases oficiais, RBAC, planos e sincronizações) para compliance TCU.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isCloudMode && can("audit:read") && (
            <button
              onClick={handleRefreshCloud}
              disabled={loadingCloud}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingCloud ? "animate-spin" : ""}`} />
              Atualizar da Nuvem
            </button>
          )}
          <button
            onClick={() =>
              downloadText(
                `auditoria-orcaobras-${new Date().toISOString().slice(0, 10)}.csv`,
                exportAuditCsv(filtered),
                "text/csv;charset=utf-8"
              )
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5" />
            Exportar CSV
          </button>
          <button
            onClick={() =>
              downloadText(
                `auditoria-orcaobras-${new Date().toISOString().slice(0, 10)}.json`,
                exportAuditJson(filtered),
                "application/json;charset=utf-8"
              )
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            Exportar JSON
          </button>
        </div>
      </div>

      {/* Filtros */}
      <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar usuário, ação ou detalhe..."
            className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-xs"
          />
        </div>
        <div className="flex items-center gap-2">
          <Filter className="h-4 w-4 shrink-0 text-slate-400" />
          <select
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-medium"
          >
            {uniqueActions.map((act) => (
              <option key={act} value={act}>
                {act === "ALL" ? "Todas as ações" : act}
              </option>
            ))}
          </select>
        </div>
        <input
          type="date"
          value={fromDate}
          onChange={(e) => setFromDate(e.target.value)}
          className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
          aria-label="Data inicial"
        />
        <input
          type="date"
          value={toDate}
          onChange={(e) => setToDate(e.target.value)}
          className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
          aria-label="Data final"
        />
      </div>

      {cloudErr && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
          {cloudErr}
        </div>
      )}

      {/* Tabela de eventos */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 uppercase text-slate-500">
              <th className="px-4 py-3">Data / Hora</th>
              <th className="px-4 py-3">Usuário</th>
              <th className="px-4 py-3">Ação</th>
              <th className="px-4 py-3">Recurso</th>
              <th className="px-4 py-3">Detalhes</th>
              <th className="px-4 py-3 text-right">Origem</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.map((entry) => (
              <tr key={entry.id} className="hover:bg-slate-50">
                <td className="px-4 py-2.5 whitespace-nowrap text-slate-600">
                  {new Date(entry.timestamp).toLocaleString("pt-BR")}
                </td>
                <td className="px-4 py-2.5">
                  <div className="font-medium text-slate-900">{entry.userEmail}</div>
                  <div className="text-[10px] text-slate-500">{entry.userRole}</div>
                </td>
                <td className="px-4 py-2.5">
                  <span className="rounded bg-brand-50 border border-brand-200 px-2 py-0.5 font-mono text-[11px] font-semibold text-brand-700">
                    {entry.action}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-slate-700">{entry.resourceType}</td>
                <td className="px-4 py-2.5 text-slate-700 max-w-md">{entry.details}</td>
                <td className="px-4 py-2.5 text-right">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      entry.origin === "CLOUD"
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {entry.origin}
                  </span>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                  Nenhum evento de auditoria encontrado para os filtros selecionados.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
