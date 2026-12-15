// Deterministic regional WorldExperienceDeck generator (`packages/worldgen/src/features/experiences/deck.ts`,
// Wave 40 Pillar 4A, #5674). Rolls 3–5 rare Signature World Experiences spaced 2,000–12,000 m
// from the regional anchor across distinct provinces with terrain grounding, O'Neill Option B
// glass-strip exclusion, Builder lore inscriptions, and Biosphere coherence.
// Pure `@arcward/detmath` + `@arcward/rng` + `@arcward/core` (zero banned `Math.*`, zero `Date`).
import { floorMod, type RingPos } from '@arcward/core';
import { clamp, dcos, dsin } from '@arcward/detmath';
import { deriveSeed, Pcg32, seed32 } from '@arcward/rng';
import {
  createProvinceBlend,
  type RingContext,
  sampleProvinceInto,
} from '../../context/ring-context.ts';
import { type Biosphere, generateBiosphere } from '../../life/tree-of-life/index.ts';
import {
  generateRingHistory,
  generateSiteInscription,
  type RingHistory,
} from '../../lore/index.ts';
import { resolveFeatureOptionBBandPairs } from '../profiles.ts';
import {
  buildMigrationCorridorWaypoints,
  groundSiteAnchor,
  type HabitatCandidate,
  ringPosFromAbsS,
  sampleTerrainHeight,
  scoreHabitatSuitability,
  snapSafeLandAbsS,
  wrappedAbsS,
  wrappedDistance2D,
} from './corridors.ts';
import {
  experiencesWithinRadius,
  hashWorldExperienceDeck,
  nearestWorldExperience,
  selectMonolithConcepts,
  synthesizeSiteMetadata,
} from './metadata.ts';
import {
  type ExperienceDeckOptions,
  WORLD_EXPERIENCE_KINDS,
  WORLD_EXPERIENCE_MAX_COUNT,
  WORLD_EXPERIENCE_MAX_RANGE_M,
  WORLD_EXPERIENCE_MIN_COUNT,
  WORLD_EXPERIENCE_MIN_RANGE_M,
  WORLD_EXPERIENCE_MIN_SPACING_M,
  type WorldExperienceDeck,
  type WorldExperienceKind,
  type WorldExperienceSite,
} from './types.ts';

export { experiencesWithinRadius, hashWorldExperienceDeck, nearestWorldExperience };

const DECK_CACHE_LIMIT = 64;
const CANDIDATE_COUNT = 36;
const NEAR_HORIZON_CANDIDATE_COUNT = 12;
const FIRST_FLIGHT_ANCHOR_CELL_M = 2_500;
const FIRST_HORIZON_PREFERRED_M = 3_200;
const FIRST_HORIZON_MAX_M = 4_500;
const GOLDEN_ANGLE_RAD = 2.399963229728653;
const TWO_PI = 2 * Math.PI;
const AIRLESS_DENSITY_THRESHOLD = 0.05;

const ABIOTIC_EXPERIENCE_KINDS: readonly WorldExperienceKind[] = [
  'monolith-sanctuary',
  'tidal-mirror-basin',
  'geothermal-updraft-spire',
];

interface CachedContextState {
  history: RingHistory | null;
  biosphere: Biosphere | null;
  readonly decks: Map<string, WorldExperienceDeck>;
}

const deckContextCache = new WeakMap<RingContext, CachedContextState>();
const scratchBlend = createProvinceBlend();

function getContextState(ctx: RingContext): CachedContextState {
  let state = deckContextCache.get(ctx);
  if (!state) {
    state = { history: null, biosphere: null, decks: new Map() };
    deckContextCache.set(ctx, state);
  }
  return state;
}

function resolveRingHistory(ctx: RingContext, opts?: ExperienceDeckOptions): RingHistory {
  if (opts?.history) return opts.history;
  const state = getContextState(ctx);
  if (!state.history) state.history = generateRingHistory(ctx.spec);
  return state.history;
}

function resolveBiosphere(ctx: RingContext, opts?: ExperienceDeckOptions): Biosphere {
  if (opts?.biosphere) return opts.biosphere;
  if (opts?.treeOfLife?.biosphere) return opts.treeOfLife.biosphere;
  const state = getContextState(ctx);
  if (!state.biosphere) state.biosphere = generateBiosphere(ctx.spec);
  return state.biosphere;
}

function isAirlessOrWrecked(ctx: RingContext): boolean {
  const cond = ctx.spec.condition;
  const density = ctx.spec.atmosphere?.density;
  return (
    cond === 'wrecked' || (typeof density === 'number' && density <= AIRLESS_DENSITY_THRESHOLD)
  );
}

function collectRegionalCandidates(
  ctx: RingContext,
  anchorAbsS: number,
  anchorU: number,
  minRadiusM: number,
  maxRadiusM: number,
  rng: Pcg32,
): HabitatCandidate[] {
  const C = ctx.spec.circumferenceM;
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1;
  const maxU = halfW * 0.86;
  const baseAngle = rng.nextFloat() * TWO_PI;
  const candidates: HabitatCandidate[] = [];

  const pushCandidate = (rawS: number, rawU: number): void => {
    const { absS: safeS } = snapSafeLandAbsS(ctx, rawS);
    const safeU = clamp(rawU, -maxU, maxU);
    const dist = wrappedDistance2D(anchorAbsS, anchorU, safeS, safeU, C);
    if (dist < minRadiusM || dist > maxRadiusM) return;

    const surface = sampleTerrainHeight(ctx, safeS, safeU);
    sampleProvinceInto(ctx, surface.absS, surface.pos.u, scratchBlend);
    const styleEntry = ctx.provinceStyles[scratchBlend.dominantIndex] ?? ctx.provinceStyles[0];
    candidates.push({
      absS: surface.absS,
      u: surface.pos.u,
      heightM: surface.heightM,
      onDryLand: surface.onDryLand,
      provinceIndex: scratchBlend.dominantIndex,
      provinceStyleId: styleEntry?.data.id ?? 'province-0',
      ridgeWeight: scratchBlend.ridgeWeight,
    });
  };

  const horizonCapM = Math.min(maxRadiusM, FIRST_HORIZON_MAX_M);
  const preferredHorizonCapM = Math.min(maxRadiusM, FIRST_HORIZON_PREFERRED_M);
  for (let i = 0; i < NEAR_HORIZON_CANDIDATE_COUNT; i++) {
    const frac = (i + 0.5) / NEAR_HORIZON_CANDIDATE_COUNT;
    const spanM = Math.max(0, preferredHorizonCapM - minRadiusM);
    const radiusM = minRadiusM + spanM * (0.05 + 0.9 * frac);
    const angle = baseAngle + i * GOLDEN_ANGLE_RAD + (rng.nextFloat() - 0.5) * 0.2;
    pushCandidate(floorMod(anchorAbsS + dcos(angle) * radiusM, C), anchorU + dsin(angle) * radiusM);
  }

  for (let i = NEAR_HORIZON_CANDIDATE_COUNT; i < CANDIDATE_COUNT; i++) {
    const frac =
      (i - NEAR_HORIZON_CANDIDATE_COUNT + 0.5) / (CANDIDATE_COUNT - NEAR_HORIZON_CANDIDATE_COUNT);
    const innerStartM = Math.min(maxRadiusM, Math.max(minRadiusM, horizonCapM * 0.8));
    const radiusM = innerStartM + (maxRadiusM - innerStartM) * frac;
    const angle = baseAngle + i * GOLDEN_ANGLE_RAD + (rng.nextFloat() - 0.5) * 0.2;
    pushCandidate(floorMod(anchorAbsS + dcos(angle) * radiusM, C), anchorU + dsin(angle) * radiusM);
  }

  // Add deterministic Land-Strip sweep candidates on O'Neill Option B cylinders so 3-5 spaced
  // sites always fit cleanly within [minRadiusM, maxRadiusM] despite alternating glass bays.
  const pairs = resolveFeatureOptionBBandPairs(ctx.spec);
  if (pairs > 0) {
    for (let p = 0; p < pairs; p++) {
      const landCenterS = floorMod(((p + 0.25) / pairs) * C, C);
      for (let uStep = -4; uStep <= 4; uStep++) {
        const candU = anchorU + uStep * 2_000;
        if (Math.abs(candU) > maxU) continue;
        pushCandidate(landCenterS, candU);
      }
    }
  }

  return candidates;
}

/**
 * Deterministically rolls a regional `WorldExperienceDeck` of `3–5` rare Signature World Experience
 * sites spaced `2,000–12,000 m` from `anchorPos` (`>= 2,000 m` pairwise spacing) across distinct
 * provinces, grounded to terrain and strictly outside O'Neill Option B glass strips.
 */
export function generateWorldExperienceDeck(
  ctx: RingContext,
  anchorPos?: RingPos,
  opts: ExperienceDeckOptions = {},
): WorldExperienceDeck {
  if (!ctx || typeof ctx !== 'object' || !ctx.spec || typeof ctx.spec !== 'object') {
    throw new RangeError('generateWorldExperienceDeck: ctx and ctx.spec are required');
  }
  const C = ctx.spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) {
    throw new RangeError(
      `generateWorldExperienceDeck: circumferenceM (${C}) must be finite and positive`,
    );
  }
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1;

  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const abioticOnly = isAirlessOrWrecked(ctx);
  const eligibleKinds = abioticOnly ? ABIOTIC_EXPERIENCE_KINDS : WORLD_EXPERIENCE_KINDS;
  const maxKindCap = eligibleKinds.length;

  const minCount = clamp(
    Math.floor(
      typeof safeOpts.minCount === 'number' && Number.isFinite(safeOpts.minCount)
        ? safeOpts.minCount
        : WORLD_EXPERIENCE_MIN_COUNT,
    ),
    WORLD_EXPERIENCE_MIN_COUNT,
    maxKindCap,
  );
  const maxCount = clamp(
    Math.floor(
      typeof safeOpts.maxCount === 'number' && Number.isFinite(safeOpts.maxCount)
        ? safeOpts.maxCount
        : Math.min(WORLD_EXPERIENCE_MAX_COUNT, maxKindCap),
    ),
    minCount,
    maxKindCap,
  );

  const rawMinR =
    typeof safeOpts.minRadiusM === 'number' && Number.isFinite(safeOpts.minRadiusM)
      ? Math.max(0, safeOpts.minRadiusM)
      : WORLD_EXPERIENCE_MIN_RANGE_M;
  const rawMaxR =
    typeof safeOpts.maxRadiusM === 'number' && Number.isFinite(safeOpts.maxRadiusM)
      ? Math.max(rawMinR, safeOpts.maxRadiusM)
      : WORLD_EXPERIENCE_MAX_RANGE_M;
  const minRadiusM = Math.min(rawMinR, rawMaxR);
  const maxRadiusM = Math.max(minRadiusM, rawMaxR);
  const minSpacingM =
    typeof safeOpts.minSpacingM === 'number' && Number.isFinite(safeOpts.minSpacingM)
      ? Math.max(500, safeOpts.minSpacingM)
      : WORLD_EXPERIENCE_MIN_SPACING_M;

  const rawAnchorS =
    anchorPos && typeof anchorPos === 'object'
      ? wrappedAbsS(
          ctx,
          Number.isFinite(anchorPos.ts0) ? anchorPos.ts0 : 0,
          Number.isFinite(anchorPos.s) ? anchorPos.s : 0,
        )
      : 0;
  const rawAnchorU =
    anchorPos && typeof anchorPos === 'object' && Number.isFinite(anchorPos.u)
      ? clamp(anchorPos.u, -halfW * 0.85, halfW * 0.85)
      : 0;

  // Quantize to a uniform local anchor grid (zero s=0 seam remainder) so spawn and nearby queries
  // cache identically while keeping the anchor within ~1.8 km of entry.
  const regionCellM = Math.min(FIRST_FLIGHT_ANCHOR_CELL_M, Math.max(2_000, Math.floor(C * 0.25)));
  const regionCountS = Math.max(1, Math.floor(C / regionCellM));
  const regionCellS = C / regionCountS;
  const regionIndexS = floorMod(Math.floor(rawAnchorS / regionCellS), regionCountS);
  const regionIndexU = Math.round(rawAnchorU / regionCellM);

  const canCache = !safeOpts.history && !safeOpts.biosphere && !safeOpts.treeOfLife;
  const cacheKey = `${regionIndexS}:${regionIndexU}:${minCount}:${maxCount}:${Math.round(minRadiusM)}:${Math.round(maxRadiusM)}:${Math.round(minSpacingM)}`;
  const ctxState = getContextState(ctx);
  if (canCache) {
    const cached = ctxState.decks.get(cacheKey);
    if (cached) return cached;
  }

  const anchorAbsS = floorMod((regionIndexS + 0.5) * regionCellS, C);
  const anchorU = clamp(regionIndexU * regionCellM, -halfW * 0.5, halfW * 0.5);
  const canonicalAnchorPos = ringPosFromAbsS(ctx, anchorAbsS, anchorU, 0);

  const seed = ctx.spec.seed;
  const deckSeed = deriveSeed(seed, 'world-experience-deck', regionIndexS, regionIndexU);
  const rng = new Pcg32(deckSeed);

  const targetCount =
    minCount === maxCount
      ? minCount
      : minCount + Math.floor(rng.nextFloat() * (maxCount - minCount + 1));
  const shuffledKinds: WorldExperienceKind[] = [...eligibleKinds];
  for (let i = shuffledKinds.length - 1; i > 0; i--) {
    const j = Math.floor(rng.nextFloat() * (i + 1));
    const tmp = shuffledKinds[i] as WorldExperienceKind;
    shuffledKinds[i] = shuffledKinds[j] as WorldExperienceKind;
    shuffledKinds[j] = tmp;
  }
  const chosenKinds = shuffledKinds.slice(0, targetCount);

  const history = resolveRingHistory(ctx, safeOpts);
  const biosphere = resolveBiosphere(ctx, safeOpts);
  const candidates = collectRegionalCandidates(
    ctx,
    anchorAbsS,
    anchorU,
    minRadiusM,
    maxRadiusM,
    rng,
  );

  const placed: Array<{
    readonly site: WorldExperienceSite;
    readonly absS: number;
    readonly dist: number;
  }> = [];
  const usedProvinces = new Set<string>();
  const firstHorizonCapM = Math.min(maxRadiusM, FIRST_HORIZON_MAX_M);
  const firstHorizonPreferredM = Math.min(maxRadiusM, FIRST_HORIZON_PREFERRED_M);

  const pickBestCandidate = (
    kind: WorldExperienceKind,
    rangeCapM: number,
  ): HabitatCandidate | null => {
    let bestCand: HabitatCandidate | null = null;
    let bestScore = -1e12;
    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i] as HabitatCandidate;
      if (
        rangeCapM < maxRadiusM &&
        wrappedDistance2D(anchorAbsS, anchorU, cand.absS, cand.u, C) > rangeCapM
      ) {
        continue;
      }
      let tooClose = false;
      for (let j = 0; j < placed.length; j++) {
        const prev = placed[j];
        if (
          prev &&
          wrappedDistance2D(cand.absS, cand.u, prev.absS, prev.site.pos.u, C) < minSpacingM
        ) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      const score = scoreHabitatSuitability(cand, kind, ctx.waterLevelM, halfW, usedProvinces);
      if (score > bestScore) {
        bestScore = score;
        bestCand = cand;
      }
    }
    return bestCand;
  };

  for (let k = 0; k < chosenKinds.length; k++) {
    const kind = chosenKinds[k] as WorldExperienceKind;
    const isFirstHorizon = k === 0;
    const bestCand = isFirstHorizon
      ? (pickBestCandidate(kind, firstHorizonPreferredM) ??
        pickBestCandidate(kind, firstHorizonCapM) ??
        pickBestCandidate(kind, maxRadiusM))
      : pickBestCandidate(kind, maxRadiusM);

    if (!bestCand) continue;

    // Ground onto active-generator terrain strictly outside Option B glass strips; fall back to
    // the exact verified candidate if a local stencil step would violate range or spacing bounds.
    let grounded = groundSiteAnchor(ctx, bestCand.absS, bestCand.u, kind);
    const groundedAnchorDist = wrappedDistance2D(
      anchorAbsS,
      anchorU,
      grounded.absS,
      grounded.pos.u,
      C,
    );
    const candAnchorDist = wrappedDistance2D(anchorAbsS, anchorU, bestCand.absS, bestCand.u, C);
    const siteMaxM =
      isFirstHorizon && candAnchorDist <= firstHorizonCapM ? firstHorizonCapM : maxRadiusM;
    let violates = groundedAnchorDist < minRadiusM || groundedAnchorDist > siteMaxM;
    if (!violates) {
      for (let j = 0; j < placed.length; j++) {
        const prev = placed[j];
        if (
          prev &&
          wrappedDistance2D(grounded.absS, grounded.pos.u, prev.absS, prev.site.pos.u, C) <
            minSpacingM
        ) {
          violates = true;
          break;
        }
      }
    }
    if (violates) {
      const exact = sampleTerrainHeight(ctx, bestCand.absS, bestCand.u);
      const exactH =
        kind === 'tidal-mirror-basin'
          ? Math.max(exact.heightM, ctx.waterLevelM + 0.15)
          : exact.heightM;
      grounded = {
        pos: { ts0: exact.pos.ts0, s: exact.pos.s, u: exact.pos.u, h: exactH },
        absS: exact.absS,
        heightM: exactH,
        onDryLand: exact.onDryLand,
      };
    }

    sampleProvinceInto(ctx, grounded.absS, grounded.pos.u, scratchBlend);
    const styleEntry = ctx.provinceStyles[scratchBlend.dominantIndex] ?? ctx.provinceStyles[0];
    const provinceStyleId = styleEntry?.data.id ?? bestCand.provinceStyleId;
    usedProvinces.add(provinceStyleId);

    const siteId = `exp-${regionIndexS}-${regionIndexU}-${k}-${kind}`;
    const siteSeed = deriveSeed(deckSeed, kind, k);
    const siteRng = new Pcg32(siteSeed);
    const nameSeed = seed32(siteSeed);
    const meta = synthesizeSiteMetadata(kind, biosphere, siteRng);

    const inscriptionConcepts =
      kind === 'monolith-sanctuary'
        ? selectMonolithConcepts(
            generateSiteInscription(ctx, history, siteId, grounded.pos, { groundToTerrain: false }),
            history,
          )
        : undefined;

    const corridorWaypoints =
      kind === 'migration-corridor'
        ? buildMigrationCorridorWaypoints(ctx, grounded.absS, grounded.pos.u, siteRng)
        : undefined;

    const site: WorldExperienceSite = {
      id: siteId,
      kind,
      ringKey: ctx.ringKey,
      pos: grounded.pos,
      provinceStyleId,
      nameSeed,
      radiusM: meta.radiusM,
      cueRangeM: meta.cueRangeM,
      cueKind: meta.cueKind,
      peakWindow: meta.peakWindow,
      discoveryRadiusM: meta.discoveryRadiusM,
      updraftMps: meta.updraftMps,
      ...(corridorWaypoints ? { corridorWaypoints } : {}),
      ...(inscriptionConcepts ? { inscriptionConcepts } : {}),
      builderStyleFamily: history.styleFamily,
      cueRgb: meta.cueRgb,
      harmonicHz: meta.harmonicHz,
      duskResponse: biosphere.duskResponse,
    };

    const dist = wrappedDistance2D(anchorAbsS, anchorU, grounded.absS, grounded.pos.u, C);
    placed.push({ site, absS: grounded.absS, dist });
  }

  placed.sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : a.site.id.localeCompare(b.site.id)));
  const sites = Object.freeze(placed.map((p) => p.site));

  const baseDeck: Omit<WorldExperienceDeck, 'digest'> = {
    ringKey: ctx.ringKey,
    anchorPos: canonicalAnchorPos,
    sites,
  };
  const deck: WorldExperienceDeck = Object.freeze({
    ...baseDeck,
    digest: hashWorldExperienceDeck(baseDeck),
  });

  if (canCache) {
    if (ctxState.decks.size >= DECK_CACHE_LIMIT) {
      const oldest = ctxState.decks.keys().next().value;
      if (oldest !== undefined) ctxState.decks.delete(oldest);
    }
    ctxState.decks.set(cacheKey, deck);
  }
  return deck;
}
