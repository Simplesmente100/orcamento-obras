import React from "react";

interface BrandLogoProps {
  size?: "sm" | "md" | "lg";
  variant?: "light" | "dark" | "auto";
  showSubtitle?: boolean;
  subtitle?: string;
  compact?: boolean;
}

const SIZE_MAP = {
  sm: { box: "h-8 w-8", title: "text-sm", subtitle: "text-[10px]" },
  md: { box: "h-9 w-9", title: "text-base", subtitle: "text-[11px]" },
  lg: { box: "h-11 w-11", title: "text-xl", subtitle: "text-xs" },
};

export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = "md",
  variant = "auto",
  showSubtitle = false,
  subtitle = "Engenharia de Custos • Multi-Bases",
  compact = false,
}) => {
  const s = SIZE_MAP[size];

  const titleClass =
    variant === "dark"
      ? "text-white"
      : variant === "light"
      ? "text-slate-900"
      : "text-slate-900 dark:text-white";

  const accentClass =
    variant === "dark"
      ? "text-amber-400"
      : variant === "light"
      ? "text-brand-600"
      : "text-brand-600 dark:text-amber-400";

  const subClass =
    variant === "dark"
      ? "text-slate-400"
      : variant === "light"
      ? "text-slate-500"
      : "text-slate-500 dark:text-slate-400";

  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      <svg
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={`${s.box} shrink-0 rounded-xl shadow-sm`}
        aria-hidden="true"
      >
        <rect width="64" height="64" rx="14" fill="#0F172A" />
        <rect x="2" y="2" width="60" height="60" rx="12" stroke="#1E3A8A" strokeWidth="2" />
        <g opacity="0.24" stroke="#60A5FA" strokeWidth="1">
          <line x1="16" y1="8" x2="16" y2="56" />
          <line x1="32" y1="8" x2="32" y2="56" />
          <line x1="48" y1="8" x2="48" y2="56" />
          <line x1="8" y1="16" x2="56" y2="16" />
          <line x1="8" y1="32" x2="56" y2="32" />
          <line x1="8" y1="48" x2="56" y2="48" />
        </g>
        {/* Engineering compass / A-frame mark */}
        <path d="M32 13L17 48H23.5L32 27.5L40.5 48H47L32 13Z" fill="#F8FAFC" />
        {/* Precision technical amber crossbar */}
        <path d="M22 40.5H42" stroke="#F59E0B" strokeWidth="3.5" strokeLinecap="round" />
        {/* Compass pivot */}
        <circle cx="32" cy="15" r="4" fill="#F59E0B" />
        <circle cx="32" cy="15" r="1.6" fill="#0F172A" />
        {/* Precision baseline */}
        <rect x="14" y="49" width="36" height="3" rx="1.5" fill="#2563EB" />
      </svg>

      {!compact && (
        <div className="min-w-0 leading-tight">
          <div className={`truncate font-extrabold tracking-tight ${s.title} ${titleClass}`}>
            OrçaObras <span className={accentClass}>Pro</span>
          </div>
          {showSubtitle && (
            <div className={`truncate font-medium ${s.subtitle} ${subClass}`}>{subtitle}</div>
          )}
        </div>
      )}
    </div>
  );
};
