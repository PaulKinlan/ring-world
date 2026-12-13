// Zero-allocation floating-origin culling, bucket sorting, and procedural preview helpers
// for `FaunaPass` (`#1304`, `?flags=fauna`).
import { floorMod, type RingKey, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  FAUNA_BODY_PLANS,
  FAUNA_DRAW_DISTANCE_M,
  FAUNA_INSTANCE_FLOATS,
  FAUNA_LOD_COUNT,
  FAUNA_LOD_DISTANCES_M,
  FAUNA_PLAN_COUNT,
  FAUNA_PLAN_ID,
  type FaunaBodyPlan,
  type FaunaLodLevel,
  type FaunaRenderBatch,
  type FaunaRenderItem,
  type FaunaSpeciesRenderSpec,
  MAX_VISIBLE_FAUNA,
} from './types.ts';
import { packFaunaBatchIntoWasm } from './wasm.ts';

export { FAUNA_LOD_COUNT, FAUNA_LOD_DISTANCES_M, type FaunaLodLevel };

// Cumulative automatic draw limits. Overflow steps down in detail before any
// animals are dropped; the live simulation (192 animals) always fits the last tier.
const MAX_FULL_DETAIL = 16;
const MAX_WITH_CONTACT = 64;
const MAX_AUTO_DRAWN = 512;
const DISTANCE_BINS = FAUNA_DRAW_DISTANCE_M * 2 + 1;

/** Reusable scratch buffers for allocation-free per-frame GPU instance packing and LOD bucketing. */
export interface FaunaPackScratch {
  readonly buckets: Int32Array[];
  readonly bucketDs: Float32Array[];
  readonly bucketDu: Float32Array[];
  readonly bucketLens: Int32Array;
  readonly bucketOffsets: Int32Array;
  readonly outInstances: Float32Array;
  /** Contiguous `(planId * FAUNA_LOD_COUNT + lod)` instance offsets inside `lodInstances`. */
  readonly lodOffsets: Int32Array;
  /** Instance counts per `(planId * FAUNA_LOD_COUNT + lod)` draw bucket. */
  readonly lodLens: Int32Array;
  /** Distance-LOD-partitioned 64-byte GPU instances (same layout as `outInstances`). */
  readonly lodInstances: Float32Array;
  readonly instanceLod: Int8Array;
  readonly distanceBin: Uint16Array;
  readonly distanceRanks: Int32Array;
  totalPacked: number;
}

export function createFaunaPackScratch(maxVisible = MAX_VISIBLE_FAUNA): FaunaPackScratch {
  const cap = Math.max(1, Math.floor(maxVisible));
  const buckets = Array.from({ length: FAUNA_PLAN_COUNT }, () => new Int32Array(cap));
  const bucketDs = Array.from({ length: FAUNA_PLAN_COUNT }, () => new Float32Array(cap));
  const bucketDu = Array.from({ length: FAUNA_PLAN_COUNT }, () => new Float32Array(cap));
  return {
    buckets,
    bucketDs,
    bucketDu,
    bucketLens: new Int32Array(FAUNA_PLAN_COUNT),
    bucketOffsets: new Int32Array(FAUNA_PLAN_COUNT),
    outInstances: new Float32Array(cap * FAUNA_INSTANCE_FLOATS),
    lodOffsets: new Int32Array(FAUNA_PLAN_COUNT * FAUNA_LOD_COUNT),
    lodLens: new Int32Array(FAUNA_PLAN_COUNT * FAUNA_LOD_COUNT),
    lodInstances: new Float32Array(cap * FAUNA_INSTANCE_FLOATS),
    instanceLod: new Int8Array(cap),
    distanceBin: new Uint16Array(cap),
    distanceRanks: new Int32Array(DISTANCE_BINS),
    totalPacked: 0,
  };
}

/** Optional conservative horizontal frustum filter for `partitionFaunaInstancesByLod`. */
export interface FaunaHorizontalFrustum {
  /** Unit camera forward along +s (`cos(yaw)`). */
  readonly fwdS: number;
  /** Unit camera forward along +u (`sin(yaw)`). */
  readonly fwdU: number;
  /** Effective horizontal half-FOV tangent (`tan(fovY / 2) * aspect * margin`). */
  readonly tanHalfFovX: number;
}

/**
 * Zero-allocation partition of already-packed `scratch.outInstances` (sorted by `planId 0..4`)
 * into contiguous `(planId, lod)` sub-buckets in `scratch.lodInstances` (`LOD0 < 35 m`,
 * `LOD1 35–90 m`, `LOD2 > 90 m`), with optional conservative horizontal frustum culling.
 * Preserves per-plan contiguity (`bucketOffsets[planId]` spans all 3 LODs of that plan) so a
 * single instanced contact-shadow draw covers every near/mid LOD (`LOD0 + LOD1`).
 */
export function partitionFaunaInstancesByLod(
  scratch: FaunaPackScratch,
  camH: number,
  lod0MaxM: number = FAUNA_LOD_DISTANCES_M[0],
  lod1MaxM: number = FAUNA_LOD_DISTANCES_M[1],
  forcedLod: FaunaLodLevel | null = null,
  frustum: FaunaHorizontalFrustum | null = null,
): number {
  scratch.lodLens.fill(0);
  scratch.lodOffsets.fill(0);
  const total = scratch.totalPacked;
  if (total <= 0) return 0;

  const src = scratch.outInstances;
  const dst = scratch.lodInstances;
  const safeCamH = Number.isFinite(camH) ? camH : 0;
  const d0 = Number.isFinite(lod0MaxM) && lod0MaxM > 0 ? lod0MaxM : FAUNA_LOD_DISTANCES_M[0];
  const d1 =
    Number.isFinite(lod1MaxM) && lod1MaxM > d0
      ? lod1MaxM
      : Math.max(d0 + 1, FAUNA_LOD_DISTANCES_M[1]);
  const d0Sq = d0 * d0;
  const d1Sq = d1 * d1;
  const hasForced = forcedLod === 0 || forcedLod === 1 || forcedLod === 2;
  const useFrustum =
    frustum !== null &&
    Number.isFinite(frustum.fwdS) &&
    Number.isFinite(frustum.fwdU) &&
    Number.isFinite(frustum.tanHalfFovX) &&
    frustum.tanHalfFovX > 0;
  const fwdS = useFrustum ? frustum.fwdS : 1;
  const fwdU = useFrustum ? frustum.fwdU : 0;
  const tanHalfFovX = useFrustum ? frustum.tanHalfFovX : 0;

  // Classify once, before splitting by plan. Rank visible candidates globally
  // in metre bins, breaking ties in stable packed order (no sort or heap churn).
  const { instanceLod, distanceBin, distanceRanks } = scratch;
  const rank = !hasForced && total > MAX_FULL_DETAIL;
  if (rank) distanceRanks.fill(0);
  for (let i = 0; i < total; i++) {
    const base = i * FAUNA_INSTANCE_FLOATS;
    const ds = src[base] ?? 0;
    const du = src[base + 1] ?? 0;
    if (useFrustum) {
      const alongFwd = ds * fwdS + du * fwdU;
      const lateral = Math.abs(-ds * fwdU + du * fwdS);
      const padM = Math.max((src[base + 3] ?? 1.4) * 4, 14);
      if (lateral > Math.max(alongFwd, 0) * tanHalfFovX + padM) {
        instanceLod[i] = -1;
        continue;
      }
    }
    if (hasForced) {
      instanceLod[i] = forcedLod;
      continue;
    }
    const dh = (src[base + 2] ?? 0) - safeCamH;
    const distSq = ds * ds + du * du + dh * dh;
    instanceLod[i] = distSq < d0Sq ? 0 : distSq < d1Sq ? 1 : 2;
    if (rank) {
      const bin = Math.min(DISTANCE_BINS - 1, Math.floor(Math.sqrt(distSq)));
      distanceBin[i] = bin;
      distanceRanks[bin] = (distanceRanks[bin] ?? 0) + 1;
    }
  }
  if (rank) {
    let closer = 0;
    for (let bin = 0; bin < DISTANCE_BINS; bin++) {
      const count = distanceRanks[bin] ?? 0;
      distanceRanks[bin] = closer;
      closer += count;
    }
  }

  let writeCursor = 0;
  for (let planId = 0; planId < FAUNA_PLAN_COUNT; planId++) {
    const planOffset = scratch.bucketOffsets[planId] ?? 0;
    const planLen = scratch.bucketLens[planId] ?? 0;
    const slotBase = planId * FAUNA_LOD_COUNT;
    scratch.bucketOffsets[planId] = writeCursor;

    if (planLen <= 0) {
      scratch.bucketLens[planId] = 0;
      scratch.lodOffsets[slotBase + 0] = writeCursor;
      scratch.lodOffsets[slotBase + 1] = writeCursor;
      scratch.lodOffsets[slotBase + 2] = writeCursor;
      continue;
    }

    // Pass 1: count surviving instances per LOD for this plan.
    let c0 = 0;
    let c1 = 0;
    let c2 = 0;
    for (let j = 0; j < planLen; j++) {
      const i = planOffset + j;
      let lod = instanceLod[i] ?? -1;
      if (lod < 0) continue;
      if (rank) {
        const bin = distanceBin[i] ?? 0;
        const index = distanceRanks[bin] ?? 0;
        distanceRanks[bin] = index + 1;
        if (index >= MAX_AUTO_DRAWN) {
          instanceLod[i] = -1;
          continue;
        }
        if (index >= MAX_WITH_CONTACT) lod = 2;
        else if (index >= MAX_FULL_DETAIL && lod === 0) lod = 1;
        instanceLod[i] = lod;
      }
      if (lod === 0) c0++;
      else if (lod === 1) c1++;
      else c2++;
    }

    const kept = c0 + c1 + c2;
    scratch.bucketLens[planId] = kept;
    const off0 = writeCursor;
    const off1 = off0 + c0;
    const off2 = off1 + c1;
    scratch.lodOffsets[slotBase + 0] = off0;
    scratch.lodOffsets[slotBase + 1] = off1;
    scratch.lodOffsets[slotBase + 2] = off2;
    scratch.lodLens[slotBase + 0] = c0;
    scratch.lodLens[slotBase + 1] = c1;
    scratch.lodLens[slotBase + 2] = c2;
    if (kept <= 0) continue;

    // Pass 2: scatter surviving 16-float records into contiguous (planId, lod) slices.
    let w0 = off0;
    let w1 = off1;
    let w2 = off2;
    for (let j = 0; j < planLen; j++) {
      const srcBase = (planOffset + j) * FAUNA_INSTANCE_FLOATS;
      const lod = instanceLod[planOffset + j] ?? -1;
      if (lod < 0) continue;
      const dstIdx = lod === 0 ? w0++ : lod === 1 ? w1++ : w2++;
      const dstBase = dstIdx * FAUNA_INSTANCE_FLOATS;
      for (let k = 0; k < FAUNA_INSTANCE_FLOATS; k++) {
        dst[dstBase + k] = src[srcBase + k] ?? 0;
      }
    }

    writeCursor += kept;
  }

  scratch.totalPacked = writeCursor;
  return writeCursor;
}

function clampPbrChannel(v: number): number {
  if (!Number.isFinite(v)) return 0.18;
  return Math.min(0.65, Math.max(0.02, v));
}

function clampPositive(v: number, fallback: number): number {
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/**
 * Culls `batch` in float64 around `cam` (`ts0`, `s`, `u`, `h`), buckets survivors by `bodyPlan`
 * (`0..4`), and packs tightly contiguous 64-byte GPU instances into `scratch.outInstances`.
 * Dispatches synchronously to the `<= 4,096 B` WAT/WASM kernel with transparent TS fallback
 * (`packFaunaBatchIntoTs`). Performs zero heap allocations in steady state.
 */
export function packFaunaBatchInto(
  batch: FaunaRenderBatch | null | undefined,
  cam: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'>,
  yawRad: number,
  ring: Pick<RingSpec, 'circumferenceM'>,
  scratch: FaunaPackScratch,
  maxDistM = FAUNA_DRAW_DISTANCE_M,
  maxVisible = MAX_VISIBLE_FAUNA,
): number {
  return packFaunaBatchCore(batch, cam, yawRad, ring, scratch, maxDistM, maxVisible, true);
}

/** Pure TypeScript reference implementation / fallback (`workerd` / CSP-safe). */
export function packFaunaBatchIntoTs(
  batch: FaunaRenderBatch | null | undefined,
  cam: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'>,
  yawRad: number,
  ring: Pick<RingSpec, 'circumferenceM'>,
  scratch: FaunaPackScratch,
  maxDistM = FAUNA_DRAW_DISTANCE_M,
  maxVisible = MAX_VISIBLE_FAUNA,
): number {
  return packFaunaBatchCore(batch, cam, yawRad, ring, scratch, maxDistM, maxVisible, false);
}

function packFaunaBatchCore(
  batch: FaunaRenderBatch | null | undefined,
  cam: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'>,
  yawRad: number,
  ring: Pick<RingSpec, 'circumferenceM'>,
  scratch: FaunaPackScratch,
  maxDistM: number,
  maxVisible: number,
  useWasm: boolean,
): number {
  scratch.totalPacked = 0;
  scratch.bucketLens.fill(0);
  scratch.bucketOffsets.fill(0);

  if (!batch || batch.count <= 0 || batch.species.length === 0) return 0;
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  if (!(circ > 0)) return 0;
  if (
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(cam.h)
  ) {
    return 0;
  }

  const safeMaxDist = Number.isFinite(maxDistM) && maxDistM > 0 ? maxDistM : FAUNA_DRAW_DISTANCE_M;
  const cap = Math.min(
    Math.max(0, Math.floor(maxVisible)),
    Math.floor(scratch.outInstances.length / FAUNA_INSTANCE_FLOATS),
  );
  if (cap <= 0) return 0;

  const limit = Math.min(
    batch.count,
    batch.s.length,
    batch.u.length,
    batch.h.length,
    batch.yawRad.length,
    batch.speciesId.length,
  );
  if (limit <= 0) return 0;

  if (useWasm) {
    const wasmPacked = packFaunaBatchIntoWasm(
      batch,
      cam,
      yawRad,
      circ,
      safeMaxDist,
      cap,
      limit,
      scratch,
    );
    if (wasmPacked >= 0) return wasmPacked;
  }

  return packFaunaBatchIntoValidatedTs(batch, cam, yawRad, circ, safeMaxDist, cap, limit, scratch);
}

function packFaunaBatchIntoValidatedTs(
  batch: FaunaRenderBatch,
  cam: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'>,
  yawRad: number,
  circ: number,
  safeMaxDist: number,
  cap: number,
  limit: number,
  scratch: FaunaPackScratch,
): number {
  const maxDistSq = safeMaxDist * safeMaxDist;
  const speedArr = batch.speedMps;
  const velSArr = batch.velS;
  const velUArr = batch.velU;
  const phaseArr = batch.phaseOffset ?? batch.gaitPhase;

  // Forward direction in ring tangent space (+s when yaw=0, +u when yaw=+pi/2).
  const safeYaw = Number.isFinite(yawRad) ? yawRad : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const hasTs0 = batch.ts0 !== undefined && batch.ts0.length >= limit;
  const halfCirc = circ * 0.5;
  const tiles = circ / TILE_BASE_M;
  const halfTiles = tiles * 0.5;

  // Pass 1: frustum/distance cull and store pre-wrapped (ds, du) per bodyPlan bucket.
  let accepted = 0;
  for (let i = 0; i < limit && accepted < cap; i++) {
    const spIdx = batch.speciesId[i] ?? 0;
    const spec = batch.species[spIdx];
    if (!spec) continue;
    const planId = FAUNA_PLAN_ID[spec.bodyPlan] ?? 0;

    const ts0 = hasTs0 ? (batch.ts0?.[i] ?? 0) : 0;
    const rawS = batch.s[i] ?? 0;
    const rawU = batch.u[i] ?? 0;
    const rawH = batch.h[i] ?? 0;
    if (
      !Number.isFinite(ts0) ||
      !Number.isFinite(rawS) ||
      !Number.isFinite(rawU) ||
      !Number.isFinite(rawH)
    ) {
      continue;
    }

    let dt = ts0 - cam.ts0;
    if (dt > halfTiles || dt < -halfTiles) {
      dt %= tiles;
      if (dt > halfTiles) dt -= tiles;
      else if (dt < -halfTiles) dt += tiles;
    }
    let ds = dt * TILE_BASE_M + (rawS - cam.s);
    if (ds > halfCirc || ds <= -halfCirc) {
      ds %= circ;
      if (ds > halfCirc) ds -= circ;
      else if (ds <= -halfCirc) ds += circ;
    }
    const du = rawU - cam.u;
    const dh = rawH - cam.h;
    const distSq = ds * ds + du * du + dh * dh;
    if (distSq > maxDistSq) continue;

    // Gentle behind-camera cull keeping close-by creatures (<= 14 m radius) always visible.
    const bodyLen = clampPositive(spec.bodyLengthM, 1.4);
    const behindPad = Math.max(14, bodyLen * 4);
    const alongFwd = ds * fwdS + du * fwdU;
    if (alongFwd < -behindPad) continue;

    const len = scratch.bucketLens[planId] ?? 0;
    const bucket = scratch.buckets[planId];
    const bDs = scratch.bucketDs[planId];
    const bDu = scratch.bucketDu[planId];
    if (!bucket || !bDs || !bDu || len >= bucket.length) continue;
    bucket[len] = i;
    bDs[len] = ds;
    bDu[len] = du;
    scratch.bucketLens[planId] = len + 1;
    accepted++;
  }

  if (accepted === 0) return 0;

  // Pass 2: compact contiguous 64-byte GPU instance records ordered by bodyPlan (0..4).
  const out = scratch.outInstances;
  const hasPitch = batch.pitchRad !== undefined && batch.pitchRad.length >= limit;
  let writeCursor = 0;

  for (let planId = 0; planId < FAUNA_PLAN_COUNT; planId++) {
    const bLen = scratch.bucketLens[planId] ?? 0;
    scratch.bucketOffsets[planId] = writeCursor;
    if (bLen === 0) continue;

    const bucket = scratch.buckets[planId] as Int32Array;
    const bDs = scratch.bucketDs[planId] as Float32Array;
    const bDu = scratch.bucketDu[planId] as Float32Array;
    for (let j = 0; j < bLen; j++) {
      const i = bucket[j] as number;
      const spec = batch.species[batch.speciesId[i] ?? 0] as FaunaSpeciesRenderSpec;
      const absH = batch.h[i] as number;
      const ds = bDs[j] as number;
      const du = bDu[j] as number;
      const scaleM = clampPositive(spec.bodyLengthM, 1.4);
      const heightRatio = clampPositive(spec.shoulderHeightM, scaleM * 0.7) / scaleM;
      const iYaw = Number.isFinite(batch.yawRad[i]) ? (batch.yawRad[i] as number) : 0;
      const iPitch =
        hasPitch && Number.isFinite(batch.pitchRad?.[i]) ? (batch.pitchRad?.[i] as number) : 0;
      let iSpeed = 0;
      if (speedArr && i < speedArr.length) {
        iSpeed = Number.isFinite(speedArr[i]) ? Math.max(0, speedArr[i] as number) : 0;
      } else if (velSArr && velUArr && i < velSArr.length && i < velUArr.length) {
        const vs = velSArr[i] ?? 0;
        const vu = velUArr[i] ?? 0;
        iSpeed = Number.isFinite(vs) && Number.isFinite(vu) ? Math.hypot(vs, vu) : 0;
      }
      const iPhase =
        phaseArr && i < phaseArr.length && Number.isFinite(phaseArr[i])
          ? (phaseArr[i] as number)
          : (i * 0.73) % (Math.PI * 2);
      const cruise = clampPositive(spec.cruiseSpeedMps, 4.0);
      const speedNorm = Math.min(2.5, iSpeed / cruise);

      const base = writeCursor * FAUNA_INSTANCE_FLOATS;
      // posScale: (ds, du, absH, scaleM)
      out[base + 0] = ds;
      out[base + 1] = du;
      out[base + 2] = absH;
      out[base + 3] = scaleM;
      // orientMotion: (yawRad, pitchRad, speedNorm, phaseOffset)
      out[base + 4] = iYaw;
      out[base + 5] = iPitch;
      out[base + 6] = speedNorm;
      out[base + 7] = iPhase;
      // baseAlbedoRough: (r, g, b, heightAspect)
      out[base + 8] = clampPbrChannel(spec.baseRgb[0]);
      out[base + 9] = clampPbrChannel(spec.baseRgb[1]);
      out[base + 10] = clampPbrChannel(spec.baseRgb[2]);
      out[base + 11] = Math.min(1.6, Math.max(0.5, heightRatio));
      // accentPlan: (accentR, accentG, accentB, planId)
      out[base + 12] = clampPbrChannel(spec.accentRgb[0]);
      out[base + 13] = clampPbrChannel(spec.accentRgb[1]);
      out[base + 14] = clampPbrChannel(spec.accentRgb[2]);
      out[base + 15] = planId;

      writeCursor++;
    }
  }

  scratch.totalPacked = writeCursor;
  return writeCursor;
}

const DEFAULT_BASE_COLORS: Record<FaunaBodyPlan, readonly [number, number, number]> = {
  grazer: [0.34, 0.28, 0.2],
  glider: [0.22, 0.28, 0.36],
  shoaler: [0.14, 0.27, 0.34],
  burrower: [0.26, 0.22, 0.16],
  construct: [0.42, 0.4, 0.35],
};

const DEFAULT_ACCENT_COLORS: Record<FaunaBodyPlan, readonly [number, number, number]> = {
  grazer: [0.54, 0.44, 0.29],
  glider: [0.58, 0.56, 0.5],
  shoaler: [0.3, 0.52, 0.55],
  burrower: [0.46, 0.35, 0.22],
  construct: [0.18, 0.55, 0.58],
};

/** Converts ergonomic item descriptors into a contiguous `FaunaRenderBatch` (tests & workbenches). */
export function buildFaunaBatchFromItems(
  ringKey: RingKey,
  items: readonly FaunaRenderItem[],
): FaunaRenderBatch {
  const count = items.length;
  const ts0 = new Float64Array(count);
  const s = new Float64Array(count);
  const u = new Float64Array(count);
  const h = new Float32Array(count);
  const yawRad = new Float32Array(count);
  const pitchRad = new Float32Array(count);
  const speedMps = new Float32Array(count);
  const phaseOffset = new Float32Array(count);
  const speciesId = new Uint16Array(count);
  const species: FaunaSpeciesRenderSpec[] = [];
  const specMap = new Map<string, number>();

  for (let i = 0; i < count; i++) {
    const it = items[i] as FaunaRenderItem;
    ts0[i] = it.ts0 ?? 0;
    s[i] = it.s;
    u[i] = it.u;
    h[i] = it.h;
    yawRad[i] = it.yawRad;
    pitchRad[i] = it.pitchRad ?? 0;
    speedMps[i] = it.speedMps;
    phaseOffset[i] = it.phaseOffset ?? (i * 0.73) % (Math.PI * 2);

    const baseRgb = it.baseRgb ?? DEFAULT_BASE_COLORS[it.bodyPlan];
    const accentRgb = it.accentRgb ?? DEFAULT_ACCENT_COLORS[it.bodyPlan];
    const len = it.bodyLengthM ?? 1.8;
    const sh = it.shoulderHeightM ?? len * 0.72;
    const specKey = `${it.bodyPlan}|${len}|${sh}|${baseRgb.join(',')}|${accentRgb.join(',')}`;
    let spIdx = specMap.get(specKey);
    if (spIdx === undefined) {
      spIdx = species.length;
      specMap.set(specKey, spIdx);
      species.push({
        id: spIdx,
        bodyPlan: it.bodyPlan,
        bodyLengthM: len,
        shoulderHeightM: sh,
        cruiseSpeedMps: Math.max(1, Math.abs(it.speedMps) || 4),
        baseRgb,
        accentRgb,
      });
    }
    speciesId[i] = spIdx;
  }

  return {
    ringKey,
    count,
    ts0,
    s,
    u,
    h,
    yawRad,
    pitchRad,
    speedMps,
    phaseOffset,
    speciesId,
    species,
  };
}

function hashStep(state: number): number {
  let x = (state + 0x9e3779b9) | 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

/**
 * Generates a deterministic seeded mixed-archetype fauna batch around `anchor` (`workbench` /
 * GPU bench helper). Handles ring wrapping across `s = 0` cleanly.
 */
export function generateProceduralFaunaBatch(
  ring: Pick<RingSpec, 'circumferenceM' | 'seed'>,
  ringKey: RingKey,
  anchor: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'>,
  count = 512,
  radiusM = 220,
): FaunaRenderBatch {
  const circ = Math.max(TILE_BASE_M, ring.circumferenceM);
  const items: FaunaRenderItem[] = [];
  let st = (Number(BigInt.asUintN(32, ring.seed)) ^ (count * 7919)) | 0;

  for (let i = 0; i < count; i++) {
    st = hashStep(st);
    const u0 = (st & 0xffff) / 65536;
    st = hashStep(st);
    const u1 = (st & 0xffff) / 65536;
    st = hashStep(st);
    const u2 = (st & 0xffff) / 65536;

    const angle = u0 * Math.PI * 2;
    const r = (0.12 + 0.88 * Math.sqrt(u1)) * radiusM;
    const plan = FAUNA_BODY_PLANS[i % FAUNA_BODY_PLANS.length] as FaunaBodyPlan;
    const ds = Math.cos(angle) * r;
    const du = Math.sin(angle) * r;
    const absS = floorMod(anchor.ts0 * TILE_BASE_M + anchor.s + ds, circ);
    const ts0 = Math.floor(absS / TILE_BASE_M);
    const localS = absS - ts0 * TILE_BASE_M;

    const alt =
      plan === 'glider'
        ? anchor.h + 8 + u2 * 22
        : plan === 'shoaler'
          ? Math.min(anchor.h, -1.2 - u2 * 3)
          : anchor.h;

    items.push({
      ts0,
      s: localS,
      u: anchor.u + du,
      h: alt,
      yawRad: angle + Math.PI * 0.5,
      pitchRad: plan === 'glider' ? (u2 - 0.5) * 0.16 : 0,
      speedMps: plan === 'glider' ? 11 : plan === 'shoaler' ? 4.5 : 3.2,
      phaseOffset: u2 * Math.PI * 2,
      bodyPlan: plan,
      bodyLengthM: plan === 'glider' ? 2.4 : plan === 'construct' ? 2.0 : 1.6 + u2 * 0.8,
    });
  }

  return buildFaunaBatchFromItems(ringKey, items);
}
