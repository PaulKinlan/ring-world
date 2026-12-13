import { plantSpecies, type TreeSpecies } from '@arcward/content';
import { TREE_VARIANTS, type TreeMesh } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { deriveSeed, seedFromName } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import {
  ALIEN_CANOPY_ARCHETYPES,
  type AlienCanopyArchetype,
  type FloraGrammar,
  FROND_CARD_IDS,
  type FrondCardId,
} from '../tree-of-life/flora-grammar.ts';
import { growAlienCanopyMesh } from './alien-canopies.ts';
import { frondCardIndexFor } from './foliage.ts';
import { fingerprintTreeMesh } from './golden-cases.ts';
import { growTree } from './grow.ts';

const MAX_ALIEN_LOD0_TRIS = 1400;
const MAX_ALIEN_LOD1_TRIS = 320;
// Budget is <= 12 ms per variant; 10x test guard per AGENTS.md Rule 9.
const VARIANT_TIME_GUARD_MS = 120;

const DEFAULT_FROND_FOR: Record<AlienCanopyArchetype, FrondCardId> = {
  'ribbed-dome': 'crimson-dome-frond',
  'spiral-spire': 'orchid-spire-petal',
  'lantern-bough': 'mirror-willow-ribbon',
  'terraced-fungal-shelf': 'crimson-dome-frond',
  'crystal-reed-cluster': 'turquoise-frond-fan',
};

function makeGrammar(archetype: AlienCanopyArchetype): FloraGrammar {
  return {
    archetype,
    frondCardId: DEFAULT_FROND_FOR[archetype],
    trunkTwistRadPerM: archetype === 'spiral-spire' ? 0.55 : 0.08,
    phyllotaxisDeg: archetype === 'spiral-spire' ? 137.5 : 108,
    branchSymmetry: archetype === 'spiral-spire' ? 'spiral' : 'radial',
    tierCount: 4,
    canopyAspectRatio:
      archetype === 'ribbed-dome'
        ? 1.4
        : archetype === 'spiral-spire'
          ? 0.45
          : archetype === 'lantern-bough'
            ? 1.25
            : archetype === 'terraced-fungal-shelf'
              ? 1.15
              : 0.65,
    gravityScale: 1.0,
    leafColours: [
      [0.58, 0.16, 0.18],
      [0.74, 0.34, 0.22],
    ],
    barkColour: [0.22, 0.15, 0.14],
    autumnColour: [0.76, 0.46, 0.12],
    ...(archetype === 'lantern-bough'
      ? { duskGlowRgb: [0.35, 0.88, 0.78] as const, duskGlowStrength: 0.72 }
      : {}),
  };
}

function assertValidAlienMesh(mesh: TreeMesh, species: TreeSpecies, label: string): void {
  const vCount = mesh.positions.length / 3;
  expect(Number.isInteger(vCount), `${label} integer vertex count`).toBe(true);
  expect(vCount, `${label} vertex count`).toBeGreaterThan(24);
  expect(mesh.normals.length, `${label} normals length`).toBe(vCount * 3);
  expect(mesh.attrs.length, `${label} attrs length`).toBe(vCount * 2);

  const [lod0, lod1] = mesh.lods;
  expect(lod0.first, `${label} lod0.first`).toBe(0);
  expect(lod0.count % 3, `${label} lod0 tri multiple`).toBe(0);
  expect(lod1.first, `${label} lod1.first`).toBe(lod0.count);
  expect(lod1.count % 3, `${label} lod1 tri multiple`).toBe(0);
  expect(lod0.count + lod1.count, `${label} index length`).toBe(mesh.indices.length);

  const lod0Tris = lod0.count / 3;
  const lod1Tris = lod1.count / 3;
  expect(lod0Tris, `${label} lod0 tris > 20`).toBeGreaterThan(20);
  expect(lod0Tris, `${label} lod0 tris <= ${MAX_ALIEN_LOD0_TRIS}`).toBeLessThanOrEqual(
    MAX_ALIEN_LOD0_TRIS,
  );
  expect(lod1Tris, `${label} lod1 tris > 8`).toBeGreaterThan(8);
  expect(lod1Tris, `${label} lod1 tris <= ${MAX_ALIEN_LOD1_TRIS}`).toBeLessThanOrEqual(
    MAX_ALIEN_LOD1_TRIS,
  );
  expect(lod1Tris, `${label} lod1 < lod0`).toBeLessThan(lod0Tris);

  let hasBark = false;
  let hasLeaf = false;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < vCount; i++) {
    const px = mesh.positions[i * 3] as number;
    const py = mesh.positions[i * 3 + 1] as number;
    const pz = mesh.positions[i * 3 + 2] as number;
    expect(
      Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz),
      `${label} finite pos`,
    ).toBe(true);
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;

    const nx = mesh.normals[i * 3] as number;
    const ny = mesh.normals[i * 3 + 1] as number;
    const nz = mesh.normals[i * 3 + 2] as number;
    const nLen = Math.hypot(nx, ny, nz);
    expect(nLen, `${label} unit normal`).toBeGreaterThan(0.95);
    expect(nLen, `${label} unit normal`).toBeLessThan(1.05);

    const kind = mesh.attrs[i * 2] as number;
    const sway = mesh.attrs[i * 2 + 1] as number;
    expect(kind === 0 || kind === 1, `${label} valid attr kind`).toBe(true);
    expect(sway, `${label} sway >= 0`).toBeGreaterThanOrEqual(0);
    expect(sway, `${label} sway <= 1`).toBeLessThanOrEqual(1);
    if (kind === 0) hasBark = true;
    if (kind === 1) hasLeaf = true;
  }

  for (let t = 0; t < mesh.indices.length; t++) {
    const idx = mesh.indices[t] as number;
    expect(idx, `${label} index in range`).toBeLessThan(vCount);
  }

  expect(hasBark, `${label} has bark`).toBe(true);
  expect(hasLeaf, `${label} has leaf`).toBe(true);
  // Subterranean root skirt must embed strictly below y = 0.
  expect(minY, `${label} grounded root skirt`).toBeLessThan(-0.2);
  expect(mesh.heightM, `${label} heightM >= min`).toBeGreaterThanOrEqual(species.heightM[0] * 0.99);
  expect(mesh.heightM, `${label} heightM <= max`).toBeLessThanOrEqual(species.heightM[1] * 1.01);
  expect(mesh.heightM, `${label} heightM matches maxY`).toBeCloseTo(maxY, 3);
  expect(mesh.radiusM, `${label} positive radius`).toBeGreaterThan(0.4);
}

describe('alien-canopies (worldgen-flora-and-province-mutations)', () => {
  const sampleTree = plantSpecies().find((s): s is TreeSpecies => s.kind === 'tree');
  if (!sampleTree) throw new Error('Expected at least one TreeSpecies in @arcward/content');
  const ringSeed = seedFromName('alien-canopy-ring');

  it('maps every FrondCardId to a stable 0..3 layer index', () => {
    const seen = new Set<number>();
    for (const id of FROND_CARD_IDS) {
      const idx = frondCardIndexFor(id);
      expect(Number.isInteger(idx)).toBe(true);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(4);
      seen.add(idx);
    }
    expect(seen.size).toBe(4);
  });

  it('builds deterministic valid 2-LOD TreeMesh within tri budgets for all 5 archetypes and all variants', () => {
    const archetypeHashes = new Set<string>();

    for (const archetype of ALIEN_CANOPY_ARCHETYPES) {
      const grammar = makeGrammar(archetype);
      const variantHashes = new Set<string>();

      for (let variant = 0; variant < TREE_VARIANTS; variant++) {
        const seed = deriveSeed(ringSeed, 'alien-tree', archetype, variant);
        const meshA = growAlienCanopyMesh(sampleTree, grammar, variant, seed);
        const meshB = growAlienCanopyMesh(sampleTree, grammar, variant, seed);

        expect(fingerprintTreeMesh(meshA)).toBe(fingerprintTreeMesh(meshB));
        expect(meshA.positions).toEqual(meshB.positions);
        expect(meshA.normals).toEqual(meshB.normals);
        expect(meshA.attrs).toEqual(meshB.attrs);
        expect(meshA.indices).toEqual(meshB.indices);

        assertValidAlienMesh(meshA, sampleTree, `${archetype}:v${variant}`);
        variantHashes.add(fingerprintTreeMesh(meshA));
        if (variant === 0) archetypeHashes.add(fingerprintTreeMesh(meshA));
      }

      expect(variantHashes.size, `${archetype} produces ${TREE_VARIANTS} distinct variants`).toBe(
        TREE_VARIANTS,
      );
    }

    expect(archetypeHashes.size, 'all 5 archetypes produce distinct silhouettes').toBe(
      ALIEN_CANOPY_ARCHETYPES.length,
    );
  });

  it('dispatches through growTree when FloraGrammar is supplied while leaving legacy growTree unchanged', () => {
    const legacy = growTree(sampleTree, 2, ringSeed, 0);
    const grammar = makeGrammar('spiral-spire');
    const viaGrow = growTree(sampleTree, 2, ringSeed, 0, grammar);
    const direct = growAlienCanopyMesh(
      sampleTree,
      grammar,
      0,
      deriveSeed(ringSeed, 'tree', 2, 0),
      2,
    );

    expect(fingerprintTreeMesh(viaGrow)).toBe(fingerprintTreeMesh(direct));
    expect(viaGrow.species).toBe(2);
    expect(fingerprintTreeMesh(viaGrow)).not.toBe(fingerprintTreeMesh(legacy));
    assertValidAlienMesh(viaGrow, sampleTree, 'growTree+spiral-spire');
  });

  it('meets <= 12 ms per variant compile budget across all 5 archetypes (Rule 9 10x guard)', async () => {
    const spec = ringSpecFromName('alien-canopy-bench').spec;
    for (const archetype of ALIEN_CANOPY_ARCHETYPES) {
      const grammar = makeGrammar(archetype);
      const seed = deriveSeed(spec.seed, 'tree', 0, 1);
      let lastMesh: TreeMesh | undefined;
      const m = await measureBudget(
        () => {
          lastMesh = growAlienCanopyMesh(sampleTree, grammar, 1, seed);
        },
        { rounds: 8, warmups: 2 },
      );
      const lod0Tris = (lastMesh?.lods[0].count ?? 0) / 3;
      const lod1Tris = (lastMesh?.lods[1].count ?? 0) / 3;
      console.info(
        `[alien-canopies] ${archetype}: raw=${m.ms.toFixed(3)}ms, norm=${m.normalisedMs.toFixed(3)}ms, lod0=${lod0Tris} tris, lod1=${lod1Tris} tris`,
      );
      expect(
        m.normalisedMs,
        `${archetype} normalisedMs=${m.normalisedMs.toFixed(3)}ms`,
      ).toBeLessThan(VARIANT_TIME_GUARD_MS);
    }
  });
});
