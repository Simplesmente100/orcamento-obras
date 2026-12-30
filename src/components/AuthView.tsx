import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  CreditCard,
  Eye,
  EyeOff,
  FileBadge2,
  KeyRound,
  Layers,
  Lock,
  Mail,
  Monitor,
  Moon,
  Phone,
  ShieldCheck,
  Sun,
  User,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import {
  extractAuthActionFromUrl,
  getInMemoryAccessToken,
  LOCAL_OFFLINE_AUTH_NOTICE,
  loginLocalAccount,
  resetLocalPassword,
  saveAuthSession,
  type AuthMode,
  type AuthSession,
} from "../lib/authSession";
import {
  computeDeviceFingerprint,
  detectCardBrand,
  formatBrazilPhone,
  formatCardExpiry,
  formatCardNumber,
  formatCpf,
  isKnownTestCard,
  isLuhnValid,
  isValidBrazilPhone,
  isValidCpf,
  parseCardExpiry,
  validateReliableEmail,
} from "../lib/antifraud";
import { acceptOrgInvite, forgotPassword, resetPassword, verifyEmailToken } from "../lib/cloudApi";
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

type InternalTab = "login" | "register" | "forgot" | "reset" | "verify" | "invite";

const BRAND_LABELS: Record<string, string> = {
  visa: "VISA",
  mastercard: "MASTERCARD",
  elo: "ELO",
  amex: "AMEX",
  hipercard: "HIPERCARD",
  diners: "DINERS",
  discover: "DISCOVER",
};

export const AuthView: React.FC<AuthViewProps> = ({
  initialMode,
  themeMode,
  onCycleTheme,
  onBackToLanding,
  onAuthenticated,
}) => {
  const { apiConfig, setCloudSession, prepareLocalDataBeforeOrganizationChange } = useApp();
  const initialUrlAction = useMemo(
    () => (typeof window !== "undefined" ? extractAuthActionFromUrl(window.location.search, window.location.hash) : null),
    []
  );
  const [tab, setTab] = useState<InternalTab>(() => {
    if (initialUrlAction?.action === "accept-invite") return "invite";
    if (initialUrlAction?.action === "reset-password") return "reset";
    if (initialUrlAction?.action === "verify-email") return "verify";
    return initialMode;
  });
  const [actionToken, setActionToken] = useState<string>(() => initialUrlAction?.token ?? "");

  // Common + Register form fields
  const [name, setName] = useState("");
  const [company, setCompany] = useState("");
  const [email, setEmail] = useState("");
  const [cpf, setCpf] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  // Credit Card (trial validation — PCI-safe, never stored locally)
  const [cardHolderName, setCardHolderName] = useState("");
  const [cardNumber, setCardNumber] = useState("");
  const [cardExpiry, setCardExpiry] = useState("");
  const [cardCvv, setCardCvv] = useState("");

  // UI state
  const [loading, setLoading] = useState(false);
  const [emailProviderUnconfigured, setEmailProviderUnconfigured] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const linkAction = extractAuthActionFromUrl(window.location.search, window.location.hash);
      if (linkAction) {
        setActionToken(linkAction.token);
        setTab(
          linkAction.action === "accept-invite"
            ? "invite"
            : linkAction.action === "reset-password"
            ? "reset"
            : "verify"
        );
        setError(null);
        setInfo(null);
        return;
      }
    }
    setTab(initialMode);
    setError(null);
    setInfo(null);
  }, [initialMode]);

  const cloudUrl = (apiConfig?.baseUrl ?? "").trim();
  const hasCloudApi = Boolean(apiConfig?.enabled && cloudUrl.length > 0);
  const ThemeIcon = themeMode === "dark" ? Moon : themeMode === "system" ? Monitor : Sun;

  const cpfDigits = cpf.replace(/\D+/g, "");
  const cpfValid = cpfDigits.length === 11 && isValidCpf(cpf);
  const phoneDigits = phone.replace(/\D+/g, "");
  const phoneValid = (phoneDigits.length === 10 || phoneDigits.length === 11) && isValidBrazilPhone(phone);
  const cardBrand = useMemo(() => detectCardBrand(cardNumber), [cardNumber]);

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
          setCardNumber("");
      setCardCvv("");
          const pendingInvite = (() => {
            try {
              return sessionStorage.getItem("orcaobras_pending_invite_token");
            } catch {
              return null;
            }
          })();
          if (pendingInvite) {
            window.location.hash = `#accept-invite=${encodeURIComponent(pendingInvite)}`;
            setActionToken(pendingInvite);
            setTab("invite");
            setInfo("Conta conectada. Confirme o aceite do convite.");
            return;
          }
      onAuthenticated(session);
          return;
        } catch (cloudErr) {
          const msg = cloudErr instanceof Error ? cloudErr.message : "Credenciais inválidas ou servidor indisponível.";
          setError(msg);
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

    // Validações imediatas no cliente (espelham o backend antifraude)
    if (name.trim().length < 2) {
      setError("Informe seu nome completo.");
      return;
    }
    if (company.trim().length < 2) {
      setError("Informe o nome da sua empresa ou construtora.");
      return;
    }
    const emailCheck = validateReliableEmail(email);
    if (!emailCheck.ok) {
      setError(emailCheck.error ?? "Informe um e-mail confiável válido.");
      return;
    }
    if (!isValidCpf(cpf)) {
      setError("CPF inválido. Verifique os 11 dígitos informados.");
      return;
    }
    if (!isValidBrazilPhone(phone)) {
      setError("Telefone inválido. Informe DDD + número brasileiro válido.");
      return;
    }
    if (password.length < 6) {
      setError("A senha deve ter pelo menos 6 caracteres.");
      return;
    }
    if (cardHolderName.trim().split(/\s+/).length < 2) {
      setError("Informe o nome completo do titular impresso no cartão.");
      return;
    }
    if (!cardBrand || !isLuhnValid(cardNumber)) {
      setError("Número de cartão de crédito inválido ou bandeira não reconhecida.");
      return;
    }
    if (isKnownTestCard(cardNumber)) {
      setError("Cartão recusado: identificamos um cartão de teste ou gerado artificialmente. Use um cartão real.");
      return;
    }
    const parsedExp = parseCardExpiry(cardExpiry);
    if (!parsedExp) {
      setError("Informe a validade do cartão no formato MM/AA.");
      return;
    }
    const now = new Date();
    if (parsedExp.year < now.getFullYear() || (parsedExp.year === now.getFullYear() && parsedExp.month < now.getMonth() + 1)) {
      setError("Cartão vencido. Informe um cartão dentro da validade.");
      return;
    }
    const cleanCvv = cardCvv.replace(/\D+/g, "");
    const expectedCvv = cardBrand === "amex" ? 4 : 3;
    if (cleanCvv.length !== expectedCvv || /^0+$/.test(cleanCvv)) {
      setError(`CVV inválido (${expectedCvv} dígitos obrigatórios).`);
      return;
    }

    if (!hasCloudApi) {
      setError("A validação antifraude do teste grátis de 7 dias requer conexão com a API em nuvem.");
      return;
    }

    setLoading(true);
    try {
      const cloudSession = await registerCloudAccount(cloudUrl, {
        email: email.trim().toLowerCase(),
        password,
        fullName: name.trim(),
        organizationName: company.trim(),
        cpf: cpf.trim(),
        phone: phone.trim(),
        cardHolderName: cardHolderName.trim(),
        cardNumber: cardNumber.replace(/\D+/g, ""),
        cardExpMonth: parsedExp.month,
        cardExpYear: parsedExp.year,
        cardCvv: cleanCvv,
        deviceFingerprint: computeDeviceFingerprint(),
      });

      // Limpa dados sensíveis do cartão da memória do formulário imediatamente
      setCardNumber("");
      setCardCvv("");
      setCardExpiry("");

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
      const pendingInvite = (() => {
        try {
          return sessionStorage.getItem("orcaobras_pending_invite_token");
        } catch {
          return null;
        }
      })();
      if (pendingInvite) {
        window.location.hash = `#accept-invite=${encodeURIComponent(pendingInvite)}`;
        setActionToken(pendingInvite);
        setTab("invite");
        setInfo("Conta criada. Confirme o aceite do convite.");
        return;
      }
      onAuthenticated(session);
    } catch (cloudErr) {
      const msg = cloudErr instanceof Error ? cloudErr.message : "Não foi possível concluir o cadastro.";
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (tab !== "forgot" || !hasCloudApi) return;
    let cancelled = false;
    fetch(`${cloudUrl.replace(/\/+$/, "")}/api/health`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const prov = String(data.email_provider ?? "").toLowerCase();
        setEmailProviderUnconfigured(!prov || prov === "dev" || prov === "console" || prov === "mock");
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [tab, hasCloudApi, cloudUrl]);

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);

    try {
      if (hasCloudApi) {
        if (!email.trim()) {
          setError("Informe seu e-mail para continuar.");
          return;
        }
        await forgotPassword(cloudUrl, email);
        if (emailProviderUnconfigured) {
          setInfo(null);
          setError("O envio de e-mail de recuperação não está configurado neste servidor. Contate o administrador.");
        } else {
          setInfo("Se o e-mail estiver cadastrado na nuvem, enviamos as instruções de recuperação.");
        }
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

  const clearAuthUrlParams = () => {
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", window.location.pathname);
    }
  };

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    if (!hasCloudApi) {
      setError("Conecte à API em nuvem para redefinir a senha com token.");
      return;
    }
    if (!actionToken.trim() || newPassword.length < 6) {
      setError("Informe o token de recuperação e a nova senha (mínimo 6 caracteres).");
      return;
    }
    setLoading(true);
    try {
      const res = await resetPassword(cloudUrl, actionToken.trim(), newPassword);
      setInfo(res.message || "Senha redefinida com sucesso! Agora faça login com a nova senha.");
      setActionToken("");
      setNewPassword("");
      clearAuthUrlParams();
      setTab("login");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível redefinir a senha.");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    if (!hasCloudApi) {
      setError("Conecte à API em nuvem para verificar seu e-mail.");
      return;
    }
    if (!actionToken.trim()) {
      setError("Informe o token de verificação enviado por e-mail.");
      return;
    }
    setLoading(true);
    try {
      const res = await verifyEmailToken(cloudUrl, actionToken.trim());
      setInfo(res.message || "E-mail verificado com sucesso! Você já pode entrar na sua conta.");
      setActionToken("");
      clearAuthUrlParams();
      setTab("login");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível verificar o e-mail.");
    } finally {
      setLoading(false);
    }
  };

  const handleAcceptInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    if (!hasCloudApi) {
      setError("Conecte à API em nuvem para aceitar o convite da equipe.");
      return;
    }
    if (!actionToken.trim()) {
      setError("Informe o código do convite recebido.");
      return;
    }
    const currentToken = getInMemoryAccessToken();
    if (!currentToken) {
      try {
        sessionStorage.setItem("orcaobras_pending_invite_token", actionToken.trim());
      } catch {
        // ignore
      }
      setError("Entre na conta do e-mail convidado para aceitar este convite. O link sozinho não abre a sessão.");
      return;
    }
    setLoading(true);
    try {
      await prepareLocalDataBeforeOrganizationChange();
      const res = await acceptOrgInvite(cloudUrl, {
        token: actionToken.trim(),
        accessToken: currentToken,
      });
      setCloudSession({
        accessToken: res.access_token,
        refreshToken: res.refresh_token || "",
        userId: res.user.id,
        email: res.user.email,
        fullName: res.user.full_name,
        organizationId: res.organization.id,
        organizationName: res.organization.name,
        role: res.role,
        planKey: (res.organization.plan_key as "PREMIUM") || "PREMIUM",
        subscriptionStatus: res.organization.subscription_status as "TRIALING" | "ACTIVE" | "PAST_DUE" | "CANCELED",
      });
      const session: AuthSession = {
        id: res.user.id,
        name: res.user.full_name || res.user.email,
        email: res.user.email,
        company: res.organization.name,
        mode: "cloud",
        accessToken: res.access_token,
        createdAt: new Date().toISOString(),
      };
      saveAuthSession(session);
      try {
        sessionStorage.removeItem("orcaobras_pending_invite_token");
      } catch {
        // ignore
      }
      clearAuthUrlParams();
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível aceitar o convite.");
    } finally {
      setLoading(false);
    }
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
              <ShieldCheck className="h-3.5 w-3.5" />
              7 dias grátis • Acesso total Premium
            </span>
            <h1 className="mt-5 text-3xl font-bold leading-tight tracking-tight text-white">
              Orçamentos oficiais SINAPI 27 UFs com precisão de engenharia.
            </h1>
            <p className="mt-4 text-sm leading-relaxed text-slate-300">
              Teste todos os recursos do plano Premium por 7 dias sem cobrança hoje. Após o período de teste, continue com a assinatura Premium.
            </p>
          </div>

          <ul className="mt-10 space-y-3.5 text-sm text-slate-300">
            {[
              "Base real SINAPI 2026-11 nas 27 UFs (5.038 insumos e 10.757 composições)",
              "BDI TCU (Acórdão 2622/2013), Encargos Sociais, Curva ABC e EAP",
              "Validação antifraude PCI-DSS: R$ 0,00 hoje e nenhum número de cartão salvo",
              "Importação BIM/IFC, Gantt CPM, RDO, Medições e Relatórios PDF/Excel",
            ].map((item) => (
              <li key={item} className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="relative z-10 flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4 text-xs text-slate-300">
          <Layers className="h-5 w-5 shrink-0 text-brand-400" />
          <div>
            <p className="font-semibold text-white">Proteção antifraude de 12 meses</p>
            <p className="mt-0.5 text-slate-400">
              1 teste grátis por pessoa/empresa a cada 12 meses, protegido por fingerprint criptográfico seguro.
            </p>
          </div>
        </div>
      </aside>

      {/* Right Auth Column */}
      <main className="flex min-h-screen flex-col justify-between px-4 py-6 sm:px-8 lg:col-span-7 lg:px-12">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onBackToLanding}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Voltar ao início</span>
          </button>

          <button
            type="button"
            onClick={onCycleTheme}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
            title={`Tema atual: ${getThemeLabel(themeMode)}`}
          >
            <ThemeIcon className="h-3.5 w-3.5" />
            <span>{getThemeLabel(themeMode)}</span>
          </button>
        </div>

        <div className="mx-auto my-6 w-full max-w-lg">
          <div className="mb-5 flex justify-center lg:hidden">
            <BrandLogo size="md" showSubtitle subtitle="OrçaObras Pro • SINAPI 27 UFs" />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-8">
            {/* Tabs */}
            <div className="grid grid-cols-2 rounded-xl bg-slate-100 p-1 text-xs font-semibold dark:bg-slate-950">
              <button
                type="button"
                onClick={() => switchTab("login")}
                className={`rounded-lg py-2.5 transition-all ${
                  tab === "login"
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white"
                    : "text-slate-700 hover:text-slate-900 dark:text-slate-300"
                }`}
              >
                Entrar
              </button>
              <button
                type="button"
                onClick={() => switchTab("register")}
                className={`rounded-lg py-2.5 transition-all ${
                  tab === "register"
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white"
                    : "text-slate-700 hover:text-slate-900 dark:text-slate-300"
                }`}
              >
                Criar conta (7 dias grátis)
              </button>
            </div>

            {error && (
              <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {info && (
              <div className="mt-4 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{info}</span>
              </div>
            )}

            {/* LOGIN FORM */}
            {tab === "login" && (
              <form onSubmit={handleLoginSubmit} noValidate className="mt-5 space-y-4">
                <div>
                  <label htmlFor="auth-login-email" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    E-mail
                  </label>
                  <div className="relative mt-1.5">
                    <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="auth-login-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="engenharia@construtora.com.br"
                      className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="auth-login-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Senha
                    </label>
                    <button
                      type="button"
                      onClick={() => switchTab("forgot")}
                      className="text-xs font-medium text-brand-600 hover:underline dark:text-brand-400"
                    >
                      Esqueci minha senha
                    </button>
                  </div>
                  <div className="relative mt-1.5">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="auth-login-pass"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Sua senha"
                      className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-600 hover:text-slate-800"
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
                  <span>{loading ? "Entrando..." : "Entrar na minha conta"}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>
            )}

            {/* REGISTER FORM (7-DAY TRIAL + ANTIFRAUD) */}
            {tab === "register" && (
              <form onSubmit={handleRegisterSubmit} noValidate className="mt-5 space-y-3.5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="auth-reg-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Nome completo *
                    </label>
                    <div className="relative mt-1">
                      <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="auth-reg-name"
                        type="text"
                        autoComplete="name"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="João da Silva"
                        className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="auth-reg-company" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Empresa / Construtora *
                    </label>
                    <div className="relative mt-1">
                      <Building2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="auth-reg-company"
                        type="text"
                        autoComplete="organization"
                        required
                        value={company}
                        onChange={(e) => setCompany(e.target.value)}
                        placeholder="Construtora Horizonte"
                        className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="auth-reg-email" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    E-mail confiável *
                  </label>
                  <div className="relative mt-1">
                    <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="auth-reg-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="nome@gmail.com ou engenharia@empresa.com.br"
                      className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    E-mails temporários são bloqueados; variações com pontos, +alias ou subdomínios contam como o mesmo e-mail.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <div className="flex items-center justify-between">
                      <label htmlFor="auth-reg-cpf" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        CPF *
                      </label>
                      {cpfDigits.length === 11 && (
                        <span className={`text-[10px] font-semibold ${cpfValid ? "text-emerald-600" : "text-red-500"}`}>
                          {cpfValid ? "CPF válido" : "CPF inválido"}
                        </span>
                      )}
                    </div>
                    <div className="relative mt-1">
                      <FileBadge2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="auth-reg-cpf"
                        type="text"
                        inputMode="numeric"
                        required
                        value={cpf}
                        onChange={(e) => setCpf(formatCpf(e.target.value))}
                        placeholder="000.000.000-00"
                        className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label htmlFor="auth-reg-phone" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Telefone / WhatsApp *
                      </label>
                      {phoneDigits.length >= 10 && (
                        <span className={`text-[10px] font-semibold ${phoneValid ? "text-emerald-600" : "text-red-500"}`}>
                          {phoneValid ? "Válido" : "Inválido"}
                        </span>
                      )}
                    </div>
                    <div className="relative mt-1">
                      <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="auth-reg-phone"
                        type="tel"
                        autoComplete="tel"
                        inputMode="tel"
                        required
                        value={phone}
                        onChange={(e) => { setPhone(formatBrazilPhone(e.target.value)); setError(null); }}
                        placeholder="(85) 99999-9999"
                        className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="auth-reg-pass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Senha *
                  </label>
                  <div className="relative mt-1">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="auth-reg-pass"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      required
                      minLength={6}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Mínimo 6 caracteres"
                      className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-600 hover:text-slate-800"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {/* Credit card validation box */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-200">
                      <CreditCard className="h-4 w-4 text-brand-600" />
                      Validação de Cartão (R$ 0,00 hoje)
                    </span>
                    {cardBrand && (
                      <span className="rounded bg-slate-900 px-2 py-0.5 text-[10px] font-bold tracking-wider text-white dark:bg-brand-600">
                        {BRAND_LABELS[cardBrand] ?? cardBrand.toUpperCase()}
                      </span>
                    )}
                  </div>

                  <div className="mt-2.5 space-y-2.5">
                    <div>
                      <label htmlFor="auth-card-holder" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                        Nome do titular (como no cartão) *
                      </label>
                      <input
                        id="auth-card-holder"
                        type="text"
                        autoComplete="cc-name"
                        required
                        value={cardHolderName}
                        onChange={(e) => setCardHolderName(e.target.value)}
                        placeholder="JOAO DA SILVA"
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label htmlFor="auth-card-number" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                        Número do cartão de crédito *
                      </label>
                      <input
                        id="auth-card-number"
                        type="text"
                        inputMode="numeric"
                        autoComplete="cc-number"
                        required
                        value={cardNumber}
                        onChange={(e) => setCardNumber(formatCardNumber(e.target.value))}
                        placeholder="0000 0000 0000 0000"
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label htmlFor="auth-card-exp" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                          Validade (MM/AA) *
                        </label>
                        <input
                          id="auth-card-exp"
                          type="text"
                          inputMode="numeric"
                          autoComplete="cc-exp"
                          required
                          value={cardExpiry}
                          onChange={(e) => setCardExpiry(formatCardExpiry(e.target.value))}
                          placeholder="12/30"
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label htmlFor="auth-card-cvv" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                          CVV *
                        </label>
                        <input
                          id="auth-card-cvv"
                          type="password"
                          inputMode="numeric"
                          autoComplete="cc-csc"
                          maxLength={4}
                          required
                          value={cardCvv}
                          onChange={(e) => setCardCvv(e.target.value.replace(/\D+/g, "").slice(0, 4))}
                          placeholder="123"
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                        />
                      </div>
                    </div>
                  </div>

                  <p className="mt-2.5 flex items-start gap-1.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                    <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    <span>
                      <strong>Cobrança R$ 0,00 hoje.</strong> Validação antifraude contra cartões gerados. Segurança PCI-DSS:
                      o número do cartão nunca é salvo — armazenamos apenas um fingerprint criptográfico por 12 meses.
                    </span>
                  </p>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-700 disabled:opacity-60"
                >
                  <span>{loading ? "Validando e iniciando teste..." : "Iniciar teste grátis de 7 dias"}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>
            )}

            {/* FORGOT PASSWORD FORM */}
            {tab === "forgot" && (
              <form onSubmit={handleForgotSubmit} noValidate className="mt-5 space-y-4">
                {emailProviderUnconfigured && (
                  <div
                    role="status"
                    className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
                  >
                    <strong>Envio de e-mail não configurado no servidor:</strong> a variável{" "}
                    <code className="font-mono">RESEND_API_KEY</code> (ou SMTP) ainda não foi definida na API.
                    Solicite o reset ao administrador da conta até a ativação do provedor de e-mail.
                  </div>
                )}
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
                      Nova senha local — {LOCAL_OFFLINE_AUTH_NOTICE}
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
                  <span>{loading ? "Processando..." : hasCloudApi ? "Enviar instruções" : "Redefinir senha"}</span>
                </button>
              </form>
            )}

            {/* RESET PASSWORD FORM (B1: #reset-password=<token>) */}
            {tab === "reset" && (
              <form onSubmit={handleResetPasswordSubmit} noValidate className="mt-5 space-y-4">
                <div>
                  <label htmlFor="auth-reset-token" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Token de recuperação
                  </label>
                  <input
                    id="auth-reset-token"
                    type="text"
                    required
                    value={actionToken}
                    onChange={(e) => setActionToken(e.target.value)}
                    placeholder="Cole o token recebido por e-mail"
                    className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
                <div>
                  <label htmlFor="auth-reset-newpass" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Nova senha
                  </label>
                  <input
                    id="auth-reset-newpass"
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Mínimo 6 caracteres"
                    className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 disabled:opacity-60"
                >
                  <span>{loading ? "Salvando..." : "Redefinir senha"}</span>
                </button>
              </form>
            )}

            {/* VERIFY EMAIL FORM (B1: #verify-email=<token>) */}
            {tab === "verify" && (
              <form onSubmit={handleVerifyEmailSubmit} noValidate className="mt-5 space-y-4">
                <div>
                  <label htmlFor="auth-verify-token" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Token de verificação de e-mail
                  </label>
                  <input
                    id="auth-verify-token"
                    type="text"
                    required
                    value={actionToken}
                    onChange={(e) => setActionToken(e.target.value)}
                    placeholder="Cole o token de verificação"
                    className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 disabled:opacity-60"
                >
                  <span>{loading ? "Verificando..." : "Confirmar e-mail"}</span>
                </button>
              </form>
            )}

            {/* ACCEPT INVITE FORM (B1 & S1: #accept-invite=<token> ou ?invite=<token>) */}
            {tab === "invite" && (
              <form onSubmit={handleAcceptInviteSubmit} noValidate className="mt-5 space-y-4">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  O link sozinho não abre a sessão. Entre na conta do e-mail convidado e confirme o aceite. Se ainda não tiver conta, crie a conta desse e-mail, entre e volte para aceitar.
                </p>
                {!getInMemoryAccessToken() && (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => switchTab("login")} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">
                      Entrar na conta convidada
                    </button>
                    <button type="button" onClick={() => switchTab("register")} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">
                      Criar conta
                    </button>
                  </div>
                )}
                <div>
                  <label htmlFor="auth-invite-token" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Token do convite
                  </label>
                  <input
                    id="auth-invite-token"
                    type="text"
                    required
                    value={actionToken}
                    onChange={(e) => setActionToken(e.target.value)}
                    placeholder="Cole o código do convite"
                    className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 disabled:opacity-60"
                >
                  <span>{loading ? "Aceitando convite..." : "Aceitar convite"}</span>
                </button>
              </form>
            )}

            {/* Links rápidos acessíveis a partir do login (B1) */}
            <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] font-medium text-brand-600 dark:text-brand-400">
              {tab !== "reset" && (
                <button type="button" onClick={() => switchTab("reset")} className="hover:underline">
                  Tenho código de nova senha
                </button>
              )}
              {tab !== "invite" && (
                <button type="button" onClick={() => switchTab("invite")} className="hover:underline">
                  Aceitar convite
                </button>
              )}
              {tab !== "verify" && (
                <button type="button" onClick={() => switchTab("verify")} className="hover:underline">
                  Verificar e-mail
                </button>
              )}
              {(tab === "reset" || tab === "invite" || tab === "verify") && (
                <button type="button" onClick={() => switchTab("login")} className="hover:underline">
                  Voltar ao login
                </button>
              )}
            </div>

            <p className="mt-5 text-center text-[11px] text-slate-600 dark:text-slate-300">
              {hasCloudApi
                ? `Conectado à API em nuvem (${cloudUrl})`
                : "API em nuvem desconectada — verifique a configuração da API."}
            </p>
          </div>
        </div>

        <div className="text-center text-[11px] text-slate-600 dark:text-slate-300">
          OrçaObras Pro • Teste grátis de 7 dias → Plano Premium • PCI-DSS Safe
        </div>
      </main>
    </div>
  );
};
