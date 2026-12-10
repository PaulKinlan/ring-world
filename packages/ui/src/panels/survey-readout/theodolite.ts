// Pure Pocket Theodolite helpers for `survey-readout` (#211): ring-relative bearing and
// elevation formatting, physical scale hints grounded in `docs/design/13-fast-travel.md`,
// canonical point-link URL construction via `@arcward/address`, and 3-pin delta math.
import { decodeSector, formatAddress } from '@arcward/address';
import {
  deltaPosS,
  floorMod,
  type RingPos,
  type SurveyResult,
  TILE_BASE_M,
  type WorldAddress,
} from '@arcward/core';
import { formatDuration, formatLength } from '../../format.ts';
import { ringCircumferenceM } from '../waypoints/project.ts';

/** Number of recent non-sky survey hits retained in memory for span / Δh comparisons. */
export const MAX_SURVEY_PINS = 3;

/** Hard upper bound for `pushSurveyPin(..., max)` to prevent unbounded allocation. */
export const MAX_SURVEY_PINS_LIMIT = 64;

const FAST_TS0_LIMIT = 1e12;

function parseHttpOrigin(origin: unknown): string | null {
  if (typeof origin !== 'string') return null;
  const trimmed = origin.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.origin === 'null') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function isFiniteRingPos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as Record<string, unknown>;
  return (
    Object.hasOwn(p, 'ts0') &&
    Object.hasOwn(p, 's') &&
    Object.hasOwn(p, 'u') &&
    Object.hasOwn(p, 'h') &&
    typeof p.ts0 === 'number' &&
    typeof p.s === 'number' &&
    typeof p.u === 'number' &&
    typeof p.h === 'number' &&
    Number.isFinite(p.ts0) &&
    Number.isFinite(p.s) &&
    Number.isFinite(p.u) &&
    Number.isFinite(p.h)
  );
}

/**
 * Overflow-safe wrapped `s` delta between two `RingPos` values. Uses exact `deltaPosS` on
 * canonical quantised rings within safe float64 tile-index range, falling back cleanly when
 * `C` is non-quantised or `|ts0|` would overflow `ts0 * TILE_BASE_M`.
 */
function safeDeltaPosS(from: RingPos, to: RingPos, C: number): number {
  if (!isFiniteRingPos(from) || !isFiniteRingPos(to) || !Number.isFinite(C) || !(C > 0)) {
    return Number.NaN;
  }
  if (Math.abs(from.ts0) < FAST_TS0_LIMIT && Math.abs(to.ts0) < FAST_TS0_LIMIT) {
    try {
      const fast = deltaPosS(from, to, C);
      if (Number.isFinite(fast)) return fast;
    } catch {
      // Non-quantised circumference: fall back to modular tile wrap below.
    }
  }
  const tiles = C / TILE_BASE_M;
  if (!(tiles > 0) || !Number.isFinite(tiles)) return Number.NaN;
  const aTile = floorMod(from.ts0, tiles);
  const bTile = floorMod(to.ts0, tiles);
  const dTile = floorMod(bTile - aTile + tiles * 0.5, tiles) - tiles * 0.5;
  const raw = dTile * TILE_BASE_M + (to.s - from.s);
  if (!Number.isFinite(raw)) return Number.NaN;
  return floorMod(raw + C * 0.5, C) - C * 0.5;
}

// Physical & design reference constants (IAU/SI + docs/design/13-fast-travel.md).
const WALK_SPEED_MPS = 5_000 / 3_600; // 5 km/h
const AIRCRAFT_SPEED_MPS = 1_000_000 / 3_600; // 1,000 km/h
const FAST_TRANSIT_SPEED_MPS = 10_000; // 10 km/s under-floor tube
const EARTH_DIAMETER_M = 12_742_000; // 12,742 km
const SPEED_OF_LIGHT_MPS = 299_792_458; // 1c exact (SI)

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const ZERO_EPS_M = 1e-3;
const SAME_VANTAGE_EPS_M = 1;

const RING_COMPASS_SECTORS = [
  'Spinward',
  'Spinward · +Rim',
  'Rimward (+u)',
  'Anti-spin · +Rim',
  'Anti-spinward',
  'Anti-spin · -Rim',
  'Rimward (-u)',
  'Spinward · -Rim',
] as const;

/** Local sector-frame estimate used when `readViewSnapshot` is not supplied by the host. */
export interface LocalSectorPinPos {
  readonly sector: string;
  /** Hit offset from sector centre along `+s`, metres. */
  readonly xM: number;
  /** Hit offset from sector centre across `+u`, metres. */
  readonly yM: number;
  /** Hit elevation relative to the viewer eye at survey time, metres. */
  readonly relHM: number;
  /** Viewer offset from sector centre at survey time, metres (for same-vantage Δh checks). */
  readonly viewerXM: number;
  readonly viewerYM: number;
}

export interface SurveyPin {
  /** Exact `SurveyResult` object reference captured when pinned (for late atlas pos refinement). */
  readonly survey: SurveyResult;
  /** Display label shown in the compact recent-pins list (feature name or sector/kind). */
  label: string;
  /** Formatted distance string at survey time, or null when omitted. */
  readonly distance: string | null;
  /** Ring-surface position in float64 tile-local coordinates when available. */
  pos: RingPos | null;
  /** Fallback sector-local position for hosts without `readViewSnapshot`. */
  readonly localPos?: LocalSectorPinPos | null;
}

export interface PinDelta {
  /** Shortest horizontal surface span along the wrapped ring `(ds, du)`, in metres. */
  readonly spanM: number;
  /** Signed height difference `to.h - from.h` toward the ring axis, or null when viewer height is unknown. */
  readonly deltaHM: number | null;
  /** Compact UI readout, e.g. `"Span: 4.2 km · Δh: +1.34 km"` or `"Span: 4.2 km"`. */
  readonly text: string;
}

/**
 * Tangent-frame range matching `estimateSurveyHitPos` where local `(ds, du, dh)` ray projection
 * is accurate without cylinder-wrap drift.
 */
function tangentRangeM(radiusM: number, circumferenceM?: number): number {
  const C = ringCircumferenceM(radiusM, circumferenceM);
  const rEff = C / (Math.PI * 2);
  return Math.max(2_000, Math.min(50_000, rEff * 0.01));
}

/**
 * Converts a `WorldAddress['look']` pair (`[yawDeg, pitchDeg]`) to radians when
 * `api.readViewSnapshot` is not wired on the host.
 */
export function lookToRadians(look: WorldAddress['look']): { yaw: number; pitch: number } | null {
  if (!Array.isArray(look) || look.length < 2) return null;
  const [yawDeg, pitchDeg] = look;
  if (
    typeof yawDeg !== 'number' ||
    typeof pitchDeg !== 'number' ||
    !Number.isFinite(yawDeg) ||
    !Number.isFinite(pitchDeg)
  ) {
    return null;
  }
  return { yaw: yawDeg * DEG_TO_RAD, pitch: pitchDeg * DEG_TO_RAD };
}

/**
 * Projects a short-range survey ray inside the viewer's current addressed sector when
 * `readViewSnapshot` is unavailable (default HUD without explore-mode hooks).
 */
export function estimateLocalSectorPinPos(
  address: WorldAddress,
  yawRad: number | null,
  pitchRad: number | null,
  distanceM: number | undefined,
  radiusM: number,
  circumferenceM?: number,
): LocalSectorPinPos | null {
  if (
    !address.sector ||
    address.x === undefined ||
    address.y === undefined ||
    !Number.isFinite(address.x) ||
    !Number.isFinite(address.y) ||
    yawRad === null ||
    pitchRad === null ||
    !Number.isFinite(yawRad) ||
    !Number.isFinite(pitchRad) ||
    distanceM === undefined ||
    !Number.isFinite(distanceM) ||
    distanceM < 0 ||
    distanceM >= tangentRangeM(radiusM, circumferenceM)
  ) {
    return null;
  }
  const cp = Math.cos(pitchRad);
  const dsM = distanceM * cp * Math.cos(yawRad);
  const duM = distanceM * cp * Math.sin(yawRad);
  const relHM = distanceM * Math.sin(pitchRad);
  const viewerXM = address.x * 1000;
  const viewerYM = address.y * 1000;
  return {
    sector: address.sector.trim().toLowerCase(),
    xM: viewerXM + dsM,
    yM: viewerYM + duM,
    relHM,
    viewerXM,
    viewerYM,
  };
}

/**
 * Formats camera yaw (radians; 0 = `+s` spinward, `+pi/2` = `+u` across per `@arcward/core`)
 * as a 3-digit ring bearing paired with its 8-point spinward/rimward sector name.
 */
export function formatRingBearing(yawRad: number): string | null {
  if (!Number.isFinite(yawRad)) return null;
  const deg = Math.round(floorMod(yawRad * RAD_TO_DEG, 360)) % 360;
  const sector = RING_COMPASS_SECTORS[Math.floor(((deg + 22.5) % 360) / 45)] ?? 'Spinward';
  return `${String(deg).padStart(3, '0')}° ${sector}`;
}

/**
 * Formats camera pitch (radians; positive looks up toward the ring axis `+h`) as a signed
 * elevation angle in degrees. Arch hits label upward elevation as `up-arch`.
 */
export function formatElevationPitch(
  pitchRad: number,
  kind: SurveyResult['kind'] = 'ground',
): string | null {
  if (!Number.isFinite(pitchRad)) return null;
  const raw = Math.round(Math.max(-90, Math.min(90, pitchRad * RAD_TO_DEG)));
  const deg = raw === 0 ? 0 : raw;
  if (deg === 0) return '0° level';
  if (deg > 0) return kind === 'arch' ? `+${deg}° up-arch` : `+${deg}° up`;
  return `${deg}° down`;
}

/** Formats bearing and elevation pitch onto one compact line for the readout definition list. */
export function formatSurveyOrientation(
  yawRad: number,
  pitchRad: number,
  kind: SurveyResult['kind'] = 'ground',
): string | null {
  const bearing = formatRingBearing(yawRad);
  const pitch = formatElevationPitch(pitchRad, kind);
  if (!bearing && !pitch) return null;
  if (!bearing) return pitch;
  if (!pitch) return bearing;
  return `${bearing} · ${pitch}`;
}

function formatEarthMultiples(ratio: number): string {
  if (ratio < 10) return ratio.toFixed(1).replace(/\.0$/, '');
  return Math.round(ratio).toLocaleString('en-US');
}

/**
 * Returns a human-intuitive scale comparison sub-line beneath distances `>= 1 km` using
 * SI/IAU constants and travel tiers from `docs/design/13-fast-travel.md`. Returns `null`
 * for sub-kilometre hits or invalid distances.
 */
export function formatScaleHint(distanceM: number | undefined): string | null {
  if (distanceM === undefined || !Number.isFinite(distanceM) || distanceM < 1_000) return null;
  if (distanceM < 50_000) {
    return `~${formatDuration(distanceM / WALK_SPEED_MPS)} on foot`;
  }
  if (distanceM < 2_000_000) {
    return `~${formatDuration(distanceM / AIRCRAFT_SPEED_MPS)} by air`;
  }
  if (distanceM < EARTH_DIAMETER_M * 0.5) {
    return `~${formatDuration(distanceM / FAST_TRANSIT_SPEED_MPS)} by tube`;
  }
  if (distanceM < SPEED_OF_LIGHT_MPS) {
    const earths = formatEarthMultiples(distanceM / EARTH_DIAMETER_M);
    const tube = formatDuration(distanceM / FAST_TRANSIT_SPEED_MPS);
    return `~${earths}× Earth diameter · ~${tube} by tube`;
  }
  return `~${formatDuration(distanceM / SPEED_OF_LIGHT_MPS)} at 1c`;
}

/**
 * Builds a canonical shareable URL for a surveyed ground or arch hit using `@arcward/address`.
 * Includes exact `<x>,<y>` sector offsets (in km) whenever the hit lies in the viewer's current
 * addressed sector and either `(viewPos, hitPos)` or a tangent-range `localPos` is available;
 * cross-sector hits emit `/r/<ring>/<sector>` without inventing an unverified sector size.
 */
export function buildSurveyPointUrl(
  origin: string,
  address: WorldAddress,
  survey: SurveyResult,
  viewPos: RingPos | null,
  hitPos: RingPos | null,
  radiusM: number,
  circumferenceM?: number,
  localPos?: LocalSectorPinPos | null,
): string | null {
  if (
    !address ||
    typeof address !== 'object' ||
    !survey ||
    typeof survey !== 'object' ||
    survey.kind === 'sky' ||
    typeof survey.sector !== 'string' ||
    !survey.sector
  ) {
    return null;
  }
  const safeOrigin = parseHttpOrigin(origin);
  if (!safeOrigin) return null;
  const sector = survey.sector.trim().toLowerCase();
  if (decodeSector(sector) === null) return null;

  const next: WorldAddress = {
    ring: address.ring,
    sector,
    overrides: address.overrides,
    flags: address.flags,
  };
  if (address.shared === true) next.shared = true;
  if (address.t !== undefined) next.t = address.t;
  if (address.gen !== undefined) next.gen = address.gen;

  if (
    typeof address.sector === 'string' &&
    address.sector.trim().toLowerCase() === sector &&
    address.x !== undefined &&
    address.y !== undefined &&
    Number.isFinite(address.x) &&
    Number.isFinite(address.y) &&
    isFiniteRingPos(viewPos) &&
    isFiniteRingPos(hitPos)
  ) {
    const C = ringCircumferenceM(radiusM, circumferenceM);
    if (C > 0) {
      const dsM = safeDeltaPosS(viewPos, hitPos, C);
      const duM = hitPos.u - viewPos.u;
      if (Number.isFinite(dsM) && Number.isFinite(duM)) {
        next.x = address.x + dsM / 1000;
        next.y = address.y + duM / 1000;
      }
    }
  } else if (
    localPos &&
    typeof localPos === 'object' &&
    localPos.sector === sector &&
    Number.isFinite(localPos.xM) &&
    Number.isFinite(localPos.yM)
  ) {
    next.x = localPos.xM / 1000;
    next.y = localPos.yM / 1000;
  }

  try {
    return new URL(formatAddress(next), safeOrigin).href;
  } catch {
    return null;
  }
}

/** Prepends `pin` to the newest-first survey pin list, capping length at `max`. */
export function pushSurveyPin(
  history: readonly SurveyPin[],
  pin: SurveyPin,
  max = MAX_SURVEY_PINS,
): SurveyPin[] {
  if (!Number.isFinite(max) || max <= 0) return [];
  const cap = Math.min(MAX_SURVEY_PINS_LIMIT, Math.floor(max));
  if (cap <= 0) return [];
  const prev = Array.isArray(history) ? history : [];
  return [pin, ...prev.slice(0, cap - 1)];
}

function formatPinDelta(rawSpanM: number, rawDeltaHM: number | null): PinDelta {
  const spanM = rawSpanM < ZERO_EPS_M ? 0 : rawSpanM;
  if (rawDeltaHM === null) {
    return { spanM, deltaHM: null, text: `Span: ${formatLength(spanM)}` };
  }
  const deltaHM = Math.abs(rawDeltaHM) < ZERO_EPS_M ? 0 : rawDeltaHM;
  const hText =
    deltaHM === 0
      ? '0 m'
      : deltaHM > 0
        ? `+${formatLength(deltaHM)}`
        : `-${formatLength(-deltaHM)}`;
  return {
    spanM,
    deltaHM,
    text: `Span: ${formatLength(spanM)} · Δh: ${hText}`,
  };
}

/**
 * Computes the wrapped horizontal surface span and signed height difference from `from`
 * (reference pin) to `to` (active survey hit) using tile-index-first `deltaPosS`.
 */
export function computePinDelta(
  from: RingPos,
  to: RingPos,
  radiusM: number,
  circumferenceM?: number,
): PinDelta | null {
  if (!isFiniteRingPos(from) || !isFiniteRingPos(to)) return null;
  const C = ringCircumferenceM(radiusM, circumferenceM);
  if (!(C > 0)) return null;
  const dsM = safeDeltaPosS(from, to, C);
  const duM = to.u - from.u;
  const rawDeltaHM = to.h - from.h;
  if (!Number.isFinite(dsM) || !Number.isFinite(duM) || !Number.isFinite(rawDeltaHM)) return null;
  return formatPinDelta(Math.hypot(dsM, duM), rawDeltaHM);
}

/**
 * Fallback delta between two pins surveyed in the same sector when `readViewSnapshot` is not
 * provided. Reports horizontal span always, and includes `Δh` only when both surveys were
 * taken from the same viewer vantage point so unknown viewer elevation never skews `Δh`.
 */
export function computeLocalSectorPinDelta(
  from: LocalSectorPinPos,
  to: LocalSectorPinPos,
): PinDelta | null {
  if (!from || !to || typeof from !== 'object' || typeof to !== 'object') return null;
  if (from.sector !== to.sector) return null;
  const spanM = Math.hypot(to.xM - from.xM, to.yM - from.yM);
  if (!Number.isFinite(spanM)) return null;
  const movedM = Math.hypot(to.viewerXM - from.viewerXM, to.viewerYM - from.viewerYM);
  const rawDeltaHM = movedM <= SAME_VANTAGE_EPS_M ? to.relHM - from.relHM : null;
  if (rawDeltaHM !== null && !Number.isFinite(rawDeltaHM)) return null;
  return formatPinDelta(spanM, rawDeltaHM);
}
