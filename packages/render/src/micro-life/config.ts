// Pure deterministic CPU configuration & math for local GPU-instanced micro-life (#192 PR 2).
// Zero per-frame heap allocations; zero ring-class name branching (decision 2026-12-08-open-ring-classes).
import {
  absS,
  floorMod,
  type Quality,
  type RingPos,
  type RingSpec,
  type Seed,
} from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Horizontal torus-wrap volume width/depth around the camera (metres). */
export const MICRO_LIFE_BOX_XY_M = 28;

/** Vertical torus-wrap volume height around the camera (metres). */
export const MICRO_LIFE_BOX_Z_M = 10;

/** Hard WCAG 2.2 SC 2.3.1 upper bound on firefly pulse frequency (Hz; well below 3 Hz limit). */
export const MICRO_LIFE_MAX_PULSE_HZ = 0.55;

/** Hue-preserving peak additive HDR cap applied in `mlClampHdr`. */
export const MICRO_LIFE_HDR_CAP = 2.4;

/** Maximum GPU instanced billboards on `high` quality (1 draw call). */
export const MICRO_LIFE_HIGH_COUNT = 384;

/** Reduced GPU instanced billboards on `low` quality (1 draw call). */
export const MICRO_LIFE_LOW_COUNT = 192;

/** Minimum atmospheric density required for airborne pollen, fireflies, and drifting debris. */
export const MICRO_LIFE_MIN_ATMOS_DENSITY = 0.03;

/** Altitude (m) where biological pollen/fireflies/leaves begin fading out above lowlands. */
export const MICRO_LIFE_ALT_FADE_START_M = 180;

/** Altitude (m) above which micro-life fades completely to zero (enables 0-draw fast path). */
export const MICRO_LIFE_ALT_FADE_END_M = 420;

/** Fixed uniform float count (8 vec4s = 32 floats = 128 bytes). */
export const MICRO_LIFE_UNIFORM_FLOATS = 32;
export const MICRO_LIFE_UNIFORM_BYTES = MICRO_LIFE_UNIFORM_FLOATS * 4;

export interface MicroLifeBlend {
  /** Sunlit daylight pollen & dust motes visibility in `[0, 1]`. */
  pollenGain: number;
  /** Bioluminescent twilight & night fireflies visibility in `[0, 1]`. */
  fireflyGain: number;
  /** Wind-carried leaves / seed fluff / cold diamond-dust wisps visibility in `[0, 1]`. */
  debrisGain: number;
  /** Cold crystalline tint mix in `[0, 1]` (derived from star luminosity & atmosphere, never ringClass). */
  coolTint: number;
}

export interface CameraWrap {
  sFrac: number;
  uFrac: number;
  hFrac: number;
}

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.max(0, Math.min(1, x));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x)) return 0;
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Folds a 64-bit ring Seed into a deterministic non-zero float32-safe uint32 seed. */
export function seedToU32(seed: Seed | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffff_ffffn);
    const hi = Number((seed >> 32n) & 0xffff_ffffn);
    return (lo ^ Math.imul(hi, 0x9e37_79b1)) >>> 0;
  }
  return seed >>> 0 || 1;
}

/** Returns the instanced billboard count for the active quality tier. */
export function particleCountForQuality(quality: Quality): number {
  return quality === 'low' ? MICRO_LIFE_LOW_COUNT : MICRO_LIFE_HIGH_COUNT;
}

function wrapUnit(value: number, period: number): number {
  if (!Number.isFinite(value)) return 0;
  let frac = (value / period) % 1;
  if (frac < 0) frac += 1;
  return frac >= 1 || frac === 0 ? 0 : frac;
}

function safeNonNegChannel(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : fallback;
}

/**
 * Computes float64-wrapped camera offsets in `[0, 1)` for the seamless torus volume around the
 * viewer so GPU positions remain sub-millimetre stable even at 10^9 m along a Great Ring.
 */
export function computeCameraWrapInto(
  absS: number,
  u: number,
  h: number,
  out: CameraWrap,
): CameraWrap {
  out.sFrac = wrapUnit(absS, MICRO_LIFE_BOX_XY_M);
  out.uFrac = wrapUnit(u, MICRO_LIFE_BOX_XY_M);
  out.hFrac = wrapUnit(h, MICRO_LIFE_BOX_Z_M);
  return out;
}

/**
 * Evaluates smooth atmospheric micro-life population weights from physical ring, lighting, and
 * altitude cues. Returns zero across all populations on vacuum rings (`atmosphere.density < 0.03`),
 * underwater (`altitudeM < -0.2`), or above the lower biological boundary layer (`>= 420 m`).
 */
export function computeMicroLifeBlendInto(
  ring: RingSpec,
  skyLight: number,
  sunVisible: number,
  gustStrength: number,
  out: MicroLifeBlend,
  altitudeM = 0,
): MicroLifeBlend {
  const atmos = ring?.atmosphere?.density;
  if (
    typeof atmos !== 'number' ||
    !Number.isFinite(atmos) ||
    atmos < MICRO_LIFE_MIN_ATMOS_DENSITY
  ) {
    out.pollenGain = 0;
    out.fireflyGain = 0;
    out.debrisGain = 0;
    out.coolTint = 0;
    return out;
  }

  const alt = Number.isFinite(altitudeM) ? altitudeM : 0;
  const altScale =
    smoothstep(-0.5, -0.05, alt) *
    (1 - smoothstep(MICRO_LIFE_ALT_FADE_START_M, MICRO_LIFE_ALT_FADE_END_M, alt));
  if (altScale <= 0) {
    out.pollenGain = 0;
    out.fireflyGain = 0;
    out.debrisGain = 0;
    out.coolTint = 0;
    return out;
  }

  const airScale = smoothstep(MICRO_LIFE_MIN_ATMOS_DENSITY, 0.35, atmos) * altScale;
  const light = clamp01(skyLight);
  const sun = clamp01(sunVisible);
  const gust = clamp01(gustStrength);

  // Sunlit pollen & dust motes shine when sunlight filters through the air.
  const pollen = smoothstep(0.18, 0.72, light) * (0.45 + 0.55 * sun) * airScale;

  // Bioluminescent fireflies wake gently at twilight and glow softly through eclipse & night.
  const night = 1 - smoothstep(0.06, 0.45, light);
  const twilightBoost = 4 * light * (1 - light) * (1 - smoothstep(0.35, 0.7, light));
  const firefly = clamp01(night * 0.92 + twilightBoost * 0.55) * airScale;

  // Wind-carried debris (leaves, seed fluff, or cold diamond-dust sparkles) responds to gusts
  // while staying gently visible in calm sunlit and twilight air.
  const debris = clamp01((0.48 + 0.52 * gust) * (0.3 + 0.7 * light)) * airScale;

  // Cool crystalline diamond-dust bias on dimmer / cooler stars (physical luminosity only).
  const lum = ring?.star?.luminositySun;
  const coolTint =
    typeof lum === 'number' && Number.isFinite(lum) ? 1 - smoothstep(0.35, 0.95, lum) : 0;

  out.pollenGain = pollen;
  out.fireflyGain = firefly;
  out.debrisGain = debris;
  out.coolTint = coolTint;
  return out;
}

/**
 * Returns the number of alternating `(land + window)` strip pairs for an O'Neill Option B cylinder
 * (`0` on open rings and Option A continuous-land cylinders). Normalizes even `bands: 6`, odd
 * `bands: 3`, and omitted `bands` on `oneill-banded-v1` -> `3` pairs (`3L+3W`).
 */
export function microLifeOneillBandPairCount(
  ring:
    | Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  if ('generator' in ring && ring.generator === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

/**
 * Returns `true` when `pos` lies over an O'Neill Option B (`ends === 'caps'`, `3L+3W`) structural
 * Glass Window Strip where biological meadow pollen, fireflies, and leaves do not swarm.
 * Always `false` on open Ringworlds and Option A continuous-land cylinders.
 */
export function isMicroLifeOnOneillWindow(
  ring:
    | Partial<Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'>>
    | {
        readonly ends?: unknown;
        readonly bands?: unknown;
        readonly circumferenceM?: number;
        readonly generator?: unknown;
      }
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  if (!ring || !pos) return false;
  const pairs = microLifeOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const sNorm = floorMod(absS(pos) / circ, 1);
  const stripRing =
    windowBandPairCount(ring) > 0 ? ring : ({ ends: 'caps', bands: pairs * 2 } as const);
  return isOneillWindowStrip(stripRing, sNorm);
}

/**
 * Writes camera-basis vectors (matching `packages/render/src/frame/camera.ts`) and micro-life
 * uniform values into a pre-allocated 32-float buffer (`128 B`).
 */
export function packMicroLifeUniforms(
  out: Float32Array,
  wrap: CameraWrap,
  yaw: number,
  pitch: number,
  timeS: number,
  seedU32: number,
  blend: MicroLifeBlend,
  starRGB: readonly [number, number, number],
  sunDir: readonly [number, number, number],
  reducedMotion = false,
): void {
  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const safeTimeS = reducedMotion ? 0 : Number.isFinite(timeS) ? timeS : 0;
  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);

  // vec4 0: camWrap (sFrac, uFrac, hFrac, timeS)
  out[0] = Number.isFinite(wrap?.sFrac) ? wrap.sFrac : 0;
  out[1] = Number.isFinite(wrap?.uFrac) ? wrap.uFrac : 0;
  out[2] = Number.isFinite(wrap?.hFrac) ? wrap.hFrac : 0;
  out[3] = safeTimeS;

  // vec4 1: box (boxXY, boxZ, seedFloat, maxPulseHz)
  out[4] = MICRO_LIFE_BOX_XY_M;
  out[5] = MICRO_LIFE_BOX_Z_M;
  const safeSeedU32 = Number.isFinite(seedU32) ? seedU32 >>> 0 : 1;
  out[6] = (safeSeedU32 & 0x00ff_ffff) / 16_777_216;
  out[7] = reducedMotion ? 0 : MICRO_LIFE_MAX_PULSE_HZ;

  // vec4 2: camRight (-sin yaw, cos yaw, 0, 0)
  out[8] = -sy;
  out[9] = cy;
  out[10] = 0;
  out[11] = 0;

  // vec4 3: camUp (-sin pitch * cos yaw, -sin pitch * sin yaw, cos pitch, 0)
  out[12] = -sp * cy;
  out[13] = -sp * sy;
  out[14] = cp;
  out[15] = 0;

  // vec4 4: camFwd (cos pitch * cos yaw, cos pitch * sin yaw, sin pitch, 0)
  out[16] = cp * cy;
  out[17] = cp * sy;
  out[18] = sp;
  out[19] = 0;

  // vec4 5: gains (pollenGain, fireflyGain, debrisGain, coolTint)
  out[20] = clamp01(blend?.pollenGain);
  out[21] = clamp01(blend?.fireflyGain);
  out[22] = clamp01(blend?.debrisGain);
  out[23] = clamp01(blend?.coolTint);

  // vec4 6: starTint (r, g, b, 0)
  out[24] = safeNonNegChannel(starRGB?.[0], 1);
  out[25] = safeNonNegChannel(starRGB?.[1], 1);
  out[26] = safeNonNegChannel(starRGB?.[2], 1);
  out[27] = 0;

  // vec4 7: sunDirLocal (x, y, z, 0)
  out[28] = Number.isFinite(sunDir?.[0]) ? sunDir[0] : 0;
  out[29] = Number.isFinite(sunDir?.[1]) ? sunDir[1] : 0;
  out[30] = Number.isFinite(sunDir?.[2]) ? sunDir[2] : 1;
  out[31] = 0;
}
