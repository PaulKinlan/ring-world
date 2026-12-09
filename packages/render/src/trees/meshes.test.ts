// CPU unit tests for shared tree vertex/index buffer allocation and variant slot keying.
import { TREE_VARIANTS, type TreeMesh } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { MAX_TREE_VARIANTS, SharedMeshAtlas, TreeMeshCache, treeVariantKey } from './meshes.ts';

function fakeMesh(
  species: number,
  variant: number,
  verts: number,
  lod0Idx: number,
  lod1Idx: number,
): TreeMesh {
  return {
    species,
    variant,
    positions: new Float32Array(verts * 3),
    normals: new Float32Array(verts * 3),
    attrs: new Float32Array(verts * 2),
    indices: new Uint32Array(lod0Idx + lod1Idx),
    lods: [
      { first: 0, count: lod0Idx },
      { first: lod0Idx, count: lod1Idx },
    ],
    heightM: 18,
    radiusM: 6,
  };
}

describe('SharedMeshAtlas', () => {
  it('assigns compact contiguous ranges and grows vertex/index capacities cleanly', () => {
    const atlas = new SharedMeshAtlas(64, 128);
    const s0 = atlas.reserveSlot(2, 1);
    const s1 = atlas.reserveSlot(5, 3);
    expect(s0).toBe(0);
    expect(s1).toBe(1);
    expect(atlas.reserveSlot(2, 1)).toBe(0);
    expect(treeVariantKey(2, 1)).toBe(2 * TREE_VARIANTS + 1);

    const a0 = atlas.allocate(s0, fakeMesh(2, 1, 50, 90, 30));
    expect(a0.baseVertex).toBe(0);
    expect(a0.lod0FirstIndex).toBe(0);
    expect(a0.lod0IndexCount).toBe(90);
    expect(a0.lod1FirstIndex).toBe(90);
    expect(a0.lod1IndexCount).toBe(30);
    expect(a0.grewVertices).toBe(false);
    expect(a0.grewIndices).toBe(false);

    const a1 = atlas.allocate(s1, fakeMesh(5, 3, 40, 60, 24));
    expect(a1.baseVertex).toBe(50);
    expect(a1.lod0FirstIndex).toBe(120);
    expect(a1.lod1FirstIndex).toBe(180);
    expect(a1.grewVertices).toBe(true);
    expect(a1.grewIndices).toBe(true);
    expect(atlas.vertexCapacity).toBeGreaterThanOrEqual(90);
    expect(atlas.indexCapacity).toBeGreaterThanOrEqual(204);

    atlas.clear();
    expect(atlas.slotCount).toBe(0);
    expect(atlas.usedVertices).toBe(0);
    expect(atlas.usedIndices).toBe(0);
  });

  it('caps variant slot allocation at MAX_TREE_VARIANTS', () => {
    const atlas = new SharedMeshAtlas();
    for (let i = 0; i < MAX_TREE_VARIANTS; i++) {
      expect(atlas.reserveSlot(Math.floor(i / TREE_VARIANTS), i % TREE_VARIANTS)).toBe(i);
    }
    expect(atlas.reserveSlot(99, 0)).toBe(-1);
  });

  it('keeps replaced GPU buffers alive until a subsequent command encoder is flushed', () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1, INDEX: 2, COPY_SRC: 4, COPY_DST: 8 });
    try {
      const destroyed: object[] = [];
      const copies: { src: object; dst: object; size: number }[] = [];
      const device = {
        createBuffer: ({ label }: { label: string }) => {
          const buf = {
            label,
            destroy: () => destroyed.push(buf),
          };
          return buf;
        },
        queue: { writeBuffer: () => {} },
      } as unknown as GPUDevice;
      const makeEncoder = () =>
        ({
          copyBufferToBuffer: (src: object, _so: number, dst: object, _do: number, size: number) =>
            copies.push({ src, dst, size }),
        }) as unknown as GPUCommandEncoder;

      const cache = new TreeMeshCache(device, null, 'ring');
      const initialV = cache.vertexBuffer;
      const initialI = cache.indexBuffer;
      const enc1 = makeEncoder();
      cache.preload(fakeMesh(0, 0, 16, 24, 12), enc1);
      // Force both vertex and index shared buffers to grow on the same encoder.
      cache.preload(fakeMesh(0, 1, cache.atlas.vertexCapacity, cache.atlas.indexCapacity, 0), enc1);
      expect(copies.length).toBe(2);
      expect(destroyed).not.toContain(initialV);
      expect(destroyed).not.toContain(initialI);

      // Same encoder must keep copy sources intact.
      cache.flushUploads(enc1, () => {});
      expect(destroyed).not.toContain(initialV);
      expect(destroyed).not.toContain(initialI);

      // Next frame's distinct encoder retires the replaced buffers.
      const enc2 = makeEncoder();
      cache.flushUploads(enc2, () => {});
      expect(destroyed).toContain(initialV);
      expect(destroyed).toContain(initialI);
      cache.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('defers replaced GPU buffer destruction even when growth happens at zero base offset (#1452)', () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 1, INDEX: 2, COPY_SRC: 4, COPY_DST: 8 });
    try {
      const destroyed: object[] = [];
      const copies: number[] = [];
      const device = {
        createBuffer: ({ label }: { label: string }) => {
          const buf = {
            label,
            destroy: () => destroyed.push(buf),
          };
          return buf;
        },
        queue: { writeBuffer: () => {} },
      } as unknown as GPUDevice;
      const makeEncoder = () =>
        ({
          copyBufferToBuffer: () => copies.push(1),
        }) as unknown as GPUCommandEncoder;

      const cache = new TreeMeshCache(device, null, 'ring');
      const initialV = cache.vertexBuffer;
      const initialI = cache.indexBuffer;
      const enc1 = makeEncoder();
      // First upload exceeds initial capacity at baseVertex === 0 and baseIndex === 0.
      cache.preload(
        fakeMesh(0, 0, cache.atlas.vertexCapacity + 32, cache.atlas.indexCapacity + 64, 0),
        enc1,
      );
      expect(copies.length).toBe(0);
      expect(destroyed).not.toContain(initialV);
      expect(destroyed).not.toContain(initialI);

      // Same encoder must keep replaced buffers alive.
      cache.flushUploads(enc1, () => {});
      expect(destroyed).not.toContain(initialV);
      expect(destroyed).not.toContain(initialI);

      // Subsequent encoder retires both replaced buffers.
      const enc2 = makeEncoder();
      cache.flushUploads(enc2, () => {});
      expect(destroyed).toContain(initialV);
      expect(destroyed).toContain(initialI);
      cache.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
