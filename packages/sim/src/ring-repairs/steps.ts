// Effort tuning resolution and wrap-safe repair-site proximity checks (#4936).
import { deltaPosS, type RingFault, type RingPos } from '@arcward/core';
import { classifyFaultScale } from '@arcward/worldgen';
import {
  DEFAULT_REPAIR_SEQUENCES,
  DEFAULT_REPAIR_SITE_RADIUS_M,
  DEFAULT_REPAIR_VERTICAL_TOLERANCE_M,
  type FaultWorkTuning,
  type ResolvedFaultTuning,
} from './types.ts';

/** Resolves concrete per-fault effort parameters from fault scale + optional tuning overrides. */
export function resolveFaultTuning(
  fault: RingFault,
  override?: FaultWorkTuning,
): ResolvedFaultTuning {
  const scale = classifyFaultScale(fault.workNeeded);
  const defaultWorkPerStep = scale === 'solo' ? 4 : scale === 'party' ? 8 : 12;
  const defaultDurationS = scale === 'solo' ? 4 : scale === 'party' ? 6 : 8;
  const defaultRadiusM =
    typeof fault.site.radiusM === 'number' &&
    Number.isFinite(fault.site.radiusM) &&
    fault.site.radiusM > 0
      ? fault.site.radiusM
      : DEFAULT_REPAIR_SITE_RADIUS_M;
  const defaultSeq = DEFAULT_REPAIR_SEQUENCES[fault.kind];

  const workPerStep =
    override?.workPerStep !== undefined &&
    Number.isFinite(override.workPerStep) &&
    override.workPerStep > 0
      ? override.workPerStep
      : defaultWorkPerStep;

  const stepDurationS =
    override?.stepDurationS !== undefined &&
    Number.isFinite(override.stepDurationS) &&
    override.stepDurationS >= 0
      ? override.stepDurationS
      : defaultDurationS;

  const siteRadiusM =
    override?.siteRadiusM !== undefined &&
    Number.isFinite(override.siteRadiusM) &&
    override.siteRadiusM > 0
      ? override.siteRadiusM
      : defaultRadiusM;

  const customSeq =
    Array.isArray(override?.sequence) &&
    override.sequence.length > 0 &&
    override.sequence.every((s) => typeof s === 'string' && s.length > 0)
      ? override.sequence
      : defaultSeq;

  return {
    workPerStep,
    stepDurationS,
    siteRadiusM,
    sequence: customSeq,
  };
}

/** True when `pos` carries four finite numeric `RingPos` coordinates. */
export function isValidRingPos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as RingPos;
  return (
    typeof p.ts0 === 'number' &&
    Number.isFinite(p.ts0) &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h)
  );
}

/**
 * Wrap-safe horizontal distance and vertical check between `playerPos` and a repair site.
 * Uses `deltaPosS` so sites straddling the `s = 0` ring seam measure accurately.
 */
export function checkSiteProximity(
  playerPos: RingPos,
  sitePos: RingPos,
  circumferenceM: number,
  siteRadiusM: number,
): { readonly inside: boolean; readonly distanceM: number } {
  const ds = deltaPosS(playerPos, sitePos, circumferenceM);
  const du = playerPos.u - sitePos.u;
  const dh = Math.abs(playerPos.h - sitePos.h);
  const horizM = Math.sqrt(ds * ds + du * du);
  const dist3dM = Math.sqrt(horizM * horizM + dh * dh);
  const inside = horizM <= siteRadiusM && dh <= siteRadiusM + DEFAULT_REPAIR_VERTICAL_TOLERANCE_M;
  return { inside, distanceM: dist3dM };
}
