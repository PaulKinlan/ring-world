// Procedural M3/M6 Alpine Glacier Weather Cairn (`ModelKind = 'ruin'`).
//
// High-Altitude Stacked-Stone Meteorological Cairn & Ice-Core Barometer Spire (~11.2 m wide x
// 12.8 m tall x 11.8 m deep), designed for `alpine-glaciers-v1` exposed moraine ridges & passes:
//   - Grounded octagonal glacial-moraine plinth (`y = 0.000 m`) supporting tapered frost-carved
//     drystone cairn tiers (`stone` + `secondary` wind-baffle recesses) and a projecting `+z`
//     leeward snow-ramp & storm doorway flanked by twin ice-prism trail markers (`maxZ > |minZ|`)
//   - Elevated anemometer instrument drum (`primary` + `trim` bearing collars) housing a faceted
//     crystalline ice-core barometer (`glass`), encircled by three horizontal barometric halo
//     tori (`metal`), a central vertical XY-plane anemometer ring, and twin `+/-x` guy-anchored
//     wind-vane pylons carrying vertical vane rings
//   - Crowning lightning-arrester & auroral weather spire reaching exact `y = 12.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   leeward storm doorway & snow ramp facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ALPINE_GLACIER_WEATHER_CAIRN_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ALPINE_GLACIER_WEATHER_CAIRN_MATERIALS`. */
export const ALPINE_GLACIER_WEATHER_CAIRN_MATERIAL = {
  /** Instrument drum housing, guy-anchored wind-vane pylons, and upper cairn ribs. */
  primary: 0,
  /** Shaded storm-doorway recess, wind-baffle mortar bands, and anchor trench bases. */
  secondary: 1,
  /** Trail marker beacons, anemometer pulse nodes, and crowning weather-spire finial. */
  accent: 2,
  /** Barometric halo tori, vertical anemometer rings, and tension guy-struts. */
  metal: 3,
  /** Bearing collar bezels, storm-doorway architrave, and ramp snow-curbs. */
  trim: 4,
  /** Grounded octagonal moraine plinth, stacked drystone cairn tiers, and `+z` snow ramp. */
  stone: 5,
  /** Crystalline ice-core barometer housing, side vane lenses, and trail marker prisms. */
  glass: 6,
} as const;

export type AlpineGlacierWeatherCairnMaterialId =
  (typeof ALPINE_GLACIER_WEATHER_CAIRN_MATERIAL)[keyof typeof ALPINE_GLACIER_WEATHER_CAIRN_MATERIAL];

/** Nominal bounding dimensions of the Alpine Glacier Weather Cairn (metres). */
export const ALPINE_GLACIER_WEATHER_CAIRN_SIZE = {
  widthM: 11.2,
  heightM: 12.8,
  depthM: 11.8,
} as const;

export interface AlpineGlacierWeatherCairnModel {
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
  readonly mat: AlpineGlacierWeatherCairnMaterialId;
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
  mat: AlpineGlacierWeatherCairnMaterialId,
  uvA: Vec2 = [0, 0],
  uvB: Vec2 = [1, 0],
  uvC: Vec2 = [1, 1],
  uvD: Vec2 = [0, 1],
): void {
  tris.push({ a, b, c, uvA, uvB, uvC, mat }, { a, b: c, c: d, uvA, uvB: uvC, uvC: uvD, mat });
}

/** Closed axis-aligned box with outward CCW winding (`y0` to `y0 + hy`). */
function addBox(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: AlpineGlacierWeatherCairnMaterialId,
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

/** Closed sloped ramp wedge grounded on `yBase`, descending from `h0` at `z0` to `h1` at `z1`. */
function addRampWedge(
  acc: MeshAcc,
  cx: number,
  hx: number,
  z0: number,
  z1: number,
  yBase: number,
  h0: number,
  h1: number,
  mat: AlpineGlacierWeatherCairnMaterialId,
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
  mat: AlpineGlacierWeatherCairnMaterialId,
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
  mat: AlpineGlacierWeatherCairnMaterialId,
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
  mat: AlpineGlacierWeatherCairnMaterialId,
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

/** Closed vertical torus in the XY plane facing `+z`, centred at `(cx, cy, cz)`. */
function addVerticalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: AlpineGlacierWeatherCairnMaterialId,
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

/** Closed 3D structural strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: AlpineGlacierWeatherCairnMaterialId,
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
 * Build the procedural M3/M6 Alpine Glacier Weather Cairn (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildAlpineGlacierWeatherCairnModel(): AlpineGlacierWeatherCairnModel {
  const M = ALPINE_GLACIER_WEATHER_CAIRN_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const octPhase = Math.PI / 8;

  // --- 1. Grounded Octagonal Glacial-Moraine Plinth & Stacked Drystone Cairn Tiers ---
  addFrustum(acc, 0, 0.0, 0, 4.75, 4.35, 0.62, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.6, 0, 4.05, 3.9, 0.36, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 0.94, 0, 3.85, 3.35, 0.72, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.64, 0, 3.2, 2.75, 1.02, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 2.64, 0, 2.6, 2.52, 0.36, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 2.98, 0, 2.55, 2.15, 1.18, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 4.14, 0, 2.28, 2.02, 0.42, 8, M.trim, octPhase, false);

  // 8 radial moraine ice-breaker buttress fins anchored on `y = 0.00`
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 4.25, 0.35, sa * 4.25], [ca * 2.45, 3.35, sa * 2.45], 0.22, 6, M.stone);
    addBox(acc, ca * 4.25, 0.0, sa * 4.25, 0.36, 0.56, 0.36, M.secondary);
  }

  // --- 2. Projecting +z Leeward Storm Doorway, Snow Ramp & Twin Ice-Prism Markers ---
  addRampWedge(acc, 0, 1.3, 3.6, 6.75, 0.0, 0.95, 0.22, M.stone);
  for (const sx of [-1, 1] as const) {
    addRampWedge(acc, sx * 1.44, 0.16, 3.6, 6.75, 0.0, 1.28, 0.46, M.trim);
  }
  addBox(acc, 0, 0.92, 3.35, 1.22, 2.8, 0.72, M.stone);
  addBox(acc, 0, 1.0, 4.02, 0.72, 2.1, 0.18, M.secondary);
  addBox(acc, 0, 3.28, 3.72, 1.36, 0.36, 0.62, M.trim);
  for (const sx of [-1, 1] as const) {
    addBox(acc, sx * 0.95, 0.96, 4.1, 0.16, 2.18, 0.17, M.trim);
  }
  addRampWedge(acc, 0, 1.4, 2.55, 4.35, 3.62, 4.3, 3.72, M.primary);
  addBox(acc, 0, 3.14, 4.22, 0.68, 0.16, 0.09, M.accent);

  // Twin ice-prism trail markers flanking the ramp foot (`x = +/-2.15, z = 6.20`)
  for (const sx of [-1, 1] as const) {
    const mx = sx * 2.15;
    const mz = 6.2;
    addFrustum(acc, mx, 0.0, mz, 0.56, 0.46, 0.45, 6, M.stone, 0, false);
    addFrustum(acc, mx, 0.44, mz, 0.36, 0.28, 1.02, 6, M.primary, 0, false);
    addFrustum(acc, mx, 1.44, mz, 0.32, 0.26, 0.62, 6, M.glass, 0, false);
    addFrustum(acc, mx, 2.04, mz, 0.38, 0.32, 0.18, 6, M.trim, 0, false);
    addCone(acc, mx, 2.2, mz, 0.26, 0.65, 6, M.accent, 0);
  }

  // Rear `-z` wind-splitter prow (kept shorter than `+z` ramp so `maxZ > |minZ|` cleanly)
  addBox(acc, 0, 0.0, -4.35, 0.62, 3.1, 0.6, M.stone);
  addFrustum(acc, 0, 0.0, -4.85, 0.72, 0.38, 2.6, 4, M.secondary, Math.PI / 4, false);

  // --- 3. Elevated Instrument Drum, Ice-Core Barometer & Barometric Halo Tori ---
  addFrustum(acc, 0, 4.54, 0, 1.9, 1.68, 0.82, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 5.34, 0, 1.52, 1.52, 0.42, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 5.74, 0, 1.38, 1.18, 2.22, 8, M.glass, octPhase, false);

  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    addStrut(
      acc,
      [Math.cos(a) * 1.5, 5.35, Math.sin(a) * 1.5],
      [Math.cos(a) * 1.32, 8.2, Math.sin(a) * 1.32],
      0.12,
      6,
      M.primary,
    );
  }

  addFrustum(acc, 0, 7.94, 0, 1.55, 1.62, 0.44, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 8.36, 0, 1.48, 0.96, 0.8, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 9.14, 0, 1.05, 0.88, 0.42, 8, M.trim, octPhase, false);

  // Three horizontal barometric halo tori + central vertical anemometer ring (`metal`)
  addHorizontalTorus(acc, 0, 5.55, 0, 2.38, 0.13, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 6.85, 0, 2.65, 0.14, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 8.25, 0, 2.15, 0.12, 24, 8, M.metal);
  addVerticalTorus(acc, 0, 6.85, 0, 2.12, 0.12, 28, 8, M.metal);

  // --- 4. Twin Symmetric +/-x Guy-Anchored Wind-Vane Pylons ---
  for (const sx of [-1, 1] as const) {
    const px = sx * 4.85;
    addFrustum(acc, px, 0.0, 0, 0.78, 0.6, 1.4, 6, M.stone, 0, false);
    addFrustum(acc, px, 1.38, 0, 0.42, 0.28, 4.28, 6, M.primary, 0, true);
    addFrustum(acc, px, 5.64, 0, 0.44, 0.38, 0.32, 6, M.trim, 0, false);
    addFrustum(acc, px, 5.94, 0, 0.34, 0.34, 0.62, 6, M.glass, 0, false);
    addCone(acc, px, 6.54, 0, 0.3, 0.82, 6, M.accent, 0);
    addVerticalTorus(acc, px, 6.25, 0, 0.92, 0.09, 20, 8, M.metal);

    // Separated guy-struts tying the side pylon to the central cairn
    addStrut(acc, [sx * 4.65, 4.75, 0], [sx * 2.02, 5.45, 0], 0.09, 6, M.metal);
    addStrut(acc, [sx * 4.65, 2.85, 0], [sx * 2.42, 4.15, 0], 0.1, 6, M.primary);
    addStrut(acc, [sx * 4.65, 5.55, 0], [sx * 1.42, 8.15, 0], 0.08, 6, M.metal);
  }

  // --- 5. Crowning Lightning-Arrester & Auroral Weather Spire (`y = 9.54..12.80`) ---
  addFrustum(acc, 0, 9.54, 0, 0.72, 0.56, 0.92, 8, M.glass, octPhase, false);
  addFrustum(acc, 0, 10.44, 0, 0.78, 0.52, 0.32, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 10.74, 0, 0.44, 0.34, 0.62, 8, M.accent, octPhase, false);
  addFrustum(acc, 0, 11.34, 0, 0.24, 0.12, 0.82, 6, M.metal, 0, true);
  addCone(acc, 0, 12.14, 0, 0.16, 0.66, 6, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ALPINE_GLACIER_WEATHER_CAIRN_MATERIALS };
}
