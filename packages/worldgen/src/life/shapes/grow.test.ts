import { type PlantSpecies, plantSpecies } from '@arcward/content';
import { type GenJob, type GenResult, TREE_VARIANTS, type TreeMesh } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { Pcg32, seedFromName } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { discoverJobHandlers, type WorldgenJobHandler } from '../../worker.ts';
import { emitFoliageSites, mergeLeafSitesForLod1 } from './foliage.ts';
import { MeshBuilder, norm3, v3 } from './geom.ts';
import { fingerprintTreeMesh } from './golden-cases.ts';
import { growTree } from './grow.ts';
import { floraGrammarForTreeSpecies, getRingFloraGrammars } from './job.ts';

const MAX_LOD0_TRIS = 6000;
const MAX_LOD1_TRIS = 800;

/** Leaf triangle area and bounds of one level of detail. */
function foliageStats(
  mesh: TreeMesh,
  lodIndex: 0 | 1,
): { area: number; maxR: number; maxY: number; minY: number } {
  const lod = mesh.lods[lodIndex];
  const pos = mesh.positions;
  let area = 0;
  let maxR = 0;
  let maxY = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  for (let t = lod.first; t < lod.first + lod.count; t += 3) {
    const i0 = mesh.indices[t] as number;
    if (mesh.attrs[i0 * 2] !== 1) continue;
    const i1 = mesh.indices[t + 1] as number;
    const i2 = mesh.indices[t + 2] as number;
    const ex = (pos[i1 * 3] as number) - (pos[i0 * 3] as number);
    const ey = (pos[i1 * 3 + 1] as number) - (pos[i0 * 3 + 1] as number);
    const ez = (pos[i1 * 3 + 2] as number) - (pos[i0 * 3 + 2] as number);
    const gx = (pos[i2 * 3] as number) - (pos[i0 * 3] as number);
    const gy = (pos[i2 * 3 + 1] as number) - (pos[i0 * 3 + 1] as number);
    const gz = (pos[i2 * 3 + 2] as number) - (pos[i0 * 3 + 2] as number);
    area += 0.5 * Math.hypot(ey * gz - ez * gy, ez * gx - ex * gz, ex * gy - ey * gx);
    for (const i of [i0, i1, i2]) {
      const y = pos[i * 3 + 1] as number;
      maxR = Math.max(maxR, Math.hypot(pos[i * 3] as number, pos[i * 3 + 2] as number));
      maxY = Math.max(maxY, y);
      minY = Math.min(minY, y);
    }
  }
  return { area, maxR, maxY, minY };
}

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
      let worstLod0 = 0;
      let worstLod1 = 0;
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
        worstLod0 = Math.max(worstLod0, lod0Tris);
        worstLod1 = Math.max(worstLod1, lod1Tris);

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

        expect(minY).toBeLessThanOrEqual(-1.2);
        expect(maxY).toBeCloseTo(mesh.heightM, 3);
        expect(maxR).toBeCloseTo(mesh.radiusM, 3);
        expect(baseVertCount).toBeGreaterThanOrEqual(3);
        expect(barkCount).toBeGreaterThan(0);
        expect(leafCount).toBeGreaterThan(0);
        expect(lod1LeafCount).toBeGreaterThan(0);
        expect(lod1LeafCount).toBeLessThan(lod0LeafCount * 0.5);
      }
      console.log(
        `[tree-shapes] ${species.id}: most triangles over ${TREE_VARIANTS} variants LOD0 ${worstLod0} (limit ${MAX_LOD0_TRIS}), LOD1 ${worstLod1} (limit ${MAX_LOD1_TRIS})`,
      );
    }
  });

  it('holds the triangle limits on many rings, not only the test ring', () => {
    // Branch counts are random, so one ring seed proves little. TREE_SEED_SWEEP=1000 runs a
    // wider sweep by hand; the default keeps the suite quick.
    const rings = Number(process.env.TREE_SEED_SWEEP ?? 48);
    let worst0 = 0;
    let worst1 = 0;
    let where0 = '';
    let where1 = '';
    for (let r = 0; r < rings; r++) {
      const seed = seedFromName(`tree-limit-sweep-${r}`);
      for (const { species, index } of treeEntries) {
        for (let variant = 0; variant < TREE_VARIANTS; variant++) {
          const mesh = growTree(species, index, seed, variant);
          const t0 = mesh.lods[0].count / 3;
          const t1 = mesh.lods[1].count / 3;
          if (t0 > worst0) {
            worst0 = t0;
            where0 = `${species.id} v${variant} ring ${r}`;
          }
          if (t1 > worst1) {
            worst1 = t1;
            where1 = `${species.id} v${variant} ring ${r}`;
          }
        }
      }
    }
    console.log(
      `[tree-shapes] ${rings} rings x ${treeEntries.length} species x ${TREE_VARIANTS} variants: most LOD0 triangles ${worst0} (${where0}), most LOD1 triangles ${worst1} (${where1})`,
    );
    expect(worst0, `LOD0 triangles at ${where0}`).toBeLessThanOrEqual(MAX_LOD0_TRIS);
    expect(worst1, `LOD1 triangles at ${where1}`).toBeLessThanOrEqual(MAX_LOD1_TRIS);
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

  it('auto-discovers life/shapes/job.ts and serves genTreeMesh (canonical terrestrial amber-hollow + cached alien FloraGrammar on procedural rings)', () => {
    const handlers = discoverJobHandlers();
    expect(handlers.has('genTreeMesh')).toBe(true);

    const handler = handlers.get('genTreeMesh') as unknown as WorldgenJobHandler<
      Extract<GenJob, { kind: 'genTreeMesh' }>,
      Extract<GenResult, { kind: 'treeMesh' }>
    >;

    const tree = treeEntries[0];
    if (!tree) throw new Error('missing tree fixture');

    // Canonical amber-hollow remains bit-identical to terrestrial defaults.
    const amberCtx = ringContext(ringSpecFromName('amber-hollow', presets.great).spec);
    expect(getRingFloraGrammars(amberCtx)).toBeUndefined();
    const amberOut = handler.handle(amberCtx, {
      kind: 'genTreeMesh',
      ringKey: amberCtx.ringKey,
      species: tree.index,
      variant: 2,
    });
    if (amberOut instanceof Promise) throw new Error('expected synchronous genTreeMesh handler');
    expect(amberOut.result.kind).toBe('treeMesh');
    const amberDirect = growTree(tree.species, tree.index, amberCtx.spec.seed, 2);
    expect(amberOut.result.data.positions).toEqual(amberDirect.positions);
    expect(amberOut.result.data.indices).toEqual(amberDirect.indices);
    expect(amberOut.transfer).toEqual([
      amberOut.result.data.positions.buffer,
      amberOut.result.data.normals.buffer,
      amberOut.result.data.attrs.buffer,
      amberOut.result.data.indices.buffer,
    ]);

    // Non-canonical procedural rings deterministically wire cached ring-seeded FloraGrammar.
    const procCtx = ringContext(ringSpecFromName('tree-job-test', presets.great).spec);
    const cachedA = getRingFloraGrammars(procCtx);
    const cachedB = getRingFloraGrammars(procCtx);
    expect(cachedA).toBeDefined();
    expect(cachedB).toBe(cachedA);
    expect(cachedA?.grammars.length).toBeGreaterThanOrEqual(1);

    const procCtxClone = ringContext(ringSpecFromName('tree-job-test', presets.great).spec);
    expect(getRingFloraGrammars(procCtxClone)).toBe(cachedA);

    const out = handler.handle(procCtx, {
      kind: 'genTreeMesh',
      ringKey: procCtx.ringKey,
      species: tree.index,
      variant: 2,
    });
    if (out instanceof Promise) throw new Error('expected synchronous genTreeMesh handler');
    const expectedGrammar = floraGrammarForTreeSpecies(procCtx, tree.index);
    expect(expectedGrammar).toBeDefined();
    const alienDirect = growTree(tree.species, tree.index, procCtx.spec.seed, 2, expectedGrammar);
    const terrestrialDirect = growTree(tree.species, tree.index, procCtx.spec.seed, 2);
    expect(out.result.data.positions).toEqual(alienDirect.positions);
    expect(out.result.data.indices).toEqual(alienDirect.indices);
    expect(fingerprintTreeMesh(out.result.data)).not.toBe(fingerprintTreeMesh(terrestrialDirect));

    // Different procedural ring seeds produce distinct FloraGrammar meshes across species/variants.
    const otherCtx = ringContext(ringSpecFromName('crimson-drift', presets.small).spec);
    const otherTree = treeEntries[1] ?? tree;
    const otherOut = handler.handle(otherCtx, {
      kind: 'genTreeMesh',
      ringKey: otherCtx.ringKey,
      species: otherTree.index,
      variant: 1,
    });
    if (otherOut instanceof Promise) throw new Error('expected synchronous genTreeMesh handler');
    const otherGrammar = floraGrammarForTreeSpecies(otherCtx, otherTree.index);
    const otherDirect = growTree(
      otherTree.species,
      otherTree.index,
      otherCtx.spec.seed,
      1,
      otherGrammar,
    );
    expect(fingerprintTreeMesh(otherOut.result.data)).toBe(fingerprintTreeMesh(otherDirect));
    expect(getRingFloraGrammars(otherCtx)).not.toBe(cachedA);

    // Every shipped tree species maps cleanly without hitting terrestrial defaults on non-canonical rings,
    // while canonical amber-hollow skips FloraGrammar for every species.
    const proceduralCtx = ringContext(ringSpecFromName('ranlel-vospe-donpos', presets.small).spec);
    const proceduralEntry = getRingFloraGrammars(proceduralCtx);
    expect(proceduralEntry).toBeDefined();
    for (const entry of treeEntries) {
      expect(floraGrammarForTreeSpecies(amberCtx, entry.index)).toBeUndefined();
      const gr = floraGrammarForTreeSpecies(proceduralCtx, entry.index);
      expect(gr).toBeDefined();
      const jobRes = handler.handle(proceduralCtx, {
        kind: 'genTreeMesh',
        ringKey: proceduralCtx.ringKey,
        species: entry.index,
        variant: 0,
      });
      if (jobRes instanceof Promise) throw new Error('expected synchronous genTreeMesh handler');
      expect(jobRes.result.data.positions.length).toBeGreaterThan(0);
    }
    expect(getRingFloraGrammars(proceduralCtx)).toBe(proceduralEntry);

    // Cache invalidates cleanly if ring stellar/gravity metadata changes on a context wrapper.
    const redStarCtx = {
      ...proceduralCtx,
      spec: {
        ...proceduralCtx.spec,
        star: { ...proceduralCtx.spec.star, starClass: 'red' as const },
      },
    };
    const redEntry = getRingFloraGrammars(redStarCtx);
    expect(redEntry).toBeDefined();
    expect(redEntry).not.toBe(proceduralEntry);
  });

  it('folds single-site remainders in mergeLeafSitesForLod1 instead of dropping them', () => {
    const sites = Array.from({ length: 5 }, (_, idx) => ({
      pos: v3(idx === 4 ? 10 : 0, idx + 1, 0),
      dir: v3(0, 1, 0),
      upHint: v3(0, 1, 0),
      radius: 1,
      sway: 0.5,
      groupId: 7,
      archDrop: 0.2,
      flattenY: 1,
      widthScale: 1,
    }));
    const merged = mergeLeafSitesForLod1(sites, 4, 'card');
    expect(merged).toHaveLength(1);
    expect(merged[0]?.pos.x).toBeCloseTo(2, 6);
    expect(merged[0]?.pos.y).toBeCloseTo(3, 6);
  });

  it('guards degenerate levels <= 1 in growTree and batchSize <= 0 / NaN in mergeLeafSitesForLod1 (#659)', () => {
    const roundTree = treeEntries.find(
      (e) => e.species.kind === 'tree' && e.species.shape.crown === 'round',
    );
    if (roundTree?.species.kind !== 'tree') {
      throw new Error('missing round tree fixture');
    }
    const baseTree = roundTree.species;
    for (const badLevels of [0, 1, Number.NaN]) {
      const custom = {
        ...baseTree,
        shape: { ...baseTree.shape, levels: badLevels },
      };
      const mesh = growTree(custom, roundTree.index, ringSeed, 0);
      expect(mesh.positions.length).toBeGreaterThan(0);
      expect(Number.isFinite(mesh.heightM) && mesh.heightM > 0).toBe(true);
    }

    const sites = Array.from({ length: 3 }, (_, idx) => ({
      pos: v3(idx, idx + 1, 0),
      dir: v3(0, 1, 0),
      upHint: v3(0, 1, 0),
      radius: 1,
      sway: 0.5,
      groupId: 1,
      archDrop: 0.2,
      flattenY: 1,
      widthScale: 1,
    }));
    expect(mergeLeafSitesForLod1(sites, 0, 'card').length).toBeGreaterThan(0);
    expect(mergeLeafSitesForLod1(sites, -3, 'card').length).toBeGreaterThan(0);
    expect(mergeLeafSitesForLod1(sites, Number.NaN, 'card').length).toBeGreaterThan(0);
  });

  it('bounds excessive levels/shape traits, validates heightM, and clamps foliage with inverted bounds or negative maxR (#911)', () => {
    const roundTree = treeEntries.find(
      (e) => e.species.kind === 'tree' && e.species.shape.crown === 'round',
    );
    if (roundTree?.species.kind !== 'tree') {
      throw new Error('missing round tree fixture');
    }
    const baseTree = roundTree.species;

    for (const badHeight of [
      [0, 5],
      [-2, 4],
      [Number.NaN, 5],
      [10, 5],
      [5, Number.POSITIVE_INFINITY],
    ] as const) {
      expect(() =>
        growTree({ ...baseTree, heightM: badHeight }, roundTree.index, ringSeed, 0),
      ).toThrow(RangeError);
    }

    const custom = {
      ...baseTree,
      shape: {
        ...baseTree.shape,
        levels: 14,
        branchesPerNode: [Number.NaN, 30] as [number, number],
        trunkTaper: Number.NaN,
        lengthRatio: Number.POSITIVE_INFINITY,
        branchAngleDeg: [Number.NaN, 200] as [number, number],
        gravitropism: Number.NaN,
        leafSizeM: Number.NaN,
        leafDensity: 0,
      },
    };
    const mesh = growTree(custom, roundTree.index, ringSeed, 0);
    expect(mesh.lods[0].count / 3).toBeGreaterThan(20);
    expect(mesh.lods[0].count / 3).toBeLessThanOrEqual(MAX_LOD0_TRIS);
    expect(mesh.lods[1].count / 3).toBeGreaterThan(8);
    expect(mesh.lods[1].count / 3).toBeLessThanOrEqual(MAX_LOD1_TRIS);
    expect(Number.isFinite(mesh.heightM) && mesh.heightM > 0).toBe(true);
    for (let i = 0; i < mesh.positions.length; i++) {
      expect(Number.isFinite(mesh.positions[i])).toBe(true);
    }

    const builder = new MeshBuilder(64, 128);
    emitFoliageSites(
      builder,
      'card',
      [
        {
          pos: v3(3, 6, -4),
          dir: v3(0, 1, 0),
          upHint: v3(0, 1, 0),
          radius: 2,
          sway: 0.4,
          groupId: 1,
          archDrop: 0.2,
          flattenY: 1,
          widthScale: 1,
        },
      ],
      new Pcg32(ringSeed),
      { minY: 10, maxY: 4, maxR: -2 },
      true,
    );
    const out = builder.finalize(4);
    for (let i = 0; i < builder.vCount; i++) {
      expect(out.positions[i * 3]).toBe(0);
      expect(out.positions[i * 3 + 1]).toBeLessThanOrEqual(4 + 1e-5);
      expect(out.positions[i * 3 + 2]).toBe(0);
    }
  });

  it('winds every foliage hull and every bark triangle outward at both LODs', () => {
    // Leaf vertex normals are derived from the faces, so they cannot check the winding.
    // A closed hull wound counter-clockwise seen from outside has positive signed volume;
    // bark normals are analytic (radial), so the face normal must agree with them.
    for (const { species, index } of treeEntries) {
      for (let variant = 0; variant < TREE_VARIANTS; variant++) {
        const mesh = growTree(species, index, ringSeed, variant);
        const pos = mesh.positions;
        const nor = mesh.normals;
        for (let l = 0; l < 2; l++) {
          const lod = mesh.lods[l as 0 | 1];
          let hulls = 0;
          let inwardHulls = 0;
          let solidHulls = 0;
          let barkTris = 0;
          let inwardBark = 0;
          let hullMax = -1;
          let hullTris = 0;
          let vol6 = 0;
          let ox = 0;
          let oy = 0;
          let oz = 0;
          const flush = () => {
            if (hullTris > 0) {
              hulls++;
              if (vol6 < -1e-7) inwardHulls++;
              if (vol6 > 1e-7) solidHulls++;
            }
            hullTris = 0;
            vol6 = 0;
          };

          for (let t = lod.first; t < lod.first + lod.count; t += 3) {
            const i0 = mesh.indices[t] as number;
            const i1 = mesh.indices[t + 1] as number;
            const i2 = mesh.indices[t + 2] as number;
            const isLeaf = mesh.attrs[i0 * 2] === 1;

            if (isLeaf) {
              // Each hull owns a contiguous block of vertices emitted after the previous hull.
              if (Math.min(i0, i1, i2) > hullMax) {
                flush();
                ox = pos[i0 * 3] as number;
                oy = pos[i0 * 3 + 1] as number;
                oz = pos[i0 * 3 + 2] as number;
              }
              hullMax = Math.max(hullMax, i0, i1, i2);
              const ax = (pos[i0 * 3] as number) - ox;
              const ay = (pos[i0 * 3 + 1] as number) - oy;
              const az = (pos[i0 * 3 + 2] as number) - oz;
              const bx = (pos[i1 * 3] as number) - ox;
              const by = (pos[i1 * 3 + 1] as number) - oy;
              const bz = (pos[i1 * 3 + 2] as number) - oz;
              const cx = (pos[i2 * 3] as number) - ox;
              const cy = (pos[i2 * 3 + 1] as number) - oy;
              const cz = (pos[i2 * 3 + 2] as number) - oz;
              vol6 +=
                ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
              hullTris++;
              continue;
            }

            flush();
            const ex = (pos[i1 * 3] as number) - (pos[i0 * 3] as number);
            const ey = (pos[i1 * 3 + 1] as number) - (pos[i0 * 3 + 1] as number);
            const ez = (pos[i1 * 3 + 2] as number) - (pos[i0 * 3 + 2] as number);
            const gx = (pos[i2 * 3] as number) - (pos[i0 * 3] as number);
            const gy = (pos[i2 * 3 + 1] as number) - (pos[i0 * 3 + 1] as number);
            const gz = (pos[i2 * 3 + 2] as number) - (pos[i0 * 3 + 2] as number);
            const fx = ey * gz - ez * gy;
            const fy = ez * gx - ex * gz;
            const fz = ex * gy - ey * gx;
            const nx = (nor[i0 * 3] as number) + (nor[i1 * 3] as number) + (nor[i2 * 3] as number);
            const ny =
              (nor[i0 * 3 + 1] as number) +
              (nor[i1 * 3 + 1] as number) +
              (nor[i2 * 3 + 1] as number);
            const nz =
              (nor[i0 * 3 + 2] as number) +
              (nor[i1 * 3 + 2] as number) +
              (nor[i2 * 3 + 2] as number);
            barkTris++;
            if (fx * nx + fy * ny + fz * nz < -1e-9) inwardBark++;
          }
          flush();

          const where = `${species.id} v${variant} LOD${l}`;
          expect(hulls, `${where} foliage hulls`).toBeGreaterThan(0);
          expect(inwardHulls, `${where} inward foliage hulls of ${hulls}`).toBe(0);
          expect(solidHulls, `${where} solid foliage hulls of ${hulls}`).toBeGreaterThan(
            hulls * 0.9,
          );
          expect(barkTris, `${where} bark triangles`).toBeGreaterThan(0);
          expect(inwardBark, `${where} inward bark triangles of ${barkTris}`).toBe(0);
          if (variant === 0) {
            console.log(`[tree-shapes] ${where}: ${hulls} foliage hulls, ${barkTris} bark tris`);
          }
        }
      }
    }
  });

  it('keeps the LOD 0 foliage silhouette at LOD 1 (extent and leaf area)', () => {
    for (const { species, index } of treeEntries) {
      for (let variant = 0; variant < TREE_VARIANTS; variant++) {
        const mesh = growTree(species, index, ringSeed, variant);
        const a = foliageStats(mesh, 0);
        const b = foliageStats(mesh, 1);
        const where = `${species.id} v${variant}`;
        if (variant === 0) {
          console.log(
            `[tree-shapes] ${where} foliage LOD0 -> LOD1: area ${a.area.toFixed(0)} -> ${b.area.toFixed(0)} m2 (x${(b.area / a.area).toFixed(2)}), radius ${a.maxR.toFixed(2)} -> ${b.maxR.toFixed(2)} m, top ${a.maxY.toFixed(2)} -> ${b.maxY.toFixed(2)} m, bottom ${a.minY.toFixed(2)} -> ${b.minY.toFixed(2)} m`,
          );
        }
        expect(b.area / a.area, `${where} LOD1/LOD0 leaf area`).toBeGreaterThan(0.6);
        expect(b.area / a.area, `${where} LOD1/LOD0 leaf area`).toBeLessThan(1.4);
        expect(b.maxR / a.maxR, `${where} LOD1/LOD0 foliage radius`).toBeGreaterThan(0.8);
        expect(b.maxY / a.maxY, `${where} LOD1/LOD0 foliage top`).toBeGreaterThan(0.85);

        // LOD 0 alone sets the bounds; no LOD 1 vertex (bark or leaf) may sit outside them.
        let top0 = 0;
        let r0 = 0;
        let top1 = 0;
        let r1 = 0;
        for (let l = 0; l < 2; l++) {
          const lod = mesh.lods[l as 0 | 1];
          for (let k = lod.first; k < lod.first + lod.count; k++) {
            const v = mesh.indices[k] as number;
            const y = mesh.positions[v * 3 + 1] as number;
            const r = Math.hypot(
              mesh.positions[v * 3] as number,
              mesh.positions[v * 3 + 2] as number,
            );
            if (l === 0) {
              top0 = Math.max(top0, y);
              r0 = Math.max(r0, r);
            } else {
              top1 = Math.max(top1, y);
              r1 = Math.max(r1, r);
            }
          }
        }
        expect(top0, `${where} LOD0 top is heightM`).toBe(mesh.heightM);
        expect(r0, `${where} LOD0 radius is radiusM`).toBeCloseTo(mesh.radiusM, 5);
        expect(top1, `${where} LOD1 top inside LOD0`).toBeLessThanOrEqual(top0);
        expect(r1, `${where} LOD1 radius inside LOD0`).toBeLessThanOrEqual(r0);
      }
    }
  });

  it('treats trunkTaper as the base-to-tip radius ratio (smaller tapers faster)', () => {
    const frond = treeEntries.find((e) => e.species.id === 'turquoise-frond');
    if (frond?.species.kind !== 'tree') throw new Error('missing turquoise-frond');
    const base = frond.species;

    const fastTaper: PlantSpecies = { ...base, shape: { ...base.shape, trunkTaper: 0.3 } };
    const gentleTaper: PlantSpecies = { ...base, shape: { ...base.shape, trunkTaper: 0.85 } };
    const mFast = growTree(fastTaper, frond.index, ringSeed, 0);
    const mGentle = growTree(gentleTaper, frond.index, ringSeed, 0);
    // Radii do not move the skeleton or the leaves, so both meshes share one height and scale.
    expect(mGentle.heightM).toBe(mFast.heightM);

    // This palm's bare trunk runs to at least 72% of its height: the bark between 45% and 65%
    // is trunk only, and its width there is the trunk's diameter plus the same lean in both.
    const trunkWidth = (m: TreeMesh): number => {
      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let minZ = Number.POSITIVE_INFINITY;
      let maxZ = Number.NEGATIVE_INFINITY;
      for (let v = 0; v < m.positions.length / 3; v++) {
        if (m.attrs[v * 2] !== 0) continue;
        const y = m.positions[v * 3 + 1] as number;
        if (y < m.heightM * 0.45 || y > m.heightM * 0.65) continue;
        const x = m.positions[v * 3] as number;
        const z = m.positions[v * 3 + 2] as number;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      return maxX - minX + (maxZ - minZ);
    };
    const gentle = trunkWidth(mGentle);
    const fast = trunkWidth(mFast);
    expect(Number.isFinite(gentle) && Number.isFinite(fast)).toBe(true);
    expect(gentle, `gentle taper ${gentle} vs fast taper ${fast}`).toBeGreaterThan(fast * 1.2);
  });

  it('guards MeshBuilder(0, 0) infinite loop, norm3/clampFrom/finalize/appendWasmBatch, and foliage inputs (#1892)', () => {
    // 1. Zero/negative/NaN initial capacities must not hang in ensureVerts/ensureIndices.
    const zeroCap = new MeshBuilder(0, 0);
    expect(zeroCap.addVertex(v3(1, 2, 3), v3(0, 1, 0), 0, 0.2)).toBe(0);
    zeroCap.addTri(0, 0, 0);
    expect(zeroCap.vCount).toBe(1);
    expect(zeroCap.iCount).toBe(3);

    const negCap = new MeshBuilder(-4, Number.NaN);
    expect(negCap.addVertex(v3(2, 4, 0), v3(0, 1, 0), 0, 0.5)).toBe(0);

    // 2. norm3 returns finite fallback on NaN and overflowing (1e200) vectors.
    expect(norm3(v3(Number.NaN, 1, 0))).toEqual({ x: 0, y: 1, z: 0 });
    expect(norm3(v3(1e200, 1e200, 1e200))).toEqual({ x: 0, y: 1, z: 0 });

    // 3. emitTube rejects NaN and fractional radialSides cleanly.
    const ring = {
      pos: v3(0, 0, 0),
      dir: v3(0, 1, 0),
      u: v3(1, 0, 0),
      v: v3(0, 0, 1),
      radius: 0.5,
      slope: 0,
      sway: 0,
    };
    const tubeB = new MeshBuilder(16, 32);
    tubeB.emitTube([ring, { ...ring, pos: v3(0, 2, 0) }], Number.NaN, true);
    tubeB.emitTube([ring, { ...ring, pos: v3(0, 2, 0) }], 4.5, true);
    expect(tubeB.vCount).toBe(0);
    expect(tubeB.iCount).toBe(0);

    // 4. clampFrom with negative maxR clamps to axis (0, z=0) rather than inverting negative; NaN targetHeightM stays finite.
    const clampB = new MeshBuilder(4, 4);
    clampB.addVertex(v3(5, 10, 0), v3(0, 1, 0), 1, 0.5);
    clampB.clampFrom(Number.NaN, 8, -2);
    const finBadTarget = clampB.finalize(Number.NaN);
    expect(finBadTarget.positions[0]).toBe(0);
    expect(finBadTarget.positions[1]).toBe(8);
    expect(finBadTarget.positions[2]).toBe(0);
    expect(Number.isFinite(finBadTarget.heightM)).toBe(true);
    expect(finBadTarget.heightM).toBe(8);

    // 5. appendWasmBatch rejects negative/non-integer counts and truncated buffers cleanly.
    const batchB = new MeshBuilder(4, 4);
    batchB.appendWasmBatch(
      -1,
      new Float32Array(3),
      new Float32Array(3),
      new Float32Array(2),
      0,
      new Uint32Array(0),
    );
    batchB.appendWasmBatch(
      4,
      new Float32Array(3), // too short for 4 * 3 = 12
      new Float32Array(12),
      new Float32Array(8),
      3,
      new Uint32Array(3),
    );
    expect(batchB.vCount).toBe(0);
    expect(batchB.iCount).toBe(0);

    // 6. emitFoliageSites ignores unknown leafKind and handles null bounds + sparse sites cleanly.
    const folB = new MeshBuilder(64, 128);
    const sampleSite = {
      pos: v3(0, 2, 0),
      dir: v3(0, 1, 0),
      upHint: v3(0, 1, 0),
      radius: 0.5,
      sway: 0.3,
      groupId: 0,
      archDrop: 0.1,
      flattenY: 0.7,
      widthScale: 1,
    };
    emitFoliageSites(
      folB,
      'unknown' as unknown as 'card',
      [sampleSite],
      new Pcg32(seedFromName('bad-leaf')),
      { minY: 0, maxY: 5, maxR: 5 },
      false,
    );
    expect(folB.vCount).toBe(0);

    emitFoliageSites(
      folB,
      'card',
      [undefined as unknown as typeof sampleSite, sampleSite],
      new Pcg32(seedFromName('sparse-leaf')),
      null as unknown as { minY: number; maxY: number; maxR: number },
      false,
    );
    expect(folB.vCount).toBe(6);
  });

  it('builds a rigid subterranean fluted root-collar skirt without inflating above-ground heightM/radiusM (#5432)', () => {
    for (const { species, index } of treeEntries) {
      const mesh = growTree(species, index, ringSeed, 0);
      let skirtMinY = Number.POSITIVE_INFINITY;
      let minCollarR = Number.POSITIVE_INFINITY;
      let maxCollarR = 0;

      // Inspect LOD 0 vertices: skirt extends below -1.2 m, all y <= 0 bark vertices have sway = 0,
      // and fluted collar exhibits non-circular radial buttress modulation.
      const lod0End = mesh.lods[0].first + mesh.lods[0].count;
      const lod0Verts = new Set<number>();
      for (let i = mesh.lods[0].first; i < lod0End; i++) {
        lod0Verts.add(mesh.indices[i] as number);
      }
      for (const v of lod0Verts) {
        const y = mesh.positions[v * 3 + 1] as number;
        if (y <= 1e-4) {
          const x = mesh.positions[v * 3] as number;
          const z = mesh.positions[v * 3 + 2] as number;
          const r = Math.hypot(x, z);
          if (y < skirtMinY) skirtMinY = y;
          if (y >= -1e-4) {
            if (r < minCollarR) minCollarR = r;
            if (r > maxCollarR) maxCollarR = r;
          }
          expect(mesh.attrs[v * 2]).toBe(0);
          expect(mesh.attrs[v * 2 + 1]).toBe(0);
        }
      }
      expect(skirtMinY, `${species.id} skirtMinY`).toBeLessThanOrEqual(-1.2);
      expect(
        maxCollarR / Math.max(minCollarR, 1e-5),
        `${species.id} buttress flutes`,
      ).toBeGreaterThan(1.1);
    }

    // MeshBuilder.bounds() and finalize() must measure radiusM strictly from y >= 0.
    const mb = new MeshBuilder(64, 128);
    mb.emitTube(
      [
        {
          pos: v3(0, -1.5, 0),
          dir: v3(0, 1, 0),
          u: v3(1, 0, 0),
          v: v3(0, 0, 1),
          radius: 8.0,
          slope: 0,
          sway: 0,
        },
        {
          pos: v3(0, 0, 0),
          dir: v3(0, 1, 0),
          u: v3(1, 0, 0),
          v: v3(0, 0, 1),
          radius: 1.0,
          slope: 0,
          sway: 0,
          lockGround: true,
        },
        {
          pos: v3(0, 10, 0),
          dir: v3(0, 1, 0),
          u: v3(1, 0, 0),
          v: v3(0, 0, 1),
          radius: 0.5,
          slope: 0,
          sway: 0.5,
        },
      ],
      8,
      false,
    );
    expect(mb.bounds().maxR).toBeCloseTo(1.0, 5);
    const finalized = mb.finalize(10);
    expect(finalized.heightM).toBeCloseTo(10, 4);
    expect(finalized.radiusM).toBeCloseTo(1.0, 4);
  });
});
