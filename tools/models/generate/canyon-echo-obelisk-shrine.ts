// Procedural M3/M6 Canyon Echo Obelisk Shrine (`ModelKind = 'ruin'`).
//
// Red-Sandstone Slot-Canyon Acoustic Echo Obelisk & Desert Signal Shrine (~12.6 m wide x 14.0 m
// tall x 13.2 m deep), designed for `badlands-canyons-v1` / `desert-dunes-v1` echo canyons:
//   - Grounded stepped sandstone canyon plinth (`y = 0.000 m`) braced by 8 radial mesa ribs
//     and a projecting `+z` switchback ramp & echo-gate flanked by twin marker obelisks
//     (`maxZ > |minZ|`)
//   - Elevated tapered resonance obelisk drum (`primary` + `glass` sonic-mirror core + `secondary`
//     acoustic channels) encircled by three horizontal bronze parabolic tori (`metal`) and a
//     central vertical XY-plane echo-focus ring
//   - Twin bilaterally symmetric `+/-x` canyon-rim listening spires carrying vertical XY-plane
//     parabolic collector rings (`metal`) and tied by cantilevered struts
//   - Crowning desert echo cupola & signal spire apex reaching exact `y = 14.00 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   switchback ramp & echo-gate facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CANYON_ECHO_OBELISK_SHRINE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CANYON_ECHO_OBELISK_SHRINE_MATERIALS`. */
export const CANYON_ECHO_OBELISK_SHRINE_MATERIAL = {
  /** Resonance obelisk drum, listening spires, and echo-gate sun-hood. */
  primary: 0,
  /** Recessed acoustic channels, shaded echo-gate portal, and mesa sockets. */
  secondary: 1,
  /** Marker obelisk tips, listening spire beacons, and crowning signal apex. */
  accent: 2,
  /** Horizontal parabolic tori, vertical echo-focus & collector rings, and struts. */
  metal: 3,
  /** Canyon-plinth cornice bands, ramp balustrade curbs, and cupola bezels. */
  trim: 4,
  /** Grounded stepped sandstone plinth, mesa ribs, and `+z` ramp (`y = 0`). */
  stone: 5,
  /** Sonic-mirror prism core, collector sight lenses, and marker lanterns. */
  glass: 6,
} as const;

export type CanyonEchoObeliskShrineMaterialId =
  (typeof CANYON_ECHO_OBELISK_SHRINE_MATERIAL)[keyof typeof CANYON_ECHO_OBELISK_SHRINE_MATERIAL];

/** Nominal bounding dimensions of the Canyon Echo Obelisk Shrine (metres). */
export const CANYON_ECHO_OBELISK_SHRINE_SIZE = {
  widthM: 12.6,
  heightM: 14.0,
  depthM: 13.2,
} as const;

export interface CanyonEchoObeliskShrineModel {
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
  readonly mat: CanyonEchoObeliskShrineMaterialId;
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
  mat: CanyonEchoObeliskShrineMaterialId,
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
  mat: CanyonEchoObeliskShrineMaterialId,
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
  mat: CanyonEchoObeliskShrineMaterialId,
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
  mat: CanyonEchoObeliskShrineMaterialId,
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
  mat: CanyonEchoObeliskShrineMaterialId,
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
  mat: CanyonEchoObeliskShrineMaterialId,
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
  mat: CanyonEchoObeliskShrineMaterialId,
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
  mat: CanyonEchoObeliskShrineMaterialId,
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
 * Build the procedural M3/M6 Canyon Echo Obelisk Shrine (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildCanyonEchoObeliskShrineModel(): CanyonEchoObeliskShrineModel {
  const M = CANYON_ECHO_OBELISK_SHRINE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const octPhase = Math.PI / 8;

  // --- 1. Grounded Stepped Sandstone Canyon Plinth (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, 0, 5.2, 4.72, 0.72, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.7, 0, 4.36, 4.16, 0.42, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 1.1, 0, 4.04, 3.58, 0.96, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 2.04, 0, 3.76, 3.6, 0.36, 8, M.trim, octPhase, false);

  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 4.66, 0.4, sa * 4.66], [ca * 2.76, 3.54, sa * 2.76], 0.24, 6, M.stone);
    addBox(acc, ca * 4.66, 0.0, sa * 4.66, 0.4, 0.64, 0.4, M.secondary);
  }

  // --- 2. Projecting +z Switchback Ramp, Echo-Gate & Marker Obelisks ---
  addRampWedge(acc, 0, 1.44, 3.78, 7.4, 0.0, 1.16, 0.24, M.stone);
  for (const sx of [-1, 1] as const) {
    addRampWedge(acc, sx * 1.58, 0.16, 3.78, 7.4, 0.0, 1.5, 0.52, M.trim);
  }
  addBox(acc, 0, 1.08, 3.7, 1.34, 3.08, 0.8, M.primary);
  addBox(acc, 0, 1.18, 4.44, 0.82, 2.24, 0.18, M.secondary);
  addBox(acc, 0, 3.74, 4.04, 1.48, 0.36, 0.7, M.trim);
  addRampWedge(acc, 0, 1.5, 2.78, 4.72, 4.08, 4.8, 4.2, M.primary);
  addBox(acc, 0, 3.56, 4.58, 0.78, 0.16, 0.09, M.accent);

  for (const sx of [-1, 1] as const) {
    const bx = sx * 2.42;
    const bz = 6.8;
    addFrustum(acc, bx, 0.0, bz, 0.58, 0.48, 0.5, 6, M.stone, 0, false);
    addFrustum(acc, bx, 0.48, bz, 0.38, 0.3, 1.16, 6, M.primary, 0, false);
    addFrustum(acc, bx, 1.62, bz, 0.34, 0.28, 0.68, 6, M.glass, 0, false);
    addFrustum(acc, bx, 2.28, bz, 0.4, 0.32, 0.18, 6, M.trim, 0, false);
    addCone(acc, bx, 2.44, bz, 0.26, 0.72, 6, M.accent, 0);
  }

  addBox(acc, 0, 0.0, -4.66, 0.76, 3.28, 0.64, M.stone);
  addFrustum(acc, 0, 0.0, -5.2, 0.68, 0.42, 2.82, 6, M.secondary, 0, false);

  // --- 3. Resonance Obelisk Drum, Sonic-Mirror Core & Parabolic Tori ---
  addFrustum(acc, 0, 2.38, 0, 3.24, 2.86, 1.98, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 4.34, 0, 3.06, 2.86, 0.42, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 4.74, 0, 2.28, 2.08, 0.52, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 5.24, 0, 1.8, 1.48, 2.82, 8, M.glass, octPhase, false);

  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + Math.PI / 6;
    addStrut(
      acc,
      [Math.cos(a) * 2.0, 5.16, Math.sin(a) * 2.0],
      [Math.cos(a) * 1.68, 8.22, Math.sin(a) * 1.68],
      0.13,
      6,
      M.primary,
    );
  }

  addHorizontalTorus(acc, 0, 5.48, 0, 2.76, 0.13, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 6.82, 0, 2.96, 0.14, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 8.22, 0, 2.44, 0.13, 24, 8, M.metal);
  addVerticalTorus(acc, 0, 6.82, 0, 2.34, 0.12, 28, 8, M.metal);

  // --- 4. Twin Symmetric +/-x Canyon-Rim Listening Spires ---
  for (const sx of [-1, 1] as const) {
    const wx = sx * 5.22;
    addFrustum(acc, wx, 0.0, 0, 0.92, 0.74, 1.6, 6, M.stone, 0, false);
    addFrustum(acc, wx, 1.58, 0, 0.58, 0.42, 4.96, 6, M.primary, 0, false);
    addFrustum(acc, wx, 6.52, 0, 0.64, 0.54, 0.34, 6, M.trim, 0, false);
    addFrustum(acc, wx, 6.84, 0, 0.46, 0.42, 0.72, 6, M.glass, 0, false);
    addCone(acc, wx, 7.54, 0, 0.34, 0.9, 6, M.accent, 0);
    addVerticalTorus(acc, wx, 7.18, 0, 1.02, 0.09, 20, 8, M.metal);

    addStrut(acc, [sx * 4.88, 4.54, 0], [sx * 2.76, 4.54, 0], 0.14, 6, M.primary);
    addStrut(acc, [sx * 4.9, 6.26, 0], [sx * 2.18, 8.14, 0], 0.1, 6, M.metal);
    addStrut(acc, [sx * 4.9, 2.72, 0], [sx * 3.18, 4.12, 0], 0.11, 6, M.metal);
  }

  // --- 5. Crowning Desert Echo Cupola & Signal Spire (`y = 8.04..14.00`) ---
  addFrustum(acc, 0, 8.04, 0, 1.88, 1.76, 0.44, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 8.46, 0, 1.56, 1.1, 1.56, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 10.0, 0, 1.26, 1.04, 0.38, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 10.36, 0, 0.88, 0.68, 1.18, 8, M.glass, octPhase, false);
  addFrustum(acc, 0, 11.52, 0, 0.92, 0.56, 0.38, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 11.88, 0, 0.48, 0.36, 0.66, 8, M.accent, octPhase, false);
  addFrustum(acc, 0, 12.52, 0, 0.24, 0.12, 0.76, 6, M.metal, 0, true);
  addCone(acc, 0, 13.26, 0, 0.18, 0.74, 6, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: CANYON_ECHO_OBELISK_SHRINE_MATERIALS };
}
