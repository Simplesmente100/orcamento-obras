import type { Budget, CompanySettings } from "../types";
import { calculateBudget } from "./budgetCalc";
import { calculateBulletin, getMeasurementStatus } from "./measurements";
import { directStageTotalWithBdi, directStageTotalWithoutBdi, resolveEffectiveSchedule } from "./schedule";
import { d, Decimal, formatBRL, formatNumber } from "./decimal";

export interface PortalCurvePoint {
  m: number; // month 1..N
  p: number; // planned cumulative BRL
  a: number | null; // measured cumulative BRL
}

export interface PortalStageSummary {
  c: string; // code
  n: string; // name
  t: number; // contracted total BRL
  m: number; // measured BRL
  p: number; // progress %
  /** Only populated when hideInternalCosts === false */
  u?: number; // direct cost without BDI
}

export interface PortalBulletinSummary {
  num: number;
  title: string;
  date: string;
  val: number;
  pct: number;
}

export interface PortalRdoItem {
  num: number;
  date: string;
  weather: string;
  workforceTotal: number;
  activities: string[];
  notes: string;
  photos?: Array<{ caption: string; dataUrl: string }>;
}

export interface ClientPortalSnapshot {
  v: 1;
  generatedAt: string;
  hideInternalCosts: boolean;
  companyName: string;
  companyCity: string;
  project: {
    name: string;
    client: string;
    cityUf: string;
    areaM2: string;
    responsavelTecnico: string;
    creaCau: string;
    dataBase: string;
    bdiPadrao?: string; // omitted when hideInternalCosts is true
  };
  kpis: {
    contracted: number;
    measured: number;
    remaining: number;
    progressPct: number;
    costPerM2: number;
  };
  curve: PortalCurvePoint[];
  stages: PortalStageSummary[];
  bulletins: PortalBulletinSummary[];
  rdos: PortalRdoItem[];
}

export interface PortalSnapshotOptions {
  hideInternalCosts: boolean;
  includeRdoPhotos: boolean;
}

export function buildClientPortalSnapshot(
  budget: Budget,
  company: CompanySettings,
  options: PortalSnapshotOptions
): ClientPortalSnapshot {
  const calc = calculateBudget(budget);
  const contracted = calc.totalWithBdi;
  const parentIds = new Set(budget.stages.map((s) => s.parentId).filter(Boolean));
  const leafStages = budget.stages.filter((s) => !parentIds.has(s.id) || s.items.length > 0);
  const computedById = new Map(calc.flatStages.map((s) => [s.stage.id, s]));

  // Map item -> stage
  const itemToStage = new Map<string, string>();
  for (const st of budget.stages) {
    for (const it of st.items) itemToStage.set(it.id, st.id);
  }

  // S-Curve (fonte única de cronograma B16 e sem contagem dupla B15)
  const effSchedule = resolveEffectiveSchedule(budget);
  const months = effSchedule.months;

  const dateToMonthSlot = (isoDate: string | null | undefined, fallbackSlot: number): number => {
    if (isoDate && /^\d{4}-\d{2}/.test(isoDate)) {
      const y = parseInt(isoDate.slice(0, 4), 10);
      const m = parseInt(isoDate.slice(5, 7), 10);
      if (Number.isFinite(y) && Number.isFinite(m) && m >= 1 && m <= 12) {
        const diff = (y - effSchedule.startYear) * 12 + (m - effSchedule.startMonth);
        return Math.min(months - 1, Math.max(0, diff));
      }
    }
    return Math.min(months - 1, Math.max(0, fallbackSlot));
  };

  // Measurements (B14: somente aprovadas; B17: alocadas na curva pela data da medição)
  const measuredByStage = new Map<string, Decimal>();
  const sortedBulletins = [...(budget.measurements ?? [])].filter((b) => getMeasurementStatus(b) === "APPROVED").sort((a, b) => a.number - b.number);
  let totalMeasured = new Decimal(0);
  const bulletins: PortalBulletinSummary[] = [];
  const measuredBySlot: Decimal[] = Array.from({ length: months }, () => new Decimal(0));
  let lastMeasuredSlot = -1;

  sortedBulletins.forEach((bm, idx) => {
    const bmCalc = calculateBulletin(budget, bm.id);
    if (!bmCalc) return;
    totalMeasured = totalMeasured.plus(bmCalc.totalCurrent);
    const slot = dateToMonthSlot(bm.date, idx);
    measuredBySlot[slot] = measuredBySlot[slot].plus(bmCalc.totalCurrent);
    if (slot > lastMeasuredSlot) lastMeasuredSlot = slot;
    for (const r of bmCalc.rows) {
      const stId = r.computed.stageId;
      if (stId) {
        measuredByStage.set(stId, (measuredByStage.get(stId) ?? new Decimal(0)).plus(r.currentValue));
      }
    }
    const pct = contracted.gt(0)
      ? bmCalc.totalCurrent.div(contracted).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber()
      : 0;
    bulletins.push({
      num: bm.number,
      title: bm.title,
      date: bm.date,
      val: bmCalc.totalCurrent.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
      pct,
    });
  });

  const remaining = Decimal.max(contracted.minus(totalMeasured), new Decimal(0));
  const progressPct = contracted.gt(0)
    ? totalMeasured.div(contracted).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber()
    : 0;
  const area = d(budget.areaM2);
  const costPerM2 = area.gt(0)
    ? contracted.div(area).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber()
    : 0;

  let pvCum = new Decimal(0);
  let evCum = new Decimal(0);
  const curve: PortalCurvePoint[] = [];

  for (let m = 0; m < months; m++) {
    const mPv = effSchedule.monthlyTotals[m] ?? new Decimal(0);
    pvCum = pvCum.plus(mPv);
    const hasMeas = lastMeasuredSlot >= 0 && m <= lastMeasuredSlot;
    if (hasMeas) {
      evCum = evCum.plus(measuredBySlot[m] ?? new Decimal(0));
    }
    curve.push({
      m: m + 1,
      p: pvCum.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
      a: hasMeas ? evCum.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber() : null,
    });
  }

  // Stage summaries (B15: itens diretos da etapa, sem contagem dupla entre mãe e filha)
  const stages: PortalStageSummary[] = leafStages.map((st) => {
    const comp = computedById.get(st.id);
    const stTotal = directStageTotalWithBdi(comp);
    const stDirect = directStageTotalWithoutBdi(comp);
    const stMeas = measuredByStage.get(st.id) ?? new Decimal(0);
    const stPct = stTotal.gt(0)
      ? stMeas.div(stTotal).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toNumber()
      : 0;
    const row: PortalStageSummary = {
      c: comp?.codePath ?? "",
      n: st.name,
      t: stTotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
      m: stMeas.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
      p: stPct,
    };
    if (!options.hideInternalCosts) {
      row.u = stDirect.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
    }
    return row;
  });

  // RDO timeline
  const rdos: PortalRdoItem[] = [...(budget.rdoEntries ?? [])]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 12)
    .map((rdo) => {
      const workforceTotal = rdo.workforce.reduce(
        (sum, w) => sum + (w.ownCount || 0) + (w.outsourcedCount || 0),
        0
      );
      const item: PortalRdoItem = {
        num: rdo.number,
        date: rdo.date,
        weather: `${rdo.weatherMorning} / ${rdo.weatherAfternoon}`,
        workforceTotal,
        activities: rdo.activities.map((a) =>
          a.progressNote ? `${a.description} (${a.progressNote})` : a.description
        ),
        notes: rdo.occurrences || rdo.inspectionNotes || "",
      };
      if (options.includeRdoPhotos && rdo.photos && rdo.photos.length > 0) {
        item.photos = rdo.photos.slice(0, 4).map((ph) => ({
          caption: ph.caption,
          dataUrl: ph.dataUrl,
        }));
      }
      return item;
    });

  const project: ClientPortalSnapshot["project"] = {
    name: budget.name,
    client: budget.client || "Cliente",
    cityUf: [budget.city, budget.uf].filter(Boolean).join(" / "),
    areaM2: budget.areaM2,
    responsavelTecnico: budget.responsavelTecnico || company.responsavelTecnico || "",
    creaCau: budget.creaCau || company.creaCau || "",
    dataBase: `${budget.defaultSourceKey} ${budget.defaultReferenceKey}`,
  };

  if (!options.hideInternalCosts) {
    project.bdiPadrao = budget.bdiPadrao;
  }

  return {
    v: 1,
    generatedAt: new Date().toISOString(),
    hideInternalCosts: options.hideInternalCosts,
    companyName: company.razaoSocial || "OrçaObras Pro Engenharia",
    companyCity: company.cidadeUf || "",
    project,
    kpis: {
      contracted: contracted.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
      measured: totalMeasured.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
      remaining: remaining.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
      progressPct,
      costPerM2,
    },
    curve,
    stages,
    bulletins,
    rdos,
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const padded = b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64url.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodePortalSnapshot(snapshot: ClientPortalSnapshot): string {
  const json = JSON.stringify(snapshot);
  const bytes = new TextEncoder().encode(json);
  return bytesToBase64Url(bytes);
}

export function decodePortalSnapshot(tokenOrHash: string): ClientPortalSnapshot | null {
  try {
    const clean = tokenOrHash.startsWith("#portal=")
      ? tokenOrHash.slice("#portal=".length)
      : tokenOrHash.trim();
    if (!clean) return null;
    const bytes = base64UrlToBytes(clean);
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json) as ClientPortalSnapshot;
    if (!parsed || parsed.v !== 1 || !parsed.project || !parsed.kpis) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function extractPortalTokenFromHash(hash: string): string | null {
  if (!hash) return null;
  const match = hash.match(/#portal=([A-Za-z0-9_-]+)/);
  return match ? match[1] : null;
}

export function extractCloudPortalTokenFromHash(hash: string): string | null {
  if (!hash) return null;
  const match = hash.match(/#portal-token=([A-Za-z0-9_-]+)/);
  return match ? match[1] : null;
}

export interface ApiPortalResponse {
  portal: {
    title: string;
    hide_internal_costs: boolean;
    views_count?: number;
    expires_at?: string | null;
  };
  budget: {
    id: string;
    name: string;
    uf?: string;
    version?: number;
    updated_at?: string;
  };
  summary: {
    total_price: string;
    measured_total?: string;
    remaining_total?: string;
    progress_pct?: string;
    stages_count?: number;
    items_count?: number;
    total_direct?: string;
    bdi_percent?: string;
  };
  stages: Array<{
    stage_code: string;
    name: string;
    total_price: string;
    measured_price?: string;
    progress_pct?: string;
    total_direct?: string;
    total_with_bdi?: string;
  }>;
  items?: Array<{
    stage_code: string;
    item_code: string;
    description: string;
    unit: string;
    quantity: string;
    client_total: string;
  }>;
  bulletins?: Array<{
    number: number;
    title: string;
    date: string;
    total_price: string;
    progress_pct: string;
  }>;
}

export function mapApiPortalToSnapshot(data: ApiPortalResponse): ClientPortalSnapshot {
  const contracted = Number(data.summary?.total_price || 0) || 0;
  const measured = Number(data.summary?.measured_total || 0) || 0;
  const remaining =
    data.summary?.remaining_total !== undefined
      ? Number(data.summary.remaining_total) || 0
      : Math.max(0, contracted - measured);
  const progressPct =
    data.summary?.progress_pct !== undefined
      ? Number(data.summary.progress_pct) || 0
      : contracted > 0
        ? Number(((measured / contracted) * 100).toFixed(2))
        : 0;

  const stages: PortalStageSummary[] = (data.stages || []).map((st) => {
    const stTotal = Number(st.total_price || 0) || 0;
    const stMeas = Number(st.measured_price || 0) || 0;
    const stPct =
      st.progress_pct !== undefined
        ? Number(st.progress_pct) || 0
        : stTotal > 0
          ? Number(((stMeas / stTotal) * 100).toFixed(1))
          : 0;
    return {
      c: st.stage_code,
      n: st.name,
      t: stTotal,
      m: stMeas,
      p: stPct,
      ...(!data.portal?.hide_internal_costs && st.total_direct !== undefined
        ? { u: Number(st.total_direct || 0) || 0 }
        : {}),
    };
  });

  const bulletins: PortalBulletinSummary[] = (data.bulletins || []).map((bm) => ({
    num: bm.number,
    title: bm.title,
    date: bm.date,
    val: Number(bm.total_price || 0) || 0,
    pct: Number(bm.progress_pct || 0) || 0,
  }));

  return {
    v: 1,
    generatedAt: data.budget?.updated_at || new Date().toISOString(),
    hideInternalCosts: Boolean(data.portal?.hide_internal_costs),
    companyName: data.portal?.title || "Portal do Cliente",
    companyCity: data.budget?.uf || "",
    project: {
      name: data.budget?.name || data.portal?.title || "Orçamento",
      client: "",
      cityUf: data.budget?.uf || "",
      areaM2: "0",
      responsavelTecnico: "",
      creaCau: "",
      dataBase: data.budget?.updated_at ? data.budget.updated_at.slice(0, 10) : "",
      ...(data.portal?.hide_internal_costs ? {} : { bdiPadrao: data.summary?.bdi_percent || "0" }),
    },
    kpis: {
      contracted,
      measured,
      remaining,
      progressPct,
      costPerM2: 0,
    },
    curve: [],
    stages,
    bulletins,
    rdos: [],
  };
}

export type CloudPortalFetchResult =
  | { status: "ok"; snapshot: ClientPortalSnapshot }
  | { status: "password_required"; detail: string }
  | { status: "error"; detail: string };

export async function fetchCloudPortalSnapshot(
  token: string,
  password?: string,
  apiBaseUrl?: string
): Promise<CloudPortalFetchResult> {
  const base = (
    apiBaseUrl ||
    (typeof import.meta !== "undefined" && (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL) ||
    "https://orcaobras-api.vercel.app"
  ).replace(/\/+$/, "");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (password) {
    headers["X-Portal-Password"] = password;
  }
  try {
    const res = await fetch(`${base}/api/v1/portal/${encodeURIComponent(token)}`, {
      method: "GET",
      headers,
    });
    if (res.status === 401) {
      let detail = "Este portal é protegido por senha.";
      try {
        const j = await res.json();
        if (j?.detail) detail = String(j.detail);
      } catch {
        // ignore
      }
      return { status: "password_required", detail };
    }
    if (!res.ok) {
      let detail = `Erro ao carregar portal (HTTP ${res.status}).`;
      try {
        const j = await res.json();
        if (j?.detail) detail = String(j.detail);
      } catch {
        // ignore
      }
      return { status: "error", detail };
    }
    const payload = (await res.json()) as ApiPortalResponse;
    return { status: "ok", snapshot: mapApiPortalToSnapshot(payload) };
  } catch (err) {
    return {
      status: "error",
      detail: err instanceof Error ? err.message : "Falha de conexão ao carregar o Portal do Cliente.",
    };
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildStandalonePortalHtml(snapshot: ClientPortalSnapshot): string {
  const maxVal = Math.max(
    1,
    ...snapshot.curve.map((c) => Math.max(c.p, c.a ?? 0))
  );
  const svgW = 720;
  const svgH = 220;
  const padL = 62;
  const padR = 20;
  const padT = 18;
  const padB = 30;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const n = Math.max(1, snapshot.curve.length - 1);

  const ptX = (i: number) => padL + (snapshot.curve.length === 1 ? plotW / 2 : (i / n) * plotW);
  const ptY = (v: number) => padT + plotH - (v / maxVal) * plotH;

  const plannedPath = snapshot.curve
    .map((c, i) => `${i === 0 ? "M" : "L"}${ptX(i).toFixed(1)},${ptY(c.p).toFixed(1)}`)
    .join(" ");

  const measuredPts = snapshot.curve
    .map((c, i) => (c.a !== null ? { i, a: c.a } : null))
    .filter((x): x is { i: number; a: number } => x !== null);
  const measuredPath = measuredPts
    .map((pt, idx) => `${idx === 0 ? "M" : "L"}${ptX(pt.i).toFixed(1)},${ptY(pt.a).toFixed(1)}`)
    .join(" ");

  const xLabels = snapshot.curve
    .map((c, i) => `<text x="${ptX(i).toFixed(1)}" y="${svgH - 8}" text-anchor="middle" font-size="10" fill="#64748b">Mês ${c.m}</text>`)
    .join("");

  const stagesHtml = snapshot.stages
    .map(
      (s) => `<tr>
        <td>${escapeHtml(s.c)}</td>
        <td><strong>${escapeHtml(s.n)}</strong></td>
        <td class="num">${formatBRL(s.t)}</td>
        ${!snapshot.hideInternalCosts ? `<td class="num">${formatBRL(s.u ?? 0)}</td>` : ""}
        <td class="num">${formatBRL(s.m)}</td>
        <td>
          <div class="bar-wrap"><div class="bar-fill" style="width:${Math.min(100, Math.max(0, s.p))}%"></div></div>
          <span class="pct">${formatNumber(s.p, 1)}%</span>
        </td>
      </tr>`
    )
    .join("");

  const bulletinsHtml =
    snapshot.bulletins.length > 0
      ? snapshot.bulletins
          .map(
            (b) => `<tr>
              <td>BM-${String(b.num).padStart(2, "0")}</td>
              <td>${escapeHtml(b.title)}</td>
              <td>${escapeHtml(b.date)}</td>
              <td class="num">${formatBRL(b.val)}</td>
              <td class="num">${formatNumber(b.pct, 2)}%</td>
            </tr>`
          )
          .join("")
      : `<tr><td colspan="5" style="text-align:center;color:#64748b">Nenhuma medição publicada até o momento.</td></tr>`;

  const rdosHtml =
    snapshot.rdos.length > 0
      ? snapshot.rdos
          .map(
            (r) => `<div class="rdo-card">
              <div class="rdo-head">
                <strong>RDO #${String(r.num).padStart(2, "0")} — ${escapeHtml(r.date)}</strong>
                <span>Clima: ${escapeHtml(r.weather)} • Efetivo: ${r.workforceTotal} colaboradores</span>
              </div>
              <ul>${r.activities.map((a) => `<li>${escapeHtml(a)}</li>`).join("")}</ul>
              ${r.notes ? `<p class="rdo-note">${escapeHtml(r.notes)}</p>` : ""}
              ${
                r.photos && r.photos.length > 0
                  ? `<div class="photo-grid">${r.photos
                      .map((ph) => `<figure><img src="${ph.dataUrl}" alt="${escapeHtml(ph.caption)}" /><figcaption>${escapeHtml(ph.caption)}</figcaption></figure>`)
                      .join("")}</div>`
                  : ""
              }
            </div>`
          )
          .join("")
      : `<p style="color:#64748b;font-size:13px">Nenhum Diário de Obra (RDO) publicado até o momento.</p>`;

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Portal do Cliente — ${escapeHtml(snapshot.project.name)}</title>
<style>
  body { font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background:#f8fafc; color:#0f172a; margin:0; padding:24px; }
  .wrap { max-width:960px; margin:0 auto; background:#fff; border:1px solid #e2e8f0; border-radius:16px; overflow:hidden; box-shadow:0 8px 24px rgba(15,23,42,.06); }
  .hero { background:linear-gradient(135deg,#0f172a,#1e3a8a); color:#fff; padding:28px 32px; }
  .hero small { text-transform:uppercase; letter-spacing:.08em; color:#93c5fd; font-weight:600; font-size:11px; }
  .hero h1 { margin:6px 0 8px; font-size:24px; }
  .meta { display:flex; flex-wrap:wrap; gap:14px; font-size:12.5px; color:#cbd5e1; }
  .content { padding:24px 32px 32px; }
  .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:12px; margin-bottom:24px; }
  .kpi { border:1px solid #e2e8f0; border-radius:12px; padding:14px 16px; background:#f8fafc; }
  .kpi label { display:block; font-size:11px; text-transform:uppercase; color:#64748b; font-weight:600; }
  .kpi strong { display:block; margin-top:4px; font-size:18px; color:#0f172a; font-variant-numeric:tabular-nums; }
  h2 { font-size:15px; margin:24px 0 10px; color:#0f172a; border-bottom:1px solid #e2e8f0; padding-bottom:6px; }
  table { width:100%; border-collapse:collapse; font-size:12.5px; }
  th { text-align:left; background:#f1f5f9; color:#334155; padding:8px 10px; border-bottom:1px solid #cbd5e1; }
  td { padding:8px 10px; border-bottom:1px solid #e2e8f0; }
  .num { text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
  .bar-wrap { display:inline-block; width:80px; height:7px; background:#e2e8f0; border-radius:99px; overflow:hidden; vertical-align:middle; margin-right:6px; }
  .bar-fill { height:100%; background:#2563eb; border-radius:99px; }
  .pct { font-size:11.5px; color:#334155; font-variant-numeric:tabular-nums; }
  .rdo-card { border:1px solid #e2e8f0; border-radius:10px; padding:12px 14px; margin-bottom:10px; background:#f8fafc; }
  .rdo-head { display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; font-size:12.5px; margin-bottom:6px; }
  .rdo-card ul { margin:4px 0 0 18px; padding:0; font-size:12.5px; color:#334155; }
  .rdo-note { margin:6px 0 0; font-size:12px; color:#64748b; }
  .photo-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:8px; margin-top:10px; }
  .photo-grid figure { margin:0; }
  .photo-grid img { width:100%; height:110px; object-fit:cover; border-radius:8px; border:1px solid #cbd5e1; }
  .photo-grid figcaption { font-size:11px; color:#475569; margin-top:3px; }
  .footer { padding:14px 32px; background:#f1f5f9; font-size:11.5px; color:#64748b; display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; }
  @media print { body { padding:0; background:#fff; } .wrap { box-shadow:none; border:none; } }
</style>
</head>
<body>
<div class="wrap">
  <div class="hero">
    <small>${escapeHtml(snapshot.companyName)} • Portal Executivo do Cliente</small>
    <h1>${escapeHtml(snapshot.project.name)}</h1>
    <div class="meta">
      <span>Cliente: <strong>${escapeHtml(snapshot.project.client)}</strong></span>
      <span>Local: ${escapeHtml(snapshot.project.cityUf || "—")}</span>
      <span>Área: ${escapeHtml(snapshot.project.areaM2 || "—")} m²</span>
      <span>RT: ${escapeHtml(snapshot.project.responsavelTecnico || "—")} (${escapeHtml(snapshot.project.creaCau || "—")})</span>
      <span>Data-base: ${escapeHtml(snapshot.project.dataBase)}</span>
      ${!snapshot.hideInternalCosts && snapshot.project.bdiPadrao ? `<span>BDI: ${escapeHtml(snapshot.project.bdiPadrao)}%</span>` : ""}
    </div>
  </div>
  <div class="content">
    <div class="kpis">
      <div class="kpi"><label>Valor Contratado</label><strong>${formatBRL(snapshot.kpis.contracted)}</strong></div>
      <div class="kpi"><label>Avanço Físico</label><strong>${formatNumber(snapshot.kpis.progressPct, 2)}%</strong></div>
      <div class="kpi"><label>Valor Medido</label><strong>${formatBRL(snapshot.kpis.measured)}</strong></div>
      <div class="kpi"><label>Saldo a Medir</label><strong>${formatBRL(snapshot.kpis.remaining)}</strong></div>
    </div>

    <h2>Curva S — Previsto x Medido Acumulado</h2>
    <svg viewBox="0 0 ${svgW} ${svgH}" style="width:100%;height:auto;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px">
      <line x1="${padL}" y1="${padT + plotH}" x2="${svgW - padR}" y2="${padT + plotH}" stroke="#cbd5e1" />
      <path d="${plannedPath}" fill="none" stroke="#2563eb" stroke-width="2.5" />
      ${measuredPath ? `<path d="${measuredPath}" fill="none" stroke="#10b981" stroke-width="2.5" />` : ""}
      ${xLabels}
      <text x="${padL + 8}" y="${padT + 14}" font-size="11" fill="#2563eb" font-weight="600">■ Planejado (Previsto)</text>
      <text x="${padL + 150}" y="${padT + 14}" font-size="11" fill="#10b981" font-weight="600">■ Medido (Realizado)</text>
    </svg>

    <h2>Avanço por Etapa da Obra</h2>
    <table>
      <thead>
        <tr>
          <th>Item</th>
          <th>Etapa</th>
          <th class="num">Contratado</th>
          ${!snapshot.hideInternalCosts ? '<th class="num">Custo Direto</th>' : ""}
          <th class="num">Medido</th>
          <th>Avanço</th>
        </tr>
      </thead>
      <tbody>${stagesHtml}</tbody>
    </table>

    <h2>Resumo de Boletins de Medição</h2>
    <table>
      <thead>
        <tr><th>Boletim</th><th>Título</th><th>Data</th><th class="num">Valor Medido</th><th class="num">% Obra</th></tr>
      </thead>
      <tbody>${bulletinsHtml}</tbody>
    </table>

    <h2>Linha do Tempo — Diário de Obra (RDO)</h2>
    ${rdosHtml}
  </div>
  <div class="footer">
    <span>Gerado por OrçaObras Pro em ${new Date(snapshot.generatedAt).toLocaleString("pt-BR")}</span>
    <span>${snapshot.hideInternalCosts ? "Modo Privacidade Ativo (custos unitários e BDI ocultos)" : "Visão completa"}</span>
  </div>
</div>
</body>
</html>`;
}
