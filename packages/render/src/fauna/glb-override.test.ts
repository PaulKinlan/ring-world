import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MODEL_MASK, MODEL_MASK_BYTES, MODEL_VERTEX_LAYOUT } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { octEncode } from '../wgsl/octahedral.ts';
import {
  createFaunaOverrideStore,
  decodeFaunaGlbOverride,
  FAUNA_OVERRIDE_LEGACY_VERTEX_FLOATS,
  FAUNA_OVERRIDE_MATERIAL_ID,
  FAUNA_OVERRIDE_VERTEX_FLOATS,
  type FaunaGlbOverrideMesh,
} from './glb-override.ts';
import {
  buildFaunaRgbaMips,
  createFaunaSkinLibrary,
  decodeFaunaSkinPng,
  FAUNA_SKIN_UNIFORMS_BYTES,
  type FaunaSkinLibrary,
  type FaunaSkinLibraryOptions,
  type FaunaSkinRgbaPixels,
  type FaunaSkinUploadInput,
} from './skins.ts';
import { FAUNA_PLAN_ID, type FaunaBodyPlan, type FaunaMeshRange } from './types.ts';

interface TestRuntimeGlbInput {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly masks: Uint8Array;
  readonly indices: Uint32Array;
  readonly lods?: readonly { firstIndex: number; indexCount: number }[];
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

function encodeTestRuntimeGlb(mesh: TestRuntimeGlbInput): ArrayBuffer {
  const vCount = mesh.positions.length / 3;
  const vStride = MODEL_VERTEX_LAYOUT.strideBytes;
  const vBytes = vCount * vStride;
  const iBytes = mesh.indices.length * 4;
  const binLen = align4(vBytes + iBytes);
  const bin = new Uint8Array(binLen);
  const vView = new DataView(bin.buffer);

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < vCount; i++) {
    const off = i * vStride;
    const x = mesh.positions[i * 3] ?? 0;
    const y = mesh.positions[i * 3 + 1] ?? 0;
    const z = mesh.positions[i * 3 + 2] ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;

    vView.setFloat32(off, x, true);
    vView.setFloat32(off + 4, y, true);
    vView.setFloat32(off + 8, z, true);

    const [ex, ey] = octEncode(
      mesh.normals[i * 3] ?? 0,
      mesh.normals[i * 3 + 1] ?? 0,
      mesh.normals[i * 3 + 2] ?? 1,
    );
    vView.setInt16(off + 12, Math.round((ex * 2 - 1) * 32767), true);
    vView.setInt16(off + 14, Math.round((ey * 2 - 1) * 32767), true);

    vView.setUint16(off + 16, Math.round((mesh.uvs[i * 2] ?? 0) * 65535), true);
    vView.setUint16(off + 18, Math.round((mesh.uvs[i * 2 + 1] ?? 0) * 65535), true);

    const mBase = i * MODEL_MASK_BYTES;
    bin[off + 20] = mesh.masks[mBase] ?? 0;
    bin[off + 21] = mesh.masks[mBase + 1] ?? 255;
    bin[off + 22] = mesh.masks[mBase + 2] ?? 0;
    bin[off + 23] = mesh.masks[mBase + 3] ?? 0;
  }

  for (let i = 0; i < mesh.indices.length; i++) {
    vView.setUint32(vBytes + i * 4, mesh.indices[i] ?? 0, true);
  }

  const lods = mesh.lods ?? [{ firstIndex: 0, indexCount: mesh.indices.length }];
  const jsonDoc = {
    asset: { version: '2.0', generator: 'glb-override-test' },
    buffers: [{ byteLength: binLen }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: vBytes, byteStride: vStride, target: 34962 },
      { buffer: 0, byteOffset: vBytes, byteLength: iBytes, target: 34963 },
    ],
    accessors: [
      {
        bufferView: 0,
        byteOffset: 0,
        componentType: 5126,
        count: vCount,
        type: 'VEC3',
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      },
      {
        bufferView: 0,
        byteOffset: 12,
        componentType: 5122,
        normalized: true,
        count: vCount,
        type: 'VEC2',
      },
      {
        bufferView: 0,
        byteOffset: 16,
        componentType: 5123,
        normalized: true,
        count: vCount,
        type: 'VEC2',
      },
      {
        bufferView: 0,
        byteOffset: 20,
        componentType: 5121,
        normalized: true,
        count: vCount,
        type: 'VEC4',
      },
      {
        bufferView: 1,
        byteOffset: 0,
        componentType: 5125,
        count: mesh.indices.length,
        type: 'SCALAR',
      },
    ],
    meshes: [
      {
        extras: { arcward: { lods } },
        primitives: [
          {
            attributes: { POSITION: 0, _NORMAL_OCT: 1, TEXCOORD_0: 2, _MASKS: 3 },
            indices: 4,
          },
        ],
      },
    ],
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(jsonDoc));
  const jsonLen = align4(jsonBytes.byteLength);
  const totalLen = 12 + 8 + jsonLen + 8 + binLen;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonLen);
  const binOff = 20 + jsonLen;
  dv.setUint32(binOff, binLen, true);
  dv.setUint32(binOff + 4, 0x004e4942, true);
  out.set(bin, binOff + 8);
  return out.buffer;
}

function signedDotRange(override: FaunaGlbOverrideMesh, range: FaunaMeshRange): number {
  const stride = override.vertexFloats;
  let sum = 0;
  const end = range.firstIndex + range.indexCount;
  for (let t = range.firstIndex; t + 2 < end; t += 3) {
    const a = override.indices[t] ?? 0;
    const b = override.indices[t + 1] ?? 0;
    const c = override.indices[t + 2] ?? 0;
    const ax = override.vertices[a * stride] ?? 0;
    const ay = override.vertices[a * stride + 1] ?? 0;
    const az = override.vertices[a * stride + 2] ?? 0;
    const e1x = (override.vertices[b * stride] ?? 0) - ax;
    const e1y = (override.vertices[b * stride + 1] ?? 0) - ay;
    const e1z = (override.vertices[b * stride + 2] ?? 0) - az;
    const e2x = (override.vertices[c * stride] ?? 0) - ax;
    const e2y = (override.vertices[c * stride + 1] ?? 0) - ay;
    const e2z = (override.vertices[c * stride + 2] ?? 0) - az;
    const fx = e1y * e2z - e1z * e2y;
    const fy = e1z * e2x - e1x * e2z;
    const fz = e1x * e2y - e1y * e2x;
    const nx =
      (override.vertices[a * stride + 4] ?? 0) +
      (override.vertices[b * stride + 4] ?? 0) +
      (override.vertices[c * stride + 4] ?? 0);
    const ny =
      (override.vertices[a * stride + 5] ?? 0) +
      (override.vertices[b * stride + 5] ?? 0) +
      (override.vertices[c * stride + 5] ?? 0);
    const nz =
      (override.vertices[a * stride + 6] ?? 0) +
      (override.vertices[b * stride + 6] ?? 0) +
      (override.vertices[c * stride + 6] ?? 0);
    sum += fx * nx + fy * ny + fz * nz;
  }
  return sum;
}

function makeOctahedronFixture() {
  // 6 vertices of a unit octahedron, CCW outward triangles for LOD0 (8 tris) + LOD1 (4 tris) + LOD2 (2 tris)
  const positions = new Float32Array([
    0.5,
    0,
    0.5, // 0: nose (+x)
    -0.5,
    0,
    0.5, // 1: tail (-x)
    0,
    -0.4,
    0.5, // 2: left (-y)
    0,
    0.4,
    0.5, // 3: right (+y)
    0,
    0,
    1.0, // 4: top (+z)
    0,
    0,
    0.0, // 5: bottom (-z)
  ]);
  const normals = new Float32Array([1, 0, 0, -1, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1]);
  const uvs = new Float32Array([0.9, 0.5, 0.1, 0.5, 0.5, 0.1, 0.5, 0.9, 0.5, 0.5, 0.25, 0.75]);
  const masks = new Uint8Array(6 * MODEL_MASK_BYTES);
  const spec: Array<[number, number, number, number]> = [
    [FAUNA_OVERRIDE_MATERIAL_ID.eye, 255, 255, 0], // 0: eye, full AO, max wear, torso (0)
    [FAUNA_OVERRIDE_MATERIAL_ID.trim, 128, 0, 5], // 1: trim, half AO, no wear, tail (5)
    [FAUNA_OVERRIDE_MATERIAL_ID.horn, 204, 64, 1], // 2: horn, limb1 (1)
    [FAUNA_OVERRIDE_MATERIAL_ID.membrane, 153, 192, 2], // 3: membrane, limb2 (2)
    [FAUNA_OVERRIDE_MATERIAL_ID.crest, 255, 255, 9], // 4: crest, partId clamped -> 5
    [FAUNA_OVERRIDE_MATERIAL_ID.belly, 102, 0, 0], // 5: belly, ventral
  ];
  for (let i = 0; i < 6; i++) {
    const entry = spec[i];
    if (!entry) continue;
    masks[i * 4 + MODEL_MASK.materialId] = entry[0];
    masks[i * 4 + MODEL_MASK.ambientOcclusion] = entry[1];
    masks[i * 4 + MODEL_MASK.edgeWear] = entry[2];
    masks[i * 4 + MODEL_MASK.spare] = entry[3];
  }
  const lod0Tris = [0, 3, 4, 3, 1, 4, 1, 2, 4, 2, 0, 4, 3, 0, 5, 1, 3, 5, 2, 1, 5, 0, 2, 5];
  const lod1Tris = [0, 3, 4, 3, 1, 4, 2, 1, 5, 0, 2, 5];
  const lod2Tris = [0, 3, 4, 2, 1, 5];
  const indices = new Uint32Array([...lod0Tris, ...lod1Tris, ...lod2Tris]);
  return {
    positions,
    normals,
    uvs,
    masks,
    indices,
    lods: [
      { firstIndex: 0, indexCount: lod0Tris.length },
      { firstIndex: lod0Tris.length, indexCount: lod1Tris.length },
      { firstIndex: lod0Tris.length + lod1Tris.length, indexCount: lod2Tris.length },
    ],
  };
}

describe('decodeFaunaGlbOverride', () => {
  it('decodes runtime .glb into 12-float FaunaPass layout, preserves materials/AO/partId, and flips CCW to CW', () => {
    const glb = encodeTestRuntimeGlb(makeOctahedronFixture());
    const mesh = decodeFaunaGlbOverride(glb, { planId: FAUNA_PLAN_ID.grazer });

    expect(mesh.vertexFloats).toBe(FAUNA_OVERRIDE_VERTEX_FLOATS);
    expect(mesh.vertexCount).toBe(6);
    expect(mesh.vertices.length).toBe(6 * 12);
    expect(mesh.lodRanges).toEqual([
      { planId: 0, firstIndex: 0, indexCount: 24, baseVertex: 0, vertexCount: 6 },
      { planId: 0, firstIndex: 24, indexCount: 12, baseVertex: 0, vertexCount: 6 },
      { planId: 0, firstIndex: 36, indexCount: 6, baseVertex: 0, vertexCount: 6 },
    ]);

    // Outward CCW glTF triangles are flipped once to CW for FaunaPass (`frontFace: 'cw'`).
    expect(signedDotRange(mesh, mesh.lodRanges[0])).toBeLessThan(0);
    expect(signedDotRange(mesh, mesh.lodRanges[1])).toBeLessThan(0);
    expect(signedDotRange(mesh, mesh.lodRanges[2])).toBeLessThan(0);

    // Check vertex 0 (eye, partId 0, full AO) and vertex 4 (crest, partId clamped to 5, dorsal)
    const v0 = mesh.vertices.subarray(0, 12);
    expect(v0[0]).toBeCloseTo(0.5, 4);
    expect(v0[4]).toBeCloseTo(1, 3);
    expect(Math.hypot(v0[4] ?? 0, v0[5] ?? 0, v0[6] ?? 0)).toBeCloseTo(1, 3);
    expect(v0[7]).toBe(0);
    expect(v0[8]).toBeCloseTo(0.9, 3);
    expect(v0[10]).toBeCloseTo(1.0, 2);
    expect(v0[11]).toBe(FAUNA_OVERRIDE_MATERIAL_ID.eye);

    const v4 = mesh.vertices.subarray(4 * 12, 5 * 12);
    expect(v4[6]).toBeCloseTo(1, 3);
    expect(v4[7]).toBe(5); // clamped from 9 -> 5
    expect(v4[11]).toBe(FAUNA_OVERRIDE_MATERIAL_ID.crest);
    // Dorsal worn crest tone > shaded belly tone
    const v5 = mesh.vertices.subarray(5 * 12, 6 * 12);
    expect(v4[3] ?? 0).toBeGreaterThan(v5[3] ?? 1);
  });

  it('respects ensureCw: false, handles offset Uint8Array subviews, and supports 8-float legacy stride', () => {
    const glb = encodeTestRuntimeGlb(makeOctahedronFixture());
    const ccw = decodeFaunaGlbOverride(glb, { ensureCw: false });
    expect(signedDotRange(ccw, ccw.lodRanges[0])).toBeGreaterThan(0);

    // Embedded sub-view with non-zero byteOffset
    const padded = new Uint8Array(glb.byteLength + 17);
    padded.set(new Uint8Array(glb), 9);
    const subview = padded.subarray(9, 9 + glb.byteLength);

    const legacy = decodeFaunaGlbOverride(subview, {
      vertexFloats: FAUNA_OVERRIDE_LEGACY_VERTEX_FLOATS,
    });
    expect(legacy.vertexFloats).toBe(8);
    expect(legacy.vertices.length).toBe(6 * 8);
    expect(signedDotRange(legacy, legacy.lodRanges[0])).toBeLessThan(0);
    // Legacy mode folds AO into posTone.w so full AO vertex > half AO vertex
    expect(legacy.vertices[3] ?? 0).toBeGreaterThan(legacy.vertices[1 * 8 + 3] ?? 1);
  });

  it('pads 1-LOD runtime models to 3 FaunaMeshRanges and rejects invalid inputs', () => {
    const base = makeOctahedronFixture();
    const oneLod = encodeTestRuntimeGlb({
      ...base,
      lods: [{ firstIndex: 0, indexCount: 24 }],
      indices: base.indices.subarray(0, 24),
    });
    const mesh = decodeFaunaGlbOverride(oneLod, { plan: 'glider' });
    expect(mesh.lodRanges).toEqual([
      { planId: 1, firstIndex: 0, indexCount: 24, baseVertex: 0, vertexCount: 6 },
      { planId: 1, firstIndex: 0, indexCount: 24, baseVertex: 0, vertexCount: 6 },
      { planId: 1, firstIndex: 0, indexCount: 24, baseVertex: 0, vertexCount: 6 },
    ]);

    expect(() => decodeFaunaGlbOverride(new Uint8Array(12))).toThrow();
    expect(() => decodeFaunaGlbOverride(oneLod, { planId: 99 })).toThrow(RangeError);
    expect(() => decodeFaunaGlbOverride(oneLod, { vertexFloats: 6 as 12 })).toThrow(RangeError);
  });
});

describe('createFaunaOverrideStore', () => {
  it('stores plan overrides and replays/clears cleanly onto a FaunaPass target', () => {
    const store = createFaunaOverrideStore();
    const mesh = decodeFaunaGlbOverride(encodeTestRuntimeGlb(makeOctahedronFixture()));
    const setPlanOverride = vi.fn();

    store.setOverride('grazer', mesh);
    store.setOverride(FAUNA_PLAN_ID.glider, mesh);
    expect(store.activeCount).toBe(2);
    expect(store.getOverride(0)).toBe(mesh);
    expect(store.getOverride('glider')).toBe(mesh);

    store.applyToPass({ setPlanOverride });
    expect(setPlanOverride).toHaveBeenCalledTimes(5);
    expect(setPlanOverride).toHaveBeenNthCalledWith(1, 0, mesh);
    expect(setPlanOverride).toHaveBeenNthCalledWith(2, 1, mesh);
    expect(setPlanOverride).toHaveBeenNthCalledWith(3, 2, null);

    store.setOverride('grazer', null);
    expect(store.activeCount).toBe(1);
    store.clear();
    expect(store.activeCount).toBe(0);
    setPlanOverride.mockClear();
    store.applyToPass({ setPlanOverride });
    expect(setPlanOverride).toHaveBeenCalledWith(1, null);
  });
});

describe('Meshopt fauna GLB decoding & FaunaSkinLibrary (#5648)', () => {
  const repoRoot = resolve(import.meta.dirname, '../../../..');
  const faunaDir = join(repoRoot, 'assets', 'models', 'fauna');

  it('decodes all 5 committed EXT_meshopt_compression fauna GLBs within 10x 8 ms budget', async () => {
    const manifest = JSON.parse(readFileSync(join(faunaDir, 'manifest.json'), 'utf8')) as {
      models: Array<{ plan: FaunaBodyPlan; file: string; vertexCount: number }>;
    };
    expect(manifest.models).toHaveLength(5);

    for (const entry of manifest.models) {
      const bytes = new Uint8Array(readFileSync(join(faunaDir, entry.file)));
      let mesh: FaunaGlbOverrideMesh | undefined;
      const m = await measureBudget(
        () => {
          mesh = decodeFaunaGlbOverride(bytes, { plan: entry.plan });
        },
        { rounds: 3, warmups: 1 },
      );
      // Budget: 8 ms (`BUDGETS.modelLoadMs`, Rule 9: assert at 10x ceiling via perfkit).
      console.info(
        `[fauna glb-override] ${entry.plan} Meshopt decode: ${m.ms.toFixed(2)} ms (${m.normalisedMs.toFixed(2)} ms norm)`,
      );
      expect(m.normalisedMs).toBeLessThan(80);
      expect(mesh?.vertexCount).toBe(entry.vertexCount);
      expect(mesh?.lodRanges).toHaveLength(3);
      expect(mesh?.vertexFloats).toBe(12);
    }
  });

  it('initializes 1x1 neutral placeholders on frame 0 and uploads BC5 KTX2 + RGBA8 skins cleanly', async () => {
    expect(FAUNA_SKIN_UNIFORMS_BYTES).toBe(32);
    const createdTextures: Array<{
      format: string;
      width: number;
      destroy: ReturnType<typeof vi.fn>;
    }> = [];
    const writeTexture = vi.fn();
    const writeBuffer = vi.fn();
    const mockDevice = {
      features: new Set<string>(['texture-compression-bc']),
      createBindGroupLayout: vi.fn(() => ({})),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      createSampler: vi.fn(() => ({})),
      createBindGroup: vi.fn(() => ({})),
      createTexture: vi.fn((desc: { format: string; size: { width: number } }) => {
        const tex = {
          format: desc.format,
          width: desc.size.width,
          createView: () => ({}),
          destroy: vi.fn(),
        };
        createdTextures.push(tex);
        return tex;
      }),
      queue: { writeBuffer, writeTexture },
    } as unknown as GPUDevice;

    const opts: FaunaSkinLibraryOptions = { preferBc5: true };
    const lib: FaunaSkinLibrary = createFaunaSkinLibrary(mockDevice, opts);
    expect(lib.supportsBc5).toBe(true);
    expect(lib.residentCount).toBe(0);
    expect(lib.isPlanResident(0)).toBe(false);
    // Frame 0 placeholder textures are 1x1 rgba8unorm (2 textures: normal + mr).
    expect(createdTextures).toHaveLength(2);
    expect(createdTextures[0]?.width).toBe(1);

    // Upload real committed 512x512 BC5 KTX2 skin for grazer (plan 0).
    const normalBytes = new Uint8Array(
      readFileSync(join(faunaDir, 'grazer/grazer.skin.normal.ktx2')),
    );
    const mrBytes = new Uint8Array(readFileSync(join(faunaDir, 'grazer/grazer.skin.mr.ktx2')));
    const bcPayload: FaunaSkinUploadInput = { format: 'bc5', normalBytes, mrBytes };
    expect(await lib.uploadPlanSkin(0, bcPayload)).toBe(true);
    expect(lib.residentCount).toBe(1);
    expect(lib.isPlanResident(0)).toBe(true);
    expect(createdTextures.some((t) => t.format === 'bc5-rg-unorm' && t.width === 512)).toBe(true);

    lib.flushRetired();
    expect(createdTextures[0]?.destroy).toHaveBeenCalledTimes(1);
    lib.clearPlanSkin(0);
    expect(lib.residentCount).toBe(0);
    lib.destroy();

    // RGBA8 fallback + 3D normal mip renormalization check.
    const rgba = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      rgba[i * 4] = 128;
      rgba[i * 4 + 1] = 128;
      rgba[i * 4 + 2] = 255;
      rgba[i * 4 + 3] = 255;
    }
    const mips = buildFaunaRgbaMips(4, 4, rgba, true);
    expect(mips).toHaveLength(3);
    expect(mips[2]?.data[2]).toBe(255);

    const pngDecodeMock: (b: Uint8Array) => Promise<FaunaSkinRgbaPixels> = async () => ({
      width: 4,
      height: 4,
      data: rgba,
    });
    const fbLib = createFaunaSkinLibrary(mockDevice, {
      preferBc5: false,
      decodePngFn: pngDecodeMock,
    });
    expect(fbLib.supportsBc5).toBe(false);
    expect(
      await fbLib.uploadPlanSkin(1, {
        format: 'png',
        normalBytes: new Uint8Array(8),
        mrBytes: new Uint8Array(8),
      }),
    ).toBe(true);
    expect(fbLib.isPlanResident(1)).toBe(true);
    fbLib.destroy();
    await expect(decodeFaunaSkinPng(new Uint8Array(4))).rejects.toThrow();
  });
});
