import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Copy,
  GitBranch,
  Layers,
  Plus,
  Search,
  Trash2,
  Wrench,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import type {
  CompositionItem,
  ItemKind,
  PriceBaseDataset,
  PriceStatus,
  RegimeType,
} from "../types";
import {
  CompositionTreeNode,
  recalculateCustomBaseCompositions,
  resolveCompositionTree,
  wouldCreateCycle,
} from "../lib/compositions";
import { d, formatBRL, formatNumber, normSearch, tryDecimal } from "../lib/decimal";
import { normalizePriceStatus } from "../lib/priceStatus";
import { PriceDisplay } from "./PriceDisplay";

const PAGE_SIZE = 40;

export const ComposicoesView: React.FC = () => {
  const { bases, customBase, updateCustomBase, activeBudget } = useApp();

  const [selectedSourceKey, setSelectedSourceKey] = useState<string>(
    activeBudget.defaultSourceKey
  );
  const selectedBase: PriceBaseDataset = useMemo(
    () => bases.find((b) => b.source_key === selectedSourceKey) ?? bases[0],
    [bases, selectedSourceKey]
  );

  const [referenceKey, setReferenceKey] = useState<string>(
    selectedBase.references[0]?.reference_key ?? ""
  );
  const [region, setRegion] = useState<string>(selectedBase.regions[0] ?? "CE");
  const [regime, setRegime] = useState<RegimeType>(activeBudget.defaultRegime);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selectedCompCode, setSelectedCompCode] = useState<string | null>(
    selectedBase.compositions[0]?.code ?? null
  );
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(new Set());

  // Custom base creation modals / inline forms
  const [showNewComp, setShowNewComp] = useState(false);
  const [newCompCode, setNewCompCode] = useState("");
  const [newCompDesc, setNewCompDesc] = useState("");
  const [newCompUnit, setNewCompUnit] = useState("M2");

  // Add child item (INSUMO or COMPOSICAO auxiliar) to custom composition
  const [childType, setChildType] = useState<ItemKind>("INSUMO");
  const [childCode, setChildCode] = useState("");
  const [childDesc, setChildDesc] = useState("");
  const [childUnit, setChildUnit] = useState("UN");
  const [childCoeff, setChildCoeff] = useState("1.00");
  const [childPrice, setChildPrice] = useState("0.00");
  const [selectedAuxCode, setSelectedAuxCode] = useState("");
  const [cycleError, setCycleError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((c) => (c === msg ? null : c)), 3200);
  };

  const handleSourceChange = (key: string) => {
    setSelectedSourceKey(key);
    const b = bases.find((x) => x.source_key === key) ?? bases[0];
    const nextRef = b.references[0]?.reference_key ?? "";
    setReferenceKey(nextRef);
    setRegion(b.regions[0] ?? "CE");
    setPage(1);
    const firstComp = b.compositions.find((c) => c.reference_key === nextRef);
    setSelectedCompCode(firstComp?.code ?? null);
  };

  const filteredComps = useMemo(() => {
    const q = normSearch(search);
    const priceMap = new Map<string, { price: string | null; status: PriceStatus }>();
    for (const cp of selectedBase.composition_prices) {
      if (cp.reference_key === referenceKey && cp.region === region && cp.regime === regime) {
        priceMap.set(cp.code, {
          price: cp.base_unit_cost,
          status: normalizePriceStatus(cp.price_status, cp.base_unit_cost),
        });
      }
    }

    return selectedBase.compositions
      .filter((c) => {
        if (c.reference_key !== referenceKey) return false;
        if (!q) return true;
        return normSearch(c.code).includes(q) || c.description_norm.includes(q);
      })
      .map((c) => {
        const p = priceMap.get(c.code);
        const childCount = selectedBase.composition_items.filter(
          (ci) => ci.reference_key === referenceKey && ci.composition_code === c.code
        ).length;
        const hasAux = selectedBase.composition_items.some(
          (ci) =>
            ci.reference_key === referenceKey &&
            ci.composition_code === c.code &&
            ci.item_type === "COMPOSICAO"
        );
        return {
          ...c,
          price: p?.price ?? null,
          status: p?.status ?? ("MISSING" as PriceStatus),
          childCount,
          hasAux,
        };
      });
  }, [selectedBase, referenceKey, region, regime, search]);

  const totalPages = Math.max(1, Math.ceil(filteredComps.length / PAGE_SIZE));
  const pagedComps = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filteredComps.slice(start, start + PAGE_SIZE);
  }, [filteredComps, page]);

  const activeComp = useMemo(
    () =>
      selectedBase.compositions.find(
        (c) => c.code === selectedCompCode && c.reference_key === referenceKey
      ) ?? null,
    [selectedBase, selectedCompCode, referenceKey]
  );

  const treeResult = useMemo(() => {
    if (!activeComp) return null;
    return resolveCompositionTree(selectedBase, activeComp.code, referenceKey, region, regime);
  }, [selectedBase, activeComp, referenceKey, region, regime]);

  const isCustomEditing = Boolean(selectedBase.isCustom);

  const toggleNode = (nodeKey: string) => {
    setExpandedNodes((prev) => {
      const next = new Set(prev);
      if (next.has(nodeKey)) next.delete(nodeKey);
      else next.add(nodeKey);
      return next;
    });
  };

  // Clone official composition into Base Própria (including its direct items)
  const handleCloneToCustom = () => {
    if (!activeComp || !treeResult) return;
    const customRef = customBase.references[0]?.reference_key ?? "PROPRIA|BR|ALL";
    const cloneCode = `PROP-${activeComp.code}-${Date.now().toString().slice(-3)}`;

    const clonedItems: CompositionItem[] = treeResult.nodes.map((node, idx) => ({
      reference_key: customRef,
      composition_code: cloneCode,
      sequence_no: idx + 1,
      item_type: node.item.item_type,
      item_code: node.item.item_code,
      description: node.item.description,
      unit: node.item.unit,
      coefficient: node.item.coefficient,
      unit_price: node.unitCost ? node.unitCost.toFixed(2) : null,
      category: node.item.category ?? "MATERIAL",
    }));

    const nextBase: PriceBaseDataset = {
      ...customBase,
      compositions: [
        ...customBase.compositions,
        {
          reference_key: customRef,
          code: cloneCode,
          description: `${activeComp.description} (Cópia Própria)`,
          description_norm: normSearch(`${activeComp.description} Copia Propria`),
          unit: activeComp.unit,
          category: activeComp.category ?? "SERVICO",
          status: "ATIVO",
        },
      ],
      composition_items: [...customBase.composition_items, ...clonedItems],
    };

    const recalculated = recalculateCustomBaseCompositions(nextBase);
    updateCustomBase(recalculated);
    setSelectedSourceKey("base_propria");
    setReferenceKey(customRef);
    setSelectedCompCode(cloneCode);
    showToast(`Composição clonada como ${cloneCode} na Base Própria!`);
  };

  const handleCreateCustomComp = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCompCode.trim() || !newCompDesc.trim()) return;
    const customRef = customBase.references[0]?.reference_key ?? "PROPRIA|BR|ALL";
    const code = newCompCode.trim().toUpperCase();
    if (customBase.compositions.some((c) => c.code === code)) {
      showToast(`Código ${code} já existe na Base Própria.`);
      return;
    }

    const nextBase: PriceBaseDataset = {
      ...customBase,
      compositions: [
        ...customBase.compositions,
        {
          reference_key: customRef,
          code,
          description: newCompDesc.trim(),
          description_norm: normSearch(newCompDesc.trim()),
          unit: newCompUnit.trim().toUpperCase() || "UN",
          category: "SERVICO",
          status: "ATIVO",
        },
      ],
      composition_prices: [
        ...customBase.composition_prices,
        {
          reference_key: customRef,
          code,
          region: customBase.regions[0] ?? "CE",
          regime: "SEM_DESONERACAO",
          locality_key: "",
          locality: customBase.regions[0] ?? "CE",
          base_unit_cost: "0.00",
          currency: "BRL",
          price_status: "PUBLISHED_ZERO",
          as_percent: null,
        },
      ],
    };
    updateCustomBase(nextBase);
    setSelectedSourceKey("base_propria");
    setReferenceKey(customRef);
    setSelectedCompCode(code);
    setNewCompCode("");
    setNewCompDesc("");
    setShowNewComp(false);
    showToast(`Composição própria ${code} criada.`);
  };

  const handleAddChildToCustom = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeComp || !isCustomEditing) return;
    setCycleError(null);
    const customRef = customBase.references[0]?.reference_key ?? "PROPRIA|BR|ALL";
    const coeffDec = tryDecimal(childCoeff);
    if (coeffDec === null || coeffDec.lte(0)) {
      setCycleError("Coeficiente inválido (deve ser maior que zero).");
      return;
    }

    let newItem: CompositionItem;
    if (childType === "COMPOSICAO") {
      if (!selectedAuxCode) {
        setCycleError("Selecione uma composição auxiliar da Base Própria.");
        return;
      }
      if (wouldCreateCycle(customBase.composition_items, activeComp.code, selectedAuxCode, customRef)) {
        setCycleError(
          `Referência circular bloqueada: "${selectedAuxCode}" já depende de "${activeComp.code}" (direta ou indiretamente).`
        );
        return;
      }
      const auxComp = customBase.compositions.find((c) => c.code === selectedAuxCode);
      if (!auxComp) return;
      newItem = {
        reference_key: customRef,
        composition_code: activeComp.code,
        sequence_no:
          customBase.composition_items.filter((i) => i.composition_code === activeComp.code).length + 1,
        item_type: "COMPOSICAO",
        item_code: auxComp.code,
        description: auxComp.description,
        unit: auxComp.unit,
        coefficient: coeffDec.toFixed(4),
        category: "SERVICO",
      };
    } else {
      if (!childCode.trim() || !childDesc.trim()) {
        setCycleError("Informe código e descrição do insumo.");
        return;
      }
      const priceDec = tryDecimal(childPrice);
      newItem = {
        reference_key: customRef,
        composition_code: activeComp.code,
        sequence_no:
          customBase.composition_items.filter((i) => i.composition_code === activeComp.code).length + 1,
        item_type: "INSUMO",
        item_code: childCode.trim().toUpperCase(),
        description: childDesc.trim(),
        unit: childUnit.trim().toUpperCase() || "UN",
        coefficient: coeffDec.toFixed(4),
        unit_price: priceDec !== null ? priceDec.toFixed(2) : null,
        category: "MATERIAL",
      };
    }

    const nextBase = recalculateCustomBaseCompositions({
      ...customBase,
      composition_items: [...customBase.composition_items, newItem],
    });
    updateCustomBase(nextBase);
    setChildCode("");
    setChildDesc("");
    setChildCoeff("1.00");
    setSelectedAuxCode("");
    showToast("Item adicionado e custo recalculado recursivamente.");
  };

  const handleUpdateCustomChildCoeff = (itemCode: string, seqNo: number, nextCoeff: string) => {
    if (!activeComp || !isCustomEditing) return;
    const dec = tryDecimal(nextCoeff);
    if (dec === null || dec.lt(0)) return;
    const nextItems = customBase.composition_items.map((ci) =>
      ci.composition_code === activeComp.code &&
      ci.item_code === itemCode &&
      ci.sequence_no === seqNo
        ? { ...ci, coefficient: dec.toFixed(4) }
        : ci
    );
    updateCustomBase(
      recalculateCustomBaseCompositions({ ...customBase, composition_items: nextItems })
    );
  };

  const handleRemoveCustomChild = (itemCode: string, seqNo: number) => {
    if (!activeComp || !isCustomEditing) return;
    const nextItems = customBase.composition_items.filter(
      (ci) =>
        !(
          ci.composition_code === activeComp.code &&
          ci.item_code === itemCode &&
          ci.sequence_no === seqNo
        )
    );
    updateCustomBase(
      recalculateCustomBaseCompositions({ ...customBase, composition_items: nextItems })
    );
    showToast("Item removido da composição e custo recalculado.");
  };

  // Recursive Tree Row Renderer
  const renderTreeNodes = (nodes: CompositionTreeNode[], parentKey: string): React.ReactNode => {
    return nodes.map((node) => {
      const key = `${parentKey}-${node.item.sequence_no}-${node.item.item_code}`;
      const isComp = node.item.item_type === "COMPOSICAO";
      const hasChildren = node.children.length > 0;
      const isExpanded = expandedNodes.has(key);

      return (
        <React.Fragment key={key}>
          <tr
            className={
              node.isCycle
                ? "bg-rose-50 text-rose-800"
                : isComp
                ? "bg-indigo-50/50 hover:bg-indigo-50"
                : "hover:bg-slate-50"
            }
          >
            <td className="px-2.5 py-2">
              <div
                className="flex items-center gap-1.5"
                style={{ paddingLeft: `${node.depth * 18}px` }}
              >
                {hasChildren ? (
                  <button
                    onClick={() => toggleNode(key)}
                    className="rounded p-0.5 text-indigo-700 hover:bg-indigo-100"
                    title="Expandir composição auxiliar"
                  >
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                  </button>
                ) : (
                  <span className="inline-block w-4" />
                )}
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                    isComp
                      ? "bg-indigo-100 text-indigo-800"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {isComp ? "CPU AUX" : "INSUMO"}
                </span>
                <span className="font-mono font-semibold text-slate-800">
                  {node.item.item_code}
                </span>
              </div>
            </td>
            <td className="px-2.5 py-2 text-slate-800">
              {node.item.description}
              {node.isCycle && (
                <span className="ml-2 inline-flex items-center gap-1 rounded bg-rose-200 px-1.5 py-0.5 text-[10px] font-bold text-rose-900">
                  <AlertTriangle className="h-3 w-3" /> Ciclo detectado
                </span>
              )}
            </td>
            <td className="px-2.5 py-2 text-center font-mono text-slate-500">
              {node.item.unit}
            </td>
            <td className="px-2.5 py-2 text-right font-mono">
              {isCustomEditing && node.depth === 0 ? (
                <input
                  type="text"
                  defaultValue={node.item.coefficient}
                  onBlur={(e) =>
                    handleUpdateCustomChildCoeff(
                      node.item.item_code,
                      node.item.sequence_no,
                      e.target.value
                    )
                  }
                  className="w-20 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-right font-mono text-xs focus:border-blue-500 focus:outline-none"
                />
              ) : (
                formatNumber(node.item.coefficient, 4)
              )}
            </td>
            <td className="px-2.5 py-2 text-right font-mono">
              <PriceDisplay
                price={node.unitCost ? node.unitCost.toFixed(2) : null}
                priceStatus={node.priceStatus}
                compact
              />
            </td>
            <td className="px-2.5 py-2 text-right font-mono font-semibold text-slate-900">
              {formatBRL(node.partialCost)}
            </td>
            {isCustomEditing && (
              <td className="px-2 py-2 text-center">
                {node.depth === 0 && (
                  <button
                    onClick={() =>
                      handleRemoveCustomChild(node.item.item_code, node.item.sequence_no)
                    }
                    className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    title="Remover da composição"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </td>
            )}
          </tr>
          {hasChildren && isExpanded && renderTreeNodes(node.children, key)}
        </React.Fragment>
      );
    });
  };

  return (
    <div className="space-y-4">
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white shadow-xl">
          {toast}
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div>
          <h1 className="text-lg font-bold text-slate-900">
            Composições Analíticas Multi-Nível (CPU) & Base Própria
          </h1>
          <p className="text-xs text-slate-500">
            Árvore recursiva de composições auxiliares e insumos com cálculo bottom-up exato em Decimal.js e proteção contra ciclos.
          </p>
        </div>
        <button
          onClick={() => setShowNewComp((v) => !v)}
          className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
        >
          <Plus className="h-4 w-4" />
          Nova Composição Própria
        </button>
      </div>

      {/* Create Custom Composition Form */}
      {showNewComp && (
        <form
          onSubmit={handleCreateCustomComp}
          className="grid grid-cols-1 gap-3 rounded-2xl border border-blue-200 bg-blue-50/40 p-4 md:grid-cols-12"
        >
          <input
            required
            type="text"
            placeholder="Código (ex: PROP-C002)"
            value={newCompCode}
            onChange={(e) => setNewCompCode(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono md:col-span-2"
          />
          <input
            required
            type="text"
            placeholder="Descrição da composição própria"
            value={newCompDesc}
            onChange={(e) => setNewCompDesc(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs md:col-span-6"
          />
          <input
            required
            type="text"
            placeholder="Unid."
            value={newCompUnit}
            onChange={(e) => setNewCompUnit(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono md:col-span-2"
          />
          <button
            type="submit"
            className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 md:col-span-2"
          >
            Criar CPU
          </button>
        </form>
      )}

      {/* Filter Bar */}
      <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-slate-200 bg-white p-3 shadow-sm md:grid-cols-12">
        <select
          value={selectedSourceKey}
          onChange={(e) => handleSourceChange(e.target.value)}
          className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs font-medium md:col-span-3"
        >
          {bases.map((b) => (
            <option key={b.source_key} value={b.source_key}>
              {b.label}
            </option>
          ))}
        </select>

        <select
          value={referenceKey}
          onChange={(e) => {
            setReferenceKey(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs md:col-span-2"
        >
          {selectedBase.references.map((r) => (
            <option key={r.reference_key} value={r.reference_key}>
              {r.reference_code}
            </option>
          ))}
        </select>

        <select
          value={region}
          onChange={(e) => setRegion(e.target.value)}
          className="rounded-lg border border-slate-300 px-2 py-2 text-xs md:col-span-1"
        >
          {selectedBase.regions.map((uf) => (
            <option key={uf} value={uf}>
              {uf}
            </option>
          ))}
        </select>

        <select
          value={regime}
          onChange={(e) => setRegime(e.target.value as RegimeType)}
          className="rounded-lg border border-slate-300 px-2 py-2 text-xs md:col-span-2"
        >
          <option value="SEM_DESONERACAO">Não Desonerada</option>
          <option value="DESONERADA">Desonerada</option>
        </select>

        <div className="relative md:col-span-4">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            placeholder="Buscar composição por código ou descrição..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="w-full rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-xs focus:border-blue-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Split View: List + Recursive Analytical Tree */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left List */}
        <div className="flex flex-col rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-5">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5 text-xs font-semibold text-slate-700">
            <span>Composições ({filteredComps.length})</span>
            <span className="text-[11px] font-normal text-slate-500">
              Pág. {page}/{totalPages}
            </span>
          </div>
          <div className="max-h-[560px] divide-y divide-slate-100 overflow-y-auto">
            {pagedComps.map((c) => (
              <button
                key={c.code}
                onClick={() => setSelectedCompCode(c.code)}
                className={`w-full px-4 py-2.5 text-left transition ${
                  selectedCompCode === c.code
                    ? "bg-blue-50 border-l-4 border-l-blue-600"
                    : "hover:bg-slate-50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-xs font-bold text-slate-900">{c.code}</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                      {c.unit}
                    </span>
                    {c.hasAux && (
                      <span
                        title="Possui composição auxiliar (multi-nível)"
                        className="inline-flex items-center gap-0.5 rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800"
                      >
                        <GitBranch className="h-2.5 w-2.5" /> Multi-nível
                      </span>
                    )}
                  </div>
                  <PriceDisplay price={c.price} priceStatus={c.status} compact />
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-slate-700">{c.description}</p>
              </button>
            ))}
          </div>
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-slate-200 px-4 py-2 text-xs">
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded border border-slate-300 px-2.5 py-1 disabled:opacity-40"
              >
                Anterior
              </button>
              <button
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="rounded border border-slate-300 px-2.5 py-1 disabled:opacity-40"
              >
                Próxima
              </button>
            </div>
          )}
        </div>

        {/* Right Tree & Editor */}
        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-7">
          {!activeComp || !treeResult ? (
            <div className="flex h-full min-h-[300px] flex-col items-center justify-center p-8 text-center text-xs text-slate-500">
              <Layers className="mb-2 h-8 w-8 text-slate-300" />
              Selecione uma composição à esquerda para inspecionar sua árvore analítica multi-nível.
            </div>
          ) : (
            <div className="flex flex-col">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-xs font-bold text-white">
                      {activeComp.code}
                    </span>
                    <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-700">
                      {activeComp.unit}
                    </span>
                    {isCustomEditing && (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                        <Wrench className="h-3 w-3" /> Editável (Base Própria)
                      </span>
                    )}
                  </div>
                  <h2 className="mt-1.5 text-sm font-bold text-slate-900">
                    {activeComp.description}
                  </h2>
                </div>
                <div className="flex flex-col items-end gap-1.5">
                  <div
                    className={`rounded-xl px-3.5 py-1.5 text-right text-white ${
                      treeResult.integrityStatus === "COMPLETE"
                        ? "bg-blue-600"
                        : treeResult.integrityStatus === "CYCLIC" || treeResult.integrityStatus === "INVALID"
                          ? "bg-rose-600"
                          : "bg-amber-600"
                    }`}
                  >
                    <div className="text-[10px] uppercase opacity-90">
                      {treeResult.integrityStatus === "COMPLETE"
                        ? "Custo Unitário Completo"
                        : treeResult.integrityStatus === "PARTIAL"
                          ? "Custo Parcial (Incompleto)"
                          : treeResult.integrityStatus === "NO_COST"
                            ? "Sem Custo Calculável"
                            : treeResult.integrityStatus === "CYCLIC"
                              ? "Inválido (Ciclo)"
                              : treeResult.integrityStatus === "INVALID"
                                ? "Inválido (Dados)"
                                : "Sem Analítico"}
                    </div>
                    <div className="font-mono text-base font-bold">
                      {treeResult.completeUnitCost !== null
                        ? formatBRL(treeResult.completeUnitCost)
                        : treeResult.integrityStatus === "PARTIAL"
                          ? `${formatBRL(treeResult.partialUnitCost)} *`
                          : "—"}
                    </div>
                  </div>
                  {!isCustomEditing && (
                    <button
                      onClick={handleCloneToCustom}
                      className="flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
                    >
                      <Copy className="h-3 w-3" />
                      Clonar para Base Própria
                    </button>
                  )}
                </div>
              </div>

              {treeResult.hasCycle && (
                <div className="mx-4 mt-3 flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  Referência circular detectada (CYCLIC): {treeResult.cyclePath.join(" → ")}. A recursão foi interrompida com segurança.
                </div>
              )}

              {(treeResult.integrityStatus === "PARTIAL" || treeResult.integrityStatus === "NO_COST") && (
                <div className="mx-4 mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 space-y-1">
                  <div className="flex items-center gap-2 font-bold">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                    Composição {treeResult.integrityStatus === "PARTIAL" ? "Parcial (PARTIAL)" : "Sem Custo (NO_COST)"} — custo parcial ({formatBRL(treeResult.partialUnitCost)}) não representa custo oficial completo.
                  </div>
                  {treeResult.missingInputs.length > 0 && (
                    <div className="text-[11px] text-amber-900">
                      Insumos sem preço ({treeResult.missingInputs.length}):{" "}
                      {treeResult.missingInputs.slice(0, 6).map((m) => `${m.code} (${m.description})`).join("; ")}
                      {treeResult.missingInputs.length > 6 ? ` e mais ${treeResult.missingInputs.length - 6}...` : ""}
                    </div>
                  )}
                </div>
              )}

              {/* Recursive Analytical Table */}
              <div className="overflow-x-auto p-4">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100 text-[11px] font-semibold uppercase text-slate-600">
                    <tr>
                      <th className="px-2.5 py-2">Tipo / Código</th>
                      <th className="px-2.5 py-2">Descrição</th>
                      <th className="px-2.5 py-2 text-center">Un.</th>
                      <th className="px-2.5 py-2 text-right">Coef.</th>
                      <th className="px-2.5 py-2 text-right">Unit.</th>
                      <th className="px-2.5 py-2 text-right">Parcial</th>
                      {isCustomEditing && <th className="px-2 py-2 text-center">Ação</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {treeResult.nodes.length === 0 ? (
                      <tr>
                        <td colSpan={isCustomEditing ? 7 : 6} className="py-6 text-center text-slate-500">
                          Esta composição ainda não possui itens analíticos cadastrados.
                        </td>
                      </tr>
                    ) : (
                      renderTreeNodes(treeResult.nodes, activeComp.code)
                    )}
                  </tbody>
                </table>
              </div>

              {/* Add Child Item Form (Custom Base Only) */}
              {isCustomEditing && (
                <form
                  onSubmit={handleAddChildToCustom}
                  className="border-t border-slate-200 bg-slate-50 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-800">
                      Adicionar Insumo ou Composição Auxiliar a {activeComp.code}
                    </span>
                    <div className="flex rounded-lg border border-slate-300 bg-white p-0.5 text-[11px] font-semibold">
                      <button
                        type="button"
                        onClick={() => {
                          setChildType("INSUMO");
                          setCycleError(null);
                        }}
                        className={`rounded px-2.5 py-1 ${
                          childType === "INSUMO" ? "bg-blue-600 text-white" : "text-slate-600"
                        }`}
                      >
                        Insumo
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setChildType("COMPOSICAO");
                          setCycleError(null);
                        }}
                        className={`rounded px-2.5 py-1 ${
                          childType === "COMPOSICAO" ? "bg-indigo-600 text-white" : "text-slate-600"
                        }`}
                      >
                        Composição Auxiliar (Multi-nível)
                      </button>
                    </div>
                  </div>

                  {cycleError && (
                    <div className="flex items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      {cycleError}
                    </div>
                  )}

                  {childType === "COMPOSICAO" ? (
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-12">
                      <select
                        value={selectedAuxCode}
                        onChange={(e) => {
                          setSelectedAuxCode(e.target.value);
                          setCycleError(null);
                        }}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs md:col-span-7"
                      >
                        <option value="">Selecione a composição auxiliar...</option>
                        {customBase.compositions
                          .filter((c) => c.code !== activeComp.code)
                          .map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.code} — {c.description} ({c.unit})
                            </option>
                          ))}
                      </select>
                      <input
                        type="text"
                        placeholder="Coeficiente"
                        value={childCoeff}
                        onChange={(e) => setChildCoeff(e.target.value)}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-mono md:col-span-3"
                      />
                      <button
                        type="submit"
                        className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 md:col-span-2"
                      >
                        Vincular
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-12">
                      <input
                        type="text"
                        placeholder="Código"
                        value={childCode}
                        onChange={(e) => setChildCode(e.target.value)}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-mono md:col-span-2"
                      />
                      <input
                        type="text"
                        placeholder="Descrição do insumo"
                        value={childDesc}
                        onChange={(e) => setChildDesc(e.target.value)}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs md:col-span-4"
                      />
                      <input
                        type="text"
                        placeholder="Un."
                        value={childUnit}
                        onChange={(e) => setChildUnit(e.target.value)}
                        className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-mono md:col-span-1"
                      />
                      <input
                        type="text"
                        placeholder="Coef."
                        value={childCoeff}
                        onChange={(e) => setChildCoeff(e.target.value)}
                        className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-mono md:col-span-1"
                      />
                      <input
                        type="text"
                        placeholder="Preço R$"
                        value={childPrice}
                        onChange={(e) => setChildPrice(e.target.value)}
                        className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-mono md:col-span-2"
                      />
                      <button
                        type="submit"
                        className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 md:col-span-2"
                      >
                        Incluir
                      </button>
                    </div>
                  )}
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
