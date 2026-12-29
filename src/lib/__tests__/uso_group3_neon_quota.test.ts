import { describe, expect, it } from "vitest";
import {
  computeOutboxBackoffDelayMs,
  isPermanentSyncError,
  OUTBOX_BACKOFF_STEPS_MS,
  OUTBOX_MAX_AUTO_RETRIES,
} from "../syncEngine";

describe("Grupo 3 — Proteção de cota Neon (N-001: backoff exponencial da outbox)", () => {
  it("N-001: aplica backoff exponencial crescente com teto bem maior que 15s e pausa após limite", () => {
    expect(computeOutboxBackoffDelayMs(0)).toBe(30_000);
    expect(computeOutboxBackoffDelayMs(1)).toBe(60_000);
    expect(computeOutboxBackoffDelayMs(2)).toBe(120_000);
    expect(computeOutboxBackoffDelayMs(3)).toBe(300_000);
    expect(computeOutboxBackoffDelayMs(4)).toBe(600_000);
    expect(OUTBOX_BACKOFF_STEPS_MS[OUTBOX_BACKOFF_STEPS_MS.length - 1]).toBeGreaterThan(15_000 * 10);
    expect(computeOutboxBackoffDelayMs(OUTBOX_MAX_AUTO_RETRIES)).toBeNull();
  });

  it("N-001: identifica erros permanentes/4xx para não repetir automaticamente", () => {
    expect(isPermanentSyncError("HTTP 413: Limite de armazenamento na nuvem atingido")).toBe(true);
    expect(isPermanentSyncError("HTTP 403 Sem permissão")).toBe(true);
    expect(isPermanentSyncError("HTTP 409 Conflito de revisão")).toBe(true);
    expect(isPermanentSyncError("Failed to fetch")).toBe(false);
  });
});
