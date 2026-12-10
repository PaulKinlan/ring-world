// O(1) deterministic per-site builder inscription generator and monotonic progressive decoder
// (docs/tasks/worldgen-lore.md, #1266). Evaluates in < 5 us using pure arithmetic and
// `@arcward/detmath` / `@arcward/rng` only (zero terrain-lattice allocations).
import { type Feature, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { clamp, dsqrt } from '@arcward/detmath';
import { sectorSizeM } from '@arcward/ringspec';
import { deriveSeed, hash2, seed32, toUnit } from '@arcward/rng';
import type { RingContext } from '../context/ring-context.ts';
import {
  groundLoreSitePos,
  isLorePosInOneillOptionBWindow,
  resolveLoreOptionBBandPairs,
  snapLoreAbsSToOneillLandStrip,
} from './option-b.ts';
import type {
  BuilderGlyph,
  DecodedInscription,
  DecodedToken,
  GenerateSiteInscriptionOptions,
  LoreBearing,
  LoreConceptId,
  LoreLandmarkKind,
  RingHistory,
  SiteInscription,
} from './types.ts';

const DISTANCE_TIERS_KM = [1, 2, 5, 10, 20, 40, 80, 120] as const;

const CONCEPT_LABELS: Readonly<Record<LoreConceptId, string>> = {
  water: 'Water',
  station: 'Station',
  rim: 'Rim Wall',
  plates: 'Shadow Plates',
  sun: 'Star',
  breach: 'Breach',
  spinward: 'Spinward',
  antispin: 'Antispin',
  north: 'Portward',
  south: 'Starboard',
  depth: 'Depth',
  foundation: 'Foundation',
  danger: 'Hazard',
  repair: 'Repair',
  machine: 'Mechanism',
  garden: 'Biosphere',
  sea: 'Sea',
  river: 'Channel',
  vault: 'Vault',
  gate: 'Gate',
  signal: 'Beacon',
  origin: 'Origin',
  fall: 'Collapse',
  quiet: 'Quiescent',
};

function hashString32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function safeAbsS(ts0: number, s: number, C: number): number {
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) return floorMod(raw, C);
  const tilesAround = C / TILE_BASE_M;
  if (!Number.isFinite(tilesAround) || !(tilesAround > 0)) return 0;
  const wrapped = floorMod(ts0, tilesAround) * TILE_BASE_M + floorMod(s, C);
  return Number.isFinite(wrapped) ? floorMod(wrapped, C) : 0;
}

function safeDist2D(ds: number, du: number): number {
  const distSq = ds * ds + du * du;
  if (Number.isFinite(distSq)) return dsqrt(distSq);
  const adS = ds < 0 ? -ds : ds;
  const adU = du < 0 ? -du : du;
  const m = Math.max(adS, adU);
  if (!(m > 0) || !Number.isFinite(m)) return Number.POSITIVE_INFINITY;
  const rS = ds / m;
  const rU = du / m;
  return m * dsqrt(rS * rS + rU * rU);
}

function shortestDeltaS(fromS: number, toS: number, circumferenceM: number): number {
  let ds = floorMod(toS - fromS, circumferenceM);
  if (ds > circumferenceM * 0.5) ds -= circumferenceM;
  return ds;
}

function quantizeKm(meters: number): number {
  if (!Number.isFinite(meters) || meters <= 450) return 0;
  const km = meters * 0.001;
  let best: number = DISTANCE_TIERS_KM[0];
  let bestErr = Math.abs(km - best);
  for (let i = 1; i < DISTANCE_TIERS_KM.length; i++) {
    const tier = DISTANCE_TIERS_KM[i] ?? best;
    const err = Math.abs(km - tier);
    if (err < bestErr) {
      bestErr = err;
      best = tier;
    }
  }
  return best;
}

function bearingConcept(bearing: LoreBearing): LoreConceptId {
  switch (bearing) {
    case 'spinward':
      return 'spinward';
    case 'antispin':
      return 'antispin';
    case 'north':
      return 'north';
    case 'south':
      return 'south';
    case 'depth':
      return 'depth';
    case 'local':
      return 'origin';
  }
}

function targetConcept(kind: LoreLandmarkKind): LoreConceptId {
  switch (kind) {
    case 'station':
      return 'station';
    case 'vault':
      return 'vault';
    case 'gate':
      return 'gate';
    case 'breach':
      return 'breach';
    case 'beacon':
      return 'signal';
    case 'peak':
    case 'ridge':
      return 'rim';
    case 'canyon':
    case 'basin':
      return 'depth';
    case 'vista':
      return 'sun';
    case 'shore':
      return 'sea';
    case 'waterfall':
      return 'river';
    default:
      return 'vault';
  }
}

const ANCHOR_KINDS: readonly LoreLandmarkKind[] = ['station', 'vault', 'gate', 'beacon'];

function findNearestLandmark(
  ctx: RingContext,
  history: RingHistory,
  absS: number,
  u: number,
  C: number,
  W: number,
  landmarks?: readonly Feature[],
): { kind: LoreLandmarkKind; ds: number; du: number; distM: number } {
  const halfW = W * 0.5;

  let bestDist = Number.POSITIVE_INFINITY;
  let bestDs = 0;
  let bestDu = 0;
  let bestKind: LoreLandmarkKind = 'vault';

  const optionBBands = resolveLoreOptionBBandPairs(ctx.spec);

  if (landmarks && landmarks.length > 0) {
    let validCount = 0;
    for (const f of landmarks) {
      if (
        !f?.pos ||
        !Number.isFinite(f.pos.ts0) ||
        !Number.isFinite(f.pos.s) ||
        !Number.isFinite(f.pos.u)
      ) {
        continue;
      }
      const fAbsS = safeAbsS(f.pos.ts0, f.pos.s, C);
      if (optionBBands > 0 && isLorePosInOneillOptionBWindow(ctx.spec, fAbsS)) {
        continue;
      }
      const ds = shortestDeltaS(absS, fAbsS, C);
      const du = f.pos.u - u;
      if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;
      const dist = safeDist2D(ds, du);
      if (!Number.isFinite(dist)) continue;
      validCount++;
      if (dist < bestDist) {
        bestDist = dist;
        bestDs = ds;
        bestDu = du;
        bestKind = f.kind;
      }
    }
    if (validCount > 0) {
      return { kind: bestKind, ds: bestDs, du: bestDu, distM: bestDist };
    }
  }

  // O(1) deterministic builder-vault / station lattice around `(absS, u)` using `sectorSizeM`.
  const cellM = Math.max(2_000, sectorSizeM(ctx.spec));
  const countS = Math.max(1, Math.round(C / cellM));
  const stepS = C / countS;
  const baseSi = Math.floor(absS / stepS);
  const baseUj = Math.floor((u + halfW) / stepS);
  const events = Array.isArray(history?.events) ? history.events : [];
  const cultureSeed =
    typeof history?.cultureSeed === 'number' && Number.isFinite(history.cultureSeed)
      ? history.cultureSeed >>> 0
      : 0x51a7_992b;
  const hasBreach = events.some((e) => e?.kind === 'breach');

  for (let di = -1; di <= 1; di++) {
    const si = floorMod(baseSi + di, countS);
    for (let dj = -1; dj <= 1; dj++) {
      const uj = baseUj + dj;
      const rawCellS = (si + 0.15 + 0.7 * toUnit(hash2(cultureSeed, si, uj))) * stepS;
      const cellS = optionBBands > 0 ? snapLoreAbsSToOneillLandStrip(ctx.spec, rawCellS) : rawCellS;
      const rawU =
        (uj + 0.15 + 0.7 * toUnit(hash2(cultureSeed ^ 0x9e3779b9, si, uj))) * stepS - halfW;
      const cellU = clamp(rawU, -halfW * 0.9, halfW * 0.9);
      const ds = shortestDeltaS(absS, cellS, C);
      const du = cellU - u;
      const dist = safeDist2D(ds, du);
      if (dist < bestDist) {
        bestDist = dist;
        bestDs = ds;
        bestDu = du;
        const kindRoll = hash2(cultureSeed, si, uj) >>> 0;
        if (hasBreach && kindRoll % 7 === 0) {
          bestKind = 'breach';
        } else {
          bestKind = ANCHOR_KINDS[kindRoll % ANCHOR_KINDS.length] ?? 'vault';
        }
      }
    }
  }

  return { kind: bestKind, ds: bestDs, du: bestDu, distM: bestDist };
}

/**
 * Generates a deterministic 2–5 glyph site inscription for `siteId` at `pos` pointing to the
 * nearest builder landmark/vault with coherent distance, bearing, and hazard context.
 */
export function generateSiteInscription(
  ctx: RingContext,
  history: RingHistory,
  siteId: string,
  pos: RingPos,
  opts?: GenerateSiteInscriptionOptions,
): SiteInscription {
  if (!ctx || typeof ctx !== 'object' || !ctx.spec || typeof ctx.spec !== 'object') {
    throw new RangeError('generateSiteInscription: ctx and ctx.spec are required');
  }
  if (!history || typeof history !== 'object') {
    throw new RangeError('generateSiteInscription: history is required');
  }
  const C =
    Number.isFinite(ctx.spec.circumferenceM) && ctx.spec.circumferenceM > 0
      ? ctx.spec.circumferenceM
      : 1;
  const W = Number.isFinite(ctx.spec.widthM) && ctx.spec.widthM > 0 ? ctx.spec.widthM : 1;
  const safeSiteId = typeof siteId === 'string' ? siteId : '';
  let safeTs0 = pos && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  let safeS = pos && Number.isFinite(pos.s) ? pos.s : 0;
  let safeU = pos && Number.isFinite(pos.u) ? clamp(pos.u, -W * 0.5, W * 0.5) : 0;
  let safeH = pos && Number.isFinite(pos.h) ? pos.h : 0;

  let absS = safeAbsS(safeTs0, safeS, C);
  const optionBBands = resolveLoreOptionBBandPairs(ctx.spec);
  if (
    opts?.groundToTerrain === true ||
    (optionBBands > 0 && isLorePosInOneillOptionBWindow(ctx.spec, absS))
  ) {
    const grounded = groundLoreSitePos(ctx, { ts0: safeTs0, s: safeS, u: safeU, h: safeH });
    safeTs0 = grounded.pos.ts0;
    safeS = grounded.pos.s;
    safeU = grounded.pos.u;
    safeH = grounded.pos.h;
    absS = grounded.absS;
  }
  const landmarks = Array.isArray(opts?.landmarks) ? opts.landmarks : undefined;
  const nearest = findNearestLandmark(ctx, history, absS, safeU, C, W, landmarks);

  let bearing: LoreBearing = 'local';
  if (Number.isFinite(nearest.distM) && nearest.distM > 450) {
    if (Math.abs(nearest.ds) >= Math.abs(nearest.du)) {
      bearing = nearest.ds >= 0 ? 'spinward' : 'antispin';
    } else {
      bearing = nearest.du >= 0 ? 'north' : 'south';
    }
  }
  const distanceKm = quantizeKm(nearest.distM);

  const safeSeed = typeof ctx.spec.seed === 'bigint' ? ctx.spec.seed : 0x51a7_992bn;
  const siteHash = seed32(deriveSeed(safeSeed, 'lore-site', hashString32(safeSiteId)));
  const roll = hash2(siteHash, Math.floor(absS), Math.round(safeU)) >>> 0;

  const concepts: LoreConceptId[] = [];
  const addConcept = (c: LoreConceptId): void => {
    if (!concepts.includes(c)) concepts.push(c);
  };

  addConcept(targetConcept(nearest.kind));
  addConcept(bearingConcept(bearing));

  // Add either a depth/foundation marker or a history-consistent system concept.
  const events = Array.isArray(history.events) ? history.events : [];
  if (safeH < 0 || nearest.kind === 'vault' || nearest.kind === 'canyon') {
    addConcept('depth');
  } else if (Math.abs(safeU) > W * 0.4) {
    addConcept('rim');
  } else {
    const recentEvent = events[events.length - 2] ?? events[0];
    if (recentEvent && Object.hasOwn(CONCEPT_LABELS, recentEvent.concept)) {
      addConcept(recentEvent.concept);
    }
  }

  // Optionally add one danger/repair/foundation qualifier (keeping length inside 2..5).
  const cond = ctx.spec.condition;
  if ((cond === 'failing' || cond === 'wrecked') && concepts.length < 5) {
    addConcept((roll & 1) === 0 ? 'danger' : 'repair');
  } else if (concepts.length < 4 && (roll & 3) === 0) {
    addConcept('foundation');
  }

  const boundedConcepts = concepts.slice(0, 5);
  const glyphMap = history.glyphs && typeof history.glyphs === 'object' ? history.glyphs : null;
  const glyphs: BuilderGlyph[] = [];
  for (const c of boundedConcepts) {
    const g = glyphMap && Object.hasOwn(glyphMap, c) ? glyphMap[c] : undefined;
    if (g) glyphs.push(g);
  }

  return {
    siteId: safeSiteId,
    pos: { ts0: safeTs0, s: safeS, u: safeU, h: safeH },
    concepts: boundedConcepts,
    glyphs,
    bearing,
    distanceKm,
    targetKind: nearest.kind,
    summaryKey: `${boundedConcepts.join('-')}:${distanceKm}km:${bearing}`,
  };
}

/**
 * Decodes `inscription` against `decodedSet` (`ReadonlySet<LoreConceptId>`), masking unknown
 * concepts cleanly as `'?'` and revealing known concepts monotonically.
 */
export function decodeInscription(
  inscription: SiteInscription,
  decodedSet: ReadonlySet<LoreConceptId> | null | undefined,
): DecodedInscription {
  if (!inscription || typeof inscription !== 'object') {
    throw new RangeError('decodeInscription: inscription is required');
  }
  const hasFn = decodedSet && typeof decodedSet.has === 'function' ? decodedSet : null;
  const conceptList = Array.isArray(inscription.concepts) ? inscription.concepts : [];
  const tokens: DecodedToken[] = [];
  let decodedCount = 0;

  for (const concept of conceptList) {
    const known = typeof concept === 'string' && Object.hasOwn(CONCEPT_LABELS, concept);
    const decoded = known && (hasFn ? hasFn.has(concept as LoreConceptId) : false);
    if (decoded) decodedCount++;
    tokens.push({
      concept,
      decoded,
      label: decoded ? CONCEPT_LABELS[concept as LoreConceptId] : '?',
    });
  }

  const totalCount = tokens.length;
  const ratio = totalCount > 0 ? decodedCount / totalCount : 1;
  const phrase = tokens.map((t) => t.label).join(' · ');
  const distKm =
    typeof inscription.distanceKm === 'number' && Number.isFinite(inscription.distanceKm)
      ? inscription.distanceKm
      : 0;
  const text = distKm > 0 ? `${phrase} (${distKm} km ${inscription.bearing ?? 'local'})` : phrase;

  return {
    inscription,
    decodedCount,
    totalCount,
    ratio,
    tokens,
    text,
  };
}
