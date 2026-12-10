// Tests for 141+ Showcase Wave Batch #1 (3-model biome landmark batch starting 140 -> 150):
//   - M3/M6 `sunken-arch-cistern-well` (`ruin`, `oasis-dunes-v1` / `karst-sinks-v1`)
//   - M3/M6 `stratosphere-cloud-harvester` (`station`, `cloud-forests-v1` / `alpine-peaks-v1`)
//   - M3/M6 `subglacial-core-drill-rig` (`station`, `glacial-valleys-v1` / `arctic-shelves-v1`)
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
  buildStratosphereCloudHarvesterModel,
  STRATOSPHERE_CLOUD_HARVESTER_MATERIALS,
  STRATOSPHERE_CLOUD_HARVESTER_SIZE,
} from './stratosphere-cloud-harvester.ts';
import {
  buildSubglacialCoreDrillRigModel,
  SUBGLACIAL_CORE_DRILL_RIG_MATERIALS,
  SUBGLACIAL_CORE_DRILL_RIG_SIZE,
} from './subglacial-core-drill-rig.ts';
import {
  buildSunkenArchCisternWellModel,
  SUNKEN_ARCH_CISTERN_WELL_MATERIALS,
  SUNKEN_ARCH_CISTERN_WELL_SIZE,
} from './sunken-arch-cistern-well.ts';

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
  const { positions, indices, materialIds } = mesh;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i] ?? 0;
    const y = positions[i + 1] ?? 0;
    const z = positions[i + 2] ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const usedMaterials = new Set<number>();
  for (let i = 0; i < materialIds.length; i++) {
    usedMaterials.add(materialIds[i] ?? 0);
  }

  const posKey = (idx: number): string => {
    const x = Math.round((positions[idx * 3] ?? 0) * 1e4);
    const y = Math.round((positions[idx * 3 + 1] ?? 0) * 1e4);
    const z = Math.round((positions[idx * 3 + 2] ?? 0) * 1e4);
    return `${x},${y},${z}`;
  };

  const undirected = new Map<string, number>();
  const directed = new Map<string, number>();
  let degenerateTris = 0;
  let vol6 = 0;

  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i] ?? 0;
    const ib = indices[i + 1] ?? 0;
    const ic = indices[i + 2] ?? 0;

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
    for (const [u, v] of [
      [ka, kb],
      [kb, kc],
      [kc, ka],
    ] as const) {
      const und = u < v ? `${u}|${v}` : `${v}|${u}`;
      undirected.set(und, (undirected.get(und) ?? 0) + 1);
      const dir = `${u}>${v}`;
      directed.set(dir, (directed.get(dir) ?? 0) + 1);
    }
  }

  let openEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of undirected.values()) {
    if (count === 1) openEdges++;
    else if (count > 2) nonManifoldEdges++;
  }
  for (const [edge, count] of directed.entries()) {
    if (count > 1) nonManifoldEdges++;
    const [u, v] = edge.split('>');
    if ((directed.get(`${v}>${u}`) ?? 0) !== 1) openEdges++;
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
  return { bytes: glb.byteLength, sha256, lodTris };
}

describe('M3/M6 Sunken Arch Cistern Well generator', () => {
  it('builds a closed 2-manifold ruin grounded on y=0 with x=0 symmetry and +z ramp', () => {
    const { mesh, materials } = buildSunkenArchCisternWellModel();
    expect(materials).toEqual(SUNKEN_ARCH_CISTERN_WELL_MATERIALS);
    for (const m of materials) expect(isModelMaterialName(m)).toBe(true);

    const s = analyseMesh(mesh);
    expect(s.openEdges).toBe(0);
    expect(s.nonManifoldEdges).toBe(0);
    expect(s.degenerateTris).toBe(0);
    expect(s.signedVolume).toBeGreaterThan(80);
    expect(s.minY).toBe(0);
    expect(s.maxY).toBeCloseTo(SUNKEN_ARCH_CISTERN_WELL_SIZE.heightM, 1);
    expect(Math.abs(s.minX + s.maxX)).toBeLessThan(1e-3);
    expect(s.maxZ).toBeGreaterThan(Math.abs(s.minZ));
    expect(s.usedMaterials.size).toBe(materials.length);
  });

  it('loads via loadGeneratorMesh and compiles deterministically within ruin MODEL_LIMITS', async () => {
    const loaded = await loadGeneratorMesh(
      resolve(GEN_DIR, 'sunken-arch-cistern-well.ts'),
      'buildSunkenArchCisternWellModel',
    );
    expect(loaded.materials).toEqual(SUNKEN_ARCH_CISTERN_WELL_MATERIALS);
    const a = compileAndHashGlb(loaded.mesh, 'ruin');
    const b = compileAndHashGlb(buildSunkenArchCisternWellModel().mesh, 'ruin');
    expect(a.sha256).toBe(b.sha256);
    expect(a.bytes).toBe(b.bytes);
  });
});

describe('M3/M6 Stratosphere Cloud Harvester generator', () => {
  it('builds a closed 2-manifold station grounded on y=0 with x=0 symmetry and +z ramp', () => {
    const { mesh, materials } = buildStratosphereCloudHarvesterModel();
    expect(materials).toEqual(STRATOSPHERE_CLOUD_HARVESTER_MATERIALS);
    for (const m of materials) expect(isModelMaterialName(m)).toBe(true);

    const s = analyseMesh(mesh);
    expect(s.openEdges).toBe(0);
    expect(s.nonManifoldEdges).toBe(0);
    expect(s.degenerateTris).toBe(0);
    expect(s.signedVolume).toBeGreaterThan(150);
    expect(s.minY).toBe(0);
    expect(s.maxY).toBeCloseTo(STRATOSPHERE_CLOUD_HARVESTER_SIZE.heightM, 1);
    expect(Math.abs(s.minX + s.maxX)).toBeLessThan(1e-3);
    expect(s.maxZ).toBeGreaterThan(Math.abs(s.minZ));
    expect(s.usedMaterials.size).toBe(materials.length);
  });

  it('loads via loadGeneratorMesh and compiles deterministically within station MODEL_LIMITS', async () => {
    const loaded = await loadGeneratorMesh(
      resolve(GEN_DIR, 'stratosphere-cloud-harvester.ts'),
      'buildStratosphereCloudHarvesterModel',
    );
    expect(loaded.materials).toEqual(STRATOSPHERE_CLOUD_HARVESTER_MATERIALS);
    const a = compileAndHashGlb(loaded.mesh, 'station');
    const b = compileAndHashGlb(buildStratosphereCloudHarvesterModel().mesh, 'station');
    expect(a.sha256).toBe(b.sha256);
    expect(a.bytes).toBe(b.bytes);
  });
});

describe('M3/M6 Subglacial Core Drill Rig generator', () => {
  it('builds a closed 2-manifold station grounded on y=0 with x=0 symmetry and +z ramp', () => {
    const { mesh, materials } = buildSubglacialCoreDrillRigModel();
    expect(materials).toEqual(SUBGLACIAL_CORE_DRILL_RIG_MATERIALS);
    for (const m of materials) expect(isModelMaterialName(m)).toBe(true);

    const s = analyseMesh(mesh);
    expect(s.openEdges).toBe(0);
    expect(s.nonManifoldEdges).toBe(0);
    expect(s.degenerateTris).toBe(0);
    expect(s.signedVolume).toBeGreaterThan(150);
    expect(s.minY).toBe(0);
    expect(s.maxY).toBeCloseTo(SUBGLACIAL_CORE_DRILL_RIG_SIZE.heightM, 1);
    expect(Math.abs(s.minX + s.maxX)).toBeLessThan(1e-3);
    expect(s.maxZ).toBeGreaterThan(Math.abs(s.minZ));
    expect(s.usedMaterials.size).toBe(materials.length);
  });

  it('loads via loadGeneratorMesh and compiles deterministically within station MODEL_LIMITS', async () => {
    const loaded = await loadGeneratorMesh(
      resolve(GEN_DIR, 'subglacial-core-drill-rig.ts'),
      'buildSubglacialCoreDrillRigModel',
    );
    expect(loaded.materials).toEqual(SUBGLACIAL_CORE_DRILL_RIG_MATERIALS);
    const a = compileAndHashGlb(loaded.mesh, 'station');
    const b = compileAndHashGlb(buildSubglacialCoreDrillRigModel().mesh, 'station');
    expect(a.sha256).toBe(b.sha256);
    expect(a.bytes).toBe(b.bytes);
  });
});
