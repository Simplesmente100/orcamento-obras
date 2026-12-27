/**
 * Compressão client-side de fotos do RDO via Canvas (max 1280px, qualidade 0.78).
 * Reduz o consumo de IndexedDB (modo offline) e banda de upload S3/R2 (modo nuvem).
 */

export interface ScaledDimensions {
  width: number;
  height: number;
}

export interface CompressedRdoImage {
  dataUrl: string;
  width: number;
  height: number;
  originalBytes: number;
  compressedBytes: number;
  reductionPercent: number;
  mimeType: string;
  filename: string;
}

export interface CompressOptions {
  maxDimension?: number;
  quality?: number;
  mimeType?: "image/jpeg" | "image/webp";
}

export function computeScaledDimensions(
  width: number,
  height: number,
  maxDimension = 1280
): ScaledDimensions {
  if (width <= 0 || height <= 0) {
    return { width: 1, height: 1 };
  }
  const longest = Math.max(width, height);
  if (longest <= maxDimension) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) return dataUrl.length;
  const b64 = dataUrl.slice(commaIdx + 1).replace(/\s/g, "");
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

export function computeReductionPercent(originalBytes: number, compressedBytes: number): number {
  if (originalBytes <= 0) return 0;
  const ratio = ((originalBytes - compressedBytes) / originalBytes) * 100;
  return Math.max(0, Math.min(99, Math.round(ratio)));
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

export function compressRdoImage(
  file: File,
  options: CompressOptions = {}
): Promise<CompressedRdoImage> {
  const maxDimension = options.maxDimension ?? 1280;
  const quality = options.quality ?? 0.78;
  const targetMime = options.mimeType ?? "image/jpeg";
  const originalBytes = file.size;

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Erro ao ler arquivo de imagem."));
    reader.onload = () => {
      const rawDataUrl = String(reader.result || "");
      const img = new Image();
      img.onload = () => {
        const dims = computeScaledDimensions(img.width, img.height, maxDimension);
        const canvas = document.createElement("canvas");
        canvas.width = dims.width;
        canvas.height = dims.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          const fallbackBytes = estimateDataUrlBytes(rawDataUrl);
          resolve({
            dataUrl: rawDataUrl,
            width: img.width,
            height: img.height,
            originalBytes,
            compressedBytes: fallbackBytes,
            reductionPercent: computeReductionPercent(originalBytes, fallbackBytes),
            mimeType: file.type || "image/jpeg",
            filename: file.name,
          });
          return;
        }
        ctx.drawImage(img, 0, 0, dims.width, dims.height);
        let compressedUrl = canvas.toDataURL(targetMime, quality);
        let usedMime: string = targetMime;
        if (!compressedUrl.startsWith(`data:${targetMime}`)) {
          compressedUrl = canvas.toDataURL("image/jpeg", quality);
          usedMime = "image/jpeg";
        }
        const compressedBytes = estimateDataUrlBytes(compressedUrl);
        resolve({
          dataUrl: compressedUrl,
          width: dims.width,
          height: dims.height,
          originalBytes,
          compressedBytes,
          reductionPercent: computeReductionPercent(originalBytes, compressedBytes),
          mimeType: usedMime,
          filename: file.name.replace(/\.[^.]+$/, usedMime === "image/webp" ? ".webp" : ".jpg"),
        });
      };
      img.onerror = () => {
        const fallbackBytes = estimateDataUrlBytes(rawDataUrl);
        resolve({
          dataUrl: rawDataUrl,
          width: 0,
          height: 0,
          originalBytes,
          compressedBytes: fallbackBytes,
          reductionPercent: 0,
          mimeType: file.type || "image/jpeg",
          filename: file.name,
        });
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  });
}
