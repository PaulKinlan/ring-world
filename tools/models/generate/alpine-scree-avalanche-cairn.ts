// Procedural M3/M6 Alpine Scree Avalanche Cairn (`ModelKind = 'ruin'`).
//
// High-Pass Granite Scree-Slope Avalanche Deflection Cairn & Wind-Bell Shrine (~11.6 m wide x
// 13.25 m tall x 12.2 m deep), designed for `alpine-peaks-v1` / `glacier-valleys-v1` passes:
//   - Grounded wedged-granite snow-splitter plinth (`y = 0.000 m`) braced by 8 angled rock-fall
//     ribs and a projecting `+z` switchback stair-ramp & shelter archway flanked by twin pass
//     lantern bollards (`maxZ > |minZ|`)
//   - Elevated tapered wind-bell drum (`primary` + `glass` storm-lantern core + `secondary`
//     vented rock-shelter niches) encircled by three horizontal bronze acoustic tori (`metal`)
//     and a central vertical XY-plane pass-sight ring
//   - Twin bilaterally symmetric `+/-x` ridge anemometer masts carrying vertical XY-plane bronze
//     chime rings (`metal`) and tied to the central drum by braced alloy struts
//   - Crowning pass-bell cupola & lightning-vane apex reaching exact `y = 13.25 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   switchback stair-ramp & shelter archway facing +z, symmetric across x = 0, CCW outward
//   triangles on closed 2-manifold solids. No colour is stored; looks come from per-model material
//   names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ALPINE_SCREE_AVALANCHE_CAIRN_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ALPINE_SCREE_AVALANCHE_CAIRN_MATERIALS`. */
export const ALPINE_SCREE_AVALANCHE_CAIRN_MATERIAL = {
  /** Wind-bell drum hull, ridge anemometer masts, and shelter archway hood. */
  primary: 0,
  /** Recessed rock-shelter niches, shadowed archway entry, and plinth sockets. */
  secondary: 1,
  /** Pass lantern bollard tips, mast strobes, and crowning lightning-vane apex. */
  accent: 2,
  /** Horizontal acoustic tori, vertical pass-sight & chime rings, and struts. */
  metal: 3,
  /** Snow-splitter cornice bands, ramp curbs, and cupola bezel collars. */
  trim: 4,
  /** Grounded granite snow-splitter plinth, rock-fall ribs, and `+z` ramp (`y = 0`). */
  stone: 5,
  /** Storm-lantern prism core, mast sight lenses, and pass lantern panes. */
  glass: 6,
} as const;

export type AlpineScreeAvalancheCairnMaterialId =
  (typeof ALPINE_SCREE_AVALANCHE_CAIRN_MATERIAL)[keyof typeof ALPINE_SCREE_AVALANCHE_CAIRN_MATERIAL];

/** Nominal bounding dimensions of the Alpine Scree Avalanche Cairn (metres). */
export const ALPINE_SCREE_AVALANCHE_CAIRN_SIZE = {
  widthM: 11.6,
  heightM: 13.25,
  depthM: 12.2,
} as const;

export interface AlpineScreeAvalancheCairnModel {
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
  readonly mat: AlpineScreeAvalancheCairnMaterialId;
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
  mat: AlpineScreeAvalancheCairnMaterialId,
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
  mat: AlpineScreeAvalancheCairnMaterialId,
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
  mat: AlpineScreeAvalancheCairnMaterialId,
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
  mat: AlpineScreeAvalancheCairnMaterialId,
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
  mat: AlpineScreeAvalancheCairnMaterialId,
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
  mat: AlpineScreeAvalancheCairnMaterialId,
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
  mat: AlpineScreeAvalancheCairnMaterialId,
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
  mat: AlpineScreeAvalancheCairnMaterialId,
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
 * Build the procedural M3/M6 Alpine Scree Avalanche Cairn (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildAlpineScreeAvalancheCairnModel(): AlpineScreeAvalancheCairnModel {
  const M = ALPINE_SCREE_AVALANCHE_CAIRN_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const octPhase = Math.PI / 8;

  // --- 1. Grounded Granite Snow-Splitter Plinth (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, 0, 4.74, 4.28, 0.64, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.62, 0, 3.96, 3.78, 0.37, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 0.97, 0, 3.68, 3.28, 0.88, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.83, 0, 3.42, 3.3, 0.34, 8, M.trim, octPhase, false);

  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 4.22, 0.33, sa * 4.22], [ca * 2.46, 3.22, sa * 2.46], 0.22, 6, M.stone);
    addBox(acc, ca * 4.22, 0.0, sa * 4.22, 0.35, 0.55, 0.35, M.secondary);
  }

  // --- 2. Projecting +z Switchback Stair-Ramp, Shelter Archway & Pass Lanterns ---
  addRampWedge(acc, 0, 1.32, 3.48, 6.86, 0.0, 1.04, 0.22, M.stone);
  for (const sx of [-1, 1] as const) {
    addRampWedge(acc, sx * 1.46, 0.16, 3.48, 6.86, 0.0, 1.36, 0.44, M.trim);
  }
  addBox(acc, 0, 0.96, 3.38, 1.22, 2.82, 0.7, M.primary);
  addBox(acc, 0, 1.06, 4.02, 0.7, 2.02, 0.18, M.secondary);
  addBox(acc, 0, 3.42, 3.72, 1.34, 0.34, 0.6, M.trim);
  addRampWedge(acc, 0, 1.36, 2.52, 4.34, 3.74, 4.4, 3.86, M.primary);
  addBox(acc, 0, 3.26, 4.18, 0.66, 0.15, 0.09, M.accent);

  for (const sx of [-1, 1] as const) {
    const bx = sx * 2.14;
    const bz = 6.28;
    addFrustum(acc, bx, 0.0, bz, 0.51, 0.41, 0.44, 6, M.stone, 0, false);
    addFrustum(acc, bx, 0.42, bz, 0.32, 0.24, 0.98, 6, M.primary, 0, false);
    addFrustum(acc, bx, 1.38, bz, 0.28, 0.22, 0.6, 6, M.glass, 0, false);
    addFrustum(acc, bx, 1.96, bz, 0.34, 0.26, 0.17, 6, M.trim, 0, false);
    addCone(acc, bx, 2.11, bz, 0.22, 0.6, 6, M.accent, 0);
  }

  addBox(acc, 0, 0.0, -4.28, 0.64, 2.96, 0.54, M.stone);
  addFrustum(acc, 0, 0.0, -4.76, 0.6, 0.35, 2.52, 6, M.secondary, 0, false);

  // --- 3. Wind-Bell Drum, Storm-Lantern Core & Acoustic Tori ---
  addFrustum(acc, 0, 2.15, 0, 2.92, 2.58, 1.8, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 3.93, 0, 2.74, 2.56, 0.38, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 4.29, 0, 2.02, 1.86, 0.47, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 4.74, 0, 1.58, 1.34, 2.62, 8, M.glass, octPhase, false);

  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + Math.PI / 6;
    addStrut(
      acc,
      [Math.cos(a) * 1.76, 4.66, Math.sin(a) * 1.76],
      [Math.cos(a) * 1.46, 7.52, Math.sin(a) * 1.46],
      0.13,
      6,
      M.primary,
    );
  }

  addHorizontalTorus(acc, 0, 5.0, 0, 2.46, 0.13, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 6.26, 0, 2.62, 0.14, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 7.54, 0, 2.18, 0.13, 24, 8, M.metal);
  addVerticalTorus(acc, 0, 6.26, 0, 2.08, 0.12, 28, 8, M.metal);

  // --- 4. Twin Symmetric +/-x Ridge Anemometer Masts ---
  for (const sx of [-1, 1] as const) {
    const wx = sx * 4.74;
    addFrustum(acc, wx, 0.0, 0, 0.8, 0.62, 1.44, 6, M.stone, 0, false);
    addFrustum(acc, wx, 1.42, 0, 0.49, 0.35, 4.56, 6, M.primary, 0, false);
    addFrustum(acc, wx, 5.96, 0, 0.55, 0.45, 0.31, 6, M.trim, 0, false);
    addFrustum(acc, wx, 6.25, 0, 0.38, 0.34, 0.6, 6, M.glass, 0, false);
    addCone(acc, wx, 6.83, 0, 0.3, 0.8, 6, M.accent, 0);
    addVerticalTorus(acc, wx, 6.54, 0, 0.9, 0.09, 20, 8, M.metal);

    addStrut(acc, [sx * 4.44, 4.16, 0], [sx * 2.46, 4.16, 0], 0.14, 6, M.primary);
    addStrut(acc, [sx * 4.46, 5.72, 0], [sx * 1.96, 7.46, 0], 0.1, 6, M.metal);
    addStrut(acc, [sx * 4.46, 2.46, 0], [sx * 2.86, 3.76, 0], 0.11, 6, M.metal);
  }

  // --- 5. Crowning Pass-Bell Cupola & Lightning-Vane Apex (`y = 7.34..13.25`) ---
  addFrustum(acc, 0, 7.34, 0, 1.7, 1.58, 0.42, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 7.74, 0, 1.42, 1.0, 1.48, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 9.2, 0, 1.14, 0.94, 0.38, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 9.56, 0, 0.76, 0.58, 1.16, 8, M.glass, octPhase, false);
  addFrustum(acc, 0, 10.7, 0, 0.82, 0.48, 0.38, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 11.06, 0, 0.43, 0.31, 0.68, 8, M.accent, octPhase, false);
  addFrustum(acc, 0, 11.72, 0, 0.23, 0.12, 0.8, 6, M.metal, 0, true);
  addCone(acc, 0, 12.5, 0, 0.16, 0.75, 6, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ALPINE_SCREE_AVALANCHE_CAIRN_MATERIALS };
}
