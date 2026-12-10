// Tests for 171+ Showcase Wave Batch #1 (5-model biome landmark batch advancing 170 -> 180):
//   - M3/M6 `glacier-serac-lantern-spire` (`ruin`, `glacier-valleys-v1` / `arctic-shelves-v1`)
//   - M3/M6 `karst-sinkhole-echo-bell` (`ruin`, `karst-sinks-v1` / `caves-v1`)
//   - M3/M6 `volcanic-ash-monolith-cairn` (`ruin`, `volcanic-calderas-v1` / `obsidian-steppe-v1`)
//   - M3/M6 `mangrove-tide-gate-hub` (`station`, `mangrove-deltas-v1` / `marsh-fens-v1`)
//   - M3/M6 `oneill-sunline-mirror-mast` (`station`, `oneill-banded-v1` / `orbital-ring-v1`)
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
  buildGlacierSeracLanternSpireModel,
  GLACIER_SERAC_LANTERN_SPIRE_MATERIALS,
  GLACIER_SERAC_LANTERN_SPIRE_SIZE,
} from './glacier-serac-lantern-spire.ts';
import {
  buildKarstSinkholeEchoBellModel,
  KARST_SINKHOLE_ECHO_BELL_MATERIALS,
  KARST_SINKHOLE_ECHO_BELL_SIZE,
} from './karst-sinkhole-echo-bell.ts';
import {
  buildMangroveTideGateHubModel,
  MANGROVE_TIDE_GATE_HUB_MATERIALS,
  MANGROVE_TIDE_GATE_HUB_SIZE,
} from './mangrove-tide-gate-hub.ts';
import {
  buildOneillSunlineMirrorMastModel,
  ONEILL_SUNLINE_MIRROR_MAST_MATERIALS,
  ONEILL_SUNLINE_MIRROR_MAST_SIZE,
} from './oneill-sunline-mirror-mast.ts';
import {
  buildVolcanicAshMonolithCairnModel,
  VOLCANIC_ASH_MONOLITH_CAIRN_MATERIALS,
  VOLCANIC_ASH_MONOLITH_CAIRN_SIZE,
} from './volcanic-ash-monolith-cairn.ts';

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

describe('M3/M6 Glacier Serac Lantern Spire generator', () => {
  it('builds a closed 2-manifold ruin grounded on y=0 with x=0 symmetry and +z ramp', () => {
    const { mesh, materials } = buildGlacierSeracLanternSpireModel();
    expect(materials).toEqual(GLACIER_SERAC_LANTERN_SPIRE_MATERIALS);
    for (const m of materials) expect(isModelMaterialName(m)).toBe(true);

    const s = analyseMesh(mesh);
    expect(s.openEdges).toBe(0);
    expect(s.nonManifoldEdges).toBe(0);
    expect(s.degenerateTris).toBe(0);
    expect(s.signedVolume).toBeGreaterThan(20);
    expect(s.minY).toBeCloseTo(0, 4);
    expect(s.maxY).toBeCloseTo(GLACIER_SERAC_LANTERN_SPIRE_SIZE.heightM, 1);
    expect(Math.abs(s.minX + s.maxX)).toBeLessThan(1e-3);
    expect(s.maxZ).toBeGreaterThan(Math.abs(s.minZ) + 0.5);
    expect(s.maxX - s.minX).toBeGreaterThanOrEqual(11.0);
    expect(s.maxZ - s.minZ).toBeGreaterThanOrEqual(11.5);
    expect(s.usedMaterials.size).toBe(GLACIER_SERAC_LANTERN_SPIRE_MATERIALS.length);
  });

  it('loads via loadGeneratorMesh and encodes deterministically within ruin MODEL_LIMITS', async () => {
    const loaded = await loadGeneratorMesh(
      resolve(GEN_DIR, 'glacier-serac-lantern-spire.ts'),
      'buildGlacierSeracLanternSpireModel',
    );
    const first = compileAndHashGlb(loaded.mesh, 'ruin');
    const second = compileAndHashGlb(buildGlacierSeracLanternSpireModel().mesh, 'ruin');
    expect(first.sha256).toBe(second.sha256);
    expect(first.bytes).toBe(second.bytes);
  });
});

describe('M3/M6 Karst Sinkhole Echo Bell generator', () => {
  it('builds a closed 2-manifold ruin grounded on y=0 with x=0 symmetry and +z ramp', () => {
    const { mesh, materials } = buildKarstSinkholeEchoBellModel();
    expect(materials).toEqual(KARST_SINKHOLE_ECHO_BELL_MATERIALS);
    for (const m of materials) expect(isModelMaterialName(m)).toBe(true);

    const s = analyseMesh(mesh);
    expect(s.openEdges).toBe(0);
    expect(s.nonManifoldEdges).toBe(0);
    expect(s.degenerateTris).toBe(0);
    expect(s.signedVolume).toBeGreaterThan(20);
    expect(s.minY).toBeCloseTo(0, 4);
    expect(s.maxY).toBeCloseTo(KARST_SINKHOLE_ECHO_BELL_SIZE.heightM, 1);
    expect(Math.abs(s.minX + s.maxX)).toBeLessThan(1e-3);
    expect(s.maxZ).toBeGreaterThan(Math.abs(s.minZ) + 0.5);
    expect(s.maxX - s.minX).toBeGreaterThanOrEqual(11.0);
    expect(s.maxZ - s.minZ).toBeGreaterThanOrEqual(11.5);
    expect(s.usedMaterials.size).toBe(KARST_SINKHOLE_ECHO_BELL_MATERIALS.length);
  });

  it('loads via loadGeneratorMesh and encodes deterministically within ruin MODEL_LIMITS', async () => {
    const loaded = await loadGeneratorMesh(
      resolve(GEN_DIR, 'karst-sinkhole-echo-bell.ts'),
      'buildKarstSinkholeEchoBellModel',
    );
    const first = compileAndHashGlb(loaded.mesh, 'ruin');
    const second = compileAndHashGlb(buildKarstSinkholeEchoBellModel().mesh, 'ruin');
    expect(first.sha256).toBe(second.sha256);
    expect(first.bytes).toBe(second.bytes);
  });
});

describe('M3/M6 Volcanic Ash Monolith Cairn generator', () => {
  it('builds a closed 2-manifold ruin grounded on y=0 with x=0 symmetry and +z ramp', () => {
    const { mesh, materials } = buildVolcanicAshMonolithCairnModel();
    expect(materials).toEqual(VOLCANIC_ASH_MONOLITH_CAIRN_MATERIALS);
    for (const m of materials) expect(isModelMaterialName(m)).toBe(true);

    const s = analyseMesh(mesh);
    expect(s.openEdges).toBe(0);
    expect(s.nonManifoldEdges).toBe(0);
    expect(s.degenerateTris).toBe(0);
    expect(s.signedVolume).toBeGreaterThan(20);
    expect(s.minY).toBeCloseTo(0, 4);
    expect(s.maxY).toBeCloseTo(VOLCANIC_ASH_MONOLITH_CAIRN_SIZE.heightM, 1);
    expect(Math.abs(s.minX + s.maxX)).toBeLessThan(1e-3);
    expect(s.maxZ).toBeGreaterThan(Math.abs(s.minZ) + 0.5);
    expect(s.maxX - s.minX).toBeGreaterThanOrEqual(11.0);
    expect(s.maxZ - s.minZ).toBeGreaterThanOrEqual(11.5);
    expect(s.usedMaterials.size).toBe(VOLCANIC_ASH_MONOLITH_CAIRN_MATERIALS.length);
  });

  it('loads via loadGeneratorMesh and encodes deterministically within ruin MODEL_LIMITS', async () => {
    const loaded = await loadGeneratorMesh(
      resolve(GEN_DIR, 'volcanic-ash-monolith-cairn.ts'),
      'buildVolcanicAshMonolithCairnModel',
    );
    const first = compileAndHashGlb(loaded.mesh, 'ruin');
    const second = compileAndHashGlb(buildVolcanicAshMonolithCairnModel().mesh, 'ruin');
    expect(first.sha256).toBe(second.sha256);
    expect(first.bytes).toBe(second.bytes);
  });
});

describe('M3/M6 Mangrove Tide Gate Hub generator', () => {
  it('builds a closed 2-manifold station grounded on y=0 with x=0 symmetry and +z ramp', () => {
    const { mesh, materials } = buildMangroveTideGateHubModel();
    expect(materials).toEqual(MANGROVE_TIDE_GATE_HUB_MATERIALS);
    for (const m of materials) expect(isModelMaterialName(m)).toBe(true);

    const s = analyseMesh(mesh);
    expect(s.openEdges).toBe(0);
    expect(s.nonManifoldEdges).toBe(0);
    expect(s.degenerateTris).toBe(0);
    expect(s.signedVolume).toBeGreaterThan(40);
    expect(s.minY).toBeCloseTo(0, 4);
    expect(s.maxY).toBeCloseTo(MANGROVE_TIDE_GATE_HUB_SIZE.heightM, 1);
    expect(Math.abs(s.minX + s.maxX)).toBeLessThan(1e-3);
    expect(s.maxZ).toBeGreaterThan(Math.abs(s.minZ) + 0.5);
    expect(s.maxX - s.minX).toBeGreaterThanOrEqual(14.5);
    expect(s.maxZ - s.minZ).toBeGreaterThanOrEqual(15.0);
    expect(s.usedMaterials.size).toBe(MANGROVE_TIDE_GATE_HUB_MATERIALS.length);
  });

  it('loads via loadGeneratorMesh and encodes deterministically within station MODEL_LIMITS', async () => {
    const loaded = await loadGeneratorMesh(
      resolve(GEN_DIR, 'mangrove-tide-gate-hub.ts'),
      'buildMangroveTideGateHubModel',
    );
    const first = compileAndHashGlb(loaded.mesh, 'station');
    const second = compileAndHashGlb(buildMangroveTideGateHubModel().mesh, 'station');
    expect(first.sha256).toBe(second.sha256);
    expect(first.bytes).toBe(second.bytes);
  });
});

describe("M3/M6 O'Neill Sunline Mirror Mast generator", () => {
  it('builds a closed 2-manifold station grounded on y=0 with x=0 symmetry and +z ramp', () => {
    const { mesh, materials } = buildOneillSunlineMirrorMastModel();
    expect(materials).toEqual(ONEILL_SUNLINE_MIRROR_MAST_MATERIALS);
    for (const m of materials) expect(isModelMaterialName(m)).toBe(true);

    const s = analyseMesh(mesh);
    expect(s.openEdges).toBe(0);
    expect(s.nonManifoldEdges).toBe(0);
    expect(s.degenerateTris).toBe(0);
    expect(s.signedVolume).toBeGreaterThan(40);
    expect(s.minY).toBeCloseTo(0, 4);
    expect(s.maxY).toBeCloseTo(ONEILL_SUNLINE_MIRROR_MAST_SIZE.heightM, 1);
    expect(Math.abs(s.minX + s.maxX)).toBeLessThan(1e-3);
    expect(s.maxZ).toBeGreaterThan(Math.abs(s.minZ) + 0.5);
    expect(s.maxX - s.minX).toBeGreaterThanOrEqual(14.5);
    expect(s.maxZ - s.minZ).toBeGreaterThanOrEqual(15.0);
    expect(s.usedMaterials.size).toBe(ONEILL_SUNLINE_MIRROR_MAST_MATERIALS.length);
  });

  it('loads via loadGeneratorMesh and encodes deterministically within station MODEL_LIMITS', async () => {
    const loaded = await loadGeneratorMesh(
      resolve(GEN_DIR, 'oneill-sunline-mirror-mast.ts'),
      'buildOneillSunlineMirrorMastModel',
    );
    const first = compileAndHashGlb(loaded.mesh, 'station');
    const second = compileAndHashGlb(buildOneillSunlineMirrorMastModel().mesh, 'station');
    expect(first.sha256).toBe(second.sha256);
    expect(first.bytes).toBe(second.bytes);
  });
});
