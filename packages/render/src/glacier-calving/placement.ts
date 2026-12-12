// Deterministic tidewater glacier ice-cliff calving mist & brash-ice plumes placement
// (`?flags=glacier-calving`, unused order 373 = PASS_ORDER.clouds + 63).
// Wrap-safe 36 m coastal ice-cliff grid with warm-frame 0-probe per-cell cache, zero per-frame
// allocations, generator-aware gating (rich on glacial-icecap-v1, alpine-fjord-v1 &
// bioluminescent-fjords-v1, strict 0-draw non-glacial skip on desert-dunes-v1 / coral-atoll-v1 /
// mesa-buttes-v1 / volcanic-caldera-v1), steep coastal ice-cliff detection (-4 m <= h <= +16 m,
// slope >= 0.35, adjacent cold fjord sea), O'Neill Option B glass window-strip exclusion
// (explicit even/odd `bands >= 2` or defaulted `ends: 'caps'` + `generator: 'oneill-banded-v1'`,
// checked at both cell center and jittered anchor), and strict 0-draw fast-skips.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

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

const GLACIAL_RICH_GENERATORS = new Set<string>([
  'glacial-icecap-v1',
  'alpine-fjord-v1',
  'bioluminescent-fjords-v1',
]);
const NON_GLACIAL_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'coral-atoll-v1',
  'mesa-buttes-v1',
  'salt-flats-v1',
  'badlands-hoodoos-v1',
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
  lastUsedF16: boolean;
  lastUploadedBytes: number;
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

interface CachedGlacierAnchor {
  readonly absS: number;
  readonly absU: number;
  readonly baseZ: number;
  readonly seaDirS: number;
  readonly seaDirU: number;
  readonly heightM: number;
  readonly widthM: number;
  readonly surgeRateHz: number;
  readonly intensity: number;
  readonly phase01: number;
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
  const gen = (ring?.generator ?? '').trim().toLowerCase();
  if (NON_GLACIAL_GENERATORS.has(gen)) return 'non-glacial';
  if (GLACIAL_RICH_GENERATORS.has(gen)) return 'glacial-rich';
  return 'selective';
}

/**
 * Returns the number of alternating `(land, window)` band pairs on an O'Neill Option B cylinder:
 * - Open rings (`ends !== 'caps'`) and Option A (`bands <= 1`) return `0`.
 * - Explicit even `bands` (`6 -> 3`, `4 -> 2`, `2 -> 1`) and odd `bands` (`3 -> 3`) normalize cleanly.
 * - Defaulted Option B (`ends === 'caps'` with omitted/non-finite `bands` and
 *   `generator === 'oneill-banded-v1'`) returns `3` (`3L + 3W`).
 */
export function glacierCalvingOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  if (typeof ring.bands === 'number' && Number.isFinite(ring.bands)) {
    const rounded = Math.round(ring.bands);
    if (rounded <= 1) return 0;
    return rounded % 2 === 0 ? rounded / 2 : rounded;
  }
  return (ring.generator ?? '').trim().toLowerCase() === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * True when circumferential coordinate `absSM` falls inside (or within `1.5%` margin of) an
 * O'Neill Option B glass window strip (`bands >= 2` or defaulted `oneill-banded-v1`).
 */
export function isGlacierCalvingInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
): boolean {
  const pairs = glacierCalvingOneillBandPairCount(ring);
  if (!ring || pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0 || !Number.isFinite(absSM)) return false;
  const sNorm = floorMod(absSM, circ) / circ;
  const margin = WINDOW_STRIP_MARGIN / pairs;
  const isStrip = (sn: number): boolean => floorMod(floorMod(sn, 1) * pairs, 1) >= 0.5;
  return isStrip(sNorm) || isStrip(sNorm + margin) || isStrip(sNorm - margin);
}

/**
 * Multi-tile overload checking whether a `RingPos` (`ts0 * TILE_BASE_M + s`) falls in an O'Neill
 * Option B glass window strip.
 */
export function isGlacierCalvingPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: RingPos,
): boolean {
  const rawAbsS = absS(pos);
  if (!Number.isFinite(rawAbsS)) return false;
  return isGlacierCalvingInOneillWindow(ring, rawAbsS);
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

/** Warm-frame 0-probe cache storing discovered tidewater ice-cliff calving anchors. */
export class GlacierCalvingCellCache {
  #ringRef: RingSpec | null = null;
  #ringSeed: bigint | number | undefined = undefined;
  #ringCirc = 0;
  #ringEnds = '';
  #ringBands = -1;
  #ringGen = '';
  #samplerRef: GlacierCalvingHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #probeStepM = 0;
  #spawnChance = 0;
  readonly anchors: CachedGlacierAnchor[] = [];
  readonly #cellMap = new BoundedCellCache<CachedGlacierAnchor>();
  readonly syncResult = { cacheHit: false, probes: 0 };

  clear(): void {
    this.#ringRef = null;
    this.#ringSeed = undefined;
    this.#ringCirc = 0;
    this.#ringEnds = '';
    this.#ringBands = -1;
    this.#ringGen = '';
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.anchors.length = 0;
    this.#cellMap.clear();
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
    const ends = ring.ends ?? '';
    const bands = glacierCalvingOneillBandPairCount(ring);
    const gen = ring.generator ?? '';
    if (
      this.#ringRef === ring &&
      this.#ringSeed === ring.seed &&
      this.#ringCirc === ring.circumferenceM &&
      this.#ringEnds === ends &&
      this.#ringBands === bands &&
      this.#ringGen === gen &&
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
    this.#ringSeed = ring.seed;
    this.#ringCirc = ring.circumferenceM;
    this.#ringEnds = ends;
    this.#ringBands = bands;
    this.#ringGen = gen;
    this.#samplerRef = sampler;
    this.#centerCellS = centerCellS;
    this.#centerCellU = centerCellU;
    this.#cellSizeM = cellSizeM;
    this.#gridRadius = gridRadius;
    this.#probeStepM = probeStepM;
    this.#spawnChance = spawnChance;
    this.anchors.length = 0;

    const biomeMode = glacierCalvingBiomeMode(ring);
    const effectiveSpawn = biomeMode === 'glacial-rich' ? spawnChance : spawnChance * 0.55;
    const minSlope =
      biomeMode === 'glacial-rich' ? GLACIER_CALVING_MIN_SLOPE : GLACIER_CALVING_MIN_SLOPE + 0.08;

    const circ = ring.circumferenceM;
    const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
    const halfWidth = ring.widthM * 0.5 - cellSizeM;
    const seedLo = seedLowBits(ring.seed);
    const invTwoStep = 1 / (2 * probeStepM);
    let probes = 0;

    this.#cellMap.ensureScope(
      ring,
      ring.seed,
      circ,
      ring.widthM,
      ends,
      bands,
      gen,
      sampler,
      cellSizeM,
      probeStepM,
      spawnChance,
      centerCellS,
      centerCellU,
      totalCellsS,
    );

    const evaluateCell = (
      isWrap: number,
      iu: number,
      cellCenterS: number,
      cellCenterU: number,
    ): CachedGlacierAnchor | null => {
      // O'Neill Option B glass window-strip exclusion at cell center.
      if (isGlacierCalvingInOneillWindow(ring, cellCenterS)) return null;

      const rSpawn = hashCell(seedLo, isWrap, iu, 0x19a35c7b);
      if (rSpawn > effectiveSpawn) return null;

      const jitS = (hashCell(seedLo, isWrap, iu, 0x2b4e8d13) - 0.5) * cellSizeM * 0.65;
      const jitU = (hashCell(seedLo, isWrap, iu, 0x3d7f2a61) - 0.5) * cellSizeM * 0.65;
      const absS = floorMod(cellCenterS + jitS, circ);
      const absU = cellCenterU + jitU;
      if (Math.abs(absU) > halfWidth) return null;

      // O'Neill Option B glass window-strip exclusion at jittered anchor as well.
      if (isGlacierCalvingInOneillWindow(ring, absS)) return null;

      const h = sampler(ring, absS, absU);
      probes++;
      if (
        !Number.isFinite(h) ||
        h < GLACIER_CALVING_MIN_HEIGHT_M ||
        h > GLACIER_CALVING_MAX_HEIGHT_M
      ) {
        return null;
      }

      const hSp = sampler(ring, floorMod(absS + probeStepM, circ), absU);
      const hSm = sampler(ring, floorMod(absS - probeStepM, circ), absU);
      const hUp = sampler(ring, absS, absU + probeStepM);
      const hUm = sampler(ring, absS, absU - probeStepM);
      probes += 4;
      if (
        !Number.isFinite(hSp) ||
        !Number.isFinite(hSm) ||
        !Number.isFinite(hUp) ||
        !Number.isFinite(hUm)
      ) {
        return null;
      }

      // Confirm cold fjord water contact (rejects dry inland cliffs) & steep ice-wall drop (rejects flat sea/beaches).
      const minNeighborH = Math.min(hSp, hSm, hUp, hUm);
      if (minNeighborH > GLACIER_CALVING_MAX_WATER_NEIGHBOR_M) {
        return null;
      }
      const gradS = (hSp - hSm) * invTwoStep;
      const gradU = (hUp - hUm) * invTwoStep;
      const slope = Math.hypot(gradS, gradU);
      if (slope < minSlope) {
        return null;
      }

      // Outward seaward direction (-grad / slope) so plumes billow out over cold fjord water.
      const seaDirS = -gradS / slope;
      const seaDirU = -gradU / slope;

      const rH = hashCell(seedLo, isWrap, iu, 0x4f91e2c7);
      const rW = hashCell(seedLo, isWrap, iu, 0x5c23b84d);
      const rRate = hashCell(seedLo, isWrap, iu, 0x6a7d41e9);
      const phase01 = hashCell(seedLo, isWrap, iu, 0x7e15c93b);

      const baseZ = Math.max(0.15, h * 0.35);
      const slopeBoost = clamp((slope - minSlope) / 0.65, 0.25, 1.0);
      return {
        absS,
        absU,
        baseZ,
        seaDirS,
        seaDirU,
        heightM: 12 + rH * 26,
        widthM: 16 + rW * 24,
        // Gentle calving-surge cycle (0.06..0.11 Hz — calm rolling mist, never strobe).
        surgeRateHz: 0.06 + rRate * 0.05,
        intensity: (biomeMode === 'glacial-rich' ? 0.72 : 0.56) + 0.28 * slopeBoost,
        phase01,
      };
    };

    for (let duCell = -gridRadius; duCell <= gridRadius; duCell++) {
      const iu = centerCellU + duCell;
      const cellCenterU = (iu + 0.5) * cellSizeM;
      if (Math.abs(cellCenterU) > halfWidth) continue;

      for (let dsCell = -gridRadius; dsCell <= gridRadius; dsCell++) {
        const isWrap = floorMod(centerCellS + dsCell, totalCellsS);
        const key = this.#cellMap.keyFor(isWrap, iu, totalCellsS);
        const cached = key !== null ? this.#cellMap.get(key) : undefined;
        if (cached !== undefined) {
          if (cached !== null) this.anchors.push(cached);
          continue;
        }
        const cellCenterS = (isWrap + 0.5) * cellSizeM;
        const evaluated = evaluateCell(isWrap, iu, cellCenterS, cellCenterU);
        if (key !== null) this.#cellMap.set(key, evaluated);
        if (evaluated !== null) this.anchors.push(evaluated);
      }
    }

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
  if (!Number.isFinite(circ) || circ <= 0) {
    return writeGlacierPackResult(resultOut, 'no-glaciers', 0, false, 0);
  }
  const safeCamS = Number.isFinite(camS) ? camS : 0;
  const safeCamU = Number.isFinite(camU) ? camU : 0;
  const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
  const centerCellS = floorMod(Math.floor(safeCamS / cellSizeM), totalCellsS);
  const centerCellU = Math.floor(safeCamU / cellSizeM);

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

  const anchors = cache.anchors;
  const maxDistM = (gridRadius + 0.5) * cellSizeM;
  const maxDistSq = maxDistM * maxDistM;
  let visible = 0;

  for (let i = 0; i < anchors.length && visible < maxInstances; i++) {
    const a = anchors[i];
    if (!a) continue;
    const ds = wrapDeltaS(a.absS, safeCamS, circ);
    const du = a.absU - safeCamU;
    const d2 = ds * ds + du * du;
    if (d2 > maxDistSq) continue;

    const base = visible * GLACIER_CALVING_INSTANCE_FLOATS;
    // vec4[0]: ds, du, baseZ, intensity
    out[base] = ds;
    out[base + 1] = du;
    out[base + 2] = a.baseZ;
    out[base + 3] = a.intensity;
    // vec4[1]: seaDirS, seaDirU, heightM, widthM
    out[base + 4] = a.seaDirS;
    out[base + 5] = a.seaDirU;
    out[base + 6] = a.heightM;
    out[base + 7] = a.widthM;
    // vec4[2]: surgeRateHz, phase01, maxDistM, reserved
    out[base + 8] = a.surgeRateHz;
    out[base + 9] = a.phase01;
    out[base + 10] = maxDistM;
    out[base + 11] = 0;
    visible++;
  }

  if (visible === 0) {
    return writeGlacierPackResult(resultOut, 'no-glaciers', 0, synced.cacheHit, synced.probes);
  }

  return writeGlacierPackResult(resultOut, 'ok', visible, synced.cacheHit, synced.probes);
}
