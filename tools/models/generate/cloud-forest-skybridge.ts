// Procedural M3/M5 Elevated Montane Canopy Skybridge Station (`ModelKind = 'station'`).
//
// M3/M5 Cloud-Forest Canopy Skybridge Station (~14.2 m wide x 12.6 m tall x 12.8 m deep),
// designed for `cloud-forest-v1` montane ridge & mist-canopy crossings:
//   - Twin bilaterally symmetric 3-tier stepped stone viaduct piers (`+/-x`) grounded flush on
//     `y = 0.000 m`, with projecting `+z` trail-head approach stairs and twin fog-beacon bollards
//     (`maxZ > |minZ|`), crowned by vertical circular mist-vane collector rings
//   - Elevated timber-and-composite skybridge span (`y = 5.45 m`) suspended by twin overhead
//     parabolic alloy suspension arches with staggered chords and vertical hanger cables, braced
//     below by twin parabolic compression arches
//   - Central glazed mist-catcher observatory pavilion perched mid-span with a projecting `+z`
//     viewing balcony, vaulted alloy dew-collector dome, triple circular mist-condenser halo tori,
//     and cloud-beacon spire finial reaching exact `y = 12.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   trail approach stairs & mid-span viewing balcony facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CLOUD_FOREST_SKYBRIDGE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CLOUD_FOREST_SKYBRIDGE_MATERIALS`. */
export const CLOUD_FOREST_SKYBRIDGE_MATERIAL = {
  /** Elevated skybridge timber deck, pier watch-housings, and central pavilion cornice base. */
  primary: 0,
  /** Recessed structural under-deck girder, pavilion soffits, and dark louver vents. */
  secondary: 1,
  /** Trailhead fog-beacon bollards, balcony marker strip, and central cloud-beacon spire. */
  accent: 2,
  /** Parabolic alloy suspension & compression arches, hanger cables, dome, and condenser tori. */
  metal: 3,
  /** Skybridge guardrails, pier capitals, stair edging, and pavilion timber eaves. */
  trim: 4,
  /** Grounded twin 3-tier stepped stone viaduct piers and `+z` mountain trail stairs (`y = 0`). */
  stone: 5,
  /** Central mist-catcher pavilion panoramic glazing, cupola skylight, and pier watch-glass. */
  glass: 6,
} as const;

export type CloudForestSkybridgeMaterialId =
  (typeof CLOUD_FOREST_SKYBRIDGE_MATERIAL)[keyof typeof CLOUD_FOREST_SKYBRIDGE_MATERIAL];

/** Nominal bounding dimensions of the Cloud-Forest Skybridge Station (metres). */
export const CLOUD_FOREST_SKYBRIDGE_SIZE = {
  widthM: 14.2,
  heightM: 12.6,
  depthM: 12.8,
} as const;

export interface CloudForestSkybridgeModel {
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
  readonly mat: CloudForestSkybridgeMaterialId;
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
  mat: CloudForestSkybridgeMaterialId,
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
  mat: CloudForestSkybridgeMaterialId,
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
  mat: CloudForestSkybridgeMaterialId,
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
  mat: CloudForestSkybridgeMaterialId,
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
  mat: CloudForestSkybridgeMaterialId,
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
  mat: CloudForestSkybridgeMaterialId,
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

/** Closed vertical torus in the XY plane centred at `(cx, cy, cz)`. */
function addVerticalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: CloudForestSkybridgeMaterialId,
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

/** Closed 3D structural arch segment/cable between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: CloudForestSkybridgeMaterialId,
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
 * Build the procedural M3/M5 Cloud-Forest Canopy Skybridge Station (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildCloudForestSkybridgeModel(): CloudForestSkybridgeModel {
  const M = CLOUD_FOREST_SKYBRIDGE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Twin bilaterally symmetric 3-tier stepped stone viaduct piers (`+/-x`, `y = 0.000 m`) ---
  for (const sign of [-1, 1] as const) {
    const px = sign * 5.25;
    // 3-tier grounded stepped stone viaduct pier foundation
    addBox(acc, px, 0.0, 0.0, 1.85, 1.25, 2.85, M.stone);
    addBox(acc, px, 1.22, 0.0, 1.56, 1.95, 2.42, M.stone);
    addBox(acc, px, 3.14, 0.0, 1.32, 2.28, 2.08, M.primary);
    addBox(acc, px, 5.38, 0.0, 1.48, 0.28, 2.24, M.trim);

    // Projecting `+z` mountain trail approach landing, steps & fog-beacon bollards (`maxZ > |minZ|`)
    addBox(acc, px, 0.0, 3.35, 1.35, 1.25, 0.95, M.stone);
    for (let s = 0; s < 4; s++) {
      const sh = 0.28 * (4 - s);
      const sz = 4.25 + s * 0.36;
      addBox(acc, px, 0.0, sz, 1.05, sh, 0.22, M.stone);
    }
    addBox(acc, px, 0.0, 5.75, 0.26, 1.12, 0.26, M.trim);
    addBox(acc, px, 1.1, 5.75, 0.18, 0.44, 0.18, M.accent);

    // Pier watch-tower portal housing rising above the skybridge deck + mist-vane collector halo
    addBox(acc, px, 5.64, 0.0, 1.16, 2.55, 1.56, M.primary);
    addBox(acc, px, 6.25, 1.52, 0.72, 1.28, 0.12, M.glass);
    addBox(acc, px, 6.25, -1.52, 0.72, 1.28, 0.12, M.glass);
    addBox(acc, px, 8.16, 0.0, 1.28, 0.24, 1.68, M.trim);
    addFrustum(acc, px, 8.38, 0.0, 0.56, 0.26, 0.96, 8, M.metal, 0, true);
    addVerticalTorus(acc, px, 9.75, 0.0, 0.92, 0.09, 22, 8, M.metal);
    addCone(acc, px, 10.62, 0.0, 0.14, 0.72, 8, M.accent, 0);
  }

  // --- 2. Elevated skybridge deck, twin overhead parabolic arches & under-deck compression arches ---
  addBox(acc, 0, 5.42, 0.0, 4.45, 0.28, 1.56, M.primary);
  addBox(acc, 0, 5.06, 0.0, 4.35, 0.38, 1.22, M.secondary);
  for (const zSign of [-1, 1] as const) {
    addBox(acc, 0, 5.68, zSign * 1.46, 4.35, 0.88, 0.09, M.trim);
  }

  // Twin overhead parabolic alloy suspension arches + under-deck compression arches (`x = -4.65..+4.65 m`)
  const archN = 10;
  const spanHalf = 4.65;
  for (let i = 0; i < archN; i++) {
    const t0 = i / archN;
    const t1 = (i + 1) / archN;
    const x0 = -spanHalf + t0 * (2 * spanHalf);
    const x1 = -spanHalf + t1 * (2 * spanHalf);
    // Subtle per-segment z stagger (`+/-0.025 m`) so adjacent arch chords never share vertices
    const zStag = i % 2 === 0 ? -0.025 : 0.025;
    const u0 = 2 * t0 - 1;
    const u1 = 2 * t1 - 1;
    const yOver0 = 5.65 + 4.15 * (1 - u0 * u0);
    const yOver1 = 5.65 + 4.15 * (1 - u1 * u1);
    const yUnder0 = 2.45 + 2.75 * (1 - u0 * u0);
    const yUnder1 = 2.45 + 2.75 * (1 - u1 * u1);

    for (const zSign of [-1, 1] as const) {
      addStrut(
        acc,
        [x0, yOver0, zSign * 1.48 + zStag],
        [x1, yOver1, zSign * 1.48 + zStag],
        0.16,
        8,
        M.metal,
      );
      addStrut(
        acc,
        [x0, yUnder0, zSign * 1.32 - zStag],
        [x1, yUnder1, zSign * 1.32 - zStag],
        0.14,
        8,
        M.metal,
      );
      // Vertical suspension hanger cable from overhead arch down to bridge deck rail
      if (i > 0 && i < archN && Math.abs(x0) > 1.9) {
        addStrut(
          acc,
          [x0, yOver0 - 0.12, zSign * 1.44],
          [x0, 5.72, zSign * 1.44],
          0.06,
          6,
          M.metal,
        );
      }
    }
  }

  // --- 3. Central glazed mist-catcher pavilion, +z viewing balcony & dew-collector cupola (`y = 12.60 m`) ---
  // Projecting `+z` cantilevered canopy viewing balcony (`maxZ > |minZ|`)
  addBox(acc, 0, 5.42, 2.35, 1.85, 0.28, 1.05, M.primary);
  addBox(acc, 0, 5.68, 3.32, 1.85, 0.88, 0.1, M.trim);
  addBox(acc, 0, 5.56, 3.44, 1.32, 0.14, 0.08, M.accent);

  // Central octagonal glazed mist-catcher conservatory drum perched mid-span
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 5.66, 0.0, 2.38, 2.32, 0.42, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 6.06, 0.0, 2.18, 2.18, 2.05, 16, M.glass, 0, true);
  addFrustum(acc, 0, 8.08, 0.0, 2.52, 2.44, 0.26, 16, M.trim, 0, false);

  // Vaulted alloy dew-collector dome + triple circular mist-condenser halo tori
  addDome(acc, 0, 8.32, 0.0, 2.26, 2.22, 24, 8, M.metal);
  addHorizontalTorus(acc, 0, 8.42, 0.0, 2.48, 0.12, 34, 10, M.metal);
  addHorizontalTorus(acc, 0, 9.52, 0.0, 1.98, 0.1, 32, 10, M.metal);
  addHorizontalTorus(acc, 0, 10.48, 0.0, 1.24, 0.1, 28, 10, M.trim);

  // Glazed upper mist-collector lantern & glowing cloud-beacon spire reaching exact `y = 12.60 m`
  addFrustum(acc, 0, 10.44, 0.0, 0.82, 0.64, 0.68, 10, M.glass, 0, true);
  addFrustum(acc, 0, 11.1, 0.0, 0.72, 0.36, 0.56, 10, M.metal, 0, true);
  addCone(acc, 0, 11.64, 0.0, 0.18, 0.96, 8, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: CLOUD_FOREST_SKYBRIDGE_MATERIALS };
}
