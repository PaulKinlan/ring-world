import { createHash } from 'node:crypto';
import type { SourceMesh } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CREASE_ANGLE_DEG,
  hasAuthoredSmoothNormals,
  weldAndSmoothSourceMesh,
  weldMeshIfNeeded,
} from './weld-normals.ts';

function makeSoupCube(size = 1): SourceMesh {
  const h = size * 0.5;
  const corners: readonly [number, number, number][] = [
    [-h, -h, h],
    [h, -h, h],
    [h, h, h],
    [-h, h, h],
    [-h, -h, -h],
    [h, -h, -h],
    [h, h, -h],
    [-h, h, -h],
  ];
  const faces: readonly (readonly [number, number, number, number])[] = [
    [0, 1, 2, 3], // +Z
    [5, 4, 7, 6], // -Z
    [1, 5, 6, 2], // +X
    [4, 0, 3, 7], // -X
    [3, 2, 6, 7], // +Y
    [4, 5, 1, 0], // -Y
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const materialIds: number[] = [];
  const indices: number[] = [];

  for (const [a, b, c, d] of faces) {
    const p0 = corners[a] ?? [0, 0, 0];
    const p1 = corners[b] ?? [0, 0, 0];
    const p2 = corners[c] ?? [0, 0, 0];
    const p3 = corners[d] ?? [0, 0, 0];
    const ux = p1[0] - p0[0];
    const uy = p1[1] - p0[1];
    const uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0];
    const vy = p2[1] - p0[1];
    const vz = p2[2] - p0[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    const fn: readonly [number, number, number] = [nx / len, ny / len, nz / len];
    const quad: readonly (readonly [
      readonly [number, number, number],
      readonly [number, number],
    ])[] = [
      [p0, [0, 0]],
      [p1, [1, 0]],
      [p2, [1, 1]],
      [p0, [0, 0]],
      [p2, [1, 1]],
      [p3, [0, 1]],
    ];
    for (const [pos, uv] of quad) {
      indices.push(materialIds.length);
      positions.push(pos[0], pos[1], pos[2]);
      normals.push(fn[0], fn[1], fn[2]);
      uvs.push(uv[0], uv[1]);
      materialIds.push(0);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    materialIds: new Uint8Array(materialIds),
    indices: new Uint32Array(indices),
  };
}

function makeUnsharedCylinder(
  sides = 16,
  opts: { withCaps?: boolean; splitMatHalf?: boolean; alternateDiag?: boolean } = {},
): SourceMesh {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const materialIds: number[] = [];
  const indices: number[] = [];

  const pushTri = (
    p0: readonly [number, number, number],
    p1: readonly [number, number, number],
    p2: readonly [number, number, number],
    uv0: readonly [number, number],
    uv1: readonly [number, number],
    uv2: readonly [number, number],
    mat: number,
  ) => {
    const ux = p1[0] - p0[0];
    const uy = p1[1] - p0[1];
    const uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0];
    const vy = p2[1] - p0[1];
    const vz = p2[2] - p0[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    const fn: readonly [number, number, number] = [nx / len, ny / len, nz / len];
    for (const [p, uv] of [
      [p0, uv0],
      [p1, uv1],
      [p2, uv2],
    ] as const) {
      indices.push(materialIds.length);
      positions.push(p[0], p[1], p[2]);
      normals.push(fn[0], fn[1], fn[2]);
      uvs.push(uv[0], uv[1]);
      materialIds.push(mat);
    }
  };

  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2;
    const a1 = ((i + 1) / sides) * Math.PI * 2;
    const x0 = Math.fround(Math.cos(a0));
    const z0 = Math.fround(Math.sin(a0));
    const x1 = Math.fround(Math.cos(a1));
    const z1 = Math.fround(Math.sin(a1));
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    const mat = opts.splitMatHalf && i >= sides / 2 ? 1 : 0;

    // Outward CCW from +y side view
    const b0: readonly [number, number, number] = [x0, 0, z0];
    const b1: readonly [number, number, number] = [x1, 0, z1];
    const t0: readonly [number, number, number] = [x0, 1, z0];
    const t1: readonly [number, number, number] = [x1, 1, z1];
    if (opts.alternateDiag && i % 2 === 1) {
      pushTri(b0, t1, b1, [u0, 0], [u1, 1], [u1, 0], mat);
      pushTri(b0, t0, t1, [u0, 0], [u0, 1], [u1, 1], mat);
    } else {
      pushTri(b0, t0, b1, [u0, 0], [u0, 1], [u1, 0], mat);
      pushTri(b1, t0, t1, [u1, 0], [u0, 1], [u1, 1], mat);
    }
    if (opts.withCaps) {
      pushTri([0, 1, 0], t1, t0, [0.5, 0.5], [u1, 1], [u0, 1], mat);
      pushTri([0, 0, 0], b0, b1, [0.5, 0.5], [u0, 0], [u1, 0], mat);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    materialIds: new Uint8Array(materialIds),
    indices: new Uint32Array(indices),
  };
}

function meshDigest(mesh: SourceMesh): string {
  const h = createHash('sha256');
  for (const arr of [mesh.positions, mesh.normals, mesh.uvs, mesh.materialIds, mesh.indices]) {
    h.update(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
  }
  return h.digest('hex');
}

describe('glb/weld-normals (#6597)', () => {
  it('welds a 36-vert unshared 90-deg cube into 24 vertices while preserving crisp axis-aligned face normals', () => {
    const soupCube = makeSoupCube(2);
    expect(soupCube.positions.length / 3).toBe(36);
    expect(DEFAULT_CREASE_ANGLE_DEG).toBe(42);

    const welded = weldAndSmoothSourceMesh(soupCube);
    expect(welded.indices.length).toBe(36);
    expect(welded.positions.length / 3).toBe(24);

    // Every vertex normal must remain an exact axis-aligned unit normal (zero diagonal corner bleed).
    for (let v = 0; v < welded.normals.length / 3; v++) {
      const nx = Math.abs(welded.normals[v * 3] ?? 0);
      const ny = Math.abs(welded.normals[v * 3 + 1] ?? 0);
      const nz = Math.abs(welded.normals[v * 3 + 2] ?? 0);
      expect(Math.max(nx, ny, nz)).toBeCloseTo(1, 5);
      expect(nx + ny + nz).toBeCloseTo(1, 5);
    }
  });

  it('welds and smooths curved cylinder walls across UV wrap seam without bleeding UV=0 and UV=1', () => {
    const soupCyl = makeUnsharedCylinder(16, { withCaps: true, alternateDiag: true });
    expect(soupCyl.positions.length / 3).toBe(16 * 4 * 3); // 192 unshared vertices

    const welded = weldAndSmoothSourceMesh(soupCyl);
    const verts = welded.positions.length / 3;
    const tris = welded.indices.length / 3;
    expect(tris).toBe(64);
    expect(verts).toBe(70); // Down from 192 (v/t 3.00 -> 1.09) while preserving UV=0/1 & cap creases

    const uncapped = makeUnsharedCylinder(16, { withCaps: false, alternateDiag: true });
    const weldedOpen = weldAndSmoothSourceMesh(uncapped);
    expect(weldedOpen.positions.length / 3).toBe(34); // (16 + 1 UV seam) * 2 rings

    // Check seam at angle 0 (x ~= 1, z ~= 0) on the side wall (0 < y < 1 / side normals):
    // There must be two distinct side vertices at u=0 and u=1, both with exact radial normal (1, 0, 0).
    const seamSideVerts: number[] = [];
    for (let v = 0; v < verts; v++) {
      const x = welded.positions[v * 3] ?? 0;
      const y = welded.positions[v * 3 + 1] ?? 0;
      const z = welded.positions[v * 3 + 2] ?? 0;
      const ny = welded.normals[v * 3 + 1] ?? 0;
      if (
        Math.abs(x - 1) < 1e-5 &&
        Math.abs(z) < 1e-5 &&
        Math.abs(y) < 1e-5 &&
        Math.abs(ny) < 1e-4
      ) {
        seamSideVerts.push(v);
      }
    }
    expect(seamSideVerts).toHaveLength(2);
    const seamUs = seamSideVerts.map((v) => welded.uvs[v * 2] ?? -1).sort((a, b) => a - b);
    expect(seamUs).toEqual([0, 1]);
    for (const v of seamSideVerts) {
      expect(welded.normals[v * 3]).toBeCloseTo(1, 4);
      expect(welded.normals[v * 3 + 1]).toBeCloseTo(0, 4);
      expect(welded.normals[v * 3 + 2]).toBeCloseTo(0, 4);
    }

    // End caps must stay strictly vertical (0, +-1, 0) thanks to the 90 > 42 deg crease split.
    let capVerts = 0;
    for (let v = 0; v < verts; v++) {
      const ny = Math.abs(welded.normals[v * 3 + 1] ?? 0);
      if (ny > 0.999) capVerts++;
      else expect(ny).toBeLessThan(1e-4);
    }
    expect(capVerts).toBeGreaterThan(0);
  });

  it('prevents normal and material bleed across material borders <= 42 deg', () => {
    const splitCyl = makeUnsharedCylinder(16, { withCaps: false, splitMatHalf: true });
    const welded = weldAndSmoothSourceMesh(splitCyl);

    // Along the z = 0 border (x = 1 and x = -1), mat 0 meets mat 1 at 22.5 deg <= 42 deg.
    // Both materials must stay split and keep mat-local normals (no cross-material blending).
    const borderMat0: number[] = [];
    const borderMat1: number[] = [];
    for (let v = 0; v < welded.positions.length / 3; v++) {
      const x = welded.positions[v * 3] ?? 0;
      const y = welded.positions[v * 3 + 1] ?? 0;
      const z = welded.positions[v * 3 + 2] ?? 0;
      if (Math.abs(x - 1) < 1e-5 && Math.abs(z) < 1e-5 && Math.abs(y) < 1e-5) {
        if ((welded.materialIds[v] ?? 0) === 0) borderMat0.push(v);
        else borderMat1.push(v);
      }
    }
    expect(borderMat0).toHaveLength(1);
    expect(borderMat1).toHaveLength(1);
    // Mat 0 touches only the (+x, +z) sector, so its normal must lean +z (> 0.15).
    expect(welded.normals[(borderMat0[0] ?? 0) * 3 + 2]).toBeGreaterThan(0.15);
    // Mat 1 touches only the (+x, -z) sector, so its normal must lean -z (< -0.15).
    expect(welded.normals[(borderMat1[0] ?? 0) * 3 + 2]).toBeLessThan(-0.15);
  });

  it('is byte-for-byte deterministic, folds -0 to +0, drops degenerate tris, and respects authored smooth meshes', () => {
    const cyl = makeUnsharedCylinder(12, { withCaps: true });
    // Inject a -0 coordinate and a degenerate triangle at the end.
    cyl.positions[0] = -0;
    const degIdx = new Uint32Array(cyl.indices.length + 3);
    degIdx.set(cyl.indices, 0);
    degIdx[cyl.indices.length] = 0;
    degIdx[cyl.indices.length + 1] = 0;
    degIdx[cyl.indices.length + 2] = 1;
    cyl.indices = degIdx;

    const a = weldAndSmoothSourceMesh(cyl);
    const b = weldAndSmoothSourceMesh(cyl);
    expect(meshDigest(a)).toBe(meshDigest(b));
    expect(a.indices.length / 3).toBe(48);
    expect(Object.is(a.positions[0], -0)).toBe(false);

    // Smooth output has shared vertices + smooth interior normals -> hasAuthoredSmoothNormals is true.
    expect(hasAuthoredSmoothNormals(cyl)).toBe(false);
    expect(hasAuthoredSmoothNormals(a)).toBe(true);
    expect(weldMeshIfNeeded(a)).toBe(a);
    expect(weldMeshIfNeeded(cyl)).not.toBe(cyl);
  });
});
