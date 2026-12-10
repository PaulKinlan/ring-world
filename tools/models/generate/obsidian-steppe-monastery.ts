// Procedural M3/M6 Obsidian Steppe Monastery (`ModelKind = 'ruin'`).
//
// Stepped Volcanic-Obsidian Wind-Carved Sanctuary with Crystalline Resonator Spire (~11.8 m wide x
// 14.2 m tall x 12.6 m deep), designed for `obsidian-steppes-v1` black-glass plateaus:
//   - Three-tier stepped octagonal volcanic-obsidian plinth grounded flush on `y = 0.000 m` with a
//     projecting `+z` ceremonial approach ramp and twin glowing brazier pillars (`maxZ > |minZ|`)
//   - Cloistered wind-carved sanctuary drum (`primary` + `secondary` acoustic niches + `trim`
//     monolith ribs) encircling a tall faceted dark-`glass` meditation clerestory
//   - Soaring crystalline `glass` resonator spire encircled by triple concentric alloy harmonic
//     halo tori (`metal`), flanked by 4 symmetric tuning prongs (`primary` + `accent` emitters)
//     and crowned by a glowing apex resonator reaching exact `y = 14.20 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   ceremonial approach ramp facing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and the
//   province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const OBSIDIAN_STEPPE_MONASTERY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `OBSIDIAN_STEPPE_MONASTERY_MATERIALS`. */
export const OBSIDIAN_STEPPE_MONASTERY_MATERIAL = {
  /** Wind-carved obsidian sanctuary walls, stepped terrace drums, and tuning prong shafts. */
  primary: 0,
  /** Recessed wind-fluted acoustic niches, shaded plinth risers, and under-eave baffles. */
  secondary: 1,
  /** Ceremonial brazier lanterns, prong resonance emitters, and crystalline spire apex. */
  accent: 2,
  /** Triple concentric harmonic halo tori, prism collar, and diagonal resonator struts. */
  metal: 3,
  /** Sharp obsidian rib moldings, cornice ledges, and approach curb fascias. */
  trim: 4,
  /** Grounded stepped volcanic-basalt foundation plinths, corner piers, and `+z` approach ramp. */
  stone: 5,
  /** Faceted crystalline resonator obelisk core and sanctuary clerestory glazing. */
  glass: 6,
} as const;

export type ObsidianSteppeMonasteryMaterialId =
  (typeof OBSIDIAN_STEPPE_MONASTERY_MATERIAL)[keyof typeof OBSIDIAN_STEPPE_MONASTERY_MATERIAL];

/** Nominal bounding dimensions of the Obsidian Steppe Monastery (metres). */
export const OBSIDIAN_STEPPE_MONASTERY_SIZE = {
  widthM: 11.8,
  heightM: 14.2,
  depthM: 12.6,
} as const;

export interface ObsidianSteppeMonasteryModel {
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
  readonly mat: ObsidianSteppeMonasteryMaterialId;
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
  mat: ObsidianSteppeMonasteryMaterialId,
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
  mat: ObsidianSteppeMonasteryMaterialId,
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
  mat: ObsidianSteppeMonasteryMaterialId,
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
  mat: ObsidianSteppeMonasteryMaterialId,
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
  mat: ObsidianSteppeMonasteryMaterialId,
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
  mat: ObsidianSteppeMonasteryMaterialId,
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
  mat: ObsidianSteppeMonasteryMaterialId,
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
 * Build the procedural M3/M6 Obsidian Steppe Monastery (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildObsidianSteppeMonasteryModel(): ObsidianSteppeMonasteryModel {
  const M = OBSIDIAN_STEPPE_MONASTERY_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const cz = -0.55;
  const octPhase = Math.PI / 8;

  // --- 1. Three-tier stepped volcanic-obsidian plinth grounded flush on `y = 0.000 m` ---
  addFrustum(acc, 0, 0.0, cz, 5.85, 5.35, 1.05, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.02, cz, 4.92, 4.58, 0.88, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 1.88, cz, 4.28, 4.02, 0.92, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 2.76, cz, 4.18, 4.18, 0.18, 8, M.trim, octPhase, false);

  // Projecting `+z` ceremonial approach ramp & twin obsidian brazier pillars (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.45, 1.72, 1.88, 1.05, M.stone);
  addBox(acc, 0, 1.86, 4.45, 1.56, 0.92, 0.88, M.primary);
  addRampWedge(acc, 0, 1.48, 5.45, 7.65, 1.88, 0.14, M.stone);
  addRampWedge(acc, 0, 1.18, 5.45, 7.45, 1.98, 0.22, M.secondary);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.82, 0.0, 6.95, 0.34, 1.45, 0.34, M.stone);
    addBox(acc, sign * 1.82, 1.42, 6.95, 0.26, 0.22, 0.26, M.trim);
    addCone(acc, sign * 1.82, 1.62, 6.95, 0.2, 0.62, 6, M.accent, 0);
  }

  // --- 2. Cloistered wind-carved sanctuary drum & monolith ribs (`y = 2.9..7.4 m`) ---
  addFrustum(acc, 0, 2.92, cz, 3.25, 2.95, 1.35, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 4.24, cz, 3.12, 3.12, 0.22, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 4.44, cz, 2.58, 2.42, 2.38, 16, M.glass, 0, true);
  addFrustum(acc, 0, 6.8, cz, 3.15, 2.72, 0.56, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 7.34, cz, 2.86, 2.86, 0.2, 8, M.trim, octPhase, false);

  // 8 wind-carved exterior obsidian buttress monolith ribs framing the clerestory
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const rx0 = Math.cos(a) * 3.55;
    const rz0 = cz + Math.sin(a) * 3.55;
    const rx1 = Math.cos(a) * 2.75;
    const rz1 = cz + Math.sin(a) * 2.75;
    addStrut(acc, [rx0, 2.88, rz0], [rx1, 7.32, rz1], 0.22, 6, M.trim);
    addStrut(
      acc,
      [Math.cos(a) * 4.55, 1.85, cz + Math.sin(a) * 4.55],
      [rx0, 3.35, rz0],
      0.14,
      6,
      M.secondary,
    );
  }

  // --- 3. Crystalline Resonator Spire & Triple Concentric Alloy Halo Tori (`y = 7.5..14.20 m`) ---
  addFrustum(acc, 0, 7.52, cz, 1.82, 1.48, 0.72, 6, M.metal, Math.PI / 6, false);
  addFrustum(acc, 0, 8.22, cz, 1.18, 0.64, 4.18, 8, M.glass, octPhase, false);
  addCone(acc, 0, 12.38, cz, 0.64, 1.82, 8, M.accent, octPhase);

  // Triple concentric harmonic halo tori encircling the resonator spire + sanctuary collar ring
  addHorizontalTorus(acc, 0, 4.35, cz, 3.24, 0.09, 36, 10, M.metal);
  addHorizontalTorus(acc, 0, 8.45, cz, 2.45, 0.12, 36, 10, M.metal);
  addHorizontalTorus(acc, 0, 10.15, cz, 1.92, 0.1, 32, 10, M.metal);
  addHorizontalTorus(acc, 0, 11.75, cz, 1.38, 0.09, 28, 10, M.metal);

  // 4 symmetric wind-chime obsidian tuning prongs anchored at the sanctuary corners
  for (const [sx, sz] of [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ] as const) {
    const px = sx * 3.35;
    const pz = cz + sz * 3.35;
    addFrustum(acc, px, 1.85, pz, 0.62, 0.42, 6.25, 6, M.primary, Math.PI / 6, false);
    addCone(acc, px, 8.08, pz, 0.28, 1.35, 6, M.accent, Math.PI / 6);
    addStrut(acc, [px, 7.45, pz], [sx * 1.45, 8.35, cz + sz * 1.45], 0.12, 6, M.metal);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: OBSIDIAN_STEPPE_MONASTERY_MATERIALS };
}
