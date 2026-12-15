import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  DigMesherScratch,
  meshDensityChunk,
  meshDensityChunkTs,
  packDigVertices,
} from './surface-nets.ts';
import {
  DIG_FOUNDATION_FLAG,
  DIG_MATERIAL_MASK,
  DIG_VERTEX_STRIDE_BYTES,
  type DigChunkMesh,
  UNTOUCHED_FACE,
} from './types.ts';
import { SURFACE_NETS_WASM_B64 } from './wasm/bytes.ts';
import { isSurfaceNetsWasmAvailable, runSurfaceNetsWasm } from './wasm/runtime.ts';

function fillField(
  span: number,
  fn: (s: number, u: number, h: number) => number,
  matFn: (s: number, u: number, h: number) => number = () => 2,
  opts: { pad?: number; voxelSizeM?: number; quantise?: boolean } = {},
) {
  const pad = opts.pad ?? 1;
  const voxelSizeM = opts.voxelSizeM ?? 1;
  const size = span + 2 * pad;
  const total = size * size * size;
  const sdf = opts.quantise ? new Int8Array(total) : new Float32Array(total);
  const material = new Uint8Array(total);
  for (let lh = 0; lh < size; lh++) {
    const h = (lh - pad) * voxelSizeM;
    for (let lu = 0; lu < size; lu++) {
      const u = (lu - pad) * voxelSizeM;
      for (let ls = 0; ls < size; ls++) {
        const s = (ls - pad) * voxelSizeM;
        const idx = (lh * size + lu) * size + ls;
        const v = fn(s, u, h);
        sdf[idx] = opts.quantise ? Math.max(-127, Math.min(127, Math.round((v / 2) * 127))) : v;
        material[idx] = matFn(s, u, h);
      }
    }
  }
  return { size, pad, voxelSizeM, sdf, material };
}

function triCross(
  mesh: DigChunkMesh,
  triIndex: number,
): { nx: number; ny: number; nz: number; area2: number; cx: number; cy: number; cz: number } {
  const i0 = (mesh.indices[triIndex * 3] ?? 0) * 3;
  const i1 = (mesh.indices[triIndex * 3 + 1] ?? 0) * 3;
  const i2 = (mesh.indices[triIndex * 3 + 2] ?? 0) * 3;
  const x0 = mesh.positions[i0] ?? 0;
  const y0 = mesh.positions[i0 + 1] ?? 0;
  const z0 = mesh.positions[i0 + 2] ?? 0;
  const x1 = mesh.positions[i1] ?? 0;
  const y1 = mesh.positions[i1 + 1] ?? 0;
  const z1 = mesh.positions[i1 + 2] ?? 0;
  const x2 = mesh.positions[i2] ?? 0;
  const y2 = mesh.positions[i2 + 1] ?? 0;
  const z2 = mesh.positions[i2 + 2] ?? 0;
  const e1x = x1 - x0;
  const e1y = y1 - y0;
  const e1z = z1 - z0;
  const e2x = x2 - x0;
  const e2y = y2 - y0;
  const e2z = z2 - z0;
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  return {
    nx,
    ny,
    nz,
    area2: Math.hypot(nx, ny, nz),
    cx: (x0 + x1 + x2) / 3,
    cy: (y0 + y1 + y2) / 3,
    cz: (z0 + z1 + z2) / 3,
  };
}

function assertValidMesh(mesh: DigChunkMesh): void {
  expect(mesh.indexCount % 3).toBe(0);
  expect(mesh.positions.length).toBe(mesh.vertexCount * 3);
  expect(mesh.normals.length).toBe(mesh.vertexCount * 4);
  expect(mesh.materials.length).toBe(mesh.vertexCount);
  expect(mesh.indices.length).toBe(mesh.indexCount);
  for (let i = 0; i < mesh.vertexCount; i++) {
    expect(Number.isFinite(mesh.positions[i * 3])).toBe(true);
    expect(Number.isFinite(mesh.positions[i * 3 + 1])).toBe(true);
    expect(Number.isFinite(mesh.positions[i * 3 + 2])).toBe(true);
    const nx = (mesh.normals[i * 4] ?? 0) / 127;
    const ny = (mesh.normals[i * 4 + 1] ?? 0) / 127;
    const nz = (mesh.normals[i * 4 + 2] ?? 0) / 127;
    expect(Math.hypot(nx, ny, nz)).toBeGreaterThan(0.95);
    expect(mesh.normals[i * 4 + 3]).toBe(0);
  }
  const triCount = mesh.indexCount / 3;
  for (let t = 0; t < triCount; t++) {
    expect(mesh.indices[t * 3]).toBeLessThan(mesh.vertexCount);
    expect(mesh.indices[t * 3 + 1]).toBeLessThan(mesh.vertexCount);
    expect(mesh.indices[t * 3 + 2]).toBeLessThan(mesh.vertexCount);
    expect(triCross(mesh, t).area2).toBeGreaterThan(1e-9);
  }
}

describe('meshDensityChunk (Naive Surface Nets)', () => {
  it('returns empty mesh immediately for uniformly solid or uniformly air chunks', () => {
    const solid = fillField(16, () => 1.5, undefined, { quantise: true });
    const air = fillField(16, () => -1.5, undefined, { quantise: true });
    expect(meshDensityChunk(solid)).toMatchObject({ vertexCount: 0, indexCount: 0 });
    expect(meshDensityChunk(air)).toMatchObject({ vertexCount: 0, indexCount: 0 });
  });

  it('extracts a planar floor matching height within 1e-4 m with outward +h CW winding and supports Int8Array + negative-solid polarity', () => {
    const planeH = 6.375;
    const chunk = fillField(16, (_s, _u, h) => planeH - h);
    const mesh = meshDensityChunk(chunk);
    assertValidMesh(mesh);
    expect(mesh.indexCount).toBe(16 * 16 * 6);
    for (let i = 0; i < mesh.vertexCount; i++) {
      expect(Math.abs((mesh.positions[i * 3 + 2] ?? 0) - planeH)).toBeLessThan(1e-4);
      expect(mesh.normals[i * 4 + 2]).toBe(127);
    }
    for (let t = 0; t < mesh.indexCount / 3; t++) {
      const c = triCross(mesh, t);
      expect(c.nz).toBeGreaterThan(0);
      expect(Math.abs(c.nx)).toBeLessThan(1e-5);
      expect(Math.abs(c.ny)).toBeLessThan(1e-5);
    }

    // Tunnel ceiling (solid above planeH, air below) winds with -h outward cross product.
    const negSolid = fillField(16, (_s, _u, h) => h - planeH);
    const ceiling = meshDensityChunk(negSolid);
    assertValidMesh(ceiling);
    for (let t = 0; t < ceiling.indexCount / 3; t++) {
      expect(triCross(ceiling, t).nz).toBeLessThan(0);
    }

    // Flipping positiveIsSolid on the negative-inside SDF recovers the upward-facing floor.
    const flipped = meshDensityChunk({ ...negSolid, positiveIsSolid: false });
    expect(flipped.indexCount).toBe(mesh.indexCount);
    for (let t = 0; t < flipped.indexCount / 3; t++) {
      expect(triCross(flipped, t).nz).toBeGreaterThan(0);
    }

    // Quantised Int8Array matches m2-digging-volume directly (2 / 127 ~= 0.0157 m step).
    const quant = fillField(16, (_s, _u, h) => planeH - h, undefined, { quantise: true });
    const qMesh = meshDensityChunk(quant);
    assertValidMesh(qMesh);
    for (let i = 0; i < qMesh.vertexCount; i++) {
      expect(Math.abs((qMesh.positions[i * 3 + 2] ?? 0) - planeH)).toBeLessThan(0.02);
    }
  });

  it('extracts closed spherical cavity and horizontal tunnel with inward-into-air winding', () => {
    // Spherical cavity: air inside radius 5 m, solid outside.
    const cavity = fillField(16, (s, u, h) => Math.hypot(s - 8, u - 8, h - 8) - 5.25);
    const cavMesh = meshDensityChunk(cavity);
    assertValidMesh(cavMesh);
    expect(cavMesh.indexCount).toBeGreaterThan(600);
    for (let t = 0; t < cavMesh.indexCount / 3; t++) {
      const c = triCross(cavMesh, t);
      const toCenterDot = c.nx * (8 - c.cx) + c.ny * (8 - c.cy) + c.nz * (8 - c.cz);
      expect(toCenterDot).toBeGreaterThan(0);
    }

    // Horizontal tunnel running along +s with circular cross section in (u, h).
    const tunnel = fillField(16, (_s, u, h) => Math.hypot(u - 8, h - 8) - 3.5);
    const tunMesh = meshDensityChunk(tunnel);
    assertValidMesh(tunMesh);
    expect(tunMesh.indexCount).toBeGreaterThan(400);
    for (let t = 0; t < tunMesh.indexCount / 3; t++) {
      const c = triCross(tunMesh, t);
      const toAxisDot = c.ny * (8 - c.cy) + c.nz * (8 - c.cz);
      expect(toAxisDot).toBeGreaterThan(0);
    }

    // Verify all directed edges in the closed cavity are matched oppositely (watertight 2-manifold).
    const edgeCounts = new Map<string, number>();
    const triCount = cavMesh.indexCount / 3;
    for (let t = 0; t < triCount; t++) {
      const v0 = cavMesh.indices[t * 3] ?? 0;
      const v1 = cavMesh.indices[t * 3 + 1] ?? 0;
      const v2 = cavMesh.indices[t * 3 + 2] ?? 0;
      for (const [a, b] of [
        [v0, v1],
        [v1, v2],
        [v2, v0],
      ] as const) {
        const key = `${a}:${b}`;
        edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
      }
    }
    for (const [key, count] of edgeCounts) {
      expect(count).toBe(1);
      const [a, b] = key.split(':');
      expect(edgeCounts.get(`${b}:${a}`)).toBe(1);
    }
  });

  it('stitches adjacent edited chunks with identical world positions and normals across their shared seam', () => {
    const span = 16;
    const worldDensity = (ws: number, wu: number, wh: number) =>
      7.4 + 1.8 * Math.sin(ws * 0.27) * Math.cos(wu * 0.31) - wh;
    const left = meshDensityChunk(fillField(span, (s, u, h) => worldDensity(s, u, h)));
    const right = meshDensityChunk(fillField(span, (s, u, h) => worldDensity(s + span, u, h)));
    assertValidMesh(left);
    assertValidMesh(right);

    const keyOf = (s: number, u: number, h: number) =>
      `${Math.round(s * 1e4)},${Math.round(u * 1e4)},${Math.round(h * 1e4)}`;
    const leftSeam = new Map<string, [number, number, number]>();
    for (let i = 0; i < left.vertexCount; i++) {
      const ws = left.positions[i * 3] ?? 0;
      if (ws > span - 1 && ws <= span) {
        leftSeam.set(keyOf(ws, left.positions[i * 3 + 1] ?? 0, left.positions[i * 3 + 2] ?? 0), [
          left.normals[i * 4] ?? 0,
          left.normals[i * 4 + 1] ?? 0,
          left.normals[i * 4 + 2] ?? 0,
        ]);
      }
    }
    expect(leftSeam.size).toBeGreaterThanOrEqual(span);

    let matched = 0;
    for (let i = 0; i < right.vertexCount; i++) {
      const localS = right.positions[i * 3] ?? 0;
      if (localS > -1 && localS <= 0) {
        const ws = localS + span;
        const n = leftSeam.get(
          keyOf(ws, right.positions[i * 3 + 1] ?? 0, right.positions[i * 3 + 2] ?? 0),
        );
        expect(n).toBeDefined();
        expect(n).toEqual([
          right.normals[i * 4] ?? 0,
          right.normals[i * 4 + 1] ?? 0,
          right.normals[i * 4 + 2] ?? 0,
        ]);
        matched += 1;
      }
    }
    expect(matched).toBe(leftSeam.size);
  });

  it('snaps untouched border faces to the supplied height field and flags exposed foundation vertices', () => {
    const heightAt = (s: number, u: number) => 106.2 + 0.05 * u + 0.01 * s;
    const originH = 100;
    const foundationId = 5;
    const base = fillField(
      16,
      (s, u, h) => heightAt(s, u) - (originH + h),
      (_s, _u, h) => (h <= 6 ? foundationId : 2),
      { quantise: true },
    );
    const mesh = meshDensityChunk({
      ...base,
      foundationMaterialId: foundationId,
      untouchedFaces: UNTOUCHED_FACE.negS | UNTOUCHED_FACE.posS,
      originH,
      heightAt,
      normalAt: (_s, _u, out) => {
        out[0] = 0;
        out[1] = 0;
        out[2] = 1;
      },
    });
    assertValidMesh(mesh);
    let negSSnapped = 0;
    let posSSnapped = 0;
    let foundationVerts = 0;
    for (let i = 0; i < mesh.vertexCount; i++) {
      const s = mesh.positions[i * 3] ?? 0;
      const u = mesh.positions[i * 3 + 1] ?? 0;
      const h = mesh.positions[i * 3 + 2] ?? 0;
      if (s === 0) {
        expect(Math.abs(h - (heightAt(0, u) - originH))).toBeLessThan(1e-5);
        expect(mesh.normals[i * 4 + 2]).toBe(127);
        negSSnapped += 1;
      }
      if (s === 16) {
        expect(Math.abs(h - (heightAt(16, u) - originH))).toBeLessThan(1e-5);
        posSSnapped += 1;
      }
      const m = mesh.materials[i] ?? 0;
      if ((m & DIG_FOUNDATION_FLAG) !== 0) {
        expect(m & DIG_MATERIAL_MASK).toBe(foundationId);
        foundationVerts += 1;
      }
    }
    expect(negSSnapped).toBeGreaterThan(0);
    expect(posSSnapped).toBeGreaterThan(0);
    expect(foundationVerts).toBeGreaterThan(0);
  });

  it('produces byte-identical output deterministically, supports subsample=2 far LOD, and packs 20-byte vertices', () => {
    const chunk = fillField(
      16,
      (s, u, h) => 8.3 + 2.1 * Math.sin(s * 0.4) + 1.4 * Math.cos(u * 0.35) - h,
      (_s, _u, h) => (h < 7 ? 3 : 2),
      { quantise: true },
    );
    const a = meshDensityChunk(chunk);
    const b = meshDensityChunk(chunk);
    expect(a.positions).toEqual(b.positions);
    expect(a.normals).toEqual(b.normals);
    expect(a.materials).toEqual(b.materials);
    expect(a.indices).toEqual(b.indices);

    const packed = packDigVertices(a);
    expect(packed.byteLength).toBe(a.vertexCount * DIG_VERTEX_STRIDE_BYTES);
    const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
    expect(dv.getFloat32(0, true)).toBe(a.positions[0]);
    expect(dv.getInt8(12)).toBe(a.normals[0]);
    expect(dv.getUint8(16)).toBe(a.materials[0]);

    const paddedChunk = fillField(
      16,
      (s, u, h) => 8.3 + 2.1 * Math.sin(s * 0.4) + 1.4 * Math.cos(u * 0.35) - h,
      (_s, _u, h) => (h < 7 ? 3 : 2),
      { pad: 2, quantise: true },
    );
    const lod1 = meshDensityChunk({ ...paddedChunk, subsample: 2 });
    assertValidMesh(lod1);
    expect(lod1.indexCount).toBeGreaterThan(0);
    expect(lod1.indexCount).toBeLessThan(a.indexCount / 2);
  });

  it('preserves a subsurface cavity next to an untouched face without stretching it to the surface', () => {
    const surfaceH = 12.4;
    const chunk = fillField(16, (s, u, h) => {
      const ground = surfaceH - h;
      const cavity = Math.hypot(s - 15, u - 8, h - 4.5) - 1.6;
      return Math.min(ground, cavity);
    });
    const mesh = meshDensityChunk({
      ...chunk,
      untouchedFaces: UNTOUCHED_FACE.posS,
      heightAt: () => surfaceH,
    });
    assertValidMesh(mesh);
    let cavityNearWall = 0;
    let stretched = 0;
    for (let i = 0; i < mesh.vertexCount; i++) {
      const s = mesh.positions[i * 3] ?? 0;
      const u = mesh.positions[i * 3 + 1] ?? 0;
      const h = mesh.positions[i * 3 + 2] ?? 0;
      if (s > 14.5 && Math.abs(u - 8) < 2 && h < 8) {
        cavityNearWall += 1;
        expect(s).toBeLessThan(16);
      }
      if (s === 16 && h > 7 && h < surfaceH - 0.1) stretched += 1;
    }
    expect(cavityNearWall).toBeGreaterThan(0);
    expect(stretched).toBe(0);
  });

  it('tests only boundary-plane corners (ds=1 on S faces, du=1 on U faces) when deciding sloped face snapping', () => {
    const span = 8;
    const pad = 1;
    const size = span + 2 * pad;
    const idxOf = (s: number, u: number, h: number) =>
      ((h + pad) * size + (u + pad)) * size + (s + pad);

    // posS face (s = 8) all air inside cell s=[7,8], u=[4,5], h=[4,5], while interior s=7 corner (v2) is solid.
    const sChunk = fillField(span, () => -1);
    sChunk.sdf[idxOf(7, 5, 4)] = 1;
    const sMesh = meshDensityChunk({
      ...sChunk,
      untouchedFaces: UNTOUCHED_FACE.posS,
      heightAt: (_s, u) => (u <= 4 ? 4.2 : 5.4),
    });
    assertValidMesh(sMesh);
    expect(sMesh.vertexCount).toBe(8);
    for (let i = 0; i < sMesh.vertexCount; i++) {
      expect(sMesh.positions[i * 3]).toBeLessThan(8);
    }

    // Symmetrically, posU face (u = 8) all air while interior u=7 corner (v1) is solid must never snap to u = 8.
    const uChunk = fillField(span, () => -1);
    uChunk.sdf[idxOf(5, 7, 4)] = 1;
    const uMesh = meshDensityChunk({
      ...uChunk,
      untouchedFaces: UNTOUCHED_FACE.posU,
      heightAt: (s, _u) => (s <= 4 ? 4.2 : 5.4),
    });
    assertValidMesh(uMesh);
    expect(uMesh.vertexCount).toBe(8);
    for (let i = 0; i < uMesh.vertexCount; i++) {
      expect(uMesh.positions[i * 3 + 1]).toBeLessThan(8);
    }
  });

  it('snaps an untouched border on a nonlinear quadratic height field onto the exact piecewise-linear terrain boundary polyline', () => {
    const heightAt = (_s: number, u: number) => 6.2 + 0.1 * u * u;
    const chunk = fillField(16, (s, u, h) => heightAt(s, u) - h);
    const mesh = meshDensityChunk({
      ...chunk,
      untouchedFaces: UNTOUCHED_FACE.negS,
      heightAt,
    });
    assertValidMesh(mesh);
    const seenIntU = new Set<number>();
    for (let i = 0; i < mesh.vertexCount; i++) {
      const s = mesh.positions[i * 3] ?? 0;
      if (s !== 0) continue;
      const u = mesh.positions[i * 3 + 1] ?? 0;
      const h = mesh.positions[i * 3 + 2] ?? 0;
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThanOrEqual(16);
      const u0 = Math.min(15, Math.floor(u));
      const t = u - u0;
      const edgeH = heightAt(0, u0) * (1 - t) + heightAt(0, u0 + 1) * t;
      expect(Math.abs(h - edgeH)).toBeLessThan(1e-5);
      if (Math.abs(u - Math.round(u)) < 1e-6) seenIntU.add(Math.round(u));
    }
    // Every integer terrain vertex inside the chunk vertical extent (h < 16 -> u = 0..9) matches exactly.
    for (let u = 0; u <= 9; u++) {
      expect(seenIntU.has(u), `missing snapped terrain boundary vertex u=${u}`).toBe(true);
    }
  });

  it('stitches adjacent far-LOD chunks seamlessly for both pad=2 subsample=2 and pre-coarsened voxelSizeM=2', () => {
    const spanM = 16;
    const worldFn = (ws: number, _wu: number, wh: number) => 5 + 0.1 * ws - wh;
    const checkSeam = (left: DigChunkMesh, right: DigChunkMesh) => {
      assertValidMesh(left);
      assertValidMesh(right);
      const keyOf = (s: number, u: number, h: number) =>
        `${Math.round(s * 1e4)},${Math.round(u * 1e4)},${Math.round(h * 1e4)}`;
      const leftSeam = new Map<string, [number, number, number]>();
      for (let i = 0; i < left.vertexCount; i++) {
        const ws = left.positions[i * 3] ?? 0;
        if (ws > spanM - 2 && ws <= spanM) {
          leftSeam.set(keyOf(ws, left.positions[i * 3 + 1] ?? 0, left.positions[i * 3 + 2] ?? 0), [
            left.normals[i * 4] ?? 0,
            left.normals[i * 4 + 1] ?? 0,
            left.normals[i * 4 + 2] ?? 0,
          ]);
        }
      }
      expect(leftSeam.size).toBeGreaterThanOrEqual(8);
      let matched = 0;
      for (let i = 0; i < right.vertexCount; i++) {
        const localS = right.positions[i * 3] ?? 0;
        if (localS > -2 && localS <= 0) {
          const n = leftSeam.get(
            keyOf(localS + spanM, right.positions[i * 3 + 1] ?? 0, right.positions[i * 3 + 2] ?? 0),
          );
          expect(n).toEqual([
            right.normals[i * 4] ?? 0,
            right.normals[i * 4 + 1] ?? 0,
            right.normals[i * 4 + 2] ?? 0,
          ]);
          matched += 1;
        }
      }
      expect(matched).toBe(leftSeam.size);
    };

    checkSeam(
      meshDensityChunk({
        ...fillField(16, (s, u, h) => worldFn(s, u, h), undefined, { pad: 2 }),
        subsample: 2,
      }),
      meshDensityChunk({
        ...fillField(16, (s, u, h) => worldFn(s + spanM, u, h), undefined, { pad: 2 }),
        subsample: 2,
      }),
    );
    checkSeam(
      meshDensityChunk(
        fillField(8, (s, u, h) => worldFn(s, u, h), undefined, { pad: 1, voxelSizeM: 2 }),
      ),
      meshDensityChunk(
        fillField(8, (s, u, h) => worldFn(s + spanM, u, h), undefined, { pad: 1, voxelSizeM: 2 }),
      ),
    );
  });

  it('validates invalid chunk dimensions cleanly', () => {
    const small = { size: 4, pad: 2, sdf: new Int8Array(64), material: new Uint8Array(64) };
    expect(() => meshDensityChunk(small)).toThrow(RangeError);
    const shortBuf = { size: 4, pad: 1, sdf: new Int8Array(8), material: new Uint8Array(64) };
    expect(() => meshDensityChunk(shortBuf)).toThrow(RangeError);
    const insufficientPad = {
      size: 6,
      pad: 1,
      subsample: 2 as const,
      sdf: new Int8Array(216),
      material: new Uint8Array(216),
    };
    expect(() => meshDensityChunk(insufficientPad)).toThrow(RangeError);
    const oddSub = {
      size: 7,
      pad: 2,
      subsample: 2 as const,
      sdf: new Int8Array(343),
      material: new Uint8Array(343),
    };
    expect(() => meshDensityChunk(oddSub)).toThrow(RangeError);
  });

  it('meshes a half-filled noisy 32^3 chunk within budget', async () => {
    const chunk = fillField(
      32,
      (s, u, h) =>
        16.2 + 3.5 * Math.sin(s * 0.23) * Math.cos(u * 0.19) + 1.7 * Math.sin((s + u) * 0.41) - h,
      undefined,
      { quantise: true },
    );
    const scratch = new DigMesherScratch();
    const warmMesh = meshDensityChunk(chunk, scratch);
    expect(warmMesh.indexCount).toBeGreaterThan(5_000);
    const m = await measureBudget(() => meshDensityChunk(chunk, scratch), {
      rounds: 5,
      warmups: 1,
      pauseMs: 5,
    });
    console.log(
      `[m2-digging-mesh] 32^3 noisy chunk best=${m.ms.toFixed(3)} ms, ${m.normalisedMs.toFixed(3)} ms after runner factor ${m.runnerFactor.toFixed(2)} (budget 2 ms)`,
    );
    // Real worker budget is 2 ms (docs/tasks/m2-digging-mesh.md); CI asserts 10x per AGENTS.md rule 9.
    expect(m.normalisedMs).toBeLessThan(20);
  });

  it('keeps positions, bounds, and normals finite when heightAt, originH, or normalAt return non-finite values', () => {
    const base = fillField(8, (_s, _u, h) => 4.2 - h);
    const mesh = meshDensityChunk({
      ...base,
      untouchedFaces: UNTOUCHED_FACE.negS | UNTOUCHED_FACE.posU,
      originH: 0,
      heightAt: (ls) => (ls === 0 ? Number.POSITIVE_INFINITY : Number.NaN),
      normalAt: (_ls, _lu, out) => {
        out[0] = Number.POSITIVE_INFINITY;
        out[1] = 0;
        out[2] = 0;
      },
    });
    expect(mesh.vertexCount).toBeGreaterThan(0);
    expect(mesh.indexCount).toBeGreaterThan(0);
    for (let i = 0; i < mesh.positions.length; i++) {
      expect(Number.isFinite(mesh.positions[i])).toBe(true);
    }
    expect(Number.isFinite(mesh.bounds.minS)).toBe(true);
    expect(Number.isFinite(mesh.bounds.maxH)).toBe(true);
    for (let v = 0; v < mesh.vertexCount; v++) {
      const nx = mesh.normals[v * 4] ?? 0;
      const ny = mesh.normals[v * 4 + 1] ?? 0;
      const nz = mesh.normals[v * 4 + 2] ?? 0;
      expect(Math.hypot(nx, ny, nz)).toBeGreaterThan(100);
    }
  });

  it('matches TypeScript reference bit-for-bit across Int8, Float32, polarity, LOD1, foundation, checkerboard, and scratch isolation (#1094)', () => {
    expect(isSurfaceNetsWasmAvailable()).toBe(true);

    const assertBitExact = (label: string, wasmMesh: DigChunkMesh, tsMesh: DigChunkMesh) => {
      expect(wasmMesh.vertexCount, `${label} vertexCount`).toBe(tsMesh.vertexCount);
      expect(wasmMesh.indexCount, `${label} indexCount`).toBe(tsMesh.indexCount);
      expect(wasmMesh.bounds, `${label} bounds`).toEqual(tsMesh.bounds);
      expect(wasmMesh.positions, `${label} positions`).toEqual(tsMesh.positions);
      expect(wasmMesh.normals, `${label} normals`).toEqual(tsMesh.normals);
      expect(wasmMesh.materials, `${label} materials`).toEqual(tsMesh.materials);
      expect(wasmMesh.indices, `${label} indices`).toEqual(tsMesh.indices);
    };

    const noisy32 = fillField(
      32,
      (s, u, h) =>
        16.2 + 3.5 * Math.sin(s * 0.23) * Math.cos(u * 0.19) + 1.7 * Math.sin((s + u) * 0.41) - h,
      (s, u, h) => (h < 14 ? 5 : ((s + u) & 3) + 1),
      { quantise: true },
    );
    const cavityF32 = fillField(
      16,
      (s, u, h) => Math.hypot(s - 8, u - 8, h - 8) - 5.25,
      (s, _u, h) => (s + h < 12 ? 3 : 4),
    );
    const negI8 = fillField(
      16,
      (s, u, h) => h - (7.6 + 1.9 * Math.cos(s * 0.3) - 1.2 * Math.sin(u * 0.25)),
      (_s, _u, h) => (h > 9 ? 7 : 2),
      { quantise: true },
    );
    // Include -128 extreme Int8 value with negative polarity (`-128 * -1 = +128`).
    negI8.sdf[0] = -128;
    const lod1 = fillField(
      16,
      (s, u, h) => 8.3 + 2.1 * Math.sin(s * 0.4) + 1.4 * Math.cos(u * 0.35) - h,
      (_s, _u, h) => (h < 7 ? 3 : 2),
      { pad: 2, quantise: true },
    );
    // Dense 3D checkerboard exercises the WASM Pass 2 index-capacity growth path.
    const checker = fillField(
      16,
      (s, u, h) => (((s + u + h) & 1) === 0 ? 1 : -1),
      (s, u, h) => ((s ^ u ^ h) & 3) + 1,
      { quantise: true },
    );

    const cases = [
      { label: 'noisy32-i8-foundation', chunk: { ...noisy32, foundationMaterialId: 5 } },
      { label: 'cavity-f32', chunk: cavityF32 },
      { label: 'neg-polarity-i8', chunk: { ...negI8, positiveIsSolid: false } },
      { label: 'neg-polarity-f32', chunk: { ...cavityF32, positiveIsSolid: false } },
      { label: 'lod1-subsample2', chunk: { ...lod1, subsample: 2 as const } },
      { label: 'checkerboard-overflow', chunk: checker },
      { label: 'uniform-solid', chunk: fillField(8, () => 1, undefined, { quantise: true }) },
      { label: 'uniform-air', chunk: fillField(8, () => -1, undefined, { quantise: true }) },
    ];

    const wasmScratch = new DigMesherScratch();
    const tsScratch = new DigMesherScratch();
    for (const { label, chunk } of cases) {
      assertBitExact(
        label,
        meshDensityChunk(chunk, wasmScratch),
        meshDensityChunkTs(chunk, tsScratch),
      );
    }

    // Separate scratch instances must never alias WASM linear memory across calls.
    const meshA = meshDensityChunk(cavityF32);
    const snapA = new Float32Array(meshA.positions);
    const meshB = meshDensityChunk(noisy32);
    expect(meshB.vertexCount).not.toBe(meshA.vertexCount);
    expect(meshA.positions).toEqual(snapA);
  });

  it('returns null cleanly from runSurfaceNetsWasm on invalid dimensions, truncated buffers, or >256 MiB / >2 GiB sizes (#1893)', () => {
    const scratch = new DigMesherScratch();
    const valid = fillField(8, (_s, _u, h) => 4.2 - h, undefined, { quantise: true });

    // Non-finite / non-integer / out-of-range parameters return null instead of trapping.
    expect(runSurfaceNetsWasm(valid, Number.NaN, 1, 8, 1, 1, -1, 1, scratch)).toBeNull();
    expect(runSurfaceNetsWasm(valid, 10, 1, 8, 0, 1, -1, 1, scratch)).toBeNull();
    expect(runSurfaceNetsWasm(valid, 10, 1, 7, 2, 1, -1, 1, scratch)).toBeNull();
    expect(runSurfaceNetsWasm(valid, 10, 1, 8, 1, 0, -1, 1, scratch)).toBeNull();
    expect(runSurfaceNetsWasm(valid, 10, 1, 8, 1, 1, -1, Number.NaN, scratch)).toBeNull();
    expect(runSurfaceNetsWasm(valid, 10, 1, 8, 1, 1, -1, 0, scratch)).toBeNull();

    // Truncated sdf / material buffers return null cleanly.
    const shortSdf = { ...valid, sdf: new Int8Array(10) };
    expect(runSurfaceNetsWasm(shortSdf, 10, 1, 8, 1, 1, -1, 1, scratch)).toBeNull();
    const shortMat = { ...valid, material: new Uint8Array(10) };
    expect(runSurfaceNetsWasm(shortMat, 10, 1, 8, 1, 1, -1, 1, scratch)).toBeNull();

    // Huge dimensions that would overflow 8 MiB or wrap bitwise int32 align8 return null cleanly.
    const hugeFake = {
      size: 1024,
      pad: 1,
      sdf: { length: 1024 ** 3 } as unknown as Int8Array,
      material: new Uint8Array(0),
    };
    expect(runSurfaceNetsWasm(hugeFake, 1024, 1, 1022, 1, 1, -1, 1, scratch)).toBeNull();
    // Genuine Int8Array/Uint8Array with size exceeding MAX_WASM_MEMORY_BYTES (8 MiB) also returns null without growing WASM memory.
    const stubInt8 = Object.create(Int8Array.prototype, { length: { value: 300 ** 3 } });
    const stubMat = Object.create(Uint8Array.prototype, { length: { value: 300 ** 3 } });
    expect(
      runSurfaceNetsWasm(
        { size: 300, pad: 1, sdf: stubInt8, material: stubMat },
        300,
        1,
        298,
        1,
        1,
        -1,
        1,
        scratch,
      ),
    ).toBeNull();

    // Compiled module fits <= 4096 B, bounds linear memory at 128 pages (8 MiB) and rejects further growth (#5830, #6723).
    const wasmBytes = Uint8Array.from(atob(SURFACE_NETS_WASM_B64), (c) => c.charCodeAt(0));
    expect(wasmBytes.length).toBeLessThanOrEqual(4096);
    expect(wasmBytes).toContain(0xfd);
    const mod = new WebAssembly.Module(wasmBytes);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);
    expect(() => mem.grow(128)).toThrow(RangeError);
  });
});
