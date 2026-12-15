import type { RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { generateBiosphere } from '../../life/tree-of-life/index.ts';
import { generateRingHistory, LORE_CONCEPT_IDS } from '../../lore/index.ts';
import { isFeaturePosInOneillOptionBWindow, wrapFeatureAbsS } from '../profiles.ts';
import { sectorFeatures } from '../sector.ts';
import { corridorPolylineLengthM, wrappedDistance2D } from './corridors.ts';
import {
  experiencesWithinRadius,
  generateWorldExperienceDeck,
  hashWorldExperienceDeck,
  nearestWorldExperience,
} from './deck.ts';
import {
  WORLD_EXPERIENCE_KINDS,
  WORLD_EXPERIENCE_MAX_COUNT,
  WORLD_EXPERIENCE_MAX_RANGE_M,
  WORLD_EXPERIENCE_MIN_COUNT,
  WORLD_EXPERIENCE_MIN_RANGE_M,
  WORLD_EXPERIENCE_MIN_SPACING_M,
} from './types.ts';

describe('WorldExperienceDeck (Wave 40 Pillar 4A, #5674)', () => {
  it('rolls 3-5 distinct sites spaced >= 2,000 m and within [2,000 m, 12,000 m] across all 5 ring classes and Option B cylinders', () => {
    const ringCases = [
      { label: 'small', spec: ringSpecFromName('amber-small', presets.small).spec },
      { label: 'tuned', spec: ringSpecFromName('amber-tuned', presets.tuned).spec },
      { label: 'orbital', spec: ringSpecFromName('amber-orbital', presets.orbital).spec },
      { label: 'bishop', spec: ringSpecFromName('amber-bishop', presets.bishop).spec },
      { label: 'great', spec: ringSpecFromName('amber-great', presets.great).spec },
      {
        label: 'oneill-option-b',
        spec: ringSpecFromName('solstice-drum', {
          ends: 'caps',
          bands: 6,
          generator: 'oneill-banded-v1',
          radiusM: 4_000,
          widthM: 32_000,
        }).spec,
      },
    ];

    for (const { spec } of ringCases) {
      const ctx = ringContext(spec);
      const deck = generateWorldExperienceDeck(ctx);
      const C = spec.circumferenceM;
      const anchorS = wrapFeatureAbsS(deck.anchorPos.ts0, deck.anchorPos.s, C);

      expect(deck.sites.length).toBeGreaterThanOrEqual(WORLD_EXPERIENCE_MIN_COUNT);
      expect(deck.sites.length).toBeLessThanOrEqual(WORLD_EXPERIENCE_MAX_COUNT);
      expect(deck.digest).toMatch(/^[0-9a-f]{16}$/);
      expect(hashWorldExperienceDeck(deck)).toBe(deck.digest);

      // Distinct kinds per deck and distance bounds from anchorPos.
      const kinds = new Set(deck.sites.map((s) => s.kind));
      expect(kinds.size).toBe(deck.sites.length);
      for (const site of deck.sites) {
        expect(WORLD_EXPERIENCE_KINDS).toContain(site.kind);
        expect(isFeaturePosInOneillOptionBWindow(spec, site.pos)).toBe(false);
        const siteS = wrapFeatureAbsS(site.pos.ts0, site.pos.s, C);
        const distFromAnchor = wrappedDistance2D(anchorS, deck.anchorPos.u, siteS, site.pos.u, C);
        expect(distFromAnchor).toBeGreaterThanOrEqual(WORLD_EXPERIENCE_MIN_RANGE_M - 1e-3);
        expect(distFromAnchor).toBeLessThanOrEqual(WORLD_EXPERIENCE_MAX_RANGE_M + 1e-3);

        if (site.corridorWaypoints) {
          for (const wp of site.corridorWaypoints) {
            expect(isFeaturePosInOneillOptionBWindow(spec, wp)).toBe(false);
          }
        }
      }

      // Pairwise wrapped distance invariant >= 2,000 m between every pair of sites.
      for (let i = 0; i < deck.sites.length; i++) {
        for (let j = i + 1; j < deck.sites.length; j++) {
          const a = deck.sites[i];
          const b = deck.sites[j];
          if (!a || !b) throw new Error('expected site pair');
          const aS = wrapFeatureAbsS(a.pos.ts0, a.pos.s, C);
          const bS = wrapFeatureAbsS(b.pos.ts0, b.pos.s, C);
          expect(wrappedDistance2D(aS, a.pos.u, bS, b.pos.u, C)).toBeGreaterThanOrEqual(
            WORLD_EXPERIENCE_MIN_SPACING_M - 1e-3,
          );
        }
      }
    }
  });

  it('enforces per-archetype lore, updraft, shallow-margin, and 3-8 km corridor invariants', () => {
    const spec = {
      ...ringSpecFromName('verdigris-span', presets.bishop).spec,
      condition: 'pristine' as const,
    };
    const ctx = ringContext(spec);
    const history = generateRingHistory(spec);
    const biosphere = generateBiosphere(spec);
    const validConcepts = new Set<string>(LORE_CONCEPT_IDS);

    const deck = generateWorldExperienceDeck(ctx, undefined, {
      minCount: 5,
      maxCount: 5,
      history,
      biosphere,
    });
    expect(deck.sites).toHaveLength(5);

    const provinces = new Set(deck.sites.map((s) => s.provinceStyleId));
    expect(provinces.size).toBeGreaterThanOrEqual(2);

    for (const site of deck.sites) {
      expect(site.ringKey).toBe(ctx.ringKey);
      expect(site.builderStyleFamily).toBe(history.styleFamily);
      expect(site.duskResponse).toBe(biosphere.duskResponse);
      expect(site.cueRangeM).toBeGreaterThanOrEqual(2_500);
      expect(site.cueRangeM).toBeLessThanOrEqual(14_000);
      expect(site.discoveryRadiusM).toBeGreaterThanOrEqual(120);
      expect(site.discoveryRadiusM).toBeLessThanOrEqual(350);
      expect(Number.isFinite(site.pos.h)).toBe(true);

      if (site.kind === 'monolith-sanctuary') {
        expect(site.cueKind).toBe('light-shaft');
        expect(site.inscriptionConcepts).toHaveLength(3);
        for (const c of site.inscriptionConcepts ?? []) {
          expect(validConcepts.has(c)).toBe(true);
        }
        expect(site.harmonicHz).not.toBeNull();
      } else {
        expect(site.inscriptionConcepts).toBeUndefined();
      }

      if (site.kind === 'geothermal-updraft-spire') {
        expect(site.cueKind).toBe('thermal-flock');
        expect(site.updraftMps).toBeGreaterThanOrEqual(6);
        expect(site.updraftMps).toBeLessThanOrEqual(14);
        expect(site.harmonicHz).not.toBeNull();
      } else {
        expect(site.updraftMps).toBe(0);
      }

      if (site.kind === 'tidal-mirror-basin') {
        expect(site.cueKind).toBe('mirror-glint');
        expect(site.pos.h).toBeGreaterThanOrEqual(ctx.waterLevelM + 0.15 - 1e-6);
      }

      if (site.kind === 'migration-corridor') {
        expect(site.cueKind).toBe('migration-ribbon');
        expect(site.corridorWaypoints?.length).toBeGreaterThanOrEqual(5);
        const lenM = corridorPolylineLengthM(site.corridorWaypoints ?? [], spec.circumferenceM);
        expect(lenM).toBeGreaterThanOrEqual(3_000 - 10);
        expect(lenM).toBeLessThanOrEqual(8_500);
      } else {
        expect(site.corridorWaypoints).toBeUndefined();
      }
    }
  });

  it('skips living ecological sites on airless and wrecked rings while retaining Builder & geothermal sites', () => {
    const wreckedSpec = {
      ...ringSpecFromName('ash-remnant', presets.bishop).spec,
      condition: 'wrecked' as const,
    };
    const airlessSpec = {
      ...ringSpecFromName('vacuum-band', presets.bishop).spec,
      condition: 'weathered' as const,
      atmosphere: { density: 0, tintRGB: [0, 0, 0] as readonly [number, number, number], haze: 0 },
    };

    for (const spec of [wreckedSpec, airlessSpec]) {
      const deck = generateWorldExperienceDeck(ringContext(spec));
      expect(deck.sites).toHaveLength(3);
      const kinds = new Set(deck.sites.map((s) => s.kind));
      expect(kinds.has('biolum-bloom-valley')).toBe(false);
      expect(kinds.has('migration-corridor')).toBe(false);
      expect(kinds.has('monolith-sanctuary')).toBe(true);
      expect(kinds.has('tidal-mirror-basin')).toBe(true);
      expect(kinds.has('geothermal-updraft-spire')).toBe(true);
    }
  });

  it('preserves sectorFeatures() bit-for-bit, supports wrapped proximity queries, and meets CPU budgets', async () => {
    const { spec } = ringSpecFromName('amber-arch', presets.bishop);
    const ctx = ringContext(spec);

    const beforeSector = sectorFeatures(ctx, 0, 0);
    const deck = generateWorldExperienceDeck(ctx);
    const afterSector = sectorFeatures(ctx, 0, 0);
    expect(afterSector).toEqual(beforeSector);

    // Regional uncached deck roll (budget <= 2.0 ms; Rule 9 10x test guard <= 20.0 ms).
    let regionIdx = 1;
    const regionM = await measureBudget(
      () => {
        generateWorldExperienceDeck(ctx, { ts0: regionIdx++ * 260, s: 0, u: 0, h: 0 });
      },
      { rounds: 4, warmups: 1, pauseMs: 2 },
    );

    // Warm cached query (budget <= 0.1 ms; Rule 9 10x test guard <= 1.0 ms).
    const cacheIters = 200;
    let cached = deck;
    const cacheM = await measureBudget(
      () => {
        for (let i = 0; i < cacheIters; i++) {
          cached = generateWorldExperienceDeck(ctx);
        }
      },
      { rounds: 4, warmups: 1, pauseMs: 2 },
    );
    expect(cached).toBe(deck);
    const cachedMs = cacheM.ms / cacheIters;
    const cachedNormMs = cacheM.normalisedMs / cacheIters;

    console.log(
      `[world-experience-deck] regionRoll=${regionM.ms.toFixed(3)} ms (norm ${regionM.normalisedMs.toFixed(3)} ms, budget <= 2.0 ms), cached=${(cachedMs * 1000).toFixed(2)} us (norm ${(cachedNormMs * 1000).toFixed(2)} us, budget <= 100 us)`,
    );

    expect(regionM.normalisedMs).toBeLessThan(20.0);
    expect(cachedNormMs).toBeLessThan(1.0);

    const farDeck = generateWorldExperienceDeck(ctx, { ts0: 600, s: 0, u: 0, h: 0 });
    expect(farDeck.digest).not.toBe(deck.digest);

    // Nearby anchor quantizes into the exact same cached regional deck.
    const nearbyAnchorDeck = generateWorldExperienceDeck(ctx, { ts0: 2, s: 12, u: 40, h: 0 });
    expect(nearbyAnchorDeck).toBe(deck);

    // Wrapped proximity queries.
    const first = deck.sites[0];
    if (!first) throw new Error('expected at least one site');
    const hit = nearestWorldExperience(deck, first.pos, spec.circumferenceM);
    expect(hit?.site.id).toBe(first.id);
    expect(hit?.distanceM).toBeLessThan(1e-6);
    expect(hit?.insideDiscoveryRadius).toBe(true);
    expect(hit?.insideCueRange).toBe(true);

    const within = experiencesWithinRadius(deck, first.pos, 500, spec.circumferenceM);
    expect(within.map((w) => w.site.id)).toEqual([first.id]);

    // Defensive bounds guards.
    expect(() => generateWorldExperienceDeck(null as unknown as typeof ctx)).toThrow(RangeError);
    expect(
      nearestWorldExperience(deck, { ts0: 1e305, s: 0, u: 0 }, spec.circumferenceM),
    ).not.toBeNull();
  });

  it('places the nearest regional World Experience inside the 2.0-4.5 km first-flight horizon (#6607)', () => {
    for (const [name, overrides] of [
      ['amber-reach', presets.small],
      ['velvet-spire', presets.small],
      ['cinder-basin', presets.small],
      ['frost-arch', presets.small],
      ['lapis-reef', presets.small],
      ['amber-orbital', presets.orbital],
      ['amber-bishop', presets.bishop],
    ] as const) {
      const { spec } = ringSpecFromName(name, overrides);
      const ctx = ringContext(spec);
      const C = spec.circumferenceM;

      // Also probe anchors right across the s = 0 / C wrap seam where remainder cells previously jumped.
      for (const anchorOffsetS of [0, -4_116, -255]) {
        const entryAbsS = ((anchorOffsetS % C) + C) % C;
        const entryPos: RingPos = {
          ts0: Math.floor(entryAbsS / 1000),
          s: entryAbsS % 1000,
          u: 0,
          h: 10,
        };
        const deck = generateWorldExperienceDeck(ctx, entryPos);
        const anchorS = wrapFeatureAbsS(deck.anchorPos.ts0, deck.anchorPos.s, C);
        const minAnchorDist = Math.min(
          ...deck.sites.map((site) =>
            wrappedDistance2D(
              anchorS,
              deck.anchorPos.u,
              wrapFeatureAbsS(site.pos.ts0, site.pos.s, C),
              site.pos.u,
              C,
            ),
          ),
        );
        expect(minAnchorDist).toBeGreaterThanOrEqual(WORLD_EXPERIENCE_MIN_RANGE_M - 1e-3);
        expect(minAnchorDist).toBeLessThanOrEqual(4_500 + 1e-3);

        const nearestFromEntry = nearestWorldExperience(deck, entryPos, C);
        expect(nearestFromEntry).not.toBeNull();
        expect(nearestFromEntry?.distanceM ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(5_500);
        expect(nearestFromEntry?.insideCueRange).toBe(true);
      }
    }
  });
});
