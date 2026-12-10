// Deterministic Ringworld magnetospheric rim-aurora ribbon geometry & zero-alloc GPU
// data packing (`?flags=rim-aurora`, order 340, Refs #736). Zero GPU API dependencies.
import {
  absS,
  deltaPosS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import { sincSafe } from '../wgsl/cylinder.ts';

const ONEILL_WINDOW_SEAM_MARGIN = 0.015;

/**
 * Returns the number of alternating Land/Window band pairs on an O'Neill Option B cylinder
 * (normalizes explicit even/odd `bands >= 2` and omitted `bands` on `generator: 'oneill-banded-v1'`
 * to `3` pairs; returns `0` for Option A `bands: 1` and open rings).
 */
export function rimAuroraOneillBandPairCount(ring: Readonly<RingSpec> | null | undefined): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  if (ring.bands === undefined && ring.generator === 'oneill-banded-v1') return 3;
  return 0;
}

/**
 * Multi-tile wrap-safe `RingPos` helper (`absS(pos)` + `floorMod`) checking whether a position
 * falls on an O'Neill Option B recessed glass window bay or retaining-wall seam.
 */
export function isRimAuroraPosInOneillWindow(
  ring: Readonly<RingSpec> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'>,
): boolean {
  if (!ring || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const pairs = rimAuroraOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const rawS = absS({ ts0: pos.ts0, s: pos.s, u: 0, h: 0 });
  const worldS = Number.isFinite(rawS) ? rawS : pos.ts0 * TILE_BASE_M + pos.s;
  const sNorm = floorMod(worldS, C) / C;
  const phase = floorMod(sNorm * pairs, 1);
  return (
    phase >= 0.5 - ONEILL_WINDOW_SEAM_MARGIN ||
    phase < ONEILL_WINDOW_SEAM_MARGIN ||
    phase > 1 - ONEILL_WINDOW_SEAM_MARGIN
  );
}

export const RIM_AURORA_FLAG = 'rim-aurora';
export const RIM_AURORA_PASS_ORDER = PASS_ORDER.clouds + 30; // 340, < PASS_ORDER.resolve (800)
export const MAX_AURORA_CURTAINS = 16;
export const AURORA_SEGMENTS_PER_CURTAIN = 12;
export const AURORA_WCAG_MAX_SHIMMER_HZ = 0.3;
export const AURORA_BRIGHT_NOON_CUTOFF = 0.94;
export const AURORA_MIN_DENSITY = 0.02;
export const AURORA_MAX_HDR = 0.3;
export const RIM_AURORA_UNIFORM_FLOATS = 12; // 48 bytes (info, camMeta, tint)
export const RIM_AURORA_UNIFORM_BYTES = RIM_AURORA_UNIFORM_FLOATS * 4;
export const RIM_AURORA_FLOATS_PER_CURTAIN = 8; // 32 bytes (2 x vec4f)
export const RIM_AURORA_STORAGE_FLOATS = MAX_AURORA_CURTAINS * RIM_AURORA_FLOATS_PER_CURTAIN;
export const RIM_AURORA_STORAGE_BYTES = RIM_AURORA_STORAGE_FLOATS * 4;

export type AuroraPaletteId = 'emerald-teal' | 'violet-magenta' | 'solar-storm';

export interface AuroraCurtainRenderInput {
  readonly pos: RingPos;
  readonly spanS: number;
  readonly ribbonHeightM: number;
  readonly baseAltitudeM: number;
  readonly intensity: number;
  readonly palette: AuroraPaletteId;
  readonly phaseOffset?: number;
}

export interface AuroraActivityInput {
  readonly skyLight: number;
  readonly eclipseBoost: number;
  readonly activityLevel: number;
}

const PALETTE_ID_MAP: Readonly<Record<AuroraPaletteId, number>> = {
  'emerald-teal': 0,
  'violet-magenta': 1,
  'solar-storm': 2,
};

function cleanFinite(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return value === 0 ? 0 : value;
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

export function auroraPaletteToId(palette: unknown): number {
  if (typeof palette === 'string' && Object.hasOwn(PALETTE_ID_MAP, palette)) {
    return PALETTE_ID_MAP[palette as AuroraPaletteId];
  }
  return 0;
}

export type AuroraPackSkipReason =
  | 'ok'
  | 'empty'
  | 'cylinder-shielded'
  | 'wrecked'
  | 'vacuum'
  | 'bright-noon'
  | 'invalid';

export interface AuroraPackResult {
  readonly instances: number;
  readonly reason: AuroraPackSkipReason;
}

export interface AuroraPackScratch {
  readonly result: {
    instances: number;
    reason: AuroraPackSkipReason;
  };
}

export function createAuroraPackScratch(): AuroraPackScratch {
  return {
    result: {
      instances: 0,
      reason: 'empty',
    },
  };
}

function cylinderCamRelDist(
  ds: number,
  du: number,
  h: number,
  camH: number,
  radiusM: number,
): number {
  const R = Math.max(1000, radiusM);
  const theta = ds / R;
  const halfTheta = 0.5 * theta;
  const s1 = sincSafe(theta);
  const s2 = sincSafe(halfTheta);
  const sinTheta = theta * s1;
  const sinHalf = halfTheta * s2;
  const rx = ds * s1 - h * sinTheta;
  const rz = h - camH + ds * (s2 * sinHalf) - 2 * h * (sinHalf * sinHalf);
  return Math.hypot(rx, du, rz);
}

/**
 * Wraps and packs up to `MAX_AURORA_CURTAINS` high-altitude aurora ribbons using `deltaPosS`
 * and cancellation-free cylindrical distance culling without per-frame heap allocations.
 */
export function packAuroraCurtainsInto(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  curtains: readonly AuroraCurtainRenderInput[],
  ring: Readonly<RingSpec>,
  viewPos: Readonly<RingPos>,
  activity: Readonly<AuroraActivityInput>,
  timeS: number,
  reducedMotion: boolean,
  resultOut?: { instances: number; reason: AuroraPackSkipReason },
): AuroraPackResult {
  const setRes = (instances: number, reason: AuroraPackSkipReason): AuroraPackResult => {
    if (resultOut) {
      resultOut.instances = instances;
      resultOut.reason = reason;
      return resultOut;
    }
    return { instances, reason };
  };

  if (
    !uniformOut ||
    uniformOut.length < RIM_AURORA_UNIFORM_FLOATS ||
    !storageOut ||
    storageOut.length < RIM_AURORA_STORAGE_FLOATS
  ) {
    return setRes(0, 'invalid');
  }

  if (isCappedCylinder(ring)) {
    return setRes(0, 'cylinder-shielded');
  }
  if (ring?.condition === 'wrecked') {
    return setRes(0, 'wrecked');
  }

  const airDensity = Number.isFinite(ring?.atmosphere?.density)
    ? Math.max(0, ring.atmosphere.density)
    : 0;
  if (airDensity <= AURORA_MIN_DENSITY) {
    return setRes(0, 'vacuum');
  }

  const skyLight = clamp(activity?.skyLight ?? 0.35, 0, 1);
  const eclipseBoost = clamp(activity?.eclipseBoost ?? 0, 0, 1);
  if (skyLight > AURORA_BRIGHT_NOON_CUTOFF && eclipseBoost <= 0.15) {
    return setRes(0, 'bright-noon');
  }
  const activityLevel = clamp(activity?.activityLevel ?? 0.5, 0, 1.5);

  if (!Array.isArray(curtains) || curtains.length === 0) {
    return setRes(0, 'empty');
  }

  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 0;
  if (
    circM <= 0 ||
    radiusM <= 0 ||
    !viewPos ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return setRes(0, 'invalid');
  }

  const camH = cleanFinite(viewPos.h, 0);
  const maxViewDistM = Math.min(radiusM * 0.45, 220_000);

  let count = 0;
  for (let i = 0; i < curtains.length && count < MAX_AURORA_CURTAINS; i++) {
    const item = curtains[i];
    if (!item?.pos) continue;
    const p = item.pos;
    if (
      !Number.isFinite(p.ts0) ||
      !Number.isFinite(p.s) ||
      !Number.isFinite(p.u) ||
      !Number.isFinite(p.h)
    ) {
      continue;
    }

    const ds = deltaPosS(viewPos, p, circM);
    const du = p.u - viewPos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;

    const baseAltitudeM = clamp(item.baseAltitudeM, 200, 120_000);
    const ribbonHeightM = clamp(item.ribbonHeightM, 80, 80_000);
    const spanS = clamp(item.spanS, 120, 90_000);
    const intensity = clamp(item.intensity, 0, 1.5);
    if (intensity <= 0.02) continue;

    const dist = cylinderCamRelDist(ds, du, baseAltitudeM, camH, radiusM);
    if (!Number.isFinite(dist) || dist > maxViewDistM + spanS) continue;

    const paletteId = auroraPaletteToId(item.palette);
    const phaseOffset = clamp(item.phaseOffset ?? (i * 0.6180339887) % 1, 0, 1);

    const base = count * RIM_AURORA_FLOATS_PER_CURTAIN;
    storageOut[base] = cleanFinite(ds, 0);
    storageOut[base + 1] = cleanFinite(du, 0);
    storageOut[base + 2] = baseAltitudeM;
    storageOut[base + 3] = spanS;
    storageOut[base + 4] = ribbonHeightM;
    storageOut[base + 5] = intensity;
    storageOut[base + 6] = paletteId;
    storageOut[base + 7] = phaseOffset;
    count++;
  }

  if (count === 0) {
    return setRes(0, 'empty');
  }

  const safeTime = cleanFinite(timeS, 0);
  const starRgb = ring.star?.colorRGB;
  const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.2, 2) : 1;
  const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.2, 2) : 1;
  const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.2, 2) : 1;

  // Positive-wrapped time modulo 3600 (exact 0.30 Hz shimmer cycle = 10/3 s, 3600 = 1080 full cycles!).
  const wrappedTime = reducedMotion ? 0 : ((safeTime % 3600) + 3600) % 3600;

  // vec4[0]: info (count, timeS, reducedMotion, shimmerHz <= 0.30 Hz)
  uniformOut[0] = count;
  uniformOut[1] = wrappedTime;
  uniformOut[2] = reducedMotion ? 1 : 0;
  uniformOut[3] = reducedMotion ? 0 : AURORA_WCAG_MAX_SHIMMER_HZ;

  // vec4[1]: camMeta (segmentsPerCurtain, activityLevel, eclipseBoost, airDensity)
  uniformOut[4] = AURORA_SEGMENTS_PER_CURTAIN;
  uniformOut[5] = activityLevel;
  uniformOut[6] = eclipseBoost;
  uniformOut[7] = Math.min(airDensity, 2);

  // vec4[2]: tint (starR, starG, starB, twilightBoost)
  uniformOut[8] = starR;
  uniformOut[9] = starG;
  uniformOut[10] = starB;
  uniformOut[11] = clamp(1 - skyLight * 0.75 + eclipseBoost * 0.5, 0.15, 1.35);

  return setRes(count * AURORA_SEGMENTS_PER_CURTAIN, 'ok');
}
