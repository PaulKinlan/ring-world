// Event contract, pure formatting, sanitization, and SVG rim-wall climb / vacuum sky-track
// profile helpers for the dormant Rim-Wall Ascender & Sky-Track Telemetry HUD panel
// (`packages/ui/src/panels/rim-ascender`, #173).
// Zero @arcward/sim, @arcward/light, or @arcward/worldgen imports.

/** Dispatched on `document` by the web bridge while rim-ascender telemetry is active. */
export const RIM_ASCENDER_EVENT = 'arcward:rim-ascender';

/**
 * Dispatched on `document` by the panel once mounted so the bridge immediately replays the
 * current snapshot even when `mountUi` resolves asynchronously (#959).
 */
export const RIM_ASCENDER_READY_EVENT = 'arcward:rim-ascender-ready';

/** Default cabin-pressurization threshold altitude (`3.66 km`, `rho / rho_0 <= 0.65` at 1 g). */
export const RIM_ASCENDER_DEFAULT_PRESSURIZATION_ALT_M = 3_660;

/** Default vacuum-entry threshold altitude (`39.14 km`, `rho / rho_0 < 0.01` at 1 g). */
export const RIM_ASCENDER_DEFAULT_VACUUM_ENTRY_ALT_M = 39_140;

/** Fallback barometric gauge ceiling (`60 km`) when `rimWallHeightM` is not provided. */
export const RIM_ASCENDER_DEFAULT_CEILING_M = 60_000;

/** Default passenger comfort g-load ceiling (`g_0` units). */
export const RIM_ASCENDER_DEFAULT_MAX_COMFORT_G = 3;

/** Default SVG viewport width in user units for the rim-wall climb & sky-track profile. */
export const RIM_ASCENDER_SVG_WIDTH = 188;

/** Default SVG viewport height in user units for the rim-wall climb & sky-track profile. */
export const RIM_ASCENDER_SVG_HEIGHT = 54;

export type RimAscenderPhase = 'climb' | 'vacuum-cruise' | 'reentry';
export type RimAscenderAtmosphereZone = 'sea-level' | 'pressurized' | 'vacuum';
export type RimAscenderWallSide = 'north' | 'south';
export type RimAscenderSkyTrackDir = 'anti-spin' | 'spinward';

export interface RimAscenderHudDetail {
  /** True while the rim-ascender HUD is active; false returns the panel to dormant hidden state. */
  readonly active: boolean;
  /** Optional visibility toggle; defaults to `true` when `active` is true. */
  readonly visible?: boolean;
  /** Current rim-wall / sky-track flight phase (`climb`, `vacuum-cruise`, or `reentry`). */
  readonly phase?: RimAscenderPhase;
  /** Current altitude above the ring datum floor in meters (`>= 0`). */
  readonly altitudeM: number;
  /** Rim-wall crest height in meters (`>= 0`); sets the upper scale of the barometric gauge. */
  readonly rimWallHeightM?: number;
  /** Cabin-pressurization threshold altitude in meters (defaults to `3660` m = `3.66 km`). */
  readonly cabinPressurizationAltitudeM?: number;
  /** Vacuum-entry threshold altitude in meters (defaults to `39140` m = `39.14 km`). */
  readonly vacuumEntryAltitudeM?: number;
  /** Relative atmospheric density `rho / rho_0` (`0` in hard vacuum, `1` at Earth sea level). */
  readonly densityRatio: number;
  /** Optional explicit cabin-pressurization flag; inferred from density/altitude when omitted. */
  readonly requiresPressurization?: boolean;
  /** Optional explicit vacuum flag; inferred from density/altitude when omitted. */
  readonly inVacuum?: boolean;
  /** Along-rail climb or descent speed in m/s (positive ascending, negative descending). */
  readonly climbSpeedMps?: number;
  /** Tangential sky-track cruise speed in m/s (`>= 0`). */
  readonly skyTrackSpeedMps?: number;
  /** Passenger felt comfort g-load in Earth `g` (`>= 0`). */
  readonly comfortG?: number;
  /** Comfort g-load ceiling in Earth `g` (defaults to `3.0`). */
  readonly maxComfortG?: number;
  /** Lateral Coriolis guideway reaction load in Earth `g` (`>= 0`). */
  readonly coriolisGuidewayG?: number;
  /** Vacuum sky-track energy savings percentage vs sea-level flight in `[0, 100]`. */
  readonly vacuumSavingsPercent?: number;
  /** Optional sea-level-to-vacuum energy multiplier (e.g. `18.5` for `18.5×` lower drag energy). */
  readonly energySavingsRatio?: number;
  /** Optional rim-wall side (`north` or `south`). */
  readonly rimSide?: RimAscenderWallSide;
  /** Optional sky-track direction (`anti-spin` or `spinward`). */
  readonly direction?: RimAscenderSkyTrackDir;
  /** Optional normalized progress `[0, 1]` along the climb -> vacuum cruise -> re-entry profile. */
  readonly tripProgress?: number;
}

export interface NormalizedRimAscenderDetail {
  readonly active: boolean;
  readonly visible: boolean;
  readonly phase: RimAscenderPhase;
  readonly altitudeM: number;
  readonly rimWallHeightM: number;
  readonly cabinPressurizationAltitudeM: number;
  readonly vacuumEntryAltitudeM: number;
  readonly densityRatio: number;
  readonly requiresPressurization: boolean;
  readonly inVacuum: boolean;
  readonly climbSpeedMps: number;
  readonly skyTrackSpeedMps: number;
  readonly comfortG: number;
  readonly maxComfortG: number;
  readonly coriolisGuidewayG: number;
  readonly vacuumSavingsPercent: number | undefined;
  readonly energySavingsRatio: number | undefined;
  readonly rimSide: RimAscenderWallSide | undefined;
  readonly direction: RimAscenderSkyTrackDir | undefined;
  readonly tripProgress: number | undefined;
}

export interface FormattedAltitudeGauge {
  /** Tabular altitude string with non-colour phase glyph (e.g. `42.50 km ═`, `12.40 km ↑`). */
  readonly altitudeText: string;
  /** Barometric density readout (e.g. `ρ/ρ₀ 0.23 · Pressurized`, `ρ/ρ₀ <0.01 · Vacuum`). */
  readonly densityText: string;
  readonly phaseLabel: string;
  readonly phaseGlyph: '↑' | '═' | '↓';
  readonly zone: RimAscenderAtmosphereZone;
  readonly zoneLabel: string;
  readonly gaugeCeilingM: number;
  readonly gaugeFraction: number;
  readonly pressurizationTickPercent: number;
  readonly vacuumTickPercent: number;
}

export interface RimProfileGeometry {
  readonly climbPath: string;
  readonly cruisePath: string;
  readonly reentryPath: string;
  readonly baselineY: number;
  readonly pressurizationY: number;
  readonly vacuumY: number;
  readonly markerX: number;
  readonly markerY: number;
}

const MAX_HUD_MAGNITUDE = 1e9;
const VALID_PHASES = new Set<string>(['climb', 'vacuum-cruise', 'reentry']);
const VALID_SIDES = new Set<string>(['north', 'south']);
const VALID_DIRS = new Set<string>(['anti-spin', 'spinward']);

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

/** Classifies atmospheric density / altitude into open air, cabin-pressurized, or vacuum. */
export function classifyAtmosphereZone(
  densityRatio: number,
  altitudeM: number,
  pressurizationAltM = RIM_ASCENDER_DEFAULT_PRESSURIZATION_ALT_M,
  vacuumEntryAltM = RIM_ASCENDER_DEFAULT_VACUUM_ENTRY_ALT_M,
): RimAscenderAtmosphereZone {
  const safeDensity = clamp(finiteOr(densityRatio, 1), 0, 100);
  const safeAlt = clamp(finiteOr(altitudeM, 0), 0, MAX_HUD_MAGNITUDE);
  const safeVac = clamp(
    finiteOr(vacuumEntryAltM, RIM_ASCENDER_DEFAULT_VACUUM_ENTRY_ALT_M),
    0,
    MAX_HUD_MAGNITUDE,
  );
  const safePress = clamp(
    finiteOr(pressurizationAltM, RIM_ASCENDER_DEFAULT_PRESSURIZATION_ALT_M),
    0,
    MAX_HUD_MAGNITUDE,
  );
  if (safeDensity < 0.01 || (safeVac > 0 && safeAlt >= safeVac)) {
    return 'vacuum';
  }
  if (safeDensity <= 0.65 || (safePress > 0 && safeAlt >= safePress)) {
    return 'pressurized';
  }
  return 'sea-level';
}

/** Human-readable rim-wall / sky-track phase badge communicated without colour alone. */
export function formatRimAscenderPhaseLabel(phase: RimAscenderPhase): string {
  switch (phase) {
    case 'vacuum-cruise':
      return 'Vacuum Cruise';
    case 'reentry':
      return 'Re-Entry';
    default:
      return 'Climb';
  }
}

/** Human-readable barometric atmosphere zone label. */
export function formatAtmosphereZoneLabel(zone: RimAscenderAtmosphereZone): string {
  switch (zone) {
    case 'vacuum':
      return 'Vacuum';
    case 'pressurized':
      return 'Cabin Pressurized';
    default:
      return 'Open Air';
  }
}

/**
 * Validates and normalizes an untrusted `RIM_ASCENDER_EVENT` payload.
 * Returns `null` for non-object payloads; strips `-0`, `NaN`, `Infinity`, and inherited keys.
 */
export function normalizeRimAscenderDetail(raw: unknown): NormalizedRimAscenderDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const active = Boolean(own(r, 'active'));
  const rawVisible = own(r, 'visible');
  const visible = rawVisible === undefined ? true : Boolean(rawVisible);

  const altitudeM = clamp(finiteOr(own(r, 'altitudeM'), 0), 0, MAX_HUD_MAGNITUDE);
  const cabinPressurizationAltitudeM = clamp(
    finiteOr(own(r, 'cabinPressurizationAltitudeM'), RIM_ASCENDER_DEFAULT_PRESSURIZATION_ALT_M),
    0,
    MAX_HUD_MAGNITUDE,
  );
  const vacuumEntryAltitudeM = clamp(
    finiteOr(own(r, 'vacuumEntryAltitudeM'), RIM_ASCENDER_DEFAULT_VACUUM_ENTRY_ALT_M),
    0,
    MAX_HUD_MAGNITUDE,
  );
  const rawWall = optionalClamped(own(r, 'rimWallHeightM'), 100, MAX_HUD_MAGNITUDE);
  const rimWallHeightM =
    rawWall !== undefined
      ? rawWall
      : Math.max(RIM_ASCENDER_DEFAULT_CEILING_M, vacuumEntryAltitudeM * 1.25);

  const densityRatio = clamp(finiteOr(own(r, 'densityRatio'), 1), 0, 100);
  const derivedZone = classifyAtmosphereZone(
    densityRatio,
    altitudeM,
    cabinPressurizationAltitudeM,
    vacuumEntryAltitudeM,
  );
  const rawInVac = own(r, 'inVacuum');
  const inVacuum = rawInVac === undefined ? derivedZone === 'vacuum' : Boolean(rawInVac);
  const rawReqPress = own(r, 'requiresPressurization');
  const requiresPressurization =
    rawReqPress === undefined ? derivedZone !== 'sea-level' : Boolean(rawReqPress);

  const climbSpeedMps = clamp(
    finiteOr(own(r, 'climbSpeedMps'), 0),
    -MAX_HUD_MAGNITUDE,
    MAX_HUD_MAGNITUDE,
  );
  const skyTrackSpeedMps = clamp(finiteOr(own(r, 'skyTrackSpeedMps'), 0), 0, MAX_HUD_MAGNITUDE);

  const rawPhase = own(r, 'phase');
  let phase: RimAscenderPhase;
  if (typeof rawPhase === 'string' && VALID_PHASES.has(rawPhase)) {
    phase = rawPhase as RimAscenderPhase;
  } else if (inVacuum) {
    phase = 'vacuum-cruise';
  } else if (climbSpeedMps < -1) {
    phase = 'reentry';
  } else {
    phase = 'climb';
  }

  const maxComfortG = clamp(
    finiteOr(own(r, 'maxComfortG'), RIM_ASCENDER_DEFAULT_MAX_COMFORT_G),
    0.1,
    20,
  );
  const comfortG = clamp(finiteOr(own(r, 'comfortG'), 1), 0, 50);
  const coriolisGuidewayG = clamp(finiteOr(own(r, 'coriolisGuidewayG'), 0), 0, 50);

  const rawSavingsPct = optionalClamped(own(r, 'vacuumSavingsPercent'), 0, 100);
  const energySavingsRatio = optionalClamped(own(r, 'energySavingsRatio'), 0, MAX_HUD_MAGNITUDE);
  const vacuumSavingsPercent =
    rawSavingsPct !== undefined
      ? rawSavingsPct
      : energySavingsRatio !== undefined && energySavingsRatio > 1
        ? clamp((1 - 1 / energySavingsRatio) * 100, 0, 99.9)
        : undefined;

  const rawSide = own(r, 'rimSide');
  const rimSide: RimAscenderWallSide | undefined =
    typeof rawSide === 'string' && VALID_SIDES.has(rawSide)
      ? (rawSide as RimAscenderWallSide)
      : undefined;

  const rawDir = own(r, 'direction');
  const direction: RimAscenderSkyTrackDir | undefined =
    typeof rawDir === 'string' && VALID_DIRS.has(rawDir)
      ? (rawDir as RimAscenderSkyTrackDir)
      : undefined;

  const tripProgress = optionalClamped(own(r, 'tripProgress'), 0, 1);

  return {
    active,
    visible,
    phase,
    altitudeM,
    rimWallHeightM,
    cabinPressurizationAltitudeM,
    vacuumEntryAltitudeM,
    densityRatio,
    requiresPressurization,
    inVacuum,
    climbSpeedMps,
    skyTrackSpeedMps,
    comfortG,
    maxComfortG,
    coriolisGuidewayG,
    vacuumSavingsPercent,
    energySavingsRatio,
    rimSide,
    direction,
    tripProgress,
  };
}

/** Formats altitude in meters or kilometers with compact tabular precision. */
export function formatCompactAltitude(meters: number): string {
  const safe = clamp(finiteOr(meters, 0), 0, MAX_HUD_MAGNITUDE);
  if (safe >= 1000) {
    const km = safe / 1000;
    return `${km.toFixed(km >= 100 ? 1 : 2)} km`;
  }
  return `${Math.round(safe)} m`;
}

function formatCompactSpeed(mps: number): string {
  const abs = Math.abs(clamp(finiteOr(mps, 0), -MAX_HUD_MAGNITUDE, MAX_HUD_MAGNITUDE));
  if (abs >= 1000) {
    return `${(abs / 1000).toFixed(abs >= 10000 ? 1 : 2)} km/s`;
  }
  return `${Math.round(abs)} m/s`;
}

/** Computes formatted barometric altitude, density, zone, and threshold tick positions. */
export function formatAltitudeGauge(detail: NormalizedRimAscenderDetail): FormattedAltitudeGauge {
  const zone: RimAscenderAtmosphereZone = detail.inVacuum
    ? 'vacuum'
    : detail.requiresPressurization
      ? 'pressurized'
      : classifyAtmosphereZone(
          detail.densityRatio,
          detail.altitudeM,
          detail.cabinPressurizationAltitudeM,
          detail.vacuumEntryAltitudeM,
        );
  const phaseLabel = formatRimAscenderPhaseLabel(detail.phase);
  const zoneLabel = formatAtmosphereZoneLabel(zone);
  const phaseGlyph: '↑' | '═' | '↓' =
    detail.phase === 'vacuum-cruise' ? '═' : detail.phase === 'reentry' ? '↓' : '↑';

  const gaugeCeilingM = Math.max(
    1_000,
    detail.rimWallHeightM,
    detail.vacuumEntryAltitudeM * 1.15,
    detail.altitudeM,
  );
  const gaugeFraction = clamp(detail.altitudeM / gaugeCeilingM, 0, 1);
  const pressurizationTickPercent = clamp(
    (detail.cabinPressurizationAltitudeM / gaugeCeilingM) * 100,
    0,
    100,
  );
  const vacuumTickPercent = clamp((detail.vacuumEntryAltitudeM / gaugeCeilingM) * 100, 0, 100);

  let densityPart: string;
  if (detail.densityRatio <= 0) {
    densityPart = 'ρ/ρ₀ 0.00';
  } else if (detail.densityRatio < 0.01) {
    densityPart = 'ρ/ρ₀ <0.01';
  } else {
    densityPart = `ρ/ρ₀ ${detail.densityRatio.toFixed(2)}`;
  }

  return {
    altitudeText: `${formatCompactAltitude(detail.altitudeM)} ${phaseGlyph}`,
    densityText: `${densityPart} · ${zoneLabel}`,
    phaseLabel,
    phaseGlyph,
    zone,
    zoneLabel,
    gaugeCeilingM,
    gaugeFraction,
    pressurizationTickPercent,
    vacuumTickPercent,
  };
}

/** Formats cabin-pressurization and vacuum-entry threshold legend (e.g. `Press 3.66 km · Vac 39.14 km`). */
export function formatThresholdLegend(
  pressurizationAltM = RIM_ASCENDER_DEFAULT_PRESSURIZATION_ALT_M,
  vacuumEntryAltM = RIM_ASCENDER_DEFAULT_VACUUM_ENTRY_ALT_M,
): string {
  return `Press ${formatCompactAltitude(pressurizationAltM)} · Vac ${formatCompactAltitude(vacuumEntryAltM)}`;
}

/** Formats comfort g-load, Coriolis guideway load, and active speed telemetry line. */
export function formatLoadTelemetryLine(detail: NormalizedRimAscenderDetail): string {
  const parts: string[] = [
    `${detail.comfortG.toFixed(2)} g load`,
    `${detail.coriolisGuidewayG.toFixed(2)} g Cor`,
  ];
  if (detail.phase === 'vacuum-cruise' && detail.skyTrackSpeedMps > 0.5) {
    const dirTag = detail.direction ? ` ${detail.direction}` : '';
    parts.push(`${formatCompactSpeed(detail.skyTrackSpeedMps)}${dirTag}`);
  } else if (Math.abs(detail.climbSpeedMps) > 0.5) {
    const sign = detail.climbSpeedMps < 0 ? '-' : '+';
    parts.push(`${sign}${formatCompactSpeed(detail.climbSpeedMps)}`);
  }
  return parts.join(' · ');
}

/** Formats the vacuum energy-savings badge text (empty string when no savings metric is provided). */
export function formatVacuumSavingsBadge(detail: NormalizedRimAscenderDetail): string {
  if (detail.vacuumSavingsPercent !== undefined && detail.vacuumSavingsPercent > 0) {
    const pct =
      detail.vacuumSavingsPercent >= 99.5
        ? '99.5%'
        : detail.vacuumSavingsPercent >= 10
          ? `${Math.round(detail.vacuumSavingsPercent)}%`
          : `${detail.vacuumSavingsPercent.toFixed(1)}%`;
    return `-${pct} drag E`;
  }
  if (detail.energySavingsRatio !== undefined && detail.energySavingsRatio > 1.05) {
    return `${detail.energySavingsRatio.toFixed(detail.energySavingsRatio >= 10 ? 1 : 2)}× eff`;
  }
  return '';
}

/**
 * Computes compact SVG geometry for the Rim-Wall Climb -> Vacuum Sky-Track Arc -> Re-Entry profile.
 * Left ramp ascends the rim wall; top curved sky-track spans the vacuum band; right ramp descends
 * under magnetic regenerative braking. Threshold guide lines sit at exact scaled Y positions.
 */
export function buildRimProfileGeometry(
  detail: NormalizedRimAscenderDetail,
  width = RIM_ASCENDER_SVG_WIDTH,
  height = RIM_ASCENDER_SVG_HEIGHT,
): RimProfileGeometry {
  const w = clamp(finiteOr(width, RIM_ASCENDER_SVG_WIDTH), 60, 1000);
  const h = clamp(finiteOr(height, RIM_ASCENDER_SVG_HEIGHT), 28, 400);
  const padX = 10;
  const padTop = 7;
  const baselineY = cleanZero(h - 6);
  const usableH = Math.max(12, baselineY - padTop);

  const ceilingM = Math.max(
    1_000,
    detail.rimWallHeightM,
    detail.vacuumEntryAltitudeM * 1.15,
    detail.altitudeM,
  );
  const yForAlt = (altM: number): number => {
    const frac = clamp(altM / ceilingM, 0, 1);
    return cleanZero(baselineY - frac * usableH);
  };

  const pressurizationY = yForAlt(detail.cabinPressurizationAltitudeM);
  const vacuumY = yForAlt(detail.vacuumEntryAltitudeM);
  const cruiseAltM = Math.max(detail.vacuumEntryAltitudeM * 1.08, detail.rimWallHeightM * 0.92);
  const cruiseEdgeY = yForAlt(Math.min(ceilingM, cruiseAltM));
  const cruiseApexY = cleanZero(Math.max(padTop, cruiseEdgeY - 4));

  const xStart = cleanZero(padX);
  const xEnd = cleanZero(w - padX);
  const spanW = xEnd - xStart;
  const xClimbEnd = cleanZero(xStart + spanW * 0.28);
  const xCruiseEnd = cleanZero(xStart + spanW * 0.72);
  const xMid = cleanZero((xClimbEnd + xCruiseEnd) * 0.5);
  const cruiseCtrlY = cleanZero(2 * cruiseApexY - cruiseEdgeY);

  const climbPath = `M ${xStart.toFixed(1)} ${baselineY.toFixed(1)} L ${xClimbEnd.toFixed(1)} ${cruiseEdgeY.toFixed(1)}`;
  const cruisePath = `M ${xClimbEnd.toFixed(1)} ${cruiseEdgeY.toFixed(1)} Q ${xMid.toFixed(1)} ${cruiseCtrlY.toFixed(1)} ${xCruiseEnd.toFixed(1)} ${cruiseEdgeY.toFixed(1)}`;
  const reentryPath = `M ${xCruiseEnd.toFixed(1)} ${cruiseEdgeY.toFixed(1)} L ${xEnd.toFixed(1)} ${baselineY.toFixed(1)}`;

  // Position the live pod marker cleanly along the active segment (or explicit tripProgress).
  let markerX: number;
  let markerY: number;
  const altRatio = clamp(detail.altitudeM / Math.max(1, Math.min(ceilingM, cruiseAltM)), 0, 1);

  if (detail.phase === 'climb') {
    const t =
      detail.tripProgress !== undefined ? clamp(detail.tripProgress / 0.33, 0, 1) : altRatio;
    markerX = cleanZero(xStart + (xClimbEnd - xStart) * t);
    markerY = cleanZero(baselineY + (cruiseEdgeY - baselineY) * t);
  } else if (detail.phase === 'vacuum-cruise') {
    const t =
      detail.tripProgress !== undefined ? clamp((detail.tripProgress - 0.33) / 0.34, 0, 1) : 0.5;
    const inv = 1 - t;
    markerX = cleanZero(inv * inv * xClimbEnd + 2 * inv * t * xMid + t * t * xCruiseEnd);
    markerY = cleanZero(inv * inv * cruiseEdgeY + 2 * inv * t * cruiseCtrlY + t * t * cruiseEdgeY);
  } else {
    const t =
      detail.tripProgress !== undefined
        ? clamp((detail.tripProgress - 0.67) / 0.33, 0, 1)
        : clamp(1 - altRatio, 0, 1);
    markerX = cleanZero(xCruiseEnd + (xEnd - xCruiseEnd) * t);
    markerY = cleanZero(cruiseEdgeY + (baselineY - cruiseEdgeY) * t);
  }

  return {
    climbPath,
    cruisePath,
    reentryPath,
    baselineY,
    pressurizationY,
    vacuumY,
    markerX,
    markerY,
  };
}
