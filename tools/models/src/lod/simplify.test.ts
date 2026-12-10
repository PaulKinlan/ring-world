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
  const pos = m.positions;
  if (used) {
    const idx = m.indices;
    for (let i = 0; i < idx.length; i++) {
      const base = (idx[i] as number) * 3;
      const x = pos[base] as number;
      const y = pos[base + 1] as number;
      const z = pos[base + 2] as number;
      if (x < (min[0] as number)) min[0] = x;
      if (x > (max[0] as number)) max[0] = x;
      if (y < (min[1] as number)) min[1] = y;
      if (y > (max[1] as number)) max[1] = y;
      if (z < (min[2] as number)) min[2] = z;
      if (z > (max[2] as number)) max[2] = z;
    }
  } else {
    for (let base = 0; base < pos.length; base += 3) {
      const x = pos[base] as number;
      const y = pos[base + 1] as number;
      const z = pos[base + 2] as number;
      if (x < (min[0] as number)) min[0] = x;
      if (x > (max[0] as number)) max[0] = x;
      if (y < (min[1] as number)) min[1] = y;
      if (y > (max[1] as number)) max[1] = y;
      if (z < (min[2] as number)) min[2] = z;
      if (z > (max[2] as number)) max[2] = z;
    }
  }
  return { min, max };
}

interface MeshMetrics {
  readonly bounds: { min: number[]; max: number[] };
  readonly topology: Topology;
  readonly areaByMaterial: Map<number, number>;
  readonly mixedCount: number;
}

const metricsCache = new WeakMap<SourceMesh, MeshMetrics>();
const weldCache = new WeakMap<Float32Array, { ids: Int32Array; count: number }>();

function getMetrics(m: SourceMesh): MeshMetrics {
  let cached = metricsCache.get(m);
  if (!cached) {
    cached = {
      bounds: bounds(m),
      topology: topology(m),
      areaByMaterial: areaByMaterial(m),
      mixedCount: countMixedMaterialTriangles(m),
    };
    metricsCache.set(m, cached);
  }
  return cached;
}

/** Bounds stay within `tol` of the largest extent of the original. */
function expectBoundsKept(src: SourceMesh, out: SourceMesh, tol = 0.02): void {
  const a = getMetrics(src).bounds;
  const b = bounds(out);
  const extent = Math.max(
    (a.max[0] as number) - (a.min[0] as number),
    (a.max[1] as number) - (a.min[1] as number),
    (a.max[2] as number) - (a.min[2] as number),
  );
  for (let k = 0; k < 3; k++) {
    expect(Math.abs((a.min[k] as number) - (b.min[k] as number))).toBeLessThanOrEqual(tol * extent);
    expect(Math.abs((a.max[k] as number) - (b.max[k] as number))).toBeLessThanOrEqual(tol * extent);
  }
}

function weldPositions(pos: Float32Array): { ids: Int32Array; count: number } {
  let cached = weldCache.get(pos);
  if (cached) return cached;
  const verts = pos.length / 3;
  const out = new Int32Array(verts);
  const u32 = new Uint32Array(pos.buffer, pos.byteOffset, pos.length);
  const ids = new Map<bigint, number>();
  let count = 0;
  for (let v = 0; v < verts; v++) {
    const b = 3 * v;
    // Normalize -0.0 (0x80000000) to +0.0 (0) to match JavaScript string `${-0}` === '0'.
    const x = u32[b] === 0x80000000 ? 0 : (u32[b] as number);
    const y = u32[b + 1] === 0x80000000 ? 0 : (u32[b + 1] as number);
    const z = u32[b + 2] === 0x80000000 ? 0 : (u32[b + 2] as number);
    const key = (BigInt(x) << 64n) | (BigInt(y) << 32n) | BigInt(z);
    let id = ids.get(key);
    if (id === undefined) {
      id = count++;
      ids.set(key, id);
    }
    out[v] = id;
  }
  cached = { ids: out, count };
  weldCache.set(pos, cached);
  return cached;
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
  const { ids: pos, count } = weldPositions(m.positions);
  const stride = Math.max(1, count);
  const directed = new Map<number, number>();
  const undirected = new Map<number, number>();
  const idx = m.indices;
  for (let t = 0; t < idx.length; t += 3) {
    const v0 = pos[idx[t] as number] as number;
    const v1 = pos[idx[t + 1] as number] as number;
    const v2 = pos[idx[t + 2] as number] as number;

    const d0 = v0 * stride + v1;
    const d1 = v1 * stride + v2;
    const d2 = v2 * stride + v0;
    directed.set(d0, (directed.get(d0) ?? 0) + 1);
    directed.set(d1, (directed.get(d1) ?? 0) + 1);
    directed.set(d2, (directed.get(d2) ?? 0) + 1);

    const u0 = v0 < v1 ? v0 * stride + v1 : v1 * stride + v0;
    const u1 = v1 < v2 ? v1 * stride + v2 : v2 * stride + v1;
    const u2 = v2 < v0 ? v2 * stride + v0 : v0 * stride + v2;
    undirected.set(u0, (undirected.get(u0) ?? 0) + 1);
    undirected.set(u1, (undirected.get(u1) ?? 0) + 1);
    undirected.set(u2, (undirected.get(u2) ?? 0) + 1);
  }
  let badEdges = 0;
  for (const n of directed.values()) if (n > 1) badEdges++;

  const parent = new Int32Array(count);
  parent.fill(-1);
  const find = (x: number): number => {
    let r = x;
    while ((parent[r] as number) !== r) r = parent[r] as number;
    let c = x;
    while (c !== r) {
      const next = parent[c] as number;
      parent[c] = r;
      c = next;
    }
    return r;
  };
  let openEdges = 0;
  for (const [key, n] of undirected) {
    if (n > 2) badEdges++;
    if (n !== 1) continue;
    openEdges++;
    const a = Math.floor(key / stride);
    const b = key - a * stride;
    if ((parent[a] as number) === -1) parent[a] = a;
    if ((parent[b] as number) === -1) parent[b] = b;
    parent[find(a)] = find(b);
  }
  let openLoops = 0;
  for (let i = 0; i < count; i++) if (parent[i] === i) openLoops++;
  return { openEdges, openLoops, badEdges };
}

/** Holes, flips, folds and slivers: what a simplified mesh must never have. */
function expectSoundMesh(src: SourceMesh, out: SourceMesh): void {
  const a = getMetrics(src).topology;
  const b = src === out ? a : topology(out);
  expect(b.badEdges).toBe(0);
  expect(b.openLoops).toBe(a.openLoops); // no new hole, no outline lost
  if (a.openEdges === 0) expect(b.openEdges).toBe(0);
  const pos = out.positions;
  const norm = out.normals;
  const idx = out.indices;
  let minLen2 = Infinity;
  let minDot = Infinity;
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = (idx[t] as number) * 3;
    const i1 = (idx[t + 1] as number) * 3;
    const i2 = (idx[t + 2] as number) * 3;
    const ax = pos[i0] as number;
    const ay = pos[i0 + 1] as number;
    const az = pos[i0 + 2] as number;
    const ux = (pos[i1] as number) - ax;
    const uy = (pos[i1 + 1] as number) - ay;
    const uz = (pos[i1 + 2] as number) - az;
    const wx = (pos[i2] as number) - ax;
    const wy = (pos[i2 + 1] as number) - ay;
    const wz = (pos[i2 + 2] as number) - az;
    const nx = uy * wz - uz * wy;
    const ny = uz * wx - ux * wz;
    const nz = ux * wy - uy * wx;
    const len2 = nx * nx + ny * ny + nz * nz;
    if (!(len2 > 0)) {
      minLen2 = len2;
      break;
    }
    if (len2 < minLen2) minLen2 = len2;
    // The triangle faces the same way as its own vertex normals: not flipped.
    const dot =
      nx * ((norm[i0] as number) + (norm[i1] as number) + (norm[i2] as number)) +
      ny * ((norm[i0 + 1] as number) + (norm[i1 + 1] as number) + (norm[i2 + 1] as number)) +
      nz * ((norm[i0 + 2] as number) + (norm[i1 + 2] as number) + (norm[i2 + 2] as number));
    if (!(dot > 0)) {
      minDot = dot;
      break;
    }
    if (dot < minDot) minDot = dot;
  }
  expect(minLen2).toBeGreaterThan(0);
  expect(minDot).toBeGreaterThan(0);
}

function areaByMaterial(m: SourceMesh): Map<number, number> {
  const out = new Map<number, number>();
  const pos = m.positions;
  const idx = m.indices;
  const mats = m.materialIds;
  for (let t = 0; t < idx.length; t += 3) {
    const v0 = idx[t] as number;
    const i0 = v0 * 3;
    const i1 = (idx[t + 1] as number) * 3;
    const i2 = (idx[t + 2] as number) * 3;
    const ax = pos[i0] as number;
    const ay = pos[i0 + 1] as number;
    const az = pos[i0 + 2] as number;
    const ux = (pos[i1] as number) - ax;
    const uy = (pos[i1 + 1] as number) - ay;
    const uz = (pos[i1 + 2] as number) - az;
    const wx = (pos[i2] as number) - ax;
    const wy = (pos[i2 + 1] as number) - ay;
    const wz = (pos[i2 + 2] as number) - az;
    const nx = uy * wz - uz * wy;
    const ny = uz * wx - ux * wz;
    const nz = ux * wy - uy * wx;
    const area = Math.hypot(nx, ny, nz) * 0.5;
    const mat = mats[v0] as number;
    out.set(mat, (out.get(mat) ?? 0) + area);
  }
  return out;
}

function countMixedMaterialTriangles(m: SourceMesh): number {
  let n = 0;
  const idx = m.indices;
  const mats = m.materialIds;
  for (let t = 0; t < idx.length; t += 3) {
    const m0 = mats[idx[t] as number];
    const m1 = mats[idx[t + 1] as number];
    const m2 = mats[idx[t + 2] as number];
    if (m0 !== m1 || m1 !== m2) n++;
  }
  return n;
}

/** Every material keeps its triangles, and each one's area stays within `tol`. */
function expectMaterialsKept(src: SourceMesh, out: SourceMesh, tol: number): void {
  const srcM = getMetrics(src);
  const a = srcM.areaByMaterial;
  const b = areaByMaterial(out);
  expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
  for (const [mat, area] of a) {
    expect(Math.abs((b.get(mat) as number) - area) / area).toBeLessThanOrEqual(tol);
  }
  // No triangle mixes materials unless the source had such triangles.
  if (srcM.mixedCount === 0) expect(countMixedMaterialTriangles(out)).toBe(0);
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
    const m = await measureBudget(() => void buildLods(mesh, 'station'), {
      rounds: 2,
      warmups: 1,
    });
    console.log(
      `buildLods station ${tris(mesh)} tris: ${m.ms.toFixed(1)} ms (${m.normalisedMs.toFixed(1)} ms norm, runner ${m.runnerFactor.toFixed(2)})`,
    );
    expect(m.normalisedMs).toBeLessThan(budgetMs * 10);
  }, 30_000);
});
