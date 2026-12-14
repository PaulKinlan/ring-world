// Procedural M4 Shared Wayfinder Cairn generator (`ModelKind = 'prop'`).
//
// M4 Shared Worlds `/w/` Explorer's Wayfinder Cairn & Lantern (~1.80 m wide x 2.85 m tall x
// 2.10 m deep): a trailside stone beacon left by ring travelers to mark routes, campsites, and
// vista turns across shared worlds:
//   - Grounded 5-tier stacked chiseled basalt slab cairn (`y = 0.000..1.76 m`) with dark recessed
//     shim beds and a projecting `+z` directional threshold plinth & trail-pointer wedge
//     (`maxZ > |minZ|`)
//   - 4 angled bronze survey rods anchored in stone socket collars around the cairn perimeter,
//     cinched by a horizontal bronze survey binding ring torus at `y = 1.08 m`
//   - Carved `+z` wayfinding inscription tablet with bronze bezel & illuminated chevron signal bar
//   - Faceted translucent `glass` star-lantern crown (`y = 1.98..2.54 m`) framed by 4 corner
//     bronze-trimmed cage ribs, housing a warm glowing bipyramidal star-lantern heart and crowned
//     by a zenith compass finial reaching exact `y = 2.85 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   wayfinding tablet & directional trail pointer facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const SHARED_WAYFINDER_CAIRN_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `SHARED_WAYFINDER_CAIRN_MATERIALS`. */
export const SHARED_WAYFINDER_CAIRN_MATERIAL = {
  /** Carved `+z` wayfinding tablet plate and upper lantern canopy cap. */
  primary: 0,
  /** Dark recessed basalt shim beds between cairn tiers and lantern cradle collar. */
  secondary: 1,
  /** Suspended bipyramidal star-lantern heart, `+z` trail chevron bar, and zenith finial tip. */
  accent: 2,
  /** 4 angled bronze survey rods, horizontal binding ring torus, and lantern suspension collar. */
  metal: 3,
  /** Carved tablet compass bezel, lantern cage stanchions, and upper stone cornice ring. */
  trim: 4,
  /** Grounded 5-tier stacked chiseled basalt cairn slabs, rod footings, and `+z` pointer plinth. */
  stone: 5,
  /** Faceted translucent crystal star-lantern glass drum and upper prism lens dome. */
  glass: 6,
} as const;

export type SharedWayfinderCairnMaterialId =
  (typeof SHARED_WAYFINDER_CAIRN_MATERIAL)[keyof typeof SHARED_WAYFINDER_CAIRN_MATERIAL];

/** Nominal bounding dimensions of the Shared Wayfinder Cairn (metres). */
export const SHARED_WAYFINDER_CAIRN_SIZE = {
  widthM: 1.8,
  heightM: 2.85,
  depthM: 2.1,
} as const;

export interface SharedWayfinderCairnModel {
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
  readonly mat: SharedWayfinderCairnMaterialId;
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
  smoothOrCrease: boolean | number = false,
): void {
  if (tris.length === 0) return;

  const creaseDeg = typeof smoothOrCrease === 'number' ? smoothOrCrease : smoothOrCrease ? 180 : 0;
  const nVerts = verts.length;
  const faceNormals: Vec3[] = new Array<Vec3>(tris.length);
  const vertTris: number[][] = creaseDeg > 0 ? Array.from({ length: nVerts }, () => []) : [];

  for (let ti = 0; ti < tris.length; ti++) {
    const tri = at(tris, ti);
    const p0 = at(verts, tri.a);
    const p1 = at(verts, tri.b);
    const p2 = at(verts, tri.c);
    faceNormals[ti] = normalize3(...cross3(sub3(p1, p0), sub3(p2, p0)));
    if (creaseDeg > 0) {
      vertTris[tri.a]?.push(ti);
      vertTris[tri.b]?.push(ti);
      vertTris[tri.c]?.push(ti);
    }
  }

  const cosThresh = creaseDeg > 0 && creaseDeg < 180 ? Math.cos((creaseDeg * Math.PI) / 180) : -2;

  for (let ti = 0; ti < tris.length; ti++) {
    const tri = at(tris, ti);
    const faceN = at(faceNormals, ti);
    const base = acc.positions.length / 3;
    const triVerts: readonly [number, Vec2][] = [
      [tri.a, tri.uvA],
      [tri.b, tri.uvB],
      [tri.c, tri.uvC],
    ];
    for (const [vi, uv] of triVerts) {
      const p = at(verts, vi);
      let n = faceN;
      if (creaseDeg > 0) {
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (const nti of vertTris[vi] ?? []) {
          const fn = at(faceNormals, nti);
          if (cosThresh <= -1 || dot3(faceN, fn) >= cosThresh) {
            sx += fn[0];
            sy += fn[1];
            sz += fn[2];
          }
        }
        n = normalize3(sx, sy, sz);
      }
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
  mat: SharedWayfinderCairnMaterialId,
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
  mat: SharedWayfinderCairnMaterialId,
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

/** Closed vertical tapered frustum/slab with optional elliptical XZ proportions. */
function addSlabFrustum(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  rx0: number,
  rz0: number,
  rx1: number,
  rz1: number,
  height: number,
  sides: number,
  mat: SharedWayfinderCairnMaterialId,
  phase = 0,
  smooth: boolean | number = false,
): void {
  const y1 = y0 + height;
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y1, cz)];
  const botStart = 2;
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * TAU;
    verts.push(pt(cx + Math.cos(a) * rx0, y0, cz + Math.sin(a) * rz0));
  }
  const topStart = botStart + sides;
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * TAU;
    verts.push(pt(cx + Math.cos(a) * rx1, y1, cz + Math.sin(a) * rz1));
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
  mat: SharedWayfinderCairnMaterialId,
  phase = 0,
  smooth: boolean | number = 55,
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
  emitClosedSolid(acc, verts, tris, smooth);
}

/** Closed bipyramidal faceted crystal centred at `(cx, cy, cz)`. */
function addCrystal(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
  sides: number,
  mat: SharedWayfinderCairnMaterialId,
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

/** Closed 3D bronze survey rod/strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: SharedWayfinderCairnMaterialId,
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
  emitClosedSolid(acc, verts, tris, 55);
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
  mat: SharedWayfinderCairnMaterialId,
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
 * Closed `+z` pointing triangular-prow trail arrow wedge grounded at `y0..y0+height`,
 * symmetric across `x = 0`, tapering from rear base `z0` (`+/-hx`) to front point `zTip`.
 */
function addPointerWedge(
  acc: MeshAcc,
  y0: number,
  height: number,
  z0: number,
  zTip: number,
  hx: number,
  mat: SharedWayfinderCairnMaterialId,
): void {
  const y1 = y0 + height;
  const verts: Vec3[] = [
    pt(-hx, y0, z0), // 0: bot-left
    pt(hx, y0, z0), // 1: bot-right
    pt(0, y0, zTip), // 2: bot-tip (+z)
    pt(-hx * 0.84, y1, z0), // 3: top-left
    pt(hx * 0.84, y1, z0), // 4: top-right
    pt(0, y1, zTip - 0.06), // 5: top-tip (+z)
  ];
  const tris: TriSpec[] = [];
  // Bottom cap (outward -y: 0 -> 1 -> 2)
  tris.push({ a: 0, b: 1, c: 2, uvA: [0, 0], uvB: [1, 0], uvC: [0.5, 1], mat });
  // Top cap (outward +y: 3 -> 5 -> 4)
  tris.push({ a: 3, b: 5, c: 4, uvA: [0, 0], uvB: [0.5, 1], uvC: [1, 0], mat });
  // Rear -z face (outward -z: 1 -> 0 -> 3 -> 4)
  addQuad(tris, 1, 0, 3, 4, mat);
  // Right +x/+z sloped face (outward: 2 -> 1 -> 4 -> 5)
  addQuad(tris, 2, 1, 4, 5, mat);
  // Left -x/+z sloped face (outward: 0 -> 2 -> 5 -> 3)
  addQuad(tris, 0, 2, 5, 3, mat);
  emitClosedSolid(acc, verts, tris, false);
}

/**
 * Build the procedural M4 Shared Wayfinder Cairn (`ModelKind = 'prop'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildSharedWayfinderCairnModel(): SharedWayfinderCairnModel {
  const M = SHARED_WAYFINDER_CAIRN_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 5-tier stacked chiseled basalt slabs & recessed shim beds ---
  // Tier 1 base boulder plinth (grounded flush on y = 0.000 m, width ~1.80 m)
  addSlabFrustum(acc, 0, 0.0, 0, 0.9, 0.86, 0.78, 0.75, 0.38, 14, M.stone, Math.PI / 14, 36);
  addSlabFrustum(acc, 0, 0.36, 0, 0.66, 0.63, 0.66, 0.63, 0.07, 14, M.secondary, 0, 36);

  // Tier 2 wide dressed basalt slab
  addSlabFrustum(acc, 0, 0.41, 0, 0.76, 0.72, 0.66, 0.64, 0.34, 12, M.stone, Math.PI / 12, 38);
  addSlabFrustum(acc, 0, 0.73, 0, 0.56, 0.54, 0.56, 0.54, 0.06, 12, M.secondary, 0, 38);

  // Tier 3 central wayfinder core slab
  addSlabFrustum(acc, 0, 0.77, 0, 0.64, 0.62, 0.54, 0.52, 0.34, 12, M.stone, 0, 38);
  addSlabFrustum(acc, 0, 1.09, 0, 0.46, 0.45, 0.46, 0.45, 0.06, 12, M.secondary, Math.PI / 12, 38);

  // Tier 4 tapered shoulder slab
  addSlabFrustum(acc, 0, 1.13, 0, 0.54, 0.52, 0.44, 0.42, 0.32, 12, M.stone, Math.PI / 12, 38);
  addSlabFrustum(acc, 0, 1.43, 0, 0.38, 0.37, 0.38, 0.37, 0.06, 12, M.secondary, 0, 38);

  // Tier 5 upper capstone slab + chiseled cornice collar
  addSlabFrustum(acc, 0, 1.47, 0, 0.46, 0.44, 0.36, 0.35, 0.28, 12, M.stone, 0, 38);
  addSlabFrustum(acc, 0, 1.73, 0, 0.42, 0.42, 0.36, 0.36, 0.1, 16, M.trim, Math.PI / 16, 48);

  // --- 2. +z Directional trail-pointer stone plinth & carved wayfinding tablet ---
  // Extends forward to z = +1.24 m (`maxZ > |minZ|`, total depth ~2.10 m)
  addPointerWedge(acc, 0.0, 0.24, 0.44, 1.24, 0.44, M.stone);
  addPointerWedge(acc, 0.22, 0.08, 0.52, 1.08, 0.28, M.trim);
  // Carved `+z` wayfinding inscription tablet & illuminated chevron bar
  addBox(acc, 0, 0.54, 0.64, 0.28, 0.54, 0.09, M.primary);
  addBox(acc, 0, 0.5, 0.62, 0.33, 0.07, 0.12, M.trim);
  addBox(acc, 0, 1.04, 0.62, 0.33, 0.07, 0.12, M.trim);
  addBox(acc, 0, 0.76, 0.72, 0.19, 0.08, 0.04, M.accent);

  // --- 3. 4 Angled bronze survey rods, stone footings & mid-cairn binding ring ---
  const rodAngles = [Math.PI * 0.24, Math.PI * 0.76, -Math.PI * 0.24, -Math.PI * 0.76] as const;
  for (let i = 0; i < rodAngles.length; i++) {
    const a = at(rodAngles, i);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    // Grounded stone rod-anchor socket (`y = 0.000 m`)
    addSlabFrustum(
      acc,
      ca * 0.86,
      0.0,
      sa * 0.86,
      0.13,
      0.13,
      0.09,
      0.09,
      0.22,
      12,
      M.stone,
      0,
      48,
    );
    // Angled bronze survey rod rising from footing up into the lantern cradle collar
    const topY = 1.88 + (i % 2) * 0.02;
    addStrut(acc, [ca * 0.84, 0.16, sa * 0.84], [ca * 0.38, topY, sa * 0.38], 0.032, 14, M.metal);
    // Bronze tightening ferrule halfway up each rod
    addSlabFrustum(
      acc,
      ca * 0.61,
      1.02,
      sa * 0.61,
      0.055,
      0.055,
      0.055,
      0.055,
      0.12,
      14,
      M.metal,
      0,
      55,
    );
  }

  // Horizontal bronze survey binding ring torus cinching the mid-cairn (`y = 1.08 m`)
  addHorizontalTorus(acc, 0, 1.08, 0, 0.62, 0.038, 28, 10, M.metal);

  // --- 4. Faceted translucent glass star-lantern crown & zenith compass finial ---
  // Bronze lantern cradle pedestal (`y = 1.81..1.98 m`)
  addSlabFrustum(acc, 0, 1.81, 0, 0.32, 0.32, 0.28, 0.28, 0.17, 18, M.secondary, 0, 55);
  addHorizontalTorus(acc, 0, 1.98, 0, 0.33, 0.032, 24, 10, M.metal);

  // Translucent curved crystal glass lantern drum & domed prism (`y = 1.98..2.52 m`)
  addSlabFrustum(acc, 0, 1.98, 0, 0.27, 0.27, 0.25, 0.25, 0.42, 20, M.glass, Math.PI / 20, 55);
  addSlabFrustum(acc, 0, 2.38, 0, 0.24, 0.24, 0.14, 0.14, 0.16, 20, M.glass, Math.PI / 20, 55);

  // Suspended warm glowing bipyramidal star-lantern heart inside the glass crown
  addCrystal(acc, 0, 2.22, 0, 0.13, 0.18, 0.13, 6, M.accent);

  // 4 corner bronze-trimmed lantern cage ribs (`+/-x, +/-z` diagonals)
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    const rx = Math.cos(a) * 0.31;
    const rz = Math.sin(a) * 0.31;
    addSlabFrustum(acc, rx, 1.96, rz, 0.026, 0.026, 0.024, 0.024, 0.56, 10, M.trim, 0, 55);
  }

  // Upper weather canopy cap, bronze suspension ring & zenith compass finial (`y = 2.85 m`)
  addSlabFrustum(acc, 0, 2.5, 0, 0.35, 0.35, 0.16, 0.16, 0.14, 20, M.primary, Math.PI / 20, 55);
  addSlabFrustum(acc, 0, 2.62, 0, 0.12, 0.12, 0.08, 0.08, 0.09, 16, M.metal, 0, 55);
  addCone(acc, 0, 2.7, 0, 0.075, 0.15, 18, M.accent, 0, 55);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: SHARED_WAYFINDER_CAIRN_MATERIALS };
}
