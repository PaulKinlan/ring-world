// Sliding-window spatial feature buffer and survey candidate helpers for `packages/sim/src/atlas/state.ts`.
import {
  deltaPosS,
  type Feature,
  type FeatureRef,
  featureRefKey,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { GROUND_SURVEY_MAX_M } from '../survey/survey.ts';
import { isFeatureKind, isValidPos } from './atlas.ts';
import { isAtlasPosOnOptionBWindow, normaliseAtlasPosSafe, wrapAtlasPosInto } from './option-b.ts';
import { surveySnapQueryRadiusM } from './snap.ts';
import { type AtlasFeatureBuffer, createAtlasFeatureBuffer, hypot2 } from './wasm/runtime.ts';

/** Query boundary matching `@arcward/worldgen`'s `featuresNear` (injectable for deterministic tests). */
export interface FeatureSource {
  featuresNear(spec: RingSpec, pos: RingPos, radiusM: number): readonly Feature[];
}

export const EMPTY_FEATURES: readonly Feature[] = [];

export const ATLAS_QUERY_RADIUS_M = 512;
export const ATLAS_WINDOW_QUERY_RADIUS_M = 860;
const ATLAS_WINDOW_REFRESH_DIST_M = ATLAS_WINDOW_QUERY_RADIUS_M - ATLAS_QUERY_RADIUS_M; // 348 m
const ATLAS_QUERY_RADIUS_SQ = ATLAS_QUERY_RADIUS_M * ATLAS_QUERY_RADIUS_M;
const ATLAS_WINDOW_REFRESH_DIST_SQ = ATLAS_WINDOW_REFRESH_DIST_M * ATLAS_WINDOW_REFRESH_DIST_M;

export interface CachedFeatureEntry {
  feature: Feature;
  ref: FeatureRef;
}

export interface AtlasWindowState {
  hasWindow: boolean;
  windowOrigin: RingPos;
  windowNeedsPerCellFilter: boolean;
  windowFeatures: CachedFeatureEntry[];
  cellFeatures: CachedFeatureEntry[];
  cellBuffer: AtlasFeatureBuffer | null;
}

export function syncCellFeatureBuffer(st: AtlasWindowState): void {
  const len = st.cellFeatures.length;
  if (len === 0) {
    if (st.cellBuffer && st.cellBuffer.count !== 0) {
      st.cellBuffer.count = 0;
      st.cellBuffer.version++;
    }
    return;
  }
  let buf = st.cellBuffer;
  if (!buf || buf.ts0.length < len) {
    buf = createAtlasFeatureBuffer(Math.max(len, 64));
    st.cellBuffer = buf;
  }
  for (let i = 0; i < len; i++) {
    const f = (st.cellFeatures[i] as CachedFeatureEntry).feature;
    buf.ts0[i] = f.pos.ts0;
    buf.s[i] = f.pos.s;
    buf.u[i] = f.pos.u;
    buf.h[i] = f.pos.h;
    buf.sizeM[i] = f.sizeM;
  }
  buf.count = len;
  buf.version++;
}

export function needsAtlasWindowRefresh(
  st: AtlasWindowState,
  pos: Readonly<RingPos>,
  circumferenceM: number,
): boolean {
  if (!st.hasWindow) return true;
  const dsW = deltaPosS(st.windowOrigin, pos, circumferenceM);
  const duW = pos.u - st.windowOrigin.u;
  return !(dsW * dsW + duW * duW <= ATLAS_WINDOW_REFRESH_DIST_SQ);
}

export function populateAtlasWindowFromNearby(
  st: AtlasWindowState,
  ring: RingSpec,
  pos: Readonly<RingPos>,
  winNearby: readonly Feature[],
  isUsable: (f: Feature | undefined) => f is Feature,
  isOptionB: (ring: RingSpec, pos: RingPos) => boolean,
  refFor: (ring: RingSpec, f: Feature) => FeatureRef,
): void {
  st.windowFeatures.length = 0;
  let hasOversized = false;
  for (let k = 0; k < winNearby.length; k++) {
    const feature = winNearby[k];
    if (!isUsable(feature) || isOptionB(ring, feature.pos)) continue;
    if (feature.sizeM > ATLAS_QUERY_RADIUS_M) hasOversized = true;
    st.windowFeatures.push({ feature, ref: refFor(ring, feature) });
  }
  st.windowNeedsPerCellFilter = hasOversized || st.windowFeatures.length > 512;
  st.windowOrigin.ts0 = pos.ts0;
  st.windowOrigin.s = pos.s;
  st.windowOrigin.u = pos.u;
  st.windowOrigin.h = pos.h;
  st.hasWindow = true;
  if (!st.windowNeedsPerCellFilter) {
    st.cellFeatures.length = 0;
    for (let k = 0; k < st.windowFeatures.length; k++) {
      st.cellFeatures.push(st.windowFeatures[k] as CachedFeatureEntry);
    }
    syncCellFeatureBuffer(st);
  }
}

export function filterAtlasWindowCellFeatures(
  st: AtlasWindowState,
  pos: Readonly<RingPos>,
  circumferenceM: number,
): void {
  st.cellFeatures.length = 0;
  const winList = st.windowFeatures;
  for (let k = 0; k < winList.length; k++) {
    const entry = winList[k] as CachedFeatureEntry;
    const du = entry.feature.pos.u - pos.u;
    if (du < -ATLAS_QUERY_RADIUS_M || du > ATLAS_QUERY_RADIUS_M) continue;
    const ds = deltaPosS(pos, entry.feature.pos, circumferenceM);
    if (ds * ds + du * du <= ATLAS_QUERY_RADIUS_SQ + 1e-6) {
      st.cellFeatures.push(entry);
    }
  }
  syncCellFeatureBuffer(st);
}

export function safeFeaturesNear(
  source: FeatureSource,
  ring: RingSpec,
  pos: RingPos,
  radiusM: number,
): readonly Feature[] {
  try {
    const res = source.featuresNear(ring, pos, radiusM);
    return Array.isArray(res) ? res : EMPTY_FEATURES;
  } catch {
    return EMPTY_FEATURES;
  }
}

export function isUsableFeature(feature: Feature | undefined): feature is Feature {
  return (
    !!feature &&
    Number.isSafeInteger(feature.id) &&
    isValidPos(feature.pos) &&
    isFeatureKind(feature.kind) &&
    Number.isFinite(feature.sizeM) &&
    feature.sizeM >= 0
  );
}

/**
 * Samples overlapping discs along the horizontal segment from `origin` to `hitPos` so foreground
 * features inside the 2-degree survey cone are gathered alongside features near `hitPos`.
 */
export function collectSurveyCandidates(
  source: FeatureSource,
  ring: RingSpec,
  origin: RingPos,
  hitPos: RingPos,
  hitDistM: number,
  refFor: (ring: RingSpec, feature: Feature) => FeatureRef,
): Feature[] {
  const C = ring.circumferenceM;
  if (!isValidPos(origin) || !isValidPos(hitPos) || !Number.isFinite(C) || !(C > 0)) return [];
  const normOrigin = normaliseAtlasPosSafe(origin, C);
  const normHit = normaliseAtlasPosSafe(hitPos, C);
  const dsTotal = deltaPosS(normOrigin, normHit, C);
  const duTotal = normHit.u - normOrigin.u;
  const dhTotal = normHit.h - normOrigin.h;
  const horizDist = hypot2(dsTotal, duTotal);
  const safeHitDist = Math.max(0, Number.isFinite(hitDistM) ? hitDistM : horizDist);
  if (!(horizDist > 0)) {
    return safeFeaturesNear(source, ring, normHit, surveySnapQueryRadiusM(safeHitDist)).filter(
      (f) => isUsableFeature(f) && !isAtlasPosOnOptionBWindow(ring, f.pos),
    );
  }

  const horizLimit = Math.min(horizDist, GROUND_SURVEY_MAX_M);
  const seen = new Set<string>();
  const out: Feature[] = [];
  const addDisc = (pos: RingPos, radiusM: number): void => {
    const batch = safeFeaturesNear(source, ring, pos, radiusM);
    for (let i = 0; i < batch.length; i++) {
      const f = batch[i];
      if (!isUsableFeature(f) || isAtlasPosOnOptionBWindow(ring, f.pos)) continue;
      const key = featureRefKey(refFor(ring, f));
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(f);
    }
  };

  let t = 0;
  let lastQueried = -1;
  const sampleScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const wrappedSample: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  while (t < horizLimit) {
    const frac = t / horizDist;
    const slantDist = frac * safeHitDist;
    const radiusM = surveySnapQueryRadiusM(slantDist);
    sampleScratch.ts0 = normOrigin.ts0;
    sampleScratch.s = normOrigin.s + dsTotal * frac;
    sampleScratch.u = normOrigin.u + duTotal * frac;
    sampleScratch.h = normOrigin.h + dhTotal * frac;
    addDisc(wrapAtlasPosInto(sampleScratch, C, wrappedSample), radiusM);
    lastQueried = t;
    t += radiusM * 1.2;
  }

  if (lastQueried < horizDist) {
    addDisc(normHit, surveySnapQueryRadiusM(safeHitDist));
  }
  return out;
}
