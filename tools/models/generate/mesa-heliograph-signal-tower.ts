// Procedural M3/M6 Mesa Heliograph Signal Tower (`ModelKind = 'station'`).
//
// Red-Mesa Long-Distance Optical Heliograph & Mirror-Relay Tower (~16.9 m wide x 17.20 m tall
// x 17.7 m deep), designed for `badlands-canyons-v1` / `desert-dunes-v1` high mesas:
//   - Grounded reinforced octagonal red-sandstone mesa bastion (`y = 0.000 m`) braced by 8 raking
//     wind-scoured buttresses and a projecting `+z` signal-deck ramp & optics vestibule flanked by
//     twin alignment obelisks (`maxZ > |minZ|`)
//   - Elevated circular heliograph rotunda (`primary` + `glass` 360-degree prism gallery + `trim`
//     sun-baffle cornices) encircled by dual observation deck guardrails (`metal`)
//   - Twin bilaterally symmetric `+/-x` shutter-mirror relay pylons carrying vertical XY-plane
//     gimbal rings (`metal`) and crystalline heliostat cores (`glass`), tied by cross-braced
//     overhead signal trusses
//   - Upper three-ring optical beacon crown (`metal` tori) and mesa relay spire reaching exact
//     `y = 17.20 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   signal-deck ramp & optics vestibule facing +z, symmetric across x = 0, CCW outward triangles
//   on closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const MESA_HELIOGRAPH_SIGNAL_TOWER_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `MESA_HELIOGRAPH_SIGNAL_TOWER_MATERIALS`. */
export const MESA_HELIOGRAPH_SIGNAL_TOWER_MATERIAL = {
  /** Heliograph rotunda hull, shutter-mirror pylons, and optics vestibule hood. */
  primary: 0,
  /** Recessed sun-baffle louvers, shadowed vestibule portal, and mesa sockets. */
  secondary: 1,
  /** Alignment obelisk caps, mirror pylon strobes, and crowning relay apex. */
  accent: 2,
  /** Observation guardrails, vertical gimbal rings, beacon tori, and trusses. */
  metal: 3,
  /** Sun-baffle cornice bands, ramp balustrade curbs, and prism-gallery bezels. */
  trim: 4,
  /** Grounded red-sandstone mesa bastion, buttresses, and `+z` ramp (`y = 0`). */
  stone: 5,
  /** 360-degree prism gallery glazing, heliostat cores, and upper lantern core. */
  glass: 6,
} as const;

export type MesaHeliographSignalTowerMaterialId =
  (typeof MESA_HELIOGRAPH_SIGNAL_TOWER_MATERIAL)[keyof typeof MESA_HELIOGRAPH_SIGNAL_TOWER_MATERIAL];

/** Nominal bounding dimensions of the Mesa Heliograph Signal Tower (metres). */
export const MESA_HELIOGRAPH_SIGNAL_TOWER_SIZE = {
  widthM: 16.9,
  heightM: 17.2,
  depthM: 17.7,
} as const;

export interface MesaHeliographSignalTowerModel {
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
  readonly mat: MesaHeliographSignalTowerMaterialId;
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
  mat: MesaHeliographSignalTowerMaterialId,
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
  mat: MesaHeliographSignalTowerMaterialId,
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
  mat: MesaHeliographSignalTowerMaterialId,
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
  mat: MesaHeliographSignalTowerMaterialId,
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
  mat: MesaHeliographSignalTowerMaterialId,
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
  mat: MesaHeliographSignalTowerMaterialId,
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
  mat: MesaHeliographSignalTowerMaterialId,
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
  mat: MesaHeliographSignalTowerMaterialId,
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
 * Build the procedural M3/M6 Mesa Heliograph Signal Tower (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildMesaHeliographSignalTowerModel(): MesaHeliographSignalTowerModel {
  const M = MESA_HELIOGRAPH_SIGNAL_TOWER_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const octPhase = Math.PI / 8;

  // --- 1. Grounded Red-Sandstone Mesa Bastion (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, 0, 6.92, 6.42, 0.92, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.9, 0, 5.88, 5.68, 0.52, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 1.4, 0, 5.74, 4.94, 1.52, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 2.9, 0, 5.18, 5.02, 0.44, 8, M.trim, octPhase, false);

  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 6.3, 0.52, sa * 6.3], [ca * 4.3, 4.08, sa * 4.3], 0.31, 6, M.stone);
    addBox(acc, ca * 6.3, 0.0, sa * 6.3, 0.51, 0.8, 0.51, M.secondary);
  }

  // --- 2. Projecting +z Signal-Deck Ramp, Optics Vestibule & Obelisks ---
  addRampWedge(acc, 0, 2.08, 4.86, 10.22, 0.0, 1.68, 0.33, M.stone);
  for (const sx of [-1, 1] as const) {
    addRampWedge(acc, sx * 2.26, 0.2, 4.86, 10.22, 0.0, 2.12, 0.7, M.trim);
  }
  addBox(acc, 0, 1.5, 4.9, 1.92, 3.48, 1.04, M.primary);
  addBox(acc, 0, 1.62, 5.88, 1.14, 2.48, 0.2, M.secondary);
  addBox(acc, 0, 4.54, 5.16, 2.08, 0.43, 0.96, M.trim);
  addRampWedge(acc, 0, 1.98, 3.78, 6.16, 4.95, 5.78, 5.1, M.primary);
  addBox(acc, 0, 4.24, 6.02, 1.08, 0.22, 0.09, M.accent);

  for (const sx of [-1, 1] as const) {
    const px = sx * 3.24;
    const pz = 9.4;
    addFrustum(acc, px, 0.0, pz, 0.78, 0.64, 0.64, 6, M.stone, 0, false);
    addFrustum(acc, px, 0.62, pz, 0.48, 0.38, 1.42, 6, M.primary, 0, false);
    addFrustum(acc, px, 2.02, pz, 0.42, 0.34, 0.8, 6, M.glass, 0, false);
    addFrustum(acc, px, 2.8, pz, 0.5, 0.42, 0.24, 6, M.trim, 0, false);
    addCone(acc, px, 3.02, pz, 0.33, 0.82, 6, M.accent, 0);
  }

  addBox(acc, 0, 0.0, -6.22, 1.04, 4.32, 0.84, M.stone);
  addFrustum(acc, 0, 0.0, -6.82, 0.94, 0.58, 3.5, 6, M.secondary, 0, false);

  // --- 3. Heliograph Rotunda, 360-Degree Prism Gallery & Guardrails ---
  addFrustum(acc, 0, 3.32, 0, 4.52, 4.14, 1.66, 12, M.primary, 0, true);
  addFrustum(acc, 0, 4.96, 0, 5.14, 5.02, 0.5, 12, M.trim, 0, false);
  addHorizontalTorus(acc, 0, 5.88, 0, 5.08, 0.11, 34, 8, M.metal);
  addHorizontalTorus(acc, 0, 6.46, 0, 5.08, 0.11, 34, 8, M.metal);

  addFrustum(acc, 0, 5.44, 0, 3.92, 3.56, 2.7, 12, M.glass, 0, true);
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    addStrut(
      acc,
      [Math.cos(a) * 4.12, 5.36, Math.sin(a) * 4.12],
      [Math.cos(a) * 3.74, 8.28, Math.sin(a) * 3.74],
      0.2,
      6,
      M.primary,
    );
  }
  addFrustum(acc, 0, 8.12, 0, 4.04, 3.86, 0.48, 12, M.trim, 0, false);
  addFrustum(acc, 0, 8.58, 0, 3.46, 2.64, 1.28, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 9.84, 0, 2.78, 2.52, 0.48, 8, M.secondary, octPhase, false);

  // --- 4. Twin Symmetric +/-x Shutter-Mirror Relay Pylons ---
  for (const sx of [-1, 1] as const) {
    const tx = sx * 7.16;
    addFrustum(acc, tx, 0.0, 0, 1.28, 1.0, 1.68, 6, M.stone, 0, false);
    addFrustum(acc, tx, 1.66, 0, 0.8, 0.56, 6.38, 6, M.primary, 0, true);
    addFrustum(acc, tx, 4.98, 0, 0.88, 0.82, 0.44, 6, M.trim, 0, false);
    addFrustum(acc, tx, 8.02, 0, 0.7, 0.62, 0.7, 6, M.secondary, 0, false);
    addVerticalTorus(acc, tx, 9.74, 0, 1.26, 0.12, 28, 8, M.metal);
    addBox(acc, tx, 9.1, 0, 0.7, 1.34, 0.18, M.glass);
    addCone(acc, tx, 10.94, 0, 0.31, 1.0, 6, M.accent, 0);

    addStrut(acc, [sx * 6.72, 5.2, 0.48], [sx * 4.54, 5.2, 0.48], 0.15, 6, M.primary);
    addStrut(acc, [sx * 6.72, 5.2, -0.48], [sx * 4.54, 5.2, -0.48], 0.15, 6, M.primary);
    addStrut(acc, [sx * 6.8, 7.88, 0], [sx * 3.7, 8.36, 0], 0.13, 6, M.metal);
    addStrut(acc, [sx * 6.8, 2.72, 0], [sx * 4.94, 4.76, 0], 0.14, 6, M.metal);
  }

  // --- 5. Upper Optical Beacon Crown & Mesa Relay Spire (`y = 10.30..17.20`) ---
  addFrustum(acc, 0, 10.3, 0, 2.3, 1.88, 1.12, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 11.4, 0, 1.58, 1.24, 2.78, 8, M.glass, octPhase, false);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    addStrut(
      acc,
      [Math.cos(a) * 1.82, 11.32, Math.sin(a) * 1.82],
      [Math.cos(a) * 1.44, 14.34, Math.sin(a) * 1.44],
      0.13,
      6,
      M.primary,
    );
  }

  addHorizontalTorus(acc, 0, 11.54, 0, 3.16, 0.14, 32, 8, M.metal);
  addHorizontalTorus(acc, 0, 12.88, 0, 2.84, 0.14, 32, 8, M.metal);
  addHorizontalTorus(acc, 0, 14.18, 0, 2.38, 0.13, 30, 8, M.metal);

  addFrustum(acc, 0, 14.16, 0, 1.5, 1.42, 0.44, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 14.58, 0, 1.24, 0.76, 0.74, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 15.3, 0, 0.6, 0.46, 0.62, 8, M.accent, octPhase, false);
  addFrustum(acc, 0, 15.9, 0, 0.28, 0.14, 0.62, 6, M.metal, 0, true);
  addCone(acc, 0, 16.5, 0, 0.18, 0.7, 6, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: MESA_HELIOGRAPH_SIGNAL_TOWER_MATERIALS };
}
