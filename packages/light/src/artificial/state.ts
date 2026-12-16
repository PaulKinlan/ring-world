// Pure deterministic seed hashing, segment masks, and flicker envelope for Scheme C.
// Kept free of WASM runtime imports so `artificial.ts` and `wasm/runtime.ts` share one source of truth.

import type { RingSpec, Seed } from '@arcward/core';

/** Number of discrete emitter / power-rail segments around the ring (fits exact in f32 mantissa). */
export const ARTIFICIAL_SEGMENTS = 24;

/** Full 24-bit bitmask with every segment marked dead. */
export const ALL_SEGMENTS_MASK = (1 << ARTIFICIAL_SEGMENTS) - 1;

const FLICKER_DIP_SPAN = 0.95 - 0.55;

function clampLocal(x: number, lo: number, hi: number): number {
  // biome-ignore lint/complexity/useMathMinMax: preserves exact NaN passthrough parity with @arcward/detmath
  return x < lo ? lo : x > hi ? hi : x;
}

export function mix32(x: number): number {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Deterministic 32-bit hash derived once from a 64-bit RingSpec seed. */
export function seedHash32(seed: Seed): number {
  const s = typeof seed === 'bigint' ? seed : 0n;
  const lo = Number(s & 0xffff_ffffn) >>> 0;
  const hi = Number((s >> 32n) & 0xffff_ffffn) >>> 0;
  return mix32(lo ^ mix32(hi ^ 0x9e3779b9));
}

let _lastSeedValid = false;
let _lastSeedRaw: Seed | undefined;
let _lastSeedHash = 0;

/** Zero-allocation 1-slot cached `seedHash32(seed)` for repeated scalar mask/flicker calls. */
export function seedHash32Cached(seed: Seed): number {
  if (_lastSeedValid && Object.is(_lastSeedRaw, seed)) {
    return _lastSeedHash;
  }
  const hash = seedHash32(seed);
  _lastSeedValid = true;
  _lastSeedRaw = seed;
  _lastSeedHash = hash;
  return hash;
}

const _seedHashCache = new WeakMap<RingSpec, { rawSeed: Seed; hash: number }>();

/** WeakMap-cached `seedHash32(spec.seed)` keyed by `spec` identity and validated against `spec.seed`. */
export function specSeedHash32(spec: RingSpec): number {
  const seed = spec?.seed;
  const cached = _seedHashCache.get(spec);
  if (cached && Object.is(cached.rawSeed, seed)) {
    return cached.hash;
  }
  const hash = seedHash32(seed);
  if (spec && typeof spec === 'object') {
    _seedHashCache.set(spec, { rawSeed: seed, hash });
  }
  return hash;
}

function sameNum(a: number, b: number): boolean {
  return a === b ? a !== 0 || 1 / a === 1 / b : Number.isNaN(a) && Number.isNaN(b);
}

function hashUnit(seed32: number, salt: number): number {
  return mix32((seed32 ^ Math.imul(salt | 0, 0x27d4eb2d)) >>> 0) / 4294967296;
}

interface ArtificialMaskPair {
  deadMask: number;
  dimMask: number;
}

interface ArtificialFlickerPair {
  globalFlicker: number;
  dimGain: number;
}

/** Evaluates deterministic 24-bit dead and brownout masks for clamped `cond` in `[0, 1]`. */
export function computeArtificialMasks(
  seed32: number,
  cond: number,
  repairedMask: number,
  out: ArtificialMaskPair,
): void {
  const clear = ~(repairedMask >>> 0) & ALL_SEGMENTS_MASK;
  if (cond <= 0) {
    out.deadMask = (ALL_SEGMENTS_MASK & clear) >>> 0;
    out.dimMask = 0;
    return;
  }
  if (cond >= 0.95) {
    out.deadMask = 0;
    out.dimMask = 0;
    return;
  }

  const s32 = seed32 >>> 0;
  const damage = 1 - cond; // (0.05..1.0)
  let deadMask = 0;
  let dimMask = 0;

  // Contiguous regional outage cluster for failing / wrecked rings (condition <= 0.65).
  if (cond <= 0.65) {
    const clusterStart = mix32(s32 ^ 0x51a7_3001) % ARTIFICIAL_SEGMENTS;
    const clusterLen = Math.min(ARTIFICIAL_SEGMENTS - 2, Math.max(2, Math.floor(damage * 8)));
    for (let k = 0; k < clusterLen; k++) {
      deadMask |= 1 << ((clusterStart + k) % ARTIFICIAL_SEGMENTS);
    }
  }

  // Scattered dead and flickering segments scaled by damage.
  const deadProb = clampLocal(damage * 0.55, 0, 0.78);
  const dimProb = clampLocal(damage * 0.45, 0, 0.5);
  for (let i = 0; i < ARTIFICIAL_SEGMENTS; i++) {
    if (((deadMask >>> i) & 1) !== 0) continue;
    const u = hashUnit(s32, 0x100 + i);
    if (u < deadProb) {
      deadMask |= 1 << i;
    } else if (u < deadProb + dimProb) {
      dimMask |= 1 << i;
    }
  }

  // For any condition > 0, preserve at least one surviving pocket of light.
  if (deadMask === ALL_SEGMENTS_MASK) {
    const survivor = mix32(s32 ^ 0x7777_1234) % ARTIFICIAL_SEGMENTS;
    deadMask &= ~(1 << survivor);
    dimMask |= 1 << survivor;
  }

  out.deadMask = (deadMask & clear) >>> 0;
  out.dimMask = (dimMask & clear) >>> 0;
}

/** Evaluates deterministic <= 1.5 Hz flicker envelope for clamped `cond` in `[0, 1]`. */
export function computeArtificialFlicker(
  seed32: number,
  timeS: number,
  cond: number,
  repairedMask: number,
  out: ArtificialFlickerPair,
): void {
  if (cond <= 0) {
    const hasRepaired = ((repairedMask >>> 0) & ALL_SEGMENTS_MASK) !== 0;
    out.globalFlicker = hasRepaired ? 1 : 0;
    out.dimGain = 0;
    return;
  }
  if (cond >= 0.999) {
    out.globalFlicker = 1;
    out.dimGain = 1;
    return;
  }

  const s32 = seed32 >>> 0;
  const damage = 1 - cond;
  const tickRate = 1.25;
  const rawTimeS = Number.isFinite(timeS) ? timeS : 0;
  const safeTimeS = Number.isFinite(rawTimeS * tickRate) ? rawTimeS : 0;

  // Smooth 1.25 Hz quantized value-noise envelope (no high-frequency strobing).
  const scaled = safeTimeS * tickRate;
  const t0 = Math.floor(scaled);
  const frac = scaled - t0;
  const blend = frac * frac * (3 - 2 * frac);

  const g0 = hashUnit(s32, 0x2000 + (t0 & 0x7fff_ffff));
  const g1 = hashUnit(s32, 0x2000 + ((t0 + 1) & 0x7fff_ffff));
  const gWave = g0 + (g1 - g0) * blend;

  // Occasional gentle global brownout dip; bounded amplitude so it never flashes harshly.
  const dipStrength = clampLocal(damage * 0.42, 0, 0.42);
  const dipT = clampLocal((gWave - 0.55) / FLICKER_DIP_SPAN, 0, 1);
  const dip = dipT * dipT * (3 - 2 * dipT);
  const globalFlicker = clampLocal(1 - dipStrength * dip, 0.55, 1);

  // Slower 0.6 Hz oscillation for brownout segments.
  const slowScaled = safeTimeS * 0.6;
  const s0 = Math.floor(slowScaled);
  const sFrac = slowScaled - s0;
  const sBlend = sFrac * sFrac * (3 - 2 * sFrac);
  const d0 = hashUnit(s32, 0x4000 + (s0 & 0x7fff_ffff));
  const d1 = hashUnit(s32, 0x4000 + ((s0 + 1) & 0x7fff_ffff));
  const dWave = d0 + (d1 - d0) * sBlend;
  const dimGain = clampLocal(0.22 + 0.58 * cond + 0.2 * dWave * (0.4 + 0.6 * cond), 0.15, 0.92);

  out.globalFlicker = globalFlicker;
  out.dimGain = dimGain;
}

// Unboxed 1-slot caches for artificial segment masks and flicker envelope (#6704).
// Stored in Float64Arrays so misses allocate zero HeapNumbers and masks stay hot even
// when `timeS` advances every call.
// _maskNums: [0] cond, [1] s32, [2] rep, [3] deadMask, [4] dimMask
const _maskNums = new Float64Array(5);
let _maskValid = false;
const _maskTmp: ArtificialMaskPair = { deadMask: 0, dimMask: 0 };

// _flickerNums: [0] timeS, [1] cond, [2] s32, [3] rep, [4] globalFlicker, [5] dimGain
const _flickerNums = new Float64Array(6);
let _flickerValid = false;
const _flickerTmp: ArtificialFlickerPair = { globalFlicker: 1, dimGain: 1 };

/**
 * Resolves deterministic 24-bit segment masks and flicker envelope through zero-allocation
 * unboxed 1-slot caches. Shared by both pure-TS and WASM batch/scalar callers.
 */
export function resolveArtificialStateCached(
  seed32: number,
  timeS: number,
  cond: number,
  repairedMask: number,
  masksOut: ArtificialMaskPair | null,
  flickerOut: ArtificialFlickerPair | null,
): void {
  const s32 = seed32 >>> 0;
  const rep = repairedMask >>> 0;

  if (masksOut) {
    if (
      !_maskValid ||
      _maskNums[1] !== s32 ||
      _maskNums[2] !== rep ||
      !sameNum(_maskNums[0] as number, cond)
    ) {
      computeArtificialMasks(s32, cond, rep, _maskTmp);
      _maskNums[0] = cond;
      _maskNums[1] = s32;
      _maskNums[2] = rep;
      _maskNums[3] = _maskTmp.deadMask;
      _maskNums[4] = _maskTmp.dimMask;
      _maskValid = true;
    }
    masksOut.deadMask = _maskNums[3] as number;
    masksOut.dimMask = _maskNums[4] as number;
  }

  if (flickerOut) {
    if (
      !_flickerValid ||
      !sameNum(_flickerNums[0] as number, timeS) ||
      _flickerNums[2] !== s32 ||
      _flickerNums[3] !== rep ||
      !sameNum(_flickerNums[1] as number, cond)
    ) {
      computeArtificialFlicker(s32, timeS, cond, rep, _flickerTmp);
      _flickerNums[0] = timeS;
      _flickerNums[1] = cond;
      _flickerNums[2] = s32;
      _flickerNums[3] = rep;
      _flickerNums[4] = _flickerTmp.globalFlicker;
      _flickerNums[5] = _flickerTmp.dimGain;
      _flickerValid = true;
    }
    flickerOut.globalFlicker = _flickerNums[4] as number;
    flickerOut.dimGain = _flickerNums[5] as number;
  }
}
