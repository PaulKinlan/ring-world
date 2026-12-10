// Event contract, pure formatting, sanitization, and SVG ballistic-arc helpers for the
// dormant Coriolis Hop & Effective-Gravity Gauge HUD panel (`packages/ui/src/panels/coriolis-hops`, #173).
// Zero @arcward/sim, @arcward/light, or @arcward/worldgen imports.

/** Dispatched on `document` by the web bridge while Coriolis hop telemetry is active. */
export const CORIOLIS_HOPS_EVENT = 'arcward:coriolis-hops';

/**
 * Dispatched on `document` by the panel once mounted so the bridge immediately replays the
 * current snapshot even when `mountUi` resolves asynchronously (#959).
 */
export const CORIOLIS_HOPS_READY_EVENT = 'arcward:coriolis-hops-ready';

/** Maximum effective-gravity ratio (`g_eff / g_0`) plotted on the linear gauge bar. */
export const CORIOLIS_GAUGE_MAX_G_RATIO = 3;

/** Default SVG viewport width in user units for the ballistic hop arc preview. */
export const CORIOLIS_SVG_WIDTH = 184;

/** Default SVG viewport height in user units for the ballistic hop arc preview. */
export const CORIOLIS_SVG_HEIGHT = 48;

export type CoriolisGravityRegime = 'float' | 'low-g' | 'nominal' | 'high-grip';
export type CoriolisHopDirection = 'anti-spin' | 'spinward' | 'neutral';

export interface CoriolisHopArcSummary {
  /** Peak hop altitude above local ground in meters (`>= 0`). */
  readonly apexM: number;
  /** Horizontal ground range covered along the ring in meters (`>= 0`). */
  readonly rangeM: number;
  /** Optional total flight time in seconds (`>= 0`). */
  readonly flightTimeS?: number;
}

export interface CoriolisHopsHudDetail {
  /** True while the Coriolis hop gauge is enabled; false returns the panel to dormant hidden state. */
  readonly active: boolean;
  /** Optional visibility toggle; defaults to `true` when `active` is true. */
  readonly visible?: boolean;
  /** Rotating-frame effective gravity `g_eff` in Earth `g`. */
  readonly effectiveG: number;
  /** Datum floor gravity `g_0` in Earth `g` (defaults to `1`). */
  readonly nominalG?: number;
  /** Optional precomputed `g_eff / g_0` ratio; derived from `effectiveG / nominalG` when omitted. */
  readonly gRatio?: number;
  /** Tangential velocity along spin direction `v_s` in m/s (`> 0` spinward, `< 0` anti-spin). */
  readonly tangentialSpeedMps: number;
  /** Habitat rim tangential spin speed `v_spin` in m/s (`>= 0`). */
  readonly spinSpeedMps: number;
  /** Optional spinward traction / banking factor in `[0, 3]`. */
  readonly spinwardGripFactor?: number;
  /** True while the explorer is currently airborne on a ballistic hop. */
  readonly airborne?: boolean;
  /** Optional current altitude above ground in meters. */
  readonly altitudeM?: number;
  /** Optional normalized progress `[0, 1]` along the active hop arc. */
  readonly hopProgress?: number;
  /** Optional direction of the active hop (`anti-spin`, `spinward`, or `neutral`). */
  readonly hopDirection?: CoriolisHopDirection;
  /** Predicted Anti-Spinward hop trajectory for the SVG side-by-side comparison. */
  readonly antiSpinHop?: CoriolisHopArcSummary;
  /** Predicted Spinward hop trajectory for the SVG side-by-side comparison. */
  readonly spinwardHop?: CoriolisHopArcSummary;
}

export interface NormalizedCoriolisHopsDetail {
  readonly active: boolean;
  readonly visible: boolean;
  readonly effectiveG: number;
  readonly nominalG: number;
  readonly gRatio: number;
  readonly tangentialSpeedMps: number;
  readonly spinSpeedMps: number;
  readonly spinwardGripFactor: number;
  readonly airborne: boolean;
  readonly altitudeM: number | undefined;
  readonly hopProgress: number | undefined;
  readonly hopDirection: CoriolisHopDirection;
  readonly antiSpinHop: CoriolisHopArcSummary | undefined;
  readonly spinwardHop: CoriolisHopArcSummary | undefined;
}

export interface FormattedGravityReadout {
  /** Primary tabular gravity text with non-colour directional glyph (e.g. `0.42 g ↓`, `1.00 g ·`, `1.68 g ↑`). */
  readonly text: string;
  /** Multiplier ratio text relative to nominal floor spin (e.g. `0.42×`). */
  readonly ratioText: string;
  readonly regime: CoriolisGravityRegime;
  readonly arrow: '↓' | '·' | '↑';
  /** Normalized `[0, 1]` gauge fill fraction across `[0, CORIOLIS_GAUGE_MAX_G_RATIO]`. */
  readonly gaugeFraction: number;
  /** Nominal `1.00×` reference tick percent along the gauge bar (`33.333%`). */
  readonly nominalTickPercent: number;
}

export interface HopArcGeometry {
  readonly path: string;
  readonly x0: number;
  readonly y0: number;
  readonly cx: number;
  readonly cy: number;
  readonly x1: number;
  readonly y1: number;
}

export interface HopMarkerPoint {
  readonly x: number;
  readonly y: number;
}

const MAX_HUD_MAGNITUDE = 1e9;
const VALID_DIRECTIONS = new Set<string>(['anti-spin', 'spinward', 'neutral']);

function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? cleanZero(v) : fallback;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return cleanZero(lo);
  return cleanZero(Math.max(lo, Math.min(hi, v)));
}

function own(r: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(r, key) ? r[key] : undefined;
}

function optionalClamped(v: unknown, lo: number, hi: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : undefined;
}

function normalizeHopSummary(raw: unknown): CoriolisHopArcSummary | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const apexM = optionalClamped(own(r, 'apexM'), 0, MAX_HUD_MAGNITUDE);
  const rangeM = optionalClamped(own(r, 'rangeM'), 0, MAX_HUD_MAGNITUDE);
  if (apexM === undefined || rangeM === undefined) return undefined;
  const flightTimeS = optionalClamped(own(r, 'flightTimeS'), 0, MAX_HUD_MAGNITUDE);
  return flightTimeS === undefined ? { apexM, rangeM } : { apexM, rangeM, flightTimeS };
}

/**
 * Validates and normalizes an untrusted `CORIOLIS_HOPS_EVENT` payload.
 * Returns `null` for non-object payloads; strips `-0`, `NaN`, `Infinity`, and inherited keys.
 */
export function normalizeCoriolisHopsDetail(raw: unknown): NormalizedCoriolisHopsDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const active = Boolean(own(r, 'active'));
  const rawVisible = own(r, 'visible');
  const visible = rawVisible === undefined ? true : Boolean(rawVisible);

  const rawNominal = finiteOr(own(r, 'nominalG'), 1);
  const nominalG = rawNominal > 1e-6 ? clamp(rawNominal, 1e-3, MAX_HUD_MAGNITUDE) : 1;
  const effectiveG = clamp(finiteOr(own(r, 'effectiveG'), nominalG), 0, MAX_HUD_MAGNITUDE);
  const rawRatio = optionalClamped(own(r, 'gRatio'), 0, MAX_HUD_MAGNITUDE);
  const gRatio =
    rawRatio !== undefined ? rawRatio : clamp(effectiveG / nominalG, 0, MAX_HUD_MAGNITUDE);

  const tangentialSpeedMps = clamp(
    finiteOr(own(r, 'tangentialSpeedMps'), 0),
    -MAX_HUD_MAGNITUDE,
    MAX_HUD_MAGNITUDE,
  );
  const spinSpeedMps = clamp(finiteOr(own(r, 'spinSpeedMps'), 0), 0, MAX_HUD_MAGNITUDE);
  const rawGrip = optionalClamped(own(r, 'spinwardGripFactor'), 0, CORIOLIS_GAUGE_MAX_G_RATIO);
  const spinwardGripFactor =
    rawGrip !== undefined ? rawGrip : clamp(gRatio, 0, CORIOLIS_GAUGE_MAX_G_RATIO);

  const airborne = Boolean(own(r, 'airborne'));
  const altitudeM = optionalClamped(own(r, 'altitudeM'), 0, MAX_HUD_MAGNITUDE);
  const hopProgress = optionalClamped(own(r, 'hopProgress'), 0, 1);

  const rawDir = own(r, 'hopDirection');
  const hopDirection: CoriolisHopDirection =
    typeof rawDir === 'string' && VALID_DIRECTIONS.has(rawDir)
      ? (rawDir as CoriolisHopDirection)
      : 'neutral';

  const antiSpinHop = normalizeHopSummary(own(r, 'antiSpinHop'));
  const spinwardHop = normalizeHopSummary(own(r, 'spinwardHop'));

  return {
    active,
    visible,
    effectiveG,
    nominalG,
    gRatio,
    tangentialSpeedMps,
    spinSpeedMps,
    spinwardGripFactor,
    airborne,
    altitudeM,
    hopProgress,
    hopDirection,
    antiSpinHop,
    spinwardHop,
  };
}

/** Classifies `g_eff / g_0` into one of four distinct Coriolis gravity regimes. */
export function classifyGravityRegime(gRatio: number): CoriolisGravityRegime {
  const safe = clamp(finiteOr(gRatio, 1), 0, MAX_HUD_MAGNITUDE);
  if (safe < 0.15) return 'float';
  if (safe < 0.92) return 'low-g';
  if (safe <= 1.08) return 'nominal';
  return 'high-grip';
}

/** Human-readable regime badge communicated without relying on colour alone. */
export function formatGravityRegimeLabel(regime: CoriolisGravityRegime): string {
  switch (regime) {
    case 'float':
      return 'Anti-Spin Float';
    case 'low-g':
      return 'Anti-Spin Low-G';
    case 'high-grip':
      return 'Spinward High-Grip';
    default:
      return 'Nominal 1g';
  }
}

/** Formats effective gravity, ratio, directional glyph, and gauge fill fraction. */
export function formatGravityReadout(
  effectiveG: number,
  nominalG = 1,
  gRatio?: number,
): FormattedGravityReadout {
  const safeNominal = nominalG > 1e-6 && Number.isFinite(nominalG) ? nominalG : 1;
  const safeG = clamp(finiteOr(effectiveG, safeNominal), 0, MAX_HUD_MAGNITUDE);
  const safeRatio =
    gRatio !== undefined && Number.isFinite(gRatio)
      ? clamp(gRatio, 0, MAX_HUD_MAGNITUDE)
      : clamp(safeG / safeNominal, 0, MAX_HUD_MAGNITUDE);
  const regime = classifyGravityRegime(safeRatio);
  const arrow: '↓' | '·' | '↑' =
    regime === 'float' || regime === 'low-g' ? '↓' : regime === 'high-grip' ? '↑' : '·';
  const gaugeFraction = clamp(safeRatio / CORIOLIS_GAUGE_MAX_G_RATIO, 0, 1);
  const nominalTickPercent = (1 / CORIOLIS_GAUGE_MAX_G_RATIO) * 100;

  return {
    text: `${safeG.toFixed(2)} g ${arrow}`,
    ratioText: `${safeRatio.toFixed(2)}×`,
    regime,
    arrow,
    gaugeFraction,
    nominalTickPercent,
  };
}

function formatCompactMeters(meters: number): string {
  const safe = clamp(finiteOr(meters, 0), 0, MAX_HUD_MAGNITUDE);
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(safe >= 10000 ? 1 : 2)} km`;
  }
  if (safe >= 100) {
    return `${Math.round(safe)} m`;
  }
  if (safe >= 10) {
    return `${safe.toFixed(1)} m`;
  }
  return `${safe.toFixed(2)} m`;
}

function formatCompactSpeed(mps: number): string {
  const abs = Math.abs(clamp(finiteOr(mps, 0), -MAX_HUD_MAGNITUDE, MAX_HUD_MAGNITUDE));
  if (abs >= 1000) {
    return `${(abs / 1000).toFixed(abs >= 10000 ? 1 : 2)} km/s`;
  }
  return `${Math.round(abs)} m/s`;
}

/** Formats tangential velocity `v_s` relative to rim spin speed `v_spin`. */
export function formatTangentialSpeedLine(
  tangentialSpeedMps: number,
  spinSpeedMps: number,
): string {
  const vs = clamp(finiteOr(tangentialSpeedMps, 0), -MAX_HUD_MAGNITUDE, MAX_HUD_MAGNITUDE);
  const vSpin = clamp(finiteOr(spinSpeedMps, 0), 0, MAX_HUD_MAGNITUDE);

  if (Math.abs(vs) < 0.5) {
    return vSpin > 0 ? `0 m/s · v_spin ${formatCompactSpeed(vSpin)}` : '0 m/s tangential';
  }
  const dir = vs < 0 ? 'anti-spin' : 'spinward';
  const sign = vs < 0 ? '-' : '+';
  const speedPart = `${sign}${formatCompactSpeed(vs)} ${dir}`;
  if (vSpin <= 1e-3) return speedPart;
  const pct = clamp((Math.abs(vs) / vSpin) * 100, 0, 999);
  const pctText = pct < 1 && pct > 0 ? '<1%' : `${Math.round(pct)}%`;
  return `${speedPart} · ${pctText} v_spin`;
}

/** Formats compact Anti-Spinward vs Spinward ballistic hop apex & range summary. */
export function formatHopComparisonLine(
  antiSpin?: CoriolisHopArcSummary,
  spinward?: CoriolisHopArcSummary,
): string {
  const parts: string[] = [];
  if (antiSpin) {
    parts.push(
      `Anti ${formatCompactMeters(antiSpin.apexM)} ↑ / ${formatCompactMeters(antiSpin.rangeM)}`,
    );
  }
  if (spinward) {
    parts.push(
      `Spin ${formatCompactMeters(spinward.apexM)} ↑ / ${formatCompactMeters(spinward.rangeM)}`,
    );
  }
  return parts.join(' · ');
}

/**
 * Computes normalized quadratic Bézier geometry for a ballistic hop arc launched from the
 * bottom-center pad (`x0 = width / 2`, `y0 = height - 6`). Anti-spin arcs sweep left (`-x`),
 * spinward arcs sweep right (`+x`), scaled against shared `maxApexM` / `maxRangeM` maxima so
 * asymmetric low-G float vs high-grip arcs stay directly comparable.
 */
export function buildHopArcGeometry(
  apexM: number,
  rangeM: number,
  maxApexM: number,
  maxRangeM: number,
  direction: 'anti-spin' | 'spinward',
  width = CORIOLIS_SVG_WIDTH,
  height = CORIOLIS_SVG_HEIGHT,
): HopArcGeometry {
  const w = clamp(finiteOr(width, CORIOLIS_SVG_WIDTH), 40, 1000);
  const h = clamp(finiteOr(height, CORIOLIS_SVG_HEIGHT), 20, 400);
  const padX = 10;
  const padTop = 7;
  const baselineY = h - 6;
  const x0 = cleanZero(w * 0.5);
  const y0 = cleanZero(baselineY);

  const safeMaxApex = maxApexM > 1e-6 && Number.isFinite(maxApexM) ? maxApexM : 1;
  const safeMaxRange = maxRangeM > 1e-6 && Number.isFinite(maxRangeM) ? maxRangeM : 1;
  const apexFrac = clamp(finiteOr(apexM, 0) / safeMaxApex, 0, 1);
  const rangeFrac = clamp(finiteOr(rangeM, 0) / safeMaxRange, 0, 1);

  const usableHalfW = Math.max(8, x0 - padX);
  const usableH = Math.max(8, baselineY - padTop);

  // Give tiny non-zero arcs a subtle visible floor while keeping zero arcs flat at origin.
  const dxMag = rangeFrac > 0 ? Math.max(10, rangeFrac * usableHalfW) : 0;
  const apexPx = apexFrac > 0 ? Math.max(4, apexFrac * usableH) : 0;
  const dirSign = direction === 'anti-spin' ? -1 : 1;

  const x1 = cleanZero(x0 + dirSign * dxMag);
  const y1 = y0;
  const cx = cleanZero((x0 + x1) * 0.5);
  // For a symmetric quadratic Bézier with y0 === y1, apex height = 0.5 * (y0 - cy), so cy = y0 - 2 * apexPx.
  const cy = cleanZero(y0 - 2 * apexPx);

  const path = `M ${x0.toFixed(1)} ${y0.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  return { path, x0, y0, cx, cy, x1, y1 };
}

/** Evaluates a point along the quadratic Bézier hop arc at `t in [0, 1]`. */
export function computeHopMarkerPoint(geom: HopArcGeometry, t: number): HopMarkerPoint {
  const u = clamp(finiteOr(t, 0), 0, 1);
  const inv = 1 - u;
  const x = cleanZero(inv * inv * geom.x0 + 2 * inv * u * geom.cx + u * u * geom.x1);
  const y = cleanZero(inv * inv * geom.y0 + 2 * inv * u * geom.cy + u * u * geom.y1);
  return { x, y };
}
