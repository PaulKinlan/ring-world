// Deterministic shallow river-rapids & braided-delta whitewater foam placement
// (`?flags=river-rapids`, unused order 369 = PASS_ORDER.clouds + 59).
// Wrap-safe 36 m channel grid with warm-frame 0-probe per-cell cache, zero per-frame allocations,
// flanking land-bank channel detection (-4.5 m <= h <= +1.2 m, rejecting wide open oceans and
// dry uplands), O'Neill Option B glass window-strip exclusion (explicit even/odd `bands >= 2` or
// defaulted `ends: 'caps'` + `generator: 'oneill-banded-v1'`, checked at both cell center and
// jittered anchor), and strict 0-draw fast-skips.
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

/** Feature flag gating sunlit whitewater river-rapids foam & braided-delta streaks (`?flags=river-rapids`). */
export const RIVER_RAPIDS_FLAG = 'river-rapids';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 59 = 369` (strictly after `lagoon-manta` `368`
 * and strictly before `PASS_ORDER.resolve` `800`).
 */
export const RIVER_RAPIDS_PASS_ORDER = PASS_ORDER.clouds + 59; // 369

/** Single instanced quad per rapid streak (`draw(6, visible)`). */
export const RIVER_RAPIDS_VERTS_PER_INSTANCE = 6;
/** Maximum visible river-rapid foam streaks per frame (`low: 56`, `high: 128`). */
export const RIVER_RAPIDS_MAX_INSTANCES = 128;
export const RIVER_RAPIDS_LOW_INSTANCES = 56;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const RIVER_RAPIDS_INSTANCE_FLOATS = 12;
export const RIVER_RAPIDS_INSTANCE_BYTES = RIVER_RAPIDS_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const RIVER_RAPIDS_UNIFORM_FLOATS = 16;
export const RIVER_RAPIDS_UNIFORM_BYTES = RIVER_RAPIDS_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which liquid surface rivers do not exist. */
export const RIVER_RAPIDS_MIN_DENSITY = 0.02;
/** Camera altitude ceiling above which river foam streaks fast-skip with 0 draws. */
export const RIVER_RAPIDS_MAX_ALTITUDE_M = 1400;
/** Channel height band (metres relative to sea level). */
export const RIVER_RAPIDS_MIN_HEIGHT_M = -4.5;
export const RIVER_RAPIDS_MAX_HEIGHT_M = 1.2;
/** Minimum flanking bank height (m) required to distinguish channels from wide open ocean. */
export const RIVER_RAPIDS_MIN_BANK_HEIGHT_M = 1.4;
/** WCAG-calm premultiplied HDR cap. */
export const RIVER_RAPIDS_HDR_CAP = 0.34;
/** Default channel-grid cell size (m) and search radius in cells (`+-12` -> 432 m). */
export const RIVER_RAPIDS_CELL_SIZE_M = 36;
export const RIVER_RAPIDS_GRID_RADIUS = 12;

const WINDOW_STRIP_MARGIN = 0.015;

export type RiverRapidsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'high-altitude'
  | 'no-channels'
  | 'zero-viewport';

export interface RiverRapidsPassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: RiverRapidsSkipReason;
  usedF16: boolean;
  lastUsedF16: boolean;
  lastUploadedBytes: number;
}

export type RiverRapidsHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultRiverRapidsHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackRiverRapidsOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly probeStepM?: number;
  readonly spawnChance?: number;
}

export interface PackRiverRapidsResult {
  skipReason: RiverRapidsSkipReason;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
}

export interface RiverRapidsSyncStats {
  cacheHit: boolean;
  probes: number;
}

interface CachedRapidAnchor {
  readonly absS: number;
  readonly absU: number;
  readonly waterZ: number;
  readonly dirS: number;
  readonly dirU: number;
  readonly lengthM: number;
  readonly widthM: number;
  readonly speedMps: number;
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
  return 0x51a7c3d1;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[ -C/2, +C/2 )`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

/**
 * Returns the number of alternating `(land, window)` band pairs on an O'Neill Option B cylinder:
 * - Open rings (`ends !== 'caps'`) and Option A (`bands <= 1`) return `0`.
 * - Explicit even `bands` (`6 -> 3`, `4 -> 2`, `2 -> 1`) and odd `bands` (`3 -> 3`) normalize cleanly.
 * - Defaulted Option B (`ends === 'caps'` with omitted/non-finite `bands` and
 *   `generator === 'oneill-banded-v1'`) returns `3` (`3L + 3W`).
 */
export function riverRapidsOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  if (typeof ring.bands === 'number' && Number.isFinite(ring.bands)) {
    const rounded = Math.round(ring.bands);
    if (rounded <= 1) return 0;
    return rounded % 2 === 0 ? rounded / 2 : rounded;
  }
  return ring.generator === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * True when circumferential coordinate `absSM` falls inside (or within `1.5%` margin of) an
 * O'Neill Option B glass window strip (`bands >= 2` or defaulted `oneill-banded-v1`).
 */
export function isRiverRapidsInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
): boolean {
  const pairs = riverRapidsOneillBandPairCount(ring);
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
export function isRiverRapidsPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: RingPos,
): boolean {
  const rawAbsS = absS(pos);
  if (!Number.isFinite(rawAbsS)) return false;
  return isRiverRapidsInOneillWindow(ring, rawAbsS);
}

/**
 * Evaluates fast-skip gates guaranteeing `0` GPU work and `0` buffer writes when inactive,
 * airless, wrecked, above `1,400 m` altitude, or zero viewport.
 */
export function riverRapidsSkipReason(
  ring: RingSpec | null | undefined,
  camH: number,
  active = true,
): RiverRapidsSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= RIVER_RAPIDS_MIN_DENSITY) return 'vacuum';
  if (!Number.isFinite(camH) || camH > RIVER_RAPIDS_MAX_ALTITUDE_M) return 'high-altitude';
  return 'ok';
}

/** Warm-frame 0-probe cache storing discovered river-channel anchors for the active grid window. */
export class RiverRapidsCellCache {
  #ringRef: RingSpec | null = null;
  #ringSeed: bigint | number | undefined = undefined;
  #ringCirc = 0;
  #ringEnds = '';
  #ringBands = -1;
  #samplerRef: RiverRapidsHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #probeStepM = 0;
  #spawnChance = 0;
  readonly anchors: CachedRapidAnchor[] = [];
  readonly #cellMap = new BoundedCellCache<CachedRapidAnchor>();
  readonly #syncStats: RiverRapidsSyncStats = { cacheHit: false, probes: 0 };
  readonly result: PackRiverRapidsResult = {
    skipReason: 'uninitialized',
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
  };

  clear(): void {
    this.#ringRef = null;
    this.#ringSeed = undefined;
    this.#ringCirc = 0;
    this.#ringEnds = '';
    this.#ringBands = -1;
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.anchors.length = 0;
    this.#cellMap.clear();
  }

  /**
   * Mutates and returns pre-allocated sync stats (0 allocations on warm-frame cache hit);
   * otherwise populates `this.anchors` for the grid surrounding `(centerCellS, centerCellU)`.
   */
  sync(
    ring: RingSpec,
    sampler: RiverRapidsHeightSampler,
    centerCellS: number,
    centerCellU: number,
    cellSizeM: number,
    gridRadius: number,
    probeStepM: number,
    spawnChance: number,
  ): RiverRapidsSyncStats {
    const ends = ring.ends ?? '';
    const bands = riverRapidsOneillBandPairCount(ring);
    if (
      this.#ringRef === ring &&
      this.#ringSeed === ring.seed &&
      this.#ringCirc === ring.circumferenceM &&
      this.#ringEnds === ends &&
      this.#ringBands === bands &&
      this.#samplerRef === sampler &&
      this.#centerCellS === centerCellS &&
      this.#centerCellU === centerCellU &&
      this.#cellSizeM === cellSizeM &&
      this.#gridRadius === gridRadius &&
      this.#probeStepM === probeStepM &&
      this.#spawnChance === spawnChance
    ) {
      this.#syncStats.cacheHit = true;
      this.#syncStats.probes = 0;
      return this.#syncStats;
    }

    this.#ringRef = ring;
    this.#ringSeed = ring.seed;
    this.#ringCirc = ring.circumferenceM;
    this.#ringEnds = ends;
    this.#ringBands = bands;
    this.#samplerRef = sampler;
    this.#centerCellS = centerCellS;
    this.#centerCellU = centerCellU;
    this.#cellSizeM = cellSizeM;
    this.#gridRadius = gridRadius;
    this.#probeStepM = probeStepM;
    this.#spawnChance = spawnChance;
    this.anchors.length = 0;

    const circ = ring.circumferenceM;
    const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
    const halfWidth = ring.widthM * 0.5 - cellSizeM;
    const seedLo = seedLowBits(ring.seed);
    let probes = 0;

    this.#cellMap.ensureScope(
      ring,
      ring.seed,
      circ,
      ring.widthM,
      ends,
      bands,
      '',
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
    ): CachedRapidAnchor | null => {
      // O'Neill Option B glass window-strip exclusion at cell center.
      if (isRiverRapidsInOneillWindow(ring, cellCenterS)) return null;

      const rSpawn = hashCell(seedLo, isWrap, iu, 0x13579bdf);
      if (rSpawn > spawnChance) return null;

      const jitS = (hashCell(seedLo, isWrap, iu, 0x2468ace0) - 0.5) * cellSizeM * 0.65;
      const jitU = (hashCell(seedLo, isWrap, iu, 0x369cf258) - 0.5) * cellSizeM * 0.65;
      const absS = floorMod(cellCenterS + jitS, circ);
      const absU = cellCenterU + jitU;
      if (Math.abs(absU) > halfWidth) return null;

      // O'Neill Option B glass window-strip exclusion at jittered anchor as well.
      if (isRiverRapidsInOneillWindow(ring, absS)) return null;

      const h = sampler(ring, absS, absU);
      probes++;
      if (!Number.isFinite(h) || h < RIVER_RAPIDS_MIN_HEIGHT_M || h > RIVER_RAPIDS_MAX_HEIGHT_M) {
        return null;
      }

      // Probe 4 cardinal neighbors to distinguish narrow river/delta channels flanked by land banks
      // from wide open ocean (all neighbors underwater) or dry uplands (center > +1.2 m).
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

      const maxBankH = Math.max(hSp, hSm, hUp, hUm);
      if (maxBankH < RIVER_RAPIDS_MIN_BANK_HEIGHT_M) {
        // Wide open ocean / flat mudflat without flanking riverbanks: reject.
        return null;
      }

      // Require genuine channel confinement: either flanking banks across an axis OR >=2 raised banks.
      const banksS = (hSp >= 0.8 ? 1 : 0) + (hSm >= 0.8 ? 1 : 0);
      const banksU = (hUp >= 0.8 ? 1 : 0) + (hUm >= 0.8 ? 1 : 0);
      if (banksS + banksU < 2) {
        return null;
      }
      // Reject enclosed dry bowls where every neighbor is steep highland without any channel continuation.
      const minNeighborH = Math.min(hSp, hSm, hUp, hUm);
      if (minNeighborH > 2.5) {
        return null;
      }

      // Compute channel tangent along the open corridor, pointing gently downstream.
      const confineU = hUp + hUm - 2 * h;
      const confineS = hSp + hSm - 2 * h;
      let flowS: number;
      let flowU: number;
      if (confineU >= confineS) {
        // Banks flank along U -> channel runs along S, directed toward the lower S neighbor.
        flowS = hSp <= hSm ? 1 : -1;
        flowU = clamp((hUm - hUp) * 0.08, -0.35, 0.35);
      } else {
        // Banks flank along S -> channel runs along U, directed toward the lower U neighbor.
        flowS = clamp((hSm - hSp) * 0.08, -0.35, 0.35);
        flowU = hUp <= hUm ? 1 : -1;
      }
      const fLen = Math.hypot(flowS, flowU);
      const dirS = fLen > 1e-4 ? flowS / fLen : 1;
      const dirU = fLen > 1e-4 ? flowU / fLen : 0;

      // Float cleanly just above sea-level water surface or slightly elevated riffle bed.
      const waterZ = Math.max(0.08, h + 0.14);
      const rLen = hashCell(seedLo, isWrap, iu, 0x48c1e7a3);
      const rWid = hashCell(seedLo, isWrap, iu, 0x5a7e9b2d);
      const rSpd = hashCell(seedLo, isWrap, iu, 0x6f2d8c41);
      const phase01 = hashCell(seedLo, isWrap, iu, 0x7b3a19e5);

      const bankContrast = clamp((maxBankH - h) / 6.0, 0.35, 1.0);
      return {
        absS,
        absU,
        waterZ,
        dirS,
        dirU,
        lengthM: 26 + rLen * 24,
        widthM: 9 + rWid * 11,
        speedMps: 2.2 + rSpd * 2.6,
        intensity: 0.58 + 0.42 * bankContrast,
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

    this.#syncStats.cacheHit = false;
    this.#syncStats.probes = probes;
    return this.#syncStats;
  }
}

const DEFAULT_PACK_OPTS: PackRiverRapidsOptions = {};

/**
 * Packs visible river-rapid whitewater streak instances into `out` (12 floats / 48 bytes per
 * instance) with zero per-frame allocations on warm frames (mutating `outResult ?? cache.result`).
 */
export function packRiverRapidsInto(
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camH: number,
  active: boolean,
  sampler: RiverRapidsHeightSampler,
  cache: RiverRapidsCellCache,
  out: Float32Array,
  opts: PackRiverRapidsOptions = DEFAULT_PACK_OPTS,
  outResult: PackRiverRapidsResult = cache.result,
): PackRiverRapidsResult {
  const skip = riverRapidsSkipReason(ring, camH, active);
  if (skip !== 'ok' || !ring) {
    outResult.skipReason = skip;
    outResult.visibleCount = 0;
    outResult.cacheHit = false;
    outResult.probesThisFrame = 0;
    return outResult;
  }

  const cellSizeM = opts.cellSizeM ?? RIVER_RAPIDS_CELL_SIZE_M;
  const gridRadius = opts.gridRadius ?? RIVER_RAPIDS_GRID_RADIUS;
  const probeStepM = opts.probeStepM ?? 36;
  const spawnChance = opts.spawnChance ?? 0.92;
  const maxByBuf = Math.floor(out.length / RIVER_RAPIDS_INSTANCE_FLOATS);
  const maxInstances = Math.min(
    maxByBuf,
    opts.maxInstances ?? RIVER_RAPIDS_MAX_INSTANCES,
    RIVER_RAPIDS_MAX_INSTANCES,
  );
  if (maxInstances <= 0) {
    outResult.skipReason = 'uninitialized';
    outResult.visibleCount = 0;
    outResult.cacheHit = false;
    outResult.probesThisFrame = 0;
    return outResult;
  }

  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) {
    outResult.skipReason = 'no-channels';
    outResult.visibleCount = 0;
    outResult.cacheHit = false;
    outResult.probesThisFrame = 0;
    return outResult;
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

    const base = visible * RIVER_RAPIDS_INSTANCE_FLOATS;
    // vec4[0]: ds, du, waterZ, intensity
    out[base] = ds;
    out[base + 1] = du;
    out[base + 2] = a.waterZ;
    out[base + 3] = a.intensity;
    // vec4[1]: dirS, dirU, lengthM, widthM
    out[base + 4] = a.dirS;
    out[base + 5] = a.dirU;
    out[base + 6] = a.lengthM;
    out[base + 7] = a.widthM;
    // vec4[2]: speedMps, phase01, distFade (computed in shader), reserved
    out[base + 8] = a.speedMps;
    out[base + 9] = a.phase01;
    out[base + 10] = maxDistM;
    out[base + 11] = 0;
    visible++;
  }

  outResult.skipReason = visible === 0 ? 'no-channels' : 'ok';
  outResult.visibleCount = visible;
  outResult.cacheHit = synced.cacheHit;
  outResult.probesThisFrame = synced.probes;
  return outResult;
}
