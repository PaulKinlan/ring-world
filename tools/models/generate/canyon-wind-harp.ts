// Procedural M3/M4 Canyon Wind Harp generator (`ModelKind = 'ruin'`).
//
// M3/M4 Singing Aeolian Builder-Alloy Canyon Spire (~8.4 m wide x 13.8 m tall x 9.6 m deep),
// paired 1:1 with `badlands-hoodoos-v1`:
//   - 3-tier carved canyon-stone plinth grounded flush on `y = 0.000 m` opening into a hollow
//     4-pier acoustic resonance soundboard chamber, plus a projecting `+z` ceremonial stepped
//     approach terrace flanked by twin harmonic marker pedestals (`maxZ > |minZ|`)
//   - Twin converging carved stone-and-alloy outer harp pylons (`x = +/-1.85 -> +/-1.20 m`,
//     `y = 3.25..11.75 m`) joined by a vaulted acoustic crown arch, flanked by twin aerodynamic
//     wind-scoop cowls (`x = +/-4.15 m`) that funnel canyon gusts through the central Aeolian slot
//   - Twin towering vertical bronze resonance blades standing inside the wind-slot (`x = +/-0.56 m`),
//     spanned by 9 graduated horizontal tensioned bronze wind-strings, recessed translucent `glass`
//     harmonic prism lenses, and a circular upper bronze harmonic collector halo torus
//   - Crown acoustic finial spire reaching exact `y = 13.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   stepped ceremonial terrace & acoustic resonance mouth facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CANYON_WIND_HARP_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CANYON_WIND_HARP_MATERIALS`. */
export const CANYON_WIND_HARP_MATERIAL = {
  /** Twin converging outer harp pylons and vaulted acoustic crown arch. */
  primary: 0,
  /** Recessed interior acoustic soundboard drum, plinth shadow reveals, and chamber vault. */
  secondary: 1,
  /** Central resonance tuning nodes, `+z` approach marker pips, and zenith harmonic finial. */
  accent: 2,
  /** Twin vertical bronze resonance blades, 9 wind-strings, collector halo torus, and ribs. */
  metal: 3,
  /** Twin aerodynamic wind-scoop cowls, carved cornice caps, and approach balustrade curbs. */
  trim: 4,
  /** Grounded 3-tier canyon-stone plinth, 4 acoustic chamber piers, and `+z` steps (`y = 0`). */
  stone: 5,
  /** Recessed vertical harmonic prism lenses and suspended collector halo damper crystals. */
  glass: 6,
} as const;

export type CanyonWindHarpMaterialId =
  (typeof CANYON_WIND_HARP_MATERIAL)[keyof typeof CANYON_WIND_HARP_MATERIAL];

/** Nominal bounding dimensions of the Canyon Wind Harp (metres). */
export const CANYON_WIND_HARP_SIZE = {
  widthM: 8.4,
  heightM: 13.8,
  depthM: 9.6,
} as const;

export interface CanyonWindHarpModel {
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
  readonly mat: CanyonWindHarpMaterialId;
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
  mat: CanyonWindHarpMaterialId,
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
  mat: CanyonWindHarpMaterialId,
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

/**
 * Closed tapered pylon / aerodynamic fin segment from bottom `[xBot0..xBot1, y0]`
 * to top `[xTop0..xTop1, y1]` with symmetric Z depth `[-hz, +hz]`. Guaranteed outward CCW.
 */
function addTaperedWall(
  acc: MeshAcc,
  xBotL: number,
  xBotR: number,
  y0: number,
  xTopL: number,
  xTopR: number,
  y1: number,
  cz: number,
  hzBot: number,
  hzTop: number,
  mat: CanyonWindHarpMaterialId,
): void {
  const bL = Math.min(xBotL, xBotR);
  const bR = Math.max(xBotL, xBotR);
  const tL = Math.min(xTopL, xTopR);
  const tR = Math.max(xTopL, xTopR);
  const verts: Vec3[] = [
    pt(bL, y0, cz - hzBot), // 0
    pt(bR, y0, cz - hzBot), // 1
    pt(bR, y0, cz + hzBot), // 2
    pt(bL, y0, cz + hzBot), // 3
    pt(tL, y1, cz - hzTop), // 4
    pt(tR, y1, cz - hzTop), // 5
    pt(tR, y1, cz + hzTop), // 6
    pt(tL, y1, cz + hzTop), // 7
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
  mat: CanyonWindHarpMaterialId,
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
  mat: CanyonWindHarpMaterialId,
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

/** Closed bipyramidal crystal centred at `(cx, cy, cz)`. */
function addCrystal(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
  sides: number,
  mat: CanyonWindHarpMaterialId,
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

/** Closed 3D structural rod / wind-string between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: CanyonWindHarpMaterialId,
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

/** Closed vertical harmonic collector halo torus in the XY plane centred at `(0, cy, cz)`. */
function addVerticalTorus(
  acc: MeshAcc,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: CanyonWindHarpMaterialId,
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
      verts.push(pt(r * ct, cy + r * st, cz + minorR * sp));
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

/**
 * Build the procedural M3/M4 Canyon Wind Harp (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildCanyonWindHarpModel(): CanyonWindHarpModel {
  const M = CANYON_WIND_HARP_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier canyon-stone plinth & hollow acoustic soundboard chamber (`y = 0`) ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 0.0, 0, 4.15, 3.85, 0.56, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.52, 0, 3.55, 3.28, 0.54, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.02, 0, 3.12, 3.04, 0.22, 8, M.trim, octPhase, false);

  // 4 Corner stone acoustic-chamber pavilion piers carrying the vaulted acoustic lintel (`y = 1.20..3.32 m`)
  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      addBox(acc, sx * 2.02, 1.18, sz * 1.48, 0.52, 2.12, 0.52, M.stone);
      addBox(acc, sx * 2.02, 3.18, sz * 1.48, 0.6, 0.18, 0.6, M.trim);
    }
  }
  // Recessed dark acoustic resonance soundboard drum & central tuning crystal inside chamber
  addFrustum(acc, 0, 1.18, 0, 1.38, 1.18, 0.42, 12, M.secondary, 0, false);
  addFrustum(acc, 0, 2.86, 0, 1.46, 1.54, 0.46, 12, M.secondary, 0, false);
  addCrystal(acc, 0, 2.22, 0, 0.32, 0.56, 0.32, 8, M.accent);
  // Vaulted stone acoustic lintel deck crowning the resonance chamber (`y = 3.26..3.66 m`)
  addBox(acc, 0, 3.26, 0, 2.72, 0.42, 2.06, M.stone);
  addBox(acc, 0, 3.64, 0, 2.84, 0.16, 2.18, M.trim);

  // --- 2. +z Ceremonial stepped approach terrace & twin harmonic marker pedestals (`maxZ > |minZ|`) ---
  for (let s = 0; s < 4; s++) {
    const sh = 0.28 * (4 - s);
    const sz = 3.58 + s * 0.48;
    addBox(acc, 0, 0.0, sz, 1.56 - s * 0.05, sh, 0.28, M.stone);
  }
  for (const sign of [-1, 1] as const) {
    // Stepped balustrade curb walls flanking +z approach
    addBox(acc, sign * 1.72, 0.0, 4.18, 0.2, 0.92, 1.06, M.stone);
    addBox(acc, sign * 1.72, 0.9, 4.18, 0.24, 0.12, 1.12, M.trim);
    // Twin +z harmonic marker pedestals at terrace entrance (`z = +5.32 m`)
    const px = sign * 2.05;
    const pz = 5.28;
    addFrustum(acc, px, 0.0, pz, 0.36, 0.28, 1.48, 8, M.stone, octPhase, false);
    addFrustum(acc, px, 1.44, pz, 0.28, 0.28, 0.14, 8, M.metal, octPhase, false);
    addCrystal(acc, px, 1.82, pz, 0.15, 0.24, 0.15, 6, M.accent);
  }

  // --- 3. Twin converging outer harp pylons, vaulted crown arch & aerodynamic wind-scoop cowls ---
  for (const sign of [-1, 1] as const) {
    // 3-tier gently converging outer harp pylon (`x = +/-1.85 -> +/-1.22 m`, `y = 3.74..11.65 m`)
    addTaperedWall(
      acc,
      sign * 1.28,
      sign * 2.42,
      3.74,
      sign * 1.18,
      sign * 2.16,
      6.45,
      0,
      1.18,
      1.02,
      M.primary,
    );
    addBox(acc, sign * 1.67, 6.4, 0, 0.56, 0.2, 1.1, M.trim);
    addTaperedWall(
      acc,
      sign * 1.18,
      sign * 2.1,
      6.56,
      sign * 1.08,
      sign * 1.84,
      9.15,
      0,
      0.98,
      0.84,
      M.primary,
    );
    addBox(acc, sign * 1.46, 9.1, 0, 0.46, 0.18, 0.92, M.trim);
    addTaperedWall(
      acc,
      sign * 1.08,
      sign * 1.78,
      9.24,
      sign * 0.94,
      sign * 1.5,
      11.65,
      0,
      0.8,
      0.68,
      M.primary,
    );

    // Outer bronze vertical structural stiffening ribs along each pylon
    addStrut(acc, [sign * 2.46, 3.78, 0.48], [sign * 1.54, 11.62, 0.32], 0.095, 8, M.metal);
    addStrut(acc, [sign * 2.46, 3.78, -0.48], [sign * 1.54, 11.62, -0.32], 0.095, 8, M.metal);

    // Recessed translucent `glass` vertical harmonic prism lenses inlaid on the inner slot faces
    addBox(acc, sign * 1.14, 4.15, 0, 0.12, 2.02, 0.42, M.glass);
    addBox(acc, sign * 1.05, 6.85, 0, 0.11, 2.02, 0.36, M.glass);
    addBox(acc, sign * 0.96, 9.52, 0, 0.1, 1.78, 0.3, M.glass);

    // Sweeping aerodynamic wind-scoop cowls flanking +/-x (`x = +/-4.18 m`, `widthM = 8.4 m`)
    addTaperedWall(
      acc,
      sign * 2.28,
      sign * 4.18,
      4.35,
      sign * 1.98,
      sign * 3.45,
      7.65,
      0,
      0.54,
      0.24,
      M.trim,
    );
    addTaperedWall(
      acc,
      sign * 1.92,
      sign * 3.35,
      7.85,
      sign * 1.58,
      sign * 2.55,
      10.35,
      0,
      0.38,
      0.18,
      M.trim,
    );
    addStrut(acc, [sign * 3.92, 4.48, 0.12], [sign * 2.38, 1.22, 0.12], 0.11, 8, M.metal);
  }

  // Vaulted acoustic crown arch uniting both pylons (`y = 11.55..12.45 m`)
  addBox(acc, 0, 11.58, 0, 1.72, 0.48, 0.78, M.primary);
  addBox(acc, 0, 12.02, 0, 1.88, 0.24, 0.88, M.trim);

  // --- 4. Twin vertical bronze resonance blades, 9 graduated wind-strings & collector halo ---
  for (const sign of [-1, 1] as const) {
    // Towering faceted vertical bronze resonance blade standing inside the central Aeolian slot
    addTaperedWall(
      acc,
      sign * 0.44,
      sign * 0.64,
      3.74,
      sign * 0.38,
      sign * 0.54,
      11.58,
      0,
      0.62,
      0.36,
      M.metal,
    );
    // Blade tuning node accent collars
    addBox(acc, sign * 0.52, 6.42, 0, 0.16, 0.16, 0.56, M.accent);
    addBox(acc, sign * 0.48, 9.12, 0, 0.15, 0.16, 0.46, M.accent);
  }

  // 9 Graduated horizontal tensioned bronze harmonic wind-strings spanning across the wind-slot
  for (let s = 0; s < 9; s++) {
    const sy = 4.25 + s * 0.82;
    const spanX = 1.24 - s * 0.032;
    const zOff = (s % 2 === 0 ? 1 : -1) * 0.18;
    addStrut(acc, [-spanX, sy, zOff], [spanX, sy, zOff], 0.042, 10, M.metal);
  }

  // Dual concentric vertical bronze harmonic collector halo tori crowning the harp (`y = 11.88 m`)
  addVerticalTorus(acc, 11.88, 0, 1.65, 0.14, 40, 12, M.metal);
  addVerticalTorus(acc, 11.88, 0, 1.22, 0.085, 32, 10, M.metal);
  // Lower vertical acoustic aperture resonance ring framing the soundboard chamber (`y = 2.22 m`)
  addVerticalTorus(acc, 2.22, 0, 1.05, 0.09, 32, 10, M.metal);
  // 4 Suspended crystalline harmonic damper lenses mounted around the halo
  const crystalAngles = [Math.PI * 0.2, Math.PI * 0.8, -Math.PI * 0.2, -Math.PI * 0.8] as const;
  for (const ang of crystalAngles) {
    addCrystal(
      acc,
      Math.cos(ang) * 1.65,
      11.88 + Math.sin(ang) * 1.65,
      0,
      0.18,
      0.26,
      0.18,
      6,
      M.glass,
    );
  }

  // Zenith wind-harmonic spire finial reaching exact `y = 13.80 m`
  addFrustum(acc, 0, 12.22, 0, 0.54, 0.22, 0.72, 8, M.metal, octPhase, false);
  addCone(acc, 0, 12.9, 0, 0.2, 0.9, 8, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: CANYON_WIND_HARP_MATERIALS };
}
