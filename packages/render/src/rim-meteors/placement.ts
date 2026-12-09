// Deterministic upper-atmosphere grazing rim meteors & ionized twilight bolides
// (`?flags=rim-meteors`, order 268). Zero per-frame heap allocations, strict 0-draw fast-skip
// on closed O'Neill cylinders (`ends === 'caps'` — hull shields interior), airless worlds
// (`atmosphere.density <= 0.02`), `wrecked` worlds, and bright midday (`sunElev > 0.08 rad`
// with `sunVis > 0.25`). Active during twilight, night, shadow-square eclipses, and archlight.
import { PASS_ORDER, type RingSpec } from '@arcward/core';
import { getRimMeteorsWasmRuntime, RIM_METEORS_WASM_MAX_ACTIVE } from './wasm/index.ts';

export const RIM_METEORS_FLAG = 'rim-meteors';
/** Runs inside the [260..270) sky pass right before SceneCopyPass (270) so bolides reflect in water. */
export const RIM_METEORS_PASS_ORDER = PASS_ORDER.sceneCopy - 2; // 268

export const RIM_METEOR_MAX_ACTIVE = 32;
export const RIM_METEOR_MIDDAY_ELEV_RAD = 0.08;
export const RIM_METEOR_FROZEN_TIME_S = 4.2;

/** 12 floats = 48 bytes per packed active meteor/bolide streak (3 x vec4<f32>). */
export const RIM_METEOR_INSTANCE_FLOATS = 12;
export const RIM_METEOR_INSTANCE_BYTES = RIM_METEOR_INSTANCE_FLOATS * 4;

export interface RimMeteorsPackScratch {
  readonly instances: Float32Array;
}

export interface RimMeteorsPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastSkippedReason:
    | 'none'
    | 'disabled'
    | 'cylinder-shielded'
    | 'uninhabitable'
    | 'daylight'
    | 'empty';
  lastBindGroupRebuilds: number;
}

export function createRimMeteorsPackScratch(
  maxActive: number = RIM_METEOR_MAX_ACTIVE,
): RimMeteorsPackScratch {
  return {
    instances: new Float32Array(Math.max(1, maxActive) * RIM_METEOR_INSTANCE_FLOATS),
  };
}

export function hashU32(xIn: number): number {
  let x = xIn >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

export function ringSeedToU32(seed: bigint | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return hashU32(lo ^ Math.imul(hi, 0x9e3779b1));
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashU32(n >>> 0);
}

export function hashToUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function detTrig(x: number, needCos: 0 | 1): number {
  const qf = Math.floor(x * 0.6366197723675814 + 0.5);
  let r = x - qf * 1.5707963267341256;
  r = r - qf * 6.077100506301006e-11;
  r = r - qf * 2.0222662487959506e-21;
  const r2 = r * r;
  const idx = ((qf | 0) + needCos) & 3;
  const sign = idx >= 2 ? -1.0 : 1.0;
  if ((idx & 1) !== 0) {
    let poly = 2.08767569878681e-9;
    poly = -2.755731922398589e-7 + r2 * poly;
    poly = 2.48015873015873e-5 + r2 * poly;
    poly = -0.001388888888888889 + r2 * poly;
    poly = 0.041666666666666664 + r2 * poly;
    poly = -0.5 + r2 * poly;
    return sign * (1.0 + r2 * poly);
  }
  let poly = 1.6059043836821613e-10;
  poly = -2.505210838544172e-8 + r2 * poly;
  poly = 2.7557319223985893e-6 + r2 * poly;
  poly = -1.984126984126984e-4 + r2 * poly;
  poly = 0.008333333333333333 + r2 * poly;
  poly = -0.16666666666666666 + r2 * poly;
  return sign * (r + r * (r2 * poly));
}

/**
 * Pure astrophysics fast-skip gate:
 * - Closed O'Neill cylinders (`ends === 'caps'`): solid hull shields interior -> `cylinder-shielded`
 * - Airless worlds (`atmosphere.density <= 0.02`) or `condition === 'wrecked'` -> `uninhabitable`
 * - Bright midday (`sunVis > 0.25 && sunElevRad > 0.08 rad`) -> `daylight`
 */
export function rimMeteorsSkipReason(
  ring: RingSpec | null | undefined,
  sunVis: number,
  sunDirZ: number,
): 'none' | 'cylinder-shielded' | 'uninhabitable' | 'daylight' {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return 'uninhabitable';
  }
  if (ring.ends === 'caps') {
    return 'cylinder-shielded';
  }
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= 0.02) {
    return 'uninhabitable';
  }
  if (ring.condition === 'wrecked') {
    return 'uninhabitable';
  }
  const clampedZ = Number.isFinite(sunDirZ) ? Math.max(-1, Math.min(1, sunDirZ)) : 1;
  const sunElevRad = Math.asin(clampedZ);
  const safeVis = Number.isFinite(sunVis) ? sunVis : 1;
  if (safeVis > 0.25 && sunElevRad > RIM_METEOR_MIDDAY_ELEV_RAD) {
    return 'daylight';
  }
  return 'none';
}

/** Smooth twilight/night visibility gain in `[0, 1]`. */
export function computeMeteorSkyGain(sunVis: number, sunDirZ: number): number {
  const clampedZ = Number.isFinite(sunDirZ) ? Math.max(-1, Math.min(1, sunDirZ)) : 1;
  const sunElevRad = Math.asin(clampedZ);
  const safeVis = Number.isFinite(sunVis) ? Math.max(0, Math.min(1, sunVis)) : 1;
  const eclipseNight = 1.0 - smoothstep(0.04, 0.28, safeVis);
  const twilightDark = 1.0 - smoothstep(-0.08, RIM_METEOR_MIDDAY_ELEV_RAD, sunElevRad);
  return Math.max(eclipseNight, twilightDark);
}

// Ionized upper-atmosphere emission spectra (Mg/O emerald-cyan, Na amber-gold, N2 ionized blue-white).
const ION_TRAIL_PALETTES: readonly (readonly [number, number, number])[] = [
  [0.28, 0.96, 0.78], // green-cyan ionized Mg/O meteor trail
  [1.0, 0.72, 0.3], // warm golden-amber sodium bolide trail
  [0.58, 0.86, 1.0], // pale electric sapphire-white ionized streak
];

/**
 * Pure TypeScript reference implementation of `packRimMeteorsInto`, used as automatic
 * fallback when WebAssembly is disabled or parameters exceed WASM kernel bounds.
 */
export function packRimMeteorsIntoTs(
  ring: RingSpec,
  timeS: number,
  skyGain: number,
  scratch: RimMeteorsPackScratch,
): number {
  if (!Number.isFinite(skyGain) || skyGain <= 0.01) return 0;

  const seedU32 = ringSeedToU32(ring.seed);
  const safeT = Number.isFinite(timeS) ? Math.max(0, timeS) : 0;
  const out = scratch.instances;
  const maxActive = Math.floor(out.length / RIM_METEOR_INSTANCE_FLOATS);
  let count = 0;

  // Deterministic 24-slot sporadic + bolide sky scheduler (typically 6..12 active streaks at once).
  const totalSlots = 24;
  for (let slot = 0; slot < totalSlots && count < maxActive; slot++) {
    const isBolideSlot = slot % 6 === 0;
    const slotHash = hashU32(seedU32 ^ Math.imul(slot + 1, 0x9e3779b1));
    const periodS = isBolideSlot
      ? 14.0 + hashToUnit(slotHash) * 10.0 // bright grazing bolides
      : 5.5 + hashToUnit(slotHash) * 6.5; // crisp sporadic shower meteors
    const phaseOffsetS = hashToUnit(hashU32(slotHash ^ 0x85ebca77)) * periodS;
    const tShifted = safeT + phaseOffsetS;
    const cycleIdx = Math.floor(tShifted / periodS);
    const localT = tShifted - cycleIdx * periodS;
    const burnDurS = isBolideSlot ? 3.2 : 1.75;
    if (localT > burnDurS) continue;

    const uBurn = localT / burnDurS; // 0 = atmospheric entry, 1 = burn-out
    const eventHash = hashU32(slotHash ^ Math.imul(cycleIdx + 17, 0xc2b2ae3d));
    const h1 = hashU32(eventHash ^ 0x27d4eb2f);
    const h2 = hashU32(eventHash ^ 0x165667b1);
    const h3 = hashU32(eventHash ^ 0xd3a2646c);
    const h4 = hashU32(eventHash ^ 0x94d049bb);

    // Upper-atmosphere grazing trajectory over the open sky hemisphere (elevation 10..68 deg).
    const az0 = hashToUnit(h1) * Math.PI * 2;
    const el0 = 0.24 + hashToUnit(h2) * 0.88; // entry elevation ~14..64 deg
    const arcSpanRad = isBolideSlot
      ? 0.24 + hashToUnit(h3) * 0.22 // sweeping grazing bolide arc
      : 0.11 + hashToUnit(h3) * 0.12;
    const azDir = (h4 & 1) === 0 ? 1 : -1;
    const elDropRad = isBolideSlot ? 0.08 + hashToUnit(h4) * 0.1 : 0.1 + hashToUnit(h4) * 0.14;

    // Head advances along the trajectory; ionized tail trails behind by trailRad.
    const trailRad = isBolideSlot ? 0.095 + 0.045 * uBurn : 0.045 + 0.025 * uBurn;
    const headFrac = uBurn;
    const tailFrac = Math.max(0, uBurn - trailRad / Math.max(arcSpanRad, 0.08));
    if (headFrac - tailFrac < 0.008) continue;

    // Smooth atmospheric ablation flare curve (bright quick entry, grazing peak, tapering fade).
    const flare =
      smoothstep(0.0, 0.16, uBurn) *
      (1.0 - smoothstep(0.58, 1.0, uBurn)) *
      (isBolideSlot ? 1.55 : 0.95);
    const intensity = flare * skyGain;
    if (intensity <= 0.02) continue;

    const headAz = az0 + azDir * arcSpanRad * headFrac;
    const headEl = Math.max(0.06, el0 - elDropRad * headFrac);
    const tailAz = az0 + azDir * arcSpanRad * tailFrac;
    const tailEl = Math.max(0.06, el0 - elDropRad * tailFrac);

    const hCosEl = detTrig(headEl, 1);
    const headX = detTrig(headAz, 1) * hCosEl;
    const headY = detTrig(headAz, 0) * hCosEl;
    const headZ = detTrig(headEl, 0);

    const tCosEl = detTrig(tailEl, 1);
    const tailX = detTrig(tailAz, 1) * tCosEl;
    const tailY = detTrig(tailAz, 0) * tCosEl;
    const tailZ = detTrig(tailEl, 0);

    const pal = ION_TRAIL_PALETTES[eventHash % ION_TRAIL_PALETTES.length] as readonly [
      number,
      number,
      number,
    ];
    const halfWidthPx = isBolideSlot ? 5.2 : 2.8;
    const bolideFlag = isBolideSlot ? 1.0 : 0.0;

    const o = count * RIM_METEOR_INSTANCE_FLOATS;
    // headDirBolide: unit head ray xyz + bolideFlag (0 | 1)
    out[o] = headX;
    out[o + 1] = headY;
    out[o + 2] = headZ;
    out[o + 3] = bolideFlag;
    // tailDirWidth: unit tail ray xyz + ribbon halfWidthPx
    out[o + 4] = tailX;
    out[o + 5] = tailY;
    out[o + 6] = tailZ;
    out[o + 7] = halfWidthPx;
    // colorIntensity: ionized trail linear RGB + intensity
    out[o + 8] = pal[0];
    out[o + 9] = pal[1];
    out[o + 10] = pal[2];
    out[o + 11] = intensity;
    count++;
  }

  return count;
}

/**
 * Deterministically evaluates and packs active sporadic upper-atmosphere meteors and grazing
 * twilight bolides (`80..115 km` celestial vault) into `scratch.instances`. Allocates zero heap
 * objects per call. Pass `timeS = RIM_METEOR_FROZEN_TIME_S` under `reducedMotion` for exact
 * 0-px static freeze.
 */
export function packRimMeteorsInto(
  ring: RingSpec,
  timeS: number,
  skyGain: number,
  scratch: RimMeteorsPackScratch,
): number {
  if (!Number.isFinite(skyGain) || skyGain <= 0.01) return 0;

  const seedU32 = ringSeedToU32(ring.seed);
  const safeT = Number.isFinite(timeS) ? Math.max(0, timeS) : 0;
  const out = scratch.instances;
  const maxActive = Math.floor(out.length / RIM_METEOR_INSTANCE_FLOATS);
  if (maxActive <= 0) return 0;

  const rt = getRimMeteorsWasmRuntime();
  if (rt === null || maxActive > RIM_METEORS_WASM_MAX_ACTIVE || safeT >= 1e14) {
    return packRimMeteorsIntoTs(ring, timeS, skyGain, scratch);
  }

  const count = rt.exports.packRimMeteors(seedU32 | 0, safeT, skyGain, maxActive);
  const src = rt.outInstances;
  for (let i = 0; i < count; i++) {
    const o = i * RIM_METEOR_INSTANCE_FLOATS;
    out[o] = src[o] as number;
    out[o + 1] = src[o + 1] as number;
    out[o + 2] = src[o + 2] as number;
    out[o + 3] = src[o + 3] as number;
    out[o + 4] = src[o + 4] as number;
    out[o + 5] = src[o + 5] as number;
    out[o + 6] = src[o + 6] as number;
    out[o + 7] = src[o + 7] as number;
    out[o + 8] = src[o + 8] as number;
    out[o + 9] = src[o + 9] as number;
    out[o + 10] = src[o + 10] as number;
    out[o + 11] = src[o + 11] as number;
  }
  return count;
}
