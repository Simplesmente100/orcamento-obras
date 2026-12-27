import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  Clock,
  FileDown,
  FileSpreadsheet,
  Plus,
  Trash2,
  Wallet,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useApp } from "../context/AppContext";
import type { ExpenseStatus, FinancialExpense } from "../types";
import { calculateFinancialControl } from "../lib/financialControl";
import { exportFinancialToExcel, exportFinancialToPdf } from "../lib/exportFinancial";
import { formatBRL, formatNumber } from "../lib/decimal";

export const FinanceiroView: React.FC = () => {
  const { activeBudget, updateActiveBudget, company } = useApp();

  const [form, setForm] = useState({
    invoiceNumber: "",
    description: "",
    stageId: activeBudget?.stages[0]?.id ?? "",
    supplierName: "",
    purchaseOrderId: "",
    costCenter: "Materiais",
    dueDate: new Date().toISOString().slice(0, 10),
    amount: "",
    status: "PREVISTO" as ExpenseStatus,
  });

  const fin = useMemo(() => {
    if (!activeBudget) return null;
    return calculateFinancialControl(activeBudget);
  }, [activeBudget]);

  if (!activeBudget || !fin) {
    return <div className="p-8 text-slate-500">Selecione um orçamento primeiro.</div>;
  }

  const stageMap = new Map(activeBudget.stages.map((s) => [s.id, s.name]));
  const expenses = [...(activeBudget.expenses ?? [])].sort((a, b) => b.dueDate.localeCompare(a.dueDate));

  const stageChartData = fin.stageRows.map((r) => ({
    name: r.stageCode ? `${r.stageCode} ${r.stageName.slice(0, 16)}` : r.stageName.slice(0, 18),
    Orçado: r.budgeted.toNumber(),
    Medido: r.measured.toNumber(),
    Comprometido: r.committed.toNumber(),
    Pago: r.paid.toNumber(),
  }));

  const cashflowChartData = fin.monthlyCashflow.map((m) => ({
    name: m.label,
    Previsto: m.plannedBudget.toNumber(),
    Medido: m.measuredInflow.toNumber(),
    Pago: m.paidOutflow.toNumber(),
    SaldoAcum: m.cumulativeBalance.toNumber(),
  }));

  const handleAddExpense = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.description.trim() || !form.amount.trim()) return;
    const newExp: FinancialExpense = {
      id: `exp-${Date.now()}`,
      invoiceNumber: form.invoiceNumber.trim() || `DOC-${expenses.length + 1}`,
      description: form.description.trim(),
      stageId: form.stageId || activeBudget.stages[0]?.id || "st-1",
      supplierId: null,
      supplierName: form.supplierName.trim() || "Fornecedor Diverso",
      purchaseOrderId: form.purchaseOrderId || null,
      costCenter: form.costCenter.trim() || "Geral",
      dueDate: form.dueDate,
      paidDate: form.status === "PAGO" ? form.dueDate : null,
      amount: form.amount.replace(",", "."),
      status: form.status,
    };
    updateActiveBudget((b) => ({ ...b, expenses: [...(b.expenses ?? []), newExp] }));
    setForm((prev) => ({ ...prev, invoiceNumber: "", description: "", amount: "" }));
  };

  const toggleExpenseStatus = (expId: string) => {
    const today = new Date().toISOString().slice(0, 10);
    updateActiveBudget((b) => ({
      ...b,
      expenses: (b.expenses ?? []).map((x) => {
        if (x.id !== expId) return x;
        const nextStatus: ExpenseStatus = x.status === "PAGO" ? "PREVISTO" : "PAGO";
        return { ...x, status: nextStatus, paidDate: nextStatus === "PAGO" ? today : null };
      }),
    }));
  };

  const deleteExpense = (expId: string) => {
    updateActiveBudget((b) => ({
      ...b,
      expenses: (b.expenses ?? []).filter((x) => x.id !== expId),
    }));
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Wallet className="w-5 h-5 text-blue-600" />
            Controle Financeiro da Obra
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Painel Orçado × Medido × Comprometido (OCs) × Pago, desvios por etapa da EAP, Fluxo de Caixa mensal e lançamento de NFs.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => exportFinancialToExcel(activeBudget)}
            className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 flex items-center gap-1.5"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
            Exportar Excel (.xlsx)
          </button>
          <button
            onClick={() => exportFinancialToPdf(activeBudget, company)}
            className="px-3 py-1.5 text-xs font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 flex items-center gap-1.5"
          >
            <FileDown className="w-3.5 h-3.5" />
            Exportar PDF
          </button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] text-slate-500">Orçado (c/ BDI)</div>
          <div className="text-sm font-bold text-slate-900 mt-1">{formatBRL(fin.totalBudgeted)}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] text-slate-500">Medido (c/ INCC)</div>
          <div className="text-sm font-bold text-blue-600 mt-1">{formatBRL(fin.totalMeasured)}</div>
          {fin.totalInccAdjustment.gt(0) && (
            <div className="text-[10px] text-emerald-600">+{formatBRL(fin.totalInccAdjustment)} INCC</div>
          )}
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] text-slate-500">Comprometido (OCs)</div>
          <div className="text-sm font-bold text-amber-600 mt-1">{formatBRL(fin.totalCommitted)}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] text-slate-500">Realizado / Pago</div>
          <div className="text-sm font-bold text-emerald-700 mt-1">{formatBRL(fin.totalPaid)}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] text-slate-500">A Pagar (Previsto)</div>
          <div className="text-sm font-bold text-slate-700 mt-1">{formatBRL(fin.totalPlannedExpense)}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] text-slate-500">Saldo (Orçado − Pago)</div>
          <div className={`text-sm font-bold mt-1 ${fin.totalVarianceValue.gte(0) ? "text-emerald-600" : "text-red-600"}`}>
            {formatBRL(fin.totalVarianceValue)}
          </div>
          <div className="text-[10px] text-slate-400">{formatNumber(fin.totalVariancePercent)}% disponível</div>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-3">
            Orçado × Medido × Comprometido × Pago por Etapa
          </h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stageChartData} margin={{ top: 5, right: 10, left: 0, bottom: 20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="name" tick={{ fontSize: 10 }} angle={-15} textAnchor="end" interval={0} />
                <YAxis tick={{ fontSize: 10 }} tickFormatter={(v) => `R$${Math.round(v / 1000)}k`} />
                <Tooltip formatter={(val: number) => formatBRL(val)} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="Orçado" fill="#94a3b8" radius={[3, 3, 0, 0]} />
                <Bar dataKey="Medido" fill="#2563eb" radius={[3, 3, 0, 0]} />
                <Bar dataKey="Comprometido" fill="#f59e0b" radius={[3, 3, 0, 0]} />
                <Bar dataKey="Pago" fill="#10b981" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-3">
            Fluxo de Caixa Mensal (Previsto × Medido × Pago × Saldo Acum.)
          </h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={cashflowChartData} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                <YAxis tick={{ fontSize: 10 }} tickFormatter={(v) => `R$${Math.round(v / 1000)}k`} />
                <Tooltip formatter={(val: number) => formatBRL(val)} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="Previsto" fill="#cbd5e1" radius={[3, 3, 0, 0]} />
                <Bar dataKey="Medido" fill="#3b82f6" radius={[3, 3, 0, 0]} />
                <Bar dataKey="Pago" fill="#ef4444" radius={[3, 3, 0, 0]} />
                <Line type="monotone" dataKey="SaldoAcum" name="Saldo Acum." stroke="#0f172a" strokeWidth={2} dot={{ r: 3 }} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Comparative Table by Stage */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-200 font-bold text-xs text-slate-800 uppercase tracking-wider">
          Quadro Comparativo por Etapa da EAP
        </div>
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <th className="text-left py-2 px-3">Item</th>
              <th className="text-left py-2 px-2">Etapa</th>
              <th className="text-right py-2 px-2">Orçado</th>
              <th className="text-right py-2 px-2">Medido</th>
              <th className="text-right py-2 px-2">Comprometido</th>
              <th className="text-right py-2 px-2">Pago</th>
              <th className="text-right py-2 px-2">Previsto</th>
              <th className="text-right py-2 px-2">Saldo (Orç-Pago)</th>
              <th className="text-right py-2 px-3">Saldo %</th>
            </tr>
          </thead>
          <tbody>
            {fin.stageRows.map((r) => (
              <tr key={r.stageId} className="border-b border-slate-100 hover:bg-slate-50">
                <td className="py-2 px-3 font-mono text-slate-500">{r.stageCode}</td>
                <td className="py-2 px-2 font-medium text-slate-800">{r.stageName}</td>
                <td className="py-2 px-2 text-right font-mono">{formatBRL(r.budgeted)}</td>
                <td className="py-2 px-2 text-right font-mono text-blue-700">{formatBRL(r.measured)}</td>
                <td className="py-2 px-2 text-right font-mono text-amber-700">{formatBRL(r.committed)}</td>
                <td className="py-2 px-2 text-right font-mono text-emerald-700 font-semibold">{formatBRL(r.paid)}</td>
                <td className="py-2 px-2 text-right font-mono text-slate-500">{formatBRL(r.plannedExpense)}</td>
                <td className={`py-2 px-2 text-right font-mono font-semibold ${r.varianceValue.gte(0) ? "text-emerald-600" : "text-red-600"}`}>
                  {formatBRL(r.varianceValue)}
                </td>
                <td className="py-2 px-3 text-right font-mono text-slate-500">{formatNumber(r.variancePercent)}%</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-slate-50 font-bold text-slate-900 border-t border-slate-200">
              <td colSpan={2} className="py-2.5 px-3">TOTAL GERAL</td>
              <td className="py-2.5 px-2 text-right font-mono">{formatBRL(fin.totalBudgeted)}</td>
              <td className="py-2.5 px-2 text-right font-mono text-blue-700">{formatBRL(fin.totalMeasured)}</td>
              <td className="py-2.5 px-2 text-right font-mono text-amber-700">{formatBRL(fin.totalCommitted)}</td>
              <td className="py-2.5 px-2 text-right font-mono text-emerald-700">{formatBRL(fin.totalPaid)}</td>
              <td className="py-2.5 px-2 text-right font-mono">{formatBRL(fin.totalPlannedExpense)}</td>
              <td className={`py-2.5 px-2 text-right font-mono ${fin.totalVarianceValue.gte(0) ? "text-emerald-700" : "text-red-700"}`}>
                {formatBRL(fin.totalVarianceValue)}
              </td>
              <td className="py-2.5 px-3 text-right font-mono">{formatNumber(fin.totalVariancePercent)}%</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Add Expense + Ledger */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <form onSubmit={handleAddExpense} className="lg:col-span-4 bg-white rounded-xl border border-slate-200 p-4 space-y-2.5 h-fit">
          <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
            <Plus className="w-4 h-4 text-blue-600" />
            Lançar Despesa / Nota Fiscal
          </h3>
          <div className="grid grid-cols-2 gap-2">
            <input
              value={form.invoiceNumber}
              onChange={(e) => setForm({ ...form, invoiceNumber: e.target.value })}
              placeholder="Nº NF / Doc"
              className="text-xs border border-slate-200 rounded-lg px-2.5 py-2"
            />
            <input
              type="date"
              value={form.dueDate}
              onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
              className="text-xs border border-slate-200 rounded-lg px-2.5 py-2"
            />
          </div>
          <input
            required
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Descrição da despesa *"
            className="w-full text-xs border border-slate-200 rounded-lg px-2.5 py-2"
          />
          <select
            value={form.stageId}
            onChange={(e) => setForm({ ...form, stageId: e.target.value })}
            className="w-full text-xs border border-slate-200 rounded-lg px-2.5 py-2 bg-white"
          >
            {activeBudget.stages.map((st) => (
              <option key={st.id} value={st.id}>
                Etapa: {st.name}
              </option>
            ))}
          </select>
          <div className="grid grid-cols-2 gap-2">
            <input
              value={form.supplierName}
              onChange={(e) => setForm({ ...form, supplierName: e.target.value })}
              placeholder="Fornecedor"
              className="text-xs border border-slate-200 rounded-lg px-2.5 py-2"
            />
            <input
              value={form.costCenter}
              onChange={(e) => setForm({ ...form, costCenter: e.target.value })}
              placeholder="Centro de Custo"
              className="text-xs border border-slate-200 rounded-lg px-2.5 py-2"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input
              required
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
              placeholder="Valor (R$) *"
              className="text-xs border border-slate-200 rounded-lg px-2.5 py-2 font-mono"
            />
            <select
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value as ExpenseStatus })}
              className="text-xs border border-slate-200 rounded-lg px-2.5 py-2 bg-white"
            >
              <option value="PREVISTO">PREVISTO</option>
              <option value="PAGO">PAGO</option>
            </select>
          </div>
          <button
            type="submit"
            className="w-full py-2 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700"
          >
            Adicionar Lançamento
          </button>
        </form>

        <div className="lg:col-span-8 bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 font-bold text-xs text-slate-800 uppercase tracking-wider">
            Lançamentos de Despesas & Notas Fiscais ({expenses.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="text-left py-2 px-3">NF / Doc</th>
                  <th className="text-left py-2 px-2">Descrição / Fornecedor</th>
                  <th className="text-left py-2 px-2">Etapa</th>
                  <th className="text-center py-2 px-2">Venc.</th>
                  <th className="text-right py-2 px-2">Valor</th>
                  <th className="text-center py-2 px-2">Status</th>
                  <th className="py-2 px-2 w-8" />
                </tr>
              </thead>
              <tbody>
                {expenses.map((exp) => (
                  <tr key={exp.id} className="border-b border-slate-100 hover:bg-slate-50">
                    <td className="py-2 px-3 font-mono text-slate-600">{exp.invoiceNumber}</td>
                    <td className="py-2 px-2">
                      <div className="font-medium text-slate-800">{exp.description}</div>
                      <div className="text-[10px] text-slate-400">
                        {exp.supplierName} • {exp.costCenter}
                      </div>
                    </td>
                    <td className="py-2 px-2 text-slate-600">{stageMap.get(exp.stageId) ?? "—"}</td>
                    <td className="py-2 px-2 text-center font-mono text-slate-500">
                      {exp.dueDate.split("-").reverse().join("/")}
                    </td>
                    <td className="py-2 px-2 text-right font-mono font-semibold text-slate-900">
                      {formatBRL(exp.amount)}
                    </td>
                    <td className="py-2 px-2 text-center">
                      <button
                        onClick={() => toggleExpenseStatus(exp.id)}
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold inline-flex items-center gap-1 ${
                          exp.status === "PAGO"
                            ? "bg-emerald-100 text-emerald-700"
                            : "bg-amber-100 text-amber-700"
                        }`}
                        title="Clique para alternar PAGO / PREVISTO"
                      >
                        {exp.status === "PAGO" ? <CheckCircle2 className="w-3 h-3" /> : <Clock className="w-3 h-3" />}
                        {exp.status}
                      </button>
                    </td>
                    <td className="py-2 px-2 text-center">
                      <button onClick={() => deleteExpense(exp.id)} className="text-slate-400 hover:text-red-600">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
