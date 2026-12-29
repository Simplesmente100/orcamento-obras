/**
 * Coordenação entre múltiplas abas do navegador (A-SYNC-001).
 * Usa BroadcastChannel('orcaobras-sync') com fallback via evento 'storage' de localStorage,
 * impedindo que duas abas abertas sobrescrevam silenciosamente o mesmo orçamento no IndexedDB.
 */
export interface TabBudgetSyncMessage {
  type: "budget_saved";
  budgetId: string;
  updatedAt: string;
  localVersion: number;
  senderTabId: string;
}

const CHANNEL_NAME = "orcaobras-sync";
const FALLBACK_STORAGE_KEY = "orcaobras_tab_sync_ping_v1";

const CURRENT_TAB_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

let sharedChannel: BroadcastChannel | null = null;

function getBroadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  if (!sharedChannel) {
    try {
      sharedChannel = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedChannel;
}

export function getCurrentTabId(): string {
  return CURRENT_TAB_ID;
}

export function notifyTabBudgetSaved(budgetId: string, updatedAt: string, localVersion: number): void {
  const msg: TabBudgetSyncMessage = {
    type: "budget_saved",
    budgetId,
    updatedAt,
    localVersion,
    senderTabId: CURRENT_TAB_ID,
  };
  const ch = getBroadcastChannel();
  if (ch) {
    try {
      ch.postMessage(msg);
      return;
    } catch {
      // fallback abaixo
    }
  }
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(msg));
    }
  } catch {
    // ignore storage restrictions
  }
}

export function subscribeTabBudgetSaved(
  onRemoteSave: (msg: TabBudgetSyncMessage) => void
): () => void {
  const handleMessage = (raw: unknown) => {
    if (!raw || typeof raw !== "object") return;
    const msg = raw as Partial<TabBudgetSyncMessage>;
    if (
      msg.type === "budget_saved" &&
      typeof msg.budgetId === "string" &&
      msg.senderTabId !== CURRENT_TAB_ID
    ) {
      onRemoteSave(msg as TabBudgetSyncMessage);
    }
  };

  let bc: BroadcastChannel | null = null;
  const onBcMessage = (ev: MessageEvent) => handleMessage(ev.data);
  if (typeof BroadcastChannel !== "undefined") {
    try {
      bc = new BroadcastChannel(CHANNEL_NAME);
      bc.addEventListener("message", onBcMessage);
    } catch {
      bc = null;
    }
  }

  const onStorage = (ev: StorageEvent) => {
    if (ev.key !== FALLBACK_STORAGE_KEY || !ev.newValue) return;
    try {
      handleMessage(JSON.parse(ev.newValue));
    } catch {
      // ignore malformed payload
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }

  return () => {
    if (bc) {
      bc.removeEventListener("message", onBcMessage);
      bc.close();
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}
