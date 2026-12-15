import { MODEL_MANIFEST_VERSION, MODEL_VERTEX_LAYOUT, type ModelManifest } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createModelStore } from './store.ts';

function align4(n: number): number {
  return (n + 3) & ~3;
}

function makeTestGlb(vertexCount: number, triCount: number, matId = 0): ArrayBuffer {
  const positions = new Float32Array(vertexCount * 3);
  const normalsOct = new Int16Array(vertexCount * 2);
  const uvs = new Uint16Array(vertexCount * 2);
  const masks = new Uint8Array(vertexCount * 4);
  for (let i = 0; i < vertexCount; i++) {
    positions[i * 3] = i * 0.5;
    positions[i * 3 + 1] = 1;
    positions[i * 3 + 2] = 0;
    normalsOct[i * 2] = 1024;
    normalsOct[i * 2 + 1] = -2048;
    uvs[i * 2] = 1000 + i;
    uvs[i * 2 + 1] = 2000 + i;
    masks[i * 4] = matId;
    masks[i * 4 + 1] = 210;
    masks[i * 4 + 2] = 45;
    masks[i * 4 + 3] = 0;
  }
  const indices = new Uint16Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    indices[t * 3] = 0;
    indices[t * 3 + 1] = Math.min(1, vertexCount - 1);
    indices[t * 3 + 2] = Math.min(2, vertexCount - 1);
  }
  const lods = [
    { firstIndex: 0, indexCount: triCount * 3 },
    { firstIndex: 0, indexCount: Math.max(3, Math.floor(triCount / 2) * 3) },
  ];

  const pOff = 0;
  const nOff = align4(positions.byteLength);
  const uOff = align4(nOff + normalsOct.byteLength);
  const mOff = align4(uOff + uvs.byteLength);
  const iOff = align4(mOff + masks.byteLength);
  const binLen = align4(iOff + indices.byteLength);
  const bin = new Uint8Array(binLen);
  bin.set(new Uint8Array(positions.buffer), pOff);
  bin.set(new Uint8Array(normalsOct.buffer), nOff);
  bin.set(new Uint8Array(uvs.buffer), uOff);
  bin.set(masks, mOff);
  bin.set(new Uint8Array(indices.buffer), iOff);

  const jsonObj = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: binLen }],
    bufferViews: [
      { buffer: 0, byteOffset: pOff, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: nOff, byteLength: normalsOct.byteLength },
      { buffer: 0, byteOffset: uOff, byteLength: uvs.byteLength },
      { buffer: 0, byteOffset: mOff, byteLength: masks.byteLength },
      { buffer: 0, byteOffset: iOff, byteLength: indices.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: 'VEC3' },
      { bufferView: 1, componentType: 5122, normalized: true, count: vertexCount, type: 'VEC2' },
      { bufferView: 2, componentType: 5123, normalized: true, count: vertexCount, type: 'VEC2' },
      { bufferView: 3, componentType: 5121, normalized: true, count: vertexCount, type: 'VEC4' },
      { bufferView: 4, componentType: 5123, count: indices.length, type: 'SCALAR' },
    ],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0, _NORMAL_OCT: 1, TEXCOORD_0: 2, _MASKS: 3 },
            indices: 4,
            mode: 4,
            extras: { lods },
          },
        ],
      },
    ],
  };

  const jsonRaw = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonLen = align4(jsonRaw.byteLength);
  const total = 12 + 8 + jsonLen + 8 + binLen;
  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  u8.set(jsonRaw, 20);
  for (let i = jsonRaw.byteLength; i < jsonLen; i++) u8[20 + i] = 0x20;
  dv.setUint32(20 + jsonLen, binLen, true);
  dv.setUint32(24 + jsonLen, 0x004e4942, true);
  u8.set(bin, 28 + jsonLen);
  return buf;
}

interface FakeBuffer {
  label: string;
  size: number;
  usage: number;
  destroyed: boolean;
  data: Uint8Array | null;
}

function makeFakeDevice(opts?: { failCreateAt?: number }) {
  const buffers: FakeBuffer[] = [];
  let createCalls = 0;
  let triggerLost!: (info: GPUDeviceLostInfo) => void;
  const lost = new Promise<GPUDeviceLostInfo>((res) => {
    triggerLost = res;
  });

  const device = {
    lost,
    createBuffer: vi.fn((desc: GPUBufferDescriptor) => {
      createCalls++;
      if (opts?.failCreateAt && createCalls === opts.failCreateAt) {
        throw new Error('simulated gpu oom');
      }
      const rec: FakeBuffer = {
        label: desc.label ?? '',
        size: desc.size,
        usage: desc.usage,
        destroyed: false,
        data: null,
      };
      buffers.push(rec);
      return {
        size: desc.size,
        destroy() {
          rec.destroyed = true;
        },
        __rec: rec,
      } as unknown as GPUBuffer;
    }),
    queue: {
      writeBuffer: vi.fn((buf: GPUBuffer, offset: number, src: ArrayBufferView | ArrayBuffer) => {
        const rec = (buf as unknown as { __rec: FakeBuffer }).__rec;
        const srcBytes =
          src instanceof ArrayBuffer
            ? new Uint8Array(src)
            : new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
        const out = new Uint8Array(rec.size);
        out.set(srcBytes, offset);
        rec.data = out;
      }),
    },
  } as unknown as GPUDevice;

  return { device, buffers, triggerLost };
}

function makeManifest(ids: string[]): ModelManifest {
  return {
    version: MODEL_MANIFEST_VERSION,
    models: ids.map((id) => ({
      id,
      kind: 'prop',
      file: `${id}.glb`,
      bytes: 1024,
      vertexCount: 4,
      lods: [
        { firstIndex: 0, indexCount: 6, maxDistanceM: 40 },
        { firstIndex: 0, indexCount: 3, maxDistanceM: 120 },
      ],
      boundsM: { min: [0, 0, 0], max: [2, 1, 0], radius: 2.3 },
      materials: ['stone'],
    })),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('createModelStore (#1100)', () => {
  it('deduplicates double requests, packs interleaved GPU buffers, and returns stable views on get()', async () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, INDEX: 16, COPY_DST: 8 });
    const { device, buffers } = makeFakeDevice();
    const manifest = makeManifest(['pillar']);
    let resolveFetch!: (b: ArrayBuffer) => void;
    const fetchBytes = vi.fn(
      () =>
        new Promise<ArrayBuffer>((res) => {
          resolveFetch = res;
        }),
    );

    const store = createModelStore(device, manifest, fetchBytes);
    expect(store.get('pillar', 0)).toBeUndefined();

    // Two concurrent requests for different LODs of the same model trigger a single fetch.
    const p0 = store.request('pillar', 0);
    const p1 = store.request('pillar', 1);
    expect(fetchBytes).toHaveBeenCalledTimes(1);
    expect(store.get('pillar', 0)).toBeUndefined();

    resolveFetch(makeTestGlb(4, 3, 2));
    const [b0, b1] = await Promise.all([p0, p1]);
    expect(b0).toBeDefined();
    expect(b1).toBeDefined();
    expect(b0?.vertexBuffer).toBe(b1?.vertexBuffer);
    expect(b0?.indexBuffer).toBe(b1?.indexBuffer);
    expect(b0?.indexCount).toBe(9);
    expect(b1?.indexCount).toBe(3);

    // Repeated get() returns the exact same pre-allocated view object (zero allocations).
    expect(store.get('pillar', 0)).toBe(b0);
    expect(store.get('pillar', 1)).toBe(b1);
    expect(store.get('pillar', 9)).toBeUndefined();
    expect(store.get('missing', 0)).toBeUndefined();

    // Verify interleaved vertex buffer matches MODEL_VERTEX_LAYOUT (24 bytes/vertex).
    const vb = buffers.find((b) => b.label.includes('vertex'));
    expect(vb?.size).toBe(4 * MODEL_VERTEX_LAYOUT.strideBytes);
    expect(vb?.data).toBeInstanceOf(Uint8Array);
    if (!vb?.data) return;
    const dv = new DataView(vb.data.buffer);
    expect(dv.getFloat32(0, true)).toBe(0);
    expect(dv.getFloat32(4, true)).toBe(1);
    expect(dv.getInt16(12, true)).toBe(1024);
    expect(dv.getInt16(14, true)).toBe(-2048);
    expect(dv.getUint16(16, true)).toBe(1000);
    expect(dv.getUint16(18, true)).toBe(2000);
    expect(vb?.data?.[20]).toBe(2);
    expect(vb?.data?.[21]).toBe(210);
    expect(vb?.data?.[22]).toBe(45);

    // Odd Uint16 index buffer (9 * 2 = 18 bytes) padded to 4-byte WebGPU alignment (20 bytes).
    const ib = buffers.find((b) => b.label.includes('index'));
    expect(ib?.size).toBe(20);
    expect(store.stats.residentBytes).toBe(4 * 24 + 20);

    store.destroy();
    expect(buffers.every((b) => b.destroyed)).toBe(true);
    expect(store.stats.residentBytes).toBe(0);
    expect(store.get('pillar', 0)).toBeUndefined();
  });

  it('evicts the least-recently-used model when exceeding maxBytes and refreshes recency on get()', async () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, INDEX: 16, COPY_DST: 8 });
    const { device, buffers } = makeFakeDevice();
    const manifest = makeManifest(['a', 'b', 'c']);
    // Each model: 4 verts * 24 B = 96 B + 6 indices * 2 B = 12 B -> 108 B total. Cap = 220 B (holds 2).
    const fetchBytes = vi.fn(async () => makeTestGlb(4, 2));
    const store = createModelStore(device, manifest, fetchBytes, { maxBytes: 220 });

    await store.request('a', 0);
    await store.request('b', 0);
    expect(store.stats.residentModels).toBe(2);
    expect(store.stats.residentBytes).toBe(216);

    // Touch 'a' so 'b' becomes least-recently-used.
    expect(store.get('a', 0)).toBeDefined();

    await store.request('c', 0);
    expect(store.get('a', 0)).toBeDefined();
    expect(store.get('c', 0)).toBeDefined();
    expect(store.get('b', 0)).toBeUndefined();
    expect(store.stats.residentModels).toBe(2);
    expect(store.stats.evictions).toBe(1);
    expect(buffers.filter((b) => b.destroyed)).toHaveLength(2);

    store.destroy();
  });

  it('handles fetch failure, bad glb, GPU OOM cleanup, and retries cleanly without leaking', async () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, INDEX: 16, COPY_DST: 8 });
    const { device, buffers } = makeFakeDevice({ failCreateAt: 2 });
    const manifest = makeManifest(['flaky', 'oom']);
    let attempt = 0;
    const fetchBytes = vi.fn(async (file: string) => {
      if (file === 'flaky.glb') {
        attempt++;
        if (attempt === 1) throw new Error('network down');
        if (attempt === 2) return new ArrayBuffer(4);
      }
      return makeTestGlb(4, 2);
    });

    const store = createModelStore(device, manifest, fetchBytes);
    // 1. Fetch failure -> returns undefined, retryable.
    expect(await store.request('flaky', 0)).toBeUndefined();
    // 2. Malformed GLB -> returns undefined, retryable.
    expect(await store.request('flaky', 0)).toBeUndefined();
    // 3. GPU OOM on indexBuffer creation (2nd createBuffer call) destroys vertexBuffer cleanly.
    expect(await store.request('oom', 0)).toBeUndefined();
    expect(buffers).toHaveLength(1);
    expect(buffers[0]?.destroyed).toBe(true);
    expect(store.stats.residentBytes).toBe(0);

    // 4. Subsequent retry succeeds cleanly.
    const ok = await store.request('flaky', 0);
    expect(ok).toBeDefined();
    expect(store.stats.residentModels).toBe(1);
    store.destroy();
  });

  it('releases every buffer on device loss and discards late-arriving fetches', async () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, INDEX: 16, COPY_DST: 8 });
    const { device, buffers, triggerLost } = makeFakeDevice();
    const manifest = makeManifest(['a', 'b']);
    let resolveB!: (b: ArrayBuffer) => void;
    const fetchBytes = vi.fn((file: string) => {
      if (file === 'a.glb') return Promise.resolve(makeTestGlb(4, 2));
      return new Promise<ArrayBuffer>((res) => {
        resolveB = res;
      });
    });

    const store = createModelStore(device, manifest, fetchBytes);
    await store.request('a', 0);
    const pendingB = store.request('b', 0);
    expect(store.stats.residentModels).toBe(1);

    triggerLost({ reason: 'unknown', message: 'lost' } as GPUDeviceLostInfo);
    await Promise.resolve();
    await Promise.resolve();

    expect(buffers.every((b) => b.destroyed)).toBe(true);
    expect(store.stats.residentBytes).toBe(0);
    expect(store.get('a', 0)).toBeUndefined();

    // Late fetch resolving after device loss must not allocate GPU buffers.
    const countBefore = buffers.length;
    resolveB(makeTestGlb(4, 2));
    expect(await pendingB).toBeUndefined();
    expect(buffers.length).toBe(countBefore);
  });

  it('uploads vertex and index buffers cleanly without global GPUBufferUsage stubs', async () => {
    vi.unstubAllGlobals();
    const { device, buffers } = makeFakeDevice();
    const manifest = makeManifest(['noglobal']);
    const store = createModelStore(device, manifest, async () => makeTestGlb(4, 2));
    const buf = await store.request('noglobal', 0);
    expect(buf).toBeDefined();
    expect(buffers.length).toBe(2);
    expect(buffers[0]?.usage).toBe(0x0020 | 0x0008);
    expect(buffers[1]?.usage).toBe(0x0010 | 0x0008);
    store.destroy();
  });

  it('decodes and uploads EXT_meshopt_compression runtime GLB assets cleanly', async () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, INDEX: 16, COPY_DST: 8 });
    const stride = MODEL_VERTEX_LAYOUT.strideBytes;
    const rawVerts = new Uint8Array(3 * stride);
    const vDv = new DataView(rawVerts.buffer);
    for (let i = 0; i < 3; i++) vDv.setFloat32(i * stride, i * 0.5, true);
    const encVerts = new Uint8Array(2 + rawVerts.byteLength);
    encVerts[0] = 0xa0;
    encVerts[1] = 0x00;
    encVerts.set(rawVerts, 2);
    const encIndices = new Uint8Array([0xe0, 0x02, 0, 2, 2]);
    const binLen = align4(encVerts.byteLength) + align4(encIndices.byteLength);
    const bin = new Uint8Array(binLen);
    bin.set(encVerts, 0);
    bin.set(encIndices, align4(encVerts.byteLength));
    const jsonRaw = new TextEncoder().encode(
      JSON.stringify({
        asset: { version: '2.0' },
        extensionsUsed: ['EXT_meshopt_compression'],
        extensionsRequired: ['EXT_meshopt_compression'],
        buffers: [{ byteLength: binLen }],
        bufferViews: [
          {
            buffer: 0,
            byteOffset: 0,
            byteLength: rawVerts.byteLength,
            byteStride: stride,
            extensions: {
              EXT_meshopt_compression: {
                buffer: 0,
                byteOffset: 0,
                byteLength: encVerts.byteLength,
                byteStride: stride,
                count: 3,
                mode: 'ATTRIBUTES',
                filter: 'NONE',
              },
            },
          },
          {
            buffer: 0,
            byteOffset: 0,
            byteLength: 6,
            extensions: {
              EXT_meshopt_compression: {
                buffer: 0,
                byteOffset: align4(encVerts.byteLength),
                byteLength: encIndices.byteLength,
                byteStride: 2,
                count: 3,
                mode: 'INDICES',
              },
            },
          },
        ],
        accessors: [
          { bufferView: 0, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3' },
          {
            bufferView: 0,
            byteOffset: 12,
            componentType: 5122,
            normalized: true,
            count: 3,
            type: 'VEC2',
          },
          {
            bufferView: 0,
            byteOffset: 16,
            componentType: 5123,
            normalized: true,
            count: 3,
            type: 'VEC2',
          },
          {
            bufferView: 0,
            byteOffset: 20,
            componentType: 5121,
            normalized: true,
            count: 3,
            type: 'VEC4',
          },
          { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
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
      }),
    );
    const jsonLen = align4(jsonRaw.byteLength);
    const total = 12 + 8 + jsonLen + 8 + binLen;
    const glb = new ArrayBuffer(total);
    const dv = new DataView(glb);
    const u8 = new Uint8Array(glb);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, total, true);
    dv.setUint32(12, jsonLen, true);
    dv.setUint32(16, 0x4e4f534a, true);
    u8.set(jsonRaw, 20);
    for (let i = jsonRaw.byteLength; i < jsonLen; i++) u8[20 + i] = 0x20;
    const binHdr = 20 + jsonLen;
    dv.setUint32(binHdr, binLen, true);
    dv.setUint32(binHdr + 4, 0x004e4942, true);
    u8.set(bin, binHdr + 8);

    const { device, buffers } = makeFakeDevice();
    const manifest = makeManifest(['meshopt-model']);
    const store = createModelStore(device, manifest, async () => glb);
    const lod0 = await store.request('meshopt-model', 0);
    expect(lod0).toBeDefined();
    expect(lod0?.vertexCount).toBe(3);
    expect(lod0?.indexCount).toBe(3);
    expect(buffers).toHaveLength(2);
    expect(store.stats.residentModels).toBe(1);
    store.destroy();
  });
});
