/**
 * Seção 6 (Item 10) — Backup e Restauração com Checksum SHA-256, Versão de Schema e Compactação Gzip.
 */
import type { Budget, CompanySettings } from "../types";
import type { StoredBudgetRecord } from "./budgetRepository";

export const BACKUP_FORMAT = "orcaobras-backup" as const;
export const BACKUP_SCHEMA_VERSION = "2.0" as const;
export const SUPPORTED_BACKUP_SCHEMAS = new Set(["1.0", "2.0"]);

export interface BackupBudgetEntry {
  id: string;
  name: string;
  uf?: string;
  default_source_key?: string;
  default_regime?: string;
  version?: number;
  deleted_at?: string | null;
  sync_enabled?: boolean;
  payload: Budget;
}

export interface BackupDataSection {
  budgets: BackupBudgetEntry[];
  company?: CompanySettings;
}

export interface BackupEnvelope {
  format: typeof BACKUP_FORMAT;
  schema_version: string;
  exported_at: string;
  app_version: string;
  budget_count: number;
  include_trash: boolean;
  checksum_algorithm: "SHA-256";
  sha256: string;
  data: BackupDataSection;
}

export interface BackupValidationResult {
  valid: boolean;
  error?: string;
  envelope?: BackupEnvelope;
  summary?: {
    schemaVersion: string;
    exportedAt: string;
    budgetCount: number;
    activeCount: number;
    trashCount: number;
    sha256: string;
  };
}

export interface BackupRestorePlan {
  toAdd: BackupBudgetEntry[];
  toOverwrite: BackupBudgetEntry[];
  totalInBackup: number;
}

/**
 * Serialização JSON canônica (chaves ordenadas recursivamente, sem espaços),
 * compatível com json.dumps(..., sort_keys=True, separators=(",", ":")) do backend Python.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((v) => canonicalJsonStringify(v)).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return "{" + keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`).join(",") + "}";
}

export async function computeCanonicalSha256(data: unknown): Promise<string> {
  const canonical = canonicalJsonStringify(data);
  const bytes = new TextEncoder().encode(canonical);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const hashBuffer = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  throw new Error("Web Crypto API (crypto.subtle) indisponível para calcular SHA-256.");
}

export async function createLocalBackupEnvelope(
  records: StoredBudgetRecord[],
  options?: { includeTrash?: boolean; company?: CompanySettings }
): Promise<BackupEnvelope> {
  const includeTrash = options?.includeTrash ?? true;
  const filtered = includeTrash ? records : records.filter((r) => !r.meta.deletedAt);

  const budgets: BackupBudgetEntry[] = filtered.map((rec) => ({
    id: rec.id,
    name: rec.budget.name,
    uf: rec.budget.uf,
    default_source_key: rec.budget.defaultSourceKey,
    default_regime: rec.budget.defaultRegime,
    version: rec.meta.baseRevision,
    deleted_at: rec.meta.deletedAt,
    sync_enabled: rec.meta.syncEnabled,
    payload: rec.budget,
  }));

  const data: BackupDataSection = {
    budgets,
    ...(options?.company ? { company: options.company } : {}),
  };

  const sha256 = await computeCanonicalSha256(data);

  return {
    format: BACKUP_FORMAT,
    schema_version: BACKUP_SCHEMA_VERSION,
    exported_at: new Date().toISOString(),
    app_version: "4.5.0",
    budget_count: budgets.length,
    include_trash: includeTrash,
    checksum_algorithm: "SHA-256",
    sha256,
    data,
  };
}

export async function validateBackupEnvelope(input: string | unknown): Promise<BackupValidationResult> {
  let parsed: unknown = input;
  if (typeof input === "string") {
    try {
      parsed = JSON.parse(input);
    } catch {
      return { valid: false, error: "Arquivo JSON inválido ou corrompido." };
    }
  }
  if (!parsed || typeof parsed !== "object") {
    return { valid: false, error: "Estrutura de backup inválida." };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.format !== BACKUP_FORMAT) {
    return { valid: false, error: "Este arquivo não é um backup válido do OrçaObras Pro." };
  }

  const schemaVersion = String(obj.schema_version ?? obj.schemaVersion ?? "");
  if (!SUPPORTED_BACKUP_SCHEMAS.has(schemaVersion)) {
    return { valid: false, error: `Versão de schema não suportada: "${schemaVersion || "desconhecida"}".` };
  }

  const data = obj.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== "object" || !Array.isArray(data.budgets)) {
    return { valid: false, error: "Estrutura interna corrompida: lista de orçamentos ausente." };
  }

  const expectedSha = String(obj.sha256 ?? obj.sha256_checksum ?? "").trim().toLowerCase();
  if (!expectedSha || expectedSha.length !== 64) {
    return { valid: false, error: "Checksum SHA-256 ausente ou malformado no arquivo de backup." };
  }

  const actualSha = await computeCanonicalSha256(data);
  if (actualSha !== expectedSha) {
    return {
      valid: false,
      error: "Falha de integridade: o checksum SHA-256 não confere. O arquivo está corrompido ou foi adulterado.",
    };
  }

  const entries = data.budgets as BackupBudgetEntry[];
  for (const item of entries) {
    if (!item || typeof item !== "object" || !item.id || !item.payload || typeof item.payload !== "object") {
      return { valid: false, error: "Um ou mais registros de orçamento dentro do backup estão incompletos." };
    }
  }

  const trashCount = entries.filter((e) => Boolean(e.deleted_at)).length;
  const envelope: BackupEnvelope = {
    format: BACKUP_FORMAT,
    schema_version: schemaVersion,
    exported_at: String(obj.exported_at ?? new Date().toISOString()),
    app_version: String(obj.app_version ?? "4.5.0"),
    budget_count: entries.length,
    include_trash: Boolean(obj.include_trash ?? trashCount > 0),
    checksum_algorithm: "SHA-256",
    sha256: expectedSha,
    data: data as unknown as BackupDataSection,
  };

  return {
    valid: true,
    envelope,
    summary: {
      schemaVersion,
      exportedAt: envelope.exported_at,
      budgetCount: entries.length,
      activeCount: entries.length - trashCount,
      trashCount,
      sha256: expectedSha,
    },
  };
}

export function planBackupRestore(
  envelope: BackupEnvelope,
  existingIds: Set<string>
): BackupRestorePlan {
  const toAdd: BackupBudgetEntry[] = [];
  const toOverwrite: BackupBudgetEntry[] = [];
  for (const entry of envelope.data.budgets) {
    if (existingIds.has(entry.id)) {
      toOverwrite.push(entry);
    } else {
      toAdd.push(entry);
    }
  }
  return {
    toAdd,
    toOverwrite,
    totalInBackup: envelope.data.budgets.length,
  };
}

/** Compacta o envelope em Gzip (.json.gz) quando CompressionStream está disponível. */
export async function compressBackupToGzip(envelope: BackupEnvelope): Promise<{
  bytes: Uint8Array;
  compressed: boolean;
  mimeType: string;
  extension: string;
}> {
  const jsonText = JSON.stringify(envelope);
  const rawBytes = new TextEncoder().encode(jsonText);

  if (typeof CompressionStream !== "undefined") {
    try {
      const cs = new CompressionStream("gzip");
      const writer = cs.writable.getWriter();
      const reader = cs.readable.getReader();
      const chunks: Uint8Array[] = [];
      const readAll = (async () => {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) chunks.push(value);
        }
      })();
      await Promise.all([
        (async () => {
          await writer.write(rawBytes);
          await writer.close();
        })(),
        readAll,
      ]);
      const total = chunks.reduce((s, c) => s + c.length, 0);
      const out = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.length;
      }
      return {
        bytes: out,
        compressed: true,
        mimeType: "application/gzip",
        extension: ".json.gz",
      };
    } catch {
      // Fallback para JSON puro
    }
  }

  return {
    bytes: rawBytes,
    compressed: false,
    mimeType: "application/json",
    extension: ".json",
  };
}

/** Lê bytes de backup (.json.gz ou .json) e retorna o texto JSON descompactado. */
export async function readBackupFileBytes(bytes: Uint8Array): Promise<string> {
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (isGzip) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("Seu navegador não suporta descompactação Gzip nativa. Exporte em formato .json.");
    }
    const ds = new DecompressionStream("gzip");
    const writer = ds.writable.getWriter();
    const reader = ds.readable.getReader();
    const chunks: Uint8Array[] = [];
    const readAll = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) chunks.push(value);
      }
    })();
    await Promise.all([
      (async () => {
        await writer.write(bytes as unknown as BufferSource);
        await writer.close();
      })(),
      readAll,
    ]);
    const total = chunks.reduce((s, c) => s + c.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return new TextDecoder().decode(out);
  }
  return new TextDecoder().decode(bytes);
}
