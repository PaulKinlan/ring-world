// Procedural M3/M6 Equatorial Space Elevator Anchor (`ModelKind = 'station'`).
//
// Monumental Builder Cable-Tether Anchor Citadel with Magnetic Arrestor Rings & Landing Approach
// (~15.8 m wide x 16.4 m tall x 16.2 m deep), designed for equatorial sky-tether landing zones,
// O'Neill anchor strips, and high-altitude orbital climbers:
//   - Grounded octagonal basalt-and-alloy citadel foundation (`y = 0.000 m`) with 4 massive
//     splayed counterweight buttress piers and a projecting `+z` orbital cargo approach ramp
//     flanked by twin glowing guidance pylons (`maxZ > |minZ|`)
//   - Elevated circular climber docking deck (`y = 3.60 m`) encircled by dual circular guardrail
//     tori, panoramic `glass` climber-control concourse, and a soaring central magnetic tether
//     arrestor shaft ringed by 4 concentric stepped alloy induction tori (`metal`)
//   - Twin bilaterally symmetric counterweight tension pylons (`+/-x`) anchored into the arrestor
//     crown via diagonal alloy struts, crowning in a glowing orbital tether beacon at `y = 16.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   cargo approach ramp facing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and the
//   province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const EQUATORIAL_SPACE_ELEVATOR_ANCHOR_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `EQUATORIAL_SPACE_ELEVATOR_ANCHOR_MATERIALS`. */
export const EQUATORIAL_SPACE_ELEVATOR_ANCHOR_MATERIAL = {
  /** Citadel docking deck, tether arrestor core casing, and counterweight tension pylons. */
  primary: 0,
  /** Recessed under-deck damper vaults, climber brake chutes, and shadowed soffits. */
  secondary: 1,
  /** Approach guidance beacons, counterweight warning finials, and orbital tether apex. */
  accent: 2,
  /** Four concentric magnetic arrestor induction tori, guardrail rings, and tension struts. */
  metal: 3,
  /** Heavy armored flange collars, docking deck fascia, and approach ramp curb rails. */
  trim: 4,
  /** Grounded octagonal foundation plinths, splayed counterweight footings, and `+z` ramp. */
  stone: 5,
  /** Panoramic climber-control concourse glazing and central inductive plasma sleeve. */
  glass: 6,
} as const;

export type EquatorialSpaceElevatorAnchorMaterialId =
  (typeof EQUATORIAL_SPACE_ELEVATOR_ANCHOR_MATERIAL)[keyof typeof EQUATORIAL_SPACE_ELEVATOR_ANCHOR_MATERIAL];

/** Nominal bounding dimensions of the Equatorial Space Elevator Anchor (metres). */
export const EQUATORIAL_SPACE_ELEVATOR_ANCHOR_SIZE = {
  widthM: 15.8,
  heightM: 16.4,
  depthM: 16.2,
} as const;

export interface EquatorialSpaceElevatorAnchorModel {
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
  readonly mat: EquatorialSpaceElevatorAnchorMaterialId;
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
  mat: EquatorialSpaceElevatorAnchorMaterialId,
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
  mat: EquatorialSpaceElevatorAnchorMaterialId,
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
  mat: EquatorialSpaceElevatorAnchorMaterialId,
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
  mat: EquatorialSpaceElevatorAnchorMaterialId,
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
  mat: EquatorialSpaceElevatorAnchorMaterialId,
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
  mat: EquatorialSpaceElevatorAnchorMaterialId,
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
  mat: EquatorialSpaceElevatorAnchorMaterialId,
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
 * Build the procedural M3/M6 Equatorial Space Elevator Anchor (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildEquatorialSpaceElevatorAnchorModel(): EquatorialSpaceElevatorAnchorModel {
  const M = EQUATORIAL_SPACE_ELEVATOR_ANCHOR_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const cz = -0.95;
  const octPhase = Math.PI / 8;

  // --- 1. Grounded octagonal citadel foundation & counterweight piers (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, cz, 5.25, 4.65, 1.65, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.62, cz, 3.95, 3.65, 1.98, 8, M.secondary, octPhase, false);

  for (const [sx, sz] of [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ] as const) {
    const bx = sx * 4.85;
    const bz = cz + sz * 4.25;
    addFrustum(acc, bx, 0.0, bz, 1.05, 0.78, 1.85, 6, M.stone, Math.PI / 6, false);
    addStrut(acc, [bx, 1.78, bz], [sx * 2.45, 7.65, cz + sz * 2.15], 0.28, 6, M.primary);
  }

  // Projecting `+z` orbital cargo landing approach ramp & twin guidance beacons (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.85, 2.25, 1.85, 1.55, M.stone);
  addBox(acc, 0, 1.82, 4.85, 2.08, 1.78, 1.38, M.primary);
  addBox(acc, 0, 3.58, 4.85, 2.25, 0.24, 1.52, M.trim);
  addRampWedge(acc, 0, 1.95, 6.32, 9.95, 3.58, 0.22, M.stone);
  addRampWedge(acc, 0, 1.58, 6.32, 9.65, 3.7, 0.34, M.primary);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 2.18, 0.0, 9.15, 0.34, 1.28, 0.34, M.stone);
    addCone(acc, sign * 2.18, 1.26, 9.15, 0.24, 0.72, 6, M.accent, 0);
  }

  // --- 2. Circular climber docking deck & dual guardrail tori (`y = 3.60 m`) ---
  addFrustum(acc, 0, 3.36, cz, 5.05, 5.28, 0.26, 24, M.secondary, 0, false);
  addFrustum(acc, 0, 3.6, cz, 5.42, 5.42, 0.24, 24, M.primary, 0, true);
  addFrustum(acc, 0, 3.82, cz, 5.5, 5.5, 0.16, 24, M.trim, 0, false);
  addHorizontalTorus(acc, 0, 4.14, cz, 5.36, 0.1, 34, 8, M.metal);
  addHorizontalTorus(acc, 0, 4.78, cz, 5.36, 0.1, 34, 8, M.metal);

  // --- 3. Climber concourse & magnetic tether arrestor shaft (`y = 16.40 m`) ---
  addFrustum(acc, 0, 3.96, cz, 3.65, 3.52, 1.15, 20, M.primary, 0, true);
  addFrustum(acc, 0, 5.08, cz, 3.78, 3.78, 0.22, 20, M.trim, 0, false);
  addFrustum(acc, 0, 5.28, cz, 3.25, 3.12, 2.25, 20, M.glass, 0, true);
  addFrustum(acc, 0, 7.5, cz, 3.55, 2.75, 0.65, 16, M.trim, 0, false);

  // Central inductive tether arrestor sleeve + 4 stepped magnetic arrestor induction tori
  addFrustum(acc, 0, 8.12, cz, 1.65, 1.25, 4.85, 16, M.glass, 0, true);
  addFrustum(acc, 0, 12.95, cz, 1.38, 0.62, 1.35, 12, M.metal, 0, true);
  addCone(acc, 0, 14.28, cz, 0.36, 2.12, 8, M.accent, octPhase);

  addHorizontalTorus(acc, 0, 8.35, cz, 3.45, 0.14, 34, 10, M.metal);
  addHorizontalTorus(acc, 0, 10.05, cz, 2.85, 0.13, 32, 10, M.metal);
  addHorizontalTorus(acc, 0, 11.75, cz, 2.28, 0.12, 28, 10, M.metal);
  addHorizontalTorus(acc, 0, 13.35, cz, 1.68, 0.1, 24, 8, M.metal);

  // --- 4. Twin bilaterally symmetric counterweight tension pylons (`+/-x = +/-6.85 m`) ---
  for (const sign of [-1, 1] as const) {
    const px = sign * 6.85;
    addFrustum(acc, px, 0.0, cz, 1.05, 0.82, 1.85, 8, M.stone, octPhase, false);
    addFrustum(acc, px, 1.82, cz, 0.64, 0.48, 8.25, 8, M.primary, octPhase, true);
    addHorizontalTorus(acc, px, 9.85, cz, 1.02, 0.09, 22, 8, M.metal);
    addCone(acc, px, 10.05, cz, 0.26, 1.35, 8, M.accent, 0);
    addStrut(acc, [sign * 6.45, 3.85, cz], [sign * 5.05, 3.85, cz], 0.18, 6, M.metal);
    addStrut(acc, [sign * 6.55, 9.55, cz], [sign * 2.45, 11.65, cz], 0.16, 6, M.metal);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: EQUATORIAL_SPACE_ELEVATOR_ANCHOR_MATERIALS };
}
