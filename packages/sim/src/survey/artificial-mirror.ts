// Temporary Draft mirror matching PR #598 (`@arcward/light` inspect helpers) and PR #604
// (`@arcward/core` `SurveyArtificialSegment`). Deleted once #598 and #604 merge onto main.
import type { ArtificialLight, RingSpec, SurveyResult } from '@arcward/core';
import {
  ARTIFICIAL_SEGMENTS,
  type ArtificialFlicker,
  type ArtificialSegmentMasks,
  artificialFlickerInto,
  artificialSegmentMasksInto,
} from '@arcward/light';

const TRACK_SUN_RADIUS_OVER_R = 0.72;

const TWO_PI = Math.PI * 2;
const ALL_SEGMENTS_MASK = (1 << ARTIFICIAL_SEGMENTS) - 1;
const _inspectMasks: ArtificialSegmentMasks = { deadMask: 0, dimMask: 0 };
const _inspectFlicker: ArtificialFlicker = { globalFlicker: 1, dimGain: 1 };

export const DEFAULT_AXIS_HIT_TOLERANCE_OVER_R = 0.04;

export type ArtificialSegmentFault = 'nominal' | 'brownout' | 'flicker' | 'dead';

export interface SurveyArtificialSegment {
  readonly segmentIndex: number;
  readonly segmentNumber: number;
  readonly fault: ArtificialSegmentFault;
  readonly conditionPct: number;
  readonly health: number;
  readonly offAxisM: number;
  readonly repaired: boolean;
}

export interface ArtificialAxisHit extends SurveyArtificialSegment {
  readonly distanceM: number;
  readonly sNorm: number;
}

export type SurveyResultWithArtificial = SurveyResult & {
  artificial?: SurveyArtificialSegment;
};

function fract(x: number): number {
  return x - Math.floor(x);
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

export function applyRepairedSegmentsMask(
  masks: ArtificialSegmentMasks,
  repairedMask: number,
): ArtificialSegmentMasks {
  const clear = ~(repairedMask >>> 0) & ALL_SEGMENTS_MASK;
  masks.deadMask = (masks.deadMask & clear) >>> 0;
  masks.dimMask = (masks.dimMask & clear) >>> 0;
  return masks;
}

export function inspectArtificialAxisRay(
  spec: RingSpec,
  art: ArtificialLight,
  timeS: number,
  origin: { readonly sNorm: number; readonly uM: number; readonly hM: number },
  dir: readonly [number, number, number],
  maxDistM = spec.radiusM * 2,
  hitToleranceOverR = DEFAULT_AXIS_HIT_TOLERANCE_OVER_R,
  repairedMask = 0,
): ArtificialAxisHit | null {
  const R = spec.radiusM;
  if (!(R > 0)) return null;
  const rc = (R - origin.hM) / R;
  const uOverR = origin.uM / R;
  const dx = dir[0];
  const dy = dir[1];
  const dz = dir[2];
  const a = dx * dx + dz * dz;
  const b = rc * dz;
  if (b <= 0 || a <= 1e-12) return null;

  const qSpine = TRACK_SUN_RADIUS_OVER_R;
  const cSpine = rc * rc - qSpine * qSpine;
  const dSpine = b * b - a * cSpine;
  if (dSpine <= 0) return null;

  const tNear = (b - Math.sqrt(dSpine)) / a;
  if (!(tNear > 0)) return null;
  const distanceM = tNear * R;
  if (distanceM > maxDistM) return null;

  const distTube = Math.abs(uOverR + tNear * dy);
  if (distTube > hitToleranceOverR) return null;

  const rpx = tNear * dx;
  const rpz = tNear * dz - rc;
  const theta = Math.atan2(rpx, -rpz);
  const sNorm = fract(origin.sNorm + theta / TWO_PI);

  const cond = clamp(art.condition, 0, 1);
  const segIndex = Math.floor(fract(sNorm) * ARTIFICIAL_SEGMENTS) % ARTIFICIAL_SEGMENTS;
  const segBit = 1 << segIndex;
  const repaired = ((repairedMask >>> 0) & segBit) !== 0;

  artificialSegmentMasksInto(spec.seed, cond, _inspectMasks);
  artificialFlickerInto(spec.seed, timeS, cond, _inspectFlicker);
  if (repairedMask !== 0) {
    applyRepairedSegmentsMask(_inspectMasks, repairedMask);
  }

  let fault: ArtificialSegmentFault;
  let health: number;
  if ((cond <= 0 && !repaired) || (_inspectMasks.deadMask & segBit) !== 0) {
    fault = 'dead';
    health = 0;
  } else if ((_inspectMasks.dimMask & segBit) !== 0) {
    fault = 'flicker';
    health = _inspectFlicker.dimGain;
  } else if (cond < 0.95 && !repaired) {
    fault = 'brownout';
    health = _inspectFlicker.globalFlicker;
  } else {
    fault = 'nominal';
    health = cond <= 0 && repaired ? 1 : _inspectFlicker.globalFlicker;
  }

  return {
    segmentIndex: segIndex,
    segmentNumber: segIndex + 1,
    fault,
    conditionPct: Math.round(cond * 100),
    health,
    offAxisM: distTube * R,
    repaired,
    distanceM,
    sNorm,
  };
}
