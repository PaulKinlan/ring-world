// Procedural M5 Survival Supply Cache generator (`ModelKind = 'prop'`).
//
// M5 Foraging & Builder Salvage Field Crate (~1.60 m wide x 1.10 m tall x 1.24 m deep): a
// ruggedized weatherproof alloy locker dropped along ring trails and shelter sites:
//   - 4 weighted composite corner skid feet & runners grounded flush on `y = 0.000 m`, plus a
//     beveled `+z` front bumper pad (`maxZ > |minZ|`)
//   - Chamfered weatherproof alloy locker hull with recessed compression gasket seal, corner
//     impact bumpers, vertical stiffening ribs, and overhanging pressure-sealed hinged lid
//   - Twin heavy-duty `+z` toggle clasp latches, rear hinge knuckles, twin side carry-handle
//     bails, and 4 braided-steel tie-down loop tori on corner anchor lugs
//   - Recessed top photovoltaic trickle-charger `glass` panel, `+z` translucent charge-status
//     gauge lens, glowing solar-charge indicator strip, and top recovery-beacon pip (`y = 1.10 m`)
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   twin clasp latches & solar-charge status strip facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const SURVIVAL_SUPPLY_CACHE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `SURVIVAL_SUPPLY_CACHE_MATERIALS`. */
export const SURVIVAL_SUPPLY_CACHE_MATERIAL = {
  /** Chamfered weatherproof alloy locker hull and overhanging pressure-sealed lid. */
  primary: 0,
  /** Recessed waterproof gasket seal band, side handle pockets, and rear hinge knuckles. */
  secondary: 1,
  /** Solar-charge status LED strip, clasp alignment pips, and top recovery-beacon locator pip. */
  accent: 2,
  /** Twin `+z` toggle clasp latches, 4 braided tie-down loop tori, and side carry handles. */
  metal: 3,
  /** Corner impact bumpers, stiffening ribs, lid edge guards, and `+z` status gauge bezel. */
  trim: 4,
  /** Grounded weighted composite skid runners and `+z` base bumper pad (`y = 0`). */
  stone: 5,
  /** Recessed top solar-trickle glass strip and `+z` translucent solar-charge status lens. */
  glass: 6,
} as const;

export type SurvivalSupplyCacheMaterialId =
  (typeof SURVIVAL_SUPPLY_CACHE_MATERIAL)[keyof typeof SURVIVAL_SUPPLY_CACHE_MATERIAL];

/** Nominal bounding dimensions of the Survival Supply Cache (metres). */
export const SURVIVAL_SUPPLY_CACHE_SIZE = {
  widthM: 1.6,
  heightM: 1.1,
  depthM: 1.24,
} as const;

export interface SurvivalSupplyCacheModel {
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
  readonly mat: SurvivalSupplyCacheMaterialId;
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
  mat: SurvivalSupplyCacheMaterialId,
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
  mat: SurvivalSupplyCacheMaterialId,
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

/** Closed chamfered octagonal prism extruded vertically from `y0` to `y0 + hy`. */
function addChamferedBox(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  chamfer: number,
  mat: SurvivalSupplyCacheMaterialId,
): void {
  const c = Math.min(chamfer, hx * 0.45, hz * 0.45);
  const ring: readonly [number, number][] = [
    [cx + hx, cz - hz + c],
    [cx + hx - c, cz - hz],
    [cx - hx + c, cz - hz],
    [cx - hx, cz - hz + c],
    [cx - hx, cz + hz - c],
    [cx - hx + c, cz + hz],
    [cx + hx - c, cz + hz],
    [cx + hx, cz + hz - c],
  ];
  const sides = ring.length;
  const y1 = y0 + hy;
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y1, cz)];
  const botStart = 2;
  for (const [rx, rz] of ring) verts.push(pt(rx, y0, rz));
  const topStart = botStart + sides;
  for (const [rx, rz] of ring) verts.push(pt(rx, y1, rz));

  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const b0 = botStart + i;
    const b1 = botStart + next;
    const t0 = topStart + i;
    const t1 = topStart + next;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    addQuad(tris, b0, b1, t1, t0, mat, [u0, 0], [u1, 0], [u1, 1], [u0, 1]);
    tris.push({ a: 0, b: b1, c: b0, uvA: [0.5, 0.5], uvB: [u1, 0], uvC: [u0, 0], mat });
    tris.push({ a: 1, b: t0, c: t1, uvA: [0.5, 0.5], uvB: [u0, 1], uvC: [u1, 1], mat });
  }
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
  mat: SurvivalSupplyCacheMaterialId,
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

/** Closed 3D structural bar/bail between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: SurvivalSupplyCacheMaterialId,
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

/** Closed vertical-plane tie-down loop torus rotated around Y by `yawRad`. */
function addTieDownLoop(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  yawRad: number,
  mat: SurvivalSupplyCacheMaterialId,
): void {
  const cyaw = Math.cos(yawRad);
  const syaw = Math.sin(yawRad);
  const verts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const theta = (i / majorSegs) * TAU;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    for (let j = 0; j < minorSegs; j++) {
      const phi = (j / minorSegs) * TAU;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      // Local torus in XY plane -> rotate around Y by yawRad
      const r = majorR + minorR * cp;
      const lx = r * ct;
      const ly = r * st;
      const lz = minorR * sp;
      const wx = lx * cyaw + lz * syaw;
      const wz = -lx * syaw + lz * cyaw;
      verts.push(pt(cx + wx, cy + ly, cz + wz));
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
      // Local XY torus with lz = minorR * sin(phi): outward CCW is p00 -> p10 -> p11 -> p01
      addQuad(tris, p00, p10, p11, p01, mat, [u0, v0], [u1, v0], [u1, v1], [u0, v1]);
    }
  }
  emitClosedSolid(acc, verts, tris, true);
}

/**
 * Build the procedural M5 Survival Supply Cache (`ModelKind = 'prop'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildSurvivalSupplyCacheModel(): SurvivalSupplyCacheModel {
  const M = SURVIVAL_SUPPLY_CACHE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded weighted composite skid runners & corner feet (`min.y === 0`) ---
  for (const sign of [-1, 1] as const) {
    // Longitudinal left/right skid runners (`y = 0.000..0.12 m`)
    addBox(acc, sign * 0.56, 0.0, 0.0, 0.14, 0.12, 0.52, M.stone);
    // Corner anchor foot pads
    for (const zSign of [-1, 1] as const) {
      addBox(acc, sign * 0.62, 0.0, zSign * 0.44, 0.12, 0.15, 0.12, M.stone);
    }
  }
  // +z front beveled bumper skid plate (`z = +0.58 m`, biases front footprint toward +z)
  addBox(acc, 0, 0.0, 0.54, 0.44, 0.1, 0.08, M.stone);

  // --- 2. Chamfered weatherproof alloy hull, recessed gasket & pressure-sealed lid ---
  // Main lower locker hull (`y = 0.10..0.74 m`, ~1.48 x 1.04 m)
  addChamferedBox(acc, 0, 0.1, 0.0, 0.74, 0.64, 0.52, 0.12, M.primary);
  // Dark waterproof compression gasket seal collar (`y = 0.72..0.80 m`)
  addChamferedBox(acc, 0, 0.72, 0.0, 0.71, 0.08, 0.49, 0.11, M.secondary);
  // Stepped overhanging pressure-sealed lid (`y = 0.78..0.98 m`)
  addChamferedBox(acc, 0, 0.78, 0.0, 0.76, 0.2, 0.54, 0.13, M.primary);
  // Upper beveled lid crown deck (`y = 0.96..1.04 m`)
  addChamferedBox(acc, 0, 0.96, 0.0, 0.64, 0.08, 0.44, 0.1, M.primary);

  // Corner impact bumpers & vertical stiffening ribs
  for (const xSign of [-1, 1] as const) {
    for (const zSign of [-1, 1] as const) {
      addBox(acc, xSign * 0.67, 0.14, zSign * 0.46, 0.09, 0.56, 0.09, M.trim);
      addBox(acc, xSign * 0.69, 0.8, zSign * 0.48, 0.095, 0.17, 0.095, M.trim);
    }
    // Side stiffening ribs & recessed carry-handle pockets (+/-x)
    addBox(acc, xSign * 0.75, 0.34, 0.0, 0.03, 0.24, 0.22, M.secondary);
    addBox(acc, xSign * 0.74, 0.22, -0.26, 0.04, 0.46, 0.04, M.trim);
    addBox(acc, xSign * 0.74, 0.22, 0.26, 0.04, 0.46, 0.04, M.trim);
    // Side metallic carry-handle bail (`x = +/-0.79 m`, width ~1.60 m)
    addStrut(acc, [xSign * 0.75, 0.48, -0.14], [xSign * 0.79, 0.44, -0.14], 0.022, 8, M.metal);
    addStrut(acc, [xSign * 0.75, 0.48, 0.14], [xSign * 0.79, 0.44, 0.14], 0.022, 8, M.metal);
    addStrut(acc, [xSign * 0.79, 0.43, -0.15], [xSign * 0.79, 0.43, 0.15], 0.024, 8, M.metal);
  }
  // Top lid strengthening ribs flanking the central solar glass strip
  for (const xSign of [-1, 1] as const) {
    addBox(acc, xSign * 0.42, 1.02, 0.0, 0.06, 0.04, 0.34, M.trim);
  }

  // --- 3. Twin +z heavy-duty toggle clasp latches & rear (-z) hinge knuckles ---
  for (const sign of [-1, 1] as const) {
    const lx = sign * 0.38;
    // Upper lid clasp catch housing (`z = +0.56 m`)
    addBox(acc, lx, 0.78, 0.56, 0.08, 0.16, 0.06, M.metal);
    // Lower hull latch cam housing
    addBox(acc, lx, 0.52, 0.55, 0.075, 0.18, 0.055, M.metal);
    // Projecting toggle lever bale (`z = +0.64 m` -> `maxZ > |minZ|`)
    addBox(acc, lx, 0.58, 0.61, 0.06, 0.24, 0.035, M.metal);
    addFrustum(acc, lx, 0.84, 0.62, 0.03, 0.03, 0.05, 8, M.accent, 0, false);

    // Rear (-z) heavy hinge knuckles
    addBox(acc, lx, 0.68, -0.54, 0.09, 0.16, 0.05, M.secondary);
    addFrustum(acc, lx, 0.7, -0.57, 0.032, 0.032, 0.12, 8, M.metal, 0, false);
  }

  // --- 4. 4 Braided-steel tie-down loop tori on corner anchor lugs ---
  const loopCorners: readonly [number, number, number][] = [
    [0.64, 0.44, Math.PI * 0.25],
    [-0.64, 0.44, -Math.PI * 0.25],
    [0.64, -0.44, -Math.PI * 0.25],
    [-0.64, -0.44, Math.PI * 0.25],
  ];
  for (const [lx, lz, yaw] of loopCorners) {
    addBox(acc, lx, 0.94, lz, 0.055, 0.06, 0.055, M.trim);
    addTieDownLoop(acc, lx, 1.03, lz, 0.062, 0.018, 16, 8, yaw, M.metal);
  }

  // --- 5. Top photovoltaic solar-trickle glass strip, +z status gauge & recovery beacon ---
  // Top solar glass strip & trim frame (`y = 1.02..1.07 m`)
  addBox(acc, 0, 1.02, 0.0, 0.3, 0.035, 0.28, M.trim);
  addBox(acc, 0, 1.045, 0.0, 0.26, 0.025, 0.24, M.glass);
  // Top recovery-beacon locator dome reaching exact `y = 1.10 m`
  addFrustum(acc, 0, 1.04, -0.32, 0.07, 0.05, 0.06, 10, M.accent, 0, false);

  // +z Front translucent solar-charge status gauge bezel, glass lens & glowing LED bar
  addBox(acc, 0, 0.46, 0.53, 0.22, 0.2, 0.04, M.trim);
  addBox(acc, 0, 0.49, 0.56, 0.18, 0.14, 0.025, M.glass);
  addBox(acc, 0, 0.53, 0.58, 0.14, 0.05, 0.018, M.accent);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: SURVIVAL_SUPPLY_CACHE_MATERIALS };
}
