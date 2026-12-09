import { describe, expect, it } from 'vitest';
import {
  formatIssues,
  materials,
  type PlantCrown,
  type PlantLeaf,
  type PlantSpecies,
  plantSpecies,
  plantSpeciesFor,
  provinceStyles,
} from '../index.ts';
import { assertSupported } from '../schema-check.ts';
import {
  loadedPlantSpecies,
  loadPlantSpecies,
  PLANT_SPECIES_SCHEMA,
  validatePlantSpecies,
} from './index.ts';

const refs = { provinceStyles, materials };

describe('plant species schema and shipped files', () => {
  it('uses only JSON Schema keywords supported by schema-check.ts', () => {
    expect(() => assertSupported(PLANT_SPECIES_SCHEMA)).not.toThrow();
  });

  it('passes schema and cross-file validation for every shipped species file', () => {
    const issues = validatePlantSpecies(loadedPlantSpecies, refs);
    expect(formatIssues(issues)).toBe('');
  });

  it('includes prototype tree and ground-cover counts with wide shape variety', () => {
    const all = plantSpecies();
    const trees = all.filter((s) => s.kind === 'tree');
    const covers = all.filter((s) => s.kind === 'groundcover');
    expect(trees.length).toBeGreaterThanOrEqual(8);
    expect(covers.length).toBeGreaterThanOrEqual(4);

    // Every crown shape and leaf primitive should be exercised across the prototype trees.
    const crowns = new Set<PlantCrown>(trees.map((t) => t.shape.crown));
    const leaves = new Set<PlantLeaf>(trees.map((t) => t.shape.leaf));
    expect([...crowns].sort()).toEqual(['column', 'cone', 'round', 'umbrella', 'weeping']);
    expect([...leaves].sort()).toEqual(['card', 'frond', 'needle']);

    // Every tree species stays within sensible density (< 625 cells/ha on a 4 m grid)
    // and keeps branching manageable for worldgen-tree-shapes' 6,000-triangle LOD0 cap;
    // groundcover stays within 40,000 cells/ha on a 0.5 m grid.
    for (const t of trees) {
      expect(t.densityPerHa, t.id).toBeLessThan(625);
      expect(t.shape.branchesPerNode[1] ** (t.shape.levels - 1), t.id).toBeLessThanOrEqual(64);
      expect(t.materials, t.id).not.toContain('water');
      expect(t.materials, t.id).not.toContain('foundation');
    }
    for (const g of covers) {
      expect(g.densityPerHa, g.id).toBeLessThan(40000);
      expect(g.materials, g.id).not.toContain('water');
      expect(g.materials, g.id).not.toContain('foundation');
    }
  });

  it('keeps list order strictly sorted by ASCII id and stable across calls', () => {
    const first = plantSpecies();
    const second = plantSpecies();
    expect(second).toBe(first);
    const ids = first.map((s) => s.id);
    const sorted = [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(ids).toEqual(sorted);
  });

  it('gives every province style at least two trees and one ground cover via plantSpeciesFor', () => {
    const all = plantSpecies();
    const validStyleIds = new Set(provinceStyles.map((p) => p.id));
    const validMaterialKeys = new Set(materials.map((m) => m.key));

    for (const sp of all) {
      for (const styleId of sp.provinceStyles) {
        expect(validStyleIds.has(styleId), `${sp.id}: unknown style ${styleId}`).toBe(true);
      }
      for (const mat of sp.materials) {
        expect(validMaterialKeys.has(mat), `${sp.id}: unknown material ${mat}`).toBe(true);
      }
    }

    for (const ps of provinceStyles) {
      const indices = plantSpeciesFor(ps.id);
      expect(indices.length, ps.id).toBeGreaterThanOrEqual(3);
      // Indices must be strictly increasing valid indices into plantSpecies().
      for (let i = 0; i < indices.length; i++) {
        const idx = indices[i] as number;
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(all.length);
        if (i > 0) expect(idx).toBeGreaterThan(indices[i - 1] as number);
        expect(all[idx]?.provinceStyles).toContain(ps.id);
      }
      const matched = indices.map((i) => all[i] as PlantSpecies);
      const treeCount = matched.filter((s) => s.kind === 'tree').length;
      const coverCount = matched.filter((s) => s.kind === 'groundcover').length;
      expect(treeCount, `${ps.id} trees`).toBeGreaterThanOrEqual(2);
      expect(coverCount, `${ps.id} groundcover`).toBeGreaterThanOrEqual(1);
    }

    // Unknown or prototype-named province styles return an empty list rather than throwing.
    expect(plantSpeciesFor('nonexistent-province')).toEqual([]);
    expect(plantSpeciesFor('constructor')).toEqual([]);
    expect(plantSpeciesFor('toString')).toEqual([]);
  });
});

describe('plant species folder-scan loader and validation rules', () => {
  const sampleTree = (): Record<string, unknown> => ({
    $schema: '../../schemas/plant-species.json',
    id: 'test-tree',
    name: 'Test Tree',
    kind: 'tree',
    provinceStyles: ['redwold'],
    materials: ['grass'],
    slopeMaxDeg: 30,
    altitudeM: [5, 400],
    waterAffinity: 0.1,
    densityPerHa: 80,
    clumping: 0.4,
    heightM: [8, 16],
    barkColour: [0.2, 0.1, 0.08],
    leafColours: [
      [0.6, 0.1, 0.2],
      [0.9, 0.3, 0.4],
    ],
    shape: {
      trunkTaper: 0.65,
      branchAngleDeg: [25, 45],
      branchesPerNode: [2, 3],
      lengthRatio: 0.7,
      levels: 3,
      gravitropism: 0.1,
      crown: 'round',
      leaf: 'card',
      leafSizeM: 1.0,
      leafDensity: 0.8,
    },
  });

  const sampleCover = (): Record<string, unknown> => ({
    $schema: '../../schemas/plant-species.json',
    id: 'test-cover',
    name: 'Test Cover',
    kind: 'groundcover',
    provinceStyles: ['redwold'],
    materials: ['grass'],
    slopeMaxDeg: 30,
    altitudeM: [0, 300],
    waterAffinity: 0.2,
    densityPerHa: 12000,
    clumping: 0.5,
    heightM: [0.2, 0.6],
    barkColour: [0.15, 0.2, 0.08],
    leafColours: [
      [0.2, 0.7, 0.1],
      [0.8, 0.2, 0.8],
    ],
  });

  it('picks up a new species file with no code change and keeps sorted order', () => {
    const extraTree = { ...sampleTree(), id: 'a-first-tree' };
    const loaded = loadPlantSpecies({
      ...import.meta.glob('./plant-species/*.json', { eager: true }),
      './plant-species/a-first-tree.json': extraTree,
    });
    expect(loaded.species[0]?.id).toBe('a-first-tree');
    expect(loaded.byProvinceStyle.get('redwold')?.[0]).toBe(0);
    expect(formatIssues(validatePlantSpecies(loaded, refs))).toBe('');
  });

  it('reports non-object roots cleanly instead of throwing', () => {
    const loaded = loadPlantSpecies({ './plant-species/empty.json': null });
    expect(formatIssues(validatePlantSpecies(loaded, refs))).toContain(
      'empty.json: /: expected an object',
    );
  });

  it('rejects schema violations with file and property path', () => {
    const bad = {
      ...sampleTree(),
      id: 'Bad_Id',
      densityPerHa: 0,
      leafColours: [
        [1.2, 0, 0],
        [0.5, 0.5, 0.5],
      ],
      unknownField: true,
    };
    const loaded = loadPlantSpecies({ './plant-species/Bad_Id.json': bad });
    const text = formatIssues(validatePlantSpecies(loaded, refs));
    expect(text).toContain('Bad_Id.json: /id: "Bad_Id" does not match');
    expect(text).toContain('Bad_Id.json: /densityPerHa: 0 must be greater than 0');
    expect(text).toContain('Bad_Id.json: /leafColours/0/0: 1.2 is above the maximum 1');
    expect(text).toContain('Bad_Id.json: /: unknown property "unknownField"');
  });

  it('enforces tree shape presence, groundcover shape absence, filename match, ranges, and refs', () => {
    const treeWithoutShape = sampleTree();
    delete treeWithoutShape.shape;

    const coverWithShape = { ...sampleCover(), shape: sampleTree().shape };

    const badRefsAndRanges = {
      ...sampleTree(),
      id: 'wrong-name',
      provinceStyles: ['missing-style', 'missing-style'],
      materials: ['unobtainium'],
      altitudeM: [500, 100],
      heightM: [20, 10],
      shape: {
        ...(sampleTree().shape as Record<string, unknown>),
        branchAngleDeg: [60, 20],
        branchesPerNode: [4, 2],
        lengthRatio: 1,
      },
    };

    const loaded = loadPlantSpecies({
      './plant-species/test-tree.json': treeWithoutShape,
      './plant-species/test-cover.json': coverWithShape,
      './plant-species/actual-file.json': badRefsAndRanges,
    });
    const text = formatIssues(validatePlantSpecies(loaded, refs));
    expect(text).toContain('test-tree.json: tree species requires a shape block');
    expect(text).toContain('test-cover.json: groundcover species must not define shape');
    expect(text).toContain('actual-file.json: file name must be "wrong-name.json"');
    expect(text).toContain('actual-file.json: altitudeM is [min, max] but min > max');
    expect(text).toContain('actual-file.json: heightM is [min, max] but min > max');
    expect(text).toContain('actual-file.json: shape.branchAngleDeg is [min, max] but min > max');
    expect(text).toContain('actual-file.json: shape.branchesPerNode is [min, max] but min > max');
    expect(text).toContain('actual-file.json: shape.lengthRatio must be less than 1');
    expect(text).toContain('actual-file.json: provinceStyles: duplicate "missing-style"');
    expect(text).toContain(
      'actual-file.json: provinceStyles: unknown province style "missing-style"',
    );
    expect(text).toContain('actual-file.json: materials: unknown material "unobtainium"');
  });

  it('rejects duplicate ids and missing province-style coverage', () => {
    const oneTree = sampleTree();
    const dupTree = { ...sampleTree() };
    const loaded = loadPlantSpecies({
      './plant-species/test-tree.json': oneTree,
      './plant-species/dup-tree.json': dupTree,
    });
    const text = formatIssues(validatePlantSpecies(loaded, refs));
    expect(text).toContain('id "test-tree" is already used');
    expect(text).toContain('province style "redwold" needs at least 1 groundcover species');
    expect(text).toContain('province style "bloom-downs" needs at least 2 tree species');
  });

  it('handles malformed null refs and empty-filename duplicate ids without throwing (#1977)', () => {
    const malformedRefs = {
      provinceStyles: [null as unknown as { id: string }, ...provinceStyles],
      materials: [null as unknown as { key: string }, ...materials],
    };
    expect(() => validatePlantSpecies(loadedPlantSpecies, malformedRefs)).not.toThrow();
    expect(validatePlantSpecies(loadedPlantSpecies, malformedRefs)).toEqual([]);

    const dup = loadPlantSpecies({
      '': sampleTree(),
      './plant-species/test-tree.json': sampleTree(),
    });
    expect(formatIssues(validatePlantSpecies(dup, refs))).toMatch(/id "test-tree" is already used/);
    expect(loadPlantSpecies(null as never).species).toEqual([]);
    expect(validatePlantSpecies(null as never, refs).length).toBeGreaterThan(0);
    expect(() => validatePlantSpecies(loadedPlantSpecies, null as never)).not.toThrow();
  });
});
