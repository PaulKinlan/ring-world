// Angular snapping of a survey ray to the best notable feature within 2 degrees (20).
import { deltaPosS, type Feature, type RingPos, type RingSpec } from '@arcward/core';
import { ATLAS_WASM_MAX_BATCH, getAtlasWasmRuntime } from './wasm/runtime.ts';

/** Angular cone half-angle within which the survey pointer snaps to a feature (degrees). */
export const SURVEY_SNAP_DEG = 2;
/** Angular cone half-angle in radians. */
export const SURVEY_SNAP_RAD = (SURVEY_SNAP_DEG * Math.PI) / 180;
const TAN_SURVEY_SNAP = Math.tan(SURVEY_SNAP_RAD);
/** Minimum and maximum query radius around the survey ground hit point (metres). */
const MIN_SURVEY_QUERY_M = 250;
const MAX_SURVEY_QUERY_M = 2_500;

/** Pure-TS reference for `surveySnapQueryRadiusM`. */
export function surveySnapQueryRadiusMTs(hitDistM: number): number {
  const safeDist = Math.max(0, Number.isFinite(hitDistM) ? hitDistM : 0);
  return Math.max(
    MIN_SURVEY_QUERY_M,
    Math.min(MAX_SURVEY_QUERY_M, safeDist * TAN_SURVEY_SNAP * 1.5 + 140),
  );
}

/** Radius to query around a sample point at ray distance `distM` to cover the 2-degree snap cone with chord overlap when marching along the ray segment. */
export function surveySnapQueryRadiusM(hitDistM: number): number {
  const rt = getAtlasWasmRuntime();
  if (rt) return rt.exports.surveySnapQueryRadiusM(hitDistM);
  return surveySnapQueryRadiusMTs(hitDistM);
}

export interface AtlasSnapSoAInput {
  readonly ts0: ArrayLike<number>;
  readonly s: ArrayLike<number>;
  readonly u: ArrayLike<number>;
  readonly h: ArrayLike<number>;
  readonly score: ArrayLike<number>;
  readonly sizeM: ArrayLike<number>;
  readonly id: ArrayLike<number>;
}

export interface AtlasProjectionBatchOutput {
  readonly ds: Float64Array;
  readonly du: Float64Array;
  readonly dh: Float64Array;
  readonly dist: Float64Array;
  readonly cosAngle?: Float64Array;
  readonly acceptMask?: Uint8Array;
}

/** Pure-TS reference for `snapFeatureOnRay`. */
export function snapFeatureOnRayTs(
  spec: RingSpec,
  origin: RingPos,
  dir: readonly [number, number, number],
  candidates: readonly Feature[],
  hitDistM?: number,
  snapRad = SURVEY_SNAP_RAD,
): Feature | null {
  if (!spec || !origin || !dir || !Array.isArray(candidates) || candidates.length === 0) {
    return null;
  }
  const dirLen = Math.hypot(dir[0], dir[1], dir[2]);
  const C = spec.circumferenceM;
  if (
    !Number.isFinite(dirLen) ||
    !(dirLen > 0) ||
    !Number.isFinite(snapRad) ||
    snapRad < 0 ||
    !Number.isFinite(C) ||
    !(C > 0) ||
    !Number.isFinite(origin.ts0) ||
    !Number.isFinite(origin.s) ||
    !Number.isFinite(origin.u) ||
    !Number.isFinite(origin.h)
  ) {
    return null;
  }
  const dx = dir[0] / dirLen;
  const dy = dir[1] / dirLen;
  const dz = dir[2] / dirLen;
  const cosLimit = Math.cos(Math.min(Math.PI, snapRad));
  const hasHitLimit = hitDistM !== undefined && Number.isFinite(hitDistM);

  let best: Feature | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestCos = Number.NEGATIVE_INFINITY;
  let bestDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < candidates.length; i++) {
    const f = candidates[i] as Feature | null | undefined;
    if (
      !f?.pos ||
      !Number.isFinite(f.score) ||
      !Number.isFinite(f.pos.ts0) ||
      !Number.isFinite(f.pos.s) ||
      !Number.isFinite(f.pos.u) ||
      !Number.isFinite(f.pos.h)
    ) {
      continue;
    }
    const ds = deltaPosS(origin, f.pos, C);
    const du = f.pos.u - origin.u;
    const dh = f.pos.h - origin.h;
    const dist = Math.hypot(ds, du, dh);
    if (!Number.isFinite(dist) || !(dist > 1e-3)) continue;
    const safeSizeM = Number.isFinite(f.sizeM) && f.sizeM > 0 ? f.sizeM : 0;
    if (hasHitLimit && dist > (hitDistM as number) + Math.max(safeSizeM, 25)) continue;
    const cosAngle = (ds / dist) * dx + (du / dist) * dy + (dh / dist) * dz;
    if (!(cosAngle >= cosLimit)) continue;

    if (
      best === null ||
      f.score > bestScore ||
      (f.score === bestScore &&
        (cosAngle > bestCos ||
          (cosAngle === bestCos && (dist < bestDist || (dist === bestDist && f.id < best.id)))))
    ) {
      best = f;
      bestScore = f.score;
      bestCos = cosAngle;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Picks the highest-scoring feature within `snapRad` (default 2 degrees) of unit ray `(origin, dir)`,
 * rejecting features occluded significantly past `hitDistM`. Ties break toward smaller angle,
 * closer distance, and lower `id` for complete determinism.
 */
export function snapFeatureOnRay(
  spec: RingSpec,
  origin: RingPos,
  dir: readonly [number, number, number],
  candidates: readonly Feature[],
  hitDistM?: number,
  snapRad = SURVEY_SNAP_RAD,
): Feature | null {
  if (!spec || !origin || !dir || !Array.isArray(candidates) || candidates.length === 0) {
    return null;
  }
  const rt = getAtlasWasmRuntime();
  if (rt) {
    const C = spec.circumferenceM;
    const hasHitLimit = hitDistM !== undefined && Number.isFinite(hitDistM) ? 1 : 0;
    const safeHitDist = hasHitLimit ? (hitDistM as number) : 0;
    const { exports, in0, in1, in2, in3, in4, in5, in6, out3, out4 } = rt;

    let best: Feature | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;
    let bestCos = Number.NEGATIVE_INFINITY;
    let bestDist = Number.POSITIVE_INFINITY;

    for (let base = 0; base < candidates.length; base += ATLAS_WASM_MAX_BATCH) {
      const chunk = Math.min(ATLAS_WASM_MAX_BATCH, candidates.length - base);
      for (let i = 0; i < chunk; i++) {
        const f = candidates[base + i] as Feature | null | undefined;
        if (!f?.pos) {
          in4[i] = Number.NaN;
          continue;
        }
        in0[i] = f.pos.ts0;
        in1[i] = f.pos.s;
        in2[i] = f.pos.u;
        in3[i] = f.pos.h;
        in4[i] = f.score;
        in5[i] = f.sizeM;
        in6[i] = f.id;
      }
      const winnerLocal = exports.snapFeatureBatch(
        chunk,
        origin.ts0,
        origin.s,
        origin.u,
        origin.h,
        dir[0],
        dir[1],
        dir[2],
        C,
        hasHitLimit,
        safeHitDist,
        snapRad,
      );
      if (winnerLocal < 0) continue;
      const cand = candidates[base + winnerLocal] as Feature;
      const cosA = out4[winnerLocal] ?? Number.NEGATIVE_INFINITY;
      const dist = out3[winnerLocal] ?? Number.POSITIVE_INFINITY;
      if (
        best === null ||
        cand.score > bestScore ||
        (cand.score === bestScore &&
          (cosA > bestCos ||
            (cosA === bestCos && (dist < bestDist || (dist === bestDist && cand.id < best.id)))))
      ) {
        best = cand;
        bestScore = cand.score;
        bestCos = cosA;
        bestDist = dist;
      }
    }
    return best;
  }

  return snapFeatureOnRayTs(spec, origin, dir, candidates, hitDistM, snapRad);
}

/**
 * Projects `count` candidate positions `(ts0, s, u, h)` relative to `origin` into local
 * `(ds, du, dh, dist3D)` typed arrays with wrap-exact `deltaPosS`.
 */
export function projectAtlasFeaturesBatch(
  spec: RingSpec,
  origin: RingPos,
  ts0s: ArrayLike<number>,
  ss: ArrayLike<number>,
  us: ArrayLike<number>,
  hs: ArrayLike<number>,
  count: number,
  out: Pick<AtlasProjectionBatchOutput, 'ds' | 'du' | 'dh' | 'dist'>,
): number {
  const n = Math.min(Math.max(0, count | 0), ts0s.length, ss.length, us.length, hs.length);
  if (
    n <= 0 ||
    !spec ||
    !origin ||
    !Number.isFinite(spec.circumferenceM) ||
    !(spec.circumferenceM > 0) ||
    !Number.isFinite(origin.ts0) ||
    !Number.isFinite(origin.s) ||
    !Number.isFinite(origin.u) ||
    !Number.isFinite(origin.h)
  ) {
    return 0;
  }
  const C = spec.circumferenceM;
  const rt = getAtlasWasmRuntime();
  if (rt) {
    const { exports, in0, in1, in2, in3, out0, out1, out2, out3 } = rt;
    for (let base = 0; base < n; base += ATLAS_WASM_MAX_BATCH) {
      const chunk = Math.min(ATLAS_WASM_MAX_BATCH, n - base);
      for (let i = 0; i < chunk; i++) {
        const idx = base + i;
        in0[i] = ts0s[idx] ?? Number.NaN;
        in1[i] = ss[idx] ?? Number.NaN;
        in2[i] = us[idx] ?? Number.NaN;
        in3[i] = hs[idx] ?? Number.NaN;
      }
      exports.projectFeaturesBatch(chunk, origin.ts0, origin.s, origin.u, origin.h, C);
      out.ds.set(out0.subarray(0, chunk), base);
      out.du.set(out1.subarray(0, chunk), base);
      out.dh.set(out2.subarray(0, chunk), base);
      out.dist.set(out3.subarray(0, chunk), base);
    }
    return n;
  }

  const posScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  for (let i = 0; i < n; i++) {
    posScratch.ts0 = ts0s[i] ?? Number.NaN;
    posScratch.s = ss[i] ?? Number.NaN;
    const ds = deltaPosS(origin, posScratch, C);
    const du = (us[i] ?? Number.NaN) - origin.u;
    const dh = (hs[i] ?? Number.NaN) - origin.h;
    out.ds[i] = ds;
    out.du[i] = du;
    out.dh[i] = dh;
    out.dist[i] = Math.hypot(ds, du, dh);
  }
  return n;
}

/**
 * Evaluates cone snapping & projection directly over pre-packed SoA candidate typed arrays,
 * returning the winning candidate index (or `-1` if no candidate passes cone & occlusion filters).
 */
export function snapFeatureSoABatch(
  spec: RingSpec,
  origin: RingPos,
  dir: readonly [number, number, number],
  candidates: AtlasSnapSoAInput,
  count: number,
  hitDistM?: number,
  snapRad = SURVEY_SNAP_RAD,
  out?: Partial<AtlasProjectionBatchOutput>,
): number {
  const n = Math.min(
    Math.max(0, count | 0),
    candidates.ts0.length,
    candidates.s.length,
    candidates.u.length,
    candidates.h.length,
    candidates.score.length,
    candidates.sizeM.length,
    candidates.id.length,
  );
  if (n <= 0 || !spec || !origin || !dir) return -1;

  const rt = getAtlasWasmRuntime();
  if (rt) {
    const C = spec.circumferenceM;
    const hasHitLimit = hitDistM !== undefined && Number.isFinite(hitDistM) ? 1 : 0;
    const safeHitDist = hasHitLimit ? (hitDistM as number) : 0;
    const { exports, in0, in1, in2, in3, in4, in5, in6, out0, out1, out2, out3, out4, outMask } =
      rt;

    let bestIdx = -1;
    let bestScore = Number.NEGATIVE_INFINITY;
    let bestCos = Number.NEGATIVE_INFINITY;
    let bestDist = Number.POSITIVE_INFINITY;
    let bestId = Number.POSITIVE_INFINITY;

    for (let base = 0; base < n; base += ATLAS_WASM_MAX_BATCH) {
      const chunk = Math.min(ATLAS_WASM_MAX_BATCH, n - base);
      for (let i = 0; i < chunk; i++) {
        const idx = base + i;
        in0[i] = candidates.ts0[idx] ?? Number.NaN;
        in1[i] = candidates.s[idx] ?? Number.NaN;
        in2[i] = candidates.u[idx] ?? Number.NaN;
        in3[i] = candidates.h[idx] ?? Number.NaN;
        in4[i] = candidates.score[idx] ?? Number.NaN;
        in5[i] = candidates.sizeM[idx] ?? 0;
        in6[i] = candidates.id[idx] ?? 0;
      }
      const winnerLocal = exports.snapFeatureBatch(
        chunk,
        origin.ts0,
        origin.s,
        origin.u,
        origin.h,
        dir[0],
        dir[1],
        dir[2],
        C,
        hasHitLimit,
        safeHitDist,
        snapRad,
      );
      if (out?.ds) out.ds.set(out0.subarray(0, chunk), base);
      if (out?.du) out.du.set(out1.subarray(0, chunk), base);
      if (out?.dh) out.dh.set(out2.subarray(0, chunk), base);
      if (out?.dist) out.dist.set(out3.subarray(0, chunk), base);
      if (out?.cosAngle) out.cosAngle.set(out4.subarray(0, chunk), base);
      if (out?.acceptMask) out.acceptMask.set(outMask.subarray(0, chunk), base);
      if (winnerLocal >= 0) {
        const idx = base + winnerLocal;
        const score = candidates.score[idx] ?? Number.NEGATIVE_INFINITY;
        const cosA = out4[winnerLocal] ?? Number.NEGATIVE_INFINITY;
        const dist = out3[winnerLocal] ?? Number.POSITIVE_INFINITY;
        const id = candidates.id[idx] ?? Number.POSITIVE_INFINITY;
        if (
          bestIdx < 0 ||
          score > bestScore ||
          (score === bestScore &&
            (cosA > bestCos ||
              (cosA === bestCos && (dist < bestDist || (dist === bestDist && id < bestId)))))
        ) {
          bestIdx = idx;
          bestScore = score;
          bestCos = cosA;
          bestDist = dist;
          bestId = id;
        }
      }
    }
    return bestIdx;
  }

  // Pure-TS SoA fallback.
  const dirLen = Math.hypot(dir[0], dir[1], dir[2]);
  const C = spec.circumferenceM;
  if (
    !Number.isFinite(dirLen) ||
    !(dirLen > 0) ||
    !Number.isFinite(snapRad) ||
    snapRad < 0 ||
    !Number.isFinite(C) ||
    !(C > 0) ||
    !Number.isFinite(origin.ts0) ||
    !Number.isFinite(origin.s) ||
    !Number.isFinite(origin.u) ||
    !Number.isFinite(origin.h)
  ) {
    return -1;
  }
  const dx = dir[0] / dirLen;
  const dy = dir[1] / dirLen;
  const dz = dir[2] / dirLen;
  const cosLimit = Math.cos(Math.min(Math.PI, snapRad));
  const hasHitLimit = hitDistM !== undefined && Number.isFinite(hitDistM);

  let bestIdx = -1;
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestCos = Number.NEGATIVE_INFINITY;
  let bestDist = Number.POSITIVE_INFINITY;
  let bestId = Number.POSITIVE_INFINITY;
  const posScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  for (let i = 0; i < n; i++) {
    if (out?.acceptMask) out.acceptMask[i] = 0;
    const ts0 = candidates.ts0[i] ?? Number.NaN;
    const s = candidates.s[i] ?? Number.NaN;
    const u = candidates.u[i] ?? Number.NaN;
    const h = candidates.h[i] ?? Number.NaN;
    const score = candidates.score[i] ?? Number.NaN;
    if (
      !Number.isFinite(score) ||
      !Number.isFinite(ts0) ||
      !Number.isFinite(s) ||
      !Number.isFinite(u) ||
      !Number.isFinite(h)
    ) {
      continue;
    }
    posScratch.ts0 = ts0;
    posScratch.s = s;
    const ds = deltaPosS(origin, posScratch, C);
    const du = u - origin.u;
    const dh = h - origin.h;
    const dist = Math.hypot(ds, du, dh);
    if (out?.ds) out.ds[i] = ds;
    if (out?.du) out.du[i] = du;
    if (out?.dh) out.dh[i] = dh;
    if (out?.dist) out.dist[i] = dist;
    if (!Number.isFinite(dist) || !(dist > 1e-3)) continue;
    const rawSize = candidates.sizeM[i] ?? 0;
    const safeSize = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 0;
    if (hasHitLimit && dist > (hitDistM as number) + Math.max(safeSize, 25)) continue;
    const cosAngle = (ds / dist) * dx + (du / dist) * dy + (dh / dist) * dz;
    if (out?.cosAngle) out.cosAngle[i] = cosAngle;
    if (!(cosAngle >= cosLimit)) continue;
    if (out?.acceptMask) out.acceptMask[i] = 1;
    const id = candidates.id[i] ?? 0;
    if (
      bestIdx < 0 ||
      score > bestScore ||
      (score === bestScore &&
        (cosAngle > bestCos ||
          (cosAngle === bestCos && (dist < bestDist || (dist === bestDist && id < bestId)))))
    ) {
      bestIdx = i;
      bestScore = score;
      bestCos = cosAngle;
      bestDist = dist;
      bestId = id;
    }
  }
  return bestIdx;
}
