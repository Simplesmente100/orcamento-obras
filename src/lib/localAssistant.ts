import Decimal from "decimal.js";
import type { Budget, PriceBaseDataset } from "../types";
import { runAutoAudit, normalizeUnit } from "./autoAudit";
import type { TechnicalDocument } from "./docKnowledgeBase";

export type AssistantTaskType =
  | "chat"
  | "search"
  | "similar"
  | "explain"
  | "audit"
  | "memorial"
  | "documents";

export interface AssistantContextSnippet {
  source: string;
  code?: string;
  title?: string;
  content: string;
}

export interface Bm25CompositionHit {
  sourceKey: string;
  sourceLabel: string;
  code: string;
  description: string;
  unit: string;
  unitPrice: string | null;
  score: number;
}

export interface CodeValidationResult {
  sanitizedText: string;
  verifiedCodes: string[];
  flaggedCodes: string[];
}

const STOPWORDS = new Set([
  "de", "da", "do", "das", "dos", "em", "para", "com", "sem", "por", "e", "a", "o",
  "as", "os", "na", "no", "nas", "nos", "ou", "um", "uma", "qual", "quais", "como",
  "que", "me", "sobre", "fazer", "usar", "tem", "existe", "buscar", "pesquisar",
]);

const CONSTRUCTION_SYNONYMS: Record<string, string[]> = {
  alvenaria: ["parede", "bloco", "tijolo", "vedacao"],
  parede: ["alvenaria", "bloco", "tijolo", "vedacao"],
  bloco: ["alvenaria", "tijolo", "parede"],
  tijolo: ["alvenaria", "bloco", "parede"],
  concreto: ["fck", "cimento", "usinado", "laje", "pilar", "viga"],
  reboco: ["emboco", "chapisco", "revestimento", "argamassa"],
  chapisco: ["reboco", "emboco", "revestimento"],
  piso: ["ceramica", "porcelanato", "contrapiso", "revestimento"],
  porcelanato: ["piso", "ceramica", "revestimento"],
  pintura: ["tinta", "acrilica", "latex", "selador", "massa"],
  hidraulica: ["tubo", "pvc", "esgoto", "agua", "registro"],
  eletrica: ["cabo", "fio", "disjuntor", "eletroduto", "tomada"],
  aco: ["armadura", "vergalhao", "ca50", "ca60", "ferro"],
  forma: ["madeira", "escoramento", "compensado", "tabua"],
  telhado: ["cobertura", "telha", "madeiramento", "calha"],
};

function simpleStemPt(tok: string): string {
  if (tok.length <= 4) return tok;
  return tok.replace(/(coes|sao|oes|ais|eis|ois|res|ns|es|s)$/, "");
}

export function tokenizePtBr(text: string, expandSynonyms = false): string[] {
  const clean = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const raw = clean.split(/\s+/).filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  const out: string[] = [];
  for (const t of raw) {
    const stem = simpleStemPt(t);
    out.push(stem);
    if (expandSynonyms) {
      const syns = CONSTRUCTION_SYNONYMS[t] ?? CONSTRUCTION_SYNONYMS[stem];
      if (syns) {
        for (const s of syns) out.push(simpleStemPt(s));
      }
    }
  }
  return out;
}

export function searchCompositionsBM25(
  bases: PriceBaseDataset[],
  query: string,
  options?: { unit?: string; uf?: string; sourceKey?: string; limit?: number }
): Bm25CompositionHit[] {
  const limit = options?.limit ?? 10;
  const qTokens = tokenizePtBr(query, true);
  if (qTokens.length === 0) return [];

  const normUnitFilter = options?.unit ? normalizeUnit(options.unit) : null;
  const docs: Array<{
    sourceKey: string; sourceLabel: string; code: string; description: string;
    unit: string; unitPrice: string | null; tokens: string[]; exactCodeBoost: number;
  }> = [];

  const rawQueryLower = query.toLowerCase();
  for (const base of bases) {
    if (options?.sourceKey && base.source_key !== options.sourceKey) continue;
    if (options?.uf && base.regions.length > 0 && !base.regions.includes(options.uf)) continue;

    const priceMap = new Map<string, string | null>();
    for (const cp of base.composition_prices) {
      if (!priceMap.has(cp.code) || cp.base_unit_cost) priceMap.set(cp.code, cp.base_unit_cost);
    }
    for (const c of base.compositions) {
      if (normUnitFilter && normalizeUnit(c.unit) !== normUnitFilter) continue;
      const tokens = tokenizePtBr(c.code + " " + c.description, false);
      const exactCodeBoost = rawQueryLower.includes(c.code.toLowerCase()) ? 12 : 0;
      docs.push({
        sourceKey: base.source_key,
        sourceLabel: base.label,
        code: c.code,
        description: c.description,
        unit: c.unit,
        unitPrice: priceMap.get(c.code) ?? null,
        tokens,
        exactCodeBoost,
      });
    }
  }

  if (docs.length === 0) return [];
  const N = docs.length;
  const avgdl = docs.reduce((s, d) => s + d.tokens.length, 0) / N || 1;
  const df = new Map<string, number>();
  const uniqueQuery = Array.from(new Set(qTokens));
  for (const d of docs) {
    const set = new Set(d.tokens);
    for (const qt of uniqueQuery) {
      if (set.has(qt)) df.set(qt, (df.get(qt) ?? 0) + 1);
    }
  }

  const k1 = 1.5;
  const b = 0.75;
  const scored: Bm25CompositionHit[] = [];
  for (const d of docs) {
    let score = d.exactCodeBoost;
    const dl = d.tokens.length || 1;
    const tfMap = new Map<string, number>();
    for (const t of d.tokens) tfMap.set(t, (tfMap.get(t) ?? 0) + 1);
    for (const qt of uniqueQuery) {
      const tf = tfMap.get(qt) ?? 0;
      if (tf === 0) continue;
      const n = df.get(qt) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * dl) / avgdl)));
    }
    if (score > 0) {
      scored.push({
        sourceKey: d.sourceKey,
        sourceLabel: d.sourceLabel,
        code: d.code,
        description: d.description,
        unit: d.unit,
        unitPrice: d.unitPrice,
        score: Number(score.toFixed(4)),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

export function searchDocumentsBM25(
  docs: TechnicalDocument[],
  query: string,
  limit = 6
): Array<{ fileName: string; chunkIndex: number; text: string; score: number }> {
  const qTokens = Array.from(new Set(tokenizePtBr(query, true)));
  if (qTokens.length === 0 || docs.length === 0) return [];
  const hits: Array<{ fileName: string; chunkIndex: number; text: string; score: number }> = [];
  for (const doc of docs) {
    for (const ch of doc.chunks) {
      const tokens = tokenizePtBr(ch.text, false);
      const set = new Set(tokens);
      let matched = 0;
      for (const qt of qTokens) if (set.has(qt)) matched++;
      if (matched > 0) {
        hits.push({
          fileName: doc.fileName,
          chunkIndex: ch.chunkIndex,
          text: ch.text,
          score: matched / qTokens.length,
        });
      }
    }
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
}

export function buildCompositionExplanationSnippet(
  bases: PriceBaseDataset[],
  code: string
): AssistantContextSnippet | null {
  const clean = code.trim();
  for (const base of bases) {
    const comp = base.compositions.find((c) => c.code === clean);
    if (!comp) continue;
    const price = base.composition_prices.find((p) => p.code === clean)?.base_unit_cost ?? null;
    const analytic = base.composition_items.filter((ci) => ci.composition_code === clean);
    const itemPriceMap = new Map<string, string | null>();
    for (const ip of base.item_prices) itemPriceMap.set(ip.code, ip.unit_price);
    for (const cp of base.composition_prices) if (!itemPriceMap.has(cp.code)) itemPriceMap.set(cp.code, cp.base_unit_cost);

    let totalCalc = new Decimal(0);
    const parts = analytic.map((ci) => {
      const up = ci.unit_price ?? itemPriceMap.get(ci.item_code) ?? "0";
      const sub = new Decimal(ci.coefficient || "0").times(up || "0");
      totalCalc = totalCalc.plus(sub);
      return { ci, up, sub };
    });

    const lines = parts.slice(0, 20).map(({ ci, up, sub }) => {
      const pct = totalCalc.gt(0) ? sub.div(totalCalc).times(100).toFixed(1) + "%" : "-";
      return "- " + ci.item_code + " (" + ci.item_type + "): " + ci.description + " | coef=" + ci.coefficient + " " + ci.unit + " | unit=R$ " + up + " | parcial=R$ " + sub.toFixed(2) + " (" + pct + ")";
    });

    return {
      source: base.label,
      code: comp.code,
      title: comp.description + " (" + comp.unit + ")",
      content:
        "Custo unitário de referência: " + (price ? "R$ " + price : "Não informado") +
        " | Soma analítica: R$ " + totalCalc.toFixed(2) + "\nItens analíticos (" + analytic.length + "):\n" +
        (lines.length > 0 ? lines.join("\n") : "Sem itens analíticos cadastrados."),
    };
  }
  return null;
}

export function buildRagContextForQuestions(
  questions: string[],
  taskType: AssistantTaskType,
  budget: Budget,
  bases: PriceBaseDataset[],
  docs: TechnicalDocument[]
): { snippets: AssistantContextSnippet[]; budgetSummary: string } {
  const combined = questions.join(" ");
  const snippets: AssistantContextSnippet[] = [];

  // 1. Check explicit codes mentioned in questions for analytic explanation
  const codeMatches = combined.match(/\b[A-Z]{0,3}\d{3,8}\b/gi) ?? [];
  const seenExplain = new Set<string>();
  for (const rawCode of codeMatches.slice(0, 4)) {
    if (seenExplain.has(rawCode)) continue;
    seenExplain.add(rawCode);
    const exp = buildCompositionExplanationSnippet(bases, rawCode);
    if (exp) snippets.push(exp);
  }

  // 2. BM25 search on imported bases
  const compHits = searchCompositionsBM25(bases, combined, { limit: taskType === "search" || taskType === "similar" ? 12 : 6 });
  for (const h of compHits) {
    if (seenExplain.has(h.code)) continue;
    snippets.push({
      source: h.sourceLabel,
      code: h.code,
      title: h.description + " (" + h.unit + ")",
      content: "Código: " + h.code + " | Unidade: " + h.unit + " | Preço ref.: " + (h.unitPrice ? "R$ " + h.unitPrice : "Sem preço") + " | Fonte: " + h.sourceLabel,
    });
  }

  // 3. Audit findings when taskType is audit or question asks about inconsistencies
  if (taskType === "audit" || /inconsist|audit|erro|zerad|desvio|unidade/i.test(combined)) {
    const audit = runAutoAudit(budget, bases);
    for (const f of audit.findings.slice(0, 10)) {
      snippets.push({
        source: "Auditoria do Orçamento Ativo",
        code: f.code,
        title: f.severity + " — " + f.category,
        content: "Etapa: " + f.stageName + " | Item: " + f.description + " | " + f.message,
      });
    }
  }

  // 4. Memorial descritivo items from active budget
  if (taskType === "memorial" || /memorial|especificac/i.test(combined)) {
    for (const st of budget.stages.slice(0, 12)) {
      const itemLines = st.items.slice(0, 15).map((it) => "- [" + it.code + "] " + it.description + " (" + it.quantity + " " + it.unit + ")");
      if (itemLines.length > 0) {
        snippets.push({
          source: "Orçamento Ativo — Etapa " + st.name,
          title: st.name,
          content: itemLines.join("\n"),
        });
      }
    }
  }

  // 5. User technical documents (PDF/TXT/MD)
  const docHits = searchDocumentsBM25(docs, combined, taskType === "documents" ? 8 : 3);
  for (const dh of docHits) {
    snippets.push({
      source: "Documento: " + dh.fileName,
      title: "Trecho #" + (dh.chunkIndex + 1),
      content: dh.text.slice(0, 900),
    });
  }

  const totalItems = budget.stages.reduce((s, st) => s + st.items.length, 0);
  const budgetSummary =
    "Obra: " + budget.name + " | Cidade/UF: " + budget.city + "/" + budget.uf +
    " | BDI Padrão: " + budget.bdiPadrao + "% | Regime: " + budget.defaultRegime +
    " | Etapas: " + budget.stages.length + " | Itens: " + totalItems +
    " | Bases carregadas: " + bases.map((b) => b.label).join(", ");

  // U-032: deduplicar fontes repetidas antes de enviar/exibir
  const uniqueSnippets: AssistantContextSnippet[] = [];
  const seenSnippetKeys = new Set<string>();
  for (const sn of snippets) {
    const k = `${sn.source}::${sn.code ?? ""}::${sn.title ?? ""}`;
    if (seenSnippetKeys.has(k)) continue;
    seenSnippetKeys.add(k);
    uniqueSnippets.push(sn);
  }

  return { snippets: uniqueSnippets.slice(0, 18), budgetSummary };
}

/** Collects every real code present in imported bases and the active budget. */
export function collectKnownCodes(bases: PriceBaseDataset[], budget?: Budget | null): Set<string> {
  const known = new Set<string>();
  for (const b of bases) {
    for (const c of b.compositions) known.add(c.code.trim().toUpperCase());
    for (const i of b.items) known.add(i.code.trim().toUpperCase());
  }
  if (budget) {
    for (const st of budget.stages) {
      for (const it of st.items) known.add(it.code.trim().toUpperCase());
    }
  }
  return known;
}

/** Post-validates AI response: flags and marks any cited composition/item code that does not exist in imported bases. */
export function validateAssistantResponseCodes(
  answer: string,
  bases: PriceBaseDataset[],
  budget?: Budget | null
): CodeValidationResult {
  const known = collectKnownCodes(bases, budget);
  const verified = new Set<string>();
  const flagged = new Set<string>();
  // Ignore well-known legal/normative numbers (TCU 2622/2013, Lei 14133/2021, years 1990-2035)
  const ignoreCodes = new Set(["2622", "2013", "14133", "2021", "2024", "2025", "2026", "2027", "8666", "1993"]);

  const codePattern = /(?:(?:SINAPI|SEINFRA|SICRO|ORSE|CPU|c[óo]d(?:igo)?)[:\s#-]+)?\b([A-Z]{0,2}\d{4,7})\b/gi;
  const sanitizedText = answer.replace(codePattern, (fullMatch, rawCode: string) => {
    const upper = rawCode.toUpperCase();
    if (ignoreCodes.has(upper)) return fullMatch;
    if (known.has(upper)) {
      verified.add(rawCode);
      return fullMatch;
    }
    // Only flag if preceded by a base/code label OR 5+ digits (typical SINAPI/SEINFRA code)
    const hasExplicitPrefix = /(?:SINAPI|SEINFRA|SICRO|ORSE|CPU|c[óo]d)/i.test(fullMatch);
    if (hasExplicitPrefix || rawCode.length >= 5) {
      flagged.add(rawCode);
      return "[código não encontrado nas bases importadas: " + rawCode + "]";
    }
    return fullMatch;
  });

  return {
    sanitizedText,
    verifiedCodes: Array.from(verified),
    flaggedCodes: Array.from(flagged),
  };
}