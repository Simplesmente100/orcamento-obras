import React, { useMemo, useState } from "react";
import {
  ArrowLeft,
  Camera,
  Check,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  Link2,
  Printer,
  Share2,
} from "lucide-react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useApp } from "../context/AppContext";
import {
  buildClientPortalSnapshot,
  buildStandalonePortalHtml,
  encodePortalSnapshot,
  type ClientPortalSnapshot,
} from "../lib/clientPortal";
import { formatBRL, formatNumber } from "../lib/decimal";

interface ClientPortalViewProps {
  /** When provided, renders the clean read-only shared Client Portal directly (via #portal=<token>) */
  standaloneSnapshot?: ClientPortalSnapshot | null;
  onExitStandalone?: () => void;
}

const PortalExecutiveContent: React.FC<{ snapshot: ClientPortalSnapshot }> = ({ snapshot }) => {
  const chartData = useMemo(
    () =>
      snapshot.curve.map((pt) => ({
        name: `Mês ${pt.m}`,
        Planejado: pt.p,
        Medido: pt.a,
      })),
    [snapshot.curve]
  );

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      {/* Executive Hero */}
      <div className="bg-gradient-to-br from-slate-900 via-slate-800 to-brand-900 px-6 py-6 text-white">
        <p className="text-[11px] font-semibold uppercase tracking-widest text-brand-300">
          {snapshot.companyName} • Portal Executivo do Cliente
        </p>
        <h2 className="mt-1 text-2xl font-bold tracking-tight">{snapshot.project.name}</h2>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-slate-300">
          <span>
            Cliente: <strong className="text-white">{snapshot.project.client}</strong>
          </span>
          {snapshot.project.cityUf && <span>Local: {snapshot.project.cityUf}</span>}
          {snapshot.project.areaM2 && <span>Área: {snapshot.project.areaM2} m²</span>}
          {snapshot.project.responsavelTecnico && (
            <span>
              RT: {snapshot.project.responsavelTecnico}{" "}
              {snapshot.project.creaCau ? `(${snapshot.project.creaCau})` : ""}
            </span>
          )}
          <span>Data-base: {snapshot.project.dataBase}</span>
          {!snapshot.hideInternalCosts && snapshot.project.bdiPadrao && (
            <span>BDI Padrão: {snapshot.project.bdiPadrao}%</span>
          )}
        </div>
      </div>

      <div className="space-y-6 p-6">
        {/* Progress KPIs */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-800/50">
            <p className="text-[11px] font-semibold uppercase text-slate-500 dark:text-slate-400">
              Valor Contratado
            </p>
            <p className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {formatBRL(snapshot.kpis.contracted)}
            </p>
          </div>
          <div className="rounded-xl border border-brand-200 bg-brand-50/50 p-4 dark:border-brand-800/50 dark:bg-brand-950/30">
            <p className="text-[11px] font-semibold uppercase text-brand-700 dark:text-brand-300">
              Avanço Físico
            </p>
            <p className="mt-1 font-mono text-lg font-bold tabular-nums text-brand-900 dark:text-brand-100">
              {formatNumber(snapshot.kpis.progressPct, 2)}%
            </p>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-brand-200 dark:bg-brand-900">
              <div
                className="h-full rounded-full bg-brand-600"
                style={{ width: `${Math.min(100, Math.max(0, snapshot.kpis.progressPct))}%` }}
              />
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-800/50">
            <p className="text-[11px] font-semibold uppercase text-slate-500 dark:text-slate-400">
              Valor Medido
            </p>
            <p className="mt-1 font-mono text-lg font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              {formatBRL(snapshot.kpis.measured)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-800/50">
            <p className="text-[11px] font-semibold uppercase text-slate-500 dark:text-slate-400">
              Saldo a Medir
            </p>
            <p className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {formatBRL(snapshot.kpis.remaining)}
            </p>
          </div>
        </div>

        {/* S-Curve */}
        <div>
          <h3 className="mb-3 text-sm font-bold text-slate-900 dark:text-slate-100">
            Cronograma Físico-Financeiro (Curva S)
          </h3>
          <div className="h-[250px] w-full rounded-xl border border-slate-200 p-3 dark:border-slate-800">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 8, right: 16, left: 8, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.25} />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: "#64748b" }} />
                <YAxis
                  tick={{ fontSize: 11, fill: "#64748b" }}
                  tickFormatter={(v) => `R$ ${(Number(v) / 1000).toFixed(0)}k`}
                />
                <Tooltip formatter={(val, name) => [formatBRL(Number(val)), String(name)]} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line type="monotone" dataKey="Planejado" stroke="#2563eb" strokeWidth={2.5} dot={{ r: 3 }} />
                <Line type="monotone" dataKey="Medido" stroke="#10b981" strokeWidth={2.5} dot={{ r: 4 }} connectNulls={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Stages Progress */}
        <div>
          <h3 className="mb-3 text-sm font-bold text-slate-900 dark:text-slate-100">
            Avanço por Etapa da Obra
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[540px] border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-[11px] font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-400">
                  <th className="px-3 py-2">Item</th>
                  <th className="px-3 py-2">Etapa</th>
                  <th className="px-3 py-2 text-right">Valor Contratado</th>
                  {!snapshot.hideInternalCosts && <th className="px-3 py-2 text-right">Custo Direto</th>}
                  <th className="px-3 py-2 text-right">Medido</th>
                  <th className="px-3 py-2">Avanço</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {snapshot.stages.map((st, idx) => (
                  <tr key={idx}>
                    <td className="px-3 py-2 font-mono text-slate-500">{st.c}</td>
                    <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">{st.n}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{formatBRL(st.t)}</td>
                    {!snapshot.hideInternalCosts && (
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-500">
                        {formatBRL(st.u ?? 0)}
                      </td>
                    )}
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                      {formatBRL(st.m)}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <div className="h-2 w-20 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                          <div
                            className="h-full rounded-full bg-brand-600"
                            style={{ width: `${Math.min(100, Math.max(0, st.p))}%` }}
                          />
                        </div>
                        <span className="font-mono text-[11px] tabular-nums">{formatNumber(st.p, 1)}%</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Bulletins */}
        <div>
          <h3 className="mb-3 text-sm font-bold text-slate-900 dark:text-slate-100">
            Resumo de Medições
          </h3>
          {snapshot.bulletins.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Nenhuma medição registrada até o momento.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[480px] border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-left text-[11px] font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-400">
                    <th className="px-3 py-2">Boletim</th>
                    <th className="px-3 py-2">Descrição</th>
                    <th className="px-3 py-2">Data</th>
                    <th className="px-3 py-2 text-right">Valor Medido</th>
                    <th className="px-3 py-2 text-right">% Obra</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {snapshot.bulletins.map((b) => (
                    <tr key={b.num}>
                      <td className="px-3 py-2 font-mono font-semibold">BM-{String(b.num).padStart(2, "0")}</td>
                      <td className="px-3 py-2">{b.title}</td>
                      <td className="px-3 py-2 font-mono text-slate-500">{b.date}</td>
                      <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">{formatBRL(b.val)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatNumber(b.pct, 2)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* RDO Timeline */}
        <div>
          <h3 className="mb-3 text-sm font-bold text-slate-900 dark:text-slate-100">
            Linha do Tempo — Diário de Obra (RDO)
          </h3>
          {snapshot.rdos.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Nenhum RDO publicado até o momento.
            </p>
          ) : (
            <div className="space-y-3">
              {snapshot.rdos.map((r) => (
                <div
                  key={r.num}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-slate-900 dark:text-slate-100">
                      RDO #{String(r.num).padStart(2, "0")} — {r.date}
                    </span>
                    <span className="text-slate-500 dark:text-slate-400">
                      Clima: {r.weather} • Efetivo: {r.workforceTotal} colaboradores
                    </span>
                  </div>
                  {r.activities.length > 0 && (
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-700 dark:text-slate-300">
                      {r.activities.map((a, idx) => (
                        <li key={idx}>{a}</li>
                      ))}
                    </ul>
                  )}
                  {r.notes && (
                    <p className="mt-2 text-xs italic text-slate-500 dark:text-slate-400">{r.notes}</p>
                  )}
                  {r.photos && r.photos.length > 0 && (
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {r.photos.map((ph, i) => (
                        <figure key={i} className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
                          <img src={ph.dataUrl} alt={ph.caption} className="h-24 w-full object-cover" />
                          <figcaption className="truncate bg-white px-2 py-1 text-[10px] text-slate-600 dark:bg-slate-900 dark:text-slate-400">
                            {ph.caption}
                          </figcaption>
                        </figure>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-6 py-3 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
        <span>
          Atualizado em {new Date(snapshot.generatedAt).toLocaleString("pt-BR")} • OrçaObras Pro
        </span>
        <span>
          {snapshot.hideInternalCosts
            ? "Modo Privacidade Ativo (custos unitários e BDI ocultos)"
            : "Visão completa de custos"}
        </span>
      </div>
    </div>
  );
};

export const ClientPortalView: React.FC<ClientPortalViewProps> = ({
  standaloneSnapshot,
  onExitStandalone,
}) => {
  const { activeBudget, company } = useApp();
  const [hideInternalCosts, setHideInternalCosts] = useState(true);
  const [includeRdoPhotos, setIncludeRdoPhotos] = useState(false);
  const [copied, setCopied] = useState(false);

  const liveSnapshot = useMemo(
    () =>
      standaloneSnapshot ??
      buildClientPortalSnapshot(activeBudget, company, {
        hideInternalCosts,
        includeRdoPhotos,
      }),
    [standaloneSnapshot, activeBudget, company, hideInternalCosts, includeRdoPhotos]
  );

  // Standalone full-page read-only mode (opened via #portal=<base64url>)
  if (standaloneSnapshot) {
    return (
      <div className="min-h-screen bg-slate-100 px-3 py-6 dark:bg-slate-950 sm:px-6">
        <div className="mx-auto max-w-5xl space-y-4">
          <div className="no-print flex flex-wrap items-center justify-between gap-2">
            {onExitStandalone && (
              <button
                type="button"
                onClick={onExitStandalone}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Voltar ao OrçaObras Pro
              </button>
            )}
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700"
            >
              <Printer className="h-3.5 w-3.5" />
              Imprimir / Salvar PDF
            </button>
          </div>
          <PortalExecutiveContent snapshot={standaloneSnapshot} />
        </div>
      </div>
    );
  }

  const portalUrl = useMemo(() => {
    const token = encodePortalSnapshot(liveSnapshot);
    const base =
      typeof window !== "undefined"
        ? `${window.location.origin}${window.location.pathname}`
        : "https://simplesmente100.github.io/orcamento-obras/";
    return `${base}#portal=${token}`;
  }, [liveSnapshot]);

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(portalUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  };

  const handleDownloadHtml = () => {
    const html = buildStandalonePortalHtml(liveSnapshot);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const slug = (activeBudget.name || "portal-cliente")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "");
    a.href = url;
    a.download = `portal-cliente-${slug}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Portal do Cliente Compartilhável
            </h1>
            <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
              100% Estático
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Compartilhe o acompanhamento executivo da obra via link direto ou relatório HTML standalone pronto para WhatsApp e e-mail.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopyLink}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-700"
          >
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? "Link Copiado!" : "Gerar e Copiar Link do Portal"}
          </button>
          <a
            href={portalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <ExternalLink className="h-4 w-4" />
            Abrir Link
          </a>
          <button
            type="button"
            onClick={handleDownloadHtml}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <Download className="h-4 w-4 text-emerald-600" />
            Exportar HTML Standalone
          </button>
        </div>
      </div>

      {/* Privacy & Link Controls */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-5">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={hideInternalCosts}
                onChange={(e) => setHideInternalCosts(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              />
              <EyeOff className="h-4 w-4 text-slate-500" />
              Ocultar custos unitários internos / margens BDI
            </label>

            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={includeRdoPhotos}
                onChange={(e) => setIncludeRdoPhotos(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              />
              <Camera className="h-4 w-4 text-slate-500" />
              Incluir fotos do RDO
            </label>
          </div>

          <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <Share2 className="h-3.5 w-3.5" />
            Tamanho do link: {(portalUrl.length / 1024).toFixed(1)} KB
          </div>
        </div>

        <div className="mt-3 flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/60">
          <Link2 className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            type="text"
            readOnly
            value={portalUrl}
            className="w-full bg-transparent font-mono text-[11px] text-slate-600 focus:outline-none dark:text-slate-300"
          />
        </div>
      </div>

      {/* Live Preview */}
      <PortalExecutiveContent snapshot={liveSnapshot} />
    </div>
  );
};
