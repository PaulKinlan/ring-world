// Deterministic Starwell optical beam coordinate packing & constants
// (`?flags=starwell-beams`, order 356, Refs #736). Zero GPU API dependencies.
import { deltaPosS, PASS_ORDER, type RingPos } from '@arcward/core';
import { packStarwellBeamsWasm } from './wasm/runtime.ts';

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

/**
 * Pure TypeScript reference implementation of `packStarwellBeamsInto`.
 * Packs up to `MAX_STARWELL_BEAMS` optical shafts in float64-wrapped ring coordinates without
 * heap allocation, returning active beam instance count (`0` when empty or vacuum).
 */
export function packStarwellBeamsIntoTs(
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

  const safeTime = cleanFinite(timeS, 0);
  const safeSky = clamp(skyLight, 0, 1.5);
  const pulseHz = reducedMotion ? 0 : Math.min(0.22, STARWELL_BEAMS_WCAG_MAX_PULSE_HZ);

  let count = 0;
  const limit = Math.min(beams.length, MAX_STARWELL_BEAMS);
  for (let i = 0; i < limit; i++) {
    const b = beams[i];
    if (!b?.pos) continue;

    const ds = deltaPosS(viewPos, b.pos, circumferenceM);
    const du = cleanFinite(b.pos.u - cleanFinite(viewPos.u, 0), 0);
    const baseH = clamp(cleanFinite(b.pos.h, 0), -5000, 12000);
    const radiusM = clamp(cleanFinite(b.radiusM, 18), 4, 240);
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

/**
 * WASM-accelerated Starwell optical beam packer with automatic pure-TS fallback.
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
): number {
  const wasmCount = packStarwellBeamsWasm(
    uniformOut,
    storageOut,
    beams,
    viewPos,
    circumferenceM,
    timeS,
    reducedMotion,
    camRight,
    camUp,
    skyLight,
    airDensity,
  );
  if (wasmCount !== null) return wasmCount;
  return packStarwellBeamsIntoTs(
    uniformOut,
    storageOut,
    beams,
    viewPos,
    circumferenceM,
    timeS,
    reducedMotion,
    camRight,
    camUp,
    skyLight,
    airDensity,
  );
}
