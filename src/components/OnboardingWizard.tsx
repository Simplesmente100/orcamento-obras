import React, { useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Calculator,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  FolderPlus,
  Keyboard,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import type { ActiveTab, RegimeType } from "../types";
import { useApp } from "../context/AppContext";
import { TCU_BDI_PRESETS, calculateTcuBdi } from "../lib/bdi";
import type { OnboardingProfile } from "../lib/onboarding";
import { BrandLogo } from "./BrandLogo";

interface OnboardingWizardProps {
  open: boolean;
  onComplete: (options: { profile: OnboardingProfile; navigateTo?: ActiveTab }) => void;
  onSkip: () => void;
}

const BRAZIL_UFS = [
  "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG",
  "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO",
];

const PROFILES: Array<{
  id: OnboardingProfile;
  title: string;
  desc: string;
}> = [
  {
    id: "CONSTRUTORA",
    title: "Construtora / Incorporadora",
    desc: "Orçamentos executivos, compras, RDO, medições e controle financeiro.",
  },
  {
    id: "LICITACOES",
    title: "Licitações Públicas",
    desc: "Foco em SINAPI/SICRO, BDI TCU 2622/2013, auditoria CAIXA e Lei 14.133.",
  },
  {
    id: "AUTONOMO",
    title: "Engenheiro / Arquiteto Autônomo",
    desc: "Propostas rápidas, memória de cálculo e relatórios com sua marca.",
  },
  {
    id: "ESCRITORIO",
    title: "Escritório de Projetos & BIM",
    desc: "Extração QTO de modelos .ifc, composições próprias e revisões.",
  },
];

export const OnboardingWizard: React.FC<OnboardingWizardProps> = ({
  open,
  onComplete,
  onSkip,
}) => {
  const { company, updateCompany, activeBudget, updateBudget } = useApp();

  const [step, setStep] = useState<number>(1);
  const [razaoSocial, setRazaoSocial] = useState(company.razaoSocial);
  const [responsavelTecnico, setResponsavelTecnico] = useState(company.responsavelTecnico);
  const [creaCau, setCreaCau] = useState(company.creaCau);
  const [defaultUf, setDefaultUf] = useState(activeBudget.uf || "CE");

  const [profile, setProfile] = useState<OnboardingProfile>("CONSTRUTORA");
  const [defaultRegime, setDefaultRegime] = useState<RegimeType>(activeBudget.defaultRegime);
  const [bdiPresetType, setBdiPresetType] = useState<string>(activeBudget.bdiParams.obraType || "EDIFICIOS");
  const [selectedStartTab, setSelectedStartTab] = useState<ActiveTab>("planilha");

  if (!open) return null;

  const handleFinish = (overrideTab?: ActiveTab) => {
    const cityPart = company.cidadeUf.split("-")[0]?.trim() || "Fortaleza";
    updateCompany({
      ...company,
      razaoSocial: razaoSocial.trim() || company.razaoSocial,
      responsavelTecnico: responsavelTecnico.trim() || company.responsavelTecnico,
      creaCau: creaCau.trim() || company.creaCau,
      cidadeUf: `${cityPart} - ${defaultUf}`,
    });

    const preset = TCU_BDI_PRESETS.find((p) => p.obraType === bdiPresetType);
    if (preset) {
      const nextParams = {
        obraType: preset.obraType,
        ...preset.defaults,
      };
      const calc = calculateTcuBdi(nextParams);
      updateBudget({
        ...activeBudget,
        uf: defaultUf,
        defaultRegion: defaultUf,
        defaultRegime,
        responsavelTecnico: responsavelTecnico.trim() || activeBudget.responsavelTecnico,
        creaCau: creaCau.trim() || activeBudget.creaCau,
        bdiParams: nextParams,
        bdiPadrao: calc.bdiPercent.toFixed(2),
      });
    }

    onComplete({
      profile,
      navigateTo: overrideTab ?? selectedStartTab,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-wizard-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-6 py-4 text-white dark:border-slate-800">
          <div className="flex items-center gap-3">
            <BrandLogo variant="dark" size="sm" compact />
            <div>
              <h2 id="onboarding-wizard-title" className="text-base font-bold">
                Configuração Inicial do OrçaObras Pro
              </h2>
              <p className="text-xs text-slate-400">
                Passo {step} de 4 — personalize seu ambiente em menos de 1 minuto
              </p>
            </div>
          </div>
          <button
            onClick={onSkip}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
          >
            <span>Pular</span>
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Step Progress Bar */}
        <div className="grid grid-cols-4 gap-1 bg-slate-100 px-6 py-2 dark:bg-slate-950">
          {[1, 2, 3, 4].map((s) => (
            <div
              key={s}
              className={`h-1.5 rounded-full transition-colors ${
                s <= step ? "bg-brand-600" : "bg-slate-300 dark:bg-slate-800"
              }`}
            />
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-6">
          {step === 1 && (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 text-brand-600 dark:text-brand-400">
                <Building2 className="h-5 w-5" />
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                  1. Dados do Seu Escritório
                </h3>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Essas informações são preenchidas automaticamente nas capas de licitação, PDFs
                vetoriais, planilhas Excel e boletins de medição.
              </p>

              <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Nome / Razão Social da Empresa
                  </label>
                  <input
                    type="text"
                    value={razaoSocial}
                    onChange={(e) => setRazaoSocial(e.target.value)}
                    placeholder="Ex.: Construtora Horizonte Engenharia Ltda."
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Responsável Técnico
                  </label>
                  <input
                    type="text"
                    value={responsavelTecnico}
                    onChange={(e) => setResponsavelTecnico(e.target.value)}
                    placeholder="Ex.: Eng. Civil João Silva"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Registro CREA / CAU
                  </label>
                  <input
                    type="text"
                    value={creaCau}
                    onChange={(e) => setCreaCau(e.target.value)}
                    placeholder="Ex.: CREA-CE 123456-D"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    UF Padrão das Bases (SINAPI / Estadual)
                  </label>
                  <select
                    value={defaultUf}
                    onChange={(e) => setDefaultUf(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  >
                    {BRAZIL_UFS.map((uf) => (
                      <option key={uf} value={uf}>
                        {uf}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div className="flex items-center gap-2.5 text-brand-600 dark:text-brand-400">
                <Calculator className="h-5 w-5" />
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                  2. Perfil &amp; Padrão de Cálculo
                </h3>
              </div>

              <div>
                <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Qual melhor descreve sua atuação?
                </label>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {PROFILES.map((p) => {
                    const active = profile === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setProfile(p.id)}
                        className={`rounded-xl border p-3.5 text-left transition-all ${
                          active
                            ? "border-brand-600 bg-brand-50 ring-1 ring-brand-600 dark:bg-brand-950/60"
                            : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950"
                        }`}
                      >
                        <div className="text-sm font-bold text-slate-900 dark:text-white">
                          {p.title}
                        </div>
                        <div className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                          {p.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Regime de Encargos Padrão
                  </label>
                  <select
                    value={defaultRegime}
                    onChange={(e) => setDefaultRegime(e.target.value as RegimeType)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  >
                    <option value="SEM_DESONERACAO">Não Desonerada (Padrão)</option>
                    <option value="DESONERADA">Desonerada (CPRB)</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Preset Padrão de BDI (TCU 2622/2013)
                  </label>
                  <select
                    value={bdiPresetType}
                    onChange={(e) => setBdiPresetType(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  >
                    {TCU_BDI_PRESETS.filter((p) => p.obraType !== "FORNECIMENTO_MATERIAIS").map((p) => (
                      <option key={p.obraType} value={p.obraType}>
                        {p.label} (Médio {p.medio}%)
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 text-brand-600 dark:text-brand-400">
                <Sparkles className="h-5 w-5" />
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                  3. Como você quer começar?
                </h3>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Escolha o primeiro fluxo que deseja abrir assim que concluir a configuração.
              </p>

              <div className="space-y-3 pt-1">
                {[
                  {
                    tab: "planilha" as ActiveTab,
                    icon: FileSpreadsheet,
                    title: "Explorar Orçamento Demonstrativo Completo",
                    desc: "Veja a Residência Unifamiliar 140m² já preenchida com EAP, Memória de Cálculo, Curva ABC, Gantt, RDO e Compras.",
                  },
                  {
                    tab: "orcamentos" as ActiveTab,
                    icon: FolderPlus,
                    title: "Criar Novo Orçamento do Zero",
                    desc: "Cadastre uma nova obra com sua UF, área em m², regime de encargos e BDI TCU.",
                  },
                  {
                    tab: "bases" as ActiveTab,
                    icon: Database,
                    title: "Importar Planilha Excel ou Base .sqlite Oficial",
                    desc: "Carregue seus arquivos .sqlite gerados pelo extrator-multi-bases ou importe uma planilha CAIXA/SINAPI.",
                  },
                ].map((opt) => {
                  const Icon = opt.icon;
                  const active = selectedStartTab === opt.tab;
                  return (
                    <button
                      key={opt.tab}
                      type="button"
                      onClick={() => setSelectedStartTab(opt.tab)}
                      className={`flex w-full items-start gap-4 rounded-xl border p-4 text-left transition-all ${
                        active
                          ? "border-brand-600 bg-brand-50 ring-1 ring-brand-600 dark:bg-brand-950/60"
                          : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950"
                      }`}
                    >
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-600/10 text-brand-600 dark:bg-brand-500/20 dark:text-brand-400">
                        <Icon className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold text-slate-900 dark:text-white">
                            {opt.title}
                          </span>
                          {active && <CheckCircle2 className="h-4 w-4 shrink-0 text-brand-600" />}
                        </div>
                        <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                          {opt.desc}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 text-brand-600 dark:text-brand-400">
                <Keyboard className="h-5 w-5" />
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                  4. Atalhos &amp; Produtividade na Planilha
                </h3>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Dicas rápidas para trabalhar com velocidade de desktop direto no navegador (pressione{" "}
                <kbd className="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800">
                  ?
                </kbd>{" "}
                a qualquer momento para rever esta lista):
              </p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {[
                  { keys: "Enter / Tab / Setas", desc: "Navegação e edição inline de células na Planilha EAP" },
                  { keys: "Ctrl + Z / Ctrl + Y", desc: "Desfazer e Refazer alterações em itens e quantidades" },
                  { keys: "Badge MC", desc: "Abre a gaveta de Memória de Cálculo com fórmulas em Decimal.js" },
                  { keys: "Auditoria Pré-Licitação", desc: "No módulo Relatórios, valide nota 0–100 CAIXA/TCU antes de exportar" },
                ].map((item) => (
                  <div
                    key={item.keys}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950"
                  >
                    <div className="font-mono text-xs font-bold text-brand-700 dark:text-brand-400">
                      {item.keys}
                    </div>
                    <div className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                      {item.desc}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>
                  Tudo salvo automaticamente no IndexedDB do seu navegador. Você também pode
                  acompanhar seu progresso pelo Checklist de Primeiros Passos no Dashboard.
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-4 dark:border-slate-800 dark:bg-slate-950">
          {step > 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.max(1, s - 1))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Voltar</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onSkip}
              className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
            >
              Configurar depois
            </button>
          )}

          {step < 4 ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.min(4, s + 1))}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-5 py-2 text-sm font-bold text-white shadow-sm hover:bg-brand-700"
            >
              <span>Continuar</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleFinish()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-5 py-2 text-sm font-bold text-white shadow-sm hover:bg-emerald-700"
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>Concluir e Começar</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
