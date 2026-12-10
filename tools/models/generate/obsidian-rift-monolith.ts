// Procedural M3/M4 Obsidian Rift Monolith generator (`ModelKind = 'ruin'`).
//
// M3/M4 Fractured Basalt & Fluted Obsidian Builder Monolith (~8.8 m wide x 14.2 m tall x
// 9.8 m deep), paired 1:1 with `obsidian-steppes-v1`:
//   - 3-tier stepped octagonal volcanic basalt plinth grounded flush on `y = 0.000 m`, ringed by
//     6 angular fractured columnar-basalt shards and a projecting `+z` 5-step ceremonial basalt
//     approach stair flanked by twin amber-tipped brazier pedestals (`maxZ > |minZ|`)
//   - Towering fluted obsidian monolith split cleanly by a central vertical rift cleft
//     (`y = 1.60..11.20 m`, 4 stepped setbacks), spanned by 8 horizontal amber-alloy harmonic
//     bridge clamps framing recessed crystalline `glass` light-channel slabs and glowing core nodes
//   - Monolithic crown cap uniting both split halves (`y = 10.95..12.10 m`), encircled by dual
//     concentric bronze acoustic halo tori with 6 embedded resonant crystal shards, crowned by a
//     needle-sharp acoustic spire finial reaching exact `y = 14.20 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   ceremonial approach stair & rift light channel facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const OBSIDIAN_RIFT_MONOLITH_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `OBSIDIAN_RIFT_MONOLITH_MATERIALS`. */
export const OBSIDIAN_RIFT_MONOLITH_MATERIAL = {
  /** Towering twin split fluted obsidian monolith halves and upper monolithic crown cap. */
  primary: 0,
  /** Deep inner rift fracture shadow ribs, plinth shadow reveals, and rear volcanic spine. */
  secondary: 1,
  /** Rift core emitter nodes, `+z` stair brazier tips, and crowned acoustic spire finial. */
  accent: 2,
  /** 8 Horizontal amber-alloy rift bridge clamps, dual crown halo tori, and vertical flutes. */
  metal: 3,
  /** Carved volcanic cornice collars, fractured shard cap bevels, and approach kerbs. */
  trim: 4,
  /** Grounded 3-tier volcanic basalt plinth, 6 fractured basalt shards, and `+z` steps (`y = 0`). */
  stone: 5,
  /** Recessed vertical obsidian-amber light-channel prism slabs and 6 crown crystal shards. */
  glass: 6,
} as const;

export type ObsidianRiftMonolithMaterialId =
  (typeof OBSIDIAN_RIFT_MONOLITH_MATERIAL)[keyof typeof OBSIDIAN_RIFT_MONOLITH_MATERIAL];

/** Nominal bounding dimensions of the Obsidian Rift Monolith (metres). */
export const OBSIDIAN_RIFT_MONOLITH_SIZE = {
  widthM: 8.8,
  heightM: 14.2,
  depthM: 9.8,
} as const;

export interface ObsidianRiftMonolithModel {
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
  readonly mat: ObsidianRiftMonolithMaterialId;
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
  mat: ObsidianRiftMonolithMaterialId,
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
  mat: ObsidianRiftMonolithMaterialId,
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

/** Closed tapered monolith wall/pillar segment spanning `[xBotL..xBotR, y0]` to `[xTopL..xTopR, y1]`. */
function addTaperedSlab(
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
  mat: ObsidianRiftMonolithMaterialId,
): void {
  const bL = Math.min(xBotL, xBotR);
  const bR = Math.max(xBotL, xBotR);
  const tL = Math.min(xTopL, xTopR);
  const tR = Math.max(xTopL, xTopR);
  const verts: Vec3[] = [
    pt(bL, y0, cz - hzBot),
    pt(bR, y0, cz - hzBot),
    pt(bR, y0, cz + hzBot),
    pt(bL, y0, cz + hzBot),
    pt(tL, y1, cz - hzTop),
    pt(tR, y1, cz - hzTop),
    pt(tR, y1, cz + hzTop),
    pt(tL, y1, cz + hzTop),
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
  mat: ObsidianRiftMonolithMaterialId,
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
  mat: ObsidianRiftMonolithMaterialId,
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
  mat: ObsidianRiftMonolithMaterialId,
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

/** Closed 3D structural strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: ObsidianRiftMonolithMaterialId,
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

/** Closed horizontal torus centred at `(cx, cy, cz)`. */
function addHorizontalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: ObsidianRiftMonolithMaterialId,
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

/**
 * Build the procedural M3/M4 Obsidian Rift Monolith (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildObsidianRiftMonolithModel(): ObsidianRiftMonolithModel {
  const M = OBSIDIAN_RIFT_MONOLITH_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier volcanic basalt plinth & 6 fractured columnar shards (`y = 0`) ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 0.0, 0, 4.35, 4.05, 0.56, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.52, 0, 3.72, 3.45, 0.56, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.04, 0, 3.12, 2.88, 0.54, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.54, 0, 2.74, 2.58, 0.22, 8, M.secondary, octPhase, false);

  // 6 Symmetric fractured columnar-basalt shards jutting around the plinth (`widthM = 8.8 m`)
  const shardSpecs: readonly [number, number, number][] = [
    [0.0, 3.75, 4.45],
    [Math.PI, 3.75, 4.45],
    [Math.PI * 0.22, 3.55, 3.35],
    [Math.PI * 0.78, 3.55, 3.35],
    [-Math.PI * 0.25, 3.45, 5.15],
    [-Math.PI * 0.75, 3.45, 5.15],
  ];
  for (const [ang, dist, h] of shardSpecs) {
    const sx = Math.cos(ang) * dist;
    const sz = Math.sin(ang) * dist;
    addFrustum(acc, sx, 0.0, sz, 0.68, 0.42, h, 6, M.stone, ang, false);
    addCone(acc, sx, h - 0.04, sz, 0.44, 0.72, 6, M.trim, ang);
  }
  // Rear (-z) volcanic counter-buttress fin (`z = -4.25 m`)
  addBox(acc, 0, 0.0, -3.55, 0.62, 4.15, 0.75, M.secondary);
  addBox(acc, 0, 4.12, -3.35, 0.42, 2.85, 0.54, M.secondary);

  // --- 2. +z 5-Step ceremonial basalt approach stair & twin amber brazier pedestals (`maxZ > |minZ|`) ---
  for (let s = 0; s < 5; s++) {
    const sh = 0.3 * (5 - s);
    const sz = 3.18 + s * 0.46;
    addBox(acc, 0, 0.0, sz, 1.48 - s * 0.05, sh, 0.28, M.stone);
  }
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.62, 0.0, 4.12, 0.22, 1.08, 1.24, M.stone);
    addBox(acc, sign * 1.62, 1.06, 4.12, 0.26, 0.12, 1.3, M.trim);
    const bx = sign * 1.98;
    const bz = 5.32;
    addFrustum(acc, bx, 0.0, bz, 0.38, 0.28, 1.68, 6, M.stone, 0, false);
    addFrustum(acc, bx, 1.64, bz, 0.28, 0.28, 0.14, 6, M.metal, 0, false);
    addCrystal(acc, bx, 2.04, bz, 0.16, 0.28, 0.16, 6, M.accent);
  }

  // --- 3. Twin split fluted obsidian monolith halves separated by vertical rift cleft ---
  for (const sign of [-1, 1] as const) {
    // 4 Stepped obsidian monolith tiers flanking the central vertical rift (`x = +/-0.42..+/-1.95 m`)
    addTaperedSlab(
      acc,
      sign * 0.44,
      sign * 2.02,
      1.7,
      sign * 0.42,
      sign * 1.78,
      4.35,
      0,
      1.56,
      1.38,
      M.primary,
    );
    addBox(acc, sign * 1.12, 4.3, 0, 0.74, 0.18, 1.44, M.trim);
    addTaperedSlab(
      acc,
      sign * 0.42,
      sign * 1.74,
      4.44,
      sign * 0.38,
      sign * 1.52,
      6.95,
      0,
      1.32,
      1.16,
      M.primary,
    );
    addBox(acc, sign * 0.96, 6.9, 0, 0.64, 0.18, 1.22, M.trim);
    addTaperedSlab(
      acc,
      sign * 0.38,
      sign * 1.48,
      7.04,
      sign * 0.34,
      sign * 1.28,
      9.35,
      0,
      1.12,
      0.96,
      M.primary,
    );
    addBox(acc, sign * 0.82, 9.3, 0, 0.54, 0.16, 1.02, M.trim);
    addTaperedSlab(
      acc,
      sign * 0.34,
      sign * 1.24,
      9.42,
      sign * 0.28,
      sign * 1.08,
      11.15,
      0,
      0.92,
      0.8,
      M.primary,
    );

    // Deep dark recessed shadow fracture ribs lining the inner rift face
    addBox(acc, sign * 0.38, 1.76, 0, 0.08, 9.3, 0.84, M.secondary);

    // Fluted vertical bronze inlay conduits running up the outer & front/back corners
    addStrut(acc, [sign * 2.05, 1.74, 0.82], [sign * 1.12, 11.12, 0.48], 0.085, 8, M.metal);
    addStrut(acc, [sign * 2.05, 1.74, -0.82], [sign * 1.12, 11.12, -0.48], 0.085, 8, M.metal);
  }

  // --- 4. Recessed vertical amber-alloy light channels, 8 rift bridge clamps & core nodes ---
  // Continuous translucent `glass` crystalline light-channel prism slabs inside the central rift
  addBox(acc, 0, 2.05, 0, 0.22, 8.85, 0.76, M.glass);
  // Glowing vertical amber core nodes suspended along the rift centerline
  for (let n = 0; n < 4; n++) {
    const ny = 3.05 + n * 2.15;
    addCrystal(acc, 0, ny, 0.84, 0.18, 0.42, 0.16, 6, M.accent);
    addCrystal(acc, 0, ny, -0.84, 0.18, 0.42, 0.16, 6, M.accent);
  }
  // 8 Horizontal amber-alloy harmonic bridge clamps spanning across the vertical rift
  for (let b = 0; b < 8; b++) {
    const by = 2.45 + b * 1.12;
    const zSpan = 1.38 - b * 0.07;
    addStrut(acc, [-1.45 + b * 0.06, by, zSpan], [1.45 - b * 0.06, by, zSpan], 0.065, 8, M.metal);
    addStrut(acc, [-1.45 + b * 0.06, by, -zSpan], [1.45 - b * 0.06, by, -zSpan], 0.065, 8, M.metal);
  }

  // --- 5. Monolithic crown cap, dual concentric acoustic halo tori & spire finial (`14.20 m`) ---
  addFrustum(acc, 0, 11.08, 0, 1.48, 1.16, 0.92, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 11.96, 0, 1.24, 0.98, 0.24, 8, M.trim, octPhase, false);

  // Dual concentric bronze acoustic halo tori encircling the upper crown (`y = 11.45 m` & `12.15 m`)
  addHorizontalTorus(acc, 0, 11.45, 0, 2.28, 0.14, 38, 12, M.metal);
  addHorizontalTorus(acc, 0, 12.15, 0, 1.72, 0.1, 34, 10, M.metal);
  // 6 Resonant crystal shards embedded symmetrically around the lower bronze halo
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + Math.PI / 6;
    const cx = Math.cos(a) * 2.28;
    const cz = Math.sin(a) * 2.28;
    addStrut(
      acc,
      [Math.cos(a) * 1.22, 11.45, Math.sin(a) * 1.22],
      [cx, 11.45, cz],
      0.08,
      8,
      M.metal,
    );
    addCrystal(acc, cx, 11.82, cz, 0.16, 0.34, 0.16, 6, M.glass);
  }

  // Needle-sharp crowned acoustic spire finial reaching exact `y = 14.20 m`
  addFrustum(acc, 0, 12.16, 0, 0.62, 0.24, 0.88, 8, M.metal, octPhase, false);
  addCone(acc, 0, 13.0, 0, 0.22, 1.2, 8, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: OBSIDIAN_RIFT_MONOLITH_MATERIALS };
}
