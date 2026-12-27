import React, { useMemo } from "react";
import { Download, Printer } from "lucide-react";
import { useApp } from "../context/AppContext";
import { calculateBudget } from "../lib/budgetCalc";
import { calculateTcuBdi } from "../lib/bdi";
import { exportBudgetToExcel } from "../lib/exportExcel";
import { formatBRL, formatNumber } from "../lib/decimal";
import { PriceDisplay } from "./PriceDisplay";

export const RelatoriosView: React.FC = () => {
  const { activeBudget, bases, company } = useApp();
  const summary = useMemo(() => calculateBudget(activeBudget), [activeBudget]);
  const bdiStd = calculateTcuBdi(activeBudget.bdiParams);

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Relatórios Comerciais & Exportação
          </h1>
          <p className="text-sm text-slate-500">
            Exporte pasta de trabalho completa em Excel (8 abas) ou imprima / salve em PDF com cabeçalho da empresa.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => exportBudgetToExcel(activeBudget, bases, company)}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700"
          >
            <Download className="h-4 w-4" />
            Exportar Excel Completo (.xlsx)
          </button>
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-slate-800"
          >
            <Printer className="h-4 w-4" />
            Imprimir / Salvar PDF
          </button>
        </div>
      </div>

      {/* Print-ready Report Document */}
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm lg:p-10 space-y-6">
        {/* Company Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b-2 border-slate-900 pb-4">
          <div className="flex items-center gap-4">
            {company.logoDataUrl && (
              <img
                src={company.logoDataUrl}
                alt="Logo da empresa"
                className="h-14 w-auto max-w-[140px] object-contain"
              />
            )}
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">{company.razaoSocial}</h2>
              <p className="text-xs text-slate-600">
                CNPJ: {company.cnpj} • {company.endereco} — {company.cidadeUf}
              </p>
              <p className="text-xs text-slate-600">
                {company.telefone} • {company.email}
              </p>
            </div>
          </div>
          <div className="text-right">
            <div className="text-xs font-bold uppercase tracking-wider text-brand-700">
              Orçamento Sintético de Obra
            </div>
            <div className="text-xs text-slate-500">
              Emissão: {new Date().toLocaleDateString("pt-BR")}
            </div>
          </div>
        </div>

        {/* Obra Info */}
        <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-4 text-xs sm:grid-cols-4">
          <div className="col-span-2">
            <span className="text-slate-500">Obra:</span>
            <div className="font-bold text-slate-900">{activeBudget.name}</div>
          </div>
          <div>
            <span className="text-slate-500">Cliente:</span>
            <div className="font-semibold text-slate-800">{activeBudget.client}</div>
          </div>
          <div>
            <span className="text-slate-500">Local / Área:</span>
            <div className="font-semibold text-slate-800">
              {activeBudget.city}/{activeBudget.uf} • {formatNumber(activeBudget.areaM2, 2)} m²
            </div>
          </div>
          <div>
            <span className="text-slate-500">Base / Referência:</span>
            <div className="font-semibold text-slate-800">
              {activeBudget.defaultSourceKey.toUpperCase()} ({activeBudget.defaultReferenceKey})
            </div>
          </div>
          <div>
            <span className="text-slate-500">Regime:</span>
            <div className="font-semibold text-slate-800">
              {activeBudget.defaultRegime === "DESONERADA" ? "Desonerada" : "Sem Desoneração"}
            </div>
          </div>
          <div>
            <span className="text-slate-500">BDI Padrão / Dif.:</span>
            <div className="font-semibold text-slate-800">
              {activeBudget.bdiPadrao}% / {activeBudget.bdiDiferenciado}%
            </div>
          </div>
          <div>
            <span className="text-slate-500">Resp. Técnico:</span>
            <div className="font-semibold text-slate-800">
              {activeBudget.responsavelTecnico} ({activeBudget.creaCau})
            </div>
          </div>
        </div>

        {/* Synthetic Table */}
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-y-2 border-slate-800 bg-slate-100 font-bold text-slate-800">
              <th className="py-2 px-2">Item</th>
              <th className="py-2 px-2">Fonte / Cód</th>
              <th className="py-2 px-2">Descrição</th>
              <th className="py-2 px-1 text-center">Und</th>
              <th className="py-2 px-2 text-right">Qtd</th>
              <th className="py-2 px-2 text-right">Unit. s/ BDI</th>
              <th className="py-2 px-2 text-right">Unit. c/ BDI</th>
              <th className="py-2 px-2 text-right">Total c/ BDI</th>
              <th className="py-2 px-2 text-right">%</th>
            </tr>
          </thead>
          <tbody>
            {summary.flatStages.map((st) => (
              <React.Fragment key={st.stage.id}>
                <tr className="bg-slate-200/80 font-bold text-slate-900">
                  <td className="py-1.5 px-2 font-mono">{st.codePath}</td>
                  <td colSpan={6} className="py-1.5 px-2 uppercase">{st.stage.name}</td>
                  <td className="py-1.5 px-2 text-right tabular-nums">
                    {formatBRL(st.subtotalWithBdi)}
                  </td>
                  <td className="py-1.5 px-2 text-right tabular-nums">
                    {formatNumber(st.weightPercent, 2)}%
                  </td>
                </tr>
                {st.items.map((ci) => (
                  <tr key={ci.item.id} className="border-b border-slate-100">
                    <td className="py-1.5 px-2 font-mono text-slate-500">{ci.itemCodePath}</td>
                    <td className="py-1.5 px-2 font-mono text-[11px]">
                      {ci.item.source_key.toUpperCase()} {ci.item.code}
                    </td>
                    <td className="py-1.5 px-2 text-slate-800">{ci.item.description}</td>
                    <td className="py-1.5 px-1 text-center">{ci.item.unit}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">
                      {formatNumber(ci.item.quantity, 2)}
                    </td>
                    <td className="py-1.5 px-2 text-right">
                      <PriceDisplay
                        price={ci.effectiveUnitPrice?.toFixed(2) ?? null}
                        priceStatus={ci.effectivePriceStatus}
                        compact
                      />
                    </td>
                    <td className="py-1.5 px-2 text-right tabular-nums">
                      {ci.unitPriceWithBdi ? formatBRL(ci.unitPriceWithBdi) : "—"}
                    </td>
                    <td className="py-1.5 px-2 text-right font-semibold tabular-nums">
                      {formatBRL(ci.totalWithBdi)}
                    </td>
                    <td className="py-1.5 px-2 text-right tabular-nums text-slate-500">
                      {formatNumber(ci.weightPercent, 2)}%
                    </td>
                  </tr>
                ))}
              </React.Fragment>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-800 bg-slate-50 font-bold">
              <td colSpan={7} className="py-2 px-2 text-right">Total Sem BDI:</td>
              <td className="py-2 px-2 text-right tabular-nums">{formatBRL(summary.totalWithoutBdi)}</td>
              <td />
            </tr>
            <tr className="bg-slate-50 font-bold">
              <td colSpan={7} className="py-1.5 px-2 text-right">
                Total BDI (TCU 2622/2013 — Padrão {activeBudget.bdiPadrao}% / Calculado {bdiStd.bdiPercent.toFixed(2)}%):
              </td>
              <td className="py-1.5 px-2 text-right tabular-nums">{formatBRL(summary.totalBdi)}</td>
              <td />
            </tr>
            <tr className="border-y-2 border-slate-900 bg-slate-100 text-sm font-extrabold">
              <td colSpan={7} className="py-2.5 px-2 text-right">VALOR GLOBAL DO ORÇAMENTO:</td>
              <td className="py-2.5 px-2 text-right tabular-nums text-brand-900">
                {formatBRL(summary.totalWithBdi)}
              </td>
              <td className="py-2.5 px-2 text-right">100%</td>
            </tr>
          </tfoot>
        </table>

        {/* Signature Blocks */}
        <div className="print-avoid-break grid grid-cols-1 gap-8 pt-10 sm:grid-cols-2">
          <div className="text-center">
            <div className="mx-auto w-64 border-t border-slate-800 pt-2 text-xs">
              <div className="font-bold text-slate-900">{activeBudget.responsavelTecnico}</div>
              <div className="text-slate-600">{activeBudget.creaCau} • Responsável Técnico</div>
            </div>
          </div>
          <div className="text-center">
            <div className="mx-auto w-64 border-t border-slate-800 pt-2 text-xs">
              <div className="font-bold text-slate-900">{activeBudget.client || "Contratante"}</div>
              <div className="text-slate-600">Aprovação / Contratante</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
