import React, { useMemo, useState } from "react";
import {
  Camera,
  CheckCircle2,
  ClipboardList,
  Cloud,
  CloudLightning,
  CloudRain,
  FileDown,
  Plus,
  Sun,
  Trash2,
  Users,
  Wrench,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import type { RdoEntry, WeatherCondition } from "../types";
import { exportRdoToPdf } from "../lib/exportRdoPdf";
import { compressRdoImage, formatFileSize } from "../lib/imageCompression";
import { deleteMedia, uploadMedia } from "../lib/cloudApi";

const WEATHER_OPTIONS: Array<{
  value: WeatherCondition;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  activeClass: string;
}> = [
  { value: "SOL", label: "Sol", icon: Sun, activeClass: "bg-amber-100 text-amber-800 border-amber-300" },
  { value: "NUBLADO", label: "Nublado", icon: Cloud, activeClass: "bg-slate-200 text-slate-800 border-slate-400" },
  { value: "CHUVA", label: "Chuva", icon: CloudRain, activeClass: "bg-blue-100 text-blue-800 border-blue-300" },
  { value: "IMPRATICAVEL", label: "Impratic.", icon: CloudLightning, activeClass: "bg-red-100 text-red-800 border-red-300" },
];


export const RdoView: React.FC = () => {
  const { activeBudget, updateActiveBudget, company, saas, apiConfig } = useApp();
  const [photoStatus, setPhotoStatus] = useState<string | null>(null);
  const entries = useMemo(
    () => [...(activeBudget?.rdoEntries ?? [])].sort((a, b) => b.date.localeCompare(a.date)),
    [activeBudget]
  );

  const [selectedId, setSelectedId] = useState<string | null>(() => entries[0]?.id ?? null);
  const selected = entries.find((e) => e.id === selectedId) ?? entries[0] ?? null;

  if (!activeBudget) {
    return <div className="p-8 text-slate-500">Selecione um orçamento primeiro.</div>;
  }

  const updateRdo = (rdoId: string, updater: (r: RdoEntry) => RdoEntry) => {
    updateActiveBudget((b) => ({
      ...b,
      rdoEntries: (b.rdoEntries ?? []).map((r) => (r.id === rdoId ? updater(r) : r)),
    }));
  };

  const handleCreateRdo = () => {
    const nextNum = (activeBudget.rdoEntries ?? []).reduce((m, r) => Math.max(m, r.number), 0) + 1;
    const today = new Date().toISOString().slice(0, 10);
    const newRdo: RdoEntry = {
      id: `rdo-${Date.now()}`,
      number: nextNum,
      date: today,
      weatherMorning: "SOL",
      weatherAfternoon: "SOL",
      weatherNight: "NUBLADO",
      workforce: [
        { id: `wf-${Date.now()}-1`, role: "Mestre de Obras", ownCount: 1, outsourcedCount: 0 },
        { id: `wf-${Date.now()}-2`, role: "Pedreiro", ownCount: 2, outsourcedCount: 0 },
        { id: `wf-${Date.now()}-3`, role: "Servente", ownCount: 3, outsourcedCount: 0 },
      ],
      equipment: [],
      activities: [],
      occurrences: "",
      inspectionNotes: "",
      photos: [],
      status: "RASCUNHO",
      createdAt: new Date().toISOString(),
    };
    updateActiveBudget((b) => ({ ...b, rdoEntries: [...(b.rdoEntries ?? []), newRdo] }));
    setSelectedId(newRdo.id);
  };

  const handleDeleteRdo = (rdoId: string) => {
    const remaining = (activeBudget.rdoEntries ?? []).filter((r) => r.id !== rdoId);
    updateActiveBudget((b) => ({ ...b, rdoEntries: remaining }));
    setSelectedId(remaining[0]?.id ?? null);
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!selected || !e.target.files?.length) return;
    const files = Array.from(e.target.files);
    setPhotoStatus(`Compactando ${files.length} foto(s)...`);
    const added: RdoEntry["photos"] = [];
    let uploadedCloudCount = 0;
    const canUploadCloud = Boolean(apiConfig.enabled && apiConfig.baseUrl && saas.cloudSession?.accessToken);

    for (const f of files) {
      const compressed = await compressRdoImage(f, { maxDimension: 1280, quality: 0.78 });
      let cloudAssetId: string | undefined;
      let cloudUrl: string | undefined;

      if (canUploadCloud && saas.cloudSession) {
        try {
          const uploaded = await uploadMedia(apiConfig.baseUrl, saas.cloudSession.accessToken, {
            dataUrl: compressed.dataUrl,
            filename: compressed.filename,
            budgetId: activeBudget.id,
            rdoId: selected.id,
          });
          cloudAssetId = uploaded.id;
          cloudUrl = uploaded.url;
          uploadedCloudCount += 1;
        } catch {
          // Mantém cópia compactada em IndexedDB se o upload falhar ou ficar offline
        }
      }

      added.push({
        id: `ph-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        caption: f.name.replace(/\.[^.]+$/, ""),
        dataUrl: compressed.dataUrl,
        takenAt: new Date().toISOString(),
        sizeBytes: compressed.compressedBytes,
        originalBytes: compressed.originalBytes,
        reductionPercent: compressed.reductionPercent,
        cloudAssetId,
        cloudUrl,
      });
    }

    updateRdo(selected.id, (r) => ({ ...r, photos: [...r.photos, ...added] }));
    const totalKb = formatFileSize(added.reduce((sum, p) => sum + (p.sizeBytes ?? 0), 0));
    setPhotoStatus(
      uploadedCloudCount > 0
        ? `${added.length} foto(s) compactada(s) (${totalKb}) e enviada(s) para o storage na nuvem.`
        : `${added.length} foto(s) compactada(s) (${totalKb}) e salva(s) offline no IndexedDB.`
    );
    e.target.value = "";
  };

  const totalOwn = selected ? selected.workforce.reduce((s, w) => s + w.ownCount, 0) : 0;
  const totalOut = selected ? selected.workforce.reduce((s, w) => s + w.outsourcedCount, 0) : 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <ClipboardList className="w-5 h-5 text-blue-600" />
            Diário de Obra (RDO)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Registro diário de clima, efetivo, equipamentos, atividades da EAP, fiscalização e relatório fotográfico em PDF.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {entries.length > 0 && (
            <button
              onClick={() => exportRdoToPdf(activeBudget, company, [...entries].reverse(), "consolidado")}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 flex items-center gap-1.5"
            >
              <FileDown className="w-3.5 h-3.5 text-red-600" />
              Exportar PDF Consolidado ({entries.length})
            </button>
          )}
          {selected && (
            <button
              onClick={() => exportRdoToPdf(activeBudget, company, [selected], `rdo-${selected.number}`)}
              className="px-3 py-1.5 text-xs font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 flex items-center gap-1.5"
            >
              <FileDown className="w-3.5 h-3.5" />
              Exportar RDO #{String(selected.number).padStart(3, "0")} (PDF)
            </button>
          )}
          <button
            onClick={handleCreateRdo}
            className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            Novo RDO
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Sidebar list */}
        <div className="lg:col-span-3 space-y-2">
          <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider px-1">
            Registros ({entries.length})
          </div>
          {entries.length === 0 ? (
            <div className="bg-white rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">
              Nenhum RDO registrado. Clique em <strong>Novo RDO</strong> para iniciar.
            </div>
          ) : (
            entries.map((r) => {
              const eff = r.workforce.reduce((s, w) => s + w.ownCount + w.outsourcedCount, 0);
              const isSel = selected?.id === r.id;
              return (
                <button
                  key={r.id}
                  onClick={() => setSelectedId(r.id)}
                  className={`w-full text-left p-3 rounded-xl border transition-all ${
                    isSel
                      ? "bg-blue-50 border-blue-400 shadow-sm"
                      : "bg-white border-slate-200 hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-xs text-slate-900">
                      RDO #{String(r.number).padStart(3, "0")}
                    </span>
                    <span
                      className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                        r.status === "ASSINADO"
                          ? "bg-emerald-100 text-emerald-700"
                          : "bg-amber-100 text-amber-700"
                      }`}
                    >
                      {r.status}
                    </span>
                  </div>
                  <div className="text-xs text-slate-600 mt-1">
                    {r.date.split("-").reverse().join("/")}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-3">
                    <span>{eff} operários</span>
                    <span>{r.activities.length} ativ.</span>
                    <span>{r.photos.length} fotos</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Editor */}
        {selected ? (
          <div className="lg:col-span-9 space-y-4">
            {/* Top Bar */}
            <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="text-sm font-bold text-slate-900">
                  RDO Nº {String(selected.number).padStart(3, "0")}
                </div>
                <input
                  type="date"
                  value={selected.date}
                  onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, date: e.target.value }))}
                  className="text-xs border border-slate-300 rounded-lg px-2.5 py-1.5"
                />
                <button
                  onClick={() =>
                    updateRdo(selected.id, (r) => ({
                      ...r,
                      status: r.status === "ASSINADO" ? "RASCUNHO" : "ASSINADO",
                    }))
                  }
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 border ${
                    selected.status === "ASSINADO"
                      ? "bg-emerald-50 text-emerald-700 border-emerald-300"
                      : "bg-amber-50 text-amber-700 border-amber-300"
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {selected.status === "ASSINADO" ? "Assinado" : "Marcar como Assinado"}
                </button>
              </div>
              <button
                onClick={() => handleDeleteRdo(selected.id)}
                className="text-xs text-red-600 hover:text-red-700 flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Excluir RDO
              </button>
            </div>

            {/* Weather */}
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-3">
                Condições Climáticas por Turno
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {(
                  [
                    ["weatherMorning", "Manhã"],
                    ["weatherAfternoon", "Tarde"],
                    ["weatherNight", "Noite"],
                  ] as const
                ).map(([field, label]) => (
                  <div key={field}>
                    <div className="text-xs font-semibold text-slate-600 mb-1.5">{label}</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {WEATHER_OPTIONS.map((opt) => {
                        const Icon = opt.icon;
                        const active = selected[field] === opt.value;
                        return (
                          <button
                            key={opt.value}
                            onClick={() => updateRdo(selected.id, (r) => ({ ...r, [field]: opt.value }))}
                            className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
                              active ? opt.activeClass : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5" />
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Workforce & Equipment */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Workforce */}
              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-blue-600" />
                    Efetivo ({totalOwn + totalOut} — {totalOwn} próp. / {totalOut} terc.)
                  </h3>
                  <button
                    onClick={() =>
                      updateRdo(selected.id, (r) => ({
                        ...r,
                        workforce: [
                          ...r.workforce,
                          { id: `wf-${Date.now()}`, role: "Nova Função", ownCount: 1, outsourcedCount: 0 },
                        ],
                      }))
                    }
                    className="text-xs text-blue-600 font-semibold hover:underline flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Função
                  </button>
                </div>
                <div className="space-y-2">
                  {selected.workforce.map((w) => (
                    <div key={w.id} className="grid grid-cols-[1fr_56px_56px_24px] gap-1.5 items-center text-xs">
                      <input
                        value={w.role}
                        onChange={(e) =>
                          updateRdo(selected.id, (r) => ({
                            ...r,
                            workforce: r.workforce.map((x) => (x.id === w.id ? { ...x, role: e.target.value } : x)),
                          }))
                        }
                        className="border border-slate-200 rounded px-2 py-1"
                        placeholder="Função"
                      />
                      <input
                        type="number"
                        min={0}
                        value={w.ownCount}
                        onChange={(e) =>
                          updateRdo(selected.id, (r) => ({
                            ...r,
                            workforce: r.workforce.map((x) =>
                              x.id === w.id ? { ...x, ownCount: Math.max(0, parseInt(e.target.value, 10) || 0) } : x
                            ),
                          }))
                        }
                        className="border border-slate-200 rounded px-1.5 py-1 text-center"
                        title="Própria"
                      />
                      <input
                        type="number"
                        min={0}
                        value={w.outsourcedCount}
                        onChange={(e) =>
                          updateRdo(selected.id, (r) => ({
                            ...r,
                            workforce: r.workforce.map((x) =>
                              x.id === w.id ? { ...x, outsourcedCount: Math.max(0, parseInt(e.target.value, 10) || 0) } : x
                            ),
                          }))
                        }
                        className="border border-slate-200 rounded px-1.5 py-1 text-center"
                        title="Terceirizada"
                      />
                      <button
                        onClick={() =>
                          updateRdo(selected.id, (r) => ({
                            ...r,
                            workforce: r.workforce.filter((x) => x.id !== w.id),
                          }))
                        }
                        className="text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Equipment */}
              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                    <Wrench className="w-4 h-4 text-slate-600" />
                    Equipamentos em Obra ({selected.equipment.length})
                  </h3>
                  <button
                    onClick={() =>
                      updateRdo(selected.id, (r) => ({
                        ...r,
                        equipment: [
                          ...r.equipment,
                          { id: `eq-${Date.now()}`, name: "Equipamento", quantity: 1, status: "OPERANDO" },
                        ],
                      }))
                    }
                    className="text-xs text-blue-600 font-semibold hover:underline flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Equip.
                  </button>
                </div>
                <div className="space-y-2">
                  {selected.equipment.map((eq) => (
                    <div key={eq.id} className="grid grid-cols-[1fr_48px_96px_24px] gap-1.5 items-center text-xs">
                      <input
                        value={eq.name}
                        onChange={(e) =>
                          updateRdo(selected.id, (r) => ({
                            ...r,
                            equipment: r.equipment.map((x) => (x.id === eq.id ? { ...x, name: e.target.value } : x)),
                          }))
                        }
                        className="border border-slate-200 rounded px-2 py-1"
                      />
                      <input
                        type="number"
                        min={1}
                        value={eq.quantity}
                        onChange={(e) =>
                          updateRdo(selected.id, (r) => ({
                            ...r,
                            equipment: r.equipment.map((x) =>
                              x.id === eq.id ? { ...x, quantity: Math.max(1, parseInt(e.target.value, 10) || 1) } : x
                            ),
                          }))
                        }
                        className="border border-slate-200 rounded px-1.5 py-1 text-center"
                      />
                      <select
                        value={eq.status}
                        onChange={(e) =>
                          updateRdo(selected.id, (r) => ({
                            ...r,
                            equipment: r.equipment.map((x) =>
                              x.id === eq.id ? { ...x, status: e.target.value as typeof eq.status } : x
                            ),
                          }))
                        }
                        className="border border-slate-200 rounded px-1 py-1 bg-white text-[11px]"
                      >
                        <option value="OPERANDO">Operando</option>
                        <option value="PARADO">Parado</option>
                        <option value="MANUTENCAO">Manutenção</option>
                      </select>
                      <button
                        onClick={() =>
                          updateRdo(selected.id, (r) => ({
                            ...r,
                            equipment: r.equipment.filter((x) => x.id !== eq.id),
                          }))
                        }
                        className="text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  {selected.equipment.length === 0 && (
                    <div className="text-xs text-slate-400 py-2">Nenhum equipamento listado.</div>
                  )}
                </div>
              </div>
            </div>

            {/* Activities linked to EAP */}
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Atividades Executadas (Vinculadas à EAP)
                </h3>
                <button
                  onClick={() =>
                    updateRdo(selected.id, (r) => ({
                      ...r,
                      activities: [
                        ...r.activities,
                        { id: `act-${Date.now()}`, stageId: activeBudget.stages[0]?.id ?? null, description: "", progressNote: "" },
                      ],
                    }))
                  }
                  className="text-xs text-blue-600 font-semibold hover:underline flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Atividade
                </button>
              </div>
              <div className="space-y-2">
                {selected.activities.map((a) => (
                  <div key={a.id} className="grid grid-cols-1 md:grid-cols-[200px_1fr_140px_24px] gap-2 items-center text-xs">
                    <select
                      value={a.stageId ?? ""}
                      onChange={(e) =>
                        updateRdo(selected.id, (r) => ({
                          ...r,
                          activities: r.activities.map((x) =>
                            x.id === a.id ? { ...x, stageId: e.target.value || null } : x
                          ),
                        }))
                      }
                      className="border border-slate-200 rounded px-2 py-1.5 bg-white"
                    >
                      <option value="">Geral / Canteiro</option>
                      {activeBudget.stages.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.name}
                        </option>
                      ))}
                    </select>
                    <input
                      value={a.description}
                      onChange={(e) =>
                        updateRdo(selected.id, (r) => ({
                          ...r,
                          activities: r.activities.map((x) => (x.id === a.id ? { ...x, description: e.target.value } : x)),
                        }))
                      }
                      placeholder="Descrição da atividade executada no dia..."
                      className="border border-slate-200 rounded px-2.5 py-1.5"
                    />
                    <input
                      value={a.progressNote ?? ""}
                      onChange={(e) =>
                        updateRdo(selected.id, (r) => ({
                          ...r,
                          activities: r.activities.map((x) => (x.id === a.id ? { ...x, progressNote: e.target.value } : x)),
                        }))
                      }
                      placeholder="Avanço (ex: 60%)"
                      className="border border-slate-200 rounded px-2 py-1.5"
                    />
                    <button
                      onClick={() =>
                        updateRdo(selected.id, (r) => ({
                          ...r,
                          activities: r.activities.filter((x) => x.id !== a.id),
                        }))
                      }
                      className="text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Occurrences & Inspection */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                  Ocorrências / Impedimentos
                </label>
                <textarea
                  rows={3}
                  value={selected.occurrences}
                  onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, occurrences: e.target.value }))}
                  placeholder="Chuvas, atrasos de entrega, acidentes, DDS..."
                  className="w-full text-xs border border-slate-200 rounded-lg p-2.5 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                  Observações da Fiscalização
                </label>
                <textarea
                  rows={3}
                  value={selected.inspectionNotes}
                  onChange={(e) => updateRdo(selected.id, (r) => ({ ...r, inspectionNotes: e.target.value }))}
                  placeholder="Anotações da fiscalização / contratante..."
                  className="w-full text-xs border border-slate-200 rounded-lg p-2.5 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
            </div>

            {/* Photos */}
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                  <Camera className="w-4 h-4 text-blue-600" />
                  Registro Fotográfico ({selected.photos.length})
                </h3>
                <label className="px-3 py-1.5 text-xs font-medium bg-blue-50 text-blue-700 border border-blue-200 rounded-lg hover:bg-blue-100 cursor-pointer flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5" />
                  Anexar Fotos
                  <input type="file" accept="image/*" multiple onChange={handlePhotoUpload} className="hidden" />
                </label>
              </div>
              {photoStatus && (
                <div className="mb-3 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs text-blue-800">{photoStatus}</div>
              )}
              {selected.photos.length === 0 ? (
                <div className="text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg p-5 text-center">
                  Nenhuma foto anexada neste RDO. As imagens anexadas são compactadas e incluídas automaticamente no PDF.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  {selected.photos.map((ph) => (
                    <div key={ph.id} className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50">
                      <div className="relative">
                        <img src={ph.dataUrl} alt={ph.caption} className="w-full h-36 object-cover" />
                        <div className="absolute bottom-1.5 right-1.5 flex items-center gap-1">
                          {ph.sizeBytes ? (
                            <span className="rounded bg-slate-900/75 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-white">
                              {formatFileSize(ph.sizeBytes)}
                              {ph.reductionPercent && ph.reductionPercent > 0 ? ` (-${ph.reductionPercent}%)` : ""}
                            </span>
                          ) : null}
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              ph.cloudAssetId ? "bg-emerald-600/90 text-white" : "bg-slate-800/75 text-slate-100"
                            }`}
                          >
                            {ph.cloudAssetId ? "Nuvem" : "Local"}
                          </span>
                        </div>
                      </div>
                      <div className="p-2 flex items-center gap-1.5">
                        <input
                          value={ph.caption}
                          onChange={(e) =>
                            updateRdo(selected.id, (r) => ({
                              ...r,
                              photos: r.photos.map((x) => (x.id === ph.id ? { ...x, caption: e.target.value } : x)),
                            }))
                          }
                          placeholder="Legenda da foto..."
                          className="flex-1 text-xs border border-slate-200 rounded px-2 py-1 bg-white"
                        />
                        <button
                          onClick={() => {
                            if (ph.cloudAssetId && apiConfig.baseUrl && saas.cloudSession?.accessToken) {
                              void deleteMedia(apiConfig.baseUrl, saas.cloudSession.accessToken, ph.cloudAssetId).catch(() => {});
                            }
                            updateRdo(selected.id, (r) => ({
                              ...r,
                              photos: r.photos.filter((x) => x.id !== ph.id),
                            }));
                          }}
                          className="text-slate-400 hover:text-red-600 p-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
};
