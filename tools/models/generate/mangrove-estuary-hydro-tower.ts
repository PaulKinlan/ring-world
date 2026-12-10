// Procedural M3/M6 Mangrove Estuary Hydro Tower (`ModelKind = 'station'`).
//
// Stilted Brackish-Water Desalination & Tidal-Flow Monitoring Station (~15.8 m wide x 16.2 m
// tall x 16.6 m deep), designed for `mangrove-deltas-v1` / `coastal-estuaries-v1` tidal flats:
//   - Grounded octagonal silt-anchor caisson foundation (`y = 0.000 m`) with 8 mangrove-root
//     stilt struts and a projecting `+z` planked skiff ramp & intake dock flanked by twin
//     channel marker pilings (`maxZ > |minZ|`)
//   - Elevated pressurized osmosis filter drum (`primary` + `glass` water-clarity gallery +
//     `trim` gangway cornices), encircled by triple horizontal copper desalination manifold tori
//     (`metal`) and a vertical XY-plane tidal surge balance ring
//   - Twin bilaterally symmetric `+/-x` silt-settling standpipe towers carrying stacked vertical
//     XY-plane aeration rings (`metal`) and sight glasses (`glass`), linked by elevated catwalks
//   - Upper hydro-control cupola, green-amber channel beacon chamber, and anemometer spire
//     reaching exact `y = 16.20 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   planked skiff ramp & intake dock facing +z, symmetric across x = 0, CCW outward triangles
//   on closed 2-manifold solids. No colour is stored; looks come from per-model material names
//   and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const MANGROVE_ESTUARY_HYDRO_TOWER_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `MANGROVE_ESTUARY_HYDRO_TOWER_MATERIALS`. */
export const MANGROVE_ESTUARY_HYDRO_TOWER_MATERIAL = {
  /** Osmosis filter drum, twin standpipe towers, and hydro-control cupola. */
  primary: 0,
  /** Recessed sluice intakes, caisson tide-line skirts, and shaded dock bulkhead. */
  secondary: 1,
  /** Channel piling beacons, standpipe gauge finials, and crowning beacon apex. */
  accent: 2,
  /** Desalination manifold tori, aeration rings, surge balance hoop, and stilt struts. */
  metal: 3,
  /** Gangway cornices, skiff ramp curbing, and cupola deck collars. */
  trim: 4,
  /** Grounded silt-anchor caisson foundation, stilt pads, and `+z` skiff ramp (`y = 0`). */
  stone: 5,
  /** Water-clarity gallery clerestory, standpipe sight glasses, and channel lantern chamber. */
  glass: 6,
} as const;

export type MangroveEstuaryHydroTowerMaterialId =
  (typeof MANGROVE_ESTUARY_HYDRO_TOWER_MATERIAL)[keyof typeof MANGROVE_ESTUARY_HYDRO_TOWER_MATERIAL];

/** Nominal bounding dimensions of the Mangrove Estuary Hydro Tower (metres). */
export const MANGROVE_ESTUARY_HYDRO_TOWER_SIZE = {
  widthM: 15.8,
  heightM: 16.2,
  depthM: 16.6,
} as const;

export interface MangroveEstuaryHydroTowerModel {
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
  readonly mat: MangroveEstuaryHydroTowerMaterialId;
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
  mat: MangroveEstuaryHydroTowerMaterialId,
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
  mat: MangroveEstuaryHydroTowerMaterialId,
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
  mat: MangroveEstuaryHydroTowerMaterialId,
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
  mat: MangroveEstuaryHydroTowerMaterialId,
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
  mat: MangroveEstuaryHydroTowerMaterialId,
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
  mat: MangroveEstuaryHydroTowerMaterialId,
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
  mat: MangroveEstuaryHydroTowerMaterialId,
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
  mat: MangroveEstuaryHydroTowerMaterialId,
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
 * Build the procedural M3/M6 Mangrove Estuary Hydro Tower (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildMangroveEstuaryHydroTowerModel(): MangroveEstuaryHydroTowerModel {
  const M = MANGROVE_ESTUARY_HYDRO_TOWER_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const octPhase = Math.PI / 8;

  // --- 1. Grounded Octagonal Silt-Anchor Caisson Foundation (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, 0, 6.24, 5.7, 0.88, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.84, 0, 5.44, 5.16, 0.48, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 1.28, 0, 5.02, 4.6, 1.06, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 2.32, 0, 4.78, 4.58, 0.42, 8, M.trim, octPhase, false);

  // 8 mangrove-root stilt struts grounded at `y = 0`
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 5.64, 0.44, sa * 5.64], [ca * 3.52, 4.3, sa * 3.52], 0.28, 6, M.metal);
    addBox(acc, ca * 5.64, 0.0, sa * 5.64, 0.46, 0.74, 0.46, M.secondary);
  }

  // --- 2. Projecting +z Planked Skiff Ramp & Channel Marker Pilings ---
  addRampWedge(acc, 0, 1.72, 4.64, 9.54, 0.0, 1.4, 0.26, M.stone);
  for (const sx of [-1, 1] as const) {
    // 0.02 m overlap with main ramp (`1.72 + 0.20 - 0.02 = 1.90`) for watertight topology
    addRampWedge(acc, sx * 1.9, 0.2, 4.64, 9.54, 0.0, 1.78, 0.56, M.trim);
  }
  addBox(acc, 0, 1.28, 4.7, 1.62, 3.48, 1.04, M.primary);
  addBox(acc, 0, 1.44, 5.68, 0.98, 2.54, 0.22, M.secondary);
  addBox(acc, 0, 4.26, 5.16, 1.82, 0.42, 0.92, M.trim);
  addRampWedge(acc, 0, 1.84, 3.56, 5.94, 4.64, 5.42, 4.78, M.stone);
  addBox(acc, 0, 4.06, 5.82, 0.94, 0.18, 0.1, M.accent);

  // Twin channel marker pilings flanking the ramp foot (`x = +/-2.84, z = 8.84`)
  for (const sx of [-1, 1] as const) {
    const bx = sx * 2.84;
    const bz = 8.84;
    addFrustum(acc, bx, 0.0, bz, 0.68, 0.56, 0.58, 6, M.stone, 0, false);
    addFrustum(acc, bx, 0.56, bz, 0.46, 0.36, 1.3, 6, M.primary, 0, false);
    addFrustum(acc, bx, 1.84, bz, 0.4, 0.34, 0.72, 6, M.glass, 0, false);
    addFrustum(acc, bx, 2.54, bz, 0.48, 0.38, 0.22, 6, M.trim, 0, false);
    addCone(acc, bx, 2.74, bz, 0.3, 0.78, 6, M.accent, 0);
  }

  // Rear `-z` tidal sluice outfall (shorter than `+z` ramp so `maxZ > |minZ|`)
  addBox(acc, 0, 0.0, -5.84, 0.96, 3.88, 0.78, M.stone);
  addFrustum(acc, 0, 0.0, -6.36, 0.78, 0.5, 3.28, 6, M.secondary, 0, false);

  // --- 3. Pressurized Osmosis Filter Drum & Desalination Manifold Tori ---
  addFrustum(acc, 0, 2.72, 0, 4.04, 3.64, 2.28, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 4.98, 0, 3.8, 3.6, 0.48, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 5.44, 0, 3.04, 2.8, 0.6, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 6.02, 0, 2.46, 2.08, 3.18, 8, M.glass, octPhase, false);

  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    addStrut(
      acc,
      [Math.cos(a) * 2.66, 5.92, Math.sin(a) * 2.66],
      [Math.cos(a) * 2.24, 9.36, Math.sin(a) * 2.24],
      0.15,
      6,
      M.primary,
    );
  }

  // Triple horizontal copper desalination manifold tori + vertical surge balance ring
  addHorizontalTorus(acc, 0, 6.26, 0, 3.54, 0.16, 32, 8, M.metal);
  addHorizontalTorus(acc, 0, 7.72, 0, 3.84, 0.17, 32, 8, M.metal);
  addHorizontalTorus(acc, 0, 9.38, 0, 3.16, 0.15, 28, 8, M.metal);
  addVerticalTorus(acc, 0, 7.72, 0, 3.0, 0.14, 32, 8, M.metal);

  // --- 4. Twin Symmetric +/-x Silt-Settling Standpipe Towers ---
  for (const sx of [-1, 1] as const) {
    const tx = sx * 6.52;
    addFrustum(acc, tx, 0.0, 0, 1.04, 0.84, 1.88, 6, M.stone, 0, false);
    addFrustum(acc, tx, 1.86, 0, 0.68, 0.52, 5.7, 6, M.primary, 0, false);
    addFrustum(acc, tx, 7.54, 0, 0.78, 0.64, 0.42, 6, M.trim, 0, false);
    addFrustum(acc, tx, 7.94, 0, 0.56, 0.48, 0.86, 6, M.glass, 0, false);
    addCone(acc, tx, 8.78, 0, 0.42, 1.06, 6, M.accent, 0);

    // Stacked vertical XY-plane aeration rings
    addVerticalTorus(acc, tx, 5.3, 0, 1.24, 0.11, 24, 8, M.metal);
    addVerticalTorus(acc, tx, 8.22, 0, 1.14, 0.1, 24, 8, M.metal);

    // Elevated catwalk tie-struts with separated endpoints
    addStrut(acc, [sx * 6.1, 5.02, 0], [sx * 3.44, 5.02, 0], 0.16, 6, M.primary);
    addStrut(acc, [sx * 6.12, 7.04, 0], [sx * 2.84, 9.26, 0], 0.12, 6, M.metal);
    addStrut(acc, [sx * 6.12, 3.2, 0], [sx * 4.0, 4.72, 0], 0.13, 6, M.metal);
  }

  // --- 5. Hydro-Control Cupola, Channel Beacon & Anemometer Spire (`y = 9.18..16.20`) ---
  addFrustum(acc, 0, 9.18, 0, 2.54, 2.3, 0.52, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 9.68, 0, 2.06, 1.46, 1.74, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 11.4, 0, 1.6, 1.36, 0.44, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 11.82, 0, 1.12, 0.88, 1.4, 8, M.glass, octPhase, false);
  addFrustum(acc, 0, 13.2, 0, 1.22, 0.74, 0.46, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 13.64, 0, 0.58, 0.42, 0.82, 8, M.accent, octPhase, false);
  addFrustum(acc, 0, 14.44, 0, 0.3, 0.14, 0.96, 6, M.metal, 0, true);
  addCone(acc, 0, 15.38, 0, 0.22, 0.82, 6, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: MANGROVE_ESTUARY_HYDRO_TOWER_MATERIALS };
}
