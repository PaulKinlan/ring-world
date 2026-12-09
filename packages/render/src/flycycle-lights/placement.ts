// Deterministic wrap-safe placement for Niven Ringworld Feline Sky-Rider Navigation Strobes
// & Bio-Luminescent Canopy Halo Trail (`?flags=flycycle-lights`, order 417 = PASS_ORDER.clouds + 107).
// Concentric radial scan around camera (360-degree symmetrical coverage across open rings
// 85-720 m and O'Neill cylinders 0.08-0.36 * R), Option B glass window exclusion via
// `windowBandPairCount`, full salted 32-bit `mixHashU32` PRNG, and zero per-frame allocations.
import { absS, floorMod, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating feline sky-rider navigation strobes & bio-luminescent canopy trails. */
export const FLYCYCLE_LIGHTS_FLAG = 'flycycle-lights';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 107 = 417` (strictly disjoint from `411..416`
 * and strictly before `PASS_ORDER.resolve` 800).
 */
export const FLYCYCLE_LIGHTS_PASS_ORDER = PASS_ORDER.clouds + 107; // 417

/** Nominal aerial patrol corridor cell spacing (metres) on open rings. */
export const FLYCYCLE_LIGHTS_CELL_M = 1408;
/** Maximum visible patrolling flycycle strobe + canopy trail instances in 1 draw call. */
export const FLYCYCLE_LIGHTS_MAX_COUNT = 28;
/** Vertices per instance: 3 billboard strobe quads (18 verts) + 12 wake segments (72 verts) = 90. */
export const FLYCYCLE_LIGHTS_STROBE_QUADS = 3;
export const FLYCYCLE_LIGHTS_WAKE_SEGMENTS = 12;
export const FLYCYCLE_LIGHTS_VERTS_PER_INSTANCE =
  FLYCYCLE_LIGHTS_STROBE_QUADS * 6 + FLYCYCLE_LIGHTS_WAKE_SEGMENTS * 6;
/** 4 x vec4<f32> = 64 bytes per packed instance. */
export const FLYCYCLE_LIGHTS_INSTANCE_FLOATS = 16;
export const FLYCYCLE_LIGHTS_INSTANCE_BYTES = FLYCYCLE_LIGHTS_INSTANCE_FLOATS * 4;
/** 5 x vec4<f32> = 80 bytes per uniform block. */
export const FLYCYCLE_LIGHTS_UNIFORM_FLOATS = 20;
export const FLYCYCLE_LIGHTS_UNIFORM_BYTES = FLYCYCLE_LIGHTS_UNIFORM_FLOATS * 4;
/** Minimum relative atmospheric density required for winged atmospheric sky-riders. */
export const FLYCYCLE_LIGHTS_MIN_DENSITY = 0.02;
/** Calm WCAG-safe peak premultiplied alpha cap. */
export const FLYCYCLE_LIGHTS_MAX_ALPHA = 0.4;
/** Open-ring cruising altitude bounds (metres). */
export const FLYCYCLE_LIGHTS_OPEN_MIN_ALT_M = 85;
export const FLYCYCLE_LIGHTS_OPEN_MAX_ALT_M = 720;
/** O'Neill capped cylinder cruising altitude bounds (fraction of cylinder radius R). */
export const FLYCYCLE_LIGHTS_ONEILL_MIN_ALT_FRAC = 0.08;
export const FLYCYCLE_LIGHTS_ONEILL_MAX_ALT_FRAC = 0.36;
/** Deep underground threshold below which high aerial passes skip with 0 draws. */
export const FLYCYCLE_LIGHTS_UNDERGROUND_H_M = -12;

export type FlycycleLightsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'underground'
  | 'no-lights'
  | 'zero-viewport';

export interface FlycycleLightsPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: FlycycleLightsSkipReason;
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
  return 0x4f91a2c3;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Returns `true` when `absSCoord` sits inside (or within a `1.5%` angular safety margin of)
 * a transparent glass window strip on a banded O'Neill Option B cylinder (`windowBandPairCount >= 1`).
 */
export function isFlycycleLightInOneillWindow(ring: RingSpec, absSCoord: number): boolean {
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
 * Fast-skip gate guaranteeing `0` GPU work on inactive, vacuum (`density <= 0.02`),
 * wrecked, or deeply underground frames (`h < -12 m`).
 */
export function flycycleLightsSkipReason(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState> | null | undefined,
  active = true,
): FlycycleLightsSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= FLYCYCLE_LIGHTS_MIN_DENSITY) return 'vacuum';
  const camH = view?.h;
  if (typeof camH === 'number' && Number.isFinite(camH) && camH < FLYCYCLE_LIGHTS_UNDERGROUND_H_M) {
    return 'underground';
  }
  return 'ok';
}

export interface PackFlycycleLightsOptions {
  /** Override minimum patrol distance (m). */
  readonly minDistM?: number;
  /** Override maximum patrol distance (m). */
  readonly maxDistM?: number;
  /** Override patrol spawn probability (`0..1`). */
  readonly spawnChance?: number;
}

/**
 * Deterministically packs up to `FLYCYCLE_LIGHTS_MAX_COUNT` patrolling Feline Sky-Rider
 * navigation strobe triples & bio-luminescent canopy halo trails around `view` into `out`
 * (zero heap allocations).
 *
 * - Concentric radial scan gives 360-degree symmetrical coverage ahead, abeam, and behind camera.
 * - Seamless wrap across `s = 0 / circumferenceM`.
 * - Strictly excludes Option B O'Neill glass window strips at nose, mid, and wake tail.
 * - Wraps time safely modulo `4096 s` (`f32` sharpness at midday `t = 43_200`).
 */
export function packFlycycleLightsInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  animTimeS: number,
  out: Float32Array,
  opts: PackFlycycleLightsOptions = {},
): number {
  const maxOut = Math.min(
    FLYCYCLE_LIGHTS_MAX_COUNT,
    Math.floor(out.length / FLYCYCLE_LIGHTS_INSTANCE_FLOATS),
  );
  if (maxOut <= 0) return 0;
  if (flycycleLightsSkipReason(ring, view, true) !== 'ok') return 0;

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
    ? Math.min(FLYCYCLE_LIGHTS_CELL_M, Math.max(640, radiusM * 0.28))
    : FLYCYCLE_LIGHTS_CELL_M;
  const cellsAround = Math.max(4, Math.round(circM / nominalCell));
  const cellS = circM / cellsAround;
  const cellU = nominalCell;

  const defaultMinDist = capped ? Math.min(200, radiusM * 0.08) : 180;
  const defaultMaxDist = capped ? Math.min(8500, radiusM * 1.8) : 9600;
  const minDistM = clamp(opts.minDistM ?? defaultMinDist, 50, 25_000);
  const maxDistM = clamp(opts.maxDistM ?? defaultMaxDist, minDistM + 150, 35_000);
  const spawnChance = clamp(opts.spawnChance ?? 0.74, 0, 1);

  const minAltM = capped
    ? radiusM * FLYCYCLE_LIGHTS_ONEILL_MIN_ALT_FRAC
    : FLYCYCLE_LIGHTS_OPEN_MIN_ALT_M;
  const maxAltM = capped
    ? radiusM * FLYCYCLE_LIGHTS_ONEILL_MAX_ALT_FRAC
    : FLYCYCLE_LIGHTS_OPEN_MAX_ALT_M;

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

        const heading = hashUnit(h1) * Math.PI * 2;
        const dirS = Math.cos(heading);
        const dirU = Math.sin(heading);
        const speedMps = 48 + 72 * hashUnit(h2);

        const baseAbsS = (cellIdxS + 0.18 + 0.64 * hashUnit(h3)) * cellS;
        const patrolPeriodM = cellS * 0.72;
        const travel = floorMod(safeTime * speedMps, patrolPeriodM) - patrolPeriodM * 0.5;
        const noseAbsS = floorMod(baseAbsS + dirS * travel * 0.35, circM);
        const noseU = clamp(
          (iu + (hashUnit(h4) - 0.5) * 0.72) * cellU + dirU * travel * 0.35,
          -uLimit,
          uLimit,
        );

        const trailLenM = capped ? 240 + 260 * hashUnit(h5) : 480 + 520 * hashUnit(h5);
        const midAbsS = floorMod(noseAbsS - dirS * (trailLenM * 0.5), circM);
        const tailAbsS = floorMod(noseAbsS - dirS * trailLenM, circM);

        if (bandedOneill) {
          if (
            isFlycycleLightInOneillWindow(ring, noseAbsS) ||
            isFlycycleLightInOneillWindow(ring, midAbsS) ||
            isFlycycleLightInOneillWindow(ring, tailAbsS)
          ) {
            continue;
          }
        }

        const noseDs = wrapDeltaS(noseAbsS, camAbsS, circM);
        const noseDu = noseU - camU;
        const planarDist = Math.hypot(noseDs, noseDu);
        if (planarDist < minDistM || planarDist > maxDistM) continue;

        const altM = minAltM + (maxAltM - minAltM) * hashUnit(h6);
        const wingHalfSpanM = capped ? 14 + 12 * hashUnit(h7) : 22 + 22 * hashUnit(h7);
        const bankAmpM = (hashUnit(h8) - 0.5) * (capped ? 65 : 150);
        const strobeRadiusM = capped ? 7 + 5 * hashUnit(h9) : 12 + 10 * hashUnit(h9);
        const phase01 = hashUnit(h10);
        const h11 = mixHashU32(h0, 11);
        const h12 = mixHashU32(h0, 12);
        const glideClimbM = (hashUnit(h11) - 0.5) * (capped ? 24 : 75);
        const distFade = clamp(1 - smoothstep(maxDistM * 0.65, maxDistM, planarDist), 0.18, 1);
        const density = clamp(0.55 + 0.45 * hashUnit(h12), 0.4, 1) * distFade;

        const base = count * FLYCYCLE_LIGHTS_INSTANCE_FLOATS;
        // noseAndTrail: x = noseDs, y = noseDu, z = altM, w = trailLenM
        out[base] = noseDs;
        out[base + 1] = noseDu;
        out[base + 2] = altM;
        out[base + 3] = trailLenM;
        // dirAndSpan: x = dirS, y = dirU, z = wingHalfSpanM, w = strobeRadiusM
        out[base + 4] = dirS;
        out[base + 5] = dirU;
        out[base + 6] = wingHalfSpanM;
        out[base + 7] = strobeRadiusM;
        // arcAndStrobe: x = bankAmpM, y = glideClimbM, z = phase01, w = density
        out[base + 8] = bankAmpM;
        out[base + 9] = glideClimbM;
        out[base + 10] = phase01;
        out[base + 11] = density;
        // extra: x = planarDist, yzw = reserved
        out[base + 12] = planarDist;
        out[base + 13] = 0;
        out[base + 14] = 0;
        out[base + 15] = 0;

        count++;
      }
    }
  }

  return count;
}
