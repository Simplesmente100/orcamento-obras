import React, { useState } from "react";
import { CheckCircle2, Percent, SlidersHorizontal, X } from "lucide-react";
import type { Budget, RoundingConfig, RoundingMode } from "../types";
import { DEFAULT_ROUNDING_CONFIG } from "../lib/budgetCalc";

interface RoundingDiscountModalProps {
  budget: Budget;
  onClose: () => void;
  onSave: (patch: {
    roundingConfig: RoundingConfig;
    groupDiscounts: Record<string, string>;
  }) => void;
}

const GROUPS = [
  { key: "MATERIAL", label: "Materiais" },
  { key: "MAO_DE_OBRA", label: "Mão de Obra" },
  { key: "EQUIPAMENTO", label: "Equipamentos" },
  { key: "SERVICO", label: "Serviços / Composições" },
  { key: "OUTROS", label: "Outros" },
];

export const RoundingDiscountModal: React.FC<RoundingDiscountModalProps> = ({
  budget,
  onClose,
  onSave,
}) => {
  const [rounding, setRounding] = useState<RoundingConfig>({
    ...DEFAULT_ROUNDING_CONFIG,
    ...(budget.roundingConfig ?? {}),
  });

  const [discounts, setDiscounts] = useState<Record<string, string>>(() => ({
    MATERIAL: budget.groupDiscounts?.MATERIAL ?? "0",
    MAO_DE_OBRA: budget.groupDiscounts?.MAO_DE_OBRA ?? "0",
    EQUIPAMENTO: budget.groupDiscounts?.EQUIPAMENTO ?? "0",
    SERVICO: budget.groupDiscounts?.SERVICO ?? "0",
    OUTROS: budget.groupDiscounts?.OUTROS ?? "0",
  }));

  const handleSave = () => {
    onSave({
      roundingConfig: rounding,
      groupDiscounts: discounts,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]">
      <div className="w-full max-w-xl rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="h-5 w-5 text-blue-600" />
            <h2 className="text-base font-bold text-slate-900">
              Arredondamento, Casas Decimais e Descontos por Grupo
            </h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-5 p-6">
          {/* Rounding */}
          <div>
            <h3 className="mb-2.5 text-xs font-bold uppercase tracking-wide text-slate-700">
              Critério de Arredondamento (Decimal.js)
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-slate-600">
                  Regra de Arredondamento
                </label>
                <select
                  value={rounding.mode}
                  onChange={(e) =>
                    setRounding((r) => ({ ...r, mode: e.target.value as RoundingMode }))
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none"
                >
                  <option value="HALF_UP">Padrão ABNT / TCU (Meio para cima)</option>
                  <option value="DOWN">Truncar (Arredondar para baixo)</option>
                  <option value="UP">Arredondar para cima</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-600">
                  Casas Decimais — Preço Unitário
                </label>
                <select
                  value={rounding.unitPriceDecimals}
                  onChange={(e) =>
                    setRounding((r) => ({
                      ...r,
                      unitPriceDecimals: Number(e.target.value),
                    }))
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none"
                >
                  <option value={2}>2 casas (R$ 0,00 — Padrão)</option>
                  <option value={3}>3 casas (R$ 0,000)</option>
                  <option value={4}>4 casas (R$ 0,0000)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-600">
                  Casas Decimais — Quantidades
                </label>
                <select
                  value={rounding.quantityDecimals}
                  onChange={(e) =>
                    setRounding((r) => ({
                      ...r,
                      quantityDecimals: Number(e.target.value),
                    }))
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none"
                >
                  <option value={2}>2 casas</option>
                  <option value={3}>3 casas</option>
                  <option value={4}>4 casas (Padrão)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-600">
                  Casas Decimais — Totais
                </label>
                <select
                  value={rounding.totalDecimals}
                  onChange={(e) =>
                    setRounding((r) => ({
                      ...r,
                      totalDecimals: Number(e.target.value),
                    }))
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none"
                >
                  <option value={2}>2 casas (R$ 0,00)</option>
                </select>
              </div>
            </div>
          </div>

          {/* Group Discounts */}
          <div>
            <div className="mb-2.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-700">
              <Percent className="h-3.5 w-3.5 text-blue-600" />
              Desconto Linear por Grupo / Categoria (%)
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {GROUPS.map((g) => (
                <div key={g.key} className="rounded-lg border border-slate-200 p-2.5">
                  <label className="block text-[11px] font-medium text-slate-600">
                    {g.label}
                  </label>
                  <div className="mt-1 flex items-center gap-1">
                    <input
                      type="text"
                      value={discounts[g.key] ?? "0"}
                      onChange={(e) =>
                        setDiscounts((prev) => ({ ...prev, [g.key]: e.target.value }))
                      }
                      className="w-full rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs focus:border-blue-500 focus:outline-none"
                    />
                    <span className="text-xs font-semibold text-slate-500">%</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <button
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Cancelar
          </button>
          <button
            onClick={handleSave}
            className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <CheckCircle2 className="h-4 w-4" />
            Aplicar Configurações
          </button>
        </div>
      </div>
    </div>
  );
};
