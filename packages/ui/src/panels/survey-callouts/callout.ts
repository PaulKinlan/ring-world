// Pure callout model, float64 hit-position resolver, zero-allocation vertical overlap solver,
// and quantized transform change check for `survey-callouts` (#166 Part 2).
import { type AtlasEntry, featureRefKey, type RingPos, type SurveyResult } from '@arcward/core';
import { formatSurveyReadout } from '../survey-readout/format.ts';
import { formatScaleHint } from '../survey-readout/theodolite.ts';
import { estimateSurveyHitPos, ringCircumferenceM, type ViewPose } from '../waypoints/project.ts';
import type { SurveyCalloutPin } from './types.ts';

/** Visual target-kind glyph category (always paired with explicit text, never color alone). */
export type CalloutIconKind = 'ground' | 'arch' | 'water' | 'landmark';

/** Pre-allocated screen-space box mutated in place by `resolveCalloutOverlaps`. */
export interface CalloutRect {
  /** Center X in viewport CSS px. */
  x: number;
  /** Center Y in viewport CSS px (mutated in place). */
  y: number;
  /** Half width in CSS px. */
  halfW: number;
  /** Half height in CSS px. */
  halfH: number;
  /** Inactive slots are skipped without allocation. */
  active?: boolean;
}

const OVERLAP_GAP_PX = 6;
const OVERLAP_MAX_PASSES = 8;
const POS_EPS_PX = 0.25;
const ANGLE_EPS_DEG = 0.5;

function isFiniteRingPos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos !== null &&
    pos !== undefined &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function clonePos(pos: RingPos): RingPos {
  return { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
}

function safeFeatureRefKey(ref: { i: number; j: number; id: number } | undefined): string | null {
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
 * Resolves a float64 `RingPos` anchor for a non-sky survey hit:
 *   1. Exact `AtlasEntry.pos` matched via `featureRefKey(survey.feature.ref)`
 *   2. Optional host `getSurveyHitPos(survey)`
 *   3. Float64 cylindrical `estimateSurveyHitPos(viewPose, survey.distanceM, radiusM, circumferenceM)`
 *
 * Returns `null` for `'sky'` hits or any invalid / non-finite geometry input.
 */
export function resolveSurveyCalloutPos(
  survey: SurveyResult | null | undefined,
  atlasEntries: readonly AtlasEntry[] | null | undefined,
  viewPose: Pick<ViewPose, 'pos' | 'yaw' | 'pitch'> | null | undefined,
  radiusM: number,
  circumferenceM?: number,
  getSurveyHitPos?: (survey: SurveyResult) => RingPos | null,
): RingPos | null {
  if (!survey || survey.kind === 'sky') return null;
  if (!Number.isFinite(radiusM) || radiusM <= 0) return null;
  if (circumferenceM !== undefined && (!Number.isFinite(circumferenceM) || circumferenceM <= 0)) {
    return null;
  }
  const C = ringCircumferenceM(radiusM, circumferenceM);
  if (!(C > 0)) return null;

  const targetKey = safeFeatureRefKey(survey.feature?.ref);
  if (targetKey !== null && atlasEntries && atlasEntries.length > 0) {
    for (let i = 0; i < atlasEntries.length; i++) {
      const entry = atlasEntries[i];
      if (!entry) continue;
      if (safeFeatureRefKey(entry.ref) === targetKey && isFiniteRingPos(entry.pos)) {
        return clonePos(entry.pos);
      }
    }
  }

  if (getSurveyHitPos) {
    const exact = getSurveyHitPos(survey);
    if (isFiniteRingPos(exact)) return clonePos(exact);
  }

  if (!viewPose || survey.distanceM === undefined) return null;
  const estimated = estimateSurveyHitPos(viewPose, survey.distanceM, radiusM, C);
  return isFiniteRingPos(estimated) ? estimated : null;
}

/**
 * Builds a `SurveyCalloutPin` using existing `formatSurveyReadout` and `formatScaleHint`
 * helpers (zero duplicated survey formatting logic).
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
    scaleHint: formatScaleHint(survey.distanceM),
    pos: clonePos(pos),
    isPrimary: Boolean(isPrimary),
    isNew: formatted.feature ? formatted.feature.isNew : false,
    isArch: survey.kind === 'arch',
  };
}

/** Classifies a pin into one of 4 distinct geometric SVG glyph categories. */
export function calloutIconKind(
  pin: Pick<SurveyCalloutPin, 'isArch' | 'kindLabel'>,
): CalloutIconKind {
  if (pin.kindLabel.startsWith('Water')) return 'water';
  if (pin.isArch) return 'arch';
  if (pin.kindLabel !== 'Ground' && pin.kindLabel !== 'Arch') return 'landmark';
  return 'ground';
}

function clampRectY(rect: CalloutRect, viewportHeight: number, margin: number): void {
  const halfH = Number.isFinite(rect.halfH) && rect.halfH > 0 ? rect.halfH : 0;
  const mid = viewportHeight * 0.5;
  const minY = Math.min(mid, margin + halfH);
  const maxY = Math.max(mid, viewportHeight - margin - halfH);
  const safeY = Number.isFinite(rect.y) ? rect.y : mid;
  rect.y = Math.max(minY, Math.min(maxY, safeY));
}

/**
 * Zero-allocation O(N²) (`N <= 3`) vertical separation pass that nudges overlapping on-screen
 * callout boxes apart cleanly within `[marginPx, viewportHeight - marginPx]`.
 */
export function resolveCalloutOverlaps(
  rects: readonly CalloutRect[],
  viewportHeight: number,
  marginPx: number,
  count: number,
): void {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return;
  const n = Math.min(rects.length, Math.max(0, Math.floor(count)));
  if (n === 0) return;
  const safeMargin = Number.isFinite(marginPx) && marginPx >= 0 ? marginPx : 0;
  const mid = viewportHeight * 0.5;

  for (let i = 0; i < n; i++) {
    const r = rects[i];
    if (r && r.active !== false) clampRectY(r, viewportHeight, safeMargin);
  }
  if (n <= 1) return;

  for (let pass = 0; pass < OVERLAP_MAX_PASSES; pass++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      const a = rects[i];
      if (!a || a.active === false) continue;
      const aHalfW = Number.isFinite(a.halfW) && a.halfW > 0 ? a.halfW : 0;
      const aHalfH = Number.isFinite(a.halfH) && a.halfH > 0 ? a.halfH : 0;
      for (let j = i + 1; j < n; j++) {
        const b = rects[j];
        if (!b || b.active === false) continue;
        const bHalfW = Number.isFinite(b.halfW) && b.halfW > 0 ? b.halfW : 0;
        const bHalfH = Number.isFinite(b.halfH) && b.halfH > 0 ? b.halfH : 0;

        const minDistX = aHalfW + bHalfW + OVERLAP_GAP_PX;
        if (Math.abs(a.x - b.x) >= minDistX) continue;

        const minDistY = aHalfH + bHalfH + OVERLAP_GAP_PX;
        const dy = b.y - a.y;
        const absDy = Math.abs(dy);
        if (absDy >= minDistY - 1e-3) continue;

        const overlap = minDistY - absDy;
        const top = dy >= 0 ? a : b;
        const bot = dy >= 0 ? b : a;
        const topHalfH = dy >= 0 ? aHalfH : bHalfH;
        const botHalfH = dy >= 0 ? bHalfH : aHalfH;

        const topMin = Math.min(mid, safeMargin + topHalfH);
        const topMax = Math.max(mid, viewportHeight - safeMargin - topHalfH);
        const botMin = Math.min(mid, safeMargin + botHalfH);
        const botMax = Math.max(mid, viewportHeight - safeMargin - botHalfH);

        const half = overlap * 0.5;
        const nextTop = Math.max(topMin, Math.min(topMax, top.y - half));
        const topMoved = top.y - nextTop;
        const remForBot = overlap - topMoved;
        const nextBot = Math.max(botMin, Math.min(botMax, bot.y + remForBot));
        const botMoved = nextBot - bot.y;
        const remForTop = overlap - topMoved - botMoved;
        const finalTop =
          remForTop > 0 ? Math.max(topMin, Math.min(topMax, nextTop - remForTop)) : nextTop;

        if (Math.abs(finalTop - top.y) > 1e-4 || Math.abs(nextBot - bot.y) > 1e-4) {
          top.y = finalTop;
          bot.y = nextBot;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
}

/**
 * Quantized transform change check (`>= 0.25 px` or `>= 0.5°`) eliminating redundant
 * `style.transform` writes when the camera is still.
 */
export function shouldUpdateTransform(
  prevX: number,
  prevY: number,
  prevDeg: number,
  nextX: number,
  nextY: number,
  nextDeg: number,
): boolean {
  if (!Number.isFinite(nextX) || !Number.isFinite(nextY) || !Number.isFinite(nextDeg)) {
    return false;
  }
  if (!Number.isFinite(prevX) || !Number.isFinite(prevY) || !Number.isFinite(prevDeg)) {
    return true;
  }
  return (
    Math.abs(nextX - prevX) >= POS_EPS_PX ||
    Math.abs(nextY - prevY) >= POS_EPS_PX ||
    Math.abs(nextDeg - prevDeg) >= ANGLE_EPS_DEG
  );
}
