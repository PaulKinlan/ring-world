// Tests for M3/M5 `basalt-geyser-bathhouse` (`station`) and M3/M6 `archlight-sundial-obelisk` (`ruin`)
// procedural 3D model generators:
//   - Closed 2-manifold CCW outward geometry (0 open edges, 0 non-manifold edges, 0 degenerate tris)
//   - Grounded on y = 0, +z forward alignment, x = 0 symmetry, all 7 MODEL_BASE_MATERIALS
//   - Clean `loadGeneratorMesh` -> `buildLods` -> `packSharedLods` -> `bakeMasks` -> GLB roundtrip
//   - Byte-exact SHA-256 determinism across repeated builds
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isModelMaterialName, MODEL_LIMITS, type ModelKind, type SourceMesh } from '@arcward/core';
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
  ARCHLIGHT_SUNDIAL_OBELISK_MATERIALS,
  ARCHLIGHT_SUNDIAL_OBELISK_SIZE,
  buildArchlightSundialObeliskModel,
} from './archlight-sundial-obelisk.ts';
import {
  BASALT_GEYSER_BATHHOUSE_MATERIALS,
  BASALT_GEYSER_BATHHOUSE_SIZE,
  buildBasaltGeyserBathhouseModel,
} from './basalt-geyser-bathhouse.ts';

const GEN_DIR = dirname(fileURLToPath(import.meta.url));

function analyseMesh(mesh: SourceMesh): {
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
} {
  const { positions, normals, uvs, materialIds, indices } = mesh;
  const vCount = positions.length / 3;
  expect(normals.length).toBe(positions.length);
  expect(uvs.length).toBe(vCount * 2);
  expect(materialIds.length).toBe(vCount);
  expect(indices.length % 3).toBe(0);

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  const posKey = (vi: number): string => {
    const x = Math.round((positions[vi * 3] ?? 0) * 1e4);
    const y = Math.round((positions[vi * 3 + 1] ?? 0) * 1e4);
    const z = Math.round((positions[vi * 3 + 2] ?? 0) * 1e4);
    return `${x},${y},${z}`;
  };

  for (let i = 0; i < vCount; i++) {
    const x = positions[i * 3] ?? 0;
    const y = positions[i * 3 + 1] ?? 0;
    const z = positions[i * 3 + 2] ?? 0;
    expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const undirected = new Map<string, number>();
  const directed = new Map<string, number>();
  let degenerateTris = 0;
  let vol6 = 0;
  const usedMaterials = new Set<number>();

  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t] ?? 0;
    const ib = indices[t + 1] ?? 0;
    const ic = indices[t + 2] ?? 0;
    usedMaterials.add(materialIds[ia] ?? 0);

    const ax = positions[ia * 3] ?? 0;
    const ay = positions[ia * 3 + 1] ?? 0;
    const az = positions[ia * 3 + 2] ?? 0;
    const bx = positions[ib * 3] ?? 0;
    const by = positions[ib * 3 + 1] ?? 0;
    const bz = positions[ib * 3 + 2] ?? 0;
    const cx = positions[ic * 3] ?? 0;
    const cy = positions[ic * 3 + 1] ?? 0;
    const cz = positions[ic * 3 + 2] ?? 0;

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (Math.hypot(nx, ny, nz) < 1e-10) degenerateTris++;

    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);

    const ka = posKey(ia);
    const kb = posKey(ib);
    const kc = posKey(ic);
    const edges: readonly [string, string][] = [
      [ka, kb],
      [kb, kc],
      [kc, ka],
    ];
    for (const [u, v] of edges) {
      const uk = u < v ? `${u}|${v}` : `${v}|${u}`;
      undirected.set(uk, (undirected.get(uk) ?? 0) + 1);
      directed.set(`${u}->${v}`, (directed.get(`${u}->${v}`) ?? 0) + 1);
    }
  }

  let openEdges = 0;
  let nonManifoldEdges = 0;
  for (const [uk, count] of undirected.entries()) {
    if (count === 1) {
      openEdges++;
    } else if (count !== 2) {
      nonManifoldEdges++;
    } else {
      const [aStr, bStr] = uk.split('|');
      const fwd = directed.get(`${aStr}->${bStr}`) ?? 0;
      const rev = directed.get(`${bStr}->${aStr}`) ?? 0;
      if (fwd !== 1 || rev !== 1) nonManifoldEdges++;
    }
  }

  return {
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
  kind: ModelKind,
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

describe('basalt-geyser-bathhouse procedural M3/M5 station generator', () => {
  it('builds a closed, grounded, x-symmetric, +z-terrace 2-manifold geothermal bathhouse', () => {
    const { mesh, materials } = buildBasaltGeyserBathhouseModel();
    expect(materials).toEqual(BASALT_GEYSER_BATHHOUSE_MATERIALS);
    for (const m of materials) {
      expect(isModelMaterialName(m)).toBe(true);
    }

    const metrics = analyseMesh(mesh);
    expect(metrics.openEdges).toBe(0);
    expect(metrics.nonManifoldEdges).toBe(0);
    expect(metrics.degenerateTris).toBe(0);
    expect(metrics.signedVolume).toBeGreaterThan(200);

    // Grounded flush at y = 0, height matches spec (11.4 m), symmetric across x = 0, +z basin
    expect(metrics.minY).toBe(0);
    expect(metrics.maxY).toBeCloseTo(BASALT_GEYSER_BATHHOUSE_SIZE.heightM, 1);
    expect(Math.abs(metrics.maxX + metrics.minX)).toBeLessThan(0.05);
    expect(metrics.maxX - metrics.minX).toBeGreaterThan(11.5);
    expect(metrics.maxZ).toBeGreaterThan(Math.abs(metrics.minZ));

    expect(metrics.usedMaterials.size).toBe(BASALT_GEYSER_BATHHOUSE_MATERIALS.length);
  });

  it('compiles through loadGeneratorMesh -> buildLods -> GLB deterministically within budget', async () => {
    const genPath = resolve(GEN_DIR, 'basalt-geyser-bathhouse.ts');
    const loadedA = await loadGeneratorMesh(genPath, 'buildBasaltGeyserBathhouseModel');
    const loadedB = await loadGeneratorMesh(genPath, 'buildBasaltGeyserBathhouseModel');
    expect(loadedA.materials).toEqual(BASALT_GEYSER_BATHHOUSE_MATERIALS);

    const a = compileAndHashGlb(loadedA.mesh, 'station');
    const b = compileAndHashGlb(loadedB.mesh, 'station');
    expect(a.sha256).toBe(b.sha256);
    expect(a.bytes).toBe(b.bytes);
    console.info(
      `[basalt-geyser-bathhouse] verts=${a.vertexCount} lodTris=[${a.lodTris.join(',')}] bytes=${a.bytes} sha256=${a.sha256.slice(0, 12)}`,
    );
  });
});

describe('archlight-sundial-obelisk procedural M3/M6 ruin generator', () => {
  it('builds a closed, grounded, x-symmetric, +z-walkway 2-manifold calibration obelisk', () => {
    const { mesh, materials } = buildArchlightSundialObeliskModel();
    expect(materials).toEqual(ARCHLIGHT_SUNDIAL_OBELISK_MATERIALS);
    for (const m of materials) {
      expect(isModelMaterialName(m)).toBe(true);
    }

    const metrics = analyseMesh(mesh);
    expect(metrics.openEdges).toBe(0);
    expect(metrics.nonManifoldEdges).toBe(0);
    expect(metrics.degenerateTris).toBe(0);
    expect(metrics.signedVolume).toBeGreaterThan(70);

    // Grounded flush at y = 0, height matches spec (15.2 m), symmetric across x = 0, +z walkway
    expect(metrics.minY).toBe(0);
    expect(metrics.maxY).toBeCloseTo(ARCHLIGHT_SUNDIAL_OBELISK_SIZE.heightM, 1);
    expect(Math.abs(metrics.maxX + metrics.minX)).toBeLessThan(0.05);
    expect(metrics.maxX - metrics.minX).toBeGreaterThan(8.5);
    expect(metrics.maxZ).toBeGreaterThan(Math.abs(metrics.minZ));

    expect(metrics.usedMaterials.size).toBe(ARCHLIGHT_SUNDIAL_OBELISK_MATERIALS.length);
  });

  it('compiles through loadGeneratorMesh -> buildLods -> GLB deterministically within budget', async () => {
    const genPath = resolve(GEN_DIR, 'archlight-sundial-obelisk.ts');
    const loadedA = await loadGeneratorMesh(genPath, 'buildArchlightSundialObeliskModel');
    const loadedB = await loadGeneratorMesh(genPath, 'buildArchlightSundialObeliskModel');
    expect(loadedA.materials).toEqual(ARCHLIGHT_SUNDIAL_OBELISK_MATERIALS);

    const a = compileAndHashGlb(loadedA.mesh, 'ruin');
    const b = compileAndHashGlb(loadedB.mesh, 'ruin');
    expect(a.sha256).toBe(b.sha256);
    expect(a.bytes).toBe(b.bytes);
    console.info(
      `[archlight-sundial-obelisk] verts=${a.vertexCount} lodTris=[${a.lodTris.join(',')}] bytes=${a.bytes} sha256=${a.sha256.slice(0, 12)}`,
    );
  });
});
