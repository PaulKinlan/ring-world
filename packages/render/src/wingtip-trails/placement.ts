// Deterministic high-altitude glider & dirigible condensation contrails placement
// (`?flags=wingtip-trails`, order 353 = PASS_ORDER.clouds + 43).
// Wrap-safe high-altitude aerial corridors (`600–4,200 m` on open rings; `0.15–0.45 * R` on closed
// O'Neill cylinders with strict Option B glass window-strip exclusion). Zero GPU API dependencies
// and zero per-frame heap allocations.
import {
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip } from '../sky/oneill.ts';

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
  lastUploadedBytes: number;
}

function unzero(n: number): number {
  return n === 0 ? 0 : n;
}

function mulModFinite(a: number, b: number, mod: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(mod) || !(mod > 0)) return 0;
  const aInt = Math.trunc(a);
  const aFrac = a - aInt;
  let intPart = 0;
  if (aInt !== 0) {
    if (
      Math.abs(aInt) <= 1e15 &&
      Number.isSafeInteger(b) &&
      Math.abs(aInt * b) <= Number.MAX_SAFE_INTEGER
    ) {
      intPart = floorMod(aInt * b, mod);
    } else {
      const sign = aInt < 0 ? -1 : 1;
      let rem = Math.abs(aInt);
      let term = floorMod(b, mod);
      let acc = 0;
      while (rem > 0) {
        const half = Math.floor(rem * 0.5);
        if (rem - half * 2 >= 1) {
          acc = floorMod(acc + term, mod);
        }
        term = floorMod(term + term, mod);
        rem = half;
      }
      intPart = sign < 0 ? floorMod(-acc, mod) : acc;
    }
  }
  const fracPart = aFrac !== 0 ? floorMod(aFrac * b, mod) : 0;
  return unzero(floorMod(intPart + fracPart, mod));
}

/**
 * Overflow-safe wrap of `ts0 * TILE_BASE_M + s` into `[0, circM)` (finite even at `ts0 = 1e305`,
 * normalizes `-0 -> 0`).
 */
export function wrapWingtipTrailsAbsS(
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>> | null | undefined,
  circM: number,
): number {
  if (!pos || !Number.isFinite(circM) || !(circM > 0)) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tsPart = mulModFinite(ts0, TILE_BASE_M, circM);
  const sPart = floorMod(s, circM);
  return unzero(floorMod(tsPart + sPart, circM));
}

/**
 * Zero-allocation Option B glass window band-pair count (`<= 12`). Always `0` on open rings
 * (`!isCappedCylinder(ring)`) and when `bands < 2`; defaults to `3` on capped `'oneill-banded-v1'`
 * cylinders with omitted `bands`.
 */
export function wingtipTrailsOneillBandPairCount(
  ring: Readonly<RingSpec> | null | undefined,
): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const rawBands = ring.bands;
  if (typeof rawBands === 'number') {
    if (!Number.isFinite(rawBands)) return 0;
    const b = Math.floor(rawBands);
    if (b < 2) return 0;
    const pairs = b % 2 === 0 ? Math.floor(b / 2) : b;
    return Math.min(12, Math.max(0, pairs));
  }
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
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

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Returns `true` when `absSCoord` lies inside (or within a 1.5% angular safety margin of)
 * a transparent glass window strip on a banded O'Neill Option B cylinder (`ends === 'caps'`,
 * `bands >= 2`). Always `false` on open rings and Option A continuous cylinders.
 */
export function isContrailInOneillWindow(ring: RingSpec, absSCoord: number): boolean {
  const pairs = wingtipTrailsOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0 || !Number.isFinite(absSCoord)) return false;

  const sNorm = floorMod(absSCoord, circM) / circM;
  const margin = 0.015 / pairs;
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
  const cond = typeof ring.condition === 'string' ? ring.condition.trim().toLowerCase() : '';
  if (cond === 'wrecked') return 'wrecked';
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
  const isBandedOneill = wingtipTrailsOneillBandPairCount(ring) > 0;
  const halfW = widthM * 0.5;
  const uLimit = capped ? halfW * 0.82 : halfW * 0.94;
  const camAbsS = wrapWingtipTrailsAbsS(view, circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const safeTime = Number.isFinite(animTimeS) ? animTimeS : 0;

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

        const cS = floorMod(camCellS + dsCell, cellsAround);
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
        const dirS = Math.cos(heading);
        const dirU = Math.sin(heading);

        // Smooth glider advance along its corridor (wrapped safely within its cell stride; 0 under reducedMotion).
        const speedMps = 34 + hashUnit(mixHashU32(h1, 211)) * 44; // 34..78 m/s soaring gliders & dirigibles
        const travelPhase = floorMod(safeTime * speedMps, cellS) - cellS * 0.5;

        const jitterS = (0.15 + 0.7 * hashUnit(mixHashU32(h0, 307))) * cellS;
        const jitterU = (0.15 + 0.7 * hashUnit(mixHashU32(h0, 409))) * cellU;
        const noseAbsS = floorMod(cS * cellS + jitterS + dirS * travelPhase, circM);
        const noseU = cU * cellU + jitterU + dirU * travelPhase;

        if (Math.abs(noseU) > uLimit) continue;

        const ds = wrapDeltaS(noseAbsS, camAbsS, circM);
        const du = noseU - camU;
        const distSq = ds * ds + du * du;
        if (distSq < minDistSq || distSq > maxDistSq) continue;

        const trailLenM = capped ? 360 + hashUnit(h2) * 520 : 950 + hashUnit(h2) * 1450;

        // Strictly exclude O'Neill Option B glass window strips at nose, midpoint, and dissipating tail.
        if (
          isContrailInOneillWindow(ring, noseAbsS) ||
          isContrailInOneillWindow(ring, noseAbsS - dirS * trailLenM * 0.5) ||
          isContrailInOneillWindow(ring, noseAbsS - dirS * trailLenM)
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
        const density =
          (0.58 + 0.42 * hashUnit(mixHashU32(h1, 1103))) * Math.min(1.15, 0.55 + airDensity * 0.5);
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
