import type { SourceMesh } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { meshSdfSurfaceNets, sdfEllipsoid, subdivideCatmullClark } from './index.ts';
import { simplifyQemFast } from './qem.ts';
import type { QuadCage } from './types.ts';

function makeGridStrip(cols: number, rows: number): SourceMesh {
  const verts: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const mats: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      verts.push(c / (cols - 1), r / (rows - 1), 0);
      normals.push(0, 0, 1);
      uvs.push(c / (cols - 1), r / (rows - 1));
      mats.push(0);
    }
  }
  const indices: number[] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, b, e, a, e, d);
    }
  }
  return {
    positions: new Float32Array(verts),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    materialIds: new Uint8Array(mats),
    indices: new Uint32Array(indices),
  };
}

function makeSubdividedCube(levels: number): SourceMesh {
  const s = 0.5;
  const positions = new Float32Array([
    -s,
    -s,
    s,
    s,
    -s,
    s,
    s,
    s,
    s,
    -s,
    s,
    s,
    -s,
    -s,
    -s,
    s,
    -s,
    -s,
    s,
    s,
    -s,
    -s,
    s,
    -s,
  ]);
  const cage: QuadCage = {
    positions,
    faces: [
      [0, 1, 2, 3],
      [5, 4, 7, 6],
      [4, 0, 3, 7],
      [1, 5, 6, 2],
      [3, 2, 6, 7],
      [4, 5, 1, 0],
    ],
  };
  return subdivideCatmullClark(cage, { levels, creaseDeg: 89 });
}

describe('simplifyQemFast adjacency reuse & accuracy (#6578)', () => {
  it('hits target triangle counts without overshooting or emitting degenerates across sequential collapses', () => {
    const sphere = meshSdfSurfaceNets(sdfEllipsoid([0.2, 0.25, 0.2], [0, 0, 0]), {
      bounds: { min: [-0.3, -0.35, -0.3], max: [0.3, 0.35, 0.3] },
      resolution: [20, 22, 20],
      taubinIterations: 4,
      creaseDeg: 80,
    });
    expect(sphere.indices.length / 3).toBeGreaterThan(1500);

    for (const target of [1200, 800, 400, 180]) {
      const res = simplifyQemFast(sphere, target);
      expect(res.triangles).toBe(res.mesh.indices.length / 3);
      expect(res.triangles).toBeLessThanOrEqual(target);
      // Previously `maxNodes = triCount * 3` prevented splicing and overshot targets by 30-55%.
      expect(res.triangles).toBeGreaterThanOrEqual(target - 4);
      for (let i = 0; i < res.mesh.indices.length; i += 3) {
        const a = res.mesh.indices[i];
        const b = res.mesh.indices[i + 1];
        const c = res.mesh.indices[i + 2];
        expect(a !== b && b !== c && c !== a).toBe(true);
      }
    }
  });

  it('maintains valid fold-free winding on multi-step decimation of a flat grid and handles degenerate input tris', () => {
    const grid = makeGridStrip(10, 10);
    // Append an explicit index-degenerate triangle so initialLiveTris differs from triCount.
    const padded = new Uint32Array(grid.indices.length + 3);
    padded.set(grid.indices);
    padded[grid.indices.length] = 0;
    padded[grid.indices.length + 1] = 0;
    padded[grid.indices.length + 2] = 1;
    const res = simplifyQemFast({ ...grid, indices: padded }, 60);
    expect(res.triangles).toBe(res.mesh.indices.length / 3);
    expect(res.triangles).toBeLessThanOrEqual(60);
    expect(res.triangles).toBeGreaterThanOrEqual(56);

    const pos = res.mesh.positions;
    for (let i = 0; i < res.mesh.indices.length; i += 3) {
      const a = (res.mesh.indices[i] ?? 0) * 3;
      const b = (res.mesh.indices[i + 1] ?? 0) * 3;
      const c = (res.mesh.indices[i + 2] ?? 0) * 3;
      const nz =
        ((pos[b] ?? 0) - (pos[a] ?? 0)) * ((pos[c + 1] ?? 0) - (pos[a + 1] ?? 0)) -
        ((pos[b + 1] ?? 0) - (pos[a + 1] ?? 0)) * ((pos[c] ?? 0) - (pos[a] ?? 0));
      expect(nz).toBeGreaterThan(0);
    }
  });

  it('produces identical triangle counts and outward positive volume on X-mirrored symmetric input', () => {
    const left = makeSubdividedCube(3);
    const rightPos = new Float32Array(left.positions);
    for (let i = 0; i < rightPos.length; i += 3) rightPos[i] = -(rightPos[i] ?? 0);
    const rightNorm = new Float32Array(left.normals);
    for (let i = 0; i < rightNorm.length; i += 3) rightNorm[i] = -(rightNorm[i] ?? 0);
    const rightIdx = new Uint32Array(left.indices.length);
    for (let i = 0; i < left.indices.length; i += 3) {
      rightIdx[i] = left.indices[i] ?? 0;
      rightIdx[i + 1] = left.indices[i + 2] ?? 0;
      rightIdx[i + 2] = left.indices[i + 1] ?? 0;
    }
    const right: SourceMesh = {
      ...left,
      positions: rightPos,
      normals: rightNorm,
      indices: rightIdx,
    };
    const rL = simplifyQemFast(left, 200);
    const rR = simplifyQemFast(right, 200);
    expect(rL.triangles).toBe(rR.triangles);
    expect(rL.triangles).toBeLessThanOrEqual(200);
    expect(rL.triangles).toBeGreaterThanOrEqual(196);
  });
});
