// Cached WASM spatial buffer synchronization and visibility/chime-audio queries for RingArtifactLog.
import type { RingPos, RingSpec } from '@arcward/core';
import {
  cloneChime,
  cloneRecord,
  computeChimeSeed,
  isFinitePos,
  normArtifactPos,
} from './log-shared.ts';
import { isArtifactPosOnOptionBWindow, isArtifactRingVacuum } from './option-b.ts';
import {
  ARTIFACT_WEATHERING_WINDOW_S,
  type ArtifactRecord,
  type AudibleChime,
  BOTTLE_VISIBLE_RANGE_M,
  type BottleRecord,
  CHIME_AUDIBLE_RANGE_M,
  CHIME_VISIBLE_RANGE_M,
  type ChimeRecord,
  MAX_BOTTLES_PER_RING,
  MAX_CHIMES_PER_RING,
  type VisibleArtifact,
} from './types.ts';
import {
  type ArtifactSpatialBuffer,
  createArtifactSpatialBuffer,
  scanCachedAudibleChimes,
  scanCachedVisibleArtifacts,
} from './wasm/runtime.ts';

export interface VisibleSpatialCache {
  buf: ArtifactSpatialBuffer | null;
  readonly records: ArtifactRecord[];
  dirty: boolean;
}

export interface ChimeSpatialCache {
  buf: ArtifactSpatialBuffer | null;
  readonly records: ChimeRecord[];
  dirty: boolean;
}

function syncVisibleSpatialBuffer(
  cache: VisibleSpatialCache,
  bottles: Iterable<BottleRecord>,
  chimes: Iterable<ChimeRecord>,
  bottleCount: number,
  chimeCount: number,
): ArtifactSpatialBuffer {
  const needed = Math.max(bottleCount + chimeCount, MAX_BOTTLES_PER_RING + MAX_CHIMES_PER_RING);
  let buf = cache.buf;
  if (!buf || buf.ts0.length < needed) {
    buf = createArtifactSpatialBuffer(needed);
    cache.buf = buf;
    cache.dirty = true;
  }
  if (cache.dirty) {
    let i = 0;
    for (const b of bottles) {
      if (i >= buf.ts0.length) break;
      cache.records[i] = b;
      buf.ts0[i] = b.pos.ts0;
      buf.s[i] = b.pos.s;
      buf.u[i] = b.pos.u;
      buf.h[i] = b.pos.h;
      buf.createdSimS[i] = b.createdSimS;
      buf.kind[i] = 0;
      i++;
    }
    for (const c of chimes) {
      if (i >= buf.ts0.length) break;
      cache.records[i] = c;
      buf.ts0[i] = c.pos.ts0;
      buf.s[i] = c.pos.s;
      buf.u[i] = c.pos.u;
      buf.h[i] = c.pos.h;
      buf.createdSimS[i] = c.createdSimS;
      buf.kind[i] = 1;
      i++;
    }
    cache.records.length = i;
    buf.count = i;
    buf.version++;
    cache.dirty = false;
  }
  return buf;
}

function syncChimeSpatialBuffer(
  cache: ChimeSpatialCache,
  chimes: Iterable<ChimeRecord>,
  chimeCount: number,
): ArtifactSpatialBuffer {
  const needed = Math.max(chimeCount, MAX_CHIMES_PER_RING);
  let buf = cache.buf;
  if (!buf || buf.ts0.length < needed) {
    buf = createArtifactSpatialBuffer(needed);
    cache.buf = buf;
    cache.dirty = true;
  }
  if (cache.dirty) {
    let i = 0;
    for (const c of chimes) {
      if (i >= buf.ts0.length) break;
      cache.records[i] = c;
      buf.ts0[i] = c.pos.ts0;
      buf.s[i] = c.pos.s;
      buf.u[i] = c.pos.u;
      buf.h[i] = c.pos.h;
      buf.createdSimS[i] = c.createdSimS;
      buf.kind[i] = 1;
      i++;
    }
    cache.records.length = i;
    buf.count = i;
    buf.version++;
    cache.dirty = false;
  }
  return buf;
}

export function queryVisibleArtifactsCached(
  cache: VisibleSpatialCache,
  bottles: ReadonlyMap<string, BottleRecord>,
  chimes: ReadonlyMap<string, ChimeRecord>,
  spec: Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>,
  origin: RingPos,
  simTimeS: number,
  maxCount: number,
): VisibleArtifact[] {
  const total = bottles.size + chimes.size;
  if (!spec || total === 0) return [];
  const C = spec.circumferenceM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !isFinitePos(origin) ||
    !Number.isFinite(maxCount) ||
    maxCount <= 0
  ) {
    return [];
  }
  const normOrigin = normArtifactPos(origin, C);
  const limit = Math.floor(maxCount);
  const buf = syncVisibleSpatialBuffer(
    cache,
    bottles.values(),
    chimes.values(),
    bottles.size,
    chimes.size,
  );
  const scan = scanCachedVisibleArtifacts(
    buf,
    normOrigin.ts0,
    normOrigin.s,
    normOrigin.u,
    normOrigin.h,
    C,
    simTimeS,
    BOTTLE_VISIBLE_RANGE_M,
    CHIME_VISIBLE_RANGE_M,
    ARTIFACT_WEATHERING_WINDOW_S,
  );
  const out: VisibleArtifact[] = [];
  for (let k = 0; k < scan.count; k++) {
    const rec = cache.records[scan.indices[k] as number];
    if (!rec) continue;
    if (isArtifactPosOnOptionBWindow(spec, rec.pos)) continue;
    out.push({
      artifact: cloneRecord(rec),
      distanceM: scan.distancesM[k] as number,
      patina: scan.patinas[k] as number,
    });
  }

  out.sort((a, b) => {
    if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
    return a.artifact.id < b.artifact.id ? -1 : a.artifact.id > b.artifact.id ? 1 : 0;
  });
  if (out.length > limit) out.length = limit;
  return out;
}

export function queryAudibleChimesCached(
  cache: ChimeSpatialCache,
  chimes: ReadonlyMap<string, ChimeRecord>,
  spec: Pick<RingSpec, 'circumferenceM'> &
    Partial<Pick<RingSpec, 'atmosphere' | 'ends' | 'bands' | 'generator'>>,
  listenerPos: RingPos,
  listenerYaw: number,
): AudibleChime[] {
  if (!spec || chimes.size === 0) return [];
  if (isArtifactRingVacuum(spec)) return [];
  const C = spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !isFinitePos(listenerPos)) return [];

  const normListener = normArtifactPos(listenerPos, C);
  const safeYaw = Number.isFinite(listenerYaw) ? listenerYaw : 0;
  const rx = -Math.sin(safeYaw);
  const ry = Math.cos(safeYaw);
  const buf = syncChimeSpatialBuffer(cache, chimes.values(), chimes.size);
  const scan = scanCachedAudibleChimes(
    buf,
    normListener.ts0,
    normListener.s,
    normListener.u,
    normListener.h,
    C,
    rx,
    ry,
    CHIME_AUDIBLE_RANGE_M,
  );
  const out: AudibleChime[] = [];
  for (let k = 0; k < scan.count; k++) {
    const c = cache.records[scan.indices[k] as number];
    if (!c) continue;
    if (isArtifactPosOnOptionBWindow(spec, c.pos)) continue;
    out.push({
      chime: cloneChime(c),
      distanceM: scan.distancesM[k] as number,
      gain: scan.gains[k] as number,
      pan: scan.pans[k] as number,
      seed: computeChimeSeed(c),
    });
  }

  out.sort((a, b) => {
    if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
    return a.chime.id < b.chime.id ? -1 : a.chime.id > b.chime.id ? 1 : 0;
  });
  return out;
}
