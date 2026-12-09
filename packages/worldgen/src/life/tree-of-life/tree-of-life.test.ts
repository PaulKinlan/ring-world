import { provinceStyles, type TreeSpecies } from '@arcward/content';
import type { Rgb, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { Pcg32 } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { growTree } from '../shapes/grow.ts';
import { jitterRgb, mixRgb, rotateLinearHue } from './biosphere.ts';
import {
  DRIFTER_STRANGENESS_THRESHOLD,
  deriveLineage,
  deriveSpecies,
  generateBiosphere,
  generateTreeOfLife,
  gravityHeightScale,
  MAX_LINEAGES,
  MIN_LINEAGES,
  provinceAssemblage,
} from './index.ts';
import { deriveAllLineages } from './lineages.ts';
import { deriveTreeSpeciesBatch, sanitizeSlug } from './species.ts';

const ID_RE = /^[a-z][a-z0-9-]*$/;

function makeSpec(seed = 42n, preset = presets.small, over: Partial<RingSpec> = {}): RingSpec {
  return {
    ...ringSpecFromSeed(seed, `life-${seed}`, preset).spec,
    ...over,
  };
}

function rgbDist(a: Rgb, b: Rgb): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function luma(rgb: Rgb): number {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function fnv1aHex(text: string): string {
  let h = 0x811c_9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x0100_0193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function serializeDeterministic(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? `${v.toString()}n` : v));
}

describe('worldgen-tree-of-life', () => {
  it('is deterministic and supports order-independent lineage and species derivation', () => {
    for (const preset of [presets.small, presets.orbital, presets.great]) {
      const spec = makeSpec(101n, preset);
      const a = generateTreeOfLife(spec);
      const b = generateTreeOfLife(spec);
      expect(serializeDeterministic(a)).toBe(serializeDeterministic(b));

      const bio = generateBiosphere(spec);
      for (let i = a.lineages.length - 1; i >= 0; i--) {
        expect(deriveLineage(bio, i)).toEqual(a.lineages[i]);
      }
      for (const sp of a.species) {
        const lineage = deriveLineage(bio, sp.lineageIndex);
        const style = sp.styleId ? provinceStyles.find((s) => s.id === sp.styleId) : undefined;
        expect(deriveSpecies(bio, lineage, sp.variantIndex, style)).toEqual(sp);
      }
    }
  });

  it('handles open custom ringClass and starClass ids without branching on strings', () => {
    const base = makeSpec(77n);
    const custom: RingSpec = {
      ...base,
      ringClass: 'custom-halo',
      star: {
        ...base.star,
        starClass: 'custom-k',
      },
    };
    const treeA = generateTreeOfLife(base);
    const treeB = generateTreeOfLife(custom);
    expect(treeB.lineages.length).toBe(treeA.lineages.length);
    expect(treeB.biosphere.primaryLeafRgb).toEqual(treeA.biosphere.primaryLeafRgb);
  });

  it('scales trunk heights via Euler buckling (g / g0)^(-1/3) and validates gravity', () => {
    expect(gravityHeightScale(0.3)).toBeCloseTo(1.4938, 3);
    expect(gravityHeightScale(1.0)).toBe(1);
    expect(gravityHeightScale(1.5)).toBeCloseTo(0.8736, 3);
    for (const bad of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => gravityHeightScale(bad)).toThrow(RangeError);
    }

    const lowG = generateTreeOfLife(makeSpec(9n, presets.small, { gravityG: 0.3 }));
    const highG = generateTreeOfLife(makeSpec(9n, presets.small, { gravityG: 1.5 }));
    const meanMaxHeight = (trees: readonly TreeSpecies[]) =>
      trees.reduce((sum, t) => sum + t.heightM[1], 0) / trees.length;
    const lowTrees = lowG.flora.filter((p): p is TreeSpecies => p.kind === 'tree');
    const highTrees = highG.flora.filter((p): p is TreeSpecies => p.kind === 'tree');
    expect(meanMaxHeight(lowTrees)).toBeGreaterThan(meanMaxHeight(highTrees) * 1.4);
  });

  it('shifts foliage darker and less green-dominant under dim red stars than yellow stars', () => {
    const yellowStar: RingSpec['star'] = {
      starClass: 'yellow',
      luminositySun: 1.0,
      colorRGB: [1.0, 0.882, 0.828],
      angularRadiusRad: 0.00465,
    };
    const redStar: RingSpec['star'] = {
      starClass: 'red',
      luminositySun: 0.03,
      colorRGB: [1.0, 0.522, 0.195],
      angularRadiusRad: 0.012,
    };
    let yellowLuma = 0;
    let redLuma = 0;
    let yellowGreenShare = 0;
    let redGreenShare = 0;
    const seeds = 16;
    for (let s = 1; s <= seeds; s++) {
      const yBio = generateBiosphere(makeSpec(BigInt(s), presets.small, { star: yellowStar }), {
        strangenessOverride: 0.25,
      });
      const rBio = generateBiosphere(makeSpec(BigInt(s), presets.small, { star: redStar }), {
        strangenessOverride: 0.25,
      });
      yellowLuma += luma(yBio.primaryLeafRgb);
      redLuma += luma(rBio.primaryLeafRgb);
      yellowGreenShare +=
        yBio.primaryLeafRgb[1] /
        (yBio.primaryLeafRgb[0] + yBio.primaryLeafRgb[1] + yBio.primaryLeafRgb[2]);
      redGreenShare +=
        rBio.primaryLeafRgb[1] /
        (rBio.primaryLeafRgb[0] + rBio.primaryLeafRgb[1] + rBio.primaryLeafRgb[2]);
    }
    expect(redLuma / seeds).toBeLessThan(yellowLuma / seeds);
    expect(redGreenShare / seeds).toBeLessThan(yellowGreenShare / seeds);
  });

  it('enforces lineage forest invariants, drifter threshold, and sibling trait clustering', () => {
    for (let s = 1; s <= 12; s++) {
      const spec = makeSpec(BigInt(s * 17));
      const fam = generateTreeOfLife(spec, { strangenessOverride: 0.2 });
      const alien = generateTreeOfLife(spec, {
        strangenessOverride: DRIFTER_STRANGENESS_THRESHOLD,
      });
      expect(fam.biosphere.kingdoms).not.toContain('drifters');
      expect(alien.biosphere.kingdoms).toContain('drifters');

      for (const tree of [fam, alien]) {
        expect(tree.lineages.length).toBeGreaterThanOrEqual(MIN_LINEAGES);
        expect(tree.lineages.length).toBeLessThanOrEqual(MAX_LINEAGES);
        for (const lin of tree.lineages) {
          expect(lin.parentIndex === null || lin.parentIndex < lin.index).toBe(true);
        }
      }
    }

    // Sibling species within one lineage stay closer in linear colour than cross-lineage pairs.
    const tree = generateTreeOfLife(makeSpec(333n), { strangenessOverride: 0.6 });
    let intraSum = 0;
    let intraN = 0;
    let interSum = 0;
    let interN = 0;
    const baseSpecies = tree.species.filter((sp) => sp.styleId === null);
    for (let i = 0; i < baseSpecies.length; i++) {
      const a = baseSpecies[i];
      if (!a) continue;
      for (let j = i + 1; j < baseSpecies.length; j++) {
        const b = baseSpecies[j];
        if (!b) continue;
        const d = rgbDist(a.baseColour, b.baseColour);
        if (a.lineageIndex === b.lineageIndex) {
          intraSum += d;
          intraN++;
        } else {
          interSum += d;
          interN++;
        }
      }
    }
    expect(intraSum / intraN).toBeLessThan(interSum / interN);

    // Distinct seeds yield unrelated trees of life.
    const other = generateTreeOfLife(makeSpec(334n), { strangenessOverride: 0.6 });
    expect(other.lineages[0]?.nameSeed).not.toBe(tree.lineages[0]?.nameSeed);
  });

  it('emits valid PlantSpecies covering every province style and feeds cleanly into growTree', () => {
    const spec = makeSpec(55n, presets.orbital);
    const tree = generateTreeOfLife(spec);
    for (const plant of tree.flora) {
      expect(plant.id).toMatch(ID_RE);
      expect(plant.provinceStyles.length).toBeGreaterThan(0);
      expect(plant.materials.length).toBeGreaterThan(0);
      expect(plant.slopeMaxDeg).toBeGreaterThan(0);
      expect(plant.slopeMaxDeg).toBeLessThanOrEqual(90);
      expect(plant.waterAffinity).toBeGreaterThanOrEqual(-1);
      expect(plant.waterAffinity).toBeLessThanOrEqual(1);
      expect(plant.densityPerHa).toBeGreaterThan(0);
      expect(plant.clumping).toBeGreaterThanOrEqual(0);
      expect(plant.clumping).toBeLessThanOrEqual(1);
      expect(plant.heightM[0]).toBeGreaterThan(0);
      expect(plant.heightM[0]).toBeLessThanOrEqual(plant.heightM[1]);
      for (const rgb of [plant.barkColour, plant.leafColours[0], plant.leafColours[1]]) {
        for (const ch of rgb) {
          expect(Number.isFinite(ch)).toBe(true);
          expect(ch).toBeGreaterThanOrEqual(0);
          expect(ch).toBeLessThanOrEqual(1);
        }
      }
      if (plant.kind === 'tree') {
        expect(Number.isInteger(plant.shape.levels)).toBe(true);
        expect(plant.shape.levels).toBeGreaterThanOrEqual(2);
        expect(plant.shape.levels).toBeLessThanOrEqual(4);
        expect(plant.shape.leafDensity).toBeGreaterThan(0);
        expect(plant.shape.leafDensity).toBeLessThanOrEqual(1);
      } else {
        expect('shape' in plant).toBe(false);
      }
    }

    for (const style of provinceStyles) {
      expect(tree.flora.some((p) => p.kind === 'tree' && p.provinceStyles.includes(style.id))).toBe(
        true,
      );
      expect(
        tree.flora.some((p) => p.kind === 'groundcover' && p.provinceStyles.includes(style.id)),
      ).toBe(true);
    }

    const sampleTrees = tree.flora.filter((p): p is TreeSpecies => p.kind === 'tree').slice(0, 4);
    expect(sampleTrees.length).toBeGreaterThan(0);
    for (let i = 0; i < sampleTrees.length; i++) {
      const species = sampleTrees[i];
      if (!species) continue;
      const mesh = growTree(species, i, spec.seed, 0);
      expect(mesh.positions.length).toBeGreaterThan(0);
      expect(mesh.indices.length).toBeGreaterThan(0);
      expect(Number.isFinite(mesh.heightM) && mesh.heightM > 0).toBe(true);
      for (let p = 0; p < mesh.positions.length; p++) {
        expect(Number.isFinite(mesh.positions[p])).toBe(true);
      }
    }
  });

  it('produces normalized province assemblages with stronger monoculture skew on failing rings', () => {
    const style = provinceStyles[0];
    if (!style) throw new Error('expected at least one built-in provinceStyle');
    let weatheredHhi = 0;
    let failingHhi = 0;
    const runs = 16;
    for (let i = 1; i <= runs; i++) {
      const seed = BigInt(i * 31);
      const weathered = provinceAssemblage(
        generateTreeOfLife(makeSpec(seed, presets.small, { condition: 'weathered' })),
        style,
        seed,
      );
      const failing = provinceAssemblage(
        generateTreeOfLife(makeSpec(seed, presets.small, { condition: 'failing' })),
        style,
        seed,
      );
      for (const a of [weathered, failing]) {
        expect(a.members.length).toBeGreaterThan(0);
        expect(a.members.some((m) => m.role === 'producer')).toBe(true);
        const sum = a.members.reduce((acc, m) => acc + m.abundance, 0);
        expect(sum).toBeCloseTo(1, 12);
        for (const m of a.members) expect(m.abundance).toBeGreaterThan(0);
      }
      weatheredHhi += weathered.members.reduce((acc, m) => acc + m.abundance * m.abundance, 0);
      failingHhi += failing.members.reduce((acc, m) => acc + m.abundance * m.abundance, 0);
    }
    expect(failingHhi / runs).toBeGreaterThan(weatheredHhi / runs);
  });

  it('excludes flora incompatible with the requested style and reserves slots for available roles', () => {
    const builtInStyle = provinceStyles[0];
    if (!builtInStyle) throw new Error('expected at least one built-in provinceStyle');
    const customStyle = {
      ...builtInStyle,
      id: 'custom-basalt-shelf',
      name: 'Custom Basalt Shelf',
    };
    const spec = makeSpec(88n, presets.orbital, { condition: 'weathered' });
    const builtInTree = generateTreeOfLife(spec);
    const builtInById = new Map(builtInTree.species.map((s) => [s.id, s]));
    const builtInAsm = provinceAssemblage(builtInTree, builtInStyle, 88n);
    for (const m of builtInAsm.members) {
      const sp = builtInById.get(m.speciesId);
      if (sp?.plant) {
        expect(sp.plant.provinceStyles).toContain(builtInStyle.id);
      }
    }

    // Custom province style excludes base flora tagged only with built-in style ids.
    const customTree = generateTreeOfLife(spec, { provinceStyles: [customStyle] });
    const customById = new Map(customTree.species.map((s) => [s.id, s]));
    const customAsm = provinceAssemblage(customTree, customStyle, 88n);
    expect(customAsm.members.some((m) => customById.get(m.speciesId)?.plant !== undefined)).toBe(
      true,
    );
    for (const m of customAsm.members) {
      const sp = customById.get(m.speciesId);
      if (sp?.plant) {
        expect(sp.plant.provinceStyles).toContain(customStyle.id);
      }
    }

    // Even when > 12 high-fit producers match the style, weathered assemblages keep available non-producer roles.
    const sampleProducer = builtInTree.species.find(
      (s) => s.role === 'producer' && s.styleId === builtInStyle.id,
    );
    const sampleConsumer = builtInTree.species.find((s) => s.role !== 'producer');
    if (!sampleProducer || !sampleConsumer) {
      throw new Error('expected both producer and non-producer sample species');
    }
    const producerHeavyTree = {
      ...builtInTree,
      species: [
        ...Array.from({ length: 15 }, (_, idx) => ({
          ...sampleProducer,
          id: `prod-${idx}`,
        })),
        { ...sampleConsumer, id: 'cons-grazer', role: 'grazer' as const, styleId: null },
        { ...sampleConsumer, id: 'cons-predator', role: 'predator' as const, styleId: null },
      ],
    };
    const diverseAsm = provinceAssemblage(producerHeavyTree, builtInStyle, 99n);
    expect(diverseAsm.members).toHaveLength(12);
    const roles = new Set(diverseAsm.members.map((m) => m.role));
    expect(roles.has('producer')).toBe(true);
    expect(roles.has('grazer')).toBe(true);
    expect(roles.has('predator')).toBe(true);
  });

  it('produces finite normalized abundances even if a custom style carries non-finite metrics (#659)', () => {
    const builtInStyle = provinceStyles[0];
    if (!builtInStyle) throw new Error('expected at least one built-in provinceStyle');
    const spec = makeSpec(42n, presets.small, { condition: 'weathered' });
    const tree = generateTreeOfLife(spec);
    const badStyle = {
      ...builtInStyle,
      ridgeWeight: Number.NaN,
      heightAmplitudeM: Number.POSITIVE_INFINITY,
    };
    const asm = provinceAssemblage(tree, badStyle, 42n);
    expect(asm.members.length).toBeGreaterThan(0);
    const sum = asm.members.reduce((acc, m) => acc + m.abundance, 0);
    expect(sum).toBeCloseTo(1, 12);
    for (const m of asm.members) {
      expect(Number.isFinite(m.abundance) && m.abundance > 0).toBe(true);
    }
  });

  it('matches committed golden fingerprints across reference rings and stays far under budget', async () => {
    const fixtures = [
      {
        label: 'small-familiar',
        spec: makeSpec(1n, presets.small, { condition: 'weathered', gravityG: 1 }),
        s: 0.2,
      },
      {
        label: 'orbital-lowg',
        spec: makeSpec(2n, presets.orbital, { condition: 'pristine', gravityG: 0.3 }),
        s: 0.45,
      },
      {
        label: 'great-failing-alien',
        spec: makeSpec(3n, presets.great, { condition: 'failing', gravityG: 1.5 }),
        s: 0.85,
      },
    ];
    const hashes = Object.fromEntries(
      fixtures.map((f) => [
        f.label,
        fnv1aHex(serializeDeterministic(generateTreeOfLife(f.spec, { strangenessOverride: f.s }))),
      ]),
    );
    expect(hashes).toEqual({
      'small-familiar': '256bba90',
      'orbital-lowg': '5c2d06f6',
      'great-failing-alien': 'ff575ca4',
    });

    // Distinct high 32-bit provinceSeed values yield distinct assemblage seeds.
    const refTree = generateTreeOfLife(makeSpec(1n, presets.small));
    const refStyle = provinceStyles[0];
    if (!refStyle) throw new Error('expected at least one built-in provinceStyle');
    expect(provinceAssemblage(refTree, refStyle, 1n).seed).not.toBe(
      provinceAssemblage(refTree, refStyle, (1n << 40n) | 1n).seed,
    );

    const spec = makeSpec(42n, presets.orbital);
    for (let i = 0; i < 16; i++) generateTreeOfLife(spec);
    const batch = 50;
    let sink = 0;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) sink += generateTreeOfLife(spec).species.length;
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = m.ms / batch;
    const perCallNormMs = m.normalisedMs / batch;
    const budgetMs = 2.0;
    expect(sink).toBeGreaterThan(0);
    console.log(
      `worldgen-tree-of-life generateTreeOfLife=${perCallMs.toFixed(4)} ms (${perCallNormMs.toFixed(4)} ms norm, runner ${m.runnerFactor.toFixed(2)}, budget ${budgetMs} ms) hashes=${JSON.stringify(hashes)}`,
    );
    // Real budget is 2 ms; fail only at 10x per AGENTS.md rule 9.
    expect(perCallNormMs).toBeLessThan(budgetMs * 10);
  });

  it('guards non-finite style/star/light/oceanFraction inputs in generateBiosphere, deriveSpecies, and generateTreeOfLife (#911)', () => {
    const builtInStyle = provinceStyles[0];
    if (!builtInStyle) throw new Error('expected at least one built-in provinceStyle');
    const spec = makeSpec(42n, presets.small, { condition: 'weathered' });
    const bio = generateBiosphere(spec);
    const lineage = deriveLineage(bio, 0);
    const badStyle = {
      ...builtInStyle,
      ridgeWeight: Number.NaN,
      heightAmplitudeM: Number.POSITIVE_INFINITY,
      paletteOffsets: {
        ...builtInStyle.paletteOffsets,
        grass: [Number.NaN, 0.1, Number.NEGATIVE_INFINITY] as const,
      },
    };

    const derived = deriveSpecies(bio, lineage, 0, badStyle);
    const tree = generateTreeOfLife(spec, { provinceStyles: [badStyle] });
    for (const sp of [derived, ...tree.species]) {
      expect(Number.isFinite(sp.climateAffinity.temperature)).toBe(true);
      expect(Number.isFinite(sp.climateAffinity.moisture)).toBe(true);
      expect(Number.isFinite(sp.climateAffinity.ruggedness)).toBe(true);
      expect(Number.isFinite(sp.sizeRangeM[0]) && sp.sizeRangeM[0] > 0).toBe(true);
      expect(Number.isFinite(sp.sizeRangeM[1]) && sp.sizeRangeM[1] >= sp.sizeRangeM[0]).toBe(true);
      for (const ch of [...sp.baseColour, ...sp.accentColour]) {
        expect(Number.isFinite(ch)).toBe(true);
      }
      if (sp.plant) {
        expect(Number.isFinite(sp.plant.slopeMaxDeg) && sp.plant.slopeMaxDeg > 0).toBe(true);
        expect(Number.isFinite(sp.plant.altitudeM[0])).toBe(true);
        expect(Number.isFinite(sp.plant.altitudeM[1])).toBe(true);
        expect(Number.isFinite(sp.plant.waterAffinity)).toBe(true);
        expect(Number.isFinite(sp.plant.densityPerHa) && sp.plant.densityPerHa > 0).toBe(true);
      }
    }

    expect(() => generateBiosphere({ ...spec, oceanFraction: Number.NaN })).toThrow(RangeError);
    const artLight = ringSpecFromSeed(42n, 'life-art', {
      ...presets.small,
      light: 'artificial',
    }).spec.light;
    if (artLight.kind !== 'artificial') throw new Error('expected artificial light');
    const nonFiniteSpec: RingSpec = {
      ...spec,
      star: {
        ...spec.star,
        luminositySun: Number.NaN,
        colorRGB: [Number.NaN, 0.5, Number.POSITIVE_INFINITY],
      },
      light: {
        ...artLight,
        artificial: {
          ...artLight.artificial,
          dayLengthS: Number.NaN,
          condition: Number.NaN,
        },
      },
    };
    const safeBio = generateBiosphere(nonFiniteSpec);
    expect(Number.isFinite(safeBio.solarTracking)).toBe(true);
    for (const ch of [
      ...safeBio.primaryLeafRgb,
      ...safeBio.secondaryLeafRgb,
      ...safeBio.barkBaseRgb,
    ]) {
      expect(Number.isFinite(ch) && ch >= 0 && ch <= 1).toBe(true);
    }
  });

  it('guards malformed specs, NaN lineageCount recursion, empty landFlora, and NaN assemblage inputs (#1961)', () => {
    const builtInStyle = provinceStyles[0];
    if (!builtInStyle) throw new Error('expected at least one built-in provinceStyle');
    const spec = makeSpec(42n, presets.small, { condition: 'weathered' });
    const bio = generateBiosphere(spec);

    // 1. biosphere.ts: invalid spec/seed, unknown condition/light, missing star, non-finite RGB helpers
    expect(() => generateBiosphere(null as unknown as RingSpec)).toThrow(RangeError);
    expect(() => generateBiosphere({ ...spec, seed: 42 as unknown as bigint })).toThrow(RangeError);
    const malformedBio = generateBiosphere(
      {
        ...spec,
        condition: 'unknown-condition' as unknown as RingSpec['condition'],
        light: { kind: 'unknown-light' } as unknown as RingSpec['light'],
        star: null as unknown as RingSpec['star'],
      },
      null as unknown as Parameters<typeof generateBiosphere>[1],
    );
    expect(Number.isFinite(malformedBio.solarTracking)).toBe(true);
    expect(Number.isFinite(malformedBio.dominanceSkew)).toBe(true);
    for (const ch of [
      ...malformedBio.primaryLeafRgb,
      ...malformedBio.secondaryLeafRgb,
      ...malformedBio.barkBaseRgb,
    ]) {
      expect(Number.isFinite(ch)).toBe(true);
    }

    const helperRng = new Pcg32(99n);
    for (const rgb of [
      rotateLinearHue([Number.NaN, 0.5, Number.POSITIVE_INFINITY], Number.NaN, 0.9, 0.2),
      jitterRgb([Number.NaN, 0.3, 0.4], helperRng, Number.POSITIVE_INFINITY, 0.9, 0.2),
      mixRgb([Number.NaN, 0.2, 0.3], [0.4, Number.POSITIVE_INFINITY, 0.6], Number.NaN, 0.9, 0.2),
    ]) {
      for (const ch of rgb) expect(Number.isFinite(ch)).toBe(true);
    }

    // 2. lineages.ts: NaN/OOB lineageCount must throw RangeError (never infinite recursion / OOM)
    for (const badCount of [Number.NaN, 0, -3, 1.5, MAX_LINEAGES + 1]) {
      const badBio = { ...bio, lineageCount: badCount };
      expect(() => deriveAllLineages(badBio)).toThrow(RangeError);
      expect(() => deriveLineage(badBio, 0)).toThrow(RangeError);
    }
    const nonFiniteBio = {
      ...bio,
      strangeness: Number.NaN,
      aquaticFraction: Number.NaN,
      heightScale: Number.NaN,
      treeDepth: Number.NaN,
      kingdoms: [],
    };
    const safeLineages = deriveAllLineages(nonFiniteBio).lineages;
    expect(safeLineages.length).toBe(bio.lineageCount);
    for (const l of safeLineages) {
      expect(Number.isFinite(l.sizeRangeM[0]) && l.sizeRangeM[0] > 0).toBe(true);
      expect(Number.isFinite(l.sizeRangeM[1]) && l.sizeRangeM[1] >= l.sizeRangeM[0]).toBe(true);
      expect(Number.isFinite(l.limbCount)).toBe(true);
      for (const ch of [...l.baseColour, ...l.accentColour]) {
        expect(Number.isFinite(ch)).toBe(true);
      }
    }

    // 3. species.ts: empty landFlora batch crash, missing paletteOffsets, non-string slug, negative index, NaN plan
    expect(sanitizeSlug(null as unknown as string)).toBe('base');
    const emptyFloraBatch = deriveTreeSpeciesBatch(bio, safeLineages, [], [builtInStyle], false);
    expect(emptyFloraBatch.species.length).toBe(safeLineages.length * 2);

    const floraLineage = deriveLineage(bio, 0);
    const badLineage = {
      ...floraLineage,
      index: -5,
      sizeRangeM: [Number.NaN, Number.POSITIVE_INFINITY] as const,
      floraPlan: floraLineage.floraPlan
        ? {
            ...floraLineage.floraPlan,
            trunkTaper: Number.NaN,
            branchAngleDeg: [Number.NaN, Number.POSITIVE_INFINITY] as const,
            branchesPerNode: [Number.NaN, Number.NaN] as const,
            lengthRatio: Number.NaN,
            levels: Number.NaN,
            gravitropism: Number.NaN,
            leafSizeM: Number.NaN,
            leafDensity: Number.NaN,
          }
        : undefined,
    };
    const missingOffsetsStyle = {
      ...builtInStyle,
      paletteOffsets: undefined as unknown as (typeof builtInStyle)['paletteOffsets'],
    };
    const badDerived = deriveSpecies(bio, badLineage, 0, missingOffsetsStyle);
    expect(Number.isFinite(badDerived.sizeRangeM[0]) && badDerived.sizeRangeM[0] > 0).toBe(true);
    expect(Number.isFinite(badDerived.sizeRangeM[1])).toBe(true);
    if (badDerived.plant && badDerived.plant.kind === 'tree') {
      expect(Number.isFinite(badDerived.plant.shape.trunkTaper)).toBe(true);
      expect(Number.isFinite(badDerived.plant.shape.levels)).toBe(true);
    }
    expect(() => deriveSpecies(null as unknown as typeof bio, floraLineage, 0)).toThrow(RangeError);
    expect(() => deriveSpecies(bio, null as unknown as typeof floraLineage, 0)).toThrow(RangeError);

    // 4. assemblage.ts: invalid args, NaN ruggedness/dominanceSkew, missing plant.provinceStyles
    const tree = generateTreeOfLife(spec);
    expect(() => provinceAssemblage(null as unknown as typeof tree, builtInStyle, 1n)).toThrow(
      RangeError,
    );
    expect(() => provinceAssemblage(tree, null as unknown as typeof builtInStyle, 1n)).toThrow(
      RangeError,
    );
    expect(() => provinceAssemblage(tree, builtInStyle, 1 as unknown as bigint)).toThrow(
      RangeError,
    );

    const corruptedTree = {
      ...tree,
      biosphere: { ...tree.biosphere, dominanceSkew: Number.NaN },
      species: tree.species.map((sp, i) => ({
        ...sp,
        climateAffinity:
          i % 2 === 0 ? { ...sp.climateAffinity, ruggedness: Number.NaN } : sp.climateAffinity,
        plant: sp.plant
          ? {
              ...sp.plant,
              provinceStyles:
                i === 0
                  ? (undefined as unknown as typeof sp.plant.provinceStyles)
                  : sp.plant.provinceStyles,
            }
          : undefined,
      })),
    };
    const asm = provinceAssemblage(corruptedTree, builtInStyle, 77n);
    expect(asm.members.length).toBeGreaterThan(0);
    let sum = 0;
    for (const m of asm.members) {
      expect(Number.isFinite(m.abundance) && m.abundance > 0).toBe(true);
      sum += m.abundance;
    }
    expect(sum).toBeCloseTo(1, 5);
  });
});
