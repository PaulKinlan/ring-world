// Procedural M3/M6 Glacier Serac Lantern Spire (`ModelKind = 'ruin'`).
//
// Icefall Serac-Ridge Thermal Lantern & Crevasse Warning Spire (~11.8 m wide x 13.35 m tall x
// 12.4 m deep), designed for `glacier-valleys-v1` / `arctic-shelves-v1` fractured icefields:
//   - Grounded frost-hewn granite ridge plinth (`y = 0.000 m`) braced by 8 angled ice-cutter ribs
//     and a projecting `+z` crampon stair-ramp & shelter portal flanked by twin heat-lantern posts
//     (`maxZ > |minZ|`)
//   - Elevated tapered thermal beacon drum (`primary` + `glass` amber ice-melt lens core +
//     `secondary` wind-baffle niches) encircled by three horizontal bronze heat-coil tori (`metal`)
//     and a central vertical XY-plane ridge-sight ring
//   - Twin bilaterally symmetric `+/-x` avalanche warning masts carrying vertical XY-plane bronze
//     chime rings (`metal`) and tied to the central drum by braced alloy struts
//   - Crowning glacial lantern cupola & thermal beacon apex reaching exact `y = 13.35 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   crampon stair-ramp & shelter portal facing +z, symmetric across x = 0, CCW outward triangles
//   on closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const GLACIER_SERAC_LANTERN_SPIRE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `GLACIER_SERAC_LANTERN_SPIRE_MATERIALS`. */
export const GLACIER_SERAC_LANTERN_SPIRE_MATERIAL = {
  /** Thermal beacon drum hull, avalanche warning masts, and portal snow-hood. */
  primary: 0,
  /** Recessed wind-baffle niches, shadowed shelter entry, and plinth sockets. */
  secondary: 1,
  /** Heat-lantern post tips, warning mast strobes, and crowning thermal apex. */
  accent: 2,
  /** Horizontal heat-coil tori, vertical ridge-sight & chime rings, and struts. */
  metal: 3,
  /** Ridge-plinth cornice bands, ramp curbs, and cupola bezel collars. */
  trim: 4,
  /** Grounded granite ridge plinth, ice-cutter ribs, and `+z` ramp (`y = 0`). */
  stone: 5,
  /** Amber ice-melt lens core, mast sight prisms, and heat-lantern panes. */
  glass: 6,
} as const;

export type GlacierSeracLanternSpireMaterialId =
  (typeof GLACIER_SERAC_LANTERN_SPIRE_MATERIAL)[keyof typeof GLACIER_SERAC_LANTERN_SPIRE_MATERIAL];

/** Nominal bounding dimensions of the Glacier Serac Lantern Spire (metres). */
export const GLACIER_SERAC_LANTERN_SPIRE_SIZE = {
  widthM: 11.8,
  heightM: 13.35,
  depthM: 12.4,
} as const;

export interface GlacierSeracLanternSpireModel {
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
  readonly mat: GlacierSeracLanternSpireMaterialId;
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
  mat: GlacierSeracLanternSpireMaterialId,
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
  mat: GlacierSeracLanternSpireMaterialId,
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
  mat: GlacierSeracLanternSpireMaterialId,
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
  mat: GlacierSeracLanternSpireMaterialId,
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
  mat: GlacierSeracLanternSpireMaterialId,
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
  mat: GlacierSeracLanternSpireMaterialId,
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
  mat: GlacierSeracLanternSpireMaterialId,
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
  mat: GlacierSeracLanternSpireMaterialId,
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
 * Build the procedural M3/M6 Glacier Serac Lantern Spire (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildGlacierSeracLanternSpireModel(): GlacierSeracLanternSpireModel {
  const M = GLACIER_SERAC_LANTERN_SPIRE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const octPhase = Math.PI / 8;

  // --- 1. Grounded Frost-Hewn Granite Ridge Plinth (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, 0, 4.82, 4.36, 0.65, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.63, 0, 4.04, 3.86, 0.38, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 0.99, 0, 3.76, 3.34, 0.9, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.87, 0, 3.48, 3.36, 0.34, 8, M.trim, octPhase, false);

  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 4.3, 0.34, sa * 4.3], [ca * 2.52, 3.28, sa * 2.52], 0.22, 6, M.stone);
    addBox(acc, ca * 4.3, 0.0, sa * 4.3, 0.36, 0.56, 0.36, M.secondary);
  }

  // --- 2. Projecting +z Crampon Stair-Ramp, Shelter Portal & Heat-Lantern Posts ---
  addRampWedge(acc, 0, 1.34, 3.54, 6.96, 0.0, 1.06, 0.22, M.stone);
  for (const sx of [-1, 1] as const) {
    addRampWedge(acc, sx * 1.48, 0.16, 3.54, 6.96, 0.0, 1.38, 0.45, M.trim);
  }
  addBox(acc, 0, 0.98, 3.44, 1.24, 2.86, 0.72, M.primary);
  addBox(acc, 0, 1.08, 4.1, 0.72, 2.06, 0.18, M.secondary);
  addBox(acc, 0, 3.48, 3.78, 1.36, 0.34, 0.62, M.trim);
  addRampWedge(acc, 0, 1.38, 2.56, 4.4, 3.8, 4.46, 3.92, M.primary);
  addBox(acc, 0, 3.32, 4.24, 0.68, 0.15, 0.09, M.accent);

  for (const sx of [-1, 1] as const) {
    const bx = sx * 2.18;
    const bz = 6.38;
    addFrustum(acc, bx, 0.0, bz, 0.52, 0.42, 0.45, 6, M.stone, 0, false);
    addFrustum(acc, bx, 0.43, bz, 0.33, 0.25, 1.0, 6, M.primary, 0, false);
    addFrustum(acc, bx, 1.41, bz, 0.29, 0.23, 0.62, 6, M.glass, 0, false);
    addFrustum(acc, bx, 2.01, bz, 0.35, 0.27, 0.17, 6, M.trim, 0, false);
    addCone(acc, bx, 2.16, bz, 0.23, 0.62, 6, M.accent, 0);
  }

  addBox(acc, 0, 0.0, -4.36, 0.66, 3.02, 0.56, M.stone);
  addFrustum(acc, 0, 0.0, -4.84, 0.62, 0.36, 2.58, 6, M.secondary, 0, false);

  // --- 3. Thermal Beacon Drum, Ice-Melt Lens Core & Heat-Coil Tori ---
  addFrustum(acc, 0, 2.19, 0, 2.98, 2.64, 1.82, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 3.99, 0, 2.8, 2.62, 0.39, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 4.36, 0, 2.06, 1.9, 0.48, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 4.82, 0, 1.62, 1.36, 2.64, 8, M.glass, octPhase, false);

  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + Math.PI / 6;
    addStrut(
      acc,
      [Math.cos(a) * 1.8, 4.74, Math.sin(a) * 1.8],
      [Math.cos(a) * 1.5, 7.62, Math.sin(a) * 1.5],
      0.13,
      6,
      M.primary,
    );
  }

  addHorizontalTorus(acc, 0, 5.08, 0, 2.52, 0.13, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 6.34, 0, 2.68, 0.14, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 7.64, 0, 2.22, 0.13, 24, 8, M.metal);
  addVerticalTorus(acc, 0, 6.34, 0, 2.12, 0.12, 28, 8, M.metal);

  // --- 4. Twin Symmetric +/-x Avalanche Warning Masts ---
  for (const sx of [-1, 1] as const) {
    const wx = sx * 4.84;
    addFrustum(acc, wx, 0.0, 0, 0.82, 0.64, 1.46, 6, M.stone, 0, false);
    addFrustum(acc, wx, 1.44, 0, 0.5, 0.36, 4.62, 6, M.primary, 0, false);
    addFrustum(acc, wx, 6.04, 0, 0.56, 0.46, 0.32, 6, M.trim, 0, false);
    addFrustum(acc, wx, 6.34, 0, 0.39, 0.35, 0.62, 6, M.glass, 0, false);
    addCone(acc, wx, 6.94, 0, 0.31, 0.82, 6, M.accent, 0);
    addVerticalTorus(acc, wx, 6.64, 0, 0.92, 0.09, 20, 8, M.metal);

    addStrut(acc, [sx * 4.54, 4.22, 0], [sx * 2.52, 4.22, 0], 0.14, 6, M.primary);
    addStrut(acc, [sx * 4.56, 5.8, 0], [sx * 2.0, 7.56, 0], 0.1, 6, M.metal);
    addStrut(acc, [sx * 4.56, 2.5, 0], [sx * 2.92, 3.82, 0], 0.11, 6, M.metal);
  }

  // --- 5. Crowning Glacial Lantern Cupola & Thermal Apex (`y = 7.44..13.35`) ---
  addFrustum(acc, 0, 7.44, 0, 1.74, 1.62, 0.42, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 7.84, 0, 1.44, 1.02, 1.48, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 9.3, 0, 1.16, 0.96, 0.38, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 9.66, 0, 0.78, 0.6, 1.16, 8, M.glass, octPhase, false);
  addFrustum(acc, 0, 10.8, 0, 0.84, 0.5, 0.38, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 11.16, 0, 0.44, 0.32, 0.68, 8, M.accent, octPhase, false);
  addFrustum(acc, 0, 11.82, 0, 0.23, 0.12, 0.8, 6, M.metal, 0, true);
  addCone(acc, 0, 12.6, 0, 0.16, 0.75, 6, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: GLACIER_SERAC_LANTERN_SPIRE_MATERIALS };
}
