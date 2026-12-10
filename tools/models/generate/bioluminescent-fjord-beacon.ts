// Procedural M3/M4 Bioluminescent Fjord Navigation Pylon (`ModelKind = 'station'`).
//
// M3/M4 Bioluminescent Fjord Navigation Beacon (~11.6 m wide x 14.8 m tall x 12.6 m deep),
// designed for `bioluminescent-fjords-v1` twilight coastal channels & fjord headlands:
//   - 3-tier octagonal wave-washed basalt fjord foundation grounded flush on `y = 0.000 m`
//     (`phase = pi/8` for exact `x = 0` symmetry), with a projecting `+z` stone boat-mooring
//     jetty, tide-steps, and twin glowing bioluminescent mooring bollards (`maxZ > |minZ|`)
//   - Tapered crystalline fjord navigation tower flanked by 4 symmetric curving alloy buttress
//     ribs, recessed dark tidal-channel alcoves, and vertical translucent `glass` bioluminescent
//     light columns
//   - Triple concentric horizontal alloy navigation halo tori + X-axis-tilted tidal-current
//     harmonic ring, twin circular flank radar rings (`+/-x`), faceted crystalline lantern dome,
//     and luminous bi-pyramidal fjord beacon apex reaching exact `y = 14.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   boat-mooring jetty & tide-steps facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const BIOLUMINESCENT_FJORD_BEACON_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `BIOLUMINESCENT_FJORD_BEACON_MATERIALS`. */
export const BIOLUMINESCENT_FJORD_BEACON_MATERIAL = {
  /** Carved sea-basalt navigation tower core, flank radar pylons, and upper plinth deck. */
  primary: 0,
  /** Recessed tidal-channel alcoves, jetty water baffles, and dark lantern soffits. */
  secondary: 1,
  /** Bioluminescent mooring bollards, inner beacon ring, and luminous crystal finial core. */
  accent: 2,
  /** Curving alloy buttress ribs, navigation halo tori, flank radar rings, and spire ribs. */
  metal: 3,
  /** Carved basalt collar cornices, jetty coping kerbs, and buttress mounting brackets. */
  trim: 4,
  /** Grounded 3-tier wave-washed octagonal basalt plinth and `+z` boat-mooring jetty (`y = 0`). */
  stone: 5,
  /** Vertical bioluminescent light columns, crystalline lantern dome, and crystal prism shell. */
  glass: 6,
} as const;

export type BioluminescentFjordBeaconMaterialId =
  (typeof BIOLUMINESCENT_FJORD_BEACON_MATERIAL)[keyof typeof BIOLUMINESCENT_FJORD_BEACON_MATERIAL];

/** Nominal bounding dimensions of the Bioluminescent Fjord Beacon (metres). */
export const BIOLUMINESCENT_FJORD_BEACON_SIZE = {
  widthM: 11.6,
  heightM: 14.8,
  depthM: 12.6,
} as const;

export interface BioluminescentFjordBeaconModel {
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
  readonly mat: BioluminescentFjordBeaconMaterialId;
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
  mat: BioluminescentFjordBeaconMaterialId,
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
  mat: BioluminescentFjordBeaconMaterialId,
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
  mat: BioluminescentFjordBeaconMaterialId,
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

/** Closed vaulted crystalline dome resting on flat base cap at `y0` with height `height`. */
function addDome(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  radius: number,
  height: number,
  lonSegs: number,
  latSegs: number,
  mat: BioluminescentFjordBeaconMaterialId,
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
  emitClosedSolid(acc, verts, tris, false);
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
  mat: BioluminescentFjordBeaconMaterialId,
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

/** Closed torus centred at `(cx, cy, cz)` tilted around the X-axis by `tiltX`. */
function addTiltedTorusX(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  tiltX: number,
  mat: BioluminescentFjordBeaconMaterialId,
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
      const wz = cz + ly * sxRot + lz * cxRot;
      verts.push(pt(cx + lx, wy, wz));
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

/** Closed 3D structural rib/strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: BioluminescentFjordBeaconMaterialId,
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
 * Build the procedural M3/M4 Bioluminescent Fjord Navigation Pylon (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildBioluminescentFjordBeaconModel(): BioluminescentFjordBeaconModel {
  const M = BIOLUMINESCENT_FJORD_BEACON_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier octagonal wave-washed basalt foundation (`y = 0.000 m`) ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 0.0, 0.0, 5.25, 4.92, 0.58, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.56, 0.0, 4.56, 4.28, 0.52, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.06, 0.0, 3.88, 3.72, 0.46, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 1.5, 0.0, 3.82, 3.82, 0.18, 8, M.trim, octPhase, false);

  // Projecting `+z` stone boat-mooring jetty, tide-steps & twin bioluminescent bollards (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 5.15, 2.05, 1.38, 1.48, M.stone);
  addBox(acc, 0, 1.34, 5.15, 1.92, 0.16, 1.36, M.trim);
  addBox(acc, 0, 1.42, 5.15, 1.24, 0.08, 1.18, M.secondary);
  for (let s = 0; s < 4; s++) {
    const sh = 0.32 * (4 - s);
    const sz = 6.55 + s * 0.34;
    addBox(acc, 0, 0.0, sz, 1.42, sh, 0.22, M.stone);
  }
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.85, 0.0, 6.85, 0.26, 1.08, 0.26, M.stone);
    addBox(acc, sign * 1.85, 1.06, 6.85, 0.18, 0.48, 0.18, M.accent);
  }

  // --- 2. Tapered crystalline fjord navigation tower & bioluminescent light columns ---
  addFrustum(acc, 0, 1.66, 0.0, 2.58, 2.02, 4.65, 12, M.primary, 0, true);
  addFrustum(acc, 0, 6.28, 0.0, 2.18, 2.18, 0.24, 12, M.trim, 0, false);
  addFrustum(acc, 0, 6.5, 0.0, 1.92, 1.46, 4.15, 12, M.primary, 0, true);
  addFrustum(acc, 0, 10.62, 0.0, 1.72, 1.72, 0.24, 12, M.trim, 0, false);

  // Recessed tidal-channel alcoves & glowing vertical `glass` bioluminescent light columns
  for (const sign of [-1, 1] as const) {
    addBox(acc, 0, 2.25, sign * 2.18, 0.46, 3.65, 0.16, M.secondary);
    addBox(acc, 0, 2.45, sign * 2.3, 0.22, 3.25, 0.1, M.glass);
    addBox(acc, sign * 2.18, 2.25, 0, 0.16, 3.65, 0.46, M.secondary);
    addBox(acc, sign * 2.3, 2.45, 0, 0.1, 3.25, 0.22, M.glass);
    addBox(acc, 0, 7.05, sign * 1.56, 0.34, 3.25, 0.14, M.glass);
    addBox(acc, sign * 1.56, 7.05, 0, 0.14, 3.25, 0.34, M.glass);
  }

  // 4 bilaterally symmetric curving alloy buttress ribs anchoring the tower (`x = +/-, z = +/-`)
  for (const [sx, sz] of [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ] as const) {
    const dx = sx * Math.SQRT1_2;
    const dz = sz * Math.SQRT1_2;
    addStrut(acc, [dx * 4.35, 1.52, dz * 4.35], [dx * 2.48, 6.25, dz * 2.48], 0.18, 8, M.metal);
    addStrut(acc, [dx * 2.42, 6.38, dz * 2.42], [dx * 1.62, 10.68, dz * 1.62], 0.14, 8, M.metal);
  }

  // Twin flank mooring-radar pylons with circular halo rings (`+/-x`, `widthM ~ 11.6 m`)
  for (const sign of [-1, 1] as const) {
    const fx = sign * 4.78;
    addFrustum(acc, fx, 0.0, -0.35, 0.96, 0.72, 1.85, 6, M.stone, Math.PI / 6, false);
    addFrustum(acc, fx, 1.82, -0.35, 0.56, 0.36, 4.15, 8, M.primary, 0, true);
    addTiltedTorusX(acc, fx, 6.18, -0.35, 0.96, 0.1, 22, 8, 0.0, M.metal);
    addStrut(acc, [sign * 4.45, 5.25, -0.35], [sign * 2.28, 6.25, -0.35], 0.1, 6, M.trim);
  }

  // --- 3. Triple navigation halo tori + tilted tidal-current ring + crystalline dome (`y = 14.80 m`) ---
  addTiltedTorusX(acc, 0, 6.42, 0.0, 2.75, 0.12, 36, 10, 0.0, M.metal);
  addTiltedTorusX(acc, 0, 8.65, 0.0, 2.38, 0.11, 34, 10, 0.0, M.accent);
  addTiltedTorusX(acc, 0, 10.75, 0.0, 2.02, 0.12, 32, 10, 0.0, M.metal);
  // Oblique X-axis-tilted tidal-current harmonic ring (`x = 0` symmetric)
  addTiltedTorusX(acc, 0, 8.65, 0.0, 3.05, 0.1, 34, 10, 0.45, M.metal);

  // Faceted crystalline lantern dome, upper crown halo torus & glowing fjord beacon apex (`y = 14.80 m`)
  addDome(acc, 0, 10.84, 0.0, 1.62, 1.72, 28, 10, M.glass);
  addTiltedTorusX(acc, 0, 12.62, 0.0, 1.18, 0.09, 30, 10, 0.0, M.metal);
  addFrustum(acc, 0, 12.42, 0.0, 0.72, 0.52, 0.44, 8, M.metal, octPhase, false);
  addBiPyramid(acc, 0, 12.82, 13.78, 14.8, 0.0, 0.44, 6, M.accent, Math.PI / 6);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: BIOLUMINESCENT_FJORD_BEACON_MATERIALS };
}
