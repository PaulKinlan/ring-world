// Pure deterministic CPU configuration & math for subterranean bioluminescent mineral/fungal
// glow accents (`?flags=underground-caves`, #1111, docs/design/16-caves-and-underground.md).
// Zero per-frame heap allocations; zero ring-class name branching (decision 2026-12-08-open-ring-classes).
import type { Quality, RingSpec, Seed } from '@arcward/core';

/** Feature flag gating underground cave bioluminescence and acoustic coupling (`OFF` by default). */
export const UNDERGROUND_CAVES_FLAG = 'underground-caves';

/** Horizontal camera-wrapped subterranean torus extent (metres). */
export const CAVE_GLOW_BOX_XY_M = 24;

/** Vertical camera-wrapped subterranean torus extent (metres). */
export const CAVE_GLOW_BOX_Z_M = 14;

/** Hard WCAG 2.2 SC 2.3.1 upper bound on organic pulse frequency (Hz; well below 3 Hz limit). */
export const CAVE_GLOW_MAX_PULSE_HZ = 0.45;

/** Minimum depth below local terrain surface (or datum) before subterranean glow activates (metres). */
export const CAVE_GLOW_MIN_DEPTH_M = 1.2;

/** Minimum atmospheric density required for organic fungal spores (mineral seams work in vacuum too). */
export const CAVE_GLOW_MIN_ATMOS_DENSITY = 0.03;

/** Instanced billboard counts per quality tier (1 draw call). */
export const CAVE_GLOW_HIGH_COUNT = 320;
export const CAVE_GLOW_LOW_COUNT = 160;

/** Fixed uniform float count (9 vec4s = 36 floats = 144 bytes). */
export const CAVE_GLOW_UNIFORM_FLOATS = 36;
export const CAVE_GLOW_UNIFORM_BYTES = CAVE_GLOW_UNIFORM_FLOATS * 4;

export interface CaveWrap {
  sFrac: number;
  uFrac: number;
  hFrac: number;
}

export interface CaveGlowState {
  /** Organic bioluminescent fungal spore & shelf glow gain in `[0, 1]`. */
  fungalGain: number;
  /** Crystalline mineral seam & geode luminescence gain in `[0, 1]`. */
  mineralGain: number;
  /** Deep foundation / thermal-seam ember glow gain in `[0, 1]`. */
  emberGain: number;
  /** Normalized subterranean depth factor in `[0, 1]`. */
  depthFactor: number;
  /** Ring-seeded fungal linear HDR tint `[r, g, b]`. */
  fungalRgb: [number, number, number];
  /** Ring-seeded mineral linear HDR tint `[r, g, b]`. */
  mineralRgb: [number, number, number];
  /** Ring-seeded deep ember/foundation linear HDR tint `[r, g, b]`. */
  emberRgb: [number, number, number];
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

/** Allocates a reusable `CaveGlowState` scratch record for zero-alloc per-frame updates. */
export function createCaveGlowState(): CaveGlowState {
  return {
    fungalGain: 0,
    mineralGain: 0,
    emberGain: 0,
    depthFactor: 0,
    fungalRgb: [0.22, 0.92, 0.72],
    mineralRgb: [0.34, 0.78, 1.0],
    emberRgb: [1.0, 0.56, 0.22],
  };
}

/** Folds a 64-bit ring Seed into a deterministic non-zero uint32 seed. */
export function caveSeedToU32(seed: Seed | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffff_ffffn);
    const hi = Number((seed >> 32n) & 0xffff_ffffn);
    return (lo ^ Math.imul(hi, 0x9e37_79b1)) >>> 0 || 1;
  }
  return Number.isFinite(seed) ? seed >>> 0 || 1 : 1;
}

function hashUnit(seedU32: number, salt: number): number {
  let x = (seedU32 ^ Math.imul(salt | 0, 0x27d4_eb2d)) >>> 0;
  x = Math.imul((x >>> 16) ^ x, 0x45d9_f3b) >>> 0;
  x = Math.imul((x >>> 16) ^ x, 0x45d9_f3b) >>> 0;
  x = ((x >>> 16) ^ x) >>> 0;
  return (x & 0x00ff_ffff) / 16_777_216;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Returns instanced billboard count for the active quality tier. */
export function caveGlowCountForQuality(quality: Quality): number {
  return quality === 'low' ? CAVE_GLOW_LOW_COUNT : CAVE_GLOW_HIGH_COUNT;
}

function wrapUnit(value: number, period: number): number {
  if (!Number.isFinite(value)) return 0;
  let frac = (value / period) % 1;
  if (frac < 0) frac += 1;
  return frac >= 1 || frac === 0 ? 0 : frac;
}

function safeRgbChannel(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : fallback;
}

/**
 * Computes float64-wrapped camera offsets in `[0, 1)` for seamless subterranean torus wrapping
 * without floating-point jitter at `10^9 m` ring coordinates.
 */
export function computeCaveWrapInto(absS: number, u: number, h: number, out: CaveWrap): CaveWrap {
  if (!out || typeof out !== 'object') return out;
  out.sFrac = wrapUnit(absS, CAVE_GLOW_BOX_XY_M);
  out.uFrac = wrapUnit(u, CAVE_GLOW_BOX_XY_M);
  out.hFrac = wrapUnit(h, CAVE_GLOW_BOX_Z_M);
  return out;
}

/**
 * Evaluates subterranean bioluminescent fungal, crystalline mineral, and deep-ember gains plus
 * deterministic ring-seeded palettes purely from physical ring parameters, depth, and enclosure.
 * Returns exact zero across all gains when above ground (`depthBelowM < 1.2 m` and open sky).
 */
export function computeCaveGlowStateInto(
  ring: RingSpec,
  depthBelowM: number,
  enclosure01: number,
  out: CaveGlowState,
): CaveGlowState {
  if (!out || typeof out !== 'object') return out;
  const safeDepth = Number.isFinite(depthBelowM) ? Math.max(0, depthBelowM) : 0;
  const safeEnc = clamp01(enclosure01);

  if (safeDepth < CAVE_GLOW_MIN_DEPTH_M && safeEnc <= 0.02) {
    out.fungalGain = 0;
    out.mineralGain = 0;
    out.emberGain = 0;
    out.depthFactor = 0;
    return out;
  }

  // Depth ramp blends smoothly from cavern mouth (1.2 m) through deep chambers (45 m+).
  const shallowRamp = smoothstep(CAVE_GLOW_MIN_DEPTH_M, 10, safeDepth);
  const deepRamp = smoothstep(4, 48, safeDepth);
  const emberRamp = smoothstep(26, 160, safeDepth);
  const encBoost = 0.55 + 0.45 * safeEnc;
  const presence = Math.max(shallowRamp, safeEnc * 0.85);

  const rawAtmos = ring?.atmosphere?.density;
  const atmos = Number.isFinite(rawAtmos) ? Math.max(0, rawAtmos) : 0;
  const airScale =
    atmos >= CAVE_GLOW_MIN_ATMOS_DENSITY ? smoothstep(CAVE_GLOW_MIN_ATMOS_DENSITY, 0.35, atmos) : 0;
  const moisture = clamp01(ring?.oceanFraction ?? 0.35);

  // Fungal bioluminescence thrives in moist atmospheric caverns and fades gently near hot bedrock.
  const fungal =
    clamp01(presence * (0.6 + 0.4 * moisture) * (1 - 0.35 * emberRamp) * encBoost) * airScale;

  // Crystalline mineral veins glow across both atmospheric and vacuum rings, strengthening with depth.
  const mineral = clamp01(Math.max(presence * 0.42, deepRamp * 0.92) * encBoost);

  // Deep thermal / foundation seams awaken in deep tunnels and undercroft approaches.
  const ember = clamp01(emberRamp * (0.7 + 0.3 * safeEnc));

  out.fungalGain = fungal;
  out.mineralGain = mineral;
  out.emberGain = ember;
  out.depthFactor = clamp01(safeDepth / 60);

  // Deterministic ring-seeded subterranean palette (cool teal/emerald fungi, cyan/violet minerals, warm amber seams).
  const seed = caveSeedToU32(ring?.seed ?? 1);
  const hF = hashUnit(seed, 11);
  const hM = hashUnit(seed, 29);
  const hE = hashUnit(seed, 47);

  // Fungal hue: emerald-cyan (0.16, 0.96, 0.62) <-> sea-teal (0.18, 0.78, 0.98)
  out.fungalRgb[0] = lerp(0.16, 0.24, hF);
  out.fungalRgb[1] = lerp(0.96, 0.78, hF);
  out.fungalRgb[2] = lerp(0.58, 0.98, hF);

  // Mineral hue: ice-cyan (0.28, 0.84, 1.0) <-> amethyst-blue (0.56, 0.48, 1.0)
  out.mineralRgb[0] = lerp(0.28, 0.62, hM);
  out.mineralRgb[1] = lerp(0.84, 0.5, hM);
  out.mineralRgb[2] = 1.0;

  // Deep ember hue: warm ochre-amber (1.0, 0.60, 0.22) <-> deep forge-gold (1.0, 0.44, 0.16)
  out.emberRgb[0] = 1.0;
  out.emberRgb[1] = lerp(0.62, 0.42, hE);
  out.emberRgb[2] = lerp(0.24, 0.14, hE);

  return out;
}

/**
 * Packs camera basis vectors (matching `packages/render/src/frame/camera.ts`) and cave glow
 * uniform data into a pre-allocated 36-float buffer (`144 B`).
 */
export function packCaveGlowUniforms(
  out: Float32Array,
  wrap: CaveWrap,
  yaw: number,
  pitch: number,
  timeS: number,
  seedU32: number,
  state: CaveGlowState,
): void {
  if (!out || out.length < CAVE_GLOW_UNIFORM_FLOATS) return;
  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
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
  out[4] = CAVE_GLOW_BOX_XY_M;
  out[5] = CAVE_GLOW_BOX_Z_M;
  const safeSeedU32 = Number.isFinite(seedU32) ? seedU32 >>> 0 : 1;
  out[6] = (safeSeedU32 & 0x00ff_ffff) / 16_777_216;
  out[7] = CAVE_GLOW_MAX_PULSE_HZ;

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

  // vec4 5: gains (fungalGain, mineralGain, emberGain, depthFactor)
  out[20] = clamp01(state?.fungalGain);
  out[21] = clamp01(state?.mineralGain);
  out[22] = clamp01(state?.emberGain);
  out[23] = clamp01(state?.depthFactor);

  // vec4 6: fungalRgb
  out[24] = safeRgbChannel(state?.fungalRgb?.[0], 0.2);
  out[25] = safeRgbChannel(state?.fungalRgb?.[1], 0.9);
  out[26] = safeRgbChannel(state?.fungalRgb?.[2], 0.7);
  out[27] = 0;

  // vec4 7: mineralRgb
  out[28] = safeRgbChannel(state?.mineralRgb?.[0], 0.35);
  out[29] = safeRgbChannel(state?.mineralRgb?.[1], 0.78);
  out[30] = safeRgbChannel(state?.mineralRgb?.[2], 1.0);
  out[31] = 0;

  // vec4 8: emberRgb
  out[32] = safeRgbChannel(state?.emberRgb?.[0], 1.0);
  out[33] = safeRgbChannel(state?.emberRgb?.[1], 0.54);
  out[34] = safeRgbChannel(state?.emberRgb?.[2], 0.2);
  out[35] = 0;
}
