import React, { useState } from "react";
import {
  CheckCircle2,
  Cloud,
  CloudOff,
  LogIn,
  LogOut,
  RefreshCw,
  Server,
  Shield,
  Trash2,
  UserPlus,
  AlertTriangle,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { forgotPassword, inviteMember as sendEmailOrgInvite, resetPassword } from "../lib/cloudApi";
import type { UserRole } from "../types";
import {
  ALL_ROLES,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  ROLE_PERMISSIONS,
} from "../lib/saasEngine";
import {
  checkBackendHealth,
  inviteCloudMember,
  loginCloudAccount,
    removeCloudMember,
  updateCloudMemberRole,
  type HealthResponse,
} from "../lib/saasApi";

export const ContaEquipeView: React.FC = () => {
  const {
    apiConfig,
    updateApiConfig,
    saas,
    currentRole,
    isCloudMode,
    cloudOrganizations,
    pendingInvites,
    switchOrganization,
    acceptPendingInvite,
    quotaStatus,
    can,
    setLocalRole,
    addLocalMember,
    updateLocalMemberRole,
    removeLocalMember,
    setTeamMembers,
    setCloudSession,
    syncWithCloud,
  } = useApp();

  const [apiUrl, setApiUrl] = useState(apiConfig.baseUrl || "https://orcaobras-api.vercel.app");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  // Auth form
  const [authMode, setAuthMode] = useState<"login" | "register" | "forgot" | "reset">("login");
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [orgName, setOrgName] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Sync state
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  // Team invite form
  const [inviteName, setInviteName] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<UserRole>("ORCAMENTISTA");
  const [teamMsg, setTeamMsg] = useState<string | null>(null);
  const [orgSwitchBusyId, setOrgSwitchBusyId] = useState<string | null>(null);
  const [inviteAcceptBusyId, setInviteAcceptBusyId] = useState<string | null>(null);
  const [inviteDeliveryUrl, setInviteDeliveryUrl] = useState<string | null>(null);

  const handleTestHealth = async () => {
    setCheckingHealth(true);
    setHealthError(null);
    try {
      updateApiConfig({ ...apiConfig, baseUrl: apiUrl.trim() });
      const res = await checkBackendHealth(apiUrl.trim());
      setHealth(res);
    } catch (err) {
      setHealth(null);
      setHealthError(err instanceof Error ? err.message : "Não foi possível conectar ao backend.");
    } finally {
      setCheckingHealth(false);
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      const cleanUrl = apiUrl.trim();
      updateApiConfig({ enabled: true, baseUrl: cleanUrl });
      if (authMode === "register") {
        setAuthError(
          "Para criar uma nova conta com teste grátis de 7 dias (validação antifraude de CPF, telefone e cartão), saia da sessão atual e utilize a tela Criar conta."
        );
        return;
      }
      const session = await loginCloudAccount(cleanUrl, { email, password });
      setCloudSession(session);
      setPassword("");
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Falha na autenticação.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    setSyncMessage(null);
    try {
      const summary = await syncWithCloud();
      setSyncMessage(
        summary.mode === "CLOUD"
          ? `Sincronizado: ${summary.pushedCount} enviado(s), ${summary.pulledCount} baixado(s), ${summary.conflicts.length} conflito(s).`
          : "Modo Local ativo — dados salvos localmente neste navegador."
      );
    } catch (err) {
      setSyncMessage(err instanceof Error ? `Erro na sincronização: ${err.message}` : "Erro ao sincronizar.");
    } finally {
      setSyncing(false);
    }
  };

  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setTeamMsg(null);
    if (!inviteEmail.trim() || !inviteName.trim()) return;
    if (!quotaStatus.canInviteMember) {
      setTeamMsg(
        `Limite de membros do plano ${quotaStatus.plan.name} atingido (${saas.members.length}/${quotaStatus.plan.maxMembers}). Faça upgrade em Planos & Assinatura.`
      );
      return;
    }

    if (isCloudMode && saas.cloudSession) {
      try {
        const inv = await sendEmailOrgInvite(apiConfig.baseUrl, saas.cloudSession.accessToken, {
          email: inviteEmail,
          displayName: inviteName,
          role: inviteRole,
        });
        setTeamMembers([
          ...saas.members,
          {
            id: inv.id,
            email: inv.email,
            displayName: inv.display_name || inviteName,
            role: inv.role,
            status: "INVITED",
            createdAt: inv.created_at,
          },
        ]);
        setInviteName("");
        setInviteEmail("");
        const invAny = inv as { email: string; email_sent?: boolean; invite_url?: string | null };
        if (invAny.email_sent === false) {
          setInviteDeliveryUrl(invAny.invite_url ?? null);
          setTeamMsg(
            invAny.invite_url
              ? `Convite registrado para ${invAny.email} (válido por 7 dias). O envio de e-mail não está configurado: entregue pessoalmente o link abaixo. A pessoa precisa entrar na conta desse e-mail (ou criar a conta e entrar) e então abrir o link para aceitar.`
              : `Convite registrado para ${invAny.email} (válido por 7 dias). Como o envio de e-mail não está configurado, a pessoa pode aceitar em Conta & Equipe → Convites pendentes somente se a conta dela já existia antes do convite ou tiver e-mail verificado.`
          );
        } else {
          setInviteDeliveryUrl(null);
          setTeamMsg(`Convite enviado por e-mail para ${inv.email} (válido por 7 dias).`);
        }
      } catch (err) {
        // Fallback para /api/v1/members caso o servidor esteja em versão anterior
        try {
          const added = await inviteCloudMember(apiConfig.baseUrl, saas.cloudSession.accessToken, {
            email: inviteEmail,
            displayName: inviteName,
            role: inviteRole,
          });
          setTeamMembers([...saas.members, added]);
          setInviteName("");
          setInviteEmail("");
          setTeamMsg("Membro convidado na nuvem com sucesso.");
        } catch (innerErr) {
          setTeamMsg(innerErr instanceof Error ? innerErr.message : err instanceof Error ? err.message : "Erro ao convidar membro.");
        }
      }
    } else {
      addLocalMember({ email: inviteEmail, displayName: inviteName, role: inviteRole });
      setInviteName("");
      setInviteEmail("");
      setTeamMsg("Membro adicionado à equipe local (Modo Offline — conecte à API para enviar convite por e-mail).");
    }
  };

  const handleChangeMemberRole = async (memberId: string, role: UserRole) => {
    if (isCloudMode && saas.cloudSession) {
      try {
        await updateCloudMemberRole(apiConfig.baseUrl, saas.cloudSession.accessToken, memberId, role);
        setTeamMembers(saas.members.map((m) => (m.id === memberId ? { ...m, role } : m)));
      } catch (err) {
        setTeamMsg(err instanceof Error ? err.message : "Erro ao atualizar papel.");
      }
    } else {
      updateLocalMemberRole(memberId, role);
    }
  };

  const handleRemoveMember = async (memberId: string) => {
    if (isCloudMode && saas.cloudSession) {
      try {
        await removeCloudMember(apiConfig.baseUrl, saas.cloudSession.accessToken, memberId);
        setTeamMembers(saas.members.filter((m) => m.id !== memberId));
      } catch (err) {
        setTeamMsg(err instanceof Error ? err.message : "Erro ao remover membro.");
      }
    } else {
      removeLocalMember(memberId);
    }
  };

  return (
    <div className="space-y-6">
      {isCloudMode && pendingInvites.length > 0 && (
        <div
          data-testid="pending-invites-card"
          className="rounded-xl border border-amber-300 bg-amber-50 p-4 shadow-sm dark:border-amber-800 dark:bg-amber-950/30"
        >
          <h2 className="text-sm font-bold text-amber-950 dark:text-amber-100">
            Convites Pendentes para Você ({pendingInvites.length})
          </h2>
          <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-200">
            Aceite um convite para participar da empresa e sincronizar os orçamentos dela.
          </p>
          <div className="mt-3 space-y-2">
            {pendingInvites.map((inv) => (
              <div
                key={inv.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2.5 text-xs dark:border-amber-900 dark:bg-slate-900"
              >
                <div>
                  <div className="font-bold text-slate-900 dark:text-white">{inv.org_name}</div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">
                    Papel: <strong>{ROLE_LABELS[inv.role] ?? inv.role}</strong> • Válido até{" "}
                    {new Date(inv.expires_at).toLocaleDateString("pt-BR")}
                  </div>
                </div>
                {inv.accept_by_id === false ? (
                  <span className="max-w-xs text-[11px] font-medium text-amber-800 dark:text-amber-200">
                    Para aceitar, abra o link de convite que quem convidou entregou a você, já conectado nesta conta.
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={inviteAcceptBusyId === inv.id}
                    onClick={() => {
                      setInviteAcceptBusyId(inv.id);
                      setTeamMsg(null);
                      void acceptPendingInvite(inv.id)
                        .then(() => setTeamMsg(`Convite para ${inv.org_name} aceito com sucesso!`))
                        .catch((err) => setTeamMsg(err instanceof Error ? err.message : "Erro ao aceitar convite."))
                        .finally(() => setInviteAcceptBusyId(null));
                    }}
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
                  >
                    {inviteAcceptBusyId === inv.id ? "Aceitando..." : "Aceitar convite"}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {isCloudMode && cloudOrganizations.length > 1 && (
        <div
          data-testid="organization-switcher-card"
          className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            Suas Empresas ({cloudOrganizations.length})
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Troque entre empresas sem misturar obras locais: os dados da empresa anterior são limpos localmente antes de baixar os da nova empresa.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {cloudOrganizations.map((org) => (
              <div
                key={org.id}
                className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                  org.is_current
                    ? "border-brand-500 bg-brand-50/60 dark:border-brand-600 dark:bg-brand-950/30"
                    : "border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-950"
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate font-bold text-slate-900 dark:text-white">{org.name}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {ROLE_LABELS[org.role] ?? org.role} {org.is_current ? "• Empresa ativa" : ""}
                  </div>
                </div>
                {!org.is_current && (
                  <button
                    type="button"
                    disabled={orgSwitchBusyId === org.id}
                    onClick={() => {
                      setOrgSwitchBusyId(org.id);
                      setTeamMsg(null);
                      void switchOrganization(org.id)
                        .then(() => setTeamMsg(`Empresa alterada para ${org.name}.`))
                        .catch((err) => setTeamMsg(err instanceof Error ? err.message : "Erro ao trocar de empresa."))
                        .finally(() => setOrgSwitchBusyId(null));
                    }}
                    className="shrink-0 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-60"
                  >
                    {orgSwitchBusyId === org.id ? "Trocando..." : "Trocar"}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Conta, Nuvem &amp; Equipe (RBAC)</h1>
          <p className="text-sm text-slate-600">
            Conecte ao backend FastAPI SaaS para sincronização multiusuário ou teste os perfis RBAC em Modo Local.
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold border ${
            isCloudMode
              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
              : "bg-amber-50 text-amber-800 border-amber-200"
          }`}
        >
          {isCloudMode ? <Cloud className="h-4 w-4" /> : <CloudOff className="h-4 w-4" />}
          {isCloudMode ? "Modo Nuvem (API Conectada)" : "Modo Local (Offline / GitHub Pages)"}
        </span>
      </div>

      {/* Barra de conexão do Backend FastAPI */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
          <Server className="h-4 w-4 text-brand-600" />
          <span>Servidor Backend SaaS (FastAPI + PostgreSQL Multi-Schema)</span>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            type="url"
            value={apiUrl}
            onChange={(e) => setApiUrl(e.target.value)}
            placeholder="https://orcaobras-api.vercel.app ou http://localhost:8000"
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
          />
          <button
            onClick={handleTestHealth}
            disabled={checkingHealth}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${checkingHealth ? "animate-spin" : ""}`} />
            Testar /api/health
          </button>
          <button
            onClick={handleSyncNow}
            disabled={syncing}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
            Sincronizar Agora (Local ↔ Nuvem)
          </button>
        </div>

        {health && (
          <div className="flex flex-wrap items-center gap-4 rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-xs text-emerald-900">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" /> API Online v{health.version}
            </span>
            <span>Banco: <strong>{health.database.dialect}</strong></span>
            <span>Bases no catálogo: <strong>{health.bases_catalog.bases_count}</strong> ({health.bases_catalog.storage_mode})</span>
          </div>
        )}

        {healthError && (
          <div className="flex items-center gap-2 rounded-lg bg-rose-50 border border-rose-200 px-4 py-2.5 text-xs text-rose-800">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{healthError} — o site continua 100% funcional em Modo Local.</span>
          </div>
        )}

        {(syncMessage || saas.lastSync) && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 border border-slate-200 px-4 py-2.5 text-xs text-slate-700">
            <span>{syncMessage || "Última sincronização registrada."}</span>
            {saas.lastSync && (
              <span className="text-slate-500">
                Última sincronização:{" "}
                {new Date(
                  /[zZ]|[+-]\d{2}:\d{2}$/.test(saas.lastSync.syncedAt)
                    ? saas.lastSync.syncedAt
                    : saas.lastSync.syncedAt + "Z"
                ).toLocaleString("pt-BR")}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Autenticação Nuvem vs Simulador RBAC Local */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <LogIn className="h-4 w-4 text-brand-600" />
              {isCloudMode ? "Sessão Conectada na Nuvem" : "Entrar ou Criar Conta na Nuvem"}
            </h2>
            {!isCloudMode && (
              <div className="inline-flex rounded-lg border border-slate-200 p-0.5 text-xs">
                <button
                  onClick={() => setAuthMode("login")}
                  className={`rounded-md px-2.5 py-1 font-medium ${
                    authMode === "login" ? "bg-brand-600 text-white" : "text-slate-600"
                  }`}
                >
                  Entrar
                </button>
                <button
                  onClick={() => setAuthMode("register")}
                  className={`rounded-md px-2.5 py-1 font-medium ${
                    authMode === "register" ? "bg-brand-600 text-white" : "text-slate-600"
                  }`}
                >
                  Criar Conta
                </button>
              </div>
            )}
          </div>

          {isCloudMode && saas.cloudSession ? (
            <div className="space-y-3 text-sm">
              <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-4 space-y-1">
                <div className="font-semibold text-emerald-900">{saas.cloudSession.fullName}</div>
                <div className="text-xs text-emerald-800">{saas.cloudSession.email}</div>
                <div className="text-xs text-emerald-700 pt-1">
                  Organização: <strong>{saas.cloudSession.organizationName}</strong> • Papel:{" "}
                  <strong>{ROLE_LABELS[saas.cloudSession.role]}</strong>
                </div>
              </div>
              <button
                onClick={() => setCloudSession(null)}
                className="inline-flex items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
              >
                <LogOut className="h-4 w-4" />
                Desconectar (Voltar ao Modo Local)
              </button>
            </div>
          ) : (
            <form onSubmit={handleAuthSubmit} className="space-y-3">
              {authMode === "register" && (
                <>
                  <input
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Nome completo (ex.: Eng. Lucas Moreira)"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    required
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    placeholder="Nome da Construtora / Escritório"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </>
              )}
              {authMode !== "reset" && (
                <input
                  required
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="E-mail corporativo"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              )}
              {(authMode === "login" || authMode === "register") && (
                <input
                  required
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Senha (mínimo 6 caracteres)"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              )}
              {authMode === "reset" && (
                <>
                  <input
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    placeholder="Token de recuperação recebido por e-mail"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                  <input
                    required
                    type="password"
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Nova senha (mínimo 6 caracteres)"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </>
              )}
              {authNotice && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 font-medium">
                  {authNotice}
                </div>
              )}
              {authError && <div className="text-xs text-rose-600 font-medium">{authError}</div>}
              <button
                type="submit"
                disabled={authBusy}
                className="w-full rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
              >
                {authBusy
                  ? "Conectando..."
                  : authMode === "register"
                  ? "Criar Organização na Nuvem"
                  : authMode === "forgot"
                  ? "Enviar link de recuperação"
                  : authMode === "reset"
                  ? "Redefinir senha com token"
                  : "Entrar com JWT"}
              </button>
              <div className="flex items-center justify-between pt-1 text-xs">
                {authMode === "login" ? (
                  <>
                    <button
                      type="button"
                      onClick={() => { setAuthMode("forgot"); setAuthError(null); }}
                      className="text-brand-600 hover:underline font-medium"
                    >
                      Esqueci minha senha
                    </button>
                    <button
                      type="button"
                      onClick={() => { setAuthMode("reset"); setAuthError(null); }}
                      className="text-slate-500 hover:underline"
                    >
                      Já tenho um token
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => { setAuthMode("login"); setAuthError(null); }}
                    className="text-brand-600 hover:underline font-medium"
                  >
                    Voltar para login
                  </button>
                )}
              </div>
            </form>
          )}
        </div>

        {/* Matriz RBAC & Seletor de Papel Local */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Shield className="h-4 w-4 text-brand-600" />
              Controle de Permissões (RBAC)
            </h2>
            <span className="rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-semibold text-brand-700">
              Ativo: {currentRole}
            </span>
          </div>

          {!isCloudMode && (
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-600">
                Testar papel RBAC neste navegador (Modo Local):
              </label>
              <div className="flex flex-wrap gap-1.5">
                {ALL_ROLES.map((role) => (
                  <button
                    key={role}
                    onClick={() => setLocalRole(role)}
                    className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold border transition-colors ${
                      currentRole === role
                        ? "bg-brand-600 text-white border-brand-600"
                        : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    {role}
                  </button>
                ))}
              </div>
            </div>
          )}

          <p className="text-xs text-slate-600 rounded-lg bg-slate-50 p-3 border border-slate-200">
            <strong>{ROLE_LABELS[currentRole]}:</strong> {ROLE_DESCRIPTIONS[currentRole]}
          </p>

          <div className="flex flex-wrap gap-1.5">
            {ROLE_PERMISSIONS[currentRole].map((perm) => (
              <span
                key={perm}
                className="rounded bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-mono text-emerald-800"
              >
                {perm}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Gestão de Membros da Equipe */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">Membros da Organização</h2>
            <p className="text-xs text-slate-500">
              Uso da cota do plano {quotaStatus.plan.name}: {saas.members.length} de {quotaStatus.plan.maxMembers} membro(s).
            </p>
          </div>
        </div>

        {can("team:manage") ? (
          <form onSubmit={handleInviteMember} className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <input
              required
              value={inviteName}
              onChange={(e) => setInviteName(e.target.value)}
              placeholder="Nome do profissional"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="E-mail"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as UserRole)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {ALL_ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
            >
              <UserPlus className="h-4 w-4" />
              Adicionar Membro
            </button>
          </form>
        ) : (
          <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800">
            Seu papel atual (<strong>{currentRole}</strong>) não permite gerenciar membros da equipe.
          </div>
        )}

        {teamMsg && <div className="text-xs font-medium text-brand-700">{teamMsg}</div>}
        {inviteDeliveryUrl && (
          <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            <span className="font-semibold">Link para entregar pessoalmente:</span>
            <a href={inviteDeliveryUrl} className="break-all font-mono text-[11px] underline" target="_blank" rel="noopener noreferrer">
              {inviteDeliveryUrl}
            </a>
            <button
              type="button"
              onClick={() => {
                if (typeof navigator !== "undefined" && navigator.clipboard) {
                  void navigator.clipboard.writeText(inviteDeliveryUrl);
                }
              }}
              className="rounded-md border border-amber-400 bg-white px-2 py-1 text-[11px] font-semibold"
            >
              Copiar link
            </button>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <th className="py-2 pr-4">Profissional</th>
                <th className="py-2 pr-4">E-mail</th>
                <th className="py-2 pr-4">Papel RBAC</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {saas.members.map((m) => (
                <tr key={m.id}>
                  <td className="py-2.5 pr-4 font-medium text-slate-900">{m.displayName}</td>
                  <td className="py-2.5 pr-4 text-slate-600">{m.email}</td>
                  <td className="py-2.5 pr-4">
                    {can("team:manage") ? (
                      <select
                        value={m.role}
                        onChange={(e) => handleChangeMemberRole(m.id, e.target.value as UserRole)}
                        className="rounded border border-slate-300 px-2 py-1 text-xs font-semibold"
                      >
                        {ALL_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold">{m.role}</span>
                    )}
                  </td>
                  <td className="py-2.5 pr-4">
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                      {m.status === "ACTIVE" ? "Ativo" : "Convidado"}
                    </span>
                  </td>
                  <td className="py-2.5 text-right">
                    {can("team:manage") && saas.members.length > 1 && (
                      <button
                        onClick={() => handleRemoveMember(m.id)}
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        title="Remover membro"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
