import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  Camera,
  CheckCircle2,
  ClipboardList,
  Cloud,
  CloudLightning,
  CloudRain,
  Download,
  Plus,
  Sun,
  Trash2,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { canPerform } from "../lib/saasEngine";
import { calculateBudget } from "../lib/budgetCalc";
import { compressRdoImage, formatFileSize } from "../lib/imageCompression";
import { exportRdoToPdf } from "../lib/exportRdoPdf";
import {
  createSmallThumbnail,
  deleteRdoPhotoFromIdb,
  loadRdoPhotoFromIdb,
  saveRdoPhotoToIdb,
} from "../lib/rdoPhotoStore";
import { applyRdoProgressToSchedule } from "../lib/rdoScheduleSync";
import { RdoMapPicker } from "./RdoMapPicker";
import type {
  RdoEntry,
  RdoOccurrenceSeverity,
  RdoOccurrenceType,
  WeatherCondition,
} from "../types";

const WEATHER_OPTIONS: Array<{ value: WeatherCondition; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { value: "SOL", label: "Sol", icon: Sun },
  { value: "NUBLADO", label: "Nublado", icon: Cloud },
  { value: "CHUVA", label: "Chuva", icon: CloudRain },
  { value: "IMPRATICAVEL", label: "Impratic.", icon: CloudLightning },
];

export const RdoView: React.FC = () => {
  const { activeBudget, updateActiveBudget, updateBudget, company, currentRole } = useApp();
  const canWrite = canPerform(currentRole, "rdo:write");
  const [photoStatus, setPhotoStatus] = useState<string | null>(null);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [hydratedPhotos, setHydratedPhotos] = useState<Record<string, string>>({});

  const entries = useMemo(
    () => [...(activeBudget?.rdoEntries ?? [])].sort((a, b) => b.date.localeCompare(a.date)),
    [activeBudget]
  );
  const [selectedId, setSelectedId] = useState<string | null>(() => entries[0]?.id ?? null);
  const selected = entries.find((e) => e.id === selectedId) ?? entries[0] ?? null;

  const summary = useMemo(() => calculateBudget(activeBudget), [activeBudget]);
  const budgetItems = useMemo(() => {
    const out: Array<{ id: string; label: string }> = [];
    for (const st of summary.flatStages) {
      for (const ci of st.items) {
        out.push({ id: ci.item.id, label: ci.item.code + " — " + ci.item.description.slice(0, 44) });
      }
    }
    return out;
  }, [summary]);

  const scheduleTasks = useMemo(
    () => (activeBudget.msProjectSchedule?.tasks ?? []).filter((t) => !t.isSummary),
    [activeBudget.msProjectSchedule]
  );

  useEffect(() => {
    if (!selected) return;
    let active = true;
    (async () => {
      for (const p of selected.photos) {
        if (p.dataUrl || hydratedPhotos[p.id]) continue;
        const loaded = await loadRdoPhotoFromIdb(p.id);
        if (active && loaded) {
          setHydratedPhotos((prev) => ({ ...prev, [p.id]: loaded }));
        }
      }
    })();
    return () => { active = false; };
  }, [selected?.id, selected?.photos.length]);

  const updateRdo = (rdoId: string, updater: (r: RdoEntry) => RdoEntry) => {
    if (!canWrite) return;
    updateActiveBudget((b) => ({
      ...b,
      rdoEntries: (b.rdoEntries ?? []).map((r) => (r.id === rdoId ? updater(r) : r)),
    }));
  };

  const handleCreateRdo = () => {
    if (!canWrite) return;
    const nextNum = (activeBudget.rdoEntries ?? []).reduce((m, r) => Math.max(m, r.number), 0) + 1;
    const today = new Date().toISOString().slice(0, 10);
    const newRdo: RdoEntry = {
      id: "rdo-" + Date.now(),
      number: nextNum,
      date: today,
      weatherMorning: "SOL",
      weatherAfternoon: "SOL",
      weatherNight: "SOL",
      workCondition: "NORMAL",
      workforce: [{ id: "wf-" + Date.now(), role: "Pedreiro", ownCount: 2, outsourcedCount: 0, hours: 8 }],
      equipment: [],
      activities: [],
      structuredOccurrences: [],
      occurrences: "",
      inspectionNotes: "",
      photos: [],
      status: "RASCUNHO",
      createdAt: new Date().toISOString(),
    };
    updateActiveBudget((b) => ({ ...b, rdoEntries: [newRdo, ...(b.rdoEntries ?? [])] }));
    setSelectedId(newRdo.id);
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!selected || !canWrite) return;
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    setPhotoStatus("Comprimindo e salvando foto(s) no IndexedDB...");
    try {
      for (const file of files) {
        const compressed = await compressRdoImage(file);
        const photoId = "rdo-photo-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
        await saveRdoPhotoToIdb(photoId, compressed.dataUrl);
        const thumb = await createSmallThumbnail(compressed.dataUrl);
        setHydratedPhotos((prev) => ({ ...prev, [photoId]: compressed.dataUrl }));
        updateRdo(selected.id, (r) => ({
          ...r,
          photos: [
            ...r.photos,
            {
              id: photoId,
              caption: file.name.replace(/\.[^.]+$/, ""),
              dataUrl: compressed.dataUrl,
              thumbnailDataUrl: thumb,
              storedInIdb: true,
              takenAt: new Date().toISOString(),
              sizeBytes: compressed.compressedBytes,
              originalBytes: compressed.originalBytes,
              reductionPercent: compressed.reductionPercent,
            },
          ],
        }));
      }
      setPhotoStatus("Foto(s) comprimidas e guardadas localmente no IndexedDB (nuvem recebe apenas metadados/miniatura).");
    } catch (err) {
      setPhotoStatus("Erro ao processar foto: " + (err instanceof Error ? err.message : String(err)));
    }
    e.target.value = "";
  };

  const handleDeletePhoto = async (photoId: string) => {
    if (!selected || !canWrite) return;
    await deleteRdoPhotoFromIdb(photoId);
    updateRdo(selected.id, (r) => ({ ...r, photos: r.photos.filter((p) => p.id !== photoId) }));
  };

  const handleApplyToSchedule = () => {
    if (!selected || !canWrite) return;
    const res = applyRdoProgressToSchedule(activeBudget, selected);
    if (res.updatedTasks === 0) {
      setSyncMsg("Nenhuma atividade deste RDO possui tarefa do cronograma vinculada com % do dia > 0.");
      return;
    }
    updateBudget(res.budget);
    setSyncMsg("Cronograma atualizado explicitamente: " + res.updatedTasks + " tarefa(s) receberam o % executado do RDO #" + selected.number + ".");
  };

  const isLocked = !canWrite || selected?.status === "ASSINADO";

  return (
    <div className="space-y-5 max-w-full overflow-x-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-white">
            <ClipboardList className="h-6 w-6 text-blue-600" />
            Diário de Obras Digital (RDO)
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Registro offline, clima, equipes/horas, equipamentos, fotos salvas no dispositivo, mapa GPS, ocorrências e PDF.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && (
            <button
              type="button"
              onClick={handleCreateRdo}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-blue-700"
            >
              <Plus className="h-4 w-4" /> Novo RDO
            </button>
          )}
          {selected && (
            <button
              type="button"
              onClick={() => exportRdoToPdf(activeBudget, selected, company)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
            >
              <Download className="h-4 w-4" /> Baixar RDO (PDF)
            </button>
          )}
        </div>
      </div>

      {syncMsg && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs text-blue-800 dark:border-blue-800 dark:bg-blue-950/30 dark:text-blue-200">
          {syncMsg}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-2 lg:col-span-3">
          <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-2 text-xs font-bold uppercase text-slate-500">Registros ({entries.length})</div>
            {entries.length === 0 ? (
              <p className="text-xs text-slate-400">Nenhum RDO criado ainda.</p>
            ) : (
              <div className="space-y-1.5">
                {entries.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelectedId(r.id)}
                    className={"flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs " + (selected?.id === r.id ? "border-blue-500 bg-blue-50 dark:bg-blue-950/40" : "border-slate-200 hover:bg-slate-50 dark:border-slate-800")}
                  >
                    <div>
                      <div className="font-bold">RDO #{r.number}</div>
                      <div className="text-slate-500">{r.date}</div>
                    </div>
                    <span className={"rounded-full px-2 py-0.5 text-[10px] font-semibold " + (r.status === "ASSINADO" ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-800")}>
                      {r.status}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {selected && (
          <div className="space-y-4 lg:col-span-9">
            {/* Cabeçalho, Clima e Condição */}
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 md:grid-cols-4 dark:border-slate-800 dark:bg-slate-900">
              <div>
                <label className="text-xs font-semibold text-slate-500">Data</label>
                <input
                  type="date"
                  disabled={isLocked}
                  value={selected.date}
                  onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, date: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-500">Clima Manhã</label>
                <select
                  disabled={isLocked}
                  value={selected.weatherMorning}
                  onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, weatherMorning: e.target.value as WeatherCondition }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
                >
                  {WEATHER_OPTIONS.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-500">Clima Tarde</label>
                <select
                  disabled={isLocked}
                  value={selected.weatherAfternoon}
                  onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, weatherAfternoon: e.target.value as WeatherCondition }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
                >
                  {WEATHER_OPTIONS.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-500">Condição de Trabalho</label>
                <select
                  disabled={isLocked}
                  value={selected.workCondition || "NORMAL"}
                  onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, workCondition: e.target.value as "NORMAL" | "PARCIAL" | "PARALISADA" }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
                >
                  <option value="NORMAL">Normal</option>
                  <option value="PARCIAL">Parcial</option>
                  <option value="PARALISADA">Paralisada</option>
                </select>
              </div>
            </div>

            {/* Serviços Executados ligados ao Orçamento e Cronograma */}
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold">Serviços Executados ({selected.activities.length})</h2>
                <div className="flex items-center gap-2">
                  {canWrite && scheduleTasks.length > 0 && (
                    <button
                      type="button"
                      onClick={handleApplyToSchedule}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300"
                    >
                      <CalendarClock className="h-3.5 w-3.5" /> Aplicar % ao Cronograma
                    </button>
                  )}
                  {!isLocked && (
                    <button
                      type="button"
                      onClick={() => updateRdo(selected.id, (r) => ({
                        ...r,
                        activities: [...r.activities, { id: "act-" + Date.now(), description: "", progressNote: "", percentDay: 0 }],
                      }))}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold hover:bg-slate-200 dark:bg-slate-800"
                    >
                      <Plus className="h-3.5 w-3.5" /> Adicionar Serviço
                    </button>
                  )}
                </div>
              </div>
              <div className="space-y-2">
                {selected.activities.map((a) => (
                  <div key={a.id} className="grid grid-cols-1 gap-2 rounded-lg border border-slate-100 bg-slate-50 p-2.5 md:grid-cols-12 dark:border-slate-800 dark:bg-slate-800/40">
                    <input
                      disabled={isLocked}
                      placeholder="Descrição do serviço executado..."
                      value={a.description}
                      onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, activities: r.activities.map((x) => x.id === a.id ? { ...x, description: e.target.value } : x) }))}
                      className="rounded border border-slate-300 px-2 py-1 text-xs md:col-span-4 dark:border-slate-700 dark:bg-slate-900"
                    />
                    <select
                      disabled={isLocked}
                      value={a.budgetItemId || ""}
                      onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, activities: r.activities.map((x) => x.id === a.id ? { ...x, budgetItemId: e.target.value || null } : x) }))}
                      className="rounded border border-slate-300 px-2 py-1 text-xs md:col-span-3 dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="">Item do orçamento (opcional)</option>
                      {budgetItems.map((bi) => <option key={bi.id} value={bi.id}>{bi.label}</option>)}
                    </select>
                    <select
                      disabled={isLocked}
                      value={a.scheduleTaskId || ""}
                      onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, activities: r.activities.map((x) => x.id === a.id ? { ...x, scheduleTaskId: e.target.value || null } : x) }))}
                      className="rounded border border-slate-300 px-2 py-1 text-xs md:col-span-3 dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="">Tarefa cronograma (opcional)</option>
                      {scheduleTasks.map((t) => <option key={t.id} value={t.id}>{t.wbs} {t.name}</option>)}
                    </select>
                    <div className="flex items-center gap-1 md:col-span-2">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        disabled={isLocked}
                        value={a.percentDay ?? 0}
                        onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, activities: r.activities.map((x) => x.id === a.id ? { ...x, percentDay: Number(e.target.value) || 0 } : x) }))}
                        title="% executado no dia"
                        className="w-16 rounded border border-slate-300 px-2 py-1 text-right text-xs font-mono dark:border-slate-700 dark:bg-slate-900"
                      />
                      <span className="text-xs text-slate-400">%</span>
                      {!isLocked && (
                        <button type="button" onClick={() => updateRdo(selected.id, (r) => ({ ...r, activities: r.activities.filter((x) => x.id !== a.id) }))} className="ml-auto text-red-500">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Equipes e Equipamentos */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <div className="mb-2 flex items-center justify-between">
                  <h2 className="text-sm font-bold">Equipes & Horas</h2>
                  {!isLocked && (
                    <button
                      type="button"
                      onClick={() => updateRdo(selected.id, (r) => ({ ...r, workforce: [...r.workforce, { id: "wf-" + Date.now(), role: "Servente", ownCount: 1, outsourcedCount: 0, hours: 8 }] }))}
                      className="rounded bg-slate-100 px-2 py-1 text-xs font-semibold dark:bg-slate-800"
                    >+ Função</button>
                  )}
                </div>
                <div className="space-y-1.5">
                  {selected.workforce.map((w) => (
                    <div key={w.id} className="flex items-center gap-1.5 text-xs">
                      <input disabled={isLocked} value={w.role} onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, workforce: r.workforce.map((x) => x.id === w.id ? { ...x, role: e.target.value } : x) }))} className="flex-1 rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-800" />
                      <input type="number" min={0} disabled={isLocked} value={w.ownCount} onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, workforce: r.workforce.map((x) => x.id === w.id ? { ...x, ownCount: Number(e.target.value) || 0 } : x) }))} title="Qtd." className="w-14 rounded border border-slate-300 px-1.5 py-1 text-right dark:border-slate-700 dark:bg-slate-800" />
                      <input type="number" min={0} max={24} disabled={isLocked} value={w.hours ?? 8} onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, workforce: r.workforce.map((x) => x.id === w.id ? { ...x, hours: Number(e.target.value) || 0 } : x) }))} title="Horas" className="w-14 rounded border border-slate-300 px-1.5 py-1 text-right dark:border-slate-700 dark:bg-slate-800" />
                      <span className="text-slate-400">h</span>
                      {!isLocked && <button type="button" onClick={() => updateRdo(selected.id, (r) => ({ ...r, workforce: r.workforce.filter((x) => x.id !== w.id) }))} className="text-red-500"><Trash2 className="h-3.5 w-3.5" /></button>}
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <div className="mb-2 flex items-center justify-between">
                  <h2 className="text-sm font-bold">Equipamentos</h2>
                  {!isLocked && (
                    <button
                      type="button"
                      onClick={() => updateRdo(selected.id, (r) => ({ ...r, equipment: [...r.equipment, { id: "eq-" + Date.now(), name: "Betoneira", quantity: 1, status: "OPERANDO" }] }))}
                      className="rounded bg-slate-100 px-2 py-1 text-xs font-semibold dark:bg-slate-800"
                    >+ Equip.</button>
                  )}
                </div>
                <div className="space-y-1.5">
                  {selected.equipment.map((eq) => (
                    <div key={eq.id} className="flex items-center gap-1.5 text-xs">
                      <input disabled={isLocked} value={eq.name} onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, equipment: r.equipment.map((x) => x.id === eq.id ? { ...x, name: e.target.value } : x) }))} className="flex-1 rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-800" />
                      <input type="number" min={1} disabled={isLocked} value={eq.quantity} onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, equipment: r.equipment.map((x) => x.id === eq.id ? { ...x, quantity: Number(e.target.value) || 1 } : x) }))} className="w-14 rounded border border-slate-300 px-1.5 py-1 text-right dark:border-slate-700 dark:bg-slate-800" />
                      <select disabled={isLocked} value={eq.status} onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, equipment: r.equipment.map((x) => x.id === eq.id ? { ...x, status: e.target.value as "OPERANDO" | "PARADO" | "MANUTENCAO" } : x) }))} className="rounded border border-slate-300 px-1.5 py-1 dark:border-slate-700 dark:bg-slate-800">
                        <option value="OPERANDO">Operando</option>
                        <option value="PARADO">Parado</option>
                        <option value="MANUTENCAO">Manutenção</option>
                      </select>
                      {!isLocked && <button type="button" onClick={() => updateRdo(selected.id, (r) => ({ ...r, equipment: r.equipment.filter((x) => x.id !== eq.id) }))} className="text-red-500"><Trash2 className="h-3.5 w-3.5" /></button>}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Localização (Leaflet + OpenStreetMap) */}
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <RdoMapPicker
                location={selected.location}
                disabled={isLocked}
                onChange={(loc) => updateRdo(selected.id, (r) => ({ ...r, location: loc }))}
              />
            </div>

            {/* Ocorrências Estruturadas & Observações */}
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-1.5 text-sm font-bold"><AlertTriangle className="h-4 w-4 text-amber-500" /> Ocorrências</h2>
                {!isLocked && (
                  <button
                    type="button"
                    onClick={() => updateRdo(selected.id, (r) => ({
                      ...r,
                      structuredOccurrences: [...(r.structuredOccurrences ?? []), { id: "occ-" + Date.now(), type: "OUTRO", severity: "MEDIA", description: "" }],
                    }))}
                    className="rounded bg-slate-100 px-2.5 py-1 text-xs font-semibold dark:bg-slate-800"
                  >+ Ocorrência</button>
                )}
              </div>
              {(selected.structuredOccurrences ?? []).map((o) => (
                <div key={o.id} className="flex flex-wrap items-center gap-2 text-xs">
                  <select disabled={isLocked} value={o.type} onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, structuredOccurrences: (r.structuredOccurrences ?? []).map((x) => x.id === o.id ? { ...x, type: e.target.value as RdoOccurrenceType } : x) }))} className="rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-800">
                    <option value="SEGURANCA">Segurança</option>
                    <option value="CLIMA">Clima</option>
                    <option value="MATERIAL">Material</option>
                    <option value="EQUIPAMENTO">Equipamento</option>
                    <option value="QUALIDADE">Qualidade</option>
                    <option value="OUTRO">Outro</option>
                  </select>
                  <select disabled={isLocked} value={o.severity} onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, structuredOccurrences: (r.structuredOccurrences ?? []).map((x) => x.id === o.id ? { ...x, severity: e.target.value as RdoOccurrenceSeverity } : x) }))} className="rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-800">
                    <option value="BAIXA">Baixa</option>
                    <option value="MEDIA">Média</option>
                    <option value="ALTA">Alta</option>
                  </select>
                  <input disabled={isLocked} value={o.description} placeholder="Descreva a ocorrência..." onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, structuredOccurrences: (r.structuredOccurrences ?? []).map((x) => x.id === o.id ? { ...x, description: e.target.value } : x) }))} className="flex-1 min-w-[200px] rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-800" />
                  {!isLocked && <button type="button" onClick={() => updateRdo(selected.id, (r) => ({ ...r, structuredOccurrences: (r.structuredOccurrences ?? []).filter((x) => x.id !== o.id) }))} className="text-red-500"><Trash2 className="h-3.5 w-3.5" /></button>}
                </div>
              ))}
              <textarea
                disabled={isLocked}
                rows={2}
                placeholder="Observações gerais e notas de fiscalização..."
                value={selected.inspectionNotes}
                onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, inspectionNotes: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 p-2 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
            </div>

            {/* Fotos */}
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-1.5 text-sm font-bold"><Camera className="h-4 w-4 text-blue-600" /> Fotos da Obra ({selected.photos.length})</h2>
                {!isLocked && (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700">
                    <Camera className="h-3.5 w-3.5" /> Adicionar Fotos
                    <input type="file" accept="image/*" multiple className="hidden" onChange={handlePhotoUpload} />
                  </label>
                )}
              </div>
              {photoStatus && <p className="mb-2 text-xs text-blue-600">{photoStatus}</p>}
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {selected.photos.map((p) => {
                  const src = p.dataUrl || hydratedPhotos[p.id] || p.thumbnailDataUrl || "";
                  return (
                    <div key={p.id} className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
                      {src ? (
                        <img src={src} alt={p.caption} className="h-28 w-full object-cover" />
                      ) : (
                        <div className="flex h-28 items-center justify-center bg-slate-100 text-[11px] text-slate-400 dark:bg-slate-800">Foto local (outro dispositivo)</div>
                      )}
                      <div className="flex items-center justify-between p-1.5 text-[11px]">
                        <span className="truncate">{p.caption} {p.sizeBytes ? "(" + formatFileSize(p.sizeBytes) + ")" : ""}</span>
                        {!isLocked && <button type="button" onClick={() => handleDeletePhoto(p.id)} className="text-red-500"><Trash2 className="h-3 w-3" /></button>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Assinatura / Aprovação Simples */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs">
                {selected.status === "ASSINADO" ? (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" /> Assinado por {selected.approvedBy || activeBudget.responsavelTecnico || "Responsável"} em {(selected.approvedAt || selected.createdAt).slice(0, 10)}
                  </span>
                ) : (
                  <span className="text-slate-500">RDO em rascunho. Ao assinar, o registro fica bloqueado contra edições.</span>
                )}
              </div>
              {canWrite && (
                <button
                  type="button"
                  onClick={() => updateRdo(selected.id, (r) => r.status === "ASSINADO"
                    ? { ...r, status: "RASCUNHO" }
                    : { ...r, status: "ASSINADO", approvedBy: activeBudget.responsavelTecnico || "Responsável Técnico", approvedAt: new Date().toISOString() }
                  )}
                  className={"rounded-lg px-3 py-1.5 text-xs font-semibold " + (selected.status === "ASSINADO" ? "border border-slate-300 text-slate-600" : "bg-emerald-600 text-white hover:bg-emerald-700")}
                >
                  {selected.status === "ASSINADO" ? "Reabrir Rascunho" : "Assinar / Aprovar RDO"}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};