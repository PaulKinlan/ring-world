// Deterministic wrap-safe placement for No Man's Sky / Ringworld Pulsed Orbital Jump-Corridor
// Beacon Gates (`?flags=warp-gates`, order 391 = PASS_ORDER.clouds + 81).
// Concentric radial scan around camera placing paired hexagonal energy corridor gates above
// the ring floor (`260-1,950 m` on open rings; `0.12-0.38 * R` inside O'Neill cylinders with
// strict Option B glass window exclusion via `windowBandPairCount`), full 32-bit salted PRNG
// (`mixHashU32`), and zero per-frame heap allocations.
import { absS, floorMod, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating pulsed orbital jump-corridor beacon gates (`?flags=warp-gates`). */
export const WARP_GATES_FLAG = 'warp-gates';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 81 = 391` (disjoint from `380..390`
 * and strictly before `PASS_ORDER.resolve` 800).
 */
export const WARP_GATES_PASS_ORDER = PASS_ORDER.clouds + 81; // 391

/** Nominal jump-corridor gate grid cell spacing (metres) on open rings. */
export const WARP_GATES_CELL_M = 1600;
/** Maximum visible hexagonal corridor beacon gates in 1 single instanced draw call. */
export const WARP_GATES_MAX_COUNT = 24;
/** Verts per instance: 6 outer hexagonal gate frame bars (36 verts) + 6 inner field wedges (36 verts) = 72. */
export const WARP_GATES_HEX_SIDES = 6;
export const WARP_GATES_VERTS_PER_INSTANCE = WARP_GATES_HEX_SIDES * 2 * 6;
/** 4 x vec4<f32> = 64 bytes per packed gate instance. */
export const WARP_GATES_INSTANCE_FLOATS = 16;
export const WARP_GATES_INSTANCE_BYTES = WARP_GATES_INSTANCE_FLOATS * 4;
/** 5 x vec4<f32> = 80 bytes uniform block. */
export const WARP_GATES_UNIFORM_FLOATS = 20;
export const WARP_GATES_UNIFORM_BYTES = WARP_GATES_UNIFORM_FLOATS * 4;
/** Calm WCAG-safe peak premultiplied alpha cap. */
export const WARP_GATES_MAX_ALPHA = 0.38;
/** Open-ring flight gate altitude corridor (metres). */
export const WARP_GATES_OPEN_MIN_ALT_M = 260;
export const WARP_GATES_OPEN_MAX_ALT_M = 1950;
/** O'Neill cylinder gate altitude corridor (fraction of radius R). */
export const WARP_GATES_ONEILL_MIN_ALT_FRAC = 0.12;
export const WARP_GATES_ONEILL_MAX_ALT_FRAC = 0.38;
/** Deep underground floor threshold where orbital gates fast-skip cleanly. */
export const WARP_GATES_UNDERGROUND_H_M = -12;

export type WarpGatesSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'wrecked'
  | 'underground'
  | 'no-gates'
  | 'zero-viewport';

export interface WarpGatesPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: WarpGatesSkipReason;
  usedF16: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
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
  return 0x8e3b719d;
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
export function isWarpGateInOneillWindow(ring: RingSpec, absSCoord: number): boolean {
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
 * Fast-skip gate guaranteeing `0` GPU work on inactive, wrecked, or deeply underground frames.
 */
export function warpGatesSkipReason(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState> | null | undefined,
  active = true,
): WarpGatesSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const camH = view?.h;
  if (typeof camH === 'number' && Number.isFinite(camH) && camH < WARP_GATES_UNDERGROUND_H_M) {
    return 'underground';
  }
  return 'ok';
}

export interface PackWarpGatesOptions {
  /** Override minimum distance (m). */
  readonly minDistM?: number;
  /** Override maximum distance (m). */
  readonly maxDistM?: number;
  /** Override gate corridor spawn probability (`0..1`). */
  readonly spawnChance?: number;
}

/**
 * Deterministically packs up to `WARP_GATES_MAX_COUNT` pulsed hexagonal orbital jump-corridor
 * beacon gates around `view` into `out` (zero heap allocations).
 *
 * - Concentric radial scan gives symmetrical 360-degree corridor distribution.
 * - Seamless wrap across `s = 0 / circumferenceM`.
 * - Strictly excludes Option B O'Neill glass window strips across full gate aperture width.
 * - Preserves `f32` precision at large times via `floorMod(timeS, 4096)`.
 */
export function packWarpGatesInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  animTimeS: number,
  out: Float32Array,
  opts: PackWarpGatesOptions = {},
): number {
  const maxOut = Math.min(
    WARP_GATES_MAX_COUNT,
    Math.floor(out.length / WARP_GATES_INSTANCE_FLOATS),
  );
  if (maxOut <= 0) return 0;
  if (warpGatesSkipReason(ring, view, true) !== 'ok') return 0;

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
    ? Math.min(WARP_GATES_CELL_M, Math.max(700, radiusM * 0.3))
    : WARP_GATES_CELL_M;
  const cellsAround = Math.max(4, Math.round(circM / nominalCell));
  const cellS = circM / cellsAround;
  const cellU = nominalCell;

  const defaultMinDist = capped ? Math.min(260, radiusM * 0.1) : 220;
  const defaultMaxDist = capped ? Math.min(9500, radiusM * 1.95) : 11_500;
  const minDistM = clamp(opts.minDistM ?? defaultMinDist, 60, 25_000);
  const maxDistM = clamp(opts.maxDistM ?? defaultMaxDist, minDistM + 180, 35_000);
  const spawnChance = clamp(opts.spawnChance ?? 0.72, 0, 1);

  const minAltM = capped ? radiusM * WARP_GATES_ONEILL_MIN_ALT_FRAC : WARP_GATES_OPEN_MIN_ALT_M;
  const maxAltM = capped ? radiusM * WARP_GATES_ONEILL_MAX_ALT_FRAC : WARP_GATES_OPEN_MAX_ALT_M;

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

        const yawAngle = (hashUnit(h1) - 0.5) * 0.55 + ((iu & 1) === 0 ? 0 : 0.14);
        const dirS = Math.cos(yawAngle);
        const dirU = Math.sin(yawAngle);
        const tiltH = (hashUnit(h2) - 0.5) * 0.22;

        const centerAbsS = floorMod((cellIdxS + 0.25 + 0.5 * hashUnit(h3)) * cellS, circM);
        const centerU = clamp((iu + (hashUnit(h4) - 0.5) * 0.65) * cellU, -uLimit, uLimit);
        const outerRadiusM = capped ? 32 + 22 * hashUnit(h5) : 64 + 48 * hashUnit(h5);

        if (bandedOneill) {
          if (
            isWarpGateInOneillWindow(ring, centerAbsS) ||
            isWarpGateInOneillWindow(ring, floorMod(centerAbsS - outerRadiusM, circM)) ||
            isWarpGateInOneillWindow(ring, floorMod(centerAbsS + outerRadiusM, circM))
          ) {
            continue;
          }
        }

        const ds = wrapDeltaS(centerAbsS, camAbsS, circM);
        const du = centerU - camU;
        const planarDist = Math.hypot(ds, du);
        if (planarDist < minDistM || planarDist > maxDistM) continue;

        const altM = minAltM + (maxAltM - minAltM) * hashUnit(h6);
        const rollAngle =
          (hashUnit(h7) - 0.5) * 0.45 +
          Math.sin(safeTime * 0.35 + hashUnit(h8) * Math.PI * 2) * 0.08;
        const frameWidthM = outerRadiusM * (0.16 + 0.07 * hashUnit(h9));
        const phase01 = hashUnit(h10);
        const h11 = mixHashU32(h0, 11);
        const h12 = mixHashU32(h0, 12);
        const portalTone = hashUnit(h11);
        const distFade = clamp(1 - smoothstep(maxDistM * 0.65, maxDistM, planarDist), 0.2, 1);
        const density = clamp(0.6 + 0.4 * hashUnit(h12), 0.45, 1) * distFade;

        const base = count * WARP_GATES_INSTANCE_FLOATS;
        // centerAndRad: x = ds, y = du, z = altM, w = outerRadiusM
        out[base] = ds;
        out[base + 1] = du;
        out[base + 2] = altM;
        out[base + 3] = outerRadiusM;
        // axisAndWidth: x = dirS, y = dirU, z = tiltH, w = frameWidthM
        out[base + 4] = dirS;
        out[base + 5] = dirU;
        out[base + 6] = tiltH;
        out[base + 7] = frameWidthM;
        // pulseParams: x = rollAngle, y = phase01, z = portalTone, w = density
        out[base + 8] = rollAngle;
        out[base + 9] = phase01;
        out[base + 10] = portalTone;
        out[base + 11] = density;
        // extra: x = planarDist, y = cellIdxS, z = iu, w = 0
        out[base + 12] = planarDist;
        out[base + 13] = cellIdxS;
        out[base + 14] = iu;
        out[base + 15] = 0;

        count++;
      }
    }
  }

  return count;
}
