// Deterministic high-altitude glider & dirigible condensation contrails placement
// (`?flags=wingtip-trails`, order 353 = PASS_ORDER.clouds + 43).
// Wrap-safe high-altitude aerial corridors (`600–4,200 m` on open rings; `0.15–0.45 * R` on closed
// O'Neill cylinders with strict Option B glass window-strip exclusion). Zero GPU API dependencies
// and zero per-frame heap allocations.
import { absS, floorMod, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { getWingtipTrailsWasmRuntime, WINGTIP_TRAILS_WASM_MAX_OUT } from './wasm/index.ts';

/** Feature flag gating high-altitude glider & dirigible condensation contrails (`?flags=wingtip-trails`). */
export const WINGTIP_TRAILS_FLAG = 'wingtip-trails';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 43 = 353` (cleanly disjoint from `sky-rainbow`
 * 351, `airglow-limb` 352, and `starwell-beams` 356, strictly before `PASS_ORDER.resolve` 800).
 */
export const WINGTIP_TRAILS_PASS_ORDER = PASS_ORDER.clouds + 43; // 353

/** Nominal aerial corridor grid cell spacing (metres) on open rings. */
export const WINGTIP_TRAILS_CELL_M = 2048;
/** Maximum visible twin-ribbon contrails rendered in 1 single instanced draw call. */
export const WINGTIP_TRAILS_MAX_CONTRAILS = 24;
/** Segments per wingtip ribbon (2 twin wingtip ribbons x 12 segments x 6 verts = 144 verts/instance). */
export const WINGTIP_TRAILS_SEGMENTS = 12;
export const WINGTIP_TRAILS_VERTS_PER_INSTANCE = 2 * WINGTIP_TRAILS_SEGMENTS * 6;
/** 4 x vec4<f32> = 64 bytes per packed contrail instance. */
export const WINGTIP_TRAILS_INSTANCE_FLOATS = 16;
export const WINGTIP_TRAILS_INSTANCE_BYTES = WINGTIP_TRAILS_INSTANCE_FLOATS * 4;
/** 5 x vec4<f32> = 80 bytes per uniform block. */
export const WINGTIP_TRAILS_UNIFORM_FLOATS = 20;
export const WINGTIP_TRAILS_UNIFORM_BYTES = WINGTIP_TRAILS_UNIFORM_FLOATS * 4;
/** Minimum atmospheric density below which no condensation contrails can form. */
export const WINGTIP_TRAILS_MIN_DENSITY = 0.02;
/** WCAG-calm translucent contrail alpha cap. */
export const WINGTIP_TRAILS_MAX_ALPHA = 0.36;
/** Altitude corridor bounds on open rings (metres). */
export const WINGTIP_TRAILS_OPEN_MIN_ALT_M = 600;
export const WINGTIP_TRAILS_OPEN_MAX_ALT_M = 4200;
/** Altitude corridor bounds on closed O'Neill cylinders (fraction of cylinder radius `R`). */
export const WINGTIP_TRAILS_ONEILL_MIN_ALT_FRAC = 0.15;
export const WINGTIP_TRAILS_ONEILL_MAX_ALT_FRAC = 0.45;

export type WingtipTrailsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'no-trails'
  | 'zero-viewport';

export interface WingtipTrailsPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: WingtipTrailsSkipReason;
  usedF16: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function hashU32(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function mixHashU32(h: number, salt: number): number {
  let x = (h ^ Math.imul(salt | 0, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function seedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x243f6a88;
}

function detFloorMod(a: number, n: number): number {
  const m = a - Math.trunc(a / n) * n;
  if (m === 0) return 0;
  if (m < 0) {
    const w = m + n;
    return w >= n ? 0 : w;
  }
  return m;
}

function detTrig(x: number, needCos: 0 | 1): number {
  const qf = Math.floor(x * 0.6366197723675814 + 0.5);
  let r = x - qf * 1.5707963267341256;
  r = r - qf * 6.077100506301006e-11;
  r = r - qf * 2.0222662487959506e-21;
  const r2 = r * r;
  const idx = ((qf | 0) + needCos) & 3;
  const sign = idx >= 2 ? -1.0 : 1.0;
  if ((idx & 1) !== 0) {
    let poly = 2.08767569878681e-9;
    poly = -2.755731922398589e-7 + r2 * poly;
    poly = 2.48015873015873e-5 + r2 * poly;
    poly = -0.001388888888888889 + r2 * poly;
    poly = 0.041666666666666664 + r2 * poly;
    poly = -0.5 + r2 * poly;
    return sign * (1.0 + r2 * poly);
  }
  let poly = 1.6059043836821613e-10;
  poly = -2.505210838544172e-8 + r2 * poly;
  poly = 2.7557319223985893e-6 + r2 * poly;
  poly = -1.984126984126984e-4 + r2 * poly;
  poly = 0.008333333333333333 + r2 * poly;
  poly = -0.16666666666666666 + r2 * poly;
  return sign * (r + r * (r2 * poly));
}

function detWrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = detFloorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

function isStripWinDet(sNorm: number, pairs: number): boolean {
  return detFloorMod(detFloorMod(sNorm, 1) * pairs, 1) >= 0.5;
}

function isContrailInWindowFast(absSCoord: number, circM: number, pairs: number): boolean {
  const sNorm = detFloorMod(absSCoord, circM) / circM;
  return (
    isStripWinDet(sNorm, pairs) ||
    isStripWinDet(sNorm - 0.015, pairs) ||
    isStripWinDet(sNorm + 0.015, pairs)
  );
}

/**
 * Returns `true` when `absSCoord` lies inside (or within a 1.5% angular safety margin of)
 * a transparent glass window strip on a banded O'Neill Option B cylinder (`ends === 'caps'`,
 * `bands >= 2`). Always `false` on open rings and Option A continuous cylinders.
 */
export function isContrailInOneillWindow(ring: RingSpec, absSCoord: number): boolean {
  if (!isCappedCylinder(ring)) return false;
  const bands = ring.bands;
  if (typeof bands !== 'number' || !Number.isFinite(bands) || bands < 2) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;

  const sNorm = floorMod(absSCoord, circM) / circM;
  const margin = 0.015;
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, sNorm - margin)) return true;
  if (isOneillWindowStrip(ring, sNorm + margin)) return true;
  return false;
}

/**
 * Fast-skip gate guaranteeing `0` GPU work on airless worlds (`density <= 0.02`),
 * wrecked habitats, or inactive pass state.
 */
export function wingtipTrailsSkipReason(
  ring: RingSpec | null | undefined,
  active = true,
): WingtipTrailsSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= WINGTIP_TRAILS_MIN_DENSITY) return 'vacuum';
  return 'ok';
}

export interface PackWingtipTrailsOptions {
  /** Override minimum distance (m) for focused tests. */
  readonly minDistM?: number;
  /** Override maximum distance (m) for focused tests. */
  readonly maxDistM?: number;
  /** Override corridor spawn probability (0..1). */
  readonly spawnChance?: number;
}

/**
 * Pure TypeScript reference implementation of `packWingtipTrailsInto`, used as automatic
 * fallback when WebAssembly is disabled or parameters exceed WASM bounds.
 */
export function packWingtipTrailsIntoTs(
  ring: RingSpec,
  view: Readonly<ViewState>,
  animTimeS: number,
  out: Float32Array,
  opts: PackWingtipTrailsOptions = {},
): number {
  const maxOut = Math.min(
    WINGTIP_TRAILS_MAX_CONTRAILS,
    Math.floor(out.length / WINGTIP_TRAILS_INSTANCE_FLOATS),
  );
  if (maxOut <= 0) return 0;
  if (wingtipTrailsSkipReason(ring, true) !== 'ok') return 0;

  const circM = ring.circumferenceM;
  const widthM = ring.widthM;
  const radiusM = ring.radiusM;
  if (
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(widthM) ||
    widthM <= 0 ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0
  ) {
    return 0;
  }

  const capped = isCappedCylinder(ring);
  const halfW = widthM * 0.5;
  const uLimit = capped ? halfW * 0.82 : halfW * 0.94;
  const camAbsS = detFloorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const safeTime = Number.isFinite(animTimeS) ? animTimeS : 0;
  if (!Number.isFinite(camAbsS)) return 0;

  const nominalCell = capped
    ? Math.min(WINGTIP_TRAILS_CELL_M, Math.max(820, radiusM * 0.36))
    : WINGTIP_TRAILS_CELL_M;
  const cellsAround = Math.max(4, Math.round(circM / nominalCell));
  const cellS = circM / cellsAround;
  const cellU = nominalCell;

  const defaultMinDist = capped ? Math.min(450, radiusM * 0.16) : 650;
  const defaultMaxDist = capped ? Math.min(11_000, radiusM * 2.1) : 12_500;
  const minDistM = clamp(opts.minDistM ?? defaultMinDist, 100, 35_000);
  const maxDistM = clamp(opts.maxDistM ?? defaultMaxDist, minDistM + 200, 45_000);
  const minDistSq = minDistM * minDistM;
  const maxDistSq = maxDistM * maxDistM;

  const airDensity = clamp(ring.atmosphere?.density ?? 1, 0, 2);
  const baseSpawnChance = clamp(
    opts.spawnChance ?? 0.28 + 0.12 * Math.min(airDensity, 1.4),
    0.05,
    0.95,
  );
  const densScale = Math.min(1.15, 0.55 + airDensity * 0.5);
  const pairs = windowBandPairCount(ring);
  const isBandedOneill =
    capped && typeof ring.bands === 'number' && Number.isFinite(ring.bands) && ring.bands >= 2;

  const seed = seedLow32(ring);
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);
  const radiusCellsS = Math.min(Math.floor(cellsAround * 0.5), Math.ceil(maxDistM / cellS) + 1);
  const radiusCellsU = Math.ceil(maxDistM / cellU) + 1;
  const maxRing = Math.max(radiusCellsS, radiusCellsU);

  let count = 0;
  for (let ringIdx = 0; ringIdx <= maxRing && count < maxOut; ringIdx++) {
    for (let dsCell = -ringIdx; dsCell <= ringIdx && count < maxOut; dsCell++) {
      if (Math.abs(dsCell) > radiusCellsS) continue;
      for (let duCell = -ringIdx; duCell <= ringIdx && count < maxOut; duCell++) {
        if (Math.abs(duCell) > radiusCellsU) continue;
        if (ringIdx > 0 && Math.abs(dsCell) !== ringIdx && Math.abs(duCell) !== ringIdx) {
          continue;
        }

        const cS = detFloorMod(camCellS + dsCell, cellsAround);
        const cU = camCellU + duCell;
        const h0 = hashU32(seed ^ 0x4a39b70d, cS, cU);
        if (hashUnit(h0) > baseSpawnChance) continue;

        const h1 = hashU32(seed ^ 0x12fad5c9, cS * 19 + 5, cU * 37 + 13);
        const h2 = hashU32(seed ^ 0x8e51d3a1, cS * 23 + 7, cU * 41 + 17);

        // Heading: inside banded O'Neill cylinders, fly along the cylinder axis (+u / -u) so
        // corridors stay naturally centered over land strips; on open rings sweep all 360 deg.
        const heading = isBandedOneill
          ? (hashUnit(h1) > 0.5 ? Math.PI * 0.5 : -Math.PI * 0.5) +
            (hashUnit(mixHashU32(h1, 101)) - 0.5) * 0.24
          : hashUnit(h1) * Math.PI * 2;
        const dirS = detTrig(heading, 1);
        const dirU = detTrig(heading, 0);

        // Smooth glider advance along its corridor (wrapped safely within its cell stride; 0 under reducedMotion).
        const speedMps = 34 + hashUnit(mixHashU32(h1, 211)) * 44; // 34..78 m/s soaring gliders & dirigibles
        const travelPhase = detFloorMod(safeTime * speedMps, cellS) - cellS * 0.5;

        const jitterS = (0.15 + 0.7 * hashUnit(mixHashU32(h0, 307))) * cellS;
        const jitterU = (0.15 + 0.7 * hashUnit(mixHashU32(h0, 409))) * cellU;
        const noseAbsS = detFloorMod(cS * cellS + jitterS + dirS * travelPhase, circM);
        const noseU = cU * cellU + jitterU + dirU * travelPhase;

        if (Math.abs(noseU) > uLimit) continue;

        const ds = detWrapDeltaS(noseAbsS, camAbsS, circM);
        const du = noseU - camU;
        const distSq = ds * ds + du * du;
        if (distSq < minDistSq || distSq > maxDistSq) continue;

        const trailLenM = capped ? 360 + hashUnit(h2) * 520 : 950 + hashUnit(h2) * 1450;

        // Strictly exclude O'Neill Option B glass window strips at nose, midpoint, and dissipating tail.
        if (
          pairs > 0 &&
          (isContrailInWindowFast(noseAbsS, circM, pairs) ||
            isContrailInWindowFast(noseAbsS - dirS * trailLenM * 0.5, circM, pairs) ||
            isContrailInWindowFast(noseAbsS - dirS * trailLenM, circM, pairs))
        ) {
          continue;
        }

        const altM = capped
          ? radiusM *
            (WINGTIP_TRAILS_ONEILL_MIN_ALT_FRAC +
              hashUnit(mixHashU32(h2, 503)) *
                (WINGTIP_TRAILS_ONEILL_MAX_ALT_FRAC - WINGTIP_TRAILS_ONEILL_MIN_ALT_FRAC))
          : WINGTIP_TRAILS_OPEN_MIN_ALT_M +
            hashUnit(mixHashU32(h2, 503)) *
              (WINGTIP_TRAILS_OPEN_MAX_ALT_M - WINGTIP_TRAILS_OPEN_MIN_ALT_M);

        const wingHalfSpanM = capped
          ? 10 + hashUnit(mixHashU32(h2, 607)) * 14
          : 18 + hashUnit(mixHashU32(h2, 607)) * 26;
        const baseRibbonW = capped
          ? 4.5 + hashUnit(mixHashU32(h0, 709)) * 4.5
          : 8.5 + hashUnit(mixHashU32(h0, 709)) * 9.0;
        // Subtle sweeping banking arc curvature along the trailing ribbon.
        const curveAmpM = (capped ? 35 : 110) * (hashUnit(mixHashU32(h1, 809)) - 0.5) * 2;
        const curlFreq = 2.6 + hashUnit(mixHashU32(h2, 907)) * 3.2;
        const phase01 = hashUnit(mixHashU32(h0, 1009));
        const density = (0.58 + 0.42 * hashUnit(mixHashU32(h1, 1103))) * densScale;
        // Gentle thermal climb/glide slope along trail (full [-60, +60] m spread on open rings).
        const climbDropM = (hashUnit(mixHashU32(h2, 1201)) - 0.5) * (capped ? 40 : 120);

        const o = count * WINGTIP_TRAILS_INSTANCE_FLOATS;
        // noseAndAlt: (ds, du, altM, trailLenM)
        out[o] = ds;
        out[o + 1] = du;
        out[o + 2] = altM;
        out[o + 3] = trailLenM;
        // dirAndSpan: (dirS, dirU, wingHalfSpanM, baseRibbonW)
        out[o + 4] = dirS;
        out[o + 5] = dirU;
        out[o + 6] = wingHalfSpanM;
        out[o + 7] = baseRibbonW;
        // curveAndCurl: (curveAmpM, curlFreq, phase01, density)
        out[o + 8] = curveAmpM;
        out[o + 9] = curlFreq;
        out[o + 10] = phase01;
        out[o + 11] = density;
        // extra: (climbDropM, 0, 0, 0)
        out[o + 12] = climbDropM;
        out[o + 13] = 0;
        out[o + 14] = 0;
        out[o + 15] = 0;
        count++;
      }
    }
  }

  return count;
}

/**
 * Deterministically packs up to `WINGTIP_TRAILS_MAX_CONTRAILS` high-altitude soaring glider &
 * dirigible twin-ribbon condensation contrails around `view` into `out` (zero heap allocations).
 *
 * - Seamless wrap across `s = 0 / circumferenceM`.
 * - Altitude strictly inside `600..4,200 m` on open rings and `0.15..0.45 * R` on closed O'Neill cylinders.
 * - Strictly excludes O'Neill Option B window strips at nose, midpoint, and dissipating tail.
 * - Passes `animTimeS = 0` under `reducedMotion` so glider advance and vortex curls freeze bit-exact.
 */
export function packWingtipTrailsInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  animTimeS: number,
  out: Float32Array,
  opts: PackWingtipTrailsOptions = {},
): number {
  const maxOut = Math.min(
    WINGTIP_TRAILS_MAX_CONTRAILS,
    Math.floor(out.length / WINGTIP_TRAILS_INSTANCE_FLOATS),
  );
  if (maxOut <= 0) return 0;
  if (wingtipTrailsSkipReason(ring, true) !== 'ok') return 0;

  const circM = ring.circumferenceM;
  const widthM = ring.widthM;
  const radiusM = ring.radiusM;
  if (
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(widthM) ||
    widthM <= 0 ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0
  ) {
    return 0;
  }

  const capped = isCappedCylinder(ring);
  const halfW = widthM * 0.5;
  const uLimit = capped ? halfW * 0.82 : halfW * 0.94;
  const camAbsS = detFloorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const safeTime = Number.isFinite(animTimeS) ? animTimeS : 0;
  if (!Number.isFinite(camAbsS)) return 0;

  const nominalCell = capped
    ? Math.min(WINGTIP_TRAILS_CELL_M, Math.max(820, radiusM * 0.36))
    : WINGTIP_TRAILS_CELL_M;
  const cellsAround = Math.max(4, Math.round(circM / nominalCell));
  const cellS = circM / cellsAround;
  const cellU = nominalCell;

  const defaultMinDist = capped ? Math.min(450, radiusM * 0.16) : 650;
  const defaultMaxDist = capped ? Math.min(11_000, radiusM * 2.1) : 12_500;
  const minDistM = clamp(opts.minDistM ?? defaultMinDist, 100, 35_000);
  const maxDistM = clamp(opts.maxDistM ?? defaultMaxDist, minDistM + 200, 45_000);
  const minDistSq = minDistM * minDistM;
  const maxDistSq = maxDistM * maxDistM;

  const airDensity = clamp(ring.atmosphere?.density ?? 1, 0, 2);
  const baseSpawnChance = clamp(
    opts.spawnChance ?? 0.28 + 0.12 * Math.min(airDensity, 1.4),
    0.05,
    0.95,
  );
  const densScale = Math.min(1.15, 0.55 + airDensity * 0.5);
  const pairs = windowBandPairCount(ring);
  const isBandedOneill =
    capped && typeof ring.bands === 'number' && Number.isFinite(ring.bands) && ring.bands >= 2;

  const seed = seedLow32(ring);
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);
  const radiusCellsS = Math.min(Math.floor(cellsAround * 0.5), Math.ceil(maxDistM / cellS) + 1);
  const radiusCellsU = Math.ceil(maxDistM / cellU) + 1;
  const maxRing = Math.max(radiusCellsS, radiusCellsU);

  const rt = getWingtipTrailsWasmRuntime();
  if (
    rt === null ||
    maxOut > WINGTIP_TRAILS_WASM_MAX_OUT ||
    !Number.isSafeInteger(cellsAround) ||
    !Number.isFinite(camCellS) ||
    !Number.isFinite(camCellU) ||
    Math.abs(camCellU) + maxRing >= 0x1000000
  ) {
    return packWingtipTrailsIntoTs(ring, view, animTimeS, out, opts);
  }

  const pF = rt.paramsF64;
  pF[0] = circM;
  pF[1] = uLimit;
  pF[2] = camAbsS;
  pF[3] = camU;
  pF[4] = safeTime;
  pF[5] = cellS;
  pF[6] = cellU;
  pF[7] = cellsAround;
  pF[8] = minDistSq;
  pF[9] = maxDistSq;
  pF[10] = baseSpawnChance;
  pF[11] = radiusM;
  pF[12] = densScale;
  pF[13] = camCellS;
  pF[14] = camCellU;

  const pI = rt.paramsI32;
  pI[0] = seed | 0;
  pI[1] = capped ? 1 : 0;
  pI[2] = isBandedOneill ? 1 : 0;
  pI[3] = pairs;
  pI[4] = radiusCellsS;
  pI[5] = radiusCellsU;
  pI[6] = maxRing;
  pI[7] = maxOut;

  const count = rt.exports.packWingtipTrails();
  const src = rt.outInstances;
  for (let i = 0; i < count; i++) {
    const o = i * WINGTIP_TRAILS_INSTANCE_FLOATS;
    out[o] = src[o] as number;
    out[o + 1] = src[o + 1] as number;
    out[o + 2] = src[o + 2] as number;
    out[o + 3] = src[o + 3] as number;
    out[o + 4] = src[o + 4] as number;
    out[o + 5] = src[o + 5] as number;
    out[o + 6] = src[o + 6] as number;
    out[o + 7] = src[o + 7] as number;
    out[o + 8] = src[o + 8] as number;
    out[o + 9] = src[o + 9] as number;
    out[o + 10] = src[o + 10] as number;
    out[o + 11] = src[o + 11] as number;
    out[o + 12] = src[o + 12] as number;
    out[o + 13] = src[o + 13] as number;
    out[o + 14] = src[o + 14] as number;
    out[o + 15] = src[o + 15] as number;
  }
  return count;
}
