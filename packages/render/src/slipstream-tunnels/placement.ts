// Deterministic high-altitude supersonic jetstream slipstream ribbons & boost-draft tubes placement
// (`?flags=slipstream-tunnels`, order 416 = PASS_ORDER.clouds + 106).
// Wrap-safe aerial slipstream corridors (`480–3,800 m` on open rings; `0.14–0.44 * R` inside
// O'Neill cylinders with Option B glass window-strip exclusion via `windowBandPairCount`),
// bounded O(1) scan around camera across all ring radii, zero GPU dependencies, zero per-frame allocs.
import { absS, floorMod, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating high-altitude supersonic jetstream slipstream ribbons (`?flags=slipstream-tunnels`). */
export const SLIPSTREAM_TUNNELS_FLAG = 'slipstream-tunnels';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 106 = 416` (cleanly disjoint from `solar-transits` 415
 * and all sibling passes, strictly before `PASS_ORDER.resolve` 800).
 */
export const SLIPSTREAM_TUNNELS_PASS_ORDER = PASS_ORDER.clouds + 106; // 416

/** Nominal aerial jetstream corridor cell size (metres) on open rings. */
export const SLIPSTREAM_TUNNELS_CELL_M = 2200;
/** Maximum visible aerodynamic slipstream corridors drawn in 1 single instanced draw call. */
export const SLIPSTREAM_TUNNELS_MAX_STREAMS = 24;
/** Twin helical draft rails per stream x 14 curved segments x 6 verts = 168 verts/instance. */
export const SLIPSTREAM_TUNNELS_RIBBONS = 2;
export const SLIPSTREAM_TUNNELS_SEGMENTS = 14;
export const SLIPSTREAM_TUNNELS_VERTS_PER_INSTANCE =
  SLIPSTREAM_TUNNELS_RIBBONS * SLIPSTREAM_TUNNELS_SEGMENTS * 6;
/** 4 x vec4<f32> = 64 bytes per packed instance. */
export const SLIPSTREAM_TUNNELS_INSTANCE_FLOATS = 16;
export const SLIPSTREAM_TUNNELS_INSTANCE_BYTES = SLIPSTREAM_TUNNELS_INSTANCE_FLOATS * 4;
/** 5 x vec4<f32> = 80 bytes per uniform block. */
export const SLIPSTREAM_TUNNELS_UNIFORM_FLOATS = 20;
export const SLIPSTREAM_TUNNELS_UNIFORM_BYTES = SLIPSTREAM_TUNNELS_UNIFORM_FLOATS * 4;
/** Minimum atmospheric density needed to sustain aerodynamic slipstreams. */
export const SLIPSTREAM_TUNNELS_MIN_DENSITY = 0.02;
/** Calm WCAG-safe peak premultiplied alpha cap. */
export const SLIPSTREAM_TUNNELS_MAX_ALPHA = 0.32;
/** Altitude corridor on open rings (metres). */
export const SLIPSTREAM_TUNNELS_OPEN_MIN_ALT_M = 480;
export const SLIPSTREAM_TUNNELS_OPEN_MAX_ALT_M = 3800;
/** Altitude corridor inside closed O'Neill cylinders (fraction of cylinder radius R). */
export const SLIPSTREAM_TUNNELS_ONEILL_MIN_ALT_FRAC = 0.14;
export const SLIPSTREAM_TUNNELS_ONEILL_MAX_ALT_FRAC = 0.44;
/** Underground floor threshold below which high-altitude sky corridors fast-skip. */
export const SLIPSTREAM_TUNNELS_UNDERGROUND_H_M = -12;

export type SlipstreamTunnelsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'underground'
  | 'no-streams'
  | 'zero-viewport';

export interface SlipstreamTunnelsPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: SlipstreamTunnelsSkipReason;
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
  return 0x73c91a45;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Returns `true` when `absSCoord` falls inside (or within a `1.5%` angular safety margin of)
 * a transparent glass window strip on an Option B banded O'Neill cylinder (`windowBandPairCount >= 1`).
 */
export function isSlipstreamInOneillWindow(ring: RingSpec, absSCoord: number): boolean {
  if (!isCappedCylinder(ring)) return false;
  if (windowBandPairCount(ring) < 1) return false;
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
 * Fast-skip gate guaranteeing `0` GPU work on inactive passes, vacuum worlds (`density <= 0.02`),
 * wrecked habitats, or deeply underground cameras (`h < -12 m`).
 */
export function slipstreamTunnelsSkipReason(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState> | null | undefined,
  active = true,
): SlipstreamTunnelsSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= SLIPSTREAM_TUNNELS_MIN_DENSITY) return 'vacuum';
  const camH = view?.h;
  if (
    typeof camH === 'number' &&
    Number.isFinite(camH) &&
    camH < SLIPSTREAM_TUNNELS_UNDERGROUND_H_M
  ) {
    return 'underground';
  }
  return 'ok';
}

export interface PackSlipstreamTunnelsOptions {
  /** Override minimum distance (m) for focused testing. */
  readonly minDistM?: number;
  /** Override maximum distance (m) for focused testing. */
  readonly maxDistM?: number;
  /** Override corridor spawn probability (`0..1`). */
  readonly spawnChance?: number;
}

/**
 * Deterministically packs up to `SLIPSTREAM_TUNNELS_MAX_STREAMS` high-altitude supersonic jetstream
 * slipstream corridors & twin boost-draft rails around `view` into `out` (zero heap allocations).
 *
 * - Seamless wrap across `s = 0 / circumferenceM`.
 * - Corridor altitude inside `480..3,800 m` on open rings and `0.14..0.44 * R` inside O'Neill cylinders.
 * - Strictly excludes Option B O'Neill glass window strips at entry, midpoint, and exit.
 * - Bounded `O(1)` cell scan independent of ring radius (`3 km` to `1 AU`).
 * - Preserves `f32` precision at high session timestamps via `floorMod(timeS, 4096)`.
 */
export function packSlipstreamTunnelsInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  animTimeS: number,
  out: Float32Array,
  opts: PackSlipstreamTunnelsOptions = {},
): number {
  const maxOut = Math.min(
    SLIPSTREAM_TUNNELS_MAX_STREAMS,
    Math.floor(out.length / SLIPSTREAM_TUNNELS_INSTANCE_FLOATS),
  );
  if (maxOut <= 0) return 0;
  if (slipstreamTunnelsSkipReason(ring, view, true) !== 'ok') return 0;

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
  const bandedOneill = capped && windowBandPairCount(ring) >= 1;
  const halfW = widthM * 0.5;
  const uLimit = capped ? halfW * 0.8 : halfW * 0.92;
  const camAbsS = floorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const safeTime = Number.isFinite(animTimeS) ? floorMod(animTimeS, 4096) : 0;

  const nominalCell = capped
    ? Math.min(SLIPSTREAM_TUNNELS_CELL_M, Math.max(780, radiusM * 0.34))
    : SLIPSTREAM_TUNNELS_CELL_M;
  const cellsAround = Math.max(4, Math.round(circM / nominalCell));
  const cellS = circM / cellsAround;
  const cellU = nominalCell;

  const defaultMinDist = capped ? Math.min(360, radiusM * 0.12) : 520;
  const defaultMaxDist = capped ? Math.min(11_000, radiusM * 2.1) : 14_500;
  const minDistM = clamp(opts.minDistM ?? defaultMinDist, 80, 35_000);
  const maxDistM = clamp(opts.maxDistM ?? defaultMaxDist, minDistM + 200, 45_000);
  const spawnChance = clamp(opts.spawnChance ?? 0.72, 0, 1);

  const minAltM = capped
    ? radiusM * SLIPSTREAM_TUNNELS_ONEILL_MIN_ALT_FRAC
    : SLIPSTREAM_TUNNELS_OPEN_MIN_ALT_M;
  const maxAltM = capped
    ? radiusM * SLIPSTREAM_TUNNELS_ONEILL_MAX_ALT_FRAC
    : SLIPSTREAM_TUNNELS_OPEN_MAX_ALT_M;

  const sSearchCells = Math.min(Math.floor(cellsAround * 0.5), Math.ceil(maxDistM / cellS) + 1);
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.round(camU / cellU);
  const maxUC = Math.ceil(uLimit / cellU);
  const uSearchCells = Math.min(maxUC + 1, Math.ceil(maxDistM / cellU) + 1);
  const uMinIdx = Math.max(-maxUC, camCellU - uSearchCells);
  const uMaxIdx = Math.min(maxUC, camCellU + uSearchCells);
  const seedLo = seedLow32(ring);

  const maxRing = Math.max(sSearchCells, uSearchCells);

  let count = 0;

  for (let ringStep = 0; ringStep <= maxRing && count < maxOut; ringStep++) {
    for (let di = -ringStep; di <= ringStep && count < maxOut; di++) {
      if (Math.abs(di) > sSearchCells) continue;
      const cellIdxS = floorMod(camCellS + di, cellsAround);
      for (let dU = -ringStep; dU <= ringStep && count < maxOut; dU++) {
        if (Math.max(Math.abs(di), Math.abs(dU)) !== ringStep) continue;
        const iu = camCellU + dU;
        if (iu < uMinIdx || iu > uMaxIdx) continue;
        const h0 = hashU32(cellIdxS, iu, seedLo);
        if (hashUnit(h0) > spawnChance) continue;

        const h1 = mixHashU32(h0, 1);
        const h2 = mixHashU32(h0, 2);
        const h3 = mixHashU32(h0, 3);
        const h4 = mixHashU32(h0, 4);
        const h5 = mixHashU32(h0, 5);
        const h6 = mixHashU32(h0, 6);
        const h7 = mixHashU32(h0, 7);
        const h8 = mixHashU32(h0, 8);
        const h9 = mixHashU32(h0, 9);
        const h10 = mixHashU32(h0, 10);

        // Drift center gently along the jetstream heading while preserving seamless ring wrap.
        const heading = hashUnit(h1) * Math.PI * 2;
        const dirS = Math.cos(heading);
        const dirU = Math.sin(heading);
        const speedMps = 45 + 65 * hashUnit(h2);
        const baseAbsS = (cellIdxS + 0.2 + 0.6 * hashUnit(h3)) * cellS;
        const driftPeriodM = cellS * 0.45;
        const driftOffset = floorMod(safeTime * speedMps, driftPeriodM) - driftPeriodM * 0.5;
        const entryAbsS = floorMod(baseAbsS + dirS * driftOffset * 0.25, circM);
        const entryU = clamp(
          (iu + (hashUnit(h4) - 0.5) * 0.72) * cellU + dirU * driftOffset * 0.25,
          -uLimit,
          uLimit,
        );

        const streamLenM = capped ? 620 + 980 * hashUnit(h5) : 1600 + 2600 * hashUnit(h5);
        const midAbsS = floorMod(entryAbsS + dirS * (streamLenM * 0.5), circM);
        const tailAbsS = floorMod(entryAbsS + dirS * streamLenM, circM);

        if (bandedOneill) {
          if (
            isSlipstreamInOneillWindow(ring, entryAbsS) ||
            isSlipstreamInOneillWindow(ring, midAbsS) ||
            isSlipstreamInOneillWindow(ring, tailAbsS)
          ) {
            continue;
          }
        }

        const midDs = wrapDeltaS(midAbsS, camAbsS, circM);
        const midDu = entryU + dirU * (streamLenM * 0.5) - camU;
        const planarDist = Math.hypot(midDs, midDu);
        if (planarDist < minDistM || planarDist > maxDistM) continue;

        const entryDs = wrapDeltaS(entryAbsS, camAbsS, circM);
        const entryDu = entryU - camU;
        const altM = minAltM + (maxAltM - minAltM) * hashUnit(h6);
        const climbM = (hashUnit(h7) - 0.5) * (capped ? radiusM * 0.04 : 260);
        const curveAmpM = (hashUnit(h8) - 0.5) * (capped ? 140 : 420);
        const tubeRadiusM = capped ? 18 + 16 * hashUnit(h9) : 34 + 38 * hashUnit(h9);
        const ribbonWidthM = capped ? 8 + 7 * hashUnit(h10) : 16 + 18 * hashUnit(h10);

        const h11 = mixHashU32(h0, 11);
        const h12 = mixHashU32(h0, 12);
        const h13 = mixHashU32(h0, 13);
        const twistTurns = 0.8 + 1.4 * hashUnit(h11);
        const pulseFreq = 2.0 + 2.4 * hashUnit(h12);
        const phase01 = hashUnit(h13);
        const distFade = clamp(1 - smoothstep(maxDistM * 0.65, maxDistM, planarDist), 0.15, 1);
        const density = clamp(0.45 + 0.55 * hashUnit(mixHashU32(h0, 14)), 0.35, 1) * distFade;

        const base = count * SLIPSTREAM_TUNNELS_INSTANCE_FLOATS;
        // originAndAlt: x = entryDs, y = entryDu, z = altM, w = streamLenM
        out[base] = entryDs;
        out[base + 1] = entryDu;
        out[base + 2] = altM;
        out[base + 3] = streamLenM;
        // dirAndTube: x = dirS, y = dirU, z = tubeRadiusM, w = ribbonWidthM
        out[base + 4] = dirS;
        out[base + 5] = dirU;
        out[base + 6] = tubeRadiusM;
        out[base + 7] = ribbonWidthM;
        // curveAndTwist: x = curveAmpM, y = twistTurns, z = phase01, w = density
        out[base + 8] = curveAmpM;
        out[base + 9] = twistTurns;
        out[base + 10] = phase01;
        out[base + 11] = density;
        // extra: x = climbM, y = pulseFreq, z = planarDist, w = 0
        out[base + 12] = climbM;
        out[base + 13] = pulseFreq;
        out[base + 14] = planarDist;
        out[base + 15] = 0;

        count++;
      }
    }
  }

  return count;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
