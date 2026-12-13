import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { generateTreeOfLife } from '../life/tree-of-life/index.ts';
import {
  type DeriveMorphologyInput,
  deriveMorphologyGenome,
  generateFaunaCatalog,
} from './public.ts';

const spec = ringSpecFromName('morphology', presets.orbital).spec;
const tree = generateTreeOfLife(spec);
const catalog = generateFaunaCatalog(spec);
const inputs: DeriveMorphologyInput[] = catalog.species.map((fauna) => ({
  spec,
  biosphere: tree.biosphere,
  fauna,
  lineage:
    fauna.bodyPlan === 'construct'
      ? undefined
      : tree.lineages.find((l) => l.index === fauna.lineageId),
  species: tree.species.find((s) => s.id === fauna.ecologySpeciesId),
}));

function inputFor(plan: 'grazer' | 'glider' | 'shoaler') {
  const input = inputs.find((i) => i.fauna.bodyPlan === plan);
  if (!input) throw new Error(`Missing ${plan}`);
  return input;
}

describe('morphology genome', () => {
  it('reconstructs the catalog without consuming its RNG, including ensured clades and constructs', () => {
    expect(inputs.map(deriveMorphologyGenome)).toEqual(catalog.species.map((s) => s.morphology));
  });

  it('grows longer, thinner legs and a narrower pelvis in weak gravity', () => {
    const build = (gravityG: number) =>
      deriveMorphologyGenome({ ...inputFor('grazer'), spec: { ...spec, gravityG } });
    const low = build(0.3);
    const high = build(1.6);
    expect(low.limbTopology.legStance).toBe('digitigrade');
    expect(high.limbTopology.legStance).toBe('columnar');
    expect(low.limbTopology.upperRatio).toBeGreaterThan(high.limbTopology.upperRatio);
    expect(low.limbTopology.lowerRatio).toBeGreaterThan(high.limbTopology.lowerRatio);
    expect(low.limbTopology.limbThickness).toBeLessThan(high.limbTopology.limbThickness);
    expect(low.spineProfile.pelvisWidth).toBeLessThan(high.spineProfile.pelvisWidth);
    expect(low.genomeHash).not.toBe(high.genomeHash);
  });

  it.each(['glider', 'shoaler'] as const)(
    'couples %s foil geometry to wing loading, with density limits',
    (plan) => {
      const foil = (density: number, gravityG = 1) =>
        deriveMorphologyGenome({
          ...inputFor(plan),
          spec: { ...spec, gravityG, atmosphere: { ...spec.atmosphere, density } },
        }).wingOrFin;
      const thin = foil(0.4);
      const dense = foil(2);
      expect(thin.aspectRatio).toBeGreaterThan(dense.aspectRatio);
      expect(thin.spanRatio).toBeGreaterThan(dense.spanRatio);
      expect(thin.sweepDeg).not.toBe(dense.sweepDeg);
      expect(thin.dihedralDeg).not.toBe(dense.dihedralDeg);
      expect(foil(1, 1.5).aspectRatio).toBeGreaterThan(foil(1, 0.3).aspectRatio);
      expect(foil(0)).toEqual(foil(0.25));
      expect(foil(10)).toEqual(foil(3));
    },
  );

  it('boosts eyes and glow for sudden dusk and dark activity; spectrum tints emission', () => {
    const input = inputFor('grazer');
    const build = (
      activityCycle: 'diurnal' | 'crepuscular' | 'nocturnal',
      duskResponse: 'sharp' | 'gradual',
    ) =>
      deriveMorphologyGenome({
        ...input,
        fauna: { ...input.fauna, activityCycle },
        biosphere: { ...tree.biosphere, duskResponse },
      });
    const day = build('diurnal', 'gradual');
    const sharp = build('diurnal', 'sharp');
    expect(sharp.headProfile.eyeSize).toBeGreaterThan(day.headProfile.eyeSize);
    expect(sharp.surfaceMaterial.biolumIntensity).toBeGreaterThan(
      day.surfaceMaterial.biolumIntensity,
    );
    for (const cycle of ['crepuscular', 'nocturnal'] as const) {
      const night = build(cycle, 'sharp');
      expect(night.headProfile.eyeSize).toBeGreaterThan(sharp.headProfile.eyeSize);
      expect(night.surfaceMaterial.biolumIntensity).toBeGreaterThan(
        sharp.surfaceMaterial.biolumIntensity,
      );
    }
    const red = deriveMorphologyGenome({
      ...input,
      spec: { ...spec, star: { ...spec.star, colorRGB: [1, 0.3, 0.1] } },
    });
    expect(red.surfaceMaterial.biolumRgb).not.toEqual(
      deriveMorphologyGenome(input).surfaceMaterial.biolumRgb,
    );
  });

  it('keeps anatomy bounded and unique across rings and gates exotic traits by strangeness', () => {
    const hashes = new Set<number>();
    const eyes = new Set<number>();
    const ornaments = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const ring = ringSpecFromName(`morph-${i}`, presets.small).spec;
      for (const strangenessOverride of [0.1, 0.9]) {
        for (const sp of generateFaunaCatalog(ring, { strangenessOverride }).species) {
          const m = sp.morphology;
          expect(m.genomeHash).toBe(m.genomeHash >>> 0);
          expect(m.genomeHash).not.toBe(0);
          expect(hashes.has(m.genomeHash)).toBe(false);
          hashes.add(m.genomeHash);
          expect(m.bodyPlan).toBe(sp.bodyPlan);
          expect(m.limbTopology.limbPairs * 2).toBe(sp.limbCount);
          expect(m.spineProfile.stationLengths.every((n) => n > 0 && n < 1)).toBe(true);
          expect(m.spineProfile.stationLengths.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
          expect(m.dorsalOrnament.segmentCount).toBeGreaterThanOrEqual(0);
          expect(m.dorsalOrnament.segmentCount).toBeLessThanOrEqual(8);
          expect(m.surfaceMaterial.surface).toBe(sp.surface);
          expect(m.surfaceMaterial.biolumIntensity).toBeGreaterThanOrEqual(0);
          expect(m.surfaceMaterial.biolumIntensity).toBeLessThanOrEqual(1);
          expect(m.surfaceMaterial.biolumRgb.every((c) => c >= 0.02 && c <= 0.95)).toBe(true);
          expect(JSON.stringify(m)).not.toContain('null'); // Non-finite numbers serialize as null.
          if (sp.bodyPlan === 'construct') expect(m.limbTopology.legStance).toBe('hover-strut');
          if (sp.bodyPlan === 'shoaler') expect(m.limbTopology.legStance).toBe('fin');
          if (strangenessOverride < 0.35) {
            expect(m.headProfile.eyeCount).toBe(2);
            expect(m.spineProfile.tailTipKind).not.toBe('bifurcated');
            expect(m.wingOrFin.kind).not.toBe('double-vane');
          } else {
            eyes.add(m.headProfile.eyeCount);
            ornaments.add(m.dorsalOrnament.kind);
          }
        }
      }
    }
    expect(hashes.size).toBeGreaterThan(200);
    expect(eyes).toContain(4);
    expect(eyes).toContain(6);
    expect(ornaments).toContain('sail-fin');
    expect(ornaments).toContain('shell-carapace');
  });

  it('measures genome cost separately from full catalog construction', async () => {
    const result = await measureBudget(
      () => {
        for (const input of inputs) deriveMorphologyGenome(input);
      },
      { warmups: 5, rounds: 10, pauseMs: 5 },
    );
    console.log(
      `[morphology] ${inputs.length} genomes: ${result.ms.toFixed(4)} ms/ring, ${(result.ms / inputs.length).toFixed(5)} ms/species`,
    );
    // Real budgets 0.05 ms/species and 1 ms/ring; 10x shared-runner safety margin.
    expect(result.normalisedMs / inputs.length).toBeLessThan(0.5);
    expect(result.normalisedMs).toBeLessThan(10);
  });
});
