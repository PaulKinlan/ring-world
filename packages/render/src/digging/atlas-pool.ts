// Free-list byte allocator and GPU vertex/index atlas pool for sparse edited digging chunks
// (`docs/tasks/m2-digging-mesh.md`). Zero steady-state GPU buffer allocation: meshes update
// in place whenever their packed size fits their existing reservation, and released regions
// coalesce immediately with adjacent free spans.
import { packDigVertices } from './surface-nets.ts';
import {
  type BufferSpan,
  DIG_VERTEX_STRIDE_BYTES,
  type DigAtlasStats,
  type DigAtlasUpsertResult,
  type DigChunkBounds,
  type DigChunkMesh,
  type DigChunkSlot,
} from './types.ts';

function alignUp(value: number, alignment: number): number {
  const rem = value % alignment;
  return rem === 0 ? value : value + (alignment - rem);
}

/** Deterministic first-fit free-list allocator with eager neighbour coalescing. */
export class SpanAllocator {
  readonly capacity: number;
  readonly alignment: number;
  readonly #free: Array<{ offset: number; size: number }>;
  #used = 0;

  constructor(capacityBytes: number, alignmentBytes = 4) {
    if (!Number.isInteger(capacityBytes) || capacityBytes <= 0) {
      throw new RangeError(`capacityBytes must be a positive integer, got ${capacityBytes}`);
    }
    if (!Number.isInteger(alignmentBytes) || alignmentBytes <= 0) {
      throw new RangeError(`alignmentBytes must be a positive integer, got ${alignmentBytes}`);
    }
    this.capacity = capacityBytes;
    this.alignment = alignmentBytes;
    this.#free = [{ offset: 0, size: capacityBytes }];
  }

  get usedBytes(): number {
    return this.#used;
  }

  get freeSpanCount(): number {
    return this.#free.length;
  }

  alloc(rawBytes: number): BufferSpan | null {
    if (!Number.isFinite(rawBytes) || rawBytes <= 0) return null;
    const size = alignUp(Math.ceil(rawBytes), this.alignment);
    for (let i = 0; i < this.#free.length; i++) {
      const span = this.#free[i];
      if (!span || span.size < size) continue;
      const offset = span.offset;
      if (span.size === size) {
        this.#free.splice(i, 1);
      } else {
        span.offset += size;
        span.size -= size;
      }
      this.#used += size;
      return { offset, size };
    }
    return null;
  }

  free(offset: number, size: number): void {
    if (size <= 0) return;
    if (offset < 0 || offset + size > this.capacity) {
      throw new RangeError(`span [${offset}, ${offset + size}) exceeds capacity ${this.capacity}`);
    }
    let insertAt = this.#free.length;
    for (let i = 0; i < this.#free.length; i++) {
      const cur = this.#free[i];
      if (!cur) continue;
      if (offset < cur.offset) {
        insertAt = i;
        break;
      }
    }
    const prev = insertAt > 0 ? this.#free[insertAt - 1] : undefined;
    const next = insertAt < this.#free.length ? this.#free[insertAt] : undefined;
    if (prev && prev.offset + prev.size > offset) {
      throw new RangeError(
        `double free overlapping previous span ending at ${prev.offset + prev.size}`,
      );
    }
    if (next && offset + size > next.offset) {
      throw new RangeError(`double free overlapping next span starting at ${next.offset}`);
    }
    const mergePrev = prev !== undefined && prev.offset + prev.size === offset;
    const mergeNext = next !== undefined && offset + size === next.offset;
    if (mergePrev && mergeNext && prev && next) {
      prev.size += size + next.size;
      this.#free.splice(insertAt, 1);
    } else if (mergePrev && prev) {
      prev.size += size;
    } else if (mergeNext && next) {
      next.offset = offset;
      next.size += size;
    } else {
      this.#free.splice(insertAt, 0, { offset, size });
    }
    this.#used -= size;
  }

  reset(): void {
    this.#free.length = 1;
    this.#free[0] = { offset: 0, size: this.capacity };
    this.#used = 0;
  }
}

/** Narrow GPU buffer sink accepted by `DigAtlasPool` so tests can pass a minimal stub without WebGPU. */
export interface DigAtlasDevice {
  createBuffer(descriptor: { label?: string; size: number; usage: number }): { destroy(): void };
  readonly queue: {
    writeBuffer(
      buffer: { destroy(): void },
      bufferOffset: number,
      data: ArrayBufferView<ArrayBuffer>,
      dataOffset?: number,
      size?: number,
    ): void;
  };
}

const GPU_USAGE_VERTEX = 0x0020;
const GPU_USAGE_INDEX = 0x0010;
const GPU_USAGE_COPY_DST = 0x0008;

function cloneBounds(b: DigChunkBounds): DigChunkBounds {
  return { minS: b.minS, minU: b.minU, minH: b.minH, maxS: b.maxS, maxU: b.maxU, maxH: b.maxH };
}

export interface DigAtlasPoolOptions {
  /** Total GPU vertex pool budget in bytes (must be a multiple of `DIG_VERTEX_STRIDE_BYTES`). */
  readonly maxVertexBytes: number;
  /** Total GPU index pool budget in bytes (must be a multiple of 4). */
  readonly maxIndexBytes: number;
}

/**
 * Sub-allocated fixed-capacity GPU vertex/index atlas for resident edited terrain chunks.
 * Uploads packed 20-byte vertices (`packDigVertices`) and `uint32` indices via `queue.writeBuffer`.
 */
export class DigAtlasPool<TBuffer extends { destroy(): void } = GPUBuffer> {
  readonly #device: DigAtlasDevice;
  readonly vertexBuffer: TBuffer;
  readonly indexBuffer: TBuffer;
  readonly #vertAlloc: SpanAllocator;
  readonly #idxAlloc: SpanAllocator;
  readonly #slots = new Map<string, DigChunkSlot>();
  #packScratch: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(0));
  #indexScratch: Uint32Array<ArrayBuffer> = new Uint32Array(new ArrayBuffer(0));
  #destroyed = false;

  constructor(device: DigAtlasDevice, options: DigAtlasPoolOptions) {
    if (options.maxVertexBytes % DIG_VERTEX_STRIDE_BYTES !== 0) {
      throw new RangeError(
        `maxVertexBytes (${options.maxVertexBytes}) must be a multiple of ${DIG_VERTEX_STRIDE_BYTES}`,
      );
    }
    if (options.maxIndexBytes % 4 !== 0) {
      throw new RangeError(`maxIndexBytes (${options.maxIndexBytes}) must be a multiple of 4`);
    }
    this.#device = device;
    this.#vertAlloc = new SpanAllocator(options.maxVertexBytes, DIG_VERTEX_STRIDE_BYTES);
    this.#idxAlloc = new SpanAllocator(options.maxIndexBytes, 4);
    this.vertexBuffer = device.createBuffer({
      label: 'digging-atlas-vertices',
      size: options.maxVertexBytes,
      usage: GPU_USAGE_VERTEX | GPU_USAGE_COPY_DST,
    }) as TBuffer;
    this.indexBuffer = device.createBuffer({
      label: 'digging-atlas-indices',
      size: options.maxIndexBytes,
      usage: GPU_USAGE_INDEX | GPU_USAGE_COPY_DST,
    }) as TBuffer;
  }

  #ensurePackScratch(bytes: number): Uint8Array<ArrayBuffer> {
    if (this.#packScratch.byteLength < bytes) {
      let cap = Math.max(4096, this.#packScratch.byteLength);
      while (cap < bytes) cap *= 2;
      this.#packScratch = new Uint8Array(new ArrayBuffer(cap));
    }
    return this.#packScratch;
  }

  #asArrayBufferIndices(indices: Uint32Array): Uint32Array<ArrayBuffer> {
    if (indices.buffer instanceof ArrayBuffer) {
      return indices as Uint32Array<ArrayBuffer>;
    }
    if (this.#indexScratch.length < indices.length) {
      this.#indexScratch = new Uint32Array(new ArrayBuffer(indices.byteLength));
    }
    this.#indexScratch.set(indices);
    return this.#indexScratch.subarray(0, indices.length);
  }

  upsert(key: string, mesh: DigChunkMesh): DigAtlasUpsertResult {
    if (this.#destroyed) {
      throw new Error('DigAtlasPool has been destroyed');
    }
    if (mesh.vertexCount === 0 || mesh.indexCount === 0) {
      const had = this.remove(key);
      return { ok: true, slot: null, reused: had };
    }

    const needVert = alignUp(mesh.vertexCount * DIG_VERTEX_STRIDE_BYTES, DIG_VERTEX_STRIDE_BYTES);
    const needIdx = alignUp(mesh.indexCount * 4, 4);
    const existing = this.#slots.get(key);

    let vertexSpan: BufferSpan;
    let indexSpan: BufferSpan;
    let reused = false;

    if (existing && existing.vertexCapacity >= needVert && existing.indexCapacity >= needIdx) {
      vertexSpan = { offset: existing.vertexOffset, size: existing.vertexCapacity };
      indexSpan = { offset: existing.indexOffset, size: existing.indexCapacity };
      reused = true;
    } else {
      // Reserve replacement spans before releasing `existing` so a capacity refusal leaves it intact.
      // If initial reservation fails solely because `existing` occupies space needed via coalescing,
      // temporarily free and restore `existing` on failure.
      let vAlloc = this.#vertAlloc.alloc(needVert);
      let iAlloc = vAlloc ? this.#idxAlloc.alloc(needIdx) : null;
      if ((!vAlloc || !iAlloc) && existing) {
        if (vAlloc) this.#vertAlloc.free(vAlloc.offset, vAlloc.size);
        if (iAlloc) this.#idxAlloc.free(iAlloc.offset, iAlloc.size);
        this.#vertAlloc.free(existing.vertexOffset, existing.vertexCapacity);
        this.#idxAlloc.free(existing.indexOffset, existing.indexCapacity);
        vAlloc = this.#vertAlloc.alloc(needVert);
        iAlloc = vAlloc ? this.#idxAlloc.alloc(needIdx) : null;
        if (!vAlloc || !iAlloc) {
          if (vAlloc) this.#vertAlloc.free(vAlloc.offset, vAlloc.size);
          if (iAlloc) this.#idxAlloc.free(iAlloc.offset, iAlloc.size);
          // Existing slot stays in `this.#slots`, so rebuilding restores its exact original spans.
          this.#rebuildFreeListsFromSlots();
          return { ok: false, reason: vAlloc ? 'index-capacity' : 'vertex-capacity' };
        }
        vertexSpan = vAlloc;
        indexSpan = iAlloc;
      } else if (!vAlloc || !iAlloc) {
        const reason = vAlloc ? 'index-capacity' : 'vertex-capacity';
        if (vAlloc) this.#vertAlloc.free(vAlloc.offset, vAlloc.size);
        if (iAlloc) this.#idxAlloc.free(iAlloc.offset, iAlloc.size);
        return { ok: false, reason };
      } else {
        if (existing) {
          this.#vertAlloc.free(existing.vertexOffset, existing.vertexCapacity);
          this.#idxAlloc.free(existing.indexOffset, existing.indexCapacity);
        }
        vertexSpan = vAlloc;
        indexSpan = iAlloc;
      }
    }

    const packed = packDigVertices(mesh, this.#ensurePackScratch(needVert));
    const idxView = this.#asArrayBufferIndices(mesh.indices);
    this.#device.queue.writeBuffer(
      this.vertexBuffer,
      vertexSpan.offset,
      this.#packScratch,
      0,
      packed.byteLength,
    );
    // WebGPU GPUQueue.writeBuffer interprets `size` in elements for TypedArray sources.
    this.#device.queue.writeBuffer(this.indexBuffer, indexSpan.offset, idxView, 0, idxView.length);

    const slot: DigChunkSlot = {
      key,
      vertexOffset: vertexSpan.offset,
      vertexCapacity: vertexSpan.size,
      vertexCount: mesh.vertexCount,
      indexOffset: indexSpan.offset,
      indexCapacity: indexSpan.size,
      indexCount: mesh.indexCount,
      bounds: cloneBounds(mesh.bounds),
    };
    this.#slots.set(key, slot);
    return { ok: true, slot, reused };
  }

  #rebuildFreeListsFromSlots(): void {
    const reserve = (alloc: SpanAllocator, used: BufferSpan[]): void => {
      used.sort((a, b) => a.offset - b.offset);
      alloc.reset();
      const whole = alloc.alloc(alloc.capacity);
      if (!whole) return;
      let cursor = 0;
      for (const s of used) {
        if (s.offset > cursor) alloc.free(cursor, s.offset - cursor);
        cursor = s.offset + s.size;
      }
      if (cursor < alloc.capacity) alloc.free(cursor, alloc.capacity - cursor);
    };
    const vSpans: BufferSpan[] = [];
    const iSpans: BufferSpan[] = [];
    for (const s of this.#slots.values()) {
      vSpans.push({ offset: s.vertexOffset, size: s.vertexCapacity });
      iSpans.push({ offset: s.indexOffset, size: s.indexCapacity });
    }
    reserve(this.#vertAlloc, vSpans);
    reserve(this.#idxAlloc, iSpans);
  }

  remove(key: string): boolean {
    const existing = this.#slots.get(key);
    if (!existing) return false;
    this.#vertAlloc.free(existing.vertexOffset, existing.vertexCapacity);
    this.#idxAlloc.free(existing.indexOffset, existing.indexCapacity);
    this.#slots.delete(key);
    return true;
  }

  get(key: string): DigChunkSlot | undefined {
    return this.#slots.get(key);
  }

  values(): IterableIterator<DigChunkSlot> {
    return this.#slots.values();
  }

  stats(): DigAtlasStats {
    return {
      residentChunks: this.#slots.size,
      vertexBytesUsed: this.#vertAlloc.usedBytes,
      vertexBytesCapacity: this.#vertAlloc.capacity,
      indexBytesUsed: this.#idxAlloc.usedBytes,
      indexBytesCapacity: this.#idxAlloc.capacity,
      freeVertexSpans: this.#vertAlloc.freeSpanCount,
      freeIndexSpans: this.#idxAlloc.freeSpanCount,
    };
  }

  clear(): void {
    this.#slots.clear();
    this.#vertAlloc.reset();
    this.#idxAlloc.reset();
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.clear();
    this.vertexBuffer.destroy();
    this.indexBuffer.destroy();
  }
}
