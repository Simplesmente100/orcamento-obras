import React from "react";
import { AlertTriangle, Info } from "lucide-react";
import { formatBRL, tryDecimal } from "../lib/decimal";
import { getPriceStatusMeta } from "../lib/priceStatus";

interface PriceDisplayProps {
  price: string | number | null | undefined;
  priceStatus: string | null | undefined;
  isManual?: boolean;
  compact?: boolean;
}

export const PriceDisplay: React.FC<PriceDisplayProps> = ({
  price,
  priceStatus,
  isManual,
  compact,
}) => {
  const meta = getPriceStatusMeta(
    priceStatus,
    price !== null && price !== undefined ? String(price) : null
  );
  const dec = tryDecimal(price !== null && price !== undefined ? String(price) : null);

  if (meta.tone === "missing" || dec === null) {
    return (
      <span
        title={meta.description}
        className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700 border border-rose-200"
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        {compact ? meta.shortLabel : meta.label}
      </span>
    );
  }

  if (meta.tone === "zero") {
    return (
      <span
        title={meta.description}
        className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 border border-amber-200"
      >
        <Info className="h-3.5 w-3.5 shrink-0" />
        <span>R$ 0,00</span>
        {!compact && <span className="text-[10px] opacity-80">(Zero pub.)</span>}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 font-medium tabular-nums text-slate-800">
      <span>{formatBRL(dec)}</span>
      {isManual && (
        <span
          title="Preço informado manualmente"
          className="rounded bg-indigo-100 px-1 py-0.5 text-[10px] font-semibold text-indigo-700"
        >
          Manual
        </span>
      )}
    </span>
  );
};
