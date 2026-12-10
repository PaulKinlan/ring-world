// On-demand procedural tree mesh cache packed into ONE shared vertex buffer and ONE shared
// uint32 index buffer (docs/tasks/render-trees.md).
//
// `SharedMeshAtlas` is pure (unit-tested in Node without WebGPU). `TreeMeshCache` adds WebGPU
// storage (growing dynamically via copyBufferToBuffer) and lazy `genTreeMesh` worker requests.
import {
  type GenJob,
  type GenResult,
  type RingKey,
  TREE_VARIANTS,
  type TreeMesh,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { CancelledError } from '@arcward/transport';
import type { TileJobClient } from '../terrain/stream.ts';
import { interleaveTreeVerticesWasm } from './wasm.ts';

/** Maximum distinct `(species, variant)` entries resident concurrently for a ring. */
export const MAX_TREE_VARIANTS = 64;
/** Interleaved vertex stride: position (3) + normal (3) + attrs (2) = 8 f32 = 32 bytes. */
export const TREE_VERTEX_FLOATS = 8;
export const TREE_VERTEX_STRIDE_BYTES = TREE_VERTEX_FLOATS * 4;
/** Initial capacity of the single shared vertex buffer (65,536 verts = 2 MiB). */
export const INITIAL_SHARED_VERTICES = 65_536;
/** Initial capacity of the single shared uint32 index buffer (262,144 indices = 1 MiB). */
export const INITIAL_SHARED_INDICES = 262_144;

const MESH_JOB_PRIORITY = 25;
const FAILURE_RETRY_MS = 2000;

/** Compact integer key for `(species, variant)`. */
export function treeVariantKey(species: number, variant: number): number {
  return species * TREE_VARIANTS + variant;
}

export interface TreeVariantAllocation {
  readonly slot: number;
  readonly species: number;
  readonly variant: number;
  ready: boolean;
  baseVertex: number;
  vertexCount: number;
  lod0FirstIndex: number;
  lod0IndexCount: number;
  lod1FirstIndex: number;
  lod1IndexCount: number;
  heightM: number;
  radiusM: number;
  boundRadiusM: number;
}

export interface AtlasAllocateResult extends TreeVariantAllocation {
  grewVertices: boolean;
  grewIndices: boolean;
  prevVertexCapacity: number;
  prevIndexCapacity: number;
}

function nextPow2AtLeast(current: number, needed: number): number {
  let cap = Math.max(1, current);
  while (cap < needed) cap *= 2;
  return cap;
}

/**
 * Pure append-only sub-allocator tracking every loaded `(species, variant)` inside one shared
 * interleaved vertex array and one shared uint32 index array. Reset atomically on ring change.
 */
export class SharedMeshAtlas {
  readonly #byKey = new Map<number, number>();
  readonly #slots: TreeVariantAllocation[] = [];
  #vertexCapacity: number;
  #indexCapacity: number;
  #usedVertices = 0;
  #usedIndices = 0;

  constructor(initialVertices = INITIAL_SHARED_VERTICES, initialIndices = INITIAL_SHARED_INDICES) {
    this.#vertexCapacity = Math.max(1, initialVertices);
    this.#indexCapacity = Math.max(1, initialIndices);
  }

  get slotCount(): number {
    return this.#slots.length;
  }

  get vertexCapacity(): number {
    return this.#vertexCapacity;
  }

  get indexCapacity(): number {
    return this.#indexCapacity;
  }

  get usedVertices(): number {
    return this.#usedVertices;
  }

  get usedIndices(): number {
    return this.#usedIndices;
  }

  get slots(): readonly TreeVariantAllocation[] {
    return this.#slots;
  }

  getSlotIndex(species: number, variant: number): number {
    return this.#byKey.get(treeVariantKey(species, variant)) ?? -1;
  }

  getSlot(slot: number): TreeVariantAllocation | undefined {
    return this.#slots[slot];
  }

  /** Returns the existing compact slot for `(species, variant)`, or reserves a new one (`-1` if full). */
  reserveSlot(species: number, variant: number): number {
    const key = treeVariantKey(species, variant);
    const existing = this.#byKey.get(key);
    if (existing !== undefined) return existing;
    if (this.#slots.length >= MAX_TREE_VARIANTS) return -1;
    const slot = this.#slots.length;
    this.#slots.push({
      slot,
      species,
      variant,
      ready: false,
      baseVertex: 0,
      vertexCount: 0,
      lod0FirstIndex: 0,
      lod0IndexCount: 0,
      lod1FirstIndex: 0,
      lod1IndexCount: 0,
      heightM: 1,
      radiusM: 0.5,
      boundRadiusM: Math.hypot(0.5, 0.5) * 1.04,
    });
    this.#byKey.set(key, slot);
    return slot;
  }

  /** Records vertex and index offsets for `mesh` in `slot`, expanding capacities if needed. */
  allocate(slot: number, mesh: TreeMesh): AtlasAllocateResult {
    const entry = this.#slots[slot];
    if (!entry) {
      throw new RangeError(`invalid tree mesh slot ${slot}`);
    }
    const vertexCount = Math.floor(mesh.positions.length / 3);
    const indexCount = mesh.indices.length;
    const prevVertexCapacity = this.#vertexCapacity;
    const prevIndexCapacity = this.#indexCapacity;

    const baseVertex = this.#usedVertices;
    const baseIndex = this.#usedIndices;
    this.#usedVertices += vertexCount;
    this.#usedIndices += indexCount;

    let grewVertices = false;
    let grewIndices = false;
    if (this.#usedVertices > this.#vertexCapacity) {
      this.#vertexCapacity = nextPow2AtLeast(this.#vertexCapacity, this.#usedVertices);
      grewVertices = true;
    }
    if (this.#usedIndices > this.#indexCapacity) {
      this.#indexCapacity = nextPow2AtLeast(this.#indexCapacity, this.#usedIndices);
      grewIndices = true;
    }

    const lod0 = mesh.lods[0];
    const lod1 = mesh.lods[1];
    const heightM = Math.max(0.1, mesh.heightM);
    const radiusM = Math.max(0.1, mesh.radiusM);

    entry.ready = true;
    entry.baseVertex = baseVertex;
    entry.vertexCount = vertexCount;
    entry.lod0FirstIndex = baseIndex + lod0.first;
    entry.lod0IndexCount = lod0.count;
    entry.lod1FirstIndex = baseIndex + lod1.first;
    entry.lod1IndexCount = lod1.count;
    entry.heightM = heightM;
    entry.radiusM = radiusM;
    entry.boundRadiusM = Math.hypot(radiusM, heightM * 0.5) * 1.04;

    return {
      ...entry,
      grewVertices,
      grewIndices,
      prevVertexCapacity,
      prevIndexCapacity,
    };
  }

  clear(): void {
    this.#byKey.clear();
    this.#slots.length = 0;
    this.#usedVertices = 0;
    this.#usedIndices = 0;
  }
}

/** Interleaves parallel position/normal/attr arrays from `TreeMesh` into `[px,py,pz,nx,ny,nz,ax,ay]`. */
export function interleaveTreeVertices(mesh: TreeMesh, out: Float32Array): number {
  const vertexCount = Math.floor(mesh.positions.length / 3);
  if (vertexCount <= 0) return 0;
  const wasmWritten = interleaveTreeVerticesWasm(mesh, vertexCount, out);
  if (wasmWritten >= 0) return wasmWritten;
  return interleaveTreeVerticesTs(mesh, out);
}

/** Pure TypeScript reference implementation / fallback (`workerd` / CSP-safe). */
export function interleaveTreeVerticesTs(mesh: TreeMesh, out: Float32Array): number {
  const vertexCount = Math.floor(mesh.positions.length / 3);
  const pos = mesh.positions;
  const norm = mesh.normals;
  const attrs = mesh.attrs;
  for (let i = 0; i < vertexCount; i++) {
    const p3 = i * 3;
    const a2 = i * 2;
    const o = i * TREE_VERTEX_FLOATS;
    out[o] = pos[p3] ?? 0;
    out[o + 1] = pos[p3 + 1] ?? 0;
    out[o + 2] = pos[p3 + 2] ?? 0;
    out[o + 3] = norm[p3] ?? 0;
    out[o + 4] = norm[p3 + 1] ?? 1;
    out[o + 5] = norm[p3 + 2] ?? 0;
    out[o + 6] = attrs[a2] ?? 0;
    out[o + 7] = attrs[a2 + 1] ?? 0;
  }
  return vertexCount;
}

interface PendingMeshJob {
  id: number;
  slot: number;
  ringKey: RingKey;
  cancelled: boolean;
}

interface QueuedMeshUpload {
  slot: number;
  mesh: TreeMesh;
}

interface RetiredBuffer {
  encoder: GPUCommandEncoder;
  buffer: GPUBuffer;
}

/** GPU-backed cache owning one shared vertex GPUBuffer and one shared uint32 index GPUBuffer. */
export class TreeMeshCache {
  readonly atlas = new SharedMeshAtlas();
  readonly #device: GPUDevice;
  #pool: TileJobClient | null;
  #vertexBuffer: GPUBuffer;
  #indexBuffer: GPUBuffer;
  readonly #retiredBuffers: RetiredBuffer[] = [];
  #vertexScratch = new Float32Array(8192 * TREE_VERTEX_FLOATS);
  readonly #inFlight = new Map<number, PendingMeshJob>();
  readonly #pendingUploads: QueuedMeshUpload[] = [];
  readonly #failedUntil = new Map<number, number>();
  #ringKey: RingKey = '';
  #epoch = 0;
  #loadedCount = 0;

  constructor(device: GPUDevice, pool: TileJobClient | null, ringKey: RingKey) {
    const bufVertex = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : 0x0020;
    const bufIndex = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
    const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
    const bufCopySrc = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x0004;
    this.#device = device;
    this.#pool = pool;
    this.#ringKey = ringKey;
    this.#vertexBuffer = device.createBuffer({
      label: 'trees shared vertices',
      size: this.atlas.vertexCapacity * TREE_VERTEX_STRIDE_BYTES,
      usage: bufVertex | bufCopyDst | bufCopySrc,
    });
    this.#indexBuffer = device.createBuffer({
      label: 'trees shared indices',
      size: this.atlas.indexCapacity * 4,
      usage: bufIndex | bufCopyDst | bufCopySrc,
    });
  }

  get vertexBuffer(): GPUBuffer {
    return this.#vertexBuffer;
  }

  get indexBuffer(): GPUBuffer {
    return this.#indexBuffer;
  }

  get loadedCount(): number {
    return this.#loadedCount;
  }

  get byteLength(): number {
    return this.atlas.vertexCapacity * TREE_VERTEX_STRIDE_BYTES + this.atlas.indexCapacity * 4;
  }

  get inFlightCount(): number {
    return this.#inFlight.size;
  }

  setJobClient(pool: TileJobClient | null): void {
    if (pool === this.#pool) return;
    this.#cancelInFlight();
    this.#pool = pool;
    // Re-request any reserved slots whose mesh has not yet arrived.
    for (const s of this.atlas.slots) {
      if (!s.ready) this.#requestSlot(s.slot, s.species, s.variant);
    }
  }

  /** Drops all slots and queued mesh jobs when switching rings (reuses allocated GPU buffers). */
  reset(nextRingKey: RingKey): void {
    this.#ringKey = nextRingKey;
    this.#cancelInFlight();
    this.#pendingUploads.length = 0;
    this.#failedUntil.clear();
    this.atlas.clear();
    this.#loadedCount = 0;
  }

  /**
   * Resolves a compact slot `[0, MAX_TREE_VARIANTS)` for `(species, variant)`, submitting a
   * `genTreeMesh` job on the first encounter.
   */
  ensureVariant(species: number, variant: number): number {
    const slot = this.atlas.reserveSlot(species, variant);
    if (slot < 0) return -1;
    const entry = this.atlas.getSlot(slot);
    if (entry && !entry.ready && !this.#inFlight.has(slot)) {
      const retryAt = this.#failedUntil.get(slot);
      if (retryAt === undefined || performance.now() >= retryAt) {
        this.#requestSlot(slot, species, variant);
      }
    }
    return slot;
  }

  /** Synchronously queues or uploads a prebuilt `TreeMesh` (deterministic tests / workbenches). */
  preload(mesh: TreeMesh, encoder?: GPUCommandEncoder): number {
    const slot = this.atlas.reserveSlot(mesh.species, mesh.variant);
    if (slot < 0) return -1;
    const entry = this.atlas.getSlot(slot);
    if (entry?.ready) return slot;
    const inflight = this.#inFlight.get(slot);
    if (inflight) {
      inflight.cancelled = true;
      this.#pool?.cancel(inflight.id);
      this.#inFlight.delete(slot);
    }
    if (encoder) {
      this.#uploadNow(slot, mesh, encoder);
    } else {
      this.#pendingUploads.push({ slot, mesh });
    }
    return slot;
  }

  /** Destroys replaced buffers recorded as copy sources on earlier command encoders. */
  retireSubmitted(currentEncoder: GPUCommandEncoder): void {
    const retired = this.#retiredBuffers;
    if (retired.length === 0) return;
    let keep = 0;
    for (let i = 0; i < retired.length; i++) {
      const entry = retired[i] as RetiredBuffer;
      if (entry.encoder === currentEncoder) {
        retired[keep++] = entry;
      } else {
        entry.buffer.destroy();
      }
    }
    retired.length = keep;
  }

  /**
   * Flushes completed `genTreeMesh` uploads into the shared vertex/index buffers using `encoder`
   * when buffer growth requires `copyBufferToBuffer`. Invokes `onReady(slot)` for each new mesh.
   */
  flushUploads(encoder: GPUCommandEncoder, onReady: (slot: TreeVariantAllocation) => void): void {
    this.retireSubmitted(encoder);
    if (this.#pendingUploads.length === 0) return;
    for (let i = 0; i < this.#pendingUploads.length; i++) {
      const item = this.#pendingUploads[i] as QueuedMeshUpload;
      const existing = this.atlas.getSlot(item.slot);
      if (!existing || existing.ready) continue;
      const uploaded = this.#uploadNow(item.slot, item.mesh, encoder);
      onReady(uploaded);
    }
    this.#pendingUploads.length = 0;
  }

  /** Retries any reserved but still-unloaded variants whose backoff has elapsed. */
  retryPending(nowMs: number): void {
    if (!this.#pool || this.#failedUntil.size === 0) return;
    for (const [slot, retryAt] of this.#failedUntil) {
      if (nowMs < retryAt) continue;
      this.#failedUntil.delete(slot);
      const entry = this.atlas.getSlot(slot);
      if (entry && !entry.ready && !this.#inFlight.has(slot)) {
        this.#requestSlot(slot, entry.species, entry.variant);
      }
    }
  }

  destroy(): void {
    this.#cancelInFlight();
    this.#pendingUploads.length = 0;
    this.#failedUntil.clear();
    this.atlas.clear();
    this.#loadedCount = 0;
    for (let i = 0; i < this.#retiredBuffers.length; i++) {
      (this.#retiredBuffers[i] as RetiredBuffer).buffer.destroy();
    }
    this.#retiredBuffers.length = 0;
    this.#vertexBuffer.destroy();
    this.#indexBuffer.destroy();
  }

  #uploadNow(slot: number, mesh: TreeMesh, encoder: GPUCommandEncoder): TreeVariantAllocation {
    this.retireSubmitted(encoder);
    const res = this.atlas.allocate(slot, mesh);
    const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
    const bufCopySrc = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x0004;
    if (res.grewVertices) {
      const bufVertex = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : 0x0020;
      const next = this.#device.createBuffer({
        label: 'trees shared vertices',
        size: this.atlas.vertexCapacity * TREE_VERTEX_STRIDE_BYTES,
        usage: bufVertex | bufCopyDst | bufCopySrc,
      });
      if (res.baseVertex > 0) {
        encoder.copyBufferToBuffer(
          this.#vertexBuffer,
          0,
          next,
          0,
          res.baseVertex * TREE_VERTEX_STRIDE_BYTES,
        );
      }
      this.#retiredBuffers.push({ encoder, buffer: this.#vertexBuffer });
      this.#vertexBuffer = next;
    }
    if (res.grewIndices) {
      const bufIndex = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
      const next = this.#device.createBuffer({
        label: 'trees shared indices',
        size: this.atlas.indexCapacity * 4,
        usage: bufIndex | bufCopyDst | bufCopySrc,
      });
      const baseIndex = res.lod0FirstIndex - mesh.lods[0].first;
      if (baseIndex > 0) {
        encoder.copyBufferToBuffer(this.#indexBuffer, 0, next, 0, baseIndex * 4);
      }
      this.#retiredBuffers.push({ encoder, buffer: this.#indexBuffer });
      this.#indexBuffer = next;
    }

    const neededFloats = res.vertexCount * TREE_VERTEX_FLOATS;
    if (neededFloats > this.#vertexScratch.length) {
      this.#vertexScratch = new Float32Array(
        nextPow2AtLeast(this.#vertexScratch.length, neededFloats),
      );
    }
    interleaveTreeVertices(mesh, this.#vertexScratch);
    if (res.vertexCount > 0) {
      this.#device.queue.writeBuffer(
        this.#vertexBuffer,
        res.baseVertex * TREE_VERTEX_STRIDE_BYTES,
        this.#vertexScratch.buffer,
        this.#vertexScratch.byteOffset,
        neededFloats * 4,
      );
    }
    if (mesh.indices.length > 0) {
      const baseIndex = res.lod0FirstIndex - mesh.lods[0].first;
      this.#device.queue.writeBuffer(
        this.#indexBuffer,
        baseIndex * 4,
        mesh.indices.buffer,
        mesh.indices.byteOffset,
        mesh.indices.byteLength,
      );
    }
    this.#loadedCount++;
    return this.atlas.getSlot(slot) as TreeVariantAllocation;
  }

  #cancelInFlight(): void {
    this.#epoch++;
    for (const req of this.#inFlight.values()) {
      req.cancelled = true;
      this.#pool?.cancel(req.id);
    }
    this.#inFlight.clear();
  }

  #requestSlot(slot: number, species: number, variant: number): void {
    const pool = this.#pool;
    if (!pool) return;
    const epoch = this.#epoch;
    const ringKey = this.#ringKey;
    const job: GenJob = { kind: 'genTreeMesh', ringKey, species, variant };
    const { id, result } = pool.submit(job, MESH_JOB_PRIORITY + variant);
    const req: PendingMeshJob = { id, slot, ringKey, cancelled: false };
    this.#inFlight.set(slot, req);

    result.then(
      (res: GenResult) => {
        if (req.cancelled || epoch !== this.#epoch) return;
        this.#inFlight.delete(slot);
        if (res.kind !== 'treeMesh') return;
        this.#pendingUploads.push({ slot, mesh: res.data });
      },
      (err) => {
        if (req.cancelled || epoch !== this.#epoch) return;
        this.#inFlight.delete(slot);
        if (err instanceof CancelledError) return;
        this.#failedUntil.set(slot, performance.now() + FAILURE_RETRY_MS);
        obs.error(err, { kind: 'trees.mesh', species, variant });
      },
    );
  }
}
