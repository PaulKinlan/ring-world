// Procedural M3/M6 Arctic Ice Shelf Resonance Dome (`ModelKind = 'station'`).
//
// Faceted Crystalline Polar Acoustics & Aurora Observatory Dome (~14.4 m wide x 12.8 m tall x
// 14.8 m deep), designed for polar ice shelves, tundra-aurora horizons, and frozen basins:
//   - Grounded faceted permafrost-basalt plinth (`y = 0.000 m`) with 8 radial frost-anchor
//     buttress struts and a projecting `+z` snow-ramp airlock vestibule flanked by twin polar
//     wayfinder beacons (`maxZ > |minZ|`)
//   - Elevated circular heated observation veranda (`y = 2.90 m`) encircled by dual circular
//     alloy guardrail tori, faceted crystalline `glass` acoustic resonance dome, and triple
//     concentric aurora-sensor alloy halo tori (`metal`) crowned by an ionospheric spire at `y = 12.80 m`
//   - Twin bilaterally symmetric polar acoustic listening pods (`+/-x`) with grounded anchor
//     footings, crystalline mini-domes, halo rings, and glowing telemetry beacons
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   snow-ramp airlock vestibule facing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and the
//   province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ARCTIC_ICE_SHELF_RESONANCE_DOME_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ARCTIC_ICE_SHELF_RESONANCE_DOME_MATERIALS`. */
export const ARCTIC_ICE_SHELF_RESONANCE_DOME_MATERIAL = {
  /** Heated observation veranda, airlock vestibule shell, dome ribs, and listening pods. */
  primary: 0,
  /** Recessed under-deck thermal plenum, shadowed wind-baffle vents, and plinth risers. */
  secondary: 1,
  /** Polar wayfinder ramp beacons, listening pod telemetry lamps, and aurora spire apex. */
  accent: 2,
  /** Dual circular veranda guardrail tori, triple aurora-sensor halos, and anchor braces. */
  metal: 3,
  /** Faceted geodesic dome fascia rings, airlock curb rails, and veranda cornice moldings. */
  trim: 4,
  /** Grounded permafrost-basalt foundation plinths, pod footings, and `+z` snow ramp. */
  stone: 5,
  /** Faceted crystalline acoustic resonance dome, crown skylight, and side pod domes. */
  glass: 6,
} as const;

export type ArcticIceShelfResonanceDomeMaterialId =
  (typeof ARCTIC_ICE_SHELF_RESONANCE_DOME_MATERIAL)[keyof typeof ARCTIC_ICE_SHELF_RESONANCE_DOME_MATERIAL];

/** Nominal bounding dimensions of the Arctic Ice Shelf Resonance Dome (metres). */
export const ARCTIC_ICE_SHELF_RESONANCE_DOME_SIZE = {
  widthM: 14.4,
  heightM: 12.8,
  depthM: 14.8,
} as const;

export interface ArcticIceShelfResonanceDomeModel {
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
  readonly mat: ArcticIceShelfResonanceDomeMaterialId;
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
  mat: ArcticIceShelfResonanceDomeMaterialId,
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
  mat: ArcticIceShelfResonanceDomeMaterialId,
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
  mat: ArcticIceShelfResonanceDomeMaterialId,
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
  mat: ArcticIceShelfResonanceDomeMaterialId,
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
  mat: ArcticIceShelfResonanceDomeMaterialId,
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

/** Closed faceted/vaulted geodesic dome resting on flat base cap at `y0` with height `height`. */
function addDome(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  radius: number,
  height: number,
  lonSegs: number,
  latSegs: number,
  mat: ArcticIceShelfResonanceDomeMaterialId,
  smooth = false,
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
  emitClosedSolid(acc, verts, tris, smooth);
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
  mat: ArcticIceShelfResonanceDomeMaterialId,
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
  mat: ArcticIceShelfResonanceDomeMaterialId,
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
 * Build the procedural M3/M6 Arctic Ice Shelf Resonance Dome (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildArcticIceShelfResonanceDomeModel(): ArcticIceShelfResonanceDomeModel {
  const M = ARCTIC_ICE_SHELF_RESONANCE_DOME_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const cz = -0.85;
  const octPhase = Math.PI / 8;

  // --- 1. Grounded permafrost-basalt plinth & 8 frost-anchor buttresses (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, cz, 5.05, 4.45, 1.25, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.22, cz, 3.85, 3.55, 1.68, 8, M.secondary, octPhase, false);

  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    addStrut(
      acc,
      [Math.cos(a) * 4.95, 0.55, cz + Math.sin(a) * 4.95],
      [Math.cos(a) * 4.25, 3.05, cz + Math.sin(a) * 4.25],
      0.2,
      6,
      M.metal,
    );
  }

  // Projecting `+z` snow-ramp airlock vestibule & twin polar wayfinder beacons (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.75, 1.92, 1.55, 1.38, M.stone);
  addBox(acc, 0, 1.52, 4.75, 1.78, 1.38, 1.24, M.primary);
  addBox(acc, 0, 2.88, 4.75, 1.94, 0.22, 1.38, M.trim);
  addRampWedge(acc, 0, 1.66, 6.08, 8.85, 2.88, 0.16, M.stone);
  addRampWedge(acc, 0, 1.38, 6.08, 8.65, 3.0, 0.26, M.primary);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.96, 0.0, 8.32, 0.3, 1.15, 0.3, M.stone);
    addCone(acc, sign * 1.96, 1.12, 8.32, 0.22, 0.66, 6, M.accent, 0);
  }

  // --- 2. Circular heated veranda deck & dual alloy guardrail tori (`y = 2.90 m`) ---
  addFrustum(acc, 0, 2.68, cz, 4.82, 5.08, 0.24, 24, M.secondary, 0, false);
  addFrustum(acc, 0, 2.9, cz, 5.2, 5.2, 0.24, 24, M.primary, 0, true);
  addFrustum(acc, 0, 3.12, cz, 5.28, 5.28, 0.16, 24, M.trim, 0, false);
  addHorizontalTorus(acc, 0, 3.42, cz, 5.14, 0.09, 34, 8, M.metal);
  addHorizontalTorus(acc, 0, 4.04, cz, 5.14, 0.09, 34, 8, M.metal);

  // --- 3. Faceted crystalline acoustic resonance dome & aurora sensor halos (`y = 12.80 m`) ---
  addFrustum(acc, 0, 3.26, cz, 4.18, 4.05, 0.92, 16, M.primary, 0, false);
  addFrustum(acc, 0, 4.16, cz, 4.32, 4.32, 0.24, 16, M.trim, 0, false);

  // Main faceted crystalline resonance dome (flat-faceted for crisp ice-prism highlights!)
  addDome(acc, 0, 4.36, cz, 4.12, 4.65, 20, 8, M.glass, false);
  addHorizontalTorus(acc, 0, 4.52, cz, 4.35, 0.12, 34, 8, M.metal);
  addHorizontalTorus(acc, 0, 6.75, cz, 3.65, 0.11, 30, 8, M.metal);
  addHorizontalTorus(acc, 0, 8.45, cz, 2.15, 0.1, 26, 8, M.metal);

  // 8 exterior geodesic rib struts framing the faceted crystal dome
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    addStrut(
      acc,
      [Math.cos(a) * 4.18, 4.38, cz + Math.sin(a) * 4.18],
      [Math.cos(a) * 1.15, 8.85, cz + Math.sin(a) * 1.15],
      0.13,
      6,
      M.trim,
    );
  }

  // Upper ionospheric aurora spire reaching exact `y = 12.80 m`
  addFrustum(acc, 0, 8.88, cz, 1.08, 0.86, 1.12, 12, M.glass, 0, true);
  addFrustum(acc, 0, 9.98, cz, 0.92, 0.44, 0.88, 8, M.metal, octPhase, true);
  addCone(acc, 0, 10.84, cz, 0.28, 1.96, 8, M.accent, octPhase);

  // --- 4. Twin bilaterally symmetric polar acoustic listening pods (`+/-x = +/-6.05 m`) ---
  for (const sign of [-1, 1] as const) {
    const ox = sign * 6.05;
    addFrustum(acc, ox, 0.0, cz, 0.96, 0.72, 1.25, 8, M.stone, octPhase, false);
    addFrustum(acc, ox, 1.22, cz, 0.58, 0.48, 1.72, 8, M.primary, octPhase, true);
    addFrustum(acc, ox, 2.92, cz, 1.12, 1.12, 0.22, 12, M.trim, 0, false);
    addBox(acc, sign * 5.42, 2.9, cz, 0.62, 0.24, 0.72, M.primary);
    addDome(acc, ox, 3.12, cz, 0.88, 0.96, 14, 6, M.glass, false);
    addHorizontalTorus(acc, ox, 3.26, cz, 1.06, 0.08, 22, 8, M.metal);
    addCone(acc, ox, 4.06, cz, 0.22, 0.78, 8, M.accent, 0);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ARCTIC_ICE_SHELF_RESONANCE_DOME_MATERIALS };
}
