// Procedural M3/M5 Caldera Canopy Tower generator (`ModelKind = 'ruin'`).
//
// M3/M5 Ancient Redwood Caldera Observation & Thermal-Vent Spire (~10.8 m wide x 14.6 m tall x
// 11.4 m deep), paired 1:1 with `redwood-calderas-v1`:
//   - 2-tier volcanic caldera basalt foundation plinth grounded flush on `y = 0.000 m`, anchored
//     by 8 spreading root-buttressed stone piers gripping the caldera floor and a projecting `+z`
//     stepped stone causeway stair flanked by twin geothermal marker pedestals (`maxZ > |minZ|`)
//   - Tapered fluted octagonal stone-and-timber observation spire (`y = 1.40..10.85 m`) carrying a
//     wide cantilevered octagonal wooden canopy viewing deck (`y = 7.65..8.15 m`, `r = 5.15 m`) on
//     8 diagonal timber knee-brace corbel struts with wrap-around wooden balustrades
//   - Panoramic glazed `glass` upper canopy observation pavilion (`y = 8.45..9.95 m`) enclosing a
//     warm hearth beacon core, topped by a dual-ring alloy steam-condenser halo (`majorR = 3.25 m`
//     & `2.35 m`) fed by 4 vertical geothermal steam-riser pipes and 6 condenser sight-glasses
//   - Zenith thermal-spire lightning finial reaching exact `y = 14.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   stepped approach causeway & observation deck entry facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CALDERA_CANOPY_TOWER_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CALDERA_CANOPY_TOWER_MATERIALS`. */
export const CALDERA_CANOPY_TOWER_MATERIAL = {
  /** Tapered octagonal observation spire shaft, cantilevered canopy deck, and upper turret. */
  primary: 0,
  /** Recessed thermal-vent steam flues, dark underside deck soffit, and pavilion inner core. */
  secondary: 1,
  /** Geothermal vent beacon nodes, `+z` causeway markers, pavilion hearth core, and finial. */
  accent: 2,
  /** Dual alloy steam-condenser halo tori, 4 vertical steam-riser pipes, and condenser struts. */
  metal: 3,
  /** 8 Cantilevered wooden deck knee-braces, deck balustrade rails, cornices, and stair curbs. */
  trim: 4,
  /** Grounded caldera basalt plinth, 8 spreading root-buttressed piers, and `+z` steps (`y = 0`). */
  stone: 5,
  /** Panoramic canopy observation pavilion windows and 6 condenser halo sight-glass lenses. */
  glass: 6,
} as const;

export type CalderaCanopyTowerMaterialId =
  (typeof CALDERA_CANOPY_TOWER_MATERIAL)[keyof typeof CALDERA_CANOPY_TOWER_MATERIAL];

/** Nominal bounding dimensions of the Caldera Canopy Tower (metres). */
export const CALDERA_CANOPY_TOWER_SIZE = {
  widthM: 10.8,
  heightM: 14.6,
  depthM: 11.4,
} as const;

export interface CalderaCanopyTowerModel {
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
  readonly mat: CalderaCanopyTowerMaterialId;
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
  mat: CalderaCanopyTowerMaterialId,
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
  mat: CalderaCanopyTowerMaterialId,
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

/** Closed radial root-buttress stone pier anchored flush at `y = 0`. */
function addRootButtress(
  acc: MeshAcc,
  angle: number,
  rIn: number,
  rOut: number,
  hIn: number,
  hOut: number,
  halfWidth: number,
  mat: CalderaCanopyTowerMaterialId,
): void {
  const dx = Math.cos(angle);
  const dz = Math.sin(angle);
  const tx = -dz;
  const tz = dx;
  const toWorld = (lx: number, ly: number, lz: number): Vec3 =>
    pt(dx * lz + tx * lx, ly, dz * lz + tz * lx);

  const verts: Vec3[] = [
    toWorld(-halfWidth, 0, rIn),
    toWorld(halfWidth, 0, rIn),
    toWorld(halfWidth * 0.65, 0, rOut),
    toWorld(-halfWidth * 0.65, 0, rOut),
    toWorld(-halfWidth * 0.72, hIn, rIn),
    toWorld(halfWidth * 0.72, hIn, rIn),
    toWorld(halfWidth * 0.48, hOut, rOut),
    toWorld(-halfWidth * 0.48, hOut, rOut),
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
  mat: CalderaCanopyTowerMaterialId,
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
  mat: CalderaCanopyTowerMaterialId,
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
  mat: CalderaCanopyTowerMaterialId,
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

/** Closed 3D structural strut/pipe between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: CalderaCanopyTowerMaterialId,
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
  mat: CalderaCanopyTowerMaterialId,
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
 * Build the procedural M3/M5 Caldera Canopy Tower (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildCalderaCanopyTowerModel(): CalderaCanopyTowerModel {
  const M = CALDERA_CANOPY_TOWER_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const octPhase = Math.PI / 8;

  // --- 1. Grounded 2-tier caldera basalt plinth & 8 spreading root-buttressed stone piers (`y = 0`) ---
  addFrustum(acc, 0, 0.0, 0, 4.45, 4.12, 0.72, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.68, 0, 3.85, 3.55, 0.72, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.36, 0, 3.48, 3.35, 0.18, 8, M.trim, octPhase, false);

  // 8 Spreading root-buttressed stone piers gripping the caldera floor
  for (let i = 0; i < 8; i++) {
    const ang = octPhase + (i / 8) * TAU;
    addRootButtress(acc, ang, 1.75, 4.95, 4.25, 0.72, 0.44, M.stone);
    addRootButtress(acc, ang, 1.85, 4.65, 4.38, 0.88, 0.15, M.trim);
  }

  // Projecting `+z` stepped stone causeway stair & twin geothermal entry markers (`maxZ > |minZ|`)
  for (let s = 0; s < 5; s++) {
    const sh = 0.28 * (5 - s);
    const sz = 3.92 + s * 0.46;
    addBox(acc, 0, 0.0, sz, 1.48 - s * 0.04, sh, 0.28, M.stone);
  }
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.64, 0.0, 4.86, 0.22, 1.05, 1.18, M.stone);
    addBox(acc, sign * 1.64, 1.02, 4.86, 0.26, 0.12, 1.24, M.trim);
    const mx = sign * 1.98;
    const mz = 6.08;
    addFrustum(acc, mx, 0.0, mz, 0.36, 0.28, 1.56, 6, M.stone, 0, false);
    addFrustum(acc, mx, 1.52, mz, 0.28, 0.28, 0.14, 6, M.metal, 0, false);
    addCrystal(acc, mx, 1.9, mz, 0.16, 0.26, 0.16, 6, M.accent);
  }

  // --- 2. Tapered octagonal observation spire shaft & 4 vertical geothermal steam-riser pipes ---
  addFrustum(acc, 0, 1.48, 0, 2.52, 2.15, 3.1, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 4.52, 0, 2.26, 2.18, 0.2, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 4.68, 0, 2.12, 1.85, 2.95, 8, M.primary, octPhase, false);

  // 4 Vertical alloy geothermal steam-riser pipes linking the caldera base up to the condenser halo
  const riserAngles = [Math.PI * 0.25, Math.PI * 0.75, -Math.PI * 0.25, -Math.PI * 0.75] as const;
  for (const ang of riserAngles) {
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    // Thermal vent intake nozzle at plinth base
    addFrustum(acc, ca * 2.75, 1.38, sa * 2.75, 0.34, 0.24, 0.65, 8, M.secondary, ang, false);
    addFrustum(acc, ca * 2.75, 2.0, sa * 2.75, 0.18, 0.18, 0.22, 8, M.accent, ang, false);
    // Lower riser pipe climbing alongside spire shaft (`y = 2.18..11.20 m`)
    addStrut(acc, [ca * 2.55, 2.18, sa * 2.55], [ca * 1.98, 7.65, sa * 1.98], 0.13, 8, M.metal);
    addStrut(acc, [ca * 1.92, 8.15, sa * 1.92], [ca * 2.35, 11.22, sa * 2.35], 0.12, 8, M.metal);
  }

  // --- 3. Cantilevered octagonal wooden canopy viewing deck & panoramic observation pavilion ---
  // Dark underside wooden deck soffit collar (`y = 7.40..7.72 m`)
  addFrustum(acc, 0, 7.4, 0, 2.25, 4.78, 0.32, 8, M.secondary, octPhase, false);
  // Wide cantilevered octagonal wooden viewing deck (`y = 7.68..8.12 m`, `widthM = 10.8 m`)
  addFrustum(acc, 0, 7.68, 0, 5.25, 5.38, 0.44, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 8.08, 0, 5.32, 5.32, 0.14, 8, M.trim, octPhase, false);

  // 8 Diagonal wooden knee-brace corbel struts carrying the cantilevered viewing deck
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 1.95, 5.45, sa * 1.95], [ca * 4.88, 7.68, sa * 4.88], 0.16, 6, M.trim);
  }

  // Wrap-around wooden balustrade handrail torus (`y = 9.15 m`) + 16 deck posts
  addHorizontalTorus(acc, 0, 9.15, 0, 5.08, 0.075, 34, 8, M.trim);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    addFrustum(acc, Math.cos(a) * 5.08, 8.18, Math.sin(a) * 5.08, 0.06, 0.055, 0.98, 6, M.trim, 0);
  }

  // Upper panoramic glazed `glass` canopy observation pavilion (`y = 8.12..10.65 m`)
  addFrustum(acc, 0, 8.12, 0, 3.05, 2.95, 0.56, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 8.64, 0, 2.52, 2.52, 1.38, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 8.66, 0, 2.84, 2.84, 1.34, 16, M.glass, 0, true);
  addFrustum(acc, 0, 9.96, 0, 3.25, 2.25, 0.72, 8, M.primary, octPhase, false);
  // Warm interior observation hearth-lamp core visible inside pavilion
  addCrystal(acc, 0, 9.32, 0, 0.65, 0.65, 0.65, 8, M.accent);
  // 8 Pavilion timber mullion corner posts
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    addFrustum(acc, Math.cos(a) * 2.94, 8.16, Math.sin(a) * 2.94, 0.14, 0.13, 1.84, 6, M.trim, a);
  }

  // --- 4. Alloy steam-condenser halo tori, sight-glasses & zenith thermal finial (`14.60 m`) ---
  // Upper steam-condenser core turret (`y = 10.64..12.65 m`)
  addFrustum(acc, 0, 10.64, 0, 1.72, 1.24, 1.98, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 12.56, 0, 1.34, 0.88, 0.28, 8, M.trim, octPhase, false);

  // Dual concentric alloy steam-condenser halo tori (`y = 11.25 m` & `11.95 m`)
  addHorizontalTorus(acc, 0, 11.25, 0, 3.25, 0.16, 38, 12, M.metal);
  addHorizontalTorus(acc, 0, 11.95, 0, 2.35, 0.11, 34, 10, M.metal);

  // 6 Condenser collector radial struts & translucent `glass` sight-glass prisms around the halo
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + Math.PI / 6;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 1.48, 11.25, sa * 1.48], [ca * 3.18, 11.25, sa * 3.18], 0.085, 8, M.metal);
    addCrystal(acc, ca * 3.25, 11.62, sa * 3.25, 0.18, 0.32, 0.18, 6, M.glass);
  }

  // Zenith thermal-spire lightning finial reaching exact `y = 14.60 m`
  addFrustum(acc, 0, 12.8, 0, 0.68, 0.26, 0.88, 8, M.metal, octPhase, false);
  addCone(acc, 0, 13.64, 0, 0.2, 0.96, 8, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: CALDERA_CANOPY_TOWER_MATERIALS };
}
