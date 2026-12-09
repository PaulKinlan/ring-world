// Full-pipeline generator & GLB round-trip tests for hero landmark generators:
// `generate/transit-portal.ts` (station) and `generate/lore-obelisk.ts` (ruin).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isModelMaterialName,
  MODEL_LIMITS,
  MODEL_LOD_COUNT,
  type ModelKind,
  type SourceMesh,
} from '@arcward/core';
import { describe, it } from 'vitest';
import {
  buildLoreObelisk,
  buildLoreObeliskModel,
  LORE_OBELISK_MATERIAL,
  LORE_OBELISK_MATERIALS,
  LORE_OBELISK_SIZE,
} from '../generate/lore-obelisk.ts';
import {
  buildTransitPortal,
  buildTransitPortalModel,
  TRANSIT_PORTAL_MATERIAL,
  TRANSIT_PORTAL_MATERIALS,
  TRANSIT_PORTAL_SIZE,
} from '../generate/transit-portal.ts';
import {
  bakeMasks,
  buildLods,
  decodeModelGlb,
  encodeModelGlb,
  loadGeneratorMesh,
  packSharedLods,
} from './index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const GENERATE_DIR = resolve(HERE, '../generate');

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function meshVertex(m: SourceMesh, i: number): [number, number, number] {
  return [
    m.positions[i * 3] ?? Number.NaN,
    m.positions[i * 3 + 1] ?? Number.NaN,
    m.positions[i * 3 + 2] ?? Number.NaN,
  ];
}

function meshBounds(m: SourceMesh): {
  min: [number, number, number];
  max: [number, number, number];
} {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i += 3) {
    const x = m.positions[i] ?? 0;
    const y = m.positions[i + 1] ?? 0;
    const z = m.positions[i + 2] ?? 0;
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  }
  return { min, max };
}

interface LandmarkSuite {
  readonly label: string;
  readonly kind: ModelKind;
  readonly file: string;
  readonly build: () => SourceMesh;
  readonly buildModel: () => { mesh: SourceMesh; materials: readonly string[] };
  readonly materialNames: readonly string[];
  readonly materialMap: Record<string, number>;
  readonly expectedSize: {
    readonly widthM: number;
    readonly heightM: number;
    readonly depthM: number;
  };
  readonly minVolumeM3: number;
  readonly maxVolumeM3: number;
}

const SUITES: readonly LandmarkSuite[] = [
  {
    label: 'transit-portal (station)',
    kind: 'station',
    file: resolve(GENERATE_DIR, 'transit-portal.ts'),
    build: buildTransitPortal,
    buildModel: buildTransitPortalModel,
    materialNames: TRANSIT_PORTAL_MATERIALS,
    materialMap: TRANSIT_PORTAL_MATERIAL,
    expectedSize: TRANSIT_PORTAL_SIZE,
    minVolumeM3: 150,
    maxVolumeM3: 900,
  },
  {
    label: 'lore-obelisk (ruin)',
    kind: 'ruin',
    file: resolve(GENERATE_DIR, 'lore-obelisk.ts'),
    build: buildLoreObelisk,
    buildModel: buildLoreObeliskModel,
    materialNames: LORE_OBELISK_MATERIALS,
    materialMap: LORE_OBELISK_MATERIAL,
    expectedSize: LORE_OBELISK_SIZE,
    minVolumeM3: 10,
    maxVolumeM3: 60,
  },
];

for (const suite of SUITES) {
  describe(suite.label, () => {
    const { mesh, materials } = suite.buildModel();
    const vertexCount = mesh.positions.length / 3;
    const triCount = mesh.indices.length / 3;
    const limits = MODEL_LIMITS[suite.kind];

    it('has consistent array lengths, unit normals, UVs in [0, 1], and zero degenerate triangles', () => {
      assert.equal(mesh.positions.length % 3, 0);
      assert.equal(mesh.normals.length, vertexCount * 3);
      assert.equal(mesh.uvs.length, vertexCount * 2);
      assert.equal(mesh.materialIds.length, vertexCount);
      assert.equal(mesh.indices.length % 3, 0);
      assert.ok(triCount > 500, `expected rich silhouette (> 500 tris), got ${triCount}`);
      assert.ok(
        triCount <= limits.maxTrianglesPerLod[0],
        `${triCount} > LOD 0 cap ${limits.maxTrianglesPerLod[0]}`,
      );

      for (const idx of mesh.indices) assert.ok(idx < vertexCount);

      for (let i = 0; i < vertexCount; i++) {
        const len = Math.hypot(
          mesh.normals[i * 3] ?? 0,
          mesh.normals[i * 3 + 1] ?? 0,
          mesh.normals[i * 3 + 2] ?? 0,
        );
        assert.ok(Math.abs(len - 1) < 1e-4, `normal ${i} length ${len}`);
      }
      for (const uv of mesh.uvs) {
        assert.ok(Number.isFinite(uv) && uv >= 0 && uv <= 1, `uv out of [0,1]: ${uv}`);
      }

      for (let t = 0; t < triCount; t++) {
        const ia = mesh.indices[t * 3] ?? 0;
        const ib = mesh.indices[t * 3 + 1] ?? 0;
        const ic = mesh.indices[t * 3 + 2] ?? 0;
        const a = meshVertex(mesh, ia);
        const b = meshVertex(mesh, ib);
        const c = meshVertex(mesh, ic);
        const e1x = b[0] - a[0];
        const e1y = b[1] - a[1];
        const e1z = b[2] - a[2];
        const e2x = c[0] - a[0];
        const e2y = c[1] - a[1];
        const e2z = c[2] - a[2];
        const area =
          0.5 * Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
        assert.ok(area > 1e-8, `degenerate triangle ${t} (area=${area})`);
      }
    });

    it('uses valid unique per-model material names (isModelMaterialName) with one material per triangle', () => {
      assert.deepEqual(materials, suite.materialNames);
      assert.ok(materials.length <= limits.maxMaterials);
      assert.equal(new Set(materials).size, materials.length);
      for (const name of materials) {
        assert.ok(isModelMaterialName(name), `invalid material name: ${name}`);
      }
      const used = new Set<number>();
      for (let t = 0; t < triCount; t++) {
        const a = mesh.indices[t * 3] ?? 0;
        const b = mesh.indices[t * 3 + 1] ?? 0;
        const c = mesh.indices[t * 3 + 2] ?? 0;
        const m = mesh.materialIds[a] ?? -1;
        assert.equal(mesh.materialIds[b], m);
        assert.equal(mesh.materialIds[c], m);
        used.add(m);
      }
      assert.deepEqual(
        [...used].sort((x, y) => x - y),
        materials.map((_, i) => i),
      );
      assert.deepEqual(
        [...new Set(Object.values(suite.materialMap))].sort((x, y) => x - y),
        materials.map((_, i) => i),
      );
    });

    it('is made of closed 2-manifold outward-wound solids with positive enclosed volume', () => {
      const weldIds = new Map<string, number>();
      const weld: number[] = [];
      for (let i = 0; i < vertexCount; i++) {
        const key = meshVertex(mesh, i).join(',');
        let id = weldIds.get(key);
        if (id === undefined) {
          id = weldIds.size;
          weldIds.set(key, id);
        }
        weld.push(id);
      }

      const edges = new Map<string, number>();
      let volume = 0;
      for (let t = 0; t < triCount; t++) {
        const ia = mesh.indices[t * 3] ?? 0;
        const ib = mesh.indices[t * 3 + 1] ?? 0;
        const ic = mesh.indices[t * 3 + 2] ?? 0;
        const wa = weld[ia] ?? -1;
        const wb = weld[ib] ?? -1;
        const wc = weld[ic] ?? -1;
        for (const [u, v] of [
          [wa, wb],
          [wb, wc],
          [wc, wa],
        ] as const) {
          const k = `${u}>${v}`;
          edges.set(k, (edges.get(k) ?? 0) + 1);
        }
        const a = meshVertex(mesh, ia);
        const b = meshVertex(mesh, ib);
        const c = meshVertex(mesh, ic);
        volume +=
          (a[0] * (b[1] * c[2] - b[2] * c[1]) -
            a[1] * (b[0] * c[2] - b[2] * c[0]) +
            a[2] * (b[0] * c[1] - b[1] * c[0])) /
          6;
      }

      const bad: string[] = [];
      for (const [k, count] of edges) {
        const [u, v] = k.split('>');
        if (count !== 1 || edges.get(`${v}>${u}`) !== 1) bad.push(`${k} x${count}`);
      }
      assert.deepEqual(bad.slice(0, 10), [], `${bad.length} open or non-manifold edges`);
      assert.ok(
        volume > suite.minVolumeM3 && volume < suite.maxVolumeM3,
        `volume ${volume.toFixed(2)} m³ outside [${suite.minVolumeM3}, ${suite.maxVolumeM3}]`,
      );
    });

    it('matches nominal landmark bounds, sits flush on y = 0, and is symmetric in x and z', () => {
      const { min, max } = meshBounds(mesh);
      const width = max[0] - min[0];
      const height = max[1] - min[1];
      const depth = max[2] - min[2];
      assert.ok(Math.abs(min[1]) < 1e-5, `base min.y = ${min[1]} (expected 0)`);
      assert.ok(Math.abs(max[0] + min[0]) < 1e-3, `asymmetric in x: [${min[0]}, ${max[0]}]`);
      assert.ok(Math.abs(max[2] + min[2]) < 1e-3, `asymmetric in z: [${min[2]}, ${max[2]}]`);
      assert.ok(
        Math.abs(width - suite.expectedSize.widthM) <= suite.expectedSize.widthM * 0.05,
        `width ${width.toFixed(3)} vs ${suite.expectedSize.widthM}`,
      );
      assert.ok(
        Math.abs(height - suite.expectedSize.heightM) <= suite.expectedSize.heightM * 0.05,
        `height ${height.toFixed(3)} vs ${suite.expectedSize.heightM}`,
      );
      assert.ok(
        Math.abs(depth - suite.expectedSize.depthM) <= suite.expectedSize.depthM * 0.05,
        `depth ${depth.toFixed(3)} vs ${suite.expectedSize.depthM}`,
      );
    });

    it('loads via loadGeneratorMesh, builds 3 LODs within budgets, and round-trips deterministically through GLB', async () => {
      const loaded = await loadGeneratorMesh(suite.file);
      assert.deepEqual(loaded.materials, suite.materialNames);
      assert.equal(loaded.mesh.indices.length, suite.build().indices.length);

      const lods = buildLods(loaded.mesh, suite.kind);
      assert.equal(lods.length, MODEL_LOD_COUNT);
      for (let i = 0; i < MODEL_LOD_COUNT; i++) {
        const lod = lods[i];
        const cap = limits.maxTrianglesPerLod[i];
        assert.ok(lod !== undefined && cap !== undefined);
        const lodTris = lod.indices.length / 3;
        assert.ok(lodTris > 0 && lodTris <= cap, `LOD ${i} tris ${lodTris} > cap ${cap}`);
      }
      assert.ok(lods[1].indices.length < lods[0].indices.length, 'LOD 1 simplifies LOD 0');
      assert.ok(lods[2].indices.length < lods[1].indices.length, 'LOD 2 simplifies LOD 1');

      const { combined, ranges } = packSharedLods(lods);
      const masks = bakeMasks(combined);
      const glbA = encodeModelGlb(combined, masks, { lods: ranges });
      assert.ok(glbA.byteLength <= limits.maxFileBytes, `GLB ${glbA.byteLength} B > 1 MiB`);

      const decoded = decodeModelGlb(glbA);
      assert.equal(decoded.lods.length, MODEL_LOD_COUNT);
      assert.equal(decoded.positions.length, combined.positions.length);
      assert.equal(decoded.masks.length, masks.length);
      assert.ok(decoded.boundsM.radius > 0);
      assert.ok(Math.abs(decoded.boundsM.min[1]) < 1e-4);

      // Byte-for-byte determinism across independent builds.
      const again = buildLods(suite.build(), suite.kind);
      const packedAgain = packSharedLods(again);
      const glbB = encodeModelGlb(packedAgain.combined, bakeMasks(packedAgain.combined), {
        lods: packedAgain.ranges,
      });
      assert.equal(sha256(glbA), sha256(glbB));

      console.info(
        `[hero-landmarks] ${suite.label}: verts=${vertexCount}, lodTris=[${lods.map((l) => l.indices.length / 3).join(', ')}], glb=${glbA.byteLength} B`,
      );
    });
  });
}
