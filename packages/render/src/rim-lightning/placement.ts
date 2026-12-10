// Deterministic arc rimwall sheet-lightning & storm-front discharge geometry & zero-alloc GPU
// data packing (`?flags=rim-lightning`, order 343, Refs #2331). Zero GPU API dependencies.
import { deltaPosS, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';
import { isCappedCylinder } from '../sky/oneill.ts';
import { sincSafe } from '../wgsl/cylinder.ts';

export const RIM_LIGHTNING_FLAG = 'rim-lightning';
export const RIM_LIGHTNING_PASS_ORDER = PASS_ORDER.clouds + 33; // 343, < PASS_ORDER.resolve (800)
export const MAX_LIGHTNING_CELLS = 16;
export const LIGHTNING_SEGMENTS_PER_CELL = 10;
/** Strict WCAG 2.3.1 safe flash-free atmospheric pulse ceiling (cycle >= 4.55 s). */
export const RIM_LIGHTNING_WCAG_MAX_HZ = 0.22;
export const RIM_LIGHTNING_CLEAR_DAY_CUTOFF = 0.94;
export const RIM_LIGHTNING_MIN_DENSITY = 0.02;
export const RIM_LIGHTNING_MIN_STORM = 0.02;
export const RIM_LIGHTNING_MAX_HDR = 0.28;

export const RIM_LIGHTNING_UNIFORM_FLOATS = 12; // 48 bytes (info, stormMeta, tint)
export const RIM_LIGHTNING_UNIFORM_BYTES = RIM_LIGHTNING_UNIFORM_FLOATS * 4;
export const RIM_LIGHTNING_FLOATS_PER_CELL = 8; // 32 bytes (2 x vec4f)
export const RIM_LIGHTNING_STORAGE_FLOATS = MAX_LIGHTNING_CELLS * RIM_LIGHTNING_FLOATS_PER_CELL;
export const RIM_LIGHTNING_STORAGE_BYTES = RIM_LIGHTNING_STORAGE_FLOATS * 4;

export type RimLightningPaletteId = 'ice-violet' | 'cobalt-cyan' | 'amber-anvil';

export interface RimLightningCellInput {
  readonly pos: RingPos;
  readonly spanS: number;
  readonly sheetHeightM: number;
  readonly baseAltitudeM: number;
  readonly intensity: number;
  readonly palette: RimLightningPaletteId;
  readonly phaseOffset?: number;
}

export interface RimLightningActivityInput {
  readonly skyLight: number;
  readonly stormIntensity: number;
  readonly eclipseBoost: number;
  readonly pulseHz?: number;
}

const PALETTE_ID_MAP: Readonly<Record<RimLightningPaletteId, number>> = {
  'ice-violet': 0,
  'cobalt-cyan': 1,
  'amber-anvil': 2,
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

export function lightningPaletteToId(palette: unknown): number {
  if (typeof palette === 'string' && Object.hasOwn(PALETTE_ID_MAP, palette)) {
    return PALETTE_ID_MAP[palette as RimLightningPaletteId];
  }
  return 0;
}

export type RimLightningPackSkipReason =
  | 'ok'
  | 'empty'
  | 'cylinder-shielded'
  | 'wrecked'
  | 'vacuum'
  | 'calm'
  | 'clear-day'
  | 'invalid';

export interface RimLightningPackResult {
  readonly instances: number;
  readonly reason: RimLightningPackSkipReason;
}

export interface RimLightningPackScratch {
  readonly result: {
    instances: number;
    reason: RimLightningPackSkipReason;
  };
}

export function createRimLightningScratch(): RimLightningPackScratch {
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
 * Wraps and packs up to `MAX_LIGHTNING_CELLS` atmospheric sheet-glow arcs using `deltaPosS`
 * and cancellation-free cylindrical distance culling without per-frame heap allocations.
 */
export function packLightningCellsInto(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  cells: readonly RimLightningCellInput[],
  ring: Readonly<RingSpec>,
  viewPos: Readonly<RingPos>,
  activity: Readonly<RimLightningActivityInput>,
  timeS: number,
  reducedMotion: boolean,
  resultOut?: { instances: number; reason: RimLightningPackSkipReason },
): RimLightningPackResult {
  const setRes = (
    instances: number,
    reason: RimLightningPackSkipReason,
  ): RimLightningPackResult => {
    if (resultOut) {
      resultOut.instances = instances;
      resultOut.reason = reason;
      return resultOut;
    }
    return { instances, reason };
  };

  if (
    !uniformOut ||
    uniformOut.length < RIM_LIGHTNING_UNIFORM_FLOATS ||
    !storageOut ||
    storageOut.length < RIM_LIGHTNING_STORAGE_FLOATS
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
  if (airDensity <= RIM_LIGHTNING_MIN_DENSITY) {
    return setRes(0, 'vacuum');
  }

  const skyLight = clamp(activity?.skyLight ?? 0.35, 0, 1);
  const stormIntensity = clamp(activity?.stormIntensity ?? 0.6, 0, 1.4);
  const eclipseBoost = clamp(activity?.eclipseBoost ?? 0, 0, 1);
  if (stormIntensity <= RIM_LIGHTNING_MIN_STORM) {
    return setRes(0, 'calm');
  }
  if (skyLight > RIM_LIGHTNING_CLEAR_DAY_CUTOFF && stormIntensity < 0.25 && eclipseBoost <= 0.15) {
    return setRes(0, 'clear-day');
  }

  if (!Array.isArray(cells) || cells.length === 0) {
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
  for (let i = 0; i < cells.length && count < MAX_LIGHTNING_CELLS; i++) {
    const item = cells[i];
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

    const baseAltitudeM = clamp(item.baseAltitudeM, 120, 90_000);
    const sheetHeightM = clamp(item.sheetHeightM, 80, 60_000);
    const spanS = clamp(item.spanS, 120, 90_000);
    const intensity = clamp(item.intensity, 0, 1.4);
    if (intensity <= 0.02) continue;

    const dist = cylinderCamRelDist(ds, du, baseAltitudeM, camH, radiusM);
    if (!Number.isFinite(dist) || dist > maxViewDistM + spanS) continue;

    const paletteId = lightningPaletteToId(item.palette);
    const phaseOffset = clamp(item.phaseOffset ?? (i * 0.6180339887) % 1, 0, 1);

    const base = count * RIM_LIGHTNING_FLOATS_PER_CELL;
    storageOut[base] = cleanFinite(ds, 0);
    storageOut[base + 1] = cleanFinite(du, 0);
    storageOut[base + 2] = baseAltitudeM;
    storageOut[base + 3] = spanS;
    storageOut[base + 4] = sheetHeightM;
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

  // Enforce WCAG 2.3.1 calm atmospheric pulse <= 0.22 Hz (0 Hz steady glow under reducedMotion).
  const rawHz = clamp(activity?.pulseHz ?? RIM_LIGHTNING_WCAG_MAX_HZ, 0, RIM_LIGHTNING_WCAG_MAX_HZ);
  const pulseHz = reducedMotion ? 0 : rawHz;
  // Positive-wrapped time modulo 3600 s so phase modulation stays continuous and precision-safe.
  const wrappedTime = reducedMotion ? 0 : ((safeTime % 3600) + 3600) % 3600;

  // vec4[0]: info (count, timeS, reducedMotion, pulseHz <= 0.22 Hz)
  uniformOut[0] = count;
  uniformOut[1] = wrappedTime;
  uniformOut[2] = reducedMotion ? 1 : 0;
  uniformOut[3] = pulseHz;

  // vec4[1]: stormMeta (segmentsPerCell, stormIntensity, eclipseBoost, airDensity)
  uniformOut[4] = LIGHTNING_SEGMENTS_PER_CELL;
  uniformOut[5] = stormIntensity;
  uniformOut[6] = eclipseBoost;
  uniformOut[7] = Math.min(airDensity, 2);

  // vec4[2]: tint (starR, starG, starB, twilightBoost)
  uniformOut[8] = starR;
  uniformOut[9] = starG;
  uniformOut[10] = starB;
  uniformOut[11] = clamp(
    1 - skyLight * 0.65 + eclipseBoost * 0.45 + stormIntensity * 0.25,
    0.2,
    1.45,
  );

  return setRes(count * LIGHTNING_SEGMENTS_PER_CELL, 'ok');
}
