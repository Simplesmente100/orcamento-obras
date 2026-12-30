import type {
  AuditLogEntry,
  BillingCycle,
  PaymentMethod,
  Budget,
  CloudSyncConflict,
  PlanDefinition,
  PlanKey,
  SaasPermission,
  SaasState,
  TeamMember,
  UserRole,
} from "../types";

export const ALL_ROLES: UserRole[] = [
  "OWNER",
  "ADMIN",
  "ORCAMENTISTA",
  "ENGENHEIRO_OBRA",
  "VISUALIZADOR",
];

export const ROLE_LABELS: Record<UserRole, string> = {
  OWNER: "Proprietário (Owner)",
  ADMIN: "Administrador",
  ORCAMENTISTA: "Orçamentista",
  ENGENHEIRO_OBRA: "Engenheiro de Obra",
  VISUALIZADOR: "Visualizador (Somente Leitura)",
};

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  OWNER: "Controle total sobre obras, equipe, cobrança, auditoria e bases oficiais.",
  ADMIN: "Gerencia obras, equipe, cobrança, auditoria e configurações da organização.",
  ORCAMENTISTA: "Cria e edita planilhas EAP, composições, BDI, medições e compras; sem acesso a cobrança/equipe.",
  ENGENHEIRO_OBRA: "Atua em campo com RDO, medições e requisições de compra; visualização das planilhas.",
  VISUALIZADOR: "Acesso somente leitura às obras, relatórios e indicadores — ideal para clientes ou auditores.",
};

export const ROLE_PERMISSIONS: Record<UserRole, SaasPermission[]> = {
  OWNER: [
    "budget:read",
    "budget:write",
    "budget:delete",
    "rdo:write",
    "measurement:write",
    "procurement:write",
    "finance:write",
    "team:manage",
    "billing:manage",
    "audit:read",
    "bases:sync",
  ],
  ADMIN: [
    "budget:read",
    "budget:write",
    "budget:delete",
    "rdo:write",
    "measurement:write",
    "procurement:write",
    "finance:write",
    "team:manage",
    "billing:manage",
    "audit:read",
    "bases:sync",
  ],
  ORCAMENTISTA: [
    "budget:read",
    "budget:write",
    "measurement:write",
    "procurement:write",
  ],
  ENGENHEIRO_OBRA: [
    "budget:read",
    "rdo:write",
    "measurement:write",
    "procurement:write",
  ],
  VISUALIZADOR: ["budget:read"],
};

export function canPerform(role: UserRole, permission: SaasPermission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

/**
 * Preços de referência por ciclo e forma de pagamento, usados quando a API não responde.
 * A API (/api/v1/billing/plans) é a fonte da verdade do valor cobrado.
 */
export type PricesByMethod = Record<BillingCycle, Record<PaymentMethod, number>>;

export const DEFAULT_PRICES_BY_METHOD: PricesByMethod = {
  MONTHLY: { PIX: 60, CREDIT_CARD: 62.36, BOLETO: 61.99 },
  ANNUAL: { PIX: 600, CREDIT_CARD: 619, BOLETO: 601.99 },
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  PIX: "Pix",
  CREDIT_CARD: "Cartão",
  BOLETO: "Boleto",
};

export function formatBrlPrice(value: number): string {
  return `R$ ${value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const PREMIUM_PLAN: PlanDefinition = {
  key: "PREMIUM",
  name: "Premium",
  tagline: "7 dias grátis com acesso total; depois assinatura Premium.",
  priceMonthlyBrl: 60,
  priceAnnualBrl: 600,
  maxBudgets: 500,
  maxMembers: 100,
  maxCustomBases: 100,
  auditRetentionDays: 1825,
  monthlyAutoBases: true,
  apiAccess: true,
  highlighted: true,
  features: [
    "7 dias de teste grátis com acesso completo",
    "Até 500 obras ativas sincronizadas na nuvem",
    "Até 100 membros com papéis RBAC",
    "Base oficial SINAPI 27 UFs e SEINFRA atualizadas",
    "Importação BIM/IFC, Gantt CPM, RDO, Compras e Financeiro",
    "API REST e webhooks de integração",
    "Trilha de auditoria de 5 anos e pacote licitação CAIXA/TCU",
  ],
};

export const SAAS_PLANS: Record<PlanKey, PlanDefinition> = {
  PREMIUM: PREMIUM_PLAN,
  // Chaves legadas apontam para o plano único.
  PRO: { ...PREMIUM_PLAN, key: "PRO" },
  EMPRESA: { ...PREMIUM_PLAN, key: "EMPRESA" },
  FREE: {
    key: "FREE",
    name: "Legado",
    tagline: "Plano legado descontinuado.",
    priceMonthlyBrl: 0,
    priceAnnualBrl: 0,
    maxBudgets: 3,
    maxMembers: 1,
    maxCustomBases: 2,
    auditRetentionDays: 30,
    monthlyAutoBases: false,
    apiAccess: false,
    features: [],
  },
};

export interface QuotaUsage {
  budgetsCount: number;
  membersCount: number;
  importedBasesCount: number;
}

export interface QuotaCheckResult {
  plan: PlanDefinition;
  canCreateBudget: boolean;
  canInviteMember: boolean;
  canImportBase: boolean;
  budgetsPercent: number;
  membersPercent: number;
  basesPercent: number;
  warnings: string[];
}

export function checkPlanQuotas(planKey: PlanKey, usage: QuotaUsage): QuotaCheckResult {
  const plan = SAAS_PLANS[planKey] ?? SAAS_PLANS.FREE;
  const canCreateBudget = usage.budgetsCount < plan.maxBudgets;
  const canInviteMember = usage.membersCount < plan.maxMembers;
  const canImportBase = usage.importedBasesCount < plan.maxCustomBases;

  const budgetsPercent = Math.min(100, Math.round((usage.budgetsCount / Math.max(1, plan.maxBudgets)) * 100));
  const membersPercent = Math.min(100, Math.round((usage.membersCount / Math.max(1, plan.maxMembers)) * 100));
  const basesPercent = Math.min(100, Math.round((usage.importedBasesCount / Math.max(1, plan.maxCustomBases)) * 100));

  const warnings: string[] = [];
  if (!canCreateBudget) {
    warnings.push(`Limite de obras atingido (${usage.budgetsCount}/${plan.maxBudgets}) no plano ${plan.name}.`);
  }
  if (!canInviteMember) {
    warnings.push(`Limite de membros atingido (${usage.membersCount}/${plan.maxMembers}) no plano ${plan.name}.`);
  }
  if (!canImportBase) {
    warnings.push(`Limite de bases importadas atingido (${usage.importedBasesCount}/${plan.maxCustomBases}) no plano ${plan.name}.`);
  }

  return {
    plan,
    canCreateBudget,
    canInviteMember,
    canImportBase,
    budgetsPercent,
    membersPercent,
    basesPercent,
    warnings,
  };
}

export function createAuditEntry(params: {
  userEmail: string;
  userRole: UserRole;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  details: string;
  origin?: "LOCAL" | "CLOUD";
  timestamp?: string;
}): AuditLogEntry {
  return {
    id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: params.timestamp ?? new Date().toISOString(),
    userEmail: params.userEmail,
    userRole: params.userRole,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId ?? null,
    details: params.details,
    origin: params.origin ?? "LOCAL",
  };
}

export interface AuditFilter {
  action?: string;
  search?: string;
  fromDate?: string; // YYYY-MM-DD
  toDate?: string; // YYYY-MM-DD
}

export function filterAuditLogs(logs: AuditLogEntry[], filter: AuditFilter): AuditLogEntry[] {
  const actionNorm = (filter.action ?? "").trim().toUpperCase();
  const searchNorm = (filter.search ?? "").trim().toLowerCase();
  const fromMs = filter.fromDate ? Date.parse(`${filter.fromDate}T00:00:00.000Z`) : null;
  const toMs = filter.toDate ? Date.parse(`${filter.toDate}T23:59:59.999Z`) : null;

  return logs.filter((entry) => {
    if (actionNorm && actionNorm !== "ALL" && !entry.action.toUpperCase().includes(actionNorm)) {
      return false;
    }
    if (searchNorm) {
      const hay = `${entry.userEmail} ${entry.action} ${entry.resourceType} ${entry.details}`.toLowerCase();
      if (!hay.includes(searchNorm)) return false;
    }
    if (fromMs !== null || toMs !== null) {
      const ts = Date.parse(entry.timestamp);
      if (!Number.isNaN(ts)) {
        if (fromMs !== null && ts < fromMs) return false;
        if (toMs !== null && ts > toMs) return false;
      }
    }
    return true;
  });
}

export function exportAuditCsv(logs: AuditLogEntry[]): string {
  const header = ["Timestamp", "Usuario", "Papel", "Acao", "Recurso", "ID Recurso", "Origem", "Detalhes"];
  const esc = (v: string) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = logs.map((l) =>
    [
      l.timestamp,
      l.userEmail,
      l.userRole,
      l.action,
      l.resourceType,
      l.resourceId ?? "",
      l.origin,
      l.details,
    ]
      .map(esc)
      .join(";")
  );
  return [header.join(";"), ...rows].join("\n");
}

export function exportAuditJson(logs: AuditLogEntry[]): string {
  return JSON.stringify(logs, null, 2);
}

export interface CloudBudgetRecord {
  id: string;
  name: string;
  version: number;
  updated_at: string;
  payload: Budget;
}

export interface SyncMergePlan {
  toPush: Budget[];
  toPull: Budget[];
  conflicts: CloudSyncConflict[];
  inSyncIds: string[];
  mergedBudgets: Budget[];
}

/**
 * Calcula plano bidirecional de sincronização Local <-> Nuvem com detecção de conflitos otimista.
 */
export function computeCloudSyncPlan(
  localBudgets: Budget[],
  cloudBudgets: CloudBudgetRecord[]
): SyncMergePlan {
  const localMap = new Map(localBudgets.map((b) => [b.id, b]));
  const cloudMap = new Map(cloudBudgets.map((c) => [c.id, c]));

  const toPush: Budget[] = [];
  const toPull: Budget[] = [];
  const conflicts: CloudSyncConflict[] = [];
  const inSyncIds: string[] = [];
  const mergedMap = new Map<string, Budget>();

  for (const local of localBudgets) {
    const cloud = cloudMap.get(local.id);
    if (!cloud) {
      toPush.push(local);
      mergedMap.set(local.id, local);
      continue;
    }

    const localVer = local.cloudVersion ?? 0;
    const localModifiedAfterSync =
      !local.cloudSyncedAt || Date.parse(local.updatedAt) > Date.parse(local.cloudSyncedAt);

    if (localVer === cloud.version && !localModifiedAfterSync) {
      inSyncIds.push(local.id);
      mergedMap.set(local.id, local);
    } else if (localVer === cloud.version && localModifiedAfterSync) {
      toPush.push(local);
      mergedMap.set(local.id, local);
    } else if (localVer < cloud.version && !localModifiedAfterSync) {
      const pulled: Budget = {
        ...cloud.payload,
        id: cloud.id,
        cloudVersion: cloud.version,
        cloudSyncedAt: cloud.updated_at,
      };
      toPull.push(pulled);
      mergedMap.set(cloud.id, pulled);
    } else {
      conflicts.push({
        budgetId: local.id,
        budgetName: local.name,
        localVersion: localVer,
        cloudVersion: cloud.version,
        localUpdatedAt: local.updatedAt,
        cloudUpdatedAt: cloud.updated_at,
      });
      mergedMap.set(local.id, local);
    }
  }

  for (const cloud of cloudBudgets) {
    if (!localMap.has(cloud.id)) {
      const pulled: Budget = {
        ...cloud.payload,
        id: cloud.id,
        cloudVersion: cloud.version,
        cloudSyncedAt: cloud.updated_at,
      };
      toPull.push(pulled);
      mergedMap.set(cloud.id, pulled);
    }
  }

  return {
    toPush,
    toPull,
    conflicts,
    inSyncIds,
    mergedBudgets: Array.from(mergedMap.values()),
  };
}

export const COMMERCIAL_PLANS: PlanDefinition[] = [SAAS_PLANS.PREMIUM];

export function createDefaultSaasState(): SaasState {
  const now = new Date().toISOString();
  const initialMembers: TeamMember[] = [
    {
      id: "mem-owner-local",
      email: "lucas@engenhariamodelo.com.br",
      displayName: "Eng. Lucas Moreira",
      role: "OWNER",
      status: "ACTIVE",
      createdAt: now,
    },
  ];
  return {
    localRole: "OWNER",
    localUserEmail: "lucas@engenhariamodelo.com.br",
    localUserName: "Eng. Lucas Moreira",
    organizationName: "Minha Empresa",
    planKey: "PRO",
    subscriptionStatus: "ACTIVE",
    billingProvider: null,
    billingCycle: "MONTHLY",
    members: initialMembers,
    auditLogs: [
      createAuditEntry({
        userEmail: "lucas@engenhariamodelo.com.br",
        userRole: "OWNER",
        action: "WORKSPACE_INIT",
        resourceType: "organization",
        resourceId: "local-org",
        details: "Ambiente OrçaObras Pro inicializado em Modo Local (GitHub Pages).",
        origin: "LOCAL",
        timestamp: now,
      }),
    ],
    cloudSession: null,
    lastSync: null,
  };
}
