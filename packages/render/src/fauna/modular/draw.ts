// Zero-allocation species-bucketed packing & GPU draw dispatch for `FaunaPass` (`#5675`).
// Routes species carrying a compiled `MorphologyGenome` to their unique `ModularSpeciesSlot`
// vertex/index buffers while seamlessly falling back to legacy 5-plan (or `.glb` override)
// meshes for species without morphology — preserving Wave 39 `#5648` `@group(3)` UV skins,
// grounded contact shadows, and near/far LOD pipeline specialization.
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { FaunaHorizontalFrustum, FaunaPackScratch } from '../batch.ts';
import { FaunaLodBudget } from '../lod-budget.ts';
import {
  MAX_FAUNA_SPECIES_SLOTS,
  type ModularFaunaAtlas,
  type ModularSpeciesSlot,
} from '../modular-atlas.ts';
import {
  FAUNA_DRAW_DISTANCE_M,
  FAUNA_INSTANCE_FLOATS,
  FAUNA_LOD_COUNT,
  FAUNA_LOD_DISTANCES_M,
  FAUNA_PLAN_COUNT,
  FAUNA_PLAN_ID,
  type FaunaLodLevel,
  type FaunaMeshRange,
  type FaunaRenderBatch,
  type FaunaSpeciesRenderSpec,
  MAX_VISIBLE_FAUNA,
} from '../types.ts';

/** Buckets 0..31 = modular species slots; 32..36 = legacy 5-plan fallback buckets. */
const MODULAR_TOTAL_BUCKETS = MAX_FAUNA_SPECIES_SLOTS + FAUNA_PLAN_COUNT;
const MODULAR_TOTAL_SLOTS = MODULAR_TOTAL_BUCKETS * FAUNA_LOD_COUNT;

const CONTACT_SHADOW_PLANS = [0, 3, 4] as const;

function isContactShadowPlan(planId: number): boolean {
  return planId === 0 || planId === 3 || planId === 4;
}

function clampPbrChannel(v: number): number {
  if (!Number.isFinite(v)) return 0.18;
  return Math.min(0.65, Math.max(0.02, v));
}

function clampPositive(v: number, fallback: number): number {
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/** Pre-allocated CPU scratch for zero-allocation modular fauna packing & draw dispatch. */
interface ModularFaunaDrawScratch {
  readonly candIdx: Int32Array;
  readonly candBucket: Uint8Array;
  readonly budget: FaunaLodBudget;
  readonly candDs: Float32Array;
  readonly candDu: Float32Array;
  readonly slotCounts: Int32Array;
  readonly slotOffsets: Int32Array;
  readonly slotWrite: Int32Array;
  readonly bucketPlanId: Int8Array;
}

export function createModularFaunaDrawScratch(
  maxVisible = MAX_VISIBLE_FAUNA,
): ModularFaunaDrawScratch {
  const cap = Math.max(1, Math.floor(maxVisible));
  return {
    candIdx: new Int32Array(cap),
    candBucket: new Uint8Array(cap),
    budget: new FaunaLodBudget(cap),
    candDs: new Float32Array(cap),
    candDu: new Float32Array(cap),
    slotCounts: new Int32Array(MODULAR_TOTAL_SLOTS),
    slotOffsets: new Int32Array(MODULAR_TOTAL_SLOTS),
    slotWrite: new Int32Array(MODULAR_TOTAL_SLOTS),
    bucketPlanId: new Int8Array(MODULAR_TOTAL_BUCKETS),
  };
}

/**
 * Zero-allocation floating-origin cull, horizontal frustum filter, and `(bucket, lod)` scatter
 * directly into `outLodInstances` (64-byte GPU instance records matching `batch.ts` bit-for-bit).
 */
export function packModularFaunaInto(
  batch: FaunaRenderBatch,
  atlas: ModularFaunaAtlas,
  cam: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'>,
  yawRad: number,
  ring: Pick<RingSpec, 'circumferenceM'>,
  maxDistM: number,
  forcedLod: FaunaLodLevel | null,
  frustum: FaunaHorizontalFrustum | null,
  scratch: ModularFaunaDrawScratch,
  outLodInstances: Float32Array,
  maxVisible = MAX_VISIBLE_FAUNA,
): number {
  scratch.slotCounts.fill(0);
  scratch.slotOffsets.fill(0);
  scratch.bucketPlanId.fill(-1);

  if (batch.count <= 0 || batch.species.length === 0) return 0;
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
    scratch.candIdx.length,
    Math.floor(outLodInstances.length / FAUNA_INSTANCE_FLOATS),
  );
  const limit = Math.min(
    batch.count,
    batch.s.length,
    batch.u.length,
    batch.h.length,
    batch.yawRad.length,
    batch.speciesId.length,
  );
  if (cap <= 0 || limit <= 0) return 0;

  const maxDistSq = safeMaxDist * safeMaxDist;
  const d0Sq = FAUNA_LOD_DISTANCES_M[0] * FAUNA_LOD_DISTANCES_M[0];
  const d1Sq = FAUNA_LOD_DISTANCES_M[1] * FAUNA_LOD_DISTANCES_M[1];
  const hasForced = forcedLod === 0 || forcedLod === 1 || forcedLod === 2;
  const safeYaw = Number.isFinite(yawRad) ? yawRad : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const useFrustum =
    frustum !== null &&
    Number.isFinite(frustum.fwdS) &&
    Number.isFinite(frustum.fwdU) &&
    Number.isFinite(frustum.tanHalfFovX) &&
    frustum.tanHalfFovX > 0;
  const fFwdS = useFrustum ? frustum.fwdS : fwdS;
  const fFwdU = useFrustum ? frustum.fwdU : fwdU;
  const tanHalfFovX = useFrustum ? frustum.tanHalfFovX : 0;

  const hasTs0 = batch.ts0 !== undefined && batch.ts0.length >= limit;
  const halfCirc = circ * 0.5;
  const tiles = circ / TILE_BASE_M;
  const halfTiles = tiles * 0.5;

  // Pass 1: distance + frustum cull, then budget across all species.
  const { budget } = scratch;
  budget.reset();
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

    const bodyLen = clampPositive(spec.bodyLengthM, 1.4);
    const padM = Math.max(14, bodyLen * 4);
    const alongFwd = ds * fwdS + du * fwdU;
    if (alongFwd < -padM) continue;
    if (useFrustum) {
      const fAlong = ds * fFwdS + du * fFwdU;
      const lateral = Math.abs(-ds * fFwdU + du * fFwdS);
      if (lateral > Math.max(fAlong, 0) * tanHalfFovX + padM) continue;
    }

    const lod = hasForced ? forcedLod : distSq < d0Sq ? 0 : distSq < d1Sq ? 1 : 2;
    const modSlot = atlas.resolveSlot(spec.id);
    const bucket = modSlot !== null ? spec.id : MAX_FAUNA_SPECIES_SLOTS + planId;
    budget.add(accepted, lod, distSq);
    scratch.candIdx[accepted] = i;
    scratch.candBucket[accepted] = bucket;
    scratch.candDs[accepted] = ds;
    scratch.candDu[accepted] = du;
    scratch.bucketPlanId[bucket] = planId;
    accepted++;
  }

  if (accepted === 0) return 0;
  if (!hasForced) budget.apply(accepted);
  for (let k = 0; k < accepted; k++) {
    const lod = budget.lod[k] ?? -1;
    if (lod < 0) continue;
    const slotKey = (scratch.candBucket[k] ?? 0) * FAUNA_LOD_COUNT + lod;
    scratch.slotCounts[slotKey] = (scratch.slotCounts[slotKey] ?? 0) + 1;
  }

  // Prefix-sum contiguous `(bucket, lod)` offsets.
  let cursor = 0;
  for (let s = 0; s < MODULAR_TOTAL_SLOTS; s++) {
    scratch.slotOffsets[s] = cursor;
    scratch.slotWrite[s] = cursor;
    cursor += scratch.slotCounts[s] ?? 0;
  }

  // Pass 2: scatter 16-float GPU instance records directly into `outLodInstances`.
  const speedArr = batch.speedMps;
  const velSArr = batch.velS;
  const velUArr = batch.velU;
  const phaseArr = batch.phaseOffset ?? batch.gaitPhase;
  const hasPitch = batch.pitchRad !== undefined && batch.pitchRad.length >= limit;

  for (let k = 0; k < accepted; k++) {
    const i = scratch.candIdx[k] as number;
    const lod = budget.lod[k] ?? -1;
    if (lod < 0) continue;
    const slotKey = (scratch.candBucket[k] ?? 0) * FAUNA_LOD_COUNT + lod;
    const dstIdx = scratch.slotWrite[slotKey] as number;
    scratch.slotWrite[slotKey] = dstIdx + 1;

    const spec = batch.species[batch.speciesId[i] ?? 0] as FaunaSpeciesRenderSpec;
    const planId = FAUNA_PLAN_ID[spec.bodyPlan] ?? 0;
    const absH = batch.h[i] as number;
    const ds = scratch.candDs[k] as number;
    const du = scratch.candDu[k] as number;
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

    const base = dstIdx * FAUNA_INSTANCE_FLOATS;
    outLodInstances[base + 0] = ds;
    outLodInstances[base + 1] = du;
    outLodInstances[base + 2] = absH;
    outLodInstances[base + 3] = scaleM;
    outLodInstances[base + 4] = iYaw;
    outLodInstances[base + 5] = iPitch;
    outLodInstances[base + 6] = speedNorm;
    outLodInstances[base + 7] = iPhase;
    outLodInstances[base + 8] = clampPbrChannel(spec.baseRgb[0]);
    outLodInstances[base + 9] = clampPbrChannel(spec.baseRgb[1]);
    outLodInstances[base + 10] = clampPbrChannel(spec.baseRgb[2]);
    outLodInstances[base + 11] = Math.min(1.6, Math.max(0.5, heightRatio));
    outLodInstances[base + 12] = clampPbrChannel(spec.accentRgb[0]);
    outLodInstances[base + 13] = clampPbrChannel(spec.accentRgb[1]);
    outLodInstances[base + 14] = clampPbrChannel(spec.accentRgb[2]);
    outLodInstances[base + 15] = planId;
  }

  return cursor;
}

interface LegacyFaunaOverrideView {
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly lodRanges: readonly [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange];
}

interface FaunaDrawContext {
  pass: GPURenderPassEncoder | null;
  pipeline: GPURenderPipeline | null;
  farPipeline: GPURenderPipeline | null;
  shadowPipeline: GPURenderPipeline | null;
  contactShadowsEnabled: boolean;
  forcedLod: FaunaLodLevel | null;
  baseVertexBuffer: GPUBuffer | null;
  baseIndexBuffer: GPUBuffer | null;
  meshRanges: readonly FaunaMeshRange[];
  lodRanges: readonly (readonly FaunaMeshRange[])[];
  readonly gpuOverrides: ReadonlyMap<number, LegacyFaunaOverrideView>;
}

export function createFaunaDrawContext(
  gpuOverrides: ReadonlyMap<number, LegacyFaunaOverrideView>,
): FaunaDrawContext {
  return {
    pass: null,
    pipeline: null,
    farPipeline: null,
    shadowPipeline: null,
    contactShadowsEnabled: true,
    forcedLod: null,
    baseVertexBuffer: null,
    baseIndexBuffer: null,
    meshRanges: [],
    lodRanges: [],
    gpuOverrides,
  };
}

export function resetFaunaDrawContext(ctx: FaunaDrawContext): void {
  ctx.pass = null;
  ctx.pipeline = null;
  ctx.farPipeline = null;
  ctx.shadowPipeline = null;
  ctx.baseVertexBuffer = null;
  ctx.baseIndexBuffer = null;
  ctx.meshRanges = [];
  ctx.lodRanges = [];
}

/** Emits grounded contact shadows + near/far LOD draws for the 5-plan legacy/override path. */
export function encodeLegacyFaunaDraws(ctx: FaunaDrawContext, scratch: FaunaPackScratch): number {
  const pass = ctx.pass;
  const pipeline = ctx.pipeline;
  const baseVb = ctx.baseVertexBuffer;
  const baseIb = ctx.baseIndexBuffer;
  if (!pass || !pipeline || !baseVb || !baseIb) return 0;
  const { forcedLod, gpuOverrides } = ctx;
  let draws = 0;

  if (ctx.contactShadowsEnabled && ctx.shadowPipeline && typeof pass.draw === 'function') {
    let shadowBound = false;
    for (let s = 0; s < CONTACT_SHADOW_PLANS.length; s++) {
      const planId = CONTACT_SHADOW_PLANS[s] as number;
      const slotBase = planId * FAUNA_LOD_COUNT;
      const count =
        forcedLod === null
          ? (scratch.lodLens[slotBase + 0] ?? 0) + (scratch.lodLens[slotBase + 1] ?? 0)
          : (scratch.bucketLens[planId] ?? 0);
      if (count <= 0) continue;
      if (!shadowBound) {
        pass.setPipeline(ctx.shadowPipeline);
        shadowBound = true;
      }
      pass.draw(6, count, 0, scratch.bucketOffsets[planId] ?? 0);
      draws++;
    }
  }

  let boundVb: GPUBuffer | null = baseVb;
  let boundIb: GPUBuffer | null = baseIb;
  pass.setVertexBuffer(0, baseVb);
  pass.setIndexBuffer(baseIb, 'uint32');

  const splitFarLod = forcedLod === null && ctx.farPipeline !== null;
  let nearBound = false;
  let hasFarDraws = false;
  const nearMaxLod = splitFarLod ? FAUNA_LOD_COUNT - 1 : FAUNA_LOD_COUNT;

  for (let planId = 0; planId < FAUNA_PLAN_COUNT; planId++) {
    const slotBase = planId * FAUNA_LOD_COUNT;
    if (splitFarLod && (scratch.lodLens[slotBase + 2] ?? 0) > 0) hasFarDraws = true;
    const override = gpuOverrides.get(planId);
    const planLods = override ? override.lodRanges : ctx.lodRanges[planId];
    const fallbackRange = override ? override.lodRanges[0] : ctx.meshRanges[planId];
    const targetVb = override ? override.vertexBuffer : baseVb;
    const targetIb = override ? override.indexBuffer : baseIb;
    for (let lod = 0; lod < nearMaxLod; lod++) {
      const count = scratch.lodLens[slotBase + lod] ?? 0;
      if (count <= 0) continue;
      const range = planLods?.[lod] ?? fallbackRange;
      if (!range) continue;
      if (!nearBound) {
        pass.setPipeline(pipeline);
        nearBound = true;
      }
      if (boundVb !== targetVb) {
        pass.setVertexBuffer(0, targetVb);
        boundVb = targetVb;
      }
      if (boundIb !== targetIb) {
        pass.setIndexBuffer(targetIb, 'uint32');
        boundIb = targetIb;
      }
      pass.drawIndexed(
        range.indexCount,
        count,
        range.firstIndex,
        range.baseVertex,
        scratch.lodOffsets[slotBase + lod] ?? 0,
      );
      draws++;
    }
  }

  if (hasFarDraws && ctx.farPipeline) {
    pass.setPipeline(ctx.farPipeline);
    for (let planId = 0; planId < FAUNA_PLAN_COUNT; planId++) {
      const slotBase = planId * FAUNA_LOD_COUNT;
      const count = scratch.lodLens[slotBase + 2] ?? 0;
      if (count <= 0) continue;
      const override = gpuOverrides.get(planId);
      const planLods = override ? override.lodRanges : ctx.lodRanges[planId];
      const range = planLods?.[2] ?? (override ? override.lodRanges[0] : ctx.meshRanges[planId]);
      if (!range) continue;
      const targetVb = override ? override.vertexBuffer : baseVb;
      const targetIb = override ? override.indexBuffer : baseIb;
      if (boundVb !== targetVb) {
        pass.setVertexBuffer(0, targetVb);
        boundVb = targetVb;
      }
      if (boundIb !== targetIb) {
        pass.setIndexBuffer(targetIb, 'uint32');
        boundIb = targetIb;
      }
      pass.drawIndexed(
        range.indexCount,
        count,
        range.firstIndex,
        range.baseVertex,
        scratch.lodOffsets[slotBase + 2] ?? 0,
      );
      draws++;
    }
  }

  return draws;
}

/** Emits grounded contact shadows + per-species modular (and legacy fallback) near/far LOD draws. */
export function encodeModularFaunaDraws(
  ctx: FaunaDrawContext,
  atlas: ModularFaunaAtlas,
  scratch: ModularFaunaDrawScratch,
): number {
  const pass = ctx.pass;
  const pipeline = ctx.pipeline;
  const baseVb = ctx.baseVertexBuffer;
  const baseIb = ctx.baseIndexBuffer;
  if (!pass || !pipeline || !baseVb || !baseIb) return 0;
  const { forcedLod, gpuOverrides } = ctx;
  let draws = 0;

  // 1. Contact shadows for grounded/hovering body plans (grazer 0, burrower 3, construct 4).
  if (ctx.contactShadowsEnabled && ctx.shadowPipeline && typeof pass.draw === 'function') {
    let shadowBound = false;
    for (let b = 0; b < MODULAR_TOTAL_BUCKETS; b++) {
      const planId = scratch.bucketPlanId[b] ?? -1;
      if (planId < 0 || !isContactShadowPlan(planId)) continue;
      const slotBase = b * FAUNA_LOD_COUNT;
      const c0 = scratch.slotCounts[slotBase + 0] ?? 0;
      const c1 = scratch.slotCounts[slotBase + 1] ?? 0;
      const c2 = scratch.slotCounts[slotBase + 2] ?? 0;
      const count = forcedLod === null ? c0 + c1 : c0 + c1 + c2;
      if (count <= 0) continue;
      if (!shadowBound) {
        pass.setPipeline(ctx.shadowPipeline);
        shadowBound = true;
      }
      pass.draw(6, count, 0, scratch.slotOffsets[slotBase + 0] ?? 0);
      draws++;
    }
  }

  let boundVb: GPUBuffer | null = null;
  let boundIb: GPUBuffer | null = null;
  const splitFarLod = forcedLod === null && ctx.farPipeline !== null;
  let nearBound = false;
  let hasFarDraws = false;
  const nearMaxLod = splitFarLod ? FAUNA_LOD_COUNT - 1 : FAUNA_LOD_COUNT;

  // 2. Near/mid LOD0 + LOD1 (or all 3 LODs when forcedLod is set).
  for (let b = 0; b < MODULAR_TOTAL_BUCKETS; b++) {
    if ((scratch.bucketPlanId[b] ?? -1) < 0) continue;
    const slotBase = b * FAUNA_LOD_COUNT;
    if (splitFarLod && (scratch.slotCounts[slotBase + 2] ?? 0) > 0) hasFarDraws = true;

    let targetVb: GPUBuffer;
    let targetIb: GPUBuffer;
    let lods: readonly FaunaMeshRange[] | undefined;
    let fallbackRange: FaunaMeshRange | undefined;
    if (b < MAX_FAUNA_SPECIES_SLOTS) {
      const modSlot: ModularSpeciesSlot | null = atlas.resolveSlot(b);
      if (!modSlot) continue;
      targetVb = modSlot.vertexBuffer;
      targetIb = modSlot.indexBuffer;
      lods = modSlot.lodRanges;
      fallbackRange = modSlot.lodRanges[0];
    } else {
      const planId = b - MAX_FAUNA_SPECIES_SLOTS;
      const override = gpuOverrides.get(planId);
      lods = override ? override.lodRanges : ctx.lodRanges[planId];
      fallbackRange = override ? override.lodRanges[0] : ctx.meshRanges[planId];
      targetVb = override ? override.vertexBuffer : baseVb;
      targetIb = override ? override.indexBuffer : baseIb;
    }

    for (let lod = 0; lod < nearMaxLod; lod++) {
      const count = scratch.slotCounts[slotBase + lod] ?? 0;
      if (count <= 0) continue;
      const range = lods?.[lod] ?? fallbackRange;
      if (!range) continue;
      if (!nearBound) {
        pass.setPipeline(pipeline);
        nearBound = true;
      }
      if (boundVb !== targetVb) {
        pass.setVertexBuffer(0, targetVb);
        boundVb = targetVb;
      }
      if (boundIb !== targetIb) {
        pass.setIndexBuffer(targetIb, 'uint32');
        boundIb = targetIb;
      }
      pass.drawIndexed(
        range.indexCount,
        count,
        range.firstIndex,
        range.baseVertex,
        scratch.slotOffsets[slotBase + lod] ?? 0,
      );
      draws++;
    }
  }

  // 3. Far LOD2 (>= 90 m) on specialized `fauna-far` pipeline (`FAUNA_IS_FAR = true`).
  if (hasFarDraws && ctx.farPipeline) {
    pass.setPipeline(ctx.farPipeline);
    for (let b = 0; b < MODULAR_TOTAL_BUCKETS; b++) {
      if ((scratch.bucketPlanId[b] ?? -1) < 0) continue;
      const slotKey = b * FAUNA_LOD_COUNT + 2;
      const count = scratch.slotCounts[slotKey] ?? 0;
      if (count <= 0) continue;

      let targetVb: GPUBuffer;
      let targetIb: GPUBuffer;
      let range: FaunaMeshRange | undefined;
      if (b < MAX_FAUNA_SPECIES_SLOTS) {
        const modSlot: ModularSpeciesSlot | null = atlas.resolveSlot(b);
        if (!modSlot) continue;
        targetVb = modSlot.vertexBuffer;
        targetIb = modSlot.indexBuffer;
        range = modSlot.lodRanges[2];
      } else {
        const planId = b - MAX_FAUNA_SPECIES_SLOTS;
        const override = gpuOverrides.get(planId);
        const lods = override ? override.lodRanges : ctx.lodRanges[planId];
        targetVb = override ? override.vertexBuffer : baseVb;
        targetIb = override ? override.indexBuffer : baseIb;
        range = lods?.[2] ?? (override ? override.lodRanges[0] : ctx.meshRanges[planId]);
      }
      if (!range) continue;
      if (boundVb !== targetVb) {
        pass.setVertexBuffer(0, targetVb);
        boundVb = targetVb;
      }
      if (boundIb !== targetIb) {
        pass.setIndexBuffer(targetIb, 'uint32');
        boundIb = targetIb;
      }
      pass.drawIndexed(
        range.indexCount,
        count,
        range.firstIndex,
        range.baseVertex,
        scratch.slotOffsets[slotKey] ?? 0,
      );
      draws++;
    }
  }

  return draws;
}
