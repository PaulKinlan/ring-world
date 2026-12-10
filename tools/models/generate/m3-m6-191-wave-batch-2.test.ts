import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import {
  isModelMaterialName,
  MODEL_BASE_MATERIALS,
  MODEL_LIMITS,
  type ModelKind,
  type SourceMesh,
} from '@arcward/core';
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
  ALPINE_GLACIER_SKY_DOCK_MATERIALS,
  ALPINE_GLACIER_SKY_DOCK_SIZE,
  buildAlpineGlacierSkyDockModel,
} from './alpine-glacier-sky-dock.ts';
import {
  BADLANDS_WIND_ORGAN_ARCH_MATERIALS,
  BADLANDS_WIND_ORGAN_ARCH_SIZE,
  buildBadlandsWindOrganArchModel,
} from './badlands-wind-organ-arch.ts';
import {
  BUILDERS_RING_ZENITH_CROWN_MATERIALS,
  BUILDERS_RING_ZENITH_CROWN_SIZE,
  buildBuildersRingZenithCrownModel,
} from './builders-ring-zenith-crown.ts';
import {
  buildCenoteCrystalPlumbAltarModel,
  CENOTE_CRYSTAL_PLUMB_ALTAR_MATERIALS,
  CENOTE_CRYSTAL_PLUMB_ALTAR_SIZE,
} from './cenote-crystal-plumb-altar.ts';
import {
  buildTundraPermafrostHeatHubModel,
  TUNDRA_PERMAFROST_HEAT_HUB_MATERIALS,
  TUNDRA_PERMAFROST_HEAT_HUB_SIZE,
} from './tundra-permafrost-heat-hub.ts';

function analyzeManifold(mesh: SourceMesh): {
  openEdges: number;
  nonManifoldEdges: number;
  degenerateTris: number;
  signedVolume: number;
  min: [number, number, number];
  max: [number, number, number];
} {
  const { positions, indices } = mesh;
  const vCount = positions.length / 3;
  const weldMap = new Map<string, number>();
  const weldId = new Uint32Array(vCount);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vCount; i++) {
    const x = positions[i * 3] ?? 0;
    const y = positions[i * 3 + 1] ?? 0;
    const z = positions[i * 3 + 2] ?? 0;
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
    const key = `${x + 0},${y + 0},${z + 0}`;
    let w = weldMap.get(key);
    if (w === undefined) {
      w = weldMap.size;
      weldMap.set(key, w);
    }
    weldId[i] = w;
  }
  const edgeCounts = new Map<string, number>();
  let degenerateTris = 0;
  let signedVolume = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t] ?? 0;
    const i1 = indices[t + 1] ?? 0;
    const i2 = indices[t + 2] ?? 0;
    const w0 = weldId[i0] ?? 0;
    const w1 = weldId[i1] ?? 0;
    const w2 = weldId[i2] ?? 0;
    if (w0 === w1 || w1 === w2 || w2 === w0) {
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
    signedVolume +=
      (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    for (const [u, v] of [
      [w0, w1],
      [w1, w2],
      [w2, w0],
    ] as const) {
      const k = u < v ? `${u}:${v}` : `${v}:${u}`;
      edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
    }
  }
  let openEdges = 0;
  let nonManifoldEdges = 0;
  for (const c of edgeCounts.values()) {
    if (c === 1) openEdges++;
    else if (c > 2) nonManifoldEdges++;
  }
  return { openEdges, nonManifoldEdges, degenerateTris, signedVolume, min, max };
}

interface ModelSpec {
  name: string;
  file: string;
  kind: ModelKind;
  build: () => { mesh: SourceMesh; materials: readonly string[] };
  materials: readonly string[];
  size: { readonly widthM: number; readonly heightM: number; readonly depthM: number };
}

const MODELS: readonly ModelSpec[] = [
  {
    name: 'badlands-wind-organ-arch',
    file: 'badlands-wind-organ-arch.ts',
    kind: 'ruin',
    build: buildBadlandsWindOrganArchModel,
    materials: BADLANDS_WIND_ORGAN_ARCH_MATERIALS,
    size: BADLANDS_WIND_ORGAN_ARCH_SIZE,
  },
  {
    name: 'cenote-crystal-plumb-altar',
    file: 'cenote-crystal-plumb-altar.ts',
    kind: 'ruin',
    build: buildCenoteCrystalPlumbAltarModel,
    materials: CENOTE_CRYSTAL_PLUMB_ALTAR_MATERIALS,
    size: CENOTE_CRYSTAL_PLUMB_ALTAR_SIZE,
  },
  {
    name: 'tundra-permafrost-heat-hub',
    file: 'tundra-permafrost-heat-hub.ts',
    kind: 'station',
    build: buildTundraPermafrostHeatHubModel,
    materials: TUNDRA_PERMAFROST_HEAT_HUB_MATERIALS,
    size: TUNDRA_PERMAFROST_HEAT_HUB_SIZE,
  },
  {
    name: 'alpine-glacier-sky-dock',
    file: 'alpine-glacier-sky-dock.ts',
    kind: 'station',
    build: buildAlpineGlacierSkyDockModel,
    materials: ALPINE_GLACIER_SKY_DOCK_MATERIALS,
    size: ALPINE_GLACIER_SKY_DOCK_SIZE,
  },
  {
    name: 'builders-ring-zenith-crown',
    file: 'builders-ring-zenith-crown.ts',
    kind: 'station',
    build: buildBuildersRingZenithCrownModel,
    materials: BUILDERS_RING_ZENITH_CROWN_MATERIALS,
    size: BUILDERS_RING_ZENITH_CROWN_SIZE,
  },
];

describe('191+ showcase wave batch #2 procedural generators (completing 200 models)', () => {
  const glbHashes = new Map<string, string>();

  for (const spec of MODELS) {
    describe(spec.name, () => {
      it('builds a watertight, grounded, +z-oriented, x-symmetric closed 2-manifold mesh using all 7 base materials', () => {
        const { mesh, materials } = spec.build();
        expect(materials).toEqual(spec.materials);
        for (const m of materials) {
          expect(isModelMaterialName(m)).toBe(true);
          expect(MODEL_BASE_MATERIALS).toContain(m);
        }
        const usedMats = new Set(mesh.materialIds);
        expect(usedMats.size).toBe(materials.length);

        const stats = analyzeManifold(mesh);
        expect(stats.openEdges).toBe(0);
        expect(stats.nonManifoldEdges).toBe(0);
        expect(stats.degenerateTris).toBe(0);
        expect(stats.signedVolume).toBeGreaterThan(25);
        expect(stats.min[1]).toBe(0);
        expect(Math.abs(stats.min[0] + stats.max[0])).toBeLessThan(0.02);
        expect(stats.max[2]).toBeGreaterThan(Math.abs(stats.min[2]));
        expect(stats.max[1]).toBeCloseTo(spec.size.heightM, 1);
      });

      it('loads through loadGeneratorMesh and compiles deterministically within MODEL_LIMITS', async () => {
        const loaded = await loadGeneratorMesh(resolve(import.meta.dirname, spec.file));
        const lods = buildLods(loaded.mesh, spec.kind);
        const { combined, ranges } = packSharedLods(lods);
        const masks = bakeMasks(lods[0]);
        const glbA = encodeModelGlb(combined, masks, { lods: ranges });
        const glbB = encodeModelGlb(combined, masks, { lods: ranges });
        expect(Buffer.from(glbA).equals(Buffer.from(glbB))).toBe(true);

        const limits = MODEL_LIMITS[spec.kind];
        expect(glbA.byteLength).toBeLessThanOrEqual(limits.maxFileBytes);
        const decoded = decodeModelGlb(glbA);
        expect(decoded.lods).toHaveLength(3);
        decoded.lods.forEach((lod, idx) => {
          expect(lod.indexCount / 3).toBeLessThanOrEqual(limits.maxTrianglesPerLod[idx] as number);
        });

        const hash = createHash('sha256').update(glbA).digest('hex').slice(0, 8);
        glbHashes.set(spec.name, hash);
      });
    });
  }

  it('produces 5/5 unique compiled GLB SHA-256 hashes across the batch', () => {
    expect(glbHashes.size).toBe(MODELS.length);
    expect(new Set(glbHashes.values()).size).toBe(MODELS.length);
  });
});
