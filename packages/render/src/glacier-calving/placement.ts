// Deterministic tidewater glacier ice-cliff calving mist & brash-ice plumes placement
// (`?flags=glacier-calving`, unused order 373 = PASS_ORDER.clouds + 63).
// Wrap-safe 52 m coastal ice-cliff grid with warm-frame 0-probe per-cell cache, zero per-frame
// allocations, generator-aware gating (rich on glacial-icecap-v1 & alpine-fjord-v1, strict 0-draw
// non-glacial skip on desert-dunes-v1 / coral-atoll-v1 / mesa-buttes-v1 / volcanic-caldera-v1),
// steep coastal ice-cliff detection (-4 m <= h <= +16 m, slope >= 0.35, adjacent cold fjord sea),
// O'Neill Option B glass window-strip exclusion (even 6 & odd 3 bands checked at both cell center
// and jittered anchor), and strict 0-draw fast-skips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createGlacierCalvingWasmViews,
  GC_F32_BASE_Z,
  GC_F32_HEIGHT_M,
  GC_F32_INTENSITY,
  GC_F32_PHASE01,
  GC_F32_SEA_DIR_S,
  GC_F32_SEA_DIR_U,
  GC_F32_SURGE_HZ,
  GC_F32_WIDTH_M,
  GLACIER_CALVING_ANCHOR_PROPS_STRIDE,
  GLACIER_CALVING_WASM_MAX_ANCHORS,
  type GlacierCalvingWasmViews,
  isGlacierCalvingTsFallbackForced,
} from './wasm/runtime.ts';

/** Feature flag gating tidewater glacier calving mist & brash-ice plumes (`?flags=glacier-calving`). */
export const GLACIER_CALVING_FLAG = 'glacier-calving';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 63 = 373` (strictly after `ocean-dolphins` `372`
 * and strictly before `PASS_ORDER.resolve` `800`).
 */
export const GLACIER_CALVING_PASS_ORDER = PASS_ORDER.clouds + 63; // 373

/** Single instanced billboard quad per calving mist plume (`draw(6, visible)`). */
export const GLACIER_CALVING_VERTS_PER_INSTANCE = 6;
/** Maximum visible glacier-calving plumes per frame (`low: 48`, `high: 96`). */
export const GLACIER_CALVING_MAX_INSTANCES = 96;
export const GLACIER_CALVING_LOW_INSTANCES = 48;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const GLACIER_CALVING_INSTANCE_FLOATS = 12;
export const GLACIER_CALVING_INSTANCE_BYTES = GLACIER_CALVING_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const GLACIER_CALVING_UNIFORM_FLOATS = 16;
export const GLACIER_CALVING_UNIFORM_BYTES = GLACIER_CALVING_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which liquid fjord seas & calving mist do not exist. */
export const GLACIER_CALVING_MIN_DENSITY = 0.02;
/** Camera altitude ceiling above which glacier calving plumes fast-skip with 0 draws. */
export const GLACIER_CALVING_MAX_ALTITUDE_M = 1400;
/** Coastal ice-cliff elevation band (metres relative to sea level). */
export const GLACIER_CALVING_MIN_HEIGHT_M = -4.0;
export const GLACIER_CALVING_MAX_HEIGHT_M = 16.0;
/** Minimum coastal ice-cliff slope (`rise / run >= 0.35`). */
export const GLACIER_CALVING_MIN_SLOPE = 0.35;
/** Maximum adjacent neighbor height confirming cold tidewater fjord contact. */
export const GLACIER_CALVING_MAX_WATER_NEIGHBOR_M = 1.5;
/** WCAG-calm premultiplied HDR cap. */
export const GLACIER_CALVING_HDR_CAP = 0.36;
/** Default coastal ice-cliff cell size (m) and grid search radius (`+-12` -> 432 m). */
export const GLACIER_CALVING_CELL_SIZE_M = 36;
export const GLACIER_CALVING_GRID_RADIUS = 12;

const WINDOW_STRIP_MARGIN = 0.015;

const GLACIAL_RICH_GENERATORS = new Set<string>(['glacial-icecap-v1', 'alpine-fjord-v1']);
const NON_GLACIAL_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'coral-atoll-v1',
  'mesa-buttes-v1',
  'volcanic-caldera-v1',
]);

export type GlacierCalvingBiomeMode = 'glacial-rich' | 'selective' | 'non-glacial';

export type GlacierCalvingSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'non-glacial'
  | 'high-altitude'
  | 'no-glaciers'
  | 'zero-viewport';

export interface GlacierCalvingPassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: GlacierCalvingSkipReason;
  usedF16: boolean;
}

export type GlacierCalvingHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultGlacierCalvingHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackGlacierCalvingOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly probeStepM?: number;
  readonly spawnChance?: number;
}

export interface PackGlacierCalvingResult {
  skipReason: GlacierCalvingSkipReason;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function hashCell(seedLo: number, ix: number, iy: number, salt: number): number {
  let h = (seedLo ^ Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ salt) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function seedLowBits(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    return Number(BigInt.asUintN(32, seed ^ (seed >> 19n)));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  return 0x62b4d9a3;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[ -C/2, +C/2 )`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

/** Classifies generator aridity/glacial mode for tidewater glacier calving plumes. */
export function glacierCalvingBiomeMode(
  ring: RingSpec | null | undefined,
): GlacierCalvingBiomeMode {
  const gen = ring?.generator ?? '';
  if (NON_GLACIAL_GENERATORS.has(gen)) return 'non-glacial';
  if (GLACIAL_RICH_GENERATORS.has(gen)) return 'glacial-rich';
  return 'selective';
}

/**
 * True when circumferential coordinate `absSM` falls inside (or within `1.5%` margin of) an
 * O'Neill Option B glass window strip. Handles both even (`6`) and odd (`3`) band counts cleanly.
 */
export function isGlacierCalvingInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
): boolean {
  if (!ring || windowBandPairCount(ring) <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const sNorm = floorMod(absSM, circ) / circ;
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, floorMod(sNorm + WINDOW_STRIP_MARGIN, 1))) return true;
  if (isOneillWindowStrip(ring, floorMod(sNorm - WINDOW_STRIP_MARGIN, 1))) return true;
  return false;
}

/**
 * Evaluates fast-skip gates guaranteeing `0` GPU work and `0` buffer writes when inactive,
 * airless, wrecked, non-glacial (`desert-dunes-v1`, `coral-atoll-v1`, `mesa-buttes-v1`,
 * `volcanic-caldera-v1`), above `1,400 m` altitude, or zero viewport.
 */
export function glacierCalvingSkipReason(
  ring: RingSpec | null | undefined,
  camH: number,
  active = true,
): GlacierCalvingSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= GLACIER_CALVING_MIN_DENSITY) return 'vacuum';
  if (glacierCalvingBiomeMode(ring) === 'non-glacial') return 'non-glacial';
  if (!Number.isFinite(camH) || camH > GLACIER_CALVING_MAX_ALTITUDE_M) return 'high-altitude';
  return 'ok';
}

function evalGlacierSpawnTs(
  v: GlacierCalvingWasmViews,
  seedLo: number,
  isWrap: number,
  iu: number,
  cellCenterS: number,
  cellCenterU: number,
  cellSizeM: number,
  circ: number,
  effectiveSpawn: number,
): boolean {
  if (!Number.isFinite(circ) || circ <= 0) return false;
  if (hashCell(seedLo, isWrap, iu, 0x19a35c7b) > effectiveSpawn) return false;
  const jitS = (hashCell(seedLo, isWrap, iu, 0x2b4e8d13) - 0.5) * cellSizeM * 0.65;
  const jitU = (hashCell(seedLo, isWrap, iu, 0x3d7f2a61) - 0.5) * cellSizeM * 0.65;
  v.candCoordsF64[0] = floorMod(cellCenterS + jitS, circ);
  v.candCoordsF64[1] = cellCenterU + jitU;
  return true;
}

function commitGlacierCliffTs(
  v: GlacierCalvingWasmViews,
  anchorIdx: number,
  seedLo: number,
  isWrap: number,
  iu: number,
  absS: number,
  absU: number,
  h: number,
  hSp: number,
  hSm: number,
  hUp: number,
  hUm: number,
  invTwoStep: number,
  minSlope: number,
  baseIntensity: number,
): boolean {
  if (
    !Number.isFinite(hSp) ||
    !Number.isFinite(hSm) ||
    !Number.isFinite(hUp) ||
    !Number.isFinite(hUm)
  ) {
    return false;
  }
  const minNeighborH = Math.min(hSp, hSm, hUp, hUm);
  if (minNeighborH > GLACIER_CALVING_MAX_WATER_NEIGHBOR_M) return false;

  const gradS = (hSp - hSm) * invTwoStep;
  const gradU = (hUp - hUm) * invTwoStep;
  const slope = Math.hypot(gradS, gradU);
  if (slope < minSlope || slope <= 0) return false;

  const slopeBoost = clamp((slope - minSlope) / 0.65, 0.25, 1.0);
  const pOff = anchorIdx * GLACIER_CALVING_ANCHOR_PROPS_STRIDE;

  v.anchorAbsS[anchorIdx] = absS;
  v.anchorAbsU[anchorIdx] = absU;
  v.anchorProps[pOff + GC_F32_BASE_Z] = Math.max(0.15, h * 0.35);
  v.anchorProps[pOff + GC_F32_INTENSITY] = baseIntensity + 0.28 * slopeBoost;
  v.anchorProps[pOff + GC_F32_SEA_DIR_S] = -gradS / slope;
  v.anchorProps[pOff + GC_F32_SEA_DIR_U] = -gradU / slope;
  v.anchorProps[pOff + GC_F32_HEIGHT_M] = 12 + hashCell(seedLo, isWrap, iu, 0x4f91e2c7) * 26;
  v.anchorProps[pOff + GC_F32_WIDTH_M] = 16 + hashCell(seedLo, isWrap, iu, 0x5c23b84d) * 24;
  v.anchorProps[pOff + GC_F32_SURGE_HZ] = 0.06 + hashCell(seedLo, isWrap, iu, 0x6a7d41e9) * 0.05;
  v.anchorProps[pOff + GC_F32_PHASE01] = hashCell(seedLo, isWrap, iu, 0x7e15c93b);
  return true;
}

function packGlacierAnchorsTs(
  v: GlacierCalvingWasmViews,
  anchorCount: number,
  maxInstances: number,
  camS: number,
  camU: number,
  circ: number,
  maxDistM: number,
  out: Float32Array,
): number {
  if (
    !Number.isFinite(camS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(maxDistM) ||
    maxDistM < 0
  ) {
    return 0;
  }
  const maxDistSq = maxDistM * maxDistM;
  let visible = 0;

  for (let i = 0; i < anchorCount && visible < maxInstances; i++) {
    const absS = v.anchorAbsS[i] ?? 0;
    const absU = v.anchorAbsU[i] ?? 0;
    const ds = wrapDeltaS(absS, camS, circ);
    const du = absU - camU;
    if (ds * ds + du * du > maxDistSq) continue;

    const aOff = i * GLACIER_CALVING_ANCHOR_PROPS_STRIDE;
    const base = visible * GLACIER_CALVING_INSTANCE_FLOATS;
    out[base] = ds;
    out[base + 1] = du;
    out[base + 2] = v.anchorProps[aOff + GC_F32_BASE_Z] ?? 0;
    out[base + 3] = v.anchorProps[aOff + GC_F32_INTENSITY] ?? 0;
    out[base + 4] = v.anchorProps[aOff + GC_F32_SEA_DIR_S] ?? 0;
    out[base + 5] = v.anchorProps[aOff + GC_F32_SEA_DIR_U] ?? 0;
    out[base + 6] = v.anchorProps[aOff + GC_F32_HEIGHT_M] ?? 0;
    out[base + 7] = v.anchorProps[aOff + GC_F32_WIDTH_M] ?? 0;
    out[base + 8] = v.anchorProps[aOff + GC_F32_SURGE_HZ] ?? 0;
    out[base + 9] = v.anchorProps[aOff + GC_F32_PHASE01] ?? 0;
    out[base + 10] = maxDistM;
    out[base + 11] = 0;
    visible++;
  }

  return visible;
}

/** Warm-frame 0-probe cache storing discovered tidewater ice-cliff calving anchors. */
export class GlacierCalvingCellCache {
  #ringRef: RingSpec | null = null;
  #samplerRef: GlacierCalvingHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #probeStepM = 0;
  #spawnChance = 0;
  readonly wasmViews = createGlacierCalvingWasmViews();
  anchorCount = 0;
  readonly syncResult = { cacheHit: false, probes: 0 };

  get usesWasm(): boolean {
    return this.wasmViews.hasWasm && !isGlacierCalvingTsFallbackForced();
  }

  clear(): void {
    this.#ringRef = null;
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.anchorCount = 0;
  }

  sync(
    ring: RingSpec,
    sampler: GlacierCalvingHeightSampler,
    centerCellS: number,
    centerCellU: number,
    cellSizeM: number,
    gridRadius: number,
    probeStepM: number,
    spawnChance: number,
    syncOut?: { cacheHit: boolean; probes: number },
  ): { cacheHit: boolean; probes: number } {
    const outSync = syncOut ?? this.syncResult;
    if (
      this.#ringRef === ring &&
      this.#samplerRef === sampler &&
      this.#centerCellS === centerCellS &&
      this.#centerCellU === centerCellU &&
      this.#cellSizeM === cellSizeM &&
      this.#gridRadius === gridRadius &&
      this.#probeStepM === probeStepM &&
      this.#spawnChance === spawnChance
    ) {
      outSync.cacheHit = true;
      outSync.probes = 0;
      return outSync;
    }

    this.#ringRef = ring;
    this.#samplerRef = sampler;
    this.#centerCellS = centerCellS;
    this.#centerCellU = centerCellU;
    this.#cellSizeM = cellSizeM;
    this.#gridRadius = gridRadius;
    this.#probeStepM = probeStepM;
    this.#spawnChance = spawnChance;
    this.anchorCount = 0;

    const biomeMode = glacierCalvingBiomeMode(ring);
    const effectiveSpawn = biomeMode === 'glacial-rich' ? spawnChance : spawnChance * 0.55;
    const minSlope =
      biomeMode === 'glacial-rich' ? GLACIER_CALVING_MIN_SLOPE : GLACIER_CALVING_MIN_SLOPE + 0.08;
    const baseIntensity = biomeMode === 'glacial-rich' ? 0.72 : 0.56;

    const circ = ring.circumferenceM;
    const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
    const halfWidth = ring.widthM * 0.5 - cellSizeM;
    const seedLo = seedLowBits(ring.seed) | 0;
    const invTwoStep = 1 / (2 * probeStepM);
    const v = this.wasmViews;
    const useWasm = !isGlacierCalvingTsFallbackForced();
    const spawnWasm = useWasm ? v.evalGlacierSpawn : null;
    const commitWasm = useWasm ? v.commitGlacierCliff : null;

    let probes = 0;
    let count = 0;

    for (
      let duCell = -gridRadius;
      duCell <= gridRadius && count < GLACIER_CALVING_WASM_MAX_ANCHORS;
      duCell++
    ) {
      const iu = centerCellU + duCell;
      const cellCenterU = (iu + 0.5) * cellSizeM;
      if (Math.abs(cellCenterU) > halfWidth) continue;

      for (
        let dsCell = -gridRadius;
        dsCell <= gridRadius && count < GLACIER_CALVING_WASM_MAX_ANCHORS;
        dsCell++
      ) {
        const isWrap = floorMod(centerCellS + dsCell, totalCellsS);
        const cellCenterS = (isWrap + 0.5) * cellSizeM;

        // O'Neill Option B glass window-strip exclusion at cell center.
        if (isGlacierCalvingInOneillWindow(ring, cellCenterS)) continue;

        const spawned =
          spawnWasm !== null
            ? spawnWasm(
                seedLo,
                isWrap,
                iu,
                cellCenterS,
                cellCenterU,
                cellSizeM,
                circ,
                effectiveSpawn,
              ) === 1
            : evalGlacierSpawnTs(
                v,
                seedLo,
                isWrap,
                iu,
                cellCenterS,
                cellCenterU,
                cellSizeM,
                circ,
                effectiveSpawn,
              );
        if (!spawned) continue;

        const absS = v.candCoordsF64[0] ?? 0;
        const absU = v.candCoordsF64[1] ?? 0;
        if (Math.abs(absU) > halfWidth) continue;

        // O'Neill Option B glass window-strip exclusion at jittered anchor as well.
        if (isGlacierCalvingInOneillWindow(ring, absS)) continue;

        const h = sampler(ring, absS, absU);
        probes++;
        if (
          !Number.isFinite(h) ||
          h < GLACIER_CALVING_MIN_HEIGHT_M ||
          h > GLACIER_CALVING_MAX_HEIGHT_M
        ) {
          continue;
        }

        const hSp = sampler(ring, floorMod(absS + probeStepM, circ), absU);
        const hSm = sampler(ring, floorMod(absS - probeStepM, circ), absU);
        const hUp = sampler(ring, absS, absU + probeStepM);
        const hUm = sampler(ring, absS, absU - probeStepM);
        probes += 4;

        const accepted =
          commitWasm !== null
            ? commitWasm(
                count,
                seedLo,
                isWrap,
                iu,
                absS,
                absU,
                h,
                hSp,
                hSm,
                hUp,
                hUm,
                invTwoStep,
                minSlope,
                baseIntensity,
              ) === 1
            : commitGlacierCliffTs(
                v,
                count,
                seedLo,
                isWrap,
                iu,
                absS,
                absU,
                h,
                hSp,
                hSm,
                hUp,
                hUm,
                invTwoStep,
                minSlope,
                baseIntensity,
              );
        if (accepted) count++;
      }
    }

    this.anchorCount = count;
    outSync.cacheHit = false;
    outSync.probes = probes;
    return outSync;
  }
}

function writeGlacierPackResult(
  target: PackGlacierCalvingResult | undefined,
  skipReason: GlacierCalvingSkipReason,
  visibleCount: number,
  cacheHit: boolean,
  probesThisFrame: number,
): PackGlacierCalvingResult {
  if (!target) {
    return { skipReason, visibleCount, cacheHit, probesThisFrame };
  }
  target.skipReason = skipReason;
  target.visibleCount = visibleCount;
  target.cacheHit = cacheHit;
  target.probesThisFrame = probesThisFrame;
  return target;
}

/**
 * Packs visible tidewater glacier calving mist plumes into `out` (12 floats / 48 bytes per
 * instance) with zero per-frame allocations on warm frames.
 */
export function packGlacierCalvingInto(
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camH: number,
  active: boolean,
  sampler: GlacierCalvingHeightSampler,
  cache: GlacierCalvingCellCache,
  out: Float32Array,
  opts: PackGlacierCalvingOptions = {},
  resultOut?: PackGlacierCalvingResult,
): PackGlacierCalvingResult {
  const skip = glacierCalvingSkipReason(ring, camH, active);
  if (skip !== 'ok' || !ring) {
    return writeGlacierPackResult(resultOut, skip, 0, false, 0);
  }

  const cellSizeM = opts.cellSizeM ?? GLACIER_CALVING_CELL_SIZE_M;
  const gridRadius = opts.gridRadius ?? GLACIER_CALVING_GRID_RADIUS;
  const probeStepM = opts.probeStepM ?? 24;
  const spawnChance = opts.spawnChance ?? 0.9;
  const maxByBuf = Math.floor(out.length / GLACIER_CALVING_INSTANCE_FLOATS);
  const maxInstances = Math.min(
    maxByBuf,
    opts.maxInstances ?? GLACIER_CALVING_MAX_INSTANCES,
    GLACIER_CALVING_MAX_INSTANCES,
  );
  if (maxInstances <= 0) {
    return writeGlacierPackResult(resultOut, 'uninitialized', 0, false, 0);
  }

  const circ = ring.circumferenceM;
  const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
  const centerCellS = floorMod(Math.floor(camS / cellSizeM), totalCellsS);
  const centerCellU = Math.floor(camU / cellSizeM);

  const synced = cache.sync(
    ring,
    sampler,
    centerCellS,
    centerCellU,
    cellSizeM,
    gridRadius,
    probeStepM,
    spawnChance,
    cache.syncResult,
  );

  const maxDistM = (gridRadius + 0.5) * cellSizeM;
  const v = cache.wasmViews;
  const packWasm = !isGlacierCalvingTsFallbackForced() ? v.packGlacierAnchors : null;
  let visible = 0;
  if (packWasm !== null) {
    visible = packWasm(cache.anchorCount, maxInstances, camS, camU, circ, maxDistM);
    const src = v.out;
    const floatCount = visible * GLACIER_CALVING_INSTANCE_FLOATS;
    for (let i = 0; i < floatCount; i++) {
      out[i] = src[i] ?? 0;
    }
  } else {
    visible = packGlacierAnchorsTs(
      v,
      cache.anchorCount,
      maxInstances,
      camS,
      camU,
      circ,
      maxDistM,
      out,
    );
  }

  if (visible === 0) {
    return writeGlacierPackResult(resultOut, 'no-glaciers', 0, synced.cacheHit, synced.probes);
  }

  return writeGlacierPackResult(resultOut, 'ok', visible, synced.cacheHit, synced.probes);
}
