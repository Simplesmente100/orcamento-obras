import React, { useState } from "react";
import {
  ArrowRight,
  BarChart3,
  Boxes,
  Building2,
  Calculator,
  CalendarRange,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Database,
  FileSpreadsheet,
  GitBranch,
  HardHat,
  Layers,
  Lock,
  Monitor,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
  Wallet,
  X,
} from "lucide-react";
import type { ActiveTab } from "../types";
import { SAAS_PLANS } from "../lib/saasEngine";
import type { ThemeMode } from "../lib/theme";
import { getThemeLabel } from "../lib/theme";
import { BrandLogo } from "./BrandLogo";

interface LandingViewProps {
  onEnterApp: (initialTab?: ActiveTab) => void;
  themeMode: ThemeMode;
  onCycleTheme: () => void;
}

interface PillarTab {
  id: string;
  label: string;
  shortLabel: string;
  badge: string;
  title: string;
  description: string;
  targetTab: ActiveTab;
  ctaLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  highlights: string[];
  metrics: Array<{ label: string; value: string }>;
}

const PILLARS: PillarTab[] = [
  {
    id: "planilha",
    label: "Planilha EAP & Memória de Cálculo",
    shortLabel: "Planilha & MC",
    badge: "Motor Decimal.js + Composições Recursivas",
    title: "Produtividade de planilha desktop com rigor de engenharia",
    description:
      "Edite descrições, unidades, quantidades e preços diretamente na grade com atalhos de teclado, Undo/Redo ilimitado, ações em lote e gaveta de Memória de Cálculo (MC) sincronizada automaticamente com cada serviço.",
    targetTab: "planilha",
    ctaLabel: "Abrir Planilha EAP no App",
    icon: FileSpreadsheet,
    highlights: [
      "Edição inline com Enter, Tab, setas, Esc e colagem em bloco (TSV/Excel)",
      "Avaliador matemático em Decimal.js (fórmulas, C × L × H × repetições e descontos)",
      "Composições recursivas multi-nível com detecção de ciclos e explosão na Curva ABC",
      "Troca de data-base (competência/UF/regime) com comparativo item a item e revisões R00/R01",
    ],
    metrics: [
      { label: "Precisão numérica", value: "Decimal Exato" },
      { label: "Atalhos de grade", value: "Ctrl+Z / TSV" },
      { label: "Rastreabilidade", value: "Fonte + UF + Regime" },
    ],
  },
  {
    id: "licitacao",
    label: "Pacote Licitação (CAIXA / TCU)",
    shortLabel: "Licitação TCU",
    badge: "Acórdão TCU 2622/2013 • Lei 14.133/2021",
    title: "Pronto para protocolar em licitações públicas sem retrabalho",
    description:
      "Audite seu orçamento antes da entrega com pontuação automática de conformidade, calcule o BDI dentro das faixas referenciais do TCU e exporte Excel com fórmulas nativas ou cadernos completos em PDF vetorial.",
    targetTab: "relatorios",
    ctaLabel: "Abrir Pacote de Licitação",
    icon: ShieldCheck,
    highlights: [
      "Auditoria Pré-Licitação (0 a 100) com botão 'Ir corrigir' para itens sem preço, BDI e cronograma",
      "Exportação .xlsx com fórmulas reais (SUM, ROUND, fórmula do BDI TCU, Curva ABC e Curva S)",
      "PDF vetorial com cabeçalho técnico (logo, CNPJ, CREA/CAU), paginação e bloco de assinaturas",
      "Aditivos contratuais (Lei 14.133/2021 Art. 125) com alerta de limites de 25%/50% e INCC-DI",
    ],
    metrics: [
      { label: "Conformidade BDI", value: "TCU 2622/2013" },
      { label: "Fórmulas Excel", value: "100% Nativas" },
      { label: "Aditivos", value: "Lei 14.133/2021" },
    ],
  },
  {
    id: "bim",
    label: "BIM / IFC (QTO) & Importador Excel",
    shortLabel: "BIM & Excel",
    badge: "IFC2x3 / IFC4 • Planilhas CAIXA / SINAPI",
    title: "Extraia quantitativos do modelo IFC ou importe planilhas existentes",
    description:
      "Carregue arquivos .ifc diretamente no navegador, agrupe paredes, lajes, vigas e pilares por pavimento e vincule os quantitativos direto à Memória de Cálculo ([BIM]) — ou importe planilhas Excel/CSV no padrão CAIXA.",
    targetTab: "bim",
    ctaLabel: "Explorar Módulo BIM / IFC",
    icon: Boxes,
    highlights: [
      "Leitura nativa de IFC2x3 e IFC4 no navegador, além de planilhas Revit/Navisworks",
      "Agrupamento por pavimento, classe IFC e tipo com vínculo direto à Memória de Cálculo",
      "Assistente de importação Excel/CSV com detecção automática de hierarquia (1, 1.1, 1.1.1)",
      "Reconciliação de códigos contra bases carregadas mantendo preço da planilha ou adotando o oficial",
    ],
    metrics: [
      { label: "Formatos BIM", value: "IFC2x3 / IFC4" },
      { label: "Planilhas", value: ".xlsx / .xls / .csv" },
      { label: "Vínculo QTO", value: "Tag [BIM] na MC" },
    ],
  },
  {
    id: "gantt",
    label: "Gantt (CPM) & Cronograma Curva S",
    shortLabel: "Gantt & Curva S",
    badge: "Caminho Crítico (CPM) • Baseline × Realizado",
    title: "Planejamento físico-financeiro conectado às etapas da EAP",
    description:
      "Planeje prazos em dias úteis ou corridos com dependências Término-Início, destaque automático do Caminho Crítico em vermelho e sincronização direta com o Cronograma Físico-Financeiro e a Curva S.",
    targetTab: "gantt",
    ctaLabel: "Abrir Gantt (CPM)",
    icon: CalendarRange,
    highlights: [
      "Cálculo automático de folgas e Caminho Crítico (CPM) com proteção contra ciclos",
      "Comparativo visual de Linha de Base (Baseline) contra avanço realizado em campo",
      "Sincronização em 1 clique do Gantt para os desembolsos mensais do Cronograma",
      "Gráfico de Curva S acumulada e validação automática de 100% por etapa",
    ],
    metrics: [
      { label: "Algoritmo", value: "CPM (Folgas)" },
      { label: "Calendário", value: "Úteis / Corridos" },
      { label: "Integração", value: "EAP ↔ Curva S" },
    ],
  },
  {
    id: "obra",
    label: "Diário de Obra (RDO), Compras & Financeiro",
    shortLabel: "RDO & Compras",
    badge: "Execução de Campo • Mapa de Cotação • Fluxo de Caixa",
    title: "Do orçamento aprovado até a medição e o pagamento no canteiro",
    description:
      "Registre o RDO com clima, efetivo, equipamentos e fotos, transforme a explosão da Curva ABC em requisições e mapas comparativos de cotação, e acompanhe Orçado × Medido × Comprometido × Pago em tempo real.",
    targetTab: "financeiro",
    ctaLabel: "Abrir Controle Financeiro",
    icon: Wallet,
    highlights: [
      "Diário de Obra (RDO) com fotos com legenda e exportação em PDF diário ou consolidado",
      "Saldo a comprar alimentado pela explosão analítica da Curva ABC e mapa de cotações",
      "Emissão de Ordens de Compra (OC) com envio automático para o livro financeiro da obra",
      "Controle por etapa comparando Orçado, Medido (c/ INCC), Comprometido e Pago",
    ],
    metrics: [
      { label: "RDO", value: "PDF + Fotos" },
      { label: "Suprimentos", value: "Mapa + OCs" },
      { label: "Visão Financeira", value: "4 Colunas/Etapa" },
    ],
  },
  {
    id: "saas",
    label: "SaaS Multi-Tenant, RBAC & Auditoria",
    shortLabel: "SaaS & RBAC",
    badge: "FastAPI + PostgreSQL Multi-Schema • Docker Ready",
    title: "Pronto para rodar local no navegador ou escalar em nuvem",
    description:
      "Comece imediatamente offline em IndexedDB e, quando sua equipe crescer, conecte o backend FastAPI com organizações isoladas, 5 perfis RBAC, trilha de auditoria e worker mensal de carga das bases oficiais.",
    targetTab: "conta-equipe",
    ctaLabel: "Ver Conta, Nuvem & RBAC",
    icon: Lock,
    highlights: [
      "5 perfis RBAC: Proprietário, Admin, Orçamentista, Engenheiro de Obra e Visualizador",
      "Trilha de auditoria exportável em CSV/JSON para governança e compliance",
      "PostgreSQL multi-schema preservando um schema isolado por source_key oficial",
      "Docker Compose + Nginx + worker mensal do extrator-multi-bases prontos para deploy",
    ],
    metrics: [
      { label: "Perfis RBAC", value: "5 Níveis" },
      { label: "Banco Oficial", value: "Multi-Schema PG" },
      { label: "Operação", value: "Local + Nuvem" },
    ],
  },
];

const COMPARISON_ROWS = [
  {
    feature: "Precisão de arredondamento (centavos e TCU)",
    manual: "Erros de ponto flutuante (IEEE 754) e somas divergentes",
    pro: "Motor Decimal.js exato com regras configuráveis por etapa e item",
  },
  {
    feature: "Troca de data-base SINAPI / SEINFRA / SICRO",
    manual: "PROCV manual sujeito a códigos quebrados e regime misturado",
    pro: "Troca assistida com prévia de variação (R$ e %), backup e alertas de status",
  },
  {
    feature: "Auditoria pré-licitação CAIXA / TCU",
    manual: "Conferência visual demorada em dezenas de abas",
    pro: "Score automático 0–100 apontando preço zero, BDI fora da faixa e cronograma",
  },
  {
    feature: "Explosão de Curva ABC de Insumos",
    manual: "Difícil de manter com composições auxiliares multi-nível",
    pro: "Explosão recursiva automática com proteção contra ciclos e Pareto",
  },
  {
    feature: "BDI Padrão × BDI Diferenciado (Materiais/Equip.)",
    manual: "Fórmulas duplicadas manualmente em cada linha",
    pro: "Acórdão TCU 2622/2013 nativo com aplicação por item ou em lote",
  },
  {
    feature: "Integração Orçamento → Compras → Financeiro",
    manual: "Planilhas desconectadas entre orçamento e canteiro",
    pro: "Saldo a comprar da Curva ABC, Mapa de Cotação, OCs, RDO e Fluxo de Caixa",
  },
];

const FAQ_ITEMS = [
  {
    q: "Como importo as bases oficiais geradas pelo extrator-multi-bases?",
    a: "Abra o módulo 'Bases de Dados' dentro da plataforma e selecione qualquer arquivo .sqlite gerado pelo extrator_multi_bases_v1_1 (SINAPI, SEINFRA/CE, SICRO, ORSE etc.). A leitura ocorre localmente via WebAssembly (sql.js), preservando o isolamento de source_key, competência, UF, regime e price_status — sem enviar seus arquivos para terceiros.",
  },
  {
    q: "O OrçaObras Pro funciona offline direto no navegador?",
    a: "Sim. No Modo Local, seus orçamentos, composições próprias, configurações da empresa e bases importadas ficam salvos no IndexedDB do seu navegador com backup/restauração em JSON. Quando quiser colaboração em equipe, basta conectar a URL do backend SaaS na tela Conta, Nuvem & Equipe.",
  },
  {
    q: "O sistema segue o Acórdão TCU 2622/2013 e a Lei 14.133/2021?",
    a: "Sim. A calculadora de BDI implementa a fórmula oficial do Acórdão TCU 2622/2013 com verificação das faixas (1º Quartil, Médio e 3º Quartil) por tipologia de obra e suporte a BDI Diferenciado. O módulo de Aditivos Contratuais calcula acréscimos e supressões sem compensação conforme o Art. 125 da Lei 14.133/2021, com alertas de 25% e 50%.",
  },
  {
    q: "O Excel exportado vem com fórmulas reais ou apenas valores estáticos?",
    a: "Vem com fórmulas nativas do Excel (SUM, ROUND, fórmula do BDI TCU, Encargos Grupos A–D, Curva ABC e Curva S no Cronograma), além da folha de rosto vinculada às abas — pronto para conferência por órgãos públicos, bancos e equipes de orçamento.",
  },
  {
    q: "Posso importar quantitativos de modelos BIM (.ifc)?",
    a: "Sim. O módulo BIM / IFC (QTO) lê arquivos IFC2x3 e IFC4 diretamente no navegador (além de planilhas do Revit/Navisworks), agrupa elementos por pavimento e classe IFC e permite vincular cada quantitativo a um serviço da planilha preenchendo automaticamente a Memória de Cálculo com a tag [BIM].",
  },
  {
    q: "Como funciona para rodar em servidor próprio com minha marca e equipe?",
    a: "O repositório inclui o backend completo em FastAPI (backend/app/), worker mensal de atualização de bases, PostgreSQL multi-schema, docker-compose.yml e guia de deploy (backend/DEPLOY.md) para VPS Docker, Railway ou Render com domínio próprio e HTTPS.",
  },
];

export const LandingView: React.FC<LandingViewProps> = ({
  onEnterApp,
  themeMode,
  onCycleTheme,
}) => {
  const [activePillarId, setActivePillarId] = useState<string>(PILLARS[0].id);
  const [billingCycle, setBillingCycle] = useState<"MONTHLY" | "ANNUAL">("ANNUAL");
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);

  const activePillar = PILLARS.find((p) => p.id === activePillarId) ?? PILLARS[0];
  const plans = [SAAS_PLANS.FREE, SAAS_PLANS.PRO, SAAS_PLANS.EMPRESA];

  const ThemeIcon = themeMode === "dark" ? Moon : themeMode === "system" ? Monitor : Sun;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Fixed Navbar */}
      <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/90 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-950/90">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <a href="#topo" className="focus:outline-none">
            <BrandLogo size="md" showSubtitle subtitle="Engenharia de Custos • Multi-Bases" />
          </a>

          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300 md:flex">
            <a href="#recursos" className="hover:text-brand-600 dark:hover:text-brand-400 transition-colors">
              Recursos
            </a>
            <a href="#comparativo" className="hover:text-brand-600 dark:hover:text-brand-400 transition-colors">
              Licitações
            </a>
            <a href="#diferenciais" className="hover:text-brand-600 dark:hover:text-brand-400 transition-colors">
              Engenharia
            </a>
            <a href="#planos" className="hover:text-brand-600 dark:hover:text-brand-400 transition-colors">
              Planos
            </a>
            <a href="#faq" className="hover:text-brand-600 dark:hover:text-brand-400 transition-colors">
              FAQ
            </a>
          </nav>

          <div className="flex items-center gap-2">
            <button
              onClick={onCycleTheme}
              title={`Tema atual: ${getThemeLabel(themeMode)} (clique para alternar)`}
              aria-label="Alternar tema claro ou escuro"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 transition-colors"
            >
              <ThemeIcon className="h-4 w-4" />
              <span className="hidden xl:inline">{getThemeLabel(themeMode)}</span>
            </button>

            <button
              onClick={() => onEnterApp("conta-equipe")}
              className="hidden rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800 sm:inline-flex transition-colors"
            >
              Entrar
            </button>

            <button
              onClick={() => onEnterApp("dashboard")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 transition-colors"
            >
              <span>Abrir App Grátis</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section
        id="topo"
        className="relative overflow-hidden border-b border-slate-200/80 bg-gradient-to-b from-white via-slate-50 to-slate-100/70 dark:border-slate-800/80 dark:from-slate-950 dark:via-slate-950 dark:to-slate-900/80"
      >
        {/* Subtle technical blueprint grid */}
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.04] dark:opacity-[0.07]"
          style={{
            backgroundImage:
              "linear-gradient(to right, #2563eb 1px, transparent 1px), linear-gradient(to bottom, #2563eb 1px, transparent 1px)",
            backgroundSize: "36px 36px",
          }}
        />

        <div className="relative mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8 lg:py-20">
          <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-12">
            {/* Hero Copy */}
            <div className="lg:col-span-6 space-y-6">
              <div className="inline-flex flex-wrap items-center gap-2 rounded-full border border-brand-200 bg-brand-50 px-3.5 py-1.5 text-xs font-semibold text-brand-800 dark:border-brand-800/80 dark:bg-brand-950/80 dark:text-brand-300">
                <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                <span>SINAPI • SEINFRA/CE • SICRO • ORSE • TCU 2622/2013 • Lei 14.133/2021</span>
              </div>

              <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-5xl sm:leading-[1.1]">
                Orçamentação de obras com rigor técnico, da{" "}
                <span className="text-brand-600 dark:text-brand-400">EAP à medição em campo</span>.
              </h1>

              <p className="max-w-xl text-base leading-relaxed text-slate-600 dark:text-slate-300 sm:text-lg">
                Plataforma completa para engenheiros orçamentistas, construtoras e licitantes:
                planilha estilo Excel com precisão decimal, Memória de Cálculo, BIM/IFC, Gantt CPM,
                Diário de Obra, Compras e importação direta dos bancos <code>.sqlite</code> oficiais.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  onClick={() => onEnterApp("dashboard")}
                  className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-6 py-3.5 text-sm font-bold text-white shadow-lg shadow-brand-600/20 hover:bg-brand-700 transition-all"
                >
                  <span>Testar Plataforma Agora — Grátis</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
                <button
                  onClick={() => onEnterApp("planilha")}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-3.5 text-sm font-semibold text-slate-800 shadow-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800 transition-all"
                >
                  <FileSpreadsheet className="h-4 w-4 text-brand-600 dark:text-brand-400" />
                  <span>Explorar Orçamento Exemplo</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                  Sem cadastro obrigatório para testar
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                  Dados salvos localmente (IndexedDB)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                  Backend FastAPI + Docker incluso
                </span>
              </div>
            </div>

            {/* Rich App Preview Card */}
            <div className="lg:col-span-6">
              <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/10 dark:border-slate-800 dark:bg-slate-900 dark:shadow-black/50">
                {/* Mock Window Chrome */}
                <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-4 py-2.5 text-xs text-slate-300 dark:border-slate-800">
                  <div className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
                    <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-500/80" />
                    <span className="ml-2 font-mono text-[11px] text-slate-400">
                      Residência Unifamiliar 140m² — SINAPI 2026-02 (CE • Não Desonerada)
                    </span>
                  </div>
                  <span className="rounded bg-brand-600/30 px-2 py-0.5 font-mono text-[10px] font-semibold text-brand-300">
                    BDI 24,23%
                  </span>
                </div>

                {/* Preview Body */}
                <div className="p-4 sm:p-5 space-y-4">
                  {/* Top KPI Strip */}
                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Total c/ BDI
                      </div>
                      <div className="mt-1 font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white sm:text-base">
                        R$ 418.920,45
                      </div>
                      <div className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                        R$ 2.992,29 / m²
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Auditoria Edital
                      </div>
                      <div className="mt-1 flex items-baseline gap-1.5">
                        <span className="font-mono text-sm font-bold tabular-nums text-emerald-600 dark:text-emerald-400 sm:text-base">
                          96 / 100
                        </span>
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                          TCU OK
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500">0 itens sem preço</div>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Curva ABC (A)
                      </div>
                      <div className="mt-1 font-mono text-sm font-bold tabular-nums text-brand-600 dark:text-brand-400 sm:text-base">
                        79,4%
                      </div>
                      <div className="text-[10px] text-slate-500">12 insumos críticos</div>
                    </div>
                  </div>

                  {/* Mini EAP Table */}
                  <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-100 text-[10px] font-semibold uppercase tracking-wider text-slate-600 dark:bg-slate-800/80 dark:text-slate-300">
                        <tr>
                          <th className="px-3 py-2">Item / Serviço</th>
                          <th className="px-2 py-2 text-center">Base</th>
                          <th className="px-2 py-2 text-right">Qtd</th>
                          <th className="px-3 py-2 text-right">Total c/ BDI</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        <tr className="bg-brand-50/50 font-semibold text-slate-800 dark:bg-brand-950/30 dark:text-slate-100">
                          <td className="px-3 py-1.5" colSpan={3}>
                            02. SUPRAESTRUTURA EM CONCRETO ARMADO
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                            R$ 94.312,80
                          </td>
                        </tr>
                        <tr className="bg-white dark:bg-slate-900">
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[10px] text-slate-400">2.1</span>
                              <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                                Concreto estrutural fck 25 MPa bombeado
                              </span>
                              <span className="shrink-0 rounded bg-amber-100 px-1 py-0.5 text-[9px] font-bold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                                MC
                              </span>
                            </div>
                          </td>
                          <td className="px-2 py-2 text-center font-mono text-[10px] text-brand-600 dark:text-brand-400">
                            SINAPI 92720
                          </td>
                          <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            42,50 m³
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                            R$ 36.185,20
                          </td>
                        </tr>
                        <tr className="bg-white dark:bg-slate-900">
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[10px] text-slate-400">2.2</span>
                              <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                                Armação de pilares e vigas aço CA-50
                              </span>
                              <span className="shrink-0 rounded bg-indigo-100 px-1 py-0.5 text-[9px] font-bold text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300">
                                BIM
                              </span>
                            </div>
                          </td>
                          <td className="px-2 py-2 text-center font-mono text-[10px] text-brand-600 dark:text-brand-400">
                            SINAPI 92762
                          </td>
                          <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            3.120 kg
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                            R$ 41.890,60
                          </td>
                        </tr>
                        <tr className="bg-white dark:bg-slate-900">
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[10px] text-slate-400">2.3</span>
                              <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                                Fôrma de madeira compensada plastificada
                              </span>
                            </div>
                          </td>
                          <td className="px-2 py-2 text-center font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                            SEINFRA C1372
                          </td>
                          <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            185,00 m²
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                            R$ 16.237,00
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  {/* Mini Curva ABC bar */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      <span className="inline-flex items-center gap-1.5">
                        <BarChart3 className="h-3.5 w-3.5 text-brand-500" />
                        Distribuição Curva ABC (Explosão Analítica)
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">A: 79% • B: 15% • C: 6%</span>
                    </div>
                    <div className="mt-2 flex h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                      <div className="bg-brand-600" style={{ width: "79%" }} />
                      <div className="bg-amber-500" style={{ width: "15%" }} />
                      <div className="bg-emerald-500" style={{ width: "6%" }} />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Engineering Differentials Strip */}
      <section id="diferenciais" className="border-b border-slate-200 bg-white py-12 dark:border-slate-800 dark:bg-slate-900/50">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-5">
            {[
              {
                icon: Calculator,
                title: "Aritmética Decimal.js",
                desc: "Zero erro de centavos em multiplicações, BDI e somas de etapas.",
              },
              {
                icon: Database,
                title: "Bases Isoladas",
                desc: "SINAPI, SEINFRA, SICRO e ORSE separados por source_key sem misturar códigos.",
              },
              {
                icon: ClipboardCheck,
                title: "Respeito a price_status",
                desc: "Diferencia preço disponível, zero publicado (PUBLISHED_ZERO) e sem custo.",
              },
              {
                icon: Layers,
                title: "SQLite no Navegador",
                desc: "Importe os bancos .sqlite do extrator-multi-bases sem precisar de servidor.",
              },
              {
                icon: GitBranch,
                title: "Pronto para Escala",
                desc: "Backend FastAPI + PostgreSQL multi-schema + Docker inclusos no repositório.",
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600/10 text-brand-600 dark:bg-brand-500/20 dark:text-brand-400">
                    <Icon className="h-5 w-5" />
                  </div>
                  <h3 className="mt-3 text-sm font-bold text-slate-900 dark:text-white">
                    {item.title}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    {item.desc}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Interactive 6-Pillar Showcase */}
      <section id="recursos" className="py-16 lg:py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-3xl text-center">
            <span className="text-xs font-bold uppercase tracking-widest text-brand-600 dark:text-brand-400">
              Plataforma Ponta a Ponta
            </span>
            <h2 className="mt-2 text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-4xl">
              6 pilares integrados para dominar todo o ciclo da obra
            </h2>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-400 sm:text-base">
              Selecione qualquer módulo abaixo para conhecer os recursos técnicos e abrir direto na plataforma.
            </p>
          </div>

          {/* Pillar Selector Tabs */}
          <div className="mt-10 flex flex-wrap justify-center gap-2">
            {PILLARS.map((pillar) => {
              const Icon = pillar.icon;
              const active = pillar.id === activePillar.id;
              return (
                <button
                  key={pillar.id}
                  onClick={() => setActivePillarId(pillar.id)}
                  className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-semibold transition-all sm:text-sm ${
                    active
                      ? "border-brand-600 bg-brand-600 text-white shadow-md shadow-brand-600/20"
                      : "border-slate-200 bg-white text-slate-700 hover:border-brand-300 hover:text-brand-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-brand-700 dark:hover:text-brand-300"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{pillar.shortLabel}</span>
                </button>
              );
            })}
          </div>

          {/* Active Pillar Card */}
          <div className="mt-8 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl shadow-slate-900/5 dark:border-slate-800 dark:bg-slate-900">
            <div className="grid grid-cols-1 lg:grid-cols-12">
              <div className="p-6 sm:p-10 lg:col-span-7 space-y-5">
                <div className="inline-flex items-center gap-2 rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900 dark:bg-amber-950/70 dark:text-amber-300">
                  <activePillar.icon className="h-3.5 w-3.5" />
                  <span>{activePillar.badge}</span>
                </div>

                <h3 className="text-xl font-extrabold text-slate-900 dark:text-white sm:text-2xl">
                  {activePillar.title}
                </h3>

                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300 sm:text-base">
                  {activePillar.description}
                </p>

                <ul className="space-y-2.5 pt-1">
                  {activePillar.highlights.map((h) => (
                    <li
                      key={h}
                      className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-200"
                    >
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>

                <div className="pt-3">
                  <button
                    onClick={() => onEnterApp(activePillar.targetTab)}
                    className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-5 py-3 text-sm font-bold text-white shadow-sm hover:bg-brand-700 transition-colors"
                  >
                    <span>{activePillar.ctaLabel}</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="flex flex-col justify-between border-t border-slate-200 bg-slate-900 p-6 text-slate-100 sm:p-10 lg:col-span-5 lg:border-l lg:border-t-0 dark:border-slate-800">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-brand-400">
                    Especificação do Módulo
                  </div>
                  <div className="mt-1 text-lg font-bold text-white">{activePillar.label}</div>
                  <div className="mt-6 space-y-3">
                    {activePillar.metrics.map((m) => (
                      <div
                        key={m.label}
                        className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-3"
                      >
                        <span className="text-xs text-slate-400">{m.label}</span>
                        <span className="font-mono text-xs font-bold text-amber-400">{m.value}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="mt-8 rounded-xl border border-brand-800/60 bg-brand-950/50 p-4 text-xs text-slate-300">
                  <div className="font-semibold text-white">Pronto para testar agora</div>
                  <p className="mt-1 leading-relaxed text-slate-400">
                    O aplicativo já vem com uma obra residencial demonstrativa completa (EAP,
                    Gantt, RDO, Compras, Medições e Financeiro) para você avaliar este módulo em
                    segundos.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Practical Comparison Table */}
      <section
        id="comparativo"
        className="border-y border-slate-200 bg-white py-16 dark:border-slate-800 dark:bg-slate-900/50 lg:py-20"
      >
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <span className="text-xs font-bold uppercase tracking-widest text-brand-600 dark:text-brand-400">
              Comparativo Prático
            </span>
            <h2 className="mt-2 text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-3xl">
              Planilhas Manuais vs. OrçaObras Pro
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Elimine fórmulas quebradas, retrabalho na troca de competência SINAPI e desclassificações em licitações.
            </p>
          </div>

          <div className="mt-10 overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-bold uppercase tracking-wider text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                <tr>
                  <th className="px-5 py-4">Desafio no Orçamento</th>
                  <th className="px-5 py-4 text-rose-700 dark:text-rose-400">Planilhas Manuais</th>
                  <th className="px-5 py-4 text-brand-700 dark:text-brand-400">OrçaObras Pro</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {COMPARISON_ROWS.map((row) => (
                  <tr key={row.feature} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-5 py-3.5 font-semibold text-slate-900 dark:text-white">
                      {row.feature}
                    </td>
                    <td className="px-5 py-3.5 text-slate-600 dark:text-slate-400">
                      <span className="inline-flex items-start gap-2">
                        <X className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
                        <span>{row.manual}</span>
                      </span>
                    </td>
                    <td className="px-5 py-3.5 font-medium text-slate-800 dark:text-slate-100">
                      <span className="inline-flex items-start gap-2">
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                        <span>{row.pro}</span>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Pricing Section */}
      <section id="planos" className="py-16 lg:py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <span className="text-xs font-bold uppercase tracking-widest text-brand-600 dark:text-brand-400">
              Planos & Assinatura
            </span>
            <h2 className="mt-2 text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-4xl">
              Comece grátis no navegador e escale com sua equipe
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Planos transparentes alinhados à estrutura SaaS do OrçaObras Pro (Pix, Boleto e Cartão via Asaas ou Stripe).
            </p>

            {/* Billing Cycle Toggle */}
            <div className="mt-6 inline-flex items-center rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-slate-900">
              <button
                onClick={() => setBillingCycle("MONTHLY")}
                className={`rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                  billingCycle === "MONTHLY"
                    ? "bg-brand-600 text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                }`}
              >
                Mensal
              </button>
              <button
                onClick={() => setBillingCycle("ANNUAL")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                  billingCycle === "ANNUAL"
                    ? "bg-brand-600 text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                }`}
              >
                <span>Anual</span>
                <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-300">
                  -20%
                </span>
              </button>
            </div>
          </div>

          <div className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-3">
            {plans.map((plan) => {
              const price =
                billingCycle === "ANNUAL"
                  ? Math.round(plan.priceAnnualBrl / 12)
                  : plan.priceMonthlyBrl;
              const isPro = Boolean(plan.highlighted);

              return (
                <div
                  key={plan.key}
                  className={`relative flex flex-col justify-between rounded-2xl border p-6 sm:p-8 ${
                    isPro
                      ? "border-brand-500 bg-slate-900 text-white shadow-2xl shadow-brand-900/20 ring-2 ring-brand-500/40"
                      : "border-slate-200 bg-white text-slate-900 shadow-sm dark:border-slate-800 dark:bg-slate-900 dark:text-white"
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-lg font-extrabold">{plan.name}</h3>
                      {isPro && (
                        <span className="rounded-full bg-amber-400 px-2.5 py-0.5 text-[11px] font-extrabold text-slate-950">
                          Mais Escolhido
                        </span>
                      )}
                    </div>
                    <p
                      className={`mt-1.5 text-xs ${
                        isPro ? "text-slate-300" : "text-slate-500 dark:text-slate-400"
                      }`}
                    >
                      {plan.tagline}
                    </p>

                    <div className="mt-6 flex items-baseline gap-1">
                      <span className="text-sm font-semibold opacity-75">R$</span>
                      <span className="font-mono text-4xl font-extrabold tabular-nums">
                        {price}
                      </span>
                      <span className="text-xs opacity-75">/mês</span>
                    </div>
                    <div
                      className={`mt-1 text-[11px] ${
                        isPro ? "text-slate-400" : "text-slate-500 dark:text-slate-400"
                      }`}
                    >
                      {plan.priceMonthlyBrl === 0
                        ? "Gratuito para sempre no modo local"
                        : billingCycle === "ANNUAL"
                        ? `Cobrança anual de R$ ${plan.priceAnnualBrl.toLocaleString("pt-BR")}/ano`
                        : "Cobrança mensal sem fidelidade"}
                    </div>

                    <ul className="mt-6 space-y-2.5 text-sm">
                      {plan.features.map((feat) => (
                        <li key={feat} className="flex items-start gap-2.5">
                          <CheckCircle2
                            className={`mt-0.5 h-4 w-4 shrink-0 ${
                              isPro ? "text-amber-400" : "text-emerald-500"
                            }`}
                          />
                          <span className={isPro ? "text-slate-200" : "text-slate-700 dark:text-slate-300"}>
                            {feat}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <button
                    onClick={() => onEnterApp(plan.key === "FREE" ? "dashboard" : "planos")}
                    className={`mt-8 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition-colors ${
                      isPro
                        ? "bg-brand-500 text-white hover:bg-brand-400"
                        : "border border-slate-300 bg-slate-50 text-slate-900 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:hover:bg-slate-700"
                    }`}
                  >
                    <span>
                      {plan.key === "FREE" ? "Começar Grátis Agora" : `Escolher ${plan.name}`}
                    </span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* FAQ Accordion */}
      <section
        id="faq"
        className="border-t border-slate-200 bg-white py-16 dark:border-slate-800 dark:bg-slate-900/50 lg:py-20"
      >
        <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
          <div className="text-center">
            <span className="text-xs font-bold uppercase tracking-widest text-brand-600 dark:text-brand-400">
              Dúvidas Técnicas
            </span>
            <h2 className="mt-2 text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-3xl">
              Perguntas Frequentes
            </h2>
          </div>

          <div className="mt-10 divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {FAQ_ITEMS.map((item, idx) => {
              const isOpen = openFaqIdx === idx;
              return (
                <div key={item.q}>
                  <button
                    onClick={() => setOpenFaqIdx(isOpen ? null : idx)}
                    className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left text-sm font-bold text-slate-900 hover:bg-slate-50 dark:text-white dark:hover:bg-slate-800/50 sm:px-6"
                  >
                    <span>{item.q}</span>
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
                        isOpen ? "rotate-180 text-brand-500" : ""
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-5 pb-5 text-sm leading-relaxed text-slate-600 dark:text-slate-300 sm:px-6">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="bg-slate-900 py-14 text-white">
        <div className="mx-auto flex max-w-5xl flex-col items-center justify-between gap-6 px-4 text-center sm:px-6 lg:flex-row lg:text-left">
          <div>
            <h2 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
              Pronto para montar seu próximo orçamento com padrão profissional?
            </h2>
            <p className="mt-2 text-sm text-slate-300">
              Abra a plataforma agora mesmo, teste o orçamento demonstrativo ou importe seus bancos{" "}
              <code>.sqlite</code> do extrator.
            </p>
          </div>
          <button
            onClick={() => onEnterApp("dashboard")}
            className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-amber-500 px-6 py-3.5 text-sm font-extrabold text-slate-950 shadow-lg hover:bg-amber-400 transition-colors"
          >
            <HardHat className="h-4 w-4" />
            <span>Acessar OrçaObras Pro</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-slate-800 bg-slate-950 py-10 text-xs text-slate-400">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 gap-8 md:grid-cols-4">
            <div className="md:col-span-2 space-y-3">
              <BrandLogo variant="dark" size="sm" showSubtitle subtitle="Engenharia de Custos • Multi-Bases" />
              <p className="max-w-md leading-relaxed text-slate-400">
                Plataforma web de orçamentação de obras, planejamento CPM, execução de campo e
                licitações públicas. Compatível com os bancos SQLite do projeto{" "}
                <code className="text-slate-300">extrator-multi-bases</code>.
              </p>
            </div>

            <div>
              <div className="font-bold uppercase tracking-wider text-slate-200">Módulos</div>
              <ul className="mt-3 space-y-2">
                <li>
                  <button onClick={() => onEnterApp("planilha")} className="hover:text-white">
                    Planilha EAP &amp; Memória
                  </button>
                </li>
                <li>
                  <button onClick={() => onEnterApp("bim")} className="hover:text-white">
                    BIM / IFC (QTO)
                  </button>
                </li>
                <li>
                  <button onClick={() => onEnterApp("gantt")} className="hover:text-white">
                    Gantt (CPM) &amp; Curva S
                  </button>
                </li>
                <li>
                  <button onClick={() => onEnterApp("relatorios")} className="hover:text-white">
                    Auditoria &amp; Pacote Licitação
                  </button>
                </li>
              </ul>
            </div>

            <div>
              <div className="font-bold uppercase tracking-wider text-slate-200">Projeto &amp; Docs</div>
              <ul className="mt-3 space-y-2">
                <li>
                  <a
                    href="https://github.com/Simplesmente100/orcamento-obras"
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-white"
                  >
                    Repositório no GitHub
                  </a>
                </li>
                <li>
                  <button onClick={() => onEnterApp("bases")} className="hover:text-white">
                    Importar Bases (.sqlite)
                  </button>
                </li>
                <li>
                  <button onClick={() => onEnterApp("conta-equipe")} className="hover:text-white">
                    Conectar Backend SaaS
                  </button>
                </li>
              </ul>
            </div>
          </div>

          <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-slate-800/80 pt-6 text-[11px] text-slate-500">
            <span>
              © {new Date().getFullYear()} OrçaObras Pro. Modo demonstração/local executa 100% no
              navegador; preços oficiais devem ser importados via arquivos SQLite do extrator.
            </span>
            <span className="inline-flex items-center gap-1.5 text-slate-400">
              <Building2 className="h-3.5 w-3.5 text-amber-500" />
              Engenharia Civil &amp; Licitações Brasil
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
};
