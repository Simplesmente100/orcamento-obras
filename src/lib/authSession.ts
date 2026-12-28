import { ENTRY_STORAGE_KEY } from "./onboarding";

export const AUTH_SESSION_STORAGE_KEY = "orcaobras_auth_session";
export const AUTH_TOKEN_SESSION_STORAGE_KEY = "orcaobras_auth_access_token_ephemeral";

/**
 * Aviso explícito de segurança: contas locais funcionam APENAS em modo offline no navegador.
 * Autenticação SaaS real ocorre exclusivamente via backend FastAPI (Argon2id + JWT + cookie HttpOnly).
 */
export const LOCAL_OFFLINE_AUTH_NOTICE =
  "Modo offline local (navegador): não substitui a autenticação SaaS do servidor.";

let inMemoryAccessToken: string | undefined;

function getEphemeralSessionStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function setInMemoryAccessToken(token?: string): void {
  inMemoryAccessToken = token;
  const ss = getEphemeralSessionStorage();
  try {
    if (token) {
      ss?.setItem(AUTH_TOKEN_SESSION_STORAGE_KEY, token);
    } else {
      ss?.removeItem(AUTH_TOKEN_SESSION_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export function getInMemoryAccessToken(): string | undefined {
  if (inMemoryAccessToken) return inMemoryAccessToken;
  const ss = getEphemeralSessionStorage();
  try {
    const t = ss?.getItem(AUTH_TOKEN_SESSION_STORAGE_KEY) || undefined;
    if (t) inMemoryAccessToken = t;
    return t;
  } catch {
    return undefined;
  }
}
export const LOCAL_ACCOUNTS_STORAGE_KEY = "orcaobras_local_accounts_v1";

export type AuthMode = "login" | "register";
export type AuthSurface = "landing" | "auth" | "app";

export interface AuthSession {
  id: string;
  name: string;
  email: string;
  company?: string;
  creaCau?: string;
  mode: "cloud" | "local" | "demo";
  accessToken?: string;
  createdAt: string;
}

interface StoredLocalAccount {
  id: string;
  name: string;
  email: string;
  company?: string;
  creaCau?: string;
  passwordHash: string;
  createdAt: string;
}

export interface RegisterLocalInput {
  name: string;
  email: string;
  password: string;
  company?: string;
  creaCau?: string;
}

export interface LoginLocalInput {
  email: string;
  password: string;
}

export interface AuthResult {
  ok: boolean;
  session?: AuthSession;
  error?: string;
}

function getStorage(storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null) {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Deterministic salted hash for local browser-only accounts (GitHub Pages / offline mode).
 * Not used for server-side security; cloud mode authenticates via backend JWT.
 */
export function hashPasswordLocal(email: string, password: string): string {
  const input = `orcaobras::v1::${normalizeEmail(email)}::${password}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `l1_${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function loadAuthSession(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): AuthSession | null {
  try {
    const store = getStorage(storage);
    const raw = store?.getItem(AUTH_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthSession>;
    if (
      !parsed ||
      typeof parsed.id !== "string" ||
      typeof parsed.email !== "string" ||
      typeof parsed.name !== "string" ||
      !parsed.email.trim()
    ) {
      return null;
    }
    const mode = parsed.mode === "cloud" || parsed.mode === "demo" ? parsed.mode : "local";
    return {
      id: parsed.id,
      name: parsed.name.trim() || parsed.email,
      email: normalizeEmail(parsed.email),
      company: typeof parsed.company === "string" ? parsed.company.trim() : undefined,
      creaCau: typeof parsed.creaCau === "string" ? parsed.creaCau.trim() : undefined,
      mode,
      accessToken: (() => {
        // Migra/remove token legado salvo em localStorage para memória + sessionStorage
        if (typeof parsed.accessToken === "string" && parsed.accessToken) {
          setInMemoryAccessToken(parsed.accessToken);
          try {
            const sanitized = { ...parsed };
            delete sanitized.accessToken;
            store?.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(sanitized));
          } catch {
            // ignore
          }
          return parsed.accessToken;
        }
        return getInMemoryAccessToken();
      })(),
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveAuthSession(
  session: AuthSession,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): void {
  setInMemoryAccessToken(session.accessToken);
  try {
    const store = getStorage(storage);
    // Nunca grava accessToken permanentemente em localStorage
    const { accessToken: _omit, ...safeSession } = session;
    void _omit;
    store?.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(safeSession));
  } catch {
    // ignore storage restrictions
  }
}

export function clearAuthSession(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): void {
  setInMemoryAccessToken(undefined);
  try {
    const store = getStorage(storage);
    store?.removeItem(AUTH_SESSION_STORAGE_KEY);
    store?.removeItem(ENTRY_STORAGE_KEY);
  } catch {
    // ignore storage restrictions
  }
}

function loadLocalAccounts(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): StoredLocalAccount[] {
  try {
    const store = getStorage(storage);
    const raw = store?.getItem(LOCAL_ACCOUNTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredLocalAccount[]) : [];
  } catch {
    return [];
  }
}

function saveLocalAccounts(
  accounts: StoredLocalAccount[],
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): void {
  try {
    const store = getStorage(storage);
    store?.setItem(LOCAL_ACCOUNTS_STORAGE_KEY, JSON.stringify(accounts));
  } catch {
    // ignore
  }
}

export function registerLocalAccount(
  input: RegisterLocalInput,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): AuthResult {
  const name = input.name.trim();
  const email = normalizeEmail(input.email);
  const password = input.password;

  if (name.length < 2) {
    return { ok: false, error: "Informe seu nome completo." };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: "Informe um e-mail válido." };
  }
  if (password.length < 6) {
    return { ok: false, error: "A senha deve ter pelo menos 6 caracteres." };
  }

  const accounts = loadLocalAccounts(storage);
  if (accounts.some((acc) => normalizeEmail(acc.email) === email)) {
    return {
      ok: false,
      error: "Já existe uma conta cadastrada com este e-mail. Use a aba Entrar.",
    };
  }

  const now = new Date().toISOString();
  const id = `usr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const company = input.company?.trim() || undefined;
  const creaCau = input.creaCau?.trim() || undefined;

  const newAccount: StoredLocalAccount = {
    id,
    name,
    email,
    company,
    creaCau,
    passwordHash: hashPasswordLocal(email, password),
    createdAt: now,
  };
  saveLocalAccounts([...accounts, newAccount], storage);

  const session: AuthSession = {
    id,
    name,
    email,
    company,
    creaCau,
    mode: "local",
    createdAt: now,
  };
  saveAuthSession(session, storage);
  return { ok: true, session };
}

export function loginLocalAccount(
  input: LoginLocalInput,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): AuthResult {
  const email = normalizeEmail(input.email);
  const password = input.password;

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: "Informe um e-mail válido." };
  }
  if (!password) {
    return { ok: false, error: "Informe sua senha." };
  }

  const accounts = loadLocalAccounts(storage);
  const existing = accounts.find((acc) => normalizeEmail(acc.email) === email);
  if (!existing) {
    return {
      ok: false,
      error: "Conta não encontrada neste navegador. Crie sua conta gratuita ou acesse a conta demonstração.",
    };
  }

  const expectedHash = hashPasswordLocal(email, password);
  if (existing.passwordHash !== expectedHash) {
    return { ok: false, error: "E-mail ou senha incorretos." };
  }

  const session: AuthSession = {
    id: existing.id,
    name: existing.name,
    email: existing.email,
    company: existing.company,
    creaCau: existing.creaCau,
    mode: "local",
    createdAt: new Date().toISOString(),
  };
  saveAuthSession(session, storage);
  return { ok: true, session };
}

export function resetLocalPassword(
  email: string,
  newPassword: string,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): { ok: boolean; error?: string } {
  const normalized = normalizeEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    return { ok: false, error: "Informe um e-mail válido." };
  }
  if (newPassword.length < 6) {
    return { ok: false, error: "A nova senha deve ter pelo menos 6 caracteres." };
  }
  const accounts = loadLocalAccounts(storage);
  const idx = accounts.findIndex((acc) => normalizeEmail(acc.email) === normalized);
  if (idx === -1) {
    return { ok: false, error: "Nenhuma conta local encontrada com este e-mail." };
  }
  const updated = [...accounts];
  updated[idx] = {
    ...updated[idx],
    passwordHash: hashPasswordLocal(normalized, newPassword),
  };
  saveLocalAccounts(updated, storage);
  return { ok: true };
}

export function createDemoSession(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): AuthSession {
  const session: AuthSession = {
    id: "usr_demo_orcaobras",
    name: "Eng. Visitante (Demo)",
    email: "demo@orcaobras.pro",
    company: "Construtora Demonstração",
    mode: "demo",
    createdAt: new Date().toISOString(),
  };
  saveAuthSession(session, storage);
  return session;
}

/**
 * Resolves the initial public/authenticated surface strictly gated by active AuthSession.
 * - Unauthenticated visitors ALWAYS land on "landing" (or "auth" if explicitly #login/#cadastro/?auth=1/?app=1).
 * - Legacy flags like orcaobras_entered_app_v1 NEVER bypass the auth gate.
 * - Authenticated users land on "app" unless explicitly requesting ?landing=1 / #landing.
 */
export function resolveAuthSurface(
  search: string,
  hash: string,
  session: AuthSession | null
): { surface: AuthSurface; authMode: AuthMode } {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const cleanHash = hash.toLowerCase().trim();

  if (params.get("landing") === "1" || cleanHash === "#landing" || cleanHash === "#/landing") {
    return { surface: "landing", authMode: "login" };
  }

  if (
    cleanHash === "#cadastro" ||
    cleanHash === "#/cadastro" ||
    cleanHash === "#register" ||
    params.get("auth") === "register"
  ) {
    return { surface: session ? "app" : "auth", authMode: "register" };
  }

  if (
    cleanHash === "#login" ||
    cleanHash === "#/login" ||
    cleanHash === "#entrar" ||
    params.get("auth") === "1" ||
    params.get("auth") === "login"
  ) {
    return { surface: session ? "app" : "auth", authMode: "login" };
  }

  if (params.get("app") === "1" || cleanHash === "#app" || cleanHash === "#/app") {
    return { surface: session ? "app" : "auth", authMode: "login" };
  }

  if (session) {
    return { surface: "app", authMode: "login" };
  }

  return { surface: "landing", authMode: "login" };
}

export function getUserInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "OO";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
