import { plantSpecies } from '@arcward/content';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { seedFromName } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { discoverJobHandlers, type WorldgenJobHandler } from '../../worker.ts';
import { type PlantJob, type PlantJobResult, TREE_VARIANTS } from './contract.ts';
import { fingerprintTreeMesh } from './golden-cases.ts';
import { growTree } from './grow.ts';

const MAX_LOD0_TRIS = 6000;
const MAX_LOD1_TRIS = 800;

describe('growTree (worldgen-tree-shapes)', () => {
  const allSpecies = plantSpecies();
  const treeEntries = allSpecies
    .map((species, index) => ({ species, index }))
    .filter((e) => e.species.kind === 'tree');
  const ringSeed = seedFromName('amber-hollow-trees');

  it('produces byte-identical buffers for identical inputs and distinct meshes across variants', () => {
    for (const { species, index } of treeEntries) {
      const a0 = growTree(species, index, ringSeed, 0);
      const b0 = growTree(species, index, ringSeed, 0);
      expect(fingerprintTreeMesh(a0)).toBe(fingerprintTreeMesh(b0));
      expect(a0.positions).toEqual(b0.positions);
      expect(a0.normals).toEqual(b0.normals);
      expect(a0.attrs).toEqual(b0.attrs);
      expect(a0.indices).toEqual(b0.indices);

      const seen = new Set<string>([fingerprintTreeMesh(a0)]);
      for (let v = 1; v < TREE_VARIANTS; v++) {
        const av = growTree(species, index, ringSeed, v);
        seen.add(fingerprintTreeMesh(av));
      }
      expect(seen.size, `${species.id} should produce ${TREE_VARIANTS} distinct variants`).toBe(
        TREE_VARIANTS,
      );

      const otherRing = growTree(species, index, seedFromName('other-ring-trees'), 0);
      expect(fingerprintTreeMesh(otherRing)).not.toBe(fingerprintTreeMesh(a0));
    }
  });

  it('enforces valid indices, unit normals, height range, triangle limits, and attrs invariants across all species and variants', () => {
    expect(treeEntries.length).toBeGreaterThanOrEqual(8);

    for (const { species, index } of treeEntries) {
      for (let variant = 0; variant < TREE_VARIANTS; variant++) {
        const mesh = growTree(species, index, ringSeed, variant);
        expect(mesh.species).toBe(index);
        expect(mesh.variant).toBe(variant);

        // Buffer stride invariants.
        const vertCount = mesh.positions.length / 3;
        expect(Number.isInteger(vertCount)).toBe(true);
        expect(vertCount).toBeGreaterThan(20);
        expect(mesh.normals.length).toBe(vertCount * 3);
        expect(mesh.attrs.length).toBe(vertCount * 2);

        // LOD slice ranges and triangle budgets.
        const [lod0, lod1] = mesh.lods;
        expect(lod0.first).toBe(0);
        expect(lod0.count % 3).toBe(0);
        expect(lod1.first).toBe(lod0.count);
        expect(lod1.count % 3).toBe(0);
        expect(lod0.count + lod1.count).toBe(mesh.indices.length);

        const lod0Tris = lod0.count / 3;
        const lod1Tris = lod1.count / 3;
        expect(lod0Tris, `${species.id} v${variant} LOD0 tris`).toBeGreaterThan(20);
        expect(lod0Tris, `${species.id} v${variant} LOD0 tris`).toBeLessThanOrEqual(MAX_LOD0_TRIS);
        expect(lod1Tris, `${species.id} v${variant} LOD1 tris`).toBeGreaterThan(8);
        expect(lod1Tris, `${species.id} v${variant} LOD1 tris`).toBeLessThanOrEqual(MAX_LOD1_TRIS);
        expect(lod1Tris, `${species.id} v${variant} LOD1 simpler than LOD0`).toBeLessThan(lod0Tris);

        // Index bounds.
        for (let k = 0; k < mesh.indices.length; k++) {
          const idx = mesh.indices[k] as number;
          expect(idx).toBeGreaterThanOrEqual(0);
          expect(idx).toBeLessThan(vertCount);
        }

        // Height inside species [min, max] range and matching mesh vertex height; positive radius.
        expect(mesh.heightM, `${species.id} v${variant} heightM`).toBeGreaterThanOrEqual(
          species.heightM[0] - 1e-4,
        );
        expect(mesh.heightM, `${species.id} v${variant} heightM`).toBeLessThanOrEqual(
          species.heightM[1] + 1e-4,
        );
        expect(mesh.radiusM).toBeGreaterThan(0.2);

        let minY = Number.POSITIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        let maxR = 0;
        let baseVertCount = 0;
        let leafCount = 0;
        let barkCount = 0;
        let lod0LeafCount = 0;
        let lod1LeafCount = 0;

        const lod0VertSet = new Set<number>();
        for (let k = lod0.first; k < lod0.first + lod0.count; k++) {
          lod0VertSet.add(mesh.indices[k] as number);
        }
        const lod1VertSet = new Set<number>();
        for (let k = lod1.first; k < lod1.first + lod1.count; k++) {
          lod1VertSet.add(mesh.indices[k] as number);
        }

        for (let v = 0; v < vertCount; v++) {
          const x = mesh.positions[v * 3] as number;
          const y = mesh.positions[v * 3 + 1] as number;
          const z = mesh.positions[v * 3 + 2] as number;
          expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          const r = Math.hypot(x, z);
          if (r > maxR) maxR = r;

          const nx = mesh.normals[v * 3] as number;
          const ny = mesh.normals[v * 3 + 1] as number;
          const nz = mesh.normals[v * 3 + 2] as number;
          const nLen = Math.hypot(nx, ny, nz);
          expect(nLen).toBeCloseTo(1, 4);

          const kindAttr = mesh.attrs[v * 2] as number;
          const sway = mesh.attrs[v * 2 + 1] as number;
          expect(kindAttr === 0 || kindAttr === 1).toBe(true);
          expect(sway).toBeGreaterThanOrEqual(0);
          expect(sway).toBeLessThanOrEqual(1);
          if (kindAttr === 0) barkCount++;
          else {
            leafCount++;
            if (lod0VertSet.has(v)) lod0LeafCount++;
            if (lod1VertSet.has(v)) lod1LeafCount++;
          }
          if (y <= 1e-5 && kindAttr === 0) {
            baseVertCount++;
            expect(sway).toBe(0);
          }
        }

        expect(minY).toBeGreaterThanOrEqual(-1e-4);
        expect(maxY).toBeCloseTo(mesh.heightM, 3);
        expect(maxR).toBeCloseTo(mesh.radiusM, 3);
        expect(baseVertCount).toBeGreaterThanOrEqual(3);
        expect(barkCount).toBeGreaterThan(0);
        expect(leafCount).toBeGreaterThan(0);
        expect(lod1LeafCount).toBeGreaterThan(0);
        expect(lod1LeafCount).toBeLessThan(lod0LeafCount * 0.5);
      }
    }
  });

  it('rejects groundcover species and out-of-range variants', () => {
    const gcIndex = allSpecies.findIndex((s) => s.kind === 'groundcover');
    const gc = allSpecies[gcIndex];
    if (!gc) throw new Error('missing groundcover fixture');
    expect(() => growTree(gc, gcIndex, ringSeed, 0)).toThrow(/tree/i);

    const tree = treeEntries[0];
    if (!tree) throw new Error('missing tree fixture');
    expect(() => growTree(tree.species, tree.index, ringSeed, -1)).toThrow(/variant/i);
    expect(() => growTree(tree.species, tree.index, ringSeed, TREE_VARIANTS)).toThrow(/variant/i);
  });

  it('auto-discovers life/shapes/job.ts and serves genTreeMesh with transferred buffers', () => {
    const handlers = discoverJobHandlers();
    expect(handlers.has('genTreeMesh')).toBe(true);

    const { spec } = ringSpecFromName('tree-job-test', presets.great);
    const ctx = ringContext(spec);
    const handler = handlers.get('genTreeMesh') as unknown as WorldgenJobHandler<
      Extract<PlantJob, { kind: 'genTreeMesh' }>,
      Extract<PlantJobResult, { kind: 'treeMesh' }>
    >;

    const tree = treeEntries[0];
    if (!tree) throw new Error('missing tree fixture');
    const out = handler.handle(ctx, {
      kind: 'genTreeMesh',
      ringKey: ctx.ringKey,
      species: tree.index,
      variant: 2,
    });
    if (out instanceof Promise) throw new Error('expected synchronous genTreeMesh handler');
    expect(out.result.kind).toBe('treeMesh');
    const direct = growTree(tree.species, tree.index, ctx.spec.seed, 2);
    expect(out.result.data.positions).toEqual(direct.positions);
    expect(out.result.data.indices).toEqual(direct.indices);
    expect(out.transfer).toEqual([
      out.result.data.positions.buffer,
      out.result.data.normals.buffer,
      out.result.data.attrs.buffer,
      out.result.data.indices.buffer,
    ]);
  });
});
