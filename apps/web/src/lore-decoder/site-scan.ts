// Proximity site-inscription scanning helpers for `lore-decoder` (#1353, #6239):
// shared by synchronous `refreshNow` calls and time-sliced initial boot scans so initial
// `featuresNear` + `3x3 modelSitesFor` + landmark inscription work never triggers a boot LoAF.
import {
  floorMod,
  fromAbsS,
  type ModelSite,
  type RingPos,
  type RingSpec,
  tileEdgeM,
  tilesAround,
} from '@arcward/core';
import {
  featuresNear,
  generateSiteInscription,
  type HeroLandmarkSite,
  heightAt,
  heroLandmarksNear,
  MODEL_SITE_TILE_LEVEL,
  modelSitesFor,
  type RingContext,
  type RingHistory,
  type SiteInscription,
} from '@arcward/worldgen';
import type { LoreInscriptionRenderItem } from './render-bridge.ts';

const FEATURE_QUERY_RADIUS_M = 2000;
const LANDMARK_INSCRIPTION_RANGE_M = 175;
const MAX_HERO_LANDMARKS = 16;
const MAX_RENDER_INSCRIPTIONS = 64;
const MAX_MODEL_SITE_TILE_CACHE = 24;
const ANCHOR_OFFSETS_M: readonly (readonly [number, number])[] = [
  [72, 18],
  [48, 22],
  [-42, -18],
  [8, -64],
];

interface ScanEchoStoneCandidate {
  readonly id: string;
  readonly pos: RingPos;
}

interface ScanSiteInscriptionsInput {
  readonly ctx: RingContext;
  readonly history: RingHistory;
  readonly spec: RingSpec;
  readonly rawPos: RingPos;
  readonly modelSiteTileCache: Map<string, readonly ModelSite[]>;
  readonly echoStones?: readonly ScanEchoStoneCandidate[];
  readonly sanitizePos: (pos: RingPos | null | undefined) => RingPos;
  readonly safeDeltaS: (a: RingPos, b: RingPos, circumferenceM: number) => number;
  readonly absSFromPos: (pos: RingPos, circumferenceM: number) => number;
  readonly isInOptionBWindow: (spec: RingSpec, pos: Pick<RingPos, 'ts0' | 's'>) => boolean;
}

export interface ScanSiteInscriptionsResult {
  readonly inscriptions: SiteInscription[];
  readonly renderItems: LoreInscriptionRenderItem[];
  readonly heroLandmarks: readonly HeroLandmarkSite[];
  readonly scanPos: RingPos;
}

function toRenderItem(ins: SiteInscription, glyphSizeM: number): LoreInscriptionRenderItem {
  return {
    siteId: ins.siteId,
    pos: ins.pos,
    concepts: ins.concepts,
    normal: [0, 0, 1],
    glyphSizeM,
    depthHalfM: 1.5,
    weathering: 0.22,
  };
}

function queryLandmarks(ctx: RingContext, pos: RingPos): ReturnType<typeof featuresNear> {
  try {
    const queried = featuresNear(ctx, pos, FEATURE_QUERY_RADIUS_M);
    return Array.isArray(queried) ? queried : [];
  } catch {
    return [];
  }
}

function queryHeroLandmarks(ctx: RingContext, pos: RingPos): HeroLandmarkSite[] {
  try {
    const queried = heroLandmarksNear(ctx, pos, FEATURE_QUERY_RADIUS_M, MAX_HERO_LANDMARKS);
    return Array.isArray(queried) ? queried : [];
  } catch {
    return [];
  }
}

function collectModelTileRows(
  ctx: RingContext,
  pos: RingPos,
  baseAbsS: number,
  C: number,
  modelSiteTileCache: Map<string, readonly ModelSite[]>,
  sanitizePos: (pos: RingPos | null | undefined) => RingPos,
  safeDeltaS: (a: RingPos, b: RingPos, circumferenceM: number) => number,
): Array<{ site: ModelSite; distSq: number }> {
  const tileEdge = tileEdgeM(MODEL_SITE_TILE_LEVEL);
  const nAround = tilesAround(MODEL_SITE_TILE_LEVEL, C);
  if (!Number.isFinite(tileEdge) || tileEdge <= 0 || !Number.isFinite(nAround) || nAround <= 0) {
    return [];
  }
  const baseTs = Math.floor(baseAbsS / tileEdge);
  const baseTu = Math.floor(pos.u / tileEdge);
  const seenTiles = new Set<string>();
  const modelCandidates: Array<{ site: ModelSite; distSq: number }> = [];
  for (let dts = -1; dts <= 1; dts++) {
    const ts = floorMod(baseTs + dts, nAround);
    for (let dtu = -1; dtu <= 1; dtu++) {
      const tu = baseTu + dtu;
      const tileKeyStr = `${ts}:${tu}`;
      if (seenTiles.has(tileKeyStr)) continue;
      seenTiles.add(tileKeyStr);
      let sites = modelSiteTileCache.get(tileKeyStr);
      if (!sites) {
        try {
          const res = modelSitesFor(ctx, { level: MODEL_SITE_TILE_LEVEL, ts, tu });
          sites = Array.isArray(res?.sites) ? res.sites : [];
        } catch {
          sites = [];
        }
        if (modelSiteTileCache.size >= MAX_MODEL_SITE_TILE_CACHE) {
          const oldest = modelSiteTileCache.keys().next().value;
          if (oldest !== undefined) modelSiteTileCache.delete(oldest);
        }
        modelSiteTileCache.set(tileKeyStr, sites);
      }
      for (let si = 0; si < sites.length; si++) {
        const site = sites[si];
        if (!site?.pos || (site.modelKind !== 'ruin' && site.modelKind !== 'station')) continue;
        const sPos = sanitizePos(site.pos);
        const ds = safeDeltaS(pos, sPos, C);
        const du = sPos.u - pos.u;
        if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;
        modelCandidates.push({ site, distSq: ds * ds + du * du });
      }
    }
  }
  modelCandidates.sort((a, b) => a.distSq - b.distSq);
  return modelCandidates;
}

function finalizeInscriptions(
  input: ScanSiteInscriptionsInput,
  pos: RingPos,
  baseAbsS: number,
  landmarks: ReturnType<typeof featuresNear>,
  modelCandidates: ReadonlyArray<{ site: ModelSite; distSq: number }>,
  heroSites: readonly HeroLandmarkSite[],
): ScanSiteInscriptionsResult {
  const { ctx, history, spec, sanitizePos, safeDeltaS, absSFromPos, isInOptionBWindow } = input;
  const C = spec.circumferenceM;
  const halfW = spec.widthM * 0.5;
  const sectorScale = Math.max(1024, Math.min(4096, Math.round(C / 1000) || 1024));
  const cellS = Math.floor(baseAbsS / 512);
  const cellU = Math.floor(pos.u / 512);

  const next: SiteInscription[] = [];
  const renderNext: LoreInscriptionRenderItem[] = [];
  const seenSiteIds = new Set<string>();
  const ancientEchoCount = Array.isArray(input.echoStones)
    ? input.echoStones.filter((s) => typeof s?.id === 'string' && s.id.startsWith('ancient:'))
        .length
    : 0;
  const reservedTailSlots =
    Math.min(heroSites.length, MAX_HERO_LANDMARKS) +
    Math.min(ancientEchoCount, 4) +
    Math.min(ANCHOR_OFFSETS_M.length, 4);
  const modelLimit = Math.max(1, MAX_RENDER_INSCRIPTIONS - reservedTailSlots);

  for (let mi = 0; mi < modelCandidates.length && next.length < modelLimit; mi++) {
    const entry = modelCandidates[mi];
    if (!entry) continue;
    try {
      const { site } = entry;
      const sPos = sanitizePos(site.pos);
      const yaw = Number.isFinite(site.yawRad) ? site.yawRad : 0;
      const scale = Number.isFinite(site.scale) ? Math.max(0.5, Math.min(4, site.scale)) : 1;
      const offDist = 3 + scale;
      const sampleAbsS = absSFromPos(sPos, C) + Math.cos(yaw) * offDist;
      const sampleU = Math.max(-halfW, Math.min(halfW, sPos.u + Math.sin(yaw) * offDist));
      const wrapped = fromAbsS(sampleAbsS, C);
      if (isInOptionBWindow(spec, wrapped)) continue;
      const rawGroundH = heightAt(ctx, wrapped.ts0, wrapped.s, sampleU);
      const siteH = Number.isFinite(rawGroundH) ? rawGroundH : sPos.h;
      const msPos: RingPos = { ts0: wrapped.ts0, s: wrapped.s, u: sampleU, h: siteH };
      const siteId = `model:${site.modelKind}:${site.seed}:${Math.floor(absSFromPos(sPos, C))}`;
      if (seenSiteIds.has(siteId)) continue;
      seenSiteIds.add(siteId);
      const ins = generateSiteInscription(ctx, history, siteId, msPos, { landmarks });
      next.push(ins);
      if (renderNext.length < MAX_RENDER_INSCRIPTIONS) {
        renderNext.push(toRenderItem(ins, site.modelKind === 'station' ? 1.4 : 1.25));
      }
    } catch {
      // Skip malformed model site sample cleanly.
    }
  }

  for (let hi = 0; hi < heroSites.length && next.length < MAX_RENDER_INSCRIPTIONS; hi++) {
    const hero = heroSites[hi];
    if (!hero?.pos) continue;
    try {
      const hRawPos = sanitizePos(hero.pos);
      if (isInOptionBWindow(spec, hRawPos)) continue;
      const hGroundH = heightAt(ctx, hRawPos.ts0, hRawPos.s, hRawPos.u);
      const hPos: RingPos = {
        ts0: hRawPos.ts0,
        s: hRawPos.s,
        u: hRawPos.u,
        h: Number.isFinite(hGroundH) ? hGroundH : hRawPos.h,
      };
      const siteId = hero.id || `hero:${hero.kind}:${hero.cellS}:${hero.cellU}`;
      if (seenSiteIds.has(siteId)) continue;
      seenSiteIds.add(siteId);
      const ins = generateSiteInscription(ctx, history, siteId, hPos, { landmarks });
      next.push(ins);
      if (renderNext.length < MAX_RENDER_INSCRIPTIONS) {
        const glyphSizeM = hero.kind === 'portal' ? 1.45 : hero.kind === 'spire' ? 1.4 : 1.35;
        renderNext.push(toRenderItem(ins, glyphSizeM));
      }
    } catch {
      // Skip malformed hero landmark sample cleanly.
    }
  }

  mergeAncientEchoStoneInscriptions(
    {
      ...input,
      inscriptions: next,
      renderItems: renderNext,
      seenSiteIds,
      landmarks,
    },
    pos,
  );

  for (let i = 0; i < ANCHOR_OFFSETS_M.length && next.length < MAX_RENDER_INSCRIPTIONS; i++) {
    const off = ANCHOR_OFFSETS_M[i];
    if (!off) continue;
    try {
      const sampleAbsS = baseAbsS + off[0];
      const sampleU = Math.max(-halfW, Math.min(halfW, pos.u + off[1]));
      const wrapped = fromAbsS(sampleAbsS, C);
      if (isInOptionBWindow(spec, wrapped)) continue;
      const rawGroundH = heightAt(ctx, wrapped.ts0, wrapped.s, sampleU);
      const siteH = Number.isFinite(rawGroundH) ? rawGroundH : pos.h;
      const sitePos: RingPos = { ts0: wrapped.ts0, s: wrapped.s, u: sampleU, h: siteH };
      const sectorIdx = (((cellS + i) % sectorScale) + sectorScale) % sectorScale;
      const siteId = `site:${sectorIdx}:${cellU}:${i}`;
      if (seenSiteIds.has(siteId)) continue;
      seenSiteIds.add(siteId);
      const ins = generateSiteInscription(ctx, history, siteId, sitePos, { landmarks });
      next.push(ins);
      if (renderNext.length < MAX_RENDER_INSCRIPTIONS) {
        renderNext.push(toRenderItem(ins, i === 0 ? 1.2 : 1.05));
      }
    } catch {
      // Skip malformed anchor sample without dropping remaining local sites.
    }
  }

  const rangeSq = LANDMARK_INSCRIPTION_RANGE_M * LANDMARK_INSCRIPTION_RANGE_M;
  for (let i = 0; i < landmarks.length && renderNext.length < MAX_RENDER_INSCRIPTIONS; i++) {
    const lm = landmarks[i];
    if (!lm?.pos) continue;
    try {
      const lmRawPos = sanitizePos(lm.pos);
      if (isInOptionBWindow(spec, lmRawPos)) continue;
      const ds = safeDeltaS(pos, lmRawPos, C);
      const du = lmRawPos.u - pos.u;
      if (!Number.isFinite(ds) || !Number.isFinite(du) || ds * ds + du * du > rangeSq) continue;
      const lmGroundH = heightAt(ctx, lmRawPos.ts0, lmRawPos.s, lmRawPos.u);
      const lmPos: RingPos = {
        ts0: lmRawPos.ts0,
        s: lmRawPos.s,
        u: lmRawPos.u,
        h: Number.isFinite(lmGroundH) ? lmGroundH : lmRawPos.h,
      };
      const lmIns = generateSiteInscription(ctx, history, `landmark:${lm.id}`, lmPos, {
        landmarks,
      });
      renderNext.push(toRenderItem(lmIns, 1.35));
    } catch {
      // Skip malformed landmark without aborting scan.
    }
  }

  return {
    inscriptions: next,
    renderItems: renderNext,
    heroLandmarks: heroSites,
    scanPos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
  };
}

/** Synchronous scan used by explicit `refreshNow()` / tests. */
export function scanSiteInscriptionsSync(
  input: ScanSiteInscriptionsInput,
): ScanSiteInscriptionsResult {
  const pos = input.sanitizePos(input.rawPos);
  const C = input.spec.circumferenceM;
  const baseAbsS = input.absSFromPos(pos, C);
  const landmarks = queryLandmarks(input.ctx, pos);
  const heroSites = queryHeroLandmarks(input.ctx, pos);
  let modelCandidates: Array<{ site: ModelSite; distSq: number }> = [];
  try {
    modelCandidates = collectModelTileRows(
      input.ctx,
      pos,
      baseAbsS,
      C,
      input.modelSiteTileCache,
      input.sanitizePos,
      input.safeDeltaS,
    );
  } catch {
    modelCandidates = [];
  }
  return finalizeInscriptions(input, pos, baseAbsS, landmarks, modelCandidates, heroSites);
}

/**
 * Time-sliced scan yielding between `featuresNear`, model-site tile lookup, and anchor/landmark
 * inscription synthesis so boot-time scanning never triggers a > 50 ms LoAF (#6239).
 */
export async function scanSiteInscriptionsSliced(
  input: ScanSiteInscriptionsInput,
  opts: {
    readonly isCanceled: () => boolean;
    readonly yieldFn: () => Promise<void>;
  },
): Promise<ScanSiteInscriptionsResult | null> {
  await opts.yieldFn();
  if (opts.isCanceled()) return null;

  const pos = input.sanitizePos(input.rawPos);
  const C = input.spec.circumferenceM;
  const baseAbsS = input.absSFromPos(pos, C);
  const landmarks = queryLandmarks(input.ctx, pos);
  const heroSites = queryHeroLandmarks(input.ctx, pos);

  await opts.yieldFn();
  if (opts.isCanceled()) return null;

  let modelCandidates: Array<{ site: ModelSite; distSq: number }> = [];
  try {
    modelCandidates = collectModelTileRows(
      input.ctx,
      pos,
      baseAbsS,
      C,
      input.modelSiteTileCache,
      input.sanitizePos,
      input.safeDeltaS,
    );
  } catch {
    modelCandidates = [];
  }

  await opts.yieldFn();
  if (opts.isCanceled()) return null;

  return finalizeInscriptions(input, pos, baseAbsS, landmarks, modelCandidates, heroSites);
}

/**
 * Synthesizes carved Builder inscriptions onto nearby `ancient:` Echo-Stone monoliths (`#6415`, `#5375`),
 * usable both during initial site scan and incrementally when `ECHO_STONES_EVENT` arrives later.
 */
export function mergeAncientEchoStoneInscriptions(
  opts: Pick<
    ScanSiteInscriptionsInput,
    'ctx' | 'history' | 'spec' | 'echoStones' | 'sanitizePos' | 'safeDeltaS' | 'isInOptionBWindow'
  > & {
    readonly inscriptions: SiteInscription[];
    readonly renderItems: LoreInscriptionRenderItem[];
    readonly seenSiteIds?: Set<string>;
    readonly landmarks?: ReturnType<typeof featuresNear>;
  },
  rawPos: RingPos,
): number {
  const stones = opts.echoStones;
  if (!Array.isArray(stones) || stones.length === 0) return 0;
  const C = opts.spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return 0;
  const pos = opts.sanitizePos(rawPos);
  const seen = opts.seenSiteIds ?? new Set(opts.inscriptions.map((ins) => ins.siteId));
  const landmarks = opts.landmarks ?? queryLandmarks(opts.ctx, pos);
  const maxDistSq = FEATURE_QUERY_RADIUS_M * FEATURE_QUERY_RADIUS_M;
  let added = 0;

  for (let i = 0; i < stones.length && opts.inscriptions.length < MAX_RENDER_INSCRIPTIONS; i++) {
    const stone = stones[i];
    if (!stone || typeof stone.id !== 'string' || !stone.id.startsWith('ancient:')) continue;
    if (seen.has(stone.id) || !stone.pos) continue;
    try {
      const sRawPos = opts.sanitizePos(stone.pos);
      if (opts.isInOptionBWindow(opts.spec, sRawPos)) continue;
      const ds = opts.safeDeltaS(pos, sRawPos, C);
      const du = sRawPos.u - pos.u;
      if (!Number.isFinite(ds) || !Number.isFinite(du) || ds * ds + du * du > maxDistSq) continue;
      const groundH = heightAt(opts.ctx, sRawPos.ts0, sRawPos.s, sRawPos.u);
      const sPos: RingPos = {
        ts0: sRawPos.ts0,
        s: sRawPos.s,
        u: sRawPos.u,
        h: Number.isFinite(groundH) ? groundH : sRawPos.h,
      };
      seen.add(stone.id);
      const ins = generateSiteInscription(opts.ctx, opts.history, stone.id, sPos, { landmarks });
      opts.inscriptions.push(ins);
      if (opts.renderItems.length < MAX_RENDER_INSCRIPTIONS) {
        opts.renderItems.push(toRenderItem(ins, 1.3));
      }
      added++;
    } catch {
      // Skip malformed ancient echo-stone sample cleanly.
    }
  }
  return added;
}
