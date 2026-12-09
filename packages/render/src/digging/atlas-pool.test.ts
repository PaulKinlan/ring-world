import { describe, expect, it, vi } from 'vitest';
import { type DigAtlasDevice, DigAtlasPool, SpanAllocator } from './atlas-pool.ts';
import { DIG_VERTEX_STRIDE_BYTES, type DigChunkMesh } from './types.ts';

function fakeMesh(vertexCount: number, indexCount: number): DigChunkMesh {
  return {
    positions: new Float32Array(vertexCount * 3),
    normals: new Int8Array(vertexCount * 4),
    materials: new Uint8Array(vertexCount),
    indices: new Uint32Array(indexCount),
    vertexCount,
    indexCount,
    bounds: { minS: 0, minU: 0, minH: 0, maxS: 1, maxU: 1, maxH: 1 },
  };
}

function fakeDevice() {
  const destroyed: string[] = [];
  const writes: Array<{ label: string; offset: number; size: number }> = [];
  const device: DigAtlasDevice = {
    createBuffer(desc) {
      const buf = {
        label: desc.label ?? 'buf',
        destroy() {
          destroyed.push(this.label);
        },
      };
      return buf;
    },
    queue: {
      writeBuffer(buffer, bufferOffset, data, _dataOffset, size) {
        const label = (buffer as { label?: string }).label ?? 'buf';
        const bpe = 'BYTES_PER_ELEMENT' in data ? (data as Uint32Array).BYTES_PER_ELEMENT : 1;
        const byteSize = size === undefined ? data.byteLength : size * bpe;
        if (byteSize > data.byteLength) {
          throw new RangeError(
            `writeBuffer size ${byteSize} exceeds view byteLength ${data.byteLength}`,
          );
        }
        writes.push({ label, offset: bufferOffset, size: byteSize });
      },
    },
  };
  return { device, destroyed, writes };
}

describe('SpanAllocator', () => {
  it('aligns spans, reuses freed holes, and coalesces adjacent releases back to one span', () => {
    const alloc = new SpanAllocator(100, 20);
    const a = alloc.alloc(12);
    const b = alloc.alloc(40);
    const c = alloc.alloc(25);
    expect(a).toEqual({ offset: 0, size: 20 });
    expect(b).toEqual({ offset: 20, size: 40 });
    expect(c).toEqual({ offset: 60, size: 40 });
    expect(alloc.usedBytes).toBe(100);
    expect(alloc.freeSpanCount).toBe(0);
    expect(alloc.alloc(1)).toBeNull();

    alloc.free(20, 40);
    expect(alloc.freeSpanCount).toBe(1);
    alloc.free(0, 20);
    expect(alloc.freeSpanCount).toBe(1);
    alloc.free(60, 40);
    expect(alloc.freeSpanCount).toBe(1);
    expect(alloc.usedBytes).toBe(0);
    expect(alloc.alloc(100)).toEqual({ offset: 0, size: 100 });
  });

  it('rejects out-of-range or overlapping frees', () => {
    const alloc = new SpanAllocator(64, 4);
    const s = alloc.alloc(16);
    expect(s).toEqual({ offset: 0, size: 16 });
    alloc.free(0, 16);
    expect(() => alloc.free(0, 16)).toThrow(RangeError);
    expect(() => alloc.free(60, 8)).toThrow(RangeError);
    expect(() => alloc.free(Number.NaN, 16)).toThrow(RangeError);
    expect(() => alloc.free(0, Number.NaN)).toThrow(RangeError);
    expect(() => alloc.free(0.5, 4)).toThrow(RangeError);
    expect(alloc.usedBytes).toBe(0);
    expect(alloc.freeSpanCount).toBe(1);
  });
});

describe('DigAtlasPool', () => {
  it('allocates, updates in place when shrinking, frees on empty mesh, enforces capacity cleanly, and destroys buffers once', () => {
    const { device, destroyed, writes } = fakeDevice();
    const pool = new DigAtlasPool(device, {
      maxVertexBytes: 10 * DIG_VERTEX_STRIDE_BYTES,
      maxIndexBytes: 24 * 4,
    });

    const rA = pool.upsert('0,0,0', fakeMesh(4, 6));
    expect(rA.ok).toBe(true);
    if (!rA.ok || !rA.slot) throw new Error('expected slot A');
    expect(rA.reused).toBe(false);

    const rB = pool.upsert('1,0,0', fakeMesh(4, 6));
    expect(rB.ok).toBe(true);
    expect(pool.stats()).toEqual({
      residentChunks: 2,
      vertexBytesUsed: 8 * DIG_VERTEX_STRIDE_BYTES,
      vertexBytesCapacity: 10 * DIG_VERTEX_STRIDE_BYTES,
      indexBytesUsed: 12 * 4,
      indexBytesCapacity: 24 * 4,
      freeVertexSpans: 1,
      freeIndexSpans: 1,
    });

    // Updating with <= existing reservation updates in place at the exact same offset.
    const rA2 = pool.upsert('0,0,0', fakeMesh(3, 6));
    expect(rA2).toMatchObject({
      ok: true,
      reused: true,
      slot: {
        vertexOffset: rA.slot.vertexOffset,
        indexOffset: rA.slot.indexOffset,
        vertexCount: 3,
      },
    });

    // Overflowing capacity leaves the existing resident slot intact with consistent allocator accounting.
    const writeCountBefore = writes.length;
    const overflow = pool.upsert('0,0,0', fakeMesh(9, 6));
    expect(overflow).toEqual({ ok: false, reason: 'vertex-capacity' });
    expect(pool.get('0,0,0')?.vertexOffset).toBe(rA.slot.vertexOffset);
    expect(pool.stats().vertexBytesUsed).toBe(8 * DIG_VERTEX_STRIDE_BYTES);
    expect(writes.length).toBe(writeCountBefore);

    // Growing by reclaiming own reservation plus trailing slack succeeds via coalescing.
    expect(pool.remove('0,0,0')).toBe(true);
    const grownB = pool.upsert('1,0,0', fakeMesh(10, 12));
    expect(grownB).toMatchObject({ ok: true, slot: { vertexOffset: 0, vertexCount: 10 } });

    // Upserting an empty mesh removes and releases the chunk slot.
    const cleared = pool.upsert('1,0,0', fakeMesh(0, 0));
    expect(cleared).toEqual({ ok: true, slot: null, reused: true });
    expect(pool.stats().residentChunks).toBe(0);
    expect(pool.stats().vertexBytesUsed).toBe(0);
    expect(pool.stats().indexBytesUsed).toBe(0);
    expect(pool.stats().freeVertexSpans).toBe(1);
    expect(pool.stats().freeIndexSpans).toBe(1);

    // Idempotent destroy releases both buffers exactly once.
    const spy = vi.spyOn(device.queue, 'writeBuffer');
    pool.destroy();
    pool.destroy();
    expect(destroyed).toEqual(['digging-atlas-vertices', 'digging-atlas-indices']);
    expect(() => pool.upsert('2,0,0', fakeMesh(1, 3))).toThrow();
    expect(spy).not.toHaveBeenCalled();
  });

  it('writes strictly mesh.indexCount elements for oversized scratch arrays and cleans up vertexBuffer if indexBuffer creation fails', () => {
    const { device, writes } = fakeDevice();
    const pool = new DigAtlasPool(device, {
      maxVertexBytes: 8 * DIG_VERTEX_STRIDE_BYTES,
      maxIndexBytes: 12 * 4,
    });
    const scratchMesh: DigChunkMesh = {
      ...fakeMesh(3, 3),
      indices: new Uint32Array(64), // much larger than indexCount=3 and even maxIndexBytes!
    };
    const res = pool.upsert('scratch', scratchMesh);
    expect(res.ok).toBe(true);
    const idxWrite = writes.find((w) => w.label === 'digging-atlas-indices');
    expect(idxWrite).toEqual({ label: 'digging-atlas-indices', offset: 0, size: 3 * 4 });

    expect(() => pool.upsert('bad', { ...fakeMesh(3, 3), indexCount: -3 })).toThrow(RangeError);
    expect(() => pool.upsert('short', { ...fakeMesh(3, 6), indices: new Uint32Array(2) })).toThrow(
      RangeError,
    );
    pool.destroy();

    const destroyedOnFail: string[] = [];
    let call = 0;
    const failingDevice: DigAtlasDevice = {
      createBuffer(desc) {
        call += 1;
        if (call === 2) throw new Error('OOM creating index buffer');
        return {
          destroy() {
            destroyedOnFail.push(desc.label ?? 'buf');
          },
        };
      },
      queue: { writeBuffer() {} },
    };
    expect(
      () =>
        new DigAtlasPool(failingDevice, {
          maxVertexBytes: 4 * DIG_VERTEX_STRIDE_BYTES,
          maxIndexBytes: 16,
        }),
    ).toThrow('OOM creating index buffer');
    expect(destroyedOnFail).toEqual(['digging-atlas-vertices']);
  });

  it('rolls back free-lists and preserves existing slot when writeBuffer throws during upsert (#981)', () => {
    let failWrites = false;
    const base = fakeDevice();
    const origWrite = base.device.queue.writeBuffer;
    const flakyDevice: DigAtlasDevice = {
      createBuffer: (d) => base.device.createBuffer(d),
      queue: {
        writeBuffer(buffer, bufferOffset, data, dataOffset, size) {
          if (failWrites) throw new Error('GPU device lost during writeBuffer');
          origWrite(buffer, bufferOffset, data, dataOffset, size);
        },
      },
    };
    const pool = new DigAtlasPool(flakyDevice, {
      maxVertexBytes: 10 * DIG_VERTEX_STRIDE_BYTES,
      maxIndexBytes: 24 * 4,
    });

    // Seed an existing slot 'a' (4 verts, 6 indices).
    const initial = pool.upsert('a', fakeMesh(4, 6));
    expect(initial.ok).toBe(true);
    const statsBefore = pool.stats();

    // Growing 'a' fails mid-upload: existing slot 'a' and allocator stats must remain intact,
    // and neither remove('a') nor subsequent upserts may double-free or leak spans.
    failWrites = true;
    expect(() => pool.upsert('a', fakeMesh(6, 9))).toThrow('GPU device lost during writeBuffer');
    expect(pool.stats()).toEqual(statsBefore);
    expect(pool.get('a')?.vertexCount).toBe(4);

    // Failed fresh insert 'b' must also leave zero leaked spans.
    expect(() => pool.upsert('b', fakeMesh(4, 6))).toThrow('GPU device lost during writeBuffer');
    expect(pool.stats()).toEqual(statsBefore);
    expect(pool.get('b')).toBeUndefined();

    // Recovery: removing 'a' must NOT throw double-free and must restore 100% free capacity.
    failWrites = false;
    expect(pool.remove('a')).toBe(true);
    expect(pool.stats()).toEqual({
      residentChunks: 0,
      vertexBytesUsed: 0,
      vertexBytesCapacity: 10 * DIG_VERTEX_STRIDE_BYTES,
      indexBytesUsed: 0,
      indexBytesCapacity: 24 * 4,
      freeVertexSpans: 1,
      freeIndexSpans: 1,
    });
    pool.destroy();
  });

  it('rejects truncated normals/materials and isolates throwing buffer destroy() calls (#1893)', () => {
    const { device } = fakeDevice();
    const pool = new DigAtlasPool(device, {
      maxVertexBytes: 8 * DIG_VERTEX_STRIDE_BYTES,
      maxIndexBytes: 24 * 4,
    });
    expect(() =>
      pool.upsert('short-normals', { ...fakeMesh(4, 6), normals: new Int8Array(8) }),
    ).toThrow(RangeError);
    expect(() =>
      pool.upsert('short-materials', { ...fakeMesh(4, 6), materials: new Uint8Array(2) }),
    ).toThrow(RangeError);
    pool.destroy();

    // Throwing vertexBuffer.destroy() on failed constructor must preserve the original indexBuffer OOM error.
    let ctorCalls = 0;
    const ctorThrowDevice: DigAtlasDevice = {
      createBuffer() {
        ctorCalls += 1;
        if (ctorCalls === 2) throw new Error('index buffer OOM');
        return {
          destroy() {
            throw new Error('secondary destroy failure');
          },
        };
      },
      queue: { writeBuffer() {} },
    };
    expect(
      () =>
        new DigAtlasPool(ctorThrowDevice, {
          maxVertexBytes: 4 * DIG_VERTEX_STRIDE_BYTES,
          maxIndexBytes: 16,
        }),
    ).toThrow('index buffer OOM');

    // Throwing vertexBuffer.destroy() in pool.destroy() must still destroy indexBuffer.
    let indexDestroyed = false;
    let createIdx = 0;
    const teardownDevice: DigAtlasDevice = {
      createBuffer() {
        createIdx += 1;
        if (createIdx === 1) {
          return {
            destroy() {
              throw new Error('vertex destroy failed');
            },
          };
        }
        return {
          destroy() {
            indexDestroyed = true;
          },
        };
      },
      queue: { writeBuffer() {} },
    };
    const pool2 = new DigAtlasPool(teardownDevice, {
      maxVertexBytes: 4 * DIG_VERTEX_STRIDE_BYTES,
      maxIndexBytes: 16,
    });
    expect(() => pool2.destroy()).not.toThrow();
    expect(indexDestroyed).toBe(true);
  });
});
