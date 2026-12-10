// Deterministic Starwell optical beam coordinate packing & constants
// (`?flags=starwell-beams`, order 356, Refs #736). Zero GPU API dependencies.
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

export const STARWELL_BEAMS_FLAG = 'starwell-beams';
export const STARWELL_BEAMS_PASS_ORDER = PASS_ORDER.clouds + 46; // 356, < PASS_ORDER.resolve (800)
export const MAX_STARWELL_BEAMS = 12;
export const STARWELL_BEAMS_WCAG_MAX_PULSE_HZ = 0.25;
export const STARWELL_BEAMS_UNIFORM_FLOATS = 12; // 48 bytes (info, camRight, camUp)
export const STARWELL_BEAMS_UNIFORM_BYTES = STARWELL_BEAMS_UNIFORM_FLOATS * 4;
export const STARWELL_BEAMS_FLOATS_PER_ITEM = 8; // 32 bytes (2 x vec4f)
export const STARWELL_BEAMS_STORAGE_FLOATS = MAX_STARWELL_BEAMS * STARWELL_BEAMS_FLOATS_PER_ITEM;
export const STARWELL_BEAMS_STORAGE_BYTES = STARWELL_BEAMS_STORAGE_FLOATS * 4;

export type StarwellBeamKind = 'skylight' | 'biovent' | 'uplink';

export interface StarwellBeamRenderInput {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly heightM: number;
  readonly intensity: number;
  readonly kind: StarwellBeamKind;
  readonly phaseOffset?: number;
}

const KIND_ID_MAP: Readonly<Record<StarwellBeamKind, number>> = {
  skylight: 0,
  biovent: 1,
  uplink: 2,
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

function writeNormalizedVec(
  x: number,
  y: number,
  z: number,
  fx: number,
  fy: number,
  fz: number,
  out: Float32Array,
  offset: number,
  wValue: number,
): void {
  const len2 = x * x + y * y + z * z;
  const valid = Number.isFinite(len2) && len2 > 1e-8;
  const inv = valid ? 1 / Math.sqrt(len2) : 0;
  out[offset] = cleanFinite(valid ? x * inv : fx, fx);
  out[offset + 1] = cleanFinite(valid ? y * inv : fy, fy);
  out[offset + 2] = cleanFinite(valid ? z * inv : fz, fz);
  out[offset + 3] = cleanFinite(wValue, 0);
}

export function starwellKindToId(kind: unknown): number {
  if (typeof kind === 'string' && Object.hasOwn(KIND_ID_MAP, kind)) {
    return KIND_ID_MAP[kind as StarwellBeamKind];
  }
  return 0;
}

const WINDOW_STRIP_MARGIN = 0.015;
const STARWELL_TIME_WRAP_S = 3600;

/**
 * Overflow-safe wrapped along-ring arc coordinate `s in [0, circ)` for extreme `ts0`.
 */
export function wrapStarwellAbsS(pos: Readonly<Pick<RingPos, 'ts0' | 's'>>, circ: number): number {
  if (
    !(circ > 0) ||
    !Number.isFinite(circ) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return Number.NaN;
  }
  const tilesPerCirc = circ / TILE_BASE_M;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0 && Number.isInteger(tilesPerCirc)) {
    const wrappedTiles = floorMod(pos.ts0, tilesPerCirc);
    const wrapped = floorMod(wrappedTiles * TILE_BASE_M + pos.s, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
  }
  const direct = absS(pos as RingPos);
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
  }
  const reducedTiles = floorMod(pos.ts0, circ);
  const wrapped = floorMod(reducedTiles * TILE_BASE_M + pos.s, circ);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
}

/**
 * Overflow-safe shortest signed along-ring delta `to - from` in `[-circ / 2, circ / 2]`.
 */
export function safeStarwellDeltaS(
  from: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  to: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circ: number,
): number {
  if (!(circ > 0) || !Number.isFinite(circ)) return Number.NaN;
  const direct = deltaPosS(from as RingPos, to as RingPos, circ);
  if (Number.isFinite(direct)) return direct;
  const a = wrapStarwellAbsS(from, circ);
  const b = wrapStarwellAbsS(to, circ);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  let d = b - a;
  const half = circ * 0.5;
  if (d > half) d -= circ;
  else if (d < -half) d += circ;
  return d === 0 ? 0 : d;
}

/**
 * Normalized O'Neill Option B land+window band-pair count for starwell beam exclusion.
 * Defaults `generator: 'oneill-banded-v1'` (trimmed, case-insensitive) with omitted `bands` to 3
 * while preserving explicit finite `bands` (including `0`).
 */
export function starwellOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (!ring || typeof ring !== 'object' || !isCappedCylinder(ring)) return 0;
  const base = windowBandPairCount(ring);
  if (base > 0) return base;
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (gen === 'oneill-banded-v1' && ring.bands === undefined) {
    return 3;
  }
  return 0;
}

/**
 * True when `pos` (or its `+-radiusM` circumferential footprint) falls inside an O'Neill Option B
 * recessed glass window strip (normalizes even `6` and odd `3` band counts -> `3L+3W`,
 * and defaults omitted `bands` on `'oneill-banded-v1'` to `3`).
 */
export function isStarwellBeamInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Readonly<RingPos>,
  radiusM = 0,
): boolean {
  const pairs = starwellOneillBandPairCount(ring);
  if (!ring || pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || !(circ > 0)) return false;
  const wrappedS = wrapStarwellAbsS(pos, circ);
  if (!Number.isFinite(wrappedS)) return false;
  const safeR = Number.isFinite(radiusM) ? Math.max(0, radiusM) : 0;
  const margin = WINDOW_STRIP_MARGIN + safeR / circ;
  const sNorm = wrappedS / circ;
  if (floorMod(sNorm * pairs, 1) >= 0.5) return true;
  if (floorMod(floorMod(sNorm + margin, 1) * pairs, 1) >= 0.5) return true;
  if (floorMod(floorMod(sNorm - margin, 1) * pairs, 1) >= 0.5) return true;
  return false;
}

/**
 * Packs up to `MAX_STARWELL_BEAMS` optical shafts in float64-wrapped ring coordinates without
 * heap allocation, returning active beam instance count (`0` when empty or vacuum).
 */
export function packStarwellBeamsInto(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  beams: readonly StarwellBeamRenderInput[],
  viewPos: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'>,
  circumferenceM: number,
  timeS: number,
  reducedMotion: boolean,
  camRight: readonly [number, number, number],
  camUp: readonly [number, number, number],
  skyLight: number,
  airDensity: number,
  ring?: RingSpec | null,
): number {
  if (
    uniformOut.length < STARWELL_BEAMS_UNIFORM_FLOATS ||
    storageOut.length < STARWELL_BEAMS_STORAGE_FLOATS
  ) {
    return 0;
  }

  const safeAir = clamp(airDensity, 0, 2);
  if (
    !Array.isArray(beams) ||
    beams.length === 0 ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    safeAir <= 0.005
  ) {
    uniformOut[0] = 0;
    return 0;
  }

  const wrappedTime = floorMod(cleanFinite(timeS, 0), STARWELL_TIME_WRAP_S);
  const safeTime = reducedMotion ? 0 : wrappedTime === 0 ? 0 : wrappedTime;
  const safeSky = clamp(skyLight, 0, 1.5);
  const pulseHz = reducedMotion ? 0 : Math.min(0.22, STARWELL_BEAMS_WCAG_MAX_PULSE_HZ);
  const checkOneillWindow = Boolean(ring && starwellOneillBandPairCount(ring) > 0);

  let count = 0;
  const limit = Math.min(beams.length, MAX_STARWELL_BEAMS);
  for (let i = 0; i < limit; i++) {
    const b = beams[i];
    if (!b?.pos) continue;

    const radiusM = clamp(cleanFinite(b.radiusM, 18), 4, 240);
    if (checkOneillWindow && isStarwellBeamInOneillWindow(ring, b.pos, radiusM)) continue;

    const ds = safeStarwellDeltaS(viewPos, b.pos, circumferenceM);
    const du = cleanFinite(b.pos.u - cleanFinite(viewPos.u, 0), 0);
    const baseH = clamp(cleanFinite(b.pos.h, 0), -5000, 12000);
    const heightM = clamp(cleanFinite(b.heightM, 420), 20, 4500);
    const intensity = clamp(cleanFinite(b.intensity, 0.8), 0, 1.5);
    if (!Number.isFinite(ds) || intensity <= 0.02) continue;

    const dst = count * STARWELL_BEAMS_FLOATS_PER_ITEM;
    storageOut[dst] = cleanFinite(ds, 0);
    storageOut[dst + 1] = du;
    storageOut[dst + 2] = baseH;
    storageOut[dst + 3] = radiusM;
    storageOut[dst + 4] = heightM;
    storageOut[dst + 5] = intensity;
    storageOut[dst + 6] = starwellKindToId(b.kind);
    storageOut[dst + 7] = clamp(cleanFinite(b.phaseOffset ?? i * 0.17, 0), 0, 1);
    count++;
  }

  uniformOut[0] = count;
  uniformOut[1] = safeTime;
  uniformOut[2] = reducedMotion ? 1 : 0;
  uniformOut[3] = pulseHz;

  writeNormalizedVec(camRight[0], camRight[1], camRight[2], 1, 0, 0, uniformOut, 4, safeSky);
  writeNormalizedVec(camUp[0], camUp[1], camUp[2], 0, 0, 1, uniformOut, 8, safeAir);

  return count;
}
