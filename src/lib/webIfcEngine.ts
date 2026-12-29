import Decimal from "decimal.js";
import type {
  BimMappingRule,
  Budget,
  BudgetLineItem,
  BudgetStage,
  MemoryLine,
  PriceBaseDataset,
} from "../types";

export type BimParseStage =
  | "LOADING_WASM"
  | "OPENING_MODEL"
  | "READING_STOREYS"
  | "READING_MATERIALS"
  | "READING_QUANTITIES"
  | "READING_ELEMENTS"
  | "GROUPING"
  | "DONE";

export interface BimParseProgress {
  stage: BimParseStage;
  percent: number;
  message: string;
  processed?: number;
  total?: number;
}

export interface WebIfcElement {
  expressId: number;
  globalId: string;
  ifcClass: string;
  categoryLabel: string;
  name: string;
  objectType: string;
  storeyName: string;
  material: string;
  areaM2: string;
  volumeM3: string;
  lengthM: string;
  weightKg: string;
  quantityCount: string;
  hasQuantities: boolean;
  quantityWarning: string | null;
  quantitySetName: string | null;
}

export interface WebIfcQuantityGroup {
  groupKey: string;
  ifcClass: string;
  categoryLabel: string;
  storeyName: string;
  objectType: string;
  material: string;
  elementCount: number;
  missingQuantityCount: number;
  hasAnyQuantity: boolean;
  totalAreaM2: string;
  totalVolumeM3: string;
  totalLengthM: string;
  totalWeightKg: string;
  suggestedMetric: "area" | "volume" | "length" | "count";
  suggestedUnit: "m²" | "m³" | "m" | "un";
  guids: string[];
  elements: WebIfcElement[];
}

export interface WebIfcParseResult {
  fileName: string;
  projectName: string;
  schema: string;
  engine: "web-ifc";
  storeys: string[];
  elements: WebIfcElement[];
  groups: WebIfcQuantityGroup[];
  totalElements: number;
  elementsWithoutQuantities: number;
  totalAreaM2: string;
  totalVolumeM3: string;
  totalLengthM: string;
  warnings: string[];
  parsedAt: string;
}

export interface BimBudgetAssignment {
  group: WebIfcQuantityGroup;
  metric: "area" | "volume" | "length" | "count";
  targetItemId?: string | null;
  composition?: {
    sourceKey: string;
    code: string;
    description: string;
    unit: string;
    unitPrice: string | null;
    category?: string;
  };
  saveAsRule?: boolean;
}

interface ElementClassSpec {
  constName: string;
  ifcClass: string;
  label: string;
  defaultMetric: "area" | "volume" | "length" | "count";
}

const ELEMENT_CLASS_SPECS: ElementClassSpec[] = [
  { constName: "IFCWALL", ifcClass: "IfcWall", label: "Paredes / Alvenaria", defaultMetric: "area" },
  { constName: "IFCWALLSTANDARDCASE", ifcClass: "IfcWallStandardCase", label: "Paredes / Alvenaria", defaultMetric: "area" },
  { constName: "IFCCURTAINWALL", ifcClass: "IfcCurtainWall", label: "Fachada Cortina", defaultMetric: "area" },
  { constName: "IFCSLAB", ifcClass: "IfcSlab", label: "Lajes / Pisos", defaultMetric: "area" },
  { constName: "IFCBEAM", ifcClass: "IfcBeam", label: "Vigas", defaultMetric: "volume" },
  { constName: "IFCCOLUMN", ifcClass: "IfcColumn", label: "Pilares / Colunas", defaultMetric: "volume" },
  { constName: "IFCFOOTING", ifcClass: "IfcFooting", label: "Fundações / Sapatas", defaultMetric: "volume" },
  { constName: "IFCDOOR", ifcClass: "IfcDoor", label: "Portas", defaultMetric: "count" },
  { constName: "IFCWINDOW", ifcClass: "IfcWindow", label: "Janelas / Esquadrias", defaultMetric: "count" },
  { constName: "IFCSTAIR", ifcClass: "IfcStair", label: "Escadas", defaultMetric: "count" },
  { constName: "IFCSTAIRFLIGHT", ifcClass: "IfcStairFlight", label: "Lances de Escada", defaultMetric: "volume" },
  { constName: "IFCROOF", ifcClass: "IfcRoof", label: "Coberturas / Telhados", defaultMetric: "area" },
  { constName: "IFCCOVERING", ifcClass: "IfcCovering", label: "Revestimentos / Forros", defaultMetric: "area" },
  { constName: "IFCRAILING", ifcClass: "IfcRailing", label: "Guarda-corpos / Corrimãos", defaultMetric: "length" },
  { constName: "IFCRAMP", ifcClass: "IfcRamp", label: "Rampas", defaultMetric: "area" },
  { constName: "IFCPLATE", ifcClass: "IfcPlate", label: "Placas / Chapas", defaultMetric: "area" },
  { constName: "IFCMEMBER", ifcClass: "IfcMember", label: "Perfis / Barras", defaultMetric: "length" },
];

function unwrapVal(v: unknown): unknown {
  if (v && typeof v === "object" && "value" in (v as Record<string, unknown>)) {
    return (v as Record<string, unknown>).value;
  }
  return v;
}

function asStr(v: unknown, fallback = ""): string {
  const u = unwrapVal(v);
  if (u === null || u === undefined) return fallback;
  const s = String(u).trim();
  return s.length > 0 ? s : fallback;
}

function asNum(v: unknown): number {
  const u = unwrapVal(v);
  if (typeof u === "number" && Number.isFinite(u)) return u;
  if (typeof u === "string") {
    const n = Number(u);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function refId(v: unknown): number | null {
  const u = unwrapVal(v);
  if (typeof u === "number" && Number.isInteger(u) && u > 0) return u;
  return null;
}

function safeGetLine(api: { GetLine: (m: number, id: number, f?: boolean) => unknown }, modelID: number, id: number): Record<string, unknown> | null {
  try {
    return (api.GetLine(modelID, id, false) as Record<string, unknown>) ?? null;
  } catch {
    return null;
  }
}

function resolveDefaultWasmPath(): { path: string; absolute: boolean } | null {
  const g = globalThis as unknown as { process?: { versions?: { node?: string } } };
  const isNode = Boolean(g.process?.versions?.node);
  if (isNode && typeof window === "undefined") {
    return null;
  }
  const base =
    (typeof import.meta !== "undefined" &&
      (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL) ||
    "/orcamento-obras/";
  const cleanBase = base.endsWith("/") ? base : base + "/";
  if (typeof self !== "undefined" && typeof self.location !== "undefined" && self.location.origin && self.location.origin !== "null") {
    return { path: self.location.origin + cleanBase + "wasm/", absolute: true };
  }
  return { path: cleanBase + "wasm/", absolute: true };
}

function extractMaterialName(
  api: { GetLine: (m: number, id: number, f?: boolean) => unknown },
  modelID: number,
  matId: number,
  WebIFC: Record<string, number>
): string {
  const line = safeGetLine(api, modelID, matId);
  if (!line) return "";
  const type = Number(line.type);
  if (type === WebIFC.IFCMATERIAL) return asStr(line.Name);
  if (type === WebIFC.IFCMATERIALLAYERSETUSAGE) {
    const lsId = refId(line.ForLayerSet);
    if (lsId) return extractMaterialName(api, modelID, lsId, WebIFC);
  }
  if (type === WebIFC.IFCMATERIALLAYERSET) {
    const setName = asStr(line.LayerSetName);
    const layers = Array.isArray(line.MaterialLayers) ? line.MaterialLayers : [];
    const names: string[] = [];
    for (const lRef of layers) {
      const lid = refId(lRef);
      if (!lid) continue;
      const layer = safeGetLine(api, modelID, lid);
      const mid = layer ? refId(layer.Material) : null;
      if (mid) {
        const mn = extractMaterialName(api, modelID, mid, WebIFC);
        if (mn && !names.includes(mn)) names.push(mn);
      }
    }
    return setName || names.join(" + ");
  }
  if (type === WebIFC.IFCMATERIALLIST) {
    const mats = Array.isArray(line.Materials) ? line.Materials : [];
    const names: string[] = [];
    for (const mRef of mats) {
      const mid = refId(mRef);
      if (!mid) continue;
      const mn = extractMaterialName(api, modelID, mid, WebIFC);
      if (mn && !names.includes(mn)) names.push(mn);
    }
    return names.join(" + ");
  }
  if (type === WebIFC.IFCMATERIALCONSTITUENTSET) {
    const setName = asStr(line.Name);
    if (setName) return setName;
    const cons = Array.isArray(line.MaterialConstituents) ? line.MaterialConstituents : [];
    const names: string[] = [];
    for (const cRef of cons) {
      const cid = refId(cRef);
      if (!cid) continue;
      const cLine = safeGetLine(api, modelID, cid);
      const mid = cLine ? refId(cLine.Material) : null;
      if (mid) {
        const mn = extractMaterialName(api, modelID, mid, WebIFC);
        if (mn && !names.includes(mn)) names.push(mn);
      }
    }
    return names.join(" + ");
  }
  return asStr(line.Name);
}

interface ExtractedQuantities {
  areaM2: Decimal;
  volumeM3: Decimal;
  lengthM: Decimal;
  weightKg: Decimal;
  quantityCount: Decimal;
  hasAny: boolean;
  qtoSetName: string | null;
}

export async function parseIfcWithWebIfc(
  data: Uint8Array,
  fileName: string,
  options?: {
    wasmPath?: string;
    onProgress?: (progress: BimParseProgress) => void;
  }
): Promise<WebIfcParseResult> {
  const emit = (progress: BimParseProgress) => options?.onProgress?.(progress);
  emit({ stage: "LOADING_WASM", percent: 5, message: "Carregando motor web-ifc (WASM)..." });

  const WebIFC = (await import("web-ifc")) as unknown as Record<string, unknown> & {
    IfcAPI: new () => {
      SetWasmPath: (p: string, abs?: boolean) => void;
      Init: (cb?: unknown, singleThread?: boolean) => Promise<void>;
      OpenModel: (buf: Uint8Array) => number;
      CloseModel: (modelID: number) => void;
      GetLineIDsWithType: (modelID: number, type: number, includeInherited?: boolean) => { size: () => number; get: (i: number) => number };
      GetLine: (modelID: number, id: number, flatten?: boolean) => Record<string, unknown>;
      GetModelSchema?: (modelID: number) => string;
    };
  };

  const W = WebIFC as unknown as Record<string, number>;
  const api = new WebIFC.IfcAPI();

  if (options?.wasmPath) {
    api.SetWasmPath(options.wasmPath, true);
  } else {
    const resolved = resolveDefaultWasmPath();
    if (resolved) api.SetWasmPath(resolved.path, resolved.absolute);
  }

  await api.Init(undefined, true);
  emit({ stage: "OPENING_MODEL", percent: 18, message: "Abrindo modelo " + fileName + "..." });

  const modelID = api.OpenModel(data);
  const warnings: string[] = [];

  try {
    let projectName = fileName.replace(/\.ifc$/i, "");
    const schema = typeof api.GetModelSchema === "function" ? String(api.GetModelSchema(modelID) || "IFC") : "IFC";

    if (W.IFCPROJECT) {
      const projIds = api.GetLineIDsWithType(modelID, W.IFCPROJECT);
      if (projIds.size() > 0) {
        const proj = safeGetLine(api, modelID, projIds.get(0));
        const pName = asStr(proj?.Name) || asStr(proj?.LongName);
        if (pName) projectName = pName;
      }
    }

    emit({ stage: "READING_STOREYS", percent: 30, message: "Mapeando pavimentos (IfcBuildingStorey)..." });
    const storeyNames = new Map<number, string>();
    if (W.IFCBUILDINGSTOREY) {
      const stIds = api.GetLineIDsWithType(modelID, W.IFCBUILDINGSTOREY);
      for (let i = 0; i < stIds.size(); i++) {
        const sid = stIds.get(i);
        const st = safeGetLine(api, modelID, sid);
        const sName = asStr(st?.Name) || asStr(st?.LongName) || ("Pavimento #" + sid);
        storeyNames.set(sid, sName);
      }
    }

    const elementStoreyMap = new Map<number, string>();
    if (W.IFCRELCONTAINEDINSPATIALSTRUCTURE) {
      const relIds = api.GetLineIDsWithType(modelID, W.IFCRELCONTAINEDINSPATIALSTRUCTURE);
      for (let i = 0; i < relIds.size(); i++) {
        const rel = safeGetLine(api, modelID, relIds.get(i));
        if (!rel) continue;
        const structId = refId(rel.RelatingStructure);
        const sName = (structId && storeyNames.get(structId)) || "Sem Pavimento";
        const elems = Array.isArray(rel.RelatedElements) ? rel.RelatedElements : [];
        for (const eRef of elems) {
          const eid = refId(eRef);
          if (eid) elementStoreyMap.set(eid, sName);
        }
      }
    }

    emit({ stage: "READING_MATERIALS", percent: 45, message: "Lendo associações de materiais..." });
    const elementMaterialMap = new Map<number, string>();
    if (W.IFCRELASSOCIATESMATERIAL) {
      const relIds = api.GetLineIDsWithType(modelID, W.IFCRELASSOCIATESMATERIAL);
      for (let i = 0; i < relIds.size(); i++) {
        const rel = safeGetLine(api, modelID, relIds.get(i));
        if (!rel) continue;
        const matId = refId(rel.RelatingMaterial);
        if (!matId) continue;
        const matName = extractMaterialName(api, modelID, matId, W);
        if (!matName) continue;
        const objs = Array.isArray(rel.RelatedObjects) ? rel.RelatedObjects : [];
        for (const oRef of objs) {
          const oid = refId(oRef);
          if (oid) elementMaterialMap.set(oid, matName);
        }
      }
    }

    emit({ stage: "READING_QUANTITIES", percent: 60, message: "Extraindo quantidades (IfcElementQuantity)..." });
    const elementQtyMap = new Map<number, ExtractedQuantities>();
    if (W.IFCRELDEFINESBYPROPERTIES) {
      const relIds = api.GetLineIDsWithType(modelID, W.IFCRELDEFINESBYPROPERTIES);
      for (let i = 0; i < relIds.size(); i++) {
        const rel = safeGetLine(api, modelID, relIds.get(i));
        if (!rel) continue;
        const propDefId = refId(rel.RelatingPropertyDefinition);
        if (!propDefId) continue;
        const propDef = safeGetLine(api, modelID, propDefId);
        if (!propDef || Number(propDef.type) !== W.IFCELEMENTQUANTITY) continue;

        const qtoSetName = asStr(propDef.Name) || null;
        const quantities = Array.isArray(propDef.Quantities) ? propDef.Quantities : [];
        let areaVal = new Decimal(0);
        let volumeVal = new Decimal(0);
        let lengthVal = new Decimal(0);
        let weightVal = new Decimal(0);
        let countVal = new Decimal(0);
        let foundAny = false;

        for (const qRef of quantities) {
          const qid = refId(qRef);
          if (!qid) continue;
          const qLine = safeGetLine(api, modelID, qid);
          if (!qLine) continue;
          const qType = Number(qLine.type);
          const qName = asStr(qLine.Name).toLowerCase();

          if (qType === W.IFCQUANTITYAREA) {
            const v = asNum(qLine.AreaValue);
            if (v > 0) {
              if (areaVal.isZero() || qName.includes("net")) areaVal = new Decimal(v);
              foundAny = true;
            }
          } else if (qType === W.IFCQUANTITYVOLUME) {
            const v = asNum(qLine.VolumeValue);
            if (v > 0) {
              if (volumeVal.isZero() || qName.includes("net")) volumeVal = new Decimal(v);
              foundAny = true;
            }
          } else if (qType === W.IFCQUANTITYLENGTH) {
            const v = asNum(qLine.LengthValue);
            if (v > 0) {
              if (!qName.includes("width") && !qName.includes("height") && !qName.includes("thickness")) {
                if (lengthVal.isZero() || qName === "length" || qName.includes("perimeter")) {
                  lengthVal = new Decimal(v);
                  foundAny = true;
                }
              } else if (lengthVal.isZero()) {
                lengthVal = new Decimal(v);
                foundAny = true;
              }
            }
          } else if (qType === W.IFCQUANTITYWEIGHT) {
            const v = asNum(qLine.WeightValue);
            if (v > 0) { weightVal = new Decimal(v); foundAny = true; }
          } else if (qType === W.IFCQUANTITYCOUNT) {
            const v = asNum(qLine.CountValue);
            if (v > 0) { countVal = new Decimal(v); foundAny = true; }
          }
        }

        const objs = Array.isArray(rel.RelatedObjects) ? rel.RelatedObjects : [];
        for (const oRef of objs) {
          const oid = refId(oRef);
          if (!oid) continue;
          const prev = elementQtyMap.get(oid);
          if (!prev) {
            elementQtyMap.set(oid, {
              areaM2: areaVal, volumeM3: volumeVal, lengthM: lengthVal,
              weightKg: weightVal, quantityCount: countVal, hasAny: foundAny, qtoSetName,
            });
          } else {
            if (prev.areaM2.isZero() && areaVal.gt(0)) prev.areaM2 = areaVal;
            if (prev.volumeM3.isZero() && volumeVal.gt(0)) prev.volumeM3 = volumeVal;
            if (prev.lengthM.isZero() && lengthVal.gt(0)) prev.lengthM = lengthVal;
            if (prev.weightKg.isZero() && weightVal.gt(0)) prev.weightKg = weightVal;
            if (prev.quantityCount.isZero() && countVal.gt(0)) prev.quantityCount = countVal;
            prev.hasAny = prev.hasAny || foundAny;
            if (!prev.qtoSetName && qtoSetName) prev.qtoSetName = qtoSetName;
          }
        }
      }
    }

    emit({ stage: "READING_ELEMENTS", percent: 75, message: "Lendo elementos construtivos..." });
    const elements: WebIfcElement[] = [];
    const seenExpressIds = new Set<number>();

    for (const spec of ELEMENT_CLASS_SPECS) {
      const typeCode = W[spec.constName];
      if (!typeCode) continue;
      const ids = api.GetLineIDsWithType(modelID, typeCode, false);
      for (let i = 0; i < ids.size(); i++) {
        const eid = ids.get(i);
        if (seenExpressIds.has(eid)) continue;
        seenExpressIds.add(eid);
        const line = safeGetLine(api, modelID, eid);
        if (!line) continue;

        const globalId = asStr(line.GlobalId, "IFC-" + eid);
        const name = asStr(line.Name, spec.ifcClass + " #" + eid);
        const objectType = asStr(line.ObjectType) || asStr(line.PredefinedType) || name;
        const storeyName = elementStoreyMap.get(eid) ?? "Sem Pavimento";
        const material = elementMaterialMap.get(eid) ?? "Não especificado";
        const q = elementQtyMap.get(eid);
        const hasQuantities = Boolean(q && q.hasAny);

        elements.push({
          expressId: eid,
          globalId,
          ifcClass: spec.ifcClass,
          categoryLabel: spec.label,
          name,
          objectType,
          storeyName,
          material,
          areaM2: q ? q.areaM2.toDecimalPlaces(4).toFixed(4) : "0.0000",
          volumeM3: q ? q.volumeM3.toDecimalPlaces(4).toFixed(4) : "0.0000",
          lengthM: q ? q.lengthM.toDecimalPlaces(4).toFixed(4) : "0.0000",
          weightKg: q ? q.weightKg.toDecimalPlaces(4).toFixed(4) : "0.0000",
          quantityCount: q && q.quantityCount.gt(0) ? q.quantityCount.toFixed(0) : "1",
          hasQuantities,
          quantityWarning: hasQuantities ? null : "sem quantidade",
          quantitySetName: q?.qtoSetName ?? null,
        });
      }
    }

    emit({ stage: "GROUPING", percent: 90, message: "Agrupando quantitativos..." });
    const groupMap = new Map<string, WebIfcElement[]>();
    for (const el of elements) {
      const key = el.ifcClass + "::" + el.storeyName + "::" + el.objectType + "::" + el.material;
      const list = groupMap.get(key) ?? [];
      list.push(el);
      groupMap.set(key, list);
    }

    const groups: WebIfcQuantityGroup[] = [];
    for (const [groupKey, list] of groupMap.entries()) {
      const first = list[0];
      const spec = ELEMENT_CLASS_SPECS.find((s) => s.ifcClass === first.ifcClass);
      const totalArea = list.reduce((acc, e) => acc.plus(e.areaM2), new Decimal(0));
      const totalVolume = list.reduce((acc, e) => acc.plus(e.volumeM3), new Decimal(0));
      const totalLength = list.reduce((acc, e) => acc.plus(e.lengthM), new Decimal(0));
      const totalWeight = list.reduce((acc, e) => acc.plus(e.weightKg), new Decimal(0));
      const missingQuantityCount = list.filter((e) => !e.hasQuantities).length;
      const hasAnyQuantity = list.some((e) => e.hasQuantities);

      let suggestedMetric: "area" | "volume" | "length" | "count" = spec?.defaultMetric ?? "count";
      if (suggestedMetric === "area" && totalArea.isZero()) {
        suggestedMetric = totalVolume.gt(0) ? "volume" : totalLength.gt(0) ? "length" : "count";
      } else if (suggestedMetric === "volume" && totalVolume.isZero()) {
        suggestedMetric = totalArea.gt(0) ? "area" : totalLength.gt(0) ? "length" : "count";
      } else if (suggestedMetric === "length" && totalLength.isZero()) {
        suggestedMetric = totalArea.gt(0) ? "area" : totalVolume.gt(0) ? "volume" : "count";
      }

      const unitMap: Record<"area" | "volume" | "length" | "count", "m²" | "m³" | "m" | "un"> = {
        area: "m²", volume: "m³", length: "m", count: "un",
      };

      groups.push({
        groupKey,
        ifcClass: first.ifcClass,
        categoryLabel: first.categoryLabel,
        storeyName: first.storeyName,
        objectType: first.objectType,
        material: first.material,
        elementCount: list.length,
        missingQuantityCount,
        hasAnyQuantity,
        totalAreaM2: totalArea.toDecimalPlaces(4).toFixed(4),
        totalVolumeM3: totalVolume.toDecimalPlaces(4).toFixed(4),
        totalLengthM: totalLength.toDecimalPlaces(4).toFixed(4),
        totalWeightKg: totalWeight.toDecimalPlaces(4).toFixed(4),
        suggestedMetric,
        suggestedUnit: unitMap[suggestedMetric],
        guids: list.map((e) => e.globalId),
        elements: list,
      });
    }

    groups.sort((a, b) => a.storeyName.localeCompare(b.storeyName) || a.categoryLabel.localeCompare(b.categoryLabel));

    const totalAreaM2 = elements.reduce((acc, e) => acc.plus(e.areaM2), new Decimal(0)).toDecimalPlaces(4).toFixed(4);
    const totalVolumeM3 = elements.reduce((acc, e) => acc.plus(e.volumeM3), new Decimal(0)).toDecimalPlaces(4).toFixed(4);
    const totalLengthM = elements.reduce((acc, e) => acc.plus(e.lengthM), new Decimal(0)).toDecimalPlaces(4).toFixed(4);
    const elementsWithoutQuantities = elements.filter((e) => !e.hasQuantities).length;

    if (elements.length === 0) {
      warnings.push("Nenhum elemento construtivo suportado (IfcWall, IfcSlab, IfcBeam, IfcColumn, etc.) foi encontrado neste arquivo IFC.");
    }
    if (elementsWithoutQuantities > 0) {
      warnings.push(elementsWithoutQuantities + " elemento(s) não possuem IfcElementQuantity (Qto_*BaseQuantities) e foram sinalizados como \"sem quantidade\".");
    }

    const storeys = Array.from(new Set(elements.map((e) => e.storeyName))).sort();
    emit({ stage: "DONE", percent: 100, message: "Leitura concluída: " + elements.length + " elementos em " + groups.length + " grupos." });

    return {
      fileName, projectName, schema, engine: "web-ifc", storeys, elements, groups,
      totalElements: elements.length, elementsWithoutQuantities,
      totalAreaM2, totalVolumeM3, totalLengthM, warnings, parsedAt: new Date().toISOString(),
    };
  } finally {
    try { api.CloseModel(modelID); } catch { /* ignore */ }
  }
}

function normText(s: string | undefined): string {
  return (s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

export function matchBimMappingRule(group: WebIfcQuantityGroup, rules: BimMappingRule[]): BimMappingRule | null {
  if (!rules || rules.length === 0) return null;
  const gClass = normText(group.ifcClass);
  const gMat = normText(group.material);
  const gType = normText(group.objectType);
  let best: { rule: BimMappingRule; score: number } | null = null;
  for (const rule of rules) {
    if (normText(rule.ifcClass) !== gClass) continue;
    const rMat = normText(rule.materialPattern);
    const rType = normText(rule.objectTypePattern);
    if (rMat && !gMat.includes(rMat)) continue;
    if (rType && !gType.includes(rType)) continue;
    const score = 1 + (rMat ? 2 : 0) + (rType ? 2 : 0);
    if (!best || score > best.score) best = { rule, score };
  }
  return best?.rule ?? null;
}

export function getGroupMetricQuantity(
  group: WebIfcQuantityGroup,
  metric: "area" | "volume" | "length" | "count"
): { value: string; unit: string } {
  if (metric === "area") return { value: group.totalAreaM2, unit: "m²" };
  if (metric === "volume") return { value: group.totalVolumeM3, unit: "m³" };
  if (metric === "length") return { value: group.totalLengthM, unit: "m" };
  return { value: String(group.elementCount), unit: "un" };
}

export function searchBaseCompositionsForMapping(
  bases: PriceBaseDataset[],
  query: string,
  limit = 20
): Array<{ sourceKey: string; sourceLabel: string; code: string; description: string; unit: string; unitPrice: string | null; category: string }> {
  const q = normText(query);
  const results: Array<{ sourceKey: string; sourceLabel: string; code: string; description: string; unit: string; unitPrice: string | null; category: string }> = [];
  for (const base of bases) {
    const priceByCode = new Map<string, string | null>();
    for (const cp of base.composition_prices) {
      if (!priceByCode.has(cp.code) || cp.base_unit_cost) priceByCode.set(cp.code, cp.base_unit_cost);
    }
    for (const comp of base.compositions) {
      if (q && !normText(comp.code).includes(q) && !normText(comp.description).includes(q)) continue;
      results.push({
        sourceKey: base.source_key,
        sourceLabel: base.label,
        code: comp.code,
        description: comp.description,
        unit: comp.unit,
        unitPrice: priceByCode.get(comp.code) ?? null,
        category: comp.category || "SERVICO",
      });
      if (results.length >= limit) return results;
    }
  }
  return results;
}

export function applyBimAssignmentsToBudget(
  budget: Budget,
  assignments: BimBudgetAssignment[],
  stageName = "Quantitativos BIM / IFC"
): { budget: Budget; createdCount: number; updatedCount: number; savedRulesCount: number } {
  const stages: BudgetStage[] = budget.stages.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i })) }));
  const rules: BimMappingRule[] = [...(budget.bimMappingRules ?? [])];
  let createdCount = 0;
  let updatedCount = 0;
  let savedRulesCount = 0;

  const ensureBimStage = (): BudgetStage => {
    let st = stages.find((s) => s.name === stageName && s.parentId === null);
    if (!st) {
      st = {
        id: "stage-bim-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
        parentId: null,
        name: stageName,
        order: stages.length + 1,
        items: [],
      };
      stages.push(st);
    }
    return st;
  };

  for (const a of assignments) {
    const { value, unit } = getGroupMetricQuantity(a.group, a.metric);
    const memoryLines: MemoryLine[] = a.group.elements.map((el) => {
      const elQty = a.metric === "area" ? el.areaM2 : a.metric === "volume" ? el.volumeM3 : a.metric === "length" ? el.lengthM : "1";
      return {
        id: "mem-bim-" + el.globalId + "-" + Math.random().toString(36).slice(2, 6),
        location: el.storeyName + " | " + el.name + " (GUID: " + el.globalId + ")",
        operation: "+",
        formula: elQty,
        result: elQty,
      };
    });

    if (a.saveAsRule && a.composition) {
      const existingIdx = rules.findIndex(
        (r) =>
          normText(r.ifcClass) === normText(a.group.ifcClass) &&
          normText(r.materialPattern) === normText(a.group.material) &&
          normText(r.objectTypePattern) === normText(a.group.objectType)
      );
      const newRule: BimMappingRule = {
        id: existingIdx >= 0 ? rules[existingIdx].id : "bim-rule-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
        ifcClass: a.group.ifcClass,
        materialPattern: a.group.material !== "Não especificado" ? a.group.material : undefined,
        objectTypePattern: a.group.objectType,
        metric: a.metric,
        sourceKey: a.composition.sourceKey,
        compositionCode: a.composition.code,
        description: a.composition.description,
        unit: a.composition.unit || unit,
        unitPrice: a.composition.unitPrice,
        category: a.composition.category,
        updatedAt: new Date().toISOString(),
      };
      if (existingIdx >= 0) rules[existingIdx] = newRule;
      else rules.push(newRule);
      savedRulesCount++;
    }

    if (a.targetItemId) {
      let found = false;
      for (const st of stages) {
        const idx = st.items.findIndex((i) => i.id === a.targetItemId);
        if (idx >= 0) {
          st.items[idx] = {
            ...st.items[idx],
            quantity: value,
            memoryLines,
            bimSourceGuids: Array.from(new Set([...(st.items[idx].bimSourceGuids ?? []), ...a.group.guids])),
          };
          updatedCount++;
          found = true;
          break;
        }
      }
      if (found) continue;
    }

    const compCode = a.composition?.code ?? ("BIM-" + a.group.ifcClass.toUpperCase());
    let updatedByGuid = false;
    for (const st of stages) {
      const idx = st.items.findIndex(
        (i) => i.code === compCode && (i.bimSourceGuids ?? []).some((g) => a.group.guids.includes(g))
      );
      if (idx >= 0) {
        st.items[idx] = {
          ...st.items[idx],
          quantity: value,
          memoryLines,
          bimSourceGuids: Array.from(new Set(a.group.guids)),
        };
        updatedCount++;
        updatedByGuid = true;
        break;
      }
    }
    if (updatedByGuid) continue;

    const st = ensureBimStage();
    const hasPrice = a.composition?.unitPrice !== null && a.composition?.unitPrice !== undefined;
    const newItem: BudgetLineItem = {
      id: "item-bim-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7),
      kind: "COMPOSICAO",
      source_key: a.composition?.sourceKey ?? budget.defaultSourceKey,
      reference_key: budget.defaultReferenceKey,
      region: budget.defaultRegion,
      regime: budget.defaultRegime,
      code: compCode,
      description:
        a.composition?.description ??
        (a.group.categoryLabel + " — " + a.group.objectType + " (" + a.group.material + ", " + a.group.storeyName + ")"),
      unit: a.composition?.unit || unit,
      quantity: value,
      baseUnitPrice: a.composition?.unitPrice ?? null,
      priceStatus: hasPrice ? "AVAILABLE" : "MISSING",
      manualUnitPrice: null,
      useDifferentiatedBdi: false,
      category: a.composition?.category ?? "SERVICO",
      memoryLines,
      bimSourceGuids: [...a.group.guids],
    };
    st.items.push(newItem);
    createdCount++;
  }

  return {
    budget: { ...budget, stages, bimMappingRules: rules, updatedAt: new Date().toISOString() },
    createdCount,
    updatedCount,
    savedRulesCount,
  };
}

export function createMinimalIfcFixture(): string {
  return [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('obra_demo_minimo.ifc','2026-12-28T12:00:00',('OrçaObras Pro'),('OrçaObras Pro'),'web-ifc','OrçaObras Pro','');",
    "FILE_SCHEMA(('IFC4'));",
    "ENDSEC;",
    "DATA;",
    "#1=IFCPROJECT('1000000000000000000001',$,'Residência Demo BIM',$,$,$,$,$,$);",
    "#2=IFCSITE('1000000000000000000002',$,'Terreno',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
    "#3=IFCBUILDING('1000000000000000000003',$,'Edifício Principal',$,$,$,$,$,.ELEMENT.,$,$,$);",
    "#4=IFCBUILDINGSTOREY('1000000000000000000004',$,'Térreo',$,$,$,$,$,.ELEMENT.,0.);",
    "#5=IFCBUILDINGSTOREY('1000000000000000000005',$,'Pavimento Superior',$,$,$,$,$,.ELEMENT.,3.);",
    "#10=IFCWALL('2W00000000000000000001',$,'Parede Externa 01',$,'Alvenaria 14cm',$,$,$,$);",
    "#11=IFCWALL('2W00000000000000000002',$,'Parede Externa 02',$,'Alvenaria 14cm',$,$,$,$);",
    "#12=IFCSLAB('2S00000000000000000001',$,'Laje Piso Térreo',$,'Laje Maciça 15cm',$,$,$,.FLOOR.);",
    "#13=IFCCOLUMN('2C00000000000000000001',$,'Pilar P1',$,'Pilar 30x30',$,$,$,$);",
    "#14=IFCDOOR('2D00000000000000000001',$,'Porta Entrada',$,'Porta Madeira 80x210',$,$,$,2.1,0.8,$,$,$);",
    "#15=IFCBEAM('2B00000000000000000001',$,'Viga V1 Sem QTO',$,'Viga 20x40',$,$,$,$);",
    "#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('3R00000000000000000001',$,$,$,(#10,#11,#12,#13,#14),#4);",
    "#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('3R00000000000000000002',$,$,$,(#15),#5);",
    "#30=IFCMATERIAL('Bloco Cerâmico 14cm',$,$);",
    "#31=IFCMATERIAL('Concreto FCK 25 MPa',$,$);",
    "#32=IFCMATERIAL('Madeira Maciça',$,$);",
    "#33=IFCRELASSOCIATESMATERIAL('3M00000000000000000001',$,$,$,(#10,#11),#30);",
    "#34=IFCRELASSOCIATESMATERIAL('3M00000000000000000002',$,$,$,(#12,#13,#15),#31);",
    "#35=IFCRELASSOCIATESMATERIAL('3M00000000000000000003',$,$,$,(#14),#32);",
    "#40=IFCQUANTITYAREA('NetSideArea',$,$,18.0,$);",
    "#41=IFCQUANTITYVOLUME('NetVolume',$,$,2.52,$);",
    "#42=IFCQUANTITYLENGTH('Length',$,$,6.0,$);",
    "#43=IFCELEMENTQUANTITY('4Q00000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#40,#41,#42));",
    "#44=IFCRELDEFINESBYPROPERTIES('4R00000000000000000001',$,$,$,(#10,#11),#43);",
    "#50=IFCQUANTITYAREA('NetArea',$,$,80.0,$);",
    "#51=IFCQUANTITYVOLUME('NetVolume',$,$,12.0,$);",
    "#52=IFCELEMENTQUANTITY('4Q00000000000000000002',$,'Qto_SlabBaseQuantities',$,$,(#50,#51));",
    "#53=IFCRELDEFINESBYPROPERTIES('4R00000000000000000002',$,$,$,(#12),#52);",
    "#60=IFCQUANTITYVOLUME('NetVolume',$,$,0.27,$);",
    "#61=IFCQUANTITYLENGTH('Length',$,$,3.0,$);",
    "#62=IFCELEMENTQUANTITY('4Q00000000000000000003',$,'Qto_ColumnBaseQuantities',$,$,(#60,#61));",
    "#63=IFCRELDEFINESBYPROPERTIES('4R00000000000000000003',$,$,$,(#13),#62);",
    "#70=IFCQUANTITYAREA('Area',$,$,1.68,$);",
    "#71=IFCELEMENTQUANTITY('4Q00000000000000000004',$,'Qto_DoorBaseQuantities',$,$,(#70));",
    "#72=IFCRELDEFINESBYPROPERTIES('4R00000000000000000004',$,$,$,(#14),#71);",
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");
}