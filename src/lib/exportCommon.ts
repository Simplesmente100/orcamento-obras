import type {
  Budget,
  BudgetStage,
  CompanySettings,
  ScheduleAllocation,
} from "../types";
import type { CompositionIntegrityStatus } from "./compositions";

/**
 * Normaliza nomes de arquivos exportados preservando letras sem acento e m² -> m2 (U-031).
 */
export function sanitizeExportFileName(raw: string, maxLen = 48): string {
  const cleaned = (raw || "Orcamento")
    .replace(/m²/gi, "m2")
    .replace(/m³/gi, "m3")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, maxLen);
  return cleaned || "Orcamento";
}

export type ExportTemplateKey =
  | "LICITACAO_CAIXA"
  | "LEI_14133"
  | "PROPOSTA_COMERCIAL"
  | "COMPOSICOES_CPU";

export type PdfSectionKeyCommon =
  | "capa"
  | "sintetico"
  | "analitico"
  | "bdi"
  | "encargos"
  | "abc_insumos"
  | "abc_servicos"
  | "cronograma"
  | "memoria"
  | "memorial"
  | "medicoes"
  | "precos_manuais";

export interface ExportTemplateSpec {
  key: ExportTemplateKey;
  label: string;
  shortLabel: string;
  badge: string;
  description: string;
  defaultDocumentTitle: string;
  defaultProtectFormulas: boolean;
  defaultPdfSections: PdfSectionKeyCommon[];
  declarationTitle: string;
  declarationText: string;
}

export const EXPORT_TEMPLATES: Record<ExportTemplateKey, ExportTemplateSpec> = {
  LICITACAO_CAIXA: {
    key: "LICITACAO_CAIXA",
    label: "Padrão CAIXA / SINAPI (Licitação)",
    shortLabel: "CAIXA / SINAPI",
    badge: "Licitação Federal",
    description:
      "Ordem oficial de abas e cadernos exigida pela CAIXA e TCU, com declaração de BDI/encargos, data-base e regime.",
    defaultDocumentTitle: "ORÇAMENTO DE OBRA — PADRÃO CAIXA / SINAPI",
    defaultProtectFormulas: true,
    defaultPdfSections: [
      "capa",
      "sintetico",
      "analitico",
      "bdi",
      "encargos",
      "abc_insumos",
      "abc_servicos",
      "cronograma",
      "memoria",
      "precos_manuais",
    ],
    declarationTitle: "Declaração de Conformidade — Padrão CAIXA / Acórdão TCU nº 2622/2013",
    declarationText:
      "Declaramos que a presente planilha orçamentária observa a data-base, unidade federativa e regime de encargos sociais indicados no cabeçalho, com composição de BDI aderente aos parâmetros referenciais do Acórdão TCU nº 2622/2013.",
  },
  LEI_14133: {
    key: "LEI_14133",
    label: "Licitação Pública — Lei nº 14.133/2021",
    shortLabel: "Lei 14.133/2021",
    badge: "Art. 23 NLLC",
    description:
      "Cabeçalho de processo/edital, orçamento estimado de referência, demonstrativos de BDI e encargos, Curva ABC e rastreabilidade de preços manuais/cotações.",
    defaultDocumentTitle: "ORÇAMENTO ESTIMADO DE REFERÊNCIA — LEI Nº 14.133/2021",
    defaultProtectFormulas: true,
    defaultPdfSections: [
      "capa",
      "sintetico",
      "bdi",
      "encargos",
      "abc_insumos",
      "abc_servicos",
      "analitico",
      "memoria",
      "precos_manuais",
      "cronograma",
    ],
    declarationTitle: "Nota Técnica — Orçamento Estimado de Referência (Art. 23 da Lei nº 14.133/2021)",
    declarationText:
      "Orçamento elaborado em conformidade com o art. 23, § 2º, da Lei nº 14.133/2021, utilizando sistemas referenciais oficiais de custos e mantendo trilha auditável de eventuais cotações ou preços manuais justificados em anexo.",
  },
  PROPOSTA_COMERCIAL: {
    key: "PROPOSTA_COMERCIAL",
    label: "Proposta Comercial / Obra Privada",
    shortLabel: "Proposta Comercial",
    badge: "Executivo",
    description:
      "Foco executivo no cliente privado, com resumo por etapa, planilha sintética limpa, cronograma físico-financeiro e condições comerciais.",
    defaultDocumentTitle: "PROPOSTA COMERCIAL DE ENGENHARIA",
    defaultProtectFormulas: false,
    defaultPdfSections: ["capa", "sintetico", "cronograma", "bdi"],
    declarationTitle: "Condições Comerciais da Proposta",
    declarationText:
      "Validade desta proposta: 30 (trinta) dias corridos a partir da emissão. Os valores contemplam custos diretos, encargos sociais e BDI especificados. Serviços extras ou alterações de projeto serão objeto de aditivo prévio.",
  },
  COMPOSICOES_CPU: {
    key: "COMPOSICOES_CPU",
    label: "Relatório de Composições de Custos (CPU)",
    shortLabel: "Composições (CPU)",
    badge: "Analítico CPU",
    description:
      "Caderno analítico completo com todos os insumos, subcomposições, coeficientes, preços unitários, totais e estado de integridade (COMPLETE/PARTIAL).",
    defaultDocumentTitle: "RELATÓRIO ANALÍTICO DE COMPOSIÇÕES DE CUSTOS (CPU)",
    defaultProtectFormulas: true,
    defaultPdfSections: ["analitico"],
    declarationTitle: "Relatório Técnico de Composições de Custos Unitários (CPU)",
    declarationText:
      "As composições apresentam a abertura analítica de insumos e subcomposições com respectivos coeficientes, custos unitários e indicador de integridade de precificação.",
  },
};

export const MAX_LOGO_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB
const ALLOWED_LOGO_MIME = new Set(["image/png", "image/jpeg", "image/jpg"]);

export interface LogoValidationResult {
  valid: boolean;
  error?: string;
}

export function validateLogoFile(file: {
  type: string;
  size: number;
  name?: string;
}): LogoValidationResult {
  const mime = (file.type || "").toLowerCase();
  const extOk = file.name ? /\.(png|jpe?g)$/i.test(file.name) : false;
  if (!ALLOWED_LOGO_MIME.has(mime) && !extOk) {
    return {
      valid: false,
      error: "Formato não suportado. Envie uma imagem PNG ou JPG/JPEG.",
    };
  }
  if (file.size <= 0) {
    return {
      valid: false,
      error: "Arquivo de imagem vazio.",
    };
  }
  if (file.size > MAX_LOGO_SIZE_BYTES) {
    return {
      valid: false,
      error: "Imagem muito grande. O tamanho máximo permitido é 2 MB.",
    };
  }
  return { valid: true };
}

export interface ParsedLogoDataUrl {
  valid: boolean;
  base64?: string;
  extension?: "png" | "jpeg";
  mimeType?: "image/png" | "image/jpeg";
  jsPdfFormat?: "PNG" | "JPEG";
  error?: string;
}

export function validateLogoDataUrl(
  dataUrl: string | null | undefined
): ParsedLogoDataUrl {
  if (!dataUrl || typeof dataUrl !== "string") {
    return { valid: false, error: "Logotipo não informado." };
  }
  const match = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(
    dataUrl.trim()
  );
  if (!match) {
    return {
      valid: false,
      error: "Data URL do logotipo inválida (esperado PNG ou JPG em base64).",
    };
  }
  const rawType = match[1].toLowerCase();
  const base64 = match[2].replace(/\s+/g, "");
  if (!base64) {
    return { valid: false, error: "Conteúdo base64 do logotipo vazio." };
  }
  const approxBytes = Math.floor((base64.length * 3) / 4);
  if (approxBytes > MAX_LOGO_SIZE_BYTES) {
    return { valid: false, error: "Logotipo excede o limite de 2 MB." };
  }
  const extension: "png" | "jpeg" = rawType === "png" ? "png" : "jpeg";
  return {
    valid: true,
    base64,
    extension,
    mimeType: extension === "png" ? "image/png" : "image/jpeg",
    jsPdfFormat: extension === "png" ? "PNG" : "JPEG",
  };
}

/**
 * Filtra um Budget mantendo apenas as etapas selecionadas (e seus descendentes),
 * preservando etapas-pai ancestrais (com items vazios caso o pai não tenha sido
 * selecionado diretamente) para manter a hierarquia da EAP coerente.
 * Quando selectedStageIds está vazio ou omitido, retorna o orçamento completo.
 */
export function buildExportBudgetSlice(
  budget: Budget,
  selectedStageIds?: string[]
): Budget {
  if (!selectedStageIds || selectedStageIds.length === 0) {
    return budget;
  }

  const stageById = new Map<string, BudgetStage>();
  const childrenByParent = new Map<string, string[]>();
  for (const st of budget.stages) {
    stageById.set(st.id, st);
    if (st.parentId) {
      const list = childrenByParent.get(st.parentId) ?? [];
      list.push(st.id);
      childrenByParent.set(st.parentId, list);
    }
  }

  const selectedSet = new Set(selectedStageIds.filter((id) => stageById.has(id)));
  if (selectedSet.size === 0) {
    return budget;
  }

  const activeWithItems = new Set<string>();
  const queue = Array.from(selectedSet);
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (activeWithItems.has(id)) continue;
    activeWithItems.add(id);
    const children = childrenByParent.get(id) ?? [];
    for (const childId of children) {
      if (!activeWithItems.has(childId)) queue.push(childId);
    }
  }

  const includedIds = new Set<string>(activeWithItems);
  for (const id of activeWithItems) {
    let cur = stageById.get(id);
    while (cur && cur.parentId && stageById.has(cur.parentId)) {
      includedIds.add(cur.parentId);
      cur = stageById.get(cur.parentId);
    }
  }

  const filteredStages: BudgetStage[] = budget.stages
    .filter((st) => includedIds.has(st.id))
    .map((st) => ({
      ...st,
      items: activeWithItems.has(st.id) ? st.items : [],
    }));

  const filteredSchedule: ScheduleAllocation = {};
  for (const [stageId, alloc] of Object.entries(budget.schedule ?? {})) {
    if (includedIds.has(stageId)) {
      filteredSchedule[stageId] = alloc;
    }
  }

  return {
    ...budget,
    stages: filteredStages,
    schedule: filteredSchedule,
  };
}

export interface ExportHeaderMeta {
  obraNome: string;
  obraLocal: string;
  contratante: string;
  contratanteDoc: string;
  processoLicitacao: string;
  responsavelNome: string;
  responsavelTitulo: string;
  creaCau: string;
  artRrt: string;
  baseReferencia: string;
  empresaRazaoSocial: string;
  empresaCnpj: string;
  empresaEndereco: string;
  empresaCidadeUf: string;
  empresaContato: string;
}

export function resolveExportHeaderMeta(
  budget: Budget,
  company: CompanySettings
): ExportHeaderMeta {
  const cidadeUfObra = [budget.city, budget.uf].filter(Boolean).join("/");
  const obraLocal =
    [budget.obraEndereco, cidadeUfObra]
      .filter((v) => Boolean(v && v.trim()))
      .join(" — ") || "—";

  return {
    obraNome: budget.name || "Orçamento de Obra",
    obraLocal,
    contratante: budget.client || "—",
    contratanteDoc: (budget.clientDocument || "").trim(),
    processoLicitacao: (budget.processoLicitacao || "").trim(),
    responsavelNome:
      (budget.responsavelTecnico || "").trim() ||
      (company.responsavelTecnico || "").trim() ||
      "Responsável Técnico",
    responsavelTitulo:
      (budget.responsavelTitulo || "").trim() ||
      (company.responsavelTitulo || "").trim() ||
      "",
    creaCau:
      (budget.creaCau || "").trim() ||
      (company.creaCau || "").trim() ||
      "",
    artRrt:
      (budget.artRrt || "").trim() ||
      (company.artRrt || "").trim() ||
      "",
    baseReferencia:
      budget.defaultSourceKey.toUpperCase() +
      " (" + (budget.defaultReferenceKey || "Atual") + ") • " +
      budget.defaultRegion + " • " + budget.defaultRegime,
    empresaRazaoSocial: company.razaoSocial || "OrçaObras Pro Engenharia",
    empresaCnpj: company.cnpj || "",
    empresaEndereco: company.endereco || "",
    empresaCidadeUf: company.cidadeUf || "",
    empresaContato: [company.telefone, company.email].filter(Boolean).join(" • "),
  };
}

export interface EncargosExportMeta {
  uf: string;
  reference: string;
  regime: string;
  effectiveDate: string;
  source: string;
}

export function resolveEncargosExportMeta(budget: Budget): EncargosExportMeta {
  const uf = (budget.uf || budget.defaultRegion || "BR").toUpperCase();
  const ref = budget.defaultReferenceKey || "Atual";
  const regime =
    budget.encargos?.regime === "DESONERADA"
      ? "DESONERADA"
      : "SEM_DESONERACAO";
  const ymMatch = /(\d{4})[-/](\d{2})/.exec(ref);
  const effectiveDate = ymMatch
    ? ymMatch[1] + "-" + ymMatch[2] + "-01"
    : new Date().toISOString().slice(0, 10);
  const source =
    (budget.defaultSourceKey || "SINAPI").toUpperCase() +
    " / CAIXA — Tabela de Encargos Sociais (" + uf + " • " + ref + ")";
  return {
    uf,
    reference: ref,
    regime,
    effectiveDate,
    source,
  };
}

export function getCompositionIntegrityLabel(
  status: CompositionIntegrityStatus
): string {
  switch (status) {
    case "COMPLETE":
      return "COMPLETA";
    case "PARTIAL":
      return "PARCIAL (Insumos s/ preço)";
    case "NO_COST":
      return "SEM CUSTO";
    case "NO_ANALYTIC":
      return "SEM ANALÍTICO";
    case "INVALID":
      return "INVÁLIDA";
    case "CYCLIC":
      return "CÍCLICA";
    default:
      return String(status);
  }
}
