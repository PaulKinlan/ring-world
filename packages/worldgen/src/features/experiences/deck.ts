// Deterministic regional WorldExperienceDeck generator (`packages/worldgen/src/features/experiences/deck.ts`,
// Wave 40 Pillar 4A, #5674). Rolls 3–5 rare Signature World Experiences spaced 2–12 km apart
// across distinct provinces with terrain grounding, O'Neill Option B glass-strip exclusion,
// Builder culture/inscription metadata, and TreeOfLife ecological links.
// Pure `@arcward/detmath` + `@arcward/rng` + `@arcward/core` (zero banned `Math.*`, zero `Date`).
import { floorMod } from '@arcward/core';
import { clamp, datan2, dcos, dsin } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import {
  createProvinceBlend,
  type RingContext,
  sampleProvinceInto,
} from '../../context/ring-context.ts';
import {
  generateTreeOfLife,
  provinceAssemblage,
  type TreeOfLife,
} from '../../life/tree-of-life/index.ts';
import {
  generateRingHistory,
  generateSiteInscription,
  type RingHistory,
} from '../../lore/index.ts';
import { resolveFeatureOptionBBandPairs } from '../profiles.ts';
import {
  buildMigrationCorridor,
  groundExperienceAnchor,
  ringPosFromAbsS,
  sampleTerrainHeightOnly,
  sampleTerrainSurface,
  snapSafeLandAbsS,
  wrappedAbsS,
  wrappedDeltaS,
  wrappedDistance2D,
} from './corridors.ts';
import {
  buildExperienceText,
  buildHorizonCue,
  experiencesWithinRadius,
  hashWorldExperienceDeck,
  nearestWorldExperience,
  pickSpeciesForKind,
} from './metadata.ts';
import {
  type ExperienceCultureLink,
  type ExperienceEcologyLink,
  WORLD_EXPERIENCE_DEFAULT_MAX_RADIUS_M,
  WORLD_EXPERIENCE_DEFAULT_MIN_RADIUS_M,
  WORLD_EXPERIENCE_KINDS,
  WORLD_EXPERIENCE_MAX_COUNT,
  WORLD_EXPERIENCE_MIN_COUNT,
  WORLD_EXPERIENCE_MIN_SPACING_M,
  WORLD_EXPERIENCE_REGION_CELL_M,
  type WorldExperience,
  type WorldExperienceDeck,
  type WorldExperienceDeckOptions,
  type WorldExperienceKind,
} from './types.ts';

export { experiencesWithinRadius, hashWorldExperienceDeck, nearestWorldExperience };

const DECK_CACHE_LIMIT = 64;
const CANDIDATE_COUNT = 36;
const GOLDEN_ANGLE_RAD = 2.399963229728653;
const TWO_PI = 2 * Math.PI;

interface CachedContextState {
  history: RingHistory | null;
  treeOfLife: TreeOfLife | null;
  readonly decks: Map<string, WorldExperienceDeck>;
}

interface RawCandidate {
  readonly absS: number;
  readonly u: number;
  readonly heightM: number;
  readonly onDryLand: boolean;
  readonly provinceIndex: number;
  readonly provinceId: string;
  readonly provinceName: string;
  readonly ridgeWeight: number;
  readonly distanceFromOriginM: number;
}

const deckContextCache = new WeakMap<RingContext, CachedContextState>();
const scratchBlend = createProvinceBlend();

function getContextState(ctx: RingContext): CachedContextState {
  let state = deckContextCache.get(ctx);
  if (!state) {
    state = { history: null, treeOfLife: null, decks: new Map() };
    deckContextCache.set(ctx, state);
  }
  return state;
}

function resolveRingHistory(ctx: RingContext, opts?: WorldExperienceDeckOptions): RingHistory {
  if (opts?.history) return opts.history;
  const state = getContextState(ctx);
  if (!state.history) state.history = generateRingHistory(ctx.spec);
  return state.history;
}

function resolveTreeOfLife(ctx: RingContext, opts?: WorldExperienceDeckOptions): TreeOfLife {
  if (opts?.treeOfLife) return opts.treeOfLife;
  const state = getContextState(ctx);
  if (!state.treeOfLife) state.treeOfLife = generateTreeOfLife(ctx.spec);
  return state.treeOfLife;
}

function scoreCandidateForKind(
  cand: RawCandidate,
  kind: WorldExperienceKind,
  waterLevelM: number,
  halfWidthM: number,
  usedProvinces: ReadonlySet<string>,
): number {
  const provinceBonus = usedProvinces.has(cand.provinceId) ? 0 : 120;
  const relH = cand.heightM - waterLevelM;
  const uFrac = halfWidthM > 0 ? Math.abs(cand.u) / halfWidthM : 0;

  switch (kind) {
    case 'tidal-mirror-basin': {
      const shoreFit = 40 - Math.min(50, Math.abs(relH - 2) * 0.65);
      return provinceBonus + (cand.onDryLand ? 25 : 15) + shoreFit;
    }
    case 'geothermal-updraft-spire': {
      const peakFit = clamp(relH, -50, 500) * 0.12 + cand.ridgeWeight * 35;
      return provinceBonus + (cand.onDryLand ? 50 : -60) + peakFit;
    }
    case 'biolum-bloom-valley': {
      const basinFit = 30 - Math.min(35, Math.abs(relH - 30) * 0.25);
      return provinceBonus + (cand.onDryLand ? 50 : -60) + basinFit;
    }
    case 'migration-corridor': {
      const insetBonus = uFrac < 0.65 ? 25 : (1 - uFrac) * 20;
      return provinceBonus + (cand.onDryLand ? 55 : -60) + insetBonus;
    }
    case 'monolith-sanctuary': {
      const vistaFit = clamp(relH, -20, 260) * 0.08 + cand.ridgeWeight * 15;
      return provinceBonus + (cand.onDryLand ? 55 : -60) + vistaFit;
    }
  }
}

function collectRegionalCandidates(
  ctx: RingContext,
  originAbsS: number,
  originU: number,
  minRadiusM: number,
  maxRadiusM: number,
  rng: Pcg32,
): RawCandidate[] {
  const C = ctx.spec.circumferenceM;
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1;
  const maxU = halfW * 0.84;
  const baseAngle = rng.nextFloat() * TWO_PI;
  const candidates: RawCandidate[] = [];

  for (let i = 0; i < CANDIDATE_COUNT; i++) {
    const frac = (i + 0.5) / CANDIDATE_COUNT;
    const radiusM = minRadiusM + (maxRadiusM - minRadiusM) * (0.15 + 0.85 * frac);
    const angle = baseAngle + i * GOLDEN_ANGLE_RAD + (rng.nextFloat() - 0.5) * 0.25;
    const rawS = floorMod(originAbsS + dcos(angle) * radiusM, C);
    const { absS: safeS } = snapSafeLandAbsS(ctx, rawS);
    const safeU = clamp(originU + dsin(angle) * radiusM, -maxU, maxU);

    const surface = sampleTerrainHeightOnly(ctx, safeS, safeU);
    sampleProvinceInto(ctx, surface.absS, surface.pos.u, scratchBlend);
    const styleEntry = ctx.provinceStyles[scratchBlend.dominantIndex] ?? ctx.provinceStyles[0];
    const provinceId = styleEntry?.data.id ?? 'province-0';
    const provinceName = styleEntry?.data.name ?? provinceId;

    candidates.push({
      absS: surface.absS,
      u: surface.pos.u,
      heightM: surface.heightM,
      onDryLand: surface.onDryLand,
      provinceIndex: scratchBlend.dominantIndex,
      provinceId,
      provinceName,
      ridgeWeight: scratchBlend.ridgeWeight,
      distanceFromOriginM: wrappedDistance2D(originAbsS, originU, surface.absS, surface.pos.u, C),
    });
  }

  // On O'Neill Option B cylinders, add deterministic Land-Strip sweep points across every strip
  // so spacing >= 2,000 m is reliably satisfied even when glass bays bisect half the circumference.
  const pairs = resolveFeatureOptionBBandPairs(ctx.spec);
  if (pairs > 0) {
    for (let p = 0; p < pairs; p++) {
      const landCenterS = floorMod(((p + 0.25) / pairs) * C, C);
      for (let uStep = -2; uStep <= 2; uStep++) {
        const candU = clamp(uStep * Math.min(3_500, maxU * 0.42), -maxU, maxU);
        const surface = sampleTerrainHeightOnly(ctx, landCenterS, candU);
        sampleProvinceInto(ctx, surface.absS, surface.pos.u, scratchBlend);
        const styleEntry = ctx.provinceStyles[scratchBlend.dominantIndex] ?? ctx.provinceStyles[0];
        candidates.push({
          absS: surface.absS,
          u: surface.pos.u,
          heightM: surface.heightM,
          onDryLand: surface.onDryLand,
          provinceIndex: scratchBlend.dominantIndex,
          provinceId: styleEntry?.data.id ?? 'province-0',
          provinceName: styleEntry?.data.name ?? 'Ringlands',
          ridgeWeight: scratchBlend.ridgeWeight,
          distanceFromOriginM: wrappedDistance2D(
            originAbsS,
            originU,
            surface.absS,
            surface.pos.u,
            C,
          ),
        });
      }
    }
  }

  return candidates;
}

/**
 * Deterministically rolls a regional `WorldExperienceDeck` of 3–5 rare Signature World Experiences
 * spaced `2–12 km` apart across distinct provinces for `ctx`.
 */
export function generateWorldExperienceDeck(
  ctx: RingContext,
  opts: WorldExperienceDeckOptions = {},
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
  const minCount = clamp(
    Math.floor(
      typeof safeOpts.minCount === 'number' && Number.isFinite(safeOpts.minCount)
        ? safeOpts.minCount
        : WORLD_EXPERIENCE_MIN_COUNT,
    ),
    WORLD_EXPERIENCE_MIN_COUNT,
    WORLD_EXPERIENCE_MAX_COUNT,
  );
  const maxCount = clamp(
    Math.floor(
      typeof safeOpts.maxCount === 'number' && Number.isFinite(safeOpts.maxCount)
        ? safeOpts.maxCount
        : WORLD_EXPERIENCE_MAX_COUNT,
    ),
    minCount,
    WORLD_EXPERIENCE_MAX_COUNT,
  );

  const rawMinR =
    typeof safeOpts.minRadiusM === 'number' && Number.isFinite(safeOpts.minRadiusM)
      ? Math.max(0, safeOpts.minRadiusM)
      : WORLD_EXPERIENCE_DEFAULT_MIN_RADIUS_M;
  const rawMaxR =
    typeof safeOpts.maxRadiusM === 'number' && Number.isFinite(safeOpts.maxRadiusM)
      ? Math.max(rawMinR, safeOpts.maxRadiusM)
      : WORLD_EXPERIENCE_DEFAULT_MAX_RADIUS_M;
  const maxAllowedR = Math.max(2_000, Math.min(rawMaxR, C * 0.46));
  const minRadiusM = Math.min(rawMinR, maxAllowedR);
  const maxRadiusM = Math.max(minRadiusM, maxAllowedR);
  const minSpacingM =
    typeof safeOpts.minSpacingM === 'number' && Number.isFinite(safeOpts.minSpacingM)
      ? Math.max(500, safeOpts.minSpacingM)
      : WORLD_EXPERIENCE_MIN_SPACING_M;

  const originIn = safeOpts.origin;
  const originAbsS =
    originIn && typeof originIn === 'object'
      ? wrappedAbsS(
          ctx,
          Number.isFinite(originIn.ts0) ? originIn.ts0 : 0,
          Number.isFinite(originIn.s) ? originIn.s : 0,
        )
      : 0;
  const originU =
    originIn && typeof originIn === 'object' && Number.isFinite(originIn.u)
      ? clamp(originIn.u, -halfW * 0.85, halfW * 0.85)
      : 0;

  const regionCellM = Math.min(
    WORLD_EXPERIENCE_REGION_CELL_M,
    Math.max(4_000, Math.floor(C * 0.5)),
  );
  const regionCountS = Math.max(1, Math.floor(C / regionCellM));
  const regionIndexS = floorMod(Math.floor(originAbsS / regionCellM), regionCountS);
  const regionIndexU = Math.round(originU / regionCellM);

  const canCache = !safeOpts.history && !safeOpts.treeOfLife;
  const cacheKey = `${regionIndexS}:${regionIndexU}:${minCount}:${maxCount}:${Math.round(minRadiusM)}:${Math.round(maxRadiusM)}:${Math.round(minSpacingM)}`;
  const ctxState = getContextState(ctx);
  if (canCache) {
    const cached = ctxState.decks.get(cacheKey);
    if (cached) return cached;
  }

  const regionOriginAbsS = floorMod((regionIndexS + 0.5) * regionCellM, C);
  const regionOriginU = clamp(regionIndexU * regionCellM, -halfW * 0.5, halfW * 0.5);
  const originPos = ringPosFromAbsS(ctx, regionOriginAbsS, regionOriginU, 0);

  const seed = ctx.spec.seed;
  const deckSeed = deriveSeed(seed, 'world-experience-deck', regionIndexS, regionIndexU);
  const rng = new Pcg32(deckSeed);

  const targetCount =
    minCount === maxCount
      ? minCount
      : minCount + Math.floor(rng.nextFloat() * (maxCount - minCount + 1));
  const shuffledKinds: WorldExperienceKind[] = [...WORLD_EXPERIENCE_KINDS];
  for (let i = shuffledKinds.length - 1; i > 0; i--) {
    const j = Math.floor(rng.nextFloat() * (i + 1));
    const tmp = shuffledKinds[i] as WorldExperienceKind;
    shuffledKinds[i] = shuffledKinds[j] as WorldExperienceKind;
    shuffledKinds[j] = tmp;
  }
  const chosenKinds = shuffledKinds.slice(0, targetCount);

  const history = resolveRingHistory(ctx, safeOpts);
  const tree = resolveTreeOfLife(ctx, safeOpts);
  const candidates = collectRegionalCandidates(
    ctx,
    regionOriginAbsS,
    regionOriginU,
    minRadiusM,
    maxRadiusM,
    rng,
  );

  const placed: WorldExperience[] = [];
  const usedProvinces = new Set<string>();

  for (let k = 0; k < chosenKinds.length; k++) {
    const kind = chosenKinds[k] as WorldExperienceKind;
    let bestCand: RawCandidate | null = null;
    let bestScore = -1e12;

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i] as RawCandidate;
      let tooClose = false;
      for (let j = 0; j < placed.length; j++) {
        const prev = placed[j] as WorldExperience;
        if (wrappedDistance2D(cand.absS, cand.u, prev.absS, prev.pos.u, C) < minSpacingM) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      const score = scoreCandidateForKind(cand, kind, ctx.waterLevelM, halfW, usedProvinces);
      if (score > bestScore) {
        bestScore = score;
        bestCand = cand;
      }
    }

    if (!bestCand) continue;

    // Ground the selected anchor onto active-generator terrain strictly outside Option B glass.
    // If local probing encroaches on minSpacingM from an already-placed experience, keep the
    // verified unshifted candidate coordinate so the pairwise spacing invariant never breaks.
    let grounded = groundExperienceAnchor(ctx, bestCand.absS, bestCand.u, kind);
    let encroaches = false;
    for (let j = 0; j < placed.length; j++) {
      const prev = placed[j] as WorldExperience;
      if (
        wrappedDistance2D(grounded.absS, grounded.pos.u, prev.absS, prev.pos.u, C) < minSpacingM
      ) {
        encroaches = true;
        break;
      }
    }
    if (encroaches) {
      const exactSurface = sampleTerrainSurface(ctx, bestCand.absS, bestCand.u);
      const exactH =
        kind === 'tidal-mirror-basin'
          ? Math.max(exactSurface.heightM, ctx.waterLevelM + 0.15)
          : exactSurface.heightM;
      grounded = {
        pos: { ts0: exactSurface.pos.ts0, s: exactSurface.pos.s, u: exactSurface.pos.u, h: exactH },
        absS: exactSurface.absS,
        elevationM: exactH,
        materialId: exactSurface.materialId,
        onDryLand: exactSurface.onDryLand,
        snappedFromOptionBWindow: false,
      };
    }

    sampleProvinceInto(ctx, grounded.absS, grounded.pos.u, scratchBlend);
    const styleEntry = ctx.provinceStyles[scratchBlend.dominantIndex] ?? ctx.provinceStyles[0];
    const provinceId = styleEntry?.data.id ?? bestCand.provinceId;
    const provinceName = styleEntry?.data.name ?? bestCand.provinceName;
    usedProvinces.add(provinceId);

    const expId = `exp-${regionIndexS}-${regionIndexU}-${k}-${kind}`;
    const expRng = new Pcg32(deriveSeed(deckSeed, kind, k));

    const provinceSeed = deriveSeed(seed, 'experience-province', scratchBlend.dominantIndex, k);
    const assemblage = styleEntry ? provinceAssemblage(tree, styleEntry.data, provinceSeed) : null;
    const assemblageSpeciesIds = assemblage
      ? assemblage.members.slice(0, 4).map((m) => m.speciesId)
      : [];
    const primarySpecies = pickSpeciesForKind(kind, tree.species, assemblageSpeciesIds);

    const ecology: ExperienceEcologyLink = {
      kingdom: primarySpecies?.kingdom ?? 'flora',
      primarySpeciesId: primarySpecies?.id ?? 'native-flora-0',
      lineageIndex: primarySpecies?.lineageIndex ?? 0,
      habitat: primarySpecies?.habitat ?? 'land',
      role: primarySpecies?.role ?? 'producer',
      duskResponse: tree.biosphere.duskResponse,
      assemblageSpeciesIds,
    };

    const includeInscription =
      kind === 'monolith-sanctuary' ||
      ((kind === 'geothermal-updraft-spire' || kind === 'tidal-mirror-basin') &&
        expRng.nextFloat() < 0.45);
    const inscription = includeInscription
      ? generateSiteInscription(ctx, history, expId, grounded.pos, { groundToTerrain: false })
      : null;

    const culture: ExperienceCultureLink = {
      styleFamily: history.styleFamily,
      cultureSeed: history.cultureSeed,
      ageBillionsY: history.ageBillionsY,
      inscription,
    };

    const corridor =
      kind === 'migration-corridor'
        ? buildMigrationCorridor(ctx, grounded.absS, grounded.pos.u, expRng)
        : null;

    const { title, fieldNote } = buildExperienceText(
      kind,
      provinceName,
      history.styleFamily,
      tree.biosphere.duskResponse,
      expRng,
    );
    const horizonCue = buildHorizonCue(kind, primarySpecies, expRng);

    const ds = wrappedDeltaS(regionOriginAbsS, grounded.absS, C);
    const du = grounded.pos.u - regionOriginU;
    const distM = wrappedDistance2D(
      regionOriginAbsS,
      regionOriginU,
      grounded.absS,
      grounded.pos.u,
      C,
    );

    placed.push({
      id: expId,
      kind,
      title,
      fieldNote,
      pos: grounded.pos,
      absS: grounded.absS,
      elevationM: Math.round(grounded.elevationM * 100) / 100,
      onDryLand: grounded.onDryLand,
      snappedFromOptionBWindow: grounded.snappedFromOptionBWindow,
      provinceIndex: scratchBlend.dominantIndex,
      provinceId,
      provinceName,
      distanceFromOriginM: Math.round(distM * 10) / 10,
      bearingRad: Math.round(datan2(du, ds) * 10_000) / 10_000,
      horizonCue,
      culture,
      ecology,
      corridor,
    });
  }

  const baseDeck: Omit<WorldExperienceDeck, 'digest'> = {
    ringKey: ctx.ringKey,
    seed,
    regionIndexS,
    regionIndexU,
    originPos,
    originAbsS: regionOriginAbsS,
    minSpacingM,
    experiences: Object.freeze(placed),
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
