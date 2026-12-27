import React, { useMemo, useState } from "react";
import {
  Award,
  Building2,
  CheckCircle2,
  PackageCheck,
  Plus,
  ShoppingCart,
  TableProperties,
  Trash2,
  Wallet,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import type {
  PurchaseOrder,
  PurchaseOrderStatus,
  PurchaseRequisition,
  Supplier,
} from "../types";
import {
  calculatePurchaseOrderTotals,
  computeAbcPurchaseBalance,
  evaluateQuotationMap,
} from "../lib/procurement";
import { formatBRL, formatNumber } from "../lib/decimal";

type SubTab = "abc" | "cotacao" | "ocs" | "fornecedores";

export const ComprasView: React.FC = () => {
  const { activeBudget, allBases, updateActiveBudget } = useApp();
  const [subTab, setSubTab] = useState<SubTab>("cotacao");
  const [selectedAbcCodes, setSelectedAbcCodes] = useState<Record<string, boolean>>({});
  const [selectedReqId, setSelectedReqId] = useState<string | null>(
    () => activeBudget?.requisitions?.[0]?.id ?? null
  );
  const [toast, setToast] = useState<string | null>(null);
  const [newSup, setNewSup] = useState({ name: "", cnpj: "", contact: "", phone: "", email: "", category: "Material Básico" });

  const suppliers = activeBudget?.suppliers ?? [];
  const requisitions = activeBudget?.requisitions ?? [];
  const purchaseOrders = activeBudget?.purchaseOrders ?? [];

  const abcBalance = useMemo(() => {
    if (!activeBudget) return [];
    return computeAbcPurchaseBalance(activeBudget, allBases);
  }, [activeBudget, allBases]);

  const activeReq = requisitions.find((r) => r.id === selectedReqId) ?? requisitions[0] ?? null;

  const quotationMap = useMemo(() => {
    if (!activeReq) return null;
    return evaluateQuotationMap(activeReq, suppliers);
  }, [activeReq, suppliers]);

  if (!activeBudget) {
    return <div className="p-8 text-slate-500">Selecione um orçamento primeiro.</div>;
  }

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const handleCreateRequisitionFromAbc = () => {
    const picked = abcBalance.filter((r) => selectedAbcCodes[r.code] && r.remainingQuantity.gt(0));
    if (picked.length === 0) return;
    const nextNum = requisitions.length + 1;
    const newReq: PurchaseRequisition = {
      id: `req-${Date.now()}`,
      code: `RC-2026-${String(nextNum).padStart(3, "0")}`,
      title: `Requisição Curva ABC (${picked.length} insumos)`,
      createdAt: new Date().toISOString().slice(0, 10),
      neededBy: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
      status: "COTACAO",
      items: picked.map((p, idx) => ({
        id: `rqi-${Date.now()}-${idx}`,
        code: p.code,
        description: p.description,
        unit: p.unit,
        category: p.category,
        budgetedQuantity: p.budgetedQuantity.toFixed(2),
        requestedQuantity: p.remainingQuantity.toFixed(2),
        budgetedUnitPrice: p.budgetedUnitPrice.toFixed(2),
      })),
      quotes: {},
    };
    updateActiveBudget((b) => ({ ...b, requisitions: [...(b.requisitions ?? []), newReq] }));
    setSelectedAbcCodes({});
    setSelectedReqId(newReq.id);
    setSubTab("cotacao");
    showToast(`Requisição ${newReq.code} criada com ${picked.length} insumos da Curva ABC!`);
  };

  const handleUpdateQuotePrice = (reqId: string, itemId: string, supplierId: string, unitPrice: string) => {
    updateActiveBudget((b) => ({
      ...b,
      requisitions: (b.requisitions ?? []).map((r) => {
        if (r.id !== reqId) return r;
        const curr = r.quotes[itemId] ?? [];
        const exists = curr.some((q) => q.supplierId === supplierId);
        const nextList = exists
          ? curr.map((q) => (q.supplierId === supplierId ? { ...q, unitPrice } : q))
          : [...curr, { supplierId, unitPrice }];
        return { ...r, quotes: { ...r.quotes, [itemId]: nextList } };
      }),
    }));
  };

  const handleEmitPoBestByItem = () => {
    if (!activeReq || !quotationMap) return;
    // Group winning items by bestSupplierId
    const bySup = new Map<string, typeof quotationMap.items>();
    for (const it of quotationMap.items) {
      if (!it.bestSupplierId || !it.bestUnitPrice) continue;
      const list = bySup.get(it.bestSupplierId) ?? [];
      list.push(it);
      bySup.set(it.bestSupplierId, list);
    }
    if (bySup.size === 0) return;

    const newPos: PurchaseOrder[] = [];
    let counter = purchaseOrders.length + 1;
    const defaultStageId = activeBudget.stages[0]?.id ?? null;

    for (const [supId, items] of bySup.entries()) {
      const supName = suppliers.find((s) => s.id === supId)?.name ?? supId;
      newPos.push({
        id: `po-${Date.now()}-${counter}`,
        number: `OC-2026-${String(counter).padStart(3, "0")}`,
        requisitionId: activeReq.id,
        supplierId: supId,
        supplierName: supName,
        stageId: defaultStageId,
        issueDate: new Date().toISOString().slice(0, 10),
        expectedDelivery: activeReq.neededBy,
        status: "APROVADA",
        notes: `Emitida automaticamente pelo Mapa de Cotação ${activeReq.code} (Menor Preço por Item).`,
        items: items.map((it, idx) => ({
          id: `poi-${Date.now()}-${counter}-${idx}`,
          code: it.code,
          description: it.description,
          unit: it.unit,
          quantity: it.requestedQuantity.toFixed(2),
          unitPrice: it.bestUnitPrice!.toFixed(2),
          budgetedUnitPrice: it.budgetedUnitPrice.toFixed(2),
          stageId: defaultStageId,
        })),
      });
      counter++;
    }

    updateActiveBudget((b) => ({
      ...b,
      purchaseOrders: [...(b.purchaseOrders ?? []), ...newPos],
      requisitions: (b.requisitions ?? []).map((r) =>
        r.id === activeReq.id ? { ...r, status: "APROVADA" } : r
      ),
    }));
    setSubTab("ocs");
    showToast(`${newPos.length} Ordem(ns) de Compra emitida(s) com o menor preço por item!`);
  };

  const handleEmitPoGlobalSupplier = (supplierId: string) => {
    if (!activeReq || !quotationMap) return;
    const supName = suppliers.find((s) => s.id === supplierId)?.name ?? supplierId;
    const items = quotationMap.items.filter((it) => it.quotesBySupplier[supplierId]);
    if (items.length === 0) return;

    const num = purchaseOrders.length + 1;
    const defaultStageId = activeBudget.stages[0]?.id ?? null;
    const po: PurchaseOrder = {
      id: `po-${Date.now()}`,
      number: `OC-2026-${String(num).padStart(3, "0")}`,
      requisitionId: activeReq.id,
      supplierId,
      supplierName: supName,
      stageId: defaultStageId,
      issueDate: new Date().toISOString().slice(0, 10),
      expectedDelivery: activeReq.neededBy,
      status: "APROVADA",
      notes: `Emitida pelo Mapa de Cotação ${activeReq.code} (Fechamento Global).`,
      items: items.map((it, idx) => ({
        id: `poi-${Date.now()}-${idx}`,
        code: it.code,
        description: it.description,
        unit: it.unit,
        quantity: it.requestedQuantity.toFixed(2),
        unitPrice: it.quotesBySupplier[supplierId].unitPrice.toFixed(2),
        budgetedUnitPrice: it.budgetedUnitPrice.toFixed(2),
        stageId: defaultStageId,
      })),
    };

    updateActiveBudget((b) => ({
      ...b,
      purchaseOrders: [...(b.purchaseOrders ?? []), po],
      requisitions: (b.requisitions ?? []).map((r) =>
        r.id === activeReq.id ? { ...r, status: "APROVADA" } : r
      ),
    }));
    setSubTab("ocs");
    showToast(`Ordem de Compra ${po.number} emitida para ${supName}!`);
  };

  const handlePoStatus = (poId: string, status: PurchaseOrderStatus) => {
    updateActiveBudget((b) => ({
      ...b,
      purchaseOrders: (b.purchaseOrders ?? []).map((p) => (p.id === poId ? { ...p, status } : p)),
    }));
  };

  const handleLaunchPoToFinance = (po: PurchaseOrder) => {
    const totals = calculatePurchaseOrderTotals(po);
    updateActiveBudget((b) => ({
      ...b,
      expenses: [
        ...(b.expenses ?? []),
        {
          id: `exp-${Date.now()}`,
          invoiceNumber: po.number,
          description: `Compra ${po.number} — ${po.supplierName}`,
          stageId: po.stageId || b.stages[0]?.id || "st-1",
          supplierId: po.supplierId,
          supplierName: po.supplierName,
          purchaseOrderId: po.id,
          costCenter: "Suprimentos / Materiais",
          dueDate: po.expectedDelivery || new Date().toISOString().slice(0, 10),
          paidDate: null,
          amount: totals.total.toFixed(2),
          status: "PREVISTO",
        },
      ],
    }));
    showToast(`Despesa prevista de ${formatBRL(totals.total)} lançada no Controle Financeiro!`);
  };

  const handleAddSupplier = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSup.name.trim()) return;
    const sup: Supplier = { id: `sup-${Date.now()}`, ...newSup };
    updateActiveBudget((b) => ({ ...b, suppliers: [...(b.suppliers ?? []), sup] }));
    setNewSup({ name: "", cnpj: "", contact: "", phone: "", email: "", category: "Material Básico" });
    showToast(`Fornecedor "${sup.name}" cadastrado!`);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <ShoppingCart className="w-5 h-5 text-blue-600" />
            Compras, Fornecedores & Mapa de Cotação
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Requisições integradas ao saldo da Curva ABC, mapa comparativo de fornecedores com economia exata e emissão de Ordens de Compra.
          </p>
        </div>
      </div>

      {toast && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-2.5 rounded-lg text-xs font-medium flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" />
          {toast}
        </div>
      )}

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2">
        {(
          [
            ["cotacao", "Mapa de Cotação", TableProperties, requisitions.length],
            ["abc", "Saldo Curva ABC → RC", ShoppingCart, abcBalance.length],
            ["ocs", "Ordens de Compra (OC)", PackageCheck, purchaseOrders.length],
            ["fornecedores", "Fornecedores", Building2, suppliers.length],
          ] as const
        ).map(([id, label, Icon, count]) => (
          <button
            key={id}
            onClick={() => setSubTab(id)}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors ${
              subTab === id
                ? "bg-blue-600 text-white shadow-sm"
                : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
            <span className={`px-1.5 py-0.5 rounded-full text-[10px] ${subTab === id ? "bg-blue-500 text-white" : "bg-slate-100 text-slate-600"}`}>
              {count}
            </span>
          </button>
        ))}
      </div>

      {/* TAB 1: MAPA DE COTAÇÃO */}
      {subTab === "cotacao" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-3.5 rounded-xl border border-slate-200">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-600">Requisição:</span>
              <select
                value={activeReq?.id ?? ""}
                onChange={(e) => setSelectedReqId(e.target.value)}
                className="text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white font-medium"
              >
                {requisitions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} — {r.title} ({r.status})
                  </option>
                ))}
              </select>
            </div>
            {activeReq && quotationMap && (
              <button
                onClick={handleEmitPoBestByItem}
                className="px-3.5 py-1.5 text-xs font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 flex items-center gap-1.5"
              >
                <Award className="w-3.5 h-3.5" />
                Emitir OCs (Menor Preço por Item)
              </button>
            )}
          </div>

          {activeReq && quotationMap ? (
            <>
              {/* Economy KPIs */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div className="bg-white rounded-xl border border-slate-200 p-3.5">
                  <div className="text-[11px] text-slate-500">Valor Orçado (Base)</div>
                  <div className="text-base font-bold text-slate-900 mt-1">{formatBRL(quotationMap.totalBudgeted)}</div>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-3.5">
                  <div className="text-[11px] text-slate-500">Melhor Compra (Por Item)</div>
                  <div className="text-base font-bold text-blue-600 mt-1">{formatBRL(quotationMap.totalBestByItem)}</div>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-3.5">
                  <div className="text-[11px] text-slate-500">Economia vs Orçado</div>
                  <div className={`text-base font-bold mt-1 ${quotationMap.totalSavingsByItem.gte(0) ? "text-emerald-600" : "text-red-600"}`}>
                    {formatBRL(quotationMap.totalSavingsByItem)} ({formatNumber(quotationMap.totalSavingsPercent)}%)
                  </div>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-3.5">
                  <div className="text-[11px] text-slate-500">Melhor Fornecedor Global</div>
                  <div className="text-sm font-bold text-slate-900 mt-1 truncate">
                    {quotationMap.suppliers.find((s) => s.isLowestComplete)?.supplierName ?? "Cotação parcial"}
                  </div>
                </div>
              </div>

              {/* Quotation Comparison Table */}
              <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="text-left py-2.5 px-3">Insumo</th>
                      <th className="text-right py-2.5 px-2">Qtd.</th>
                      <th className="text-right py-2.5 px-2">Orçado Unit.</th>
                      {suppliers.map((sup) => {
                        const sum = quotationMap.suppliers.find((x) => x.supplierId === sup.id);
                        return (
                          <th key={sup.id} className="text-center py-2.5 px-2 min-w-[140px]">
                            <div className="font-bold text-slate-800 truncate">{sup.name}</div>
                            {sum?.isLowestComplete && (
                              <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[10px]">
                                Menor Global
                              </span>
                            )}
                          </th>
                        );
                      })}
                      <th className="text-right py-2.5 px-3">Economia</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quotationMap.items.map((it) => (
                      <tr key={it.itemId} className="border-b border-slate-100 hover:bg-slate-50/60">
                        <td className="py-2 px-3">
                          <div className="font-mono text-[10px] text-slate-400">{it.code}</div>
                          <div className="font-medium text-slate-800">{it.description}</div>
                        </td>
                        <td className="py-2 px-2 text-right font-mono">
                          {formatNumber(it.requestedQuantity)} {it.unit}
                        </td>
                        <td className="py-2 px-2 text-right font-mono text-slate-600">
                          {formatBRL(it.budgetedUnitPrice)}
                        </td>
                        {suppliers.map((sup) => {
                          const q = it.quotesBySupplier[sup.id];
                          const rawVal =
                            activeReq.quotes[it.itemId]?.find((x) => x.supplierId === sup.id)?.unitPrice ?? "";
                          return (
                            <td
                              key={sup.id}
                              className={`py-2 px-2 text-center ${q?.isBest ? "bg-emerald-50/80" : ""}`}
                            >
                              <input
                                type="text"
                                value={rawVal}
                                onChange={(e) => handleUpdateQuotePrice(activeReq.id, it.itemId, sup.id, e.target.value)}
                                placeholder="0,00"
                                className={`w-24 text-right font-mono text-xs border rounded px-1.5 py-1 ${
                                  q?.isBest
                                    ? "border-emerald-400 bg-white font-bold text-emerald-700"
                                    : "border-slate-200 bg-white"
                                }`}
                              />
                              {q && (
                                <div className="text-[10px] text-slate-500 mt-0.5 font-mono">
                                  Tot: {formatBRL(q.total)}
                                </div>
                              )}
                            </td>
                          );
                        })}
                        <td className="py-2 px-3 text-right font-mono font-semibold">
                          <span className={it.savingsVsBudget.gte(0) ? "text-emerald-600" : "text-red-600"}>
                            {formatBRL(it.savingsVsBudget)}
                          </span>
                          <div className="text-[10px] text-slate-400">{formatNumber(it.savingsPercent)}%</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-50 font-bold text-slate-900 border-t border-slate-200">
                      <td colSpan={3} className="py-2.5 px-3">
                        TOTAL GLOBAL POR FORNECEDOR
                      </td>
                      {suppliers.map((sup) => {
                        const sum = quotationMap.suppliers.find((x) => x.supplierId === sup.id);
                        return (
                          <td key={sup.id} className="py-2.5 px-2 text-center">
                            {sum ? (
                              <div>
                                <div className="font-mono">{formatBRL(sum.globalTotal)}</div>
                                <button
                                  onClick={() => handleEmitPoGlobalSupplier(sup.id)}
                                  className="mt-1 px-2 py-0.5 text-[10px] rounded bg-blue-600 text-white hover:bg-blue-700"
                                >
                                  Fechar OC Global
                                </button>
                              </div>
                            ) : (
                              <span className="text-slate-400 font-normal">—</span>
                            )}
                          </td>
                        );
                      })}
                      <td className="py-2.5 px-3 text-right font-mono text-emerald-700">
                        {formatBRL(quotationMap.totalSavingsByItem)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          ) : (
            <div className="bg-white rounded-xl border border-dashed border-slate-300 p-8 text-center text-xs text-slate-500">
              Nenhuma requisição em cotação. Vá em <strong>Saldo Curva ABC → RC</strong> para selecionar insumos e criar uma requisição.
            </div>
          )}
        </div>
      )}

      {/* TAB 2: SALDO CURVA ABC */}
      {subTab === "abc" && (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="p-3.5 border-b border-slate-200 flex items-center justify-between">
            <div className="text-xs text-slate-600">
              Selecione insumos explodidos da Curva ABC para gerar uma Requisição de Compra (saldo = Orçado − Comprado).
            </div>
            <button
              onClick={handleCreateRequisitionFromAbc}
              disabled={Object.values(selectedAbcCodes).filter(Boolean).length === 0}
              className="px-3.5 py-1.5 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-40 flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              Gerar Requisição ({Object.values(selectedAbcCodes).filter(Boolean).length})
            </button>
          </div>
          <div className="overflow-x-auto max-h-[480px]">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-3 w-8" />
                  <th className="text-left py-2 px-2">Código</th>
                  <th className="text-left py-2 px-2">Insumo</th>
                  <th className="text-center py-2 px-2">Und</th>
                  <th className="text-right py-2 px-2">Qtd. Orçada</th>
                  <th className="text-right py-2 px-2">Já Comprado</th>
                  <th className="text-right py-2 px-2">Saldo a Comprar</th>
                  <th className="text-right py-2 px-3">Unit. Orçado</th>
                </tr>
              </thead>
              <tbody>
                {abcBalance.map((row) => (
                  <tr key={row.code} className="border-b border-slate-100 hover:bg-slate-50">
                    <td className="py-2 px-3 text-center">
                      <input
                        type="checkbox"
                        checked={!!selectedAbcCodes[row.code]}
                        disabled={row.remainingQuantity.lte(0)}
                        onChange={(e) =>
                          setSelectedAbcCodes((prev) => ({ ...prev, [row.code]: e.target.checked }))
                        }
                      />
                    </td>
                    <td className="py-2 px-2 font-mono text-slate-500">{row.code}</td>
                    <td className="py-2 px-2 font-medium text-slate-800">{row.description}</td>
                    <td className="py-2 px-2 text-center">{row.unit}</td>
                    <td className="py-2 px-2 text-right font-mono">{formatNumber(row.budgetedQuantity)}</td>
                    <td className="py-2 px-2 text-right font-mono text-blue-600">{formatNumber(row.orderedQuantity)}</td>
                    <td className="py-2 px-2 text-right font-mono font-semibold">
                      {formatNumber(row.remainingQuantity)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono">{formatBRL(row.budgetedUnitPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: ORDENS DE COMPRA */}
      {subTab === "ocs" && (
        <div className="space-y-3">
          {purchaseOrders.map((po) => {
            const totals = calculatePurchaseOrderTotals(po);
            return (
              <div key={po.id} className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm text-slate-900">{po.number}</span>
                      <span className="text-xs text-slate-600">— {po.supplierName}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Emissão: {po.issueDate} | Entrega prev.: {po.expectedDelivery} | {po.notes}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={po.status}
                      onChange={(e) => handlePoStatus(po.id, e.target.value as PurchaseOrderStatus)}
                      className={`text-xs font-semibold rounded-lg px-2.5 py-1 border ${
                        po.status === "ENTREGUE"
                          ? "bg-emerald-50 text-emerald-700 border-emerald-300"
                          : po.status === "APROVADA"
                            ? "bg-blue-50 text-blue-700 border-blue-300"
                            : po.status === "CANCELADA"
                              ? "bg-red-50 text-red-700 border-red-300"
                              : "bg-amber-50 text-amber-700 border-amber-300"
                      }`}
                    >
                      <option value="ABERTA">ABERTA</option>
                      <option value="APROVADA">APROVADA</option>
                      <option value="ENTREGUE">ENTREGUE</option>
                      <option value="CANCELADA">CANCELADA</option>
                    </select>
                    <button
                      onClick={() => handleLaunchPoToFinance(po)}
                      className="px-2.5 py-1 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg flex items-center gap-1"
                    >
                      <Wallet className="w-3.5 h-3.5" />
                      Lançar no Financeiro
                    </button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-slate-50 text-slate-500 border-b border-slate-100">
                        <th className="text-left py-1.5 px-2">Código</th>
                        <th className="text-left py-1.5 px-2">Descrição</th>
                        <th className="text-right py-1.5 px-2">Qtd.</th>
                        <th className="text-right py-1.5 px-2">Unit. OC</th>
                        <th className="text-right py-1.5 px-2">Total OC</th>
                      </tr>
                    </thead>
                    <tbody>
                      {po.items.map((it) => (
                        <tr key={it.id} className="border-b border-slate-50">
                          <td className="py-1.5 px-2 font-mono text-slate-500">{it.code}</td>
                          <td className="py-1.5 px-2 text-slate-800">{it.description}</td>
                          <td className="py-1.5 px-2 text-right font-mono">{it.quantity} {it.unit}</td>
                          <td className="py-1.5 px-2 text-right font-mono">{formatBRL(it.unitPrice)}</td>
                          <td className="py-1.5 px-2 text-right font-mono font-semibold">
                            {formatBRL(Number(it.quantity) * Number(it.unitPrice))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex justify-end gap-5 text-xs pt-1 border-t border-slate-100">
                  <span className="text-slate-500">Orçado: <strong className="text-slate-800">{formatBRL(totals.budgetedTotal)}</strong></span>
                  <span className="text-slate-500">Total OC: <strong className="text-blue-700">{formatBRL(totals.total)}</strong></span>
                  <span className="text-slate-500">
                    Economia: <strong className={totals.savings.gte(0) ? "text-emerald-600" : "text-red-600"}>{formatBRL(totals.savings)}</strong>
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* TAB 4: FORNECEDORES */}
      {subTab === "fornecedores" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <form onSubmit={handleAddSupplier} className="lg:col-span-4 bg-white rounded-xl border border-slate-200 p-4 space-y-3 h-fit">
            <h3 className="text-sm font-bold text-slate-800">Cadastrar Fornecedor</h3>
            <input
              required
              value={newSup.name}
              onChange={(e) => setNewSup({ ...newSup, name: e.target.value })}
              placeholder="Razão Social *"
              className="w-full text-xs border border-slate-200 rounded-lg px-3 py-2"
            />
            <input
              value={newSup.cnpj}
              onChange={(e) => setNewSup({ ...newSup, cnpj: e.target.value })}
              placeholder="CNPJ (00.000.000/0001-00)"
              className="w-full text-xs border border-slate-200 rounded-lg px-3 py-2"
            />
            <input
              value={newSup.contact}
              onChange={(e) => setNewSup({ ...newSup, contact: e.target.value })}
              placeholder="Contato / Vendedor"
              className="w-full text-xs border border-slate-200 rounded-lg px-3 py-2"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                value={newSup.phone}
                onChange={(e) => setNewSup({ ...newSup, phone: e.target.value })}
                placeholder="Telefone"
                className="text-xs border border-slate-200 rounded-lg px-3 py-2"
              />
              <input
                value={newSup.category}
                onChange={(e) => setNewSup({ ...newSup, category: e.target.value })}
                placeholder="Categoria"
                className="text-xs border border-slate-200 rounded-lg px-3 py-2"
              />
            </div>
            <input
              value={newSup.email}
              onChange={(e) => setNewSup({ ...newSup, email: e.target.value })}
              placeholder="E-mail comercial"
              className="w-full text-xs border border-slate-200 rounded-lg px-3 py-2"
            />
            <button
              type="submit"
              className="w-full py-2 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700"
            >
              Salvar Fornecedor
            </button>
          </form>

          <div className="lg:col-span-8 bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="text-left py-2.5 px-3">Razão Social</th>
                  <th className="text-left py-2.5 px-2">CNPJ</th>
                  <th className="text-left py-2.5 px-2">Contato</th>
                  <th className="text-left py-2.5 px-2">Categoria</th>
                  <th className="py-2.5 px-2 w-10" />
                </tr>
              </thead>
              <tbody>
                {suppliers.map((s) => (
                  <tr key={s.id} className="border-b border-slate-100">
                    <td className="py-2.5 px-3 font-medium text-slate-900">{s.name}</td>
                    <td className="py-2.5 px-2 font-mono text-slate-500">{s.cnpj || "—"}</td>
                    <td className="py-2.5 px-2 text-slate-600">
                      <div>{s.contact || "—"}</div>
                      <div className="text-[10px] text-slate-400">{s.phone} {s.email}</div>
                    </td>
                    <td className="py-2.5 px-2">
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-medium">
                        {s.category}
                      </span>
                    </td>
                    <td className="py-2.5 px-2 text-center">
                      <button
                        onClick={() =>
                          updateActiveBudget((b) => ({
                            ...b,
                            suppliers: (b.suppliers ?? []).filter((x) => x.id !== s.id),
                          }))
                        }
                        className="text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
