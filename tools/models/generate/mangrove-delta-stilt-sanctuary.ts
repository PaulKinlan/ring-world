// Procedural M3/M5 Mangrove Delta Stilt Sanctuary (`ModelKind = 'station'`).
//
// Arched Root-Woven Tidal Boardwalk & Canopy Observation Tower (~14.2 m wide x 13.6 m tall x 15.0 m
// deep), designed for `mangrove-deltas-v1` braided estuarine channels:
//   - Wide-splayed arched mangrove-root buttress stilts grounded on silt-anchor stone pilings
//     (`y = 0.000 m`), framing a central tidal-gauge sluice column (`secondary`) and a projecting
//     `+z` arched boardwalk ramp & canoe mooring landing with twin reed-lantern buoys (`maxZ > |minZ|`)
//   - Elevated circular woven boardwalk deck (`y = 3.40 m`) encircled by dual circular alloy
//     handrail tori and 6 graceful arched canopy ribs supporting a panoramic `glass` observation
//     lantern room
//   - Vaulted leaf-ribbed canopy watchtower dome (`primary`) ringed by dual mist-collector halo
//     tori (`metal`), crowned by a glowing wayfinder beacon reaching exact `y = 13.60 m`, and
//     flanked by twin bilaterally symmetric stilted tidal-nest outrigger platforms (`+/-x`)
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   boardwalk ramp & canoe mooring landing facing +z, symmetric across x = 0, CCW outward
//   triangles on closed 2-manifold solids. No colour is stored; looks come from per-model material
//   names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const MANGROVE_DELTA_STILT_SANCTUARY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `MANGROVE_DELTA_STILT_SANCTUARY_MATERIALS`. */
export const MANGROVE_DELTA_STILT_SANCTUARY_MATERIAL = {
  /** Arched root-woven stilts, circular boardwalk deck, canopy ribs, and watchtower dome. */
  primary: 0,
  /** Central tidal-gauge sluice column, shaded under-deck beams, and louver baffles. */
  secondary: 1,
  /** Reed-lantern mooring buoys, outrigger nest lamps, and canopy wayfinder beacon apex. */
  accent: 2,
  /** Dual circular boardwalk handrail tori, mist-collector halos, and tension braces. */
  metal: 3,
  /** Woven boardwalk curb fascia, eave rings, canoe-landing rails, and cornice moldings. */
  trim: 4,
  /** Grounded estuarine silt-anchor pilings, central footing plinth, and `+z` approach ramp. */
  stone: 5,
  /** Panoramic delta-canopy observation glazing, upper lantern drum, and outrigger lanterns. */
  glass: 6,
} as const;

export type MangroveDeltaStiltSanctuaryMaterialId =
  (typeof MANGROVE_DELTA_STILT_SANCTUARY_MATERIAL)[keyof typeof MANGROVE_DELTA_STILT_SANCTUARY_MATERIAL];

/** Nominal bounding dimensions of the Mangrove Delta Stilt Sanctuary (metres). */
export const MANGROVE_DELTA_STILT_SANCTUARY_SIZE = {
  widthM: 14.2,
  heightM: 13.6,
  depthM: 15.0,
} as const;

export interface MangroveDeltaStiltSanctuaryModel {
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
  readonly mat: MangroveDeltaStiltSanctuaryMaterialId;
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
  mat: MangroveDeltaStiltSanctuaryMaterialId,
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
  mat: MangroveDeltaStiltSanctuaryMaterialId,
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
  mat: MangroveDeltaStiltSanctuaryMaterialId,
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
  mat: MangroveDeltaStiltSanctuaryMaterialId,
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
  mat: MangroveDeltaStiltSanctuaryMaterialId,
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
  mat: MangroveDeltaStiltSanctuaryMaterialId,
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
  mat: MangroveDeltaStiltSanctuaryMaterialId,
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
  mat: MangroveDeltaStiltSanctuaryMaterialId,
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
 * Build the procedural M3/M5 Mangrove Delta Stilt Sanctuary (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildMangroveDeltaStiltSanctuaryModel(): MangroveDeltaStiltSanctuaryModel {
  const M = MANGROVE_DELTA_STILT_SANCTUARY_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const cz = -0.85;
  const octPhase = Math.PI / 8;

  // --- 1. Arched mangrove-root buttress stilts & silt-anchor stone pilings (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, cz, 2.75, 2.35, 1.15, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.12, cz, 1.92, 1.78, 2.28, 12, M.secondary, 0, true);

  // 8 splayed root-woven stilts curving inward from silt-anchor pilings to the boardwalk deck
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const bx = Math.cos(a) * 5.25;
    const bz = cz + Math.sin(a) * 5.25;
    const mx = Math.cos(a) * 4.55;
    const mz = cz + Math.sin(a) * 4.55;
    const tx = Math.cos(a) * 3.85;
    const tz = cz + Math.sin(a) * 3.85;
    addFrustum(acc, bx, 0.0, bz, 0.56, 0.42, 0.96, 6, M.stone, Math.PI / 6, false);
    addStrut(acc, [bx, 0.88, bz], [mx, 2.28, mz], 0.24, 6, M.primary);
    addStrut(acc, [mx, 2.22, mz], [tx, 3.45, tz], 0.22, 6, M.primary);
    addStrut(
      acc,
      [Math.cos(a) * 2.15, 1.35, cz + Math.sin(a) * 2.15],
      [mx, 2.55, mz],
      0.12,
      6,
      M.metal,
    );
  }

  // Projecting `+z` arched boardwalk ramp, canoe mooring landing & reed-lantern buoys (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 5.15, 1.72, 1.35, 1.25, M.stone);
  addBox(acc, 0, 1.32, 5.15, 1.56, 2.04, 1.12, M.secondary);
  addBox(acc, 0, 3.34, 5.15, 1.78, 0.24, 1.28, M.primary);
  addBox(acc, 0, 3.56, 5.15, 1.84, 0.14, 1.34, M.trim);
  addRampWedge(acc, 0, 1.54, 6.38, 8.95, 3.34, 0.18, M.stone);
  addRampWedge(acc, 0, 1.36, 6.38, 8.78, 3.46, 0.28, M.primary);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.84, 0.0, 8.48, 0.28, 1.12, 0.28, M.stone);
    addCone(acc, sign * 1.84, 1.1, 8.48, 0.22, 0.62, 6, M.accent, 0);
    addBox(acc, sign * 1.72, 3.64, 6.18, 0.12, 0.94, 0.12, M.trim);
    addStrut(acc, [sign * 1.72, 3.68, 4.18], [sign * 1.72, 4.46, 6.12], 0.08, 6, M.trim);
    addStrut(acc, [sign * 1.72, 4.46, 6.24], [sign * 1.72, 1.62, 8.42], 0.08, 6, M.trim);
  }

  // --- 2. Circular woven tidal boardwalk & dual circular handrail tori (`y = 3.40 m`) ---
  addFrustum(acc, 0, 3.16, cz, 4.72, 4.92, 0.24, 24, M.secondary, 0, false);
  addFrustum(acc, 0, 3.38, cz, 5.05, 5.05, 0.24, 24, M.primary, 0, true);
  addFrustum(acc, 0, 3.6, cz, 5.14, 5.14, 0.14, 24, M.trim, 0, false);
  addHorizontalTorus(acc, 0, 3.92, cz, 4.98, 0.09, 32, 8, M.metal);
  addHorizontalTorus(acc, 0, 4.54, cz, 4.98, 0.09, 32, 8, M.metal);

  // 6 arched canopy ribs framing the observation sanctuary (symmetric across x = 0)
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 6 + (i / 6) * TAU;
    const rx0 = Math.cos(a) * 4.65;
    const rz0 = cz + Math.sin(a) * 4.65;
    const rx1 = Math.cos(a) * 3.85;
    const rz1 = cz + Math.sin(a) * 3.85;
    const rx2 = Math.cos(a) * 2.85;
    const rz2 = cz + Math.sin(a) * 2.85;
    addStrut(acc, [rx0, 3.66, rz0], [rx1, 6.45, rz1], 0.16, 6, M.primary);
    addStrut(acc, [rx1, 6.38, rz1], [rx2, 8.65, rz2], 0.14, 6, M.primary);
  }

  // --- 3. Canopy Observation Tower, Vaulted Dome & Mist-Collector Halos (`y = 13.60 m`) ---
  addFrustum(acc, 0, 3.62, cz, 3.28, 3.16, 1.08, 20, M.primary, 0, true);
  addFrustum(acc, 0, 4.68, cz, 3.38, 3.38, 0.18, 20, M.trim, 0, false);
  addFrustum(acc, 0, 4.84, cz, 2.98, 2.92, 2.15, 20, M.glass, 0, true);
  addFrustum(acc, 0, 6.96, cz, 3.45, 3.22, 0.34, 20, M.trim, 0, false);

  // Upper watchtower deck & vaulted leaf-ribbed observation dome
  addFrustum(acc, 0, 7.28, cz, 2.68, 2.48, 1.48, 16, M.primary, 0, true);
  addFrustum(acc, 0, 8.74, cz, 2.18, 2.12, 1.25, 16, M.glass, 0, true);
  addDome(acc, 0, 9.96, cz, 2.45, 1.92, 20, 7, M.primary);
  addHorizontalTorus(acc, 0, 7.36, cz, 3.55, 0.11, 30, 8, M.metal);
  addHorizontalTorus(acc, 0, 10.08, cz, 2.68, 0.1, 26, 8, M.metal);
  addFrustum(acc, 0, 11.78, cz, 0.62, 0.36, 0.68, 8, M.metal, octPhase, true);
  addCone(acc, 0, 12.44, cz, 0.22, 1.16, 8, M.accent, 0);

  // --- 4. Twin bilaterally symmetric stilted tidal-nest outrigger platforms (`+/-x = +/-6.05 m`) ---
  for (const sign of [-1, 1] as const) {
    const ox = sign * 6.05;
    addFrustum(acc, ox, 0.0, cz, 0.88, 0.66, 1.12, 6, M.stone, Math.PI / 6, false);
    addFrustum(acc, ox, 1.1, cz, 0.48, 0.4, 2.32, 8, M.primary, 0, true);
    addFrustum(acc, ox, 3.38, cz, 1.08, 1.08, 0.22, 12, M.trim, 0, false);
    addBox(acc, sign * 5.38, 3.38, cz, 0.62, 0.22, 0.68, M.primary);
    addFrustum(acc, ox, 3.58, cz, 0.72, 0.64, 1.28, 12, M.glass, 0, true);
    addHorizontalTorus(acc, ox, 4.92, cz, 0.94, 0.08, 20, 8, M.metal);
    addCone(acc, ox, 4.86, cz, 0.24, 0.76, 8, M.accent, 0);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: MANGROVE_DELTA_STILT_SANCTUARY_MATERIALS };
}
