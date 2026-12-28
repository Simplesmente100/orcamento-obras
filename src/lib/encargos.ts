import type { EncargosConfig, EncargosItem, RegimeType } from "../types";
import { d, Decimal } from "./decimal";

export function createEncargosPreset(regime: RegimeType): EncargosConfig {
  const isDesonerada = regime === "DESONERADA";

  const items: EncargosItem[] = [
    // GRUPO A - Encargos Sociais Básicos
    { id: "a1", group: "A", code: "A1", description: "INSS (Previdência Social)", horista: isDesonerada ? "0.00" : "20.00", mensalista: isDesonerada ? "0.00" : "20.00" },
    { id: "a2", group: "A", code: "A2", description: "SESI", horista: "1.50", mensalista: "1.50" },
    { id: "a3", group: "A", code: "A3", description: "SENAI", horista: "1.00", mensalista: "1.00" },
    { id: "a4", group: "A", code: "A4", description: "INCRA", horista: "0.20", mensalista: "0.20" },
    { id: "a5", group: "A", code: "A5", description: "SEBRAE", horista: "0.60", mensalista: "0.60" },
    { id: "a6", group: "A", code: "A6", description: "Salário Educação", horista: "2.50", mensalista: "2.50" },
    { id: "a7", group: "A", code: "A7", description: "Seguro Contra Acidentes de Trabalho (RAT/SAT)", horista: "3.00", mensalista: "3.00" },
    { id: "a8", group: "A", code: "A8", description: "FGTS", horista: "8.00", mensalista: "8.00" },
    { id: "a9", group: "A", code: "A9", description: "SECONCI", horista: "0.00", mensalista: "0.00" },

    // GRUPO B - Encargos que recebem incidência de A
    { id: "b1", group: "B", code: "B1", description: "Repouso Semanal Remunerado (RSR)", horista: "17.90", mensalista: "0.00" },
    { id: "b2", group: "B", code: "B2", description: "Feriados", horista: "3.97", mensalista: "0.00" },
    { id: "b3", group: "B", code: "B3", description: "Auxílio-Enfermidade", horista: "0.86", mensalista: "0.67" },
    { id: "b4", group: "B", code: "B4", description: "13º Salário", horista: "10.97", mensalista: "8.33" },
    { id: "b5", group: "B", code: "B5", description: "Licença Paternidade", horista: "0.07", mensalista: "0.05" },
    { id: "b6", group: "B", code: "B6", description: "Faltas Justificadas", horista: "0.73", mensalista: "0.56" },
    { id: "b7", group: "B", code: "B7", description: "Dias de Chuvas", horista: "1.52", mensalista: "0.00" },
    { id: "b8", group: "B", code: "B8", description: "Auxílio Acidente de Trabalho", horista: "0.11", mensalista: "0.08" },
    { id: "b9", group: "B", code: "B9", description: "Férias Gozadas", horista: "9.85", mensalista: "7.59" },
    { id: "b10", group: "B", code: "B10", description: "Salário Maternidade", horista: "0.03", mensalista: "0.02" },

    // GRUPO C - Encargos que não recebem incidência de A
    { id: "c1", group: "C", code: "C1", description: "Aviso Prévio Indenizado", horista: "5.22", mensalista: "4.02" },
    { id: "c2", group: "C", code: "C2", description: "Aviso Prévio Trabalhado", horista: "0.12", mensalista: "0.09" },
    { id: "c3", group: "C", code: "C3", description: "Férias Indenizadas", horista: "4.24", mensalista: "3.27" },
    { id: "c4", group: "C", code: "C4", description: "Depósito Rescisão Sem Justa Causa (Multa FGTS)", horista: "3.64", mensalista: "2.81" },
    { id: "c5", group: "C", code: "C5", description: "Indenização Adicional", horista: "0.44", mensalista: "0.34" },

    // GRUPO D - Taxas de Reincidência
    { id: "d1", group: "D", code: "D1", description: "Reincidência de Grupo A sobre Grupo B", horista: isDesonerada ? "7.73" : "16.93", mensalista: isDesonerada ? "2.91" : "6.37" },
    { id: "d2", group: "D", code: "D2", description: "Reincidência de Grupo A sobre Aviso Prévio Trabalhado e Reincidência do FGTS sobre Aviso Prévio Indenizado", horista: isDesonerada ? "0.44" : "0.46", mensalista: isDesonerada ? "0.34" : "0.35" },
  ];

  return { regime, items };
}

export interface EncargosTotals {
  groupA: { horista: Decimal; mensalista: Decimal };
  groupB: { horista: Decimal; mensalista: Decimal };
  groupC: { horista: Decimal; mensalista: Decimal };
  groupD: { horista: Decimal; mensalista: Decimal };
  total: { horista: Decimal; mensalista: Decimal };
}

export function calculateEncargosTotals(config: EncargosConfig): EncargosTotals {
  const sumGroup = (g: "A" | "B" | "C" | "D") => {
    let horista = new Decimal(0);
    let mensalista = new Decimal(0);
    for (const item of config.items) {
      if (item.group === g) {
        horista = horista.plus(d(item.horista));
        mensalista = mensalista.plus(d(item.mensalista));
      }
    }
    return {
      horista: horista.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      mensalista: mensalista.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    };
  };

  const groupA = sumGroup("A");
  const groupB = sumGroup("B");
  const groupC = sumGroup("C");
  const groupD = sumGroup("D");

  return {
    groupA,
    groupB,
    groupC,
    groupD,
    total: {
      horista: groupA.horista.plus(groupB.horista).plus(groupC.horista).plus(groupD.horista),
      mensalista: groupA.mensalista.plus(groupB.mensalista).plus(groupC.mensalista).plus(groupD.mensalista),
    },
  };
}

export type EncargosRegime = "DESONERADO" | "NAO_DESONERADO";
export type EncargosWorkerType = "HORISTA" | "MENSALISTA";

export interface EncargosComponent {
  code: string;
  group: "A" | "B" | "C" | "D";
  description: string;
  percent: string;
}

export interface EncargosTable {
  id: string;
  name: string;
  uf: string;
  reference: string;
  regime: EncargosRegime;
  workerType: EncargosWorkerType;
  category: string;
  components: EncargosComponent[];
  totalPercent: string;
  effectiveDate: string;
  source: string;
  isPreset?: boolean;
}

export function computeEncargosTableTotal(components: EncargosComponent[]): Decimal {
  let total = new Decimal(0);
  for (const c of components) {
    total = total.plus(d(c.percent));
  }
  return total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function createEncargosTableFromConfig(input: {
  id: string;
  name: string;
  uf: string;
  reference: string;
  regime: EncargosRegime;
  workerType: EncargosWorkerType;
  category?: string;
  effectiveDate: string;
  source: string;
  isPreset?: boolean;
  config?: EncargosConfig;
}): EncargosTable {
  const cfg =
    input.config ??
    createEncargosPreset(input.regime === "DESONERADO" ? "DESONERADA" : "SEM_DESONERACAO");
  const components: EncargosComponent[] = cfg.items.map((it) => ({
    code: it.code,
    group: it.group,
    description: it.description,
    percent: input.workerType === "HORISTA" ? it.horista : it.mensalista,
  }));
  return {
    id: input.id,
    name: input.name,
    uf: input.uf.toUpperCase(),
    reference: input.reference,
    regime: input.regime,
    workerType: input.workerType,
    category: input.category ?? "OBRAS_CIVIS",
    components,
    totalPercent: computeEncargosTableTotal(components).toFixed(2),
    effectiveDate: input.effectiveDate,
    source: input.source,
    isPreset: input.isPreset ?? false,
  };
}

export const DEFAULT_ENCARGOS_TABLES: EncargosTable[] = [
  createEncargosTableFromConfig({
    id: "preset-sinapi-ce-nd-horista",
    name: "SINAPI CE — Não Desonerado (Horista)",
    uf: "CE",
    reference: "2026-11",
    regime: "NAO_DESONERADO",
    workerType: "HORISTA",
    effectiveDate: "2026-11-01",
    source: "SINAPI / CAIXA — Referência CE (Preset editável)",
    isPreset: true,
  }),
  createEncargosTableFromConfig({
    id: "preset-sinapi-ce-d-horista",
    name: "SINAPI CE — Desonerado (Horista)",
    uf: "CE",
    reference: "2026-11",
    regime: "DESONERADO",
    workerType: "HORISTA",
    effectiveDate: "2026-11-01",
    source: "SINAPI / CAIXA — Referência CE (Preset editável)",
    isPreset: true,
  }),
  createEncargosTableFromConfig({
    id: "preset-sinapi-ce-nd-mensalista",
    name: "SINAPI CE — Não Desonerado (Mensalista)",
    uf: "CE",
    reference: "2026-11",
    regime: "NAO_DESONERADO",
    workerType: "MENSALISTA",
    effectiveDate: "2026-11-01",
    source: "SINAPI / CAIXA — Referência CE (Preset editável)",
    isPreset: true,
  }),
  createEncargosTableFromConfig({
    id: "preset-sinapi-ce-d-mensalista",
    name: "SINAPI CE — Desonerado (Mensalista)",
    uf: "CE",
    reference: "2026-11",
    regime: "DESONERADO",
    workerType: "MENSALISTA",
    effectiveDate: "2026-11-01",
    source: "SINAPI / CAIXA — Referência CE (Preset editável)",
    isPreset: true,
  }),
];

export function serializeEncargosTablesJson(tables: EncargosTable[]): string {
  return JSON.stringify(
    {
      schema: "orcaobras.encargos.v1",
      exportedAt: new Date().toISOString(),
      tables,
    },
    null,
    2
  );
}

export function parseEncargosTablesJson(rawJson: string): EncargosTable[] {
  const parsed = JSON.parse(rawJson) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { tables?: unknown }).tables)
      ? (parsed as { tables: unknown[] }).tables
      : null;
  if (!list || list.length === 0) {
    throw new Error("JSON de encargos inválido: informe uma lista ou objeto com campo 'tables'.");
  }
  return list.map((entry, idx) => {
    const obj = entry as Partial<EncargosTable>;
    if (!obj || typeof obj !== "object" || !Array.isArray(obj.components) || obj.components.length === 0) {
      throw new Error(`Tabela de encargos #${idx + 1} sem componentes válidos.`);
    }
    const components: EncargosComponent[] = obj.components.map((c, cIdx) => {
      const grp = String(c.group || "A").toUpperCase();
      if (!["A", "B", "C", "D"].includes(grp)) {
        throw new Error(`Componente #${cIdx + 1} com grupo inválido: ${grp}`);
      }
      return {
        code: String(c.code || `${grp}${cIdx + 1}`),
        group: grp as "A" | "B" | "C" | "D",
        description: String(c.description || ""),
        percent: d(c.percent).toFixed(2),
      };
    });
    const regime: EncargosRegime = obj.regime === "DESONERADO" ? "DESONERADO" : "NAO_DESONERADO";
    const workerType: EncargosWorkerType = obj.workerType === "MENSALISTA" ? "MENSALISTA" : "HORISTA";
    return {
      id: String(obj.id || `enc-${Date.now()}-${idx}`),
      name: String(obj.name || `Tabela Encargos ${obj.uf || "BR"} (${obj.reference || "Custom"})`),
      uf: String(obj.uf || "BR").toUpperCase(),
      reference: String(obj.reference || "CUSTOM"),
      regime,
      workerType,
      category: String(obj.category || "OBRAS_CIVIS"),
      components,
      totalPercent: computeEncargosTableTotal(components).toFixed(2),
      effectiveDate: String(obj.effectiveDate || new Date().toISOString().slice(0, 10)),
      source: String(obj.source || "Importação JSON"),
      isPreset: false,
    };
  });
}

export function serializeEncargosTableCsv(table: EncargosTable): string {
  const header = "group;code;description;percent";
  const rows = table.components.map(
    (c) => `${c.group};${c.code};"${c.description.replace(/"/g, '""')}";${c.percent}`
  );
  return [
    `# name=${table.name} | uf=${table.uf} | reference=${table.reference} | regime=${table.regime} | workerType=${table.workerType} | effectiveDate=${table.effectiveDate} | source=${table.source}`,
    header,
    ...rows,
  ].join("\n");
}

export function parseEncargosTableCsv(
  rawCsv: string,
  meta: {
    id?: string;
    name: string;
    uf: string;
    reference: string;
    regime: EncargosRegime;
    workerType: EncargosWorkerType;
    effectiveDate: string;
    source: string;
  }
): EncargosTable {
  const lines = rawCsv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  if (lines.length < 2) {
    throw new Error("CSV de encargos vazio ou sem cabeçalho (esperado: group;code;description;percent).");
  }
  const sep = lines[0].includes(";") ? ";" : ",";
  const components: EncargosComponent[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(sep).map((c) => c.trim().replace(/^"|"$/g, ""));
    if (cols.length < 4) continue;
    const grp = cols[0].toUpperCase();
    if (!["A", "B", "C", "D"].includes(grp)) continue;
    components.push({
      group: grp as "A" | "B" | "C" | "D",
      code: cols[1] || `${grp}${i}`,
      description: cols[2] || "",
      percent: d(cols[3].replace(",", ".")).toFixed(2),
    });
  }
  if (components.length === 0) {
    throw new Error("Nenhum componente de encargos válido encontrado no CSV.");
  }
  return {
    id: meta.id || `enc-csv-${Date.now()}`,
    name: meta.name,
    uf: meta.uf.toUpperCase(),
    reference: meta.reference,
    regime: meta.regime,
    workerType: meta.workerType,
    category: "OBRAS_CIVIS",
    components,
    totalPercent: computeEncargosTableTotal(components).toFixed(2),
    effectiveDate: meta.effectiveDate,
    source: meta.source || "Importação CSV",
    isPreset: false,
  };
}
