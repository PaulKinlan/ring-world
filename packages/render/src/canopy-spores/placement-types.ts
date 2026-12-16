// Constants, scratch types, O'Neill window-strip exclusion, and deterministic math helpers for canopy-spores.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag enabling woodland golden pollen & dusk forest spores (`?flags=canopy-spores`). */
export const CANOPY_SPORES_FLAG = 'canopy-spores';

/** Unused post-cloud pass order (`399`, strictly before `post` `400`). */
export const CANOPY_SPORES_PASS_ORDER = PASS_ORDER.clouds + 89;

export const CANOPY_SPORES_CELL_M = 48;
export const CANOPY_SPORES_GRID_RADIUS = 7; // 15x15 cells => +-336 m range
export const CANOPY_SPORES_MAX_RANGE_M = CANOPY_SPORES_CELL_M * CANOPY_SPORES_GRID_RADIUS; // 336 m
export const CANOPY_SPORES_MAX_HIGH = 128;
export const CANOPY_SPORES_MAX_LOW = 64;
export const CANOPY_SPORES_MIN_WOODLAND_H_M = 5;
export const CANOPY_SPORES_MAX_WOODLAND_H_M = 360;
export const CANOPY_SPORES_MAX_AGL_M = 120;
export const CANOPY_SPORES_MIN_SUN_ELEV_RAD = -0.18;
export const CANOPY_SPORES_MIN_AIR_DENSITY = 0.02;
export const CANOPY_SPORES_MAX_HDR_CAP = 0.38;
export const CANOPY_SPORES_ONEILL_MARGIN_FRAC = 0.015;

/** Uniform buffer size: 5 x vec4<f32> = 20 floats = 80 bytes (16-byte aligned). */
export const CANOPY_SPORES_UNIFORM_FLOATS = 20;
export const CANOPY_SPORES_UNIFORM_BYTES = CANOPY_SPORES_UNIFORM_FLOATS * 4;

/** Per-spore storage stride: 2 x vec4<f32> = 8 floats = 32 bytes. */
export const CANOPY_SPORES_INSTANCE_FLOATS = 8;
export const CANOPY_SPORES_INSTANCE_BYTES = CANOPY_SPORES_INSTANCE_FLOATS * 4;
export const CANOPY_SPORES_STORAGE_FLOATS = CANOPY_SPORES_MAX_HIGH * CANOPY_SPORES_INSTANCE_FLOATS;
export const CANOPY_SPORES_STORAGE_BYTES = CANOPY_SPORES_STORAGE_FLOATS * 4;

export type CanopySporesBiomeMode = 'lush-rich' | 'woodland' | 'barren-skip';

export type CanopySporesSkipReason =
  | 'active'
  | 'uninitialized'
  | 'disabled'
  | 'barren-skip'
  | 'deep-night'
  | 'vacuum'
  | 'wrecked'
  | 'high-altitude'
  | 'no-woodland'
  | 'zero-viewport';

export type CanopySporesHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface CanopySporesViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface CanopySporesDebugOverride {
  /** Override solar elevation (rad); `< -0.18` triggers `deep-night` skip. */
  readonly sunElevRad?: number;
  /** Override overall glow/density multiplier `[0, 1]`. */
  readonly glowGain?: number;
  /** Override generator biome classification for deterministic tests. */
  readonly biomeMode?: CanopySporesBiomeMode;
}

export interface CanopySporesPackResult {
  active: boolean;
  reason: CanopySporesSkipReason;
  biomeMode: CanopySporesBiomeMode;
  sporeCount: number;
  duskBlend: number;
  sunElevRad: number;
  camAglM: number;
  cacheHit: boolean;
  probes: number;
}

interface CachedSpore {
  worldS: number;
  worldU: number;
  baseH: number;
  radiusM: number;
  driftAmpM: number;
  phase: number;
  driftHz: number;
  speciesMix: number;
}

export interface CanopySporesScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly spores: CachedSpore[];
  readonly result: CanopySporesPackResult;
  sporeCount: number;
  cachedGroundH: number;
  cachedAglRingSeed: bigint;
  cachedAglCirc: number;
  cachedAglGenerator: string;
  cachedAglSampler: CanopySporesHeightSampler | null;
  cachedAglCellS: number;
  cachedAglCellU: number;
  hasAglCache: boolean;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingWidth: number;
  cachedRingBands: number;
  cachedGenerator: string;
  cachedBiomeMode: CanopySporesBiomeMode;
  cachedCap: number;
  cachedSampler: CanopySporesHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  hasCache: boolean;
}

const LUSH_RICH_GENERATORS = new Set<string>([
  'cloud-forest-v1',
  'terraced-garden-v1',
  'karst-towers-v1',
  'braided-delta-v1',
]);

const BARREN_SKIP_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'salt-flats-v1',
  'glacial-icecap-v1',
  'volcanic-caldera-v1',
]);

interface CellOffset {
  readonly ds: number;
  readonly du: number;
}

export const CONCENTRIC_OFFSETS: readonly CellOffset[] = (() => {
  const list: Array<CellOffset & { readonly r2: number }> = [];
  for (let du = -CANOPY_SPORES_GRID_RADIUS; du <= CANOPY_SPORES_GRID_RADIUS; du++) {
    for (let ds = -CANOPY_SPORES_GRID_RADIUS; ds <= CANOPY_SPORES_GRID_RADIUS; ds++) {
      const r2 = ds * ds + du * du;
      if (r2 <= CANOPY_SPORES_GRID_RADIUS * CANOPY_SPORES_GRID_RADIUS + 1) {
        list.push({ ds, du, r2 });
      }
    }
  }
  list.sort((a, b) => a.r2 - b.r2 || a.ds - b.ds || a.du - b.du);
  return list.map(({ ds, du }) => ({ ds, du }));
})();

export function createCanopySporesScratch(): CanopySporesScratch {
  const spores: CachedSpore[] = [];
  for (let i = 0; i < CANOPY_SPORES_MAX_HIGH; i++) {
    spores.push({
      worldS: 0,
      worldU: 0,
      baseH: 10,
      radiusM: 0.45,
      driftAmpM: 2.0,
      phase: 0,
      driftHz: 0.14,
      speciesMix: 0.5,
    });
  }
  return {
    uniforms: new Float32Array(CANOPY_SPORES_UNIFORM_FLOATS),
    instances: new Float32Array(CANOPY_SPORES_STORAGE_FLOATS),
    light: createLightSample(),
    spores,
    result: {
      active: false,
      reason: 'uninitialized',
      biomeMode: 'barren-skip',
      sporeCount: 0,
      duskBlend: 0,
      sunElevRad: 0,
      camAglM: 0,
      cacheHit: false,
      probes: 0,
    },
    sporeCount: 0,
    cachedGroundH: 0,
    cachedAglRingSeed: 0n,
    cachedAglCirc: 0,
    cachedAglGenerator: '',
    cachedAglSampler: null,
    cachedAglCellS: Number.NaN,
    cachedAglCellU: Number.NaN,
    hasAglCache: false,
    cachedRingSeed: 0n,
    cachedRingCirc: 0,
    cachedRingWidth: 0,
    cachedRingBands: 0,
    cachedGenerator: '',
    cachedBiomeMode: 'barren-skip',
    cachedCap: 0,
    cachedSampler: null,
    cachedCellS: Number.NaN,
    cachedCellU: Number.NaN,
    hasCache: false,
  };
}

export function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v === 0 ? 0 : v;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function hash2u(ix: number, iy: number, seedLow: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seedLow, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function wrapDeltaS(fromS: number, toS: number, circM: number): number {
  let d = toS - fromS;
  if (circM > 0) {
    d = floorMod(d + circM * 0.5, circM) - circM * 0.5;
  }
  return d;
}

/**
 * Overflow-safe wrapped circumferential position `floorMod(ts0 * TILE_BASE_M + s, circM)`.
 * Preserves exact IEEE-754 parity on finite ranges (including 1 AU rings) while staying
 * finite when `ts0 * TILE_BASE_M` would overflow `float64` (e.g. `ts0 = 1e305`).
 */
export function wrapCanopySporesAbsS(pos: Pick<RingPos, 'ts0' | 's'>, circM: number): number {
  if (!Number.isFinite(circM) || !(circM > 0)) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tileRem = floorMod(TILE_BASE_M, circM);
  const ts0Rem = floorMod(ts0, circM);
  const sRem = floorMod(s, circM);
  const wrapped = floorMod(ts0Rem * tileRem + sRem, circM);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
}

export function isWreckedRing(ring: Readonly<RingSpec>): boolean {
  const rec = ring as Readonly<RingSpec> & {
    readonly condition?: unknown;
    readonly wrecked?: unknown;
  };
  return (
    (typeof rec.condition === 'string' && rec.condition.trim().toLowerCase() === 'wrecked') ||
    rec.wrecked === true
  );
}

export function resolveCanopySporesGeneratorId(ring: Readonly<RingSpec>): string {
  const rec = ring as Readonly<RingSpec> & {
    readonly generator?: unknown;
    readonly terrain?: { readonly generator?: unknown };
  };
  if (typeof rec.generator === 'string') {
    const norm = rec.generator.trim().toLowerCase();
    if (norm.length > 0) return norm;
  }
  if (typeof rec.terrain?.generator === 'string') {
    const norm = rec.terrain.generator.trim().toLowerCase();
    if (norm.length > 0) return norm;
  }
  return 'ring-v1';
}

/**
 * Classifies woodland canopy pollen/spore eligibility from the ring's active world generator:
 * - `'lush-rich'` on `cloud-forest-v1`, `terraced-garden-v1`, `karst-towers-v1`, `braided-delta-v1`
 * - `'barren-skip'` (strict 0-draw skip) on `desert-dunes-v1`, `salt-flats-v1`,
 *   `glacial-icecap-v1`, `volcanic-caldera-v1`
 * - `'woodland'` on `ring-v1`, `oneill-banded-v1`, `archipelago-v1`, `alpine-fjord-v1`, etc.
 */
export function classifyCanopySporesBiome(ring: Readonly<RingSpec>): CanopySporesBiomeMode {
  const gen = resolveCanopySporesGeneratorId(ring);
  if (LUSH_RICH_GENERATORS.has(gen)) return 'lush-rich';
  if (BARREN_SKIP_GENERATORS.has(gen)) return 'barren-skip';
  return 'woodland';
}

/**
 * Strict O'Neill Option B glass window-strip exclusion normalizing even (`6`) & odd (`3`) bands
 * via `windowBandPairCount(ring)` and checking center + `±padM` edges with a `1.5%` strip margin.
 */
export function isCanopySporesInOneillWindow(
  ring: Readonly<RingSpec>,
  worldSM: number,
  driftMarginM = 0,
): boolean {
  const pairs = windowBandPairCount(ring);
  const circ = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(circ) || !(circ > 0) || !Number.isFinite(worldSM)) {
    return false;
  }
  const marginM = (CANOPY_SPORES_ONEILL_MARGIN_FRAC / pairs) * circ;
  const safeDrift = Number.isFinite(driftMarginM) && driftMarginM > 0 ? driftMarginM : 0;
  const padM = safeDrift + marginM;

  const sCenter = floorMod(worldSM / circ, 1);
  if (isOneillWindowStrip(ring, sCenter)) return true;
  const sMinus = floorMod((worldSM - padM) / circ, 1);
  if (isOneillWindowStrip(ring, sMinus)) return true;
  const sPlus = floorMod((worldSM + padM) / circ, 1);
  if (isOneillWindowStrip(ring, sPlus)) return true;
  return false;
}

export function probeHeight(
  sampler: CanopySporesHeightSampler,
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
