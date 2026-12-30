import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  BookmarkCheck,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Diamond,
  Download,
  FileCode2,
  FileSpreadsheet,
  Flame,
  GanttChartSquare,
  GitBranch,
  Plus,
  Printer,
  RefreshCw,
  Sparkles,
  Table2,
  TrendingUp,
} from "lucide-react";
import type { MsProjectSchedule, MsProjectTask, MsProjectWorkweek } from "../types";
import { useApp } from "../context/AppContext";
import {
  computeMsProjectSchedule,
  createBaselineSnapshot,
  exportToMsProjectXml,
  formatBrDate,
  generateScheduleFromBudget,
  syncScheduleCostsFromBudget,
  todayIsoDate,
} from "../lib/msproject";
import { exportMsProjectToExcel } from "../lib/exportMsProjectExcel";
import { formatBRL, formatNumber } from "../lib/decimal";
import { calculateBudget } from "../lib/budgetCalc";
import { MsProjectGanttTab, type GanttZoom } from "./cronograma/MsProjectGanttTab";
import { getRdoDatesByScheduleTask } from "../lib/rdoScheduleSync";
import { FisicoFinanceiroTab } from "./cronograma/FisicoFinanceiroTab";
import { CurvaSFluxoTab } from "./cronograma/CurvaSFluxoTab";
import { TaskPropertiesModal } from "./cronograma/TaskPropertiesModal";

type InnerTab = "gantt" | "fisico-financeiro" | "curva-s";

export const CronogramaView: React.FC = () => {
  const { activeBudget, updateBudget } = useApp();

  const [innerTab, setInnerTab] = useState<InnerTab>("gantt");
  const [zoom, setZoom] = useState<GanttZoom>("fit");
  const [showCriticalPath, setShowCriticalPath] = useState(true);
  const [showBaseline, setShowBaseline] = useState(true);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 4000);
  };

  // Use saved msProjectSchedule or auto-preview from activeBudget seamlessly
  const schedule: MsProjectSchedule = useMemo(() => {
    if (activeBudget.msProjectSchedule && activeBudget.msProjectSchedule.tasks.length > 0) {
      return activeBudget.msProjectSchedule;
    }
    return generateScheduleFromBudget(activeBudget, {
      projectStartDate: activeBudget.gantt?.projectStartDate || todayIsoDate(),
      workweek: "MON_FRI",
      useBrazilianHolidays: true,
    });
  }, [activeBudget]);

  const hasSavedSchedule = Boolean(
    activeBudget.msProjectSchedule && activeBudget.msProjectSchedule.tasks.length > 0
  );

  const computed = useMemo(() => computeMsProjectSchedule(schedule), [schedule]);
  const budgetTotalWithBdi = useMemo(
    () => calculateBudget(activeBudget).totalWithBdi.toNumber(),
    [activeBudget]
  );
  const scheduleBudgetDiff = Math.round((computed.kpis.totalCost - budgetTotalWithBdi) * 100) / 100;

  const commitSchedule = (next: MsProjectSchedule) => {
    updateBudget({
      ...activeBudget,
      msProjectSchedule: {
        ...next,
        updatedAt: new Date().toISOString(),
      },
      // B16: editar na tela Cronograma faz o cronograma salvo voltar a valer.
      scheduleSource: "msproject",
    });
  };

  // Actions
  const handleGenerateFromBudget = () => {
    const generated = generateScheduleFromBudget(activeBudget, {
      projectStartDate: schedule.projectStartDate || todayIsoDate(),
      workweek: schedule.workweek || "MON_FRI",
      useBrazilianHolidays: schedule.useBrazilianHolidays ?? true,
    });
    commitSchedule(generated);
    showToast(`Cronograma gerado com ${generated.tasks.length} itens a partir do orçamento!`);
  };

  const handleSyncFromBudget = () => {
    if (!hasSavedSchedule) {
      handleGenerateFromBudget();
      return;
    }
    const { schedule: synced, updatedCount, addedCount } = syncScheduleCostsFromBudget(
      schedule,
      activeBudget
    );
    commitSchedule(synced);
    showToast(
      `Custos sincronizados com o orçamento (${updatedCount} atualizados, ${addedCount} novos itens) mantendo suas datas e vínculos.`
    );
  };

  const handleAddTask = (isMilestone: boolean) => {
    const maxUid = schedule.tasks.reduce((m, t) => Math.max(m, t.uid || 0), 0);
    const lastTask = schedule.tasks[schedule.tasks.length - 1];
    const newTask: MsProjectTask = {
      id: `msp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      uid: maxUid + 1,
      wbs: String(schedule.tasks.length + 1),
      name: isMilestone ? "Novo Marco Contratual" : "Nova Tarefa",
      parentId: null,
      isSummary: false,
      isMilestone,
      durationDays: isMilestone ? 0 : 5,
      predecessors: lastTask ? [{ taskId: lastTask.id, type: "FS", lagDays: 0 }] : [],
      percentComplete: 0,
      cost: 0,
      distributionCurve: "linear",
      resource: "",
      notes: "",
    };
    commitSchedule({
      ...schedule,
      tasks: [...schedule.tasks, newTask],
    });
    setEditingTaskId(newTask.id);
  };

  const handleUpdateTask = (taskId: string, updater: (t: MsProjectTask) => MsProjectTask) => {
    const nextTasks = schedule.tasks.map((t) => (t.id === taskId ? updater(t) : t));
    commitSchedule({ ...schedule, tasks: nextTasks });
  };

  const handleMoveTask = (taskId: string, direction: "up" | "down") => {
    const idx = schedule.tasks.findIndex((t) => t.id === taskId);
    if (idx < 0) return;
    const swapIdx = direction === "up" ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= schedule.tasks.length) return;
    const nextTasks = [...schedule.tasks];
    const [item] = nextTasks.splice(idx, 1);
    nextTasks.splice(swapIdx, 0, item);
    commitSchedule({ ...schedule, tasks: nextTasks });
  };

  const handleDeleteTask = (taskId: string) => {
    // Also remove children if deleting a summary task, and clean up predecessor links
    const toRemove = new Set<string>([taskId]);
    let added = true;
    while (added) {
      added = false;
      for (const t of schedule.tasks) {
        if (t.parentId && toRemove.has(t.parentId) && !toRemove.has(t.id)) {
          toRemove.add(t.id);
          added = true;
        }
      }
    }
    const nextTasks = schedule.tasks
      .filter((t) => !toRemove.has(t.id))
      .map((t) => ({
        ...t,
        predecessors: (t.predecessors ?? []).filter((p) => !toRemove.has(p.taskId)),
      }));
    commitSchedule({ ...schedule, tasks: nextTasks });
    if (editingTaskId && toRemove.has(editingTaskId)) setEditingTaskId(null);
  };

  const handleSaveBaseline = () => {
    const baseline = createBaselineSnapshot(
      computed,
      `Linha de Base (${new Date().toLocaleDateString("pt-BR")})`
    );
    commitSchedule({ ...schedule, baseline });
    setShowBaseline(true);
    showToast("Linha de Base salva! Agora você pode comparar Planejado × Baseline × Realizado.");
  };

  const handleExportXml = () => {
    const xml = exportToMsProjectXml(schedule, computed, activeBudget.name || "Cronograma_Obra");
    const blob = new Blob([xml], { type: "application/xml;charset=utf-8" });
    const safeName = (activeBudget.name || "cronograma")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .slice(0, 48);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeName}_MSProject.xml`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("Arquivo XML MS Project (.xml) exportado! Compatível com Microsoft Project e ProjectLibre.");
  };

  const handleExportExcel = async () => {
    setExportingExcel(true);
    try {
      await exportMsProjectToExcel(activeBudget, schedule, computed);
      showToast("Planilha Excel Físico-Financeira (.xlsx) exportada com fórmulas nativas!");
    } catch (err) {
      showToast(`Erro ao exportar Excel: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExportingExcel(false);
    }
  };

  const editingComputedTask = editingTaskId
    ? computed.taskById.get(editingTaskId) ?? null
    : null;

  const { kpis } = computed;
  const hasBaseline = Boolean(schedule.baseline);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Cronograma Físico-Financeiro (MS Project)
          </h1>
          <p className="text-sm text-slate-500">
            Gantt interativo com EAP, predecessoras (TI/II/TT/IT), Caminho Crítico (CPM), Linha de Base e Curva S.
          </p>
        </div>

        {/* Export buttons */}
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <button
            onClick={handleExportExcel}
            disabled={exportingExcel}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            {exportingExcel ? "Exportando..." : "Excel (.xlsx)"}
          </button>
          <button
            onClick={handleExportXml}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100"
          >
            <FileCode2 className="h-3.5 w-3.5" />
            MS Project (.xml)
          </button>
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Printer className="h-3.5 w-3.5" />
            Imprimir / PDF
          </button>
        </div>
      </div>

      {/* Toast Feedback */}
      {Math.abs(scheduleBudgetDiff) > 0.01 && (
        <div
          role="alert"
          className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            <span>
              <strong>Divergência de custo com o orçamento:</strong> o cronograma soma{" "}
              <strong>{formatBRL(computed.kpis.totalCost)}</strong>, enquanto o orçamento totaliza{" "}
              <strong>{formatBRL(budgetTotalWithBdi)}</strong> (diferença de{" "}
              {formatBRL(Math.abs(scheduleBudgetDiff))}).
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              const synced = syncScheduleCostsFromBudget(schedule, activeBudget);
              commitSchedule(synced.schedule);
              showToast("Custos do cronograma sincronizados com o orçamento.");
            }}
            className="rounded-lg bg-amber-700 px-3 py-1.5 font-semibold text-white hover:bg-amber-800"
          >
            Sincronizar custos
          </button>
        </div>
      )}

      {toast && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900 shadow-xs">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{toast}</span>
        </div>
      )}

      {/* Cycle Warnings */}
      {computed.warnings.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div className="space-y-1">
            {computed.warnings.map((w, i) => (
              <p key={i} className="font-medium">
                {w}
              </p>
            ))}
          </div>
        </div>
      )}

      {/* KPI Bar */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
            <CalendarClock className="h-3.5 w-3.5 text-brand-600" />
            Prazo Total
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums">
            {kpis.totalWorkingDays} dias úteis
          </div>
          <div className="text-[11px] text-slate-500">
            {kpis.totalMonths} {kpis.totalMonths === 1 ? "mês" : "meses"} ({kpis.totalCalendarDays}d corr.)
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
            <Calendar className="h-3.5 w-3.5 text-indigo-600" />
            Término Previsto
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums">
            {formatBrDate(kpis.projectFinishDate)}
          </div>
          <div className="text-[11px] text-slate-500">
            Início: {formatBrDate(kpis.projectStartDate)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
            <Download className="h-3.5 w-3.5 text-emerald-600" />
            Custo Total (c/ BDI)
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums">
            {formatBRL(kpis.totalCost)}
          </div>
          <div className="text-[11px] text-slate-500">
            {kpis.leafTaskCount} {kpis.leafTaskCount === 1 ? "tarefa" : "tarefas"} • {kpis.milestoneCount} {kpis.milestoneCount === 1 ? "marco" : "marcos"}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
            <TrendingUp className="h-3.5 w-3.5 text-blue-600" />
            Avanço Físico Global
          </div>
          <div className="mt-1 text-lg font-bold text-blue-700 tabular-nums">
            {formatNumber(kpis.globalPercentComplete, 1)}%
          </div>
          <div className="text-[11px] text-slate-500">
            Atualizado ao sincronizar Medições ou RDO
          </div>
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              style={{ width: `${Math.min(100, kpis.globalPercentComplete)}%` }}
              className="h-full rounded-full bg-blue-600"
            />
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
            <GitBranch className="h-3.5 w-3.5 text-red-600" />
            Caminho Crítico
          </div>
          <div className="mt-1 text-lg font-bold text-red-700 tabular-nums">
            {kpis.criticalTaskCount} tarefas
          </div>
          <div className="text-[11px] text-slate-500">Folga zero (prioridade máxima)</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
            <Flame className="h-3.5 w-3.5 text-amber-500" />
            Pico Mensal
          </div>
          <div className="mt-1 text-base font-bold text-slate-900 tabular-nums truncate">
            {kpis.peakMonth ? formatBRL(kpis.peakMonth.value) : "—"}
          </div>
          <div className="text-[11px] text-slate-500">
            {kpis.peakMonth ? `Em ${kpis.peakMonth.label}` : "Sem desembolso"}
          </div>
        </div>
      </div>

      {/* Main Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-xs print:hidden">
        {/* Left group: Budget sync & Add buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={hasSavedSchedule ? handleSyncFromBudget : handleGenerateFromBudget}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-xs font-semibold text-white hover:bg-brand-700 shadow-xs"
            title={
              hasSavedSchedule
                ? "Atualiza os custos a partir do orçamento sem perder datas e predecessoras"
                : "Importa etapas e serviços do orçamento para montar o cronograma"
            }
          >
            {hasSavedSchedule ? (
              <>
                <RefreshCw className="h-3.5 w-3.5" />
                Sincronizar Orçamento
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                Gerar do Orçamento
              </>
            )}
          </button>

          {hasSavedSchedule && (
            <button
              onClick={handleGenerateFromBudget}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              title="Recria o cronograma do zero a partir das etapas atuais do orçamento"
            >
              <Sparkles className="h-3.5 w-3.5 text-brand-600" />
              Regerar
            </button>
          )}

          <div className="h-5 w-px bg-slate-200" />

          <button
            onClick={() => handleAddTask(false)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Tarefa
          </button>
          <button
            onClick={() => handleAddTask(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100"
          >
            <Diamond className="h-3.5 w-3.5" />
            Marco
          </button>
        </div>

        {/* Center group: Calendar settings */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
            <span className="font-semibold text-slate-600">Início:</span>
            <input
              type="date"
              value={schedule.projectStartDate}
              onChange={(e) =>
                e.target.value &&
                commitSchedule({ ...schedule, projectStartDate: e.target.value })
              }
              className="bg-transparent font-semibold text-slate-900 focus:outline-none"
            />
          </label>

          <select
            value={schedule.workweek}
            onChange={(e) =>
              commitSchedule({
                ...schedule,
                workweek: e.target.value as MsProjectWorkweek,
              })
            }
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-semibold text-slate-700"
            title="Jornada semanal de trabalho da obra"
          >
            <option value="MON_FRI">Seg–Sex (5d)</option>
            <option value="MON_SAT">Seg–Sáb (6d)</option>
          </select>

          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-medium text-slate-700">
            <input
              type="checkbox"
              checked={schedule.useBrazilianHolidays}
              onChange={(e) =>
                commitSchedule({ ...schedule, useBrazilianHolidays: e.target.checked })
              }
              className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
            />
            Feriados BR
          </label>
        </div>

        {/* Right group: Visual toggles & Zoom */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setShowCriticalPath((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
              showCriticalPath
                ? "border-red-300 bg-red-50 text-red-700"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            <GitBranch className="h-3.5 w-3.5" />
            Caminho Crítico
          </button>

          <button
            onClick={handleSaveBaseline}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            title="Salva um retrato das datas e desembolsos atuais como Linha de Base"
          >
            <BookmarkCheck className="h-3.5 w-3.5 text-amber-600" />
            {hasBaseline ? "Atualizar Baseline" : "Salvar Baseline"}
          </button>

          {hasBaseline && (
            <button
              onClick={() => setShowBaseline((v) => !v)}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                showBaseline
                  ? "border-amber-300 bg-amber-50 text-amber-800"
                  : "border-slate-200 bg-white text-slate-600"
              }`}
            >
              {showBaseline ? "Baseline: ON" : "Baseline: OFF"}
            </button>
          )}

          {innerTab === "gantt" && (
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
              {(
                [
                  { id: "day", label: "Dia" },
                  { id: "week", label: "Semana" },
                  { id: "month", label: "Mês" },
                  { id: "fit", label: "Ajustar" },
                ] as const
              ).map((z) => (
                <button
                  key={z.id}
                  onClick={() => setZoom(z.id)}
                  className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                    zoom === z.id
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {z.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Inner Tabs Navigation */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 print:hidden">
        {(
          [
            { id: "gantt", label: "Gantt (MS Project)", icon: GanttChartSquare },
            { id: "fisico-financeiro", label: "Planilha Físico-Financeira (R$ / %)", icon: Table2 },
            { id: "curva-s", label: "Curva S & Fluxo de Caixa", icon: TrendingUp },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = innerTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setInnerTab(tab.id)}
              className={`inline-flex items-center gap-2 border-b-2 px-4 py-2.5 text-xs font-semibold transition-colors ${
                active
                  ? "border-brand-600 text-brand-700"
                  : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"
              }`}
            >
              <Icon className="h-4 w-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {innerTab === "gantt" && (
        <MsProjectGanttTab
          schedule={schedule}
          computed={computed}
          zoom={zoom}
          showCriticalPath={showCriticalPath}
          showBaseline={showBaseline && hasBaseline}
          onUpdateTask={handleUpdateTask}
          onMoveTask={handleMoveTask}
          onDeleteTask={handleDeleteTask}
          onEditTask={setEditingTaskId}
        />
      )}

      {innerTab === "fisico-financeiro" && <FisicoFinanceiroTab computed={computed} />}

      {innerTab === "curva-s" && (
        <CurvaSFluxoTab computed={computed} hasBaseline={hasBaseline && showBaseline} />
      )}

      {/* Task Properties Modal */}
      {editingComputedTask && (
        <TaskPropertiesModal
          computedTask={editingComputedTask}
          computedSchedule={computed}
          onSave={(updated) => {
            handleUpdateTask(updated.id, () => updated);
            setEditingTaskId(null);
          }}
          onDelete={(id) => {
            handleDeleteTask(id);
            setEditingTaskId(null);
          }}
          onClose={() => setEditingTaskId(null)}
        />
      )}
    </div>
  );
};
