import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Lock,
  Mail,
  Monitor,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
  User,
  WifiOff,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import {
  createDemoSession,
  loginLocalAccount,
  registerLocalAccount,
  resetLocalPassword,
  saveAuthSession,
  type AuthMode,
  type AuthSession,
} from "../lib/authSession";
import { forgotPassword } from "../lib/cloudApi";
import { loginCloudAccount, registerCloudAccount } from "../lib/saasApi";
import type { ThemeMode } from "../lib/theme";
import { getThemeLabel } from "../lib/theme";
import { BrandLogo } from "./BrandLogo";

interface AuthViewProps {
  initialMode: AuthMode;
  themeMode: ThemeMode;
  onCycleTheme: () => void;
  onBackToLanding: () => void;
  onAuthenticated: (session: AuthSession) => void;
}

type InternalTab = "login" | "register" | "forgot";

export const AuthView: React.FC<AuthViewProps> = ({
  initialMode,
  themeMode,
  onCycleTheme,
  onBackToLanding,
  onAuthenticated,
}) => {
  const { apiConfig, setCloudSession } = useApp();
  const [tab, setTab] = useState<InternalTab>(initialMode);

  // Form fields
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  // UI state
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    setTab(initialMode);
    setError(null);
    setInfo(null);
  }, [initialMode]);

  const cloudUrl = (apiConfig?.baseUrl ?? "").trim();
  const hasCloudApi = Boolean(apiConfig?.enabled && cloudUrl.length > 0);
  const ThemeIcon = themeMode === "dark" ? Moon : themeMode === "system" ? Monitor : Sun;

  const switchTab = (next: InternalTab) => {
    setTab(next);
    setError(null);
    setInfo(null);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);

    try {
      if (hasCloudApi) {
        try {
          const cloudSession = await loginCloudAccount(cloudUrl, {
            email: email.trim().toLowerCase(),
            password,
          });
          setCloudSession(cloudSession);
          const session: AuthSession = {
            id: cloudSession.userId,
            name: cloudSession.fullName || cloudSession.email,
            email: cloudSession.email,
            company: cloudSession.organizationName,
            mode: "cloud",
            accessToken: cloudSession.accessToken,
            createdAt: new Date().toISOString(),
          };
          saveAuthSession(session);
          onAuthenticated(session);
          return;
        } catch (cloudErr) {
          const msg = cloudErr instanceof Error ? cloudErr.message : "Servidor em nuvem indisponível.";
          const localAttempt = loginLocalAccount({ email, password });
          if (localAttempt.ok && localAttempt.session) {
            onAuthenticated(localAttempt.session);
            return;
          }
          setError(`Não foi possível autenticar na nuvem (${msg}). Verifique suas credenciais ou use a conta demonstração.`);
          return;
        }
      }

      const res = loginLocalAccount({ email, password });
      if (!res.ok || !res.session) {
        setError(res.error ?? "Não foi possível entrar.");
        return;
      }
      onAuthenticated(res.session);
    } finally {
      setLoading(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);

    try {
      if (hasCloudApi) {
        try {
          const cloudSession = await registerCloudAccount(cloudUrl, {
            email: email.trim().toLowerCase(),
            password,
            fullName: name.trim(),
            organizationName: company.trim() || `Escritório ${name.trim()}`,
          });
          setCloudSession(cloudSession);
          const session: AuthSession = {
            id: cloudSession.userId,
            name: cloudSession.fullName || name.trim(),
            email: cloudSession.email,
            company: cloudSession.organizationName,
            mode: "cloud",
            accessToken: cloudSession.accessToken,
            createdAt: new Date().toISOString(),
          };
          saveAuthSession(session);
          onAuthenticated(session);
          return;
        } catch (cloudErr) {
          const msg = cloudErr instanceof Error ? cloudErr.message : "Falha ao conectar na nuvem.";
          // Fallback seamlessly to local registration if cloud server is unreachable
          const localRes = registerLocalAccount({
            name,
            email,
            password,
            company,
          });
          if (localRes.ok && localRes.session) {
            onAuthenticated(localRes.session);
            return;
          }
          setError(localRes.error ?? msg);
          return;
        }
      }

      const res = registerLocalAccount({
        name,
        email,
        password,
        company,
      });
      if (!res.ok || !res.session) {
        setError(res.error ?? "Não foi possível criar a conta.");
        return;
      }
      onAuthenticated(res.session);
    } finally {
      setLoading(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);

    try {
      if (hasCloudApi) {
        await forgotPassword(cloudUrl, email);
        setInfo("Se o e-mail estiver cadastrado na nuvem, enviamos as instruções de recuperação.");
        return;
      }

      const res = resetLocalPassword(email, newPassword);
      if (!res.ok) {
        setError(res.error ?? "Não foi possível redefinir a senha local.");
        return;
      }
      setInfo("Senha local atualizada com sucesso! Agora você já pode entrar.");
      setNewPassword("");
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao processar recuperação de senha.");
    } finally {
      setLoading(false);
    }
  };

  const handleDemoAccess = () => {
    const session = createDemoSession();
    onAuthenticated(session);
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 lg:grid lg:grid-cols-12">
      {/* Left Architectural Branding Panel (Desktop) */}
      <aside className="relative hidden overflow-hidden bg-slate-950 p-10 text-white lg:col-span-5 lg:flex lg:flex-col lg:justify-between xl:p-14">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,_rgba(37,99,235,0.28),_transparent_58%)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              "linear-gradient(to right, #94a3b8 1px, transparent 1px), linear-gradient(to bottom, #94a3b8 1px, transparent 1px)",
            backgroundSize: "40px 40px",
          }}
        />

        <div className="relative z-10">
          <button
            type="button"
            onClick={onBackToLanding}
            className="text-left focus:outline-none"
            aria-label="Voltar para a página inicial"
          >
            <BrandLogo variant="dark" size="lg" showSubtitle subtitle="Engenharia de Custos • Multi-Bases" />
          </button>

          <div className="mt-14 max-w-md">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900/90 px-3 py-1 text-xs font-medium text-amber-300">
              <Sparkles className="h-3.5 w-3.5" />
              Plataforma completa de engenharia
            </span>
            <h1 className="mt-5 text-3xl font-extrabold leading-tight tracking-tight text-white">
              Engenharia de custos sob controle, do orçamento à medição final.
            </h1>
            <p className="mt-4 text-sm leading-relaxed text-slate-400">
              Entre para acessar suas obras, planilhas EAP, orçamento paramétrico CUB, Valor Agregado (EVM) e Portal do Cliente.
            </p>
          </div>

          <ul className="mt-10 space-y-4 text-sm text-slate-300">
            <li className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-blue-400 ring-1 ring-slate-800">
                <Layers className="h-4 w-4" />
              </span>
              <div>
                <div className="font-semibold text-white">Bases SINAPI, SEINFRA &amp; BDI TCU</div>
                <div className="text-xs text-slate-400">Cálculo exato em Decimal.js e auditoria pré-licitação.</div>
              </div>
            </li>
            <li className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-emerald-400 ring-1 ring-slate-800">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <div>
                <div className="font-semibold text-white">Gantt CPM, EVM &amp; Lei 14.133</div>
                <div className="text-xs text-slate-400">Controle físico-financeiro e mapa comparativo de propostas.</div>
              </div>
            </li>
            <li className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-amber-400 ring-1 ring-slate-800">
                <WifiOff className="h-4 w-4" />
              </span>
              <div>
                <div className="font-semibold text-white">100% Offline em Obra &amp; Nuvem</div>
                <div className="text-xs text-slate-400">Seus orçamentos ficam salvos com segurança no navegador ou API.</div>
              </div>
            </li>
          </ul>
        </div>

        <div className="relative z-10 border-t border-slate-800/80 pt-5 text-xs text-slate-500">
          © {new Date().getFullYear()} OrçaObras Pro • Padrão CAIXA / TCU 2622/2013
        </div>
      </aside>

      {/* Right Auth Card Panel */}
      <main className="flex min-h-screen flex-col lg:col-span-7">
        {/* Top bar */}
        <div className="flex items-center justify-between px-4 py-4 sm:px-8">
          <button
            type="button"
            onClick={onBackToLanding}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Voltar para o início</span>
          </button>

          <div className="flex items-center gap-2">
            <div className="lg:hidden">
              <BrandLogo size="sm" variant="auto" compact />
            </div>
            <button
              type="button"
              onClick={onCycleTheme}
              title={`Alternar tema (${getThemeLabel(themeMode)})`}
              aria-label="Alternar tema"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <ThemeIcon className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Centered Card */}
        <div className="flex flex-1 items-center justify-center px-4 pb-12 pt-4 sm:px-8">
          <div className="w-full max-w-md">
            <div className="rounded-2xl border border-slate-200/90 bg-white p-6 shadow-xl shadow-slate-900/5 dark:border-slate-800 dark:bg-slate-900 sm:p-8">
              {/* Segmented Tabs */}
              {tab !== "forgot" ? (
                <div className="grid grid-cols-2 rounded-xl bg-slate-100 p-1 dark:bg-slate-950">
                  <button
                    type="button"
                    onClick={() => switchTab("login")}
                    className={`rounded-lg py-2 text-sm font-semibold transition-all ${
                      tab === "login"
                        ? "bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                    }`}
                  >
                    Entrar
                  </button>
                  <button
                    type="button"
                    onClick={() => switchTab("register")}
                    className={`rounded-lg py-2 text-sm font-semibold transition-all ${
                      tab === "register"
                        ? "bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                    }`}
                  >
                    Criar conta
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white">Recuperar senha</h2>
                  <button
                    type="button"
                    onClick={() => switchTab("login")}
                    className="text-xs font-semibold text-brand-600 hover:underline dark:text-blue-400"
                  >
                    Voltar ao login
                  </button>
                </div>
              )}

              <div className="mt-6">
                {tab === "login" && (
                  <>
                    <h2 className="text-xl font-bold tracking-tight text-slate-950 dark:text-white">
                      Acesse sua conta
                    </h2>
                    <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                      Entre para abrir seus orçamentos, cronogramas e medições.
                    </p>
                  </>
                )}
                {tab === "register" && (
                  <>
                    <h2 className="text-xl font-bold tracking-tight text-slate-950 dark:text-white">
                      Crie sua conta gratuita
                    </h2>
                    <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                      Configure seu acesso em segundos — sem cartão de crédito.
                    </p>
                  </>
                )}
                {tab === "forgot" && (
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    {hasCloudApi
                      ? "Informe seu e-mail para receber o link de redefinição da conta em nuvem."
                      : "No modo local do navegador, informe seu e-mail cadastrado e defina uma nova senha."}
                  </p>
                )}
              </div>

              {error && (
                <div
                  role="alert"
                  className="mt-5 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {info && (
                <div
                  role="status"
                  className="mt-5 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300"
                >
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{info}</span>
                </div>
              )}

              {/* LOGIN FORM */}
              {tab === "login" && (
                <form onSubmit={handleLoginSubmit} className="mt-5 space-y-4">
                  <div>
                    <label htmlFor="auth-login-email" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      E-mail profissional
                    </label>
                    <div className="relative mt-1.5">
                      <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="auth-login-email"
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="engenharia@construtora.com.br"
                        className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label htmlFor="auth-login-password" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Senha
                      </label>
                      <button
                        type="button"
                        onClick={() => switchTab("forgot")}
                        className="text-xs font-semibold text-brand-600 hover:underline dark:text-blue-400"
                      >
                        Esqueci minha senha
                      </button>
                    </div>
                    <div className="relative mt-1.5">
                      <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="auth-login-password"
                        type={showPassword ? "text" : "password"}
                        required
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-700 disabled:opacity-60"
                  >
                    <span>{loading ? "Entrando..." : "Entrar na plataforma"}</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </form>
              )}

              {/* REGISTER FORM */}
              {tab === "register" && (
                <form onSubmit={handleRegisterSubmit} className="mt-5 space-y-3.5">
                  <div>
                    <label htmlFor="auth-reg-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Nome completo
                    </label>
                    <div className="relative mt-1">
                      <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="auth-reg-name"
                        type="text"
                        required
                        autoComplete="name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Eng. Lucas Moreira"
                        className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="auth-reg-email" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      E-mail profissional
                    </label>
                    <div className="relative mt-1">
                      <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="auth-reg-email"
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="engenharia@construtora.com.br"
                        className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="auth-reg-company" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Empresa ou CREA/CAU <span className="font-normal text-slate-400">(opcional)</span>
                    </label>
                    <div className="relative mt-1">
                      <Building2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="auth-reg-company"
                        type="text"
                        autoComplete="organization"
                        value={company}
                        onChange={(e) => setCompany(e.target.value)}
                        placeholder="Construtora Horizonte • CREA-CE"
                        className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="auth-reg-password" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Senha <span className="font-normal text-slate-400">(mín. 6 caracteres)</span>
                    </label>
                    <div className="relative mt-1">
                      <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="auth-reg-password"
                        type={showPassword ? "text" : "password"}
                        required
                        minLength={6}
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Crie uma senha segura"
                        className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-700 disabled:opacity-60"
                  >
                    <span>{loading ? "Criando conta..." : "Criar conta gratuita"}</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </form>
              )}

              {/* FORGOT PASSWORD FORM */}
              {tab === "forgot" && (
                <form onSubmit={handleForgotSubmit} className="mt-5 space-y-4">
                  <div>
                    <label htmlFor="auth-forgot-email" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      E-mail cadastrado
                    </label>
                    <div className="relative mt-1.5">
                      <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="auth-forgot-email"
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="engenharia@construtora.com.br"
                        className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  </div>

                  {!hasCloudApi && (
                    <div>
                      <label htmlFor="auth-forgot-newpass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Nova senha local
                      </label>
                      <div className="relative mt-1.5">
                        <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                        <input
                          id="auth-forgot-newpass"
                          type={showPassword ? "text" : "password"}
                          required
                          minLength={6}
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="Mínimo 6 caracteres"
                          className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                        />
                      </div>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={loading}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-700 disabled:opacity-60"
                  >
                    <span>
                      {loading
                        ? "Processando..."
                        : hasCloudApi
                        ? "Enviar instruções"
                        : "Redefinir senha"}
                    </span>
                  </button>
                </form>
              )}

              {/* Divider + Subtle 1-Click Demo Access */}
              <div className="relative my-6">
                <div className="absolute inset-0 flex items-center" aria-hidden="true">
                  <div className="w-full border-t border-slate-200 dark:border-slate-800" />
                </div>
                <div className="relative flex justify-center text-xs">
                  <span className="bg-white px-2.5 text-slate-400 dark:bg-slate-900">ou</span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleDemoAccess}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-950 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                <span>Acessar conta demonstração</span>
              </button>

              <p className="mt-4 text-center text-[11px] text-slate-400 dark:text-slate-500">
                {hasCloudApi
                  ? `Conectado à API em nuvem (${cloudUrl})`
                  : "Modo local seguro — seus orçamentos permanecem no IndexedDB deste navegador."}
              </p>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
