// Deterministic sunlit salar & desert inferior heat-mirage sky-reflection pools placement
// (`?flags=salt-mirage`, unused order 381 = PASS_ORDER.clouds + 71).
// Wrap-safe 90 m flat-basin grid with warm-frame 0-probe cell cache & 0-probe AGL cache,
// zero per-frame allocations, generator-aware gating ('mirage-rich' on salt-flats-v1 /
// desert-dunes-v1 / mesa-buttes-v1, 'selective' on dry flats elsewhere, strict 0-draw 'non-arid'
// skip on glacial-icecap-v1 / alpine-fjord-v1 / coral-atoll-v1 / braided-delta-v1 / cloud-forest-v1),
// flat dry basin detection (h >= 0.2 m, slope <= 0.14), authentic receding mirage distance
// envelope (55..680 m, evaporating < 45 m), O'Neill Option B glass window-strip exclusion
// (even 6 & odd 3 bands checked at BOTH center and +-halfSpanS edges), and strict 0-draw fast-skips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createSaltMirageWasmViews,
  isSaltMirageTsFallbackForced,
  SALT_MIRAGE_WASM_MAX_CELLS,
  SALT_MIRAGE_WASM_MAX_INSTANCES,
  SALT_MIRAGE_WASM_STATIC_F32S,
  type SaltMirageWasmViews,
  SM_F64_CELL_SIZE_M,
  SM_F64_CIRC,
  SM_F64_EFFECTIVE_SPAWN,
  SM_F64_HALF_WIDTH,
  SM_F64_INV_TWO_STEP,
  SM_F64_MAX_SLOPE,
  SM_I32_BAND_PAIRS,
  SM_I32_BIOME_RICH,
  SM_I32_CENTER_CELL_S,
  SM_I32_CENTER_CELL_U,
  SM_I32_GRID_RADIUS,
  SM_I32_SEED_LO,
  SM_I32_TOTAL_CELLS_S,
} from './wasm/runtime.ts';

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

interface MutableMirageAnchor {
  absS: number;
  absU: number;
  mirageZ: number;
  halfSpanS: number;
  halfSpanU: number;
  cosYaw: number;
  sinYaw: number;
  intensity: number;
  phase01: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v === 0 ? 0 : v;
}

function floorModWasm(a: number, m: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(m) || m === 0) return Number.NaN;
  const q = Math.trunc(a / m);
  const r = a - q * m;
  if (r === 0) return 0;
  if (r < 0) {
    const wrapped = r + m;
    return wrapped >= m ? 0 : wrapped;
  }
  return r >= m ? r - m : r;
}

const sinCosScratch: [number, number] = [1, 0];

function evalSinCosPoly(theta: number, out: [number, number] = sinCosScratch): [number, number] {
  const kf = Math.floor(theta * 0.6366197723675814 + 0.5);
  const q = Math.trunc(kf) & 3;
  const r =
    theta - kf * 1.5707963267341256 - kf * 6.077100506303966e-11 - kf * 2.0222662487959506e-21;
  const r2 = r * r;
  const s =
    r *
    (1.0 +
      r2 *
        (-0.16666666666666666 +
          r2 *
            (0.008333333333333333 +
              r2 *
                (-0.0001984126984126984 +
                  r2 *
                    (0.0000027557319223985893 +
                      r2 *
                        (-2.505210838544172e-8 +
                          r2 * (1.6059043836821613e-10 + r2 * -7.647163731819816e-13)))))));
  const c =
    1.0 +
    r2 *
      (-0.5 +
        r2 *
          (0.041666666666666664 +
            r2 *
              (-0.001388888888888889 +
                r2 *
                  (0.0000248015873015873 +
                    r2 *
                      (-2.755731922398589e-7 +
                        r2 * (2.08767569878681e-9 + r2 * -1.1470745597729725e-11))))));
  if (q === 0) {
    out[0] = c;
    out[1] = s;
  } else if (q === 1) {
    out[0] = -s;
    out[1] = c;
  } else if (q === 2) {
    out[0] = -c;
    out[1] = -s;
  } else {
    out[0] = s;
    out[1] = -c;
  }
  return out;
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
  return floorModWasm(absS - camS + half, circumferenceM) - half;
}

/** Classifies generator aridity/mirage suitability. */
export function saltMirageBiomeMode(ring: RingSpec | null | undefined): SaltMirageBiomeMode {
  const gen = ring?.generator ?? '';
  if (NON_ARID_GENERATORS.has(gen)) return 'non-arid';
  if (MIRAGE_RICH_GENERATORS.has(gen)) return 'mirage-rich';
  return 'selective';
}

function isWindowStripByPairs(pairsF: number, sNorm: number): boolean {
  const f = floorModWasm(sNorm, 1.0);
  const p = floorModWasm(f * pairsF, 1.0);
  return p >= 0.5;
}

function isInOneillWindowRaw(circ: number, pairs: number, absSM: number, halfSpanM = 0): boolean {
  if (pairs <= 0 || !Number.isFinite(circ) || circ <= 0) return false;
  const spanNorm = Math.max(0, halfSpanM) / circ;
  const margin = WINDOW_STRIP_MARGIN + spanNorm;
  const sNorm = floorModWasm(absSM, circ) / circ;
  return (
    isWindowStripByPairs(pairs, sNorm) ||
    isWindowStripByPairs(pairs, floorModWasm(sNorm + margin, 1.0)) ||
    isWindowStripByPairs(pairs, floorModWasm(sNorm - margin, 1.0))
  );
}

/**
 * True when circumferential coordinate `absSM` (or either span edge `absSM +- halfSpanM`) falls
 * inside (or within `1.5%` margin of) an O'Neill Option B glass window strip.
 * Handles both even (`6`) and odd (`3`) band counts cleanly.
 */
export function isSaltMirageInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
  halfSpanM = 0,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (!ring || pairs <= 0) return false;
  return isInOneillWindowRaw(ring.circumferenceM, pairs, absSM, halfSpanM);
}

function prepSaltMirageCellsTs(views: SaltMirageWasmViews): number {
  const totalCellsS = views.cfgI32[SM_I32_TOTAL_CELLS_S] ?? 0;
  const centerCellS = views.cfgI32[SM_I32_CENTER_CELL_S] ?? 0;
  const centerCellU = views.cfgI32[SM_I32_CENTER_CELL_U] ?? 0;
  const seedLo = views.cfgI32[SM_I32_SEED_LO] ?? 0;
  const bandPairs = views.cfgI32[SM_I32_BAND_PAIRS] ?? 0;
  const gridRadius = views.cfgI32[SM_I32_GRID_RADIUS] ?? 0;
  if (totalCellsS <= 0 || gridRadius < 0 || gridRadius > 16) return 0;

  const cellSizeM = views.cfgF64[SM_F64_CELL_SIZE_M] ?? 0;
  const circ = views.cfgF64[SM_F64_CIRC] ?? 0;
  const halfWidth = views.cfgF64[SM_F64_HALF_WIDTH] ?? 0;
  const effectiveSpawn = views.cfgF64[SM_F64_EFFECTIVE_SPAWN] ?? 0;
  if (
    !Number.isFinite(cellSizeM) ||
    cellSizeM <= 0 ||
    !Number.isFinite(circ) ||
    circ <= 0 ||
    !Number.isFinite(halfWidth) ||
    halfWidth < 0 ||
    !Number.isFinite(effectiveSpawn)
  ) {
    return 0;
  }

  let candCount = 0;
  for (let shell = 0; shell <= gridRadius; shell++) {
    for (let duCell = -shell; duCell <= shell; duCell++) {
      const iu = centerCellU + duCell;
      const cellCenterU = (iu + 0.5) * cellSizeM;
      if (Math.abs(cellCenterU) > halfWidth) continue;

      for (let dsCell = -shell; dsCell <= shell; dsCell++) {
        if (shell > 0 && Math.abs(duCell) < shell && Math.abs(dsCell) < shell) continue;
        let isWrap = (centerCellS + dsCell) % totalCellsS;
        if (isWrap < 0) isWrap += totalCellsS;
        const cellCenterS = (isWrap + 0.5) * cellSizeM;
        if (bandPairs > 0 && isInOneillWindowRaw(circ, bandPairs, cellCenterS, 0)) continue;

        const rSpawn = hashCell(seedLo, isWrap, iu, 0x17b3e921);
        if (rSpawn > effectiveSpawn) continue;

        const rSpanS = hashCell(seedLo, isWrap, iu, 0x2c4a8d53);
        const halfSpanS = 42.0 + rSpanS * 30.0;
        const jitS = (hashCell(seedLo, isWrap, iu, 0x4a82d165) - 0.5) * cellSizeM * 0.55;
        const jitU = (hashCell(seedLo, isWrap, iu, 0x5d94b387) - 0.5) * cellSizeM * 0.55;
        const absS = floorModWasm(cellCenterS + jitS, circ);
        const absU = cellCenterU + jitU;
        if (Math.abs(absU) > halfWidth) continue;
        if (bandPairs > 0 && isInOneillWindowRaw(circ, bandPairs, absS, halfSpanS)) continue;
        if (candCount >= SALT_MIRAGE_WASM_MAX_CELLS) continue;

        views.candIsWrap[candCount] = isWrap;
        views.candIU[candCount] = iu;
        views.candAbsS[candCount] = absS;
        views.candAbsU[candCount] = absU;
        candCount++;
      }
    }
  }
  return candCount;
}

function evalSaltMirageCellsTs(views: SaltMirageWasmViews, candCount: number): number {
  if (candCount <= 0 || candCount > SALT_MIRAGE_WASM_MAX_CELLS) return 0;
  const maxSlope = views.cfgF64[SM_F64_MAX_SLOPE] ?? 0;
  const invTwoStep = views.cfgF64[SM_F64_INV_TWO_STEP] ?? 0;
  if (
    !Number.isFinite(maxSlope) ||
    maxSlope <= 0 ||
    !Number.isFinite(invTwoStep) ||
    invTwoStep <= 0
  ) {
    return 0;
  }

  const seedLo = views.cfgI32[SM_I32_SEED_LO] ?? 0;
  const biomeRich = (views.cfgI32[SM_I32_BIOME_RICH] ?? 0) === 1;
  const slopeFloor = Math.max(0.01, maxSlope);
  const baseIntensity = biomeRich ? 0.72 : 0.54;
  let aCount = 0;

  for (let c = 0; c < candCount; c++) {
    const h = views.probeH[c] ?? Number.NaN;
    if (!Number.isFinite(h) || h < SALT_MIRAGE_MIN_HEIGHT_M) continue;

    const hSp = views.probeSp[c] ?? Number.NaN;
    const hSm = views.probeSm[c] ?? Number.NaN;
    const hUp = views.probeUp[c] ?? Number.NaN;
    const hUm = views.probeUm[c] ?? Number.NaN;
    if (
      !Number.isFinite(hSp) ||
      !Number.isFinite(hSm) ||
      !Number.isFinite(hUp) ||
      !Number.isFinite(hUm)
    ) {
      continue;
    }
    if (Math.min(hSp, hSm, hUp, hUm) < 0.1) continue;

    const gradS = (hSp - hSm) * invTwoStep;
    const gradU = (hUp - hUm) * invTwoStep;
    const slope = Math.sqrt(gradS * gradS + gradU * gradU);
    if (slope > maxSlope) continue;

    const isWrap = views.candIsWrap[c] ?? 0;
    const iu = views.candIU[c] ?? 0;
    const flatnessBoost = clamp(1.0 - slope / slopeFloor, 0.35, 1.0);
    const yawRad = hashCell(seedLo, isWrap, iu, 0x7c3a9d25) * Math.PI * 2.0;
    const trig = evalSinCosPoly(yawRad);

    views.anchorAbsS[aCount] = views.candAbsS[c] ?? 0;
    views.anchorAbsU[aCount] = views.candAbsU[c] ?? 0;
    const sOff = aCount * SALT_MIRAGE_WASM_STATIC_F32S;
    views.anchorStaticF32[sOff] = h + 0.4 + hashCell(seedLo, isWrap, iu, 0x6b1e7f43) * 2.1;
    views.anchorStaticF32[sOff + 1] = baseIntensity + 0.28 * flatnessBoost;
    views.anchorStaticF32[sOff + 2] = 42.0 + hashCell(seedLo, isWrap, iu, 0x2c4a8d53) * 30.0;
    views.anchorStaticF32[sOff + 3] = 42.0 + hashCell(seedLo, isWrap, iu, 0x3e6f1c79) * 30.0;
    views.anchorStaticF32[sOff + 4] = trig[0];
    views.anchorStaticF32[sOff + 5] = trig[1];
    views.anchorStaticF32[sOff + 6] = hashCell(seedLo, isWrap, iu, 0x8e5c2b97);
    aCount++;
  }
  return aCount;
}

function packSaltMirageInstancesTs(
  views: SaltMirageWasmViews,
  anchorCount: number,
  maxInstances: number,
  camS: number,
  camU: number,
  circ: number,
  out: Float32Array,
): number {
  if (anchorCount <= 0 || anchorCount > SALT_MIRAGE_WASM_MAX_CELLS) return 0;
  if (maxInstances <= 0 || maxInstances > SALT_MIRAGE_WASM_MAX_INSTANCES) return 0;
  if (!Number.isFinite(camS) || !Number.isFinite(camU) || !Number.isFinite(circ)) return 0;

  const sf32 = views.anchorStaticF32;
  let visible = 0;
  for (let i = 0; i < anchorCount && visible < maxInstances; i++) {
    const absS = views.anchorAbsS[i] ?? 0;
    const absU = views.anchorAbsU[i] ?? 0;
    const ds = wrapDeltaS(absS, camS, circ);
    const du = absU - camU;
    const d2 = ds * ds + du * du;
    if (d2 > 462_400.0 || d2 < 784.0) continue;

    const sOff = i * SALT_MIRAGE_WASM_STATIC_F32S;
    const base = visible * SALT_MIRAGE_INSTANCE_FLOATS;
    out[base] = ds;
    out[base + 1] = du;
    out[base + 2] = sf32[sOff] ?? 0;
    out[base + 3] = sf32[sOff + 1] ?? 0;
    out[base + 4] = sf32[sOff + 2] ?? 42;
    out[base + 5] = sf32[sOff + 3] ?? 42;
    out[base + 6] = sf32[sOff + 4] ?? 1;
    out[base + 7] = sf32[sOff + 5] ?? 0;
    out[base + 8] = sf32[sOff + 6] ?? 0;
    out[base + 9] = SALT_MIRAGE_NEAR_EVAP_M;
    out[base + 10] = SALT_MIRAGE_FAR_FADE_M;
    out[base + 11] = 0;
    visible++;
  }
  return visible;
}

function syncMirageAnchorPool(
  anchors: CachedMirageAnchor[],
  pool: MutableMirageAnchor[],
  views: SaltMirageWasmViews,
  anchorCount: number,
): void {
  const sf32 = views.anchorStaticF32;
  for (let i = 0; i < anchorCount; i++) {
    const sOff = i * SALT_MIRAGE_WASM_STATIC_F32S;
    let slot = pool[i];
    if (!slot) {
      slot = {
        absS: 0,
        absU: 0,
        mirageZ: 0,
        halfSpanS: 42,
        halfSpanU: 42,
        cosYaw: 1,
        sinYaw: 0,
        intensity: 0.72,
        phase01: 0,
      };
      pool.push(slot);
    }
    slot.absS = views.anchorAbsS[i] ?? 0;
    slot.absU = views.anchorAbsU[i] ?? 0;
    slot.mirageZ = sf32[sOff] ?? 0;
    slot.intensity = sf32[sOff + 1] ?? 0.72;
    slot.halfSpanS = sf32[sOff + 2] ?? 42;
    slot.halfSpanU = sf32[sOff + 3] ?? 42;
    slot.cosYaw = sf32[sOff + 4] ?? 1;
    slot.sinYaw = sf32[sOff + 5] ?? 0;
    slot.phase01 = sf32[sOff + 6] ?? 0;
    anchors[i] = slot;
  }
  anchors.length = anchorCount;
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
  anchorCount = 0;
  linearMemReady = false;
  readonly wasmViews: SaltMirageWasmViews = createSaltMirageWasmViews();
  readonly #anchorPool: MutableMirageAnchor[] = [];
  readonly #anchors: CachedMirageAnchor[] = [];
  #anchorsSynced = true;
  readonly #groundOut = { groundH: 0, probes: 0 };
  readonly #syncOut = { cacheHit: false, probes: 0 };

  get anchors(): readonly CachedMirageAnchor[] {
    if (!this.#anchorsSynced && this.linearMemReady) {
      syncMirageAnchorPool(this.#anchors, this.#anchorPool, this.wasmViews, this.anchorCount);
      this.#anchorsSynced = true;
    }
    return this.#anchors;
  }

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
    this.anchorCount = 0;
    this.linearMemReady = false;
    this.#anchors.length = 0;
    this.#anchorsSynced = true;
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
    const cs = floorMod(Math.floor(camS / step), totalS);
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
    this.anchorCount = 0;
    this.#anchors.length = 0;
    this.#anchorsSynced = false;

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

    const maxCellsSide = gridRadius * 2 + 1;
    if (
      gridRadius >= 0 &&
      gridRadius <= 16 &&
      maxCellsSide * maxCellsSide <= SALT_MIRAGE_WASM_MAX_CELLS
    ) {
      this.linearMemReady = true;
      const views = this.wasmViews;
      views.cfgI32[SM_I32_TOTAL_CELLS_S] = totalCellsS;
      views.cfgI32[SM_I32_CENTER_CELL_S] = centerCellS;
      views.cfgI32[SM_I32_CENTER_CELL_U] = centerCellU;
      views.cfgI32[SM_I32_SEED_LO] = seedLo;
      views.cfgI32[SM_I32_BAND_PAIRS] = windowBandPairCount(ring);
      views.cfgI32[SM_I32_GRID_RADIUS] = gridRadius;
      views.cfgI32[SM_I32_BIOME_RICH] = biomeMode === 'mirage-rich' ? 1 : 0;

      views.cfgF64[SM_F64_CELL_SIZE_M] = cellSizeM;
      views.cfgF64[SM_F64_CIRC] = circ;
      views.cfgF64[SM_F64_HALF_WIDTH] = halfWidth;
      views.cfgF64[SM_F64_EFFECTIVE_SPAWN] = effectiveSpawn;
      views.cfgF64[SM_F64_MAX_SLOPE] = maxSlope;
      views.cfgF64[SM_F64_INV_TWO_STEP] = invTwoStep;

      const useWasm =
        views.hasWasm &&
        !isSaltMirageTsFallbackForced() &&
        views.prepSaltMirageCells !== null &&
        views.evalSaltMirageCells !== null;
      const candCount =
        useWasm && views.prepSaltMirageCells
          ? views.prepSaltMirageCells()
          : prepSaltMirageCellsTs(views);

      for (let c = 0; c < candCount; c++) {
        const absS = views.candAbsS[c] ?? 0;
        const absU = views.candAbsU[c] ?? 0;
        const h = sampler(ring, absS, absU);
        probes++;
        views.probeH[c] = h;
        if (!Number.isFinite(h) || h < SALT_MIRAGE_MIN_HEIGHT_M) continue;

        const spS = absS + probeStepM;
        const smS = absS - probeStepM;
        views.probeSp[c] = sampler(ring, spS >= 0 && spS < circ ? spS : floorMod(spS, circ), absU);
        views.probeSm[c] = sampler(ring, smS >= 0 && smS < circ ? smS : floorMod(smS, circ), absU);
        views.probeUp[c] = sampler(ring, absS, absU + probeStepM);
        views.probeUm[c] = sampler(ring, absS, absU - probeStepM);
        probes += 4;
      }

      this.anchorCount =
        useWasm && views.evalSaltMirageCells
          ? views.evalSaltMirageCells(candCount)
          : evalSaltMirageCellsTs(views, candCount);
    } else {
      this.linearMemReady = false;
      this.#anchorsSynced = true;
      for (let shell = 0; shell <= gridRadius; shell++) {
        for (let duCell = -shell; duCell <= shell; duCell++) {
          const iu = centerCellU + duCell;
          const cellCenterU = (iu + 0.5) * cellSizeM;
          if (Math.abs(cellCenterU) > halfWidth) continue;

          for (let dsCell = -shell; dsCell <= shell; dsCell++) {
            if (shell > 0 && Math.abs(duCell) < shell && Math.abs(dsCell) < shell) continue;
            const isWrap = floorMod(centerCellS + dsCell, totalCellsS);
            const cellCenterS = (isWrap + 0.5) * cellSizeM;
            if (isSaltMirageInOneillWindow(ring, cellCenterS, 0)) continue;

            const rSpawn = hashCell(seedLo, isWrap, iu, 0x17b3e921);
            if (rSpawn > effectiveSpawn) continue;

            const rSpanS = hashCell(seedLo, isWrap, iu, 0x2c4a8d53);
            const rSpanU = hashCell(seedLo, isWrap, iu, 0x3e6f1c79);
            const halfSpanS = 42 + rSpanS * 30;
            const halfSpanU = 42 + rSpanU * 30;

            const jitS = (hashCell(seedLo, isWrap, iu, 0x4a82d165) - 0.5) * cellSizeM * 0.55;
            const jitU = (hashCell(seedLo, isWrap, iu, 0x5d94b387) - 0.5) * cellSizeM * 0.55;
            const absS = floorMod(cellCenterS + jitS, circ);
            const absU = cellCenterU + jitU;
            if (Math.abs(absU) > halfWidth) continue;
            if (isSaltMirageInOneillWindow(ring, absS, halfSpanS)) continue;

            const h = sampler(ring, absS, absU);
            probes++;
            if (!Number.isFinite(h) || h < SALT_MIRAGE_MIN_HEIGHT_M) {
              continue;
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
              continue;
            }
            if (Math.min(hSp, hSm, hUp, hUm) < 0.1) continue;
            const gradS = (hSp - hSm) * invTwoStep;
            const gradU = (hUp - hUm) * invTwoStep;
            const slope = Math.hypot(gradS, gradU);
            if (slope > maxSlope) continue;

            const rHover = hashCell(seedLo, isWrap, iu, 0x6b1e7f43);
            const yawRad = hashCell(seedLo, isWrap, iu, 0x7c3a9d25) * Math.PI * 2;
            const phase01 = hashCell(seedLo, isWrap, iu, 0x8e5c2b97);
            const flatnessBoost = clamp(1 - slope / Math.max(0.01, maxSlope), 0.35, 1.0);
            const trig = evalSinCosPoly(yawRad);

            this.#anchors.push({
              absS,
              absU,
              mirageZ: h + 0.4 + rHover * 2.1,
              halfSpanS,
              halfSpanU,
              cosYaw: trig[0],
              sinYaw: trig[1],
              intensity: (biomeMode === 'mirage-rich' ? 0.72 : 0.54) + 0.28 * flatnessBoost,
              phase01,
            });
          }
        }
      }
      this.anchorCount = this.#anchors.length;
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
  const totalProbes = aglSample.probes + synced.probes;

  let visible = 0;
  if (cache.linearMemReady && maxInstances <= SALT_MIRAGE_WASM_MAX_INSTANCES) {
    const views = cache.wasmViews;
    const canUseWasm =
      !isSaltMirageTsFallbackForced() && views.hasWasm && views.packSaltMirageInstances !== null;
    if (canUseWasm && views.packSaltMirageInstances) {
      visible = views.packSaltMirageInstances(cache.anchorCount, maxInstances, camS, camU, circ);
      const copyCount = visible * SALT_MIRAGE_INSTANCE_FLOATS;
      const src = views.instances;
      for (let k = 0; k < copyCount; k++) {
        out[k] = src[k] ?? 0;
      }
    } else {
      visible = packSaltMirageInstancesTs(
        views,
        cache.anchorCount,
        maxInstances,
        camS,
        camU,
        circ,
        out,
      );
    }
  } else {
    const anchors = cache.anchors;
    const maxDistSq = SALT_MIRAGE_FAR_FADE_M * SALT_MIRAGE_FAR_FADE_M;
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
