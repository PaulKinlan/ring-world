// Tests for procedural `orbital-shuttle` (`craft`) and `geothermal-bathhouse` (`ruin`) 3D generators:
//   - Closed 2-manifold CCW outward geometry (0 open edges, 0 non-manifold edges, 0 degenerate tris)
//   - Grounded on y = 0, +z alignment, symmetric base, valid MODEL_BASE_MATERIALS
//   - Clean `loadGeneratorMesh` -> `buildLods` (3 progressive LODs) -> `encodeModelGlb` -> `decodeModelGlb`
//   - Byte-exact SHA-256 determinism across repeated builds
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isModelMaterialName, MODEL_LIMITS, type SourceMesh } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  buildGeothermalBathhouseModel,
  GEOTHERMAL_BATHHOUSE_MATERIALS,
  GEOTHERMAL_BATHHOUSE_SIZE,
} from '../generate/geothermal-bathhouse.ts';
import {
  buildOrbitalShuttleModel,
  ORBITAL_SHUTTLE_MATERIALS,
  ORBITAL_SHUTTLE_SIZE,
} from '../generate/orbital-shuttle.ts';
import {
  bakeMasks,
  buildLods,
  decodeModelGlb,
  encodeModelGlb,
  loadGeneratorMesh,
  packSharedLods,
} from './index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const GEN_DIR = resolve(HERE, '..', 'generate');

interface MeshMetrics {
  vertexCount: number;
  triCount: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  openEdges: number;
  nonManifoldEdges: number;
  degenerateTris: number;
  signedVolume: number;
  usedMaterials: Set<number>;
}

function analyseMesh(mesh: SourceMesh): MeshMetrics {
  const { positions, normals, uvs, materialIds, indices } = mesh;
  const vertexCount = positions.length / 3;
  const triCount = indices.length / 3;
  expect(normals.length).toBe(positions.length);
  expect(uvs.length).toBe(vertexCount * 2);
  expect(materialIds.length).toBe(vertexCount);

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  const posMap = new Map<string, number>();
  const vertToPos = new Int32Array(vertexCount);
  const usedMaterials = new Set<number>();

  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3] ?? 0;
    const y = positions[i * 3 + 1] ?? 0;
    const z = positions[i * 3 + 2] ?? 0;
    const nx = normals[i * 3] ?? 0;
    const ny = normals[i * 3 + 1] ?? 0;
    const nz = normals[i * 3 + 2] ?? 0;
    const u = uvs[i * 2] ?? 0;
    const v = uvs[i * 2 + 1] ?? 0;
    expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
    expect(Math.hypot(nx, ny, nz)).toBeGreaterThan(0.95);
    expect(u).toBeGreaterThanOrEqual(-1e-4);
    expect(u).toBeLessThanOrEqual(1 + 1e-4);
    expect(v).toBeGreaterThanOrEqual(-1e-4);
    expect(v).toBeLessThanOrEqual(1 + 1e-4);

    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;

    usedMaterials.add(materialIds[i] ?? 0);

    const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let pid = posMap.get(key);
    if (pid === undefined) {
      pid = posMap.size;
      posMap.set(key, pid);
    }
    vertToPos[i] = pid;
  }

  const directed = new Map<string, number>();
  const undirected = new Map<string, number>();
  let degenerateTris = 0;
  let vol6 = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] ?? 0;
    const i1 = indices[t * 3 + 1] ?? 0;
    const i2 = indices[t * 3 + 2] ?? 0;
    const p0 = vertToPos[i0] ?? 0;
    const p1 = vertToPos[i1] ?? 0;
    const p2 = vertToPos[i2] ?? 0;
    if (p0 === p1 || p1 === p2 || p2 === p0) {
      degenerateTris++;
      continue;
    }

    const ax = positions[i0 * 3] ?? 0;
    const ay = positions[i0 * 3 + 1] ?? 0;
    const az = positions[i0 * 3 + 2] ?? 0;
    const bx = positions[i1 * 3] ?? 0;
    const by = positions[i1 * 3 + 1] ?? 0;
    const bz = positions[i1 * 3 + 2] ?? 0;
    const cx = positions[i2 * 3] ?? 0;
    const cy = positions[i2 * 3 + 1] ?? 0;
    const cz = positions[i2 * 3 + 2] ?? 0;

    const ex = bx - ax;
    const ey = by - ay;
    const ez = bz - az;
    const fx = cx - ax;
    const fy = cy - ay;
    const fz = cz - az;
    const area2 = Math.hypot(ey * fz - ez * fy, ez * fx - ex * fz, ex * fy - ey * fx);
    if (area2 < 1e-10) {
      degenerateTris++;
      continue;
    }

    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);

    const edges: readonly [number, number][] = [
      [p0, p1],
      [p1, p2],
      [p2, p0],
    ];
    for (const [a, b] of edges) {
      const dk = `${a}->${b}`;
      directed.set(dk, (directed.get(dk) ?? 0) + 1);
      const uk = a < b ? `${a}-${b}` : `${b}-${a}`;
      undirected.set(uk, (undirected.get(uk) ?? 0) + 1);
    }
  }

  let openEdges = 0;
  let nonManifoldEdges = 0;
  for (const [uk, count] of undirected) {
    if (count === 1) {
      openEdges++;
    } else if (count !== 2) {
      nonManifoldEdges++;
    } else {
      const [aStr, bStr] = uk.split('-');
      const fwd = directed.get(`${aStr}->${bStr}`) ?? 0;
      const rev = directed.get(`${bStr}->${aStr}`) ?? 0;
      if (fwd !== 1 || rev !== 1) nonManifoldEdges++;
    }
  }

  return {
    vertexCount,
    triCount,
    minX,
    maxX,
    minY,
    maxY,
    minZ,
    maxZ,
    openEdges,
    nonManifoldEdges,
    degenerateTris,
    signedVolume: vol6 / 6,
    usedMaterials,
  };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('orbital-shuttle procedural O-Neill commuter craft generator', () => {
  it('builds a closed CCW 2-manifold shuttle grounded on y = 0 with +z nose', () => {
    const { mesh, materials } = buildOrbitalShuttleModel();
    expect(materials).toEqual(ORBITAL_SHUTTLE_MATERIALS);
    for (const name of materials) {
      expect(isModelMaterialName(name)).toBe(true);
    }

    const m = analyseMesh(mesh);
    expect(m.openEdges).toBe(0);
    expect(m.nonManifoldEdges).toBe(0);
    expect(m.degenerateTris).toBe(0);
    expect(m.signedVolume).toBeGreaterThan(18);
    expect(m.minY).toBeCloseTo(0, 4);
    expect(m.maxY).toBeCloseTo(ORBITAL_SHUTTLE_SIZE.heightM, 1);
    expect(m.maxX - m.minX).toBeCloseTo(ORBITAL_SHUTTLE_SIZE.widthM, 1);
    expect(m.maxZ - m.minZ).toBeCloseTo(ORBITAL_SHUTTLE_SIZE.lengthM, 1);
    expect(Math.abs(m.minX + m.maxX)).toBeLessThan(0.05);
    expect(m.usedMaterials.size).toBe(ORBITAL_SHUTTLE_MATERIALS.length);
  });

  it('loads via loadGeneratorMesh, builds 3 progressive craft LODs, and encodes deterministic GLB', async () => {
    const filePath = resolve(GEN_DIR, 'orbital-shuttle.ts');
    const loadedA = await loadGeneratorMesh(filePath, { exportName: 'buildOrbitalShuttleModel' });
    const loadedB = await loadGeneratorMesh(filePath, { exportName: 'buildOrbitalShuttleModel' });

    expect(loadedA.materials).toEqual(ORBITAL_SHUTTLE_MATERIALS);
    const lods = buildLods(loadedA.mesh, 'craft');
    expect(lods).toHaveLength(3);

    const limits = MODEL_LIMITS.craft.maxTrianglesPerLod;
    const triCounts = lods.map((l) => l.indices.length / 3);
    expect(triCounts[0]).toBeLessThanOrEqual(limits[0]);
    expect(triCounts[1]).toBeLessThanOrEqual(limits[1]);
    expect(triCounts[2]).toBeLessThanOrEqual(limits[2]);
    expect(triCounts[0] ?? 0).toBeGreaterThan(triCounts[1] ?? 0);
    expect(triCounts[1] ?? 0).toBeGreaterThan(triCounts[2] ?? 0);

    const { combined, ranges } = packSharedLods(lods);
    const masks = bakeMasks(combined);
    const glbA = encodeModelGlb(combined, masks, { lods: ranges });

    const lodsB = buildLods(loadedB.mesh, 'craft');
    const packedB = packSharedLods(lodsB);
    const glbB = encodeModelGlb(packedB.combined, bakeMasks(packedB.combined), {
      lods: packedB.ranges,
    });

    expect(sha256Hex(glbA)).toBe(sha256Hex(glbB));
    expect(glbA.byteLength).toBeLessThan(1024 * 1024);

    const decoded = decodeModelGlb(glbA);
    expect(decoded.positions.length / 3).toBe(combined.positions.length / 3);
    expect(decoded.lods).toHaveLength(3);

    console.log(
      `[shuttle-bathhouse] orbital-shuttle: verts=${decoded.positions.length / 3}, lodTris=[${triCounts.join(', ')}], glb=${glbA.byteLength} B`,
    );
  });
});

describe('geothermal-bathhouse procedural hot-spring ruin generator', () => {
  it('builds a closed CCW 2-manifold basalt pavilion grounded on y = 0 with +z entry stairs', () => {
    const { mesh, materials } = buildGeothermalBathhouseModel();
    expect(materials).toEqual(GEOTHERMAL_BATHHOUSE_MATERIALS);
    for (const name of materials) {
      expect(isModelMaterialName(name)).toBe(true);
    }

    const m = analyseMesh(mesh);
    expect(m.openEdges).toBe(0);
    expect(m.nonManifoldEdges).toBe(0);
    expect(m.degenerateTris).toBe(0);
    expect(m.signedVolume).toBeGreaterThan(35);
    expect(m.minY).toBeCloseTo(0, 4);
    expect(m.maxY).toBeCloseTo(GEOTHERMAL_BATHHOUSE_SIZE.heightM, 1);
    expect(m.maxX - m.minX).toBeCloseTo(GEOTHERMAL_BATHHOUSE_SIZE.widthM, 1);
    expect(m.maxZ - m.minZ).toBeCloseTo(GEOTHERMAL_BATHHOUSE_SIZE.depthM, 1);
    expect(Math.abs(m.minX + m.maxX)).toBeLessThan(0.05);
    expect(m.usedMaterials.size).toBe(GEOTHERMAL_BATHHOUSE_MATERIALS.length);
  });

  it('loads via loadGeneratorMesh, builds 3 progressive ruin LODs, and encodes deterministic GLB', async () => {
    const filePath = resolve(GEN_DIR, 'geothermal-bathhouse.ts');
    const loadedA = await loadGeneratorMesh(filePath, {
      exportName: 'buildGeothermalBathhouseModel',
    });
    const loadedB = await loadGeneratorMesh(filePath, {
      exportName: 'buildGeothermalBathhouseModel',
    });

    expect(loadedA.materials).toEqual(GEOTHERMAL_BATHHOUSE_MATERIALS);
    const lods = buildLods(loadedA.mesh, 'ruin');
    expect(lods).toHaveLength(3);

    const limits = MODEL_LIMITS.ruin.maxTrianglesPerLod;
    const triCounts = lods.map((l) => l.indices.length / 3);
    expect(triCounts[0]).toBeLessThanOrEqual(limits[0]);
    expect(triCounts[1]).toBeLessThanOrEqual(limits[1]);
    expect(triCounts[2]).toBeLessThanOrEqual(limits[2]);
    expect(triCounts[0] ?? 0).toBeGreaterThan(triCounts[1] ?? 0);
    expect(triCounts[1] ?? 0).toBeGreaterThan(triCounts[2] ?? 0);

    const { combined, ranges } = packSharedLods(lods);
    const masks = bakeMasks(combined);
    const glbA = encodeModelGlb(combined, masks, { lods: ranges });

    const lodsB = buildLods(loadedB.mesh, 'ruin');
    const packedB = packSharedLods(lodsB);
    const glbB = encodeModelGlb(packedB.combined, bakeMasks(packedB.combined), {
      lods: packedB.ranges,
    });

    expect(sha256Hex(glbA)).toBe(sha256Hex(glbB));
    expect(glbA.byteLength).toBeLessThan(1024 * 1024);

    const decoded = decodeModelGlb(glbA);
    expect(decoded.positions.length / 3).toBe(combined.positions.length / 3);
    expect(decoded.lods).toHaveLength(3);

    console.log(
      `[shuttle-bathhouse] geothermal-bathhouse: verts=${decoded.positions.length / 3}, lodTris=[${triCounts.join(', ')}], glb=${glbA.byteLength} B`,
    );
  });
});
