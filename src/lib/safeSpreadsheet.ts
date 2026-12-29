/**
 * Leitor seguro de planilhas (.xlsx / .csv) baseado em ExcelJS (substitui SheetJS/xlsx).
 * Mitiga A-CALC-003:
 *  - Remove vulnerabilidades conhecidas de Prototype Pollution e ReDoS do pacote xlsx.
 *  - Aplica limites de tamanho de arquivo, quantidade de abas/linhas e tempo máximo de leitura.
 *  - Rejeita chaves perigosas (__proto__, constructor, prototype) em nomes de abas e cabeçalhos.
 */
import ExcelJS from "exceljs";

export const MAX_SPREADSHEET_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_SHEETS = 30;
export const MAX_ROWS_PER_SHEET = 50_000;
export const MAX_PARSE_TIMEOUT_MS = 15_000;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type CellScalar = string | number | null;

export interface SafeWorkbookData {
  sheetNames: string[];
  sheetsAoa: Record<string, CellScalar[][]>;
}

function assertSafeKey(key: string, context: string): void {
  const normalized = key.trim().toLowerCase();
  if (FORBIDDEN_KEYS.has(normalized)) {
    throw new Error(
      `Planilha rejeitada por motivo de segurança: chave proibida ("${key}") em ${context}.`
    );
  }
}

function normalizeCellValue(raw: ExcelJS.CellValue): CellScalar {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string") return raw;
  if (typeof raw === "boolean") return raw ? "true" : "false";
  if (raw instanceof Date) return raw.toISOString();
  if (typeof raw === "object") {
    if ("result" in raw && raw.result !== undefined) {
      return normalizeCellValue(raw.result as ExcelJS.CellValue);
    }
    if ("richText" in raw && Array.isArray(raw.richText)) {
      return raw.richText.map((part) => part.text ?? "").join("");
    }
    if ("text" in raw && typeof raw.text === "string") {
      return raw.text;
    }
    if ("error" in raw) return null;
  }
  return String(raw);
}

function isZipSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function parseCsvToAoa(text: string): CellScalar[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const semiCount = (firstLine.match(/;/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const sep = tabCount > semiCount && tabCount > commaCount ? "\t" : semiCount >= commaCount && semiCount > 0 ? ";" : ",";

  const rows: CellScalar[][] = [];
  let row: CellScalar[] = [];
  let cur = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"') {
      if (inQuotes && clean[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === sep && !inQuotes) {
      row.push(cur.length > 0 ? cur : null);
      cur = "";
    } else if ((ch === "\n" || ch === "\r") && !inQuotes) {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cur.length > 0 ? cur : null);
      if (row.some((c) => c !== null && String(c).trim() !== "")) {
        rows.push(row);
        if (rows.length > MAX_ROWS_PER_SHEET) {
          throw new Error(`Planilha excede o limite máximo de ${MAX_ROWS_PER_SHEET} linhas.`);
        }
      }
      row = [];
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0 || row.length > 0) {
    row.push(cur.length > 0 ? cur : null);
    if (row.some((c) => c !== null && String(c).trim() !== "")) {
      rows.push(row);
    }
  }
  return rows;
}

export async function readSafeWorkbook(
  data: ArrayBuffer | Uint8Array,
  options?: {
    fileName?: string;
    maxBytes?: number;
    timeoutMs?: number;
    maxRowsPerSheet?: number;
  }
): Promise<SafeWorkbookData> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const maxBytes = options?.maxBytes ?? MAX_SPREADSHEET_BYTES;
  const timeoutMs = options?.timeoutMs ?? MAX_PARSE_TIMEOUT_MS;
  const maxRows = options?.maxRowsPerSheet ?? MAX_ROWS_PER_SHEET;

  if (bytes.byteLength === 0) {
    throw new Error("Arquivo de planilha vazio.");
  }
  if (bytes.byteLength > maxBytes) {
    throw new Error(
      `Arquivo de planilha excede o limite máximo de ${Math.round(maxBytes / (1024 * 1024))} MB.`
    );
  }

  const lowerName = (options?.fileName ?? "").toLowerCase();
  if (lowerName.endsWith(".xls")) {
    throw new Error("Formato .xls legado não é suportado por motivos de segurança. Salve a planilha como .xlsx ou .csv.");
  }

  if (!isZipSignature(bytes)) {
    const text = new TextDecoder("utf-8").decode(bytes);
    const aoa = parseCsvToAoa(text);
    const sheetsAoa: Record<string, CellScalar[][]> = Object.create(null);
    sheetsAoa["Planilha1"] = aoa;
    return { sheetNames: ["Planilha1"], sheetsAoa };
  }

  const parsePromise = (async (): Promise<SafeWorkbookData> => {
    const wb = new ExcelJS.Workbook();
    const arrayBuffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    ) as ArrayBuffer;
    await wb.xlsx.load(arrayBuffer);

    if (wb.worksheets.length > MAX_SHEETS) {
      throw new Error(`Planilha excede o limite máximo de ${MAX_SHEETS} abas.`);
    }

    const sheetNames: string[] = [];
    const sheetsAoa: Record<string, CellScalar[][]> = Object.create(null);

    for (const ws of wb.worksheets) {
      assertSafeKey(ws.name, "nome da aba");
      sheetNames.push(ws.name);
      const aoa: CellScalar[][] = [];
      let rowCount = 0;

      ws.eachRow({ includeEmpty: false }, (row) => {
        rowCount++;
        if (rowCount > maxRows) {
          throw new Error(`Aba "${ws.name}" excede o limite máximo de ${maxRows} linhas.`);
        }
        const values: CellScalar[] = [];
        const colCount = Math.max(row.cellCount, row.actualCellCount);
        for (let c = 1; c <= colCount; c++) {
          values.push(normalizeCellValue(row.getCell(c).value));
        }
        aoa.push(values);
      });

      sheetsAoa[ws.name] = aoa;
    }

    return { sheetNames, sheetsAoa };
  })();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Tempo limite de leitura da planilha excedido (${timeoutMs} ms).`)),
      timeoutMs
    );
  });

  try {
    return await Promise.race([parsePromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function aoaToObjects(aoa: CellScalar[][]): Record<string, unknown>[] {
  if (aoa.length < 2) return [];
  const rawHeaders = aoa[0].map((cell, idx) => {
    const h = cell === null || cell === undefined ? "" : String(cell).trim();
    if (h) assertSafeKey(h, "cabeçalho da planilha");
    return h || `col_${idx}`;
  });

  const result: Record<string, unknown>[] = [];
  for (let r = 1; r < aoa.length; r++) {
    const row = aoa[r];
    if (!row || row.every((c) => c === null || String(c).trim() === "")) continue;
    const obj: Record<string, unknown> = Object.create(null);
    for (let c = 0; c < rawHeaders.length; c++) {
      obj[rawHeaders[c]] = row[c] ?? "";
    }
    result.push(obj);
  }
  return result;
}
