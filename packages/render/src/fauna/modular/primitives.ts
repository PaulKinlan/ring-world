// Sculpted geometric primitives for modular fauna synthesis (`#5675`):
// oriented ellipsoids, tapered beveled plates/crests, and toroidal rings.
import type { FaunaMaterialId } from '../types.ts';
import {
  clamp,
  clamp01,
  lerp,
  rotatePoint,
  type SplineMeshBuilder,
  type Vec3,
} from './mesh-builder.ts';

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
  readonly sides?: number;
  readonly stacks?: number;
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

/** Sculpted oriented ellipsoid with welded north/south poles for seamless radial shading. */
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
  const uMid = lerp(u0, u1, 0.5);

  b.beginPart();
  const np = rotatePoint(0, 0, radii[2], yaw, pitch, roll);
  const northPole = b.pushRaw(
    center[0] + np[0],
    center[1] + np[1],
    center[2] + np[2],
    opts.topTone ?? opts.tone,
    opts.part,
    uMid,
    1,
    opts.ao ?? 1,
    opts.topMat ?? opts.mat,
  );

  const rings: number[][] = [];
  for (let iv = 1; iv < segV; iv++) {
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
    rings.push(row);
  }

  const sp = rotatePoint(0, 0, -radii[2], yaw, pitch, roll);
  const southPole = b.pushRaw(
    center[0] + sp[0],
    center[1] + sp[1],
    center[2] + sp[2],
    opts.tone,
    opts.part,
    uMid,
    0,
    opts.ao ?? 1,
    opts.mat,
  );

  const cx = center[0];
  const cy = center[1];
  const cz = center[2];
  const topRing = rings[0] as number[];
  const botRing = rings[rings.length - 1] as number[];
  for (let iu = 0; iu < segU; iu++) {
    const inx = (iu + 1) % segU;
    b.addTriFromCenter(northPole, topRing[iu] as number, topRing[inx] as number, cx, cy, cz);
    b.addTriFromCenter(southPole, botRing[inx] as number, botRing[iu] as number, cx, cy, cz);
  }
  for (let r = 0; r < rings.length - 1; r++) {
    connectRingPair(b, rings[r] as number[], rings[r + 1] as number[], center, center);
  }
  b.flushPart(68);
}

/** Smooth contoured lenticular blade/crest/spine/fin loft with welded flank normals. */
export function addPlate(
  b: SplineMeshBuilder,
  center: Vec3,
  halfSize: Vec3,
  opts: PlateOptions,
): void {
  const yaw = opts.yaw ?? 0;
  const pitch = opts.pitch ?? 0;
  const roll = opts.roll ?? 0;
  const tipX = clamp(opts.tipScaleX ?? 0.45, 0.15, 1);
  const tipY = clamp(opts.tipScaleY ?? 0.35, 0.15, 1);
  const uC = opts.uCenter ?? 0.5;
  const vB = opts.vBase ?? 0.72;
  const ao = opts.ao ?? 1;
  const topMat = opts.topMat ?? opts.mat;
  const topTone = opts.topTone ?? opts.tone;
  const sides = Math.max(4, Math.floor(opts.sides ?? 6));
  const stacks = Math.max(1, Math.floor(opts.stacks ?? 2));
  const sweepMax = -halfSize[0] * (1 - tipX) * 0.2;

  const toWorld = (lx: number, ly: number, lz: number): Vec3 => {
    const r = rotatePoint(lx, ly, lz, yaw, pitch, roll);
    return [center[0] + r[0], center[1] + r[1], center[2] + r[2]];
  };

  b.beginPart();
  const basePt = toWorld(0, 0, -halfSize[2]);
  const baseApex = b.pushRaw(
    basePt[0],
    basePt[1],
    basePt[2],
    opts.tone,
    opts.part,
    clamp01(uC),
    clamp01(vB),
    ao,
    opts.mat,
  );

  const rings: number[][] = [];
  const ringCenters: Vec3[] = [];
  for (let k = 0; k <= stacks; k++) {
    const t = k / (stacks + 0.7);
    const smooth = t * t * (3 - 2 * t);
    const ox = sweepMax * Math.sin(t * Math.PI * 0.5);
    const wx = Math.max(0.001, halfSize[0] * lerp(1, tipX, t * 0.8 + 0.2 * smooth));
    const wy = Math.max(0.001, halfSize[1] * lerp(1, tipY, t ** 0.72));
    const lz = lerp(-halfSize[2], halfSize[2], t);
    ringCenters.push(toWorld(ox, 0, lz));

    const toneAt = lerp(opts.tone, topTone, t);
    const matAt = t > 0.5 ? topMat : opts.mat;
    const vAt = clamp01(lerp(vB, Math.min(1, vB + 0.24), t));
    const ring: number[] = [];
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * TWO_PI;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const lx = ox + Math.sign(ca) * Math.abs(ca) ** 0.9 * wx;
      const ly = Math.sign(sa) * Math.abs(sa) ** 0.9 * wy;
      const wp = toWorld(lx, ly, lz);
      ring.push(
        b.pushRaw(wp[0], wp[1], wp[2], toneAt, opts.part, clamp01(uC - 0.04 * ca), vAt, ao, matAt),
      );
    }
    rings.push(ring);
  }

  const tipPt = toWorld(sweepMax, 0, halfSize[2]);
  const tipApex = b.pushRaw(
    tipPt[0],
    tipPt[1],
    tipPt[2],
    topTone,
    opts.part,
    clamp01(uC),
    clamp01(Math.min(1, vB + 0.24)),
    ao,
    topMat,
  );

  const innerBase = toWorld(0, 0, -halfSize[2] * 0.4);
  const innerTip = toWorld(sweepMax, 0, halfSize[2] * 0.45);
  const rBase = rings[0] as number[];
  const rTop = rings[rings.length - 1] as number[];
  for (let s = 0; s < sides; s++) {
    const sn = (s + 1) % sides;
    b.addTriFromCenter(
      baseApex,
      rBase[sn] as number,
      rBase[s] as number,
      innerBase[0],
      innerBase[1],
      innerBase[2],
    );
    b.addTriFromCenter(
      tipApex,
      rTop[s] as number,
      rTop[sn] as number,
      innerTip[0],
      innerTip[1],
      innerTip[2],
    );
  }
  for (let k = 0; k < rings.length - 1; k++) {
    connectRingPair(
      b,
      rings[k] as number[],
      rings[k + 1] as number[],
      ringCenters[k] as Vec3,
      ringCenters[k + 1] as Vec3,
    );
  }
  b.flushPart(opts.creaseDeg ?? 58);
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
