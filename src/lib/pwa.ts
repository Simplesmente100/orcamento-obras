import { useEffect, useState } from "react";

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export interface PwaStatus {
  isOnline: boolean;
  canInstall: boolean;
  isStandalone: boolean;
  swRegistered: boolean;
  installApp: () => Promise<boolean>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let swRegisteredFlag = false;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  listeners.forEach((fn) => fn());
}

export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  const mq = window.matchMedia?.("(display-mode: standalone)")?.matches ?? false;
  const iosStandalone = Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
  return mq || iosStandalone;
}

export function isOfflineCapable(): boolean {
  if (typeof window === "undefined") return false;
  return "serviceWorker" in navigator && "indexedDB" in window;
}

export function getNetworkStatusMeta(isOnline: boolean): {
  label: string;
  shortLabel: string;
  description: string;
} {
  if (isOnline) {
    return {
      label: "Online • Dados sincronizáveis",
      shortLabel: "Online",
      description: "Conectado à internet. Alterações salvas localmente em IndexedDB.",
    };
  }
  return {
    label: "Modo Offline (IndexedDB)",
    shortLabel: "Offline",
    description: "Sem conexão no canteiro. Seus orçamentos, medições e RDO continuam salvos localmente.",
  };
}

export function registerServiceWorker(): void {
  if (typeof window === "undefined" || typeof navigator === "undefined") return;
  if (!("serviceWorker" in navigator)) return;
  // Skip in Vitest / test environments
  if (typeof import.meta !== "undefined" && (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === "test") {
    return;
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    notifyListeners();
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    notifyListeners();
  });

  const isLocalhost =
    window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  if (window.location.protocol !== "https:" && !isLocalhost) return;

  const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/orcamento-obras/";
  const swUrl = `${base.endsWith("/") ? base : base + "/"}sw.js`;

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register(swUrl, { scope: base })
      .then(() => {
        swRegisteredFlag = true;
        notifyListeners();
      })
      .catch(() => {
        // Non-blocking: app continues functioning cleanly without SW
      });
  });
}

export async function triggerPwaInstall(): Promise<boolean> {
  if (!deferredPrompt) return false;
  await deferredPrompt.prompt();
  const choice = await deferredPrompt.userChoice;
  deferredPrompt = null;
  notifyListeners();
  return choice.outcome === "accepted";
}

export function usePwaStatus(): PwaStatus {
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [, setTick] = useState(0);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onChange = () => setTick((t) => t + 1);

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    listeners.add(onChange);

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      listeners.delete(onChange);
    };
  }, []);

  return {
    isOnline,
    canInstall: Boolean(deferredPrompt),
    isStandalone: isStandaloneDisplay(),
    swRegistered: swRegisteredFlag,
    installApp: triggerPwaInstall,
  };
}
