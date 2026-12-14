import { TILE_QUADS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  buildTerrainCoarseIndices,
  buildTerrainGridMesh,
  GRID_VERTEX_STRIDE_FLOATS,
} from './mesh.ts';

describe('terrain 65x65 grid + skirt mesh', () => {
  it('builds valid uint16 indices with outward CW-screen normals on every triangle', () => {
    const mesh = buildTerrainGridMesh();
    const verts = mesh.vertices;
    const indices = mesh.indices;

    // 65*65 surface + 4*65 skirts = 4485 vertices.
    const surfaceVerts = (TILE_QUADS + 1) * (TILE_QUADS + 1);
    const skirtVerts = 4 * (TILE_QUADS + 1);
    expect(mesh.vertexCount).toBe(surfaceVerts + skirtVerts);
    expect(verts.length).toBe(mesh.vertexCount * GRID_VERTEX_STRIDE_FLOATS);

    // 64*64*2 surface tris + 4*64*2 skirt tris = 8704 tris -> 26112 indices.
    const surfaceTris = TILE_QUADS * TILE_QUADS * 2;
    const skirtTris = 4 * TILE_QUADS * 2;
    expect(indices.length).toBe((surfaceTris + skirtTris) * 3);

    const pos = (vi: number): [number, number, number] => {
      const o = vi * GRID_VERTEX_STRIDE_FLOATS;
      const gx = verts[o] ?? 0;
      const gy = verts[o + 1] ?? 0;
      const sk = verts[o + 2] ?? 0;
      // Place skirt 1 unit below the flat surface to test geometric outward normals.
      return [gx, gy, sk > 0.5 ? -1 : 0];
    };

    const cross = (
      a: [number, number, number],
      b: [number, number, number],
      c: [number, number, number],
    ) => {
      const e1x = b[0] - a[0];
      const e1y = b[1] - a[1];
      const e1z = b[2] - a[2];
      const e2x = c[0] - a[0];
      const e2y = c[1] - a[1];
      const e2z = c[2] - a[2];
      return [e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x] as const;
    };

    // Every index is in range.
    for (let i = 0; i < indices.length; i++) {
      expect(indices[i]).toBeLessThan(mesh.vertexCount);
    }

    // All surface triangles point strictly +z (CW on screen under left-handed mirrored view).
    for (let t = 0; t < surfaceTris; t++) {
      const n = cross(
        pos(indices[t * 3] ?? 0),
        pos(indices[t * 3 + 1] ?? 0),
        pos(indices[t * 3 + 2] ?? 0),
      );
      expect(n[0]).toBe(0);
      expect(n[1]).toBe(0);
      expect(n[2]).toBeGreaterThan(0);
    }

    // Skirt triangles: South (-u), North (+u), West (-s), East (+s).
    const trisPerEdge = TILE_QUADS * 2;
    const expected: readonly [number, number, number][] = [
      [0, -1, 0], // south (j = 0)
      [0, 1, 0], // north (j = 64)
      [-1, 0, 0], // west (i = 0)
      [1, 0, 0], // east (i = 64)
    ];
    for (let edge = 0; edge < 4; edge++) {
      const want = expected[edge] as [number, number, number];
      for (let k = 0; k < trisPerEdge; k++) {
        const t = surfaceTris + edge * trisPerEdge + k;
        const n = cross(
          pos(indices[t * 3] ?? 0),
          pos(indices[t * 3 + 1] ?? 0),
          pos(indices[t * 3 + 2] ?? 0),
        );
        const dot = n[0] * want[0] + n[1] * want[1] + n[2] * want[2];
        expect(dot).toBeGreaterThan(0);
      }
    }
  });

  it('builds a valid stride-2 coarse index buffer sharing the 65x65 vertices', () => {
    const mesh = buildTerrainGridMesh();
    const coarse = buildTerrainCoarseIndices(TILE_QUADS, 2);
    const coarseQuads = TILE_QUADS / 2;
    const surfaceTris = coarseQuads * coarseQuads * 2;
    const skirtTris = 4 * coarseQuads * 2;
    expect(coarse.length).toBe((surfaceTris + skirtTris) * 3);
    for (let i = 0; i < coarse.length; i++) {
      expect(coarse[i]).toBeLessThan(mesh.vertexCount);
    }
  });

  it('builds a valid stride-4 (17x17) far-coarse index buffer sharing the 65x65 vertices (#6147)', () => {
    const mesh = buildTerrainGridMesh();
    const farCoarse = buildTerrainCoarseIndices(TILE_QUADS, 4);
    const farQuads = TILE_QUADS / 4;
    const surfaceTris = farQuads * farQuads * 2;
    const skirtTris = 4 * farQuads * 2;
    expect(farCoarse.length).toBe((surfaceTris + skirtTris) * 3);
    expect(farCoarse.length).toBe(1920);
    for (let i = 0; i < farCoarse.length; i++) {
      const vi = farCoarse[i] as number;
      expect(vi).toBeLessThan(mesh.vertexCount);
      const gx = mesh.vertices[vi * 4] as number;
      const gy = mesh.vertices[vi * 4 + 1] as number;
      expect(gx % 4).toBe(0);
      expect(gy % 4).toBe(0);
    }
  });

  it('orders surface indices into cache-friendly strips with < 1.25 ACMR on a 32-entry FIFO PTVC (#5834)', () => {
    const measureAcmr = (indices: Uint16Array, surfaceIdxCount: number, cacheSize = 32): number => {
      const fifo: number[] = [];
      let misses = 0;
      for (let i = 0; i < surfaceIdxCount; i++) {
        const v = indices[i] as number;
        if (!fifo.includes(v)) {
          misses++;
          fifo.push(v);
          if (fifo.length > cacheSize) fifo.shift();
        }
      }
      return misses / (surfaceIdxCount / 3);
    };
    const mesh = buildTerrainGridMesh();
    const fineSurfaceIdx = TILE_QUADS * TILE_QUADS * 6;
    const fineAcmr = measureAcmr(mesh.indices, fineSurfaceIdx);
    // Row-major 65x65 misses every row (~1.01/tri = 2.02x verts); 8-wide strips hit < 0.60/tri (~1.16x verts).
    expect(fineAcmr).toBeLessThan(0.65);
    const coarse = buildTerrainCoarseIndices(TILE_QUADS, 2);
    const coarseSurfaceIdx = (TILE_QUADS / 2) * (TILE_QUADS / 2) * 6;
    const coarseAcmr = measureAcmr(coarse, coarseSurfaceIdx);
    expect(coarseAcmr).toBeLessThan(0.65);
  });

  it('rejects invalid quads, non-divisor/non-positive step, and Uint16 overflow (#691)', () => {
    expect(() => buildTerrainGridMesh(0)).toThrow(RangeError);
    expect(() => buildTerrainGridMesh(Number.NaN)).toThrow(RangeError);
    expect(() => buildTerrainGridMesh(260)).toThrow(RangeError);
    expect(() => buildTerrainCoarseIndices(64, 0)).toThrow(RangeError);
    expect(() => buildTerrainCoarseIndices(64, -2)).toThrow(RangeError);
    expect(() => buildTerrainCoarseIndices(64, 3)).toThrow(RangeError);
    expect(() => buildTerrainCoarseIndices(64, Number.NaN)).toThrow(RangeError);
  });
});
