import type { Database } from "sql.js";
import type {
  BaseComposition,
  BaseItem,
  BaseReference,
  CatalogJson,
  CompositionItem,
  CompositionPrice,
  ItemPrice,
  PriceBaseDataset,
  RegimeType,
} from "../types";
import { normSearch } from "./decimal";
import { normalizePriceStatus } from "./priceStatus";

import { getDatasetKey } from "./universalBaseImporter";

const IDB_NAME = "orcaobras_imported_bases_v1";
const IDB_STORE_LEGACY = "bases";
const IDB_STORE = "datasets_v2";

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        const v2Store = db.createObjectStore(IDB_STORE, { keyPath: "datasetKey" });
        // Migrate legacy v1 records keyed by source_key
        if (db.objectStoreNames.contains(IDB_STORE_LEGACY) && req.transaction) {
          const legacyStore = req.transaction.objectStore(IDB_STORE_LEGACY);
          const getAllReq = legacyStore.getAll();
          getAllReq.onsuccess = () => {
            const legacyRows = (getAllReq.result as PriceBaseDataset[]) || [];
            for (const row of legacyRows) {
              const datasetKey = getDatasetKey(row);
              v2Store.put({ ...row, datasetKey });
            }
          };
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveImportedBaseToIdb(dataset: PriceBaseDataset): Promise<void> {
  const db = await openIdb();
  const normalized: PriceBaseDataset = {
    ...dataset,
    datasetKey: getDatasetKey(dataset),
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(normalized);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadImportedBasesFromIdb(): Promise<PriceBaseDataset[]> {
  try {
    const db = await openIdb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve((req.result as PriceBaseDataset[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function deleteImportedBaseFromIdb(keyOrSourceKey: string): Promise<void> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    const store = tx.objectStore(IDB_STORE);
    store.delete(keyOrSourceKey);
    // Also clean any record matching legacy source_key if keyOrSourceKey was not a datasetKey
    const cursorReq = store.openCursor();
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) return;
      const val = cursor.value as PriceBaseDataset;
      if (val.datasetKey === keyOrSourceKey || val.source_key === keyOrSourceKey) {
        cursor.delete();
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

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

function safeSourceKey(raw: string): string {
  return (
    raw
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "base_importada"
  );
}

export async function parseSqliteFile(
  file: File,
  overrideSourceKey?: string,
  overrideLabel?: string
): Promise<PriceBaseDataset> {
  const baseUrl = import.meta.env.BASE_URL || "/";
  const wasmUrl = `${baseUrl.endsWith("/") ? baseUrl : baseUrl + "/"}sql-wasm.wasm`;

  const { default: initSqlJs } = await import("sql.js");
  const SQL = await initSqlJs({
    locateFile: () => wasmUrl,
  });

  const buffer = await file.arrayBuffer();
  const db = new SQL.Database(new Uint8Array(buffer));

  try {
    const metaRows = queryRows<{ key: string; value: string }>(
      db,
      "SELECT key, value FROM base_metadata"
    );
    const metaMap = new Map<string, string>();
    for (const r of metaRows) metaMap.set(String(r.key), String(r.value));

    const fileStem = file.name.replace(/\.(sqlite|sqlite3|db)$/i, "");
    const sourceKey = safeSourceKey(
      overrideSourceKey || metaMap.get("source_key") || fileStem
    );
    const label =
      overrideLabel ||
      metaMap.get("label") ||
      `${sourceKey.toUpperCase()} (SQLite)`;

    const references: BaseReference[] = queryRows<Record<string, unknown>>(
      db,
      "SELECT reference_key, reference_code, region, regime, published_at, imported_at, status FROM base_references ORDER BY reference_code DESC"
    ).map((r) => ({
      reference_key: String(r.reference_key ?? ""),
      reference_code: String(r.reference_code ?? ""),
      region: String(r.region ?? "BR").toUpperCase(),
      regime: String(r.regime ?? "ALL").toUpperCase(),
      published_at: r.published_at != null ? String(r.published_at) : null,
      imported_at: String(r.imported_at ?? new Date().toISOString()),
      status: String(r.status ?? "OK"),
    }));

    const items: BaseItem[] = queryRows<Record<string, unknown>>(
      db,
      "SELECT reference_key, code, description, description_norm, unit, category, item_group, price_origin, status FROM items"
    ).map((r) => ({
      reference_key: String(r.reference_key ?? ""),
      code: String(r.code ?? ""),
      description: String(r.description ?? ""),
      description_norm: String(r.description_norm ?? normSearch(String(r.description ?? ""))),
      unit: String(r.unit ?? "UN"),
      category: String(r.category ?? "MATERIAL"),
      item_group: r.item_group != null ? String(r.item_group) : null,
      price_origin: r.price_origin != null ? String(r.price_origin) : null,
      status: r.status != null ? String(r.status) : null,
    }));

    const item_prices: ItemPrice[] = queryRows<Record<string, unknown>>(
      db,
      "SELECT reference_key, code, region, regime, locality_key, locality, unit_price, currency, price_status, price_origin FROM item_prices"
    ).map((r) => {
      const unitPrice = r.unit_price != null && String(r.unit_price).trim() !== "" ? String(r.unit_price) : null;
      return {
        reference_key: String(r.reference_key ?? ""),
        code: String(r.code ?? ""),
        region: String(r.region ?? "BR").toUpperCase(),
        regime: String(r.regime ?? "SEM_DESONERACAO").toUpperCase(),
        locality_key: String(r.locality_key ?? ""),
        locality: r.locality != null ? String(r.locality) : null,
        unit_price: unitPrice,
        currency: String(r.currency ?? "BRL"),
        price_status: normalizePriceStatus(
          r.price_status != null ? String(r.price_status) : null,
          unitPrice
        ),
        price_origin: r.price_origin != null ? String(r.price_origin) : null,
      };
    });

    const compositions: BaseComposition[] = queryRows<Record<string, unknown>>(
      db,
      "SELECT reference_key, code, description, description_norm, unit, category, status FROM compositions"
    ).map((r) => ({
      reference_key: String(r.reference_key ?? ""),
      code: String(r.code ?? ""),
      description: String(r.description ?? ""),
      description_norm: String(r.description_norm ?? normSearch(String(r.description ?? ""))),
      unit: String(r.unit ?? "UN"),
      category: r.category != null ? String(r.category) : "SERVICO",
      status: r.status != null ? String(r.status) : null,
    }));

    const composition_prices: CompositionPrice[] = queryRows<Record<string, unknown>>(
      db,
      "SELECT reference_key, code, region, regime, locality_key, locality, base_unit_cost, currency, price_status, as_percent FROM composition_prices"
    ).map((r) => {
      const baseCost =
        r.base_unit_cost != null && String(r.base_unit_cost).trim() !== ""
          ? String(r.base_unit_cost)
          : null;
      return {
        reference_key: String(r.reference_key ?? ""),
        code: String(r.code ?? ""),
        region: String(r.region ?? "BR").toUpperCase(),
        regime: String(r.regime ?? "SEM_DESONERACAO").toUpperCase(),
        locality_key: String(r.locality_key ?? ""),
        locality: r.locality != null ? String(r.locality) : null,
        base_unit_cost: baseCost,
        currency: String(r.currency ?? "BRL"),
        price_status: normalizePriceStatus(
          r.price_status != null ? String(r.price_status) : null,
          baseCost
        ),
        as_percent: r.as_percent != null ? String(r.as_percent) : null,
      };
    });

    const composition_items: CompositionItem[] = queryRows<Record<string, unknown>>(
      db,
      "SELECT reference_key, composition_code, sequence_no, item_type, item_code, description, unit, coefficient, situation FROM composition_items ORDER BY composition_code, sequence_no"
    ).map((r) => ({
      reference_key: String(r.reference_key ?? ""),
      composition_code: String(r.composition_code ?? ""),
      sequence_no: Number(r.sequence_no ?? 0),
      item_type: String(r.item_type ?? "INSUMO").toUpperCase().includes("COMPOS")
        ? "COMPOSICAO"
        : "INSUMO",
      item_code: String(r.item_code ?? ""),
      description: String(r.description ?? ""),
      unit: String(r.unit ?? "UN"),
      coefficient: String(r.coefficient ?? "0"),
      situation: r.situation != null ? String(r.situation) : null,
    }));

    if (references.length === 0 && items.length === 0 && compositions.length === 0) {
      throw new Error(
        "O arquivo SQLite não contém tabelas canônicas do extrator_multi_bases_v1_1 (base_references, items, compositions)."
      );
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
    if (regionSet.size === 0) regionSet.add("CE");
    if (regimeSet.size === 0) {
      regimeSet.add("SEM_DESONERACAO");
      regimeSet.add("DESONERADA");
    }

    return {
      source_key: sourceKey,
      label,
      isImportedSqlite: true,
      importedAt: new Date().toISOString(),
      fileName: file.name,
      references,
      regions: Array.from(regionSet).sort(),
      regimes: Array.from(regimeSet),
      items,
      item_prices,
      compositions,
      composition_prices,
      composition_items,
    };
  } finally {
    db.close();
  }
}

export async function parseCatalogJsonFile(file: File): Promise<CatalogJson> {
  const text = await file.text();
  const parsed = JSON.parse(text) as CatalogJson;
  if (!parsed || !Array.isArray(parsed.bases)) {
    throw new Error("Arquivo catalog.json inválido: campo 'bases' ausente.");
  }
  return parsed;
}
