// Procedural M3/M5 Desert Oasis Courtyard Caravanserai (`ModelKind = 'station'`).
//
// M3/M5 Desert Oasis Courtyard Caravanserai (~13.8 m wide x 11.2 m tall x 14.6 m deep), designed
// for `desert-dunes-v1` oasis trading posts & wayfarer courtyards:
//   - 3-tier stepped sandstone courtyard plinth grounded flush on `y = 0.000 m`, with a projecting
//     `+z` caravan entry gatehouse apron, sweeping sandstone steps, and twin warm lantern bollards
//     (`maxZ > |minZ|`)
//   - Central raised octagonal oasis water-basin plinth with recessed pool liner, translucent
//     `glass` mirror water sheet, tiered bronze fountain spout, and dual evaporative-cooling tori
//   - Flanking `+/-x` shaded timber-lattice colonnades with skylight bays and a rear `-z` vaulted
//     alloy shade-canopy dome with bronze dew-collector collar torus rising to exact `y = 11.20 m`
//   - Four bilaterally symmetric corner wind-arch pavilions crowned by circular bronze wind-scoop
//     halo tori and corner wayfarer lanterns
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   caravan entry gatehouse & steps facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const OASIS_PALM_CARAVANSERAI_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `OASIS_PALM_CARAVANSERAI_MATERIALS`. */
export const OASIS_PALM_CARAVANSERAI_MATERIAL = {
  /** Sun-baked sandstone colonnade masonry, corner wind-arch piers, and rear gallery walls. */
  primary: 0,
  /** Recessed oasis fountain liner bed, shaded colonnade soffits, and cool gallery recesses. */
  secondary: 1,
  /** Caravan gatehouse bollards, central fountain lantern, corner beacons, and dome finial. */
  accent: 2,
  /** Bronze fountain spout, evaporative-cooling tori, corner wind-scoop halos, and vaulted dome. */
  metal: 3,
  /** Shaded timber-lattice pergola beams, carved sandstone cornices, and basin coping kerbs. */
  trim: 4,
  /** Grounded 3-tier stepped sandstone courtyard plinth and `+z` caravan entry steps (`y = 0`). */
  stone: 5,
  /** Central oasis water mirror sheet, colonnade skylight bays, and rear gallery clerestory. */
  glass: 6,
} as const;

export type OasisPalmCaravanseraiMaterialId =
  (typeof OASIS_PALM_CARAVANSERAI_MATERIAL)[keyof typeof OASIS_PALM_CARAVANSERAI_MATERIAL];

/** Nominal bounding dimensions of the Oasis Palm Caravanserai (metres). */
export const OASIS_PALM_CARAVANSERAI_SIZE = {
  widthM: 13.8,
  heightM: 11.2,
  depthM: 14.6,
} as const;

export interface OasisPalmCaravanseraiModel {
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
  readonly mat: OasisPalmCaravanseraiMaterialId;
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
  mat: OasisPalmCaravanseraiMaterialId,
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
  mat: OasisPalmCaravanseraiMaterialId,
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
  mat: OasisPalmCaravanseraiMaterialId,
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
  mat: OasisPalmCaravanseraiMaterialId,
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
  mat: OasisPalmCaravanseraiMaterialId,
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
  mat: OasisPalmCaravanseraiMaterialId,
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

/** Closed 3D structural arch segment/strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: OasisPalmCaravanseraiMaterialId,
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
 * Build the procedural M3/M5 Desert Oasis Courtyard Caravanserai (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildOasisPalmCaravanseraiModel(): OasisPalmCaravanseraiModel {
  const M = OASIS_PALM_CARAVANSERAI_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier stepped sandstone courtyard plinth (`y = 0.000 m`) ---
  addBox(acc, 0, 0.0, -0.35, 6.9, 0.44, 6.05, M.stone);
  addBox(acc, 0, 0.42, -0.35, 6.45, 0.4, 5.65, M.stone);
  addBox(acc, 0, 0.8, -0.35, 6.0, 0.36, 5.25, M.primary);

  // Projecting `+z` caravan entry gatehouse apron, broad steps & twin lantern bollards (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 6.15, 2.85, 1.12, 1.15, M.stone);
  for (let s = 0; s < 4; s++) {
    const sh = 0.26 * (4 - s);
    const sz = 7.22 + s * 0.34;
    addBox(acc, 0, 0.0, sz, 2.25, sh, 0.22, M.stone);
  }
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 2.55, 0.0, 7.85, 0.28, 1.05, 0.28, M.stone);
    addBox(acc, sign * 2.55, 1.03, 7.85, 0.18, 0.46, 0.18, M.accent);
    // Entry gatehouse piers framing the `+z` caravan portal
    addBox(acc, sign * 2.15, 1.12, 5.15, 0.56, 3.65, 0.56, M.primary);
    addBox(acc, sign * 2.15, 4.74, 5.15, 0.64, 0.22, 0.64, M.trim);
  }
  addBox(acc, 0, 4.72, 5.15, 2.78, 0.36, 0.68, M.primary);
  addBox(acc, 0, 5.06, 5.15, 2.92, 0.2, 0.78, M.trim);
  addBox(acc, 0, 4.52, 5.56, 0.86, 0.2, 0.12, M.accent);

  // --- 2. Central oasis water-basin plinth, bronze fountain & dual cooling tori ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 1.14, 0.45, 2.58, 2.46, 0.46, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.56, 0.45, 2.52, 2.52, 0.16, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 1.56, 0.45, 2.18, 2.18, 0.12, 16, M.secondary, 0, false);
  addFrustum(acc, 0, 1.66, 0.45, 2.08, 2.08, 0.06, 16, M.glass, 0, true);
  // Tiered central bronze oasis fountain column, translucent water-bell & glowing lantern
  addFrustum(acc, 0, 1.7, 0.45, 0.62, 0.42, 1.12, 10, M.metal, 0, true);
  addFrustum(acc, 0, 2.78, 0.45, 0.92, 1.08, 0.34, 12, M.metal, 0, true);
  addFrustum(acc, 0, 3.1, 0.45, 0.54, 0.48, 0.62, 10, M.glass, 0, true);
  addCone(acc, 0, 3.7, 0.45, 0.22, 0.62, 8, M.accent, 0);
  // Dual concentric bronze evaporative-cooling halo tori suspended above the oasis fountain
  addHorizontalTorus(acc, 0, 3.32, 0.45, 1.62, 0.1, 34, 10, M.metal);
  addHorizontalTorus(acc, 0, 4.18, 0.45, 1.18, 0.09, 30, 10, M.metal);

  // --- 3. Flanking `+/-x` shaded timber-lattice colonnades & rear `-z` vaulted canopy dome ---
  for (const sign of [-1, 1] as const) {
    const cx = sign * 5.05;
    // 4 colonnade sandstone columns per flank (`z = -3.45, -1.25, +0.95, +3.15 m`)
    for (const pz of [-3.45, -1.25, 0.95, 3.15] as const) {
      addFrustum(acc, sign * 4.35, 1.14, pz, 0.26, 0.22, 3.15, 8, M.primary, 0, true);
      addBox(acc, sign * 4.35, 4.26, pz, 0.34, 0.18, 0.34, M.trim);
    }
    // Outer colonnade parapet wall, dark soffit, skylight & 7 timber-lattice shade pergola beams
    addBox(acc, sign * 5.75, 1.14, -0.15, 0.24, 3.28, 3.85, M.primary);
    addBox(acc, cx, 4.42, -0.15, 0.96, 0.22, 3.95, M.primary);
    addBox(acc, cx, 4.3, -0.15, 0.82, 0.14, 3.75, M.secondary);
    addBox(acc, cx, 4.62, -0.15, 0.58, 0.12, 3.35, M.glass);
    for (let b = -3; b <= 3; b++) {
      addBox(acc, sign * 3.72, 4.46, -0.15 + b * 1.05, 0.56, 0.1, 0.1, M.trim);
    }
  }

  // Rear `-z` arched caravanserai lodge & vaulted alloy shade-canopy dome (`y = 11.20 m`)
  addBox(acc, 0, 1.14, -4.35, 3.85, 3.85, 1.25, M.primary);
  addBox(acc, 0, 3.65, -3.08, 2.95, 0.85, 0.12, M.glass);
  addBox(acc, 0, 4.96, -4.35, 4.02, 0.24, 1.38, M.trim);
  addFrustum(acc, 0, 5.18, -4.35, 2.65, 2.55, 0.72, 16, M.primary, 0, true);
  addDome(acc, 0, 5.88, -4.35, 2.48, 2.65, 24, 8, M.metal);
  addHorizontalTorus(acc, 0, 6.02, -4.35, 2.68, 0.12, 34, 10, M.metal);
  addHorizontalTorus(acc, 0, 7.62, -4.35, 1.86, 0.1, 30, 10, M.trim);
  addFrustum(acc, 0, 8.46, -4.35, 0.84, 0.66, 0.92, 10, M.glass, 0, true);
  addFrustum(acc, 0, 9.36, -4.35, 0.72, 0.32, 0.76, 10, M.metal, 0, true);
  addCone(acc, 0, 10.1, -4.35, 0.22, 1.1, 8, M.accent, 0);

  // --- 4. Four bilaterally symmetric corner wind-arch pavilions (`x = +/-5.25, z = -4.65/+4.15`) ---
  const cornerSpecs: readonly [number, number][] = [
    [5.25, 4.15],
    [-5.25, 4.15],
    [5.25, -4.65],
    [-5.25, -4.65],
  ];
  for (const [cx, cz] of cornerSpecs) {
    addBox(acc, cx, 1.14, cz, 0.92, 3.65, 0.92, M.primary);
    addBox(acc, cx, 4.76, cz, 1.02, 0.22, 1.02, M.trim);
    // 4 corner arch stanchions + sweeping parabolic corner wind-arch chords (staggered endpoints)
    for (const [dx, dz] of [
      [0.64, 0.64],
      [-0.64, 0.64],
      [0.64, -0.64],
      [-0.64, -0.64],
    ] as const) {
      addStrut(
        acc,
        [cx + dx, 4.96, cz + dz],
        [cx + dx * 0.75, 6.85, cz + dz * 0.75],
        0.1,
        6,
        M.primary,
      );
    }
    // Crown bronze wind-scoop halo torus & glowing corner wayfarer lantern
    addHorizontalTorus(acc, cx, 6.95, cz, 0.92, 0.1, 22, 8, M.metal);
    addCone(acc, cx, 7.02, cz, 0.2, 0.85, 8, M.accent, 0);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: OASIS_PALM_CARAVANSERAI_MATERIALS };
}
