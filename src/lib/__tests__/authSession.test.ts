import { describe, expect, it } from "vitest";
import {
  AUTH_SESSION_STORAGE_KEY,
  clearAuthSession,
  createDemoSession,
  getUserInitials,
  loadAuthSession,
  loginLocalAccount,
  registerLocalAccount,
  resetLocalPassword,
  resolveAuthSurface,
} from "../authSession";
import { ENTRY_STORAGE_KEY } from "../onboarding";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe("Auth Gate & Session Management (authSession)", () => {
  it("keeps unauthenticated visitors on landing and never opens app even with ?app=1", () => {
    expect(resolveAuthSurface("", "", null)).toEqual({ surface: "landing", authMode: "login" });
    expect(resolveAuthSurface("?app=1", "", null)).toEqual({ surface: "auth", authMode: "login" });
    expect(resolveAuthSurface("", "#app", null)).toEqual({ surface: "auth", authMode: "login" });
    expect(resolveAuthSurface("", "#login", null)).toEqual({ surface: "auth", authMode: "login" });
    expect(resolveAuthSurface("", "#cadastro", null)).toEqual({ surface: "auth", authMode: "register" });
  });

  it("opens app when a valid session exists and respects ?landing=1", () => {
    const store = createMemoryStorage();
    const demo = createDemoSession(store);
    expect(resolveAuthSurface("", "", demo)).toEqual({ surface: "app", authMode: "login" });
    expect(resolveAuthSurface("?landing=1", "", demo)).toEqual({ surface: "landing", authMode: "login" });
  });

  it("registers, authenticates, resets password, and logs out local accounts cleanly", () => {
    const store = createMemoryStorage();
    store.setItem(ENTRY_STORAGE_KEY, "1");

    const reg = registerLocalAccount(
      {
        name: "Eng. Lucas Moreira",
        email: "Lucas@Construtora.com.br",
        password: "segredo123",
        company: "Construtora Horizonte",
      },
      store
    );
    expect(reg.ok).toBe(true);
    expect(reg.session?.email).toBe("lucas@construtora.com.br");
    expect(loadAuthSession(store)?.name).toBe("Eng. Lucas Moreira");

    // Duplicate email rejected
    const dup = registerLocalAccount(
      { name: "Outro", email: "lucas@construtora.com.br", password: "outraPassword" },
      store
    );
    expect(dup.ok).toBe(false);

    // Logout clears both auth session and legacy entry key
    clearAuthSession(store);
    expect(loadAuthSession(store)).toBeNull();
    expect(store.getItem(AUTH_SESSION_STORAGE_KEY)).toBeNull();
    expect(store.getItem(ENTRY_STORAGE_KEY)).toBeNull();

    // Wrong password rejected
    const bad = loginLocalAccount({ email: "lucas@construtora.com.br", password: "errada" }, store);
    expect(bad.ok).toBe(false);

    // Correct password succeeds
    const good = loginLocalAccount({ email: "lucas@construtora.com.br", password: "segredo123" }, store);
    expect(good.ok).toBe(true);
    expect(loadAuthSession(store)?.company).toBe("Construtora Horizonte");

    // Password reset works
    const reset = resetLocalPassword("lucas@construtora.com.br", "novaSenha99", store);
    expect(reset.ok).toBe(true);
    const loginNew = loginLocalAccount({ email: "lucas@construtora.com.br", password: "novaSenha99" }, store);
    expect(loginNew.ok).toBe(true);
  });

  it("computes clean user initials", () => {
    expect(getUserInitials("Lucas Moreira")).toBe("LM");
    expect(getUserInitials("Eng. Lucas Moreira")).toBe("EM");
    expect(getUserInitials("Ana")).toBe("AN");
    expect(getUserInitials("")).toBe("OO");
  });
});
