import React, { useMemo, useState } from "react";
import { Copy, Layers, Plus, Search, Trash2 } from "lucide-react";
import type { CompositionItem, RegimeType } from "../types";
import { useApp } from "../context/AppContext";
import { d, Decimal, formatBRL, formatCoeff, formatNumber, normSearch, tryDecimal } from "../lib/decimal";
import { normalizePriceStatus } from "../lib/priceStatus";
import { PriceDisplay } from "./PriceDisplay";

export const ComposicoesView: React.FC = () => {
  const { bases, customBase, updateCustomBase, activeBudget } = useApp();

  const [sourceKey, setSourceKey] = useState(activeBudget.defaultSourceKey || bases[0]?.source_key || "sinapi");
  const [region, setRegion] = useState(activeBudget.defaultRegion || "CE");
  const [regime, setRegime] = useState<RegimeType>(activeBudget.defaultRegime || "SEM_DESONERACAO");
  const [query, setQuery] = useState("");
  const [selectedCode, setSelectedCode] = useState<string | null>(null);

  // Create custom composition / input state
  const [showNewComp, setShowNewComp] = useState(false);
  const [newCompCode, setNewCompCode] = useState("");
  const [newCompDesc, setNewCompDesc] = useState("");
  const [newCompUnit, setNewCompUnit] = useState("M2");
  const [newCompItems, setNewCompItems] = useState<
    Array<{ item_code: string; description: string; unit: string; coefficient: string; unit_price: string; category: string }>
  >([
    { item_code: "INS-01", description: "Material Principal", unit: "UN", coefficient: "1.00", unit_price: "25.00", category: "MATERIAL" },
  ]);

  const [showNewInsumo, setShowNewInsumo] = useState(false);
  const [newInsCode, setNewInsCode] = useState("");
  const [newInsDesc, setNewInsDesc] = useState("");
  const [newInsUnit, setNewInsUnit] = useState("UN");
  const [newInsCat, setNewInsCat] = useState("MATERIAL");
  const [newInsPrice, setNewInsPrice] = useState("10.00");

  const currentBase = useMemo(
    () => bases.find((b) => b.source_key === sourceKey) ?? bases[0],
    [bases, sourceKey]
  );

  const filteredComps = useMemo(() => {
    if (!currentBase) return [];
    const q = normSearch(query);
    return currentBase.compositions
      .filter((c) => !q || c.code.toUpperCase().includes(q) || c.description_norm.includes(q))
      .slice(0, 80);
  }, [currentBase, query]);

  const activeComp = useMemo(() => {
    if (!currentBase) return null;
    return (
      currentBase.compositions.find((c) => c.code === selectedCode) ??
      filteredComps[0] ??
      null
    );
  }, [currentBase, selectedCode, filteredComps]);

  const analyticalRows = useMemo(() => {
    if (!currentBase || !activeComp) return [];
    const children = currentBase.composition_items.filter(
      (ci) => ci.composition_code === activeComp.code && ci.reference_key === activeComp.reference_key
    );

    const rows = children.map((ci) => {
      const itemMeta = currentBase.items.find((it) => it.code === ci.item_code);
      const priceRow = currentBase.item_prices.find(
        (p) => p.code === ci.item_code && p.region === region && p.regime === regime
      );
      const rawPrice = ci.unit_price ?? priceRow?.unit_price ?? null;
      const status = normalizePriceStatus(
        ci.unit_price ? "AVAILABLE" : priceRow?.price_status ?? "MISSING",
        rawPrice
      );
      const unitDec = tryDecimal(rawPrice);
      const coeffDec = d(ci.coefficient);
      const total = unitDec !== null ? unitDec.mul(coeffDec).toDecimalPlaces(4, Decimal.ROUND_HALF_UP) : new Decimal(0);
      return {
        ci,
        category: String(ci.category || itemMeta?.category || "MATERIAL"),
        unitPrice: rawPrice,
        priceStatus: status,
        total,
      };
    });

    const grandTotal = rows.reduce((acc, r) => acc.plus(r.total), new Decimal(0));
    return rows.map((r) => ({
      ...r,
      percent: grandTotal.gt(0) ? r.total.div(grandTotal).mul(100) : new Decimal(0),
      grandTotal,
    }));
  }, [currentBase, activeComp, region, regime]);

  const analyticalTotal = analyticalRows[0]?.grandTotal ?? new Decimal(0);

  const handleCloneToCustom = () => {
    if (!currentBase || !activeComp) return;
    const customRef = customBase.references[0]?.reference_key ?? "PROPRIA|BR|ALL";
    const clonedCode = `PROP-${activeComp.code}`;
    if (customBase.compositions.some((c) => c.code === clonedCode)) {
      alert(`A composição ${clonedCode} já existe na Base Própria.`);
      return;
    }

    const clonedItems: CompositionItem[] = analyticalRows.map((r, idx) => ({
      reference_key: customRef,
      composition_code: clonedCode,
      sequence_no: idx + 1,
      item_type: r.ci.item_type,
      item_code: r.ci.item_code,
      description: r.ci.description,
      unit: r.ci.unit,
      coefficient: r.ci.coefficient,
      unit_price: r.unitPrice,
      category: r.category,
    }));

    updateCustomBase({
      ...customBase,
      compositions: [
        ...customBase.compositions,
        {
          reference_key: customRef,
          code: clonedCode,
          description: `${activeComp.description} (Cópia Própria)`,
          description_norm: normSearch(`${activeComp.description} COPIA PROPRIA`),
          unit: activeComp.unit,
          category: activeComp.category ?? "SERVICO",
          status: "ATIVO",
        },
      ],
      composition_prices: [
        ...customBase.composition_prices,
        {
          reference_key: customRef,
          code: clonedCode,
          region,
          regime,
          locality_key: "",
          locality: region,
          base_unit_cost: analyticalTotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
          currency: "BRL",
          price_status: "AVAILABLE",
          as_percent: null,
        },
      ],
      composition_items: [...customBase.composition_items, ...clonedItems],
    });
    setSourceKey("base_propria");
    setSelectedCode(clonedCode);
  };

  const handleSaveNewComp = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCompCode.trim() || !newCompDesc.trim()) return;
    const customRef = customBase.references[0]?.reference_key ?? "PROPRIA|BR|ALL";
    const code = newCompCode.trim().toUpperCase();
    const total = newCompItems.reduce(
      (acc, it) => acc.plus(d(it.coefficient).mul(d(it.unit_price))),
      new Decimal(0)
    );

    const newCompItemsList: CompositionItem[] = newCompItems.map((it, idx) => ({
      reference_key: customRef,
      composition_code: code,
      sequence_no: idx + 1,
      item_type: "INSUMO",
      item_code: it.item_code || `INS-${idx + 1}`,
      description: it.description,
      unit: it.unit,
      coefficient: it.coefficient,
      unit_price: it.unit_price,
      category: it.category,
    }));

    updateCustomBase({
      ...customBase,
      compositions: [
        ...customBase.compositions.filter((c) => c.code !== code),
        {
          reference_key: customRef,
          code,
          description: newCompDesc.trim(),
          description_norm: normSearch(newCompDesc),
          unit: newCompUnit.trim().toUpperCase() || "UN",
          category: "SERVICO",
          status: "ATIVO",
        },
      ],
      composition_prices: [
        ...customBase.composition_prices.filter((p) => p.code !== code),
        {
          reference_key: customRef,
          code,
          region: activeBudget.defaultRegion || "CE",
          regime: activeBudget.defaultRegime || "SEM_DESONERACAO",
          locality_key: "",
          locality: activeBudget.defaultRegion || "CE",
          base_unit_cost: total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
          currency: "BRL",
          price_status: "AVAILABLE",
          as_percent: null,
        },
      ],
      composition_items: [
        ...customBase.composition_items.filter((ci) => ci.composition_code !== code),
        ...newCompItemsList,
      ],
    });
    setShowNewComp(false);
    setSourceKey("base_propria");
    setSelectedCode(code);
    setNewCompCode("");
    setNewCompDesc("");
  };

  const handleSaveNewInsumo = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newInsCode.trim() || !newInsDesc.trim()) return;
    const customRef = customBase.references[0]?.reference_key ?? "PROPRIA|BR|ALL";
    const code = newInsCode.trim().toUpperCase();
    updateCustomBase({
      ...customBase,
      items: [
        ...customBase.items.filter((i) => i.code !== code),
        {
          reference_key: customRef,
          code,
          description: newInsDesc.trim(),
          description_norm: normSearch(newInsDesc),
          unit: newInsUnit.trim().toUpperCase() || "UN",
          category: newInsCat,
          item_group: newInsCat,
          price_origin: "PROPRIA",
          status: "ATIVO",
        },
      ],
      item_prices: [
        ...customBase.item_prices.filter((p) => p.code !== code),
        {
          reference_key: customRef,
          code,
          region: activeBudget.defaultRegion || "CE",
          regime: activeBudget.defaultRegime || "SEM_DESONERACAO",
          locality_key: "",
          locality: activeBudget.defaultRegion || "CE",
          unit_price: d(newInsPrice).toFixed(2),
          currency: "BRL",
          price_status: "AVAILABLE",
          price_origin: "PROPRIA",
        },
      ],
    });
    setShowNewInsumo(false);
    setNewInsCode("");
    setNewInsDesc("");
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Composições Analíticas (CPU) & Base Própria
          </h1>
          <p className="text-sm text-slate-500">
            Inspecione coeficientes analíticos, clone composições oficiais ou crie insumos e CPUs próprias.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setShowNewInsumo(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Plus className="h-4 w-4" />
            Novo Insumo Próprio
          </button>
          <button
            onClick={() => setShowNewComp(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-brand-700"
          >
            <Plus className="h-4 w-4" />
            Nova Composição Própria
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-4">
        <div>
          <label className="block text-xs font-semibold text-slate-600">Base (source_key)</label>
          <select
            value={sourceKey}
            onChange={(e) => {
              const b = bases.find((x) => x.source_key === e.target.value);
              setSourceKey(e.target.value);
              setRegion(b?.regions[0] ?? "CE");
              setSelectedCode(null);
            }}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
          >
            {bases.map((b) => (
              <option key={b.source_key} value={b.source_key}>{b.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600">UF</label>
          <select
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
          >
            {(currentBase?.regions ?? ["CE"]).map((uf) => (
              <option key={uf} value={uf}>{uf}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600">Regime</label>
          <select
            value={regime}
            onChange={(e) => setRegime(e.target.value as RegimeType)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
          >
            <option value="SEM_DESONERACAO">Sem Desoneração</option>
            <option value="DESONERADA">Desonerada</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600">Pesquisar CPU</label>
          <div className="relative mt-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-slate-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Código ou descrição..."
              className="w-full rounded-lg border border-slate-300 py-1.5 pl-8 pr-2 text-sm"
            />
          </div>
        </div>
      </div>

      {/* Split Explorer */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-600">
            Composições ({filteredComps.length})
          </div>
          <div className="max-h-[540px] divide-y divide-slate-100 overflow-y-auto">
            {filteredComps.map((c) => {
              const selected = activeComp?.code === c.code;
              return (
                <button
                  key={`${c.reference_key}-${c.code}`}
                  onClick={() => setSelectedCode(c.code)}
                  className={`w-full px-4 py-3 text-left transition-colors ${
                    selected ? "bg-brand-50 border-l-4 border-brand-600" : "hover:bg-slate-50"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-bold text-brand-700">{c.code}</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                      {c.unit}
                    </span>
                  </div>
                  <div className="mt-1 text-xs font-medium text-slate-800 line-clamp-2">
                    {c.description}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5">
          {activeComp ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-brand-100 px-2 py-0.5 font-mono text-xs font-bold text-brand-800">
                      {activeComp.code}
                    </span>
                    <span className="text-xs text-slate-500">
                      {currentBase.source_key.toUpperCase()} • Und: <strong>{activeComp.unit}</strong>
                    </span>
                  </div>
                  <h2 className="mt-1.5 text-base font-bold text-slate-900">
                    {activeComp.description}
                  </h2>
                </div>
                {currentBase.source_key !== "base_propria" && (
                  <button
                    onClick={handleCloneToCustom}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-brand-300 bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-700 hover:bg-brand-100"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Clonar p/ Base Própria
                  </button>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-2">Tipo / Cód</th>
                      <th className="py-2 pr-2">Componente</th>
                      <th className="py-2 px-1 text-center">Und</th>
                      <th className="py-2 px-2 text-right">Coef.</th>
                      <th className="py-2 px-2 text-right">Unitário</th>
                      <th className="py-2 px-2 text-right">Custo</th>
                      <th className="py-2 pl-2 text-right">%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {analyticalRows.map((r) => (
                      <tr key={`${r.ci.sequence_no}-${r.ci.item_code}`}>
                        <td className="py-2 pr-2">
                          <div className="font-mono font-semibold text-slate-800">{r.ci.item_code}</div>
                          <div className="text-[10px] text-slate-500">{r.category}</div>
                        </td>
                        <td className="py-2 pr-2 text-slate-700">{r.ci.description}</td>
                        <td className="py-2 px-1 text-center text-slate-600">{r.ci.unit}</td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">
                          {formatCoeff(r.ci.coefficient)}
                        </td>
                        <td className="py-2 px-2 text-right">
                          <PriceDisplay price={r.unitPrice} priceStatus={r.priceStatus} compact />
                        </td>
                        <td className="py-2 px-2 text-right font-semibold tabular-nums text-slate-900">
                          {formatBRL(r.total)}
                        </td>
                        <td className="py-2 pl-2 text-right tabular-nums text-slate-500">
                          {formatNumber(r.percent, 1)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                      <td colSpan={5} className="py-2.5 px-2 text-right text-slate-700">
                        Custo Unitário Analítico ({region} • {regime === "DESONERADA" ? "Desonerada" : "Sem Desoneração"}):
                      </td>
                      <td className="py-2.5 px-2 text-right text-brand-700 tabular-nums">
                        {formatBRL(analyticalTotal)}
                      </td>
                      <td className="py-2.5 pl-2 text-right text-slate-600">100%</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-16 text-slate-400">
              <Layers className="h-10 w-10 mb-2" />
              <p className="text-sm">Selecione uma composição à esquerda para ver sua análise.</p>
            </div>
          )}
        </div>
      </div>

      {/* Modal Nova Composição Própria */}
      {showNewComp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSaveNewComp}
            className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-6 shadow-xl space-y-4"
          >
            <h2 className="text-lg font-bold text-slate-900">Nova Composição na Base Própria</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Código *</label>
                <input
                  required
                  value={newCompCode}
                  onChange={(e) => setNewCompCode(e.target.value)}
                  placeholder="PROP-C002"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700">Descrição *</label>
                <input
                  required
                  value={newCompDesc}
                  onChange={(e) => setNewCompDesc(e.target.value)}
                  placeholder="Descrição técnica do serviço..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Unidade</label>
                <input
                  value={newCompUnit}
                  onChange={(e) => setNewCompUnit(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700">Insumos Componentes</span>
                <button
                  type="button"
                  onClick={() =>
                    setNewCompItems([
                      ...newCompItems,
                      { item_code: `INS-0${newCompItems.length + 1}`, description: "", unit: "UN", coefficient: "1.00", unit_price: "0.00", category: "MATERIAL" },
                    ])
                  }
                  className="text-xs font-semibold text-brand-600 hover:text-brand-700"
                >
                  + Adicionar Componente
                </button>
              </div>
              {newCompItems.map((it, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    value={it.description}
                    onChange={(e) => {
                      const copy = [...newCompItems];
                      copy[idx].description = e.target.value;
                      setNewCompItems(copy);
                    }}
                    placeholder="Descrição do insumo"
                    className="col-span-5 rounded border border-slate-300 px-2 py-1 text-xs"
                  />
                  <select
                    value={it.category}
                    onChange={(e) => {
                      const copy = [...newCompItems];
                      copy[idx].category = e.target.value;
                      setNewCompItems(copy);
                    }}
                    className="col-span-2 rounded border border-slate-300 px-1 py-1 text-xs"
                  >
                    <option value="MATERIAL">Material</option>
                    <option value="MAO_DE_OBRA">Mão de Obra</option>
                    <option value="EQUIPAMENTO">Equipamento</option>
                  </select>
                  <input
                    value={it.unit}
                    onChange={(e) => {
                      const copy = [...newCompItems];
                      copy[idx].unit = e.target.value;
                      setNewCompItems(copy);
                    }}
                    placeholder="Und"
                    className="col-span-1 rounded border border-slate-300 px-1.5 py-1 text-xs text-center"
                  />
                  <input
                    value={it.coefficient}
                    onChange={(e) => {
                      const copy = [...newCompItems];
                      copy[idx].coefficient = e.target.value;
                      setNewCompItems(copy);
                    }}
                    placeholder="Coef"
                    className="col-span-1 rounded border border-slate-300 px-1.5 py-1 text-xs text-right"
                  />
                  <input
                    value={it.unit_price}
                    onChange={(e) => {
                      const copy = [...newCompItems];
                      copy[idx].unit_price = e.target.value;
                      setNewCompItems(copy);
                    }}
                    placeholder="R$"
                    className="col-span-2 rounded border border-slate-300 px-1.5 py-1 text-xs text-right"
                  />
                  <button
                    type="button"
                    onClick={() => setNewCompItems(newCompItems.filter((_, i) => i !== idx))}
                    className="col-span-1 flex justify-center text-rose-500 hover:text-rose-700"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowNewComp(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700"
              >
                Salvar Composição
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Novo Insumo Próprio */}
      {showNewInsumo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSaveNewInsumo}
            className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl space-y-4"
          >
            <h2 className="text-lg font-bold text-slate-900">Novo Insumo na Base Própria</h2>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Código *</label>
                <input
                  required
                  value={newInsCode}
                  onChange={(e) => setNewInsCode(e.target.value)}
                  placeholder="PROP-I002"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Categoria</label>
                <select
                  value={newInsCat}
                  onChange={(e) => setNewInsCat(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                >
                  <option value="MATERIAL">Material</option>
                  <option value="MAO_DE_OBRA">Mão de Obra</option>
                  <option value="EQUIPAMENTO">Equipamento</option>
                  <option value="SERVICO">Serviço</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-semibold text-slate-700">Descrição *</label>
                <input
                  required
                  value={newInsDesc}
                  onChange={(e) => setNewInsDesc(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Unidade</label>
                <input
                  value={newInsUnit}
                  onChange={(e) => setNewInsUnit(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Preço Unitário (R$)</label>
                <input
                  value={newInsPrice}
                  onChange={(e) => setNewInsPrice(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowNewInsumo(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700"
              >
                Salvar Insumo
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
