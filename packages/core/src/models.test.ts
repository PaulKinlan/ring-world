import { describe, expect, it } from 'vitest';
import { BUDGETS } from './budgets.ts';
import {
  type DecodedModel,
  isModelMaterialName,
  MODEL_BASE_MATERIALS,
  MODEL_INSTANCE_FIELD,
  MODEL_INSTANCE_STRIDE,
  MODEL_KIND_IDS,
  MODEL_KINDS,
  MODEL_LIMITS,
  MODEL_LOD_COUNT,
  MODEL_MANIFEST_VERSION,
  MODEL_MASK,
  MODEL_MASK_BYTES,
  MODEL_VERTEX_LAYOUT,
  type ModelManifest,
  type ModelSites,
  type SourceMesh,
} from './models.ts';

describe('model contracts', () => {
  it('gives every model kind a distinct id that never changes', () => {
    expect(MODEL_KIND_IDS).toEqual({ prop: 0, ruin: 1, station: 2, craft: 3 });
    expect([...MODEL_KINDS].sort()).toEqual(Object.keys(MODEL_KIND_IDS).sort());
    expect(new Set(Object.values(MODEL_KIND_IDS)).size).toBe(MODEL_KINDS.length);
  });

  it('lays vertex attributes end to end with no gaps, 4-byte aligned, filling the stride', () => {
    const sizes = { float32x3: 12, snorm16x2: 4, unorm16x2: 4, unorm8x4: 4 } as const;
    let offset = 0;
    const names = new Set<string>();
    for (const a of MODEL_VERTEX_LAYOUT.attributes) {
      expect(a.offset).toBe(offset);
      expect(a.offset % 4).toBe(0);
      offset += sizes[a.format];
      names.add(a.name);
    }
    expect(offset).toBe(MODEL_VERTEX_LAYOUT.strideBytes);
    expect(MODEL_VERTEX_LAYOUT.strideBytes).toBe(24);
    expect([...names]).toEqual(['position', 'normalOct', 'uv', 'masks']);
    const locations = MODEL_VERTEX_LAYOUT.attributes.map((a) => a.shaderLocation);
    expect(locations).toEqual([0, 1, 2, 3]);
  });

  it('names four mask bytes per vertex and none of them is a colour', () => {
    expect(MODEL_MASK).toEqual({ materialId: 0, ambientOcclusion: 1, edgeWear: 2, spare: 3 });
    expect(Object.keys(MODEL_MASK)).toHaveLength(MODEL_MASK_BYTES);
  });

  it('defines distinct instance offsets that fill MODEL_INSTANCE_STRIDE', () => {
    expect(MODEL_INSTANCE_STRIDE).toBe(8);
    expect(MODEL_INSTANCE_FIELD).toEqual({
      x: 0,
      y: 1,
      z: 2,
      yaw: 3,
      scale: 4,
      modelIndex: 5,
      tintSeed: 6,
      fade: 7,
    });
    expect(Object.keys(MODEL_INSTANCE_FIELD)).toHaveLength(MODEL_INSTANCE_STRIDE);
  });

  it('sets limits for every kind, with triangle counts falling at each coarser level', () => {
    for (const kind of MODEL_KINDS) {
      const lim = MODEL_LIMITS[kind];
      expect(lim.maxTrianglesPerLod).toHaveLength(MODEL_LOD_COUNT);
      for (let i = 1; i < MODEL_LOD_COUNT; i++) {
        expect(lim.maxTrianglesPerLod[i]).toBeLessThan(lim.maxTrianglesPerLod[i - 1] as number);
      }
      expect(lim.maxMaterials).toBe(8);
      expect(lim.maxFileBytes).toBe(1024 * 1024);
    }
  });

  it('adds the model budget lines', () => {
    expect(BUDGETS.modelsGpuMs).toBe(0.8);
    expect(BUDGETS.modelLoadMs).toBe(8);
    expect(BUDGETS.modelsVramMb).toBe(64);
    expect(BUDGETS.modelSitesMs).toBe(1);
  });

  it('keeps meshes, manifests and sites plain data that survives structuredClone', () => {
    const source: SourceMesh = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      materialIds: new Uint8Array([0, 0, 0]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const decoded: DecodedModel = {
      positions: source.positions,
      normalsOct: new Int16Array(6),
      uvs: new Uint16Array(6),
      masks: new Uint8Array(3 * MODEL_MASK_BYTES),
      indices: new Uint16Array([0, 1, 2]),
      lods: [{ firstIndex: 0, indexCount: 3 }],
      boundsM: { min: [0, 0, 0], max: [1, 1, 0], radius: 1 },
    };
    const manifest: ModelManifest = {
      version: MODEL_MANIFEST_VERSION,
      models: [
        {
          id: 'craft/flycycle',
          kind: 'craft',
          file: 'craft-flycycle.3f9a1c2e.arcm',
          bytes: 1234,
          vertexCount: 3,
          lods: [{ firstIndex: 0, indexCount: 3, maxDistanceM: 60 }],
          boundsM: decoded.boundsM,
          materials: ['hull-metal'],
        },
      ],
    };
    const sites: ModelSites = {
      key: { level: 2, ts: 4, tu: -1 },
      sites: [
        { modelKind: 'ruin', pos: { ts0: 3, s: 10, u: 2, h: 0 }, yawRad: 1, scale: 1, seed: 7 },
      ],
    };
    expect(structuredClone(source)).toEqual(source);
    expect(structuredClone(decoded)).toEqual(decoded);
    expect(structuredClone(manifest)).toEqual(manifest);
    expect(structuredClone(sites)).toEqual(sites);
    expect(MODEL_MANIFEST_VERSION).toBe(1);
  });

  it('starts the material vocabulary with eight distinct lower-case names', () => {
    expect(MODEL_BASE_MATERIALS).toEqual([
      'primary',
      'secondary',
      'accent',
      'metal',
      'trim',
      'stone',
      'marking',
      'glass',
    ]);
    expect(new Set(MODEL_BASE_MATERIALS).size).toBe(MODEL_BASE_MATERIALS.length);
  });

  it('accepts short lower-case material names and refuses anything else', () => {
    for (const name of MODEL_BASE_MATERIALS) expect(isModelMaterialName(name)).toBe(true);
    expect(isModelMaterialName('hull-metal')).toBe(true);
    expect(isModelMaterialName('glow2')).toBe(true);
    for (const bad of ['', 'Stone', 'hull metal', '-metal', 'metal-', '2glow', 'a'.repeat(33)]) {
      expect(isModelMaterialName(bad)).toBe(false);
    }
  });
});
