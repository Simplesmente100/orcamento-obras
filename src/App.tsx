import React, { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { LandingView } from "./components/LandingView";
import {
  decodePortalSnapshot,
  extractCloudPortalTokenFromHash,
  extractPortalTokenFromHash,
  fetchCloudPortalSnapshot,
  type ClientPortalSnapshot,
} from "./lib/clientPortal";
import {
  extractAuthActionFromUrl,
  loadAuthSession,
  resolveAuthSurface,
  type AuthMode,
  type AuthSession,
  type AuthSurface,
} from "./lib/authSession";
import {
  applyThemeToDocument,
  cycleTheme,
  getStoredTheme,
  saveTheme,
  type ThemeMode,
} from "./lib/theme";

const AuthenticatedWorkspace = lazy(() =>
  import("./AuthenticatedWorkspace").then((m) => ({ default: m.AuthenticatedWorkspace }))
);

export default function App() {
  const [portalSnapshot, setPortalSnapshot] = useState<ClientPortalSnapshot | null>(() => {
    if (typeof window === "undefined") return null;
    const token = extractPortalTokenFromHash(window.location.hash);
    return token ? decodePortalSnapshot(token) : null;
  });

  const [cloudPortalToken, setCloudPortalToken] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return extractCloudPortalTokenFromHash(window.location.hash);
  });
  const [cloudPortalLoading, setCloudPortalLoading] = useState(false);
  const [cloudPortalNeedsPassword, setCloudPortalNeedsPassword] = useState(false);
  const [cloudPortalPassword, setCloudPortalPassword] = useState("");
  const [cloudPortalError, setCloudPortalError] = useState<string | null>(null);

  useEffect(() => {
    const onHashChange = () => {
      const token = extractPortalTokenFromHash(window.location.hash);
      setPortalSnapshot(token ? decodePortalSnapshot(token) : null);
      const cloudToken = extractCloudPortalTokenFromHash(window.location.hash);
      setCloudPortalToken(cloudToken);
      setCloudPortalNeedsPassword(false);
      setCloudPortalError(null);
      if (extractAuthActionFromUrl(window.location.search, window.location.hash)) {
        setSurface("auth");
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (!cloudPortalToken || portalSnapshot) return;
    let cancelled = false;
    setCloudPortalLoading(true);
    setCloudPortalError(null);
    fetchCloudPortalSnapshot(cloudPortalToken).then((res) => {
      if (cancelled) return;
      setCloudPortalLoading(false);
      if (res.status === "ok") {
        setPortalSnapshot(res.snapshot);
        setCloudPortalNeedsPassword(false);
      } else if (res.status === "password_required") {
        setCloudPortalNeedsPassword(true);
      } else {
        setCloudPortalError(res.detail);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [cloudPortalToken, portalSnapshot]);

  const handleSubmitCloudPortalPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cloudPortalToken || !cloudPortalPassword.trim()) return;
    setCloudPortalLoading(true);
    setCloudPortalError(null);
    const res = await fetchCloudPortalSnapshot(cloudPortalToken, cloudPortalPassword.trim());
    setCloudPortalLoading(false);
    if (res.status === "ok") {
      setPortalSnapshot(res.snapshot);
      setCloudPortalNeedsPassword(false);
      setCloudPortalPassword("");
    } else if (res.status === "password_required") {
      setCloudPortalNeedsPassword(true);
      setCloudPortalError(res.detail);
    } else {
      setCloudPortalError(res.detail);
    }
  };

  const [authSession, setAuthSession] = useState<AuthSession | null>(() => loadAuthSession());

  const initialResolved = useMemo(() => {
    if (typeof window === "undefined") {
      return { surface: "landing" as AuthSurface, authMode: "login" as AuthMode };
    }
    return resolveAuthSurface(window.location.search, window.location.hash, loadAuthSession());
  }, []);

  const [surface, setSurface] = useState<AuthSurface>(initialResolved.surface);
  const [authMode, setAuthMode] = useState<AuthMode>(initialResolved.authMode);
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getStoredTheme());

  useEffect(() => {
    applyThemeToDocument(themeMode);
    saveTheme(themeMode);

    if (themeMode !== "system" || typeof window === "undefined" || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => applyThemeToDocument("system", mq.matches);
    mq.addEventListener?.("change", listener);
    return () => mq.removeEventListener?.("change", listener);
  }, [themeMode]);

  const handleCycleTheme = () => setThemeMode((prev) => cycleTheme(prev));

  const handleExitPortal = () => {
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    setPortalSnapshot(null);
    setCloudPortalToken(null);
    setCloudPortalNeedsPassword(false);
    setCloudPortalError(null);
    setSurface(authSession ? "app" : "landing");
  };

  const handleOpenAuth = (mode: AuthMode) => {
    setAuthMode(mode);
    setSurface("auth");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleAuthenticated = (session: AuthSession) => {
    setAuthSession(session);
    setSurface("app");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleGoToLanding = () => {
    setSurface("landing");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleLoggedOut = () => {
    setAuthSession(null);
    setSurface("landing");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  // Cloud Portal Token gate (loading, password prompt, or error)
  if (cloudPortalToken && !portalSnapshot) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-6 shadow-xl">
          <h1 className="text-lg font-semibold text-white">Portal do Cliente — OrçaObras Pro</h1>
          {cloudPortalLoading && (
            <p className="mt-3 text-sm text-slate-300">Carregando dados do portal...</p>
          )}
          {!cloudPortalLoading && cloudPortalNeedsPassword && (
            <form onSubmit={handleSubmitCloudPortalPassword} className="mt-4 space-y-3">
              <p className="text-sm text-slate-300">
                Este link está protegido por senha. Digite a senha fornecida pelo responsável técnico.
              </p>
              <input
                type="password"
                value={cloudPortalPassword}
                onChange={(e) => setCloudPortalPassword(e.target.value)}
                placeholder="Senha do portal"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
                autoFocus
              />
              {cloudPortalError && <p className="text-xs text-rose-400">{cloudPortalError}</p>}
              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleExitPortal}
                  className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Voltar
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  Abrir Portal
                </button>
              </div>
            </form>
          )}
          {!cloudPortalLoading && !cloudPortalNeedsPassword && cloudPortalError && (
            <div className="mt-4 space-y-3">
              <p className="text-sm text-rose-400">{cloudPortalError}</p>
              <button
                type="button"
                onClick={handleExitPortal}
                className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800"
              >
                Voltar à página inicial
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Fast public Landing path — zero AppProvider / Dashboard / seed overhead
  if (!portalSnapshot && (surface === "landing" || (surface !== "auth" && !authSession))) {
    return (
      <LandingView
        onOpenAuth={handleOpenAuth}
        onEnterAppIfAuthenticated={authSession ? () => setSurface("app") : undefined}
        themeMode={themeMode}
        onCycleTheme={handleCycleTheme}
      />
    );
  }

  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-300 text-sm">Carregando OrçaObras Pro...</div>}>
      <AuthenticatedWorkspace
        surface={surface}
        authMode={authMode}
        authSession={authSession}
        portalSnapshot={portalSnapshot}
        themeMode={themeMode}
        onCycleTheme={handleCycleTheme}
        onGoToLanding={handleGoToLanding}
        onAuthenticated={handleAuthenticated}
        onLoggedOut={handleLoggedOut}
        onExitPortal={handleExitPortal}
      />
    </Suspense>
  );
}
