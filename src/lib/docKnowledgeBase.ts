export interface TechnicalDocChunk {
  chunkIndex: number;
  text: string;
}

export interface TechnicalDocument {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  chunks: TechnicalDocChunk[];
  uploadedAt: string;
}

const DB_NAME = "orcaobras_docs_v1";
const DB_VERSION = 1;
const STORE_DOCS = "documents";

function openDocsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB indisponível."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_DOCS)) {
        db.createObjectStore(STORE_DOCS, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Erro ao abrir IndexedDB de documentos."));
  });
}

export function chunkText(text: string, chunkSize = 800, overlap = 120): TechnicalDocChunk[] {
  const clean = text.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim();
  if (!clean) return [];
  const chunks: TechnicalDocChunk[] = [];
  let start = 0;
  let idx = 0;
  while (start < clean.length) {
    const end = Math.min(clean.length, start + chunkSize);
    chunks.push({ chunkIndex: idx++, text: clean.slice(start, end).trim() });
    if (end >= clean.length) break;
    start = Math.max(0, end - overlap);
  }
  return chunks;
}

export async function extractTextFromUploadedFile(file: File): Promise<string> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".txt") || lower.endsWith(".md") || lower.endsWith(".csv")) {
    return file.text();
  }
  if (lower.endsWith(".pdf")) {
    const pdfjs = await import("pdfjs-dist");
    const base =
      (typeof import.meta !== "undefined" &&
        (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL) ||
      "/orcamento-obras/";
    const cleanBase = base.endsWith("/") ? base : base + "/";
    pdfjs.GlobalWorkerOptions.workerSrc = cleanBase + "wasm/pdf.worker.min.mjs";
    const buf = new Uint8Array(await file.arrayBuffer());
    const pdf = await pdfjs.getDocument({ data: buf }).promise;
    const pages: string[] = [];
    const maxPages = Math.min(pdf.numPages, 60);
    for (let p = 1; p <= maxPages; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      const pageText = content.items
        .map((it) => ("str" in it ? String((it as { str: string }).str) : ""))
        .join(" ");
      if (pageText.trim()) pages.push("[Pág. " + p + "] " + pageText.trim());
    }
    return pages.join("\n\n");
  }
  throw new Error("Formato não suportado. Envie arquivos PDF, TXT ou MD.");
}

export async function saveTechnicalDocument(doc: TechnicalDocument): Promise<void> {
  const db = await openDocsDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_DOCS, "readwrite");
    tx.objectStore(STORE_DOCS).put(doc);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function listTechnicalDocuments(): Promise<TechnicalDocument[]> {
  try {
    const db = await openDocsDb();
    const rows = await new Promise<TechnicalDocument[]>((resolve, reject) => {
      const tx = db.transaction(STORE_DOCS, "readonly");
      const req = tx.objectStore(STORE_DOCS).getAll();
      req.onsuccess = () => resolve((req.result as TechnicalDocument[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  } catch {
    return [];
  }
}

export async function deleteTechnicalDocument(id: string): Promise<void> {
  try {
    const db = await openDocsDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_DOCS, "readwrite");
      tx.objectStore(STORE_DOCS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}