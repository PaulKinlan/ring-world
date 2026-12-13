import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { generateWorldExperienceDeck, hashWorldExperienceDeck } from './deck.ts';

const GOLDEN_DECKS = [
  {
    label: 'amber-arch',
    spec: () => ringSpecFromName('amber-arch', { gravityG: 1 }).spec,
    expectedDigest: '6a116ead4d886edf',
    expectedCount: 3,
    expectedKinds: ['tidal-mirror-basin', 'geothermal-updraft-spire', 'biolum-bloom-valley'],
  },
  {
    label: 'cobalt-basin',
    spec: () => ringSpecFromName('cobalt-basin', { gravityG: 1 }).spec,
    expectedDigest: '7f5ece523019ae11',
    expectedCount: 3,
    expectedKinds: ['tidal-mirror-basin', 'biolum-bloom-valley', 'geothermal-updraft-spire'],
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
    expectedDigest: 'f39b2e8537b583c5',
    expectedCount: 3,
    expectedKinds: ['tidal-mirror-basin', 'geothermal-updraft-spire', 'monolith-sanctuary'],
  },
] as const;

describe('WorldExperienceDeck golden parity (#5674)', () => {
  it('reproduces bit-exact golden digests across canonical open-ring and Option B presets', () => {
    for (const g of GOLDEN_DECKS) {
      const spec = g.spec();
      const deckA = generateWorldExperienceDeck(ringContext(spec));
      const deckB = generateWorldExperienceDeck(ringContext(spec));

      expect(deckA).toEqual(deckB);
      expect(deckA.digest).toBe(g.expectedDigest);
      expect(hashWorldExperienceDeck(deckA)).toBe(g.expectedDigest);
      expect(deckA.experiences).toHaveLength(g.expectedCount);
      expect(deckA.experiences.map((e) => e.kind)).toEqual([...g.expectedKinds]);
    }
  });

  it('rolls full 3..5 count variety across distinct ring regions and changes digest on seed mutation', () => {
    const { spec } = ringSpecFromName('amber-arch', { gravityG: 1 });
    const ctx = ringContext(spec);
    const seenCounts = new Set<number>();
    const seenKinds = new Set<string>();
    const digests = new Set<string>();

    for (let r = 0; r < 16; r++) {
      const deck = generateWorldExperienceDeck(ctx, { origin: { ts0: r * 260, s: 0, u: 0 } });
      seenCounts.add(deck.experiences.length);
      digests.add(deck.digest);
      for (const e of deck.experiences) seenKinds.add(e.kind);
    }

    expect(seenCounts.has(3)).toBe(true);
    expect(seenCounts.has(4)).toBe(true);
    expect(seenCounts.has(5)).toBe(true);
    expect(seenKinds.size).toBe(5);
    expect(digests.size).toBeGreaterThanOrEqual(12);

    // Mutating the ring seed deterministically changes the deck digest.
    const mutated = { ...spec, seed: spec.seed + 1n };
    const baseDeck = generateWorldExperienceDeck(ctx);
    const mutatedDeck = generateWorldExperienceDeck(ringContext(mutated));
    expect(mutatedDeck.digest).not.toBe(baseDeck.digest);
  });
});
