import React from "react";
import {
  Database,
  ExternalLink,
  Globe,
  HelpCircle,
  Keyboard,
  RotateCcw,
  X,
} from "lucide-react";

interface HelpShortcutsModalProps {
  open: boolean;
  onClose: () => void;
  onReopenOnboarding: () => void;
  onRestoreChecklist: () => void;
  onGoToLanding: () => void;
}

const SHORTCUTS = [
  { key: "Enter", action: "Confirmar edição da célula e avançar para a linha de baixo" },
  { key: "Tab / Shift+Tab", action: "Mover para a próxima ou anterior célula editável" },
  { key: "Setas ↑ ↓", action: "Navegar entre itens da Planilha EAP" },
  { key: "Esc", action: "Cancelar edição inline ou fechar modal aberto" },
  { key: "Ctrl + Z / Ctrl + Y", action: "Desfazer e Refazer alterações na Planilha EAP" },
  { key: "Ctrl + V (TSV)", action: "Colar bloco de linhas copiadas do Excel na planilha" },
  { key: "?", action: "Abrir esta Central de Ajuda & Atalhos (fora de campos de texto)" },
];

export const HelpShortcutsModal: React.FC<HelpShortcutsModalProps> = ({
  open,
  onClose,
  onReopenOnboarding,
  onRestoreChecklist,
  onGoToLanding,
}) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="help-modal-title"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600/10 text-brand-600 dark:bg-brand-500/20 dark:text-brand-400">
              <HelpCircle className="h-5 w-5" />
            </div>
            <div>
              <h2 id="help-modal-title" className="text-base font-bold text-slate-900 dark:text-white">
                Central de Ajuda &amp; Atalhos
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Produtividade na planilha, importação de bases oficiais e navegação rápida
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            aria-label="Fechar ajuda"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* Shortcuts */}
          <div>
            <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Keyboard className="h-4 w-4 text-brand-600 dark:text-brand-400" />
              <span>Atalhos de Teclado</span>
            </div>
            <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
              {SHORTCUTS.map((s) => (
                <div
                  key={s.key}
                  className="flex items-center justify-between gap-4 bg-white px-4 py-2.5 text-xs dark:bg-slate-950"
                >
                  <span className="text-slate-700 dark:text-slate-300">{s.action}</span>
                  <kbd className="shrink-0 rounded-md border border-slate-300 bg-slate-100 px-2 py-1 font-mono text-[11px] font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                    {s.key}
                  </kbd>
                </div>
              ))}
            </div>
          </div>

          {/* Extrator Multi-Bases Guide */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              <Database className="h-4 w-4 text-brand-600 dark:text-brand-400" />
              <span>Como importar bancos oficiais do extrator-multi-bases</span>
            </div>
            <ol className="mt-2.5 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              <li>
                Gere o arquivo <code>.sqlite</code> da base desejada (SINAPI, SEINFRA/CE, SICRO,
                ORSE) usando o projeto <code>extrator_multi_bases_v1_1</code>.
              </li>
              <li>
                No menu lateral, abra <strong>Bases de Dados</strong> e clique em{" "}
                <strong>Importar arquivo .sqlite</strong>.
              </li>
              <li>
                O banco é lido localmente via WebAssembly (<code>sql.js</code>) mantendo isolamento
                de <code>source_key</code>, competência, UF, regime e <code>price_status</code>.
              </li>
              <li>
                Para atualizar automaticamente todo mês em equipe, use o worker{" "}
                <code>backend/worker/sync_bases.py</code> com PostgreSQL multi-schema.
              </li>
            </ol>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-6 py-4 dark:border-slate-800 dark:bg-slate-950">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onReopenOnboarding();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Refazer Onboarding</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onRestoreChecklist();
                onClose();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <span>Mostrar Checklist</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onGoToLanding();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 text-xs font-semibold text-brand-700 hover:bg-brand-100 dark:border-brand-800 dark:bg-brand-950 dark:text-brand-300 dark:hover:bg-brand-900"
            >
              <Globe className="h-3.5 w-3.5" />
              <span>Voltar à Landing Page</span>
            </button>
          </div>

          <a
            href="https://github.com/Simplesmente100/orcamento-obras"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-brand-600 dark:text-slate-400 dark:hover:text-brand-400"
          >
            <span>GitHub</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>
    </div>
  );
};
