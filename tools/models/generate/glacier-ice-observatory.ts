// Procedural M3/M6 Polar Glacier Cryo-Observatory (`ModelKind = 'station'`).
//
// M3/M6 Polar Glacier Cryo-Observatory (~12.2 m wide x 13.4 m tall x 13.8 m deep), designed for
// `glacial-icecap-v1` polar research & atmospheric lidar stations:
//   - 4 heavy splayed hexagonal granite ice-piers and a stepped hexagonal cryo-foundation grounded
//     flush on `y = 0.000 m`, with a projecting `+z` heated sled-docking ramp, pressurized airlock
//     porch, and twin amber polar beacon bollards (`maxZ > |minZ|`)
//   - Insulated circular cryo-observatory drum wrapped by a panoramic `glass` instrument gallery
//     and 8 angled exterior alloy ice-shield buttress struts
//   - Faceted crystal skylight cupola encircled by quadruple alloy cryo-lidar collar tori and
//     crowned by a glazed zenith atmospheric-lidar beacon
//   - Twin bilaterally symmetric alloy meteorological masts (`+/-x`) with circular wind/ice sensor
//     halos, cross-booms, diagonal tension braces, and polar strobe finials reaching `y = 13.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   sled-docking ramp & airlock porch facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const GLACIER_ICE_OBSERVATORY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `GLACIER_ICE_OBSERVATORY_MATERIALS`. */
export const GLACIER_ICE_OBSERVATORY_MATERIAL = {
  /** Insulated cryo-observatory drum cladding, pressurized airlock housing, and pier caps. */
  primary: 0,
  /** Recessed thermal-baffle vents, airlock doorway recess, and dark soffit undersides. */
  secondary: 1,
  /** Polar beacon bollards, airlock status strips, zenith lidar core, and mast strobe tips. */
  accent: 2,
  /** Twin alloy meteorological masts, sensor halo tori, lidar rings, and ice-shield struts. */
  metal: 3,
  /** Structural collar moldings, anemometer cross-booms, airlock fascia, and ramp kerbs. */
  trim: 4,
  /** Grounded splayed granite ice-piers, stepped hexagonal cryo-plinth, and `+z` ramp (`y = 0`). */
  stone: 5,
  /** Faceted crystal skylight cupola, panoramic instrument gallery, and airlock viewports. */
  glass: 6,
} as const;

export type GlacierIceObservatoryMaterialId =
  (typeof GLACIER_ICE_OBSERVATORY_MATERIAL)[keyof typeof GLACIER_ICE_OBSERVATORY_MATERIAL];

/** Nominal bounding dimensions of the Glacier Ice Observatory (metres). */
export const GLACIER_ICE_OBSERVATORY_SIZE = {
  widthM: 12.2,
  heightM: 13.4,
  depthM: 13.8,
} as const;

export interface GlacierIceObservatoryModel {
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
  readonly mat: GlacierIceObservatoryMaterialId;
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
  mat: GlacierIceObservatoryMaterialId,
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
  mat: GlacierIceObservatoryMaterialId,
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
  mat: GlacierIceObservatoryMaterialId,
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
  mat: GlacierIceObservatoryMaterialId,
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
  mat: GlacierIceObservatoryMaterialId,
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

/** Closed faceted crystal skylight dome resting on flat base cap at `y0` with height `height`. */
function addFacetedDome(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  radius: number,
  height: number,
  lonSegs: number,
  latSegs: number,
  mat: GlacierIceObservatoryMaterialId,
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
  // Faceted flat shading highlights the crystalline skylight facets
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
  mat: GlacierIceObservatoryMaterialId,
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
  mat: GlacierIceObservatoryMaterialId,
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
 * Build the procedural M3/M6 Polar Glacier Cryo-Observatory (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildGlacierIceObservatoryModel(): GlacierIceObservatoryModel {
  const M = GLACIER_ICE_OBSERVATORY_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded buttressed granite ice-piers & stepped hexagonal cryo-plinth (`y = 0.000 m`) ---
  const hexPhase = Math.PI / 6;
  addFrustum(acc, 0, 0.0, -0.35, 5.15, 4.88, 0.62, 6, M.stone, hexPhase, false);
  addFrustum(acc, 0, 0.6, -0.35, 4.52, 4.32, 0.54, 6, M.stone, hexPhase, false);
  addFrustum(acc, 0, 1.12, -0.35, 4.02, 3.88, 0.42, 6, M.primary, hexPhase, false);
  addFrustum(acc, 0, 1.52, -0.35, 4.08, 4.08, 0.18, 6, M.trim, hexPhase, false);

  // 4 heavy splayed granite corner ice-piers anchoring the observatory into glacial ice
  for (const [sx, sz] of [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ] as const) {
    const px = sx * 4.25;
    const pz = -0.35 + sz * 3.45;
    addFrustum(acc, px, 0.0, pz, 1.18, 0.86, 1.95, 6, M.stone, hexPhase, false);
    addFrustum(acc, px, 1.92, pz, 0.94, 0.94, 0.2, 6, M.trim, hexPhase, false);
    // Angled exterior alloy ice-shield buttress strut from pier cap up to gallery shoulder
    addStrut(acc, [px, 2.08, pz], [sx * 2.95, 5.25, -0.35 + sz * 2.15], 0.16, 8, M.metal);
  }

  // Projecting `+z` heated sled-docking ramp, pressurized airlock porch & beacon bollards (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.55, 1.95, 1.54, 1.25, M.stone);
  addRampWedge(acc, 0, 1.62, 5.74, 7.65, 1.48, 0.12, M.stone);
  // Pressurized airlock porch cabin & viewport facing `+z`
  addBox(acc, 0, 1.52, 4.45, 1.72, 2.48, 1.08, M.primary);
  addBox(acc, 0, 1.68, 5.5, 0.96, 1.96, 0.16, M.secondary);
  addBox(acc, 0, 2.75, 5.58, 0.72, 0.56, 0.12, M.glass);
  addBox(acc, 0, 3.96, 4.45, 1.84, 0.24, 1.18, M.trim);
  addBox(acc, 0, 3.68, 5.54, 1.18, 0.18, 0.12, M.accent);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.98, 0.0, 6.85, 0.24, 1.05, 0.24, M.trim);
    addBox(acc, sign * 1.98, 1.03, 6.85, 0.16, 0.44, 0.16, M.accent);
  }

  // --- 2. Insulated cryo-observatory drum & panoramic glazed instrument deck ---
  addFrustum(acc, 0, 1.68, -0.35, 3.55, 3.42, 2.62, 24, M.primary, 0, true);
  // Recessed dark thermal-baffle bands on `+/-x` & `-z`
  addBox(acc, 0, 2.25, -3.88, 1.28, 1.42, 0.18, M.secondary);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 3.52, 2.25, -0.35, 0.18, 1.42, 1.25, M.secondary);
  }
  addFrustum(acc, 0, 4.28, -0.35, 3.62, 3.62, 0.24, 24, M.trim, 0, false);
  // Panoramic `glass` instrument observation deck
  addFrustum(acc, 0, 4.5, -0.35, 3.25, 3.25, 1.32, 24, M.glass, 0, true);
  addFrustum(acc, 0, 5.8, -0.35, 3.55, 3.48, 0.26, 24, M.trim, 0, false);

  // --- 3. Faceted crystal skylight cupola & quadruple alloy cryo-lidar collar tori ---
  addFacetedDome(acc, 0, 6.02, -0.35, 3.18, 3.28, 16, 6, M.glass);
  // Quadruple gleaming alloy cryo-lidar collar tori framing the crystal cupola
  addHorizontalTorus(acc, 0, 6.12, -0.35, 3.42, 0.14, 36, 10, M.metal);
  addHorizontalTorus(acc, 0, 7.38, -0.35, 2.86, 0.12, 34, 10, M.metal);
  addHorizontalTorus(acc, 0, 8.58, -0.35, 1.88, 0.11, 32, 10, M.metal);
  addHorizontalTorus(acc, 0, 9.65, -0.35, 1.08, 0.09, 28, 10, M.trim);
  // Zenith atmospheric-lidar turret & glowing beacon core
  addFrustum(acc, 0, 9.18, -0.35, 0.96, 0.78, 0.72, 12, M.metal, 0, true);
  addFrustum(acc, 0, 9.88, -0.35, 0.68, 0.52, 0.56, 12, M.glass, 0, false);
  addCone(acc, 0, 10.42, -0.35, 0.22, 0.96, 8, M.accent, 0);

  // --- 4. Twin bilaterally symmetric alloy meteorological masts (`+/-x`, `y = 13.40 m`) ---
  for (const sign of [-1, 1] as const) {
    const mx = sign * 5.05;
    const mz = -1.65;
    // Grounded granite mast footing & alloy base flange
    addFrustum(acc, mx, 0.0, mz, 0.96, 0.72, 1.55, 6, M.stone, hexPhase, false);
    addFrustum(acc, mx, 1.52, mz, 0.78, 0.56, 0.34, 8, M.metal, 0, false);
    // Tapered 2-stage tubular alloy meteorological mast rising to `y = 12.45 m`
    addFrustum(acc, mx, 1.84, mz, 0.36, 0.24, 5.45, 10, M.metal, 0, true);
    addFrustum(acc, mx, 7.26, mz, 0.24, 0.14, 5.2, 10, M.metal, 0, true);
    // Twin horizontal wind/ice sensor halo tori & anemometer cross-booms
    addHorizontalTorus(acc, mx, 7.35, mz, 0.96, 0.09, 20, 8, M.trim);
    addHorizontalTorus(acc, mx, 10.65, mz, 0.88, 0.08, 24, 8, M.metal);
    addBox(acc, mx, 10.6, mz, 1.05, 0.1, 0.1, M.trim);
    addBox(acc, mx, 10.6, mz, 0.1, 0.1, 1.05, M.trim);
    // Diagonal alloy tension braces tying each mast back into the main cryo-observatory drum
    addStrut(acc, [sign * 4.82, 4.35, mz], [sign * 3.38, 4.35, -0.85], 0.11, 6, M.metal);
    addStrut(acc, [sign * 4.86, 7.25, mz], [sign * 3.18, 5.92, -0.85], 0.1, 6, M.metal);
    // Polar strobe finial apex reaching exact `y = 13.40 m`
    addCone(acc, mx, 12.44, mz, 0.15, 0.96, 8, M.accent, 0);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: GLACIER_ICE_OBSERVATORY_MATERIALS };
}
