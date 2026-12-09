import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isModelMaterialName,
  MODEL_BASE_MATERIALS,
  MODEL_LIMITS,
  type SourceMesh,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  buildFlycycleSkimmerModel,
  FLYCYCLE_SKIMMER_MATERIALS,
  FLYCYCLE_SKIMMER_SIZE,
} from '../generate/flycycle-skimmer.ts';
import {
  buildNeedleStarshipModel,
  NEEDLE_STARSHIP_MATERIALS,
  NEEDLE_STARSHIP_SIZE,
} from '../generate/needle-starship.ts';
import {
  bakeMasks,
  buildLods,
  decodeModelGlb,
  encodeModelGlb,
  loadGeneratorMesh,
  packSharedLods,
} from './index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const FLYCYCLE_PATH = resolve(HERE, '../generate/flycycle-skimmer.ts');
const STARSHIP_PATH = resolve(HERE, '../generate/needle-starship.ts');

function measureBounds(mesh: SourceMesh): {
  min: [number, number, number];
  max: [number, number, number];
} {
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

  return { openEdges, nonManifoldEdges, degenerateTris, signedVolumeM3: vol6 / 6 };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('flycycle-skimmer & needle-starship procedural craft generators', () => {
  it('builds closed CCW 2-manifold crafts grounded at y = 0 with all MODEL_BASE_MATERIALS and +z nose alignment', () => {
    const specs = [
      {
        name: 'flycycle-skimmer',
        build: buildFlycycleSkimmerModel,
        expectedMaterials: FLYCYCLE_SKIMMER_MATERIALS,
        size: FLYCYCLE_SKIMMER_SIZE,
        minVol: 0.4,
        noseZThresh: 1.5,
        tailZThresh: -0.6,
        minTailAbsX: 0.9,
      },
      {
        name: 'needle-starship',
        build: buildNeedleStarshipModel,
        expectedMaterials: NEEDLE_STARSHIP_MATERIALS,
        size: NEEDLE_STARSHIP_SIZE,
        minVol: 5.0,
        noseZThresh: 4.5,
        tailZThresh: -2.0,
        minTailAbsX: 3.0,
      },
    ] as const;

    for (const s of specs) {
      const { mesh, materials } = s.build();
      const vertexCount = mesh.positions.length / 3;
      expect(vertexCount, s.name).toBeGreaterThan(200);
      expect(mesh.normals.length).toBe(vertexCount * 3);
      expect(mesh.uvs.length).toBe(vertexCount * 2);
      expect(mesh.materialIds.length).toBe(vertexCount);
      expect(mesh.indices.length % 3).toBe(0);

      for (let v = 0; v < vertexCount; v++) {
        const len = Math.hypot(
          mesh.normals[v * 3] ?? 0,
          mesh.normals[v * 3 + 1] ?? 0,
          mesh.normals[v * 3 + 2] ?? 0,
        );
        expect(len).toBeGreaterThan(0.99);
        expect(len).toBeLessThan(1.01);
        const u = mesh.uvs[v * 2] ?? -1;
        const tv = mesh.uvs[v * 2 + 1] ?? -1;
        expect(u).toBeGreaterThanOrEqual(0);
        expect(u).toBeLessThanOrEqual(1);
        expect(tv).toBeGreaterThanOrEqual(0);
        expect(tv).toBeLessThanOrEqual(1);
      }

      expect(materials).toEqual(s.expectedMaterials);
      for (const m of MODEL_BASE_MATERIALS) expect(materials).toContain(m);
      for (const m of materials) expect(isModelMaterialName(m)).toBe(true);
      const used = new Set<number>();
      for (let i = 0; i < mesh.indices.length; i++) {
        used.add(mesh.materialIds[mesh.indices[i] ?? 0] ?? 255);
      }
      expect(used.size, `${s.name} uses all base materials`).toBe(materials.length);

      const topo = inspectManifold(mesh);
      expect(topo.degenerateTris, s.name).toBe(0);
      expect(topo.openEdges, s.name).toBe(0);
      expect(topo.nonManifoldEdges, s.name).toBe(0);
      expect(topo.signedVolumeM3, s.name).toBeGreaterThan(s.minVol);

      const bounds = measureBounds(mesh);
      const width = bounds.max[0] - bounds.min[0];
      const height = bounds.max[1] - bounds.min[1];
      const length = bounds.max[2] - bounds.min[2];

      expect(bounds.min[1], `${s.name} grounded y=0`).toBeCloseTo(0, 2);
      expect(Math.abs(bounds.min[0] + bounds.max[0]), `${s.name} x symmetry`).toBeLessThan(0.05);
      expect(width).toBeGreaterThan(s.size.widthM - 0.4);
      expect(width).toBeLessThan(s.size.widthM + 0.4);
      expect(height).toBeGreaterThan(s.size.heightM - 0.3);
      expect(height).toBeLessThan(s.size.heightM + 0.3);
      expect(length).toBeGreaterThan(s.size.lengthM - 0.4);
      expect(length).toBeLessThan(s.size.lengthM + 0.5);

      let noseMaxAbsX = 0;
      let tailMaxAbsX = 0;
      for (let i = 0; i < mesh.positions.length; i += 3) {
        const ax = Math.abs(mesh.positions[i] ?? 0);
        const z = mesh.positions[i + 2] ?? 0;
        if (z > s.noseZThresh && ax > noseMaxAbsX) noseMaxAbsX = ax;
        if (z < s.tailZThresh && ax > tailMaxAbsX) tailMaxAbsX = ax;
      }
      expect(noseMaxAbsX, `${s.name} slender +z nose`).toBeLessThan(0.35);
      expect(tailMaxAbsX, `${s.name} wide aft span`).toBeGreaterThan(s.minTailAbsX);
    }
  });

  it('loads via loadGeneratorMesh, builds 3 progressive craft LODs, and encodes deterministic GLBs < 1 MiB', async () => {
    for (const entry of [
      { name: 'flycycle-skimmer', path: FLYCYCLE_PATH, build: buildFlycycleSkimmerModel },
      { name: 'needle-starship', path: STARSHIP_PATH, build: buildNeedleStarshipModel },
    ] as const) {
      const loaded = await loadGeneratorMesh(entry.path);
      expect(loaded.materials).toEqual([...MODEL_BASE_MATERIALS]);

      const lods1 = buildLods(loaded.mesh, 'craft');
      const packed1 = packSharedLods(lods1);
      const masks1 = bakeMasks(packed1.combined);
      const bytes1 = encodeModelGlb(packed1.combined, masks1, { lods: packed1.ranges });
      const decoded = decodeModelGlb(bytes1);

      const lods2 = buildLods(entry.build().mesh, 'craft');
      const packed2 = packSharedLods(lods2);
      const bytes2 = encodeModelGlb(packed2.combined, bakeMasks(packed2.combined), {
        lods: packed2.ranges,
      });

      const limits = MODEL_LIMITS.craft.maxTrianglesPerLod;
      const triCounts = lods1.map((lod) => lod.indices.length / 3);
      expect(triCounts).toHaveLength(3);
      expect(triCounts[0]).toBeLessThanOrEqual(limits[0]);
      expect(triCounts[1]).toBeLessThanOrEqual(limits[1]);
      expect(triCounts[2]).toBeLessThanOrEqual(limits[2]);
      expect(triCounts[0] ?? 0).toBeGreaterThan(triCounts[1] ?? 0);
      expect(triCounts[1] ?? 0).toBeGreaterThan(triCounts[2] ?? 0);

      expect(bytes1.byteLength).toBeGreaterThan(5_000);
      expect(bytes1.byteLength).toBeLessThan(MODEL_LIMITS.craft.maxFileBytes);
      expect(decoded.lods).toHaveLength(3);
      expect(decoded.positions.length).toBe(packed1.combined.positions.length);
      expect(decoded.masks.length).toBe(masks1.length);

      expect(sha256Hex(bytes1)).toBe(sha256Hex(bytes2));
      console.info(
        `[${entry.name}] verts=${loaded.mesh.positions.length / 3}, lodTris=[${triCounts.join(', ')}], glb=${bytes1.byteLength} B`,
      );
    }
  });
});
