// Placement validation rules for river bottles and wind chimes (#194).
import { deltaPosS, type RingPos, type Water } from '@arcward/core';
import { isValidCairnPhrase } from '../cairns/phrases.ts';
import { isSurfaceWater } from '../water/state.ts';
import { type ArtifactValidationContext, isFinitePos, normArtifactPos } from './log-shared.ts';
import { isArtifactPosOnOptionBWindow } from './option-b.ts';
import {
  ARTIFACT_COOLDOWN_TICKS,
  ARTIFACT_PROTECTED_RADIUS_M,
  type ArtifactRejectReason,
  BOTTLE_MIN_LAUNCH_DEPTH_M,
  CHIME_MAX_WATER_DEPTH_M,
  isValidChimeMaterial,
  isValidChimeScale,
  MAX_ARTIFACT_PLACE_REACH_M,
  MAX_BOTTLES_PER_RING,
  MAX_CHIMES_PER_RING,
  type PlaceBottleRequest,
  type PlaceChimeRequest,
} from './types.ts';

function validateCommonPlacement(
  pos: RingPos,
  ignoreCooldown: boolean | undefined,
  ctx: ArtifactValidationContext,
): { readonly reason: ArtifactRejectReason | null; readonly normPos: RingPos | null } {
  if (!ctx || typeof ctx !== 'object' || !ctx.spec) {
    return { reason: 'out-of-bounds', normPos: null };
  }
  if (!isFinitePos(pos) || !isFinitePos(ctx.playerPos)) {
    return { reason: 'invalid-pos', normPos: null };
  }
  const C = ctx.spec.circumferenceM;
  const W = ctx.spec.widthM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) {
    return { reason: 'out-of-bounds', normPos: null };
  }
  if (Math.abs(pos.u) > W * 0.5) {
    return { reason: 'out-of-bounds', normPos: null };
  }

  const normPos = normArtifactPos(pos, C);
  if (!isFinitePos(normPos)) {
    return { reason: 'invalid-pos', normPos: null };
  }
  if (isArtifactPosOnOptionBWindow(ctx.spec, normPos)) {
    return { reason: 'out-of-bounds', normPos: null };
  }

  const normPlayer = normArtifactPos(ctx.playerPos, C);
  const ds = deltaPosS(normPlayer, normPos, C);
  const du = normPos.u - normPlayer.u;
  const dh = normPos.h - normPlayer.h;
  const distM = Math.hypot(ds, du, dh);
  if (!Number.isFinite(distM) || distM > MAX_ARTIFACT_PLACE_REACH_M + 1e-6) {
    return { reason: 'out-of-reach', normPos: null };
  }

  if (!ignoreCooldown) {
    const corruptLastTick =
      ctx.lastPlaceTick !== Number.NEGATIVE_INFINITY && !Number.isFinite(ctx.lastPlaceTick);
    if (
      !Number.isFinite(ctx.tick) ||
      corruptLastTick ||
      ctx.tick - ctx.lastPlaceTick < ARTIFACT_COOLDOWN_TICKS
    ) {
      return { reason: 'cooldown', normPos: null };
    }
  }

  const protectedSq = ARTIFACT_PROTECTED_RADIUS_M * ARTIFACT_PROTECTED_RADIUS_M;
  if (ctx.spawnAnchor && isFinitePos(ctx.spawnAnchor)) {
    const normAnchor = normArtifactPos(ctx.spawnAnchor, C);
    const sDs = deltaPosS(normAnchor, normPos, C);
    const sDu = normPos.u - normAnchor.u;
    if (Number.isFinite(sDs) && sDs * sDs + sDu * sDu < protectedSq) {
      return { reason: 'protected-zone', normPos: null };
    }
  }

  if (ctx.featureSource) {
    let nearby: ReturnType<
      NonNullable<ArtifactValidationContext['featureSource']>['featuresNear']
    > | null = null;
    try {
      nearby = ctx.featureSource.featuresNear(ctx.spec, normPos, ARTIFACT_PROTECTED_RADIUS_M);
    } catch {
      nearby = null;
    }
    if (Array.isArray(nearby)) {
      for (let i = 0; i < nearby.length; i++) {
        const f = nearby[i];
        if (!f || !isFinitePos(f.pos)) continue;
        const normFeature = normArtifactPos(f.pos, C);
        const fDs = deltaPosS(normFeature, normPos, C);
        const fDu = normPos.u - normFeature.u;
        if (Number.isFinite(fDs) && fDs * fDs + fDu * fDu < protectedSq) {
          return { reason: 'protected-zone', normPos: null };
        }
      }
    }
  }

  return { reason: null, normPos };
}

export function validateBottlePlacementCounted(
  bottleCount: number,
  req: PlaceBottleRequest,
  ctx: ArtifactValidationContext,
): ArtifactRejectReason | null {
  if (!req || typeof req !== 'object' || !isValidCairnPhrase(req.phrase)) return 'invalid-phrase';
  const common = validateCommonPlacement(req.pos, req.ignoreCooldown, ctx);
  if (common.reason || !common.normPos) return common.reason ?? 'invalid-pos';
  if (bottleCount >= MAX_BOTTLES_PER_RING) return 'capacity';

  if (!ctx.water) return 'not-in-water';
  let sample: ReturnType<Water['waterAt']> | null = null;
  try {
    sample = ctx.water.waterAt(common.normPos.ts0, common.normPos.s, common.normPos.u);
  } catch {
    return 'not-in-water';
  }
  if (!sample || (sample.kind !== 'river' && sample.kind !== 'stream')) {
    return 'not-in-water';
  }
  if (!Number.isFinite(sample.depthM) || sample.depthM < BOTTLE_MIN_LAUNCH_DEPTH_M) {
    return 'shallow-water';
  }
  return null;
}

export function validateChimePlacementCounted(
  chimeCount: number,
  req: PlaceChimeRequest,
  ctx: ArtifactValidationContext,
): ArtifactRejectReason | null {
  if (!req || typeof req !== 'object' || !isValidChimeScale(req.scale)) return 'invalid-scale';
  if (!isValidChimeMaterial(req.material)) return 'invalid-material';
  const common = validateCommonPlacement(req.pos, req.ignoreCooldown, ctx);
  if (common.reason || !common.normPos) return common.reason ?? 'invalid-pos';
  if (chimeCount >= MAX_CHIMES_PER_RING) return 'capacity';

  if (ctx.water) {
    let sample: ReturnType<Water['waterAt']> | null = null;
    try {
      sample = ctx.water.waterAt(common.normPos.ts0, common.normPos.s, common.normPos.u);
    } catch {
      return 'in-water';
    }
    if (
      sample &&
      isSurfaceWater(sample.kind) &&
      (!Number.isFinite(sample.depthM) || sample.depthM > CHIME_MAX_WATER_DEPTH_M)
    ) {
      return 'in-water';
    }
  }
  return null;
}
