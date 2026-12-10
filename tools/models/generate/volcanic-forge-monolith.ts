// Procedural M3/M5 Geothermal Caldera Forge Monolith (`ModelKind = 'ruin'`).
//
// M3/M5 Geothermal Caldera Forge Monolith (~10.4 m wide x 14.4 m tall x 11.2 m deep), designed
// for `volcanic-caldera-v1` volcanic geothermal & builder-forge landmarks:
//   - 3-tier stepped hexagonal obsidian pedestal grounded flush on `y = 0.000 m` (`phase = pi/6`
//     for exact `x = 0` symmetry), with a recessed glowing magma-vent hearth ring and a projecting
//     `+z` obsidian slag-trough ramp, approach steps, and geothermal hearth bollards (`maxZ > |minZ|`)
//   - Slotted ember-core obsidian monolith spire (twin symmetric split obsidian halves enclosing
//     an incandescent vertical `accent` magma-crystal core sheathed in tempered `glass` baffles)
//   - Twin cantilevered multi-tier alloy radiator heat-vanes (`+/-x`) braced by diagonal alloy
//     truss struts with stacked radiator cooling fins
//   - Triple concentric horizontal alloy thermal-flux containment tori + X-axis-tilted caldera
//     vent-draft gimbal torus and a twin-horned forge crown reaching exact `y = 14.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   slag-trough ramp & hearth stairs facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const VOLCANIC_FORGE_MONOLITH_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `VOLCANIC_FORGE_MONOLITH_MATERIALS`. */
export const VOLCANIC_FORGE_MONOLITH_MATERIAL = {
  /** Twin split carved obsidian monolith spire halves and upper forge platform. */
  primary: 0,
  /** Recessed magma-vent hearth liner, dark slag trough, and thermal baffle slots. */
  secondary: 1,
  /** Incandescent vertical ember-core column, hearth bollards, inner flux ring, and forge finial. */
  accent: 2,
  /** Twin cantilevered alloy radiator heat-vane trusses, flux containment tori, and gimbal ring. */
  metal: 3,
  /** Stacked radiator cooling fins, stepped pedestal moldings, and monolith collar ribs. */
  trim: 4,
  /** Grounded 3-tier stepped hexagonal obsidian pedestal and `+z` slag-trough ramp (`y = 0`). */
  stone: 5,
  /** Tempered volcanic sight-glass baffles sheathing the ember core and prism crown housing. */
  glass: 6,
} as const;

export type VolcanicForgeMonolithMaterialId =
  (typeof VOLCANIC_FORGE_MONOLITH_MATERIAL)[keyof typeof VOLCANIC_FORGE_MONOLITH_MATERIAL];

/** Nominal bounding dimensions of the Volcanic Forge Monolith (metres). */
export const VOLCANIC_FORGE_MONOLITH_SIZE = {
  widthM: 10.4,
  heightM: 14.4,
  depthM: 11.2,
} as const;

export interface VolcanicForgeMonolithModel {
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
  readonly mat: VolcanicForgeMonolithMaterialId;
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
  mat: VolcanicForgeMonolithMaterialId,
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
  mat: VolcanicForgeMonolithMaterialId,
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

/** Closed sloped obsidian ramp wedge grounded flush on `y = 0` descending along `+z`. */
function addRampWedge(
  acc: MeshAcc,
  cx: number,
  hx: number,
  z0: number,
  z1: number,
  h0: number,
  h1: number,
  mat: VolcanicForgeMonolithMaterialId,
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
  mat: VolcanicForgeMonolithMaterialId,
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
  mat: VolcanicForgeMonolithMaterialId,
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
  mat: VolcanicForgeMonolithMaterialId,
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

/** Closed 3D structural truss strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: VolcanicForgeMonolithMaterialId,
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
 * Build the procedural M3/M5 Geothermal Caldera Forge Monolith (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildVolcanicForgeMonolithModel(): VolcanicForgeMonolithModel {
  const M = VOLCANIC_FORGE_MONOLITH_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier stepped hexagonal obsidian pedestal (`y = 0.000 m`, `phase = pi/6`) ---
  const hexPhase = Math.PI / 6;
  addFrustum(acc, 0, 0.0, 0.0, 4.95, 4.7, 0.54, 6, M.stone, hexPhase, false);
  addFrustum(acc, 0, 0.52, 0.0, 4.28, 4.05, 0.48, 6, M.stone, hexPhase, false);
  addFrustum(acc, 0, 0.98, 0.0, 3.58, 3.42, 0.44, 6, M.primary, hexPhase, false);
  addFrustum(acc, 0, 1.4, 0.0, 3.52, 3.52, 0.16, 6, M.trim, hexPhase, false);
  // Recessed dark magma-vent hearth ring enclosing glowing volcanic forge pit
  addFrustum(acc, 0, 1.52, 0.0, 2.38, 2.38, 0.12, 12, M.secondary, 0, false);
  addFrustum(acc, 0, 1.62, 0.0, 1.86, 1.86, 0.08, 12, M.accent, 0, true);

  // Projecting `+z` obsidian slag-trough ramp, approach dais & geothermal hearth bollards (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.55, 1.52, 1.02, 0.96, M.stone);
  addBox(acc, 0, 0.98, 4.55, 0.62, 0.12, 0.88, M.secondary);
  addRampWedge(acc, 0, 1.28, 5.45, 6.68, 0.96, 0.12, M.stone);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.48, 0.0, 6.02, 0.24, 1.02, 0.24, M.stone);
    addBox(acc, sign * 1.48, 1.0, 6.02, 0.16, 0.44, 0.16, M.accent);
  }

  // --- 2. Slotted ember-core obsidian monolith spire (`y = 1.62..14.40 m`) ---
  // Twin bilaterally symmetric split obsidian monolith halves leaving a central vertical ember-slot
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 0.96, 1.62, 0.0, 0.56, 4.45, 1.18, M.primary);
    addBox(acc, sign * 0.86, 6.04, 0.0, 0.44, 4.85, 0.92, M.primary);
    // Twin-horned obsidian crown peaks flanking the upper forge prism
    addBox(acc, sign * 0.72, 10.86, 0.0, 0.3, 2.25, 0.54, M.primary);
    addBox(acc, sign * 0.72, 13.08, 0.0, 0.22, 0.72, 0.36, M.trim);
  }
  // Rhythmic alloy forge collar ribs clamping the split monolith halves
  for (const cy of [3.85, 6.05, 8.45, 10.85] as const) {
    const hw = cy < 6.0 ? 1.62 : cy < 9.0 ? 1.42 : 1.18;
    const hd = cy < 6.0 ? 1.28 : cy < 9.0 ? 1.04 : 0.72;
    addBox(acc, 0, cy, 0.0, hw, 0.24, hd, M.trim);
  }
  // Incandescent vertical `accent` ember-core column sheathed by tempered `glass` thermal baffles
  addFrustum(acc, 0, 1.68, 0.0, 0.34, 0.24, 9.65, 10, M.accent, 0, true);
  for (const zSign of [-1, 1] as const) {
    addBox(acc, 0, 2.15, zSign * 0.62, 0.32, 8.45, 0.08, M.glass);
  }

  // --- 3. Twin cantilevered multi-tier alloy radiator heat-vanes (`+/-x`) ---
  for (const sign of [-1, 1] as const) {
    // Upper & lower cantilevered alloy support booms projecting out to `x = +/-5.20 m`
    addStrut(acc, [sign * 1.48, 3.95, 0.0], [sign * 5.05, 6.45, 0.0], 0.16, 8, M.metal);
    addStrut(acc, [sign * 1.28, 9.85, 0.0], [sign * 5.05, 6.72, 0.0], 0.14, 8, M.metal);
    addStrut(acc, [sign * 3.15, 5.15, 0.0], [sign * 3.15, 8.35, 0.0], 0.11, 6, M.metal);
    // 6 stacked cantilevered alloy radiator cooling fin plates per wing
    for (let f = 0; f < 6; f++) {
      const fx = sign * (2.05 + f * 0.56);
      const fy = 5.45 + f * 0.24;
      const fh = 2.35 - f * 0.22;
      addBox(acc, fx, fy, 0.0, 0.1, fh, 0.72 - f * 0.06, M.trim);
    }
    // Outer wingtip glowing thermal-vent emitter tip
    addBox(acc, sign * 5.12, 6.32, 0.0, 0.12, 0.56, 0.24, M.accent);
  }

  // --- 4. Triple concentric horizontal alloy flux tori & X-tilted vent-draft gimbal ---
  addTiltedTorusX(acc, 6.95, 2.65, 0.13, 32, 10, 0.0, M.metal);
  addTiltedTorusX(acc, 8.65, 2.24, 0.11, 28, 10, 0.0, M.accent);
  addTiltedTorusX(acc, 10.35, 1.78, 0.12, 24, 10, 0.0, M.metal);
  // Oblique X-axis-tilted caldera vent-draft gimbal ring (`x = 0` symmetric)
  addTiltedTorusX(acc, 8.65, 2.95, 0.1, 30, 10, 0.44, M.metal);

  // --- 5. Faceted volcanic forge-flame prism crown (`y = 14.40 m`) ---
  addBiPyramid(acc, 0, 11.25, 12.48, 13.72, 0.0, 0.62, 8, M.glass, Math.PI / 8);
  addBiPyramid(acc, 0, 11.65, 13.02, 14.4, 0.0, 0.34, 6, M.accent, hexPhase);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: VOLCANIC_FORGE_MONOLITH_MATERIALS };
}
