import { ConfirmDialog, type ConfirmDialogState } from "./ConfirmDialog";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRightLeft,
  Calculator,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  FileUp,
  ShieldCheck,
  FileText,
  Filter,
  FolderPlus,
  History,
  Layers,
  Plus,
  Redo2,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import type {
  Budget,
  BudgetLineItem,
  BudgetStage,
  ItemKind,
  MemoryLine,
  PriceStatus,
  RegimeType,
} from "../types";
import {
  calculateBudget,
  ComputedLineItem,
  ComputedStage,
  getBudgetRounding,
} from "../lib/budgetCalc";
import {
  d,
  Decimal,
  formatBRL,
  formatNumber,
  formatPercent,
  normSearch,
  parsePtBrDecimal,
  tryDecimal,
} from "../lib/decimal";
import { normalizePriceStatus } from "../lib/priceStatus";
import {
  createHistoryState,
  HistoryState,
  pushHistory,
  redoHistory,
  undoHistory,
} from "../lib/revisions";
import { swapItemSource } from "../lib/databaseSwap";
import { PriceDisplay } from "./PriceDisplay";
import { MemoriaCalculoDrawer } from "./MemoriaCalculoDrawer";
import { DataBaseSwapModal } from "./DataBaseSwapModal";
import { BR_UFS, apiSearchCompositions, apiSearchItems } from "../lib/apiClient";
import { SINAPI_CLOUD_TOTAL_COMPOSITIONS, SINAPI_CLOUD_TOTAL_ITEMS, SINAPI_REF_2026_11 } from "../data/sinapi202611Excerpt";
import { RevisionsModal } from "./RevisionsModal";
import { RoundingDiscountModal } from "./RoundingDiscountModal";
import { ImportPlanilhaModal } from "./ImportPlanilhaModal";
import { PriceHistoryModal } from "./PriceHistoryModal";
import { evaluateBudgetEngine } from "../lib/budgetEngine";
import { applyManualPriceChange, restoreOfficialPrice } from "../lib/priceHistory";

type EditableField = "description" | "unit" | "quantity" | "manualUnitPrice";
const EDITABLE_FIELDS: EditableField[] = ["description", "unit", "quantity", "manualUnitPrice"];

type FlatRow =
  | { type: "stage"; computed: ComputedStage }
  | { type: "item"; computed: ComputedLineItem; stage: BudgetStage };

const VIRTUAL_THRESHOLD = 100;
const ROW_HEIGHT = 44;
const OVERSCAN = 12;
const CATALOG_PAGE_SIZE = 50;

export const PlanilhaView: React.FC = () => {
  const { activeBudget, updateBudget, bases, allBases, setActiveTab, apiConfig, saas, currentUserEmail, can } = useApp();
  const canWriteBudget = can("budget:write");

  // Undo/Redo history scoped per activeBudget.id
  const [history, setHistory] = useState<HistoryState<BudgetStage[]>>(() =>
    createHistoryState(activeBudget.stages, 50)
  );
  const lastBudgetIdRef = useRef<string>(activeBudget.id);

  useEffect(() => {
    if (lastBudgetIdRef.current !== activeBudget.id) {
      lastBudgetIdRef.current = activeBudget.id;
      setHistory(createHistoryState(activeBudget.stages, 50));
      setSelectedIds(new Set());
      setEditingCell(null);
    }
  }, [activeBudget.id, activeBudget.stages]);

  const commitStages = useCallback(
    (nextStages: BudgetStage[]) => {
      if (!canWriteBudget) return;
      setHistory((prev) => pushHistory(prev, nextStages));
      updateBudget({ ...activeBudget, stages: nextStages });
    },
    [activeBudget, canWriteBudget, updateBudget]
  );

  const handleUndo = useCallback(() => {
    setHistory((prev) => {
      if (prev.past.length === 0) return prev;
      const next = undoHistory(prev);
      updateBudget({ ...activeBudget, stages: next.present });
      return next;
    });
  }, [activeBudget, updateBudget]);

  const handleRedo = useCallback(() => {
    setHistory((prev) => {
      if (prev.future.length === 0) return prev;
      const next = redoHistory(prev);
      updateBudget({ ...activeBudget, stages: next.present });
      return next;
    });
  }, [activeBudget, updateBudget]);

  // Global keyboard shortcuts for Undo/Redo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT");
      if (isInput) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))
      ) {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndo, handleRedo]);

  const engine = useMemo(
    () =>
      evaluateBudgetEngine(activeBudget, allBases, {
        includeAbc: false,
        includeIntegrity: true,
        includeCompositions: true,
      }),
    [activeBudget, allBases]
  );
  const summary = engine.summary;
  const integrityReport = engine.integrityReport;
  const rounding = useMemo(() => getBudgetRounding(activeBudget), [activeBudget]);

  // UI state
  const [collapsedStages, setCollapsedStages] = useState<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [quickFilter, setQuickFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "MISSING" | "MEMORY">("ALL");
  const [denseMode, setDenseMode] = useState(true);

  // Inline editing state
  const [editingCell, setEditingCell] = useState<{
    stageId: string;
    itemId: string;
    field: EditableField;
    value: string;
  } | null>(null);

  // Manual price history modal (Seção 2.2)
  const [priceHistoryTarget, setPriceHistoryTarget] = useState<{
    stageId: string;
    stageName: string;
    itemId: string;
  } | null>(null);

  // Stage modal
  const [showStageModal, setShowStageModal] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null);
  const [newStageName, setNewStageName] = useState("");
  const [newStageParentId, setNewStageParentId] = useState<string>("");

  // Catalog search modal (used both for inserting AND for swapping source of an existing item)
  const [catalogModal, setCatalogModal] = useState<{
    mode: "insert" | "swap";
    stageId: string;
    swapItemId?: string;
  } | null>(null);
  const [searchBaseKey, setSearchBaseKey] = useState(activeBudget.defaultSourceKey);
  const [searchRefKey, setSearchRefKey] = useState(activeBudget.defaultReferenceKey);
  const [searchRegion, setSearchRegion] = useState(activeBudget.defaultRegion);
  const [searchRegime, setSearchRegime] = useState<RegimeType>(activeBudget.defaultRegime);
  const [searchKind, setSearchKind] = useState<ItemKind>("COMPOSICAO");
  const [searchQuery, setSearchQuery] = useState("");
  const [catalogPage, setCatalogPage] = useState(1);

  // Drawers & Modals
  const [memoryTarget, setMemoryTarget] = useState<{
    stageId: string;
    item: BudgetLineItem;
    itemCodePath: string;
  } | null>(null);
  const [showSwapBaseModal, setShowSwapBaseModal] = useState(false);
  const [showRevisionsModal, setShowRevisionsModal] = useState(false);
  const [showRoundingModal, setShowRoundingModal] = useState(false);
  const [showImportExcelModal, setShowImportExcelModal] = useState(false);
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteStageId, setPasteStageId] = useState<string>(activeBudget.stages[0]?.id ?? "");
  const [batchMoveStageId, setBatchMoveStageId] = useState<string>("");
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  // Virtualization scroll container
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(560);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setViewportHeight(el.clientHeight || 560);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Flatten visible rows respecting stage collapse & quick filter
  const flatRows = useMemo<FlatRow[]>(() => {
    const q = normSearch(quickFilter);
    const rows: FlatRow[] = [];

    function walk(nodes: ComputedStage[]) {
      for (const st of nodes) {
        const isCollapsed = collapsedStages.has(st.stage.id);

        const matchingItems = st.items.filter((ci) => {
          if (statusFilter === "MISSING" && ci.effectiveUnitPrice !== null) return false;
          if (statusFilter === "MEMORY" && (!ci.item.memoryLines || ci.item.memoryLines.length === 0)) {
            return false;
          }
          if (!q) return true;
          return (
            normSearch(ci.item.code).includes(q) ||
            normSearch(ci.item.description).includes(q) ||
            normSearch(ci.item.source_key).includes(q)
          );
        });

        const hasFilter = q.length > 0 || statusFilter !== "ALL";
        if (hasFilter && matchingItems.length === 0 && st.children.length === 0) {
          continue;
        }

        rows.push({ type: "stage", computed: st });
        if (!isCollapsed) {
          for (const ci of matchingItems) {
            rows.push({ type: "item", computed: ci, stage: st.stage });
          }
          walk(st.children);
        }
      }
    }

    walk(summary.stagesTree);
    return rows;
  }, [summary.stagesTree, collapsedStages, quickFilter, statusFilter]);

  const itemRowsOnly = useMemo(
    () => flatRows.filter((r): r is Extract<FlatRow, { type: "item" }> => r.type === "item"),
    [flatRows]
  );

  const useVirtual = flatRows.length > VIRTUAL_THRESHOLD;
  const startIdx = useVirtual ? Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN) : 0;
  const endIdx = useVirtual
    ? Math.min(flatRows.length, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN)
    : flatRows.length;
  const visibleRows = useVirtual ? flatRows.slice(startIdx, endIdx) : flatRows;
  const topSpacerHeight = useVirtual ? startIdx * ROW_HEIGHT : 0;
  const bottomSpacerHeight = useVirtual ? Math.max(0, (flatRows.length - endIdx) * ROW_HEIGHT) : 0;

  // Stage actions
  const toggleStageCollapse = (stageId: string) => {
    setCollapsedStages((prev) => {
      const next = new Set(prev);
      if (next.has(stageId)) next.delete(stageId);
      else next.add(stageId);
      return next;
    });
  };

  const toggleAllStages = () => {
    if (collapsedStages.size > 0) {
      setCollapsedStages(new Set());
    } else {
      setCollapsedStages(new Set(activeBudget.stages.map((s) => s.id)));
    }
  };

  const handleAddStage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStageName.trim()) return;
    const parentId = newStageParentId || null;
    const siblings = activeBudget.stages.filter((s) => s.parentId === parentId);
    const nextStage: BudgetStage = {
      id: `st-${Date.now()}`,
      parentId,
      name: newStageName.trim(),
      order: siblings.length + 1,
      items: [],
    };
    commitStages([...activeBudget.stages, nextStage]);
    setNewStageName("");
    setNewStageParentId("");
    setShowStageModal(false);
    showToast(`Etapa "${nextStage.name}" criada.`);
  };

  const executeDeleteStage = (stageId: string, name: string) => {
    const toRemove = new Set<string>([stageId]);
    let added = true;
    while (added) {
      added = false;
      for (const s of activeBudget.stages) {
        if (s.parentId && toRemove.has(s.parentId) && !toRemove.has(s.id)) {
          toRemove.add(s.id);
          added = true;
        }
      }
    }
    commitStages(activeBudget.stages.filter((s) => !toRemove.has(s.id)));
    showToast(`Etapa "${name}" removida (Ctrl+Z para desfazer).`);
  };

  // Inline item update
  const updateItemField = (
    stageId: string,
    itemId: string,
    patch: Partial<BudgetLineItem>
  ) => {
    const nextStages = activeBudget.stages.map((st) =>
      st.id === stageId
        ? {
            ...st,
            items: st.items.map((it) => (it.id === itemId ? { ...it, ...patch } : it)),
          }
        : st
    );
    commitStages(nextStages);
  };

  const startEdit = (stageId: string, item: BudgetLineItem, field: EditableField) => {
    if (!canWriteBudget) return;
    let initial = "";
    if (field === "description") initial = item.description;
    else if (field === "unit") initial = item.unit;
    else if (field === "quantity") initial = item.quantity.replace(".", ",");
    else if (field === "manualUnitPrice") initial = (item.manualUnitPrice ?? item.baseUnitPrice ?? "").replace(".", ",");
    setEditingCell({ stageId, itemId: item.id, field, value: initial });
  };

  const commitInlineEdit = (moveDir?: "down" | "up" | "next" | "prev") => {
    if (!editingCell) return;
    const { stageId, itemId, field, value } = editingCell;
    const trimmed = value.trim();

    if (field === "description" && trimmed) {
      updateItemField(stageId, itemId, { description: trimmed });
    } else if (field === "unit" && trimmed) {
      updateItemField(stageId, itemId, { unit: trimmed.toUpperCase() });
    } else if (field === "quantity") {
      const dec = parsePtBrDecimal(trimmed);
      if (dec !== null && dec.gte(0)) {
        updateItemField(stageId, itemId, { quantity: dec.toFixed(Math.min(rounding.quantityDecimals, 4)) });
      }
    } else if (field === "manualUnitPrice") {
      const targetStage = activeBudget.stages.find((s) => s.id === stageId);
      const targetItem = targetStage?.items.find((x) => x.id === itemId);
      if (targetItem) {
        if (trimmed === "") {
          if (targetItem.manualUnitPrice !== null) {
            const restored = restoreOfficialPrice(targetItem, {
              changedBy: currentUserEmail || "usuario@local",
            });
            updateItemField(stageId, itemId, {
              manualUnitPrice: restored.manualUnitPrice,
              priceHistory: restored.priceHistory,
            });
          }
        } else {
          const dec = parsePtBrDecimal(trimmed);
          if (dec !== null && dec.gte(0)) {
            const formatted = dec.toFixed(rounding.unitPriceDecimals);
            if (formatted !== targetItem.manualUnitPrice) {
              const updated = applyManualPriceChange(targetItem, {
                newPrice: formatted,
                changedBy: currentUserEmail || "usuario@local",
                justification: "Alteração direta na Planilha EAP",
                referenceSource: "Ajuste manual na planilha",
              });
              updateItemField(stageId, itemId, {
                manualUnitPrice: updated.manualUnitPrice,
                priceHistory: updated.priceHistory,
              });
            }
          }
        }
      }
    }

    if (!moveDir) {
      setEditingCell(null);
      return;
    }

    const rowIdx = itemRowsOnly.findIndex((r) => r.computed.item.id === itemId);
    const fieldIdx = EDITABLE_FIELDS.indexOf(field);

    if (moveDir === "down" || moveDir === "up") {
      const nextRowIdx = moveDir === "down" ? rowIdx + 1 : rowIdx - 1;
      if (nextRowIdx >= 0 && nextRowIdx < itemRowsOnly.length) {
        const targetRow = itemRowsOnly[nextRowIdx];
        startEdit(targetRow.stage.id, targetRow.computed.item, field);
        return;
      }
    } else if (moveDir === "next" || moveDir === "prev") {
      let nextFieldIdx = moveDir === "next" ? fieldIdx + 1 : fieldIdx - 1;
      let nextRowIdx = rowIdx;
      if (nextFieldIdx >= EDITABLE_FIELDS.length) {
        nextFieldIdx = 0;
        nextRowIdx += 1;
      } else if (nextFieldIdx < 0) {
        nextFieldIdx = EDITABLE_FIELDS.length - 1;
        nextRowIdx -= 1;
      }
      if (nextRowIdx >= 0 && nextRowIdx < itemRowsOnly.length) {
        const targetRow = itemRowsOnly[nextRowIdx];
        startEdit(targetRow.stage.id, targetRow.computed.item, EDITABLE_FIELDS[nextFieldIdx]);
        return;
      }
    }
    setEditingCell(null);
  };

  const handleEditKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setEditingCell(null);
    } else if (e.key === "Enter") {
      e.preventDefault();
      commitInlineEdit("down");
    } else if (e.key === "Tab") {
      e.preventDefault();
      commitInlineEdit(e.shiftKey ? "prev" : "next");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      commitInlineEdit("down");
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      commitInlineEdit("up");
    }
  };

  // Multi-select & batch actions
  const toggleSelect = (itemId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    if (selectedIds.size === itemRowsOnly.length && itemRowsOnly.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(itemRowsOnly.map((r) => r.computed.item.id)));
    }
  };

  const handleBatchBdi = (useDiff: boolean) => {
    const nextStages = activeBudget.stages.map((st) => ({
      ...st,
      items: st.items.map((it) =>
        selectedIds.has(it.id) ? { ...it, useDifferentiatedBdi: useDiff } : it
      ),
    }));
    commitStages(nextStages);
    showToast(
      `BDI ${useDiff ? "Diferenciado" : "Padrão"} aplicado a ${selectedIds.size} item(ns).`
    );
  };

  const handleDeleteStage = (stageId: string, name: string) => {
    setConfirmState({
      title: "Excluir etapa",
      message: `Excluir a etapa "${name}" e todos os seus itens e subetapas?`,
      confirmLabel: "Excluir etapa",
      tone: "danger",
      onConfirm: () => executeDeleteStage(stageId, name),
    });
  };

  const handleBatchDelete = () => {
    const count = selectedIds.size;
    setConfirmState({
      title: "Excluir itens selecionados",
      message: `Excluir ${count} item(ns) selecionado(s)?`,
      confirmLabel: "Excluir itens",
      tone: "danger",
      onConfirm: () => {
        const nextStages = activeBudget.stages.map((st) => ({
          ...st,
          items: st.items.filter((it) => !selectedIds.has(it.id)),
        }));
        commitStages(nextStages);
        setSelectedIds(new Set());
        showToast("Itens excluídos (Ctrl+Z para desfazer).");
      },
    });
  };

  const handleBatchMove = () => {
    if (!batchMoveStageId) return;
    const moving: BudgetLineItem[] = [];
    const stripped = activeBudget.stages.map((st) => {
      const keep: BudgetLineItem[] = [];
      for (const it of st.items) {
        if (selectedIds.has(it.id)) moving.push(it);
        else keep.push(it);
      }
      return { ...st, items: keep };
    });
    const nextStages = stripped.map((st) =>
      st.id === batchMoveStageId ? { ...st, items: [...st.items, ...moving] } : st
    );
    commitStages(nextStages);
    setSelectedIds(new Set());
    setBatchMoveStageId("");
    showToast(`${moving.length} item(ns) movido(s).`);
  };

  const handleCopySelectedTsv = () => {
    const rowsToCopy = itemRowsOnly.filter((r) =>
      selectedIds.size > 0 ? selectedIds.has(r.computed.item.id) : true
    );
    const header = "Item	Fonte	Código	Descrição	Unid.	Qtd.	Unit. s/ BDI	Unit. c/ BDI	Total c/ BDI";
    const lines = rowsToCopy.map((r) => {
      const c = r.computed;
      return [
        c.itemCodePath,
        c.item.source_key.toUpperCase(),
        c.item.code,
        c.item.description,
        c.item.unit,
        c.item.quantity,
        c.effectiveUnitPrice ? c.effectiveUnitPrice.toFixed(rounding.unitPriceDecimals) : "",
        c.unitPriceWithBdi ? c.unitPriceWithBdi.toFixed(rounding.unitPriceDecimals) : "",
        c.totalWithBdi.toFixed(rounding.totalDecimals),
      ].join("	");
    });
    navigator.clipboard?.writeText([header, ...lines].join("\n"));
    showToast(`${rowsToCopy.length} linha(s) copiadas em formato Excel (TSV).`);
  };

  const handlePasteTsv = () => {
    const targetStageId = pasteStageId || activeBudget.stages[0]?.id;
    if (!targetStageId || !pasteText.trim()) return;
    const rawLines = pasteText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const newItems: BudgetLineItem[] = [];
    rawLines.forEach((line, idx) => {
      const cols = line.split("	").map((c) => c.trim());
      if (cols.length === 0) return;
      // Support: [description, unit, qty, price] OR [code, description, unit, qty, price]
      let code = `COL-${Date.now().toString().slice(-4)}-${idx + 1}`;
      let description = cols[0];
      let unit = "UN";
      let quantity = "1.00";
      let price: string | null = null;

      if (cols.length >= 5) {
        code = cols[0] || code;
        description = cols[1] || description;
        unit = (cols[2] || "UN").toUpperCase();
        quantity = tryDecimal(cols[3])?.toFixed(2) ?? "1.00";
        price = tryDecimal(cols[4])?.toFixed(2) ?? null;
      } else if (cols.length >= 2) {
        unit = (cols[1] || "UN").toUpperCase();
        if (cols[2]) quantity = tryDecimal(cols[2])?.toFixed(2) ?? "1.00";
        if (cols[3]) price = tryDecimal(cols[3])?.toFixed(2) ?? null;
      }

      newItems.push({
        id: `it-paste-${Date.now()}-${idx}`,
        code,
        kind: "COMPOSICAO",
        description,
        unit,
        quantity,
        source_key: "base_propria",
        reference_key: "PROPRIA|BR|ALL",
        region: activeBudget.defaultRegion,
        regime: activeBudget.defaultRegime,
        baseUnitPrice: price,
        priceStatus: price !== null ? (d(price).isZero() ? "PUBLISHED_ZERO" : "AVAILABLE") : "MISSING",
        manualUnitPrice: price,
        useDifferentiatedBdi: false,
        category: "SERVICO",
      });
    });

    if (newItems.length > 0) {
      const nextStages = activeBudget.stages.map((st) =>
        st.id === targetStageId ? { ...st, items: [...st.items, ...newItems] } : st
      );
      commitStages(nextStages);
      showToast(`${newItems.length} item(ns) colados na planilha.`);
    }
    setPasteText("");
    setShowPasteModal(false);
  };

  // Catalog search results (paginated for huge catalogs)
  const selectedSearchBase = useMemo(
    () => bases.find((b) => b.source_key === searchBaseKey) ?? bases[0],
    [bases, searchBaseKey]
  );

  const openCatalogModal = (mode: "insert" | "swap", stageId: string, swapItemId?: string) => {
    setSearchBaseKey(activeBudget.defaultSourceKey);
    const b = bases.find((x) => x.source_key === activeBudget.defaultSourceKey) ?? bases[0];
    setSearchRefKey(
      b?.references.some((r) => r.reference_key === activeBudget.defaultReferenceKey)
        ? activeBudget.defaultReferenceKey
        : b?.references[0]?.reference_key ?? ""
    );
    setSearchRegion(
      b?.regions.includes(activeBudget.defaultRegion)
        ? activeBudget.defaultRegion
        : b?.regions[0] ?? "CE"
    );
    setSearchRegime(activeBudget.defaultRegime);
    setSearchQuery("");
    setCatalogPage(1);
    setCatalogModal({ mode, stageId, swapItemId });
  };

  const cloudAccessToken = saas.cloudSession?.accessToken ?? null;
  const isCloudSinapiActive = Boolean(
    catalogModal &&
      apiConfig.enabled &&
      apiConfig.baseUrl &&
      cloudAccessToken &&
      searchBaseKey === "sinapi" &&
      searchRefKey === SINAPI_REF_2026_11
  );
  const [cloudMatches, setCloudMatches] = useState<
    Array<{
      code: string;
      description: string;
      unit: string;
      category: string;
      price: string | null;
      status: PriceStatus;
    }> | null
  >(null);
  const [cloudLoading, setCloudLoading] = useState(false);

  useEffect(() => {
    if (!isCloudSinapiActive || !cloudAccessToken) {
      setCloudMatches(null);
      setCloudLoading(false);
      return;
    }
    let cancelled = false;
    setCloudLoading(true);
    const timer = setTimeout(async () => {
      try {
        if (searchKind === "COMPOSICAO") {
          const rows = await apiSearchCompositions(
            apiConfig.baseUrl,
            "sinapi",
            {
              reference_key: searchRefKey,
              region: searchRegion,
              regime: searchRegime,
              q: searchQuery,
              limit: 80,
            },
            cloudAccessToken
          );
          if (!cancelled) {
            setCloudMatches(
              rows.map((r) => ({
                code: r.code,
                description: r.description,
                unit: r.unit,
                category: r.category ?? "SERVICO",
                price: r.base_unit_cost,
                status: normalizePriceStatus(r.price_status, r.base_unit_cost),
              }))
            );
          }
        } else {
          const rows = await apiSearchItems(
            apiConfig.baseUrl,
            "sinapi",
            {
              reference_key: searchRefKey,
              region: searchRegion,
              regime: searchRegime,
              q: searchQuery,
              limit: 80,
            },
            cloudAccessToken
          );
          if (!cancelled) {
            setCloudMatches(
              rows.map((r) => ({
                code: r.code,
                description: r.description,
                unit: r.unit,
                category: String(r.category ?? "MATERIAL"),
                price: r.unit_price,
                status: normalizePriceStatus(r.price_status, r.unit_price),
              }))
            );
          }
        }
      } catch {
        if (!cancelled) setCloudMatches(null);
      } finally {
        if (!cancelled) setCloudLoading(false);
      }
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isCloudSinapiActive, cloudAccessToken, apiConfig.baseUrl, searchKind, searchRefKey, searchRegion, searchRegime, searchQuery]);

  const localCatalogAllMatches = useMemo(() => {
    if (!catalogModal || !selectedSearchBase) return [];
    const q = normSearch(searchQuery);

    if (searchKind === "COMPOSICAO") {
      const priceMap = new Map<string, { price: string | null; status: PriceStatus }>();
      for (const cp of selectedSearchBase.composition_prices) {
        if (
          cp.reference_key === searchRefKey &&
          cp.region === searchRegion &&
          cp.regime === searchRegime
        ) {
          priceMap.set(cp.code, {
            price: cp.base_unit_cost,
            status: normalizePriceStatus(cp.price_status, cp.base_unit_cost),
          });
        }
      }
      return selectedSearchBase.compositions
        .filter((c) => {
          if (c.reference_key !== searchRefKey) return false;
          if (!q) return true;
          return normSearch(c.code).includes(q) || c.description_norm.includes(q);
        })
        .map((c) => {
          const p = priceMap.get(c.code);
          return {
            code: c.code,
            description: c.description,
            unit: c.unit,
            category: c.category ?? "SERVICO",
            price: p?.price ?? null,
            status: p?.status ?? ("MISSING" as PriceStatus),
          };
        });
    } else {
      const priceMap = new Map<string, { price: string | null; status: PriceStatus }>();
      for (const ip of selectedSearchBase.item_prices) {
        if (
          ip.reference_key === searchRefKey &&
          ip.region === searchRegion &&
          ip.regime === searchRegime
        ) {
          priceMap.set(ip.code, {
            price: ip.unit_price,
            status: normalizePriceStatus(ip.price_status, ip.unit_price),
          });
        }
      }
      return selectedSearchBase.items
        .filter((it) => {
          if (it.reference_key !== searchRefKey) return false;
          if (!q) return true;
          return normSearch(it.code).includes(q) || it.description_norm.includes(q);
        })
        .map((it) => {
          const p = priceMap.get(it.code);
          return {
            code: it.code,
            description: it.description,
            unit: it.unit,
            category: String(it.category ?? "MATERIAL"),
            price: p?.price ?? null,
            status: p?.status ?? ("MISSING" as PriceStatus),
          };
        });
    }
  }, [catalogModal, selectedSearchBase, searchKind, searchRefKey, searchRegion, searchRegime, searchQuery]);

  const catalogAllMatches = isCloudSinapiActive && cloudMatches !== null ? cloudMatches : localCatalogAllMatches;
    const totalCatalogPages = Math.max(1, Math.ceil(catalogAllMatches.length / CATALOG_PAGE_SIZE));
  const catalogPageItems = useMemo(() => {
    const start = (catalogPage - 1) * CATALOG_PAGE_SIZE;
    return catalogAllMatches.slice(start, start + CATALOG_PAGE_SIZE);
  }, [catalogAllMatches, catalogPage]);

  const handleSelectCatalogEntry = (entry: (typeof catalogAllMatches)[number]) => {
    if (!catalogModal || !selectedSearchBase) return;

    if (catalogModal.mode === "swap" && catalogModal.swapItemId) {
      const nextStages = activeBudget.stages.map((st) =>
        st.id === catalogModal.stageId
          ? {
              ...st,
              items: st.items.map((it) =>
                it.id === catalogModal.swapItemId
                  ? swapItemSource(it, {
                      source_key: selectedSearchBase.source_key,
                      reference_key: searchRefKey,
                      region: searchRegion,
                      regime: searchRegime,
                      kind: searchKind,
                      code: entry.code,
                      description: entry.description,
                      unit: entry.unit,
                      baseUnitPrice: entry.price,
                      priceStatus: entry.status,
                      category: entry.category,
                    })
                  : it
              ),
            }
          : st
      );
      commitStages(nextStages);
      setCatalogModal(null);
      showToast(`Item substituído por ${selectedSearchBase.source_key.toUpperCase()} ${entry.code}.`);
      return;
    }

    const newItem: BudgetLineItem = {
      id: `it-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      code: entry.code,
      kind: searchKind,
      description: entry.description,
      unit: entry.unit,
      quantity: "1.00",
      source_key: selectedSearchBase.source_key,
      reference_key: searchRefKey,
      region: searchRegion,
      regime: searchRegime,
      baseUnitPrice: entry.price,
      priceStatus: entry.status,
      manualUnitPrice: null,
      useDifferentiatedBdi: false,
      category: entry.category,
    };

    const nextStages = activeBudget.stages.map((st) =>
      st.id === catalogModal.stageId ? { ...st, items: [...st.items, newItem] } : st
    );
    commitStages(nextStages);
    showToast(`Item ${entry.code} inserido.`);
  };

  const handleSaveMemory = (
    stageId: string,
    itemId: string,
    updated: { memoryLines: MemoryLine[]; memorialDescritivo: string; quantity?: string }
  ) => {
    const patch: Partial<BudgetLineItem> = {
      memoryLines: updated.memoryLines,
      memorialDescritivo: updated.memorialDescritivo,
    };
    if (updated.quantity !== undefined) {
      patch.quantity = updated.quantity;
    }
    updateItemField(stageId, itemId, patch);
    showToast("Memória de cálculo e memorial descritivo salvos.");
  };

  const handleBudgetReplace = (next: Budget) => {
    setHistory((prev) => pushHistory(prev, next.stages));
    updateBudget(next);
  };

  const activeDiscountsCount = Object.values(activeBudget.groupDiscounts ?? {}).filter((v) => {
    const dec = tryDecimal(v);
    return dec !== null && dec.gt(0);
  }).length;

  return (
    <div className="space-y-4">
      {/* Toast */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white shadow-xl">
          {toast}
        </div>
      )}

      {/* Top Engineering Header & KPI Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-bold text-slate-900">Planilha Orçamentária (EAP)</h1>
            <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
              {activeBudget.defaultSourceKey.toUpperCase()} • {activeBudget.defaultReferenceKey.split("|")[0]} • {activeBudget.defaultRegion}
            </span>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
              {activeBudget.defaultRegime === "DESONERADA" ? "Desonerada" : "Não Desonerada"}
            </span>
            {activeDiscountsCount > 0 && (
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                {activeDiscountsCount} desconto(s) por grupo ativo(s)
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Clique para editar inline • Enter/Tab/Setas navegam na grade • Ctrl+Z / Ctrl+Y desfazem/refazem
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-right">
          <div className="rounded-xl bg-slate-50 px-3 py-1.5">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Custo Direto (s/ BDI)</div>
            <div className="font-mono text-sm font-bold text-slate-800">
              {formatBRL(summary.totalWithoutBdi)}
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 px-3 py-1.5">
            <div className="text-[10px] font-semibold uppercase text-slate-500">BDI ({activeBudget.bdiPadrao}%)</div>
            <div className="font-mono text-sm font-bold text-slate-800">
              {formatBRL(summary.totalBdi)}
            </div>
          </div>
          <div className="rounded-xl bg-blue-600 px-3.5 py-1.5 text-white">
            <div className="text-[10px] font-semibold uppercase text-white">Preço Global (c/ BDI)</div>
            <div className="font-mono text-base font-bold">
              {formatBRL(summary.totalWithBdi)}
            </div>
          </div>
        </div>
      </div>

      {/* Professional Engineering Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Undo / Redo */}
          <button
            onClick={handleUndo}
            disabled={history.past.length === 0}
            title="Desfazer (Ctrl+Z)"
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            <Undo2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Desfazer</span>
            {history.past.length > 0 && (
              <span className="rounded bg-slate-100 px-1 text-[10px]">{history.past.length}</span>
            )}
          </button>
          <button
            onClick={handleRedo}
            disabled={history.future.length === 0}
            title="Refazer (Ctrl+Y)"
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            <Redo2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Refazer</span>
          </button>

          <div className="mx-1 h-5 w-px bg-slate-200" />

          <button
            onClick={() => setShowStageModal(true)}
            className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            Nova Etapa
          </button>

          <button
            onClick={() => setShowSwapBaseModal(true)}
            className="flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Trocar Data-Base
          </button>

          <button
            onClick={() => setShowRevisionsModal(true)}
            className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            <History className="h-3.5 w-3.5" />
            Revisões ({activeBudget.revisions?.length ?? 0})
          </button>

          <button
            onClick={() => setShowRoundingModal(true)}
            className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            title="Arredondamento, Casas Decimais e Descontos por Grupo"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Arredondamento & Descontos</span>
          </button>

          <button
            onClick={handleCopySelectedTsv}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            title="Copiar linhas em formato TSV para Excel"
          >
            <ClipboardCopy className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">Copiar TSV</span>
          </button>

          <button
            onClick={() => {
              setPasteStageId(activeBudget.stages[0]?.id ?? "");
              setShowPasteModal(true);
            }}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            title="Colar bloco de itens do Excel (TSV)"
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">Colar Bloco</span>
          </button>

          <button
            onClick={() => setShowImportExcelModal(true)}
            className="flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
            title="Importar planilha Excel / CSV (Padrão CAIXA & SINAPI)"
          >
            <FileUp className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Importar Excel</span>
          </button>

          <button
            onClick={() => setActiveTab("integridade")}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
              integrityReport.blockerCount > 0
                ? "border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100"
                : integrityReport.warningCount > 0
                  ? "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100"
                  : "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
            }`}
            title="Abrir Painel de Integridade do Orçamento (10 verificações)"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>
              Integridade {integrityReport.score}%
              {integrityReport.blockerCount > 0
                ? ` • ${integrityReport.blockerCount} bloq.`
                : integrityReport.warningCount > 0
                  ? ` • ${integrityReport.warningCount} alert.`
                  : " • OK"}
            </span>
          </button>

          <button
            onClick={() => setActiveTab("relatorios")}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            title="Auditoria Pré-Licitação (CAIXA / TCU) e Exportação PDF/Excel"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-brand-600" />
            <span className="hidden xl:inline">Auditoria Edital</span>
          </button>
        </div>

        {/* Search & Filter */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={quickFilter}
              onChange={(e) => setQuickFilter(e.target.value)}
              placeholder="Filtrar código ou descrição..."
              className="w-48 rounded-lg border border-slate-200 py-1.5 pl-8 pr-3 text-xs focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-semibold">
            <button
              onClick={() => setStatusFilter("ALL")}
              className={`rounded-md px-2 py-1 ${
                statusFilter === "ALL" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
              }`}
            >
              Todos
            </button>
            <button
              onClick={() => setStatusFilter("MISSING")}
              className={`rounded-md px-2 py-1 ${
                statusFilter === "MISSING" ? "bg-white text-amber-800 shadow-sm" : "text-slate-600"
              }`}
            >
              Sem Preço ({summary.missingPriceCount})
            </button>
            <button
              onClick={() => setStatusFilter("MEMORY")}
              className={`rounded-md px-2 py-1 ${
                statusFilter === "MEMORY" ? "bg-white text-blue-700 shadow-sm" : "text-slate-600"
              }`}
            >
              c/ Memória
            </button>
          </div>
          <button
            onClick={toggleAllStages}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            title="Expandir ou recolher todas as etapas"
          >
            <Layers className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => setDenseMode((v) => !v)}
            className={`rounded-lg border px-2 py-1.5 text-[11px] font-semibold ${
              denseMode
                ? "border-blue-200 bg-blue-50 text-blue-700"
                : "border-slate-200 bg-white text-slate-600"
            }`}
            title="Alternar densidade da grade"
          >
            {denseMode ? "Denso" : "Conforto"}
          </button>
        </div>
      </div>

      {/* Batch Action Bar when items are selected */}
      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-xs">
          <div className="flex items-center gap-2 font-semibold text-blue-900">
            <CheckSquare className="h-4 w-4 text-blue-600" />
            <span>{selectedIds.size} item(ns) selecionado(s)</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => handleBatchBdi(false)}
              className="rounded-lg bg-white px-2.5 py-1 font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
            >
              BDI Padrão ({activeBudget.bdiPadrao}%)
            </button>
            <button
              onClick={() => handleBatchBdi(true)}
              className="rounded-lg bg-white px-2.5 py-1 font-semibold text-indigo-700 shadow-sm hover:bg-indigo-50"
            >
              BDI Diferenciado ({activeBudget.bdiDiferenciado}%)
            </button>
            <div className="flex items-center gap-1">
              <select
                value={batchMoveStageId}
                onChange={(e) => setBatchMoveStageId(e.target.value)}
                className="rounded-lg border border-blue-200 bg-white px-2 py-1 text-xs"
              >
                <option value="">Mover para etapa...</option>
                {activeBudget.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              {batchMoveStageId && (
                <button
                  onClick={handleBatchMove}
                  className="rounded-lg bg-blue-600 px-2.5 py-1 font-semibold text-white hover:bg-blue-700"
                >
                  Mover
                </button>
              )}
            </div>
            <button
              onClick={handleBatchDelete}
              className="flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Excluir
            </button>
            <button
              onClick={() => setSelectedIds(new Set())}
              className="rounded-lg px-2 py-1 text-slate-600 hover:bg-blue-100"
            >
              Limpar
            </button>
          </div>
        </div>
      )}

      {/* Main Spreadsheet Table (Virtualized automatically above 100 rows) */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div
          ref={scrollContainerRef}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          className="max-h-[68vh] overflow-auto"
        >
          <table className="w-full min-w-[1120px] border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-900 text-[11px] font-semibold uppercase tracking-wide text-slate-100">
              <tr>
                <th className="w-8 px-2 py-2.5 text-center">
                  <input
                    type="checkbox"
                    aria-label="Selecionar todos os itens da planilha"
                    checked={itemRowsOnly.length > 0 && selectedIds.size === itemRowsOnly.length}
                    onChange={toggleSelectAllVisible}
                    className="rounded border-slate-500"
                  />
                </th>
                <th className="w-16 px-2 py-2.5">Item</th>
                <th className="w-24 px-2 py-2.5">Fonte / Ref</th>
                <th className="w-24 px-2 py-2.5">Código</th>
                <th className="min-w-[260px] px-2 py-2.5">Descrição do Serviço / Insumo</th>
                <th className="w-14 px-2 py-2.5 text-center">Un.</th>
                <th className="w-28 px-2 py-2.5 text-right">Quant.</th>
                <th className="w-32 px-2 py-2.5 text-right">Unit. s/ BDI</th>
                <th className="w-16 px-2 py-2.5 text-center">BDI</th>
                <th className="w-28 px-2 py-2.5 text-right">Unit. c/ BDI</th>
                <th className="w-32 px-2 py-2.5 text-right">Total c/ BDI</th>
                <th className="w-14 px-2 py-2.5 text-right">Peso</th>
                <th className="w-28 px-2 py-2.5 text-center">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {topSpacerHeight > 0 && (
                <tr style={{ height: topSpacerHeight }}>
                  <td colSpan={13} />
                </tr>
              )}

              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={13} className="px-6 py-10 text-center text-slate-500">
                    <Filter className="mx-auto mb-2 h-6 w-6 text-slate-300" />
                    Nenhum item encontrado com os filtros atuais.
                  </td>
                </tr>
              ) : (
                visibleRows.map((row) => {
                  if (row.type === "stage") {
                    const st = row.computed;
                    const isCollapsed = collapsedStages.has(st.stage.id);
                    return (
                      <tr
                        key={`stage-${st.stage.id}`}
                        className={
                          st.depth === 0
                            ? "bg-slate-100/95 font-bold text-slate-900"
                            : "bg-slate-50 font-semibold text-slate-800"
                        }
                      >
                        <td className="px-2 py-2 text-center">
                          <button
                            onClick={() => toggleStageCollapse(st.stage.id)}
                            aria-label={isCollapsed ? `Expandir etapa ${st.stage.name}` : `Recolher etapa ${st.stage.name}`}
                              className="rounded p-0.5 text-slate-600 hover:bg-slate-200"
                          >
                            {isCollapsed ? (
                              <ChevronRight className="h-4 w-4" />
                            ) : (
                              <ChevronDown className="h-4 w-4" />
                            )}
                          </button>
                        </td>
                        <td className="px-2 py-2 font-mono">{st.codePath}</td>
                        <td colSpan={8} className="px-2 py-2">
                          <div className="flex items-center gap-2">
                            <span style={{ paddingLeft: `${st.depth * 14}px` }}>
                              {st.stage.name}
                            </span>
                            <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                              {st.items.length} item(ns)
                            </span>
                            {st.missingPriceCount > 0 && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                {st.missingPriceCount} sem preço
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-2 text-right font-mono font-bold text-slate-900">
                          {formatBRL(st.subtotalWithBdi)}
                        </td>
                        <td className="px-2 py-2 text-right font-mono text-[11px] text-slate-600">
                          {formatPercent(st.weightPercent)}
                        </td>
                        <td className="px-2 py-2 text-center">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              onClick={() => openCatalogModal("insert", st.stage.id)}
                              className="flex items-center gap-0.5 rounded bg-blue-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-blue-700"
                              title="Inserir item nesta etapa"
                            >
                              <Plus className="h-3 w-3" />
                              Item
                            </button>
                            <button
                              onClick={() => handleDeleteStage(st.stage.id, st.stage.name)}
                              className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                              title="Excluir etapa"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  // Item Row
                  const ci = row.computed;
                  const it = ci.item;
                  const isSelected = selectedIds.has(it.id);
                  const padY = denseMode ? "py-1.5" : "py-2.5";
                  const isEditing = (field: EditableField) =>
                    editingCell?.itemId === it.id && editingCell.field === field;

                  const memCount = it.memoryLines?.length ?? 0;
                  const hasMemorial = Boolean(it.memorialDescritivo?.trim());

                  return (
                    <tr
                      key={`item-${it.id}`}
                      className={`transition-colors ${
                        isSelected
                          ? "bg-blue-50/70"
                          : ci.effectiveUnitPrice === null
                          ? "bg-amber-50/35 hover:bg-amber-50/60"
                          : "hover:bg-slate-50"
                      }`}
                    >
                      <td className={`px-2 ${padY} text-center`}>
                        <input
                          type="checkbox"
                          aria-label={`Selecionar item ${it.code || it.description}`}
                          checked={isSelected}
                          onChange={() => toggleSelect(it.id)}
                          className="rounded border-slate-300 text-blue-600"
                        />
                      </td>
                      <td className={`px-2 ${padY} font-mono text-[11px] text-slate-500`}>
                        {ci.itemCodePath}
                      </td>
                      <td className={`px-2 ${padY}`}>
                        <span className="inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                          {it.source_key}
                        </span>
                        <div className="text-[10px] text-slate-600 dark:text-slate-300">
                          {it.reference_key.split("|")[0]} • {it.region}
                        </div>
                      </td>
                      <td className={`px-2 ${padY} font-mono font-semibold text-slate-800`}>
                        {it.code}
                      </td>

                      {/* Editable Description */}
                      <td
                        className={`max-w-md px-2 ${padY} cursor-text`}
                        onClick={() => !isEditing("description") && startEdit(row.stage.id, it, "description")}
                      >
                        {isEditing("description") ? (
                          <input
                            autoFocus
                            type="text"
                            value={editingCell!.value}
                            onChange={(e) =>
                              setEditingCell((c) => (c ? { ...c, value: e.target.value } : null))
                            }
                            onBlur={() => commitInlineEdit()}
                            onKeyDown={handleEditKeyDown}
                            className="w-full rounded border border-blue-500 bg-white px-2 py-0.5 text-xs focus:outline-none"
                          />
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <span className="line-clamp-2 text-slate-800" title={it.description}>
                              {it.description}
                            </span>
                            {memCount > 0 && (
                              <span
                                title={`${memCount} linha(s) na Memória de Cálculo`}
                                className="shrink-0 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-700"
                              >
                                MC:{memCount}
                              </span>
                            )}
                            {hasMemorial && (
                              <span
                                title="Possui Memorial Descritivo"
                                className="shrink-0 rounded bg-emerald-100 px-1 py-0.5 text-[10px] font-bold text-emerald-700"
                              >
                                MD
                              </span>
                            )}
                            {ci.discountPercent.gt(0) && (
                              <span
                                title={`Desconto aplicado: ${ci.discountPercent.toFixed(2)}%`}
                                className="shrink-0 rounded bg-teal-100 px-1 py-0.5 text-[10px] font-bold text-teal-800"
                              >
                                -{ci.discountPercent.toFixed(1)}%
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Editable Unit */}
                      <td
                        className={`px-2 ${padY} cursor-text text-center font-mono text-slate-600`}
                        onClick={() => !isEditing("unit") && startEdit(row.stage.id, it, "unit")}
                      >
                        {isEditing("unit") ? (
                          <input
                            autoFocus
                            type="text"
                            value={editingCell!.value}
                            onChange={(e) =>
                              setEditingCell((c) => (c ? { ...c, value: e.target.value } : null))
                            }
                            onBlur={() => commitInlineEdit()}
                            onKeyDown={handleEditKeyDown}
                            className="w-14 rounded border border-blue-500 bg-white px-1 py-0.5 text-center font-mono text-xs focus:outline-none"
                          />
                        ) : (
                          it.unit
                        )}
                      </td>

                      {/* Editable Quantity */}
                      <td
                        className={`px-2 ${padY} cursor-text text-right font-mono font-semibold text-slate-900`}
                        onClick={() => !isEditing("quantity") && startEdit(row.stage.id, it, "quantity")}
                      >
                        {isEditing("quantity") ? (
                          <input
                            autoFocus
                            type="text"
                            value={editingCell!.value}
                            onChange={(e) =>
                              setEditingCell((c) => (c ? { ...c, value: e.target.value } : null))
                            }
                            onBlur={() => commitInlineEdit()}
                            onKeyDown={handleEditKeyDown}
                            className="w-24 rounded border border-blue-500 bg-white px-1.5 py-0.5 text-right font-mono text-xs focus:outline-none"
                          />
                        ) : (
                          formatNumber(it.quantity, Math.min(rounding.quantityDecimals, 2))
                        )}
                      </td>

                      {/* Editable Unit Price */}
                      <td
                        className={`px-2 ${padY} cursor-text text-right font-mono`}
                        onClick={() =>
                          !isEditing("manualUnitPrice") &&
                          startEdit(row.stage.id, it, "manualUnitPrice")
                        }
                        title="Clique para informar preço manual (deixe vazio para voltar ao preço da base)"
                      >
                        {isEditing("manualUnitPrice") ? (
                          <input
                            autoFocus
                            type="text"
                            value={editingCell!.value}
                            onChange={(e) =>
                              setEditingCell((c) => (c ? { ...c, value: e.target.value } : null))
                            }
                            onBlur={() => commitInlineEdit()}
                            onKeyDown={handleEditKeyDown}
                            className="w-24 rounded border border-blue-500 bg-white px-1.5 py-0.5 text-right font-mono text-xs focus:outline-none"
                          />
                        ) : (
                          <PriceDisplay
                            price={ci.effectiveUnitPrice?.toFixed(rounding.unitPriceDecimals) ?? null}
                            priceStatus={ci.effectivePriceStatus}
                            isManual={ci.isManualPrice}
                            compact
                          />
                        )}
                      </td>

                      {/* BDI Toggle */}
                      <td className={`px-2 ${padY} text-center`}>
                        <button
                          onClick={() =>
                            updateItemField(row.stage.id, it.id, {
                              useDifferentiatedBdi: !it.useDifferentiatedBdi,
                            })
                          }
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            it.useDifferentiatedBdi
                              ? "bg-indigo-100 text-indigo-800"
                              : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                          }`}
                          title="Alternar entre BDI Padrão e BDI Diferenciado"
                        >
                          {it.useDifferentiatedBdi ? "Dif." : "Pad."}
                        </button>
                      </td>

                      <td className={`px-2 ${padY} text-right font-mono text-slate-700`}>
                        {ci.unitPriceWithBdi !== null
                          ? formatBRL(ci.unitPriceWithBdi)
                          : "—"}
                      </td>
                      <td className={`px-2 ${padY} text-right font-mono font-bold text-slate-900`}>
                        {formatBRL(ci.totalWithBdi)}
                      </td>
                      <td className={`px-2 ${padY} text-right font-mono text-[11px] text-slate-500`}>
                        {formatPercent(ci.weightPercent)}
                      </td>

                      {/* Row Actions */}
                      <td className={`px-2 ${padY} text-center`}>
                        <div className="flex items-center justify-center gap-1">
                          <button
                            onClick={() =>
                              setMemoryTarget({
                                stageId: row.stage.id,
                                item: it,
                                itemCodePath: ci.itemCodePath,
                              })
                            }
                            className={`rounded p-1 ${
                              memCount > 0 || hasMemorial
                                ? "bg-blue-50 text-blue-700 hover:bg-blue-100"
                                : "text-slate-400 hover:bg-slate-100 hover:text-blue-600"
                            }`}
                            title="Memória de Cálculo e Memorial Descritivo"
                          >
                            {memCount > 0 ? (
                              <Calculator className="h-3.5 w-3.5" />
                            ) : hasMemorial ? (
                              <FileText className="h-3.5 w-3.5" />
                            ) : (
                              <Calculator className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <button
                            onClick={() =>
                              setPriceHistoryTarget({
                                stageId: row.stage.id,
                                stageName: row.stage.name,
                                itemId: it.id,
                              })
                            }
                            className={`rounded p-1 ${
                              ci.isManualPrice || (it.priceHistory && it.priceHistory.length > 0)
                                ? "bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                                : "text-slate-400 hover:bg-slate-100 hover:text-indigo-600"
                            }`}
                            title={
                              ci.isManualPrice
                                ? `Preço manual ativo — clique para ver histórico (${it.priceHistory?.length ?? 0}) ou restaurar oficial`
                                : "Editar preço manual com justificativa e histórico"
                            }
                          >
                            <History className="h-3.5 w-3.5" />
                          </button>
                          <button
                            onClick={() => openCatalogModal("swap", row.stage.id, it.id)}
                            className="rounded p-1 text-slate-400 hover:bg-indigo-50 hover:text-indigo-600"
                            title="Trocar item/fonte no catálogo"
                          >
                            <ArrowRightLeft className="h-3.5 w-3.5" />
                          </button>
                          <button
                            onClick={() => {
                              const nextStages = activeBudget.stages.map((st) =>
                                st.id === row.stage.id
                                  ? { ...st, items: st.items.filter((x) => x.id !== it.id) }
                                  : st
                              );
                              commitStages(nextStages);
                            }}
                            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            title="Remover item"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}

              {bottomSpacerHeight > 0 && (
                <tr style={{ height: bottomSpacerHeight }}>
                  <td colSpan={13} />
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Footer Info Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2 text-[11px] text-slate-500">
          <div>
            Exibindo <strong>{itemRowsOnly.length}</strong> item(ns) em{" "}
            <strong>{activeBudget.stages.length}</strong> etapa(s)
            {useVirtual && (
              <span className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 font-semibold text-emerald-800">
                Virtualização ativa ({visibleRows.length} linhas no DOM)
              </span>
            )}
          </div>
          <div>
            Arredondamento: <strong>{rounding.mode}</strong> ({rounding.unitPriceDecimals} casas unit. / {rounding.quantityDecimals} casas qtd.) • Custo/m²:{" "}
            <strong className="font-mono text-slate-800">{formatBRL(summary.costPerM2WithBdi)}/m²</strong>
          </div>
        </div>
      </div>

      {/* New Stage Modal */}
      {showStageModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleAddStage}
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Nova Etapa / Subetapa</h3>
              <button
                type="button"
                onClick={() => setShowStageModal(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Nome da Etapa
              </label>
              <input
                autoFocus
                required
                type="text"
                value={newStageName}
                onChange={(e) => setNewStageName(e.target.value)}
                placeholder="Ex: Pintura Externa, Esquadrias, Paisagismo..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Etapa Pai (opcional)
              </label>
              <select
                value={newStageParentId}
                onChange={(e) => setNewStageParentId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
              >
                <option value="">(Nível Principal — Etapa Raiz)</option>
                {activeBudget.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowStageModal(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Criar Etapa
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Paginated Catalog Search / Cross-Source Swap Modal */}
      {catalogModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]">
          <div className="flex max-h-[88vh] w-full max-w-5xl flex-col rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {catalogModal.mode === "swap"
                    ? "Trocar Insumo / Serviço entre Fontes"
                    : "Inserir Item das Bases de Preços"}
                </h3>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <p className="text-xs text-slate-500">
                    Busca paginada em catálogos oficiais (SINAPI 2026-11, SEINFRA, Base Própria).
                  </p>
                  {isCloudSinapiActive ? (
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                      {cloudLoading
                        ? "Consultando nuvem..."
                        : `Base Completa em Nuvem · ${SINAPI_CLOUD_TOTAL_ITEMS.toLocaleString("pt-BR")} ins. / ${SINAPI_CLOUD_TOTAL_COMPOSITIONS.toLocaleString("pt-BR")} comp. · 27 UFs`}
                    </span>
                  ) : (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                      Recorte Local Offline
                    </span>
                  )}
                </div>
              </div>
              <button
                onClick={() => setCatalogModal(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2.5 border-b border-slate-200 bg-slate-50 px-6 py-3 md:grid-cols-12">
              <select
                value={searchBaseKey}
                onChange={(e) => {
                  const k = e.target.value;
                  setSearchBaseKey(k);
                  const b = bases.find((x) => x.source_key === k);
                  if (b) {
                    setSearchRefKey(b.references[0]?.reference_key ?? "");
                    setSearchRegion(b.regions[0] ?? "CE");
                  }
                  setCatalogPage(1);
                }}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs md:col-span-3"
              >
                {bases.map((b) => (
                  <option key={b.source_key} value={b.source_key}>
                    {b.label}
                  </option>
                ))}
              </select>

              <select
                value={searchRefKey}
                onChange={(e) => {
                  setSearchRefKey(e.target.value);
                  setCatalogPage(1);
                }}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs md:col-span-2"
              >
                {(selectedSearchBase?.references ?? []).map((r) => (
                  <option key={r.reference_key} value={r.reference_key}>
                    {r.reference_code}
                  </option>
                ))}
              </select>

              <select
                value={searchRegion}
                onChange={(e) => setSearchRegion(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs md:col-span-1"
              >
                {(isCloudSinapiActive ? [...BR_UFS] : selectedSearchBase?.regions ?? ["CE"]).map((uf) => (
                  <option key={uf} value={uf}>
                    {uf}
                  </option>
                ))}
              </select>

              <select
                value={searchRegime}
                onChange={(e) => setSearchRegime(e.target.value as RegimeType)}
                className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs md:col-span-2"
              >
                <option value="SEM_DESONERACAO">Não Desonerada</option>
                <option value="DESONERADA">Desonerada</option>
              </select>

              <select
                value={searchKind}
                onChange={(e) => {
                  setSearchKind(e.target.value as ItemKind);
                  setCatalogPage(1);
                }}
                className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs md:col-span-2"
              >
                <option value="COMPOSICAO">Composições</option>
                <option value="INSUMO">Insumos</option>
              </select>

              <input
                autoFocus
                type="text"
                placeholder="Código ou descrição..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCatalogPage(1);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none md:col-span-2"
              />
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-3">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-100 text-[11px] font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-2.5 py-2 w-24">Código</th>
                    <th className="px-2.5 py-2">Descrição</th>
                    <th className="px-2.5 py-2 w-14 text-center">Un.</th>
                    <th className="px-2.5 py-2 w-32 text-right">Preço Unit.</th>
                    <th className="px-2.5 py-2 w-24 text-center">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {catalogPageItems.map((entry) => (
                    <tr key={entry.code} className="hover:bg-slate-50">
                      <td className="px-2.5 py-2 font-mono font-semibold text-slate-800">
                        {entry.code}
                      </td>
                      <td className="px-2.5 py-2 text-slate-700">{entry.description}</td>
                      <td className="px-2.5 py-2 text-center font-mono text-slate-500">
                        {entry.unit}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono">
                        <PriceDisplay price={entry.price} priceStatus={entry.status} compact />
                      </td>
                      <td className="px-2.5 py-2 text-center">
                        <button
                          onClick={() => handleSelectCatalogEntry(entry)}
                          className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
                        >
                          {catalogModal.mode === "swap" ? "Substituir" : "Inserir"}
                        </button>
                      </td>
                    </tr>
                  ))}
                  {catalogPageItems.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        Nenhum item encontrado nesta base/competência.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-3 text-xs">
              <span className="text-slate-600">
                <strong>{catalogAllMatches.length}</strong> registro(s) encontrado(s) • Página{" "}
                <strong>{catalogPage}</strong> de <strong>{totalCatalogPages}</strong>
              </span>
              <div className="flex items-center gap-2">
                <button
                  disabled={catalogPage <= 1}
                  onClick={() => setCatalogPage((p) => Math.max(1, p - 1))}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1 font-semibold text-slate-700 disabled:opacity-40"
                >
                  Anterior
                </button>
                <button
                  disabled={catalogPage >= totalCatalogPages}
                  onClick={() => setCatalogPage((p) => Math.min(totalCatalogPages, p + 1))}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1 font-semibold text-slate-700 disabled:opacity-40"
                >
                  Próxima
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Block Paste Modal */}
      {showPasteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Colar Bloco de Itens (Excel / Planilhas TSV)
              </h3>
              <button
                onClick={() => setShowPasteModal(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Cole linhas separadas por TAB no formato: <code>Descrição [TAB] Unidade [TAB] Quantidade [TAB] Preço</code> ou{" "}
              <code>Código [TAB] Descrição [TAB] Unidade [TAB] Quantidade [TAB] Preço</code>.
            </p>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Etapa de Destino</label>
              <select
                value={pasteStageId}
                onChange={(e) => setPasteStageId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                {activeBudget.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <textarea
              rows={8}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={"Pintura epóxi piso industrial\tM2\t120,00\t65,40\nRodapé granito h=10cm\tM\t45,00\t48,00"}
              className="w-full rounded-xl border border-slate-300 p-3 font-mono text-xs focus:border-blue-500 focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowPasteModal(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancelar
              </button>
              <button
                onClick={handlePasteTsv}
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Importar Linhas
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Memória de Cálculo & Memorial Descritivo Drawer */}
      {memoryTarget && (
        <MemoriaCalculoDrawer
          item={memoryTarget.item}
          itemCodePath={memoryTarget.itemCodePath}
          quantityDecimals={rounding.quantityDecimals}
          onClose={() => setMemoryTarget(null)}
          onSave={(updated) =>
            handleSaveMemory(memoryTarget.stageId, memoryTarget.item.id, updated)
          }
        />
      )}

      {/* Troca de Data-Base Modal */}
      {showSwapBaseModal && (
        <DataBaseSwapModal
          budget={activeBudget}
          bases={bases}
          onClose={() => setShowSwapBaseModal(false)}
          onApply={(updated) => {
            handleBudgetReplace(updated);
            showToast(
              `Data-base atualizada para ${updated.defaultSourceKey.toUpperCase()} (${updated.defaultReferenceKey.split("|")[0]} / ${updated.defaultRegion}).`
            );
          }}
        />
      )}

      {/* Revisions Modal */}
      {showRevisionsModal && (
        <RevisionsModal
          budget={activeBudget}
          onClose={() => setShowRevisionsModal(false)}
          onUpdateBudget={(updated) => {
            handleBudgetReplace(updated);
            showToast("Revisões atualizadas.");
          }}
        />
      )}

      {/* Manual Price History Modal (Seção 2.2) */}
      {priceHistoryTarget && (() => {
        const st = activeBudget.stages.find((s) => s.id === priceHistoryTarget.stageId);
        const targetItem = st?.items.find((x) => x.id === priceHistoryTarget.itemId) ?? null;
        return (
          <PriceHistoryModal
            open={Boolean(targetItem)}
            stageName={priceHistoryTarget.stageName}
            item={targetItem}
            currentUserLabel={currentUserEmail || "usuario@local"}
            onClose={() => setPriceHistoryTarget(null)}
            onApplyManualPrice={({ newPrice, justification, referenceSource }) => {
              if (!targetItem) return;
              const updated = applyManualPriceChange(targetItem, {
                newPrice,
                changedBy: currentUserEmail || "usuario@local",
                justification,
                referenceSource,
              });
              updateItemField(priceHistoryTarget.stageId, targetItem.id, {
                manualUnitPrice: updated.manualUnitPrice,
                priceHistory: updated.priceHistory,
              });
              showToast(`Preço manual salvo e registrado no histórico (${targetItem.code}).`);
            }}
            onRestoreOfficialPrice={({ justification, referenceSource }) => {
              if (!targetItem) return;
              const restored = restoreOfficialPrice(targetItem, {
                changedBy: currentUserEmail || "usuario@local",
                justification,
                referenceSource,
              });
              updateItemField(priceHistoryTarget.stageId, targetItem.id, {
                manualUnitPrice: restored.manualUnitPrice,
                priceHistory: restored.priceHistory,
              });
              showToast(`Preço oficial restaurado para ${targetItem.code}.`);
            }}
          />
        );
      })()}

      {/* Rounding & Group Discounts Modal */}
      {showRoundingModal && (
        <RoundingDiscountModal
          budget={activeBudget}
          onClose={() => setShowRoundingModal(false)}
          onSave={({ roundingConfig, groupDiscounts }) => {
            updateBudget({
              ...activeBudget,
              roundingConfig,
              groupDiscounts,
            });
            showToast("Configurações de arredondamento e descontos aplicadas.");
          }}
        />
      )}
      <ConfirmDialog state={confirmState} onClose={() => setConfirmState(null)} />
    </div>
  );
};
