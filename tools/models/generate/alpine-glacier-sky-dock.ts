// Procedural M3/M6 Alpine Glacier Sky Dock (`ModelKind = 'station'`).
//
// High-ridge alpine aerostat & glider sky-dock station (~16.0 m wide x 19.6 m tall x 16.8 m deep):
//   - Anchored hexagonal ridge-stone base grounded at `y = 0` with projecting `+z` twin cantilevered
//     glider launch-deck ramps & beacon bollards (`maxZ > |minZ|`)
//   - Bilaterally symmetric `+/-x` outer aerostat mooring towers braced by diagonal guy-struts
//   - Panoramic glazed alpine flight-control rotunda (`glass` + `primary`) & meteorological spire reaching `y = 19.60 m`
//
// Coordinate frame: metres, right-handed, +y up, grounded at y = 0, facing +z, symmetric across x = 0.
import type { SourceMesh } from '@arcward/core';

export const ALPINE_GLACIER_SKY_DOCK_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

export const ALPINE_GLACIER_SKY_DOCK_MATERIAL = {
  primary: 0,
  secondary: 1,
  accent: 2,
  metal: 3,
  trim: 4,
  stone: 5,
  glass: 6,
} as const;

export type AlpineGlacierSkyDockMaterialId =
  (typeof ALPINE_GLACIER_SKY_DOCK_MATERIAL)[keyof typeof ALPINE_GLACIER_SKY_DOCK_MATERIAL];

export const ALPINE_GLACIER_SKY_DOCK_SIZE = {
  widthM: 16.0,
  heightM: 19.6,
  depthM: 16.8,
} as const;

export interface AlpineGlacierSkyDockModel {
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
  readonly mat: AlpineGlacierSkyDockMaterialId;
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
      for (const vi of [tri.a, tri.b, tri.c]) {
        accum[vi * 3] = (accum[vi * 3] ?? 0) + fn[0];
        accum[vi * 3 + 1] = (accum[vi * 3 + 1] ?? 0) + fn[1];
        accum[vi * 3 + 2] = (accum[vi * 3 + 2] ?? 0) + fn[2];
      }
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
  mat: AlpineGlacierSkyDockMaterialId,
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
  mat: AlpineGlacierSkyDockMaterialId,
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

function addFrustum(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r0: number,
  r1: number,
  height: number,
  sides: number,
  mat: AlpineGlacierSkyDockMaterialId,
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
  mat: AlpineGlacierSkyDockMaterialId,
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
  mat: AlpineGlacierSkyDockMaterialId,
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
      addQuad(
        tris,
        i * minorSegs + j,
        i * minorSegs + nj,
        ni * minorSegs + nj,
        ni * minorSegs + j,
        mat,
        [u0, v0],
        [u0, v1],
        [u1, v1],
        [u1, v0],
      );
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
  mat: AlpineGlacierSkyDockMaterialId,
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
    const q = add3(p0, add3(scale3(u, Math.cos(a) * radius), scale3(v, Math.sin(a) * radius)));
    verts.push(pt(q[0], q[1], q[2]));
  }
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    const q = add3(p1, add3(scale3(u, Math.cos(a) * radius), scale3(v, Math.sin(a) * radius)));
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

/** Build the procedural M3/M6 Alpine Glacier Sky Dock (`ModelKind = 'station'`). */
export function buildAlpineGlacierSkyDockModel(): AlpineGlacierSkyDockModel {
  const M = ALPINE_GLACIER_SKY_DOCK_MATERIAL;
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  // 1. Anchored ridge-stone foundation grounded at y = 0.
  addFrustum(acc, 0, 0, 0, 5.85, 5.35, 1.35, 6, M.stone, 0, false);
  addFrustum(acc, 0, 1.35, 0, 4.75, 4.35, 2.25, 6, M.secondary, 0, false);
  addFrustum(acc, 0, 3.6, 0, 4.25, 4.15, 2.45, 6, M.primary, 0, false);
  addFrustum(acc, 0, 6.05, 0, 3.85, 3.78, 1.35, 12, M.glass, 0, true);
  addFrustum(acc, 0, 7.4, 0, 4.45, 3.65, 0.95, 6, M.trim, 0, false);

  // 2. Projecting +z glider launch-deck platform & beacon pylons (maxZ > |minZ|).
  addBox(acc, 0, 0, 6.15, 2.65, 1.15, 2.35, M.stone);
  addBox(acc, 0, 3.4, 6.75, 2.95, 0.45, 2.55, M.metal);
  addBox(acc, 0, 3.85, 6.95, 1.45, 0.16, 2.15, M.accent);
  for (const sx of [-1, 1]) {
    addStrut(acc, [sx * 2.25, 1.1, 7.25], [sx * 2.45, 3.45, 8.2], 0.2, 6, M.metal);
    addBox(acc, sx * 2.55, 3.85, 8.95, 0.32, 2.15, 0.32, M.primary);
    addCone(acc, sx * 2.55, 6.0, 8.95, 0.3, 0.55, 6, M.accent, 0);
  }

  // 3. Bilaterally symmetric +/-x outer aerostat mooring towers & cross-braces.
  for (const sx of [-1, 1]) {
    const mx = sx * 7.05;
    addFrustum(acc, mx, 0, 0, 1.3, 0.96, 8.85, 6, M.stone, 0, false);
    addFrustum(acc, mx, 8.85, 0, 0.98, 0.68, 0.85, 6, M.trim, 0, false);
    addHorizontalTorus(acc, mx, 10.6, 0, 1.15, 0.11, 18, 8, M.metal);
    addCone(acc, mx, 9.7, 0, 0.62, 2.1, 6, M.accent, 0);
    addStrut(acc, [mx, 8.8, 0], [sx * 3.55, 11.4, 0], 0.16, 6, M.metal);
    addStrut(acc, [mx, 4.2, 0], [sx * 4.15, 5.2, 0], 0.18, 6, M.metal);
  }

  // 4. Upper alpine flight-control cupola & meteorological transponder spire reaching y = 19.60 m.
  addFrustum(acc, 0, 8.35, 0, 3.15, 2.55, 2.35, 6, M.secondary, 0, false);
  addHorizontalTorus(acc, 0, 9.8, 0, 3.45, 0.16, 24, 8, M.metal);
  addFrustum(acc, 0, 10.7, 0, 2.15, 1.75, 1.75, 12, M.glass, 0, true);
  addFrustum(acc, 0, 12.45, 0, 1.95, 1.05, 0.95, 6, M.trim, 0, false);
  addFrustum(acc, 0, 13.4, 0, 0.54, 0.28, 4.65, 8, M.metal, 0, false);
  addHorizontalTorus(acc, 0, 15.8, 0, 1.25, 0.1, 20, 8, M.accent);
  addCone(acc, 0, 18.05, 0, 0.44, 1.55, 8, M.accent, 0);

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: ALPINE_GLACIER_SKY_DOCK_MATERIALS,
  };
}

export default buildAlpineGlacierSkyDockModel;
