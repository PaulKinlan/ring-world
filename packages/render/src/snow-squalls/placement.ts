// Deterministic wrap-safe alpine & glacial snow-squall cell grid & zero-allocation instance packing
// for Alpine & Glacial Wind-Sheared Snowfall Squall Curtains (`?flags=snow-squalls`, order 395 =
// PASS_ORDER.clouds + 85). Generator- & altitude-gated (`'polar-rich'` on `glacial-icecap-v1`/
// `alpine-fjord-v1`/`glacial-lagoons-v1`, `'alpine-selective'` on high peaks `h >= 220 m`,
// strict 0-draw `'warm-arid'` skip on warm/arid generators), warm-frame 0-probe cache, strict
// O'Neill Option B glass window-strip exclusion (even `6` & odd `3` bands, 1.5% + halfWidthM
// pre-probe margin), WCAG-calm 0.34 HDR cap, and exact 0-byte `reducedMotion` freeze.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';

/** Feature flag enabling alpine & glacial wind-sheared snow-squall curtains (`?flags=snow-squalls`). */
export const SNOW_SQUALLS_FLAG = 'snow-squalls';

/** Unused post-cloud pass order (`395`, strictly after `tangent-halo` `394` and before `post` `400`). */
export const SNOW_SQUALLS_PASS_ORDER = PASS_ORDER.clouds + 85;

export const SNOW_SQUALLS_CELL_M = 96;
export const SNOW_SQUALLS_GRID_RADIUS = 8; // 17x17 cells => +-768 m range
export const SNOW_SQUALLS_MAX_RANGE_M = SNOW_SQUALLS_CELL_M * SNOW_SQUALLS_GRID_RADIUS; // 768 m
export const SNOW_SQUALLS_MAX_HIGH = 64;
export const SNOW_SQUALLS_MAX_LOW = 32;
export const SNOW_SQUALLS_ALPINE_MIN_H_M = 220;
export const SNOW_SQUALLS_MIN_AIR_DENSITY = 0.02;
export const SNOW_SQUALLS_MAX_HDR_CAP = 0.34;
export const SNOW_SQUALLS_ONEILL_MARGIN_FRAC = 0.015;

/** Uniform buffer size: 4 x vec4<f32> = 16 floats = 64 bytes (16-byte aligned). */
export const SNOW_SQUALLS_UNIFORM_FLOATS = 16;
export const SNOW_SQUALLS_UNIFORM_BYTES = SNOW_SQUALLS_UNIFORM_FLOATS * 4;

/** Per-squall storage stride: 2 x vec4<f32> = 8 floats = 32 bytes. */
export const SNOW_SQUALLS_INSTANCE_FLOATS = 8;
export const SNOW_SQUALLS_INSTANCE_BYTES = SNOW_SQUALLS_INSTANCE_FLOATS * 4;
export const SNOW_SQUALLS_STORAGE_FLOATS = SNOW_SQUALLS_MAX_HIGH * SNOW_SQUALLS_INSTANCE_FLOATS;
export const SNOW_SQUALLS_STORAGE_BYTES = SNOW_SQUALLS_STORAGE_FLOATS * 4;

export type SnowSquallsBiomeMode = 'polar-rich' | 'alpine-selective' | 'warm-arid';

export type SnowSquallsSkipReason =
  | 'active'
  | 'uninitialized'
  | 'disabled'
  | 'warm-arid'
  | 'vacuum'
  | 'wrecked'
  | 'no-squalls'
  | 'zero-viewport';

export type SnowSquallsHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface SnowSquallsViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface SnowSquallsDebugOverride {
  /** Override solar elevation (rad) for daylight / twilight / night snow tint. */
  readonly sunElevRad?: number;
  /** Override squall opacity gain `[0, 1]`. */
  readonly densityGain?: number;
  /** Override wind shear slant `[0, 0.55]`. */
  readonly windShear?: number;
  /** Override generator biome classification for deterministic tests. */
  readonly biomeMode?: SnowSquallsBiomeMode;
}

export interface SnowSquallsPackResult {
  active: boolean;
  reason: SnowSquallsSkipReason;
  biomeMode: SnowSquallsBiomeMode;
  squallCount: number;
  densityGain: number;
  sunElevRad: number;
  cacheHit: boolean;
  probes: number;
}

interface CachedSquall {
  worldS: number;
  worldU: number;
  baseH: number;
  halfWidthM: number;
  heightM: number;
  slant: number;
  phase: number;
  fallSpeed: number;
}

export interface SnowSquallsScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly squalls: CachedSquall[];
  readonly result: SnowSquallsPackResult;
  squallCount: number;
  cachedRingSeed: bigint | number;
  cachedRingCirc: number;
  cachedRingWidth: number;
  cachedRingBands: number;
  cachedGenerator: string;
  cachedBiomeMode: SnowSquallsBiomeMode;
  cachedCap: number;
  cachedSampler: SnowSquallsHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  hasCache: boolean;
}

const POLAR_RICH_GENERATORS = new Set<string>([
  'glacial-icecap-v1',
  'alpine-fjord-v1',
  'glacial-lagoons-v1',
]);

const WARM_ARID_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'coral-atoll-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'volcanic-caldera-v1',
]);

interface CellOffset {
  readonly ds: number;
  readonly du: number;
}

const CONCENTRIC_OFFSETS: readonly CellOffset[] = (() => {
  const list: Array<CellOffset & { readonly r2: number }> = [];
  for (let du = -SNOW_SQUALLS_GRID_RADIUS; du <= SNOW_SQUALLS_GRID_RADIUS; du++) {
    for (let ds = -SNOW_SQUALLS_GRID_RADIUS; ds <= SNOW_SQUALLS_GRID_RADIUS; ds++) {
      const r2 = ds * ds + du * du;
      if (r2 <= SNOW_SQUALLS_GRID_RADIUS * SNOW_SQUALLS_GRID_RADIUS + 1) {
        list.push({ ds, du, r2 });
      }
    }
  }
  list.sort((a, b) => a.r2 - b.r2 || a.ds - b.ds || a.du - b.du);
  return list.map(({ ds, du }) => ({ ds, du }));
})();

export function createSnowSquallsScratch(): SnowSquallsScratch {
  const squalls: CachedSquall[] = [];
  for (let i = 0; i < SNOW_SQUALLS_MAX_HIGH; i++) {
    squalls.push({
      worldS: 0,
      worldU: 0,
      baseH: 0,
      halfWidthM: 32,
      heightM: 64,
      slant: 0.28,
      phase: 0,
      fallSpeed: 0.35,
    });
  }
  return {
    uniforms: new Float32Array(SNOW_SQUALLS_UNIFORM_FLOATS),
    instances: new Float32Array(SNOW_SQUALLS_STORAGE_FLOATS),
    light: createLightSample(),
    squalls,
    result: {
      active: false,
      reason: 'uninitialized',
      biomeMode: 'warm-arid',
      squallCount: 0,
      densityGain: 0,
      sunElevRad: 0,
      cacheHit: false,
      probes: 0,
    },
    squallCount: 0,
    cachedRingSeed: 0n,
    cachedRingCirc: 0,
    cachedRingWidth: 0,
    cachedRingBands: 0,
    cachedGenerator: '',
    cachedBiomeMode: 'warm-arid',
    cachedCap: 0,
    cachedSampler: null,
    cachedCellS: Number.NaN,
    cachedCellU: Number.NaN,
    hasCache: false,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v === 0 ? 0 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2u(ix: number, iy: number, seedLow: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seedLow, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Overflow-safe wrapped circumferential position in `[0, circumferenceM)` (`-0 -> 0`). */
export function wrapSnowSquallsAbsS(
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>> | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const ts0Mod = floorMod(ts0, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const wrapped = floorMod(ts0Mod * tileMod + sMod, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

function wrapDeltaS(fromS: number, toS: number, circM: number): number {
  if (!Number.isFinite(fromS) || !Number.isFinite(toS)) return 0;
  let d = toS - fromS;
  if (Number.isFinite(circM) && circM > 0) {
    d = floorMod(d + circM * 0.5, circM) - circM * 0.5;
  }
  return d === 0 ? 0 : d;
}

function isWreckedRing(ring: Readonly<RingSpec>): boolean {
  const rec = ring as Readonly<RingSpec> & {
    readonly condition?: unknown;
    readonly wrecked?: unknown;
  };
  if (rec.wrecked === true) return true;
  return typeof rec.condition === 'string' && rec.condition.trim().toLowerCase() === 'wrecked';
}

export function resolveSnowSquallsGeneratorId(ring: Readonly<RingSpec>): string {
  const rec = ring as Readonly<RingSpec> & {
    readonly generator?: unknown;
    readonly terrain?: { readonly generator?: unknown };
  };
  if (typeof rec.generator === 'string') {
    const trimmed = rec.generator.trim().toLowerCase();
    if (trimmed.length > 0) return trimmed;
  }
  if (typeof rec.terrain?.generator === 'string') {
    const trimmed = rec.terrain.generator.trim().toLowerCase();
    if (trimmed.length > 0) return trimmed;
  }
  return 'ring-v1';
}

/**
 * Classifies snow-squall eligibility from the ring's active world generator:
 * - `'polar-rich'` on `glacial-icecap-v1`, `alpine-fjord-v1`, `glacial-lagoons-v1`
 * - `'warm-arid'` (strict 0-draw skip) on `desert-dunes-v1`, `coral-atoll-v1`, `salt-flats-v1`,
 *   `mesa-buttes-v1`, `volcanic-caldera-v1`
 * - `'alpine-selective'` (high peaks `h >= 220 m`) on all other temperate/alpine rings.
 */
export function classifySnowSquallsBiome(ring: Readonly<RingSpec>): SnowSquallsBiomeMode {
  const gen = resolveSnowSquallsGeneratorId(ring);
  if (POLAR_RICH_GENERATORS.has(gen)) return 'polar-rich';
  if (WARM_ARID_GENERATORS.has(gen)) return 'warm-arid';
  return 'alpine-selective';
}

/**
 * Strict O'Neill Option B glass window-strip exclusion normalizing even (`6`) & odd (`3`) bands
 * via `windowBandPairCount(ring)` and checking center + `±halfWidthM` edges with a `1.5%` strip margin.
 */
export function isSnowSquallsInOneillWindow(
  ring: Readonly<RingSpec>,
  worldSM: number,
  halfWidthM = 0,
): boolean {
  if (!ring || !Number.isFinite(worldSM)) return false;
  const pairs = windowBandPairCount(ring);
  const circ = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(circ) || !(circ > 0)) return false;
  const marginM = (SNOW_SQUALLS_ONEILL_MARGIN_FRAC / pairs) * circ;
  const safeHalfW = Number.isFinite(halfWidthM) ? Math.max(0, halfWidthM) : 0;
  const padM = safeHalfW + marginM;

  const sCenter = floorMod(worldSM / circ, 1);
  if (isOneillWindowStrip(ring, sCenter)) return true;
  const sMinus = floorMod((worldSM - padM) / circ, 1);
  if (isOneillWindowStrip(ring, sMinus)) return true;
  const sPlus = floorMod((worldSM + padM) / circ, 1);
  if (isOneillWindowStrip(ring, sPlus)) return true;
  return false;
}

function probeHeight(
  sampler: SnowSquallsHeightSampler,
  ring: RingSpec,
  worldS: number,
  worldU: number,
): number {
  const circ = ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const wrappedS = floorMod(worldS, circ);
  const ts0 = Math.floor(wrappedS / TILE_BASE_M);
  const sOffsetM = wrappedS - ts0 * TILE_BASE_M;
  return sampler(ring, ts0, sOffsetM, worldU);
}

/**
 * Packs wind-sheared alpine & glacial snow-squall uniforms + visible curtain instances into
 * `scratch.uniforms` and `scratch.instances` with zero per-frame heap allocations.
 */
export function packSnowSquallsInto(
  ring: Readonly<RingSpec>,
  view: SnowSquallsViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  qualityHigh: boolean,
  heightSampler: SnowSquallsHeightSampler | null,
  override: SnowSquallsDebugOverride | null,
  scratch: SnowSquallsScratch,
  cylinderSources: boolean,
): SnowSquallsPackResult {
  const res = scratch.result;
  res.active = false;
  res.squallCount = 0;
  res.densityGain = 0;
  res.sunElevRad = 0;
  res.cacheHit = false;
  res.probes = 0;

  const genId = ring ? resolveSnowSquallsGeneratorId(ring) : 'ring-v1';
  const biomeMode = override?.biomeMode ?? (ring ? classifySnowSquallsBiome(ring) : 'warm-arid');
  res.biomeMode = biomeMode;

  if (!activeFlag) {
    res.reason = 'disabled';
    return res;
  }
  if (
    !(viewportW >= 1 && viewportH >= 1 && Number.isFinite(viewportW) && Number.isFinite(viewportH))
  ) {
    res.reason = 'zero-viewport';
    return res;
  }
  if (
    !ring ||
    !(ring.radiusM > 0) ||
    !(ring.circumferenceM > 0) ||
    !(ring.widthM > 0) ||
    !Number.isFinite(view.ts0) ||
    !Number.isFinite(view.s) ||
    !Number.isFinite(view.u) ||
    !Number.isFinite(view.h) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch)
  ) {
    res.reason = 'uninitialized';
    return res;
  }
  if (isWreckedRing(ring)) {
    res.reason = 'wrecked';
    return res;
  }
  const airDensity = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(airDensity) || airDensity <= SNOW_SQUALLS_MIN_AIR_DENSITY) {
    res.reason = 'vacuum';
    return res;
  }
  if (biomeMode === 'warm-arid') {
    res.reason = 'warm-arid';
    return res;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const camS = wrapSnowSquallsAbsS(view, ring.circumferenceM);

  // Evaluate solar elevation for sunlit silver-blue snow scatter vs cool twilight/moonlit frost.
  let sunElevRad = 0.35;
  if (override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)) {
    sunElevRad = clamp(override.sunElevRad, -Math.PI * 0.5, Math.PI * 0.5);
  } else {
    const lightTime = reducedMotion ? 0 : safeTime;
    frameLightAtInto(ring, camS, view.u, lightTime, scratch.light, cylinderSources);
    sunElevRad = Math.asin(clamp(scratch.light.sunDirLocal[2], -1, 1));
  }
  res.sunElevRad = sunElevRad;

  const airFactor = smoothstep(SNOW_SQUALLS_MIN_AIR_DENSITY, 0.45, airDensity);
  const biomeScale = biomeMode === 'polar-rich' ? 1.0 : 0.76;
  const densityGain =
    override?.densityGain !== undefined && Number.isFinite(override.densityGain)
      ? clamp(override.densityGain, 0, 1)
      : clamp(airFactor * biomeScale, 0, 1);
  res.densityGain = densityGain;
  if (densityGain <= 1e-4) {
    res.reason = 'no-squalls';
    return res;
  }

  const sampler = heightSampler ?? syntheticHeightAt;
  const cap = qualityHigh ? SNOW_SQUALLS_MAX_HIGH : SNOW_SQUALLS_MAX_LOW;
  const bands = windowBandPairCount(ring);
  const cellS = Math.floor(camS / SNOW_SQUALLS_CELL_M);
  const cellU = Math.floor(view.u / SNOW_SQUALLS_CELL_M);
  const circ = ring.circumferenceM;
  const totalCellsS = Math.max(1, Math.round(circ / SNOW_SQUALLS_CELL_M));
  const halfW = Math.max(SNOW_SQUALLS_CELL_M, ring.widthM * 0.5 - SNOW_SQUALLS_CELL_M);
  const seedLow =
    typeof ring.seed === 'bigint'
      ? Number(ring.seed & 0xffffffffn)
      : typeof ring.seed === 'number' && Number.isFinite(ring.seed)
        ? Math.floor(ring.seed) >>> 0
        : 0x3b72c91d;

  const canReuseCache =
    scratch.hasCache &&
    scratch.cachedRingSeed === (ring.seed ?? 0n) &&
    scratch.cachedRingCirc === circ &&
    scratch.cachedRingWidth === ring.widthM &&
    scratch.cachedRingBands === bands &&
    scratch.cachedGenerator === genId &&
    scratch.cachedBiomeMode === biomeMode &&
    scratch.cachedCap === cap &&
    scratch.cachedSampler === sampler &&
    scratch.cachedCellS === cellS &&
    scratch.cachedCellU === cellU;

  let probes = 0;
  if (canReuseCache) {
    res.cacheHit = true;
  } else {
    let count = 0;
    const minH = biomeMode === 'polar-rich' ? -14 : SNOW_SQUALLS_ALPINE_MIN_H_M;
    const selectChance = biomeMode === 'polar-rich' ? 0.58 : 0.42;
    const mutableRing = ring as RingSpec;

    for (let i = 0; i < CONCENTRIC_OFFSETS.length && count < cap; i++) {
      const off = CONCENTRIC_OFFSETS[i];
      if (!off) continue;
      const gS = floorMod(cellS + off.ds, totalCellsS);
      const gU = cellU + off.du;

      const uCenter = (gU + 0.5) * SNOW_SQUALLS_CELL_M;
      if (Math.abs(uCenter) > halfW) continue;

      const h0 = hash2u(gS, gU, seedLow);
      if (h0 > selectChance) continue;

      const jS = (hash2u(gS + 23, gU - 41, seedLow ^ 0x9e3779b9) - 0.5) * 0.76;
      const jU = (hash2u(gS - 37, gU + 19, seedLow ^ 0x7f4a7c15) - 0.5) * 0.76;
      const worldS = floorMod((gS + 0.5 + jS) * SNOW_SQUALLS_CELL_M, circ);
      const worldU = clamp(uCenter + jU * SNOW_SQUALLS_CELL_M, -halfW, halfW);

      const sizeHash = hash2u(gS + 71, gU + 13, seedLow ^ 0x243f6a88);
      const halfWidthM = 24 + sizeHash * 26; // 48..100 m wide wind-swept snowfall sheet

      // Strict pre-probe O'Neill Option B glass window-strip exclusion (even 6 & odd 3 bands, 1.5% + halfWidthM margin).
      if (bands > 0 && isSnowSquallsInOneillWindow(ring, worldS, halfWidthM)) {
        continue;
      }

      const hC = probeHeight(sampler, mutableRing, worldS, worldU);
      probes++;
      if (!Number.isFinite(hC) || hC < minH) continue;

      const sq = scratch.squalls[count];
      if (!sq) break;
      const hPhase = hash2u(gS - 19, gU + 59, seedLow ^ 0x85ebca6b);
      const hSpeed = hash2u(gS + 89, gU - 47, seedLow ^ 0xc2b2ae35);
      sq.worldS = worldS;
      sq.worldU = worldU;
      // Ground squall curtains above sea surface (0 m) over fjords/lagoons or terrain over ridges.
      sq.baseH = Math.max(0, hC) + 2.0;
      sq.halfWidthM = halfWidthM;
      sq.heightM = 58 + sizeHash * 54; // 58..112 m tall sweeping curtain
      sq.slant = 0.22 + hSpeed * 0.22; // Wind-sheared diagonal curtain tilt
      sq.phase = hPhase * Math.PI * 2;
      sq.fallSpeed = 0.24 + hSpeed * 0.22;
      count++;
    }

    scratch.squallCount = count;
    scratch.cachedRingSeed = ring.seed ?? 0n;
    scratch.cachedRingCirc = circ;
    scratch.cachedRingWidth = ring.widthM;
    scratch.cachedRingBands = bands;
    scratch.cachedGenerator = genId;
    scratch.cachedBiomeMode = biomeMode;
    scratch.cachedCap = cap;
    scratch.cachedSampler = sampler;
    scratch.cachedCellS = cellS;
    scratch.cachedCellU = cellU;
    scratch.hasCache = true;
  }

  res.probes = probes;
  if (scratch.squallCount <= 0) {
    res.reason = 'no-squalls';
    return res;
  }

  // Left-handed Arcward camera horizontal right vector: (-sin(yaw), cos(yaw), 0).
  const camRightX = -Math.sin(view.yaw);
  const camRightY = Math.cos(view.yaw);
  const wrappedAnimTime = reducedMotion ? 0 : floorMod(safeTime, 3600);
  const animTimeS = wrappedAnimTime === 0 ? 0 : wrappedAnimTime;
  const motionScale = reducedMotion ? 0 : 1;

  // Sunlit silver-blue daytime snow scatter -> cool slate-blue twilight/nocturnal frost.
  const dayFactor = smoothstep(-0.08, 0.28, sunElevRad);
  const tintR = 0.52 + 0.4 * dayFactor;
  const tintG = 0.62 + 0.34 * dayFactor;
  const tintB = 0.78 + 0.22 * dayFactor;
  const windShearOverride =
    override?.windShear !== undefined && Number.isFinite(override.windShear)
      ? clamp(override.windShear, 0, 0.55)
      : -1;

  const u = scratch.uniforms;
  // vec4 0: camRight.xy, animTimeS, motionScale
  u[0] = camRightX;
  u[1] = camRightY;
  u[2] = animTimeS;
  u[3] = motionScale;
  // vec4 1: densityGain, maxHdr, maxRangeM, dayFactor
  u[4] = densityGain;
  u[5] = SNOW_SQUALLS_MAX_HDR_CAP;
  u[6] = SNOW_SQUALLS_MAX_RANGE_M;
  u[7] = dayFactor;
  // vec4 2: camH, radiusM, sunElevRad, squallCount
  u[8] = view.h;
  u[9] = ring.radiusM;
  u[10] = sunElevRad;
  u[11] = scratch.squallCount;
  // vec4 3: snowTint.rgb, windShearOverride
  u[12] = tintR;
  u[13] = tintG;
  u[14] = tintB;
  u[15] = windShearOverride;

  const inst = scratch.instances;
  const count = scratch.squallCount;
  for (let i = 0; i < count; i++) {
    const s = scratch.squalls[i];
    if (!s) continue;
    const base = i * SNOW_SQUALLS_INSTANCE_FLOATS;
    inst[base + 0] = wrapDeltaS(camS, s.worldS, circ);
    inst[base + 1] = s.worldU - view.u;
    inst[base + 2] = s.baseH;
    inst[base + 3] = s.halfWidthM;
    inst[base + 4] = s.heightM;
    inst[base + 5] = windShearOverride >= 0 ? windShearOverride : s.slant;
    inst[base + 6] = s.phase;
    inst[base + 7] = s.fallSpeed;
  }

  res.active = true;
  res.reason = 'active';
  res.squallCount = count;
  return res;
}
