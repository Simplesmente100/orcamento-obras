import React, { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { LandingView } from "./components/LandingView";
import { decodePortalSnapshot, extractPortalTokenFromHash, type ClientPortalSnapshot } from "./lib/clientPortal";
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

  useEffect(() => {
    const onHashChange = () => {
      const token = extractPortalTokenFromHash(window.location.hash);
      setPortalSnapshot(token ? decodePortalSnapshot(token) : null);
      if (extractAuthActionFromUrl(window.location.search, window.location.hash)) {
        setSurface("auth");
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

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
