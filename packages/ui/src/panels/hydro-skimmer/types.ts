// Event contract, pure formatting, sanitization, and SVG hydrofoil ride-height / wave-clearance
// profile helpers for the dormant River Hydro-Skimmer & Cascade Launch HUD panel
// (`packages/ui/src/panels/hydro-skimmer`, #173 Mechanic #5).
// Zero @arcward/sim, @arcward/audio, @arcward/light, or @arcward/worldgen imports.

/** Dispatched on `document` by the web bridge while river hydro-skimmer telemetry is active. */
export const HYDRO_SKIMMER_EVENT = 'arcward:hydro-skimmer';

/**
 * Dispatched on `document` by the panel once mounted so the bridge immediately replays the
 * current snapshot even when `mountUi` resolves asynchronously (#959).
 */
export const HYDRO_SKIMMER_READY_EVENT = 'arcward:hydro-skimmer-ready';

/** Default 1 g hydrofoil takeoff speed (`8.6 m/s`). */
export const HYDRO_SKIMMER_DEFAULT_TAKEOFF_MPS = 8.6;

/** Default incipient hydrofoil cavitation onset speed (`38.0 m/s`). */
export const HYDRO_SKIMMER_DEFAULT_CAVITATION_MPS = 38;

/** Fallback upper speed ceiling (`45.0 m/s`) for the lift & regime meter. */
export const HYDRO_SKIMMER_DEFAULT_MAX_SPEED_MPS = 45;

/** Default maximum foil ride clearance height (`1.2 m`) plotted in the SVG profile. */
export const HYDRO_SKIMMER_DEFAULT_MAX_RIDE_HEIGHT_M = 1.2;

/** Default SVG viewport width in user units for the foil ride-height & wave-clearance profile. */
export const HYDRO_SKIMMER_SVG_WIDTH = 188;

/** Default SVG viewport height in user units for the foil ride-height & wave-clearance profile. */
export const HYDRO_SKIMMER_SVG_HEIGHT = 52;

export type HydroSkimmerHudRegime = 'displacement' | 'planing' | 'foil-borne' | 'cavitating';
export type HydroSkimmerHudDirection = 'anti-spin' | 'spinward' | 'neutral';

export interface HydroSkimmerHudDetail {
  /** True while the hydro-skimmer HUD is active; false returns the panel to dormant hidden state. */
  readonly active: boolean;
  /** Optional visibility toggle; defaults to `true` when `active` is true. */
  readonly visible?: boolean;
  /** Optional hydrodynamic regime override; inferred from cavitation / foilFraction / speed when omitted. */
  readonly regime?: HydroSkimmerHudRegime;
  /** Total over-ground speed along the river channel in m/s (`>= 0`). */
  readonly groundSpeedMps: number;
  /** Speed relative to the moving river surface in m/s (`>= 0`, defaults to `groundSpeedMps`). */
  readonly waterRelativeSpeedMps?: number;
  /** Downhill continental river current assist speed in m/s (`>= 0`). */
  readonly currentSpeedMps?: number;
  /** Centrifugal-gravity-adjusted hydrofoil takeoff speed in m/s (defaults to `8.6`). */
  readonly foilTakeoffSpeedMps?: number;
  /** Hydrofoil incipient cavitation onset speed in m/s (defaults to `38.0`). */
  readonly cavitationSpeedMps?: number;
  /** Normalized foil-borne lift fraction in `[0, 1]`. */
  readonly foilFraction?: number;
  /** Ratio `totalDrag / displacementDrag` in `[0, 2]` (`< 0.5` when foil-borne). */
  readonly foilDragDropRatio?: number;
  /** Optional explicit drag reduction percentage in `[0, 100]` relative to hull displacement. */
  readonly dragReductionPercent?: number;
  /** Hull keel clearance above mean river surface in meters (`>= 0`). */
  readonly rideHeightM?: number;
  /** Local river surface wave height crest-to-trough in meters (`>= 0`, defaults to `0.24`). */
  readonly waveHeightM?: number;
  /** Rotating-frame effective gravity ratio `g_eff / g_0` (defaults to `1.0`). */
  readonly gRatio?: number;
  /** Lateral Coriolis bank load in Earth `g` (`>= 0`). */
  readonly coriolisBankG?: number;
  /** Optional raw Coriolis lateral acceleration in m/s² (converted to `g` when `coriolisBankG` omitted). */
  readonly coriolisLateralAccelMps2?: number;
  /** True when the submerged hydrofoil exceeds cavitation onset; suppresses glider launch handoff. */
  readonly cavitating?: boolean;
  /** Rim-cascade / waterfall mist-thermal vertical updraft in m/s (`>= 0`). */
  readonly cascadeUpdraftMps?: number;
  /** True when speed + cascade updraft allow direct hydro-to-glider launch (forced false if cavitating). */
  readonly gliderHandoffReady?: boolean;
  /** Optional river heading relative to ring spin (`anti-spin`, `spinward`, or `neutral`). */
  readonly direction?: HydroSkimmerHudDirection;
}

export interface NormalizedHydroSkimmerDetail {
  readonly active: boolean;
  readonly visible: boolean;
  readonly regime: HydroSkimmerHudRegime;
  readonly groundSpeedMps: number;
  readonly waterRelativeSpeedMps: number;
  readonly currentSpeedMps: number;
  readonly foilTakeoffSpeedMps: number;
  readonly cavitationSpeedMps: number;
  readonly foilFraction: number;
  readonly dragReductionPercent: number;
  readonly rideHeightM: number;
  readonly waveHeightM: number;
  readonly gRatio: number;
  readonly coriolisBankG: number;
  readonly cavitating: boolean;
  readonly cascadeUpdraftMps: number;
  readonly gliderHandoffReady: boolean;
  readonly direction: HydroSkimmerHudDirection;
}

export interface FormattedSkimmerGauge {
  /** Tabular speed readout with non-colour regime glyph (e.g. `24.5 m/s ⇪`, `6.2 m/s ≈`). */
  readonly speedText: string;
  readonly regime: HydroSkimmerHudRegime;
  readonly regimeLabel: string;
  readonly regimeGlyph: '≈' | '↗' | '⇪' | '⚠';
  /** Speed vs takeoff threshold & drag-drop summary (e.g. `Takeoff 7.4 m/s · -82% drag`). */
  readonly dragText: string;
  readonly gaugeCeilingMps: number;
  readonly gaugeFraction: number;
  readonly takeoffTickPercent: number;
  readonly cavitationTickPercent: number;
}

export interface SkimmerProfileGeometry {
  readonly wavePath: string;
  readonly waterlineY: number;
  readonly hullPath: string;
  readonly strutPath: string;
  readonly rideHeightY: number;
  readonly clearanceM: number;
}

const MAX_HUD_MAGNITUDE = 1e6;
const STANDARD_G_MPS2 = 9.80665;
const VALID_REGIMES = new Set<string>(['displacement', 'planing', 'foil-borne', 'cavitating']);
const VALID_DIRS = new Set<string>(['anti-spin', 'spinward', 'neutral']);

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

/** Classifies hydro-skimmer speed / lift fraction / cavitation into a distinct regime. */
export function classifySkimmerRegime(
  foilFraction: number,
  waterSpeedMps: number,
  takeoffSpeedMps = HYDRO_SKIMMER_DEFAULT_TAKEOFF_MPS,
  cavitating = false,
): HydroSkimmerHudRegime {
  if (cavitating) return 'cavitating';
  const safeFoil = clamp(finiteOr(foilFraction, 0), 0, 1);
  if (safeFoil >= 0.85) return 'foil-borne';
  if (safeFoil >= 0.2) return 'planing';
  const safeTakeoff = Math.max(0.5, finiteOr(takeoffSpeedMps, HYDRO_SKIMMER_DEFAULT_TAKEOFF_MPS));
  const safeSpeed = clamp(finiteOr(waterSpeedMps, 0), 0, MAX_HUD_MAGNITUDE);
  if (safeSpeed >= safeTakeoff) return 'foil-borne';
  if (safeSpeed >= safeTakeoff * 0.6) return 'planing';
  return 'displacement';
}

/** Human-readable regime badge communicated without relying on colour alone. */
export function formatSkimmerRegimeLabel(regime: HydroSkimmerHudRegime): string {
  switch (regime) {
    case 'cavitating':
      return 'Cavitating';
    case 'foil-borne':
      return 'Foil-Borne';
    case 'planing':
      return 'Planing';
    default:
      return 'Displacement';
  }
}

/**
 * Validates and normalizes an untrusted `HYDRO_SKIMMER_EVENT` payload.
 * Returns `null` for non-object payloads; strips `-0`, `NaN`, `Infinity`, and inherited keys.
 * Enforces cavitation safety: `gliderHandoffReady` is strictly suppressed when `cavitating` is true.
 */
export function normalizeHydroSkimmerDetail(raw: unknown): NormalizedHydroSkimmerDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const active = Boolean(own(r, 'active'));
  const rawVisible = own(r, 'visible');
  const visible = rawVisible === undefined ? true : Boolean(rawVisible);

  const groundSpeedMps = clamp(finiteOr(own(r, 'groundSpeedMps'), 0), 0, MAX_HUD_MAGNITUDE);
  const rawWaterSpeed = optionalClamped(own(r, 'waterRelativeSpeedMps'), 0, MAX_HUD_MAGNITUDE);
  const waterRelativeSpeedMps = rawWaterSpeed !== undefined ? rawWaterSpeed : groundSpeedMps;
  const currentSpeedMps = clamp(finiteOr(own(r, 'currentSpeedMps'), 0), 0, MAX_HUD_MAGNITUDE);

  const foilTakeoffSpeedMps = clamp(
    finiteOr(own(r, 'foilTakeoffSpeedMps'), HYDRO_SKIMMER_DEFAULT_TAKEOFF_MPS),
    0.5,
    MAX_HUD_MAGNITUDE,
  );
  const cavitationSpeedMps = clamp(
    finiteOr(own(r, 'cavitationSpeedMps'), HYDRO_SKIMMER_DEFAULT_CAVITATION_MPS),
    Math.max(foilTakeoffSpeedMps + 1, 2),
    MAX_HUD_MAGNITUDE,
  );

  const rawFoil = optionalClamped(own(r, 'foilFraction'), 0, 1);
  const foilFraction =
    rawFoil !== undefined
      ? rawFoil
      : clamp(
          (waterRelativeSpeedMps - foilTakeoffSpeedMps * 0.55) /
            Math.max(0.5, foilTakeoffSpeedMps * 0.45),
          0,
          1,
        );

  const rawRegime = own(r, 'regime');
  const explicitCavitating = own(r, 'cavitating');
  const cavitating =
    explicitCavitating !== undefined
      ? Boolean(explicitCavitating)
      : rawRegime === 'cavitating' || waterRelativeSpeedMps >= cavitationSpeedMps;

  let regime: HydroSkimmerHudRegime;
  if (cavitating) {
    regime = 'cavitating';
  } else if (typeof rawRegime === 'string' && VALID_REGIMES.has(rawRegime)) {
    regime = rawRegime as HydroSkimmerHudRegime;
  } else {
    regime = classifySkimmerRegime(foilFraction, waterRelativeSpeedMps, foilTakeoffSpeedMps, false);
  }

  const rawDragPct = optionalClamped(own(r, 'dragReductionPercent'), 0, 100);
  const rawDragRatio = optionalClamped(own(r, 'foilDragDropRatio'), 0, 2);
  const dragReductionPercent =
    rawDragPct !== undefined
      ? rawDragPct
      : rawDragRatio !== undefined
        ? clamp((1 - rawDragRatio) * 100, 0, 99)
        : clamp(foilFraction * 80, 0, 99);

  const rawRideH = optionalClamped(own(r, 'rideHeightM'), 0, 5);
  const rideHeightM = rawRideH !== undefined ? rawRideH : cleanZero(foilFraction * 0.92);
  const waveHeightM = clamp(finiteOr(own(r, 'waveHeightM'), 0.24), 0, 3);
  const gRatio = clamp(finiteOr(own(r, 'gRatio'), 1), 0, 10);

  const rawBankG = optionalClamped(own(r, 'coriolisBankG'), 0, 20);
  const rawLateral = optionalClamped(own(r, 'coriolisLateralAccelMps2'), 0, 200);
  const coriolisBankG =
    rawBankG !== undefined
      ? rawBankG
      : rawLateral !== undefined
        ? clamp(rawLateral / STANDARD_G_MPS2, 0, 20)
        : 0;

  const cascadeUpdraftMps = clamp(finiteOr(own(r, 'cascadeUpdraftMps'), 0), 0, 200);
  // Cavitation strictly suppresses glider handoff readiness for safety (#173 Mechanic #5).
  const gliderHandoffReady = !cavitating && Boolean(own(r, 'gliderHandoffReady'));

  const rawDir = own(r, 'direction');
  const direction: HydroSkimmerHudDirection =
    typeof rawDir === 'string' && VALID_DIRS.has(rawDir)
      ? (rawDir as HydroSkimmerHudDirection)
      : 'neutral';

  return {
    active,
    visible,
    regime,
    groundSpeedMps,
    waterRelativeSpeedMps,
    currentSpeedMps,
    foilTakeoffSpeedMps,
    cavitationSpeedMps,
    foilFraction,
    dragReductionPercent,
    rideHeightM,
    waveHeightM,
    gRatio,
    coriolisBankG,
    cavitating,
    cascadeUpdraftMps,
    gliderHandoffReady,
    direction,
  };
}

/** Formats tabular speed, regime badge/glyph, drag-drop summary, and gauge tick positions. */
export function formatSkimmerGauge(detail: NormalizedHydroSkimmerDetail): FormattedSkimmerGauge {
  const regimeLabel = formatSkimmerRegimeLabel(detail.regime);
  const regimeGlyph: '≈' | '↗' | '⇪' | '⚠' =
    detail.regime === 'cavitating'
      ? '⚠'
      : detail.regime === 'foil-borne'
        ? '⇪'
        : detail.regime === 'planing'
          ? '↗'
          : '≈';

  const gaugeCeilingMps = Math.max(
    HYDRO_SKIMMER_DEFAULT_MAX_SPEED_MPS,
    detail.cavitationSpeedMps * 1.15,
    detail.waterRelativeSpeedMps,
  );
  const gaugeFraction = clamp(detail.waterRelativeSpeedMps / gaugeCeilingMps, 0, 1);
  const takeoffTickPercent = clamp((detail.foilTakeoffSpeedMps / gaugeCeilingMps) * 100, 0, 100);
  const cavitationTickPercent = clamp((detail.cavitationSpeedMps / gaugeCeilingMps) * 100, 0, 100);

  const dragPct = Math.round(detail.dragReductionPercent);
  const dragSuffix = dragPct > 0 ? ` · -${dragPct}% drag` : ' · hull drag';

  return {
    speedText: `${detail.groundSpeedMps.toFixed(1)} m/s ${regimeGlyph}`,
    regime: detail.regime,
    regimeLabel,
    regimeGlyph,
    dragText: `Takeoff ${detail.foilTakeoffSpeedMps.toFixed(1)} m/s${dragSuffix}`,
    gaugeCeilingMps,
    gaugeFraction,
    takeoffTickPercent,
    cavitationTickPercent,
  };
}

/** Formats river-current assist, Coriolis bank load, and centrifugal g-ratio telemetry line. */
export function formatRiverCurrentLine(detail: NormalizedHydroSkimmerDetail): string {
  const parts: string[] = [
    `River +${detail.currentSpeedMps.toFixed(1)} m/s`,
    `${detail.coriolisBankG.toFixed(2)} g Cor`,
  ];
  if (Math.abs(detail.gRatio - 1) >= 0.02 || detail.direction !== 'neutral') {
    const dirSuffix = detail.direction !== 'neutral' ? ` ${detail.direction}` : '';
    parts.push(`${detail.gRatio.toFixed(2)}× g${dirSuffix}`);
  }
  return parts.join(' · ');
}

/** Formats the Rim-Cascade Glider Handoff Ready or Cavitation warning badge (empty when idle). */
export function formatCascadeHandoffBadge(detail: NormalizedHydroSkimmerDetail): string {
  if (detail.cavitating) {
    return '⚠ Cavitation';
  }
  if (detail.gliderHandoffReady) {
    return detail.cascadeUpdraftMps >= 1
      ? `↑ Cascade Launch +${detail.cascadeUpdraftMps.toFixed(1)} m/s`
      : '↑ Cascade Launch Ready';
  }
  return '';
}

/**
 * Computes compact SVG geometry for the Hydrofoil Ride-Height & Wave-Clearance profile:
 * sinusoidal river wave surface, foil-lifted hull silhouette, submerged foil strut + lifting wing.
 */
export function buildSkimmerProfileGeometry(
  detail: NormalizedHydroSkimmerDetail,
  width = HYDRO_SKIMMER_SVG_WIDTH,
  height = HYDRO_SKIMMER_SVG_HEIGHT,
): SkimmerProfileGeometry {
  const w = clamp(finiteOr(width, HYDRO_SKIMMER_SVG_WIDTH), 60, 1000);
  const h = clamp(finiteOr(height, HYDRO_SKIMMER_SVG_HEIGHT), 28, 400);
  const padX = 8;
  const x0 = cleanZero(padX);
  const x1 = cleanZero(w - padX);
  const span = x1 - x0;
  const waterlineY = cleanZero(h * 0.66);

  const waveAmpPx = clamp(detail.waveHeightM * 7.5, 1.5, Math.min(8, h * 0.16));
  const segW = span / 4;
  const wavePath = [
    `M ${x0.toFixed(1)} ${waterlineY.toFixed(1)}`,
    `Q ${(x0 + segW * 0.5).toFixed(1)} ${(waterlineY - waveAmpPx).toFixed(1)} ${(x0 + segW).toFixed(1)} ${waterlineY.toFixed(1)}`,
    `Q ${(x0 + segW * 1.5).toFixed(1)} ${(waterlineY + waveAmpPx).toFixed(1)} ${(x0 + segW * 2).toFixed(1)} ${waterlineY.toFixed(1)}`,
    `Q ${(x0 + segW * 2.5).toFixed(1)} ${(waterlineY - waveAmpPx).toFixed(1)} ${(x0 + segW * 3).toFixed(1)} ${waterlineY.toFixed(1)}`,
    `Q ${(x0 + segW * 3.5).toFixed(1)} ${(waterlineY + waveAmpPx).toFixed(1)} ${x1.toFixed(1)} ${waterlineY.toFixed(1)}`,
  ].join(' ');

  const rideFrac = clamp(detail.rideHeightM / HYDRO_SKIMMER_DEFAULT_MAX_RIDE_HEIGHT_M, 0, 1);
  const maxLiftPx = Math.max(8, waterlineY - 12);
  const rideHeightY = cleanZero(waterlineY - rideFrac * maxLiftPx);

  const cx = cleanZero(w * 0.5);
  const hullHalfW = cleanZero(Math.min(24, span * 0.15));
  const bowX = cleanZero(cx + hullHalfW);
  const sternX = cleanZero(cx - hullHalfW);
  const deckY = cleanZero(rideHeightY - 4.5);
  const keelY = cleanZero(rideHeightY);

  // Sleek hydro-skimmer hull silhouette riding at `rideHeightY`.
  const hullPath = `M ${sternX.toFixed(1)} ${deckY.toFixed(1)} L ${(bowX - 5).toFixed(1)} ${deckY.toFixed(1)} L ${bowX.toFixed(1)} ${keelY.toFixed(1)} L ${(sternX + 3).toFixed(1)} ${keelY.toFixed(1)} Z`;

  // Submerged hydrofoil strut + lifting wing extending below the waterline.
  const foilY = cleanZero(Math.min(h - 5, waterlineY + 8.5));
  const wingHalfW = 10;
  const strutPath = `M ${cx.toFixed(1)} ${keelY.toFixed(1)} L ${cx.toFixed(1)} ${foilY.toFixed(1)} M ${(cx - wingHalfW).toFixed(1)} ${foilY.toFixed(1)} L ${(cx + wingHalfW).toFixed(1)} ${foilY.toFixed(1)}`;

  const clearanceM = cleanZero(Math.max(0, detail.rideHeightM - detail.waveHeightM * 0.5));

  return {
    wavePath,
    waterlineY,
    hullPath,
    strutPath,
    rideHeightY,
    clearanceM,
  };
}
