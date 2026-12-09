// Deterministic shallow river-rapids & braided-delta whitewater foam placement
// (`?flags=river-rapids`, unused order 369 = PASS_ORDER.clouds + 59).
// Wrap-safe 56 m channel grid with warm-frame 0-probe per-cell cache, zero per-frame allocations,
// flanking land-bank channel detection (-4.5 m <= h <= +1.2 m, rejecting wide open oceans and
// dry uplands), O'Neill Option B glass window-strip exclusion (even 6 & odd 3 bands checked at
// both cell center and jittered anchor), and strict 0-draw fast-skips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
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
  readonly skipReason: RiverRapidsSkipReason;
  readonly visibleCount: number;
  readonly cacheHit: boolean;
  readonly probesThisFrame: number;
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
 * True when circumferential coordinate `absSM` falls inside (or within `1.5%` margin of) an
 * O'Neill Option B glass window strip. Handles both even (`6`) and odd (`3`) band counts cleanly.
 */
export function isRiverRapidsInOneillWindow(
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

interface MutableRapidAnchor {
  absS: number;
  absU: number;
  waterZ: number;
  dirS: number;
  dirU: number;
  lengthM: number;
  widthM: number;
  speedMps: number;
  intensity: number;
  phase01: number;
}

interface MutablePackRiverRapidsResult {
  skipReason: RiverRapidsSkipReason;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
}

/** Warm-frame 0-probe cache storing discovered river-channel anchors for the active grid window. */
export class RiverRapidsCellCache {
  #ringRef: RingSpec | null = null;
  #samplerRef: RiverRapidsHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #probeStepM = 0;
  #spawnChance = 0;
  readonly anchors: CachedRapidAnchor[] = [];
  readonly #anchorPool: MutableRapidAnchor[] = [];
  readonly #syncResult: { cacheHit: boolean; probes: number } = { cacheHit: false, probes: 0 };
  readonly result: MutablePackRiverRapidsResult = {
    skipReason: 'uninitialized',
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
  };

  clear(): void {
    this.#ringRef = null;
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.anchors.length = 0;
  }

  /**
   * Returns `{ cacheHit: true, probes: 0 }` on warm-frame cache hit (0 allocations); otherwise
   * populates `this.anchors` for the grid surrounding `(centerCellS, centerCellU)` and returns the
   * pre-allocated sync result with the exact height probe count performed.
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
  ): { readonly cacheHit: boolean; readonly probes: number } {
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
      this.#syncResult.cacheHit = true;
      this.#syncResult.probes = 0;
      return this.#syncResult;
    }

    this.#ringRef = ring;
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

    for (let duCell = -gridRadius; duCell <= gridRadius; duCell++) {
      const iu = centerCellU + duCell;
      const cellCenterU = (iu + 0.5) * cellSizeM;
      if (Math.abs(cellCenterU) > halfWidth) continue;

      for (let dsCell = -gridRadius; dsCell <= gridRadius; dsCell++) {
        const isWrap = floorMod(centerCellS + dsCell, totalCellsS);
        const cellCenterS = (isWrap + 0.5) * cellSizeM;

        // O'Neill Option B glass window-strip exclusion at cell center.
        if (isRiverRapidsInOneillWindow(ring, cellCenterS)) continue;

        const rSpawn = hashCell(seedLo, isWrap, iu, 0x13579bdf);
        if (rSpawn > spawnChance) continue;

        const jitS = (hashCell(seedLo, isWrap, iu, 0x2468ace0) - 0.5) * cellSizeM * 0.65;
        const jitU = (hashCell(seedLo, isWrap, iu, 0x369cf258) - 0.5) * cellSizeM * 0.65;
        const absS = floorMod(cellCenterS + jitS, circ);
        const absU = cellCenterU + jitU;
        if (Math.abs(absU) > halfWidth) continue;

        // O'Neill Option B glass window-strip exclusion at jittered anchor as well.
        if (isRiverRapidsInOneillWindow(ring, absS)) continue;

        const h = sampler(ring, absS, absU);
        probes++;
        if (!Number.isFinite(h) || h < RIVER_RAPIDS_MIN_HEIGHT_M || h > RIVER_RAPIDS_MAX_HEIGHT_M) {
          continue;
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
          continue;
        }

        const maxBankH = Math.max(hSp, hSm, hUp, hUm);
        if (maxBankH < RIVER_RAPIDS_MIN_BANK_HEIGHT_M) {
          // Wide open ocean / flat mudflat without flanking riverbanks: reject.
          continue;
        }

        // Require genuine channel confinement: either flanking banks across an axis OR >=2 raised banks.
        const banksS = (hSp >= 0.8 ? 1 : 0) + (hSm >= 0.8 ? 1 : 0);
        const banksU = (hUp >= 0.8 ? 1 : 0) + (hUm >= 0.8 ? 1 : 0);
        const totalBanks = banksS + banksU;
        if (totalBanks < 2) {
          continue;
        }
        // Reject enclosed dry bowls where every neighbor is steep highland without any channel continuation.
        const minNeighborH = Math.min(hSp, hSm, hUp, hUm);
        if (minNeighborH > 2.5) {
          continue;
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
        const anchorIdx = this.anchors.length;
        let anchor = this.#anchorPool[anchorIdx];
        if (!anchor) {
          anchor = {
            absS: 0,
            absU: 0,
            waterZ: 0,
            dirS: 1,
            dirU: 0,
            lengthM: 0,
            widthM: 0,
            speedMps: 0,
            intensity: 0,
            phase01: 0,
          };
          this.#anchorPool[anchorIdx] = anchor;
        }
        anchor.absS = absS;
        anchor.absU = absU;
        anchor.waterZ = waterZ;
        anchor.dirS = dirS;
        anchor.dirU = dirU;
        anchor.lengthM = 26 + rLen * 24;
        anchor.widthM = 9 + rWid * 11;
        anchor.speedMps = 2.2 + rSpd * 2.6;
        anchor.intensity = 0.58 + 0.42 * bankContrast;
        anchor.phase01 = phase01;
        this.anchors.push(anchor);
      }
    }

    this.#syncResult.cacheHit = false;
    this.#syncResult.probes = probes;
    return this.#syncResult;
  }
}

/**
 * Packs visible river-rapid whitewater streak instances into `out` (12 floats / 48 bytes per
 * instance) with zero per-frame allocations on warm frames (mutating `cache.result` in place).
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
  opts?: PackRiverRapidsOptions,
): PackRiverRapidsResult {
  const res = cache.result;
  const skip = riverRapidsSkipReason(ring, camH, active);
  if (skip !== 'ok' || !ring) {
    res.skipReason = skip;
    res.visibleCount = 0;
    res.cacheHit = false;
    res.probesThisFrame = 0;
    return res;
  }

  const cellSizeM = opts?.cellSizeM ?? RIVER_RAPIDS_CELL_SIZE_M;
  const gridRadius = opts?.gridRadius ?? RIVER_RAPIDS_GRID_RADIUS;
  const probeStepM = opts?.probeStepM ?? 36;
  const spawnChance = opts?.spawnChance ?? 0.92;
  const maxByBuf = Math.floor(out.length / RIVER_RAPIDS_INSTANCE_FLOATS);
  const maxInstances = Math.min(
    maxByBuf,
    opts?.maxInstances ?? RIVER_RAPIDS_MAX_INSTANCES,
    RIVER_RAPIDS_MAX_INSTANCES,
  );
  if (maxInstances <= 0) {
    res.skipReason = 'uninitialized';
    res.visibleCount = 0;
    res.cacheHit = false;
    res.probesThisFrame = 0;
    return res;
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
  );

  const anchors = cache.anchors;
  const maxDistM = (gridRadius + 0.5) * cellSizeM;
  const maxDistSq = maxDistM * maxDistM;
  let visible = 0;

  for (let i = 0; i < anchors.length && visible < maxInstances; i++) {
    const a = anchors[i];
    if (!a) continue;
    const ds = wrapDeltaS(a.absS, camS, circ);
    const du = a.absU - camU;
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

  if (visible === 0) {
    res.skipReason = 'no-channels';
    res.visibleCount = 0;
    res.cacheHit = synced.cacheHit;
    res.probesThisFrame = synced.probes;
    return res;
  }

  res.skipReason = 'ok';
  res.visibleCount = visible;
  res.cacheHit = synced.cacheHit;
  res.probesThisFrame = synced.probes;
  return res;
}
