// Deterministic diagnostic inspection helpers for Scheme C artificial-light segments (#264).
// Matches `packages/render/src/sky/artificial/artificial.wgsl.ts` cylinder intersection and
// `packages/light/src/artificial/artificial.ts` 24-segment masks using `@arcward/detmath` only.
import type { ArtificialLight, RingSpec } from '@arcward/core';
import { clamp, datan2, dhypot, dsqrt, fract } from '@arcward/detmath';
import { TWO_PI } from '../constants.ts';
import { isPlainRecord } from '../sanitize.ts';
import {
  ARTIFICIAL_SEGMENTS,
  type ArtificialFlicker,
  type ArtificialSegmentMasks,
  artificialFlickerInto,
  artificialSegmentMasksInto,
  TRACK_SUN_RADIUS_OVER_R,
} from './artificial.ts';

/** Normalized axial distance tolerance (~half-tube width + aim margin) for `axis-line` spine inspection. */
export const DEFAULT_AXIS_HIT_TOLERANCE_OVER_R = 0.04;

export type ArtificialSegmentFault = 'nominal' | 'brownout' | 'flicker' | 'dead';

export const ARTIFICIAL_FAULT_LABELS: Readonly<Record<ArtificialSegmentFault, string>> = {
  nominal: 'Nominal',
  brownout: 'Brownout',
  flicker: 'Flicker',
  dead: 'Dead Segment',
};

export interface ArtificialSegmentDiagnostic {
  /** Zero-based segment index (`0..23`). */
  readonly segmentIndex: number;
  /** One-based display segment number (`1..24`). */
  readonly segmentNumber: number;
  readonly fault: ArtificialSegmentFault;
  readonly label: string;
  readonly conditionPct: number;
  /** Effective segment health in `[0, 1]`. */
  readonly health: number;
  readonly repaired: boolean;
}

export interface ArtificialAxisHit extends ArtificialSegmentDiagnostic {
  /** Distance from camera to the overhead axis-spine intercept in metres. */
  readonly distanceM: number;
  /** Cross-ring offset from the spine centerline in metres. */
  readonly offAxisM: number;
  /** Normalized ring coordinate (`[0, 1)`) at the intercepted point. */
  readonly sNorm: number;
}

const ALL_SEGMENTS_MASK = (1 << ARTIFICIAL_SEGMENTS) - 1;
const _inspectMasks: ArtificialSegmentMasks = { deadMask: 0, dimMask: 0 };
const _inspectFlicker: ArtificialFlicker = { globalFlicker: 1, dimGain: 1 };

function unitFract(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const f = fract(x);
  return f >= 1 || f < 0 ? 0 : f;
}

/** Clears bits in `masks` for any segments marked repaired (`bit i = 1`). Mutates `masks` cleanly. */
export function applyRepairedSegmentsMask(
  masks: ArtificialSegmentMasks,
  repairedMask: number,
): ArtificialSegmentMasks {
  if (!isPlainRecord(masks)) {
    throw new RangeError('applyRepairedSegmentsMask: masks must be an object');
  }
  const clear = ~(repairedMask >>> 0) & ALL_SEGMENTS_MASK;
  masks.deadMask = (masks.deadMask & clear) >>> 0;
  masks.dimMask = (masks.dimMask & clear) >>> 0;
  return masks;
}

/** Classifies a single artificial-light segment (`0..23`) into fault state, label, and health. */
export function artificialSegmentDiagnostic(
  spec: RingSpec,
  art: ArtificialLight,
  timeS: number,
  sNorm: number,
  repairedMask = 0,
): ArtificialSegmentDiagnostic {
  const seed = isPlainRecord(spec) && typeof spec.seed === 'bigint' ? spec.seed : 0n;
  const cond =
    isPlainRecord(art) && Number.isFinite(art.condition) ? clamp(art.condition, 0, 1) : 0;
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  const segIndex = Math.floor(unitFract(sNorm) * ARTIFICIAL_SEGMENTS) % ARTIFICIAL_SEGMENTS;
  const segBit = 1 << segIndex;
  const repaired = ((repairedMask >>> 0) & segBit) !== 0;

  artificialSegmentMasksInto(seed, cond, _inspectMasks, repairedMask);
  artificialFlickerInto(seed, safeTimeS, cond, _inspectFlicker, repairedMask);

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
    label: ARTIFICIAL_FAULT_LABELS[fault],
    conditionPct: Math.round(cond * 100),
    health,
    repaired,
  };
}

/**
 * Tests whether a camera view ray `(origin, dir)` in ring-local `(x = +s, y = +u, z = +up)`
 * passes within `hitToleranceOverR * spec.radiusM` of the `axis-line` / `track-sun` spine
 * (`r = TRACK_SUN_RADIUS_OVER_R * spec.radiusM`) and returns its inspected segment state.
 */
export function inspectArtificialAxisRay(
  spec: RingSpec,
  art: ArtificialLight,
  timeS: number,
  origin: { readonly sNorm: number; readonly uM: number; readonly hM: number },
  dir: readonly [number, number, number],
  maxDistM = (spec?.radiusM ?? 0) * 2,
  hitToleranceOverR = DEFAULT_AXIS_HIT_TOLERANCE_OVER_R,
  repairedMask = 0,
): ArtificialAxisHit | null {
  if (
    !isPlainRecord(spec) ||
    !isPlainRecord(art) ||
    !isPlainRecord(origin) ||
    !Array.isArray(dir) ||
    dir.length < 3
  ) {
    return null;
  }
  const R = spec.radiusM;
  if (!Number.isFinite(R) || !(R > 0)) return null;
  if (
    !Number.isFinite(origin.sNorm) ||
    !Number.isFinite(origin.uM) ||
    !Number.isFinite(origin.hM) ||
    !Number.isFinite(dir[0]) ||
    !Number.isFinite(dir[1]) ||
    !Number.isFinite(dir[2]) ||
    !Number.isFinite(maxDistM) ||
    maxDistM < 0 ||
    !Number.isFinite(hitToleranceOverR) ||
    hitToleranceOverR < 0
  ) {
    return null;
  }
  const maxDir = Math.max(Math.abs(dir[0]), Math.abs(dir[1]), Math.abs(dir[2]));
  const dirLen =
    maxDir > 1e100
      ? dhypot(dir[0], dhypot(dir[1], dir[2]))
      : dsqrt(dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]);
  if (!Number.isFinite(dirLen) || !(dirLen > 1e-12)) return null;
  const invLen = 1 / dirLen;
  const dx = dir[0] * invLen;
  const dy = dir[1] * invLen;
  const dz = dir[2] * invLen;
  const rc = (R - origin.hM) / R;
  const uOverR = origin.uM / R;
  if (!Number.isFinite(rc) || !Number.isFinite(uOverR)) return null;
  const a = dx * dx + dz * dz;
  const b = rc * dz;
  if (!Number.isFinite(b) || b <= 0 || a <= 1e-12) return null;

  const qSpine = TRACK_SUN_RADIUS_OVER_R;
  const cSpine = rc * rc - qSpine * qSpine;
  const dSpine = b * b - a * cSpine;
  if (!Number.isFinite(dSpine) || dSpine <= 0) return null;

  const tNear = (b - dsqrt(dSpine)) / a;
  if (!Number.isFinite(tNear) || !(tNear > 0)) return null;
  const distanceM = tNear * R;
  if (!Number.isFinite(distanceM) || !(distanceM <= maxDistM)) return null;

  const distTube = Math.abs(uOverR + tNear * dy);
  const offAxisM = distTube * R;
  if (
    !Number.isFinite(distTube) ||
    !Number.isFinite(offAxisM) ||
    !(distTube <= hitToleranceOverR)
  ) {
    return null;
  }

  const rpx = tNear * dx;
  const rpz = tNear * dz - rc;
  const theta = datan2(rpx, -rpz);
  const sNorm = unitFract(origin.sNorm + theta / TWO_PI);
  const diag = artificialSegmentDiagnostic(spec, art, timeS, sNorm, repairedMask);

  return {
    ...diag,
    distanceM,
    offAxisM,
    sNorm,
  };
}
