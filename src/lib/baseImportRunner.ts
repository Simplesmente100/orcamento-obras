import type { BaseImportProgress } from "../types";
import {
  importBaseUniversal,
  type UniversalBaseImportOptions,
  type UniversalBaseImportResult,
  type UniversalImportResumeState,
} from "./universalBaseImporter";
import type {
  BaseImportWorkerRequest,
  BaseImportWorkerResponse,
} from "../workers/baseImportWorker";

export interface RunBaseImportParams {
  fileName: string;
  bytes: Uint8Array;
  options?: UniversalBaseImportOptions;
  signal?: AbortSignal;
  resumeState?: UniversalImportResumeState;
  onProgress?: (progress: BaseImportProgress) => void;
  /** Force main-thread batched execution (useful for tests or environments without Worker) */
  disableWorker?: boolean;
}

/**
 * Runs universal base import in a dedicated Web Worker when available in browser,
 * falling back seamlessly to batched async execution on the main thread (e.g. Node/Vitest).
 */
export async function runBaseImport(
  params: RunBaseImportParams
): Promise<UniversalBaseImportResult> {
  const {
    fileName,
    bytes,
    options,
    signal,
    resumeState,
    onProgress,
    disableWorker = false,
  } = params;

  const canUseWorker =
    !disableWorker &&
    typeof Worker !== "undefined" &&
    typeof window !== "undefined";

  if (!canUseWorker) {
    return importBaseUniversal({
      fileName,
      bytes,
      options,
      signal,
      resumeState,
      onProgress,
    });
  }

  return new Promise<UniversalBaseImportResult>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(
        new URL("../workers/baseImportWorker.ts", import.meta.url),
        { type: "module" }
      );
    } catch {
      // Fallback to main thread if Worker construction fails (e.g. CSP)
      void importBaseUniversal({
        fileName,
        bytes,
        options,
        signal,
        resumeState,
        onProgress,
      }).then(resolve, reject);
      return;
    }

    const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const baseUrl =
      typeof import.meta !== "undefined" && import.meta.env?.BASE_URL
        ? import.meta.env.BASE_URL
        : "/";
    const absoluteWasmUrl =
      options?.wasmUrl ??
      new URL(
        `${baseUrl.endsWith("/") ? baseUrl : baseUrl + "/"}sql-wasm.wasm`,
        window.location.origin
      ).toString();

    const cleanup = () => {
      if (signal) signal.removeEventListener("abort", handleAbort);
      worker.terminate();
    };

    const handleAbort = () => {
      const cancelMsg: BaseImportWorkerRequest = { type: "CANCEL", jobId };
      worker.postMessage(cancelMsg);
    };

    if (signal) {
      if (signal.aborted) {
        cleanup();
        void importBaseUniversal({
          fileName,
          bytes,
          options: { ...options, wasmUrl: absoluteWasmUrl },
          signal,
          resumeState,
          onProgress,
        }).then(resolve, reject);
        return;
      }
      signal.addEventListener("abort", handleAbort, { once: true });
    }

    worker.onmessage = (event: MessageEvent<BaseImportWorkerResponse>) => {
      const msg = event.data;
      if (!msg || msg.jobId !== jobId) return;
      if (msg.type === "PROGRESS") {
        onProgress?.(msg.progress);
      } else if (msg.type === "RESULT") {
        cleanup();
        resolve(msg.result);
      } else if (msg.type === "ERROR") {
        cleanup();
        reject(new Error(msg.message));
      }
    };

    worker.onerror = (err) => {
      cleanup();
      reject(new Error(err.message || "Falha inesperada no Web Worker de importação."));
    };

    const startMsg: BaseImportWorkerRequest = {
      type: "START",
      jobId,
      fileName,
      bytes,
      options: { ...options, wasmUrl: absoluteWasmUrl },
      resumeState,
    };
    worker.postMessage(startMsg);
  });
}
