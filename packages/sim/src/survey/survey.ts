// Survey query: cast against full-detail terrain up to the local tile range, falling back
// to float64 ring-cylinder intersection + coarse world function for the arch overhead (20).
import {
  absS,
  floorMod,
  normalisePos,
  type RingPos,
  type RingSpec,
  type SurveyResult,
  TILE_BASE_M,
  type Water,
} from '@arcward/core';
import { inspectArtificialAxisRay } from '@arcward/light';
import {
  type RingContext,
  raycastGround,
  raycastVolume,
  sampleCoarse,
  type VolumeStore,
} from '@arcward/worldgen';
import { wrapPos } from '../core/pos.ts';
import type { View } from '../core/types.ts';
import { isFiniteRingPos } from '../player/capsule.ts';
import { intersectRingArch, sectorNameAt, viewDirection } from './arch.ts';
import { ARCH_WASM_MAX_BATCH, getArchWasmRuntime } from './wasm/runtime.ts';

/** The water a survey ray lands on (`SurveyResult.water`, 35). */
export type SurveyWater = NonNullable<SurveyResult['water']>;

/** Upper bound for local flat-frame ground raycasts (50 km). */
export const GROUND_SURVEY_MAX_M = 50_000;
/** Minimum local ground raycast range even on very small rings (2 km). */
export const GROUND_SURVEY_MIN_M = 2_000;

/**
 * Maximum distance for full-detail local terrain raycasting on a ring.
 * Capped to 1% of the ring radius (and at most 50 km) so rays on small/bishop rings hand
 * off to the curved cylinder intersection once ring curvature becomes significant.
 */
function safeAbsSOnRing(pos: RingPos, circumferenceM: number): number {
  const raw = absS(pos);
  if (Number.isFinite(raw)) return raw;
  const tiles = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return 0;
  const wrapped = floorMod(
    floorMod(pos.ts0, tiles) * TILE_BASE_M + floorMod(pos.s, circumferenceM),
    circumferenceM,
  );
  return Number.isFinite(wrapped) ? wrapped : 0;
}

export function groundSurveyRangeM(spec: RingSpec): number {
  if (!spec || typeof spec !== 'object' || !Number.isFinite(spec.radiusM) || spec.radiusM <= 0) {
    return GROUND_SURVEY_MIN_M;
  }
  return Math.max(GROUND_SURVEY_MIN_M, Math.min(GROUND_SURVEY_MAX_M, spec.radiusM * 0.01));
}

/**
 * Pure-TS reference for `bandRaySpan`.
 */
export function bandRaySpanTs(
  u0: number,
  du: number,
  halfW: number,
  maxDistM: number,
): readonly [number, number] | null {
  if (
    !Number.isFinite(u0) ||
    !Number.isFinite(du) ||
    !Number.isFinite(halfW) ||
    halfW <= 0 ||
    !Number.isFinite(maxDistM) ||
    maxDistM <= 0
  ) {
    return null;
  }
  if (Math.abs(du) <= 1e-12) {
    return Math.abs(u0) <= halfW ? [0, maxDistM] : null;
  }
  const tLo = (-halfW - u0) / du;
  const tHi = (halfW - u0) / du;
  const tStart = Math.max(0, Math.min(tLo, tHi));
  const tEnd = Math.min(maxDistM, Math.max(tLo, tHi));
  return tEnd > tStart ? [tStart, tEnd] : null;
}

/**
 * Ray interval `[tStart, tEnd]` inside the ring's `[-halfW, +halfW]` band, clipped to
 * `[0, maxDistM]`, or `null` if the ray never enters the band within `maxDistM`.
 */
export function bandRaySpan(
  u0: number,
  du: number,
  halfW: number,
  maxDistM: number,
): readonly [number, number] | null {
  const rt = getArchWasmRuntime();
  if (rt) {
    if (!rt.exports.bandRaySpan(u0, du, halfW, maxDistM)) return null;
    return [rt.out0[0] ?? 0, rt.out1[0] ?? 0];
  }
  return bandRaySpanTs(u0, du, halfW, maxDistM);
}

/**
 * Clips `count` `(u0, du)` rays against `[-halfW, +halfW]` and `[0, maxDistM]` into caller
 * typed arrays. Returns the number of rays with a positive span inside the band.
 */
export function bandRaySpanBatch(
  u0s: ArrayLike<number>,
  dus: ArrayLike<number>,
  count: number,
  halfW: number,
  maxDistM: number,
  outTStart: Float64Array,
  outTEnd: Float64Array,
  outHit: Uint8Array,
): number {
  const n = Math.min(Math.max(0, count | 0), u0s.length, dus.length);
  if (n <= 0) return 0;
  const rt = getArchWasmRuntime();
  if (rt) {
    const { exports, in0, in1, out0, out1, outHit: wasmHit } = rt;
    let totalHits = 0;
    for (let base = 0; base < n; base += ARCH_WASM_MAX_BATCH) {
      const chunk = Math.min(ARCH_WASM_MAX_BATCH, n - base);
      for (let i = 0; i < chunk; i++) {
        in0[i] = u0s[base + i] ?? Number.NaN;
        in1[i] = dus[base + i] ?? Number.NaN;
      }
      totalHits += exports.bandRaySpanBatch(chunk, halfW, maxDistM);
      outTStart.set(out0.subarray(0, chunk), base);
      outTEnd.set(out1.subarray(0, chunk), base);
      outHit.set(wasmHit.subarray(0, chunk), base);
    }
    return totalHits;
  }

  let totalHits = 0;
  for (let i = 0; i < n; i++) {
    const span = bandRaySpanTs(u0s[i] ?? Number.NaN, dus[i] ?? Number.NaN, halfW, maxDistM);
    if (!span) {
      outHit[i] = 0;
      continue;
    }
    outHit[i] = 1;
    outTStart[i] = span[0];
    outTEnd[i] = span[1];
    totalHits++;
  }
  return totalHits;
}

export interface SurveyArtificialOptions {
  timeS?: number;
  repairedMask?: number;
  toleranceOverR?: number;
}

export interface SurveyQueryOutput {
  result: SurveyResult;
  hitPos?: RingPos;
  hitDistM?: number;
}

/**
 * Runs one survey query from `view`, returning the `SurveyResult` along with the struck local
 * ring coordinate when the ray hits terrain or surface water (used by `sim-atlas` ray snapping).
 */
export function surveyViewWithHit(
  ctx: RingContext,
  view: Pick<View, 'pos' | 'yaw' | 'pitch'>,
  water?: Water | null,
  volumeStore?: VolumeStore | null,
  artificial?: SurveyArtificialOptions | null,
): SurveyQueryOutput {
  if (!ctx || typeof ctx !== 'object' || !ctx.spec || !view || typeof view !== 'object') {
    return { result: { kind: 'sky' } };
  }
  const { spec } = ctx;
  if (
    !isFiniteRingPos(view.pos) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0 ||
    !Number.isFinite(spec.radiusM) ||
    spec.radiusM <= 0
  ) {
    return { result: { kind: 'sky' } };
  }
  const dir = viewDirection(view.yaw, view.pitch);
  const halfW = spec.widthM * 0.5;
  const span = bandRaySpan(view.pos.u, dir[1], halfW, groundSurveyRangeM(spec));
  if (span) {
    const [tStart, tEnd] = span;
    const startPos: RingPos =
      tStart > 0
        ? normalisePos(
            {
              ts0: view.pos.ts0,
              s: view.pos.s + dir[0] * tStart,
              u: Math.min(halfW, Math.max(-halfW, view.pos.u + dir[1] * tStart)),
              h: view.pos.h + dir[2] * tStart,
            },
            ctx.spec.circumferenceM,
          )
        : view.pos;
    if (isFiniteRingPos(startPos)) {
      const groundHit =
        volumeStore && volumeStore.editedChunkCount > 0
          ? raycastVolume(ctx, volumeStore, startPos, dir, tEnd - tStart)
          : raycastGround(ctx, startPos, dir, tEnd - tStart);
      const hitGround =
        groundHit.hit &&
        Number.isFinite(groundHit.distM) &&
        isFiniteRingPos(groundHit.pos) &&
        Math.abs(groundHit.pos.u) <= halfW + 1e-6;
      const groundDistM = hitGround ? tStart + groundHit.distM : tEnd;
      // Water is found on its own along the ray, so water in front of a dry far bank, or
      // over a bed beyond the survey range, is still seen.
      const wet = water
        ? firstWaterOnRay(ctx.spec, view.pos, dir, tStart, groundDistM, water)
        : null;
      if (wet && isFiniteRingPos(wet.pos) && Number.isFinite(wet.t)) {
        return {
          result: {
            kind: 'ground',
            sector: sectorNameAt(ctx.spec, safeAbsSOnRing(wet.pos, spec.circumferenceM), wet.pos.u),
            material: ctx.materialIds.water,
            distanceM: wet.t,
            water: { kind: wet.kind, depthM: wet.depthM },
          },
          hitPos: wet.pos,
          hitDistM: wet.t,
        };
      }
      if (hitGround) {
        const result: SurveyResult = {
          kind: 'ground',
          sector: sectorNameAt(
            ctx.spec,
            safeAbsSOnRing(groundHit.pos, spec.circumferenceM),
            groundHit.pos.u,
          ),
          material: groundHit.material,
          distanceM: groundDistM,
        };
        // Water too thin for the march to catch: report it where the ray lands.
        const atHit = water ? surfaceWater(water, groundHit.pos) : null;
        if (atHit) result.water = { kind: atHit.kind, depthM: atHit.depthM };
        return { result, hitPos: groundHit.pos, hitDistM: groundDistM };
      }
    }
  }

  const archHit = intersectRingArch(ctx.spec, view.pos, dir);
  if (ctx.spec.light.kind === 'artificial' && ctx.spec.circumferenceM > 0) {
    const sNorm = floorMod(
      safeAbsSOnRing(view.pos, ctx.spec.circumferenceM) / ctx.spec.circumferenceM,
      1,
    );
    const safeTimeS =
      artificial?.timeS !== undefined && Number.isFinite(artificial.timeS) ? artificial.timeS : 0;
    const safeRepairedMask =
      artificial?.repairedMask !== undefined && Number.isFinite(artificial.repairedMask)
        ? artificial.repairedMask >>> 0
        : 0;
    const safeTol =
      artificial?.toleranceOverR !== undefined &&
      Number.isFinite(artificial.toleranceOverR) &&
      artificial.toleranceOverR > 0
        ? artificial.toleranceOverR
        : undefined;
    const axisHit = inspectArtificialAxisRay(
      ctx.spec,
      ctx.spec.light.artificial,
      safeTimeS,
      { sNorm, uM: view.pos.u, hM: view.pos.h },
      dir,
      archHit ? archHit.distanceM : ctx.spec.radiusM * 2,
      safeTol,
      safeRepairedMask,
    );
    if (axisHit) {
      return {
        result: {
          kind: 'sky',
          distanceM: axisHit.distanceM,
          artificial: {
            segmentIndex: axisHit.segmentIndex,
            segmentNumber: axisHit.segmentNumber,
            fault: axisHit.fault,
            conditionPct: axisHit.conditionPct,
            health: axisHit.health,
            offAxisM: axisHit.offAxisM,
            repaired: axisHit.repaired,
          },
        },
      };
    }
  }
  if (archHit) {
    const coarse = sampleCoarse(ctx, archHit.sNorm, archHit.uNorm);
    return {
      result: {
        kind: 'arch',
        sector: sectorNameAt(ctx.spec, archHit.absSM, archHit.uM),
        material: coarse.material,
        distanceM: archHit.distanceM,
      },
    };
  }

  return { result: { kind: 'sky' } };
}

/**
 * Runs one survey query from `view`:
 * 1. Casts against full-detail terrain (`raycastGround`) over the ray interval inside the
 *    ring's `[-widthM/2, +widthM/2]` band up to `groundSurveyRangeM`, so rays near or beyond
 *    a rim never hit extrapolated terrain outside the ring.
 * 2. On artificial-light rings, checks the overhead `axis-line` / `track-sun` spine before the
 *    opposite ring arch (`inspectArtificialAxisRay`).
 * 3. If that misses, intersects the ray with the ring cylinder (`intersectRingArch`) and
 *    looks up `sampleCoarse` to identify the arch sector, material and distance.
 * 4. Otherwise reports open sky (`{ kind: 'sky' }`).
 */
export function surveyView(
  ctx: RingContext,
  view: Pick<View, 'pos' | 'yaw' | 'pitch'>,
  water?: Water | null,
  volumeStore?: VolumeStore | null,
  artificial?: SurveyArtificialOptions | null,
): SurveyResult {
  return surveyViewWithHit(ctx, view, water, volumeStore, artificial).result;
}

function surfaceWater(
  water: Water,
  p: RingPos,
): { kind: SurveyWater['kind']; surfaceM: number; depthM: number } | null {
  const w = water.waterAt(p.ts0, p.s, p.u);
  if (
    !w ||
    typeof w !== 'object' ||
    w.kind === 'none' ||
    w.kind === 'groundwater' ||
    !Number.isFinite(w.depthM) ||
    !(w.depthM > 0) ||
    !Number.isFinite(w.surfaceM)
  ) {
    return null;
  }
  return { kind: w.kind, surfaceM: w.surfaceM, depthM: w.depthM };
}

/** Smallest and largest march steps when looking for water along a survey ray, metres. */
const WATER_MARCH_MIN_M = 0.5;
const WATER_MARCH_MAX_M = 50;
/** Steps grow with distance: 2% of the distance so far. */
const WATER_MARCH_GROWTH = 0.02;

interface RayWater {
  t: number;
  pos: RingPos;
  kind: SurveyWater['kind'];
  depthM: number;
}

/**
 * The first point in `[t0, t1]` where the ray from `from` is at or below a water surface,
 * with the kind and depth there. Marches in steps that grow with distance, then bisects
 * on "below the surface at this point", so sloping river surfaces are followed exactly.
 */
function firstWaterOnRay(
  spec: RingSpec,
  from: RingPos,
  dir: readonly [number, number, number],
  t0: number,
  t1: number,
  water: Water,
): RayWater | null {
  const C = spec.circumferenceM;
  const p: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const below = (t: number) => {
    p.ts0 = from.ts0;
    p.s = from.s + dir[0] * t;
    p.u = from.u + dir[1] * t;
    p.h = from.h + dir[2] * t;
    wrapPos(p, C);
    const w = surfaceWater(water, p);
    return w && p.h <= w.surfaceM ? w : null;
  };
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(t0) || !Number.isFinite(t1) || !(t1 > t0)) {
    return null;
  }
  let prev = t0;
  if (below(prev)) return found(prev);
  while (prev < t1) {
    const step = Math.min(
      WATER_MARCH_MAX_M,
      Math.max(WATER_MARCH_MIN_M, prev * WATER_MARCH_GROWTH),
    );
    const t = Math.min(t1, prev + step);
    if (below(t)) {
      let lo = prev;
      let hi = t;
      for (let i = 0; i < 24; i++) {
        const mid = 0.5 * (lo + hi);
        if (below(mid)) hi = mid;
        else lo = mid;
      }
      return found(hi);
    }
    prev = t;
  }
  return null;

  function found(t: number): RayWater | null {
    const w = below(t);
    if (!w) return null;
    return { t, pos: { ...p }, kind: w.kind, depthM: w.depthM };
  }
}
