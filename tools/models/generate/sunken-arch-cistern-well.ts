// Procedural M3/M6 Sunken Arch Cistern Well (`ModelKind = 'ruin'`).
//
// Terraced Karst-Oasis Vaulted Aqueduct Cistern & Plumb-Gauge Pavilion (~11.8 m wide x 13.2 m
// tall x 12.6 m deep), designed for `oasis-dunes-v1` / `karst-sinks-v1` limestone sink basins:
//   - Grounded stepped limestone cistern rim (`y = 0.000 m`) braced by 8 radial masonry piers and
//     a projecting `+z` terraced water-bearer ramp & shaded cistern threshold flanked by twin
//     bronze-capped plumb bollards (`maxZ > |minZ|`)
//   - Recessed octagonal vaulted well gallery (`primary` + `secondary` shadow basin) enclosing a
//     deep crystalline aquifer skylight prism (`glass`), ringed by triple bronze plumb-line tori
//     (`metal`) and a vertical XY-plane aqueduct balance hoop
//   - Twin bilaterally symmetric `+/-x` counterweighted bucket-winch pylons carrying vertical
//     XY-plane pulley wheels (`metal`) and tied by diagonal cedar-and-iron arch braces
//   - Crowning tiered cistern cupola, water-level lantern drum, and bronze plumb-bob finial
//     reaching exact `y = 13.20 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   terraced water-bearer approach ramp facing +z, symmetric across x = 0, CCW outward triangles
//   on closed 2-manifold solids. No colour is stored; looks come from per-model material names
//   and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const SUNKEN_ARCH_CISTERN_WELL_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `SUNKEN_ARCH_CISTERN_WELL_MATERIALS`. */
export const SUNKEN_ARCH_CISTERN_WELL_MATERIAL = {
  /** Vaulted well gallery walls, twin bucket-winch pylons, and cistern cupola. */
  primary: 0,
  /** Recessed cistern basin shadow, cool vestibule recess, and plinth shadow courses. */
  secondary: 1,
  /** Plumb bollard finials, winch cap indicators, and crowning bronze plumb-bob apex. */
  accent: 2,
  /** Plumb-line halo tori, vertical pulley wheels, aqueduct hoop, and diagonal braces. */
  metal: 3,
  /** Carved limestone cornices, vestibule lintel, and stepped ramp curb ledges. */
  trim: 4,
  /** Grounded limestone cistern rim, radial masonry piers, and `+z` approach ramp (`y = 0`). */
  stone: 5,
  /** Aquifer skylight prism, winch lantern lenses, and water-level gauge drum. */
  glass: 6,
} as const;

export type SunkenArchCisternWellMaterialId =
  (typeof SUNKEN_ARCH_CISTERN_WELL_MATERIAL)[keyof typeof SUNKEN_ARCH_CISTERN_WELL_MATERIAL];

/** Nominal bounding dimensions of the Sunken Arch Cistern Well (metres). */
export const SUNKEN_ARCH_CISTERN_WELL_SIZE = {
  widthM: 11.8,
  heightM: 13.2,
  depthM: 12.6,
} as const;

export interface SunkenArchCisternWellModel {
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
  readonly mat: SunkenArchCisternWellMaterialId;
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
  mat: SunkenArchCisternWellMaterialId,
  uvA: Vec2 = [0, 0],
  uvB: Vec2 = [1, 0],
  uvC: Vec2 = [1, 1],
  uvD: Vec2 = [0, 1],
): void {
  tris.push({ a, b, c, uvA, uvB, uvC, mat }, { a, b: c, c: d, uvA, uvB: uvC, uvC: uvD, mat });
}

function addBox(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: SunkenArchCisternWellMaterialId,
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

function addRampWedge(
  acc: MeshAcc,
  cx: number,
  hx: number,
  z0: number,
  z1: number,
  yBase: number,
  h0: number,
  h1: number,
  mat: SunkenArchCisternWellMaterialId,
): void {
  const verts: Vec3[] = [
    pt(cx - hx, yBase, z0),
    pt(cx + hx, yBase, z0),
    pt(cx + hx, yBase, z1),
    pt(cx - hx, yBase, z1),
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

function addFrustum(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r0: number,
  r1: number,
  height: number,
  sides: number,
  mat: SunkenArchCisternWellMaterialId,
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

function addCone(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r: number,
  height: number,
  sides: number,
  mat: SunkenArchCisternWellMaterialId,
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

function addHorizontalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: SunkenArchCisternWellMaterialId,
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

function addVerticalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: SunkenArchCisternWellMaterialId,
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
      verts.push(pt(cx + r * ct, cy + r * st, cz + minorR * sp));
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
      addQuad(tris, p00, p10, p11, p01, mat, [u0, v0], [u1, v0], [u1, v1], [u0, v1]);
    }
  }
  emitClosedSolid(acc, verts, tris, true);
}

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: SunkenArchCisternWellMaterialId,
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
 * Build the procedural M3/M6 Sunken Arch Cistern Well (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildSunkenArchCisternWellModel(): SunkenArchCisternWellModel {
  const M = SUNKEN_ARCH_CISTERN_WELL_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const octPhase = Math.PI / 8;

  // --- 1. Grounded Stepped Limestone Cistern Rim (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, 0, 5.05, 4.68, 0.68, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.65, 0, 4.35, 4.18, 0.44, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 1.06, 0, 4.02, 3.62, 0.9, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.94, 0, 3.78, 3.64, 0.36, 8, M.trim, octPhase, false);

  // 8 radial masonry piers grounded at `y = 0`
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 4.55, 0.38, sa * 4.55], [ca * 2.82, 3.22, sa * 2.82], 0.25, 6, M.stone);
    addBox(acc, ca * 4.55, 0.0, sa * 4.55, 0.39, 0.6, 0.39, M.secondary);
  }

  // --- 2. Projecting +z Terraced Water-Bearer Ramp & Plumb Bollards ---
  addRampWedge(acc, 0, 1.38, 3.68, 7.25, 0.0, 1.12, 0.22, M.stone);
  for (const sx of [-1, 1] as const) {
    // 0.02 m overlap with main ramp (`1.38 + 0.16 - 0.02 = 1.52`) for watertight topology
    addRampWedge(acc, sx * 1.52, 0.16, 3.68, 7.25, 0.0, 1.46, 0.48, M.trim);
  }
  addBox(acc, 0, 1.04, 3.6, 1.32, 2.9, 0.8, M.primary);
  addBox(acc, 0, 1.14, 4.34, 0.78, 2.12, 0.18, M.secondary);
  addBox(acc, 0, 3.56, 3.94, 1.46, 0.36, 0.7, M.trim);
  addRampWedge(acc, 0, 1.46, 2.68, 4.58, 3.9, 4.58, 4.02, M.stone);
  addBox(acc, 0, 3.4, 4.46, 0.74, 0.16, 0.09, M.accent);

  // Twin bronze-capped plumb bollards flanking the ramp foot (`x = +/-2.30, z = 6.65`)
  for (const sx of [-1, 1] as const) {
    const bx = sx * 2.3;
    const bz = 6.65;
    addFrustum(acc, bx, 0.0, bz, 0.58, 0.48, 0.48, 6, M.stone, 0, false);
    addFrustum(acc, bx, 0.46, bz, 0.38, 0.31, 1.02, 6, M.primary, 0, false);
    addFrustum(acc, bx, 1.46, bz, 0.34, 0.28, 0.62, 6, M.glass, 0, false);
    addFrustum(acc, bx, 2.06, bz, 0.4, 0.32, 0.18, 6, M.trim, 0, false);
    addCone(acc, bx, 2.22, bz, 0.26, 0.66, 6, M.accent, 0);
  }

  // Rear `-z` cistern spillway headwall (shorter than `+z` ramp so `maxZ > |minZ|`)
  addBox(acc, 0, 0.0, -4.6, 0.76, 3.1, 0.64, M.stone);
  addFrustum(acc, 0, 0.0, -5.05, 0.68, 0.44, 2.55, 6, M.secondary, 0, false);

  // --- 3. Recessed Octagonal Vaulted Well Gallery & Aquifer Skylight Prism ---
  addFrustum(acc, 0, 2.28, 0, 3.2, 2.88, 1.82, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 4.08, 0, 3.04, 2.86, 0.42, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 4.48, 0, 2.32, 2.12, 0.52, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 4.98, 0, 1.82, 1.5, 2.6, 8, M.glass, octPhase, false);

  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + Math.PI / 6;
    addStrut(
      acc,
      [Math.cos(a) * 1.98, 4.9, Math.sin(a) * 1.98],
      [Math.cos(a) * 1.66, 7.75, Math.sin(a) * 1.66],
      0.13,
      6,
      M.primary,
    );
  }

  // Triple bronze plumb-line halo tori + central vertical XY aqueduct hoop (`metal`)
  addHorizontalTorus(acc, 0, 5.18, 0, 2.74, 0.13, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 6.42, 0, 2.92, 0.14, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 7.78, 0, 2.42, 0.13, 24, 8, M.metal);
  addVerticalTorus(acc, 0, 6.42, 0, 2.28, 0.12, 28, 8, M.metal);

  // --- 4. Twin Symmetric +/-x Counterweighted Bucket-Winch Pylons ---
  for (const sx of [-1, 1] as const) {
    const wx = sx * 5.02;
    addFrustum(acc, wx, 0.0, 0, 0.88, 0.72, 1.48, 6, M.stone, 0, false);
    addFrustum(acc, wx, 1.46, 0, 0.56, 0.42, 4.55, 6, M.primary, 0, false);
    addFrustum(acc, wx, 5.98, 0, 0.64, 0.54, 0.34, 6, M.trim, 0, false);
    addFrustum(acc, wx, 6.3, 0, 0.44, 0.4, 0.66, 6, M.glass, 0, false);
    addCone(acc, wx, 6.94, 0, 0.34, 0.84, 6, M.accent, 0);
    addVerticalTorus(acc, wx, 6.62, 0, 0.96, 0.09, 20, 8, M.metal);

    // Diagonal cedar-and-iron arch braces with separated endpoints
    addStrut(acc, [sx * 4.68, 4.22, 0], [sx * 2.72, 4.22, 0], 0.14, 6, M.primary);
    addStrut(acc, [sx * 4.7, 5.78, 0], [sx * 2.18, 7.68, 0], 0.1, 6, M.metal);
    addStrut(acc, [sx * 4.7, 2.52, 0], [sx * 3.16, 3.82, 0], 0.11, 6, M.metal);
  }

  // --- 5. Tiered Cistern Cupola, Water-Level Lantern & Plumb-Bob Finial (`y = 7.56..13.20`) ---
  addFrustum(acc, 0, 7.56, 0, 1.92, 1.78, 0.42, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 7.96, 0, 1.58, 1.14, 1.42, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 9.36, 0, 1.26, 1.06, 0.36, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 9.7, 0, 0.88, 0.68, 1.08, 8, M.glass, octPhase, false);
  addFrustum(acc, 0, 10.76, 0, 0.94, 0.56, 0.38, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 11.12, 0, 0.46, 0.34, 0.64, 8, M.accent, octPhase, false);
  addFrustum(acc, 0, 11.74, 0, 0.24, 0.12, 0.76, 6, M.metal, 0, true);
  addCone(acc, 0, 12.48, 0, 0.18, 0.72, 6, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: SUNKEN_ARCH_CISTERN_WELL_MATERIALS };
}
