import { MODEL_KINDS, MODEL_LIMITS, type SourceMesh } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { buildLods } from './lods.ts';
import { simplifyMesh, simplifyMeshDetailed } from './simplify.ts';
import { box, sheet, uvSphere } from './test-meshes.ts';

const tris = (m: SourceMesh) => m.indices.length / 3;

function bounds(m: SourceMesh, used = true): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const visit = (v: number) => {
    for (let k = 0; k < 3; k++) {
      const x = m.positions[3 * v + k] as number;
      if (x < (min[k] as number)) min[k] = x;
      if (x > (max[k] as number)) max[k] = x;
    }
  };
  if (used) for (const v of m.indices) visit(v);
  else for (let v = 0; v < m.positions.length / 3; v++) visit(v);
  return { min, max };
}

/** Bounds stay within `tol` of the largest extent of the original. */
function expectBoundsKept(src: SourceMesh, out: SourceMesh, tol = 0.02): void {
  const a = bounds(src);
  const b = bounds(out);
  const extent = Math.max(...[0, 1, 2].map((k) => (a.max[k] as number) - (a.min[k] as number)));
  for (let k = 0; k < 3; k++) {
    expect(Math.abs((a.min[k] as number) - (b.min[k] as number))).toBeLessThanOrEqual(tol * extent);
    expect(Math.abs((a.max[k] as number) - (b.max[k] as number))).toBeLessThanOrEqual(tol * extent);
  }
}

function weld(m: SourceMesh): Int32Array {
  const ids = new Map<string, number>();
  const out = new Int32Array(m.positions.length / 3);
  for (let v = 0; v < out.length; v++) {
    const key = `${m.positions[3 * v]},${m.positions[3 * v + 1]},${m.positions[3 * v + 2]}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = ids.size;
      ids.set(key, id);
    }
    out[v] = id;
  }
  return out;
}

function faceNormal(m: SourceMesh, t: number): number[] {
  const p = (c: number) => {
    const v = m.indices[3 * t + c] as number;
    return [0, 1, 2].map((k) => m.positions[3 * v + k] as number);
  };
  const a = p(0);
  const b = p(1);
  const c = p(2);
  const u = [0, 1, 2].map((k) => (b[k] as number) - (a[k] as number));
  const w = [0, 1, 2].map((k) => (c[k] as number) - (a[k] as number));
  return [
    (u[1] as number) * (w[2] as number) - (u[2] as number) * (w[1] as number),
    (u[2] as number) * (w[0] as number) - (u[0] as number) * (w[2] as number),
    (u[0] as number) * (w[1] as number) - (u[1] as number) * (w[0] as number),
  ];
}

interface Topology {
  /** Undirected edges used by one triangle. */
  openEdges: number;
  /** Connected loops of open edges: holes plus the mesh's own outlines. */
  openLoops: number;
  /** Edges used by more than two triangles, or twice in the same direction. */
  badEdges: number;
}

function topology(m: SourceMesh): Topology {
  const pos = weld(m);
  const directed = new Map<string, number>();
  const undirected = new Map<string, number>();
  for (let t = 0; t < tris(m); t++) {
    for (let k = 0; k < 3; k++) {
      const a = pos[m.indices[3 * t + k] as number] as number;
      const b = pos[m.indices[3 * t + ((k + 1) % 3)] as number] as number;
      directed.set(`${a}>${b}`, (directed.get(`${a}>${b}`) ?? 0) + 1);
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      undirected.set(key, (undirected.get(key) ?? 0) + 1);
    }
  }
  let badEdges = 0;
  for (const n of directed.values()) if (n > 1) badEdges++;
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r) as number;
    return r;
  };
  let openEdges = 0;
  for (const [key, n] of undirected) {
    if (n > 2) badEdges++;
    if (n !== 1) continue;
    openEdges++;
    const [a, b] = key.split('-').map(Number) as [number, number];
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    parent.set(find(a), find(b));
  }
  let openLoops = 0;
  for (const [x, p] of parent) if (x === p) openLoops++;
  return { openEdges, openLoops, badEdges };
}

/** Holes, flips, folds and slivers: what a simplified mesh must never have. */
function expectSoundMesh(src: SourceMesh, out: SourceMesh): void {
  const a = topology(src);
  const b = topology(out);
  expect(b.badEdges).toBe(0);
  expect(b.openLoops).toBe(a.openLoops); // no new hole, no outline lost
  if (a.openEdges === 0) expect(b.openEdges).toBe(0);
  for (let t = 0; t < tris(out); t++) {
    const n = faceNormal(out, t);
    const len = Math.hypot(n[0] as number, n[1] as number, n[2] as number);
    expect(len).toBeGreaterThan(0);
    // The triangle faces the same way as its own vertex normals: not flipped.
    let dot = 0;
    for (let c = 0; c < 3; c++) {
      const v = out.indices[3 * t + c] as number;
      for (let k = 0; k < 3; k++) dot += (n[k] as number) * (out.normals[3 * v + k] as number);
    }
    expect(dot).toBeGreaterThan(0);
  }
}

function areaByMaterial(m: SourceMesh): Map<number, number> {
  const out = new Map<number, number>();
  for (let t = 0; t < tris(m); t++) {
    const n = faceNormal(m, t);
    const area = Math.hypot(n[0] as number, n[1] as number, n[2] as number) / 2;
    const mat = m.materialIds[m.indices[3 * t] as number] as number;
    out.set(mat, (out.get(mat) ?? 0) + area);
  }
  return out;
}

/** Every material keeps its triangles, and each one's area stays within `tol`. */
function expectMaterialsKept(src: SourceMesh, out: SourceMesh, tol: number): void {
  const a = areaByMaterial(src);
  const b = areaByMaterial(out);
  expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
  for (const [mat, area] of a) {
    expect(Math.abs((b.get(mat) as number) - area) / area).toBeLessThanOrEqual(tol);
  }
  // No triangle mixes materials unless the source had such triangles.
  const mixed = (m: SourceMesh) => {
    let n = 0;
    for (let t = 0; t < tris(m); t++) {
      const ids = [0, 1, 2].map((c) => m.materialIds[m.indices[3 * t + c] as number]);
      if (ids[0] !== ids[1] || ids[1] !== ids[2]) n++;
    }
    return n;
  };
  if (mixed(src) === 0) expect(mixed(out)).toBe(0);
}

describe('test meshes', () => {
  it('are sound to begin with', () => {
    for (const m of [uvSphere(16, 24), box(6), sheet(12)]) expectSoundMesh(m, m);
    expect(topology(uvSphere(16, 24)).openEdges).toBe(0);
    expect(topology(box(6)).openEdges).toBe(0);
    expect(topology(sheet(12)).openLoops).toBe(1);
  });
});

describe('simplifyMesh', () => {
  const cases: [string, SourceMesh, number][] = [
    ['sphere', uvSphere(40, 60), 600],
    ['box', box(20), 1000],
    ['sheet', sheet(40), 400],
  ];

  for (const [name, mesh, target] of cases) {
    describe(name, () => {
      const r = simplifyMeshDetailed(mesh, target);
      const out = r.mesh;

      it('falls to the target', () => {
        expect(tris(out)).toBeLessThanOrEqual(target);
        expect(tris(out)).toBeGreaterThanOrEqual(target - 2);
        expect(r.relaxation).toBe(0); // reached without giving up any border
      });

      it('keeps the bounds within 2%', () => expectBoundsKept(mesh, out));

      it('makes no holes, flips or slivers', () => expectSoundMesh(mesh, out));

      it('keeps every material and its area', () => expectMaterialsKept(mesh, out, 0.05));

      it('shares the vertex arrays and makes only a new index buffer', () => {
        expect(out.positions).toBe(mesh.positions);
        expect(out.normals).toBe(mesh.normals);
        expect(out.uvs).toBe(mesh.uvs);
        expect(out.materialIds).toBe(mesh.materialIds);
        expect(out.indices).not.toBe(mesh.indices);
      });

      it('gives the same output for the same input', () => {
        const again = simplifyMesh(mesh, target);
        expect(Array.from(again.indices)).toEqual(Array.from(out.indices));
      });
    });
  }

  it('keeps the box a box: its corners and edges do not move', () => {
    const mesh = box(10);
    const out = simplifyMesh(mesh, 12);
    expect(tris(out)).toBe(12);
    expect(bounds(out)).toEqual(bounds(mesh));
    expectSoundMesh(mesh, out);
    expectMaterialsKept(mesh, out, 1e-6);
  });

  it('keeps the open outline of a sheet', () => {
    const mesh = sheet(30);
    const out = simplifyMesh(mesh, 200);
    const a = topology(mesh);
    const b = topology(out);
    expect(b.openLoops).toBe(a.openLoops);
    expectBoundsKept(mesh, out);
  });

  it('returns a mesh already under the target unchanged', () => {
    const mesh = box(3);
    expect(simplifyMesh(mesh, tris(mesh))).toBe(mesh);
    expect(simplifyMesh(mesh, tris(mesh) + 100)).toBe(mesh);
  });

  it('relaxes its rules only when the strict pass cannot reach the target', () => {
    const mesh = box(4);
    const r = simplifyMeshDetailed(mesh, 8); // a box needs 12 with its corners and faces kept
    expect(r.triangles).toBeLessThanOrEqual(8);
    expect(r.relaxation).toBeGreaterThan(0);
    expectSoundMesh(mesh, r.mesh);
  });

  it('rejects a bad target, invalid mesh shape, or non-finite positions', () => {
    const mesh = box(2);
    expect(() => simplifyMesh(mesh, -1)).toThrow(RangeError);
    expect(() => simplifyMesh(mesh, 1.5)).toThrow(RangeError);
    expect(() => simplifyMesh({ ...mesh, indices: mesh.indices.slice(0, 4) }, 1)).toThrow(
      RangeError,
    );
    expect(() => simplifyMesh(null as unknown as SourceMesh, 1)).toThrow(RangeError);
    expect(() => simplifyMesh([] as unknown as SourceMesh, 1)).toThrow(RangeError);
    expect(() => simplifyMesh({ ...mesh, normals: mesh.normals.slice(0, 3) }, 1)).toThrow(
      RangeError,
    );
    const badPos = new Float32Array(mesh.positions);
    badPos[0] = Number.NaN;
    expect(() => simplifyMesh({ ...mesh, positions: badPos }, 1)).toThrow(/not finite/);
  });
});

describe('buildLods', () => {
  for (const kind of MODEL_KINDS) {
    it(`brings a ${kind} under its three ceilings`, () => {
      const ceilings = MODEL_LIMITS[kind].maxTrianglesPerLod;
      // A little over the finest ceiling, so every level has work to do.
      const mesh = uvSphere(
        Math.ceil(Math.sqrt((ceilings[0] * 1.3) / 2)) + 1,
        Math.ceil(Math.sqrt((ceilings[0] * 1.3) / 2)),
      );
      expect(tris(mesh)).toBeGreaterThan(ceilings[0]);
      const lods = buildLods(mesh, kind);
      expect(lods).toHaveLength(3);
      lods.forEach((lod, level) => {
        expect(tris(lod)).toBeLessThanOrEqual(ceilings[level] as number);
        expect(lod.positions).toBe(mesh.positions);
        expectBoundsKept(mesh, lod);
        expectSoundMesh(mesh, lod);
        expectMaterialsKept(mesh, lod, 0.05);
      });
    });
  }

  it('keeps a small model as it is', () => {
    const mesh = box(2);
    const [l0, l1, l2] = buildLods(mesh, 'prop');
    expect(l0).toBe(mesh);
    expect(l1).toBe(mesh);
    expect(l2).toBe(mesh);
  });

  it('rejects unknown or prototype-inherited model kinds', () => {
    const mesh = box(2);
    expect(() => buildLods(mesh, '__proto__' as unknown as 'prop')).toThrow(RangeError);
    expect(() => buildLods(mesh, 'toString' as unknown as 'prop')).toThrow(RangeError);
  });

  it('builds a station-sized model within budget', async () => {
    // Budget: 150 ms for a 19,800-triangle model to all three levels on the reference machine.
    // The test fails only at ten times that (AGENTS.md rule 9); `pnpm bench` holds the real one.
    const budgetMs = 150;
    const mesh = uvSphere(100, 100, 20);
    const m = await measureBudget(() => void buildLods(mesh, 'station'), { rounds: 3, warmups: 1 });
    console.log(
      `buildLods station ${tris(mesh)} tris: ${m.ms.toFixed(1)} ms (${m.normalisedMs.toFixed(1)} ms norm, runner ${m.runnerFactor.toFixed(2)})`,
    );
    expect(m.normalisedMs).toBeLessThan(budgetMs * 10);
  });
});
