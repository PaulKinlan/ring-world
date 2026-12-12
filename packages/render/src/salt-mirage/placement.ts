// Deterministic sunlit salar & desert inferior heat-mirage sky-reflection pools placement
// (`?flags=salt-mirage`, unused order 381 = PASS_ORDER.clouds + 71).
// Wrap-safe 90 m flat-basin grid with warm-frame 0-probe cell cache & 0-probe AGL cache,
// zero per-frame allocations, generator-aware gating ('mirage-rich' on salt-flats-v1 /
// desert-dunes-v1 / mesa-buttes-v1, 'selective' on dry flats elsewhere, strict 0-draw 'non-arid'
// skip on glacial-icecap-v1 / alpine-fjord-v1 / coral-atoll-v1 / braided-delta-v1 / cloud-forest-v1),
// flat dry basin detection (h >= 0.2 m, slope <= 0.14), authentic receding mirage distance
// envelope (55..680 m, evaporating < 45 m), O'Neill Option B glass window-strip exclusion
// (even 6 & odd 3 bands checked at BOTH center and +-halfSpanS edges), and strict 0-draw fast-skips.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating sunlit salar & desert inferior heat-mirage pools (`?flags=salt-mirage`). */
export const SALT_MIRAGE_FLAG = 'salt-mirage';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 71 = 381` (strictly after `parhelic-circle` `380`
 * and strictly before `PASS_ORDER.resolve` `800`).
 */
export const SALT_MIRAGE_PASS_ORDER = PASS_ORDER.clouds + 71; // 381

/** Single instanced horizontal sky-mirage reflection pool quad (`draw(6, visible)`). */
export const SALT_MIRAGE_VERTS_PER_INSTANCE = 6;
/** Maximum visible heat-mirage pools per frame (`low: 32`, `high: 64`). */
export const SALT_MIRAGE_MAX_INSTANCES = 64;
export const SALT_MIRAGE_LOW_INSTANCES = 32;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const SALT_MIRAGE_INSTANCE_FLOATS = 12;
export const SALT_MIRAGE_INSTANCE_BYTES = SALT_MIRAGE_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const SALT_MIRAGE_UNIFORM_FLOATS = 16;
export const SALT_MIRAGE_UNIFORM_BYTES = SALT_MIRAGE_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which thermal refractive index gradients do not form. */
export const SALT_MIRAGE_MIN_DENSITY = 0.02;
/** Minimum solar elevation (rad, ~11.5 deg) required to superheat flat salt/desert basins. */
export const SALT_MIRAGE_MIN_SUN_ELEV_RAD = 0.2;
/** Minimum solar visibility for strong solar ground heating. */
export const SALT_MIRAGE_MIN_SUN_VIS = 0.12;
/** Maximum camera AGL (m) above which inferior ground mirages fast-skip with 0 draws. */
export const SALT_MIRAGE_MAX_AGL_M = 160;
/** Flat dry basin elevation & slope bounds. */
export const SALT_MIRAGE_MIN_HEIGHT_M = 0.2;
export const SALT_MIRAGE_MAX_SLOPE = 0.14;
/** Authentic receding mirage distance band (m): evaporates < 45 m, fades out > 680 m. */
export const SALT_MIRAGE_NEAR_EVAP_M = 45;
export const SALT_MIRAGE_FAR_FADE_M = 680;
/** WCAG-calm premultiplied HDR cap. */
export const SALT_MIRAGE_HDR_CAP = 0.3;
/** Default flat-basin grid cell size (90 m) and search radius (`+-8` -> 720 m). */
export const SALT_MIRAGE_CELL_SIZE_M = 90;
export const SALT_MIRAGE_GRID_RADIUS = 8;

const WINDOW_STRIP_MARGIN = 0.015;

const MIRAGE_RICH_GENERATORS = new Set<string>([
  'salt-flats-v1',
  'desert-dunes-v1',
  'mesa-buttes-v1',
  'badlands-hoodoos-v1',
]);
const NON_ARID_GENERATORS = new Set<string>([
  'glacial-icecap-v1',
  'glacial-lagoons-v1',
  'alpine-fjord-v1',
  'coral-atoll-v1',
  'braided-delta-v1',
  'cloud-forest-v1',
]);

export type SaltMirageBiomeMode = 'mirage-rich' | 'selective' | 'non-arid';

export type SaltMirageSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'non-arid'
  | 'low-sun'
  | 'high-altitude'
  | 'no-flats'
  | 'zero-viewport';

export interface SaltMiragePassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: SaltMirageSkipReason;
  usedF16: boolean;
  lastUploadedBytes: number;
}

export type SaltMirageHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultSaltMirageHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackSaltMirageOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly probeStepM?: number;
  readonly spawnChance?: number;
}

export interface PackSaltMirageResult {
  readonly skipReason: SaltMirageSkipReason;
  readonly visibleCount: number;
  readonly cacheHit: boolean;
  readonly probesThisFrame: number;
}

export interface MutablePackSaltMirageResult {
  skipReason: SaltMirageSkipReason;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
}

export function createPackSaltMirageResult(): MutablePackSaltMirageResult {
  return { skipReason: 'uninitialized', visibleCount: 0, cacheHit: false, probesThisFrame: 0 };
}

function writePackResult(
  target: MutablePackSaltMirageResult | undefined,
  skipReason: SaltMirageSkipReason,
  visibleCount: number,
  cacheHit: boolean,
  probesThisFrame: number,
): PackSaltMirageResult {
  if (target) {
    target.skipReason = skipReason;
    target.visibleCount = visibleCount;
    target.cacheHit = cacheHit;
    target.probesThisFrame = probesThisFrame;
    return target;
  }
  return { skipReason, visibleCount, cacheHit, probesThisFrame };
}

interface CachedMirageAnchor {
  readonly absS: number;
  readonly absU: number;
  readonly mirageZ: number;
  readonly halfSpanS: number;
  readonly halfSpanU: number;
  readonly cosYaw: number;
  readonly sinYaw: number;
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
  return 0x84d2c7b1;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[ -C/2, +C/2 )`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

/** Classifies generator aridity/mirage suitability. */
export function saltMirageBiomeMode(ring: RingSpec | null | undefined): SaltMirageBiomeMode {
  const gen = typeof ring?.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (NON_ARID_GENERATORS.has(gen)) return 'non-arid';
  if (MIRAGE_RICH_GENERATORS.has(gen)) return 'mirage-rich';
  return 'selective';
}

/**
 * Returns the O'Neill Option B `(land + window)` band pair count for `ring` (`0` for open rings
 * and Option A continuous habitats). Matches `windowBandPairCount` for explicit even (`6` -> `3`)
 * and odd (`3` -> `3`) `bands >= 2` (capped `<= 12`), and normalizes omitted/non-finite `bands`
 * on capped trimmed lowercase `'oneill-banded-v1'` to `3` pairs (`3L+3W`).
 */
export function saltMirageOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (
    gen === 'oneill-banded-v1' &&
    (rawBands === undefined || typeof rawBands !== 'number' || !Number.isFinite(rawBands))
  ) {
    return 3;
  }
  return 0;
}

function isWindowStripPhase(sNorm: number, pairs: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  return floorMod(floorMod(sNorm, 1) * pairs, 1) >= 0.5;
}

/**
 * Overflow-safe modular circumferential coordinate for any `RingPos` (`ts0`, `s`) in `[0, circM)`,
 * remaining finite even at extreme `ts0 = 1e305`.
 */
export function wrapSaltMirageAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circM: number,
): number {
  if (
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return Number.NaN;
  }
  const tiles = circM / TILE_BASE_M;
  const tileS = floorMod(pos.ts0, tiles) * TILE_BASE_M;
  return floorMod(tileS + floorMod(pos.s, circM), circM);
}

/**
 * True when circumferential coordinate `absSM` (or either span edge `absSM +- halfSpanM`) falls
 * inside (or within `1.5%` margin of) an O'Neill Option B glass window strip.
 * Handles explicit even (`6`), odd (`3`), and defaulted `'oneill-banded-v1'` cylinders cleanly.
 */
export function isSaltMirageInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
  halfSpanM = 0,
): boolean {
  const pairs = saltMirageOneillBandPairCount(ring);
  if (!ring || pairs <= 0 || !Number.isFinite(absSM)) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const spanNorm = Number.isFinite(halfSpanM) ? Math.max(0, halfSpanM) / circ : 0;
  const margin = WINDOW_STRIP_MARGIN + spanNorm;
  const sNorm = floorMod(absSM, circ) / circ;
  if (isWindowStripPhase(sNorm, pairs)) return true;
  if (isWindowStripPhase(sNorm + margin, pairs)) return true;
  if (isWindowStripPhase(sNorm - margin, pairs)) return true;
  return false;
}

/** Multi-tile overflow-safe O'Neill Option B glass-bay exclusion helper for any `RingPos`. */
export function isSaltMiragePosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  halfSpanM = 0,
): boolean {
  if (!ring || !pos) return false;
  const absSM = wrapSaltMirageAbsS(pos, ring.circumferenceM);
  if (!Number.isFinite(absSM)) return false;
  return isSaltMirageInOneillWindow(ring, absSM, halfSpanM);
}

/**
 * Evaluates fast-skip gates guaranteeing `0` GPU work and `0` buffer writes when inactive,
 * airless, wrecked, non-arid, low-sun (`sunElevRad < 0.20` or `sunVisible <= 0.12`), or
 * above `160 m` AGL.
 */
export function saltMirageSkipReason(
  ring: RingSpec | null | undefined,
  sunElevRad: number,
  sunVisible: number,
  camAglM: number,
  active = true,
): SaltMirageSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= SALT_MIRAGE_MIN_DENSITY) return 'vacuum';
  if (saltMirageBiomeMode(ring) === 'non-arid') return 'non-arid';
  if (
    !Number.isFinite(sunElevRad) ||
    sunElevRad < SALT_MIRAGE_MIN_SUN_ELEV_RAD ||
    !Number.isFinite(sunVisible) ||
    sunVisible <= SALT_MIRAGE_MIN_SUN_VIS
  ) {
    return 'low-sun';
  }
  if (!Number.isFinite(camAglM) || camAglM > SALT_MIRAGE_MAX_AGL_M) return 'high-altitude';
  return 'ok';
}

/** Warm-frame 0-probe cache storing discovered flat dry-basin mirage pools & cached ground AGL. */
export class SaltMirageCellCache {
  #ringRef: RingSpec | null = null;
  #samplerRef: SaltMirageHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #probeStepM = 0;
  #spawnChance = 0;
  #aglRingRef: RingSpec | null = null;
  #aglSamplerRef: SaltMirageHeightSampler | null = null;
  #aglCellS = Number.NaN;
  #aglCellU = Number.NaN;
  #aglGroundH = 0;
  readonly #groundOut = { groundH: 0, probes: 0 };
  readonly #syncOut = { cacheHit: false, probes: 0 };
  readonly anchors: CachedMirageAnchor[] = [];
  readonly #cellMap = new BoundedCellCache<CachedMirageAnchor>();

  clear(): void {
    this.#ringRef = null;
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.#aglRingRef = null;
    this.#aglSamplerRef = null;
    this.#aglCellS = Number.NaN;
    this.#aglCellU = Number.NaN;
    this.#aglGroundH = 0;
    this.anchors.length = 0;
    this.#cellMap.clear();
  }

  /** Returns cached ground height at camera `(camS, camU)` (`0` probes & `0` allocs on warm frames). */
  sampleGroundH(
    ring: RingSpec,
    sampler: SaltMirageHeightSampler,
    camS: number,
    camU: number,
  ): { readonly groundH: number; readonly probes: number } {
    const circ = ring.circumferenceM;
    const step = 16;
    const totalS = Math.max(1, Math.round(circ / step));
    const wrappedS = Number.isFinite(circ) && circ > 0 ? floorMod(camS, circ) : camS;
    const cs = floorMod(Math.floor(wrappedS / step), totalS);
    const cu = Math.floor(camU / step);
    if (
      this.#aglRingRef === ring &&
      this.#aglSamplerRef === sampler &&
      this.#aglCellS === cs &&
      this.#aglCellU === cu
    ) {
      this.#groundOut.groundH = this.#aglGroundH;
      this.#groundOut.probes = 0;
      return this.#groundOut;
    }
    const raw = sampler(ring, camS, camU);
    const groundH = Number.isFinite(raw) ? raw : 0;
    this.#aglRingRef = ring;
    this.#aglSamplerRef = sampler;
    this.#aglCellS = cs;
    this.#aglCellU = cu;
    this.#aglGroundH = groundH;
    this.#groundOut.groundH = groundH;
    this.#groundOut.probes = 1;
    return this.#groundOut;
  }

  sync(
    ring: RingSpec,
    sampler: SaltMirageHeightSampler,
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
      this.#syncOut.cacheHit = true;
      this.#syncOut.probes = 0;
      return this.#syncOut;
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

    const biomeMode = saltMirageBiomeMode(ring);
    const effectiveSpawn = biomeMode === 'mirage-rich' ? spawnChance : spawnChance * 0.45;
    const maxSlope =
      biomeMode === 'mirage-rich' ? SALT_MIRAGE_MAX_SLOPE : SALT_MIRAGE_MAX_SLOPE * 0.65;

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
      ring.ends ?? '',
      saltMirageOneillBandPairCount(ring),
      typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '',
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
    ): CachedMirageAnchor | null => {
      // O'Neill Option B glass window-strip exclusion at cell center.
      if (isSaltMirageInOneillWindow(ring, cellCenterS, 0)) return null;

      const rSpawn = hashCell(seedLo, isWrap, iu, 0x17b3e921);
      if (rSpawn > effectiveSpawn) return null;

      const rSpanS = hashCell(seedLo, isWrap, iu, 0x2c4a8d53);
      const rSpanU = hashCell(seedLo, isWrap, iu, 0x3e6f1c79);
      const halfSpanS = 42 + rSpanS * 30;
      const halfSpanU = 42 + rSpanU * 30;

      const jitS = (hashCell(seedLo, isWrap, iu, 0x4a82d165) - 0.5) * cellSizeM * 0.55;
      const jitU = (hashCell(seedLo, isWrap, iu, 0x5d94b387) - 0.5) * cellSizeM * 0.55;
      const absS = floorMod(cellCenterS + jitS, circ);
      const absU = cellCenterU + jitU;
      if (Math.abs(absU) > halfWidth) return null;

      // O'Neill Option B glass window-strip exclusion at BOTH center and +-halfSpanS edges.
      if (isSaltMirageInOneillWindow(ring, absS, halfSpanS)) return null;

      const h = sampler(ring, absS, absU);
      probes++;
      if (!Number.isFinite(h) || h < SALT_MIRAGE_MIN_HEIGHT_M) {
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
      // Reject submerged shorelines & steep hills/cliffs.
      if (Math.min(hSp, hSm, hUp, hUm) < 0.1) return null;
      const gradS = (hSp - hSm) * invTwoStep;
      const gradU = (hUp - hUm) * invTwoStep;
      const slope = Math.hypot(gradS, gradU);
      if (slope > maxSlope) return null;

      const rHover = hashCell(seedLo, isWrap, iu, 0x6b1e7f43);
      const yawRad = hashCell(seedLo, isWrap, iu, 0x7c3a9d25) * Math.PI * 2;
      const phase01 = hashCell(seedLo, isWrap, iu, 0x8e5c2b97);
      const flatnessBoost = clamp(1 - slope / Math.max(0.01, maxSlope), 0.35, 1.0);

      return {
        absS,
        absU,
        mirageZ: h + 0.4 + rHover * 2.1,
        halfSpanS,
        halfSpanU,
        cosYaw: Math.cos(yawRad),
        sinYaw: Math.sin(yawRad),
        intensity: (biomeMode === 'mirage-rich' ? 0.72 : 0.54) + 0.28 * flatnessBoost,
        phase01,
      };
    };

    // Traverse in concentric outward shells around the camera so maxInstances caps never bias one side
    // of a wide flat Salar pan and always surround the explorer symmetrically across 55..680 m.
    for (let shell = 0; shell <= gridRadius; shell++) {
      for (let duCell = -shell; duCell <= shell; duCell++) {
        const iu = centerCellU + duCell;
        const cellCenterU = (iu + 0.5) * cellSizeM;
        if (Math.abs(cellCenterU) > halfWidth) continue;

        for (let dsCell = -shell; dsCell <= shell; dsCell++) {
          if (shell > 0 && Math.abs(duCell) < shell && Math.abs(dsCell) < shell) continue;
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
    }

    this.#syncOut.cacheHit = false;
    this.#syncOut.probes = probes;
    return this.#syncOut;
  }
}

/**
 * Packs visible sunlit salar & desert heat-mirage reflection pools into `out` (12 floats /
 * 48 bytes per instance) with zero per-frame allocations on warm frames.
 */
export function packSaltMirageInto(
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camH: number,
  sunElevRad: number,
  sunVisible: number,
  active: boolean,
  sampler: SaltMirageHeightSampler,
  cache: SaltMirageCellCache,
  out: Float32Array,
  opts: PackSaltMirageOptions = {},
  resultOut?: MutablePackSaltMirageResult,
): PackSaltMirageResult {
  // Fast pre-check before touching AGL terrain sampler.
  const preSkip = saltMirageSkipReason(ring, sunElevRad, sunVisible, 0, active);
  if (preSkip !== 'ok' || !ring) {
    return writePackResult(resultOut, preSkip, 0, false, 0);
  }

  const circ = ring.circumferenceM;
  if (
    !Number.isFinite(circ) ||
    circ <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !Number.isFinite(camS) ||
    !Number.isFinite(camU)
  ) {
    return writePackResult(resultOut, 'no-flats', 0, false, 0);
  }

  const aglSample = cache.sampleGroundH(ring, sampler, camS, camU);
  const camAglM = camH - Math.max(0, aglSample.groundH);
  const skip = saltMirageSkipReason(ring, sunElevRad, sunVisible, camAglM, active);
  if (skip !== 'ok') {
    return writePackResult(resultOut, skip, 0, aglSample.probes === 0, aglSample.probes);
  }

  const cellSizeM = opts.cellSizeM ?? SALT_MIRAGE_CELL_SIZE_M;
  const gridRadius = opts.gridRadius ?? SALT_MIRAGE_GRID_RADIUS;
  const probeStepM = opts.probeStepM ?? 36;
  const spawnChance = opts.spawnChance ?? 0.88;
  const maxByBuf = Math.floor(out.length / SALT_MIRAGE_INSTANCE_FLOATS);
  const maxInstances = Math.min(
    maxByBuf,
    opts.maxInstances ?? SALT_MIRAGE_MAX_INSTANCES,
    SALT_MIRAGE_MAX_INSTANCES,
  );
  if (maxInstances <= 0) {
    return writePackResult(resultOut, 'uninitialized', 0, false, aglSample.probes);
  }

  const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
  const centerCellS = floorMod(Math.floor(floorMod(camS, circ) / cellSizeM), totalCellsS);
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
  const totalProbes = aglSample.probes + synced.probes;

  const anchors = cache.anchors;
  const maxDistSq = SALT_MIRAGE_FAR_FADE_M * SALT_MIRAGE_FAR_FADE_M;
  let visible = 0;

  for (let i = 0; i < anchors.length && visible < maxInstances; i++) {
    const a = anchors[i];
    if (!a) continue;
    const ds = wrapDeltaS(a.absS, camS, circ);
    const du = a.absU - camU;
    const d2 = ds * ds + du * du;
    // Authentic receding mirage: cull pools entirely within immediate feet (< 28 m) or beyond 680 m.
    if (d2 > maxDistSq || d2 < 28 * 28) continue;

    const base = visible * SALT_MIRAGE_INSTANCE_FLOATS;
    // vec4[0]: ds, du, mirageZ, intensity
    out[base] = ds;
    out[base + 1] = du;
    out[base + 2] = a.mirageZ;
    out[base + 3] = a.intensity;
    // vec4[1]: halfSpanS, halfSpanU, cosYaw, sinYaw
    out[base + 4] = a.halfSpanS;
    out[base + 5] = a.halfSpanU;
    out[base + 6] = a.cosYaw;
    out[base + 7] = a.sinYaw;
    // vec4[2]: phase01, nearEvapM, farFadeM, reserved
    out[base + 8] = a.phase01;
    out[base + 9] = SALT_MIRAGE_NEAR_EVAP_M;
    out[base + 10] = SALT_MIRAGE_FAR_FADE_M;
    out[base + 11] = 0;
    visible++;
  }

  if (visible === 0) {
    return writePackResult(
      resultOut,
      'no-flats',
      0,
      synced.cacheHit && aglSample.probes === 0,
      totalProbes,
    );
  }

  return writePackResult(
    resultOut,
    'ok',
    visible,
    synced.cacheHit && aglSample.probes === 0,
    totalProbes,
  );
}
