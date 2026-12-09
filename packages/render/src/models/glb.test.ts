import { BUDGETS, MODEL_VERTEX_LAYOUT } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { readModelGlb, readModelGlbWithLayout } from './glb.ts';

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function align4(n: number): number {
  return (n + 3) & ~3;
}

function packGlb(jsonObj: unknown, binBytes: Uint8Array, trailing?: Uint8Array): ArrayBuffer {
  const jsonRaw = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonLen = align4(jsonRaw.byteLength);
  const binLen = align4(binBytes.byteLength);
  const extra = trailing ? trailing.byteLength : 0;
  const total = 12 + 8 + jsonLen + 8 + binLen + extra;
  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);

  dv.setUint32(0, GLB_MAGIC, true);
  dv.setUint32(4, GLB_VERSION, true);
  dv.setUint32(8, total, true);

  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, CHUNK_JSON, true);
  u8.set(jsonRaw, 20);
  for (let i = jsonRaw.byteLength; i < jsonLen; i++) u8[20 + i] = 0x20;

  const binHdr = 20 + jsonLen;
  dv.setUint32(binHdr, binLen, true);
  dv.setUint32(binHdr + 4, CHUNK_BIN, true);
  u8.set(binBytes, binHdr + 8);
  if (trailing) u8.set(trailing, binHdr + 8 + binLen);
  return buf;
}

interface BuildMeshOpts {
  vertexCount: number;
  positions: Float32Array;
  normalsOct: Int16Array;
  uvs: Uint16Array;
  masks: Uint8Array;
  indices: Uint16Array | Uint32Array;
  interleaved?: boolean;
  lods?: ReadonlyArray<{ firstIndex: number; indexCount: number }>;
  multiPrimitiveLods?: boolean;
  arcwardMeshLods?: boolean;
  mutateJson?: (doc: Record<string, unknown>) => void;
  trailing?: Uint8Array;
}

function buildRuntimeGlb(opts: BuildMeshOpts): ArrayBuffer {
  const { vertexCount, positions, normalsOct, uvs, masks, indices } = opts;
  const indexCompType = indices instanceof Uint32Array ? 5125 : 5123;
  const indexElemBytes = indices.BYTES_PER_ELEMENT;

  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let cursor = 0;
  const pushBytes = (view: ArrayBufferView): number => {
    cursor = align4(cursor);
    const off = cursor;
    const copy = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    chunks.push(copy);
    offsets.push(off);
    cursor += copy.byteLength;
    return off;
  };

  let bufferViews: Array<Record<string, unknown>>;
  let accessors: Array<Record<string, unknown>>;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3] as number;
    const y = positions[i * 3 + 1] as number;
    const z = positions[i * 3 + 2] as number;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  if (opts.interleaved) {
    const stride = MODEL_VERTEX_LAYOUT.strideBytes;
    const vBytes = new Uint8Array(vertexCount * stride);
    const vDv = new DataView(vBytes.buffer);
    for (let i = 0; i < vertexCount; i++) {
      const base = i * stride;
      vDv.setFloat32(base, positions[i * 3] as number, true);
      vDv.setFloat32(base + 4, positions[i * 3 + 1] as number, true);
      vDv.setFloat32(base + 8, positions[i * 3 + 2] as number, true);
      vDv.setInt16(base + 12, normalsOct[i * 2] as number, true);
      vDv.setInt16(base + 14, normalsOct[i * 2 + 1] as number, true);
      vDv.setUint16(base + 16, uvs[i * 2] as number, true);
      vDv.setUint16(base + 18, uvs[i * 2 + 1] as number, true);
      vBytes[base + 20] = masks[i * 4] as number;
      vBytes[base + 21] = masks[i * 4 + 1] as number;
      vBytes[base + 22] = masks[i * 4 + 2] as number;
      vBytes[base + 23] = masks[i * 4 + 3] as number;
    }
    const vOff = pushBytes(vBytes);
    const iOff = pushBytes(indices);
    bufferViews = [
      { buffer: 0, byteOffset: vOff, byteLength: vBytes.byteLength, byteStride: stride },
      { buffer: 0, byteOffset: iOff, byteLength: indices.byteLength },
    ];
    accessors = [
      {
        bufferView: 0,
        byteOffset: 0,
        componentType: 5126,
        count: vertexCount,
        type: 'VEC3',
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      },
      {
        bufferView: 0,
        byteOffset: 12,
        componentType: 5122,
        normalized: true,
        count: vertexCount,
        type: 'VEC2',
      },
      {
        bufferView: 0,
        byteOffset: 16,
        componentType: 5123,
        normalized: true,
        count: vertexCount,
        type: 'VEC2',
      },
      {
        bufferView: 0,
        byteOffset: 20,
        componentType: 5121,
        normalized: true,
        count: vertexCount,
        type: 'VEC4',
      },
    ];
  } else {
    const pOff = pushBytes(positions);
    const nOff = pushBytes(normalsOct);
    const uOff = pushBytes(uvs);
    const mOff = pushBytes(masks);
    const iOff = pushBytes(indices);
    bufferViews = [
      { buffer: 0, byteOffset: pOff, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: nOff, byteLength: normalsOct.byteLength },
      { buffer: 0, byteOffset: uOff, byteLength: uvs.byteLength },
      { buffer: 0, byteOffset: mOff, byteLength: masks.byteLength },
      { buffer: 0, byteOffset: iOff, byteLength: indices.byteLength },
    ];
    accessors = [
      {
        bufferView: 0,
        componentType: 5126,
        count: vertexCount,
        type: 'VEC3',
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      },
      { bufferView: 1, componentType: 5122, normalized: true, count: vertexCount, type: 'VEC2' },
      { bufferView: 2, componentType: 5123, normalized: true, count: vertexCount, type: 'VEC2' },
      { bufferView: 3, componentType: 5121, normalized: true, count: vertexCount, type: 'VEC4' },
    ];
  }

  const idxBv = bufferViews.length - 1;
  const baseAttrs = { POSITION: 0, _NORMAL_OCT: 1, TEXCOORD_0: 2, _MASKS: 3 };
  let primitives: Array<Record<string, unknown>>;

  const meshExtras: Record<string, unknown> = {};
  if (opts.arcwardMeshLods && opts.lods && opts.lods.length > 0) {
    // Matches `tools/models` (`encodeModelGlb`): one index accessor per LOD in bufferView 1,
    // primitive[0] draws LOD 0, and `meshes[0].extras.arcward.lods` lists all LOD ranges.
    const lod0Acc = accessors.length;
    for (const lod of opts.lods) {
      accessors.push({
        bufferView: idxBv,
        byteOffset: lod.firstIndex * indexElemBytes,
        componentType: indexCompType,
        count: lod.indexCount,
        type: 'SCALAR',
      });
    }
    primitives = [{ attributes: baseAttrs, indices: lod0Acc, mode: 4 }];
    meshExtras.arcward = { lods: opts.lods };
  } else if (opts.multiPrimitiveLods && opts.lods && opts.lods.length > 0) {
    primitives = opts.lods.map((lod) => {
      const accIdx = accessors.length;
      accessors.push({
        bufferView: idxBv,
        byteOffset: lod.firstIndex * indexElemBytes,
        componentType: indexCompType,
        count: lod.indexCount,
        type: 'SCALAR',
      });
      return { attributes: baseAttrs, indices: accIdx, mode: 4 };
    });
  } else {
    const accIdx = accessors.length;
    accessors.push({
      bufferView: idxBv,
      componentType: indexCompType,
      count: indices.length,
      type: 'SCALAR',
    });
    const prim: Record<string, unknown> = { attributes: baseAttrs, indices: accIdx, mode: 4 };
    if (opts.lods) prim.extras = { lods: opts.lods };
    primitives = [prim];
  }

  const bin = new Uint8Array(align4(cursor));
  for (let i = 0; i < chunks.length; i++) {
    bin.set(chunks[i] as Uint8Array, offsets[i] as number);
  }

  const meshEntry: Record<string, unknown> = { primitives };
  if (Object.keys(meshExtras).length > 0) meshEntry.extras = meshExtras;

  const doc: Record<string, unknown> = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews,
    accessors,
    meshes: [meshEntry],
  };
  opts.mutateJson?.(doc);
  return packGlb(doc, bin, opts.trailing);
}

function makeSampleTriangle(useUint32 = false): BuildMeshOpts {
  return {
    vertexCount: 3,
    positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 3, 4]),
    normalsOct: new Int16Array([0, 0, 16384, -16384, -32767, 32767]),
    uvs: new Uint16Array([0, 0, 65535, 0, 32768, 65535]),
    masks: new Uint8Array([0, 255, 10, 0, 1, 200, 40, 0, 2, 128, 90, 0]),
    indices: useUint32 ? new Uint32Array([0, 1, 2]) : new Uint16Array([0, 1, 2]),
  };
}

describe('readModelGlb (#1100)', () => {
  it('returns zero-copy TypedArray views into the source ArrayBuffer for tightly packed runtime .glb', () => {
    const bytes = buildRuntimeGlb(makeSampleTriangle(false));
    const decoded = readModelGlb(bytes);

    expect(decoded.positions.buffer).toBe(bytes);
    expect(decoded.normalsOct.buffer).toBe(bytes);
    expect(decoded.uvs.buffer).toBe(bytes);
    expect(decoded.masks.buffer).toBe(bytes);
    expect(decoded.indices.buffer).toBe(bytes);

    expect(Array.from(decoded.positions)).toEqual([0, 0, 0, 2, 0, 0, 0, 3, 4]);
    expect(Array.from(decoded.normalsOct)).toEqual([0, 0, 16384, -16384, -32767, 32767]);
    expect(Array.from(decoded.uvs)).toEqual([0, 0, 65535, 0, 32768, 65535]);
    expect(Array.from(decoded.masks)).toEqual([0, 255, 10, 0, 1, 200, 40, 0, 2, 128, 90, 0]);
    expect(decoded.indices).toBeInstanceOf(Uint16Array);
    expect(Array.from(decoded.indices)).toEqual([0, 1, 2]);
    expect(decoded.lods).toEqual([{ firstIndex: 0, indexCount: 3 }]);
    expect(decoded.boundsM.min).toEqual([0, 0, 0]);
    expect(decoded.boundsM.max).toEqual([2, 3, 4]);
    expect(decoded.boundsM.radius).toBeCloseTo(5, 6);
  });

  it('supports Uint32 indices, interleaved 24-byte vertex stride, and multi-LOD ranges', () => {
    const base = makeSampleTriangle(true);
    const multiIndices = new Uint32Array([0, 1, 2, 0, 2, 1, 2, 1, 0]);
    const lods = [
      { firstIndex: 0, indexCount: 3 },
      { firstIndex: 3, indexCount: 3 },
      { firstIndex: 6, indexCount: 3 },
    ];

    const interleavedBytes = buildRuntimeGlb({
      ...base,
      indices: multiIndices,
      interleaved: true,
      lods,
      multiPrimitiveLods: true,
    });
    const decoded = readModelGlb(interleavedBytes);
    expect(decoded.indices).toBeInstanceOf(Uint32Array);
    expect(decoded.indices.buffer).toBe(interleavedBytes);
    expect(Array.from(decoded.positions)).toEqual([0, 0, 0, 2, 0, 0, 0, 3, 4]);
    expect(Array.from(decoded.normalsOct)).toEqual([0, 0, 16384, -16384, -32767, 32767]);
    expect(Array.from(decoded.uvs)).toEqual([0, 0, 65535, 0, 32768, 65535]);
    expect(Array.from(decoded.masks)).toEqual([0, 255, 10, 0, 1, 200, 40, 0, 2, 128, 90, 0]);
    expect(decoded.lods).toEqual(lods);

    const extrasBytes = buildRuntimeGlb({ ...base, indices: multiIndices, lods });
    const decodedExtras = readModelGlb(extrasBytes);
    expect(decodedExtras.positions.buffer).toBe(extrasBytes);
    expect(decodedExtras.lods).toEqual(lods);

    // Exact `tools/models` (`encodeModelGlb`) format: interleaved stride-24 bufferView 0,
    // full multi-LOD bufferView 1, primitive[0] pointing at LOD 0, and `meshes[0].extras.arcward.lods`.
    const toolsFormatBytes = buildRuntimeGlb({
      ...base,
      indices: multiIndices,
      interleaved: true,
      lods,
      arcwardMeshLods: true,
    });
    const withLayout = readModelGlbWithLayout(toolsFormatBytes);
    expect(withLayout.interleavedVertexBytes?.buffer).toBe(toolsFormatBytes);
    expect(withLayout.model.indices.buffer).toBe(toolsFormatBytes);
    expect(withLayout.model.indices.length).toBe(multiIndices.length);
    expect(withLayout.model.lods).toEqual(lods);
  });

  it('rejects malformed containers and features outside the runtime subset with clear errors', () => {
    expect(() => readModelGlb(new ArrayBuffer(8))).toThrow(/header|short|truncated/i);

    const badMagic = buildRuntimeGlb(makeSampleTriangle());
    new DataView(badMagic).setUint32(0, 0xdeadbeef, true);
    expect(() => readModelGlb(badMagic)).toThrow(/magic/i);

    const badVer = buildRuntimeGlb(makeSampleTriangle());
    new DataView(badVer).setUint32(4, 1, true);
    expect(() => readModelGlb(badVer)).toThrow(/version/i);

    const trailing = buildRuntimeGlb({
      ...makeSampleTriangle(),
      trailing: new Uint8Array(8),
    });
    expect(() => readModelGlb(trailing)).toThrow(/trailing|chunk/i);

    const withColor = buildRuntimeGlb({
      ...makeSampleTriangle(),
      mutateJson: (doc) => {
        const meshes = doc.meshes as Array<{
          primitives: Array<{ attributes: Record<string, number> }>;
        }>;
        if (meshes[0]?.primitives[0]) meshes[0].primitives[0].attributes.COLOR_0 = 3;
      },
    });
    expect(() => readModelGlb(withColor)).toThrow(/colour|color/i);

    const withMaterial = buildRuntimeGlb({
      ...makeSampleTriangle(),
      mutateJson: (doc) => {
        doc.materials = [{ name: 'baked' }];
      },
    });
    expect(() => readModelGlb(withMaterial)).toThrow(/material/i);

    const withTexture = buildRuntimeGlb({
      ...makeSampleTriangle(),
      mutateJson: (doc) => {
        doc.textures = [{ source: 0 }];
      },
    });
    expect(() => readModelGlb(withTexture)).toThrow(/texture/i);

    const withSkin = buildRuntimeGlb({
      ...makeSampleTriangle(),
      mutateJson: (doc) => {
        doc.skins = [{ joints: [0] }];
      },
    });
    expect(() => readModelGlb(withSkin)).toThrow(/skin/i);

    const withAnim = buildRuntimeGlb({
      ...makeSampleTriangle(),
      mutateJson: (doc) => {
        doc.animations = [{ channels: [], samplers: [] }];
      },
    });
    expect(() => readModelGlb(withAnim)).toThrow(/animation/i);

    const withExt = buildRuntimeGlb({
      ...makeSampleTriangle(),
      mutateJson: (doc) => {
        doc.extensionsRequired = ['KHR_draco_mesh_compression'];
      },
    });
    expect(() => readModelGlb(withExt)).toThrow(/extension/i);

    const nonTriMode = buildRuntimeGlb({
      ...makeSampleTriangle(),
      mutateJson: (doc) => {
        const meshes = doc.meshes as Array<{ primitives: Array<{ mode?: number }> }>;
        if (meshes[0]?.primitives[0]) meshes[0].primitives[0].mode = 5;
      },
    });
    expect(() => readModelGlb(nonTriMode)).toThrow(/triangle/i);

    const oobIdx = buildRuntimeGlb({
      ...makeSampleTriangle(),
      indices: new Uint16Array([0, 1, 9]),
    });
    expect(() => readModelGlb(oobIdx)).toThrow(/index|out of range/i);

    const nanPos = buildRuntimeGlb({
      ...makeSampleTriangle(),
      positions: new Float32Array([0, Number.NaN, 0, 1, 0, 0, 0, 1, 0]),
    });
    expect(() => readModelGlb(nanPos)).toThrow(/finite|NaN/i);
  });

  it('decodes a 40,000-triangle runtime model within the calibrated modelLoadMs budget', async () => {
    const triCount = 40_000;
    const gridSide = 142; // 141 * 141 * 2 = 39,762; pad to exact 40,000 tris
    const vertexCount = gridSide * gridSide;
    const positions = new Float32Array(vertexCount * 3);
    const normalsOct = new Int16Array(vertexCount * 2);
    const uvs = new Uint16Array(vertexCount * 2);
    const masks = new Uint8Array(vertexCount * 4);
    for (let y = 0; y < gridSide; y++) {
      for (let x = 0; x < gridSide; x++) {
        const i = y * gridSide + x;
        positions[i * 3] = x * 0.1;
        positions[i * 3 + 1] = ((x ^ y) & 7) * 0.05;
        positions[i * 3 + 2] = y * 0.1;
        normalsOct[i * 2] = 0;
        normalsOct[i * 2 + 1] = 0;
        uvs[i * 2] = Math.round((x / (gridSide - 1)) * 65535);
        uvs[i * 2 + 1] = Math.round((y / (gridSide - 1)) * 65535);
        masks[i * 4] = i & 7;
        masks[i * 4 + 1] = 220;
        masks[i * 4 + 2] = 32;
        masks[i * 4 + 3] = 0;
      }
    }
    const indices = new Uint16Array(triCount * 3);
    let t = 0;
    for (let y = 0; y < gridSide - 1 && t < triCount; y++) {
      for (let x = 0; x < gridSide - 1 && t < triCount; x++) {
        const i0 = y * gridSide + x;
        const i1 = i0 + 1;
        const i2 = i0 + gridSide;
        const i3 = i2 + 1;
        indices[t * 3] = i0;
        indices[t * 3 + 1] = i1;
        indices[t * 3 + 2] = i2;
        t++;
        if (t < triCount) {
          indices[t * 3] = i1;
          indices[t * 3 + 1] = i3;
          indices[t * 3 + 2] = i2;
          t++;
        }
      }
    }
    while (t < triCount) {
      indices[t * 3] = 0;
      indices[t * 3 + 1] = 1;
      indices[t * 3 + 2] = gridSide;
      t++;
    }

    const bytes = buildRuntimeGlb({
      vertexCount,
      positions,
      normalsOct,
      uvs,
      masks,
      indices,
    });
    const m = await measureBudget(
      () => {
        const out = readModelGlb(bytes);
        expect(out.indices.length).toBe(triCount * 3);
        expect(out.positions.buffer).toBe(bytes);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    console.info(
      `[render-model-reader] 40k-tri decode: raw=${m.ms.toFixed(3)} ms, norm=${m.normalisedMs.toFixed(3)} ms (runner=${m.runnerFactor.toFixed(2)}x, budget=${BUDGETS.modelLoadMs} ms)`,
    );
    // Real budget: BUDGETS.modelLoadMs = 8 ms; CI limit: 10x calibrated (Rule 9).
    expect(m.normalisedMs).toBeLessThan(BUDGETS.modelLoadMs * 10);
  });
});
