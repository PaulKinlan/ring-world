import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { generateTreeOfLife } from '../../life/tree-of-life/index.ts';
import { generateRingHistory } from '../../lore/index.ts';
import { isFeaturePosInOneillOptionBWindow } from '../profiles.ts';
import { sectorFeatures } from '../sector.ts';
import { wrappedDistance2D } from './corridors.ts';
import {
  experiencesWithinRadius,
  generateWorldExperienceDeck,
  hashWorldExperienceDeck,
  nearestWorldExperience,
} from './deck.ts';
import {
  WORLD_EXPERIENCE_KINDS,
  WORLD_EXPERIENCE_MAX_COUNT,
  WORLD_EXPERIENCE_MIN_COUNT,
  WORLD_EXPERIENCE_MIN_SPACING_M,
} from './types.ts';

describe('WorldExperienceDeck (Wave 40 Pillar 4A, #5674)', () => {
  it('deterministically rolls 3-5 distinct experiences spaced >= 2,000 m across distinct provinces', () => {
    const { spec } = ringSpecFromName('amber-arch', { gravityG: 1 });
    const ctx1 = ringContext(spec);
    const ctx2 = ringContext(spec);

    const deck1 = generateWorldExperienceDeck(ctx1);
    const deck2 = generateWorldExperienceDeck(ctx2);

    expect(deck1).toEqual(deck2);
    expect(deck1.digest).toMatch(/^[0-9a-f]{16}$/);
    expect(hashWorldExperienceDeck(deck1)).toBe(deck1.digest);
    expect(deck1.experiences.length).toBeGreaterThanOrEqual(WORLD_EXPERIENCE_MIN_COUNT);
    expect(deck1.experiences.length).toBeLessThanOrEqual(WORLD_EXPERIENCE_MAX_COUNT);

    // Distinct experience kinds within the deck.
    const kinds = new Set(deck1.experiences.map((e) => e.kind));
    expect(kinds.size).toBe(deck1.experiences.length);
    for (const k of kinds) expect(WORLD_EXPERIENCE_KINDS).toContain(k);

    // Pairwise wrapped spacing strictly >= 2,000 m.
    const C = spec.circumferenceM;
    for (let i = 0; i < deck1.experiences.length; i++) {
      for (let j = i + 1; j < deck1.experiences.length; j++) {
        const a = deck1.experiences[i];
        const b = deck1.experiences[j];
        if (!a || !b) throw new Error('expected experience pair');
        const dist = wrappedDistance2D(a.absS, a.pos.u, b.absS, b.pos.u, C);
        expect(dist).toBeGreaterThanOrEqual(WORLD_EXPERIENCE_MIN_SPACING_M);
      }
    }

    // Multiple distinct provinces represented across the region.
    const provinces = new Set(deck1.experiences.map((e) => e.provinceId));
    expect(provinces.size).toBeGreaterThanOrEqual(Math.min(2, deck1.experiences.length));

    // Different rings roll different decks.
    const otherSpec = ringSpecFromName('cobalt-basin', { gravityG: 1 }).spec;
    const otherDeck = generateWorldExperienceDeck(ringContext(otherSpec));
    expect(otherDeck.digest).not.toBe(deck1.digest);
  });

  it('attaches coherent Builder lore inscriptions, TreeOfLife ecology links, and grounded migration corridors', () => {
    const { spec } = ringSpecFromName('verdigris-span', { gravityG: 1 });
    const ctx = ringContext(spec);
    const history = generateRingHistory(spec);
    const tree = generateTreeOfLife(spec);

    // Force all 5 signature kinds so every archetype's invariants are exercised.
    const deck = generateWorldExperienceDeck(ctx, {
      minCount: 5,
      maxCount: 5,
      history,
      treeOfLife: tree,
    });
    expect(deck.experiences).toHaveLength(5);

    const speciesIds = new Set(tree.species.map((s) => s.id));
    for (const exp of deck.experiences) {
      expect(Number.isFinite(exp.pos.h)).toBe(true);
      expect(Number.isFinite(exp.elevationM)).toBe(true);
      expect(exp.title.length).toBeGreaterThan(3);
      expect(exp.fieldNote.length).toBeGreaterThan(10);
      expect(exp.culture.styleFamily).toBe(history.styleFamily);
      expect(exp.culture.cultureSeed).toBe(history.cultureSeed);
      expect(exp.ecology.duskResponse).toBe(tree.biosphere.duskResponse);
      expect(speciesIds.has(exp.ecology.primarySpeciesId)).toBe(true);
      expect(exp.horizonCue.cueRadiusM).toBeGreaterThan(exp.horizonCue.discoveryRadiusM);

      if (exp.kind === 'monolith-sanctuary') {
        expect(exp.culture.inscription).not.toBeNull();
        expect(exp.culture.inscription?.glyphs.length).toBeGreaterThanOrEqual(2);
        expect(exp.culture.inscription?.concepts.length).toBeGreaterThanOrEqual(2);
        expect(exp.horizonCue.harmonicHz).not.toBeNull();
      }
      if (exp.kind === 'geothermal-updraft-spire') {
        expect(exp.horizonCue.harmonicHz).not.toBeNull();
      }
      if (exp.kind === 'tidal-mirror-basin') {
        expect(exp.elevationM).toBeGreaterThanOrEqual(ctx.waterLevelM + 0.15 - 1e-6);
      }
      if (exp.kind === 'migration-corridor') {
        expect(exp.corridor).not.toBeNull();
        expect(exp.corridor?.waypoints).toHaveLength(5);
        expect(exp.corridor?.totalLengthM).toBeGreaterThan(500);
        for (const wp of exp.corridor?.waypoints ?? []) {
          expect(Number.isFinite(wp.groundHeightM)).toBe(true);
          expect(wp.cruiseAltitudeM).toBeGreaterThan(wp.groundHeightM);
        }
      } else {
        expect(exp.corridor).toBeNull();
      }
    }
  });

  it('strictly excludes O-Neill Option B glass window strips and mullion seams for anchors and corridor waypoints', () => {
    const { spec } = ringSpecFromName('solstice-drum', {
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      radiusM: 4_000,
      widthM: 32_000,
    });
    const ctx = ringContext(spec);
    const deck = generateWorldExperienceDeck(ctx, { minCount: 5, maxCount: 5 });

    expect(deck.experiences.length).toBeGreaterThanOrEqual(WORLD_EXPERIENCE_MIN_COUNT);
    for (const exp of deck.experiences) {
      expect(isFeaturePosInOneillOptionBWindow(spec, exp.pos)).toBe(false);
      if (exp.corridor) {
        for (const wp of exp.corridor.waypoints) {
          expect(isFeaturePosInOneillOptionBWindow(spec, wp.pos)).toBe(false);
        }
      }
    }

    // Spacing holds on Option B cylinders too.
    for (let i = 0; i < deck.experiences.length; i++) {
      for (let j = i + 1; j < deck.experiences.length; j++) {
        const a = deck.experiences[i];
        const b = deck.experiences[j];
        if (!a || !b) throw new Error('expected option-b experience pair');
        expect(
          wrappedDistance2D(a.absS, a.pos.u, b.absS, b.pos.u, spec.circumferenceM),
        ).toBeGreaterThanOrEqual(WORLD_EXPERIENCE_MIN_SPACING_M);
      }
    }
  });

  it('supports wrapped proximity queries without mutating sectorFeatures() and stays well within CPU budgets', () => {
    const { spec } = ringSpecFromName('amber-arch', { gravityG: 1 });
    const ctx = ringContext(spec);

    // Verify zero mutation of existing sectorFeatures() output.
    const beforeSector = sectorFeatures(ctx, 0, 0);
    const deck = generateWorldExperienceDeck(ctx);
    const afterSector = sectorFeatures(ctx, 0, 0);
    expect(afterSector).toEqual(beforeSector);

    // Measure uncached regional deck roll (budget <= 2.0 ms; Rule 9 10x test guard <= 20.0 ms).
    const tRoll0 = performance.now();
    const rolledRegion = generateWorldExperienceDeck(ctx, {
      origin: { ts0: 900, s: 0, u: 0 },
    });
    const rollMs = performance.now() - tRoll0;
    expect(rolledRegion.experiences.length).toBeGreaterThanOrEqual(WORLD_EXPERIENCE_MIN_COUNT);

    // Cached query stays strictly <= 0.1 ms target (1.0 ms 10x test guard).
    const tCache0 = performance.now();
    let cached = deck;
    for (let i = 0; i < 100; i++) {
      cached = generateWorldExperienceDeck(ctx);
    }
    const cachedAvgMs = (performance.now() - tCache0) / 100;
    expect(cached).toBe(deck);

    // Rule 9 10x test guards (budget: <= 2.0 ms regional roll, <= 0.1 ms cached query).
    expect(rollMs).toBeLessThan(20.0);
    expect(cachedAvgMs).toBeLessThan(1.0);

    // Proximity queries identify exact nearest experience and honor cue/discovery radii.
    const first = deck.experiences[0];
    if (!first) throw new Error('expected at least one experience');
    const hit = nearestWorldExperience(deck, first.pos, spec.circumferenceM);
    expect(hit?.experience.id).toBe(first.id);
    expect(hit?.distanceM).toBeLessThan(1e-6);
    expect(hit?.insideDiscoveryRadius).toBe(true);
    expect(hit?.insideCueRadius).toBe(true);

    const nearby = experiencesWithinRadius(deck, first.pos, 500, spec.circumferenceM);
    expect(nearby.map((n) => n.experience.id)).toEqual([first.id]);

    // Regional quantization keeps nearby positions inside the same cached deck.
    const nearbyOriginDeck = generateWorldExperienceDeck(ctx, {
      origin: { ts0: 2, s: 12, u: 40 },
    });
    expect(nearbyOriginDeck).toBe(deck);

    // Distant region rolls a distinct regional deck.
    const farDeck = generateWorldExperienceDeck(ctx, {
      origin: { ts0: 600, s: 0, u: 0 },
    });
    expect(farDeck.regionIndexS).not.toBe(deck.regionIndexS);
    expect(farDeck.digest).not.toBe(deck.digest);

    // Defensive bounds guards.
    expect(() => generateWorldExperienceDeck(null as unknown as typeof ctx)).toThrow(RangeError);
    expect(
      nearestWorldExperience(deck, { ts0: 1e305, s: 0, u: 0 }, spec.circumferenceM),
    ).not.toBeNull();
  });
});
