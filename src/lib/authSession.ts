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
export type AuthLinkAction = "accept-invite" | "reset-password" | "verify-email";

export interface ExtractedAuthLink {
  action: AuthLinkAction;
  token: string;
}

/**
 * B1: Extrai ações de e-mail / convite a partir da URL:
 * - #accept-invite=<token> ou ?invite=<token>
 * - #reset-password=<token>
 * - #verify-email=<token>
 */
export function extractAuthActionFromUrl(search: string, hash: string): ExtractedAuthLink | null {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const queryInvite = (params.get("invite") || "").trim();
  if (queryInvite) {
    return { action: "accept-invite", token: queryInvite };
  }

  const rawHash = (hash || "").trim();
  const patterns: Array<{ prefix: string; action: AuthLinkAction }> = [
    { prefix: "#accept-invite=", action: "accept-invite" },
    { prefix: "#reset-password=", action: "reset-password" },
    { prefix: "#verify-email=", action: "verify-email" },
  ];
  for (const { prefix, action } of patterns) {
    if (rawHash.toLowerCase().startsWith(prefix)) {
      const token = decodeURIComponent(rawHash.slice(prefix.length).split("&")[0]).trim();
      if (token) return { action, token };
    }
  }
  return null;
}

export function resolveAuthSurface(
  search: string,
  hash: string,
  session: AuthSession | null
): { surface: AuthSurface; authMode: AuthMode } {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const cleanHash = hash.toLowerCase().trim();

  // B1: Links de convite, verificação de e-mail e redefinição de senha sempre abrem a tela de autenticação
  if (extractAuthActionFromUrl(search, hash)) {
    return { surface: "auth", authMode: "login" };
  }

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

const PBKDF2_PREFIX = "pbkdf2_sha256";
const PBKDF2_ITERATIONS = 100_000;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(Math.floor(hex.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Hash seguro WebCrypto PBKDF2-SHA256 com salt aleatório por conta para modo local offline (A-SEC-007).
 */
export async function hashPasswordLocalSecure(
  password: string,
  saltHex?: string
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto SubtleCrypto indisponível neste ambiente.");
  }
  const saltBytes = saltHex
    ? hexToBytes(saltHex)
    : globalThis.crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = await subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: saltBytes as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    256
  );
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${bytesToHex(saltBytes)}$${bytesToHex(new Uint8Array(derived))}`;
}

export async function verifyPasswordLocalSecure(
  email: string,
  password: string,
  storedHash: string
): Promise<{ valid: boolean; needsMigration: boolean }> {
  if (storedHash.startsWith(`${PBKDF2_PREFIX}$`)) {
    const parts = storedHash.split("$");
    if (parts.length !== 4) return { valid: false, needsMigration: false };
    const [, iterStr, saltHex, expectedHex] = parts;
    const iterations = Number(iterStr);
    if (!Number.isFinite(iterations) || iterations < 10_000) {
      return { valid: false, needsMigration: false };
    }
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return { valid: false, needsMigration: false };
    const keyMaterial = await subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"]
    );
    const derived = await subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: hexToBytes(saltHex) as BufferSource,
        iterations,
        hash: "SHA-256",
      },
      keyMaterial,
      256
    );
    const actualHex = bytesToHex(new Uint8Array(derived));
    return { valid: constantTimeEqual(actualHex, expectedHex), needsMigration: false };
  }

  // Compatibilidade retroativa com hash legado FNV-1a (l1_...) -> marca para migração transparente
  const legacyExpected = hashPasswordLocal(email, password);
  return {
    valid: constantTimeEqual(storedHash, legacyExpected),
    needsMigration: true,
  };
}

export async function registerLocalAccountAsync(
  input: RegisterLocalInput,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): Promise<AuthResult> {
  const res = registerLocalAccount(input, storage);
  if (!res.ok) return res;
  const accounts = loadLocalAccounts(storage);
  const email = normalizeEmail(input.email);
  const secureHash = await hashPasswordLocalSecure(input.password);
  const updated = accounts.map((acc) =>
    normalizeEmail(acc.email) === email ? { ...acc, passwordHash: secureHash } : acc
  );
  saveLocalAccounts(updated, storage);
  return res;
}

export async function loginLocalAccountAsync(
  input: LoginLocalInput,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): Promise<AuthResult> {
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
  const check = await verifyPasswordLocalSecure(email, password, existing.passwordHash);
  if (!check.valid) {
    return { ok: false, error: "E-mail ou senha incorretos." };
  }
  if (check.needsMigration) {
    const upgraded = await hashPasswordLocalSecure(password);
    const updated = accounts.map((acc) =>
      acc.id === existing.id ? { ...acc, passwordHash: upgraded } : acc
    );
    saveLocalAccounts(updated, storage);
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
