// Byte-capped GPU model store for the render worker (#1100, docs/tasks/render-model-reader.md).
// Deduplicates concurrent fetches, uploads MODEL_VERTEX_LAYOUT (24 bytes/vertex) zero-copy when
// already interleaved (or packs tightly separated streams), evicts least-recently-used models
// within BUDGETS.modelsVramMb, releases everything on device loss or destroy(), and keeps
// get(id, lod) strictly allocation-free.
import {
  BUDGETS,
  type DecodedModel,
  MODEL_VERTEX_LAYOUT,
  type ModelBounds,
  type ModelEntry,
  type ModelId,
  type ModelLodRange,
  type ModelManifest,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { readModelGlbWithLayout } from './glb.ts';

const GPU_BUF_COPY_DST =
  typeof GPUBufferUsage !== 'undefined' && typeof GPUBufferUsage.COPY_DST === 'number'
    ? GPUBufferUsage.COPY_DST
    : 0x0008;
const GPU_BUF_INDEX =
  typeof GPUBufferUsage !== 'undefined' && typeof GPUBufferUsage.INDEX === 'number'
    ? GPUBufferUsage.INDEX
    : 0x0010;
const GPU_BUF_VERTEX =
  typeof GPUBufferUsage !== 'undefined' && typeof GPUBufferUsage.VERTEX === 'number'
    ? GPUBufferUsage.VERTEX
    : 0x0020;

export type FetchModelBytes = (file: string, entry: ModelEntry) => Promise<ArrayBuffer>;

export interface ModelStoreOptions {
  /** Maximum resident GPU bytes across all loaded models (default: `BUDGETS.modelsVramMb * 1 MiB`). */
  readonly maxBytes?: number;
}

export interface GpuModelBuffers {
  readonly id: ModelId;
  readonly lod: number;
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly indexFormat: GPUIndexFormat;
  readonly vertexCount: number;
  readonly firstIndex: number;
  readonly indexCount: number;
  readonly lods: readonly ModelLodRange[];
  readonly boundsM: ModelBounds;
  /** Total GPU bytes held by this model's vertex + index buffers. */
  readonly bytes: number;
}

export interface ModelStoreStats {
  readonly residentModels: number;
  readonly residentBytes: number;
  readonly maxBytes: number;
  readonly evictions: number;
  readonly inFlight: number;
}

export interface ModelStore {
  /** Starts fetching and uploading `id` if not resident; returns the LOD buffers or `undefined`. */
  request(id: ModelId, lod: number): Promise<GpuModelBuffers | undefined>;
  /** Returns resident GPU buffers for `(id, lod)` or `undefined` while loading. Zero allocations. */
  get(id: ModelId, lod: number): GpuModelBuffers | undefined;
  readonly stats: ModelStoreStats;
  /** Destroys every resident GPU buffer and cancels future in-flight uploads. */
  destroy(): void;
}

interface ResidentModel {
  readonly id: ModelId;
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly bytes: number;
  readonly lodViews: readonly GpuModelBuffers[];
  lastUsed: number;
}

const MIB = 1024 * 1024;
const DEFAULT_MAX_BYTES = BUDGETS.modelsVramMb * MIB;

function align4(n: number): number {
  return (n + 3) & ~3;
}

function packInterleavedVertices(model: DecodedModel): Uint8Array<ArrayBuffer> {
  const vertexCount = model.positions.length / 3;
  const stride = MODEL_VERTEX_LAYOUT.strideBytes;
  const out = new ArrayBuffer(vertexCount * stride);
  const dv = new DataView(out);
  const u8 = new Uint8Array(out);
  const pos = model.positions;
  const nrm = model.normalsOct;
  const uv = model.uvs;
  const masks = model.masks;

  for (let i = 0; i < vertexCount; i++) {
    const base = i * stride;
    const p3 = i * 3;
    const p2 = i * 2;
    const p4 = i * 4;
    dv.setFloat32(base, pos[p3] as number, true);
    dv.setFloat32(base + 4, pos[p3 + 1] as number, true);
    dv.setFloat32(base + 8, pos[p3 + 2] as number, true);
    dv.setInt16(base + 12, nrm[p2] as number, true);
    dv.setInt16(base + 14, nrm[p2 + 1] as number, true);
    dv.setUint16(base + 16, uv[p2] as number, true);
    dv.setUint16(base + 18, uv[p2 + 1] as number, true);
    u8[base + 20] = masks[p4] as number;
    u8[base + 21] = masks[p4 + 1] as number;
    u8[base + 22] = masks[p4 + 2] as number;
    u8[base + 23] = masks[p4 + 3] as number;
  }
  return u8;
}

function padIndexBytes(indices: Uint16Array | Uint32Array): Uint8Array<ArrayBuffer> {
  const rawBytes = indices.byteLength;
  const aligned = align4(rawBytes);
  if (aligned === rawBytes && indices.buffer instanceof ArrayBuffer) {
    return new Uint8Array(indices.buffer, indices.byteOffset, rawBytes);
  }
  const padded = new Uint8Array(aligned);
  padded.set(new Uint8Array(indices.buffer, indices.byteOffset, rawBytes));
  return padded;
}

function destroySafe(buf: GPUBuffer | null): void {
  if (!buf) return;
  try {
    buf.destroy();
  } catch {
    // Device may already be lost.
  }
}

export function createModelStore(
  device: GPUDevice,
  manifest: ModelManifest,
  fetchBytes: FetchModelBytes,
  opts: ModelStoreOptions = {},
): ModelStore {
  const maxBytes =
    opts.maxBytes !== undefined && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0
      ? Math.floor(opts.maxBytes)
      : DEFAULT_MAX_BYTES;

  const entries = new Map<ModelId, ModelEntry>();
  for (let i = 0; i < manifest.models.length; i++) {
    const entry = manifest.models[i];
    if (entry) entries.set(entry.id, entry);
  }

  const resident = new Map<ModelId, ResidentModel>();
  const inFlight = new Map<ModelId, Promise<ResidentModel | undefined>>();
  const loadHist = obs.hist('render.models.load');

  let residentBytes = 0;
  let evictions = 0;
  let useClock = 0;
  let gen = 0;
  let destroyed = false;

  const publishVram = (): void => {
    obs.gauge('models.vram', residentBytes);
  };

  const releaseAll = (): void => {
    destroyed = true;
    gen++;
    for (const rec of resident.values()) {
      destroySafe(rec.vertexBuffer);
      destroySafe(rec.indexBuffer);
    }
    resident.clear();
    inFlight.clear();
    residentBytes = 0;
    publishVram();
  };

  if (device.lost && typeof device.lost.then === 'function') {
    device.lost.then(
      () => releaseAll(),
      () => releaseAll(),
    );
  }

  const evictLruUntilFits = (neededBytes: number): boolean => {
    if (neededBytes > maxBytes) return false;
    while (residentBytes + neededBytes > maxBytes && resident.size > 0) {
      let oldest: ResidentModel | null = null;
      for (const rec of resident.values()) {
        if (oldest === null || rec.lastUsed < oldest.lastUsed) {
          oldest = rec;
        }
      }
      if (!oldest) break;
      resident.delete(oldest.id);
      residentBytes = Math.max(0, residentBytes - oldest.bytes);
      destroySafe(oldest.vertexBuffer);
      destroySafe(oldest.indexBuffer);
      evictions++;
    }
    return residentBytes + neededBytes <= maxBytes;
  };

  const uploadDecoded = (
    id: ModelId,
    decoded: DecodedModel,
    interleavedVertexBytes: Uint8Array<ArrayBuffer> | null,
  ): ResidentModel | undefined => {
    const vertexCount = decoded.positions.length / 3;
    const vertexBytes = vertexCount * MODEL_VERTEX_LAYOUT.strideBytes;
    const indexBytes = align4(decoded.indices.byteLength);
    const totalBytes = vertexBytes + indexBytes;
    if (totalBytes === 0 || !evictLruUntilFits(totalBytes)) {
      return undefined;
    }

    const vertexSrc = interleavedVertexBytes ?? packInterleavedVertices(decoded);
    const indexSrc = padIndexBytes(decoded.indices);
    const indexFormat: GPUIndexFormat =
      decoded.indices instanceof Uint32Array ? 'uint32' : 'uint16';

    let vertexBuffer: GPUBuffer | null = null;
    let indexBuffer: GPUBuffer | null = null;
    try {
      vertexBuffer = device.createBuffer({
        label: `models.vertex.${id}`,
        size: vertexBytes,
        usage: GPU_BUF_VERTEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, vertexSrc);

      indexBuffer = device.createBuffer({
        label: `models.index.${id}`,
        size: indexBytes,
        usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(indexBuffer, 0, indexSrc);
    } catch (err) {
      destroySafe(vertexBuffer);
      destroySafe(indexBuffer);
      throw err;
    }

    const lodViews: GpuModelBuffers[] = decoded.lods.map((range, lodIdx) => ({
      id,
      lod: lodIdx,
      vertexBuffer: vertexBuffer as GPUBuffer,
      indexBuffer: indexBuffer as GPUBuffer,
      indexFormat,
      vertexCount,
      firstIndex: range.firstIndex,
      indexCount: range.indexCount,
      lods: decoded.lods,
      boundsM: decoded.boundsM,
      bytes: totalBytes,
    }));

    const rec: ResidentModel = {
      id,
      vertexBuffer,
      indexBuffer,
      bytes: totalBytes,
      lodViews,
      lastUsed: ++useClock,
    };
    resident.set(id, rec);
    residentBytes += totalBytes;
    publishVram();
    return rec;
  };

  const loadModel = (entry: ModelEntry): Promise<ResidentModel | undefined> => {
    const existing = inFlight.get(entry.id);
    if (existing) return existing;

    const myGen = gen;
    let promise: Promise<ResidentModel | undefined> | null = null;
    const next = (async (): Promise<ResidentModel | undefined> => {
      try {
        const raw = await fetchBytes(entry.file, entry);
        if (destroyed || myGen !== gen) return undefined;
        const t0 = performance.now();
        const { model, interleavedVertexBytes } = readModelGlbWithLayout(raw);
        if (destroyed || myGen !== gen) return undefined;
        const rec = uploadDecoded(entry.id, model, interleavedVertexBytes);
        loadHist.add(performance.now() - t0);
        return rec;
      } catch (err) {
        if (!destroyed && myGen === gen) {
          obs.error(err, { kind: 'render.models.load', id: entry.id });
        }
        return undefined;
      } finally {
        if (promise && inFlight.get(entry.id) === promise) {
          inFlight.delete(entry.id);
        }
      }
    })();
    promise = next;
    inFlight.set(entry.id, next);
    return next;
  };

  const pickLod = (rec: ResidentModel | undefined, lod: number): GpuModelBuffers | undefined => {
    if (!rec || !Number.isInteger(lod) || lod < 0 || lod >= rec.lodViews.length) {
      return undefined;
    }
    rec.lastUsed = ++useClock;
    return rec.lodViews[lod];
  };

  return {
    async request(id: ModelId, lod: number): Promise<GpuModelBuffers | undefined> {
      if (destroyed || !Number.isInteger(lod) || lod < 0) return undefined;
      const existing = resident.get(id);
      if (existing) return pickLod(existing, lod);
      const entry = entries.get(id);
      if (!entry) return undefined;
      const loaded = await loadModel(entry);
      if (destroyed) return undefined;
      return pickLod(loaded, lod);
    },

    get(id: ModelId, lod: number): GpuModelBuffers | undefined {
      if (destroyed || !Number.isInteger(lod) || lod < 0) return undefined;
      const rec = resident.get(id);
      if (rec === undefined || lod >= rec.lodViews.length) return undefined;
      rec.lastUsed = ++useClock;
      return rec.lodViews[lod];
    },

    get stats(): ModelStoreStats {
      return {
        residentModels: resident.size,
        residentBytes,
        maxBytes,
        evictions,
        inFlight: inFlight.size,
      };
    },

    destroy(): void {
      if (destroyed) return;
      releaseAll();
    },
  };
}
