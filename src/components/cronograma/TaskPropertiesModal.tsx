import React, { useState } from "react";
import { Diamond, Link2, Plus, RotateCcw, Trash2, X } from "lucide-react";
import type {
  MsProjectDistributionCurve,
  MsProjectLinkType,
  MsProjectPredecessor,
  MsProjectTask,
} from "../../types";
import {
  formatBrDate,
  type ComputedMsProjectSchedule,
  type ComputedMsProjectTask,
} from "../../lib/msproject";

interface TaskPropertiesModalProps {
  computedTask: ComputedMsProjectTask;
  computedSchedule: ComputedMsProjectSchedule;
  onSave: (updated: MsProjectTask) => void;
  onDelete: (taskId: string) => void;
  onClose: () => void;
}

const LINK_LABELS: Record<MsProjectLinkType, string> = {
  FS: "TI (FS) — Término → Início",
  SS: "II (SS) — Início → Início",
  FF: "TT (FF) — Término → Término",
  SF: "IT (SF) — Início → Término",
};

const CURVE_OPTIONS: Array<{ value: MsProjectDistributionCurve; label: string; hint: string }> = [
  { value: "linear", label: "Linear (Uniforme)", hint: "Desembolso constante por dia útil" },
  { value: "s-curve", label: "Curva S (Padrão Obra)", hint: "Arranque suave, pico no meio, arremate no fim" },
  { value: "front", label: "Início Concentrado", hint: "Maior desembolso na mobilização/compra inicial" },
  { value: "back", label: "Fim Concentrado", hint: "Maior desembolso na entrega/acabamento" },
];

export const TaskPropertiesModal: React.FC<TaskPropertiesModalProps> = ({
  computedTask,
  computedSchedule,
  onSave,
  onDelete,
  onClose,
}) => {
  const { task, isSummary } = computedTask;

  const [name, setName] = useState(task.name);
  const [parentId, setParentId] = useState<string>(task.parentId ?? "");
  const [isMilestone, setIsMilestone] = useState(Boolean(task.isMilestone));
  const [durationDays, setDurationDays] = useState(task.isMilestone ? 0 : task.durationDays);
  const [manualStartDate, setManualStartDate] = useState(task.manualStartDate ?? "");
  const [percentComplete, setPercentComplete] = useState(Math.round(task.percentComplete));
  const [cost, setCost] = useState(String(task.cost ?? 0));
  const [distributionCurve, setDistributionCurve] = useState<MsProjectDistributionCurve>(
    task.distributionCurve || "linear"
  );
  const [resource, setResource] = useState(task.resource ?? "");
  const [notes, setNotes] = useState(task.notes ?? "");
  const [predecessors, setPredecessors] = useState<MsProjectPredecessor[]>(
    task.predecessors ?? []
  );

  // New predecessor builder state
  const [newPredId, setNewPredId] = useState("");
  const [newPredType, setNewPredType] = useState<MsProjectLinkType>("FS");
  const [newPredLag, setNewPredLag] = useState("0");

  // Eligible parent stages (exclude self and own descendants)
  const possibleParents = computedSchedule.tasks.filter(
    (ct) => ct.task.id !== task.id && ct.outlineLevel === 1 && !ct.isMilestone
  );

  // Eligible predecessor tasks (exclude self)
  const possiblePredecessors = computedSchedule.tasks.filter(
    (ct) => ct.task.id !== task.id
  );

  const handleAddPredecessor = () => {
    if (!newPredId) return;
    const lag = parseInt(newPredLag, 10) || 0;
    const exists = predecessors.some(
      (p) => p.taskId === newPredId && p.type === newPredType && p.lagDays === lag
    );
    if (!exists) {
      setPredecessors([...predecessors, { taskId: newPredId, type: newPredType, lagDays: lag }]);
    }
    setNewPredId("");
    setNewPredLag("0");
  };

  const handleRemovePredecessor = (idx: number) => {
    setPredecessors(predecessors.filter((_, i) => i !== idx));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedCost = parseFloat(cost.replace(",", ".")) || 0;
    onSave({
      ...task,
      name: name.trim() || task.name,
      parentId: isSummary ? null : parentId || null,
      isMilestone: isSummary ? false : isMilestone,
      durationDays: isSummary ? task.durationDays : isMilestone ? 0 : Math.max(1, Math.round(durationDays)),
      manualStartDate: isSummary ? null : manualStartDate || null,
      percentComplete: isSummary ? task.percentComplete : Math.min(100, Math.max(0, percentComplete)),
      cost: isSummary ? task.cost : Math.max(0, parsedCost),
      distributionCurve,
      resource: resource.trim(),
      notes: notes.trim(),
      predecessors,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded bg-brand-100 px-2 py-0.5 text-xs font-bold text-brand-700">
                #{computedTask.rowIndex} • EAP {computedTask.wbs}
              </span>
              {computedTask.isCritical && (
                <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-bold text-red-700">
                  Caminho Crítico
                </span>
              )}
              {isSummary && (
                <span className="rounded bg-slate-200 px-2 py-0.5 text-xs font-bold text-slate-700">
                  Etapa Resumo
                </span>
              )}
            </div>
            <h2 className="mt-1 text-lg font-bold text-slate-900">
              Propriedades da Tarefa
            </h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200 hover:text-slate-800"
            aria-label="Fechar"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Name & Parent */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-semibold text-slate-600">
                Nome da Tarefa / Etapa
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
              />
            </div>
            {!isSummary && (
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Etapa Pai (EAP)
                </label>
                <select
                  value={parentId}
                  onChange={(e) => setParentId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none"
                >
                  <option value="">(Nível Principal)</option>
                  {possibleParents.map((p) => (
                    <option key={p.task.id} value={p.task.id}>
                      {p.wbs} — {p.task.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Dates & Duration */}
          {!isSummary ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Agendamento & Datas
                </span>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={isMilestone}
                    onChange={(e) => {
                      setIsMilestone(e.target.checked);
                      if (e.target.checked) setDurationDays(0);
                      else if (durationDays === 0) setDurationDays(5);
                    }}
                    className="h-4 w-4 rounded border-slate-300 text-brand-600"
                  />
                  <Diamond className="h-3.5 w-3.5 text-amber-600" />
                  Marcar como Marco (duração 0d)
                </label>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Duração (dias úteis)
                  </label>
                  <input
                    type="number"
                    min={isMilestone ? 0 : 1}
                    max={1000}
                    disabled={isMilestone}
                    value={isMilestone ? 0 : durationDays}
                    onChange={(e) => setDurationDays(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold tabular-nums disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 flex items-center justify-between text-xs font-semibold text-slate-600">
                    <span>Início Manual (opcional)</span>
                    {manualStartDate && (
                      <button
                        type="button"
                        onClick={() => setManualStartDate("")}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-brand-600 hover:underline"
                      >
                        <RotateCcw className="h-3 w-3" /> Auto
                      </button>
                    )}
                  </label>
                  <input
                    type="date"
                    value={manualStartDate}
                    onChange={(e) => setManualStartDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  />
                </div>
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
                  <div className="text-slate-500">Datas Calculadas (CPM)</div>
                  <div className="mt-0.5 font-semibold text-slate-900">
                    {formatBrDate(computedTask.startDate)} → {formatBrDate(computedTask.finishDate)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Folga total: <strong>{computedTask.totalFloat}d</strong> • Livre:{" "}
                    <strong>{computedTask.freeFloat}d</strong>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
              Esta é uma <strong>Etapa Resumo</strong>. Datas ({formatBrDate(computedTask.startDate)} →{" "}
              {formatBrDate(computedTask.finishDate)}), duração ({computedTask.durationDays}d), custo e{" "}
              % concluído ({computedTask.percentComplete}%) são calculados automaticamente a partir das
              tarefas filhas.
            </div>
          )}

          {/* Progress, Cost & Curve */}
          {!isSummary && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className="mb-1 flex items-center justify-between text-xs font-semibold text-slate-600">
                  <span>Avanço Físico (%)</span>
                  <span className="font-bold text-brand-700">{percentComplete}%</span>
                </label>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={percentComplete}
                  onChange={(e) => setPercentComplete(Number(e.target.value))}
                  className="w-full accent-brand-600"
                />
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={percentComplete}
                  onChange={(e) =>
                    setPercentComplete(Math.min(100, Math.max(0, Number(e.target.value) || 0)))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold tabular-nums"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Custo c/ BDI (R$)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={cost}
                  onChange={(e) => setCost(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold tabular-nums"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Curva de Desembolso
                </label>
                <select
                  value={distributionCurve}
                  onChange={(e) =>
                    setDistributionCurve(e.target.value as MsProjectDistributionCurve)
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {CURVE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-slate-500">
                  {CURVE_OPTIONS.find((o) => o.value === distributionCurve)?.hint}
                </p>
              </div>
            </div>
          )}

          {/* Visual Predecessor Builder */}
          <div className="rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-600">
              <Link2 className="h-4 w-4 text-brand-600" />
              Predecessoras (Vínculos MS Project)
            </div>

            {predecessors.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {predecessors.map((pred, idx) => {
                  const pTask = computedSchedule.taskById.get(pred.taskId);
                  return (
                    <span
                      key={`${pred.taskId}-${pred.type}-${pred.lagDays}-${idx}`}
                      className="inline-flex items-center gap-2 rounded-lg border border-brand-200 bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-800"
                    >
                      <span>
                        <strong>#{pTask?.rowIndex ?? "?"}</strong> {pTask?.task.name ?? pred.taskId} •{" "}
                        <span className="font-bold">{pred.type}</span>
                        {pred.lagDays !== 0 && (
                          <span>
                            {pred.lagDays > 0 ? ` +${pred.lagDays}d` : ` ${pred.lagDays}d`}
                          </span>
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemovePredecessor(idx)}
                        className="rounded p-0.5 text-brand-600 hover:bg-brand-100 hover:text-red-600"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                Nenhuma predecessora definida — a tarefa inicia na data inicial da obra (ou data manual).
              </p>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <select
                value={newPredId}
                onChange={(e) => setNewPredId(e.target.value)}
                className="sm:col-span-5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                <option value="">Selecionar tarefa predecessora...</option>
                {possiblePredecessors.map((pt) => (
                  <option key={pt.task.id} value={pt.task.id}>
                    #{pt.rowIndex} ({pt.wbs}) {pt.task.name}
                  </option>
                ))}
              </select>

              <select
                value={newPredType}
                onChange={(e) => setNewPredType(e.target.value as MsProjectLinkType)}
                className="sm:col-span-4 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                {(Object.keys(LINK_LABELS) as MsProjectLinkType[]).map((k) => (
                  <option key={k} value={k}>
                    {LINK_LABELS[k]}
                  </option>
                ))}
              </select>

              <div className="sm:col-span-2 flex items-center gap-1">
                <input
                  type="number"
                  value={newPredLag}
                  onChange={(e) => setNewPredLag(e.target.value)}
                  placeholder="Lag (d)"
                  title="Folga positiva (+d) ou antecipação (-d) em dias úteis"
                  className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs tabular-nums"
                />
              </div>

              <button
                type="button"
                onClick={handleAddPredecessor}
                disabled={!newPredId}
                className="sm:col-span-1 inline-flex items-center justify-center rounded-lg bg-brand-600 px-2.5 py-2 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-40"
                title="Adicionar vínculo"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Resource & Notes */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">
                Responsável / Equipe
              </label>
              <input
                type="text"
                value={resource}
                onChange={(e) => setResource(e.target.value)}
                placeholder="Ex.: Empreiteira Estrutura, Eng. João"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">
                Observações Técnicas
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Notas, restrições, insumos críticos..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          {/* Footer actions */}
          <div className="flex items-center justify-between border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => onDelete(task.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Excluir Tarefa
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="rounded-lg bg-brand-600 px-5 py-2 text-xs font-semibold text-white hover:bg-brand-700"
              >
                Salvar Alterações
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
