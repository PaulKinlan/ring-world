// Sculpted geometric primitives for modular fauna synthesis (`#5675`):
// oriented ellipsoids, tapered beveled plates/crests, and toroidal rings.
import type { FaunaMaterialId } from '../types.ts';
import { clamp01, lerp, rotatePoint, type SplineMeshBuilder, type Vec3 } from './mesh-builder.ts';

const TWO_PI = Math.PI * 2;

export interface EllipsoidOptions {
  readonly part: number;
  readonly segU: number;
  readonly segV: number;
  readonly tone: number;
  readonly topTone?: number;
  readonly mat: FaunaMaterialId;
  readonly topMat?: FaunaMaterialId;
  readonly ao?: number;
  readonly yaw?: number;
  readonly pitch?: number;
  readonly roll?: number;
  readonly uStart?: number;
  readonly uEnd?: number;
}

export interface PlateOptions {
  readonly part: number;
  readonly tone: number;
  readonly topTone?: number;
  readonly mat: FaunaMaterialId;
  readonly topMat?: FaunaMaterialId;
  readonly ao?: number;
  readonly yaw?: number;
  readonly pitch?: number;
  readonly roll?: number;
  readonly tipScaleX?: number;
  readonly tipScaleY?: number;
  readonly uCenter?: number;
  readonly vBase?: number;
  readonly creaseDeg?: number;
}

export interface RingOptions {
  readonly part: number;
  readonly majorSegs: number;
  readonly minorSegs: number;
  readonly tone: number;
  readonly mat: FaunaMaterialId;
  readonly pitch?: number;
  readonly roll?: number;
  readonly ao?: number;
  readonly uBase?: number;
}

/** Connects two closed vertex rings with outward-oriented CW quads (zero per-quad allocations). */
export function connectRingPair(
  b: SplineMeshBuilder,
  r0: readonly number[],
  r1: readonly number[],
  c0: Vec3,
  c1: Vec3,
): void {
  const n = r0.length;
  const mx = (c0[0] + c1[0]) * 0.5;
  const my = (c0[1] + c1[1]) * 0.5;
  const mz = (c0[2] + c1[2]) * 0.5;
  for (let s = 0; s < n; s++) {
    const sn = (s + 1) % n;
    b.addQuadFromCenter(
      r0[s] as number,
      r0[sn] as number,
      r1[sn] as number,
      r1[s] as number,
      mx,
      my,
      mz,
    );
  }
}

/** Sculpted oriented ellipsoid (skulls, eyes, carapace domes, clubs, biolum sacs). */
export function addEllipsoid(
  b: SplineMeshBuilder,
  center: Vec3,
  radii: Vec3,
  opts: EllipsoidOptions,
): void {
  const segU = Math.max(4, Math.floor(opts.segU));
  const segV = Math.max(3, Math.floor(opts.segV));
  const yaw = opts.yaw ?? 0;
  const pitch = opts.pitch ?? 0;
  const roll = opts.roll ?? 0;
  const u0 = opts.uStart ?? 0;
  const u1 = opts.uEnd ?? 1;

  b.beginPart();
  const grid: number[][] = [];
  for (let iv = 0; iv <= segV; iv++) {
    const phi = (iv / segV) * Math.PI;
    const sp = Math.sin(phi);
    const cp = Math.cos(phi);
    const row: number[] = [];
    for (let iu = 0; iu < segU; iu++) {
      const theta = (iu / segU) * TWO_PI;
      const r = rotatePoint(
        sp * Math.cos(theta) * radii[0],
        sp * Math.sin(theta) * radii[1],
        cp * radii[2],
        yaw,
        pitch,
        roll,
      );
      const isTop = cp > 0.2;
      row.push(
        b.pushRaw(
          center[0] + r[0],
          center[1] + r[1],
          center[2] + r[2],
          isTop ? (opts.topTone ?? opts.tone) : opts.tone,
          opts.part,
          lerp(u0, u1, 0.5 - 0.5 * sp * Math.cos(theta)),
          clamp01(0.5 + 0.5 * cp),
          opts.ao ?? 1,
          isTop ? (opts.topMat ?? opts.mat) : opts.mat,
        ),
      );
    }
    grid.push(row);
  }

  const cx = center[0];
  const cy = center[1];
  const cz = center[2];
  for (let iv = 0; iv < segV; iv++) {
    const aRow = grid[iv] as number[];
    const bRow = grid[iv + 1] as number[];
    for (let iu = 0; iu < segU; iu++) {
      const inx = (iu + 1) % segU;
      const i0 = aRow[iu] as number;
      const i1 = aRow[inx] as number;
      const i2 = bRow[inx] as number;
      const i3 = bRow[iu] as number;
      if (iv > 0) b.addTriFromCenter(i0, i1, i2, cx, cy, cz);
      if (iv < segV - 1) b.addTriFromCenter(i0, i2, i3, cx, cy, cz);
    }
  }
  b.flushPart(60);
}

/** Tapered beveled 3D plate/crest/spine/fin prism with outward CW faces and crisp creases. */
export function addPlate(
  b: SplineMeshBuilder,
  center: Vec3,
  halfSize: Vec3,
  opts: PlateOptions,
): void {
  const yaw = opts.yaw ?? 0;
  const pitch = opts.pitch ?? 0;
  const roll = opts.roll ?? 0;
  const tipX = opts.tipScaleX ?? 0.45;
  const tipY = opts.tipScaleY ?? 0.35;
  const uC = opts.uCenter ?? 0.5;
  const vB = opts.vBase ?? 0.72;
  const topMat = opts.topMat ?? opts.mat;
  const topTone = opts.topTone ?? opts.tone;

  const corners: readonly Vec3[] = [
    [-halfSize[0], -halfSize[1], -halfSize[2]],
    [halfSize[0], -halfSize[1], -halfSize[2]],
    [halfSize[0], halfSize[1], -halfSize[2]],
    [-halfSize[0], halfSize[1], -halfSize[2]],
    [-halfSize[0] * tipX, -halfSize[1] * tipY, halfSize[2]],
    [halfSize[0] * tipX, -halfSize[1] * tipY, halfSize[2]],
    [halfSize[0] * tipX, halfSize[1] * tipY, halfSize[2]],
    [-halfSize[0] * tipX, halfSize[1] * tipY, halfSize[2]],
  ];
  b.beginPart();
  const ids: number[] = [];
  for (let i = 0; i < 8; i++) {
    const c = corners[i] as Vec3;
    const r = rotatePoint(c[0], c[1], c[2], yaw, pitch, roll);
    const isTop = i >= 4;
    ids.push(
      b.pushRaw(
        center[0] + r[0],
        center[1] + r[1],
        center[2] + r[2],
        isTop ? topTone : opts.tone,
        opts.part,
        clamp01(uC + (c[0] >= 0 ? -0.04 : 0.04)),
        clamp01(isTop ? Math.min(1, vB + 0.24) : vB),
        opts.ao ?? 1,
        isTop ? topMat : opts.mat,
      ),
    );
  }
  const faces: readonly (readonly [number, number, number, number, Vec3])[] = [
    [0, 3, 2, 1, [0, 0, -1]],
    [4, 5, 6, 7, [0, 0, 1]],
    [0, 1, 5, 4, [0, -1, 0]],
    [2, 3, 7, 6, [0, 1, 0]],
    [1, 2, 6, 5, [1, 0, 0]],
    [3, 0, 4, 7, [-1, 0, 0]],
  ];
  for (const [f0, f1, f2, f3, lh] of faces) {
    const hint = rotatePoint(lh[0], lh[1], lh[2], yaw, pitch, roll);
    b.addQuad(ids[f0] as number, ids[f1] as number, ids[f2] as number, ids[f3] as number, hint);
  }
  b.flushPart(opts.creaseDeg ?? 35);
}

/** Smooth toroidal collar / ring-thruster for constructs and ringed alien morphologies. */
export function addRing(
  b: SplineMeshBuilder,
  center: Vec3,
  majorR: number,
  minorR: number,
  opts: RingOptions,
): void {
  const maj = Math.max(6, Math.floor(opts.majorSegs));
  const min = Math.max(4, Math.floor(opts.minorSegs));
  const pitch = opts.pitch ?? 0;
  const roll = opts.roll ?? 0;
  const uBase = opts.uBase ?? 0.5;

  b.beginPart();
  const rings: number[][] = [];
  const ringCenters: Vec3[] = [];
  for (let i = 0; i < maj; i++) {
    const a = (i / maj) * TWO_PI;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const rc = rotatePoint(ca * majorR, sa * majorR, 0, 0, pitch, roll);
    ringCenters.push([center[0] + rc[0], center[1] + rc[1], center[2] + rc[2]]);
    const row: number[] = [];
    for (let j = 0; j < min; j++) {
      const bAng = (j / min) * TWO_PI;
      const cb = Math.cos(bAng);
      const sb = Math.sin(bAng);
      const rad = majorR + cb * minorR;
      const r = rotatePoint(ca * rad, sa * rad, sb * minorR, 0, pitch, roll);
      row.push(
        b.pushRaw(
          center[0] + r[0],
          center[1] + r[1],
          center[2] + r[2],
          opts.tone,
          opts.part,
          clamp01(uBase + 0.12 * ca),
          clamp01(0.5 + 0.5 * sb),
          opts.ao ?? 1,
          opts.mat,
        ),
      );
    }
    rings.push(row);
  }
  for (let i = 0; i < maj; i++) {
    connectRingPair(
      b,
      rings[i] as number[],
      rings[(i + 1) % maj] as number[],
      ringCenters[i] as Vec3,
      ringCenters[(i + 1) % maj] as Vec3,
    );
  }
  b.flushPart(60);
}
