import Decimal from "decimal.js";
import DxfParser from "dxf-parser";
import type {
  Budget,
  BudgetLineItem,
  BudgetStage,
  CadMappingRule,
  MemoryLine,
} from "../types";

export interface DxfLayerSummary {
  layer: string;
  entityCount: number;
  lineCount: number;
  polylineCount: number;
  closedPolylineCount: number;
  arcCount: number;
  circleCount: number;
  insertCount: number;
  rawLength: number;
  rawArea: number;
  totalLengthM: string;
  totalAreaM2: string;
}

export interface DxfBlockSummary {
  key: string;
  blockName: string;
  layer: string;
  count: number;
}

export interface DxfParseResult {
  fileName: string;
  insUnitsCode: number;
  insUnitsLabel: string;
  unitToMeters: number;
  scaleFactor: number;
  effectiveScale: number;
  totalEntities: number;
  layers: DxfLayerSummary[];
  blocks: DxfBlockSummary[];
  totalLengthM: string;
  totalAreaM2: string;
  totalBlocks: number;
  warnings: string[];
  parsedAt: string;
}

export interface CadBudgetAssignment {
  kind: "LAYER" | "BLOCK";
  name: string;
  layer: string;
  metric: "length" | "area" | "count";
  quantity: string;
  unit: string;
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

const INSUNITS_MAP: Record<number, { label: string; toMeters: number }> = {
  0: { label: "Sem unidade (assumido metros)", toMeters: 1 },
  1: { label: "Polegadas (in)", toMeters: 0.0254 },
  2: { label: "Pés (ft)", toMeters: 0.3048 },
  3: { label: "Milhas", toMeters: 1609.344 },
  4: { label: "Milímetros (mm)", toMeters: 0.001 },
  5: { label: "Centímetros (cm)", toMeters: 0.01 },
  6: { label: "Metros (m)", toMeters: 1 },
  7: { label: "Quilômetros (km)", toMeters: 1000 },
};

export function validateCadFileName(fileName: string): { ok: boolean; error?: string } {
  const lower = fileName.toLowerCase().trim();
  if (lower.endsWith(".dwg")) {
    return {
      ok: false,
      error:
        "Arquivos .DWG não são suportados por serem formato proprietário fechado. Salve ou exporte o desenho como .DXF (AutoCAD, LibreCAD, QCAD ou ODA File Converter) e importe o .DXF.",
    };
  }
  if (!lower.endsWith(".dxf")) {
    return {
      ok: false,
      error: "Formato inválido. Selecione um arquivo CAD no formato .DXF.",
    };
  }
  return { ok: true };
}

interface DxfVertex {
  x: number;
  y: number;
  z?: number;
  bulge?: number;
}

function segmentLengthWithBulge(p1: DxfVertex, p2: DxfVertex): { length: number; bulgeArea: number } {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const dz = (p2.z ?? 0) - (p1.z ?? 0);
  const chord = Math.hypot(dx, dy, dz);
  const bulge = p1.bulge ?? 0;
  if (!bulge || Math.abs(bulge) < 1e-9 || chord < 1e-9) {
    return { length: chord, bulgeArea: 0 };
  }
  const chord2d = Math.hypot(dx, dy);
  const theta = 4 * Math.atan(Math.abs(bulge));
  const sinHalf = Math.sin(theta / 2);
  if (Math.abs(sinHalf) < 1e-9) return { length: chord, bulgeArea: 0 };
  const radius = chord2d / (2 * sinHalf);
  const arcLen = radius * theta;
  const segArea = 0.5 * radius * radius * (theta - Math.sin(theta));
  return { length: arcLen, bulgeArea: bulge > 0 ? segArea : -segArea };
}

function computePolylineMetrics(vertices: DxfVertex[], isClosedFlag: boolean): { length: number; area: number; closed: boolean } {
  if (!vertices || vertices.length < 2) return { length: 0, area: 0, closed: false };
  const first = vertices[0];
  const last = vertices[vertices.length - 1];
  const endpointsTouch = Math.hypot(last.x - first.x, last.y - first.y) < 1e-6;
  const closed = Boolean(isClosedFlag || (vertices.length >= 3 && endpointsTouch));

  let totalLen = 0;
  let bulgeAreaSum = 0;
  let shoelace2 = 0;
  const segCount = closed && !endpointsTouch ? vertices.length : vertices.length - 1;

  for (let i = 0; i < segCount; i++) {
    const p1 = vertices[i];
    const p2 = vertices[(i + 1) % vertices.length];
    const seg = segmentLengthWithBulge(p1, p2);
    totalLen += seg.length;
    if (closed) {
      shoelace2 += p1.x * p2.y - p2.x * p1.y;
      bulgeAreaSum += seg.bulgeArea;
    }
  }

  if (!closed) return { length: totalLen, area: 0, closed: false };
  // Shoelace signed area + signed bulge circular segment area
  const signedPolyArea = 0.5 * shoelace2;
  const combined = signedPolyArea >= 0 ? signedPolyArea + bulgeAreaSum : signedPolyArea - bulgeAreaSum;
  return { length: totalLen, area: Math.abs(combined), closed: true };
}

export function parseDxfContent(
  dxfText: string,
  fileName: string,
  scaleFactor = 1
): DxfParseResult {
  const check = validateCadFileName(fileName);
  if (!check.ok) {
    throw new Error(check.error);
  }

  const parser = new DxfParser();
  const dxf = parser.parseSync(dxfText) as unknown as {
    header?: Record<string, unknown>;
    entities?: Array<Record<string, unknown>>;
  } | null;

  if (!dxf) {
    throw new Error("Não foi possível interpretar o arquivo DXF. Verifique se é um DXF ASCII válido.");
  }

  const rawInsUnits = Number(dxf.header?.["$INSUNITS"] ?? 0);
  const insUnitsCode = Number.isFinite(rawInsUnits) ? rawInsUnits : 0;
  const unitInfo = INSUNITS_MAP[insUnitsCode] ?? { label: "Unidade #" + insUnitsCode + " (assumido metros)", toMeters: 1 };
  const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
  const effectiveScale = unitInfo.toMeters * safeScale;

  const layerMap = new Map<string, DxfLayerSummary>();
  const blockMap = new Map<string, DxfBlockSummary>();
  const ensureLayer = (name: string): DxfLayerSummary => {
    const key = name || "0";
    let s = layerMap.get(key);
    if (!s) {
      s = {
        layer: key, entityCount: 0, lineCount: 0, polylineCount: 0,
        closedPolylineCount: 0, arcCount: 0, circleCount: 0, insertCount: 0,
        rawLength: 0, rawArea: 0, totalLengthM: "0.0000", totalAreaM2: "0.0000",
      };
      layerMap.set(key, s);
    }
    return s;
  };

  const entities = Array.isArray(dxf.entities) ? dxf.entities : [];
  const warnings: string[] = [];

  for (const ent of entities) {
    const type = String(ent.type ?? "").toUpperCase();
    const layerName = String(ent.layer ?? "0");
    const layer = ensureLayer(layerName);
    layer.entityCount++;

    if (type === "LINE") {
      layer.lineCount++;
      const verts = Array.isArray(ent.vertices) ? (ent.vertices as DxfVertex[]) : [];
      if (verts.length >= 2) {
        const p1 = verts[0];
        const p2 = verts[1];
        layer.rawLength += Math.hypot(p2.x - p1.x, p2.y - p1.y, (p2.z ?? 0) - (p1.z ?? 0));
      }
    } else if (type === "LWPOLYLINE" || type === "POLYLINE") {
      layer.polylineCount++;
      const verts = Array.isArray(ent.vertices) ? (ent.vertices as DxfVertex[]) : [];
      const m = computePolylineMetrics(verts, Boolean(ent.shape));
      layer.rawLength += m.length;
      if (m.closed) {
        layer.closedPolylineCount++;
        layer.rawArea += m.area;
      }
    } else if (type === "ARC") {
      layer.arcCount++;
      const r = Number(ent.radius ?? 0);
      const start = Number(ent.startAngle ?? 0);
      const end = Number(ent.endAngle ?? 0);
      let delta = end - start;
      if (delta <= 0) delta += 2 * Math.PI;
      if (r > 0 && Number.isFinite(delta)) {
        layer.rawLength += r * delta;
      }
    } else if (type === "CIRCLE") {
      layer.circleCount++;
      const r = Number(ent.radius ?? 0);
      if (r > 0) {
        layer.rawLength += 2 * Math.PI * r;
        layer.rawArea += Math.PI * r * r;
      }
    } else if (type === "INSERT") {
      layer.insertCount++;
      const bName = String(ent.name ?? "BLOCO_SEM_NOME");
      const bKey = bName + "::" + layerName;
      const existing = blockMap.get(bKey);
      if (existing) existing.count++;
      else blockMap.set(bKey, { key: bKey, blockName: bName, layer: layerName, count: 1 });
    }
  }

  const baseResult: DxfParseResult = {
    fileName,
    insUnitsCode,
    insUnitsLabel: unitInfo.label,
    unitToMeters: unitInfo.toMeters,
    scaleFactor: safeScale,
    effectiveScale,
    totalEntities: entities.length,
    layers: Array.from(layerMap.values()).sort((a, b) => a.layer.localeCompare(b.layer)),
    blocks: Array.from(blockMap.values()).sort((a, b) => a.blockName.localeCompare(b.blockName) || a.layer.localeCompare(b.layer)),
    totalLengthM: "0.0000",
    totalAreaM2: "0.0000",
    totalBlocks: Array.from(blockMap.values()).reduce((s, b) => s + b.count, 0),
    warnings,
    parsedAt: new Date().toISOString(),
  };

  if (insUnitsCode === 0) {
    warnings.push("O cabeçalho $INSUNITS do DXF está indefinido (0). Assumido metros — ajuste o fator de escala se o desenho estiver em cm ou mm.");
  }
  if (entities.length === 0) {
    warnings.push("Nenhuma entidade suportada (LINE, LWPOLYLINE, POLYLINE, ARC, CIRCLE, INSERT) foi encontrada no DXF.");
  }

  return recomputeDxfWithScale(baseResult, safeScale);
}

export function recomputeDxfWithScale(result: DxfParseResult, newScaleFactor: number): DxfParseResult {
  const safeScale = Number.isFinite(newScaleFactor) && newScaleFactor > 0 ? newScaleFactor : 1;
  const effectiveScale = result.unitToMeters * safeScale;
  const areaScale = effectiveScale * effectiveScale;

  let totalLen = new Decimal(0);
  let totalArea = new Decimal(0);

  const layers = result.layers.map((l) => {
    const lenM = new Decimal(l.rawLength).times(effectiveScale);
    const areaM2 = new Decimal(l.rawArea).times(areaScale);
    totalLen = totalLen.plus(lenM);
    totalArea = totalArea.plus(areaM2);
    return {
      ...l,
      totalLengthM: lenM.toDecimalPlaces(4).toFixed(4),
      totalAreaM2: areaM2.toDecimalPlaces(4).toFixed(4),
    };
  });

  return {
    ...result,
    scaleFactor: safeScale,
    effectiveScale,
    layers,
    totalLengthM: totalLen.toDecimalPlaces(4).toFixed(4),
    totalAreaM2: totalArea.toDecimalPlaces(4).toFixed(4),
  };
}

function norm(s: string | undefined): string {
  return (s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

export function matchCadMappingRule(kind: "LAYER" | "BLOCK", name: string, rules: CadMappingRule[]): CadMappingRule | null {
  const n = norm(name);
  for (const r of rules) {
    if (r.matchKind !== kind) continue;
    const p = norm(r.pattern);
    if (p && (n === p || n.includes(p))) return r;
  }
  return null;
}

export function applyCadAssignmentsToBudget(
  budget: Budget,
  assignments: CadBudgetAssignment[],
  stageName = "Quantitativos CAD / DXF"
): { budget: Budget; createdCount: number; updatedCount: number; savedRulesCount: number } {
  const stages: BudgetStage[] = budget.stages.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i })) }));
  const rules: CadMappingRule[] = [...(budget.cadMappingRules ?? [])];
  let createdCount = 0;
  let updatedCount = 0;
  let savedRulesCount = 0;

  const ensureStage = (): BudgetStage => {
    let st = stages.find((s) => s.name === stageName && s.parentId === null);
    if (!st) {
      st = {
        id: "stage-cad-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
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
    const sourceRef = "DXF:" + a.kind + ":" + a.name + (a.kind === "BLOCK" ? "@" + a.layer : "");
    const memoryLines: MemoryLine[] = [
      {
        id: "mem-cad-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
        location: sourceRef + " (" + a.metric + ")",
        operation: "+",
        formula: a.quantity,
      },
    ];

    if (a.saveAsRule && a.composition) {
      const idx = rules.findIndex((r) => r.matchKind === a.kind && norm(r.pattern) === norm(a.name));
      const rule: CadMappingRule = {
        id: idx >= 0 ? rules[idx].id : "cad-rule-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
        matchKind: a.kind,
        pattern: a.name,
        metric: a.metric,
        sourceKey: a.composition.sourceKey,
        compositionCode: a.composition.code,
        description: a.composition.description,
        unit: a.composition.unit || a.unit,
        unitPrice: a.composition.unitPrice,
        category: a.composition.category,
        updatedAt: new Date().toISOString(),
      };
      if (idx >= 0) rules[idx] = rule;
      else rules.push(rule);
      savedRulesCount++;
    }

    if (a.targetItemId) {
      let done = false;
      for (const st of stages) {
        const iIdx = st.items.findIndex((i) => i.id === a.targetItemId);
        if (iIdx >= 0) {
          st.items[iIdx] = { ...st.items[iIdx], quantity: a.quantity, memoryLines, cadSourceRef: sourceRef };
          updatedCount++;
          done = true;
          break;
        }
      }
      if (done) continue;
    }

    let updatedByRef = false;
    for (const st of stages) {
      const iIdx = st.items.findIndex((i) => i.cadSourceRef === sourceRef);
      if (iIdx >= 0) {
        st.items[iIdx] = { ...st.items[iIdx], quantity: a.quantity, memoryLines };
        updatedCount++;
        updatedByRef = true;
        break;
      }
    }
    if (updatedByRef) continue;

    const st = ensureStage();
    const hasPrice = a.composition?.unitPrice !== null && a.composition?.unitPrice !== undefined;
    const newItem: BudgetLineItem = {
      id: "item-cad-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7),
      kind: "COMPOSICAO",
      source_key: a.composition?.sourceKey ?? budget.defaultSourceKey,
      reference_key: budget.defaultReferenceKey,
      region: budget.defaultRegion,
      regime: budget.defaultRegime,
      code: a.composition?.code ?? ("CAD-" + a.name.toUpperCase().slice(0, 14)),
      description: a.composition?.description ?? ("CAD " + (a.kind === "BLOCK" ? "Bloco " : "Camada ") + a.name),
      unit: a.composition?.unit || a.unit,
      quantity: a.quantity,
      baseUnitPrice: a.composition?.unitPrice ?? null,
      priceStatus: hasPrice ? "AVAILABLE" : "MISSING",
      manualUnitPrice: null,
      useDifferentiatedBdi: false,
      category: a.composition?.category ?? "SERVICO",
      memoryLines,
      cadSourceRef: sourceRef,
    };
    st.items.push(newItem);
    createdCount++;
  }

  return {
    budget: { ...budget, stages, cadMappingRules: rules, updatedAt: new Date().toISOString() },
    createdCount,
    updatedCount,
    savedRulesCount,
  };
}

export function createDemoDxfFixture(): string {
  // DXF in centimeters ($INSUNITS = 5):
  // - Layer ALVENARIA: 2 LINEs of 500cm (5m) and 300cm (3m) => 8.0m
  // - Layer PISO: closed LWPOLYLINE rectangle 400x300cm => length 14.0m, area 12.0m²
  // - Layer CURVA: open LWPOLYLINE with bulge=1.0 from (0,0) to (200,0) => semicircle radius 1m => length PI (3.1416m)
  // - Layer HIDRAULICA: ARC radius 100cm, 0..90 deg => length PI/2 (1.5708m); CIRCLE radius 100cm => length 2*PI, area PI
  // - Layer ESQUADRIAS: 2 INSERT PORTA_80; Layer ELETRICA: 3 INSERT TOMADA_2P
  return [
    "0", "SECTION", "2", "HEADER",
    "9", "$INSUNITS", "70", "5",
    "0", "ENDSEC",
    "0", "SECTION", "2", "ENTITIES",
    // LINE 1: 500cm
    "0", "LINE", "8", "ALVENARIA", "10", "0", "20", "0", "11", "500", "21", "0",
    // LINE 2: 300cm
    "0", "LINE", "8", "ALVENARIA", "10", "500", "20", "0", "11", "500", "21", "300",
    // Closed LWPOLYLINE 400x300cm
    "0", "LWPOLYLINE", "8", "PISO", "90", "4", "70", "1",
    "10", "0", "20", "0",
    "10", "400", "20", "0",
    "10", "400", "20", "300",
    "10", "0", "20", "300",
    // Open LWPOLYLINE with bulge=1 (semicircle diameter 200cm = 2m)
    "0", "LWPOLYLINE", "8", "CURVA", "90", "2", "70", "0",
    "10", "0", "20", "0", "42", "1.0",
    "10", "200", "20", "0",
    // ARC radius 100cm, 0..90 deg
    "0", "ARC", "8", "HIDRAULICA", "10", "0", "20", "0", "40", "100", "50", "0", "51", "90",
    // CIRCLE radius 100cm
    "0", "CIRCLE", "8", "HIDRAULICA", "10", "300", "20", "300", "40", "100",
    // INSERT blocks
    "0", "INSERT", "8", "ESQUADRIAS", "2", "PORTA_80", "10", "50", "20", "0",
    "0", "INSERT", "8", "ESQUADRIAS", "2", "PORTA_80", "10", "250", "20", "0",
    "0", "INSERT", "8", "ELETRICA", "2", "TOMADA_2P", "10", "10", "20", "10",
    "0", "INSERT", "8", "ELETRICA", "2", "TOMADA_2P", "10", "110", "20", "10",
    "0", "INSERT", "8", "ELETRICA", "2", "TOMADA_2P", "10", "210", "20", "10",
    "0", "ENDSEC",
    "0", "EOF",
  ].join("\n");
}