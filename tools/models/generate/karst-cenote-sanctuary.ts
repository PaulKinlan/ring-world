// Procedural M3/M4 Limestone Cenote Water-Shrine (`ModelKind = 'ruin'`).
//
// M3/M4 Limestone Cenote Water-Shrine (~10.2 m wide x 13.8 m tall x 11.4 m deep), designed for
// `limestone-cenotes-v1` sacred karst spring sanctuaries:
//   - 4 concentric stepped travertine terraces grounded flush on `y = 0.000 m`, enclosing a
//     recessed central cenote spring basin with a translucent `glass` water mirror disc and a
//     projecting `+z` ceremonial causeway pier, descending steps, and twin lantern shrines
//     (`maxZ > |minZ|`)
//   - 4 bilaterally symmetric carved karst limestone corner piers linked by 4 sweeping parabolic
//     sanctuary arches framing the central courtyard
//   - Central bronze water-clock (`clepsydra`) spire alternating stepped bronze reservoir bowls
//     with translucent `glass` water-column chambers
//   - Triple concentric bronze tidal-hour calibration tori plus an X-axis-tilted lunar-tide gimbal
//     ring and a luminous crystal siphon finial reaching exact `y = 13.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   ceremonial causeway pier & steps facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const KARST_CENOTE_SANCTUARY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `KARST_CENOTE_SANCTUARY_MATERIALS`. */
export const KARST_CENOTE_SANCTUARY_MATERIAL = {
  /** Carved pale karst limestone sanctuary piers, parabolic arches, and central pedestal. */
  primary: 0,
  /** Recessed dark limestone cenote pool bed and shaded arch soffit backing blocks. */
  secondary: 1,
  /** Cenote causeway lantern beacons, inner tidal-hour glow ring, and crystal siphon core. */
  accent: 2,
  /** Bronze water-clock bowls, tidal calibration tori, lunar gimbal ring, and tide needles. */
  metal: 3,
  /** Carved limestone pier capitals, terrace rim kerbs, arch keystones, and basin moldings. */
  trim: 4,
  /** Grounded 4-tier concentric travertine steps and `+z` ceremonial causeway (`y = 0`). */
  stone: 5,
  /** Cenote spring mirror disc, clepsydra water-column chambers, and siphon crystal shell. */
  glass: 6,
} as const;

export type KarstCenoteSanctuaryMaterialId =
  (typeof KARST_CENOTE_SANCTUARY_MATERIAL)[keyof typeof KARST_CENOTE_SANCTUARY_MATERIAL];

/** Nominal bounding dimensions of the Karst Cenote Sanctuary (metres). */
export const KARST_CENOTE_SANCTUARY_SIZE = {
  widthM: 10.2,
  heightM: 13.8,
  depthM: 11.4,
} as const;

export interface KarstCenoteSanctuaryModel {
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
  readonly mat: KarstCenoteSanctuaryMaterialId;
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
  mat: KarstCenoteSanctuaryMaterialId,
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
  mat: KarstCenoteSanctuaryMaterialId,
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
  mat: KarstCenoteSanctuaryMaterialId,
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
  mat: KarstCenoteSanctuaryMaterialId,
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
  mat: KarstCenoteSanctuaryMaterialId,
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

/** Closed 3D structural arch segment/strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: KarstCenoteSanctuaryMaterialId,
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
 * Build the procedural M3/M4 Limestone Cenote Water-Shrine (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildKarstCenoteSanctuaryModel(): KarstCenoteSanctuaryModel {
  const M = KARST_CENOTE_SANCTUARY_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. 4 concentric stepped travertine terraces grounded flush on `y = 0.000 m` ---
  const phase16 = Math.PI / 16;
  addFrustum(acc, 0, 0.0, 0.0, 5.1, 4.92, 0.36, 16, M.stone, phase16, false);
  addFrustum(acc, 0, 0.34, 0.0, 4.5, 4.34, 0.34, 16, M.stone, phase16, false);
  addFrustum(acc, 0, 0.66, 0.0, 3.88, 3.74, 0.32, 16, M.stone, phase16, false);
  addFrustum(acc, 0, 0.96, 0.0, 3.28, 3.18, 0.3, 16, M.primary, phase16, false);

  // Central cenote spring basin liner (`secondary`) & translucent `glass` water mirror disc
  addFrustum(acc, 0, 1.24, 0.0, 2.74, 2.74, 0.14, 16, M.secondary, phase16, false);
  addFrustum(acc, 0, 1.36, 0.0, 2.62, 2.62, 0.08, 16, M.glass, phase16, true);
  addFrustum(acc, 0, 1.24, 0.0, 3.22, 3.22, 0.14, 16, M.trim, phase16, false);

  // Projecting `+z` ceremonial travertine causeway pier, steps & twin lantern shrines (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.75, 1.56, 0.98, 1.05, M.stone);
  addBox(acc, 0, 0.96, 4.75, 1.44, 0.14, 0.94, M.trim);
  for (let s = 0; s < 3; s++) {
    const sh = 0.3 * (3 - s);
    const sz = 5.75 + s * 0.36;
    addBox(acc, 0, 0.0, sz, 1.32, sh, 0.22, M.stone);
  }
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.48, 0.0, 6.08, 0.24, 1.02, 0.24, M.stone);
    addBox(acc, sign * 1.48, 1.0, 6.08, 0.16, 0.42, 0.16, M.accent);
  }

  // --- 2. Four arched karst limestone sanctuary piers framing the cenote courtyard ---
  const pierR = 3.18;
  const piers: readonly [number, number][] = [
    [pierR * Math.SQRT1_2, pierR * Math.SQRT1_2],
    [-pierR * Math.SQRT1_2, pierR * Math.SQRT1_2],
    [-pierR * Math.SQRT1_2, -pierR * Math.SQRT1_2],
    [pierR * Math.SQRT1_2, -pierR * Math.SQRT1_2],
  ];
  for (const [px, pz] of piers) {
    addFrustum(acc, px, 1.24, pz, 0.62, 0.48, 4.55, 8, M.primary, Math.PI / 8, false);
    addFrustum(acc, px, 1.24, pz, 0.72, 0.66, 0.26, 8, M.trim, Math.PI / 8, false);
    addFrustum(acc, px, 5.76, pz, 0.64, 0.56, 0.26, 8, M.trim, Math.PI / 8, false);
    addBox(acc, px, 6.0, pz, 0.44, 0.24, 0.44, M.secondary);
  }

  // 4 sweeping parabolic limestone sanctuary arches bridging consecutive piers (`0-1, 1-2, 2-3, 3-0`)
  const archSegs = 6;
  for (let e = 0; e < 4; e++) {
    const pA = at(piers, e);
    const pB = at(piers, (e + 1) % 4);
    for (let i = 0; i < archSegs; i++) {
      const t0 = i / archSegs;
      const t1 = (i + 1) / archSegs;
      // Subtle vertical stagger (`+/-0.02 m`) so adjacent arch chord struts never share vertices
      const yStag = i % 2 === 0 ? -0.02 : 0.02;
      const h0 = 5.95 + 1.85 * (1 - (2 * t0 - 1) ** 2) + yStag;
      const h1 = 5.95 + 1.85 * (1 - (2 * t1 - 1) ** 2) + yStag;
      const q0: Vec3 = [pA[0] + (pB[0] - pA[0]) * t0, h0, pA[1] + (pB[1] - pA[1]) * t0];
      const q1: Vec3 = [pA[0] + (pB[0] - pA[0]) * t1, h1, pA[1] + (pB[1] - pA[1]) * t1];
      addStrut(acc, q0, q1, 0.26, 8, M.primary);
    }
    // Carved arch keystone & diagonal inward alloy flying buttress supporting the water-clock spire
    const mx = (pA[0] + pB[0]) * 0.5;
    const mz = (pA[1] + pB[1]) * 0.5;
    addBox(acc, mx, 7.62, mz, 0.32, 0.42, 0.32, M.trim);
    addStrut(acc, [mx * 0.94, 7.82, mz * 0.94], [mx * 0.34, 9.15, mz * 0.34], 0.1, 6, M.metal);
  }

  // --- 3. Central bronze water-clock (`clepsydra`) spire & translucent water columns ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 1.38, 0.0, 1.48, 1.24, 1.25, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 2.6, 0.0, 1.32, 1.32, 0.2, 8, M.trim, octPhase, false);
  // Lower bronze reservoir bowl + lower `glass` water column
  addFrustum(acc, 0, 2.78, 0.0, 1.08, 1.28, 0.92, 12, M.metal, 0, true);
  addFrustum(acc, 0, 3.68, 0.0, 0.82, 0.82, 1.78, 12, M.glass, 0, true);
  // Mid bronze reservoir bowl + upper `glass` water column
  addFrustum(acc, 0, 5.44, 0.0, 0.92, 1.12, 0.86, 12, M.metal, 0, true);
  addFrustum(acc, 0, 6.28, 0.0, 0.66, 0.66, 2.25, 12, M.glass, 0, true);
  // Upper bronze siphon collar & tapered spire housing
  addFrustum(acc, 0, 8.5, 0.0, 0.96, 0.72, 0.62, 12, M.metal, 0, true);
  addFrustum(acc, 0, 9.1, 0.0, 0.68, 0.48, 2.15, 10, M.metal, 0, true);

  // --- 4. Triple bronze tidal-hour calibration tori & X-tilted lunar-tide gimbal ---
  addTiltedTorusX(acc, 5.88, 1.88, 0.11, 32, 10, 0.0, M.metal);
  addTiltedTorusX(acc, 8.82, 1.62, 0.11, 30, 10, 0.0, M.metal);
  addTiltedTorusX(acc, 10.45, 1.24, 0.09, 26, 10, 0.0, M.accent);
  // Oblique X-axis-tilted lunar-tide gimbal ring (`x = 0` symmetric)
  addTiltedTorusX(acc, 8.82, 2.12, 0.09, 28, 10, 0.46, M.metal);

  // --- 5. Luminous crystal siphon finial & 4 bronze tide-gauge needles (`y = 13.80 m`) ---
  addBiPyramid(acc, 0, 11.22, 12.22, 13.22, 0.0, 0.56, 8, M.glass, octPhase);
  addBiPyramid(acc, 0, 11.55, 12.65, 13.8, 0.0, 0.28, 6, M.accent, Math.PI / 6);
  for (const [sx, sz] of [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ] as const) {
    addStrut(
      acc,
      [sx * 0.62 * Math.SQRT1_2, 11.15, sz * 0.62 * Math.SQRT1_2],
      [sx * 0.42 * Math.SQRT1_2, 13.38, sz * 0.42 * Math.SQRT1_2],
      0.05,
      6,
      M.metal,
    );
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: KARST_CENOTE_SANCTUARY_MATERIALS };
}
