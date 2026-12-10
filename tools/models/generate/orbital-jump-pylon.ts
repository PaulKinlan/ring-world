// Procedural M6 Rim-Wall Jump-Gate Calibration Pylon (`ModelKind = 'ruin'`).
//
// M6 Rim-Wall Jump-Gate Calibration Pylon (~9.6 m wide x 14.8 m tall x 10.4 m deep), serving as
// a monumental rim-launch and jump-gate calibration landmark:
//   - 3-tier stepped hexagonal basalt foundation grounded flush on `y = 0.000 m`, with a
//     projecting `+z` calibration ramp, telemetry dais, and twin alignment bollards (`maxZ > |minZ|`)
//   - Tapered hexagonal pylon conduit core with recessed dark power channels and vertical
//     `glass` calibration sight-glass bands
//   - 4 bilaterally symmetric radial alloy lattice buttresses with staggered triangulated
//     X-bracing struts anchored onto grounded basalt foot-pads
//   - Triple stacked concentric alloy calibration focus rings plus an X-axis-tilted oblique
//     harmonic gimbal torus encircling the upper pylon shaft
//   - Luminous bi-pyramidal crystal finial crown framed by 4 slender emitter prongs reaching
//     exact `y = 14.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   telemetry dais & calibration ramp facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ORBITAL_JUMP_PYLON_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ORBITAL_JUMP_PYLON_MATERIALS`. */
export const ORBITAL_JUMP_PYLON_MATERIAL = {
  /** Tapered hexagonal pylon armor core, buttress pylons, and telemetry dais housing. */
  primary: 0,
  /** Recessed vertical power-conduit channels and dark grounding collars. */
  secondary: 1,
  /** Calibration alignment beacons, glowing inner focus ring, and luminous crystal finial core. */
  accent: 2,
  /** Triangulated alloy lattice buttresses, focus rings, harmonic gimbal torus, and emitter prongs. */
  metal: 3,
  /** Hexagonal foundation cornices, buttress brackets, and dais trim fascias. */
  trim: 4,
  /** Grounded 3-tier hexagonal basalt foundation, buttress foot-pads, and `+z` ramp (`y = 0`). */
  stone: 5,
  /** Vertical calibration sight-glass bands, emitter chamber glazing, and crystal housing shell. */
  glass: 6,
} as const;

export type OrbitalJumpPylonMaterialId =
  (typeof ORBITAL_JUMP_PYLON_MATERIAL)[keyof typeof ORBITAL_JUMP_PYLON_MATERIAL];

/** Nominal bounding dimensions of the Orbital Jump-Gate Calibration Pylon (metres). */
export const ORBITAL_JUMP_PYLON_SIZE = {
  widthM: 9.6,
  heightM: 14.8,
  depthM: 10.4,
} as const;

export interface OrbitalJumpPylonModel {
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
  readonly mat: OrbitalJumpPylonMaterialId;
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
  mat: OrbitalJumpPylonMaterialId,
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
  mat: OrbitalJumpPylonMaterialId,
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
  mat: OrbitalJumpPylonMaterialId,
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
  mat: OrbitalJumpPylonMaterialId,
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

/** Closed faceted bi-pyramid crystal from `yBot` through equator `(yMid, radius)` to `yTop`. */
function addBiPyramid(
  acc: MeshAcc,
  cx: number,
  yBot: number,
  yMid: number,
  yTop: number,
  cz: number,
  radius: number,
  sides: number,
  mat: OrbitalJumpPylonMaterialId,
  phase = 0,
): void {
  const verts: Vec3[] = [pt(cx, yBot, cz), pt(cx, yTop, cz)];
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * TAU;
    verts.push(pt(cx + Math.cos(a) * radius, yMid, cz + Math.sin(a) * radius));
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const ni = (i + 1) % sides;
    const e0 = 2 + i;
    const e1 = 2 + ni;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push({ a: e0, b: 1, c: e1, uvA: [u0, 0.5], uvB: [0.5, 1], uvC: [u1, 0.5], mat });
    tris.push({ a: 0, b: e0, c: e1, uvA: [0.5, 0], uvB: [u0, 0.5], uvC: [u1, 0.5], mat });
  }
  emitClosedSolid(acc, verts, tris, false);
}

/** Closed torus centred at `(0, cy, 0)` tilted around the X-axis by `tiltX` (preserving `x = 0` symmetry). */
function addTiltedTorusX(
  acc: MeshAcc,
  cy: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  tiltX: number,
  mat: OrbitalJumpPylonMaterialId,
): void {
  const cxRot = Math.cos(tiltX);
  const sxRot = Math.sin(tiltX);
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
      const lx = r * ct;
      const ly = minorR * sp;
      const lz = r * st;
      // Rotate around X-axis: x unchanged -> strictly symmetric across x = 0
      const wy = cy + ly * cxRot - lz * sxRot;
      const wz = ly * sxRot + lz * cxRot;
      verts.push(pt(lx, wy, wz));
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

/** Closed 3D structural lattice strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: OrbitalJumpPylonMaterialId,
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
 * Build the procedural M6 Rim-Wall Jump-Gate Calibration Pylon (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildOrbitalJumpPylonModel(): OrbitalJumpPylonModel {
  const M = ORBITAL_JUMP_PYLON_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier hexagonal basalt foundation (`y = 0.000 m`, `phase = pi/6` for `x = 0` symmetry) ---
  const hexPhase = Math.PI / 6;
  addFrustum(acc, 0, 0.0, 0.0, 4.78, 4.56, 0.54, 6, M.stone, hexPhase, false);
  addFrustum(acc, 0, 0.52, 0.0, 4.12, 3.92, 0.48, 6, M.stone, hexPhase, false);
  addFrustum(acc, 0, 0.98, 0.0, 3.42, 3.28, 0.44, 6, M.primary, hexPhase, false);
  addFrustum(acc, 0, 1.4, 0.0, 3.48, 3.48, 0.16, 6, M.trim, hexPhase, false);

  // Projecting `+z` calibration approach ramp, telemetry dais & twin alignment bollards (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.35, 1.45, 1.04, 0.85, M.stone);
  addRampWedge(acc, 0, 1.24, 5.14, 6.28, 0.98, 0.12, M.stone);
  addBox(acc, 0, 1.02, 4.35, 1.24, 0.18, 0.68, M.trim);
  addBox(acc, 0, 1.18, 4.18, 0.78, 0.72, 0.34, M.primary);
  addBox(acc, 0, 1.88, 4.18, 0.62, 0.24, 0.22, M.glass);
  addBox(acc, 0, 1.56, 4.54, 0.46, 0.16, 0.1, M.accent);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.42, 0.0, 5.65, 0.22, 0.88, 0.22, M.trim);
    addBox(acc, sign * 1.42, 0.86, 5.65, 0.14, 0.44, 0.14, M.accent);
  }

  // --- 2. Tapered hexagonal pylon conduit core & vertical calibration sight-glass bands ---
  addFrustum(acc, 0, 1.52, 0.0, 2.18, 1.62, 3.85, 6, M.primary, hexPhase, false);
  addFrustum(acc, 0, 5.34, 0.0, 1.72, 1.72, 0.24, 6, M.trim, hexPhase, false);
  addFrustum(acc, 0, 5.56, 0.0, 1.54, 1.14, 4.35, 6, M.secondary, hexPhase, false);
  addFrustum(acc, 0, 9.88, 0.0, 1.28, 1.28, 0.24, 6, M.trim, hexPhase, false);
  addFrustum(acc, 0, 10.1, 0.0, 1.08, 0.86, 1.48, 6, M.primary, hexPhase, false);

  // 4 Vertical translucent `glass` calibration sight-glass channels mounted on `+/-x` and `+/-z` faces
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.68, 2.05, 0.0, 0.14, 2.85, 0.36, M.glass);
    addBox(acc, 0.0, 2.05, sign * 1.68, 0.36, 2.85, 0.14, M.glass);
    addBox(acc, sign * 1.32, 6.05, 0.0, 0.12, 3.35, 0.24, M.glass);
    addBox(acc, 0.0, 6.05, sign * 1.32, 0.24, 3.35, 0.12, M.glass);
  }

  // --- 3. 4 symmetric radial triangulated alloy lattice buttresses ---
  const corners: readonly [number, number][] = [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ];
  for (const [sx, sz] of corners) {
    const dirX = sx * Math.SQRT1_2;
    const dirZ = sz * Math.SQRT1_2;
    // Grounded basalt buttress foot-pad & collar
    addBox(acc, dirX * 4.05, 0.0, dirZ * 4.05, 0.52, 0.84, 0.52, M.stone);
    addBox(acc, dirX * 4.05, 0.82, dirZ * 4.05, 0.58, 0.16, 0.58, M.trim);
    // Primary inclined outer alloy chord + inner chord rising from foot-pad to upper collar
    addStrut(
      acc,
      [dirX * 4.05, 0.86, dirZ * 4.05],
      [dirX * 1.42, 9.75, dirZ * 1.42],
      0.18,
      8,
      M.metal,
    );
    addStrut(
      acc,
      [dirX * 3.15, 1.42, dirZ * 3.15],
      [dirX * 1.32, 8.95, dirZ * 1.32],
      0.12,
      6,
      M.metal,
    );
    // 4 staggered horizontal tie rungs & diagonal triangulated lattice struts (no shared endpoints)
    for (let k = 0; k < 4; k++) {
      const f0 = k / 4;
      const f1 = (k + 1) / 4;
      const rOut0 = 4.05 + (1.42 - 4.05) * f0;
      const yOut0 = 0.86 + (9.75 - 0.86) * f0;
      const rIn0 = 3.15 + (1.32 - 3.15) * f0;
      const yIn0 = 1.42 + (8.95 - 1.42) * f0;
      const rOut1 = 4.05 + (1.42 - 4.05) * f1;
      const yOut1 = 0.86 + (9.75 - 0.86) * f1;
      // Horizontal tie rung with small vertical offset
      addStrut(
        acc,
        [dirX * rOut0, yOut0 + 0.12, dirZ * rOut0],
        [dirX * rIn0, yIn0 + 0.08, dirZ * rIn0],
        0.08,
        6,
        M.trim,
      );
      // Diagonal triangulation web strut with small vertical offset
      addStrut(
        acc,
        [dirX * rIn0, yIn0 + 0.22, dirZ * rIn0],
        [dirX * rOut1, yOut1 - 0.14, dirZ * rOut1],
        0.08,
        6,
        M.metal,
      );
    }
  }

  // --- 4. Triple stacked concentric jump-gate calibration focus rings + tilted harmonic gimbal ---
  addTiltedTorusX(acc, 7.25, 2.95, 0.14, 32, 10, 0.0, M.metal);
  addTiltedTorusX(acc, 8.95, 2.48, 0.12, 28, 10, 0.0, M.accent);
  addTiltedTorusX(acc, 10.65, 2.02, 0.13, 24, 10, 0.0, M.metal);
  // Oblique X-axis-tilted harmonic calibration gimbal torus (strictly symmetric across x = 0)
  addTiltedTorusX(acc, 8.95, 3.25, 0.1, 30, 10, 0.42, M.metal);

  // Radial suspension spokes linking the triple focus rings to the central pylon shaft
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    const cx = Math.cos(a);
    const cz = Math.sin(a);
    addStrut(acc, [cx * 1.42, 7.25, cz * 1.42], [cx * 2.86, 7.25, cz * 2.86], 0.08, 6, M.trim);
    addStrut(acc, [cx * 1.24, 8.95, cz * 1.24], [cx * 2.4, 8.95, cz * 2.4], 0.07, 6, M.trim);
    addStrut(acc, [cx * 1.02, 10.65, cz * 1.02], [cx * 1.94, 10.65, cz * 1.94], 0.07, 6, M.trim);
  }

  // --- 5. Luminous crystal finial crown & 4 emitter tuning prongs (`y = 14.80 m`) ---
  addFrustum(acc, 0, 11.55, 0.0, 1.02, 0.72, 0.42, 6, M.metal, hexPhase, false);
  // Faceted octagonal translucent `glass` emitter cage enclosing the luminous `accent` crystal
  addBiPyramid(acc, 0, 11.95, 13.05, 14.15, 0.0, 0.68, 8, M.glass, Math.PI / 8);
  addBiPyramid(acc, 0, 12.25, 13.45, 14.8, 0.0, 0.36, 6, M.accent, hexPhase);
  // 4 slender symmetric emitter prongs flanking the crystal core
  for (const [sx, sz] of corners) {
    const px = sx * 0.76;
    const pz = sz * 0.76;
    addStrut(acc, [px, 11.88, pz], [sx * 0.56, 14.32, sz * 0.56], 0.065, 6, M.metal);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ORBITAL_JUMP_PYLON_MATERIALS };
}
