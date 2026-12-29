import { ConfirmDialog, type ConfirmDialogState } from "./ConfirmDialog";
import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Cloud,
  CloudOff,
  Copy,
  Download,
  History,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import {
  listLocalRevisions,
  type LocalBudgetRevision,
} from "../lib/budgetRepository";
import {
  compressBackupToGzip,
  createLocalBackupEnvelope,
  planBackupRestore,
  readBackupFileBytes,
  validateBackupEnvelope,
  type BackupEnvelope,
  type BackupRestorePlan,
} from "../lib/backupManager";
import {
  createCloudRevision,
  createServerBackup,
  deleteServerBackup,
  downloadServerBackup,
  fetchCloudRevisions,
  listServerBackups,
  restoreServerBackup,
  type CloudRevisionItem,
  type ServerBackupMetadata,
} from "../lib/saasApi";
import { formatBRL } from "../lib/decimal";

type CenterTab = "pendencias" | "conflitos" | "lixeira" | "historico" | "backup";

function formatDateTime(iso?: string | null): string {
  if (!iso) return "—";
  // U-015: timestamps vindos do backend sem sufixo Z são UTC — normalizar antes de exibir no fuso local
  const normalized = /[zZ]|[+-]\d{2}:\d{2}$/.test(iso) ? iso : `${iso}Z`;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const SyncCenterModal: React.FC = () => {
  const {
    syncCenterOpen,
    setSyncCenterOpen,
    syncStatus,
    syncError,
    isOnline,
    isCloudMode,
    pendingSyncCount,
    budgetRecords,
    trashRecords,
    outboxOps,
    conflicts,
    activeBudget,
    company,
    saas,
    apiConfig,
    syncWithCloud,
    toggleBudgetSync,
    restoreBudgetFromTrash,
    purgeBudgetPermanently,
    resolveConflict,
    createManualVersionSnapshot,
    restoreLocalVersion,
    restoreCloudVersion,
    restoreFromBackupEnvelope,
    refreshRepositoryState,
  } = useApp();

  const [tab, setTab] = useState<CenterTab>("pendencias");

  useEffect(() => {
    if (!syncCenterOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSyncCenterOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [syncCenterOpen, setSyncCenterOpen]);
  const [busy, setBusy] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Histórico
  const [selectedBudgetId, setSelectedBudgetId] = useState<string>(activeBudget?.id ?? "");
  const [localRevs, setLocalRevs] = useState<LocalBudgetRevision[]>([]);
  const [cloudRevs, setCloudRevs] = useState<CloudRevisionItem[]>([]);
  const [snapshotLabel, setSnapshotLabel] = useState("");
  const [snapshotNotes, setSnapshotNotes] = useState("");

  // Backup
  const [includeTrashInBackup, setIncludeTrashInBackup] = useState(true);
  const [serverBackups, setServerBackups] = useState<ServerBackupMetadata[]>([]);
  const [serverBackupLabel, setServerBackupLabel] = useState("");
  const [pendingRestoreEnvelope, setPendingRestoreEnvelope] = useState<BackupEnvelope | null>(null);
  const [pendingRestorePlan, setPendingRestorePlan] = useState<BackupRestorePlan | null>(null);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!syncCenterOpen) return;
    if (conflicts.length > 0) {
      setTab("conflitos");
    }
    if (activeBudget?.id) {
      setSelectedBudgetId(activeBudget.id);
    }
  }, [syncCenterOpen, conflicts.length, activeBudget?.id]);

  // Carrega revisões locais e da nuvem quando a aba Histórico está aberta
  useEffect(() => {
    if (!syncCenterOpen || tab !== "historico" || !selectedBudgetId) return;
    let cancelled = false;
    void listLocalRevisions(selectedBudgetId).then((list) => {
      if (!cancelled) setLocalRevs(list);
    });
    if (isCloudMode && saas.cloudSession && apiConfig.baseUrl) {
      void fetchCloudRevisions(apiConfig.baseUrl, saas.cloudSession.accessToken, selectedBudgetId)
        .then((list) => {
          if (!cancelled) setCloudRevs(list);
        })
        .catch(() => {
          if (!cancelled) setCloudRevs([]);
        });
    } else {
      setCloudRevs([]);
    }
    return () => {
      cancelled = true;
    };
  }, [syncCenterOpen, tab, selectedBudgetId, isCloudMode, saas.cloudSession, apiConfig.baseUrl]);

  // Carrega backups no servidor quando a aba Backup está aberta
  useEffect(() => {
    if (!syncCenterOpen || tab !== "backup") return;
    if (!isCloudMode || !saas.cloudSession || !apiConfig.baseUrl) {
      setServerBackups([]);
      return;
    }
    let cancelled = false;
    void listServerBackups(apiConfig.baseUrl, saas.cloudSession.accessToken)
      .then((res) => {
        if (!cancelled) setServerBackups(res.items);
      })
      .catch(() => {
        if (!cancelled) setServerBackups([]);
      });
    return () => {
      cancelled = true;
    };
  }, [syncCenterOpen, tab, isCloudMode, saas.cloudSession, apiConfig.baseUrl]);

  if (!syncCenterOpen) return null;

  const runAction = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setFeedback(null);
    try {
      const msg = await fn();
      if (msg) setFeedback({ type: "ok", text: msg });
    } catch (err) {
      setFeedback({ type: "err", text: err instanceof Error ? err.message : "Erro na operação." });
    } finally {
      setBusy(false);
    }
  };

  const handleExportLocalBackup = async (useGzip: boolean) => {
    await runAction(async () => {
      const allRecs = [...budgetRecords, ...trashRecords];
      const envelope = await createLocalBackupEnvelope(allRecs, {
        includeTrash: includeTrashInBackup,
        company,
      });
      let blob: Blob;
      let filename: string;
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      if (useGzip) {
        const packed = await compressBackupToGzip(envelope);
        blob = new Blob([packed.bytes as unknown as BlobPart], { type: packed.mimeType });
        filename = `orcaobras-backup-${stamp}${packed.extension}`;
      } else {
        blob = new Blob([JSON.stringify(envelope, null, 2)], { type: "application/json" });
        filename = `orcaobras-backup-${stamp}.json`;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      return `Backup exportado (${envelope.budget_count} orçamento(s)) • SHA-256: ${envelope.sha256.slice(0, 12)}...`;
    });
  };

  const handleBackupFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    await runAction(async () => {
      const buf = new Uint8Array(await file.arrayBuffer());
      const jsonText = await readBackupFileBytes(buf);
      const validation = await validateBackupEnvelope(jsonText);
      if (!validation.valid || !validation.envelope) {
        throw new Error(validation.error || "Arquivo de backup inválido.");
      }
      const existingIds = new Set([...budgetRecords, ...trashRecords].map((r) => r.id));
      const plan = planBackupRestore(validation.envelope, existingIds);
      setPendingRestoreEnvelope(validation.envelope);
      setPendingRestorePlan(plan);
      setConfirmOverwrite(false);
      return `Backup verificado com sucesso (SHA-256 íntegro, schema v${validation.envelope.schema_version}). Revise abaixo antes de confirmar.`;
    });
  };

  const handleConfirmRestore = async (mode: "merge" | "replace") => {
    if (!pendingRestoreEnvelope) return;
    await runAction(async () => {
      const res = await restoreFromBackupEnvelope(pendingRestoreEnvelope, mode, confirmOverwrite);
      setPendingRestoreEnvelope(null);
      setPendingRestorePlan(null);
      return `Restauração concluída: ${res.added} adicionado(s), ${res.updated} atualizado(s), ${res.skipped} preservado(s).`;
    });
  };

  const tabs: Array<{ id: CenterTab; label: string; badge?: number }> = [
    { id: "pendencias", label: "Sincronização & Fila", badge: pendingSyncCount > 0 ? pendingSyncCount : undefined },
    { id: "conflitos", label: "Conflitos", badge: conflicts.length > 0 ? conflicts.length : undefined },
    { id: "lixeira", label: "Lixeira", badge: trashRecords.length > 0 ? trashRecords.length : undefined },
    { id: "historico", label: "Histórico de Versões" },
    { id: "backup", label: "Backup & Restauração" },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-3 sm:p-6 backdrop-blur-xs">
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600/10 text-brand-600 dark:bg-brand-500/20 dark:text-brand-400">
              {isOnline ? <Cloud className="h-5 w-5" /> : <CloudOff className="h-5 w-5 text-amber-600" />}
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Central de Armazenamento, Sincronização & Backup
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Fonte local única em IndexedDB • Status:{" "}
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  {syncStatus === "synced"
                    ? "Sincronizado"
                    : syncStatus === "syncing"
                      ? "Sincronizando..."
                      : syncStatus === "conflict"
                        ? "Conflito detectado"
                        : syncStatus === "offline"
                          ? "Offline (fila ativa)"
                          : syncStatus === "error"
                            ? "Erro na sincronização"
                            : "Salvo localmente"}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isCloudMode && (
              <button
                type="button"
                disabled={busy || !isOnline}
                onClick={() =>
                  void runAction(async () => {
                    const summary = await syncWithCloud();
                    return `Sincronização concluída: ${summary.pushedCount} enviado(s), ${summary.pulledCount} baixado(s), ${summary.conflicts.length} conflito(s).`;
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
                Sincronizar agora
              </button>
            )}
            <button
              type="button"
              onClick={() => setSyncCenterOpen(false)}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
              aria-label="Fechar"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap gap-1 border-b border-slate-200 bg-slate-50 px-5 pt-2 dark:border-slate-800 dark:bg-slate-950/50">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-t-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                tab === t.id
                  ? "border-b-2 border-brand-600 bg-white text-brand-700 dark:bg-slate-900 dark:text-brand-400"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              <span>{t.label}</span>
              {t.badge !== undefined && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                    t.id === "conflitos"
                      ? "bg-red-100 text-red-700 dark:bg-red-900/60 dark:text-red-200"
                      : "bg-brand-100 text-brand-700 dark:bg-brand-900/60 dark:text-brand-200"
                  }`}
                >
                  {t.badge}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Feedback */}
        {(feedback || syncError) && (
          <div
            className={`mx-5 mt-3 flex items-center justify-between gap-2 rounded-lg border px-3.5 py-2 text-xs ${
              feedback?.type === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                : "border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200"
            }`}
          >
            <span>{feedback?.text || syncError}</span>
            <button type="button" onClick={() => setFeedback(null)} className="text-current opacity-70 hover:opacity-100">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* TAB 1: PENDÊNCIAS & SINCRONIZAÇÃO SELETIVA */}
          {tab === "pendencias" && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Orçamentos ativos</div>
                  <div className="mt-1 text-xl font-bold text-slate-900 dark:text-slate-100">{budgetRecords.length}</div>
                </div>
                <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Alterações pendentes</div>
                  <div className="mt-1 text-xl font-bold text-amber-600">{pendingSyncCount}</div>
                </div>
                <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Operações na fila (outbox)</div>
                  <div className="mt-1 text-xl font-bold text-brand-600">{outboxOps.length}</div>
                </div>
              </div>

              <div>
                <h3 className="mb-2 text-sm font-semibold text-slate-800 dark:text-slate-200">
                  Sincronização seletiva por orçamento
                </h3>
                <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                  {budgetRecords.map((rec) => {
                    const hasPendingOp = outboxOps.some((op) => op.budgetId === rec.id);
                    return (
                      <div key={rec.id} className="flex flex-wrap items-center justify-between gap-3 p-3.5">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {rec.budget.name}
                            </span>
                            {rec.meta.conflict ? (
                              <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-700">
                                Conflito
                              </span>
                            ) : !rec.meta.syncEnabled ? (
                              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                Apenas local
                              </span>
                            ) : rec.meta.dirty || hasPendingOp ? (
                              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                                Pendente de envio
                              </span>
                            ) : (
                              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                                Sincronizado (v{rec.meta.baseRevision})
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            Atualizado: {formatDateTime(rec.budget.updatedAt)} • Última nuvem:{" "}
                            {formatDateTime(rec.meta.lastSyncedAt)}
                          </div>
                        </div>

                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                          <input
                            type="checkbox"
                            checked={rec.meta.syncEnabled}
                            onChange={(e) => void toggleBudgetSync(rec.id, e.target.checked)}
                            className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                          />
                          <span>Sincronizar na nuvem</span>
                        </label>
                      </div>
                    );
                  })}
                </div>
              </div>

              {outboxOps.length > 0 && (
                <div>
                  <h3 className="mb-2 text-sm font-semibold text-slate-800 dark:text-slate-200">
                    Fila persistente de operações (retry automático exponencial)
                  </h3>
                  <div className="space-y-2">
                    {outboxOps.map((op) => (
                      <div
                        key={op.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-800/40"
                      >
                        <div>
                          <span className="font-semibold uppercase text-brand-700 dark:text-brand-300">{op.kind}</span>{" "}
                          • Orçamento <span className="font-mono">{op.budgetId.slice(0, 12)}</span> • Tentativas:{" "}
                          {op.attempts}
                          {op.lastError && <div className="text-red-600">Último erro: {op.lastError}</div>}
                        </div>
                        <span className="text-[11px] text-slate-500">{formatDateTime(op.createdAt)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: CONFLITOS */}
          {tab === "conflitos" && (
            <div className="space-y-4">
              {conflicts.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 py-10 text-center dark:border-slate-700">
                  <CheckCircle2 className="h-8 w-8 text-emerald-500" />
                  <p className="mt-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
                    Nenhum conflito pendente
                  </p>
                  <p className="text-xs text-slate-500">
                    Quando dois dispositivos editarem a mesma revisão, a comparação aparecerá aqui.
                  </p>
                </div>
              ) : (
                conflicts.map((c) => (
                  <div
                    key={c.budgetId}
                    className="rounded-xl border border-red-200 bg-red-50/40 p-4 space-y-3 dark:border-red-900/60 dark:bg-red-950/20"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <AlertTriangle className="h-5 w-5 text-red-600 shrink-0" />
                        <div>
                          <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                            {c.localBudget.name}
                          </h4>
                          <p className="text-xs text-red-700 dark:text-red-300">
                            {c.code === "DELETED_ON_SERVER"
                              ? "Este orçamento foi movido para a lixeira em outro dispositivo."
                              : `Base local: v${c.baseRevision} • Versão atual no servidor: v${c.serverRevision}`}
                          </p>
                        </div>
                      </div>
                      <span className="rounded bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700">
                        Campos alterados: {c.diff.changedFields.join(", ")}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-900">
                        <div className="font-bold text-brand-700 dark:text-brand-400">Versão Local (este dispositivo)</div>
                        <div className="mt-1.5 space-y-1 text-slate-600 dark:text-slate-300">
                          <div>Nome: <strong>{c.localBudget.name}</strong></div>
                          <div>Etapas / Itens: {c.diff.stageCountLocal} / {c.diff.itemCountLocal}</div>
                          <div>Total c/ BDI: <strong>{formatBRL(c.diff.totalWithBdiLocal)}</strong></div>
                          <div>Atualizado em: {formatDateTime(c.diff.localUpdatedAt)}</div>
                        </div>
                      </div>

                      <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-900">
                        <div className="font-bold text-emerald-700 dark:text-emerald-400">
                          Versão do Servidor (v{c.serverRevision})
                        </div>
                        <div className="mt-1.5 space-y-1 text-slate-600 dark:text-slate-300">
                          <div>Nome: <strong>{c.serverBudget.name}</strong></div>
                          <div>Etapas / Itens: {c.diff.stageCountServer} / {c.diff.itemCountServer}</div>
                          <div>Total c/ BDI: <strong>{formatBRL(c.diff.totalWithBdiServer)}</strong></div>
                          <div>Atualizado em: {formatDateTime(c.serverUpdatedAt)}</div>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            await resolveConflict(c.budgetId, "keep_local");
                            return "Conflito resolvido: versão local mantida (cópia do servidor arquivada no histórico).";
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                      >
                        <ShieldCheck className="h-3.5 w-3.5" />
                        Manter local
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            await resolveConflict(c.budgetId, "keep_server");
                            return "Conflito resolvido: versão do servidor aplicada (cópia local salva no histórico).";
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                      >
                        <Cloud className="h-3.5 w-3.5" />
                        Manter servidor
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            await resolveConflict(c.budgetId, "duplicate_local");
                            return "Conflito resolvido: versão local duplicada como cópia e servidor mantido no original.";
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        Duplicar como cópia
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* TAB 3: LIXEIRA (SOFT DELETE + TOMBSTONES) */}
          {tab === "lixeira" && (
            <div className="space-y-3">
              {trashRecords.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 py-10 text-center dark:border-slate-700">
                  <Trash2 className="h-8 w-8 text-slate-400" />
                  <p className="mt-2 text-sm font-semibold text-slate-700 dark:text-slate-200">Lixeira vazia</p>
                  <p className="text-xs text-slate-500">
                    Orçamentos excluídos ficam aqui (soft delete sincronizado) e podem ser restaurados ou purgados.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                  {trashRecords.map((rec) => (
                    <div key={rec.id} className="flex flex-wrap items-center justify-between gap-3 p-3.5">
                      <div>
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {rec.budget.name}
                        </div>
                        <div className="text-xs text-slate-500">
                          Excluído em: {formatDateTime(rec.meta.deletedAt)} • {rec.budget.uf}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void runAction(async () => {
                              await restoreBudgetFromTrash(rec.id);
                              return `Orçamento "${rec.budget.name}" restaurado da lixeira.`;
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Restaurar
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setConfirmState({
                              title: "Excluir permanentemente",
                              message: `Excluir permanentemente "${rec.budget.name}"? Essa ação remove o orçamento e seu histórico definitivamente.`,
                              confirmLabel: "Excluir definitivamente",
                              tone: "danger",
                              onConfirm: () => {
                                void runAction(async () => {
                                  await purgeBudgetPermanently(rec.id);
                                  return `Orçamento "${rec.budget.name}" purgado definitivamente.`;
                                });
                              },
                            });
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Purgar
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: HISTÓRICO DE ALTERAÇÕES (LOCAL + SERVIDOR) */}
          {tab === "historico" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[220px] flex-1">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Orçamento selecionado
                  </label>
                  <select
                    value={selectedBudgetId}
                    onChange={(e) => setSelectedBudgetId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-800"
                  >
                    {budgetRecords.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.budget.name} ({r.budget.uf})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-[200px] flex-1">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Rótulo do snapshot manual
                  </label>
                  <input
                    type="text"
                    value={snapshotLabel}
                    onChange={(e) => setSnapshotLabel(e.target.value)}
                    placeholder="Ex.: Fechamento antes da licitação"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy || !selectedBudgetId}
                  onClick={() =>
                    void runAction(async () => {
                      const lbl = snapshotLabel.trim() || "Snapshot manual";
                      await createManualVersionSnapshot(selectedBudgetId, lbl, snapshotNotes);
                      if (isCloudMode && saas.cloudSession && apiConfig.baseUrl) {
                        try {
                          await createCloudRevision(apiConfig.baseUrl, saas.cloudSession.accessToken, selectedBudgetId, {
                            label: lbl,
                            notes: snapshotNotes,
                          });
                        } catch {
                          // fallback local ok
                        }
                      }
                      setSnapshotLabel("");
                      setSnapshotNotes("");
                      const [lRevs, cRevs] = await Promise.all([
                        listLocalRevisions(selectedBudgetId),
                        isCloudMode && saas.cloudSession && apiConfig.baseUrl
                          ? fetchCloudRevisions(apiConfig.baseUrl, saas.cloudSession.accessToken, selectedBudgetId).catch(
                              () => []
                            )
                          : Promise.resolve([]),
                      ]);
                      setLocalRevs(lRevs);
                      setCloudRevs(cRevs);
                      return `Snapshot "${lbl}" registrado.`;
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  <History className="h-3.5 w-3.5" />
                  Criar snapshot
                </button>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* Versões na Nuvem */}
                <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                  <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                    Revisões no Servidor ({cloudRevs.length})
                  </h4>
                  {cloudRevs.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      {isCloudMode
                        ? "Nenhuma revisão salva no servidor para este orçamento ainda."
                        : "Conecte sua conta na nuvem para visualizar revisões no servidor."}
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                      {cloudRevs.map((rev) => (
                        <div
                          key={rev.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 p-2.5 text-xs dark:border-slate-700"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="rounded bg-brand-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-brand-700">
                                {rev.revision_code}
                              </span>
                              <span className="truncate font-semibold text-slate-800 dark:text-slate-100">
                                {rev.label}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              {formatDateTime(rev.created_at)} • v{rev.version} • {formatBRL(rev.total_with_bdi)}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setConfirmState({
                                title: "Restaurar revisão do servidor",
                                message: `Restaurar a revisão "${rev.revision_code}" do servidor?`,
                                confirmLabel: "Restaurar",
                                tone: "primary",
                                onConfirm: () => {
                                  void runAction(async () => {
                                    await restoreCloudVersion(selectedBudgetId, rev.id);
                                    return `Revisão ${rev.revision_code} restaurada com sucesso.`;
                                  });
                                },
                              });
                            }}
                            className="shrink-0 rounded-md border border-slate-300 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200"
                          >
                            Restaurar
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Versões Locais */}
                <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                  <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                    Histórico Local — IndexedDB ({localRevs.length})
                  </h4>
                  {localRevs.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      Nenhum snapshot local criado para este orçamento ainda.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                      {localRevs.map((rev) => (
                        <div
                          key={rev.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 p-2.5 text-xs dark:border-slate-700"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                                {rev.revisionCode}
                              </span>
                              <span className="truncate font-semibold text-slate-800 dark:text-slate-100">
                                {rev.label}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              {formatDateTime(rev.createdAt)} • {rev.stageCount} etapa(s) • {formatBRL(rev.totalWithBdi)}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setConfirmState({
                                title: "Restaurar snapshot local",
                                message: `Restaurar o snapshot local "${rev.revisionCode}"?`,
                                confirmLabel: "Restaurar",
                                tone: "primary",
                                onConfirm: () => {
                                  void runAction(async () => {
                                    await restoreLocalVersion(selectedBudgetId, rev.id);
                                    return `Snapshot local ${rev.revisionCode} restaurado.`;
                                  });
                                },
                              });
                            }}
                            className="shrink-0 rounded-md border border-slate-300 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200"
                          >
                            Restaurar
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 5: BACKUP & RESTAURAÇÃO (LOCAL SHA-256 + SERVIDOR) */}
          {tab === "backup" && (
            <div className="space-y-5">
              {/* Local Backup */}
              <div className="rounded-xl border border-slate-200 p-4 space-y-3 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      Backup Local Completo (com Checksum SHA-256 e Schema v2.0)
                    </h4>
                    <p className="text-xs text-slate-500">
                      Exporta todos os orçamentos e configurações com verificação criptográfica de integridade.
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={includeTrashInBackup}
                      onChange={(e) => setIncludeTrashInBackup(e.target.checked)}
                      className="rounded border-slate-300 text-brand-600"
                    />
                    Incluir lixeira
                  </label>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleExportLocalBackup(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Exportar Compactado (.json.gz)
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleExportLocalBackup(false)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <Archive className="h-3.5 w-3.5" />
                    Exportar JSON (.json)
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,.gz,.json.gz"
                    onChange={handleBackupFileSelected}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Validar e Restaurar Arquivo
                  </button>
                </div>

                {pendingRestoreEnvelope && pendingRestorePlan && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs space-y-2.5 dark:border-amber-800 dark:bg-amber-950/40">
                    <div className="font-bold text-amber-900 dark:text-amber-200">
                      Prévia da Restauração (SHA-256 verificado)
                    </div>
                    <div className="text-amber-800 dark:text-amber-300">
                      Total no arquivo: <strong>{pendingRestorePlan.totalInBackup}</strong> • Novos:{" "}
                      <strong>{pendingRestorePlan.toAdd.length}</strong> • Já existentes (seriam sobrescritos):{" "}
                      <strong>{pendingRestorePlan.toOverwrite.length}</strong>
                    </div>
                    {pendingRestorePlan.toOverwrite.length > 0 && (
                      <label className="inline-flex items-center gap-2 font-semibold text-amber-900 dark:text-amber-200">
                        <input
                          type="checkbox"
                          checked={confirmOverwrite}
                          onChange={(e) => setConfirmOverwrite(e.target.checked)}
                          className="rounded border-amber-400"
                        />
                        Confirmo que desejo sobrescrever os {pendingRestorePlan.toOverwrite.length} orçamento(s) existente(s)
                      </label>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleConfirmRestore("merge")}
                        className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
                      >
                        Restaurar (Mesclar)
                      </button>
                      <button
                        type="button"
                        disabled={busy || (pendingRestorePlan.toOverwrite.length > 0 && !confirmOverwrite)}
                        onClick={() => void handleConfirmRestore("replace")}
                        className="rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                      >
                        Restaurar e Sobrescrever
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPendingRestoreEnvelope(null);
                          setPendingRestorePlan(null);
                        }}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700"
                      >
                        Cancelar
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Server Backups */}
              <div className="rounded-xl border border-slate-200 p-4 space-y-3 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      Backups no Servidor ({serverBackups.length}/10)
                    </h4>
                    <p className="text-xs text-slate-500">
                      Snapshots completos armazenados com segurança na nuvem por organização.
                    </p>
                  </div>
                </div>

                {isCloudMode && saas.cloudSession && apiConfig.baseUrl ? (
                  <>
                    <div className="flex flex-wrap gap-2">
                      <input
                        type="text"
                        value={serverBackupLabel}
                        onChange={(e) => setServerBackupLabel(e.target.value)}
                        placeholder="Rótulo opcional (ex.: Fechamento mensal)"
                        className="min-w-[220px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            const created = await createServerBackup(
                              apiConfig.baseUrl,
                              saas.cloudSession!.accessToken,
                              { label: serverBackupLabel, includeTrash: includeTrashInBackup }
                            );
                            setServerBackupLabel("");
                            const list = await listServerBackups(apiConfig.baseUrl, saas.cloudSession!.accessToken);
                            setServerBackups(list.items);
                            return `Backup criado no servidor (${created.budget_count} orçamento(s)).`;
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                      >
                        <Cloud className="h-3.5 w-3.5" />
                        Criar Backup no Servidor
                      </button>
                    </div>

                    {serverBackups.length > 0 && (
                      <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                        {serverBackups.map((bk) => (
                          <div key={bk.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
                            <div>
                              <div className="font-semibold text-slate-900 dark:text-slate-100">{bk.label}</div>
                              <div className="text-[11px] text-slate-500">
                                {formatDateTime(bk.created_at)} • {bk.budget_count} orçamento(s) • SHA-256:{" "}
                                <span className="font-mono">{bk.sha256_checksum.slice(0, 12)}</span>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(async () => {
                                    const env = await downloadServerBackup(
                                      apiConfig.baseUrl,
                                      saas.cloudSession!.accessToken,
                                      bk.id
                                    );
                                    const blob = new Blob([JSON.stringify(env, null, 2)], {
                                      type: "application/json",
                                    });
                                    const url = URL.createObjectURL(blob);
                                    const a = document.createElement("a");
                                    a.href = url;
                                    a.download = `server-backup-${bk.id.slice(0, 8)}.json`;
                                    a.click();
                                    URL.revokeObjectURL(url);
                                    return "Backup baixado do servidor.";
                                  })
                                }
                                className="rounded border border-slate-300 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                Baixar
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setConfirmState({
                                    title: "Restaurar backup do servidor",
                                    message: `Restaurar o backup "${bk.label}" no servidor e sincronizar com este dispositivo?`,
                                    confirmLabel: "Restaurar e sincronizar",
                                    tone: "primary",
                                    onConfirm: () => {
                                      void runAction(async () => {
                                        await restoreServerBackup(apiConfig.baseUrl, saas.cloudSession!.accessToken, {
                                          backupId: bk.id,
                                          mode: "merge",
                                          confirmOverwrite: true,
                                        });
                                        await syncWithCloud();
                                        await refreshRepositoryState();
                                        return "Backup do servidor restaurado e sincronizado.";
                                      });
                                    },
                                  });
                                }}
                                className="rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
                              >
                                Restaurar
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setConfirmState({
                                    title: "Excluir backup do servidor",
                                    message: `Excluir o backup "${bk.label}" do servidor?`,
                                    confirmLabel: "Excluir backup",
                                    tone: "danger",
                                    onConfirm: () => {
                                      void runAction(async () => {
                                        await deleteServerBackup(
                                          apiConfig.baseUrl,
                                          saas.cloudSession!.accessToken,
                                          bk.id
                                        );
                                        setServerBackups((prev) => prev.filter((x) => x.id !== bk.id));
                                        return "Backup removido do servidor.";
                                      });
                                    },
                                  });
                                }}
                                className="rounded border border-red-200 px-2 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50"
                              >
                                Excluir
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-xs text-slate-500">
                    Entre com sua conta na nuvem para criar e restaurar backups remotos no servidor.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      <ConfirmDialog state={confirmState} onClose={() => setConfirmState(null)} />
    </div>
  );
};
