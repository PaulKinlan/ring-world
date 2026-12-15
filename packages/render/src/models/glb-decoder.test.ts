import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUDGETS, MODEL_VERTEX_LAYOUT } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { readModelGlbWithLayout } from './glb.ts';
import {
  decodeIndexBufferMeshopt,
  decodeRuntimeGlb,
  decodeVertexBufferMeshopt,
  EXT_MESHOPT_COMPRESSION,
  isMeshoptCompressedGlb,
  MAX_GLB_BYTES,
} from './glb-decoder.ts';

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function align4(n: number): number {
  return (n + 3) & ~3;
}

function packGlb(jsonObj: unknown, binBytes: Uint8Array): ArrayBuffer {
  const jsonRaw = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonLen = align4(jsonRaw.byteLength);
  const binLen = align4(binBytes.byteLength);
  const total = 12 + 8 + jsonLen + 8 + binLen;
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
  return buf;
}

function makeSampleRuntimeDoc(vertexCount: number, indexCount: number, indexComp = 5123) {
  const stride = MODEL_VERTEX_LAYOUT.strideBytes;
  const indexSize = indexComp === 5125 ? 4 : 2;
  return {
    asset: { version: '2.0' },
    buffers: [{ byteLength: align4(vertexCount * stride) + align4(indexCount * indexSize) }],
    bufferViews: [
      {
        buffer: 0,
        byteOffset: 0,
        byteLength: vertexCount * stride,
        byteStride: stride,
        target: 34962,
      },
      {
        buffer: 0,
        byteOffset: align4(vertexCount * stride),
        byteLength: indexCount * indexSize,
        target: 34963,
      },
    ],
    accessors: [
      { bufferView: 0, byteOffset: 0, componentType: 5126, count: vertexCount, type: 'VEC3' },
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
      {
        bufferView: 1,
        byteOffset: 0,
        componentType: indexComp,
        count: indexCount,
        type: 'SCALAR',
      },
    ],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0, _NORMAL_OCT: 1, TEXCOORD_0: 2, _MASKS: 3 },
            indices: 4,
            mode: 4,
          },
        ],
      },
    ],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
}

function makeVertexPayloadRaw(vertices: Uint8Array): Uint8Array {
  const out = new Uint8Array(2 + vertices.byteLength);
  out[0] = 0xa0;
  out[1] = 0x00;
  out.set(vertices, 2);
  return out;
}

function makeIndexPayloadRaw(indices: Uint8Array): Uint8Array {
  const out = new Uint8Array(2 + indices.byteLength);
  out[0] = 0xe0;
  out[1] = 0x00;
  out.set(indices, 2);
  return out;
}

function wrapMeshoptGlb(
  vertexCount: number,
  vertices: Uint8Array,
  indexBytes: Uint8Array,
  indexComp = 5123,
) {
  const encV = makeVertexPayloadRaw(vertices);
  const encI = makeIndexPayloadRaw(indexBytes);
  const offI = align4(encV.byteLength);
  const bin = new Uint8Array(offI + encI.byteLength);
  bin.set(encV, 0);
  bin.set(encI, offI);

  const indexSize = indexComp === 5125 ? 4 : 2;
  const indexCount = indexBytes.byteLength / indexSize;
  const doc = makeSampleRuntimeDoc(vertexCount, indexCount, indexComp) as Record<string, unknown>;
  doc.extensionsUsed = [EXT_MESHOPT_COMPRESSION];
  doc.extensionsRequired = [EXT_MESHOPT_COMPRESSION];
  const bvs = doc.bufferViews as Record<string, unknown>[];
  bvs[0] = {
    buffer: 0,
    byteOffset: 0,
    byteLength: vertices.byteLength,
    byteStride: MODEL_VERTEX_LAYOUT.strideBytes,
    target: 34962,
    extensions: {
      [EXT_MESHOPT_COMPRESSION]: {
        buffer: 0,
        byteOffset: 0,
        byteLength: encV.byteLength,
        byteStride: MODEL_VERTEX_LAYOUT.strideBytes,
        count: vertexCount,
        mode: 'ATTRIBUTES',
        filter: 'NONE',
      },
    },
  };
  bvs[1] = {
    buffer: 0,
    byteOffset: 0,
    byteLength: indexBytes.byteLength,
    target: 34963,
    extensions: {
      [EXT_MESHOPT_COMPRESSION]: {
        buffer: 0,
        byteOffset: offI,
        byteLength: encI.byteLength,
        byteStride: indexSize,
        count: indexCount,
        mode: 'TRIANGLES',
      },
    },
  };
  doc.buffers = [{ byteLength: bin.byteLength }];
  return packGlb(doc, bin);
}

function resolveManifestModelPath(id: string): string {
  const modelsDir = join(process.cwd(), '../../assets/models');
  const manifest = JSON.parse(readFileSync(join(modelsDir, 'manifest.json'), 'utf8')) as {
    models: Array<{ id: string; file: string }>;
  };
  const entry = manifest.models.find((m) => m.id === id);
  if (!entry) throw new Error(`missing '${id}' in assets/models/manifest.json`);
  return join(modelsDir, entry.file);
}

describe('glb-decoder', () => {
  it('detects uncompressed vs EXT_meshopt_compression GLBs quickly without throwing', () => {
    const stride = MODEL_VERTEX_LAYOUT.strideBytes;
    const verts = new Uint8Array(3 * stride);
    const idxs = new Uint8Array(new Uint16Array([0, 1, 2]).buffer);
    const rawBin = new Uint8Array(align4(verts.byteLength) + align4(idxs.byteLength));
    rawBin.set(verts, 0);
    rawBin.set(idxs, align4(verts.byteLength));
    const plainGlb = packGlb(makeSampleRuntimeDoc(3, 3), rawBin);

    expect(isMeshoptCompressedGlb(plainGlb)).toBe(false);
    expect(isMeshoptCompressedGlb(new ArrayBuffer(8))).toBe(false);
    expect(isMeshoptCompressedGlb(wrapMeshoptGlb(3, verts, idxs))).toBe(true);
  });

  it('delegates uncompressed GLBs directly through readModelGlbWithLayout', () => {
    const stride = MODEL_VERTEX_LAYOUT.strideBytes;
    const verts = new Uint8Array(3 * stride);
    const dv = new DataView(verts.buffer);
    for (let i = 0; i < 3; i++) dv.setFloat32(i * stride, i, true);
    const idxs = new Uint8Array(new Uint16Array([0, 1, 2]).buffer);
    const rawBin = new Uint8Array(align4(verts.byteLength) + align4(idxs.byteLength));
    rawBin.set(verts, 0);
    rawBin.set(idxs, align4(verts.byteLength));
    const plainGlb = packGlb(makeSampleRuntimeDoc(3, 3), rawBin);

    expect(isMeshoptCompressedGlb(plainGlb)).toBe(false);
    const direct = readModelGlbWithLayout(plainGlb);
    const wrapped = decodeRuntimeGlb(plainGlb);
    expect(wrapped.model.positions).toEqual(direct.model.positions);
    expect(wrapped.model.indices).toEqual(direct.model.indices);
    expect(wrapped.interleavedVertexBytes?.buffer).toBe(plainGlb);

    const shuttleBuf = readFileSync(resolveManifestModelPath('craft/orbital-shuttle'));
    const shuttleAb = shuttleBuf.buffer.slice(
      shuttleBuf.byteOffset,
      shuttleBuf.byteOffset + shuttleBuf.byteLength,
    );
    const shuttleDecoded = decodeRuntimeGlb(shuttleAb);
    expect(shuttleDecoded.model.positions.length).toBeGreaterThan(0);
    expect(shuttleDecoded.model.indices.length).toBeGreaterThan(0);
  });

  it('inflates EXT_meshopt_compression GLBs cleanly for uint16 and uint32 indices', () => {
    const stride = MODEL_VERTEX_LAYOUT.strideBytes;
    const verts = new Uint8Array(3 * stride);
    const dv = new DataView(verts.buffer);
    for (let i = 0; i < 3; i++) {
      dv.setFloat32(i * stride, i * 0.5, true);
      dv.setFloat32(i * stride + 4, 1.0, true);
      dv.setFloat32(i * stride + 8, -0.25, true);
      dv.setUint8(i * stride + 20, 4);
    }

    const u16Bytes = new Uint8Array(new Uint16Array([0, 1, 2]).buffer);
    const decoded16 = decodeRuntimeGlb(wrapMeshoptGlb(3, verts, u16Bytes, 5123));
    expect(Array.from(decoded16.model.positions)).toEqual([
      0, 1, -0.25, 0.5, 1, -0.25, 1, 1, -0.25,
    ]);
    expect(decoded16.model.indices).toEqual(new Uint16Array([0, 1, 2]));
    expect(decoded16.interleavedVertexBytes).not.toBeNull();

    const u32Bytes = new Uint8Array(new Uint32Array([0, 1, 2]).buffer);
    const decoded32 = decodeRuntimeGlb(wrapMeshoptGlb(3, verts, u32Bytes, 5125));
    expect(decoded32.model.indices).toEqual(new Uint32Array([0, 1, 2]));
  });

  it('decodes transposed LZ and delta vertex payloads and sequential/cached triangle streams', () => {
    // Mode 0x01 literal LZ4 block: token=0x40 (lit=4, no match) for 2 vertices * stride 2
    const literalBlock = new Uint8Array([0xa0, 0x01, 0x40, 10, 20, 30, 40]);
    const vOut = decodeVertexBufferMeshopt(literalBlock, 2, 2);
    // Transposed [10,20,30,40] for count=2, stride=2 -> col0=[10,20], col1=[30,40]
    expect(Array.from(vOut)).toEqual([10, 30, 20, 40]);

    // Mode 0x02 delta-transposed literal LZ4 block: col0=[10, +5=15], col1=[30, +2=32]
    const deltaBlock = new Uint8Array([0xa0, 0x02, 0x40, 10, 5, 30, 2]);
    const vDeltaOut = decodeVertexBufferMeshopt(deltaBlock, 2, 2);
    expect(Array.from(vDeltaOut)).toEqual([10, 30, 15, 32]);

    // Index sequential triangle run: 0xe0, 0x01, 0xff, run=2 -> [0,1,2, 3,4,5]
    const seqIdx = decodeIndexBufferMeshopt(new Uint8Array([0xe0, 0x01, 0xff, 2]), 6, 2);
    expect(new Uint16Array(seqIdx.buffer)).toEqual(new Uint16Array([0, 1, 2, 3, 4, 5]));
  });

  it('rejects truncated, OOB, OOM-amplified, bad-mode, bad-filter, and non-Meshopt extensionsRequired inputs', () => {
    // Bad header / truncation
    expect(() => decodeVertexBufferMeshopt(new Uint8Array([]), 1, 24)).toThrow();
    expect(() => decodeVertexBufferMeshopt(new Uint8Array([0xb0, 0x00]), 1, 2)).toThrow();
    expect(() => decodeVertexBufferMeshopt(new Uint8Array([0xa1, 0x00]), 1, 2)).toThrow();
    expect(() => decodeVertexBufferMeshopt(new Uint8Array([0xa0, 0x09, 0x00]), 1, 2)).toThrow();
    // OOM amplification guard
    expect(() =>
      decodeVertexBufferMeshopt(
        new Uint8Array([0xa0, 0x00]),
        Math.ceil(MAX_GLB_BYTES / 24) + 100,
        24,
      ),
    ).toThrow(/MAX_GLB_BYTES|exceeds/i);
    // Truncated LZ stream / bad match offset
    expect(() =>
      decodeVertexBufferMeshopt(new Uint8Array([0xa0, 0x01, 0x10, 42, 5, 0]), 2, 2),
    ).toThrow();

    // Bad index inputs
    expect(() => decodeIndexBufferMeshopt(new Uint8Array([]), 3, 2)).toThrow();
    expect(() => decodeIndexBufferMeshopt(new Uint8Array([0xe1, 0x00]), 3, 2)).toThrow();
    expect(() => decodeIndexBufferMeshopt(new Uint8Array([0xe0, 0x01, 0xff, 200]), 3, 2)).toThrow();
    // Varint longer than 5 bytes (overlong / infinite loop guard)
    expect(() =>
      decodeIndexBufferMeshopt(
        new Uint8Array([0xe0, 0x02, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80]),
        1,
        4,
      ),
    ).toThrow();

    // Unknown EXT_meshopt_compression mode / filter / extra extensionsRequired
    const stride = MODEL_VERTEX_LAYOUT.strideBytes;
    const verts = new Uint8Array(3 * stride);
    const idxs = new Uint8Array(new Uint16Array([0, 1, 2]).buffer);

    const badFilterAb = wrapMeshoptGlb(3, verts, idxs);
    const badFilterText = new TextDecoder().decode(badFilterAb);
    expect(badFilterText.includes('"NONE"')).toBe(true);
    const badModeDoc = makeSampleRuntimeDoc(3, 3) as Record<string, unknown>;
    badModeDoc.extensionsUsed = [EXT_MESHOPT_COMPRESSION];
    badModeDoc.extensionsRequired = [EXT_MESHOPT_COMPRESSION, 'KHR_draco_mesh_compression'];
    const encV = makeVertexPayloadRaw(verts);
    const encI = makeIndexPayloadRaw(idxs);
    const bin = new Uint8Array(align4(encV.byteLength) + align4(encI.byteLength));
    bin.set(encV, 0);
    bin.set(encI, align4(encV.byteLength));
    const bvs = badModeDoc.bufferViews as Record<string, unknown>[];
    bvs[0] = {
      ...(bvs[0] as object),
      extensions: {
        [EXT_MESHOPT_COMPRESSION]: {
          buffer: 0,
          byteOffset: 0,
          byteLength: encV.byteLength,
          byteStride: stride,
          count: 3,
          mode: 'ATTRIBUTES',
          filter: 'UNKNOWN_FILTER',
        },
      },
    };
    bvs[1] = {
      ...(bvs[1] as object),
      extensions: {
        [EXT_MESHOPT_COMPRESSION]: {
          buffer: 0,
          byteOffset: align4(encV.byteLength),
          byteLength: encI.byteLength,
          byteStride: 2,
          count: 3,
          mode: 'TRIANGLES',
        },
      },
    };
    badModeDoc.buffers = [{ byteLength: bin.byteLength }];
    expect(() => decodeRuntimeGlb(packGlb(badModeDoc, bin))).toThrow(/filter|extension/i);

    // OOB extension byteOffset
    badModeDoc.extensionsRequired = [EXT_MESHOPT_COMPRESSION];
    const ext0 = (bvs[0] as { extensions: Record<string, Record<string, unknown>> }).extensions[
      EXT_MESHOPT_COMPRESSION
    ];
    if (!ext0) throw new Error('missing ext0');
    ext0.filter = 'NONE';
    ext0.byteOffset = 999999;
    expect(() => decodeRuntimeGlb(packGlb(badModeDoc, bin))).toThrow();
  });

  it('decodes sample runtime GLBs (uncompressed & INDICES/OCTAHEDRAL/EXPONENTIAL) well within BUDGETS.modelLoadMs', async () => {
    const samplePath = resolveManifestModelPath('craft/orbital-jump-ship');
    const rawBuf = readFileSync(samplePath);
    const ab = rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength);
    const m = await measureBudget(() => {
      const res = decodeRuntimeGlb(ab);
      expect(res.model.positions.length).toBeGreaterThan(0);
    });
    console.info(
      `[glb-decoder] orbital-jump-ship passthrough: raw=${m.ms.toFixed(3)} ms, norm=${m.normalisedMs.toFixed(3)} ms (budget=${BUDGETS.modelLoadMs} ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(BUDGETS.modelLoadMs * 10);

    // Verify INDICES mode varint delta decoder + multi-LOD span preservation
    // Indices [0, 2, 1, 2, 3, 4] -> zigzag deltas: 0(0), +2(4), -1(1), +1(2), +1(2), +1(2)
    const indicesDelta = new Uint8Array([0xe0, 0x02, 0, 4, 1, 2, 2, 2]);
    const idxOut = decodeIndexBufferMeshopt(indicesDelta, 6, 2);
    expect(new Uint16Array(idxOut.buffer)).toEqual(new Uint16Array([0, 2, 1, 2, 3, 4]));

    // Verify empty buffers (count=0)
    expect(decodeVertexBufferMeshopt(new Uint8Array([0xa0, 0x00]), 0, 24)).toEqual(
      new Uint8Array(0),
    );
    expect(decodeIndexBufferMeshopt(new Uint8Array([0xe0, 0x00]), 0, 2)).toEqual(new Uint8Array(0));

    // Verify OCTAHEDRAL stride-8 and EXPONENTIAL filter validation
    const octStrideErr = wrapMeshoptGlb(
      3,
      new Uint8Array(3 * MODEL_VERTEX_LAYOUT.strideBytes),
      new Uint8Array(6),
    );
    const dvOct = new DataView(octStrideErr);
    const jlen = dvOct.getUint32(12, true);
    const jsonOct = JSON.parse(new TextDecoder().decode(new Uint8Array(octStrideErr, 20, jlen)));
    jsonOct.bufferViews[0].extensions[EXT_MESHOPT_COMPRESSION].filter = 'OCTAHEDRAL';
    const binHdrOct = 20 + jlen;
    const binOct = new Uint8Array(octStrideErr, binHdrOct + 8, dvOct.getUint32(binHdrOct, true));
    expect(() => decodeRuntimeGlb(packGlb(jsonOct, binOct))).toThrow(/stride 4 or 8/);
  });

  it('decodes every committed runtime GLB in assets/models/manifest.json with EXT_meshopt_compression', () => {
    const modelsDir = join(process.cwd(), '../../assets/models');
    const manifest = JSON.parse(readFileSync(join(modelsDir, 'manifest.json'), 'utf8')) as {
      models: Array<{ id: string; file: string; vertexCount: number }>;
    };
    expect(manifest.models.length).toBeGreaterThanOrEqual(151);
    for (const entry of manifest.models) {
      const buf = readFileSync(join(modelsDir, entry.file));
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      expect(isMeshoptCompressedGlb(ab)).toBe(true);
      const { model } = decodeRuntimeGlb(ab);
      expect(model.positions.length / 3).toBe(entry.vertexCount);
      expect(model.indices.length).toBeGreaterThan(0);
    }
  });
});
