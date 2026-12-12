// Deterministic wrap-safe volcanic caldera vent / fissure grid & zero-allocation instance packing
// for Volcanic Caldera Magma-Fissure & Vent Glow (`?flags=caldera-glow`, order 392 = PASS_ORDER.clouds + 82).
// Generator-gated (`'volcanic-rich'` on `volcanic-caldera-v1`, `'fissure-selective'` on
// `basalt-columns-v1`/`canyon-rift-v1`, strict 0-draw `'non-volcanic'` skip elsewhere),
// twilight/night intensity boost (`sunElevRad <= 0.25`, strict 0-draw `'high-noon'` skip above),
// warm-frame 0-probe cache, strict O'Neill Option B glass window-strip exclusion (even `6` & odd `3`
// bands, 1.5% margin), WCAG-calm 0.48 HDR cap, and exact 0-byte `reducedMotion` freeze.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';

/** Feature flag enabling the volcanic caldera magma-fissure glow pass (`?flags=caldera-glow`). */
export const CALDERA_GLOW_FLAG = 'caldera-glow';

/** Unused post-cloud pass order (`392`, strictly after `langmuir-foam` `391` and before `post` `400`). */
export const CALDERA_GLOW_PASS_ORDER = PASS_ORDER.clouds + 82;

export const CALDERA_GLOW_CELL_M = 72;
export const CALDERA_GLOW_GRID_RADIUS = 8; // 17x17 cells => +-576 m range
export const CALDERA_GLOW_MAX_RANGE_M = CALDERA_GLOW_CELL_M * CALDERA_GLOW_GRID_RADIUS; // 576 m
export const CALDERA_GLOW_MAX_VENTS_HIGH = 64;
export const CALDERA_GLOW_MAX_VENTS_LOW = 32;
export const CALDERA_GLOW_MAX_SUN_ELEV_RAD = 0.25;
export const CALDERA_GLOW_MAX_HDR_CAP = 0.48;
export const CALDERA_GLOW_ONEILL_MARGIN_FRAC = 0.015;

/** Uniform buffer size: 4 x vec4<f32> = 16 floats = 64 bytes (16-byte aligned). */
export const CALDERA_GLOW_UNIFORM_FLOATS = 16;
export const CALDERA_GLOW_UNIFORM_BYTES = CALDERA_GLOW_UNIFORM_FLOATS * 4;

/** Per-vent storage stride: 2 x vec4<f32> = 8 floats = 32 bytes. */
export const CALDERA_GLOW_INSTANCE_FLOATS = 8;
export const CALDERA_GLOW_INSTANCE_BYTES = CALDERA_GLOW_INSTANCE_FLOATS * 4;
export const CALDERA_GLOW_STORAGE_FLOATS =
  CALDERA_GLOW_MAX_VENTS_HIGH * CALDERA_GLOW_INSTANCE_FLOATS;
export const CALDERA_GLOW_STORAGE_BYTES = CALDERA_GLOW_STORAGE_FLOATS * 4;

export type CalderaGlowBiomeMode = 'volcanic-rich' | 'fissure-selective' | 'non-volcanic';

export type CalderaGlowSkipReason =
  | 'active'
  | 'uninitialized'
  | 'disabled'
  | 'non-volcanic'
  | 'high-noon'
  | 'wrecked'
  | 'no-vents'
  | 'zero-viewport';

export type CalderaGlowHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface CalderaGlowViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface CalderaGlowDebugOverride {
  /** Override solar elevation (rad); `> 0.25` triggers `high-noon` skip. */
  readonly sunElevRad?: number;
  /** Override overall glow strength `[0, 1]`. */
  readonly glowGain?: number;
  /** Override generator biome classification for deterministic tests. */
  readonly biomeMode?: CalderaGlowBiomeMode;
}

export interface CalderaGlowPackResult {
  active: boolean;
  reason: CalderaGlowSkipReason;
  biomeMode: CalderaGlowBiomeMode;
  ventCount: number;
  glowGain: number;
  sunElevRad: number;
  cacheHit: boolean;
  probes: number;
}

interface CachedVent {
  worldS: number;
  worldU: number;
  baseH: number;
  halfWidthM: number;
  heightM: number;
  heatCore: number;
  phase: number;
  pulseHz: number;
}

export interface CalderaGlowScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly vents: CachedVent[];
  readonly cellCache: BoundedCellCache<CachedVent>;
  readonly result: CalderaGlowPackResult;
  ventCount: number;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingWidth: number;
  cachedRingBands: number;
  cachedGenerator: string;
  cachedBiomeMode: CalderaGlowBiomeMode;
  cachedCap: number;
  cachedSampler: CalderaGlowHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  hasCache: boolean;
}

// Precomputed concentric outward cell offsets sorted by Euclidean cell distance so
// even when capped at 64/32 vents the nearest vents in every direction are selected evenly.
interface CellOffset {
  readonly ds: number;
  readonly du: number;
}

const CONCENTRIC_OFFSETS: readonly CellOffset[] = (() => {
  const list: Array<CellOffset & { readonly r2: number }> = [];
  for (let du = -CALDERA_GLOW_GRID_RADIUS; du <= CALDERA_GLOW_GRID_RADIUS; du++) {
    for (let ds = -CALDERA_GLOW_GRID_RADIUS; ds <= CALDERA_GLOW_GRID_RADIUS; ds++) {
      const r2 = ds * ds + du * du;
      if (r2 <= CALDERA_GLOW_GRID_RADIUS * CALDERA_GLOW_GRID_RADIUS + 1) {
        list.push({ ds, du, r2 });
      }
    }
  }
  list.sort((a, b) => a.r2 - b.r2 || a.ds - b.ds || a.du - b.du);
  return list.map(({ ds, du }) => ({ ds, du }));
})();

export function createCalderaGlowScratch(): CalderaGlowScratch {
  const vents: CachedVent[] = [];
  for (let i = 0; i < CALDERA_GLOW_MAX_VENTS_HIGH; i++) {
    vents.push({
      worldS: 0,
      worldU: 0,
      baseH: 0,
      halfWidthM: 18,
      heightM: 14,
      heatCore: 0.7,
      phase: 0,
      pulseHz: 0.2,
    });
  }
  return {
    uniforms: new Float32Array(CALDERA_GLOW_UNIFORM_FLOATS),
    instances: new Float32Array(CALDERA_GLOW_STORAGE_FLOATS),
    light: createLightSample(),
    vents,
    cellCache: new BoundedCellCache<CachedVent>(),
    result: {
      active: false,
      reason: 'uninitialized',
      biomeMode: 'non-volcanic',
      ventCount: 0,
      glowGain: 0,
      sunElevRad: 0,
      cacheHit: false,
      probes: 0,
    },
    ventCount: 0,
    cachedRingSeed: 0n,
    cachedRingCirc: 0,
    cachedRingWidth: 0,
    cachedRingBands: 0,
    cachedGenerator: '',
    cachedBiomeMode: 'non-volcanic',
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

function wrapDeltaS(fromS: number, toS: number, circM: number): number {
  let d = toS - fromS;
  if (circM > 0) {
    d = floorMod(d + circM * 0.5, circM) - circM * 0.5;
  }
  return d;
}

function isWreckedRing(ring: Readonly<RingSpec>): boolean {
  const rec = ring as Readonly<RingSpec> & {
    readonly condition?: unknown;
    readonly wrecked?: unknown;
  };
  return (
    (typeof rec.condition === 'string' && rec.condition.trim().toLowerCase() === 'wrecked') ||
    rec.wrecked === true
  );
}

/**
 * Overflow-safe wrapped circumferential camera coordinate `s` on `[0, circumferenceM)`.
 * Avoids `ts0 * TILE_BASE_M` float overflow even at extreme `ts0 = 1e305`.
 */
export function wrapCalderaGlowAbsS(
  pos: { readonly ts0: number; readonly s: number },
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tsMod = floorMod(ts0, circumferenceM);
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const base = floorMod(tsMod * tileMod, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const wrapped = floorMod(base + sMod, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Normalizes O'Neill Option B land/window strip pair count across explicit `bands`
 * (even `6 -> 3`, odd `3 -> 3`, capped `<= 12`) and defaulted `generator: 'oneill-banded-v1'` (`-> 3`).
 */
export function calderaGlowOneillBandPairCount(ring: Readonly<RingSpec>): number {
  if (!isCappedCylinder(ring)) return 0;
  const base = windowBandPairCount(ring);
  if (Number.isFinite(base) && base > 0) {
    return Math.min(12, Math.floor(base));
  }
  const bands = ring.bands;
  if (typeof bands === 'number' && Number.isFinite(bands) && bands >= 2) {
    const pairs = bands >= 4 && bands % 2 === 0 ? bands / 2 : bands;
    return Math.min(12, Math.max(1, Math.floor(pairs)));
  }
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (bands === undefined && gen === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

export function resolveCalderaGeneratorId(ring: Readonly<RingSpec>): string {
  const rec = ring as Readonly<RingSpec> & {
    readonly generator?: unknown;
    readonly terrain?: { readonly generator?: unknown };
  };
  if (typeof rec.generator === 'string' && rec.generator.length > 0) {
    return rec.generator;
  }
  if (typeof rec.terrain?.generator === 'string' && rec.terrain.generator.length > 0) {
    return rec.terrain.generator;
  }
  return 'ring-v1';
}

/**
 * Classifies volcanic caldera eligibility from the ring's active world generator:
 * - `'volcanic-rich'` on `volcanic-caldera-v1`
 * - `'fissure-selective'` on `basalt-columns-v1` and `canyon-rift-v1`
 * - `'non-volcanic'` (strict 0-draw skip) on all other generators (`glacial-icecap-v1`,
 *   `coral-atoll-v1`, `salt-flats-v1`, `desert-dunes-v1`, `ring-v1`, etc.).
 */
export function classifyCalderaGlowBiome(ring: Readonly<RingSpec>): CalderaGlowBiomeMode {
  const gen = resolveCalderaGeneratorId(ring);
  if (gen === 'volcanic-caldera-v1') return 'volcanic-rich';
  if (gen === 'basalt-columns-v1' || gen === 'canyon-rift-v1') return 'fissure-selective';
  return 'non-volcanic';
}

/**
 * Strict O'Neill Option B glass window-strip exclusion normalizing even (`6`) & odd (`3`) bands
 * via `windowBandPairCount(ring)` and checking center + `±halfWidthM` edges with a `1.5%` strip margin.
 */
export function isCalderaGlowInOneillWindow(
  ring: Readonly<RingSpec>,
  worldSM: number,
  halfWidthM = 0,
): boolean {
  const pairs = calderaGlowOneillBandPairCount(ring);
  if (pairs <= 0 || !(ring.circumferenceM > 0)) return false;
  const circ = ring.circumferenceM;
  const marginM = (CALDERA_GLOW_ONEILL_MARGIN_FRAC / pairs) * circ;
  const padM = Math.max(0, halfWidthM) + marginM;
  const useHelper = windowBandPairCount(ring) > 0;
  const check = (sNorm: number): boolean =>
    useHelper ? isOneillWindowStrip(ring, sNorm) : floorMod(sNorm * pairs, 1) >= 0.5;

  const sCenter = floorMod(worldSM / circ, 1);
  if (check(sCenter)) return true;
  const sMinus = floorMod((worldSM - padM) / circ, 1);
  if (check(sMinus)) return true;
  const sPlus = floorMod((worldSM + padM) / circ, 1);
  if (check(sPlus)) return true;
  return false;
}

function probeHeight(
  sampler: CalderaGlowHeightSampler,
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
 * Packs volcanic caldera magma-fissure & vent glow uniforms + visible vent instances into
 * `scratch.uniforms` and `scratch.instances` with zero per-frame heap allocations.
 */
export function packCalderaGlowInto(
  ring: Readonly<RingSpec>,
  view: CalderaGlowViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  qualityHigh: boolean,
  heightSampler: CalderaGlowHeightSampler | null,
  override: CalderaGlowDebugOverride | null,
  scratch: CalderaGlowScratch,
  cylinderSources: boolean,
): CalderaGlowPackResult {
  const res = scratch.result;
  res.active = false;
  res.ventCount = 0;
  res.glowGain = 0;
  res.sunElevRad = 0;
  res.cacheHit = false;
  res.probes = 0;

  const genId = ring ? resolveCalderaGeneratorId(ring) : 'ring-v1';
  const biomeMode = override?.biomeMode ?? (ring ? classifyCalderaGlowBiome(ring) : 'non-volcanic');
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
  if (biomeMode === 'non-volcanic') {
    res.reason = 'non-volcanic';
    return res;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const camS = wrapCalderaGlowAbsS(view, ring.circumferenceM);

  // Evaluate solar elevation for dusk / twilight / night intensity boost (0-draw at high noon).
  let sunElevRad = 0;
  if (override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)) {
    sunElevRad = clamp(override.sunElevRad, -Math.PI * 0.5, Math.PI * 0.5);
  } else {
    frameLightAtInto(
      ring,
      camS,
      view.u,
      reducedMotion ? 0 : safeTime,
      scratch.light,
      cylinderSources,
    );
    const sz = clamp(scratch.light.sunDirLocal[2], -1, 1);
    sunElevRad = Math.asin(sz);
  }
  res.sunElevRad = sunElevRad;

  if (sunElevRad > CALDERA_GLOW_MAX_SUN_ELEV_RAD) {
    res.reason = 'high-noon';
    return res;
  }

  // Smooth twilight & night intensity boost: 0 at sunElev = +0.25 -> full 1.0 at <= -0.08 rad.
  const twilightFactor = smoothstep(-CALDERA_GLOW_MAX_SUN_ELEV_RAD, 0.08, -sunElevRad);
  const biomeScale = biomeMode === 'volcanic-rich' ? 1.0 : 0.78;
  const glowGain =
    override?.glowGain !== undefined && Number.isFinite(override.glowGain)
      ? clamp(override.glowGain, 0, 1)
      : clamp((0.28 + 0.72 * twilightFactor) * biomeScale, 0, 1);
  res.glowGain = glowGain;
  if (glowGain <= 1e-4) {
    res.reason = 'high-noon';
    return res;
  }

  const sampler = heightSampler ?? syntheticHeightAt;
  const cap = qualityHigh ? CALDERA_GLOW_MAX_VENTS_HIGH : CALDERA_GLOW_MAX_VENTS_LOW;
  const bands = calderaGlowOneillBandPairCount(ring);
  const cellS = Math.floor(camS / CALDERA_GLOW_CELL_M);
  const cellU = Math.floor(view.u / CALDERA_GLOW_CELL_M);
  const circ = ring.circumferenceM;
  const totalCellsS = Math.max(1, Math.round(circ / CALDERA_GLOW_CELL_M));
  const halfW = Math.max(CALDERA_GLOW_CELL_M, ring.widthM * 0.5 - CALDERA_GLOW_CELL_M);
  const seedLow =
    typeof ring.seed === 'bigint'
      ? Number(ring.seed & 0xffffffffn)
      : typeof ring.seed === 'number' && Number.isFinite(ring.seed)
        ? Math.floor(ring.seed) >>> 0
        : 0x51a7f319;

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
    const minH = biomeMode === 'volcanic-rich' ? 6 : 12;
    const selectChance = biomeMode === 'volcanic-rich' ? 0.56 : 0.34;
    const minRelief = biomeMode === 'volcanic-rich' ? 1.5 : 4.0;
    const probeStep = 18;
    const mutableRing = ring as RingSpec;
    const cellCache = scratch.cellCache;
    const wrappedCenterS = floorMod(cellS, totalCellsS);
    cellCache.ensureScope(
      ring,
      ring.seed,
      circ,
      ring.widthM,
      ring.ends ?? '',
      bands,
      genId,
      sampler,
      CALDERA_GLOW_CELL_M,
      biomeMode === 'volcanic-rich' ? 1 : 2,
      halfW,
      wrappedCenterS,
      cellU,
      totalCellsS,
    );

    for (let i = 0; i < CONCENTRIC_OFFSETS.length && count < cap; i++) {
      const off = CONCENTRIC_OFFSETS[i];
      if (!off) continue;
      const gS = floorMod(cellS + off.ds, totalCellsS);
      const gU = cellU + off.du;

      const uCenter = (gU + 0.5) * CALDERA_GLOW_CELL_M;
      if (Math.abs(uCenter) > halfW) continue;

      const cacheKey = cellCache.keyFor(gS, gU, totalCellsS);
      let cellEntry = cacheKey !== null ? cellCache.get(cacheKey) : undefined;

      if (cellEntry === undefined) {
        cellEntry = null;
        const h0 = hash2u(gS, gU, seedLow);
        if (h0 <= selectChance) {
          const jS = (hash2u(gS + 17, gU - 31, seedLow ^ 0x9e3779b9) - 0.5) * 0.72;
          const jU = (hash2u(gS - 43, gU + 29, seedLow ^ 0x7f4a7c15) - 0.5) * 0.72;
          const worldS = floorMod((gS + 0.5 + jS) * CALDERA_GLOW_CELL_M, circ);
          const worldU = clamp(uCenter + jU * CALDERA_GLOW_CELL_M, -halfW, halfW);

          const sizeHash = hash2u(gS + 73, gU + 19, seedLow ^ 0x243f6a88);
          const halfWidthM = 9 + sizeHash * 15; // 18..48 m fissure width

          // Pre-probe O'Neill Option B glass window-strip exclusion (even 6 & odd 3 bands, 1.5% margin).
          if (bands <= 0 || !isCalderaGlowInOneillWindow(ring, worldS, halfWidthM)) {
            const hC = probeHeight(sampler, mutableRing, worldS, worldU);
            probes++;
            if (Number.isFinite(hC) && hC >= minH) {
              // 4-point cross probe to confirm crater floor / volcanic fissure relief & reject flat plains.
              const hP = probeHeight(sampler, mutableRing, worldS + probeStep, worldU);
              const hM = probeHeight(sampler, mutableRing, worldS - probeStep, worldU);
              const hU1 = probeHeight(sampler, mutableRing, worldS, worldU + probeStep);
              const hU2 = probeHeight(sampler, mutableRing, worldS, worldU - probeStep);
              probes += 4;
              const maxNeighbor = Math.max(hP, hM, hU1, hU2);
              const minNeighbor = Math.min(hP, hM, hU1, hU2);
              const relief = maxNeighbor - minNeighbor;
              // Accept vents in rocky volcanic relief OR recessed crater bowls (neighbors >= center).
              const concavity = 0.25 * (hP + hM + hU1 + hU2) - hC;
              if (relief >= minRelief || concavity >= 0.75) {
                const hPhase = hash2u(gS - 11, gU + 67, seedLow ^ 0x85ebca6b);
                const hHeat = hash2u(gS + 97, gU - 53, seedLow ^ 0xc2b2ae35);
                cellEntry = {
                  worldS,
                  worldU,
                  baseH: hC + 1.4 + hHeat * 1.8,
                  halfWidthM,
                  heightM: 11 + sizeHash * 15, // 11..26 m glowing heat bloom
                  heatCore: clamp(0.62 + hHeat * 0.38 + Math.max(0, concavity) * 0.02, 0.55, 1.0),
                  phase: hPhase * Math.PI * 2,
                  // WCAG 2.3.1 calm geothermal breathing frequency: 0.12..0.28 Hz (well below 3 Hz).
                  pulseHz: 0.12 + hHeat * 0.16,
                };
              }
            }
          }
        }
        if (cacheKey !== null) {
          cellCache.set(cacheKey, cellEntry);
        }
      }

      if (cellEntry === null) continue;

      const vent = scratch.vents[count];
      if (!vent) break;
      vent.worldS = cellEntry.worldS;
      vent.worldU = cellEntry.worldU;
      vent.baseH = cellEntry.baseH;
      vent.halfWidthM = cellEntry.halfWidthM;
      vent.heightM = cellEntry.heightM;
      vent.heatCore = cellEntry.heatCore;
      vent.phase = cellEntry.phase;
      vent.pulseHz = cellEntry.pulseHz;
      count++;
    }

    scratch.ventCount = count;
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
  if (scratch.ventCount <= 0) {
    res.reason = 'no-vents';
    return res;
  }

  // Left-handed Arcward camera horizontal right vector: (-sin(yaw), cos(yaw), 0).
  const camRightX = -Math.sin(view.yaw);
  const camRightY = Math.cos(view.yaw);
  const animTimeS = reducedMotion ? 0 : floorMod(safeTime, 3600);
  const motionScale = reducedMotion ? 0 : 1;

  // Pack 64-byte uniform block (4 x vec4<f32>).
  const u = scratch.uniforms;
  // vec4 0: camRight.xy, animTimeS, motionScale
  u[0] = camRightX;
  u[1] = camRightY;
  u[2] = animTimeS;
  u[3] = motionScale;
  // vec4 1: glowGain, maxHdr, maxRangeM, twilightFactor
  u[4] = glowGain;
  u[5] = CALDERA_GLOW_MAX_HDR_CAP;
  u[6] = CALDERA_GLOW_MAX_RANGE_M;
  u[7] = twilightFactor;
  // vec4 2: camH, radiusM, sunElevRad, ventCount
  u[8] = view.h;
  u[9] = ring.radiusM;
  u[10] = sunElevRad;
  u[11] = scratch.ventCount;
  // vec4 3: coreWarmth (r,g,b), reserved
  u[12] = 1.0;
  u[13] = 0.62;
  u[14] = 0.22;
  u[15] = 0;

  // Pack camera-relative vent instances (32 bytes = 8 floats each) with zero allocations.
  const inst = scratch.instances;
  const count = scratch.ventCount;
  for (let i = 0; i < count; i++) {
    const v = scratch.vents[i];
    if (!v) continue;
    const base = i * CALDERA_GLOW_INSTANCE_FLOATS;
    inst[base + 0] = wrapDeltaS(camS, v.worldS, circ);
    inst[base + 1] = v.worldU - view.u;
    inst[base + 2] = v.baseH;
    inst[base + 3] = v.halfWidthM;
    inst[base + 4] = v.heightM;
    inst[base + 5] = v.heatCore;
    inst[base + 6] = v.phase;
    inst[base + 7] = v.pulseHz;
  }

  res.active = true;
  res.reason = 'active';
  res.ventCount = count;
  return res;
}
