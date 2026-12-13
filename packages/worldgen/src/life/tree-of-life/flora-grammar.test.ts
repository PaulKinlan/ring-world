import type { Rgb, RingSpec, StarClass, StarSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { Pcg32, seedFromName } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { generateTreeOfLife } from './assemblage.ts';
import { generateBiosphere, gravityHeightScale } from './biosphere.ts';
import {
  ALIEN_CANOPY_ARCHETYPES,
  type AlienCanopyArchetype,
  deriveFloraGrammar,
  deriveStarPigmentPalette,
  type FloraGrammar,
  FROND_CARD_IDS,
  type FrondCardId,
} from './flora-grammar.ts';
import { deriveLineage } from './lineages.ts';

function rgbHueAngleRad(rgb: Rgb): number {
  const [r, g, b] = rgb;
  const x = r - 0.5 * g - 0.5 * b;
  const y = 0.8660254037844386 * (g - b);
  return Math.atan2(y, x);
}

function circularAngleDiff(a: number, b: number): number {
  let d = Math.abs(a - b) % (2 * Math.PI);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return d;
}

function makeStar(starClass: StarClass, colorRGB: Rgb, luminositySun: number): StarSpec {
  return {
    starClass,
    colorRGB,
    luminositySun,
    angularRadiusRad: 0.00465,
  };
}

function withStar(base: RingSpec, star: StarSpec): RingSpec {
  return { ...base, star };
}

function expectValidRgb(rgb: Rgb, label: string): void {
  expect(rgb, `${label} length`).toHaveLength(3);
  for (let c = 0; c < 3; c++) {
    const v = rgb[c] as number;
    expect(Number.isFinite(v), `${label}[${c}] finite`).toBe(true);
    expect(v, `${label}[${c}] >= 0.02`).toBeGreaterThanOrEqual(0.02);
    expect(v, `${label}[${c}] <= 0.96`).toBeLessThanOrEqual(0.96);
  }
}

describe('flora-grammar (worldgen-flora-and-province-mutations)', () => {
  it('derives bit-exact identical FloraGrammar on repeated calls and distinct grammars across seeds', () => {
    const specA = ringSpecFromName('amber-hollow').spec;
    const specB = ringSpecFromName('vesper-arch').spec;
    const bioA = generateBiosphere(specA, { strangenessOverride: 0.6 });
    const bioB = generateBiosphere(specB, { strangenessOverride: 0.6 });
    const lineageA = deriveLineage(bioA, 0);
    const lineageB = deriveLineage(bioB, 0);

    const g1 = deriveFloraGrammar(bioA, lineageA, specA);
    const g2 = deriveFloraGrammar(bioA, lineageA, specA);
    const gOther = deriveFloraGrammar(bioB, lineageB, specB);

    expect(g1).toEqual(g2);
    expect(g1).not.toEqual(gOther);
    expect(ALIEN_CANOPY_ARCHETYPES).toContain(g1.archetype);
    expect(FROND_CARD_IDS).toContain(g1.frondCardId);
    expect(g1.gravityScale).toBeCloseTo(gravityHeightScale(specA.gravityG), 6);
    expect(g1.tierCount).toBeGreaterThanOrEqual(2);
    expect(g1.tierCount).toBeLessThanOrEqual(6);
    expect(g1.phyllotaxisDeg).toBeGreaterThan(20);
    expect(g1.phyllotaxisDeg).toBeLessThan(200);
    expect(g1.canopyAspectRatio).toBeGreaterThan(0.2);
    expect(g1.canopyAspectRatio).toBeLessThan(2.5);
    expectValidRgb(g1.leafColours[0], 'leafColours[0]');
    expectValidRgb(g1.leafColours[1], 'leafColours[1]');
    expectValidRgb(g1.barkColour, 'barkColour');
    expectValidRgb(g1.autumnColour, 'autumnColour');
  });

  it('produces measurably distinct photosynthetic hue centroids for yellow, orange, red, white, and binary stars', () => {
    const stars: Record<'yellow' | 'orange' | 'red' | 'white' | 'binary', StarSpec> = {
      yellow: makeStar('yellow', [1.0, 0.94, 0.84], 1.0),
      orange: makeStar('orange', [1.0, 0.72, 0.44], 0.42),
      red: makeStar('red', [1.0, 0.46, 0.28], 0.08),
      white: makeStar('white', [0.88, 0.94, 1.0], 2.2),
      binary: makeStar('binary', [0.96, 0.88, 0.94], 1.35),
    };

    const centroids: Record<string, number> = {};
    let binaryDualBandSep = 0;

    for (const [cls, star] of Object.entries(stars)) {
      let sx = 0;
      let sy = 0;
      const samples = 24;
      for (let i = 0; i < samples; i++) {
        const rng = new Pcg32(seedFromName(`star-palette-${cls}-${i}`));
        const pal = deriveStarPigmentPalette(star, 0.25, rng);
        expectValidRgb(pal.leafColours[0], `${cls}.leafA`);
        expectValidRgb(pal.leafColours[1], `${cls}.leafB`);
        expectValidRgb(pal.barkColour, `${cls}.bark`);
        expectValidRgb(pal.autumnColour, `${cls}.autumn`);
        const hueA = rgbHueAngleRad(pal.leafColours[0]);
        sx += Math.cos(hueA);
        sy += Math.sin(hueA);
        if (cls === 'binary') {
          binaryDualBandSep += circularAngleDiff(hueA, rgbHueAngleRad(pal.leafColours[1]));
        }
      }
      centroids[cls] = Math.atan2(sy / samples, sx / samples);
    }

    // Yellow (emerald-green) vs red (plum/burgundy) vs white (silver-teal) vs orange (crimson-ochre)
    // must occupy distinct photosynthetic hue sectors.
    expect(circularAngleDiff(centroids.yellow as number, centroids.red as number)).toBeGreaterThan(
      1.0,
    );
    expect(
      circularAngleDiff(centroids.yellow as number, centroids.white as number),
    ).toBeGreaterThan(0.35);
    expect(
      circularAngleDiff(centroids.yellow as number, centroids.orange as number),
    ).toBeGreaterThan(0.75);
    expect(circularAngleDiff(centroids.red as number, centroids.white as number)).toBeGreaterThan(
      1.0,
    );
    // Binary stars must span two complementary absorption peaks between leafA and leafB.
    expect(binaryDualBandSep / 24).toBeGreaterThan(1.0);
  });

  it('covers all 5 alien canopy archetypes and all 4 frond card IDs across diverse rings and lineages', () => {
    const archetypes = new Set<AlienCanopyArchetype>();
    const fronds = new Set<FrondCardId>();
    let lanternCount = 0;

    const ringNames = [
      'amber-hollow',
      'scarlet-reach',
      'glacial-crown',
      'tidal-spire',
      'dusk-lattice',
      'high-grav-anvil',
      'gossamer-drift',
      'binary-garden',
      'basalt-basin',
      'violet-canopy',
      'ember-arch',
      'salt-mirror',
    ];

    for (let r = 0; r < ringNames.length; r++) {
      const base = ringSpecFromName(ringNames[r] as string).spec;
      const gravityG = r % 3 === 0 ? 1.55 : r % 3 === 1 ? 0.55 : 1.0;
      const spec: RingSpec = withStar(
        { ...base, gravityG },
        r % 4 === 0
          ? makeStar('red', [1.0, 0.45, 0.25], 0.09)
          : r % 4 === 1
            ? makeStar('white', [0.86, 0.94, 1.0], 2.0)
            : r % 4 === 2
              ? makeStar('orange', [1.0, 0.72, 0.42], 0.45)
              : makeStar('binary', [0.95, 0.9, 0.96], 1.3),
      );
      const tree = generateTreeOfLife(spec, { strangenessOverride: 0.25 + (r % 4) * 0.22 });
      for (const lineage of tree.lineages) {
        if (lineage.kingdom !== 'flora') continue;
        const grammar: FloraGrammar = deriveFloraGrammar(tree.biosphere, lineage, spec);
        archetypes.add(grammar.archetype);
        fronds.add(grammar.frondCardId);
        if (grammar.archetype === 'lantern-bough') {
          lanternCount++;
          expect(grammar.duskGlowRgb).toBeDefined();
          expectValidRgb(grammar.duskGlowRgb as Rgb, 'lantern duskGlowRgb');
          expect(grammar.duskGlowStrength ?? 0).toBeGreaterThanOrEqual(0.4);
        }
      }
    }

    expect(archetypes.size).toBe(ALIEN_CANOPY_ARCHETYPES.length);
    expect(fronds.size).toBe(FROND_CARD_IDS.length);
    expect(lanternCount).toBeGreaterThan(0);
  });

  it('handles open/custom star classes gracefully and validates bad arguments', () => {
    const base = ringSpecFromName('custom-star-ring').spec;
    const customSpec = withStar(base, makeStar('cyan-giant', [0.7, 0.92, 1.0], 4.5));
    const bio = generateBiosphere(customSpec, { strangenessOverride: 0.4 });
    const lineage = deriveLineage(bio, 0);
    const grammar = deriveFloraGrammar(bio, lineage, customSpec);
    expectValidRgb(grammar.leafColours[0], 'custom.leafA');
    expectValidRgb(grammar.leafColours[1], 'custom.leafB');

    expect(() => deriveFloraGrammar(null as unknown as typeof bio, lineage, customSpec)).toThrow(
      RangeError,
    );
    expect(() => deriveFloraGrammar(bio, null as unknown as typeof lineage, customSpec)).toThrow(
      RangeError,
    );
  });

  it('derives grammars quickly within budget (Rule 9)', async () => {
    const spec = ringSpecFromName('perf-flora-grammar').spec;
    const tree = generateTreeOfLife(spec, { strangenessOverride: 0.7 });
    const floraLineages = tree.lineages.filter((l) => l.kingdom === 'flora');

    const m = await measureBudget(
      () => {
        for (const l of floraLineages) {
          deriveFloraGrammar(tree.biosphere, l, spec);
        }
      },
      { rounds: 10, warmups: 2 },
    );
    // 10x guard for < 1 ms per ring
    expect(m.normalisedMs).toBeLessThan(15);
  });
});
