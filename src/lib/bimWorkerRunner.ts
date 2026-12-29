import {
  parseIfcWithWebIfc,
  type BimParseProgress,
  type WebIfcParseResult,
} from "./webIfcEngine";

export async function parseIfcFileAsync(
  data: Uint8Array,
  fileName: string,
  options?: {
    onProgress?: (progress: BimParseProgress) => void;
    useWorkerThresholdBytes?: number;
  }
): Promise<WebIfcParseResult> {
  const threshold = options?.useWorkerThresholdBytes ?? 256 * 1024;
  const canUseWorker =
    typeof Worker !== "undefined" &&
    typeof window !== "undefined" &&
    data.byteLength >= threshold;

  if (!canUseWorker) {
    return parseIfcWithWebIfc(data, fileName, { onProgress: options?.onProgress });
  }

  const base =
    (typeof import.meta !== "undefined" &&
      (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL) ||
    "/orcamento-obras/";
  const cleanBase = base.endsWith("/") ? base : base + "/";
  const wasmPath = window.location.origin + cleanBase + "wasm/";

  return new Promise<WebIfcParseResult>((resolve, reject) => {
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL("../workers/bimParserWorker.ts", import.meta.url), {
        type: "module",
      });
    } catch {
      parseIfcWithWebIfc(data, fileName, { onProgress: options?.onProgress })
        .then(resolve)
        .catch(reject);
      return;
    }

    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data;
      if (msg?.type === "PROGRESS") {
        options?.onProgress?.(msg.progress);
      } else if (msg?.type === "RESULT") {
        worker?.terminate();
        resolve(msg.result as WebIfcParseResult);
      } else if (msg?.type === "ERROR") {
        worker?.terminate();
        reject(new Error(msg.error || "Erro ao ler arquivo IFC no Web Worker."));
      }
    };

    worker.onerror = () => {
      worker?.terminate();
      parseIfcWithWebIfc(data, fileName, { onProgress: options?.onProgress })
        .then(resolve)
        .catch(reject);
    };

    const copy = data.slice().buffer;
    worker.postMessage({ type: "PARSE_IFC", buffer: copy, fileName, wasmPath }, [copy]);
  });
}