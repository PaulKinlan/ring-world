// Tests for 101+ Showcase Wave Batch #3 (3-model biome landmark batch):
//   - M3/M6 `glacial-lagoon-icebreaker-pier` (`station`, `glacial-lagoons-v1`)
//   - M3/M5 `mesa-canyon-wind-spire` (`ruin`, `red-mesas-v1`)
//   - M3/M5 `fungal-hollow-spore-lantern` (`ruin`, `fungal-hollows-v1`)
// Verifies closed 2-manifold CCW outward geometry, grounded y = 0, x = 0 symmetry, +z orientation,
// all 7 MODEL_BASE_MATERIALS, and byte-exact deterministic GLB roundtrip within MODEL_LIMITS.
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
  buildFungalHollowSporeLanternModel,
  FUNGAL_HOLLOW_SPORE_LANTERN_MATERIALS,
  FUNGAL_HOLLOW_SPORE_LANTERN_SIZE,
} from './fungal-hollow-spore-lantern.ts';
import {
  buildGlacialLagoonIcebreakerPierModel,
  GLACIAL_LAGOON_ICEBREAKER_PIER_MATERIALS,
  GLACIAL_LAGOON_ICEBREAKER_PIER_SIZE,
} from './glacial-lagoon-icebreaker-pier.ts';
import {
  buildMesaCanyonWindSpireModel,
  MESA_CANYON_WIND_SPIRE_MATERIALS,
  MESA_CANYON_WIND_SPIRE_SIZE,
} from './mesa-canyon-wind-spire.ts';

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

describe('glacial-lagoon-icebreaker-pier procedural M3/M6 station generator', () => {
  it('builds a closed, grounded, x-symmetric, +z-prow 2-manifold glacial icebreaker pier', () => {
    const { mesh, materials } = buildGlacialLagoonIcebreakerPierModel();
    expect(materials).toEqual(GLACIAL_LAGOON_ICEBREAKER_PIER_MATERIALS);
    for (const m of materials) {
      expect(isModelMaterialName(m)).toBe(true);
    }

    const metrics = analyseMesh(mesh);
    expect(metrics.openEdges).toBe(0);
    expect(metrics.nonManifoldEdges).toBe(0);
    expect(metrics.degenerateTris).toBe(0);
    expect(metrics.signedVolume).toBeGreaterThan(220);

    expect(metrics.minY).toBe(0);
    expect(metrics.maxY).toBeCloseTo(GLACIAL_LAGOON_ICEBREAKER_PIER_SIZE.heightM, 1);
    expect(Math.abs(metrics.maxX + metrics.minX)).toBeLessThan(0.05);
    expect(metrics.maxX - metrics.minX).toBeGreaterThan(14.0);
    expect(metrics.maxZ).toBeGreaterThan(Math.abs(metrics.minZ));
    expect(metrics.usedMaterials.size).toBe(GLACIAL_LAGOON_ICEBREAKER_PIER_MATERIALS.length);
  });

  it('compiles through loadGeneratorMesh -> buildLods -> GLB deterministically within budget', async () => {
    const genPath = resolve(GEN_DIR, 'glacial-lagoon-icebreaker-pier.ts');
    const loadedA = await loadGeneratorMesh(genPath, 'buildGlacialLagoonIcebreakerPierModel');
    const loadedB = await loadGeneratorMesh(genPath, 'buildGlacialLagoonIcebreakerPierModel');
    expect(loadedA.materials).toEqual(GLACIAL_LAGOON_ICEBREAKER_PIER_MATERIALS);

    const a = compileAndHashGlb(loadedA.mesh, 'station');
    const b = compileAndHashGlb(loadedB.mesh, 'station');
    expect(a.sha256).toBe(b.sha256);
    expect(a.bytes).toBe(b.bytes);
    console.info(
      `[glacial-lagoon-icebreaker-pier] verts=${a.vertexCount} lodTris=[${a.lodTris.join(',')}] bytes=${a.bytes} sha256=${a.sha256.slice(0, 12)}`,
    );
  });
});

describe('mesa-canyon-wind-spire procedural M3/M5 ruin generator', () => {
  it('builds a closed, grounded, x-symmetric, +z-ramp 2-manifold mesa wind spire', () => {
    const { mesh, materials } = buildMesaCanyonWindSpireModel();
    expect(materials).toEqual(MESA_CANYON_WIND_SPIRE_MATERIALS);
    for (const m of materials) {
      expect(isModelMaterialName(m)).toBe(true);
    }

    const metrics = analyseMesh(mesh);
    expect(metrics.openEdges).toBe(0);
    expect(metrics.nonManifoldEdges).toBe(0);
    expect(metrics.degenerateTris).toBe(0);
    expect(metrics.signedVolume).toBeGreaterThan(220);

    expect(metrics.minY).toBe(0);
    expect(metrics.maxY).toBeCloseTo(MESA_CANYON_WIND_SPIRE_SIZE.heightM, 1);
    expect(Math.abs(metrics.maxX + metrics.minX)).toBeLessThan(0.05);
    expect(metrics.maxX - metrics.minX).toBeGreaterThan(11.5);
    expect(metrics.maxZ).toBeGreaterThan(Math.abs(metrics.minZ));
    expect(metrics.usedMaterials.size).toBe(MESA_CANYON_WIND_SPIRE_MATERIALS.length);
  });

  it('compiles through loadGeneratorMesh -> buildLods -> GLB deterministically within budget', async () => {
    const genPath = resolve(GEN_DIR, 'mesa-canyon-wind-spire.ts');
    const loadedA = await loadGeneratorMesh(genPath, 'buildMesaCanyonWindSpireModel');
    const loadedB = await loadGeneratorMesh(genPath, 'buildMesaCanyonWindSpireModel');
    expect(loadedA.materials).toEqual(MESA_CANYON_WIND_SPIRE_MATERIALS);

    const a = compileAndHashGlb(loadedA.mesh, 'ruin');
    const b = compileAndHashGlb(loadedB.mesh, 'ruin');
    expect(a.sha256).toBe(b.sha256);
    expect(a.bytes).toBe(b.bytes);
    console.info(
      `[mesa-canyon-wind-spire] verts=${a.vertexCount} lodTris=[${a.lodTris.join(',')}] bytes=${a.bytes} sha256=${a.sha256.slice(0, 12)}`,
    );
  });
});

describe('fungal-hollow-spore-lantern procedural M3/M5 ruin generator', () => {
  it('builds a closed, grounded, x-symmetric, +z-approach 2-manifold fungal spore lantern', () => {
    const { mesh, materials } = buildFungalHollowSporeLanternModel();
    expect(materials).toEqual(FUNGAL_HOLLOW_SPORE_LANTERN_MATERIALS);
    for (const m of materials) {
      expect(isModelMaterialName(m)).toBe(true);
    }

    const metrics = analyseMesh(mesh);
    expect(metrics.openEdges).toBe(0);
    expect(metrics.nonManifoldEdges).toBe(0);
    expect(metrics.degenerateTris).toBe(0);
    expect(metrics.signedVolume).toBeGreaterThan(220);

    expect(metrics.minY).toBe(0);
    expect(metrics.maxY).toBeCloseTo(FUNGAL_HOLLOW_SPORE_LANTERN_SIZE.heightM, 1);
    expect(Math.abs(metrics.maxX + metrics.minX)).toBeLessThan(0.05);
    expect(metrics.maxX - metrics.minX).toBeGreaterThan(11.0);
    expect(metrics.maxZ).toBeGreaterThan(Math.abs(metrics.minZ));
    expect(metrics.usedMaterials.size).toBe(FUNGAL_HOLLOW_SPORE_LANTERN_MATERIALS.length);
  });

  it('compiles through loadGeneratorMesh -> buildLods -> GLB deterministically within budget', async () => {
    const genPath = resolve(GEN_DIR, 'fungal-hollow-spore-lantern.ts');
    const loadedA = await loadGeneratorMesh(genPath, 'buildFungalHollowSporeLanternModel');
    const loadedB = await loadGeneratorMesh(genPath, 'buildFungalHollowSporeLanternModel');
    expect(loadedA.materials).toEqual(FUNGAL_HOLLOW_SPORE_LANTERN_MATERIALS);

    const a = compileAndHashGlb(loadedA.mesh, 'ruin');
    const b = compileAndHashGlb(loadedB.mesh, 'ruin');
    expect(a.sha256).toBe(b.sha256);
    expect(a.bytes).toBe(b.bytes);
    console.info(
      `[fungal-hollow-spore-lantern] verts=${a.vertexCount} lodTris=[${a.lodTris.join(',')}] bytes=${a.bytes} sha256=${a.sha256.slice(0, 12)}`,
    );
  });
});
