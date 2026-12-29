import { aoaToObjects, readSafeWorkbook } from "./safeSpreadsheet";
import type { Database } from "sql.js";
import type {
  BaseComposition,
  BaseDatasetIdentity,
  BaseImportAuditReport,
  BaseImportCheckpoint,
  BaseImportDuplicateRecord,
  BaseImportErrorRecord,
  BaseImportFormat,
  BaseImportProgress,
  BaseItem,
  BaseOriginType,
  BaseReference,
  CompositionItem,
  CompositionPrice,
  ItemKind,
  ItemPrice,
  PriceBaseDataset,
  RegimeType,
  ResourceCategory,
} from "../types";
import { normSearch } from "./decimal";
import { normalizePriceStatus } from "./priceStatus";

// ============================================================================
// 3.2 — Identity & Complete Separation of Price Bases
// ============================================================================

export function safeSourceKey(raw: string): string {
  return (
    raw
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "base_importada"
  );
}

export function normalizeUf(raw?: string | null): string {
  const cleaned = (raw ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();
  if (!cleaned || cleaned === "ALL" || cleaned === "NACIONAL") return "BR";
  return cleaned.replace(/[^A-Z0-9_-]/g, "") || "BR";
}

export function normalizeReferenceCode(raw?: string | null): string {
  const cleaned = (raw ?? "").trim();
  return cleaned || "Referência importada";
}

export function normalizeRegimeKey(raw?: string | null): string {
  const norm = (raw ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  if (!norm || norm === "CONFORME_PUBLICACAO" || norm === "PADRAO") {
    return "CONFORME_PUBLICACAO";
  }
  if (
    norm === "DESONERADA" ||
    norm === "DESONERADO" ||
    norm === "COM_DESONERACAO"
  ) {
    return "DESONERADA";
  }
  if (
    norm === "SEM_DESONERACAO" ||
    norm === "NAO_DESONERADO" ||
    norm === "NAO_DESONERADA"
  ) {
    return "SEM_DESONERACAO";
  }
  if (norm === "ALL" || norm === "TODOS") {
    return "ALL";
  }
  return norm;
}

export function formatRegimeLabel(regime?: string | null): string {
  const key = normalizeRegimeKey(regime);
  switch (key) {
    case "DESONERADA":
      return "Desonerado";
    case "SEM_DESONERACAO":
      return "Não desonerado";
    case "CONFORME_PUBLICACAO":
      return "Conforme publicação";
    case "ALL":
      return "Todos os regimes";
    default:
      return regime || "Conforme publicação";
  }
}

export function buildDatasetIdentity(input: {
  source_key: string;
  uf?: string | null;
  reference_code?: string | null;
  regime?: string | null;
}): BaseDatasetIdentity {
  const source_key = safeSourceKey(input.source_key);
  const uf = normalizeUf(input.uf);
  const reference_code = normalizeReferenceCode(input.reference_code);
  const regime = normalizeRegimeKey(input.regime);
  const refSlug = reference_code
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
  const datasetKey = `${source_key}::${uf}::${refSlug}::${regime}`;
  return { datasetKey, source_key, uf, reference_code, regime };
}

export function formatDatasetSummaryLabel(identity: BaseDatasetIdentity): string {
  return `${identity.source_key.toUpperCase()} | ${identity.uf} | ${identity.reference_code} | ${formatRegimeLabel(identity.regime)}`;
}

export function getDatasetKey(dataset: PriceBaseDataset): string {
  if (dataset.datasetKey && dataset.datasetKey.trim()) {
    return dataset.datasetKey;
  }
  const firstRef = dataset.references[0];
  return buildDatasetIdentity({
    source_key: dataset.source_key,
    uf: dataset.uf ?? firstRef?.region ?? dataset.regions[0] ?? "BR",
    reference_code:
      dataset.reference_code ??
      firstRef?.reference_code ??
      firstRef?.reference_key ??
      "default",
    regime: dataset.regime ?? firstRef?.regime ?? dataset.regimes[0] ?? "ALL",
  }).datasetKey;
}

export function resolveOriginType(dataset: PriceBaseDataset): BaseOriginType {
  if (dataset.origin_type) return dataset.origin_type;
  if (dataset.is_demo || dataset.isDemo) return "DEMO";
  if (dataset.isCustom) return "USER_IMPORT";
  if (dataset.isImportedSqlite || dataset.source_format) return "USER_IMPORT";
  return "OFFICIAL";
}

// ============================================================================
// 3.3 — SHA-256 Hashing (Web Crypto + pure-JS fallback)
// ============================================================================

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Fallback(bytes: Uint8Array): string {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  return Array.from(h)
    .map((v) => v.toString(16).padStart(8, "0"))
    .join("");
}

export async function computeFileSha256(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto !== "undefined" && globalThis.crypto.subtle) {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    } catch {
      return sha256Fallback(bytes);
    }
  }
  return sha256Fallback(bytes);
}

// ============================================================================
// Format Detection & Helpers
// ============================================================================

export function detectImportFormat(fileName: string): BaseImportFormat {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) return "XLSX";
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) return "CSV";
  if (lower.endsWith(".xml")) return "XML";
  if (lower.endsWith(".json")) return "JSON";
  if (lower.endsWith(".sqlite") || lower.endsWith(".sqlite3") || lower.endsWith(".db")) {
    return "SQLITE";
  }
  throw new Error(
    `Formato de arquivo não suportado ("${fileName}"). Use .xlsx, .csv, .xml, .json ou .sqlite/.db.`
  );
}

interface RawParsedRecord {
  row: number;
  entity: "ITEM" | "COMPOSICAO" | "ANALITICO";
  code: string;
  description: string;
  unit: string;
  category?: string;
  unit_price?: string | null;
  price_status?: string | null;
  region?: string;
  regime?: string;
  reference_key?: string;
  reference_code?: string;
  // For ANALITICO (composition_items)
  composition_code?: string;
  sequence_no?: number;
  item_type?: ItemKind;
  item_code?: string;
  coefficient?: string;
  situation?: string | null;
}

interface ParsedFilePayload {
  detectedSourceKey?: string;
  detectedLabel?: string;
  detectedUf?: string;
  detectedReferenceCode?: string;
  detectedRegime?: string;
  references: BaseReference[];
  records: RawParsedRecord[];
}

function normalizeHeader(raw: string): string {
  return raw
    .replace(/^\uFEFF/, "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function parseLocaleNumber(raw: unknown): { ok: boolean; value: string | null } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return { ok: false, value: null };
    return { ok: true, value: String(raw) };
  }
  const str = String(raw).trim();
  if (!str || str === "-" || str === "--" || str.toUpperCase() === "N/A" || str.toUpperCase() === "SEM CUSTO") {
    return { ok: true, value: null };
  }
  // Remove currency symbols and spaces
  let cleaned = str.replace(/[R$\s]/g, "");
  // Handle Brazilian format: 1.234,56 -> 1234.56
  if (cleaned.includes(",") && cleaned.includes(".")) {
    if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) {
      cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (cleaned.includes(",")) {
    cleaned = cleaned.replace(",", ".");
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    return { ok: false, value: null };
  }
  return { ok: true, value: cleaned };
}

function inferCategory(raw?: string | null): ResourceCategory {
  const norm = (raw ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();
  if (norm.includes("MAO") || norm.includes("OBRA") || norm.includes("PROFISSIONAL")) {
    return "MAO_DE_OBRA";
  }
  if (norm.includes("EQUIP") || norm.includes("MAQ")) return "EQUIPAMENTO";
  if (norm.includes("SERV")) return "SERVICO";
  if (norm.includes("MAT") || norm.includes("INSUM")) return "MATERIAL";
  return "OUTROS";
}

function pickField(row: Record<string, unknown>, aliases: string[]): unknown {
  for (const key of aliases) {
    if (row[key] !== undefined && row[key] !== null && String(row[key]).trim() !== "") {
      return row[key];
    }
  }
  return undefined;
}

function mapFlatRowToRawRecord(
  rawRow: Record<string, unknown>,
  rowNum: number,
  defaultEntity: "ITEM" | "COMPOSICAO" = "ITEM"
): RawParsedRecord {
  const normalized: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawRow)) {
    normalized[normalizeHeader(k)] = v;
  }

  const kindRaw = String(
    pickField(normalized, ["tipo", "kind", "item_type", "entity", "natureza"]) ?? ""
  ).toUpperCase();

  let entity: "ITEM" | "COMPOSICAO" = defaultEntity;
  if (kindRaw.includes("COMP") || kindRaw === "SERVICO_COMPOSICAO") {
    entity = "COMPOSICAO";
  } else if (kindRaw.includes("INSUM") || kindRaw === "ITEM") {
    entity = "ITEM";
  }

  const code = String(
    pickField(normalized, ["codigo", "code", "cod", "codigo_item", "codigo_insumo", "codigo_composicao", "id"]) ?? ""
  ).trim();

  const description = String(
    pickField(normalized, ["descricao", "description", "desc", "nome", "especificacao", "titulo"]) ?? ""
  ).trim();

  const unit = String(
    pickField(normalized, ["unidade", "unit", "un", "und", "unid"]) ?? ""
  ).trim();

  const category = String(
    pickField(normalized, ["categoria", "category", "grupo", "item_group", "classe"]) ?? ""
  ).trim();

  const rawPrice = pickField(normalized, [
    "preco",
    "unit_price",
    "preco_unitario",
    "valor",
    "valor_unitario",
    "custo",
    "custo_unitario",
    "base_unit_cost",
    "price",
  ]);

  const rawStatus = pickField(normalized, ["price_status", "status_preco", "situacao_preco"]);
  const region = pickField(normalized, ["uf", "region", "estado", "regiao"]);
  const regime = pickField(normalized, ["regime", "desoneracao"]);
  const refCode = pickField(normalized, ["referencia", "reference_code", "competencia", "mes_ref"]);

  return {
    row: rowNum,
    entity,
    code,
    description,
    unit,
    category: category || undefined,
    unit_price: rawPrice !== undefined && rawPrice !== null ? String(rawPrice) : null,
    price_status: rawStatus !== undefined && rawStatus !== null ? String(rawStatus) : null,
    region: region ? String(region) : undefined,
    regime: regime ? String(regime) : undefined,
    reference_code: refCode ? String(refCode) : undefined,
  };
}

// ============================================================================
// 3.1.1 — CSV Parser (UTF-8 / BOM / auto-delimiter ; or , or tab)
// ============================================================================

function detectCsvDelimiter(headerLine: string): string {
  const candidates = [";", ",", "\t"];
  let best = ";";
  let bestCount = -1;
  for (const delim of candidates) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < headerLine.length; i++) {
      const ch = headerLine[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch === delim) count++;
    }
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best;
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseCsvBytes(bytes: Uint8Array): ParsedFilePayload {
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    throw new Error("O arquivo CSV está vazio ou não possui linhas de dados após o cabeçalho.");
  }
  const delimiter = detectCsvDelimiter(lines[0]);
  const headers = parseCsvLine(lines[0], delimiter);
  const records: RawParsedRecord[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i], delimiter);
    const obj: Record<string, unknown> = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] ?? "";
    });
    records.push(mapFlatRowToRawRecord(obj, i + 1, "ITEM"));
  }

  return {
    detectedUf: records.find((r) => r.region)?.region,
    detectedReferenceCode: records.find((r) => r.reference_code)?.reference_code,
    detectedRegime: records.find((r) => r.regime)?.regime,
    references: [],
    records,
  };
}

// ============================================================================
// 3.1.2 — XLSX Parser (SheetJS)
// ============================================================================

async function parseXlsxBytes(bytes: Uint8Array, fileName?: string): Promise<ParsedFilePayload> {
  const wb = await readSafeWorkbook(bytes, { fileName });
  const records: RawParsedRecord[] = [];

  for (const sheetName of wb.sheetNames) {
    const aoa = wb.sheetsAoa[sheetName];
    if (!aoa || aoa.length === 0) continue;
    const rows = aoaToObjects(aoa);
    if (rows.length === 0) continue;

    const normSheet = normalizeHeader(sheetName);
    const isAnalyticSheet =
      normSheet.includes("analit") ||
      normSheet.includes("composition_item") ||
      normSheet.includes("composicao_iten");
    const defaultEntity: "ITEM" | "COMPOSICAO" = normSheet.includes("comp")
      ? "COMPOSICAO"
      : "ITEM";

    rows.forEach((row, idx) => {
      if (isAnalyticSheet) {
        const normRow: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row)) normRow[normalizeHeader(k)] = v;
        const compCode = String(
          pickField(normRow, ["composition_code", "codigo_composicao", "composicao"]) ?? ""
        ).trim();
        const itemCode = String(
          pickField(normRow, ["item_code", "codigo_item", "codigo_insumo", "codigo"]) ?? ""
        ).trim();
        const desc = String(
          pickField(normRow, ["description", "descricao"]) ?? ""
        ).trim();
        const unit = String(pickField(normRow, ["unit", "unidade", "un"]) ?? "UN").trim();
        const coef = String(pickField(normRow, ["coefficient", "coeficiente", "coef"]) ?? "0").trim();
        const itemTypeRaw = String(
          pickField(normRow, ["item_type", "tipo_item", "tipo"]) ?? "INSUMO"
        ).toUpperCase();
        records.push({
          row: idx + 2,
          entity: "ANALITICO",
          code: itemCode,
          description: desc,
          unit,
          composition_code: compCode,
          sequence_no: Number(pickField(normRow, ["sequence_no", "ordem", "seq"]) ?? idx + 1),
          item_type: itemTypeRaw.includes("COMP") ? "COMPOSICAO" : "INSUMO",
          item_code: itemCode,
          coefficient: coef,
        });
      } else {
        records.push(mapFlatRowToRawRecord(row, idx + 2, defaultEntity));
      }
    });
  }

  return {
    detectedUf: records.find((r) => r.region)?.region,
    detectedReferenceCode: records.find((r) => r.reference_code)?.reference_code,
    detectedRegime: records.find((r) => r.regime)?.regime,
    references: [],
    records,
  };
}

// ============================================================================
// 3.1.3 — XML Parser (pure TS, works in Browser, Worker and Node/Vitest)
// ============================================================================

interface SimpleXmlNode {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: SimpleXmlNode[];
}

function unescapeXml(str: string): string {
  return str
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseXmlAttributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrStr)) !== null) {
    attrs[match[1]] = unescapeXml(match[2] ?? match[3] ?? "");
  }
  return attrs;
}

function parseSimpleXml(xmlText: string): SimpleXmlNode {
  const cleaned = xmlText
    .replace(/^\uFEFF/, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  const root: SimpleXmlNode = { tag: "__root__", attrs: {}, text: "", children: [] };
  const stack: SimpleXmlNode[] = [root];
  const tokenRegex = /<(\/?)([a-zA-Z0-9_:-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(cleaned)) !== null) {
    const [, closing, tagName, attrPart, selfClosing, textPart] = match;
    if (textPart !== undefined) {
      const trimmed = unescapeXml(textPart).trim();
      if (trimmed && stack.length > 1) {
        const current = stack[stack.length - 1];
        current.text = current.text ? `${current.text} ${trimmed}` : trimmed;
      }
      continue;
    }
    if (closing) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const node: SimpleXmlNode = {
      tag: tagName,
      attrs: parseXmlAttributes(attrPart || ""),
      text: "",
      children: [],
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (root.children.length === 0) {
    throw new Error("Arquivo XML inválido ou sem elementos raiz.");
  }
  return root.children[0];
}

function xmlNodeToRecordObj(node: SimpleXmlNode): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...node.attrs };
  for (const child of node.children) {
    if (child.children.length === 0) {
      obj[child.tag] = child.text;
    }
  }
  return obj;
}

function parseXmlBytes(bytes: Uint8Array): ParsedFilePayload {
  const text = new TextDecoder("utf-8").decode(bytes);
  const root = parseSimpleXml(text);
  const records: RawParsedRecord[] = [];
  let rowCounter = 1;

  const detectedSourceKey =
    root.attrs.source_key || root.attrs.base || root.attrs.origem || root.attrs.nome;
  const detectedUf = root.attrs.uf || root.attrs.region;
  const detectedReferenceCode =
    root.attrs.reference_code || root.attrs.referencia || root.attrs.competencia;
  const detectedRegime = root.attrs.regime;

  const visit = (node: SimpleXmlNode) => {
    const tagLower = node.tag.toLowerCase();
    if (tagLower === "insumo" || tagLower === "item") {
      const obj = xmlNodeToRecordObj(node);
      records.push(mapFlatRowToRawRecord(obj, rowCounter++, "ITEM"));
      return;
    }
    if (tagLower === "composicao" || tagLower === "composition") {
      const obj = xmlNodeToRecordObj(node);
      const compRec = mapFlatRowToRawRecord(obj, rowCounter++, "COMPOSICAO");
      records.push(compRec);
      // Optional nested analytic items
      let seq = 1;
      for (const ch of node.children) {
        const chTag = ch.tag.toLowerCase();
        if (chTag === "itens" || chTag === "analitico" || chTag === "composition_items") {
          for (const sub of ch.children) {
            const subObj = xmlNodeToRecordObj(sub);
            const normSub: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(subObj)) normSub[normalizeHeader(k)] = v;
            const itemCode = String(
              pickField(normSub, ["item_code", "codigo", "code"]) ?? ""
            ).trim();
            records.push({
              row: rowCounter++,
              entity: "ANALITICO",
              code: itemCode,
              description: String(pickField(normSub, ["description", "descricao"]) ?? ""),
              unit: String(pickField(normSub, ["unit", "unidade", "un"]) ?? "UN"),
              composition_code: compRec.code,
              sequence_no: seq++,
              item_type: String(
                pickField(normSub, ["item_type", "tipo"]) ?? "INSUMO"
              )
                .toUpperCase()
                .includes("COMP")
                ? "COMPOSICAO"
                : "INSUMO",
              item_code: itemCode,
              coefficient: String(
                pickField(normSub, ["coefficient", "coeficiente", "coef"]) ?? "0"
              ),
            });
          }
        }
      }
      return;
    }
    for (const child of node.children) visit(child);
  };

  visit(root);

  return {
    detectedSourceKey,
    detectedUf,
    detectedReferenceCode,
    detectedRegime,
    references: [],
    records,
  };
}

// ============================================================================
// 3.1.4 — JSON Parser (PriceBaseDataset OR flat { items, compositions } OR array)
// ============================================================================

function parseJsonBytes(bytes: Uint8Array): ParsedFilePayload {
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
  const parsed = JSON.parse(text) as unknown;
  const records: RawParsedRecord[] = [];
  let rowCounter = 1;

  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      if (entry && typeof entry === "object") {
        records.push(mapFlatRowToRawRecord(entry as Record<string, unknown>, rowCounter++, "ITEM"));
      }
    }
    return { references: [], records };
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("O arquivo JSON não contém um objeto ou lista válida.");
  }

  const obj = parsed as Record<string, unknown>;
  const references: BaseReference[] = Array.isArray(obj.references)
    ? (obj.references as BaseReference[])
    : [];

  // Build quick price lookup if native PriceBaseDataset schema
  const itemPriceMap = new Map<string, ItemPrice>();
  if (Array.isArray(obj.item_prices)) {
    for (const p of obj.item_prices as ItemPrice[]) {
      itemPriceMap.set(String(p.code), p);
    }
  }
  const compPriceMap = new Map<string, CompositionPrice>();
  if (Array.isArray(obj.composition_prices)) {
    for (const p of obj.composition_prices as CompositionPrice[]) {
      compPriceMap.set(String(p.code), p);
    }
  }

  const rawItems = Array.isArray(obj.items)
    ? obj.items
    : Array.isArray(obj.insumos)
      ? obj.insumos
      : [];
  for (const it of rawItems) {
    if (!it || typeof it !== "object") continue;
    const rec = mapFlatRowToRawRecord(it as Record<string, unknown>, rowCounter++, "ITEM");
    if (rec.unit_price === null && itemPriceMap.has(rec.code)) {
      const p = itemPriceMap.get(rec.code)!;
      rec.unit_price = p.unit_price;
      rec.price_status = String(p.price_status);
      rec.region = rec.region ?? p.region;
      rec.regime = rec.regime ?? String(p.regime);
    }
    records.push(rec);
  }

  const rawComps = Array.isArray(obj.compositions)
    ? obj.compositions
    : Array.isArray(obj.composicoes)
      ? obj.composicoes
      : [];
  for (const comp of rawComps) {
    if (!comp || typeof comp !== "object") continue;
    const rec = mapFlatRowToRawRecord(comp as Record<string, unknown>, rowCounter++, "COMPOSICAO");
    if (rec.unit_price === null && compPriceMap.has(rec.code)) {
      const p = compPriceMap.get(rec.code)!;
      rec.unit_price = p.base_unit_cost;
      rec.price_status = String(p.price_status);
      rec.region = rec.region ?? p.region;
      rec.regime = rec.regime ?? String(p.regime);
    }
    records.push(rec);
  }

  if (Array.isArray(obj.composition_items)) {
    for (const ci of obj.composition_items as CompositionItem[]) {
      records.push({
        row: rowCounter++,
        entity: "ANALITICO",
        code: String(ci.item_code ?? ""),
        description: String(ci.description ?? ""),
        unit: String(ci.unit ?? "UN"),
        composition_code: String(ci.composition_code ?? ""),
        sequence_no: Number(ci.sequence_no ?? 0),
        item_type: ci.item_type === "COMPOSICAO" ? "COMPOSICAO" : "INSUMO",
        item_code: String(ci.item_code ?? ""),
        coefficient: String(ci.coefficient ?? "0"),
        situation: ci.situation ?? null,
      });
    }
  }

  return {
    detectedSourceKey: typeof obj.source_key === "string" ? obj.source_key : undefined,
    detectedLabel: typeof obj.label === "string" ? obj.label : undefined,
    detectedUf:
      typeof obj.uf === "string"
        ? obj.uf
        : references[0]?.region,
    detectedReferenceCode:
      typeof obj.reference_code === "string"
        ? obj.reference_code
        : references[0]?.reference_code,
    detectedRegime:
      typeof obj.regime === "string"
        ? obj.regime
        : references[0]?.regime,
    references,
    records,
  };
}

// ============================================================================
// 3.1.5 — SQLite Parser (sql.js — Browser + Worker + Node/Vitest)
// ============================================================================

function queryRows<T extends Record<string, unknown>>(db: Database, sql: string): T[] {
  try {
    const res = db.exec(sql);
    if (!res.length) return [];
    const { columns, values } = res[0];
    return values.map((row) => {
      const obj: Record<string, unknown> = {};
      columns.forEach((col, i) => {
        obj[col] = row[i];
      });
      return obj as T;
    });
  } catch {
    return [];
  }
}

async function initSqlJsPortable(wasmUrl?: string) {
  const { default: initSqlJs } = await import("sql.js");
  // In Node / Vitest, sql.js resolves its own bundled wasm automatically when no locateFile is forced
  const maybeProcess = (globalThis as { process?: { versions?: { node?: string } } }).process;
  const isNode = Boolean(maybeProcess?.versions?.node);
  if (isNode) {
    return initSqlJs();
  }
  const baseUrl =
    wasmUrl ||
    `${(import.meta.env?.BASE_URL || "/").replace(/\/+$/, "")}/sql-wasm.wasm`;
  return initSqlJs({
    locateFile: () => baseUrl,
  });
}

async function parseSqliteBytes(
  bytes: Uint8Array,
  wasmUrl?: string
): Promise<ParsedFilePayload> {
  const SQL = await initSqlJsPortable(wasmUrl);
  const db = new SQL.Database(bytes);

  try {
    const metaRows = queryRows<{ key: string; value: string }>(
      db,
      "SELECT key, value FROM base_metadata"
    );
    const metaMap = new Map<string, string>();
    for (const r of metaRows) metaMap.set(String(r.key), String(r.value));

    // Support both canonical base_references and alias references
    let refRows = queryRows<Record<string, unknown>>(
      db,
      "SELECT reference_key, reference_code, region, regime, published_at, imported_at, status FROM base_references ORDER BY reference_code DESC"
    );
    if (refRows.length === 0) {
      refRows = queryRows<Record<string, unknown>>(
        db,
        'SELECT reference_key, reference_code, region, regime, published_at, imported_at, status FROM "references" ORDER BY reference_code DESC'
      );
    }

    const references: BaseReference[] = refRows.map((r) => ({
      reference_key: String(r.reference_key ?? ""),
      reference_code: String(r.reference_code ?? r.reference_key ?? ""),
      region: String(r.region ?? "BR"),
      regime: String(r.regime ?? "ALL"),
      published_at: r.published_at ? String(r.published_at) : null,
      imported_at: String(r.imported_at ?? new Date().toISOString()),
      status: String(r.status ?? "OK"),
    }));

    const itemRows = queryRows<Record<string, unknown>>(
      db,
      "SELECT reference_key, code, description, unit, category FROM items"
    );
    const itemPriceRows = queryRows<Record<string, unknown>>(
      db,
      "SELECT reference_key, code, region, regime, unit_price, price_status FROM item_prices"
    );
    const compRows = queryRows<Record<string, unknown>>(
      db,
      "SELECT reference_key, code, description, unit, category FROM compositions"
    );
    const compPriceRows = queryRows<Record<string, unknown>>(
      db,
      "SELECT reference_key, code, region, regime, base_unit_cost, price_status FROM composition_prices"
    );
    const compItemRows = queryRows<Record<string, unknown>>(
      db,
      "SELECT reference_key, composition_code, sequence_no, item_type, item_code, description, unit, coefficient, situation FROM composition_items ORDER BY composition_code, sequence_no"
    );

    if (references.length === 0 && itemRows.length === 0 && compRows.length === 0) {
      throw new Error(
        "O arquivo SQLite não contém tabelas válidas (base_references/references, items, compositions)."
      );
    }

    const itemPricesByCode = new Map<string, Record<string, unknown>[]>();
    for (const p of itemPriceRows) {
      const k = `${String(p.reference_key ?? "")}::${String(p.code ?? "")}`;
      const arr = itemPricesByCode.get(k) ?? [];
      arr.push(p);
      itemPricesByCode.set(k, arr);
    }

    const compPricesByCode = new Map<string, Record<string, unknown>[]>();
    for (const p of compPriceRows) {
      const k = `${String(p.reference_key ?? "")}::${String(p.code ?? "")}`;
      const arr = compPricesByCode.get(k) ?? [];
      arr.push(p);
      compPricesByCode.set(k, arr);
    }

    const records: RawParsedRecord[] = [];
    let rowCounter = 1;

    for (const r of itemRows) {
      const refKey = String(r.reference_key ?? "");
      const code = String(r.code ?? "");
      const matchedPrices = itemPricesByCode.get(`${refKey}::${code}`);
      if (matchedPrices && matchedPrices.length > 0) {
        for (const p of matchedPrices) {
          records.push({
            row: rowCounter++,
            entity: "ITEM",
            code,
            description: String(r.description ?? ""),
            unit: String(r.unit ?? "UN"),
            category: r.category ? String(r.category) : undefined,
            unit_price: p.unit_price != null ? String(p.unit_price) : null,
            price_status: p.price_status != null ? String(p.price_status) : null,
            region: p.region ? String(p.region) : undefined,
            regime: p.regime ? String(p.regime) : undefined,
            reference_key: refKey || undefined,
          });
        }
      } else {
        records.push({
          row: rowCounter++,
          entity: "ITEM",
          code,
          description: String(r.description ?? ""),
          unit: String(r.unit ?? "UN"),
          category: r.category ? String(r.category) : undefined,
          unit_price: null,
          reference_key: refKey || undefined,
        });
      }
    }

    for (const r of compRows) {
      const refKey = String(r.reference_key ?? "");
      const code = String(r.code ?? "");
      const matchedPrices = compPricesByCode.get(`${refKey}::${code}`);
      if (matchedPrices && matchedPrices.length > 0) {
        for (const p of matchedPrices) {
          records.push({
            row: rowCounter++,
            entity: "COMPOSICAO",
            code,
            description: String(r.description ?? ""),
            unit: String(r.unit ?? "UN"),
            category: r.category ? String(r.category) : undefined,
            unit_price: p.base_unit_cost != null ? String(p.base_unit_cost) : null,
            price_status: p.price_status != null ? String(p.price_status) : null,
            region: p.region ? String(p.region) : undefined,
            regime: p.regime ? String(p.regime) : undefined,
            reference_key: refKey || undefined,
          });
        }
      } else {
        records.push({
          row: rowCounter++,
          entity: "COMPOSICAO",
          code,
          description: String(r.description ?? ""),
          unit: String(r.unit ?? "UN"),
          category: r.category ? String(r.category) : undefined,
          unit_price: null,
          reference_key: refKey || undefined,
        });
      }
    }

    for (const r of compItemRows) {
      records.push({
        row: rowCounter++,
        entity: "ANALITICO",
        code: String(r.item_code ?? ""),
        description: String(r.description ?? ""),
        unit: String(r.unit ?? "UN"),
        reference_key: String(r.reference_key ?? "") || undefined,
        composition_code: String(r.composition_code ?? ""),
        sequence_no: Number(r.sequence_no ?? 0),
        item_type: String(r.item_type ?? "INSUMO").toUpperCase().includes("COMP")
          ? "COMPOSICAO"
          : "INSUMO",
        item_code: String(r.item_code ?? ""),
        coefficient: String(r.coefficient ?? "0"),
        situation: r.situation != null ? String(r.situation) : null,
      });
    }

    return {
      detectedSourceKey: metaMap.get("source_key"),
      detectedLabel: metaMap.get("label"),
      detectedUf: references[0]?.region,
      detectedReferenceCode: references[0]?.reference_code,
      detectedRegime: references[0]?.regime,
      references,
      records,
    };
  } finally {
    db.close();
  }
}

// ============================================================================
// 3.3 — Batched Pipeline with Progress, Cancellation, Resume, Dedup & Errors
// ============================================================================

export interface UniversalBaseImportOptions {
  sourceKey?: string;
  label?: string;
  uf?: string;
  referenceCode?: string;
  regime?: string;
  originType?: BaseOriginType;
  batchSize?: number;
  existingHashes?: string[];
  wasmUrl?: string;
}

export interface UniversalImportResumeState {
  checkpoint: BaseImportCheckpoint;
  identity: BaseDatasetIdentity;
  label: string;
  originType: BaseOriginType;
  identicalFileDetected: boolean;
  references: BaseReference[];
  records: RawParsedRecord[];
  items: BaseItem[];
  item_prices: ItemPrice[];
  compositions: BaseComposition[];
  composition_prices: CompositionPrice[];
  composition_items: CompositionItem[];
  seenItemKeys: string[];
  seenCompKeys: string[];
  seenPriceKeys: string[];
  duplicateMap: Array<[string, BaseImportDuplicateRecord]>;
  errors: BaseImportErrorRecord[];
  importedCount: number;
  startedAtMs: number;
}

export interface UniversalBaseImportInput {
  fileName: string;
  bytes: Uint8Array;
  options?: UniversalBaseImportOptions;
  signal?: AbortSignal;
  resumeState?: UniversalImportResumeState;
  onProgress?: (progress: BaseImportProgress) => void;
}

export type UniversalBaseImportResult =
  | {
      status: "DONE";
      dataset: PriceBaseDataset;
      report: BaseImportAuditReport;
    }
  | {
      status: "CANCELLED";
      checkpoint: BaseImportCheckpoint;
      resumeState: UniversalImportResumeState;
    };

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function importBaseUniversal(
  input: UniversalBaseImportInput
): Promise<UniversalBaseImportResult> {
  const { fileName, bytes, options = {}, signal, resumeState, onProgress } = input;
  const batchSize = Math.max(1, Math.floor(options.batchSize ?? 500));
  const startedAtMs = resumeState?.startedAtMs ?? Date.now();
  const format = resumeState?.checkpoint.format ?? detectImportFormat(fileName);

  const emit = (p: BaseImportProgress) => {
    onProgress?.(p);
  };

  let fileSha256: string;
  let identicalFileDetected: boolean;
  let identity: BaseDatasetIdentity;
  let label: string;
  let originType: BaseOriginType;
  let references: BaseReference[];
  let records: RawParsedRecord[];
  let startBatchIndex: number;

  // Working accumulators
  let items: BaseItem[];
  let item_prices: ItemPrice[];
  let compositions: BaseComposition[];
  let composition_prices: CompositionPrice[];
  let composition_items: CompositionItem[];
  let seenItemKeys: Set<string>;
  let seenCompKeys: Set<string>;
  let seenPriceKeys: Set<string>;
  let duplicateMap: Map<string, BaseImportDuplicateRecord>;
  let errors: BaseImportErrorRecord[];
  let importedCount: number;

  if (resumeState) {
    fileSha256 = resumeState.checkpoint.fileSha256;
    identicalFileDetected = resumeState.identicalFileDetected;
    identity = resumeState.identity;
    label = resumeState.label;
    originType = resumeState.originType;
    references = [...resumeState.references];
    records = resumeState.records;
    startBatchIndex = resumeState.checkpoint.nextBatchIndex;

    items = [...resumeState.items];
    item_prices = [...resumeState.item_prices];
    compositions = [...resumeState.compositions];
    composition_prices = [...resumeState.composition_prices];
    composition_items = [...resumeState.composition_items];
    seenItemKeys = new Set(resumeState.seenItemKeys);
    seenCompKeys = new Set(resumeState.seenCompKeys);
    seenPriceKeys = new Set(resumeState.seenPriceKeys);
    duplicateMap = new Map(resumeState.duplicateMap);
    errors = [...resumeState.errors];
    importedCount = resumeState.importedCount;
  } else {
    // Stage 1: HASHING
    emit({
      stage: "HASHING",
      percent: 5,
      processed: 0,
      expected: 0,
      batchIndex: 0,
      totalBatches: 0,
      message: "Calculando hash SHA-256 do arquivo...",
    });
    fileSha256 = await computeFileSha256(bytes);
    identicalFileDetected = Boolean(options.existingHashes?.includes(fileSha256));

    // Stage 2: PARSING
    emit({
      stage: "PARSING",
      percent: 15,
      processed: 0,
      expected: 0,
      batchIndex: 0,
      totalBatches: 0,
      message: `Lendo arquivo ${format}...`,
    });

    let parsed: ParsedFilePayload;
    switch (format) {
      case "CSV":
        parsed = parseCsvBytes(bytes);
        break;
      case "XLSX":
        parsed = await parseXlsxBytes(bytes, fileName);
        break;
      case "XML":
        parsed = parseXmlBytes(bytes);
        break;
      case "JSON":
        parsed = parseJsonBytes(bytes);
        break;
      case "SQLITE":
        parsed = await parseSqliteBytes(bytes, options.wasmUrl);
        break;
    }

    const fileStem = fileName.replace(/\.[^.]+$/, "");
    identity = buildDatasetIdentity({
      source_key: options.sourceKey || parsed.detectedSourceKey || fileStem,
      uf: options.uf || parsed.detectedUf || "BR",
      reference_code: options.referenceCode || parsed.detectedReferenceCode || "Referência importada",
      regime: options.regime || parsed.detectedRegime || "CONFORME_PUBLICACAO",
    });

    label = options.label?.trim() || parsed.detectedLabel || formatDatasetSummaryLabel(identity);
    originType = options.originType ?? "USER_IMPORT";
    references = parsed.references;
    records = parsed.records;
    startBatchIndex = 0;

    items = [];
    item_prices = [];
    compositions = [];
    composition_prices = [];
    composition_items = [];
    seenItemKeys = new Set<string>();
    seenCompKeys = new Set<string>();
    seenPriceKeys = new Set<string>();
    duplicateMap = new Map<string, BaseImportDuplicateRecord>();
    errors = [];
    importedCount = 0;
  }

  const expectedRecords = records.length;
  const totalBatches = Math.max(1, Math.ceil(expectedRecords / batchSize));
  const defaultRefKey =
    references[0]?.reference_key ||
    `${identity.reference_code}|${identity.uf}|${identity.regime}`;

  const recordDuplicate = (
    key: string,
    entity: "ITEM" | "COMPOSICAO" | "PRECO",
    code: string
  ) => {
    const existing = duplicateMap.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      duplicateMap.set(key, { key, entity, code, count: 1 });
    }
  };

  // Stages 3 & 4: VALIDATING & DEDUPLICATING in batches
  for (let b = startBatchIndex; b < totalBatches; b++) {
    if (signal?.aborted) {
      const processed = Math.min(b * batchSize, expectedRecords);
      const checkpoint: BaseImportCheckpoint = {
        checkpointId: `chk-${fileSha256.slice(0, 12)}-${b}`,
        fileName,
        fileSha256,
        format,
        nextBatchIndex: b,
        totalBatches,
        batchSize,
        processed,
        expected: expectedRecords,
        savedAt: new Date().toISOString(),
      };
      emit({
        stage: "CANCELLED",
        percent: expectedRecords > 0 ? Math.round((processed / expectedRecords) * 100) : 0,
        processed,
        expected: expectedRecords,
        batchIndex: b,
        totalBatches,
        message: `Importação pausada no lote ${b + 1}/${totalBatches}. Você pode retomar do checkpoint.`,
      });
      return {
        status: "CANCELLED",
        checkpoint,
        resumeState: {
          checkpoint,
          identity,
          label,
          originType,
          identicalFileDetected,
          references,
          records,
          items,
          item_prices,
          compositions,
          composition_prices,
          composition_items,
          seenItemKeys: Array.from(seenItemKeys),
          seenCompKeys: Array.from(seenCompKeys),
          seenPriceKeys: Array.from(seenPriceKeys),
          duplicateMap: Array.from(duplicateMap.entries()),
          errors,
          importedCount,
          startedAtMs,
        },
      };
    }

    const sliceStart = b * batchSize;
    const sliceEnd = Math.min(sliceStart + batchSize, expectedRecords);
    const batch = records.slice(sliceStart, sliceEnd);

    for (const rec of batch) {
      const refKey = rec.reference_key || defaultRefKey;
      const recRegion = normalizeUf(rec.region || identity.uf);
      const recRegimeRaw = normalizeRegimeKey(rec.regime || identity.regime);
      const recRegime: RegimeType | string =
        recRegimeRaw === "DESONERADA" || recRegimeRaw === "SEM_DESONERACAO"
          ? recRegimeRaw
          : identity.regime === "DESONERADA"
            ? "DESONERADA"
            : "SEM_DESONERACAO";

      if (rec.entity === "ANALITICO") {
        if (!rec.composition_code || !rec.item_code) {
          errors.push({
            row: rec.row,
            entity: "ANALITICO",
            field: !rec.composition_code ? "composition_code" : "item_code",
            code: rec.code || undefined,
            reason: "Item analítico sem código da composição ou do insumo.",
          });
          continue;
        }
        const coefParsed = parseLocaleNumber(rec.coefficient);
        if (!coefParsed.ok || coefParsed.value === null || Number(coefParsed.value) < 0) {
          errors.push({
            row: rec.row,
            entity: "ANALITICO",
            field: "coefficient",
            code: rec.item_code,
            reason: `Coeficiente inválido: "${rec.coefficient ?? ""}".`,
          });
          continue;
        }
        composition_items.push({
          reference_key: refKey,
          composition_code: rec.composition_code,
          sequence_no: rec.sequence_no ?? composition_items.length + 1,
          item_type: rec.item_type ?? "INSUMO",
          item_code: rec.item_code,
          description: rec.description || rec.item_code,
          unit: rec.unit || "UN",
          coefficient: coefParsed.value,
          situation: rec.situation ?? null,
        });
        importedCount += 1;
        continue;
      }

      // Validate ITEM or COMPOSICAO
      if (!rec.code) {
        errors.push({
          row: rec.row,
          entity: rec.entity,
          field: "code",
          reason: "Código obrigatório ausente.",
        });
        continue;
      }
      if (!rec.description) {
        errors.push({
          row: rec.row,
          entity: rec.entity,
          field: "description",
          code: rec.code,
          reason: "Descrição obrigatória ausente.",
        });
        continue;
      }

      const priceParsed = parseLocaleNumber(rec.unit_price);
      if (!priceParsed.ok) {
        errors.push({
          row: rec.row,
          entity: "PRECO",
          field: "unit_price",
          code: rec.code,
          reason: `Preço unitário inválido: "${rec.unit_price ?? ""}".`,
        });
        continue;
      }
      if (priceParsed.value !== null && Number(priceParsed.value) < 0) {
        errors.push({
          row: rec.row,
          entity: "PRECO",
          field: "unit_price",
          code: rec.code,
          reason: `Preço unitário negativo não permitido: "${priceParsed.value}".`,
        });
        continue;
      }

      const compositePriceKey = `${identity.source_key}::${rec.entity}::${rec.code}::${refKey}::${recRegion}::${recRegime}`;
      if (seenPriceKeys.has(compositePriceKey)) {
        recordDuplicate(compositePriceKey, rec.entity, rec.code);
        continue;
      }
      seenPriceKeys.add(compositePriceKey);

      const status = normalizePriceStatus(rec.price_status, priceParsed.value);
      const unit = rec.unit || "UN";

      if (rec.entity === "ITEM") {
        const itemKey = `${identity.source_key}::${rec.code}::${refKey}`;
        if (!seenItemKeys.has(itemKey)) {
          seenItemKeys.add(itemKey);
          items.push({
            reference_key: refKey,
            code: rec.code,
            description: rec.description,
            description_norm: normSearch(rec.description),
            unit,
            category: inferCategory(rec.category),
            item_group: rec.category ?? null,
            price_origin: format,
            status: "ATIVO",
          });
        }
        item_prices.push({
          reference_key: refKey,
          code: rec.code,
          region: recRegion,
          regime: recRegime,
          locality_key: "",
          locality: recRegion,
          unit_price: priceParsed.value,
          currency: "BRL",
          price_status: status,
          price_origin: format,
        });
      } else {
        const compKey = `${identity.source_key}::${rec.code}::${refKey}`;
        if (!seenCompKeys.has(compKey)) {
          seenCompKeys.add(compKey);
          compositions.push({
            reference_key: refKey,
            code: rec.code,
            description: rec.description,
            description_norm: normSearch(rec.description),
            unit,
            category: rec.category ?? "SERVICO",
            status: "ATIVO",
          });
        }
        composition_prices.push({
          reference_key: refKey,
          code: rec.code,
          region: recRegion,
          regime: recRegime,
          locality_key: "",
          locality: recRegion,
          base_unit_cost: priceParsed.value,
          currency: "BRL",
          price_status: status,
        });
      }

      importedCount += 1;
    }

    const processed = sliceEnd;
    const pct = expectedRecords > 0
      ? Math.min(90, 20 + Math.round((processed / expectedRecords) * 70))
      : 90;
    emit({
      stage: b === totalBatches - 1 ? "DEDUPLICATING" : "VALIDATING",
      percent: pct,
      processed,
      expected: expectedRecords,
      batchIndex: b + 1,
      totalBatches,
      message: `Processando lote ${b + 1}/${totalBatches} (${processed}/${expectedRecords} registros)...`,
    });

    await yieldToEventLoop();
  }

  // Stage 5: COMMITTING
  emit({
    stage: "COMMITTING",
    percent: 95,
    processed: expectedRecords,
    expected: expectedRecords,
    batchIndex: totalBatches,
    totalBatches,
    message: "Consolidando base de preços e relatório de auditoria...",
  });

  const importedAt = new Date().toISOString();

  if (references.length === 0) {
    references.push({
      reference_key: defaultRefKey,
      reference_code: identity.reference_code,
      region: identity.uf,
      regime: identity.regime,
      published_at: null,
      imported_at: importedAt,
      status: originType,
    });
  }

  const regionSet = new Set<string>();
  const regimeSet = new Set<RegimeType>();
  for (const p of item_prices) {
    if (p.region) regionSet.add(p.region);
    if (p.regime === "DESONERADA" || p.regime === "SEM_DESONERACAO") regimeSet.add(p.regime);
  }
  for (const p of composition_prices) {
    if (p.region) regionSet.add(p.region);
    if (p.regime === "DESONERADA" || p.regime === "SEM_DESONERACAO") regimeSet.add(p.regime);
  }
  if (regionSet.size === 0) regionSet.add(identity.uf);
  if (regimeSet.size === 0) {
    regimeSet.add(identity.regime === "DESONERADA" ? "DESONERADA" : "SEM_DESONERACAO");
  }

  const duplicates = Array.from(duplicateMap.values());
  const duplicateCount = duplicates.reduce((acc, d) => acc + d.count, 0);

  const report: BaseImportAuditReport = {
    datasetKey: identity.datasetKey,
    source_key: identity.source_key,
    label,
    uf: identity.uf,
    reference_code: identity.reference_code,
    regime: identity.regime,
    origin_type: originType,
    source_format: format,
    file_name: fileName,
    file_sha256: fileSha256,
    imported_at: importedAt,
    expected_records: expectedRecords,
    imported_records: importedCount,
    items_imported: items.length,
    compositions_imported: compositions.length,
    prices_imported: item_prices.length + composition_prices.length,
    analytic_items_imported: composition_items.length,
    duplicate_count: duplicateCount,
    duplicates,
    error_count: errors.length,
    errors,
    identical_file_detected: identicalFileDetected,
    duration_ms: Date.now() - startedAtMs,
  };

  const dataset: PriceBaseDataset = {
    datasetKey: identity.datasetKey,
    source_key: identity.source_key,
    label,
    uf: identity.uf,
    reference_code: identity.reference_code,
    regime: identity.regime,
    origin_type: originType,
    is_demo: originType === "DEMO",
    isDemo: originType === "DEMO",
    isImportedSqlite: format === "SQLITE",
    importedAt,
    fileName,
    file_sha256: fileSha256,
    source_format: format,
    expected_records: expectedRecords,
    imported_records: importedCount,
    duplicate_count: duplicateCount,
    error_count: errors.length,
    import_report: report,
    references,
    regions: Array.from(regionSet),
    regimes: Array.from(regimeSet),
    items,
    item_prices,
    compositions,
    composition_prices,
    composition_items,
  };

  emit({
    stage: "DONE",
    percent: 100,
    processed: expectedRecords,
    expected: expectedRecords,
    batchIndex: totalBatches,
    totalBatches,
    message: `Importação concluída: ${importedCount}/${expectedRecords} registro(s) importado(s).`,
  });

  return {
    status: "DONE",
    dataset,
    report,
  };
}

// ============================================================================
// Export Error / Audit Report (JSON & CSV)
// ============================================================================

export function exportImportReportJson(report: BaseImportAuditReport): string {
  return JSON.stringify(report, null, 2);
}

export function exportImportReportCsv(report: BaseImportAuditReport): string {
  const header = "linha;entidade;campo;codigo;motivo";
  const rows = report.errors.map((e) => {
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    return [
      String(e.row),
      esc(e.entity),
      esc(e.field),
      esc(e.code ?? ""),
      esc(e.reason),
    ].join(";");
  });
  return [header, ...rows].join("\n");
}
