export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "orcaobras_theme_v1";

export function isValidThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

export function getStoredTheme(storage?: Pick<Storage, "getItem"> | null): ThemeMode {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    const raw = store?.getItem(THEME_STORAGE_KEY);
    if (isValidThemeMode(raw)) return raw;
  } catch {
    // ignore storage restrictions
  }
  return "light";
}

export function saveTheme(mode: ThemeMode, storage?: Pick<Storage, "setItem"> | null): void {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    store?.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // ignore storage restrictions
  }
}

export function getSystemPrefersDark(): boolean {
  try {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
  } catch {
    // ignore
  }
  return false;
}

export function resolveTheme(mode: ThemeMode, prefersDark?: boolean): ResolvedTheme {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  const systemDark = prefersDark ?? getSystemPrefersDark();
  return systemDark ? "dark" : "light";
}

export function applyThemeToDocument(mode: ThemeMode, prefersDark?: boolean): ResolvedTheme {
  const resolved = resolveTheme(mode, prefersDark);
  try {
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.classList.toggle("dark", resolved === "dark");
      document.documentElement.dataset.theme = resolved;
    }
  } catch {
    // ignore
  }
  return resolved;
}

export function cycleTheme(current: ThemeMode): ThemeMode {
  if (current === "light") return "dark";
  if (current === "dark") return "system";
  return "light";
}

export function getThemeLabel(mode: ThemeMode): string {
  switch (mode) {
    case "light":
      return "Modo Claro";
    case "dark":
      return "Modo Escuro";
    case "system":
      return "Sistema";
  }
}
