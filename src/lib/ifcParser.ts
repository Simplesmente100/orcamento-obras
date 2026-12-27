import { d } from "./decimal";
import { parseDecimalValue } from "./excelImporter";
import type { MemoryLine } from "../types";

export const SUPPORTED_IFC_CLASSES = [
  "IFCWALL",
  "IFCWALLSTANDARDCASE",
  "IFCSLAB",
  "IFCBEAM",
  "IFCCOLUMN",
  "IFCDOOR",
  "IFCWINDOW",
  "IFCROOF",
  "IFCFOOTING",
  "IFCSTAIR",
  "IFCRAILING",
  "IFCCOVERING",
  "IFCCURTAINWALL",
  "IFCPLATE",
  "IFCMEMBER",
] as const;

export type SupportedIfcClass = (typeof SUPPORTED_IFC_CLASSES)[number];

export const IFC_CLASS_LABELS: Record<string, string> = {
  IFCWALL: "Paredes / Alvenaria",
  IFCWALLSTANDARDCASE: "Paredes / Alvenaria",
  IFCSLAB: "Lajes / Pisos",
  IFCBEAM: "Vigas",
  IFCCOLUMN: "Pilares / Colunas",
  IFCDOOR: "Portas",
  IFCWINDOW: "Janelas",
  IFCROOF: "Cobertura / Telhado",
  IFCFOOTING: "Fundações / Sapatas",
  IFCSTAIR: "Escadas",
  IFCRAILING: "Guarda-corpos",
  IFCCOVERING: "Revestimentos / Forros",
  IFCCURTAINWALL: "Fachada Cortina",
  IFCPLATE: "Placas / Chapas",
  IFCMEMBER: "Perfis / Barras",
};

export interface IfcElementItem {
  expressId: number;
  globalId: string;
  ifcClass: string;
  name: string;
  typeName: string;
  storeyName: string;
  areaM2: string | null;
  volumeM3: string | null;
  lengthM: string | null;
  weightKg: string | null;
  count: number;
}

export interface BimQuantityGroup {
  groupKey: string;
  ifcClass: string;
  classLabel: string;
  typeName: string;
  storeyName: string;
  elementCount: number;
  totalAreaM2: string;
  totalVolumeM3: string;
  totalLengthM: string;
  totalWeightKg: string;
  suggestedUnit: "m²" | "m³" | "m" | "un" | "kg";
  suggestedQuantity: string;
  elements: IfcElementItem[];
}

export interface IfcParseResult {
  fileName: string;
  schema: string;
  projectName: string;
  storeys: string[];
  totalElements: number;
  groups: BimQuantityGroup[];
  warnings: string[];
}

interface StepEntity {
  id: number;
  type: string;
  rawArgs: string;
}

/** Decodes STEP ISO 10303-21 \X2\....\X0\ and \X\.. escapes */
function decodeStepString(raw: string): string {
  let s = raw.trim();
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    s = s.slice(1, -1).replace(/''/g, "'");
  }
  // Decode \X2\00E9\X0\ -> UTF-16 hex
  s = s.replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\/g, (_, hex: string) => {
    let out = "";
    for (let i = 0; i < hex.length; i += 4) {
      out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    }
    return out;
  });
  return s;
}

/** Splits top-level comma-separated STEP arguments respecting quotes & parentheses */
function splitStepArgs(rawArgs: string): string[] {
  const args: string[] = [];
  let cur = "";
  let depth = 0;
  let inQuote = false;
  for (let i = 0; i < rawArgs.length; i++) {
    const ch = rawArgs[i];
    if (ch === "'") {
      inQuote = !inQuote;
      cur += ch;
    } else if (!inQuote && ch === "(") {
      depth++;
      cur += ch;
    } else if (!inQuote && ch === ")") {
      depth--;
      cur += ch;
    } else if (!inQuote && depth === 0 && ch === ",") {
      args.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim() !== "") args.push(cur.trim());
  return args;
}

function parseRef(token: string | undefined): number | null {
  if (!token) return null;
  const m = token.trim().match(/^#(\d+)$/);
  return m ? parseInt(m[1], 10) : null;
}

function parseRefList(token: string | undefined): number[] {
  if (!token) return [];
  const t = token.trim();
  if (!t.startsWith("(") || !t.endsWith(")")) return [];
  const matches = t.match(/#\d+/g) ?? [];
  return matches.map((m) => parseInt(m.slice(1), 10));
}

function suggestMetric(
  ifcClass: string,
  area: string,
  volume: string,
  length: string,
  weight: string,
  count: number
): { unit: "m²" | "m³" | "m" | "un" | "kg"; quantity: string } {
  const a = d(area);
  const v = d(volume);
  const l = d(length);
  const w = d(weight);

  if (ifcClass === "IFCDOOR" || ifcClass === "IFCWINDOW") {
    return { unit: "un", quantity: String(count) };
  }
  if (
    ifcClass === "IFCCOLUMN" ||
    ifcClass === "IFCBEAM" ||
    ifcClass === "IFCFOOTING"
  ) {
    if (v.gt(0)) return { unit: "m³", quantity: v.toFixed(3) };
    if (l.gt(0)) return { unit: "m", quantity: l.toFixed(2) };
  }
  if (
    ifcClass === "IFCWALL" ||
    ifcClass === "IFCWALLSTANDARDCASE" ||
    ifcClass === "IFCSLAB" ||
    ifcClass === "IFCROOF" ||
    ifcClass === "IFCCOVERING" ||
    ifcClass === "IFCCURTAINWALL"
  ) {
    if (a.gt(0)) return { unit: "m²", quantity: a.toFixed(2) };
    if (v.gt(0)) return { unit: "m³", quantity: v.toFixed(3) };
  }
  if (ifcClass === "IFCRAILING" || ifcClass === "IFCMEMBER") {
    if (l.gt(0)) return { unit: "m", quantity: l.toFixed(2) };
  }
  if (a.gt(0)) return { unit: "m²", quantity: a.toFixed(2) };
  if (v.gt(0)) return { unit: "m³", quantity: v.toFixed(3) };
  if (l.gt(0)) return { unit: "m", quantity: l.toFixed(2) };
  if (w.gt(0)) return { unit: "kg", quantity: w.toFixed(2) };
  return { unit: "un", quantity: String(count) };
}

export function parseIfcContent(content: string, fileName = "modelo.ifc"): IfcParseResult {
  const warnings: string[] = [];

  // Extract FILE_SCHEMA
  const schemaMatch = content.match(/FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i);
  const schema = schemaMatch ? schemaMatch[1] : "IFC2X3/IFC4";

  // Remove /* ... */ comments and parse DATA section
  const cleaned = content.replace(/\/\*[\s\S]*?\*\//g, "");
  const dataIdx = cleaned.indexOf("DATA;");
  const dataSection = dataIdx >= 0 ? cleaned.slice(dataIdx + 5) : cleaned;

  const entities = new Map<number, StepEntity>();
  const entityRegex = /#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(([\s\S]*?)\)\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = entityRegex.exec(dataSection)) !== null) {
    const id = parseInt(match[1], 10);
    entities.set(id, {
      id,
      type: match[2].toUpperCase(),
      rawArgs: match[3],
    });
  }

  if (entities.size === 0) {
    warnings.push("Nenhuma entidade STEP IFC válida foi encontrada no arquivo.");
    return {
      fileName,
      schema,
      projectName: fileName,
      storeys: [],
      totalElements: 0,
      groups: [],
      warnings,
    };
  }

  // 1. Project name
  let projectName = fileName;
  for (const ent of entities.values()) {
    if (ent.type === "IFCPROJECT") {
      const args = splitStepArgs(ent.rawArgs);
      if (args[2] && args[2] !== "$") {
        projectName = decodeStepString(args[2]);
      }
      break;
    }
  }

  // 2. Building storeys
  const storeyNameById = new Map<number, string>();
  for (const ent of entities.values()) {
    if (ent.type === "IFCBUILDINGSTOREY") {
      const args = splitStepArgs(ent.rawArgs);
      const name = args[2] && args[2] !== "$" ? decodeStepString(args[2]) : `Pavimento #${ent.id}`;
      storeyNameById.set(ent.id, name);
    }
  }

  // 3. Spatial containment: elementId -> storeyName
  const elementStorey = new Map<number, string>();
  for (const ent of entities.values()) {
    if (ent.type === "IFCRELCONTAINEDINSPATIALSTRUCTURE") {
      const args = splitStepArgs(ent.rawArgs);
      const relatedIds = parseRefList(args[4]);
      const structureId = parseRef(args[5]);
      if (structureId !== null && storeyNameById.has(structureId)) {
        const sName = storeyNameById.get(structureId)!;
        for (const elId of relatedIds) {
          elementStorey.set(elId, sName);
        }
      }
    }
  }

  // 4. Type definitions: elementId -> typeName
  const elementTypeName = new Map<number, string>();
  for (const ent of entities.values()) {
    if (ent.type === "IFCRELDEFINESBYTYPE") {
      const args = splitStepArgs(ent.rawArgs);
      const relatedIds = parseRefList(args[4]);
      const typeId = parseRef(args[5]);
      if (typeId !== null) {
        const typeEnt = entities.get(typeId);
        if (typeEnt) {
          const tArgs = splitStepArgs(typeEnt.rawArgs);
          const tName = tArgs[2] && tArgs[2] !== "$" ? decodeStepString(tArgs[2]) : "";
          if (tName) {
            for (const elId of relatedIds) {
              elementTypeName.set(elId, tName);
            }
          }
        }
      }
    }
  }

  // 5. Quantities via IFCRELDEFINESBYPROPERTIES -> IFCELEMENTQUANTITY -> IFCQUANTITY*
  const elementQuantities = new Map<
    number,
    { area?: string; volume?: string; length?: string; weight?: string }
  >();

  for (const ent of entities.values()) {
    if (ent.type === "IFCRELDEFINESBYPROPERTIES") {
      const args = splitStepArgs(ent.rawArgs);
      const relatedIds = parseRefList(args[4]);
      const propSetId = parseRef(args[5]);
      if (propSetId === null) continue;
      const propSet = entities.get(propSetId);
      if (!propSet || propSet.type !== "IFCELEMENTQUANTITY") continue;

      const psArgs = splitStepArgs(propSet.rawArgs);
      const qtyIds = parseRefList(psArgs[5]);

      let area: string | undefined;
      let volume: string | undefined;
      let length: string | undefined;
      let weight: string | undefined;

      for (const qId of qtyIds) {
        const qEnt = entities.get(qId);
        if (!qEnt) continue;
        const qArgs = splitStepArgs(qEnt.rawArgs);
        const qName = qArgs[0] ? decodeStepString(qArgs[0]).toLowerCase() : "";
        const qVal = parseDecimalValue(qArgs[3]);
        if (qVal === null) continue;

        if (qEnt.type === "IFCQUANTITYAREA") {
          // Prefer NetSideArea / NetArea over Gross
          if (!area || qName.includes("net")) area = qVal;
        } else if (qEnt.type === "IFCQUANTITYVOLUME") {
          if (!volume || qName.includes("net")) volume = qVal;
        } else if (qEnt.type === "IFCQUANTITYLENGTH") {
          if (!length || qName === "length") length = qVal;
        } else if (qEnt.type === "IFCQUANTITYWEIGHT") {
          if (!weight || qName.includes("net")) weight = qVal;
        }
      }

      for (const elId of relatedIds) {
        const prev = elementQuantities.get(elId) ?? {};
        elementQuantities.set(elId, {
          area: area ?? prev.area,
          volume: volume ?? prev.volume,
          length: length ?? prev.length,
          weight: weight ?? prev.weight,
        });
      }
    }
  }

  // 6. Collect supported constructive elements
  const supportedSet = new Set<string>(SUPPORTED_IFC_CLASSES);
  const elements: IfcElementItem[] = [];

  for (const ent of entities.values()) {
    if (!supportedSet.has(ent.type)) continue;
    const args = splitStepArgs(ent.rawArgs);
    const globalId = args[0] ? decodeStepString(args[0]) : `#${ent.id}`;
    const name = args[2] && args[2] !== "$" ? decodeStepString(args[2]) : `${ent.type} #${ent.id}`;
    const objectType = args[4] && args[4] !== "$" ? decodeStepString(args[4]) : "";
    const typeName = elementTypeName.get(ent.id) || objectType || name.split(":")[0].trim() || ent.type;
    const storeyName = elementStorey.get(ent.id) || "Sem Pavimento";
    const qtys = elementQuantities.get(ent.id) ?? {};

    elements.push({
      expressId: ent.id,
      globalId,
      ifcClass: ent.type,
      name,
      typeName,
      storeyName,
      areaM2: qtys.area ?? null,
      volumeM3: qtys.volume ?? null,
      lengthM: qtys.length ?? null,
      weightKg: qtys.weight ?? null,
      count: 1,
    });
  }

  // 7. Group elements by (ifcClass, typeName, storeyName)
  const groupMap = new Map<string, IfcElementItem[]>();
  for (const el of elements) {
    const key = `${el.ifcClass}||${el.typeName}||${el.storeyName}`;
    const list = groupMap.get(key) ?? [];
    list.push(el);
    groupMap.set(key, list);
  }

  const groups: BimQuantityGroup[] = [];
  for (const [groupKey, list] of groupMap.entries()) {
    const first = list[0];
    let totalArea = d(0);
    let totalVol = d(0);
    let totalLen = d(0);
    let totalWeight = d(0);

    for (const el of list) {
      if (el.areaM2) totalArea = totalArea.plus(d(el.areaM2));
      if (el.volumeM3) totalVol = totalVol.plus(d(el.volumeM3));
      if (el.lengthM) totalLen = totalLen.plus(d(el.lengthM));
      if (el.weightKg) totalWeight = totalWeight.plus(d(el.weightKg));
    }

    const suggested = suggestMetric(
      first.ifcClass,
      totalArea.toString(),
      totalVol.toString(),
      totalLen.toString(),
      totalWeight.toString(),
      list.length
    );

    groups.push({
      groupKey,
      ifcClass: first.ifcClass,
      classLabel: IFC_CLASS_LABELS[first.ifcClass] ?? first.ifcClass,
      typeName: first.typeName,
      storeyName: first.storeyName,
      elementCount: list.length,
      totalAreaM2: totalArea.toFixed(2),
      totalVolumeM3: totalVol.toFixed(3),
      totalLengthM: totalLen.toFixed(2),
      totalWeightKg: totalWeight.toFixed(2),
      suggestedUnit: suggested.unit,
      suggestedQuantity: suggested.quantity,
      elements: list,
    });
  }

  groups.sort((a, b) =>
    a.storeyName.localeCompare(b.storeyName) ||
    a.classLabel.localeCompare(b.classLabel) ||
    a.typeName.localeCompare(b.typeName)
  );

  const storeys = Array.from(new Set(groups.map((g) => g.storeyName)));
  if (elements.length === 0) {
    warnings.push("Nenhum elemento construtivo (paredes, lajes, pilares, vigas, esquadrias) foi encontrado no IFC.");
  }

  return {
    fileName,
    schema,
    projectName,
    storeys,
    totalElements: elements.length,
    groups,
    warnings,
  };
}

/** Parses Revit / Navisworks / QTO tabular spreadsheet (.xlsx / .csv) into BimQuantityGroup[] */
export async function parseQtoSpreadsheet(
  data: ArrayBuffer | Uint8Array,
  fileName: string
): Promise<IfcParseResult> {
  const XLSX = await import("xlsx");
  const wb = XLSX.read(data, { type: "array", raw: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<(string | number | null)[]>(sheet, {
    header: 1,
    defval: null,
  });

  if (rows.length < 2) {
    return {
      fileName,
      schema: "QTO_TABLE",
      projectName: fileName,
      storeys: [],
      totalElements: 0,
      groups: [],
      warnings: ["Planilha QTO vazia ou sem linhas de dados."],
    };
  }

  const header = (rows[0] ?? []).map((h) =>
    String(h ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim()
  );

  const findCol = (preds: string[]): number =>
    header.findIndex((h) => preds.some((p) => h.includes(p)));

  const colCat = findCol(["categoria", "category", "classe", "ifc"]);
  const colType = findCol(["tipo", "type", "familia", "family", "descricao", "nome"]);
  const colStorey = findCol(["pavimento", "nivel", "level", "storey", "andar"]);
  const colArea = findCol(["area"]);
  const colVol = findCol(["volume"]);
  const colLen = findCol(["comprimento", "length", "extensao"]);
  const colCount = findCol(["qtd", "quant", "count", "contagem"]);

  const groups: BimQuantityGroup[] = [];
  let totalElements = 0;

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.every((c) => c === null || String(c).trim() === "")) continue;
    const cat = colCat >= 0 ? String(row[colCat] ?? "ELEMENTO").trim() : "QTO";
    const typeName = colType >= 0 ? String(row[colType] ?? "").trim() : `Grupo ${r}`;
    if (!typeName) continue;
    const storey = colStorey >= 0 && row[colStorey] ? String(row[colStorey]).trim() : "Geral";
    const area = colArea >= 0 ? parseDecimalValue(row[colArea]) ?? "0" : "0";
    const vol = colVol >= 0 ? parseDecimalValue(row[colVol]) ?? "0" : "0";
    const len = colLen >= 0 ? parseDecimalValue(row[colLen]) ?? "0" : "0";
    const cntRaw = colCount >= 0 ? parseDecimalValue(row[colCount]) : null;
    const count = cntRaw ? Math.max(1, Math.round(d(cntRaw).toNumber())) : 1;
    totalElements += count;

    const suggested = suggestMetric(cat.toUpperCase(), area, vol, len, "0", count);
    groups.push({
      groupKey: `QTO||${cat}||${typeName}||${storey}||${r}`,
      ifcClass: cat.toUpperCase(),
      classLabel: cat,
      typeName,
      storeyName: storey,
      elementCount: count,
      totalAreaM2: d(area).toFixed(2),
      totalVolumeM3: d(vol).toFixed(3),
      totalLengthM: d(len).toFixed(2),
      totalWeightKg: "0.00",
      suggestedUnit: suggested.unit,
      suggestedQuantity: suggested.quantity,
      elements: [],
    });
  }

  return {
    fileName,
    schema: "QTO_TABLE",
    projectName: fileName.replace(/\.[^.]+$/, ""),
    storeys: Array.from(new Set(groups.map((g) => g.storeyName))),
    totalElements,
    groups,
    warnings: groups.length === 0 ? ["Nenhum quantitativo BIM identificado nas colunas da planilha."] : [],
  };
}

/** Builds MemoryLine entries from a BIM quantity group for attaching to a BudgetLineItem */
export function buildMemoryLinesFromBimGroup(
  group: BimQuantityGroup,
  metric: "area" | "volume" | "length" | "count"
): MemoryLine[] {
  const unitLabel =
    metric === "area"
      ? "m²"
      : metric === "volume"
      ? "m³"
      : metric === "length"
      ? "m"
      : "un";

  const value =
    metric === "area"
      ? group.totalAreaM2
      : metric === "volume"
      ? group.totalVolumeM3
      : metric === "length"
      ? group.totalLengthM
      : String(group.elementCount);

  return [
    {
      id: `mem-bim-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      location: `[BIM] ${group.storeyName} — ${group.typeName}`,
      operation: "+",
      formula: value,
      notes: `Importado do modelo BIM (${group.ifcClass}, ${group.elementCount} elem., ${unitLabel})`,
    },
  ];
}

/** Embedded valid IFC4 residential building model for immediate testing on GitHub Pages */
export function getDemoIfcContent(): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Modelo Demonstrativo OrçaObras Pro — Residência 2 Pavimentos'),'2;1');
FILE_NAME('residencia_demo_bim.ifc','2026-02-15T10:00:00',('Eng. Lucas Moreira'),('OrçaObras Pro'),'IFC4 Exporter','Revit 2026','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0x1A2B3C4D5E6F7081',$,'Residência Unifamiliar 185m2 — Demo BIM',$,$,$,$,$,$);
#10=IFCBUILDINGSTOREY('1ST01',$,'01 - Térreo',$,$,$,$,$,.ELEMENT.,0.0);
#11=IFCBUILDINGSTOREY('1ST02',$,'02 - Pavimento Superior',$,$,$,$,$,.ELEMENT.,3.0);
#12=IFCBUILDINGSTOREY('1ST03',$,'00 - Infraestrutura',$,$,$,$,$,.ELEMENT.,-1.2);

/* Fundações - Sapatas */
#20=IFCFOOTING('F01',$,'Sapata Isolada S1','Sapata 120x120x45cm','Sapata Concreto Armado 120x120',$,$,'S1',.PAD_FOOTING.);
#21=IFCFOOTING('F02',$,'Sapata Isolada S2','Sapata 120x120x45cm','Sapata Concreto Armado 120x120',$,$,'S2',.PAD_FOOTING.);
#22=IFCFOOTING('F03',$,'Sapata Isolada S3','Sapata 120x120x45cm','Sapata Concreto Armado 120x120',$,$,'S3',.PAD_FOOTING.);
#23=IFCFOOTING('F04',$,'Sapata Isolada S4','Sapata 120x120x45cm','Sapata Concreto Armado 120x120',$,$,'S4',.PAD_FOOTING.);
#24=IFCQUANTITYVOLUME('NetVolume',$,$,0.648,$);
#25=IFCELEMENTQUANTITY('QF1',$,'Qto_FootingBaseQuantities',$,$,(#24));
#26=IFCRELDEFINESBYPROPERTIES('RQF1',$,$,$,(#20,#21,#22,#23),#25);
#27=IFCRELCONTAINEDINSPATIALSTRUCTURE('RS0',$,$,$,(#20,#21,#22,#23),#12);

/* Térreo - Paredes de Alvenaria 14cm */
#30=IFCWALLSTANDARDCASE('W01',$,'Parede Externa Norte',$,'Alvenaria Bloco Cerâmico 14cm',$,$,'W1',.STANDARD.);
#31=IFCWALLSTANDARDCASE('W02',$,'Parede Externa Sul',$,'Alvenaria Bloco Cerâmico 14cm',$,$,'W2',.STANDARD.);
#32=IFCWALLSTANDARDCASE('W03',$,'Parede Externa Leste',$,'Alvenaria Bloco Cerâmico 14cm',$,$,'W3',.STANDARD.);
#33=IFCWALLSTANDARDCASE('W04',$,'Parede Interna Divisória',$,'Alvenaria Bloco Cerâmico 14cm',$,$,'W4',.STANDARD.);
#34=IFCQUANTITYAREA('NetSideArea',$,$,38.40,$);
#35=IFCQUANTITYVOLUME('NetVolume',$,$,5.376,$);
#36=IFCQUANTITYLENGTH('Length',$,$,12.80,$);
#37=IFCELEMENTQUANTITY('QW1',$,'Qto_WallBaseQuantities',$,$,(#34,#35,#36));
#38=IFCRELDEFINESBYPROPERTIES('RQW1',$,$,$,(#30,#31,#32,#33),#37);

/* Térreo - Laje */
#40=IFCSLAB('SL01',$,'Laje Piso Térreo',$,'Laje Maciça Concreto fck 25MPa e=12cm',$,$,'SL1',.FLOOR.);
#41=IFCQUANTITYAREA('NetArea',$,$,95.50,$);
#42=IFCQUANTITYVOLUME('NetVolume',$,$,11.460,$);
#43=IFCELEMENTQUANTITY('QSL1',$,'Qto_SlabBaseQuantities',$,$,(#41,#42));
#44=IFCRELDEFINESBYPROPERTIES('RQSL1',$,$,$,(#40),#43);

/* Térreo - Pilares e Vigas */
#50=IFCCOLUMN('C01',$,'Pilar P1',$,'Pilar Concreto 20x30cm',$,$,'P1',.COLUMN.);
#51=IFCCOLUMN('C02',$,'Pilar P2',$,'Pilar Concreto 20x30cm',$,$,'P2',.COLUMN.);
#52=IFCCOLUMN('C03',$,'Pilar P3',$,'Pilar Concreto 20x30cm',$,$,'P3',.COLUMN.);
#53=IFCCOLUMN('C04',$,'Pilar P4',$,'Pilar Concreto 20x30cm',$,$,'P4',.COLUMN.);
#54=IFCQUANTITYVOLUME('NetVolume',$,$,0.180,$);
#55=IFCQUANTITYLENGTH('Length',$,$,3.00,$);
#56=IFCELEMENTQUANTITY('QC1',$,'Qto_ColumnBaseQuantities',$,$,(#54,#55));
#57=IFCRELDEFINESBYPROPERTIES('RQC1',$,$,$,(#50,#51,#52,#53),#56);

#60=IFCBEAM('B01',$,'Viga V1',$,'Viga Concreto 15x40cm',$,$,'V1',.BEAM.);
#61=IFCBEAM('B02',$,'Viga V2',$,'Viga Concreto 15x40cm',$,$,'V2',.BEAM.);
#62=IFCQUANTITYVOLUME('NetVolume',$,$,0.480,$);
#63=IFCQUANTITYLENGTH('Length',$,$,8.00,$);
#64=IFCELEMENTQUANTITY('QB1',$,'Qto_BeamBaseQuantities',$,$,(#62,#63));
#65=IFCRELDEFINESBYPROPERTIES('RQB1',$,$,$,(#60,#61),#64);

/* Térreo - Portas e Janelas */
#70=IFCDOOR('D01',$,'Porta Entrada',$,'Porta Madeira Semi-Oca 80x210cm',$,$,'D1',2.10,0.80);
#71=IFCDOOR('D02',$,'Porta Sala',$,'Porta Madeira Semi-Oca 80x210cm',$,$,'D2',2.10,0.80);
#72=IFCDOOR('D03',$,'Porta Banho',$,'Porta Madeira Semi-Oca 80x210cm',$,$,'D3',2.10,0.80);
#73=IFCWINDOW('WIN01',$,'Janela Sala',$,'Janela Alumínio Correr 150x120cm',$,$,'J1',1.20,1.50);
#74=IFCWINDOW('WIN02',$,'Janela Cozinha',$,'Janela Alumínio Correr 150x120cm',$,$,'J2',1.20,1.50);
#75=IFCQUANTITYAREA('Area',$,$,1.80,$);
#76=IFCELEMENTQUANTITY('QWIN1',$,'Qto_WindowBaseQuantities',$,$,(#75));
#77=IFCRELDEFINESBYPROPERTIES('RQWIN1',$,$,$,(#73,#74),#76);

#79=IFCRELCONTAINEDINSPATIALSTRUCTURE('RS1',$,$,$,(#30,#31,#32,#33,#40,#50,#51,#52,#53,#60,#61,#70,#71,#72,#73,#74),#10);

/* Pavimento Superior - Paredes, Laje e Cobertura */
#80=IFCWALLSTANDARDCASE('W10',$,'Parede Superior 01',$,'Alvenaria Bloco Cerâmico 14cm',$,$,'W10',.STANDARD.);
#81=IFCWALLSTANDARDCASE('W11',$,'Parede Superior 02',$,'Alvenaria Bloco Cerâmico 14cm',$,$,'W11',.STANDARD.);
#82=IFCQUANTITYAREA('NetSideArea',$,$,42.00,$);
#83=IFCQUANTITYVOLUME('NetVolume',$,$,5.880,$);
#84=IFCELEMENTQUANTITY('QW2',$,'Qto_WallBaseQuantities',$,$,(#82,#83));
#85=IFCRELDEFINESBYPROPERTIES('RQW2',$,$,$,(#80,#81),#84);

#90=IFCSLAB('SL02',$,'Laje Pavimento Superior',$,'Laje Maciça Concreto fck 25MPa e=12cm',$,$,'SL2',.FLOOR.);
#91=IFCQUANTITYAREA('NetArea',$,$,89.50,$);
#92=IFCQUANTITYVOLUME('NetVolume',$,$,10.740,$);
#93=IFCELEMENTQUANTITY('QSL2',$,'Qto_SlabBaseQuantities',$,$,(#91,#92));
#94=IFCRELDEFINESBYPROPERTIES('RQSL2',$,$,$,(#90),#93);

#95=IFCROOF('RF01',$,'Telhado Principal',$,'Cobertura Telha Cerâmica c/ Estrutura Madeira',$,$,'RF1',.GABLE_ROOF.);
#96=IFCQUANTITYAREA('NetArea',$,$,112.40,$);
#97=IFCELEMENTQUANTITY('QRF1',$,'Qto_RoofBaseQuantities',$,$,(#96));
#98=IFCRELDEFINESBYPROPERTIES('RQRF1',$,$,$,(#95),#97);

#99=IFCRELCONTAINEDINSPATIALSTRUCTURE('RS2',$,$,$,(#80,#81,#90,#95),#11);
ENDSEC;
END-ISO-10303-21;`;
}


// =========================================================================
// 3D Lightweight BIM Geometry & Projection Helpers (Sprint 6A)
// =========================================================================

export interface Bim3dBounds {
  x: number;
  y: number;
  z: number; // vertical elevation (meters)
  dx: number;
  dy: number;
  dz: number;
}

export interface Bim3dElement {
  id: string;
  groupKey: string;
  ifcClass: string;
  classLabel: string;
  name: string;
  typeName: string;
  storeyName: string;
  storeyElevation: number;
  bounds: Bim3dBounds;
  color: string;
  areaM2: string;
  volumeM3: string;
  lengthM: string;
}

export interface Bim3dScene {
  elements: Bim3dElement[];
  storeys: string[];
  classes: Array<{ ifcClass: string; label: string; color: string; count: number }>;
  center: { x: number; y: number; z: number };
  radius: number;
}

export const IFC_CLASS_COLORS: Record<string, string> = {
  IFCWALL: "#e2e8f0",
  IFCWALLSTANDARDCASE: "#cbd5e1",
  IFCSLAB: "#94a3b8",
  IFCCOLUMN: "#3b82f6",
  IFCBEAM: "#6366f1",
  IFCFOOTING: "#78716c",
  IFCPILE: "#57534e",
  IFCDOOR: "#d97706",
  IFCWINDOW: "#38bdf8",
  IFCROOF: "#dc2626",
  IFCSTAIR: "#8b5cf6",
  IFCSTAIRFLIGHT: "#8b5cf6",
  IFCRAILING: "#14b8a6",
  IFCCOVERING: "#f59e0b",
  IFCCURTAINWALL: "#0ea5e9",
  IFCFLOWSEGMENT: "#10b981",
};

export function getStoreyElevation(storeyName: string, index: number): number {
  const lower = storeyName.toLowerCase();
  if (lower.includes("infra") || lower.includes("funda") || lower.includes("subsolo")) return -1.2;
  if (lower.includes("térreo") || lower.includes("terreo") || lower.startsWith("01")) return 0.0;
  if (lower.includes("superior") || lower.includes("2º") || lower.startsWith("02")) return 3.0;
  if (lower.includes("cobertura") || lower.includes("telhado") || lower.startsWith("03")) return 6.0;
  return index * 3.0;
}

/**
 * Generates a deterministic, architecturally coherent 3D scene from any parsed IFC/QTO result
 * so both full STEP models and simplified QTO models render cleanly in the interactive 3D canvas.
 */
export function buildIfc3dScene(parsed: IfcParseResult): Bim3dScene {
  const elements: Bim3dElement[] = [];
  const storeyList = parsed.storeys.length > 0 ? parsed.storeys : ["01 - Térreo"];
  const storeyElevMap = new Map<string, number>();
  storeyList.forEach((st, idx) => {
    storeyElevMap.set(st, getStoreyElevation(st, idx));
  });

  // Footprint dimensions (meters) derived from slab area if present
  const slabGroup = parsed.groups.find((g) => g.ifcClass === "IFCSLAB");
  const slabArea = slabGroup ? Math.max(40, Math.min(350, Number(slabGroup.totalAreaM2) || 96)) : 96;
  const footW = Math.sqrt(slabArea * 1.35); // ~11.4m
  const footD = slabArea / footW; // ~8.4m
  const halfW = footW / 2;
  const halfD = footD / 2;

  const classCounts = new Map<string, { label: string; color: string; count: number }>();

  for (const group of parsed.groups) {
    const zBase = storeyElevMap.get(group.storeyName) ?? 0;
    const color = IFC_CLASS_COLORS[group.ifcClass] ?? "#64748b";
    const items = group.elements.length > 0 ? group.elements : [
      {
        stepId: 0,
        globalId: group.groupKey,
        ifcClass: group.ifcClass,
        name: group.typeName,
        objectType: group.typeName,
        storeyName: group.storeyName,
        areaM2: group.totalAreaM2,
        volumeM3: group.totalVolumeM3,
        lengthM: group.totalLengthM,
      },
    ];

    const n = items.length;
    const clsEntry = classCounts.get(group.ifcClass) ?? {
      label: group.classLabel,
      color,
      count: 0,
    };
    clsEntry.count += n;
    classCounts.set(group.ifcClass, clsEntry);

    items.forEach((el, idx) => {
      let bounds: Bim3dBounds;
      const cls = group.ifcClass;

      if (cls === "IFCFOOTING" || cls === "IFCPILE") {
        // Arrange footings at structural perimeter corners/grid
        const cols = Math.max(2, Math.ceil(Math.sqrt(n)));
        const rows = Math.max(2, Math.ceil(n / cols));
        const cx = idx % cols;
        const cy = Math.floor(idx / cols);
        const px = -halfW + 0.8 + (cols > 1 ? (cx / (cols - 1)) * (footW - 1.6) : 0);
        const py = -halfD + 0.8 + (rows > 1 ? (cy / (rows - 1)) * (footD - 1.6) : 0);
        bounds = { x: px - 0.6, y: py - 0.6, z: zBase, dx: 1.2, dy: 1.2, dz: 0.55 };
      } else if (cls === "IFCSLAB") {
        const inset = zBase > 1 ? 0.15 : 0;
        bounds = {
          x: -halfW + inset,
          y: -halfD + inset,
          z: zBase - 0.16,
          dx: footW - inset * 2,
          dy: footD - inset * 2,
          dz: 0.18,
        };
      } else if (cls === "IFCWALL" || cls === "IFCWALLSTANDARDCASE" || cls === "IFCCURTAINWALL") {
        const wallH = 2.82;
        const thick = 0.18;
        const slot = idx % 4;
        if (slot === 0) {
          // North perimeter wall
          bounds = { x: -halfW, y: -halfD, z: zBase, dx: footW, dy: thick, dz: wallH };
        } else if (slot === 1) {
          // South perimeter wall
          bounds = { x: -halfW, y: halfD - thick, z: zBase, dx: footW, dy: thick, dz: wallH };
        } else if (slot === 2) {
          // East perimeter wall
          bounds = { x: halfW - thick, y: -halfD + thick, z: zBase, dx: thick, dy: footD - thick * 2, dz: wallH };
        } else {
          // Interior partition wall
          const offset = ((Math.floor(idx / 4) % 3) - 0.3) * (footW * 0.22);
          bounds = { x: offset, y: -halfD + thick, z: zBase, dx: thick, dy: footD - thick * 2, dz: wallH };
        }
      } else if (cls === "IFCCOLUMN") {
        const cols = Math.max(2, Math.ceil(Math.sqrt(n)));
        const rows = Math.max(2, Math.ceil(n / cols));
        const cx = idx % cols;
        const cy = Math.floor(idx / cols);
        const px = -halfW + 0.25 + (cols > 1 ? (cx / (cols - 1)) * (footW - 0.5) : 0);
        const py = -halfD + 0.25 + (rows > 1 ? (cy / (rows - 1)) * (footD - 0.5) : 0);
        bounds = { x: px - 0.16, y: py - 0.16, z: zBase, dx: 0.32, dy: 0.32, dz: 2.95 };
      } else if (cls === "IFCBEAM") {
        const spanY = -halfD + 0.25 + ((idx + 1) / (n + 1)) * (footD - 0.5);
        bounds = { x: -halfW + 0.1, y: spanY - 0.1, z: zBase + 2.55, dx: footW - 0.2, dy: 0.2, dz: 0.42 };
      } else if (cls === "IFCDOOR") {
        const spacing = (footW - 2.4) / Math.max(1, n);
        const px = -halfW + 1.2 + idx * spacing;
        bounds = { x: px, y: halfD - 0.24, z: zBase, dx: 0.9, dy: 0.28, dz: 2.15 };
      } else if (cls === "IFCWINDOW") {
        const spacing = (footW - 3.0) / Math.max(1, n);
        const px = -halfW + 1.5 + idx * spacing;
        bounds = { x: px, y: -halfD - 0.04, z: zBase + 1.05, dx: 1.55, dy: 0.28, dz: 1.25 };
      } else if (cls === "IFCROOF") {
        bounds = {
          x: -halfW - 0.45,
          y: -halfD - 0.45,
          z: zBase + 2.85,
          dx: footW + 0.9,
          dy: footD + 0.9,
          dz: 0.55,
        };
      } else {
        const px = -halfW + 1 + (idx % 4) * 2.2;
        const py = -halfD + 1 + Math.floor(idx / 4) * 2.2;
        bounds = { x: px, y: py, z: zBase, dx: 1.4, dy: 1.4, dz: 1.2 };
      }

      elements.push({
        id: `${group.groupKey}::${idx}`,
        groupKey: group.groupKey,
        ifcClass: group.ifcClass,
        classLabel: group.classLabel,
        name: el.name || group.typeName,
        typeName: group.typeName,
        storeyName: group.storeyName,
        storeyElevation: zBase,
        bounds,
        color,
        areaM2: Number(el.areaM2 || 0) > 0 ? Number(el.areaM2).toFixed(2) : group.totalAreaM2,
        volumeM3: Number(el.volumeM3 || 0) > 0 ? Number(el.volumeM3).toFixed(3) : group.totalVolumeM3,
        lengthM: Number(el.lengthM || 0) > 0 ? Number(el.lengthM).toFixed(2) : group.totalLengthM,
      });
    });
  }

  // Compute scene center & bounding radius
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const el of elements) {
    minX = Math.min(minX, el.bounds.x);
    maxX = Math.max(maxX, el.bounds.x + el.bounds.dx);
    minY = Math.min(minY, el.bounds.y);
    maxY = Math.max(maxY, el.bounds.y + el.bounds.dy);
    minZ = Math.min(minZ, el.bounds.z);
    maxZ = Math.max(maxZ, el.bounds.z + el.bounds.dz);
  }
  if (!Number.isFinite(minX)) {
    minX = -5; maxX = 5; minY = -4; maxY = 4; minZ = 0; maxZ = 6;
  }

  const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
  const radius = Math.max(
    4,
    Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2
  );

  return {
    elements,
    storeys: storeyList,
    classes: Array.from(classCounts.entries()).map(([ifcClass, info]) => ({
      ifcClass,
      ...info,
    })),
    center,
    radius,
  };
}

export interface ProjectedPoint {
  sx: number;
  sy: number;
  depth: number;
}

/**
 * Pure 3D orthographic/isometric orbit projection helper (yaw & pitch in radians).
 */
export function project3dPoint(
  point: { x: number; y: number; z: number },
  center: { x: number; y: number; z: number },
  yaw: number,
  pitch: number,
  scale: number,
  viewportW: number,
  viewportH: number
): ProjectedPoint {
  const px = point.x - center.x;
  const py = point.y - center.y;
  const pz = point.z - center.z;

  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const rx = px * cosY - py * sinY;
  const ry = px * sinY + py * cosY;

  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const ry2 = ry * cosP - pz * sinP;
  const rz2 = ry * sinP + pz * cosP;

  return {
    sx: viewportW / 2 + rx * scale,
    sy: viewportH / 2 - rz2 * scale,
    depth: ry2,
  };
}
