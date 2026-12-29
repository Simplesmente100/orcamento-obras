import React, { useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Download,
  FileText,
  Info,
  Sparkles,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { formatBRL } from "../lib/decimal";
import {
  comparePriceBases,
  type MatchType,
} from "../lib/baseComparator";
import {
  exportBaseComparisonToExcel,
  exportBaseComparisonToPdf,
} from "../lib/exportBaseComparison";

export const BaseComparatorView: React.FC = () => {
  const { allBases, setActiveTab } = useApp();
  const baseKeyOf = (idx: number) => allBases[idx]?.datasetKey || (allBases[idx]?.source_key + "::" + idx);

  const [keyA, setKeyA] = useState<string>(() => (allBases[0] ? baseKeyOf(0) : ""));
  const [keyB, setKeyB] = useState<string>(() => (allBases[1] ? baseKeyOf(1) : allBases[0] ? baseKeyOf(0) : ""));
  const [tab, setTab] = useState<"composicoes" | "insumos" | "coeficientes">("composicoes");
  const [matchFilter, setMatchFilter] = useState<MatchType | "ALL">("ALL");
  const [onlyDiffs, setOnlyDiffs] = useState(false);
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"diffDesc" | "diffAsc" | "code">("diffDesc");

  const baseA = useMemo(() => allBases.find((b, i) => (b.datasetKey || b.source_key + "::" + i) === keyA) ?? allBases[0], [allBases, keyA]);
  const baseB = useMemo(() => allBases.find((b, i) => (b.datasetKey || b.source_key + "::" + i) === keyB) ?? allBases[1] ?? allBases[0], [allBases, keyB]);

  const report = useMemo(() => {
    if (!baseA || !baseB) return null;
    return comparePriceBases(baseA, baseB);
  }, [baseA, baseB]);

  const filteredRows = useMemo(() => {
    if (!report) return [];
    const source = tab === "composicoes" ? report.compositionRows : report.itemRows;
    const q = search.trim().toLowerCase();
    const out = source.filter((r) => {
      if (matchFilter !== "ALL" && r.matchType !== matchFilter) return false;
      if (onlyDiffs && (r.diffPercent === null || Math.abs(r.diffPercent) < 0.01)) return false;
      if (q) {
        const hay = ((r.codeA || "") + " " + (r.codeB || "") + " " + (r.descriptionA || "") + " " + (r.descriptionB || "")).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    out.sort((a, b) => {
      if (sortBy === "code") return (a.codeA || a.codeB || "").localeCompare(b.codeA || b.codeB || "");
      const va = a.diffPercent ?? -999999;
      const vb = b.diffPercent ?? -999999;
      return sortBy === "diffDesc" ? vb - va : va - vb;
    });
    return out.slice(0, 300);
  }, [report, tab, matchFilter, onlyDiffs, search, sortBy]);

  const filteredCoeffs = useMemo(() => {
    if (!report) return [];
    const q = search.trim().toLowerCase();
    return report.coefficientDiffs
      .filter((c) => (!onlyDiffs || c.status !== "IGUAL"))
      .filter((c) => !q || (c.compositionCodeA + " " + c.compositionCodeB + " " + c.itemCode + " " + c.itemDescription).toLowerCase().includes(q))
      .slice(0, 300);
  }, [report, onlyDiffs, search]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-white">
            <ArrowLeftRight className="h-6 w-6 text-blue-600" />
            Comparador de Bases de Custos
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Compare quaisquer duas bases importadas (ex.: SINAPI × SEINFRA, referências mensais, UFs ou regimes): insumos, composições e coeficientes.
          </p>
        </div>
        {report && (
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => exportBaseComparisonToExcel(report)} className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
              <Download className="h-3.5 w-3.5" /> Excel
            </button>
            <button type="button" onClick={() => exportBaseComparisonToPdf(report)} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700">
              <FileText className="h-3.5 w-3.5" /> PDF
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900 dark:border-blue-800 dark:bg-blue-950/30 dark:text-blue-200">
        <div className="flex items-center gap-2">
          <Info className="h-4 w-4 shrink-0 text-blue-600" />
          <span>
            O comparador usa as bases locais/importadas neste dispositivo (o recorte padrão contém amostra reduzida). Para comparar bases completas (<strong>SINAPI, SEINFRA-CE, SICRO, ORSE</strong> ou outro mês), importe o arquivo na aba Bases de Dados.
          </span>
        </div>
        <button type="button" onClick={() => setActiveTab("bases")} className="font-semibold underline">Importar Base</button>
      </div>

      <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 md:grid-cols-2 dark:border-slate-800 dark:bg-slate-900">
        <div>
          <label className="text-xs font-semibold text-slate-500">Base A (Referência)</label>
          <select value={keyA} onChange={(e) => setKeyA(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800">
            {allBases.map((b, i) => {
              const k = b.datasetKey || b.source_key + "::" + i;
              return <option key={k} value={k}>{b.label} ({b.compositions.length} CPUs, {b.items.length} ins.)</option>;
            })}
          </select>
        </div>
        <div>
          <label className="text-xs font-semibold text-slate-500">Base B (Comparada)</label>
          <select value={keyB} onChange={(e) => setKeyB(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800">
            {allBases.map((b, i) => {
              const k = b.datasetKey || b.source_key + "::" + i;
              return <option key={k} value={k}>{b.label} ({b.compositions.length} CPUs, {b.items.length} ins.)</option>;
            })}
          </select>
        </div>
      </div>

      {report && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Exatas / Sugeridas</div>
              <div className="text-lg font-bold">{report.stats.exactMatches} <span className="text-sm font-normal text-indigo-600">+ {report.stats.suggestedMatches} sug.</span></div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Somente A / Somente B</div>
              <div className="text-lg font-bold">{report.stats.onlyACount} / {report.stats.onlyBCount}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Variação Média</div>
              <div className="text-lg font-bold text-blue-600">
                {report.stats.meanDiffPercent !== null
                  ? report.stats.meanDiffPercent.toFixed(2).replace(".", ",") + "%"
                  : "-"}
              </div>
              <div className="text-[11px] text-slate-400">
                sobre {report.stats.exactMatches + report.stats.suggestedMatches} itens pareados
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Mediana (Mín / Máx)</div>
              <div className="text-sm font-bold">
                {report.stats.medianDiffPercent !== null
                  ? report.stats.medianDiffPercent.toFixed(1).replace(".", ",") + "%"
                  : "-"}
              </div>
              <div className="text-[11px] text-slate-400">
                {report.stats.minDiffPercent !== null ? String(report.stats.minDiffPercent).replace(".", ",") : "-"}% a{" "}
                {report.stats.maxDiffPercent !== null ? String(report.stats.maxDiffPercent).replace(".", ",") : "-"}%
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">CPUs c/ Dif. Coeficiente</div>
              <div className="text-lg font-bold text-amber-600">{report.stats.compositionsWithCoeffDiffs}</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setTab("composicoes")} className={"rounded-lg px-3 py-1.5 text-xs font-semibold " + (tab === "composicoes" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300")}>Composições ({report.compositionRows.length})</button>
              <button type="button" onClick={() => setTab("insumos")} className={"rounded-lg px-3 py-1.5 text-xs font-semibold " + (tab === "insumos" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300")}>Insumos ({report.itemRows.length})</button>
              <button type="button" onClick={() => setTab("coeficientes")} className={"rounded-lg px-3 py-1.5 text-xs font-semibold " + (tab === "coeficientes" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300")}>Coeficientes CPU ({report.coefficientDiffs.length})</button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {tab !== "coeficientes" && (
                <>
                  <select value={matchFilter} onChange={(e) => setMatchFilter(e.target.value as MatchType | "ALL")} className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800">
                    <option value="ALL">Todos matches</option>
                    <option value="EXATA">Código exato</option>
                    <option value="SUGERIDA">Correspondência sugerida</option>
                    <option value="SOMENTE_A">Somente A</option>
                    <option value="SOMENTE_B">Somente B</option>
                  </select>
                  <select value={sortBy} onChange={(e) => setSortBy(e.target.value as "diffDesc" | "diffAsc" | "code")} className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800">
                    <option value="diffDesc">Maior alta %</option>
                    <option value="diffAsc">Maior queda %</option>
                    <option value="code">Código</option>
                  </select>
                </>
              )}
              <label className="inline-flex items-center gap-1 text-xs"><input type="checkbox" checked={onlyDiffs} onChange={(e) => setOnlyDiffs(e.target.checked)} /> Só diferenças</label>
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar código/descrição..." className="rounded border border-slate-300 px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-800" />
            </div>
          </div>

          {tab !== "coeficientes" ? (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
                <thead className="bg-slate-50 uppercase text-slate-500 dark:bg-slate-800/60">
                  <tr>
                    <th className="px-3 py-2 text-left">Match</th>
                    <th className="px-3 py-2 text-left">Código A / B</th>
                    <th className="px-3 py-2 text-left">Descrição</th>
                    <th className="px-3 py-2 text-right">Preço A</th>
                    <th className="px-3 py-2 text-right">Preço B</th>
                    <th className="px-3 py-2 text-right">Diferença</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredRows.map((r, i) => (
                    <tr key={(r.codeA || "") + "-" + (r.codeB || "") + "-" + i}>
                      <td className="px-3 py-2">
                        {r.matchType === "SUGERIDA" ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                            <Sparkles className="h-3 w-3" /> Correspondência sugerida ({Math.round(r.similarityScore * 100)}%)
                          </span>
                        ) : (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold dark:bg-slate-800">{r.matchType}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono">{r.codeA ?? "-"} / {r.codeB ?? "-"}</td>
                      <td className="px-3 py-2 max-w-md truncate">{r.descriptionA || r.descriptionB} <span className="text-slate-400">({r.unitA || r.unitB})</span></td>
                      <td className="px-3 py-2 text-right font-mono">{r.priceA ? formatBRL(r.priceA) : "-"}</td>
                      <td className="px-3 py-2 text-right font-mono">{r.priceB ? formatBRL(r.priceB) : "-"}</td>
                      <td className={"px-3 py-2 text-right font-mono font-semibold " + ((r.diffPercent ?? 0) > 0 ? "text-red-600" : (r.diffPercent ?? 0) < 0 ? "text-emerald-600" : "")}>
                        {r.diffBrl ? formatBRL(r.diffBrl) : "-"} {r.diffPercent !== null ? "(" + (r.diffPercent > 0 ? "+" : "") + r.diffPercent.toFixed(1) + "%)" : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
                <thead className="bg-slate-50 uppercase text-slate-500 dark:bg-slate-800/60">
                  <tr>
                    <th className="px-3 py-2 text-left">Status</th>
                    <th className="px-3 py-2 text-left">CPU (A / B)</th>
                    <th className="px-3 py-2 text-left">Insumo</th>
                    <th className="px-3 py-2 text-right">Coef. A</th>
                    <th className="px-3 py-2 text-right">Coef. B</th>
                    <th className="px-3 py-2 text-right">Dif. %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredCoeffs.map((c, i) => (
                    <tr key={c.compositionCodeA + "-" + c.itemCode + "-" + i}>
                      <td className="px-3 py-2"><span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold dark:bg-slate-800">{c.status}</span></td>
                      <td className="px-3 py-2 font-mono">{c.compositionCodeA} / {c.compositionCodeB}</td>
                      <td className="px-3 py-2"><span className="font-mono text-blue-600">{c.itemCode}</span> — {c.itemDescription.slice(0, 48)} ({c.unit})</td>
                      <td className="px-3 py-2 text-right font-mono">{c.coeffA ?? "-"}</td>
                      <td className="px-3 py-2 text-right font-mono">{c.coeffB ?? "-"}</td>
                      <td className="px-3 py-2 text-right font-mono">{c.diffPercent !== null ? c.diffPercent.toFixed(1) + "%" : "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
};