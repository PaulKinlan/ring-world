// Procedural M3/M6 Builders' Astrolabe Shrine generator (`ModelKind = 'ruin'`).
//
// M3/M6 Builders' Ringworld Astrolabe Shrine (~10.4 m wide x 13.6 m tall x 11.2 m deep):
//   - 4-tier concentric 16-sided stepped stone meridian amphitheater plinth grounded flush on
//     `y = 0.000 m` with inlaid dark meridian azimuth rings and a projecting `+z` cardinal
//     meridian causeway stair flanked by twin sightline obelisks (`maxZ > |minZ|`)
//   - 4 Monumental tapered stone-and-alloy meridian cradle pylons (`+/-x, +/-z` diagonals) rising
//     from the amphitheater plinth to hold the horizontal bronze astrolabe trunnion axles
//   - Three nested tilted bronze orbital astrolabe rings centred on `(0, 7.20, 0)`:
//     outer Ringworld ecliptic ring (`majorR = 3.55 m`, `+24 deg`), middle shadow-square ring
//     (`majorR = 2.75 m`, `-36 deg`), and inner vertical polar meridian ring (`majorR = 1.98 m`),
//     studded with 8 translucent `glass` star-calibration crystal prisms
//   - Central faceted glowing star-core heart suspended inside a translucent crystal sheath at
//     `(0, 7.20, 0)` and crowned by a zenith polar-axis spire finial reaching exact `y = 13.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   cardinal meridian causeway & equatorial sightline obelisks facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const BUILDERS_ASTROLABE_SHRINE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `BUILDERS_ASTROLABE_SHRINE_MATERIALS`. */
export const BUILDERS_ASTROLABE_SHRINE_MATERIAL = {
  /** 4 Tapered meridian cradle pylons and central astrolabe pedestal core. */
  primary: 0,
  /** Concentric dark meridian azimuth inlay rings and central astrolabe gear-pit base. */
  secondary: 1,
  /** Central faceted star-core heart, `+z` sightline obelisk tips, and polar spire finial. */
  accent: 2,
  /** Three nested tilted bronze orbital astrolabe rings, trunnion axles, and polar axis shaft. */
  metal: 3,
  /** Carved meridian degree-tick pilasters, pylon cap cornices, and `+z` causeway kerbs. */
  trim: 4,
  /** Grounded 4-tier concentric stone meridian steps and `+z` causeway (`y = 0`). */
  stone: 5,
  /** 8 Star-calibration crystal prisms on the orbital rings and faceted star-core sheath. */
  glass: 6,
} as const;

export type BuildersAstrolabeShrineMaterialId =
  (typeof BUILDERS_ASTROLABE_SHRINE_MATERIAL)[keyof typeof BUILDERS_ASTROLABE_SHRINE_MATERIAL];

/** Nominal bounding dimensions of the Builders' Astrolabe Shrine (metres). */
export const BUILDERS_ASTROLABE_SHRINE_SIZE = {
  widthM: 10.4,
  heightM: 13.6,
  depthM: 11.2,
} as const;

export interface BuildersAstrolabeShrineModel {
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
  readonly mat: BuildersAstrolabeShrineMaterialId;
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
  mat: BuildersAstrolabeShrineMaterialId,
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
  mat: BuildersAstrolabeShrineMaterialId,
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
  mat: BuildersAstrolabeShrineMaterialId,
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
  mat: BuildersAstrolabeShrineMaterialId,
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

/** Closed bipyramidal faceted star crystal centred at `(cx, cy, cz)`. */
function addCrystal(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
  sides: number,
  mat: BuildersAstrolabeShrineMaterialId,
): void {
  const verts: Vec3[] = [pt(cx, cy - ry, cz), pt(cx, cy + ry, cz)];
  const ringStart = 2;
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    verts.push(pt(cx + Math.cos(a) * rx, cy, cz + Math.sin(a) * rz));
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const r0 = ringStart + i;
    const r1 = ringStart + next;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push({ a: r0, b: 1, c: r1, uvA: [u0, 0.5], uvB: [0.5, 1], uvC: [u1, 0.5], mat });
    tris.push({ a: r1, b: 0, c: r0, uvA: [u1, 0.5], uvB: [0.5, 0], uvC: [u0, 0.5], mat });
  }
  emitClosedSolid(acc, verts, tris, false);
}

/** Closed 3D structural bronze axle / strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: BuildersAstrolabeShrineMaterialId,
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
 * Closed bronze astrolabe orbital ring torus tilted around the X axis by `pitchRad`,
 * preserving exact `x = 0` symmetry and outward CCW winding.
 */
function addTiltedOrbitalTorus(
  acc: MeshAcc,
  cy: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  pitchRad: number,
  mat: BuildersAstrolabeShrineMaterialId,
): void {
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  const verts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const theta = (i / majorSegs) * TAU;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    for (let j = 0; j < minorSegs; j++) {
      const phi = (j / minorSegs) * TAU;
      const cphi = Math.cos(phi);
      const sphi = Math.sin(phi);
      const r = majorR + minorR * cphi;
      const lx = r * ct;
      const ly = minorR * sphi;
      const lz = r * st;
      verts.push(pt(lx, cy + ly * cp - lz * sp, ly * sp + lz * cp));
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

/**
 * Build the procedural M3/M6 Builders' Ringworld Astrolabe Shrine (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildBuildersAstrolabeShrineModel(): BuildersAstrolabeShrineModel {
  const M = BUILDERS_ASTROLABE_SHRINE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 4-tier concentric stone meridian amphitheater plinth (`y = 0`) ---
  addFrustum(acc, 0, 0.0, 0, 5.18, 4.95, 0.46, 16, M.stone, 0, false);
  addFrustum(acc, 0, 0.44, 0, 4.55, 4.35, 0.46, 16, M.stone, 0, false);
  addFrustum(acc, 0, 0.88, 0, 3.95, 3.76, 0.46, 16, M.stone, 0, false);
  addFrustum(acc, 0, 1.32, 0, 3.35, 3.2, 0.46, 16, M.stone, 0, false);

  // Dark concentric meridian azimuth inlay collars & central gear-pit base
  addFrustum(acc, 0, 1.74, 0, 2.95, 2.82, 0.24, 16, M.secondary, 0, false);
  addFrustum(acc, 0, 1.94, 0, 1.75, 1.52, 0.46, 12, M.primary, 0, false);
  addFrustum(acc, 0, 2.36, 0, 1.48, 1.28, 0.22, 12, M.trim, 0, false);

  // 12 Carved stone meridian degree-tick pilasters around the amphitheater rim (`widthM = 10.4 m`)
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    if (Math.sin(a) > 0.85) continue; // Leave +z meridian causeway entry clear
    addFrustum(acc, Math.cos(a) * 4.88, 0.42, Math.sin(a) * 4.88, 0.2, 0.16, 0.92, 6, M.trim, a);
  }

  // --- 2. +z Cardinal meridian causeway stairs & twin equatorial sightline obelisks (`maxZ > |minZ|`) ---
  for (let s = 0; s < 5; s++) {
    const sh = 0.34 * (5 - s);
    const sz = 3.98 + s * 0.46;
    addBox(acc, 0, 0.0, sz, 1.52 - s * 0.04, sh, 0.28, M.stone);
  }
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.66, 0.0, 4.85, 0.22, 1.15, 1.12, M.stone);
    addBox(acc, sign * 1.66, 1.12, 4.85, 0.26, 0.12, 1.18, M.trim);
    // Twin `+z` equatorial sightline obelisks (`z = +5.95 m`)
    const ox = sign * 2.02;
    const oz = 5.95;
    addFrustum(acc, ox, 0.0, oz, 0.38, 0.28, 1.85, 8, M.stone, Math.PI / 8, false);
    addFrustum(acc, ox, 1.82, oz, 0.28, 0.28, 0.14, 8, M.metal, Math.PI / 8, false);
    addCrystal(acc, ox, 2.22, oz, 0.16, 0.28, 0.16, 6, M.accent);
  }

  // --- 3. 4 Monumental meridian cradle pylons supporting the bronze astrolabe gimbal ---
  const coreY = 7.2;
  // Twin left/right primary gimbal bearing towers (`x = +/-4.15 m`, `y = 1.72..7.55 m`)
  for (const sign of [-1, 1] as const) {
    addStrut(acc, [sign * 4.25, 1.72, 0.0], [sign * 3.85, coreY, 0.0], 0.34, 8, M.primary);
    addStrut(acc, [sign * 4.55, 0.85, 0.85], [sign * 3.92, 5.25, 0.25], 0.18, 6, M.trim);
    addStrut(acc, [sign * 4.55, 0.85, -0.85], [sign * 3.92, 5.25, -0.25], 0.18, 6, M.trim);
    // Gimbal bearing housing drum at `x = +/-3.85 m, y = coreY`
    addFrustum(acc, sign * 3.85, coreY - 0.42, 0.0, 0.48, 0.48, 0.84, 8, M.trim, 0, false);
  }
  // Horizontal bronze trunnion pivot axles linking cradle towers into outer & middle rings
  addStrut(acc, [-3.95, coreY, 0.0], [-2.68, coreY, 0.0], 0.14, 10, M.metal);
  addStrut(acc, [2.68, coreY, 0.0], [3.95, coreY, 0.0], 0.14, 10, M.metal);

  // --- 4. Three nested tilted bronze orbital astrolabe rings centred on `(0, 7.20, 0)` ---
  // 1. Outer Ringworld Ecliptic Ring (`majorR = 3.55 m`, tilted `+24 deg`)
  const tiltOuter = 0.42;
  addTiltedOrbitalTorus(acc, coreY, 3.55, 0.16, 40, 12, tiltOuter, M.metal);
  // 2. Middle Shadow-Square Ring (`majorR = 2.75 m`, tilted `-36 deg`)
  const tiltMid = -0.63;
  addTiltedOrbitalTorus(acc, coreY, 2.75, 0.13, 36, 10, tiltMid, M.metal);
  // 3. Inner Polar Meridian Ring (`majorR = 1.98 m`, vertical `90 deg` in XY plane)
  addTiltedOrbitalTorus(acc, coreY, 1.98, 0.1, 32, 10, Math.PI * 0.5, M.metal);

  // 8 Translucent `glass` star-calibration crystal prisms mounted around the outer & middle rings
  const ringPt = (r: number, theta: number, pitch: number): Vec3 => {
    const lx = Math.cos(theta) * r;
    const lz = Math.sin(theta) * r;
    return [lx, coreY - lz * Math.sin(pitch), lz * Math.cos(pitch)];
  };
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    const po = ringPt(3.55, a, tiltOuter);
    addCrystal(acc, po[0], po[1], po[2], 0.2, 0.36, 0.2, 6, M.glass);
    const pm = ringPt(2.75, a, tiltMid);
    addCrystal(acc, pm[0], pm[1], pm[2], 0.16, 0.28, 0.16, 6, M.glass);
  }

  // --- 5. Central faceted star-core heart, polar axis shaft & zenith spire finial (`13.60 m`) ---
  // Vertical bronze polar axis shaft ascending from central pedestal through the star-core (`y = 2.52..12.60 m`)
  addFrustum(acc, 0, 2.52, 0, 0.22, 0.14, 3.85, 10, M.metal, 0, true);
  addFrustum(acc, 0, 8.05, 0, 0.14, 0.1, 4.55, 10, M.metal, 0, true);

  // Central translucent faceted crystal sheath & glowing bipyramidal star-core heart at `(0, 7.20, 0)`
  addCrystal(acc, 0, coreY, 0, 0.92, 1.15, 0.92, 8, M.glass);
  addCrystal(acc, 0, coreY, 0, 0.52, 0.72, 0.52, 8, M.accent);

  // Upper polar crown collar & zenith astrolabe spire finial reaching exact `y = 13.60 m`
  addFrustum(acc, 0, 10.65, 0, 0.44, 0.28, 0.36, 10, M.trim, 0, false);
  addFrustum(acc, 0, 12.56, 0, 0.24, 0.14, 0.24, 8, M.metal, 0, false);
  addCone(acc, 0, 12.78, 0, 0.14, 0.82, 8, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: BUILDERS_ASTROLABE_SHRINE_MATERIALS };
}
