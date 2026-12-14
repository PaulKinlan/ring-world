// Pure deterministic reachable sister-site clue resolver (`#5979`) grounded strictly in
// real `@arcward/worldgen` placements (`heroLandmarksNear`, `modelSitesFor`, `featuresNear`,
// `generateSiteInscription`, `decodeInscription`) and Option-B skylight guards. Zero DOM imports.
import { formatAddress } from '@arcward/address';
import {
  deltaPosS,
  type Feature,
  type FeatureKind,
  floorMod,
  fromAbsS,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tileEdgeM,
  tilesAround,
  type WorldAddress,
} from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { UiJournalBuilderGlyph, UiJournalFieldTag } from '@arcward/ui';
import {
  decodeInscription,
  featuresNear,
  generateSiteInscription,
  heightAt,
  heroLandmarksNear,
  isLoreRingPosInOneillOptionBWindow,
  type LoreBearing,
  type LoreConceptId,
  type LoreLandmarkKind,
  MODEL_SITE_TILE_LEVEL,
  modelSitesFor,
  type RingContext,
  type RingHistory,
  type SiteInscription,
} from '@arcward/worldgen';
import { addressFromView } from '../world.ts';

/** Arrival radius (metres) that counts as reaching the clue's real destination site. */
export const LORE_CLUE_ARRIVAL_RANGE_M = 45;

/** Minimum separation (metres) so the sister destination is a real journey, not the starting spot. */
const MIN_CLUE_DIST_M = 280;

/** Maximum search radius (metres) keeping the clue reachable inside a quiet session. */
const MAX_CLUE_DIST_M = 4_500;

/** Minimum separation (metres) from an explicit First Light primary site when different from anchor. */
const MIN_PRIMARY_SEPARATION_M = 180;

export interface ReachableClueCandidate {
  readonly siteId: string;
  readonly kind: LoreLandmarkKind;
  readonly label: string;
  readonly pos: RingPos;
  readonly distanceM: number;
  readonly priorityTier: number;
}

export interface ResolvedJourneyClue {
  readonly clueId: string;
  readonly ringKey: string;
  readonly ringLabel: string;
  readonly anchorSiteId: string;
  readonly anchorPos: RingPos;
  readonly targetSiteId: string;
  readonly targetKind: string;
  readonly targetLabel: string;
  readonly targetPos: RingPos;
  readonly bearing: string;
  readonly distanceM: number;
  readonly clueText: string;
  readonly historyFact: string;
  readonly primaryConcept: LoreConceptId;
  readonly journalGlyph: UiJournalBuilderGlyph | null;
  readonly journalTags: readonly UiJournalFieldTag[];
  readonly inscriptionSummary: string;
  readonly inscriptionRaw: SiteInscription;
  readonly returnHref: string;
}

export interface ResolveJourneyClueInput {
  readonly spec: RingSpec;
  readonly ctx: RingContext | null | undefined;
  readonly history: RingHistory;
  readonly anchorSiteId: string;
  readonly anchorPos: RingPos;
  readonly primaryTargetPos?: RingPos | null;
  readonly decodedSet?: ReadonlySet<LoreConceptId> | null;
  readonly visitedPositions?: readonly RingPos[];
  readonly excludeSiteIds?: ReadonlySet<string>;
  readonly addressBase?: Partial<WorldAddress> | null;
  readonly ringLabel?: string;
}

const TARGET_LABELS: Readonly<Record<string, string>> = {
  monolith: 'sister monolith',
  portal: 'portal arch',
  spire: 'trailhead spire',
  ruin: 'ancient Builder ruin',
  station: 'sister waystation',
  vault: 'Builder vault',
  gate: 'transit gate',
  beacon: 'signal beacon',
  breach: 'hull breach escarpment',
  vista: 'highland vista',
  peak: 'highland peak',
  ridge: 'scenic ridge',
  waterfall: 'cascade waterfall',
  canyon: 'canyon rim',
  shore: 'bright shoreline',
  basin: 'valley basin',
};

const FEATURE_MAPPING: Readonly<Record<string, LoreLandmarkKind>> = {
  monolith: 'beacon',
  portal: 'gate',
  spire: 'beacon',
  ruin: 'vault',
  station: 'station',
  vista: 'vista',
  peak: 'peak',
  ridge: 'ridge',
  waterfall: 'waterfall',
  canyon: 'canyon',
  shore: 'shore',
  basin: 'basin',
};

const GLYPH_FOR_CONCEPT: Readonly<Partial<Record<LoreConceptId, UiJournalBuilderGlyph>>> = {
  water: 'water',
  sea: 'water',
  river: 'water',
  station: 'station',
  signal: 'station',
  gate: 'passage',
  vault: 'passage',
  breach: 'passage',
  plates: 'plates',
  foundation: 'foundation',
  origin: 'foundation',
  repair: 'foundation',
  garden: 'shelter',
  quiet: 'shelter',
  danger: 'danger',
  fall: 'danger',
  sun: 'star',
};

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function safeJourneyDeltaS(a: RingPos, b: RingPos, circ: number): number {
  try {
    const ds = deltaPosS(a, b, circ);
    if (Number.isFinite(ds)) return ds;
  } catch {
    // Fallback below.
  }
  if (!Number.isFinite(circ) || circ <= 0) return Number.NaN;
  const rawA = a.ts0 * TILE_BASE_M + a.s;
  const rawB = b.ts0 * TILE_BASE_M + b.s;
  if (!Number.isFinite(rawA) || !Number.isFinite(rawB)) return Number.NaN;
  let d = floorMod(rawB - rawA, circ);
  if (d > circ * 0.5) d -= circ;
  return d;
}

export function journeyDistanceM(a: RingPos, b: RingPos, circ: number): number {
  const ds = safeJourneyDeltaS(a, b, circ);
  const du = b.u - a.u;
  if (!Number.isFinite(ds) || !Number.isFinite(du)) return Number.POSITIVE_INFINITY;
  return Math.hypot(ds, du);
}

function groundPos(ctx: RingContext, pos: RingPos): RingPos {
  const h = heightAt(ctx, pos.ts0, pos.s, pos.u);
  return {
    ts0: pos.ts0,
    s: pos.s,
    u: pos.u,
    h: Number.isFinite(h) ? h : pos.h,
  };
}

function bearingPhrase(bearing: LoreBearing): string {
  switch (bearing) {
    case 'spinward':
      return 'spinward';
    case 'antispin':
      return 'antispinward';
    case 'north':
      return 'portward';
    case 'south':
      return 'starboard';
    case 'depth':
      return 'downslope';
    case 'local':
      return 'nearby';
  }
}

function formatMetersRounded(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM < 1) return 'nearby';
  if (distanceM >= 1_000) return `~${(distanceM / 1_000).toFixed(1)} km`;
  return `~${Math.max(50, Math.round(distanceM / 20) * 20)} m`;
}

function elevationContrast(anchorH: number, targetH: number): string {
  const dh = targetH - anchorH;
  if (!Number.isFinite(dh) || Math.abs(dh) < 18) return '';
  return dh > 0 ? ', higher up the ridge' : ', across the lower valley';
}

function toCoreFeatureKind(kind: string): FeatureKind {
  switch (kind) {
    case 'peak':
    case 'ridge':
    case 'canyon':
    case 'basin':
    case 'vista':
    case 'shore':
    case 'waterfall':
      return kind;
    case 'arch':
    case 'portal':
    case 'gate':
      return 'vista';
    default:
      return 'ridge';
  }
}

function buildReturnHref(
  spec: RingSpec,
  pos: RingPos,
  yawRad: number,
  addressBase?: Partial<WorldAddress> | null,
): string {
  try {
    const base: WorldAddress = {
      ring: typeof addressBase?.ring === 'string' ? addressBase.ring : spec.name,
      sector: typeof addressBase?.sector === 'string' ? addressBase.sector : '0+0',
      x: typeof addressBase?.x === 'number' ? addressBase.x : 0,
      y: typeof addressBase?.y === 'number' ? addressBase.y : 0,
      ...(typeof addressBase?.t === 'number' ? { t: addressBase.t } : { t: 0.38 }),
      ...(Array.isArray(addressBase?.look) && addressBase.look.length === 2
        ? { look: addressBase.look }
        : {}),
      overrides: addressBase?.overrides ?? {},
      flags: Array.isArray(addressBase?.flags) ? addressBase.flags : [],
      ...(addressBase?.shared === true ? { shared: true } : {}),
      ...(typeof addressBase?.gen === 'string' ? { gen: addressBase.gen } : {}),
    };
    const addr = addressFromView(spec, base, {
      pos,
      look: [yawRad, 0.08],
      timeS: 0,
    });
    const rel = formatAddress(addr);
    if (rel.startsWith('/') && !rel.startsWith('//') && !rel.startsWith('/\\')) {
      return rel;
    }
  } catch {
    // Fall back safely below.
  }
  return '/';
}

function pickJournalTags(kind: string): readonly UiJournalFieldTag[] {
  const tags: UiJournalFieldTag[] = ['builder-ruin', 'glyph-sighting'];
  if (kind === 'vista' || kind === 'peak' || kind === 'ridge') tags.push('high-ridge');
  else if (kind === 'shore' || kind === 'waterfall') tags.push('water-source');
  else if (kind === 'portal' || kind === 'gate') tags.push('arch-crossing');
  return tags;
}

/**
 * Lists viable, reachable real worldgen candidate sites on `spec`/`ctx` relative to `anchorPos`
 * (excluding Option-B glass strips, too-close primary points, and previously visited locations).
 */
export function listReachableSecondSites(
  spec: RingSpec,
  ctx: RingContext,
  anchorPos: RingPos,
  opts: {
    readonly primaryTargetPos?: RingPos | null;
    readonly visitedPositions?: readonly RingPos[];
    readonly excludeSiteIds?: ReadonlySet<string>;
  } = {},
): ReachableClueCandidate[] {
  const C = spec.circumferenceM;
  const W = spec.widthM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) return [];

  const minDist = Math.min(MIN_CLUE_DIST_M, Math.max(80, C * 0.12));
  const maxDist = Math.max(minDist + 200, Math.min(C * 0.4, MAX_CLUE_DIST_M));
  const visited = Array.isArray(opts.visitedPositions) ? opts.visitedPositions : [];
  const excluded = opts.excludeSiteIds;
  const candidates: ReachableClueCandidate[] = [];
  const seenKeys = new Set<string>();

  const consider = (
    siteId: string,
    rawKind: string,
    rawPos: RingPos,
    priorityTier: number,
  ): void => {
    if (!isFinitePos(rawPos)) return;
    if (excluded?.has(siteId)) return;
    const grounded = groundPos(ctx, rawPos);
    if (isLoreRingPosInOneillOptionBWindow(spec, grounded)) return;
    const distM = journeyDistanceM(anchorPos, grounded, C);
    if (!Number.isFinite(distM) || distM < minDist || distM > maxDist) return;
    if (opts.primaryTargetPos && isFinitePos(opts.primaryTargetPos)) {
      const primDist = journeyDistanceM(opts.primaryTargetPos, grounded, C);
      if (primDist < Math.min(MIN_PRIMARY_SEPARATION_M, minDist)) return;
    }
    for (let i = 0; i < visited.length; i++) {
      const vp = visited[i];
      if (vp && isFinitePos(vp) && journeyDistanceM(vp, grounded, C) <= LORE_CLUE_ARRIVAL_RANGE_M) {
        return;
      }
    }
    const dedupKey = `${Math.round((grounded.ts0 * TILE_BASE_M + grounded.s) / 25)}:${Math.round(grounded.u / 25)}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    const kind = FEATURE_MAPPING[rawKind] ?? 'vault';
    const label = TARGET_LABELS[rawKind] ?? TARGET_LABELS[kind] ?? 'sister monument';
    candidates.push({
      siteId,
      kind,
      label,
      pos: grounded,
      distanceM: distM,
      priorityTier,
    });
  };

  try {
    const heroSites = heroLandmarksNear(ctx, anchorPos, maxDist, 24);
    for (let i = 0; i < heroSites.length; i++) {
      const site = heroSites[i];
      if (!site) continue;
      consider(`hero:${site.id ?? site.kind}:${i}`, site.kind, site.pos, 0);
    }
  } catch {
    // Isolate partial mock contexts in tests.
  }

  try {
    const tileEdge = tileEdgeM(MODEL_SITE_TILE_LEVEL);
    const nAround = tilesAround(MODEL_SITE_TILE_LEVEL, C);
    if (Number.isFinite(tileEdge) && tileEdge > 0 && Number.isFinite(nAround) && nAround > 0) {
      const rawAnchorS = anchorPos.ts0 * TILE_BASE_M + anchorPos.s;
      const wrapAnchor = floorMod(rawAnchorS, C);
      const baseTs = Math.floor(wrapAnchor / tileEdge);
      const baseTu = Math.floor(anchorPos.u / tileEdge);
      const tileRadius = Math.min(4, Math.max(1, Math.ceil(maxDist / tileEdge)));
      const seenTiles = new Set<string>();
      for (let dts = -tileRadius; dts <= tileRadius; dts++) {
        const ts = floorMod(baseTs + dts, nAround);
        for (let dtu = -tileRadius; dtu <= tileRadius; dtu++) {
          const tu = baseTu + dtu;
          const tKey = `${ts}:${tu}`;
          if (seenTiles.has(tKey)) continue;
          seenTiles.add(tKey);
          const tileRes = modelSitesFor(ctx, { level: MODEL_SITE_TILE_LEVEL, ts, tu });
          const sites = Array.isArray(tileRes?.sites) ? tileRes.sites : [];
          for (let si = 0; si < sites.length; si++) {
            const site = sites[si];
            if (!site?.pos || (site.modelKind !== 'ruin' && site.modelKind !== 'station')) continue;
            const sWrap = fromAbsS(site.pos.ts0 * TILE_BASE_M + site.pos.s, C);
            consider(
              `model:${site.modelKind}:${site.seed}:${sWrap.ts0}`,
              site.modelKind,
              site.pos,
              1,
            );
          }
        }
      }
    }
  } catch {
    // Isolate tile queries on synthetic contexts.
  }

  try {
    const nearFeats = featuresNear(ctx, anchorPos, maxDist);
    for (let i = 0; i < nearFeats.length; i++) {
      const feat = nearFeats[i];
      if (!feat?.pos) continue;
      consider(`feature:${feat.id ?? feat.kind}:${i}`, feat.kind, feat.pos, 2);
    }
  } catch {
    // Isolate feature queries on partial contexts.
  }

  const idealDist = Math.min(1_100, C * 0.15);
  candidates.sort((a, b) => {
    if (a.priorityTier !== b.priorityTier) return a.priorityTier - b.priorityTier;
    return Math.abs(a.distanceM - idealDist) - Math.abs(b.distanceM - idealDist);
  });
  return candidates;
}

/**
 * Resolves a single real, reachable destination site and truthful Builder inscription clue
 * from `packages/worldgen/src/lore/`, returning `null` if no viable destination exists on `spec`.
 */
export function resolveReachableJourneyClue(
  input: ResolveJourneyClueInput,
): ResolvedJourneyClue | null {
  if (!input?.spec || !input.ctx || !input.history || !isFinitePos(input.anchorPos)) {
    return null;
  }
  const { spec, ctx, history } = input;
  if (!Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return null;

  const anchor = groundPos(ctx, input.anchorPos);
  const candidates = listReachableSecondSites(spec, ctx, anchor, {
    primaryTargetPos: input.primaryTargetPos,
    visitedPositions: input.visitedPositions,
    excludeSiteIds: input.excludeSiteIds,
  });
  const dest = candidates[0];
  if (!dest) return null;

  const ds = safeJourneyDeltaS(anchor, dest.pos, spec.circumferenceM);
  const du = dest.pos.u - anchor.u;
  const yawRad = Number.isFinite(ds) && Number.isFinite(du) ? Math.atan2(du, ds) : 0;

  const destFeature: Feature = {
    id: 1,
    kind: toCoreFeatureKind(dest.kind),
    pos: dest.pos,
    score: 1,
    sizeM: 24,
    nameSeed: 0,
  };
  const ins = generateSiteInscription(ctx, history, input.anchorSiteId, anchor, {
    landmarks: [destFeature],
  });
  const decodedSet = input.decodedSet ?? new Set<LoreConceptId>(ins.concepts);
  const dec = decodeInscription(ins, decodedSet);
  const trueBearing: LoreBearing =
    ins.bearing === 'local' && dest.distanceM > 100
      ? Math.abs(ds) >= Math.abs(du)
        ? ds >= 0
          ? 'spinward'
          : 'antispin'
        : du >= 0
          ? 'north'
          : 'south'
      : ins.bearing;
  const bearingWord = bearingPhrase(trueBearing);
  const distText = formatMetersRounded(dest.distanceM);
  const slopeNote = elevationContrast(anchor.h, dest.pos.h);
  const primaryConcept = ins.concepts[0] ?? 'signal';
  const latestEvent =
    history.events.find((e) => e.concept === primaryConcept) ??
    history.events[history.events.length - 1] ??
    history.events[0];
  const historyFact = latestEvent?.headline ?? '';
  const inscriptionPhrase = dec.tokens.map((t) => t.label).join(' · ');

  let activeRingKey = '';
  try {
    activeRingKey = ringKey(spec);
  } catch {
    activeRingKey = `${spec.name ?? 'ring'}:0`;
  }

  return {
    clueId: `clue:${activeRingKey}:${dest.siteId}`,
    ringKey: activeRingKey,
    ringLabel: input.ringLabel?.trim() || spec.name || 'Ring',
    anchorSiteId: input.anchorSiteId,
    anchorPos: anchor,
    targetSiteId: dest.siteId,
    targetKind: dest.kind,
    targetLabel: dest.label,
    targetPos: dest.pos,
    bearing: bearingWord,
    distanceM: Math.round(dest.distanceM),
    clueText: `Inscription points to a ${dest.label} ${distText} ${bearingWord}${slopeNote}.`,
    historyFact,
    primaryConcept,
    journalGlyph: GLYPH_FOR_CONCEPT[primaryConcept] ?? 'foundation',
    journalTags: pickJournalTags(dest.kind),
    inscriptionSummary: inscriptionPhrase,
    inscriptionRaw: ins,
    returnHref: buildReturnHref(spec, anchor, yawRad, input.addressBase),
  };
}
