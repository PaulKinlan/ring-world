// Procedural M3/M5 Canyon Cliffside Wind Aqueduct (`ModelKind = 'ruin'`).
//
// Stepped Arched Stone-and-Alloy Sky-Aqueduct Water-Conduit Pier (~13.2 m wide x 13.8 m tall x
// 12.6 m deep), designed for deep desert canyons, karst gorges, and mesa water-channel crossings:
//   - Grounded twin stepped sandstone pier foundations (`y = 0.000 m`) framing a recessed canyon
//     spillway trough (`secondary`) and a projecting `+z` inspection causeway flanked by twin
//     sluice-gauge beacon pillars (`maxZ > |minZ|`)
//   - Twin arched stone-and-alloy sky-aqueduct spans (`+/-x`) supporting an elevated glass-lined
//     water conduit channel (`glass` + `trim` retaining curbs) and a central wind-catchment siphon
//     tower ringed by triple circular alloy wind-condenser halo tori (`metal`)
//   - Crowning solar water-level beacon spire reaching exact `y = 13.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   inspection causeway facing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and the
//   province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CANYON_CLIFFSIDE_WIND_AQUEDUCT_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CANYON_CLIFFSIDE_WIND_AQUEDUCT_MATERIALS`. */
export const CANYON_CLIFFSIDE_WIND_AQUEDUCT_MATERIAL = {
  /** Aqueduct pier shafts, arched spans, and central wind-siphon masonry tower. */
  primary: 0,
  /** Recessed canyon spillway trough, under-arch shadow soffits, and vent louvers. */
  secondary: 1,
  /** Sluice-gauge approach beacons, flanking pier finials, and crowning siphon apex. */
  accent: 2,
  /** Triple concentric wind-condenser halo tori, arch tension rods, and siphon collar. */
  metal: 3,
  /** Conduit retaining curbs, arch cornice moldings, and pier cap ledges. */
  trim: 4,
  /** Grounded stepped canyon bedrock footings, central plinth, and `+z` inspection ramp. */
  stone: 5,
  /** Elevated glass-lined aqueduct conduit flume and central siphon pressure chamber. */
  glass: 6,
} as const;

export type CanyonCliffsideWindAqueductMaterialId =
  (typeof CANYON_CLIFFSIDE_WIND_AQUEDUCT_MATERIAL)[keyof typeof CANYON_CLIFFSIDE_WIND_AQUEDUCT_MATERIAL];

/** Nominal bounding dimensions of the Canyon Cliffside Wind Aqueduct (metres). */
export const CANYON_CLIFFSIDE_WIND_AQUEDUCT_SIZE = {
  widthM: 13.2,
  heightM: 13.8,
  depthM: 12.6,
} as const;

export interface CanyonCliffsideWindAqueductModel {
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
  readonly mat: CanyonCliffsideWindAqueductMaterialId;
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
  mat: CanyonCliffsideWindAqueductMaterialId,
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
  mat: CanyonCliffsideWindAqueductMaterialId,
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
  mat: CanyonCliffsideWindAqueductMaterialId,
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
  mat: CanyonCliffsideWindAqueductMaterialId,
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
  mat: CanyonCliffsideWindAqueductMaterialId,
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
  mat: CanyonCliffsideWindAqueductMaterialId,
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
  mat: CanyonCliffsideWindAqueductMaterialId,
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
 * Build the procedural M3/M5 Canyon Cliffside Wind Aqueduct (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildCanyonCliffsideWindAqueductModel(): CanyonCliffsideWindAqueductModel {
  const M = CANYON_CLIFFSIDE_WIND_AQUEDUCT_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const cz = -0.7;
  const octPhase = Math.PI / 8;

  // --- 1. Grounded stepped canyon plinth & spillway trough (`y = 0.000 m`) ---
  addBox(acc, 0, 0.0, cz, 6.45, 1.08, 3.45, M.stone);
  addBox(acc, 0, 1.06, cz, 5.65, 0.68, 2.85, M.secondary);
  addBox(acc, 0, 1.72, cz, 5.15, 0.72, 2.45, M.primary);

  // Projecting `+z` inspection causeway & twin sluice-gauge beacon pillars (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 3.95, 1.72, 1.65, 1.15, M.stone);
  addBox(acc, 0, 1.62, 3.95, 1.56, 0.82, 0.98, M.primary);
  addRampWedge(acc, 0, 1.48, 5.05, 7.65, 1.65, 0.14, M.stone);
  addRampWedge(acc, 0, 1.18, 5.05, 7.45, 1.75, 0.22, M.secondary);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.82, 0.0, 6.95, 0.32, 1.48, 0.32, M.stone);
    addCone(acc, sign * 1.82, 1.46, 6.95, 0.22, 0.68, 6, M.accent, 0);
  }

  // --- 2. Twin flanking aqueduct piers & elevated glass-lined sky-aqueduct flume ---
  for (const sign of [-1, 1] as const) {
    const px = sign * 5.25;
    addBox(acc, px, 0.0, cz, 1.32, 2.45, 1.85, M.stone);
    addBox(acc, px, 2.42, cz, 1.08, 4.45, 1.45, M.primary);
    addBox(acc, px, 6.84, cz, 1.24, 0.28, 1.65, M.trim);
    addCone(acc, px, 7.98, cz, 0.32, 1.18, 6, M.accent, 0);
    // Arched stone ribs curving from each flanking pier into the central siphon tower
    const steps = 6;
    for (let i = 0; i < steps; i++) {
      const t0 = i / steps;
      const t1 = (i + 1) / steps;
      const x0 = sign * (1.85 + t0 * 3.15);
      const x1 = sign * (1.85 + t1 * 3.15);
      const y0 = 4.65 + Math.sin(t0 * Math.PI) * 1.85;
      const y1 = 4.65 + Math.sin(t1 * Math.PI) * 1.85;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      const ext = len > 1e-5 ? 0.04 / len : 0;
      addStrut(
        acc,
        [x0 - dx * ext, y0 - dy * ext, cz],
        [x1 + dx * ext, y1 + dy * ext, cz],
        0.26,
        6,
        M.primary,
      );
    }
    addStrut(acc, [sign * 4.65, 5.25, cz], [sign * 1.95, 5.25, cz], 0.14, 6, M.metal);
  }

  // Continuous elevated aqueduct deck & luminous glass water flume (`y = 7.0..7.95 m`)
  addBox(acc, 0, 7.02, cz, 6.45, 0.34, 1.48, M.trim);
  addBox(acc, 0, 7.34, cz, 6.32, 0.56, 0.92, M.glass);
  addBox(acc, 0, 7.34, cz + 1.18, 6.32, 0.62, 0.22, M.trim);
  addBox(acc, 0, 7.34, cz - 1.18, 6.32, 0.62, 0.22, M.trim);

  // --- 3. Central wind-catchment siphon tower & triple condenser halo tori (`y = 13.80 m`) ---
  addFrustum(acc, 0, 2.42, cz, 2.38, 2.08, 4.65, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 7.88, cz, 1.85, 1.56, 2.35, 12, M.glass, 0, true);
  addFrustum(acc, 0, 10.2, cz, 1.68, 1.12, 1.05, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 11.22, cz, 0.96, 0.52, 0.85, 8, M.metal, octPhase, true);
  addCone(acc, 0, 12.05, cz, 0.32, 1.75, 8, M.accent, octPhase);

  addHorizontalTorus(acc, 0, 5.65, cz, 2.55, 0.11, 36, 10, M.metal);
  addHorizontalTorus(acc, 0, 8.65, cz, 2.32, 0.11, 34, 10, M.metal);
  addHorizontalTorus(acc, 0, 10.35, cz, 1.92, 0.1, 30, 10, M.metal);
  addHorizontalTorus(acc, 0, 11.55, cz, 1.38, 0.09, 26, 8, M.metal);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: CANYON_CLIFFSIDE_WIND_AQUEDUCT_MATERIALS };
}
