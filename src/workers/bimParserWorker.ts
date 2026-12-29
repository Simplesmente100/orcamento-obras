import { parseIfcWithWebIfc } from "../lib/webIfcEngine";

export interface BimWorkerRequest {
  type: "PARSE_IFC";
  buffer: ArrayBuffer;
  fileName: string;
  wasmPath?: string;
}

self.onmessage = async (event: MessageEvent<BimWorkerRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== "PARSE_IFC") return;
  try {
    const result = await parseIfcWithWebIfc(new Uint8Array(msg.buffer), msg.fileName, {
      wasmPath: msg.wasmPath,
      onProgress: (progress) => {
        self.postMessage({ type: "PROGRESS", progress });
      },
    });
    self.postMessage({ type: "RESULT", result });
  } catch (err) {
    self.postMessage({
      type: "ERROR",
      error: err instanceof Error ? err.message : String(err),
    });
  }
};