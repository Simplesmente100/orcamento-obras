import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCompositionExplanationSnippet,
  searchCompositionsBM25,
  validateAssistantResponseCodes,
} from "../localAssistant";
import { QuestionBatcher } from "../assistantBatcher";
import type { PriceBaseDataset } from "../../types";

const base: PriceBaseDataset = {
  source_key: "sinapi", label: "SINAPI CE 2026-11",
  references: [], regions: ["CE"], regimes: ["SEM_DESONERACAO"],
  items: [{ reference_key: "2026-11", code: "1001", description: "Bloco cerâmico 14cm", description_norm: "bloco ceramico 14cm", unit: "un", category: "MATERIAL" }],
  item_prices: [{ reference_key: "2026-11", code: "1001", region: "CE", regime: "SEM_DESONERACAO", unit_price: "2.50", currency: "BRL", price_status: "AVAILABLE" }],
  compositions: [
    { reference_key: "2026-11", code: "87519", description: "Alvenaria de vedação de blocos cerâmicos furados 14cm", description_norm: "alvenaria vedacao blocos ceramicos 14cm", unit: "m²" },
    { reference_key: "2026-11", code: "88489", description: "Pintura látex acrílica em paredes duas demãos", description_norm: "pintura latex acrilica paredes", unit: "m²" },
  ],
  composition_prices: [
    { reference_key: "2026-11", code: "87519", region: "CE", regime: "SEM_DESONERACAO", base_unit_cost: "89.50", currency: "BRL", price_status: "AVAILABLE" },
    { reference_key: "2026-11", code: "88489", region: "CE", regime: "SEM_DESONERACAO", base_unit_cost: "18.40", currency: "BRL", price_status: "AVAILABLE" },
  ],
  composition_items: [
    { reference_key: "2026-11", composition_code: "87519", sequence_no: 1, item_type: "INSUMO", item_code: "1001", description: "Bloco cerâmico 14cm", unit: "un", coefficient: "12.5" },
  ],
};

describe("Seção 7.6 — Assistente Inteligente (RAG BM25, Pós-validação e Debounce 10s)", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("busca composições reais com sinônimos pt-BR e não retorna códigos inexistentes", () => {
    // "parede de tijolo" matches "Alvenaria ... blocos" via synonyms
    const hits = searchCompositionsBM25([base], "parede de tijolo");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].code).toBe("87519");

    const none = searchCompositionsBM25([base], "elevador espacial quântico");
    expect(none.length).toBe(0);

    const exp = buildCompositionExplanationSnippet([base], "87519");
    expect(exp?.content).toContain("1001");
    expect(exp?.content).toContain("100.0%");
  });

  it("pós-validação mantém códigos reais e sinaliza/remove códigos inventados pela IA", () => {
    const fakeAiReply = "Recomendo usar SINAPI 87519 (real) e também SINAPI 999999 (inventado).";
    const check = validateAssistantResponseCodes(fakeAiReply, [base]);
    expect(check.verifiedCodes).toContain("87519");
    expect(check.flaggedCodes).toContain("999999");
    expect(check.sanitizedText).toContain("87519");
    expect(check.sanitizedText).toContain("código não encontrado nas bases importadas: 999999");
  });

  it("debounce 10s: 1 pergunta = 1 chamada após 10s", () => {
    const calls: string[][] = [];
    const batcher = new QuestionBatcher({ onFlush: (qs) => calls.push(qs) });
    batcher.enqueue("Qual o BDI?");
    vi.advanceTimersByTime(9999);
    expect(calls.length).toBe(0);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual([["Qual o BDI?"]]);
  });

  it("debounce 10s: 3 perguntas em <10s reiniciam a contagem e viram 1 única chamada agrupada", () => {
    const calls: string[][] = [];
    const batcher = new QuestionBatcher({ onFlush: (qs) => calls.push(qs) });
    batcher.enqueue("Pergunta 1");
    vi.advanceTimersByTime(4000);
    batcher.enqueue("Pergunta 2");
    vi.advanceTimersByTime(4000);
    batcher.enqueue("Pergunta 3");
    // At t=17.999s (9.999s after last message) still not sent
    vi.advanceTimersByTime(9999);
    expect(calls.length).toBe(0);
    // At t=18.000s (10s after last message) sends all 3 in 1 call
    vi.advanceTimersByTime(1);
    expect(calls).toEqual([["Pergunta 1", "Pergunta 2", "Pergunta 3"]]);
  });

  it("debounce 10s: pergunta depois dos 10s gera nova chamada; Enviar agora dispara imediatamente", () => {
    const calls: string[][] = [];
    const batcher = new QuestionBatcher({ onFlush: (qs) => calls.push(qs) });
    batcher.enqueue("Primeira");
    vi.advanceTimersByTime(10000);
    expect(calls.length).toBe(1);

    batcher.enqueue("Segunda");
    vi.advanceTimersByTime(10000);
    expect(calls.length).toBe(2);
    expect(calls[1]).toEqual(["Segunda"]);

    batcher.enqueue("Imediata");
    batcher.flushNow();
    expect(calls.length).toBe(3);
    expect(calls[2]).toEqual(["Imediata"]);
  });
});