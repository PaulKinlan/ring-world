// Mesh interleaving, GPU mesh upload/lookup, manifest store lifecycle, and radius resolution for ModelPass.
import {
  type DecodedModel,
  MODEL_LOD_COUNT,
  MODEL_VERTEX_LAYOUT,
  type ModelId,
  type ModelManifest,
} from '@arcward/core';
import {
  GPU_BUF_COPY_DST,
  GPU_BUF_INDEX,
  GPU_BUF_VERTEX,
  type GpuMesh,
  MAX_MODELS,
  type ModelManifestOptions,
  type ModelSource,
  resolveLodRange,
} from './pass-shared.ts';
import {
  createModelStore,
  type FetchModelBytes,
  type GpuModelBuffers,
  type ModelStore,
} from './store.ts';

export interface ModelMeshState {
  device: GPUDevice | null;
  getModel: ModelSource | null;
  manifest: ModelManifest | null;
  manifestOpts: ModelManifestOptions | null;
  store: ModelStore | null;
  readonly retryAt: Float64Array;
  readonly failures: Uint8Array;
  readonly radius: Float32Array;
  readonly radiusKnown: Uint8Array;
  readonly wasmRadii: Float32Array;
  readonly meshes: Map<DecodedModel, GpuMesh>;
  meshBytes: number;
}

/** Creates the mutable mesh/manifest/radius lookup state owned by a ModelPass instance. */
export function createModelMeshState(getModel: ModelSource | null): ModelMeshState {
  return {
    device: null,
    getModel,
    manifest: null,
    manifestOpts: null,
    store: null,
    retryAt: new Float64Array(MAX_MODELS),
    failures: new Uint8Array(MAX_MODELS),
    radius: new Float32Array(MAX_MODELS),
    radiusKnown: new Uint8Array(MAX_MODELS),
    wasmRadii: new Float32Array(MAX_MODELS).fill(-1),
    meshes: new Map<DecodedModel, GpuMesh>(),
    meshBytes: 0,
  };
}

/** Interleaves a decoded model into MODEL_VERTEX_LAYOUT. Runs once per model, at upload. */
export function interleaveModelVertices(m: DecodedModel): ArrayBuffer {
  const stride = MODEL_VERTEX_LAYOUT.strideBytes;
  const count = Math.floor(m.positions.length / 3);
  const buf = new ArrayBuffer(count * stride);
  const f32 = new Float32Array(buf);
  const i16 = new Int16Array(buf);
  const u16 = new Uint16Array(buf);
  const u8 = new Uint8Array(buf);
  for (let v = 0; v < count; v++) {
    const o = v * stride;
    f32[o / 4] = m.positions[v * 3] as number;
    f32[o / 4 + 1] = m.positions[v * 3 + 1] as number;
    f32[o / 4 + 2] = m.positions[v * 3 + 2] as number;
    i16[(o + 12) / 2] = m.normalsOct[v * 2] ?? 0;
    i16[(o + 12) / 2 + 1] = m.normalsOct[v * 2 + 1] ?? 0;
    u16[(o + 16) / 2] = m.uvs[v * 2] ?? 0;
    u16[(o + 16) / 2 + 1] = m.uvs[v * 2 + 1] ?? 0;
    for (let k = 0; k < 4; k++) u8[o + 20 + k] = m.masks[v * 4 + k] ?? 0;
  }
  return buf;
}

/** Rebuilds the VRAM-capped `ModelStore` whenever manifest, options, or device changes. */
export function rebuildModelStore(state: ModelMeshState): void {
  state.store?.destroy();
  state.store = null;
  state.retryAt.fill(0);
  state.failures.fill(0);
  state.radiusKnown.fill(0);
  state.wasmRadii.fill(-1);
  const device = state.device;
  const manifest = state.manifest;
  if (!device || !manifest) return;
  const baseUrl = state.manifestOpts?.baseUrl ?? '/assets/models/';
  const fetchBytes: FetchModelBytes =
    state.manifestOpts?.fetchBytes ??
    (async (file) => {
      const res = await fetch(`${baseUrl}${file}`);
      if (!res.ok) throw new Error(`model fetch ${res.status}: ${baseUrl}${file}`);
      return res.arrayBuffer();
    });
  state.store = createModelStore(device, manifest, fetchBytes, {
    maxBytes: state.manifestOpts?.maxBytes,
  });
}

/** Releases all uploaded meshes, store buffers, and cached radius flags. */
export function destroyModelMeshResources(state: ModelMeshState): void {
  for (const mesh of state.meshes.values()) {
    mesh.vertexBuffer.destroy();
    mesh.indexBuffer.destroy();
  }
  state.meshes.clear();
  state.meshBytes = 0;
  state.store?.destroy();
  state.store = null;
  state.retryAt.fill(0);
  state.failures.fill(0);
  state.radiusKnown.fill(0);
  state.wasmRadii.fill(-1);
}

const RETRY_DELAYS_MS = [1000, 2000, 4000];

/** All LODs share one GLB. Retry only on demand; Infinity means pending or exhausted. */
function requestMissing(state: ModelMeshState, store: ModelStore, m: number, id: ModelId): void {
  const due = state.retryAt[m];
  if (due === undefined || due === Infinity || (due > 0 && performance.now() < due)) return;
  state.retryAt[m] = Infinity;
  void store.request(id, 0).then((buf) => {
    if (state.store !== store) return;
    if (buf) {
      // A later miss after LRU eviction starts a fresh attempt without resetting other models.
      state.failures[m] = 0;
      state.retryAt[m] = 0;
      return;
    }
    const failures = state.failures[m] as number;
    const delay = RETRY_DELAYS_MS[failures];
    if (delay === undefined) return;
    state.failures[m] = failures + 1;
    state.retryAt[m] = performance.now() + delay;
  });
}

/** Bounding radius of model `m` in metres, from whichever level is loaded; 0 if none. */
export function resolveModelRadius(state: ModelMeshState, m: number): number {
  if (state.radiusKnown[m] === 1) return state.radius[m] as number;
  const getModel = state.getModel;
  if (getModel) {
    for (let lod = MODEL_LOD_COUNT - 1; lod >= 0; lod--) {
      const model = getModel(m, lod);
      if (model) {
        state.radius[m] = model.boundsM.radius;
        state.radiusKnown[m] = 1;
        state.wasmRadii[m] =
          Number.isFinite(model.boundsM.radius) && model.boundsM.radius > 0
            ? model.boundsM.radius
            : 0;
        return model.boundsM.radius;
      }
    }
    return 0;
  }
  const store = state.store;
  if (store) {
    const entry = state.manifest?.models[m];
    if (!entry) return 0;
    for (let lod = MODEL_LOD_COUNT - 1; lod >= 0; lod--) {
      const buf = store.get(entry.id, lod);
      if (buf) {
        state.radius[m] = buf.boundsM.radius;
        state.radiusKnown[m] = 1;
        state.wasmRadii[m] =
          Number.isFinite(buf.boundsM.radius) && buf.boundsM.radius > 0 ? buf.boundsM.radius : 0;
        return buf.boundsM.radius;
      }
    }
    requestMissing(state, store, m, entry.id);
  }
  return 0;
}

/** Returns true when model `m` has at least one resident LOD mesh suitable for shadow casting. */
export function hasDrawableShadowMesh(state: ModelMeshState, m: number): boolean {
  const getModel = state.getModel;
  if (getModel) {
    for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
      const model = getModel(m, lod);
      if (model && resolveLodRange(model, lod)) return true;
    }
    return false;
  }
  const store = state.store;
  const entry = state.manifest?.models[m];
  if (!store || !entry) return false;
  for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
    const buf = store.get(entry.id, lod);
    if (buf && buf.indexCount > 0) return true;
  }
  requestMissing(state, store, m, entry.id);
  return false;
}

/** Resident store GPU buffers for `(m, lod)`, else nearest loaded level (coarser first). */
export function storeBuffersFor(
  state: ModelMeshState,
  m: number,
  lod: number,
): GpuModelBuffers | null {
  const store = state.store;
  const entry = state.manifest?.models[m];
  if (!store || !entry) return null;
  let buf = store.get(entry.id, lod);
  if (!buf) {
    for (let k = 1; k < MODEL_LOD_COUNT && !buf; k++) {
      if (lod + k < MODEL_LOD_COUNT) buf = store.get(entry.id, lod + k);
      if (!buf && lod - k >= 0) buf = store.get(entry.id, lod - k);
    }
  }
  if (!buf) {
    requestMissing(state, store, m, entry.id);
    return null;
  }
  return buf;
}

/** The GPU mesh for `(m, lod)`: the requested level, else the nearest loaded (coarser first). */
export function meshFor(state: ModelMeshState, m: number, lod: number): GpuMesh | null {
  const getModel = state.getModel;
  if (!getModel) return null;
  let model = getModel(m, lod);
  if (!model) {
    for (let k = 1; k < MODEL_LOD_COUNT && !model; k++) {
      if (lod + k < MODEL_LOD_COUNT) model = getModel(m, lod + k);
      if (!model && lod - k >= 0) model = getModel(m, lod - k);
    }
  }
  if (!model) return null;
  let mesh: GpuMesh | null | undefined = state.meshes.get(model);
  if (!mesh) {
    mesh = uploadModelMesh(state, model);
    if (!mesh) return null;
  }
  return mesh;
}

function uploadModelMesh(state: ModelMeshState, model: DecodedModel): GpuMesh | null {
  const device = state.device;
  if (!device) return null;
  let vertexBuffer: GPUBuffer | null = null;
  let indexBuffer: GPUBuffer | null = null;
  try {
    const vertices = interleaveModelVertices(model);
    vertexBuffer = device.createBuffer({
      label: 'models.vertices',
      size: Math.max(4, vertices.byteLength),
      usage: GPU_BUF_VERTEX | GPU_BUF_COPY_DST,
    });
    device.queue.writeBuffer(vertexBuffer, 0, vertices);
    const idx = model.indices;
    const indexFormat: GPUIndexFormat = idx instanceof Uint16Array ? 'uint16' : 'uint32';
    // writeBuffer sizes must be multiples of 4: pad uint16 data.
    const indexBytes = (idx.byteLength + 3) & ~3;
    indexBuffer = device.createBuffer({
      label: 'models.indices',
      size: Math.max(4, indexBytes),
      usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
    });
    if (indexBytes === idx.byteLength) {
      device.queue.writeBuffer(indexBuffer, 0, idx.buffer, idx.byteOffset, idx.byteLength);
    } else {
      const padded = new Uint8Array(indexBytes);
      padded.set(new Uint8Array(idx.buffer, idx.byteOffset, idx.byteLength));
      device.queue.writeBuffer(indexBuffer, 0, padded);
    }
    const mesh: GpuMesh = {
      vertexBuffer,
      indexBuffer,
      indexFormat,
      model,
      bytes: vertexBuffer.size + indexBuffer.size,
    };
    state.meshes.set(model, mesh);
    state.meshBytes += mesh.bytes;
    return mesh;
  } catch (err) {
    indexBuffer?.destroy();
    vertexBuffer?.destroy();
    throw err;
  }
}
