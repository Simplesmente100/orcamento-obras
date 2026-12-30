import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Flag,
  GitBranch,
  Plus,
  RefreshCw,
  Trash2,
  ArrowRightLeft,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import type { GanttCalendarMode, GanttPlan, GanttTask } from "../types";
import {
  buildGanttFromBudgetStages,
  calculateCpm,
  generateScheduleFromGantt,
  saveGanttBaseline,
} from "../lib/ganttCpm";
import { formatNumber } from "../lib/decimal";

export const GanttView: React.FC = () => {
  const { activeBudget, updateActiveBudget, setActiveTab } = useApp();
  const [zoom, setZoom] = useState<"SEMANAS" | "MESES">("MESES");
  const [editingPredTaskId, setEditingPredTaskId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const plan: GanttPlan = useMemo(() => {
    if (!activeBudget) {
      return { projectStartDate: "2026-11-10", calendarMode: "DIAS_UTEIS", tasks: [] };
    }
    if (activeBudget.gantt && activeBudget.gantt.tasks.length > 0) {
      return activeBudget.gantt;
    }
    return buildGanttFromBudgetStages(activeBudget);
  }, [activeBudget]);

  const cpm = useMemo(() => calculateCpm(plan), [plan]);

  if (!activeBudget) {
    return <div className="p-8 text-slate-500">Selecione um orçamento primeiro.</div>;
  }

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const commitPlan = (next: GanttPlan) => {
    updateActiveBudget((b) => ({ ...b, gantt: next }));
  };

  const handleTaskUpdate = (taskId: string, patch: Partial<GanttTask>) => {
    const next: GanttPlan = {
      ...plan,
      tasks: plan.tasks.map((t) => (t.id === taskId ? { ...t, ...patch } : t)),
    };
    commitPlan(next);
  };

  const handleTogglePredecessor = (taskId: string, predId: string) => {
    if (taskId === predId) return;
    const task = plan.tasks.find((t) => t.id === taskId);
    if (!task) return;
    const exists = task.predecessors.includes(predId);
    const nextPreds = exists
      ? task.predecessors.filter((p) => p !== predId)
      : [...task.predecessors, predId];
    handleTaskUpdate(taskId, { predecessors: nextPreds });
  };

  const handleAddTask = () => {
    const idx = plan.tasks.length + 1;
    const lastId = plan.tasks[plan.tasks.length - 1]?.id;
    const newTask: GanttTask = {
      id: `gt-custom-${Date.now()}`,
      stageId: null,
      code: `A${idx}`,
      name: `Nova Atividade ${idx}`,
      durationDays: 10,
      predecessors: lastId ? [lastId] : [],
      progressPercent: "0",
    };
    commitPlan({ ...plan, tasks: [...plan.tasks, newTask] });
  };

  const handleDeleteTask = (taskId: string) => {
    commitPlan({
      ...plan,
      tasks: plan.tasks
        .filter((t) => t.id !== taskId)
        .map((t) => ({ ...t, predecessors: t.predecessors.filter((p) => p !== taskId) })),
    });
  };

  const handleSyncFromEap = () => {
    const synced = buildGanttFromBudgetStages(activeBudget, plan.projectStartDate);
    commitPlan(synced);
    showToast("Atividades sincronizadas com as etapas da EAP.");
  };

  const handleSaveBaseline = () => {
    if (cpm.hasCycle) return;
    commitPlan(saveGanttBaseline(plan));
    showToast("Linha de base (Baseline) salva com sucesso!");
  };

  const handleSyncToSchedule = () => {
    if (cpm.hasCycle) return;
    const { scheduleMonths, schedule } = generateScheduleFromGantt(plan);
    updateActiveBudget((b) => ({
      ...b,
      gantt: plan,
      // B16: limpa msProjectSchedule obsoleto para que EVM e Portal passem a refletir o Gantt recém-aplicado
      msProjectSchedule: undefined,
      scheduleMonths,
      schedule,
    }));
    showToast(`Cronograma Físico-Financeiro atualizado (${scheduleMonths} meses) a partir do Gantt!`);
  };

  const totalDays = Math.max(20, cpm.projectDurationDays);
  const pxPerDay = zoom === "SEMANAS" ? 14 : 6.5;
  const chartWidth = Math.max(520, Math.ceil(totalDays * pxPerDay) + 40);
  const stepDays = zoom === "SEMANAS" ? 5 : plan.calendarMode === "DIAS_UTEIS" ? 22 : 30;
  const ticks: Array<{ day: number; label: string }> = [];
  for (let dIdx = 0; dIdx <= totalDays; dIdx += stepDays) {
    const unitNum = Math.floor(dIdx / stepDays) + 1;
    ticks.push({
      day: dIdx,
      label: zoom === "SEMANAS" ? `Sem ${unitNum}` : `Mês ${unitNum}`,
    });
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <CalendarClock className="w-5 h-5 text-blue-600" />
            Planejamento de Obra & Gráfico de Gantt (CPM)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Cálculo de Caminho Crítico (ES, EF, LS, LF, Folga), Linha de Base (Baseline) e sincronização com Cronograma Físico-Financeiro.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleSyncFromEap}
            className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Sincronizar EAP
          </button>
          <button
            onClick={handleSaveBaseline}
            disabled={cpm.hasCycle}
            className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 disabled:opacity-50"
          >
            <Flag className="w-3.5 h-3.5 text-amber-600" />
            Salvar Baseline
          </button>
          <button
            onClick={handleSyncToSchedule}
            disabled={cpm.hasCycle}
            className="px-3 py-1.5 text-xs font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 flex items-center gap-1.5 disabled:opacity-50"
          >
            <ArrowRightLeft className="w-3.5 h-3.5" />
            Gerar Cronograma Físico-Financeiro
          </button>
          <button
            onClick={handleAddTask}
            className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            Nova Atividade
          </button>
        </div>
      </div>

      {toast && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-2.5 rounded-lg text-xs font-medium flex items-center justify-between">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4" />
            {toast}
          </span>
          <button
            onClick={() => setActiveTab("cronograma")}
            className="underline font-semibold hover:text-emerald-950"
          >
            Abrir Cronograma →
          </button>
        </div>
      )}

      {cpm.hasCycle && (
        <div className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-lg text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            <strong>Ciclo de dependência detectado!</strong> Remova a dependência circular entre as atividades destacadas para recalcular o Caminho Crítico.
          </span>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Início da Obra</div>
          <input
            type="date"
            value={plan.projectStartDate}
            onChange={(e) => commitPlan({ ...plan, projectStartDate: e.target.value })}
            className="mt-1 text-sm font-bold text-slate-900 border border-slate-200 rounded px-2 py-0.5 w-full"
          />
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Término Previsto (CPM)</div>
          <div className="text-base font-bold text-slate-900 mt-1">
            {cpm.projectEndDate.split("-").reverse().join("/")}
          </div>
          <div className="text-[11px] text-slate-500">
            {cpm.projectDurationDays} {plan.calendarMode === "DIAS_UTEIS" ? "dias úteis" : "dias corridos"}
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Caminho Crítico</div>
          <div className="text-base font-bold text-red-600 mt-1">
            {cpm.criticalPathIds.length} / {cpm.tasks.length} atividades
          </div>
          <div className="text-[11px] text-slate-500">Folga total = 0 dias</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Avanço Físico Ponderado</div>
          <div className="text-base font-bold text-blue-600 mt-1">
            {formatNumber(cpm.overallProgressPercent)}%
          </div>
          <div className="w-full h-1.5 bg-slate-100 rounded-full mt-1.5 overflow-hidden">
            <div
              className="h-full bg-blue-600 rounded-full"
              style={{ width: `${Math.min(100, cpm.overallProgressPercent.toNumber())}%` }}
            />
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Calendário & Zoom</div>
          <div className="flex gap-1.5 mt-1.5">
            <select
              value={plan.calendarMode}
              onChange={(e) => commitPlan({ ...plan, calendarMode: e.target.value as GanttCalendarMode })}
              className="text-xs border border-slate-200 rounded px-1.5 py-1 bg-white flex-1"
            >
              <option value="DIAS_UTEIS">Dias Úteis</option>
              <option value="DIAS_CORRIDOS">Dias Corridos</option>
            </select>
            <button
              onClick={() => setZoom(zoom === "MESES" ? "SEMANAS" : "MESES")}
              className="text-xs px-2 py-1 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 font-medium"
            >
              {zoom === "MESES" ? "Meses" : "Semanas"}
            </button>
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 bg-white border border-slate-200 rounded-lg px-4 py-2">
        <span className="flex items-center gap-1.5">
          <span className="w-3.5 h-2.5 rounded bg-red-500 inline-block" />
          Atividade Crítica (Folga = 0)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3.5 h-2.5 rounded bg-blue-500 inline-block" />
          Atividade com Folga
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3.5 h-2.5 rounded bg-blue-200 border border-dashed border-blue-400 inline-block" />
          Folga Total (Float)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3.5 h-1.5 rounded bg-slate-400 inline-block" />
          Linha de Base (Baseline)
        </span>
        {plan.baselineSavedAt && (
          <span className="ml-auto text-[11px] text-slate-400">
            Baseline salva em {new Date(plan.baselineSavedAt).toLocaleDateString("pt-BR")}
          </span>
        )}
      </div>

      {/* Split Table + Gantt Chart */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <div className="flex min-w-max">
            {/* Left WBS / CPM Table */}
            <div className="w-[580px] shrink-0 border-r border-slate-200">
              <div className="grid grid-cols-[44px_1fr_64px_92px_56px_74px_48px_28px] bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 px-2 h-10 items-center">
                <div>Item</div>
                <div>Atividade / Etapa EAP</div>
                <div className="text-center">Dur.(d)</div>
                <div className="text-center">Predec.(FS)</div>
                <div className="text-center">% Av.</div>
                <div className="text-center">Início/Fim</div>
                <div className="text-center">Folga</div>
                <div />
              </div>

              {cpm.tasks.map((t) => {
                const isCycle = cpm.cycleTaskIds.includes(t.id);
                return (
                  <div
                    key={t.id}
                    className={`grid grid-cols-[44px_1fr_64px_92px_56px_74px_48px_28px] border-b border-slate-100 px-2 h-12 items-center text-xs ${
                      isCycle ? "bg-red-50" : t.isCritical ? "bg-red-50/30" : "hover:bg-slate-50"
                    }`}
                  >
                    <div className="font-mono text-[11px] font-semibold text-slate-600">{t.code}</div>
                    <div className="pr-2 truncate">
                      <input
                        value={t.name}
                        onChange={(e) => handleTaskUpdate(t.id, { name: e.target.value })}
                        className="w-full bg-transparent text-xs font-medium text-slate-800 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-400 rounded px-1 py-0.5 truncate"
                      />
                    </div>
                    <div className="px-1">
                      <input
                        type="number"
                        min={1}
                        max={999}
                        value={t.durationDays}
                        onChange={(e) =>
                          handleTaskUpdate(t.id, { durationDays: Math.max(1, parseInt(e.target.value, 10) || 1) })
                        }
                        className="w-full text-center border border-slate-200 rounded px-1 py-0.5 text-xs bg-white"
                      />
                    </div>
                    <div className="relative text-center px-1">
                      <button
                        onClick={() => setEditingPredTaskId(editingPredTaskId === t.id ? null : t.id)}
                        className="w-full text-[11px] px-1.5 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-50 truncate flex items-center justify-center gap-1"
                        title="Editar predecessoras (Término-Início)"
                      >
                        <GitBranch className="w-3 h-3 text-slate-400 shrink-0" />
                        <span>
                          {t.predecessors.length === 0
                            ? "—"
                            : t.predecessors
                                .map((pid) => plan.tasks.find((x) => x.id === pid)?.code ?? "?")
                                .join(",")}
                        </span>
                      </button>
                      {editingPredTaskId === t.id && (
                        <div className="absolute left-0 top-8 z-30 w-56 bg-white border border-slate-300 rounded-lg shadow-xl p-2 text-left">
                          <div className="text-[11px] font-semibold text-slate-700 mb-1.5 flex justify-between">
                            <span>Predecessoras FS de {t.code}</span>
                            <button onClick={() => setEditingPredTaskId(null)} className="text-blue-600">
                              OK
                            </button>
                          </div>
                          <div className="max-h-40 overflow-y-auto space-y-1">
                            {plan.tasks
                              .filter((o) => o.id !== t.id)
                              .map((o) => (
                                <label key={o.id} className="flex items-center gap-1.5 text-[11px] cursor-pointer hover:bg-slate-50 px-1 py-0.5 rounded">
                                  <input
                                    type="checkbox"
                                    checked={t.predecessors.includes(o.id)}
                                    onChange={() => handleTogglePredecessor(t.id, o.id)}
                                  />
                                  <span className="font-mono font-semibold">{o.code}</span>
                                  <span className="truncate text-slate-600">{o.name}</span>
                                </label>
                              ))}
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="px-1">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={t.progressPercent}
                        onChange={(e) => handleTaskUpdate(t.id, { progressPercent: e.target.value })}
                        className="w-full text-center border border-slate-200 rounded px-1 py-0.5 text-xs bg-white"
                      />
                    </div>
                    <div className="text-[10px] text-center text-slate-500 leading-tight">
                      <div>{t.startDate.slice(5).split("-").reverse().join("/")}</div>
                      <div>{t.endDate.slice(5).split("-").reverse().join("/")}</div>
                    </div>
                    <div className="text-center">
                      <span
                        className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          t.isCritical ? "bg-red-100 text-red-700" : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {t.totalFloat}d
                      </span>
                    </div>
                    <div className="text-center">
                      <button
                        onClick={() => handleDeleteTask(t.id)}
                        className="text-slate-400 hover:text-red-600 p-0.5"
                        title="Remover atividade"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Right Interactive Gantt Timeline */}
            <div className="relative flex-1" style={{ minWidth: chartWidth }}>
              {/* Timeline Header */}
              <div className="relative h-10 bg-slate-50 border-b border-slate-200">
                {ticks.map((tk) => (
                  <div
                    key={tk.day}
                    className="absolute top-0 bottom-0 border-l border-slate-200 pl-1.5 flex items-center text-[11px] font-semibold text-slate-500"
                    style={{ left: tk.day * pxPerDay }}
                  >
                    {tk.label}
                  </div>
                ))}
              </div>

              {/* Rows + Bars */}
              <div className="relative">
                {/* Vertical Gridlines */}
                {ticks.map((tk) => (
                  <div
                    key={tk.day}
                    className="absolute top-0 bottom-0 border-l border-slate-100 pointer-events-none"
                    style={{ left: tk.day * pxPerDay }}
                  />
                ))}

                {cpm.tasks.map((t) => {
                  const left = t.es * pxPerDay;
                  const width = Math.max(12, t.durationDays * pxPerDay);
                  const floatWidth = t.totalFloat * pxPerDay;
                  const prog = Math.min(100, Math.max(0, parseFloat(t.progressPercent) || 0));
                  const hasBaseline = t.baselineStartOffset !== undefined && t.baselineDurationDays !== undefined;
                  const baseLeft = (t.baselineStartOffset ?? 0) * pxPerDay;
                  const baseWidth = Math.max(8, (t.baselineDurationDays ?? 1) * pxPerDay);

                  return (
                    <div
                      key={t.id}
                      className="relative h-12 border-b border-slate-100 flex items-center"
                    >
                      {/* Total float bar */}
                      {floatWidth > 2 && (
                        <div
                          className="absolute h-4 rounded-r bg-blue-100/70 border border-dashed border-blue-300"
                          style={{ left: left + width, width: floatWidth, top: 10 }}
                          title={`Folga Total: ${t.totalFloat} dias`}
                        />
                      )}

                      {/* Main CPM Bar */}
                      <div
                        className={`absolute h-5 rounded shadow-sm overflow-hidden flex items-center ${
                          t.isCritical ? "bg-red-500" : "bg-blue-500"
                        }`}
                        style={{ left, width, top: 8 }}
                        title={`${t.code} ${t.name} | ES:${t.es} EF:${t.ef} LS:${t.ls} LF:${t.lf} | Folga: ${t.totalFloat}d | Avanço: ${prog}%`}
                      >
                        {/* Progress overlay */}
                        {prog > 0 && (
                          <div
                            className={`h-full ${t.isCritical ? "bg-red-700" : "bg-blue-700"}`}
                            style={{ width: `${prog}%` }}
                          />
                        )}
                        <span className="absolute inset-0 px-1.5 flex items-center text-[10px] font-semibold text-white truncate">
                          {width > 42 ? `${prog}%` : ""}
                        </span>
                      </div>

                      {/* Baseline thin bar */}
                      {hasBaseline && (
                        <div
                          className="absolute h-1.5 rounded-full bg-slate-400/80"
                          style={{ left: baseLeft, width: baseWidth, top: 32 }}
                          title={`Baseline: ${t.baselineStartDate} a ${t.baselineEndDate} (${t.baselineDurationDays}d)`}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* CPM Technical Table Summary */}
      <div className="bg-white rounded-xl border border-slate-200 p-4">
        <h3 className="text-sm font-bold text-slate-800 mb-2">Quadro Analítico CPM (ES / EF / LS / LF / Folgas)</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <th className="text-left py-2 px-2">Item</th>
                <th className="text-left py-2 px-2">Atividade</th>
                <th className="text-right py-2 px-2">ES</th>
                <th className="text-right py-2 px-2">EF</th>
                <th className="text-right py-2 px-2">LS</th>
                <th className="text-right py-2 px-2">LF</th>
                <th className="text-right py-2 px-2">Folga Total</th>
                <th className="text-right py-2 px-2">Folga Livre</th>
                <th className="text-center py-2 px-2">Crítica?</th>
              </tr>
            </thead>
            <tbody>
              {cpm.tasks.map((t) => (
                <tr key={t.id} className="border-b border-slate-100">
                  <td className="py-1.5 px-2 font-mono">{t.code}</td>
                  <td className="py-1.5 px-2 font-medium text-slate-800">{t.name}</td>
                  <td className="py-1.5 px-2 text-right font-mono">{t.es}</td>
                  <td className="py-1.5 px-2 text-right font-mono">{t.ef}</td>
                  <td className="py-1.5 px-2 text-right font-mono">{t.ls}</td>
                  <td className="py-1.5 px-2 text-right font-mono">{t.lf}</td>
                  <td className="py-1.5 px-2 text-right font-mono">{t.totalFloat}d</td>
                  <td className="py-1.5 px-2 text-right font-mono">{t.freeFloat}d</td>
                  <td className="py-1.5 px-2 text-center">
                    {t.isCritical ? (
                      <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-700 font-semibold text-[10px]">
                        CRÍTICA
                      </span>
                    ) : (
                      <span className="text-slate-400 text-[10px]">Não</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
