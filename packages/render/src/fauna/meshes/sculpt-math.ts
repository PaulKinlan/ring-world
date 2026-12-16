// Geometry math helpers, vertex/tri buffers, and primitive station interfaces for fauna meshes (#5228).
import { FAUNA_MATERIAL_ID, type FaunaMaterialId } from '../types.ts';

export type Vec3 = readonly [number, number, number];

export const TWO_PI = Math.PI * 2;
export const DEG = Math.PI / 180;
export const MAT = FAUNA_MATERIAL_ID;

export function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

export function normalize3(x: number, y: number, z: number): Vec3 {
  const l = Math.hypot(x, y, z);
  return l > 1e-10 ? [x / l, y / l, z / l] : [0, 0, 1];
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

export interface AoAnchor {
  readonly pos: Vec3;
  readonly radius: number;
  readonly strength: number;
}

export interface RawVertex {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly tone: number;
  readonly part: number;
  readonly u: number;
  readonly v: number;
  readonly ao: number;
  readonly mat: FaunaMaterialId;
}

export interface RawTri {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly areaNx: number;
  readonly areaNy: number;
  readonly areaNz: number;
}

export interface TubeStation {
  readonly pos: Vec3;
  /** Half-width along local frame `right` axis (typically `+y` for X-tubes, `+x` for Z-tubes). */
  readonly rx: number;
  /** Half-height along local frame `up` axis (typically `+z` for X-tubes, `+y` for Z-tubes). */
  readonly ry: number;
  /** Optional asymmetric scale applied to the `+up` (dorsal) half. */
  readonly topScale?: number;
  /** Optional asymmetric scale applied to the `-up` (ventral) half. */
  readonly bottomScale?: number;
  /** Optional cosine dorsal ridge / bulge amplitude (`0` = pure ellipse). */
  readonly ridgeAmp?: number;
  /** Optional squareness / superellipse bevel exponent (`1.0` = ellipse, `0.65` = chamfered). */
  readonly superExp?: number;
  readonly tone: number;
  readonly topTone?: number;
  readonly bellyTone?: number;
  readonly mat?: FaunaMaterialId;
  readonly topMat?: FaunaMaterialId;
  readonly bellyMat?: FaunaMaterialId;
  readonly u?: number;
  readonly ao?: number;
}

export interface TubeOptions {
  readonly part: number;
  readonly sides: number;
  /** Catmull-Rom subdivisions per station segment (`1` = linear, `2..3` = smooth spline). */
  readonly subdiv?: number;
  readonly upHint?: Vec3;
  readonly capStart?: 'dome' | 'flat' | 'open';
  readonly capEnd?: 'dome' | 'flat' | 'open';
  readonly domeRings?: number;
  readonly creaseDeg?: number;
  readonly mat?: FaunaMaterialId;
  readonly topMat?: FaunaMaterialId;
  readonly bellyMat?: FaunaMaterialId;
  /** Radial dorsal angle threshold `cos(a) > dorsalCut` that switches to `topMat`. */
  readonly dorsalCut?: number;
  /** Radial ventral angle threshold `cos(a) < bellyCut` that switches to `bellyMat`. */
  readonly bellyCut?: number;
  /** Keep smooth normals across `body`/`belly`/`crest` seams inside one tube. */
  readonly smoothAcrossMats?: boolean;
}

export interface FoilStation {
  /** Leading edge position. */
  readonly le: Vec3;
  /** Trailing edge position. */
  readonly te: Vec3;
  /** Thickness (metres in normalized body space). */
  readonly thick: number;
  /** Upper-surface camber fraction of chord (`0.04..0.14`). */
  readonly camber?: number;
  readonly tone: number;
  readonly topTone?: number;
  readonly mat?: FaunaMaterialId;
  readonly topMat?: FaunaMaterialId;
  readonly u: number;
  readonly ao?: number;
}

export interface FoilOptions {
  readonly part: number;
  readonly chordSegs: number;
  readonly spanSubdiv?: number;
  readonly upHint?: Vec3;
  readonly creaseDeg?: number;
  readonly capRoot?: boolean;
  readonly capTip?: boolean;
}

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
  /** Optional partial polar cap range in radians (`[0, PI]` = full sphere). */
  readonly phiMin?: number;
  readonly phiMax?: number;
  readonly creaseDeg?: number;
}

export interface SculptPartWriter {
  beginPart(): void;
  pushRaw(
    x: number,
    y: number,
    z: number,
    tone: number,
    part: number,
    u: number,
    v: number,
    ao: number,
    mat: FaunaMaterialId,
  ): number;
  addRawTri(i0: number, i1: number, i2: number, hint: Vec3): void;
  addRawQuad(i0: number, i1: number, i2: number, i3: number, hint: Vec3): void;
  flushPart(creaseDeg?: number): void;
}
