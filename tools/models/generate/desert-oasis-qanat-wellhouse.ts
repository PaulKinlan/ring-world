// Procedural M3/M6 Desert Oasis Qanat Wellhouse (`ModelKind = 'ruin'`).
//
// Underground-Aqueduct (Qanat) Windcatcher Wellhouse & Shaded Cistern Courtyard (~11.6 m wide x
// 13.4 m tall x 12.2 m deep), designed for `desert-dunes-v1` / `oasis-basins-v1` aquifer sinks:
//   - Grounded terraced sandstone cistern plinth (`y = 0.000 m`) with 8 radial sand-drift buttresses
//     and a projecting `+z` shaded water-drawer approach ramp & basin threshold flanked by twin
//     amphora-lantern bollards (`maxZ > |minZ|`)
//   - Elevated octagonal shaded cistern arcade (`primary` + `secondary` deep well recess) housing a
//     crystalline turquoise aquifer lantern core (`glass`), encircled by three horizontal solar-baffle
//     halo tori (`metal`) and a central vertical XY-plane hygrometer ring
//   - Twin bilaterally symmetric `+/-x` passive windcatcher towers (`badgir`) crowned with vertical
//     XY-plane wind-louvre rings (`metal`) and tied by shaded arcade struts
//   - Crowning tiered windcatcher lantern chimney & hygrometer finial reaching exact `y = 13.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   water-drawer approach ramp & cistern threshold facing +z, symmetric across x = 0, CCW outward
//   triangles on closed 2-manifold solids. No colour is stored; looks come from per-model material
//   names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const DESERT_OASIS_QANAT_WELLHOUSE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `DESERT_OASIS_QANAT_WELLHOUSE_MATERIALS`. */
export const DESERT_OASIS_QANAT_WELLHOUSE_MATERIAL = {
  /** Cistern arcade drum, twin windcatcher towers, and tiered lantern chimney. */
  primary: 0,
  /** Recessed qanat well shaft shadow, cool cistern vestibule, and plinth shadow courses. */
  secondary: 1,
  /** Amphora-lantern finials, windcatcher emitters, and crowning hygrometer apex. */
  accent: 2,
  /** Solar-baffle halo tori, vertical wind-louvre rings, and shaded arcade tie-struts. */
  metal: 3,
  /** Carved sandstone cornices, vestibule architrave, and approach curb ledges. */
  trim: 4,
  /** Grounded terraced sandstone plinth, sand-drift buttresses, and `+z` approach ramp (`y = 0`). */
  stone: 5,
  /** Crystalline turquoise aquifer core, windcatcher skylight prisms, and bollard lanterns. */
  glass: 6,
} as const;

export type DesertOasisQanatWellhouseMaterialId =
  (typeof DESERT_OASIS_QANAT_WELLHOUSE_MATERIAL)[keyof typeof DESERT_OASIS_QANAT_WELLHOUSE_MATERIAL];

/** Nominal bounding dimensions of the Desert Oasis Qanat Wellhouse (metres). */
export const DESERT_OASIS_QANAT_WELLHOUSE_SIZE = {
  widthM: 11.6,
  heightM: 13.4,
  depthM: 12.2,
} as const;

export interface DesertOasisQanatWellhouseModel {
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
  readonly mat: DesertOasisQanatWellhouseMaterialId;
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
  mat: DesertOasisQanatWellhouseMaterialId,
  uvA: Vec2 = [0, 0],
  uvB: Vec2 = [1, 0],
  uvC: Vec2 = [1, 1],
  uvD: Vec2 = [0, 1],
): void {
  tris.push({ a, b, c, uvA, uvB, uvC, mat }, { a, b: c, c: d, uvA, uvB: uvC, uvC: uvD, mat });
}

function addBox(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: DesertOasisQanatWellhouseMaterialId,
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

function addRampWedge(
  acc: MeshAcc,
  cx: number,
  hx: number,
  z0: number,
  z1: number,
  yBase: number,
  h0: number,
  h1: number,
  mat: DesertOasisQanatWellhouseMaterialId,
): void {
  const verts: Vec3[] = [
    pt(cx - hx, yBase, z0),
    pt(cx + hx, yBase, z0),
    pt(cx + hx, yBase, z1),
    pt(cx - hx, yBase, z1),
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

function addFrustum(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r0: number,
  r1: number,
  height: number,
  sides: number,
  mat: DesertOasisQanatWellhouseMaterialId,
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

function addCone(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r: number,
  height: number,
  sides: number,
  mat: DesertOasisQanatWellhouseMaterialId,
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

function addHorizontalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: DesertOasisQanatWellhouseMaterialId,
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

function addVerticalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: DesertOasisQanatWellhouseMaterialId,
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
      verts.push(pt(cx + r * ct, cy + r * st, cz + minorR * sp));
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

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: DesertOasisQanatWellhouseMaterialId,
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
 * Build the procedural M3/M6 Desert Oasis Qanat Wellhouse (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildDesertOasisQanatWellhouseModel(): DesertOasisQanatWellhouseModel {
  const M = DESERT_OASIS_QANAT_WELLHOUSE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const octPhase = Math.PI / 8;

  // --- 1. Grounded Terraced Sandstone Cistern Plinth (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, 0, 4.95, 4.55, 0.65, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.62, 0, 4.2, 4.05, 0.42, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 1.02, 0, 3.95, 3.55, 0.92, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.92, 0, 3.72, 3.6, 0.34, 8, M.trim, octPhase, false);

  // 8 radial sand-drift sandstone buttresses grounded at `y = 0`
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 4.45, 0.36, sa * 4.45], [ca * 2.75, 3.25, sa * 2.75], 0.24, 6, M.stone);
    addBox(acc, ca * 4.45, 0.0, sa * 4.45, 0.38, 0.58, 0.38, M.secondary);
  }

  // --- 2. Projecting +z Water-Drawer Approach Ramp, Vestibule & Amphora Bollards ---
  addRampWedge(acc, 0, 1.38, 3.65, 7.15, 0.0, 1.08, 0.22, M.stone);
  for (const sx of [-1, 1] as const) {
    addRampWedge(acc, sx * 1.52, 0.17, 3.65, 7.15, 0.0, 1.42, 0.48, M.trim);
  }
  addBox(acc, 0, 1.02, 3.55, 1.28, 2.95, 0.78, M.primary);
  addBox(acc, 0, 1.12, 4.28, 0.76, 2.15, 0.18, M.secondary);
  addBox(acc, 0, 3.58, 3.9, 1.42, 0.36, 0.68, M.trim);
  addRampWedge(acc, 0, 1.44, 2.65, 4.55, 3.92, 4.62, 4.04, M.stone);
  addBox(acc, 0, 3.42, 4.42, 0.72, 0.16, 0.09, M.accent);

  // Twin amphora-lantern bollards flanking the ramp foot (`x = +/-2.25, z = 6.55`)
  for (const sx of [-1, 1] as const) {
    const bx = sx * 2.25;
    const bz = 6.55;
    addFrustum(acc, bx, 0.0, bz, 0.58, 0.48, 0.48, 6, M.stone, 0, false);
    addFrustum(acc, bx, 0.46, bz, 0.38, 0.3, 1.05, 6, M.primary, 0, false);
    addFrustum(acc, bx, 1.48, bz, 0.34, 0.28, 0.65, 6, M.glass, 0, false);
    addFrustum(acc, bx, 2.1, bz, 0.4, 0.32, 0.18, 6, M.trim, 0, false);
    addCone(acc, bx, 2.26, bz, 0.26, 0.68, 6, M.accent, 0);
  }

  // Rear `-z` cistern headwall (shorter than `+z` ramp so `maxZ > |minZ|` cleanly)
  addBox(acc, 0, 0.0, -4.5, 0.72, 3.15, 0.62, M.stone);
  addFrustum(acc, 0, 0.0, -5.0, 0.68, 0.42, 2.65, 6, M.secondary, 0, false);

  // --- 3. Octagonal Shaded Cistern Arcade, Turquoise Aquifer Core & Solar-Baffle Tori ---
  addFrustum(acc, 0, 2.24, 0, 3.15, 2.85, 1.85, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 4.06, 0, 2.98, 2.82, 0.42, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 4.46, 0, 2.25, 2.08, 0.52, 8, M.secondary, octPhase, false);
  // Crystalline turquoise aquifer lantern drum (`y = 4.96..7.65`, `glass`)
  addFrustum(acc, 0, 4.96, 0, 1.78, 1.48, 2.68, 8, M.glass, octPhase, false);

  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + Math.PI / 6;
    addStrut(
      acc,
      [Math.cos(a) * 1.95, 4.88, Math.sin(a) * 1.95],
      [Math.cos(a) * 1.65, 7.82, Math.sin(a) * 1.65],
      0.13,
      6,
      M.primary,
    );
  }

  // Three horizontal solar-baffle halo tori + central vertical hygrometer ring (`metal`)
  addHorizontalTorus(acc, 0, 5.15, 0, 2.68, 0.13, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 6.45, 0, 2.85, 0.14, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 7.85, 0, 2.38, 0.13, 24, 8, M.metal);
  addVerticalTorus(acc, 0, 6.45, 0, 2.25, 0.12, 28, 8, M.metal);

  // --- 4. Twin Symmetric +/-x Passive Windcatcher Towers (`badgir`) ---
  for (const sx of [-1, 1] as const) {
    const wx = sx * 4.95;
    addFrustum(acc, wx, 0.0, 0, 0.88, 0.7, 1.5, 6, M.stone, 0, false);
    addFrustum(acc, wx, 1.48, 0, 0.56, 0.42, 4.65, 6, M.primary, 0, false);
    addFrustum(acc, wx, 6.1, 0, 0.62, 0.52, 0.34, 6, M.trim, 0, false);
    addFrustum(acc, wx, 6.42, 0, 0.44, 0.4, 0.68, 6, M.glass, 0, false);
    addCone(acc, wx, 7.08, 0, 0.34, 0.85, 6, M.accent, 0);
    addVerticalTorus(acc, wx, 6.75, 0, 0.98, 0.09, 20, 8, M.metal);

    // Shaded arcade tie-struts with separated endpoints
    addStrut(acc, [sx * 4.62, 4.25, 0], [sx * 2.68, 4.25, 0], 0.14, 6, M.primary);
    addStrut(acc, [sx * 4.65, 5.85, 0], [sx * 2.15, 7.75, 0], 0.1, 6, M.metal);
    addStrut(acc, [sx * 4.65, 2.55, 0], [sx * 3.12, 3.85, 0], 0.11, 6, M.metal);
  }

  // --- 5. Tiered Windcatcher Lantern Chimney & Hygrometer Spire (`y = 7.62..13.40`) ---
  addFrustum(acc, 0, 7.62, 0, 1.88, 1.75, 0.44, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 8.04, 0, 1.56, 1.12, 1.45, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 9.46, 0, 1.24, 1.05, 0.38, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 9.82, 0, 0.86, 0.68, 1.12, 8, M.glass, octPhase, false);
  addFrustum(acc, 0, 10.92, 0, 0.92, 0.56, 0.38, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 11.28, 0, 0.46, 0.34, 0.66, 8, M.accent, octPhase, false);
  addFrustum(acc, 0, 11.92, 0, 0.24, 0.12, 0.78, 6, M.metal, 0, true);
  addCone(acc, 0, 12.68, 0, 0.17, 0.72, 6, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: DESERT_OASIS_QANAT_WELLHOUSE_MATERIALS };
}
