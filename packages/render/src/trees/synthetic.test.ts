import { type PlantCrown, plantSpecies } from '@arcward/content';
import { TREE_VARIANTS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { generateSyntheticTreeMesh } from './synthetic.ts';

function pickRepresentativeSpeciesByCrown(): { crown: PlantCrown; index: number; id: string }[] {
  const list = plantSpecies();
  const want: PlantCrown[] = ['cone', 'umbrella', 'column', 'round', 'weeping'];
  const picked: { crown: PlantCrown; index: number; id: string }[] = [];
  for (const crown of want) {
    const index = list.findIndex((s) => s.kind === 'tree' && s.shape.crown === crown);
    const sp = list[index];
    expect(index).toBeGreaterThanOrEqual(0);
    if (sp) picked.push({ crown, index, id: sp.id });
  }
  return picked;
}

function quantKey(x: number, y: number, z: number): string {
  return `${Math.round(x * 1e4)}:${Math.round(y * 1e4)}:${Math.round(z * 1e4)}`;
}

describe('generateSyntheticTreeMesh smooth organic geometry & topology', () => {
  it('builds closed watertight CCW manifolds with outward unit normals across all 5 crown archetypes', () => {
    const reps = pickRepresentativeSpeciesByCrown();
    const summary: string[] = [];

    for (const { crown, index, id } of reps) {
      const mesh = generateSyntheticTreeMesh(42n, index, 0);
      const vCount = mesh.positions.length / 3;
      expect(mesh.normals.length, `${id} normals`).toBe(vCount * 3);
      expect(mesh.attrs.length, `${id} attrs`).toBe(vCount * 2);
      expect(mesh.lods[0].first).toBe(0);
      expect(mesh.lods[0].count).toBeGreaterThan(mesh.lods[1].count);
      expect(mesh.lods[0].count + mesh.lods[1].count).toBe(mesh.indices.length);
      expect(mesh.lods[0].count % 3).toBe(0);
      expect(mesh.lods[1].count % 3).toBe(0);
      expect(mesh.lods[0].count / 3, `${id} LOD0 tri budget`).toBeLessThanOrEqual(4500);
      expect(mesh.lods[1].count / 3, `${id} LOD1 tri budget`).toBeLessThanOrEqual(1200);
      expect(mesh.heightM).toBeGreaterThan(2);
      expect(mesh.radiusM).toBeGreaterThan(0.5);

      let minBarkY = Number.POSITIVE_INFINITY;
      for (let i = 0; i < vCount; i++) {
        const p3 = i * 3;
        const a2 = i * 2;
        const x = mesh.positions[p3] ?? Number.NaN;
        const y = mesh.positions[p3 + 1] ?? Number.NaN;
        const z = mesh.positions[p3 + 2] ?? Number.NaN;
        const nx = mesh.normals[p3] ?? 0;
        const ny = mesh.normals[p3 + 1] ?? 0;
        const nz = mesh.normals[p3 + 2] ?? 0;
        const isLeaf = mesh.attrs[a2] ?? -1;
        const sway = mesh.attrs[a2 + 1] ?? -1;

        expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
        expect(Math.hypot(nx, ny, nz), `${id} (${crown}) unit normal`).toBeCloseTo(1, 4);
        expect(isLeaf === 0 || isLeaf === 1).toBe(true);
        expect(sway).toBeGreaterThanOrEqual(0);
        expect(sway).toBeLessThanOrEqual(1);
        if (isLeaf === 0) {
          if (y < minBarkY) minBarkY = y;
          if (y <= 0.01) expect(sway).toBe(0);
        }
      }
      expect(minBarkY, `${id} subterranean root-collar skirt`).toBeLessThan(-0.1);

      for (const lodIdx of [0, 1] as const) {
        const { first, count } = mesh.lods[lodIdx];
        const posToCanon = new Map<string, number>();
        const edgeCounts = new Map<string, number>();
        let nextCanon = 0;
        const canonFor = (vi: number): number => {
          const p3 = vi * 3;
          const k = quantKey(
            mesh.positions[p3] ?? 0,
            mesh.positions[p3 + 1] ?? 0,
            mesh.positions[p3 + 2] ?? 0,
          );
          let c = posToCanon.get(k);
          if (c === undefined) {
            c = nextCanon++;
            posToCanon.set(k, c);
          }
          return c;
        };

        let maxNormalMismatchDot = 1;
        for (let t = first; t < first + count; t += 3) {
          const i0 = mesh.indices[t] ?? 0;
          const i1 = mesh.indices[t + 1] ?? 0;
          const i2 = mesh.indices[t + 2] ?? 0;
          const ax = mesh.positions[i0 * 3] ?? 0;
          const ay = mesh.positions[i0 * 3 + 1] ?? 0;
          const az = mesh.positions[i0 * 3 + 2] ?? 0;
          const bx = mesh.positions[i1 * 3] ?? 0;
          const by = mesh.positions[i1 * 3 + 1] ?? 0;
          const bz = mesh.positions[i1 * 3 + 2] ?? 0;
          const cx = mesh.positions[i2 * 3] ?? 0;
          const cy = mesh.positions[i2 * 3 + 1] ?? 0;
          const cz = mesh.positions[i2 * 3 + 2] ?? 0;

          const e1x = bx - ax;
          const e1y = by - ay;
          const e1z = bz - az;
          const e2x = cx - ax;
          const e2y = cy - ay;
          const e2z = cz - az;
          const fx = e1y * e2z - e1z * e2y;
          const fy = e1z * e2x - e1x * e2z;
          const fz = e1x * e2y - e1y * e2x;
          const fLen = Math.hypot(fx, fy, fz);
          expect(fLen, `${id} LOD${lodIdx} non-degenerate tri`).toBeGreaterThan(1e-8);

          const anx =
            ((mesh.normals[i0 * 3] ?? 0) +
              (mesh.normals[i1 * 3] ?? 0) +
              (mesh.normals[i2 * 3] ?? 0)) /
            3;
          const any =
            ((mesh.normals[i0 * 3 + 1] ?? 0) +
              (mesh.normals[i1 * 3 + 1] ?? 0) +
              (mesh.normals[i2 * 3 + 1] ?? 0)) /
            3;
          const anz =
            ((mesh.normals[i0 * 3 + 2] ?? 0) +
              (mesh.normals[i1 * 3 + 2] ?? 0) +
              (mesh.normals[i2 * 3 + 2] ?? 0)) /
            3;
          const align = (fx * anx + fy * any + fz * anz) / fLen;
          expect(align, `${id} LOD${lodIdx} outward CCW winding`).toBeGreaterThan(0.15);
          if (align < maxNormalMismatchDot) maxNormalMismatchDot = align;

          const c0 = canonFor(i0);
          const c1 = canonFor(i1);
          const c2 = canonFor(i2);
          for (const [u, v] of [
            [c0, c1],
            [c1, c2],
            [c2, c0],
          ] as const) {
            expect(u).not.toBe(v);
            const ek = u < v ? `${u}:${v}` : `${v}:${u}`;
            edgeCounts.set(ek, (edgeCounts.get(ek) ?? 0) + 1);
          }
        }

        let boundaryEdges = 0;
        let nonManifoldEdges = 0;
        for (const c of edgeCounts.values()) {
          if (c === 1) boundaryEdges++;
          else if (c !== 2) nonManifoldEdges++;
        }
        expect(boundaryEdges, `${id} (${crown}) LOD${lodIdx} watertight boundary edges`).toBe(0);
        expect(nonManifoldEdges, `${id} (${crown}) LOD${lodIdx} non-manifold edges`).toBe(0);
        expect(
          maxNormalMismatchDot,
          `${id} (${crown}) LOD${lodIdx} smooth normals`,
        ).toBeGreaterThan(0.3);
      }
      summary.push(`${crown}:${vCount}v/${mesh.lods[0].count / 3}+${mesh.lods[1].count / 3}t`);
    }
    console.info(`[trees-synthetic] ${summary.join(' ')}`);
  });

  it('is deterministic across repeated calls and distinguishes variants cleanly', () => {
    const list = plantSpecies();
    const speciesIdx = list.findIndex((s) => s.kind === 'tree');
    const a = generateSyntheticTreeMesh(123456n, speciesIdx, 0);
    const b = generateSyntheticTreeMesh(123456n, speciesIdx, 0);
    expect(a.positions).toEqual(b.positions);
    expect(a.normals).toEqual(b.normals);
    expect(a.indices).toEqual(b.indices);

    const other = generateSyntheticTreeMesh(123456n, speciesIdx, 1 % TREE_VARIANTS);
    expect(other.positions).not.toEqual(a.positions);
  });
});
