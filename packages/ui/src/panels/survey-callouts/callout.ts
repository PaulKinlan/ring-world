// Pure model, anchor resolver, overlap solver, and transform quantization for
// `?flags=ui-survey-callouts` (`docs/tasks/ui-survey-callouts.md`, #166 Part 2).
import { type AtlasEntry, featureRefKey, type RingPos, type SurveyResult } from '@arcward/core';
import { formatSurveyReadout } from '../survey-readout/format.ts';
import { formatScaleHint } from '../survey-readout/theodolite.ts';
import { estimateSurveyHitPos, type ViewPose } from '../waypoints/project.ts';
import type { SurveyCalloutPin } from './types.ts';

/** Mutable bounding box used by `resolveCalloutOverlaps` without allocating per frame. */
export interface CalloutRect {
  /** Center X in viewport CSS px. */
  x: number;
  /** Center Y in viewport CSS px (adjusted in place). */
  y: number;
  /** Pill width in CSS px. */
  width: number;
  /** Pill height in CSS px. */
  height: number;
}

const DEFAULT_OVERLAP_GAP_PX = 6;
const TRANSFORM_POS_EPS_PX = 0.25;
const TRANSFORM_ANGLE_EPS_DEG = 0.5;

function isFiniteRingPos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeFeatureRefKey(ref: AtlasEntry['ref'] | null | undefined): string | null {
  if (
    !ref ||
    !Number.isSafeInteger(ref.i) ||
    !Number.isSafeInteger(ref.j) ||
    !Number.isSafeInteger(ref.id)
  ) {
    return null;
  }
  return featureRefKey(ref);
}

/**
 * Resolves a surveyed target into float64 cylindrical `RingPos` coordinates.
 * Prefers exact `AtlasEntry.pos` (by `featureRefKey`), then an optional host `getSurveyHitPos`,
 * falling back to float64 `estimateSurveyHitPos`. Returns `null` for `'sky'` or non-finite inputs.
 */
export function resolveSurveyCalloutPos(
  survey: SurveyResult | null | undefined,
  atlasEntries: readonly AtlasEntry[] | null | undefined,
  viewPose: Pick<ViewPose, 'pos' | 'yaw' | 'pitch'> | null | undefined,
  radiusM: number,
  circumferenceM?: number,
  getSurveyHitPos?: (survey: SurveyResult) => RingPos | null | undefined,
): RingPos | null {
  if (!survey || survey.kind === 'sky') return null;

  if (survey.feature && atlasEntries && atlasEntries.length > 0) {
    const targetKey = safeFeatureRefKey(survey.feature.ref);
    if (targetKey !== null) {
      for (let i = 0; i < atlasEntries.length; i++) {
        const entry = atlasEntries[i];
        if (!entry) continue;
        if (safeFeatureRefKey(entry.ref) === targetKey && isFiniteRingPos(entry.pos)) {
          return entry.pos;
        }
      }
    }
  }

  if (getSurveyHitPos) {
    const direct = getSurveyHitPos(survey);
    if (isFiniteRingPos(direct)) return direct;
  }

  if (
    viewPose &&
    survey.distanceM !== undefined &&
    Number.isFinite(survey.distanceM) &&
    survey.distanceM >= 0
  ) {
    const estimated = estimateSurveyHitPos(viewPose, survey.distanceM, radiusM, circumferenceM);
    if (isFiniteRingPos(estimated)) return estimated;
  }

  return null;
}

/**
 * Builds a concise callout pin payload from a `SurveyResult` and resolved `RingPos` using
 * existing `formatSurveyReadout` and `formatScaleHint` helpers (zero duplicated formatting).
 */
export function buildSurveyCalloutPin(
  survey: SurveyResult,
  pos: RingPos,
  isPrimary: boolean,
  id: string,
): SurveyCalloutPin {
  const formatted = formatSurveyReadout(survey);
  const title = formatted.feature ? formatted.feature.name : formatted.title;
  const kindLabel = formatted.feature ? formatted.feature.kindLabel : formatted.kindLabel;
  return {
    id,
    title,
    kindLabel,
    material: formatted.material,
    scaleHint: isPrimary ? formatScaleHint(survey.distanceM) : null,
    pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
    isPrimary: Boolean(isPrimary),
    isNew: Boolean(formatted.feature?.isNew),
    isArch: survey.kind === 'arch',
  };
}

function clampY(y: number, halfH: number, viewportHeight: number, marginPx: number): number {
  const halfVp = viewportHeight * 0.5;
  const minY = Math.min(halfVp, marginPx + halfH);
  const maxY = Math.max(halfVp, viewportHeight - marginPx - halfH);
  return Math.max(minY, Math.min(maxY, y));
}

/**
 * Zero-allocation O(N^2) (`N <= 3`) vertical separation pass that nudges overlapping on-screen
 * callout pills apart within `[marginPx, viewportHeight - marginPx]`. Mutates `rects[i].y` in place.
 */
export function resolveCalloutOverlaps(
  rects: CalloutRect[],
  viewportHeight: number,
  marginPx: number,
  count = rects.length,
  gapPx = DEFAULT_OVERLAP_GAP_PX,
): void {
  const n = Math.max(0, Math.min(count, rects.length));
  if (n === 0 || !Number.isFinite(viewportHeight) || viewportHeight <= 0) return;
  const safeMargin = Number.isFinite(marginPx) && marginPx >= 0 ? marginPx : 0;
  const safeGap = Number.isFinite(gapPx) && gapPx >= 0 ? gapPx : DEFAULT_OVERLAP_GAP_PX;

  for (let i = 0; i < n; i++) {
    const r = rects[i];
    if (!r) continue;
    r.y = clampY(r.y, Math.max(0, r.height * 0.5), viewportHeight, safeMargin);
  }
  if (n <= 1) return;

  const passes = Math.min(8, n * 3);
  for (let pass = 0; pass < passes; pass++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      const a = rects[i];
      if (!a) continue;
      for (let j = i + 1; j < n; j++) {
        const b = rects[j];
        if (!b) continue;
        const minDx = (a.width + b.width) * 0.5 + safeGap;
        if (Math.abs(a.x - b.x) >= minDx) continue;
        const minDy = (a.height + b.height) * 0.5 + safeGap;
        const dy = b.y - a.y;
        const absDy = Math.abs(dy);
        if (absDy >= minDy - 1e-4) continue;

        const overlap = minDy - absDy;
        const dir = dy < 0 ? -1 : 1; // tie-break dy === 0: push a up, b down
        const halfPush = overlap * 0.5;
        const halfHa = Math.max(0, a.height * 0.5);
        const halfHb = Math.max(0, b.height * 0.5);

        const targetA = a.y - dir * halfPush;
        const clampedA = clampY(targetA, halfHa, viewportHeight, safeMargin);
        const spillA = targetA - clampedA;

        const targetB = b.y + dir * halfPush - spillA;
        const clampedB = clampY(targetB, halfHb, viewportHeight, safeMargin);
        const spillB = targetB - clampedB;

        const finalA =
          spillB !== 0 ? clampY(clampedA - spillB, halfHa, viewportHeight, safeMargin) : clampedA;

        if (Math.abs(finalA - a.y) > 1e-4 || Math.abs(clampedB - b.y) > 1e-4) {
          a.y = finalA;
          b.y = clampedB;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
}

/**
 * Quantized change detector (`>= 0.25 px` position or `>= 0.5 deg` arrow rotation) eliminating
 * redundant DOM `style.transform` writes when the camera is stationary.
 */
export function shouldUpdateTransform(
  prevX: number,
  prevY: number,
  prevDeg: number,
  nextX: number,
  nextY: number,
  nextDeg: number,
): boolean {
  if (!Number.isFinite(prevX) || !Number.isFinite(prevY) || !Number.isFinite(prevDeg)) {
    return true;
  }
  return (
    Math.abs(nextX - prevX) >= TRANSFORM_POS_EPS_PX ||
    Math.abs(nextY - prevY) >= TRANSFORM_POS_EPS_PX ||
    Math.abs(nextDeg - prevDeg) >= TRANSFORM_ANGLE_EPS_DEG
  );
}
