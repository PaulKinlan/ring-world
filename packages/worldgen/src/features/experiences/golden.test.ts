import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { generateWorldExperienceDeck, hashWorldExperienceDeck } from './deck.ts';

const GOLDEN_DECKS = [
  {
    label: 'amber-arch',
    spec: () => ringSpecFromName('amber-arch', presets.bishop).spec,
    // Updated for #6607 first-flight horizon pull (2.0-4.5 km from cell anchor).
    expectedDigest: '6ce12f8ed948ab8c',
    expectedCount: 3,
    expectedKinds: ['tidal-mirror-basin', 'geothermal-updraft-spire', 'biolum-bloom-valley'],
  },
  {
    label: 'cobalt-basin',
    spec: () => ringSpecFromName('cobalt-basin', presets.orbital).spec,
    expectedDigest: '5a0ab5625aee03ee',
    expectedCount: 3,
    expectedKinds: ['biolum-bloom-valley', 'tidal-mirror-basin', 'geothermal-updraft-spire'],
  },
  {
    label: 'solstice-drum-optb',
    spec: () =>
      ringSpecFromName('solstice-drum', {
        ends: 'caps',
        bands: 6,
        generator: 'oneill-banded-v1',
        radiusM: 4_000,
        widthM: 32_000,
      }).spec,
    // Updated for #6607 first-flight horizon pull (and #5944 capped-link defaults).
    expectedDigest: '2c071aa54aeed1c0',
    expectedCount: 3,
    expectedKinds: ['monolith-sanctuary', 'tidal-mirror-basin', 'geothermal-updraft-spire'],
  },
] as const;

describe('WorldExperienceDeck golden parity (#5674)', () => {
  it('reproduces bit-exact golden digests across open-ring and Option B presets', () => {
    for (const g of GOLDEN_DECKS) {
      const spec = g.spec();
      const deckA = generateWorldExperienceDeck(ringContext(spec));
      const deckB = generateWorldExperienceDeck(ringContext(spec));
      expect(deckA).toEqual(deckB);
      expect(deckA.digest).toBe(g.expectedDigest);
      expect(hashWorldExperienceDeck(deckA)).toBe(g.expectedDigest);
      expect(deckA.sites).toHaveLength(g.expectedCount);
      expect(deckA.sites.map((s) => s.kind)).toEqual([...g.expectedKinds]);
    }
  });

  it('rolls full 3..5 count variety and all 5 kinds across ring regions and mutates digest on seed change', () => {
    const { spec } = ringSpecFromName('amber-arch', presets.bishop);
    const ctx = ringContext(spec);
    const seenCounts = new Set<number>();
    const seenKinds = new Set<string>();
    const digests = new Set<string>();

    for (let r = 0; r < 16; r++) {
      const deck = generateWorldExperienceDeck(ctx, { ts0: r * 260, s: 0, u: 0, h: 0 });
      seenCounts.add(deck.sites.length);
      digests.add(deck.digest);
      for (const s of deck.sites) seenKinds.add(s.kind);
    }

    expect(seenCounts.has(3)).toBe(true);
    expect(seenCounts.has(4)).toBe(true);
    expect(seenCounts.has(5)).toBe(true);
    expect(seenKinds.size).toBe(5);
    expect(digests.size).toBeGreaterThanOrEqual(12);

    const mutated = { ...spec, seed: spec.seed + 1n };
    const baseDeck = generateWorldExperienceDeck(ctx);
    const mutatedDeck = generateWorldExperienceDeck(ringContext(mutated));
    expect(mutatedDeck.digest).not.toBe(baseDeck.digest);
  });
});
