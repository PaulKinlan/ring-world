import { plantSpecies } from '@arcward/content';
import { describe, expect, it } from 'vitest';
import {
  ALIEN_CANOPY_ARCHETYPES,
  CANOPY_ARCHETYPE_PROFILES,
  type FloraGrammarInput,
  FROND_CARD_COUNT,
  FROND_CARD_IDS,
  FROND_CARD_INDEX,
  packFloraGrammarPalette,
  resolveFrondCardIndexForSpecies,
  SPECIES_FROND_META_FLOATS,
  syncTreeSpeciesPalettes,
} from './canopy-archetypes.ts';
import { MAX_TREE_SPECIES, packSpeciesPalette, SPECIES_COLOR_FLOATS } from './palette.ts';
import { TreePass } from './pass.ts';

describe('alien canopy archetypes & ring-seeded FloraGrammar palette packing (#5677)', () => {
  it('defines valid render profiles for all 5 alien canopy archetypes with lantern-bough twilight glow', () => {
    expect(ALIEN_CANOPY_ARCHETYPES).toHaveLength(5);
    expect(FROND_CARD_COUNT).toBe(4);
    for (const arch of ALIEN_CANOPY_ARCHETYPES) {
      const p = CANOPY_ARCHETYPE_PROFILES[arch];
      expect(p.archetype).toBe(arch);
      expect(FROND_CARD_IDS).toContain(p.defaultFrondCardId);
      expect(p.cutoutAlphaThreshold).toBeGreaterThanOrEqual(0.4);
      expect(p.cutoutAlphaThreshold).toBeLessThanOrEqual(0.58);
      expect(p.backlitTransmissionScale).toBeGreaterThan(0.5);
      expect(p.backlitTransmissionScale).toBeLessThanOrEqual(1.3);
      expect(p.duskGlowWeight).toBeGreaterThanOrEqual(0);
      expect(p.duskGlowWeight).toBeLessThanOrEqual(1);
    }
    expect(CANOPY_ARCHETYPE_PROFILES['lantern-bough'].duskGlowWeight).toBeGreaterThan(
      CANOPY_ARCHETYPE_PROFILES['ribbed-dome'].duskGlowWeight,
    );
  });

  it('maps every @arcward/content plant species deterministically to one of the 4 frond card layers', () => {
    const species = plantSpecies();
    expect(species.length).toBeGreaterThanOrEqual(10);
    const usedLayers = new Set<number>();
    for (const sp of species) {
      const idx = resolveFrondCardIndexForSpecies(sp);
      expect(Number.isInteger(idx)).toBe(true);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(FROND_CARD_COUNT);
      usedLayers.add(idx);
    }
    // All 4 frond card layers should be represented across the content species catalogue.
    expect(usedLayers.size).toBe(FROND_CARD_COUNT);

    // Explicit FloraGrammar frondCardId overrides heuristic fallback.
    const first = species[0];
    expect(first).toBeDefined();
    if (!first) return;
    const overrideGrammar: FloraGrammarInput = {
      archetype: 'crystal-reed-cluster',
      frondCardId: 'mirror-willow-ribbon',
      trunkTwistRadPerM: 0.4,
      phyllotaxisDeg: 137.5,
      branchSymmetry: 5,
      tierCount: 3,
      canopyAspectRatio: 0.72,
      barkColour: [0.3, 0.25, 0.2],
      leafColours: [
        [0.6, 0.12, 0.25],
        [0.8, 0.22, 0.35],
      ],
    };
    expect(resolveFrondCardIndexForSpecies(first, overrideGrammar)).toBe(
      FROND_CARD_INDEX['mirror-willow-ribbon'],
    );
  });

  it('matches default packSpeciesPalette when grammars are omitted and applies star-spectrum overrides cleanly', () => {
    const species = plantSpecies();
    const refBuf = new Float32Array(MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS);
    const defBuf = new Float32Array(MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS);
    packSpeciesPalette(species, refBuf);
    packFloraGrammarPalette(species, null, defBuf);

    // Default palette parity (within clamping range [0.01, 0.98]).
    for (let i = 0; i < species.length; i++) {
      const o = i * SPECIES_COLOR_FLOATS;
      expect(defBuf[o + 7]).toBe(refBuf[o + 7]); // isDeciduous
      expect(defBuf[o + 15]).toBe(refBuf[o + 15]);
    }

    const first = species[0];
    expect(first).toBeDefined();
    if (!first) return;

    const grammars = new Map<string, FloraGrammarInput>([
      [
        first.id,
        {
          archetype: 'lantern-bough',
          frondCardId: 'orchid-spire-petal',
          trunkTwistRadPerM: 0.8,
          phyllotaxisDeg: 137.5,
          branchSymmetry: 4,
          tierCount: 4,
          canopyAspectRatio: 1.15,
          barkColour: [0.18, 0.14, 0.22],
          leafColours: [
            [0.72, 0.16, 0.44],
            [0.91, 0.38, 0.58],
          ],
          autumnColour: [0.95, 0.55, 0.12],
          duskGlowStrength: 0.9,
        },
      ],
    ]);

    const mutBuf = new Float32Array(MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS);
    const metaBuf = new Float32Array(MAX_TREE_SPECIES * SPECIES_FROND_META_FLOATS);
    packFloraGrammarPalette(species, grammars, mutBuf, metaBuf);

    // Slot 0 picks up the ring-seeded lantern-bough crimson-magenta spectrum and dusk glow.
    expect(mutBuf[0]).toBeCloseTo(0.18, 4);
    expect(mutBuf[4]).toBeCloseTo(0.72, 4);
    expect(mutBuf[8]).toBeCloseTo(0.91, 4);
    expect(mutBuf[12]).toBeCloseTo(0.95, 4);
    expect(metaBuf[0]).toBe(FROND_CARD_INDEX['orchid-spire-petal']);
    expect(metaBuf[1]).toBeCloseTo(
      CANOPY_ARCHETYPE_PROFILES['lantern-bough'].cutoutAlphaThreshold,
      4,
    );
    expect(metaBuf[2]).toBeCloseTo(
      CANOPY_ARCHETYPE_PROFILES['lantern-bough'].backlitTransmissionScale,
      4,
    );
    expect(metaBuf[3]).toBeCloseTo(
      0.9 * CANOPY_ARCHETYPE_PROFILES['lantern-bough'].duskGlowWeight,
      4,
    );

    // packSpeciesPalette & syncTreeSpeciesPalettes preserve defaults when null and apply grammars cleanly.
    const syncedDefault = new Float32Array(MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS);
    const syncedMeta = new Float32Array(MAX_TREE_SPECIES * SPECIES_FROND_META_FLOATS);
    syncTreeSpeciesPalettes(species, null, syncedDefault, syncedMeta);
    expect(syncedDefault).toEqual(refBuf);

    const directPal = new Float32Array(MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS);
    packSpeciesPalette(species, directPal, grammars);
    expect(directPal[4]).toBeCloseTo(0.72, 4);
    expect(directPal[8]).toBeCloseTo(0.91, 4);
  });

  it('TreePass.setFloraGrammars accepts ordered FloraGrammar arrays indexed by tree-only slot (#6342)', () => {
    const pass = new TreePass();
    const g0: FloraGrammarInput = {
      archetype: 'crystal-reed-cluster',
      frondCardId: 'turquoise-frond-fan',
      barkColour: [0.15, 0.22, 0.28],
      leafColours: [
        [0.12, 0.68, 0.62],
        [0.44, 0.88, 0.78],
      ],
      duskGlowStrength: 0.75,
    };
    const g1: FloraGrammarInput = {
      ...g0,
      archetype: 'lantern-bough',
      frondCardId: 'orchid-spire-petal',
    };
    const ground = plantSpecies().find((s) => s.kind === 'groundcover');
    const tree = plantSpecies().find((s) => s.kind === 'tree');
    if (ground && tree) {
      pass.setSpecies([
        { ...ground, id: 'ground-before-tree' },
        { ...tree, id: 'tree-zero' },
      ]);
    }
    pass.setFloraGrammars([g0, g1]);
    pass.setFloraGrammars([g0, g1]);
    pass.setFloraGrammars(null);
    pass.destroy();
  });
});
