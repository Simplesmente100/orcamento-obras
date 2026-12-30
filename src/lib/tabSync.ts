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

import type { CloudSession } from "../types";

const CLOUD_SESSION_CHANNEL = "orcaobras_cloud_session_sync_v1";
interface CloudSessionTabMsg {
  type: "CLOUD_SESSION_UPDATED" | "CLOUD_SESSION_REQUEST" | "ORG_SWITCH_PREPARE";
  session?: CloudSession | null;
  senderTabId: string;
  ts: number;
}

let cloudCh: BroadcastChannel | null = null;
function getCloudSessionChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  if (!cloudCh) {
    try {
      cloudCh = new BroadcastChannel(CLOUD_SESSION_CHANNEL);
    } catch {
      cloudCh = null;
    }
  }
  return cloudCh;
}

export function broadcastCloudSessionUpdated(session: CloudSession | null): void {
  const msg: CloudSessionTabMsg = {
    type: "CLOUD_SESSION_UPDATED",
    session,
    senderTabId: getCurrentTabId(),
    ts: Date.now(),
  };
  try {
    getCloudSessionChannel()?.postMessage(msg);
  } catch {
    // ignore
  }
}

export function requestCloudSessionFromOtherTabs(timeoutMs = 180): Promise<CloudSession | null> {
  const ch = getCloudSessionChannel();
  if (!ch || typeof window === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (session: CloudSession | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      ch.removeEventListener("message", onMsg);
      resolve(session);
    };
    const onMsg = (ev: MessageEvent<CloudSessionTabMsg>) => {
      const data = ev.data;
      if (!data || data.senderTabId === getCurrentTabId()) return;
      if (data.type === "CLOUD_SESSION_UPDATED" && data.session?.accessToken) {
        finish(data.session);
      }
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    ch.addEventListener("message", onMsg);
    try {
      ch.postMessage({
        type: "CLOUD_SESSION_REQUEST",
        senderTabId: getCurrentTabId(),
        ts: Date.now(),
      } satisfies CloudSessionTabMsg);
    } catch {
      finish(null);
    }
  });
}

export function broadcastOrgSwitchPrepare(): void {
  try {
    getCloudSessionChannel()?.postMessage({
      type: "ORG_SWITCH_PREPARE",
      senderTabId: getCurrentTabId(),
      ts: Date.now(),
    } satisfies CloudSessionTabMsg);
  } catch {
    // ignore
  }
}

export function subscribeTabCloudSession(
  onSessionReceived: (session: CloudSession | null) => void,
  getCurrentSession: () => CloudSession | null,
  onOrgSwitchPrepare?: () => void
): () => void {
  const ch = getCloudSessionChannel();
  if (!ch) return () => {};
  const onMsg = (ev: MessageEvent<CloudSessionTabMsg>) => {
    const data = ev.data;
    if (!data || data.senderTabId === getCurrentTabId()) return;
    if (data.type === "CLOUD_SESSION_REQUEST") {
      const current = getCurrentSession();
      if (current?.accessToken) broadcastCloudSessionUpdated(current);
      return;
    }
    if (data.type === "ORG_SWITCH_PREPARE") {
      onOrgSwitchPrepare?.();
      return;
    }
    if (data.type === "CLOUD_SESSION_UPDATED") {
      onSessionReceived(data.session ?? null);
    }
  };
  ch.addEventListener("message", onMsg);
  return () => ch.removeEventListener("message", onMsg);
}
