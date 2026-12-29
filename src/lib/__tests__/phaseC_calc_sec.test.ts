import { describe, expect, it } from "vitest";
import { createDemoBudget } from "../../data/demoBudget";
import { resolveExportHeaderMeta } from "../exportCommon";
import { DEFAULT_COMPANY } from "../storage";
import { calculateSchedule } from "../schedule";
import { parseStrictDecimal } from "../decimal";
import {
  LOCAL_ACCOUNTS_STORAGE_KEY,
  hashPasswordLocal,
  hashPasswordLocalSecure,
  loginLocalAccountAsync,
  registerLocalAccount,
  registerLocalAccountAsync,
  verifyPasswordLocalSecure,
} from "../authSession";

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe("Fase C — A-CALC-007, A-CALC-008 e A-SEC-007 (PBKDF2 + migração transparente)", () => {
  it("A-CALC-007: cabeçalho de exportação não imprime '(undefined)' e calculateSchedule tolera schedule ausente", () => {
    const budget = createDemoBudget();
    budget.defaultReferenceKey = "";
    const meta = resolveExportHeaderMeta(budget, DEFAULT_COMPANY);
    expect(meta.baseReferencia).not.toContain("undefined");
    expect(meta.baseReferencia).toContain("(Atual)");

    const noSched = { ...budget, schedule: undefined as unknown as typeof budget.schedule };
    const sched = calculateSchedule(noSched);
    expect(sched.stageRows.length).toBeGreaterThan(0);
  });

  it("A-CALC-008: parseStrictDecimal rejeita texto inválido em vez de converter silenciosamente para 0", () => {
    const bad = parseStrictDecimal("abc-invalido", "Quantidade");
    expect(bad.ok).toBe(false);
    const ok = parseStrictDecimal("1.234,56", "Preço");
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.toFixed(2)).toBe("1234.56");
  });

  it("A-SEC-007: gera hash PBKDF2-SHA256 com salt aleatório e migra conta legada FNV-1a no próximo login", async () => {
    const h1 = await hashPasswordLocalSecure("SenhaForte123!");
    const h2 = await hashPasswordLocalSecure("SenhaForte123!");
    expect(h1.startsWith("pbkdf2_sha256$100000$")).toBe(true);
    expect(h1).not.toBe(h2); // salt aleatório diferente
    expect((await verifyPasswordLocalSecure("a@b.com", "SenhaForte123!", h1)).valid).toBe(true);
    expect((await verifyPasswordLocalSecure("a@b.com", "Errada", h1)).valid).toBe(false);

    // Conta nova via registerLocalAccountAsync já nasce com PBKDF2
    const store = makeMemoryStorage();
    const rNew = await registerLocalAccountAsync(
      { name: "Eng Novo", email: "novo@obra.com", password: "Password123!" },
      store
    );
    expect(rNew.ok).toBe(true);
    const savedNew = JSON.parse(store.getItem(LOCAL_ACCOUNTS_STORAGE_KEY) || "[]");
    expect(savedNew[0].passwordHash.startsWith("pbkdf2_sha256$")).toBe(true);

    // Conta legada FNV-1a (l1_...) é migrada transparentemente para PBKDF2 ao logar
    const legacyStore = makeMemoryStorage();
    const rLeg = registerLocalAccount(
      { name: "Eng Legado", email: "legado@obra.com", password: "LegacyPass123!" },
      legacyStore
    );
    expect(rLeg.ok).toBe(true);
    const before = JSON.parse(legacyStore.getItem(LOCAL_ACCOUNTS_STORAGE_KEY) || "[]");
    expect(before[0].passwordHash).toBe(hashPasswordLocal("legado@obra.com", "LegacyPass123!"));

    const loginRes = await loginLocalAccountAsync(
      { email: "legado@obra.com", password: "LegacyPass123!" },
      legacyStore
    );
    expect(loginRes.ok).toBe(true);
    const after = JSON.parse(legacyStore.getItem(LOCAL_ACCOUNTS_STORAGE_KEY) || "[]");
    expect(after[0].passwordHash.startsWith("pbkdf2_sha256$100000$")).toBe(true);
  });
});
