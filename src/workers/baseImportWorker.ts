import type { BaseImportProgress } from "../types";
import {
  importBaseUniversal,
  type UniversalBaseImportOptions,
  type UniversalBaseImportResult,
  type UniversalImportResumeState,
} from "../lib/universalBaseImporter";

export type BaseImportWorkerRequest =
  | {
      type: "START";
      jobId: string;
      fileName: string;
      bytes: Uint8Array;
      options?: UniversalBaseImportOptions;
      resumeState?: UniversalImportResumeState;
    }
  | {
      type: "CANCEL";
      jobId: string;
    };

export type BaseImportWorkerResponse =
  | { type: "PROGRESS"; jobId: string; progress: BaseImportProgress }
  | { type: "RESULT"; jobId: string; result: UniversalBaseImportResult }
  | { type: "ERROR"; jobId: string; message: string };

const activeControllers = new Map<string, AbortController>();

self.onmessage = async (event: MessageEvent<BaseImportWorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === "CANCEL") {
    const ctrl = activeControllers.get(msg.jobId);
    if (ctrl) ctrl.abort();
    return;
  }

  if (msg.type === "START") {
    const controller = new AbortController();
    activeControllers.set(msg.jobId, controller);
    try {
      const result = await importBaseUniversal({
        fileName: msg.fileName,
        bytes: msg.bytes,
        options: msg.options,
        signal: controller.signal,
        resumeState: msg.resumeState,
        onProgress: (progress) => {
          const out: BaseImportWorkerResponse = {
            type: "PROGRESS",
            jobId: msg.jobId,
            progress,
          };
          self.postMessage(out);
        },
      });
      const out: BaseImportWorkerResponse = {
        type: "RESULT",
        jobId: msg.jobId,
        result,
      };
      self.postMessage(out);
    } catch (err) {
      const out: BaseImportWorkerResponse = {
        type: "ERROR",
        jobId: msg.jobId,
        message: err instanceof Error ? err.message : "Erro ao processar importação no Web Worker.",
      };
      self.postMessage(out);
    } finally {
      activeControllers.delete(msg.jobId);
    }
  }
};
