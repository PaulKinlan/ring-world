// Procedural M3/M5 Timber-and-Glass Giant-Redwood Caldera Observatory (`ModelKind = 'station'`).
//
// M3/M5 Redwood Caldera Observatory Platform (~13.4 m wide x 12.4 m tall x 13.8 m deep), designed
// for `redwood-calderas-v1` ancient-redwood caldera canopy overlooks:
//   - 4 heavy splayed volcanic-stone & redwood timber buttress piers grounded flush on `y = 0.000 m`,
//     supporting an elevated circular observation deck (`y = 3.60 m`) with a projecting `+z`
//     caldera approach ramp, stair flight, and twin hearth-lantern trail bollards (`maxZ > |minZ|`)
//   - Panoramic timber-and-`glass` caldera canopy conservatory drum encircled by cantilevered
//     observation balconies and dual circular alloy guardrail tori
//   - Vaulted alloy-and-timber skylight cupola dome ringed by dual circular thermal-updraft halo
//     tori, flanked by twin bilaterally symmetric canopy sensor outrigger towers (`+/-x`) with
//     circular halo rings and a glowing upper caldera beacon spire reaching exact `y = 12.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   caldera approach ramp & stair flight facing +z, symmetric across x = 0, CCW outward triangles
//   on closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const REDWOOD_CALDERA_OBSERVATORY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `REDWOOD_CALDERA_OBSERVATORY_MATERIALS`. */
export const REDWOOD_CALDERA_OBSERVATORY_MATERIAL = {
  /** Redwood timber observation deck, pier columns, conservatory drum base, and outriggers. */
  primary: 0,
  /** Recessed under-deck timber beams, shaded eave soffits, and vent louvers. */
  secondary: 1,
  /** Hearth-lantern trail bollards, cantilevered deck markers, and caldera beacon apex. */
  accent: 2,
  /** Vaulted alloy skylight cupola, guardrail tori, updraft halos, and outrigger struts. */
  metal: 3,
  /** Carved redwood eave rings, balcony fascia, ramp railings, and pier cap moldings. */
  trim: 4,
  /** Grounded splayed volcanic-stone pier footings, central plinth, and `+z` ramp (`y = 0`). */
  stone: 5,
  /** Panoramic caldera conservatory glazing, lantern cupola windows, and deck skylights. */
  glass: 6,
} as const;

export type RedwoodCalderaObservatoryMaterialId =
  (typeof REDWOOD_CALDERA_OBSERVATORY_MATERIAL)[keyof typeof REDWOOD_CALDERA_OBSERVATORY_MATERIAL];

/** Nominal bounding dimensions of the Redwood Caldera Observatory (metres). */
export const REDWOOD_CALDERA_OBSERVATORY_SIZE = {
  widthM: 13.4,
  heightM: 12.4,
  depthM: 13.8,
} as const;

export interface RedwoodCalderaObservatoryModel {
  mesh: SourceMesh;
  materials: readonly string[];
}

type Vec3 = readonly [number, number, number];
type Vec2 = readonly [number, number];

interface TriSpec {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly uvA: Vec2;
  readonly uvB: Vec2;
  readonly uvC: Vec2;
  readonly mat: RedwoodCalderaObservatoryMaterialId;
}

interface MeshAcc {
  positions: number[];
  normals: number[];
  uvs: number[];
  materialIds: number[];
  indices: number[];
}

const TAU = Math.PI * 2;

function f32(v: number): number {
  const r = Math.fround(v);
  return Object.is(r, -0) ? 0 : r;
}

function pt(x: number, y: number, z: number): Vec3 {
  return [f32(x), f32(y), f32(z)];
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : Math.min(v, 1);
}

function at<T>(arr: readonly T[], i: number): T {
  const v = arr[i];
  if (v === undefined) throw new RangeError(`index ${i} out of bounds (${arr.length})`);
  return v;
}

function normalize3(x: number, y: number, z: number): Vec3 {
  const l = Math.hypot(x, y, z);
  return l > 1e-12 ? [x / l, y / l, z / l] : [0, 1, 0];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function emitClosedSolid(
  acc: MeshAcc,
  verts: readonly Vec3[],
  tris: readonly TriSpec[],
  smooth = false,
): void {
  const nVerts = verts.length;
  const smoothNormals: Vec3[] = new Array<Vec3>(nVerts);

  if (smooth) {
    const accum = new Float64Array(nVerts * 3);
    for (const tri of tris) {
      const p0 = at(verts, tri.a);
      const p1 = at(verts, tri.b);
      const p2 = at(verts, tri.c);
      const fn = cross3(sub3(p1, p0), sub3(p2, p0));
      accum[tri.a * 3] = (accum[tri.a * 3] ?? 0) + fn[0];
      accum[tri.a * 3 + 1] = (accum[tri.a * 3 + 1] ?? 0) + fn[1];
      accum[tri.a * 3 + 2] = (accum[tri.a * 3 + 2] ?? 0) + fn[2];
      accum[tri.b * 3] = (accum[tri.b * 3] ?? 0) + fn[0];
      accum[tri.b * 3 + 1] = (accum[tri.b * 3 + 1] ?? 0) + fn[1];
      accum[tri.b * 3 + 2] = (accum[tri.b * 3 + 2] ?? 0) + fn[2];
      accum[tri.c * 3] = (accum[tri.c * 3] ?? 0) + fn[0];
      accum[tri.c * 3 + 1] = (accum[tri.c * 3 + 1] ?? 0) + fn[1];
      accum[tri.c * 3 + 2] = (accum[tri.c * 3 + 2] ?? 0) + fn[2];
    }
    for (let i = 0; i < nVerts; i++) {
      smoothNormals[i] = normalize3(
        accum[i * 3] ?? 0,
        accum[i * 3 + 1] ?? 1,
        accum[i * 3 + 2] ?? 0,
      );
    }
  }

  for (const tri of tris) {
    const p0 = at(verts, tri.a);
    const p1 = at(verts, tri.b);
    const p2 = at(verts, tri.c);
    const faceN = normalize3(...cross3(sub3(p1, p0), sub3(p2, p0)));
    const base = acc.positions.length / 3;
    const triVerts: readonly [number, Vec2][] = [
      [tri.a, tri.uvA],
      [tri.b, tri.uvB],
      [tri.c, tri.uvC],
    ];
    for (const [vi, uv] of triVerts) {
      const p = at(verts, vi);
      const n = smooth ? at(smoothNormals, vi) : faceN;
      acc.positions.push(p[0], p[1], p[2]);
      acc.normals.push(f32(n[0]), f32(n[1]), f32(n[2]));
      acc.uvs.push(f32(clamp01(uv[0])), f32(clamp01(uv[1])));
      acc.materialIds.push(tri.mat);
    }
    acc.indices.push(base, base + 1, base + 2);
  }
}

function addQuad(
  tris: TriSpec[],
  a: number,
  b: number,
  c: number,
  d: number,
  mat: RedwoodCalderaObservatoryMaterialId,
  uvA: Vec2 = [0, 0],
  uvB: Vec2 = [1, 0],
  uvC: Vec2 = [1, 1],
  uvD: Vec2 = [0, 1],
): void {
  tris.push({ a, b, c, uvA, uvB, uvC, mat }, { a, b: c, c: d, uvA, uvB: uvC, uvC: uvD, mat });
}

/** Closed axis-aligned box with outward CCW winding. */
function addBox(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: RedwoodCalderaObservatoryMaterialId,
): void {
  const x0 = cx - hx;
  const x1 = cx + hx;
  const y1 = y0 + hy;
  const z0 = cz - hz;
  const z1 = cz + hz;
  const verts: Vec3[] = [
    pt(x0, y0, z0),
    pt(x1, y0, z0),
    pt(x1, y0, z1),
    pt(x0, y0, z1),
    pt(x0, y1, z0),
    pt(x1, y1, z0),
    pt(x1, y1, z1),
    pt(x0, y1, z1),
  ];
  const tris: TriSpec[] = [];
  addQuad(tris, 0, 1, 2, 3, mat);
  addQuad(tris, 4, 7, 6, 5, mat);
  addQuad(tris, 3, 2, 6, 7, mat);
  addQuad(tris, 1, 0, 4, 5, mat);
  addQuad(tris, 2, 1, 5, 6, mat);
  addQuad(tris, 0, 3, 7, 4, mat);
  emitClosedSolid(acc, verts, tris, false);
}

/** Closed sloped ramp wedge grounded flush on `y = 0` descending along `+z`. */
function addRampWedge(
  acc: MeshAcc,
  cx: number,
  hx: number,
  z0: number,
  z1: number,
  h0: number,
  h1: number,
  mat: RedwoodCalderaObservatoryMaterialId,
): void {
  const verts: Vec3[] = [
    pt(cx - hx, 0, z0),
    pt(cx + hx, 0, z0),
    pt(cx + hx, 0, z1),
    pt(cx - hx, 0, z1),
    pt(cx - hx, h0, z0),
    pt(cx + hx, h0, z0),
    pt(cx + hx, h1, z1),
    pt(cx - hx, h1, z1),
  ];
  const tris: TriSpec[] = [];
  addQuad(tris, 0, 1, 2, 3, mat);
  addQuad(tris, 4, 7, 6, 5, mat);
  addQuad(tris, 3, 2, 6, 7, mat);
  addQuad(tris, 1, 0, 4, 5, mat);
  addQuad(tris, 2, 1, 5, 6, mat);
  addQuad(tris, 0, 3, 7, 4, mat);
  emitClosedSolid(acc, verts, tris, false);
}

/** Closed vertical frustum centred at `(cx, y0..y0+height, cz)`. */
function addFrustum(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r0: number,
  r1: number,
  height: number,
  sides: number,
  mat: RedwoodCalderaObservatoryMaterialId,
  phase = 0,
  smooth = false,
): void {
  const y1 = y0 + height;
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y1, cz)];
  const botStart = 2;
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * TAU;
    verts.push(pt(cx + Math.cos(a) * r0, y0, cz + Math.sin(a) * r0));
  }
  const topStart = botStart + sides;
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * TAU;
    verts.push(pt(cx + Math.cos(a) * r1, y1, cz + Math.sin(a) * r1));
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const b0 = botStart + i;
    const b1 = botStart + next;
    const t0 = topStart + i;
    const t1 = topStart + next;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    addQuad(tris, b0, t0, t1, b1, mat, [u0, 0], [u0, 1], [u1, 1], [u1, 0]);
    tris.push({ a: 0, b: b0, c: b1, uvA: [0.5, 0.5], uvB: [u0, 0], uvC: [u1, 0], mat });
    tris.push({ a: 1, b: t1, c: t0, uvA: [0.5, 0.5], uvB: [u1, 1], uvC: [u0, 1], mat });
  }
  emitClosedSolid(acc, verts, tris, smooth);
}

/** Closed pointed spire/cone from `y0` to apex `y0 + height`. */
function addCone(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r: number,
  height: number,
  sides: number,
  mat: RedwoodCalderaObservatoryMaterialId,
  phase = 0,
): void {
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y0 + height, cz)];
  const ringStart = 2;
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * TAU;
    verts.push(pt(cx + Math.cos(a) * r, y0, cz + Math.sin(a) * r));
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const b0 = ringStart + i;
    const b1 = ringStart + next;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push({ a: b0, b: 1, c: b1, uvA: [u0, 0], uvB: [0.5, 1], uvC: [u1, 0], mat });
    tris.push({ a: 0, b: b0, c: b1, uvA: [0.5, 0.5], uvB: [u0, 0], uvC: [u1, 0], mat });
  }
  emitClosedSolid(acc, verts, tris, false);
}

/** Closed vaulted dome resting on flat base cap at `y0` with height `height`. */
function addDome(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  radius: number,
  height: number,
  lonSegs: number,
  latSegs: number,
  mat: RedwoodCalderaObservatoryMaterialId,
): void {
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y0 + height, cz)];
  for (let r = 0; r < latSegs; r++) {
    const phi = (r / latSegs) * (Math.PI * 0.5);
    const ringR = Math.cos(phi) * radius;
    const ringY = y0 + Math.sin(phi) * height;
    for (let i = 0; i < lonSegs; i++) {
      const a = (i / lonSegs) * TAU;
      verts.push(pt(cx + Math.cos(a) * ringR, ringY, cz + Math.sin(a) * ringR));
    }
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < lonSegs; i++) {
    const ni = (i + 1) % lonSegs;
    tris.push({
      a: 0,
      b: 2 + i,
      c: 2 + ni,
      uvA: [0.5, 0.5],
      uvB: [i / lonSegs, 0],
      uvC: [(i + 1) / lonSegs, 0],
      mat,
    });
  }
  for (let r = 0; r < latSegs - 1; r++) {
    const base0 = 2 + r * lonSegs;
    const base1 = 2 + (r + 1) * lonSegs;
    const v0 = r / latSegs;
    const v1 = (r + 1) / latSegs;
    for (let i = 0; i < lonSegs; i++) {
      const ni = (i + 1) % lonSegs;
      const u0 = i / lonSegs;
      const u1 = (i + 1) / lonSegs;
      addQuad(
        tris,
        base0 + i,
        base1 + i,
        base1 + ni,
        base0 + ni,
        mat,
        [u0, v0],
        [u0, v1],
        [u1, v1],
        [u1, v0],
      );
    }
  }
  const topBase = 2 + (latSegs - 1) * lonSegs;
  for (let i = 0; i < lonSegs; i++) {
    const ni = (i + 1) % lonSegs;
    tris.push({
      a: topBase + i,
      b: 1,
      c: topBase + ni,
      uvA: [i / lonSegs, 0.9],
      uvB: [0.5, 1],
      uvC: [(i + 1) / lonSegs, 0.9],
      mat,
    });
  }
  emitClosedSolid(acc, verts, tris, true);
}

/** Closed horizontal torus in the XZ plane centred at `(cx, cy, cz)`. */
function addHorizontalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: RedwoodCalderaObservatoryMaterialId,
): void {
  const verts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const theta = (i / majorSegs) * TAU;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    for (let j = 0; j < minorSegs; j++) {
      const phi = (j / minorSegs) * TAU;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      const r = majorR + minorR * cp;
      verts.push(pt(cx + r * ct, cy + minorR * sp, cz + r * st));
    }
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const ni = (i + 1) % majorSegs;
    const u0 = i / majorSegs;
    const u1 = (i + 1) / majorSegs;
    for (let j = 0; j < minorSegs; j++) {
      const nj = (j + 1) % minorSegs;
      const v0 = j / minorSegs;
      const v1 = (j + 1) / minorSegs;
      const p00 = i * minorSegs + j;
      const p10 = ni * minorSegs + j;
      const p11 = ni * minorSegs + nj;
      const p01 = i * minorSegs + nj;
      addQuad(tris, p00, p01, p11, p10, mat, [u0, v0], [u0, v1], [u1, v1], [u1, v0]);
    }
  }
  emitClosedSolid(acc, verts, tris, true);
}

/** Closed 3D structural strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: RedwoodCalderaObservatoryMaterialId,
): void {
  const axis = sub3(p1, p0);
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len < 1e-5) return;
  const dir = normalize3(axis[0], axis[1], axis[2]);
  const ref: Vec3 = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize3(...cross3(ref, dir));
  const v = normalize3(...cross3(dir, u));

  const verts: Vec3[] = [pt(p0[0], p0[1], p0[2]), pt(p1[0], p1[1], p1[2])];
  const s0 = 2;
  const s1 = 2 + sides;
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    const off = add3(scale3(u, Math.cos(a) * radius), scale3(v, Math.sin(a) * radius));
    const q = add3(p0, off);
    verts.push(pt(q[0], q[1], q[2]));
  }
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    const off = add3(scale3(u, Math.cos(a) * radius), scale3(v, Math.sin(a) * radius));
    const q = add3(p1, off);
    verts.push(pt(q[0], q[1], q[2]));
  }

  const testCross = cross3(sub3(at(verts, s0 + 1), p0), sub3(at(verts, s0), p0));
  const flip = dot3(testCross, dir) > 0;

  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const a0 = s0 + i;
    const a1 = s0 + next;
    const b0 = s1 + i;
    const b1 = s1 + next;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    if (!flip) {
      addQuad(tris, a0, a1, b1, b0, mat, [u0, 0], [u1, 0], [u1, 1], [u0, 1]);
      tris.push({ a: 0, b: a1, c: a0, uvA: [0.5, 0.5], uvB: [u1, 0], uvC: [u0, 0], mat });
      tris.push({ a: 1, b: b0, c: b1, uvA: [0.5, 0.5], uvB: [u0, 1], uvC: [u1, 1], mat });
    } else {
      addQuad(tris, a0, b0, b1, a1, mat, [u0, 0], [u0, 1], [u1, 1], [u1, 0]);
      tris.push({ a: 0, b: a0, c: a1, uvA: [0.5, 0.5], uvB: [u0, 0], uvC: [u1, 0], mat });
      tris.push({ a: 1, b: b1, c: b0, uvA: [0.5, 0.5], uvB: [u1, 1], uvC: [u0, 1], mat });
    }
  }
  emitClosedSolid(acc, verts, tris, false);
}

/**
 * Build the procedural M3/M5 Timber-and-Glass Giant-Redwood Caldera Observatory
 * (`ModelKind = 'station'`). Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildRedwoodCalderaObservatoryModel(): RedwoodCalderaObservatoryModel {
  const M = REDWOOD_CALDERA_OBSERVATORY_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded volcanic-stone foundation & 4 splayed redwood buttress piers (`y = 0.000 m`) ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 0.0, -0.35, 3.65, 3.25, 1.35, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.32, -0.35, 2.55, 2.35, 2.28, 12, M.primary, 0, true);

  for (const [sx, sz] of [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ] as const) {
    const px = sx * 4.35;
    const pz = -0.35 + sz * 3.65;
    addFrustum(acc, px, 0.0, pz, 1.12, 0.84, 1.65, 6, M.stone, Math.PI / 6, false);
    addStrut(acc, [px, 1.58, pz], [sx * 3.25, 3.65, -0.35 + sz * 2.75], 0.34, 8, M.primary);
    addStrut(
      acc,
      [px * 0.85, 0.85, pz * 0.85],
      [sx * 2.15, 3.45, -0.35 + sz * 1.75],
      0.16,
      6,
      M.metal,
    );
  }

  // Projecting `+z` caldera approach ramp, timber stairs & hearth-lantern bollards (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.45, 1.92, 1.85, 1.12, M.stone);
  addRampWedge(acc, 0, 1.65, 5.52, 7.65, 1.78, 0.14, M.stone);
  addBox(acc, 0, 1.82, 4.45, 1.78, 1.78, 0.96, M.primary);
  addBox(acc, 0, 3.58, 4.45, 1.92, 0.24, 1.12, M.trim);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.98, 0.0, 6.85, 0.26, 1.08, 0.26, M.stone);
    addBox(acc, sign * 1.98, 1.06, 6.85, 0.18, 0.46, 0.18, M.accent);
  }

  // --- 2. Elevated circular timber observation deck & dual alloy guardrail tori (`y = 3.60 m`) ---
  addFrustum(acc, 0, 3.38, -0.35, 4.45, 4.65, 0.28, 24, M.secondary, 0, false);
  addFrustum(acc, 0, 3.64, -0.35, 4.78, 4.78, 0.28, 24, M.primary, 0, true);
  addFrustum(acc, 0, 3.88, -0.35, 4.86, 4.86, 0.16, 24, M.trim, 0, false);
  addHorizontalTorus(acc, 0, 4.08, -0.35, 4.74, 0.1, 36, 10, M.metal);
  addHorizontalTorus(acc, 0, 4.82, -0.35, 4.74, 0.1, 34, 10, M.metal);
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const bx = Math.cos(a) * 4.68;
    const bz = -0.35 + Math.sin(a) * 4.68;
    addStrut(acc, [bx, 3.92, bz], [bx, 4.86, bz], 0.07, 6, M.trim);
  }

  // --- 3. Panoramic timber-and-glass conservatory drum & vaulted cupola dome (`y = 12.40 m`) ---
  addFrustum(acc, 0, 3.9, -0.35, 3.45, 3.38, 1.15, 24, M.primary, 0, true);
  addFrustum(acc, 0, 5.02, -0.35, 3.58, 3.58, 0.2, 24, M.trim, 0, false);
  addFrustum(acc, 0, 5.2, -0.35, 3.22, 3.22, 1.85, 24, M.glass, 0, true);
  addFrustum(acc, 0, 7.02, -0.35, 3.65, 3.55, 0.28, 24, M.trim, 0, false);

  // Vaulted alloy skylight cupola dome + dual circular thermal-updraft halo tori
  addDome(acc, 0, 7.28, -0.35, 3.25, 2.75, 24, 8, M.metal);
  addHorizontalTorus(acc, 0, 7.42, -0.35, 3.45, 0.12, 34, 10, M.metal);
  addHorizontalTorus(acc, 0, 8.95, -0.35, 2.42, 0.11, 30, 10, M.metal);
  addFrustum(acc, 0, 9.88, -0.35, 0.96, 0.78, 0.86, 12, M.glass, 0, true);
  addFrustum(acc, 0, 10.72, -0.35, 0.86, 0.44, 0.68, 10, M.metal, 0, true);
  addCone(acc, 0, 11.38, -0.35, 0.22, 1.02, 8, M.accent, 0);

  // --- 4. Twin bilaterally symmetric canopy sensor outrigger towers (`+/-x`, `widthM ~ 13.4 m`) ---
  for (const sign of [-1, 1] as const) {
    const ox = sign * 5.65;
    addFrustum(acc, ox, 0.0, -0.35, 0.92, 0.68, 1.65, 6, M.stone, Math.PI / 6, false);
    addFrustum(acc, ox, 1.62, -0.35, 0.56, 0.36, 5.65, 8, M.primary, 0, true);
    addHorizontalTorus(acc, ox, 7.45, -0.35, 0.98, 0.1, 22, 8, M.metal);
    addCone(acc, ox, 7.48, -0.35, 0.18, 0.88, 8, M.accent, 0);
    addStrut(acc, [sign * 5.35, 4.35, -0.35], [sign * 4.45, 3.85, -0.35], 0.12, 6, M.metal);
    addStrut(acc, [sign * 5.35, 6.85, -0.35], [sign * 3.35, 7.12, -0.35], 0.11, 6, M.metal);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: REDWOOD_CALDERA_OBSERVATORY_MATERIALS };
}
