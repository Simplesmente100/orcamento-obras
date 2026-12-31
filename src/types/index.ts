export type RegimeType = "DESONERADA" | "SEM_DESONERACAO";
export type PriceStatus = "AVAILABLE" | "PUBLISHED_ZERO" | "SEM_CUSTO" | "MISSING" | "UNAVAILABLE";
export type ItemKind = "INSUMO" | "COMPOSICAO";
export type ResourceCategory = "MATERIAL" | "MAO_DE_OBRA" | "EQUIPAMENTO" | "SERVICO" | "OUTROS";

export interface BaseReference {
  reference_key: string;
  reference_code: string;
  region: string;
  regime: string;
  published_at?: string | null;
  imported_at: string;
  status: string;
}

export interface BaseItem {
  reference_key: string;
  code: string;
  description: string;
  description_norm: string;
  unit: string;
  category: ResourceCategory | string;
  item_group?: string | null;
  price_origin?: string | null;
  status?: string | null;
}

export interface ItemPrice {
  reference_key: string;
  code: string;
  region: string;
  regime: RegimeType | string;
  locality_key?: string;
  locality?: string | null;
  unit_price: string | null;
  currency: string;
  price_status: PriceStatus | string;
  price_origin?: string | null;
}

export interface BaseComposition {
  reference_key: string;
  code: string;
  description: string;
  description_norm: string;
  unit: string;
  category?: string | null;
  status?: string | null;
}

export interface CompositionPrice {
  reference_key: string;
  code: string;
  region: string;
  regime: RegimeType | string;
  locality_key?: string;
  locality?: string | null;
  base_unit_cost: string | null;
  currency: string;
  price_status: PriceStatus | string;
  as_percent?: string | null;
}

export interface CompositionItem {
  reference_key: string;
  composition_code: string;
  sequence_no: number;
  item_type: ItemKind;
  item_code: string;
  description: string;
  unit: string;
  coefficient: string;
  situation?: string | null;
  /** Optional explicit unit price override for custom compositions */
  unit_price?: string | null;
  category?: ResourceCategory | string;
}


export type BaseOriginType = "OFFICIAL" | "DEMO" | "USER_IMPORT";
export type BaseImportFormat = "XLSX" | "CSV" | "XML" | "JSON" | "SQLITE";
export type BaseImportStage =
  | "HASHING"
  | "PARSING"
  | "VALIDATING"
  | "DEDUPLICATING"
  | "COMMITTING"
  | "DONE"
  | "CANCELLED"
  | "ERROR";

export interface BaseDatasetIdentity {
  datasetKey: string;
  source_key: string;
  uf: string;
  reference_code: string;
  regime: string;
}

export interface BaseImportErrorRecord {
  row: number;
  entity: "ITEM" | "COMPOSICAO" | "PRECO" | "ANALITICO" | "ARQUIVO";
  field: string;
  code?: string;
  reason: string;
}

export interface BaseImportDuplicateRecord {
  key: string;
  entity: "ITEM" | "COMPOSICAO" | "PRECO";
  code: string;
  count: number;
}

export interface BaseImportAuditReport {
  datasetKey: string;
  source_key: string;
  label: string;
  uf: string;
  reference_code: string;
  regime: string;
  origin_type: BaseOriginType;
  source_format: BaseImportFormat;
  file_name: string;
  file_sha256: string;
  imported_at: string;
  expected_records: number;
  imported_records: number;
  items_imported: number;
  compositions_imported: number;
  prices_imported: number;
  analytic_items_imported: number;
  duplicate_count: number;
  duplicates: BaseImportDuplicateRecord[];
  error_count: number;
  errors: BaseImportErrorRecord[];
  identical_file_detected: boolean;
  duration_ms: number;
}

export interface BaseImportProgress {
  stage: BaseImportStage;
  percent: number;
  processed: number;
  expected: number;
  batchIndex: number;
  totalBatches: number;
  message?: string;
}

export interface BaseImportCheckpoint {
  checkpointId: string;
  fileName: string;
  fileSha256: string;
  format: BaseImportFormat;
  nextBatchIndex: number;
  totalBatches: number;
  batchSize: number;
  processed: number;
  expected: number;
  savedAt: string;
}

export interface PriceBaseDataset {
  /** Composite identity key: source_key::uf::reference_code::regime */
  datasetKey?: string;
  source_key: string;
  label: string;
  uf?: string;
  reference_code?: string;
  regime?: string;
  origin_type?: BaseOriginType;
  is_demo?: boolean;
  isDemo?: boolean;
  isCustom?: boolean;
  isImportedSqlite?: boolean;
  importedAt?: string;
  fileName?: string;
  file_sha256?: string;
  source_format?: BaseImportFormat;
  expected_records?: number;
  imported_records?: number;
  duplicate_count?: number;
  error_count?: number;
  import_report?: BaseImportAuditReport;
  references: BaseReference[];
  regions: string[];
  regimes: RegimeType[];
  items: BaseItem[];
  item_prices: ItemPrice[];
  compositions: BaseComposition[];
  composition_prices: CompositionPrice[];
  composition_items: CompositionItem[];
}

export interface CatalogJsonEntry {
  source_key: string;
  label: string;
  database: string;
  driver: string;
  updated_at?: string;
  database_sha256?: string;
  database_size_bytes?: number;
  references: Array<{
    reference_key: string;
    reference_code?: string;
    reference?: string;
    region: string;
    regime: string;
    counts?: Record<string, number>;
  }>;
}

export interface CatalogJson {
  schema_version: string;
  updated_at?: string;
  bases: CatalogJsonEntry[];
}

export interface BdiParams {
  obraType: string;
  ac: string; // Administração Central (%)
  sg: string; // Seguro e Garantia (%)
  r: string;  // Risco (%)
  df: string; // Despesas Financeiras (%)
  l: string;  // Lucro (%)
  pis: string; // PIS (%)
  cofins: string; // COFINS (%)
  iss: string; // ISS (%)
  cprb: string; // CPRB - Contribuição Previdenciária sobre Receita Bruta (%)
}

export interface EncargosItem {
  id: string;
  group: "A" | "B" | "C" | "D";
  code: string;
  description: string;
  horista: string;
  mensalista: string;
}

export interface EncargosConfig {
  regime: RegimeType;
  items: EncargosItem[];
}

export interface MemoryLine {
  id: string;
  location: string;
  operation: "+" | "-";
  formula: string;
  length?: string;
  width?: string;
  height?: string;
  repetitions?: string;
  notes?: string;
}

export type RoundingMode = "HALF_UP" | "DOWN" | "UP";

export interface RoundingConfig {
  unitPriceDecimals: number;
  totalDecimals: number;
  quantityDecimals: number;
  mode: RoundingMode;
}

export type PriceChangeAction = "MANUAL_OVERRIDE" | "RESTORE_OFFICIAL";

export interface PriceChangeRecord {
  id: string;
  originalPrice: string | null;
  newPrice: string | null;
  changedAt: string;
  changedBy: string;
  justification: string;
  referenceSource: string;
  action: PriceChangeAction;
}

export type BudgetCompletionStatus = "DRAFT" | "READY" | "FINALIZED";

export interface BudgetLineItem {
  id: string;
  kind: ItemKind;
  source_key: string;
  reference_key: string;
  region: string;
  regime: RegimeType;
  code: string;
  description: string;
  unit: string;
  quantity: string;
  /** Official unit price from base (decimal string or null) */
  baseUnitPrice: string | null;
  priceStatus: PriceStatus;
  /** Optional manual override price (decimal string or null) */
  manualUnitPrice: string | null;
  useDifferentiatedBdi: boolean;
  category?: ResourceCategory | string;
  memoryLines?: MemoryLine[];
  memorialDescritivo?: string;
  discountPercent?: string;
  /** Trilha cronológica de alterações de preços manuais (Seção 2.2) */
  priceHistory?: PriceChangeRecord[];
  /** GUIDs de origem BIM/IFC (Seção 7.1) */
  bimSourceGuids?: string[];
  /** Referência de origem CAD/DXF (camada/bloco) (Seção 7.2) */
  cadSourceRef?: string;
}

export type BudgetItem = BudgetLineItem;

export interface BudgetStage {
  id: string;
  parentId: string | null;
  name: string;
  order: number;
  items: BudgetLineItem[];
}

export interface ScheduleAllocation {
  /** stageId -> array of monthly percentages as decimal strings (length = months) */
  [stageId: string]: string[];
}

export type MeasurementStatus = "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED";

export type MeasurementHistoryAction =
  | "CREATED"
  | "EDITED"
  | "SUBMITTED"
  | "APPROVED"
  | "REJECTED"
  | "REOPENED";

export interface MeasurementHistoryEvent {
  id: string;
  action: MeasurementHistoryAction;
  timestamp: string;
  actor: string;
  note?: string;
}

export interface MeasurementEntry {
  itemId: string;
  quantityMeasured: string;
  notes?: string;
}

export interface MeasurementBulletin {
  id: string;
  number: number;
  title: string;
  date: string;
  periodStart: string;
  periodEnd: string;
  responsible?: string;
  notes: string;
  entries: Record<string, string>; // itemId -> quantityMeasured in this bulletin
  /** Contract quantities and prices captured at approval. Older bulletins may lack a snapshot. */
  approvedSnapshot?: Record<string, {
    item: BudgetLineItem;
    stageId: string;
    itemCodePath: string;
    contractedQty: string;
    unitPriceWithBdi: string;
    contractedValue: string;
  }>;
  entryNotes?: Record<string, string>; // itemId -> optional observation per item
  /** Status do fluxo de medição (legados sem status migram para APPROVED) */
  status?: MeasurementStatus;
  submittedAt?: string | null;
  submittedBy?: string | null;
  approvedAt?: string | null;
  approvedBy?: string | null;
  rejectedAt?: string | null;
  rejectedBy?: string | null;
  rejectionReason?: string | null;
  history?: MeasurementHistoryEvent[];
  createdAt?: string;
  updatedAt?: string;
}

export interface BudgetRevision {
  id: string;
  code: string;
  label: string;
  notes: string;
  createdAt: string;
  totalWithoutBdi: string;
  totalWithBdi: string;
  itemCount: number;
  defaultSourceKey: string;
  defaultReferenceKey: string;
  defaultRegion: string;
  defaultRegime: RegimeType;
  snapshot: {
    stages: BudgetStage[];
    bdiPadrao: string;
    bdiDiferenciado: string;
    roundingConfig?: RoundingConfig;
    groupDiscounts?: Record<string, string>;
  };
}

export interface Budget {
  id: string;
  name: string;
  client: string;
  city: string;
  uf: string;
  obraType: string;
  areaM2: string;
  obraEndereco?: string;
  clientDocument?: string;
  processoLicitacao?: string;
  responsavelTecnico: string;
  responsavelTitulo?: string;
  creaCau: string;
  artRrt?: string;
  defaultSourceKey: string;
  defaultReferenceKey: string;
  defaultRegion: string;
  defaultRegime: RegimeType;
  bdiPadrao: string; // percentage e.g. "24.23"
  bdiDiferenciado: string; // percentage e.g. "14.02"
  bdiParams: BdiParams;
  bdiDiffParams: BdiParams;
  encargos: EncargosConfig;
  stages: BudgetStage[];
  scheduleMonths: number;
  schedule: ScheduleAllocation;
  measurements: MeasurementBulletin[];
  roundingConfig?: RoundingConfig;
  groupDiscounts?: Record<string, string>;
  revisions?: BudgetRevision[];
  // Fase 3 — Gestão de Obra, Planejamento, Suprimentos, Contratos e Financeiro
  gantt?: GanttPlan;
  msProjectSchedule?: MsProjectSchedule;
  /** B16: qual fonte vale para o cronograma físico-financeiro. O cronograma salvo nunca é apagado ao aplicar o Gantt. */
  scheduleSource?: "msproject" | "gantt" | "schedule";
  rdoEntries?: RdoEntry[];
  suppliers?: Supplier[];
  requisitions?: PurchaseRequisition[];
  purchaseOrders?: PurchaseOrder[];
  additives?: ContractAdditive[];
  inccConfig?: InccConfig;
  expenses?: FinancialExpense[];
  // Sprint 6B — Mapa Comparativo de Propostas de Empreiteiras
  bidProposals?: ContractorBidProposal[];
  winningProposalId?: string | null;
  // Seção 2.3 — Status de conclusão e trava de integridade
  completionStatus?: BudgetCompletionStatus;
  finalizedAt?: string | null;
  finalizedBy?: string | null;
  // Seção 7 — Regras de mapeamento BIM/IFC e CAD/DXF
  bimMappingRules?: BimMappingRule[];
  cadMappingRules?: CadMappingRule[];
  // Fase 4 — Sincronização em Nuvem
  cloudVersion?: number;
  cloudSyncedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  notes?: string;
}

export interface CompanySettings {
  razaoSocial: string;
  cnpj: string;
  endereco: string;
  cidadeUf: string;
  telefone: string;
  email: string;
  responsavelTecnico: string;
  responsavelTitulo?: string;
  creaCau: string;
  artRrt?: string;
  logoDataUrl: string | null;
}

export interface ApiConfig {
  enabled: boolean;
  baseUrl: string;
}

export type ActiveTab =
  | "dashboard"
  | "orcamentos"
  | "planilha"
  | "integridade"
  | "bim"
  | "composicoes"
  | "bdi"
  | "encargos"
  | "curva-abc"
  | "cronograma"
  | "gantt"
  | "medicoes"
  | "rdo"
  | "compras"
  | "financeiro"
  | "bases"
  | "relatorios"
  | "empresa"
  | "conta-equipe"
  | "planos"
  | "parametrico-cub"
  | "evm"
  | "propostas"
  | "portal-cliente"
  | "auditoria"
  | "auditoria-auto"
  | "comparador-bases"
  | "assistente";


// ======================== FASE 3 TYPES ========================

export type GanttCalendarMode = "DIAS_UTEIS" | "DIAS_CORRIDOS";

export interface GanttTask {
  id: string;
  stageId?: string | null;
  code: string;
  name: string;
  durationDays: number;
  predecessors: string[];
  progressPercent: string;
  baselineStartOffset?: number;
  baselineDurationDays?: number;
  notes?: string;
}

export interface GanttPlan {
  projectStartDate: string; // YYYY-MM-DD
  calendarMode: GanttCalendarMode;
  tasks: GanttTask[];
  baselineSavedAt?: string | null;
}

export type WeatherCondition = "SOL" | "NUBLADO" | "CHUVA" | "IMPRATICAVEL";

export interface RdoWorkforceEntry {
  id: string;
  role: string;
  ownCount: number;
  outsourcedCount: number;
  hours?: number;
}

export interface RdoEquipmentEntry {
  id: string;
  name: string;
  quantity: number;
  status: "OPERANDO" | "PARADO" | "MANUTENCAO";
}

export interface RdoActivityEntry {
  id: string;
  stageId?: string | null;
  budgetItemId?: string | null;
  scheduleTaskId?: string | null;
  description: string;
  progressNote?: string;
  percentDay?: number;
}

export interface RdoPhotoEntry {
  id: string;
  caption: string;
  dataUrl: string;
  takenAt?: string;
  sizeBytes?: number;
  originalBytes?: number;
  reductionPercent?: number;
  cloudAssetId?: string;
  cloudUrl?: string;
  /** Miniatura leve (<=8KB) para sync na nuvem enquanto a foto completa fica no IndexedDB */
  thumbnailDataUrl?: string;
  storedInIdb?: boolean;
}

export interface RdoEntry {
  id: string;
  number: number;
  date: string; // YYYY-MM-DD
  weatherMorning: WeatherCondition;
  weatherAfternoon: WeatherCondition;
  weatherNight: WeatherCondition;
  workforce: RdoWorkforceEntry[];
  equipment: RdoEquipmentEntry[];
  activities: RdoActivityEntry[];
  occurrences: string;
  inspectionNotes: string;
  photos: RdoPhotoEntry[];
  workCondition?: "NORMAL" | "PARCIAL" | "PARALISADA";
  location?: RdoLocation;
  structuredOccurrences?: RdoOccurrenceEntry[];
  approvedBy?: string;
  approvedAt?: string;
  signatureNote?: string;
  status: "RASCUNHO" | "ASSINADO";
  createdAt: string;
}

export interface Supplier {
  id: string;
  name: string;
  cnpj: string;
  contact: string;
  email?: string;
  phone?: string;
  category: string;
}

export interface PurchaseRequisitionItem {
  id: string;
  code: string;
  description: string;
  unit: string;
  category: string;
  budgetedQuantity: string;
  requestedQuantity: string;
  budgetedUnitPrice: string;
}

export interface QuotationQuote {
  supplierId: string;
  unitPrice: string;
  deliveryDays?: number;
  paymentTerms?: string;
  notes?: string;
}

export interface PurchaseRequisition {
  id: string;
  code: string;
  title: string;
  createdAt: string;
  neededBy: string;
  status: "ABERTA" | "COTACAO" | "APROVADA" | "CONCLUIDA";
  items: PurchaseRequisitionItem[];
  quotes: Record<string, QuotationQuote[]>;
}

export type PurchaseOrderStatus = "ABERTA" | "APROVADA" | "ENTREGUE" | "CANCELADA";

export interface PurchaseOrderItem {
  id: string;
  code: string;
  description: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  budgetedUnitPrice: string;
  stageId?: string | null;
}

export interface PurchaseOrder {
  id: string;
  number: string;
  requisitionId?: string | null;
  supplierId: string;
  supplierName: string;
  stageId?: string | null;
  issueDate: string;
  expectedDelivery: string;
  status: PurchaseOrderStatus;
  notes: string;
  items: PurchaseOrderItem[];
}

export type ContractWorkCategory = "OBRA_NOVA" | "REFORMA";

export interface AdditiveItemChange {
  id: string;
  kind: "ALTERACAO" | "ITEM_NOVO";
  itemId?: string | null;
  stageId: string;
  code: string;
  description: string;
  unit: string;
  originalQuantity: string;
  deltaQuantity: string;
  unitPriceWithBdi: string;
  justification?: string;
}

export interface ContractAdditive {
  id: string;
  number: number;
  title: string;
  date: string;
  status: "RASCUNHO" | "APROVADO";
  workCategory: ContractWorkCategory;
  extraDays: number;
  justification: string;
  changes: AdditiveItemChange[];
}

export interface InccIndexEntry {
  month: string; // YYYY-MM
  label: string;
  value: string;
  series: "INCC-DI" | "INCC-M";
}

export interface InccConfig {
  baseMonth: string;
  baseIndex: string;
  series: "INCC-DI" | "INCC-M";
  indices: InccIndexEntry[];
  appliedBulletins: Record<string, { targetMonth: string; targetIndex: string }>;
}

export type ExpenseStatus = "PREVISTO" | "PAGO";

export interface FinancialExpense {
  id: string;
  invoiceNumber: string;
  description: string;
  stageId: string;
  supplierId?: string | null;
  supplierName: string;
  purchaseOrderId?: string | null;
  costCenter: string;
  dueDate: string; // YYYY-MM-DD
  paidDate?: string | null;
  amount: string;
  status: ExpenseStatus;
  notes?: string;
}


// ======================== FASE 4 TYPES (SAAS COMERCIAL) ========================

export type UserRole =
  | "OWNER"
  | "ADMIN"
  | "ORCAMENTISTA"
  | "ENGENHEIRO_OBRA"
  | "VISUALIZADOR";

export type SaasPermission =
  | "budget:read"
  | "budget:write"
  | "budget:delete"
  | "rdo:write"
  | "measurement:write"
  | "procurement:write"
  | "finance:write"
  | "team:manage"
  | "billing:manage"
  | "audit:read"
  | "bases:sync";

export type PlanKey = "PREMIUM" | "EMPRESA" | "FREE" | "PRO";
export type SubscriptionStatus = "ACTIVE" | "TRIALING" | "TRIAL_EXPIRED" | "PAST_DUE" | "CANCELED";
export type BillingProvider = "ASAAS";
export type BillingCycle = "MONTHLY" | "ANNUAL";
export type PaymentMethod = "PIX" | "BOLETO" | "CREDIT_CARD";

export interface PlanDefinition {
  key: PlanKey;
  name: string;
  tagline: string;
  priceMonthlyBrl: number;
  priceAnnualBrl: number;
  maxBudgets: number;
  maxMembers: number;
  maxCustomBases: number;
  auditRetentionDays: number;
  monthlyAutoBases: boolean;
  apiAccess: boolean;
  highlighted?: boolean;
  features: string[];
}

export interface TeamMember {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  status: "ACTIVE" | "INVITED";
  createdAt: string;
}

export interface CloudSession {
  accessToken: string;
  refreshToken: string;
  userId: string;
  email: string;
  fullName: string;
  organizationId: string;
  organizationName: string;
  role: UserRole;
  planKey: PlanKey;
  subscriptionStatus: SubscriptionStatus;
  trialEndsAt?: string | null;
  trialDaysRemaining?: number;
  trialExpired?: boolean;
  cardVerificationMode?: string;
  cardBrand?: string;
  cardLast4?: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  userEmail: string;
  userRole: UserRole;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  details: string;
  origin: "LOCAL" | "CLOUD";
}

export interface CloudSyncConflict {
  budgetId: string;
  budgetName: string;
  localVersion: number;
  cloudVersion: number;
  localUpdatedAt: string;
  cloudUpdatedAt: string;
}

export interface CloudSyncSummary {
  syncedAt: string;
  pushedCount: number;
  pulledCount: number;
  conflicts: CloudSyncConflict[];
  mode: "LOCAL" | "CLOUD";
}

export interface SaasState {
  localRole: UserRole;
  localUserEmail: string;
  localUserName: string;
  organizationName: string;
  planKey: PlanKey;
  subscriptionStatus: SubscriptionStatus;
  billingProvider: BillingProvider | null;
  billingCycle: BillingCycle;
  members: TeamMember[];
  auditLogs: AuditLogEntry[];
  cloudSession: CloudSession | null;
  lastSync: CloudSyncSummary | null;
}

// ======================== SPRINT 6B TYPES ========================

export interface ContractorBidProposal {
  id: string;
  contractorName: string;
  cnpj: string;
  deliveryDays: number;
  notes: string;
  /** stageId -> proposed total value (decimal string in BRL) */
  stagePrices: Record<string, string>;
  createdAt: string;
}


// ======================== MS PROJECT SCHEDULE TYPES ========================

export type MsProjectWorkweek = "MON_FRI" | "MON_SAT";
export type MsProjectLinkType = "FS" | "SS" | "FF" | "SF";
export type MsProjectDistributionCurve = "linear" | "s-curve" | "front" | "back";

export interface MsProjectPredecessor {
  taskId: string;
  type: MsProjectLinkType;
  lagDays: number;
}

export interface MsProjectTask {
  id: string;
  uid: number;
  wbs: string;
  name: string;
  parentId: string | null;
  isSummary?: boolean;
  isMilestone?: boolean;
  durationDays: number;
  manualStartDate?: string | null;
  predecessors: MsProjectPredecessor[];
  percentComplete: number;
  cost: number;
  distributionCurve: MsProjectDistributionCurve;
  resource?: string;
  notes?: string;
  budgetStageId?: string | null;
  budgetItemId?: string | null;
  collapsed?: boolean;
}

export interface MsProjectBaselineTask {
  taskId: string;
  startDate: string;
  finishDate: string;
  durationDays: number;
  cost: number;
}

export interface MsProjectBaseline {
  savedAt: string;
  label: string;
  tasks: Record<string, MsProjectBaselineTask>;
  monthlyTotals: Record<string, number>;
}

export interface MsProjectSchedule {
  projectStartDate: string; // YYYY-MM-DD
  workweek: MsProjectWorkweek;
  useBrazilianHolidays: boolean;
  tasks: MsProjectTask[];
  baseline?: MsProjectBaseline | null;
  updatedAt: string;
}


// ======================== SECTION 7 — BIM, CAD, RDO TYPES ========================

export interface BimMappingRule {
  id: string;
  ifcClass: string;
  materialPattern?: string;
  objectTypePattern?: string;
  metric: "area" | "volume" | "length" | "count";
  sourceKey: string;
  compositionCode: string;
  description: string;
  unit: string;
  unitPrice: string | null;
  category?: string;
  updatedAt: string;
}

export interface CadMappingRule {
  id: string;
  matchKind: "LAYER" | "BLOCK";
  pattern: string;
  metric: "length" | "area" | "count";
  sourceKey: string;
  compositionCode: string;
  description: string;
  unit: string;
  unitPrice: string | null;
  category?: string;
  updatedAt: string;
}

export interface RdoLocation {
  lat: number;
  lng: number;
  accuracy?: number;
  address?: string;
  source?: "GPS" | "MAPA" | "MANUAL";
}

export type RdoOccurrenceType =
  | "SEGURANCA"
  | "CLIMA"
  | "MATERIAL"
  | "EQUIPAMENTO"
  | "QUALIDADE"
  | "OUTRO";

export type RdoOccurrenceSeverity = "BAIXA" | "MEDIA" | "ALTA";

export interface RdoOccurrenceEntry {
  id: string;
  type: RdoOccurrenceType;
  severity: RdoOccurrenceSeverity;
  description: string;
}
