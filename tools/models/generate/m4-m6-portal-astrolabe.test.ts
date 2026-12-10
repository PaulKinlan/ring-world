// Tests for M4 `maglev-portal-arch` (`station`) and M3/M6 `builders-astrolabe-shrine` (`ruin`)
// procedural 3D model generators:
//   - Closed 2-manifold CCW outward geometry (0 open edges, 0 non-manifold edges, 0 degenerate tris)
//   - Grounded on y = 0, +z forward alignment, x = 0 symmetry, all 7 MODEL_BASE_MATERIALS
//   - Clean `loadGeneratorMesh` -> `buildLods` (3 progressive LODs, LOD0 <= 6,500 tris) -> GLB
//   - Byte-exact SHA-256 determinism across repeated builds
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isModelMaterialName, MODEL_LIMITS, type SourceMesh } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  bakeMasks,
  buildLods,
  decodeModelGlb,
  encodeModelGlb,
  loadGeneratorMesh,
  packSharedLods,
} from '../src/index.ts';
import {
  BUILDERS_ASTROLABE_SHRINE_MATERIALS,
  BUILDERS_ASTROLABE_SHRINE_SIZE,
  buildBuildersAstrolabeShrineModel,
} from './builders-astrolabe-shrine.ts';
import {
  buildMaglevPortalArchModel,
  MAGLEV_PORTAL_ARCH_MATERIALS,
  MAGLEV_PORTAL_ARCH_SIZE,
} from './maglev-portal-arch.ts';

const GEN_DIR = dirname(fileURLToPath(import.meta.url));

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

function compileAndHashGlb(
  mesh: SourceMesh,
  kind: 'station' | 'ruin',
): {
  bytes: number;
  sha256: string;
  lodTris: readonly number[];
  vertexCount: number;
} {
  const limits = MODEL_LIMITS[kind];
  const lods = buildLods(mesh, kind);
  const { combined, ranges } = packSharedLods(lods);
  const masks = bakeMasks(combined);
  const glb = encodeModelGlb(combined, masks, { lods: ranges });
  expect(glb.byteLength).toBeGreaterThan(256);
  expect(glb.byteLength).toBeLessThanOrEqual(limits.maxFileBytes);

  const decoded = decodeModelGlb(glb);
  expect(decoded.lods).toHaveLength(3);
  const lodTris = decoded.lods.map((l) => l.indexCount / 3);
  for (let i = 0; i < 3; i++) {
    const tri = lodTris[i] ?? 0;
    const cap = limits.maxTrianglesPerLod[i] ?? 0;
    expect(tri).toBeGreaterThan(0);
    expect(tri).toBeLessThanOrEqual(cap);
  }
  expect(lodTris[0] ?? 0).toBeLessThanOrEqual(6500);
  expect(lodTris[0] ?? 0).toBeGreaterThan(lodTris[1] ?? 0);
  expect(lodTris[1] ?? 0).toBeGreaterThan(lodTris[2] ?? 0);

  const sha256 = createHash('sha256').update(glb).digest('hex');
  return {
    bytes: glb.byteLength,
    sha256,
    lodTris,
    vertexCount: decoded.positions.length / 3,
  };
}

describe('maglev-portal-arch procedural M4 station generator', () => {
  it('builds a closed, grounded, x-symmetric, +z-viaduct 2-manifold maglev portal arch', () => {
    const { mesh, materials } = buildMaglevPortalArchModel();
    expect(materials).toEqual(MAGLEV_PORTAL_ARCH_MATERIALS);
    for (const m of materials) {
      expect(isModelMaterialName(m)).toBe(true);
    }

    const metrics = analyseMesh(mesh);
    expect(metrics.openEdges).toBe(0);
    expect(metrics.nonManifoldEdges).toBe(0);
    expect(metrics.degenerateTris).toBe(0);
    expect(metrics.signedVolume).toBeGreaterThan(200);

    // Grounded on y = 0, height matches spec (11.8 m), symmetric across x = 0, +z viaduct.
    expect(metrics.minY).toBe(0);
    expect(metrics.maxY).toBeCloseTo(MAGLEV_PORTAL_ARCH_SIZE.heightM, 1);
    expect(Math.abs(metrics.maxX + metrics.minX)).toBeLessThan(0.05);
    expect(metrics.maxX - metrics.minX).toBeGreaterThan(13.0);
    expect(metrics.maxX - metrics.minX).toBeLessThan(14.2);
    expect(metrics.maxZ).toBeGreaterThan(Math.abs(metrics.minZ));

    // All 7 semantic material slots used.
    expect(metrics.usedMaterials.size).toBe(MAGLEV_PORTAL_ARCH_MATERIALS.length);
  });

  it('compiles through loadGeneratorMesh -> buildLods -> GLB deterministically within budget', async () => {
    const genPath = resolve(GEN_DIR, 'maglev-portal-arch.ts');
    const loadedA = await loadGeneratorMesh(genPath, 'buildMaglevPortalArchModel');
    const loadedB = await loadGeneratorMesh(genPath, 'buildMaglevPortalArchModel');
    expect(loadedA.materials).toEqual(MAGLEV_PORTAL_ARCH_MATERIALS);

    const a = compileAndHashGlb(loadedA.mesh, 'station');
    const b = compileAndHashGlb(loadedB.mesh, 'station');
    expect(a.sha256).toBe(b.sha256);
    expect(a.bytes).toBe(b.bytes);
    console.info(
      `[maglev-portal-arch] verts=${a.vertexCount} lodTris=[${a.lodTris.join(',')}] bytes=${a.bytes} sha256=${a.sha256.slice(0, 12)}`,
    );
  });
});

describe('builders-astrolabe-shrine procedural M3/M6 ruin generator', () => {
  it('builds a closed, grounded, x-symmetric, +z-meridian 2-manifold orbital astrolabe shrine', () => {
    const { mesh, materials } = buildBuildersAstrolabeShrineModel();
    expect(materials).toEqual(BUILDERS_ASTROLABE_SHRINE_MATERIALS);
    for (const m of materials) {
      expect(isModelMaterialName(m)).toBe(true);
    }

    const metrics = analyseMesh(mesh);
    expect(metrics.openEdges).toBe(0);
    expect(metrics.nonManifoldEdges).toBe(0);
    expect(metrics.degenerateTris).toBe(0);
    expect(metrics.signedVolume).toBeGreaterThan(100);

    // Grounded on y = 0, height matches spec (13.6 m), symmetric across x = 0, +z meridian.
    expect(metrics.minY).toBe(0);
    expect(metrics.maxY).toBeCloseTo(BUILDERS_ASTROLABE_SHRINE_SIZE.heightM, 1);
    expect(Math.abs(metrics.maxX + metrics.minX)).toBeLessThan(0.05);
    expect(metrics.maxX - metrics.minX).toBeGreaterThan(9.8);
    expect(metrics.maxX - metrics.minX).toBeLessThan(11.0);
    expect(metrics.maxZ).toBeGreaterThan(Math.abs(metrics.minZ));

    // All 7 semantic material slots used.
    expect(metrics.usedMaterials.size).toBe(BUILDERS_ASTROLABE_SHRINE_MATERIALS.length);
  });

  it('compiles through loadGeneratorMesh -> buildLods -> GLB deterministically within budget', async () => {
    const genPath = resolve(GEN_DIR, 'builders-astrolabe-shrine.ts');
    const loadedA = await loadGeneratorMesh(genPath, 'buildBuildersAstrolabeShrineModel');
    const loadedB = await loadGeneratorMesh(genPath, 'buildBuildersAstrolabeShrineModel');
    expect(loadedA.materials).toEqual(BUILDERS_ASTROLABE_SHRINE_MATERIALS);

    const a = compileAndHashGlb(loadedA.mesh, 'ruin');
    const b = compileAndHashGlb(loadedB.mesh, 'ruin');
    expect(a.sha256).toBe(b.sha256);
    expect(a.bytes).toBe(b.bytes);
    console.info(
      `[builders-astrolabe-shrine] verts=${a.vertexCount} lodTris=[${a.lodTris.join(',')}] bytes=${a.bytes} sha256=${a.sha256.slice(0, 12)}`,
    );
  });
});
