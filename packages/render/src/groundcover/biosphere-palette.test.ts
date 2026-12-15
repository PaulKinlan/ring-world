import { describe, expect, it } from 'vitest';
import {
  applyBiospherePaletteToSpecies,
  type GroundCoverFloraGrammarInput,
  type GroundCoverMutationInput,
  resolveBiosphereGroundCoverSpecies,
} from './biosphere-palette.ts';
import { GroundCoverPass } from './pass.ts';
import { resolveGroundCoverSpecies } from './species.ts';

describe('groundcover biosphere palette harmonization (#6609)', () => {
  it('returns the canonical species array reference unchanged when no grammars or mutation are active', () => {
    const canonical = resolveGroundCoverSpecies();
    expect(applyBiospherePaletteToSpecies(canonical, null, null)).toBe(canonical);
    expect(applyBiospherePaletteToSpecies(canonical, [], undefined)).toBe(canonical);
    expect(resolveBiosphereGroundCoverSpecies(undefined, canonical, null)).toEqual(canonical);
  });

  it('harmonizes grass, fern, and wildflower pigments to alien star-spectrum FloraGrammars', () => {
    const canonical = resolveGroundCoverSpecies();
    const redDwarfGrammars: GroundCoverFloraGrammarInput[] = [
      {
        barkColour: [0.18, 0.1, 0.14],
        leafColours: [
          [0.54, 0.12, 0.22],
          [0.72, 0.2, 0.34],
        ],
        autumnColour: [0.85, 0.38, 0.2],
        duskGlowRgb: [0.88, 0.24, 0.64],
      },
    ];
    const whiteStarGrammars: GroundCoverFloraGrammarInput[] = [
      {
        barkColour: [0.16, 0.2, 0.24],
        leafColours: [
          [0.08, 0.44, 0.56],
          [0.18, 0.64, 0.72],
        ],
        autumnColour: [0.36, 0.78, 0.88],
      },
    ];
    const mutation: GroundCoverMutationInput = {
      paletteOffsetDelta: [0.06, -0.04, 0.05],
    };

    const redSpecies = applyBiospherePaletteToSpecies(canonical, redDwarfGrammars, mutation);
    const whiteSpecies = applyBiospherePaletteToSpecies(canonical, whiteStarGrammars, null);

    expect(redSpecies).toHaveLength(canonical.length);
    expect(whiteSpecies).toHaveLength(canonical.length);

    // Ecological parameters stay untouched while leaf pigments shift cleanly toward ring star spectrum.
    for (let i = 0; i < canonical.length; i++) {
      const base = canonical[i];
      const red = redSpecies[i];
      const white = whiteSpecies[i];
      expect(base && red && white).toBeTruthy();
      if (!base || !red || !white) continue;
      expect(red.id).toBe(base.id);
      expect(red.densityPerHa).toBe(base.densityPerHa);
      expect(red.heightM).toEqual(base.heightM);
      expect(red.leafColours[0][0]).toBeGreaterThan(white.leafColours[0][0]);
      expect(white.leafColours[0][2]).toBeGreaterThan(red.leafColours[0][2]);
      for (const ch of [...red.barkColour, ...red.leafColours[0], ...red.leafColours[1]]) {
        expect(Number.isFinite(ch)).toBe(true);
        expect(ch).toBeGreaterThanOrEqual(0.015);
        expect(ch).toBeLessThanOrEqual(0.92);
      }
    }

    // Wildflower bloom species pulls its petal accent from duskGlowRgb / autumnColour.
    const redBloom = redSpecies.find((s) => s.id === 'meadow-bloom');
    const whiteBloom = whiteSpecies.find((s) => s.id === 'meadow-bloom');
    expect(redBloom).toBeDefined();
    expect(whiteBloom).toBeDefined();
    expect(redBloom?.leafColours[1][0] ?? 0).toBeGreaterThan(whiteBloom?.leafColours[1][0] ?? 1);
  });

  it('guards against non-finite grammar and mutation channels without leaking NaN', () => {
    const canonical = resolveGroundCoverSpecies();
    const badGrammars: GroundCoverFloraGrammarInput[] = [
      {
        barkColour: [Number.NaN, Number.POSITIVE_INFINITY, -5],
        leafColours: [
          [Number.NaN, 2.5, -1],
          [0.4, Number.NEGATIVE_INFINITY, 0.5],
        ],
      },
    ];
    const badMutation: GroundCoverMutationInput = {
      paletteOffsetDelta: [Number.NaN, 10, -10],
    };
    const out = applyBiospherePaletteToSpecies(canonical, badGrammars, badMutation);
    for (const sp of out) {
      for (const ch of [...sp.barkColour, ...sp.leafColours[0], ...sp.leafColours[1]]) {
        expect(Number.isFinite(ch)).toBe(true);
        expect(ch).toBeGreaterThanOrEqual(0.015);
        expect(ch).toBeLessThanOrEqual(0.92);
      }
    }
  });

  it('GroundCoverPass.setBiospherePalette updates static species uniforms and resets cleanly on null', () => {
    const pass = new GroundCoverPass();
    pass.setBiospherePalette(
      [
        {
          barkColour: [0.22, 0.12, 0.16],
          leafColours: [
            [0.52, 0.14, 0.24],
            [0.74, 0.22, 0.36],
          ],
        },
      ],
      { paletteOffsetDelta: [0.05, -0.02, 0.04] },
      'bloom-downs',
    );
    pass.setProvinceStyle('bloom-downs');
    pass.setBiospherePalette(null, null, undefined);
    pass.destroy();
  });
});
