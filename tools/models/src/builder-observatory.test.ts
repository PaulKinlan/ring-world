import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isModelMaterialName, MODEL_LIMITS, type ModelKind, type SourceMesh } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  ARCH_SUNDIAL_MATERIALS,
  ARCH_SUNDIAL_SIZE,
  buildArchSundialModel,
} from '../generate/arch-sundial.ts';
import {
  buildRimObservatoryModel,
  RIM_OBSERVATORY_MATERIALS,
  RIM_OBSERVATORY_SIZE,
} from '../generate/rim-observatory.ts';
import {
  bakeMasks,
  buildLods,
  decodeModelGlb,
  encodeModelGlb,
  loadGeneratorMesh,
  packSharedLods,
} from './index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ARCH_SUNDIAL_PATH = resolve(HERE, '../generate/arch-sundial.ts');
const RIM_OBSERVATORY_PATH = resolve(HERE, '../generate/rim-observatory.ts');

interface Bounds3 {
  min: [number, number, number];
  max: [number, number, number];
}

function measureBounds(mesh: SourceMesh): Bounds3 {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i] ?? 0;
    const y = mesh.positions[i + 1] ?? 0;
    const z = mesh.positions[i + 2] ?? 0;
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  }
  return { min, max };
}

function inspectManifold(mesh: SourceMesh): {
  openEdges: number;
  nonManifoldEdges: number;
  degenerateTris: number;
  signedVolumeM3: number;
  triCount: number;
} {
  const posKeyToId = new Map<string, number>();
  const vertToPosId = new Int32Array(mesh.positions.length / 3);
  const weldedPos: [number, number, number][] = [];

  for (let v = 0; v < vertToPosId.length; v++) {
    const x = mesh.positions[v * 3] ?? 0;
    const y = mesh.positions[v * 3 + 1] ?? 0;
    const z = mesh.positions[v * 3 + 2] ?? 0;
    const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let id = posKeyToId.get(key);
    if (id === undefined) {
      id = weldedPos.length;
      posKeyToId.set(key, id);
      weldedPos.push([x, y, z]);
    }
    vertToPosId[v] = id;
  }

  const directedCounts = new Map<string, number>();
  const undirectedCounts = new Map<string, number>();
  let degenerateTris = 0;
  let vol6 = 0;

  const triCount = mesh.indices.length / 3;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = vertToPosId[mesh.indices[i] ?? 0] ?? 0;
    const b = vertToPosId[mesh.indices[i + 1] ?? 0] ?? 0;
    const c = vertToPosId[mesh.indices[i + 2] ?? 0] ?? 0;
    if (a === b || b === c || c === a) {
      degenerateTris++;
      continue;
    }
    const pa = weldedPos[a] ?? [0, 0, 0];
    const pb = weldedPos[b] ?? [0, 0, 0];
    const pc = weldedPos[c] ?? [0, 0, 0];
    const e1x = pb[0] - pa[0];
    const e1y = pb[1] - pa[1];
    const e1z = pb[2] - pa[2];
    const e2x = pc[0] - pa[0];
    const e2y = pc[1] - pa[1];
    const e2z = pc[2] - pa[2];
    const area2 = Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
    if (area2 < 1e-10) degenerateTris++;

    vol6 +=
      pa[0] * (pb[1] * pc[2] - pb[2] * pc[1]) +
      pa[1] * (pb[2] * pc[0] - pb[0] * pc[2]) +
      pa[2] * (pb[0] * pc[1] - pb[1] * pc[0]);

    for (const [u, w] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const dk = `${u}->${w}`;
      directedCounts.set(dk, (directedCounts.get(dk) ?? 0) + 1);
      const lo = Math.min(u, w);
      const hi = Math.max(u, w);
      const uk = `${lo}-${hi}`;
      undirectedCounts.set(uk, (undirectedCounts.get(uk) ?? 0) + 1);
    }
  }

  let openEdges = 0;
  let nonManifoldEdges = 0;
  for (const [uk, count] of undirectedCounts) {
    if (count === 1) {
      openEdges++;
    } else if (count !== 2) {
      nonManifoldEdges++;
    } else {
      const parts = uk.split('-');
      const lo = Number(parts[0]);
      const hi = Number(parts[1]);
      if (
        (directedCounts.get(`${lo}->${hi}`) ?? 0) !== 1 ||
        (directedCounts.get(`${hi}->${lo}`) ?? 0) !== 1
      ) {
        nonManifoldEdges++;
      }
    }
  }

  return {
    openEdges,
    nonManifoldEdges,
    degenerateTris,
    signedVolumeM3: vol6 / 6,
    triCount,
  };
}

function assertValidSourceMesh(mesh: SourceMesh, materials: readonly string[]): void {
  const vertexCount = mesh.positions.length / 3;
  expect(vertexCount).toBeGreaterThan(200);
  expect(mesh.normals.length).toBe(vertexCount * 3);
  expect(mesh.uvs.length).toBe(vertexCount * 2);
  expect(mesh.materialIds.length).toBe(vertexCount);
  expect(mesh.indices.length % 3).toBe(0);
  expect(mesh.indices.length).toBeGreaterThan(600);

  for (let v = 0; v < vertexCount; v++) {
    const nx = mesh.normals[v * 3] ?? 0;
    const ny = mesh.normals[v * 3 + 1] ?? 0;
    const nz = mesh.normals[v * 3 + 2] ?? 0;
    const len = Math.hypot(nx, ny, nz);
    expect(Number.isFinite(len)).toBe(true);
    expect(len).toBeGreaterThan(0.99);
    expect(len).toBeLessThan(1.01);

    const u = mesh.uvs[v * 2] ?? -1;
    const tv = mesh.uvs[v * 2 + 1] ?? -1;
    expect(u).toBeGreaterThanOrEqual(0);
    expect(u).toBeLessThanOrEqual(1);
    expect(tv).toBeGreaterThanOrEqual(0);
    expect(tv).toBeLessThanOrEqual(1);
  }

  expect(materials.length).toBeGreaterThan(0);
  expect(materials.length).toBeLessThanOrEqual(8);
  expect(new Set(materials).size).toBe(materials.length);
  for (const name of materials) {
    expect(isModelMaterialName(name)).toBe(true);
  }

  const usedMaterials = new Set<number>();
  for (let i = 0; i < mesh.indices.length; i++) {
    const idx = mesh.indices[i] ?? -1;
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(idx).toBeLessThan(vertexCount);
    const matId = mesh.materialIds[idx] ?? 255;
    expect(matId).toBeLessThan(materials.length);
    usedMaterials.add(matId);
  }
  expect(usedMaterials.size).toBe(materials.length);
}

function encodePipelineGlb(mesh: SourceMesh, kind: ModelKind) {
  const lods = buildLods(mesh, kind);
  const { combined, ranges } = packSharedLods(lods);
  const masks = bakeMasks(combined);
  const bytes = encodeModelGlb(combined, masks, { lods: ranges });
  const decoded = decodeModelGlb(bytes);
  return { lods, combined, ranges, masks, bytes, decoded };
}

describe('arch-sundial procedural meridian sanctuary ruin generator', () => {
  it('builds a closed CCW 2-manifold meridian arch-dial grounded on y = 0 with +z ceremonial approach', () => {
    const { mesh, materials } = buildArchSundialModel();
    assertValidSourceMesh(mesh, materials);
    expect(materials).toEqual(ARCH_SUNDIAL_MATERIALS);

    const topo = inspectManifold(mesh);
    expect(topo.degenerateTris).toBe(0);
    expect(topo.openEdges).toBe(0);
    expect(topo.nonManifoldEdges).toBe(0);
    expect(topo.signedVolumeM3).toBeGreaterThan(80);

    const bounds = measureBounds(mesh);
    const width = bounds.max[0] - bounds.min[0];
    const height = bounds.max[1] - bounds.min[1];
    const depth = bounds.max[2] - bounds.min[2];

    expect(bounds.min[1]).toBeCloseTo(0, 2);
    expect(Math.abs(bounds.min[0] + bounds.max[0])).toBeLessThan(0.05);
    expect(width).toBeGreaterThan(ARCH_SUNDIAL_SIZE.widthM - 0.6);
    expect(width).toBeLessThan(ARCH_SUNDIAL_SIZE.widthM + 0.6);
    expect(height).toBeGreaterThan(ARCH_SUNDIAL_SIZE.heightM - 0.35);
    expect(height).toBeLessThan(ARCH_SUNDIAL_SIZE.heightM + 0.2);
    expect(depth).toBeGreaterThan(ARCH_SUNDIAL_SIZE.depthM - 0.5);
    expect(depth).toBeLessThan(ARCH_SUNDIAL_SIZE.depthM + 0.5);

    // Ceremonial +z approach steps extend further +z (~4.45 m) than rear terrace (-3.45 m).
    expect(bounds.max[2]).toBeGreaterThan(4.3);
    expect(bounds.max[2]).toBeGreaterThan(Math.abs(bounds.min[2]) + 0.8);
  });

  it('loads via loadGeneratorMesh, builds 3 progressive ruin LODs, and encodes deterministic GLB', async () => {
    const loaded = await loadGeneratorMesh(ARCH_SUNDIAL_PATH);
    expect(loaded.materials).toEqual(ARCH_SUNDIAL_MATERIALS);

    const run1 = encodePipelineGlb(loaded.mesh, 'ruin');
    const run2 = encodePipelineGlb(buildArchSundialModel().mesh, 'ruin');

    const limits = MODEL_LIMITS.ruin.maxTrianglesPerLod;
    const triCounts = run1.lods.map((lod) => lod.indices.length / 3);
    expect(triCounts).toHaveLength(3);
    expect(triCounts[0]).toBeLessThanOrEqual(limits[0]);
    expect(triCounts[1]).toBeLessThanOrEqual(limits[1]);
    expect(triCounts[2]).toBeLessThanOrEqual(limits[2]);
    expect(triCounts[0] ?? 0).toBeGreaterThan(triCounts[1] ?? 0);
    expect(triCounts[1] ?? 0).toBeGreaterThan(triCounts[2] ?? 0);

    expect(run1.bytes.byteLength).toBeGreaterThan(10_000);
    expect(run1.bytes.byteLength).toBeLessThan(1_048_576);
    expect(run1.decoded.lods).toHaveLength(3);
    expect(run1.decoded.positions.length).toBe(run1.combined.positions.length);
    expect(run1.decoded.masks.length).toBe(run1.masks.length);
    expect(run1.decoded.boundsM.radius).toBeGreaterThan(0);

    const hash1 = createHash('sha256').update(run1.bytes).digest('hex');
    const hash2 = createHash('sha256').update(run2.bytes).digest('hex');
    expect(hash1).toBe(hash2);
    console.info(
      `[builder-observatory] arch-sundial: verts=${loaded.mesh.positions.length / 3}, lodTris=[${triCounts.join(', ')}], glb=${run1.bytes.byteLength} B`,
    );
  });
});

describe('rim-observatory procedural highland station generator', () => {
  it('builds a closed CCW 2-manifold observatory dome grounded on y = 0 with +z portico & skyward lens', () => {
    const { mesh, materials } = buildRimObservatoryModel();
    assertValidSourceMesh(mesh, materials);
    expect(materials).toEqual(RIM_OBSERVATORY_MATERIALS);

    const topo = inspectManifold(mesh);
    expect(topo.degenerateTris).toBe(0);
    expect(topo.openEdges).toBe(0);
    expect(topo.nonManifoldEdges).toBe(0);
    expect(topo.signedVolumeM3).toBeGreaterThan(160);

    const bounds = measureBounds(mesh);
    const width = bounds.max[0] - bounds.min[0];
    const height = bounds.max[1] - bounds.min[1];
    const depth = bounds.max[2] - bounds.min[2];

    expect(bounds.min[1]).toBeCloseTo(0, 2);
    expect(Math.abs(bounds.min[0] + bounds.max[0])).toBeLessThan(0.05);
    expect(width).toBeGreaterThan(RIM_OBSERVATORY_SIZE.widthM - 0.5);
    expect(width).toBeLessThan(RIM_OBSERVATORY_SIZE.widthM + 0.5);
    expect(height).toBeGreaterThan(RIM_OBSERVATORY_SIZE.heightM - 0.2);
    expect(height).toBeLessThan(RIM_OBSERVATORY_SIZE.heightM + 0.2);
    expect(depth).toBeGreaterThan(RIM_OBSERVATORY_SIZE.depthM - 0.5);
    expect(depth).toBeLessThan(RIM_OBSERVATORY_SIZE.depthM + 0.5);

    // +z entry portico & approach stairs project further +z (~5.76 m) than rear foundation (-5.45 m).
    expect(bounds.max[2]).toBeGreaterThan(5.6);
    expect(bounds.max[2]).toBeGreaterThan(Math.abs(bounds.min[2]) + 0.2);
  });

  it('loads via loadGeneratorMesh, builds 3 progressive station LODs, and encodes deterministic GLB', async () => {
    const loaded = await loadGeneratorMesh(RIM_OBSERVATORY_PATH);
    expect(loaded.materials).toEqual(RIM_OBSERVATORY_MATERIALS);

    const run1 = encodePipelineGlb(loaded.mesh, 'station');
    const run2 = encodePipelineGlb(buildRimObservatoryModel().mesh, 'station');

    const limits = MODEL_LIMITS.station.maxTrianglesPerLod;
    const triCounts = run1.lods.map((lod) => lod.indices.length / 3);
    expect(triCounts).toHaveLength(3);
    expect(triCounts[0]).toBeLessThanOrEqual(limits[0]);
    expect(triCounts[1]).toBeLessThanOrEqual(limits[1]);
    expect(triCounts[2]).toBeLessThanOrEqual(limits[2]);
    expect(triCounts[0] ?? 0).toBeGreaterThan(triCounts[1] ?? 0);
    expect(triCounts[1] ?? 0).toBeGreaterThan(triCounts[2] ?? 0);

    expect(run1.bytes.byteLength).toBeGreaterThan(10_000);
    expect(run1.bytes.byteLength).toBeLessThan(1_048_576);
    expect(run1.decoded.lods).toHaveLength(3);
    expect(run1.decoded.positions.length).toBe(run1.combined.positions.length);
    expect(run1.decoded.masks.length).toBe(run1.masks.length);
    expect(run1.decoded.boundsM.radius).toBeGreaterThan(0);

    const hash1 = createHash('sha256').update(run1.bytes).digest('hex');
    const hash2 = createHash('sha256').update(run2.bytes).digest('hex');
    expect(hash1).toBe(hash2);
    console.info(
      `[builder-observatory] rim-observatory: verts=${loaded.mesh.positions.length / 3}, lodTris=[${triCounts.join(', ')}], glb=${run1.bytes.byteLength} B`,
    );
  });
});
