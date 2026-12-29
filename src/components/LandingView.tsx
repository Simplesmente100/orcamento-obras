import React, { useState } from "react";
import {
  Activity,
  ArrowRight,
  Building2,
  Calculator,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Database,
  FileCheck2,
  Layers,
  Lock,
  Monitor,
  Moon,
  Ruler,
  Scale,
  Share2,
  ShieldCheck,
  Sparkles,
  Sun,
  WifiOff,
} from "lucide-react";
import type { AuthMode } from "../lib/authSession";
import type { ThemeMode } from "../lib/theme";
import { getThemeLabel } from "../lib/theme";
import { BrandLogo } from "./BrandLogo";

interface LandingViewProps {
  onOpenAuth: (mode: AuthMode) => void;
  onEnterAppIfAuthenticated?: () => void;
  themeMode: ThemeMode;
  onCycleTheme: () => void;
}

interface FeatureCard {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  accent: string;
}

const FEATURES: FeatureCard[] = [
  {
    icon: Database,
    title: "Orçamentação & Bases Oficiais",
    description:
      "SINAPI, SEINFRA, ORSE, SICRO e composições próprias com cálculo exato em Decimal.js e troca de data-base.",
    accent: "bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400",
  },
  {
    icon: Ruler,
    title: "Paramétrico CUB & BIM/IFC 3D",
    description:
      "Estime custos em segundos via CUB-SINDUSCON ou importe quantitativos direto de modelos 3D .ifc com prévia interativa.",
    accent: "bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400",
  },
  {
    icon: Activity,
    title: "Cronograma Gantt & EVM",
    description:
      "Caminho crítico CPM, Curva S físico-financeira e análise de Valor Agregado (CPI/SPI) com projeção de término.",
    accent: "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400",
  },
  {
    icon: Scale,
    title: "Compras & Concorrência Lei 14.133",
    description:
      "Mapa comparativo de propostas de empreiteiras com alertas automáticos de inexequibilidade e jogo de planilha.",
    accent: "bg-violet-50 text-violet-600 dark:bg-violet-950/60 dark:text-violet-400",
  },
  {
    icon: ClipboardList,
    title: "RDO Offline & Medições",
    description:
      "Diário de Obra com compressão automática de fotos sem internet no canteiro, boletins de medição e aditivos.",
    accent: "bg-sky-50 text-sky-600 dark:bg-sky-950/60 dark:text-sky-400",
  },
  {
    icon: Share2,
    title: "Relatórios CAIXA/TCU & Portal",
    description:
      "Exporte planilhas Excel com fórmulas nativas, PDFs executivos e compartilhe o avanço no Portal do Cliente.",
    accent: "bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400",
  },
];

const WORKFLOW_STEPS = [
  {
    step: "01",
    title: "Configure sua base",
    description:
      "Defina UF, regime tributário (desonerado ou não) e conecte suas bases SINAPI, SEINFRA ou próprias em segundos.",
  },
  {
    step: "02",
    title: "Monte e audite o orçamento",
    description:
      "Parta do CUB paramétrico ou de um modelo BIM/IFC, ajuste o BDI (TCU 2622/2013) e rode a auditoria pré-licitação.",
  },
  {
    step: "03",
    title: "Acompanhe a obra e compartilhe",
    description:
      "Gerencie medições, RDO offline e Valor Agregado (EVM), entregando transparência total pelo Portal do Cliente.",
  },
];

interface PricingTier {
  id: string;
  name: string;
  tagline: string;
  monthlyPrice: number;
  annualPrice: number;
  highlighted?: boolean;
  badge?: string;
  cta: string;
  features: string[];
}

const PRICING_TIERS: PricingTier[] = [
  {
    id: "premium",
    name: "Premium (7 dias grátis)",
    tagline: "Teste grátis de 7 dias com acesso completo; depois assinatura Premium.",
    monthlyPrice: 149,
    annualPrice: 124,
    highlighted: true,
    badge: "7 dias grátis",
    cta: "Começar teste grátis de 7 dias",
    features: [
      "Até 50 obras na nuvem e até 25 revisões por obra",
      "Base SINAPI oficial carregada + importação de SEINFRA, ORSE e Excel",
      "Visualizador BIM/IFC 3D + quantitativo automático",
      "Cronograma Gantt CPM, Valor Agregado e Concorrência",
      "Exportação Excel CAIXA/TCU com fórmulas nativas",
      "Portal do Cliente compartilhável",
    ],
  },
  {
    id: "enterprise",
    name: "Empresa",
    tagline: "Para construtoras com equipes multi-obra.",
    monthlyPrice: 389,
    annualPrice: 311,
    cta: "Começar com Empresa",
    features: [
      "Tudo do plano Premium",
      "Multi-tenant em nuvem com papéis (RBAC)",
      "RDO com storage S3/R2 de fotos em obra",
      "Trilha de auditoria e convites por e-mail",
      "Acesso API & integração com extrator multi-bases",
      "Suporte prioritário para licitações",
    ],
  },
];

const FAQ_ITEMS = [
  {
    q: "Preciso instalar algum programa no computador?",
    a: "Não. O OrçaObras Pro funciona direto no navegador e pode ser instalado como aplicativo (PWA) no Windows, Mac ou celular, continuando operacional mesmo sem internet no canteiro de obras.",
  },
  {
    q: "As fórmulas de BDI e Encargos seguem o padrão da CAIXA e do TCU?",
    a: "Sim. O cálculo do BDI segue rigorosamente o Acórdão TCU 2622/2013 (com faixas por tipologia de obra), os Encargos Sociais separam grupos A–D e as planilhas Excel exportadas preservam fórmulas nativas auditáveis.",
  },
  {
    q: "Posso importar minhas próprias bases SINAPI, SEINFRA ou planilhas Excel?",
    a: "Sim. Você pode importar arquivos Excel (.xlsx), bancos SQLite do extrator multi-bases e modelos 3D .ifc, além de alternar entre regime desonerado e não desonerado com rastreabilidade completa.",
  },
  {
    q: "Como funciona o Portal do Cliente?",
    a: "Com um clique você gera um link somente leitura ou um arquivo HTML autônomo com o avanço físico-financeiro, Curva S e medições da obra — ocultando automaticamente custos internos e margens de BDI.",
  },
  {
    q: "Onde meus orçamentos ficam salvos?",
    a: "No modo local, seus dados ficam protegidos no IndexedDB do seu navegador com exportação de backup a qualquer momento. No modo nuvem, são sincronizados com isolamento por organização.",
  },
  {
    q: "Posso testar a plataforma antes de assinar um plano?",
    a: "Sim. Você começa com um teste grátis de 7 dias com acesso completo ao Plano Premium (sem cobrança hoje). Após os 7 dias, basta continuar com a assinatura Premium.",
  },
];

export const LandingView: React.FC<LandingViewProps> = ({
  onOpenAuth,
  onEnterAppIfAuthenticated,
  themeMode,
  onCycleTheme,
}) => {
  const [annualBilling, setAnnualBilling] = useState(true);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  const ThemeIcon = themeMode === "dark" ? Moon : themeMode === "system" ? Monitor : Sun;

  const formatBrl = (value: number) =>
    value === 0 ? "R$ 0" : `R$ ${value.toLocaleString("pt-BR")}`;

  return (
    <div className="min-h-screen overflow-x-hidden bg-white text-slate-900 antialiased selection:bg-brand-600 selection:text-white dark:bg-slate-950 dark:text-slate-100">
      {/* Top Navbar */}
      <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/85 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-950/85">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 py-3 sm:gap-4 sm:px-6 sm:py-3.5 lg:px-8">
          <a href="#topo" className="focus:outline-none">
            <BrandLogo size="md" variant="auto" />
          </a>

          <nav
            aria-label="Navegação principal"
            className="hidden items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300 md:flex"
          >
            <a href="#recursos" className="transition-colors hover:text-slate-950 dark:hover:text-white">
              Recursos
            </a>
            <a href="#diferenciais" className="transition-colors hover:text-slate-950 dark:hover:text-white">
              Diferenciais
            </a>
            <a href="#planos" className="transition-colors hover:text-slate-950 dark:hover:text-white">
              Planos
            </a>
            <a href="#faq" className="transition-colors hover:text-slate-950 dark:hover:text-white">
              FAQ
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            <button
              type="button"
              onClick={onCycleTheme}
              title={`Alternar tema (${getThemeLabel(themeMode)})`}
              aria-label="Alternar tema"
              className="inline-flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <ThemeIcon className="h-4 w-4" />
            </button>

            {onEnterAppIfAuthenticated ? (
              <button
                type="button"
                onClick={onEnterAppIfAuthenticated}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-all hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
              >
                <span>Ir para o painel</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onOpenAuth("login")}
                  className="whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs sm:px-3.5 sm:py-2 sm:text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-950 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Entrar
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAuth("register")}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-brand-600 px-2.5 py-1.5 text-xs sm:px-4 sm:py-2 sm:text-sm font-semibold text-white shadow-sm transition-all hover:bg-brand-700"
                >
                  <span>Teste grátis 7 dias</span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section id="topo" className="relative overflow-hidden border-b border-slate-100 dark:border-slate-900">
        {/* Subtle architectural radial glow & fine grid */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(37,99,235,0.08),_transparent_60%)] dark:bg-[radial-gradient(ellipse_at_top,_rgba(59,130,246,0.14),_transparent_58%)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.035] dark:opacity-[0.06]"
          style={{
            backgroundImage:
              "linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)",
            backgroundSize: "48px 48px",
          }}
        />

        <div className="relative mx-auto max-w-7xl px-4 pb-20 pt-16 sm:px-6 sm:pb-24 sm:pt-20 lg:px-8 lg:pb-28 lg:pt-24">
          <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
            {/* Left Copy Column */}
            <div className="lg:col-span-6">
              <div className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white/90 px-3.5 py-1.5 text-xs font-semibold tracking-wide text-slate-700 shadow-xs dark:border-slate-800 dark:bg-slate-900/90 dark:text-slate-300">
                <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                <span>Engenharia de Custos • SINAPI • Lei 14.133</span>
              </div>

              <h1 className="mt-6 text-4xl font-extrabold tracking-tight text-slate-950 dark:text-white sm:text-5xl lg:text-[3.25rem] lg:leading-[1.08]">
                Orçamentos de obras com{" "}
                <span className="bg-gradient-to-r from-brand-600 to-sky-600 bg-clip-text text-transparent dark:from-blue-400 dark:to-amber-300">
                  precisão de engenharia
                </span>
                , do CUB à entrega.
              </h1>

              <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-600 dark:text-slate-400 sm:text-lg">
                Centralize bases oficiais SINAPI e SEINFRA, modelagem paramétrica, Valor Agregado (EVM) e Portal do Cliente em uma plataforma limpa, rápida e pronta para licitações.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => (onEnterAppIfAuthenticated ? onEnterAppIfAuthenticated() : onOpenAuth("register"))}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-brand-600 px-6 py-3.5 text-sm font-semibold text-white shadow-md shadow-brand-600/20 transition-all hover:bg-brand-700 hover:shadow-lg hover:shadow-brand-600/25"
                >
                  <span>{onEnterAppIfAuthenticated ? "Acessar minha área" : "Começar teste grátis de 7 dias"}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>

                {!onEnterAppIfAuthenticated && (
                  <button
                    type="button"
                    onClick={() => onOpenAuth("login")}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-6 py-3.5 text-sm font-semibold text-slate-800 shadow-xs transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                  >
                    <Lock className="h-4 w-4 text-slate-400" />
                    <span>Já tenho conta</span>
                  </button>
                )}
              </div>

              {/* 3 Clean Trust Pills */}
              <div className="mt-9 flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-slate-50/90 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  BDI TCU 2622/2013
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-slate-50/90 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                  <Layers className="h-3.5 w-3.5 text-brand-600 dark:text-blue-400" />
                  Multi-bases SINAPI &amp; SEINFRA
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-slate-50/90 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                  <WifiOff className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                  100% Offline em Obra
                </span>
              </div>
            </div>

            {/* Right Visual Showcase — Calm 3-Card Executive Composition (NO Spreadsheet) */}
            <div className="lg:col-span-6">
              <div className="relative mx-auto max-w-lg lg:max-w-none">
                {/* Ambient subtle backdrop */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -inset-4 rounded-3xl bg-gradient-to-tr from-brand-500/10 via-sky-400/5 to-amber-400/10 blur-2xl dark:from-blue-500/15 dark:to-amber-500/10"
                />

                <div className="relative space-y-4">
                  {/* Card 1: Executive Project Health */}
                  <div className="rounded-2xl border border-slate-200/90 bg-white p-6 shadow-xl shadow-slate-900/5 dark:border-slate-800 dark:bg-slate-900/95 dark:shadow-black/30">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                          <Building2 className="h-3.5 w-3.5 text-brand-600 dark:text-blue-400" />
                          <span className="text-slate-700 dark:text-slate-200">Painel Executivo da Obra</span>
                        </div>
                        <h2 className="mt-1 text-lg font-bold text-slate-900 dark:text-white">
                          Residencial Vista Mar — Torre A
                        </h2>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          SINAPI CE • Regime Desonerado • 4.280 m²
                        </p>
                      </div>
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                        No prazo
                      </span>
                    </div>

                    <div className="mt-6 grid grid-cols-12 items-center gap-5">
                      {/* Minimalist SVG Progress Ring */}
                      <div className="col-span-5 flex items-center gap-3.5">
                        <div className="relative h-20 w-20 shrink-0">
                          <svg viewBox="0 0 80 80" className="h-full w-full -rotate-90" aria-hidden="true">
                            <circle
                              cx="40"
                              cy="40"
                              r="33"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="7"
                              className="text-slate-100 dark:text-slate-800"
                            />
                            <circle
                              cx="40"
                              cy="40"
                              r="33"
                              fill="none"
                              stroke="url(#heroRingGrad)"
                              strokeWidth="7"
                              strokeLinecap="round"
                              strokeDasharray={2 * Math.PI * 33}
                              strokeDashoffset={2 * Math.PI * 33 * (1 - 0.64)}
                            />
                            <defs>
                              <linearGradient id="heroRingGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                                <stop offset="0%" stopColor="#2563EB" />
                                <stop offset="100%" stopColor="#10B981" />
                              </linearGradient>
                            </defs>
                          </svg>
                          <div className="absolute inset-0 flex flex-col items-center justify-center">
                            <span className="text-lg font-extrabold tabular-nums text-slate-900 dark:text-white">
                              64%
                            </span>
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            Avanço Físico
                          </div>
                          <div className="mt-0.5 text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                            R$ 8,42 mi
                          </div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-300">de R$ 13,15 mi</div>
                        </div>
                      </div>

                      {/* Clean EVM Sparkline & CPI/SPI Badges */}
                      <div className="col-span-7 space-y-3">
                        <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950/70">
                          <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            <span>Curva S • Valor Agregado</span>
                            <span className="text-emerald-700 dark:text-emerald-400 font-semibold">+2,4% eficiência</span>
                          </div>
                          <svg viewBox="0 0 220 52" className="h-12 w-full" aria-hidden="true">
                            <path
                              d="M 4 46 C 45 44, 80 34, 125 22 C 165 12, 192 8, 216 6"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeDasharray="4 4"
                              className="text-slate-300 dark:text-slate-700"
                            />
                            <path
                              d="M 4 46 C 45 42, 82 31, 125 19 C 150 13, 165 11, 178 9"
                              fill="none"
                              stroke="#2563EB"
                              strokeWidth="2.8"
                              strokeLinecap="round"
                            />
                            <circle cx="178" cy="9" r="4" fill="#2563EB" />
                            <circle cx="178" cy="9" r="7" fill="#2563EB" fillOpacity="0.18" />
                          </svg>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200/80 bg-emerald-50/80 px-2.5 py-1 text-xs font-semibold tabular-nums text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300">
                            CPI 1,04
                          </span>
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200/80 bg-blue-50/80 px-2.5 py-1 text-xs font-semibold tabular-nums text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/60 dark:text-blue-300">
                            SPI 0,99
                          </span>
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold tabular-nums text-slate-700 dark:border-slate-800 dark:bg-slate-800/80 dark:text-slate-300">
                            BDI 24,80%
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Card 2: BDI & Compliance Pill Card */}
                  <div className="flex flex-col gap-3 rounded-2xl border border-slate-200/90 bg-white/95 p-4 shadow-lg shadow-slate-900/5 dark:border-slate-800 dark:bg-slate-900/95 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3.5">
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/70 dark:text-emerald-400">
                        <FileCheck2 className="h-5 w-5" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-slate-900 dark:text-white">
                            Auditoria Pré-Licitação
                          </span>
                          <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                            98/100
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Conforme Acórdão TCU 2622/2013 • Lei 14.133/2021
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 className="h-4 w-4" />
                      <span>Pronto para envio</span>
                    </div>
                  </div>

                  {/* Card 3: Clean Visual Workflow Strip */}
                  <div className="rounded-2xl border border-slate-200/90 bg-slate-50/90 p-3.5 dark:border-slate-800 dark:bg-slate-900/70">
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                      {[
                        { step: "01", label: "CUB Paramétrico", icon: Ruler },
                        { step: "02", label: "EAP Analítica", icon: Calculator },
                        { step: "03", label: "Gantt & EVM", icon: Activity },
                        { step: "04", label: "Portal do Cliente", icon: Share2 },
                      ].map((item) => {
                        const Icon = item.icon;
                        return (
                          <div
                            key={item.label}
                            className="flex flex-col gap-1.5 rounded-xl border border-slate-200/80 bg-white px-3 py-2.5 shadow-2xs dark:border-slate-800 dark:bg-slate-950/80"
                          >
                            <div className="flex items-center justify-between">
                              <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-brand-50 text-brand-600 dark:bg-blue-950/70 dark:text-blue-400">
                                <Icon className="h-3.5 w-3.5" />
                              </span>
                              <span className="font-mono text-[10px] font-bold text-slate-600 dark:text-slate-300">{item.step}</span>
                            </div>
                            <span className="text-[11px] font-semibold leading-tight text-slate-700 dark:text-slate-200">
                              {item.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Value Pillars Section (#recursos) */}
      <section id="recursos" className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8 lg:py-24">
        <div className="mx-auto max-w-2xl text-center">
          <span className="text-xs font-bold uppercase tracking-widest text-brand-600 dark:text-blue-400">
            Recursos
          </span>
          <h2 className="mt-2.5 text-3xl font-extrabold tracking-tight text-slate-950 dark:text-white sm:text-4xl">
            Tudo o que sua equipe de engenharia precisa em um só lugar
          </h2>
          <p className="mt-3 text-base text-slate-600 dark:text-slate-400">
            Sem planilhas soltas, fórmulas quebradas ou retrabalho entre orçamento, planejamento e canteiro.
          </p>
        </div>

        <div className="mt-14 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((feat) => {
            const Icon = feat.icon;
            return (
              <div
                key={feat.title}
                className="group rounded-2xl border border-slate-200/90 bg-white p-6 transition-all hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-lg hover:shadow-slate-900/5 dark:border-slate-800 dark:bg-slate-900/60 dark:hover:border-slate-700"
              >
                <div className={`inline-flex h-11 w-11 items-center justify-center rounded-xl ${feat.accent}`}>
                  <Icon className="h-5 w-5" />
                </div>
                <h3 className="mt-4 text-base font-bold text-slate-900 dark:text-white">
                  {feat.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                  {feat.description}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Workflow / "Como funciona" Section (#diferenciais) */}
      <section
        id="diferenciais"
        className="border-y border-slate-200/80 bg-slate-50/70 py-20 dark:border-slate-800/80 dark:bg-slate-900/40 lg:py-24"
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <span className="text-xs font-bold uppercase tracking-widest text-brand-600 dark:text-blue-400">
              Como funciona
            </span>
            <h2 className="mt-2.5 text-3xl font-extrabold tracking-tight text-slate-950 dark:text-white sm:text-4xl">
              Da estimativa inicial ao boletim de medição em 3 passos
            </h2>
          </div>

          <div className="mt-14 grid gap-6 lg:grid-cols-3">
            {WORKFLOW_STEPS.map((item) => (
              <div
                key={item.step}
                className="relative rounded-2xl border border-slate-200/90 bg-white p-7 shadow-xs dark:border-slate-800 dark:bg-slate-950/80"
              >
                <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 font-mono text-sm font-bold text-amber-400 dark:bg-slate-800">
                  {item.step}
                </div>
                <h3 className="mt-5 text-lg font-bold text-slate-900 dark:text-white">
                  {item.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                  {item.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Pricing Section (#planos) */}
      <section id="planos" className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8 lg:py-24">
        <div className="mx-auto max-w-2xl text-center">
          <span className="text-xs font-bold uppercase tracking-widest text-brand-600 dark:text-blue-400">
            Planos
          </span>
          <h2 className="mt-2.5 text-3xl font-extrabold tracking-tight text-slate-950 dark:text-white sm:text-4xl">
            Preços transparentes para cada porte de obra
          </h2>
          <p className="mt-3 text-base text-slate-600 dark:text-slate-400">
            Comece gratuitamente e evolua conforme o volume de licitações e obras da sua equipe.
          </p>

          {/* Mensal / Anual Toggle */}
          <div className="mt-7 inline-flex items-center rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => setAnnualBilling(false)}
              className={`rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors ${
                !annualBilling
                  ? "bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              }`}
            >
              Mensal
            </button>
            <button
              type="button"
              onClick={() => setAnnualBilling(true)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors ${
                annualBilling
                  ? "bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              }`}
            >
              <span>Anual</span>
              <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                Até -20%
              </span>
            </button>
          </div>
        </div>

        <div className="mt-12 grid gap-6 lg:grid-cols-3">
          {PRICING_TIERS.map((tier) => {
            const price = annualBilling ? tier.annualPrice : tier.monthlyPrice;
            return (
              <div
                key={tier.id}
                className={`relative flex flex-col rounded-2xl border p-7 transition-all ${
                  tier.highlighted
                    ? "border-brand-600 bg-white shadow-xl shadow-brand-600/10 ring-1 ring-brand-600 dark:border-blue-500 dark:bg-slate-900 dark:ring-blue-500"
                    : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/60"
                }`}
              >
                {tier.badge && (
                  <span className="absolute -top-3 left-7 rounded-full bg-brand-600 px-3 py-0.5 text-[11px] font-bold text-white shadow-xs">
                    {tier.badge}
                  </span>
                )}

                <div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">{tier.name}</h3>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{tier.tagline}</p>

                  <div className="mt-6 flex items-baseline gap-1.5">
                    <span className="text-4xl font-extrabold tracking-tight tabular-nums text-slate-950 dark:text-white">
                      {formatBrl(price)}
                    </span>
                    <span className="text-sm text-slate-500 dark:text-slate-400">/mês</span>
                  </div>
                  {annualBilling && tier.monthlyPrice > tier.annualPrice && (
                    <p className="mt-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                      Desconto real de{" "}
                      {(((tier.monthlyPrice - tier.annualPrice) / tier.monthlyPrice) * 100)
                        .toFixed(1)
                        .replace(".", ",")}
                      % no plano anual
                    </p>
                  )}
                </div>

                <ul className="mt-6 flex-1 space-y-3 text-sm text-slate-600 dark:text-slate-300">
                  {tier.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2.5">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>

                <button
                  type="button"
                  onClick={() => (onEnterAppIfAuthenticated ? onEnterAppIfAuthenticated() : onOpenAuth("register"))}
                  className={`mt-8 w-full rounded-xl px-4 py-3 text-sm font-semibold transition-colors ${
                    tier.highlighted
                      ? "bg-brand-600 text-white hover:bg-brand-700 shadow-sm"
                      : "border border-slate-200 bg-slate-50 text-slate-900 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:hover:bg-slate-700"
                  }`}
                >
                  {tier.cta}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* FAQ Section (#faq) */}
      <section
        id="faq"
        className="border-t border-slate-200/80 bg-slate-50/70 py-20 dark:border-slate-800/80 dark:bg-slate-900/40 lg:py-24"
      >
        <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
          <div className="text-center">
            <span className="text-xs font-bold uppercase tracking-widest text-brand-600 dark:text-blue-400">
              Dúvidas frequentes
            </span>
            <h2 className="mt-2.5 text-3xl font-extrabold tracking-tight text-slate-950 dark:text-white">
              Perguntas frequentes
            </h2>
          </div>

          <div className="mt-10 divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-950/80">
            {FAQ_ITEMS.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q}>
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    className="flex w-full items-center justify-between gap-4 px-6 py-4.5 text-left text-sm font-semibold text-slate-900 transition-colors hover:text-brand-600 dark:text-white dark:hover:text-blue-400"
                    aria-expanded={isOpen}
                  >
                    <span>{item.q}</span>
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
                        isOpen ? "rotate-180 text-brand-600" : ""
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-6 pb-5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Final CTA Banner */}
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="relative overflow-hidden rounded-3xl bg-slate-950 px-6 py-14 text-center text-white shadow-2xl sm:px-12">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,_rgba(37,99,235,0.35),_transparent_55%)]"
          />
          <div className="relative mx-auto max-w-2xl">
            <h2 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
              Pronto para elevar o padrão dos seus orçamentos de obra?
            </h2>
            <p className="mt-3 text-sm text-slate-300 sm:text-base">
              Acesse sua conta ou crie um cadastro gratuito para desbloquear toda a plataforma de engenharia de custos.
            </p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => (onEnterAppIfAuthenticated ? onEnterAppIfAuthenticated() : onOpenAuth("register"))}
                className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-brand-500"
              >
                <span>{onEnterAppIfAuthenticated ? "Abrir meu painel" : "Começar teste grátis de 7 dias"}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
              {!onEnterAppIfAuthenticated && (
                <button
                  type="button"
                  onClick={() => onOpenAuth("login")}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-6 py-3 text-sm font-semibold text-slate-100 transition-colors hover:bg-slate-800"
                >
                  <span>Entrar</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Clean Footer */}
      <footer className="border-t border-slate-200/80 bg-white dark:border-slate-800/80 dark:bg-slate-950">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-4 py-8 sm:flex-row sm:px-6 lg:px-8">
          <div className="flex flex-col items-center gap-1 sm:items-start">
            <BrandLogo size="sm" variant="auto" />
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Engenharia de custos, planejamento e controle de obras no padrão CAIXA e TCU.
            </p>
          </div>
          <div className="flex items-center gap-5 text-xs font-medium text-slate-500 dark:text-slate-400">
            <button
              type="button"
              onClick={() => onOpenAuth("login")}
              className="transition-colors hover:text-slate-900 dark:hover:text-white"
            >
              Entrar
            </button>
            <button
              type="button"
              onClick={() => onOpenAuth("register")}
              className="transition-colors hover:text-slate-900 dark:hover:text-white"
            >
              Criar conta
            </button>
            <span>© {new Date().getFullYear()} OrçaObras Pro</span>
          </div>
        </div>
      </footer>
    </div>
  );
};
