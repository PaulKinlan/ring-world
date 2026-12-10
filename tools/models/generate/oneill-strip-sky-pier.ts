// Procedural M6 O'Neill Option B Land-Strip Edge Cantilevered Sky-Pier (`ModelKind = 'ruin'`).
//
// M6 O'Neill Option B Sky-Pier Overlook (~10.4 m wide x 11.6 m tall x 16.4 m deep), engineered
// specifically for O'Neill cylinder (`3L+3W`) land-strip cliff edges overlooking glass window bays:
//   - Heavy 3-tier grounded hexagonal basalt counterweight anchor foundation at `-z` (`y = 0.000 m`,
//     `phase = pi/6` for exact `x = 0` symmetry) bolted cleanly into solid land-strip bedrock
//   - Dramatic cantilevered glass-and-alloy sky-pier promenade jutting far along `+z` (`maxZ > |minZ|`)
//     over the bordering glass window bay, complete with a recessed structural alloy keel, panoramic
//     translucent `glass` viewing floor, prow balcony, trim guardrails, and glowing lane edge strips
//   - Twin bilaterally symmetric inclined alloy cable-stayed mast pylons (`+/-x`, `y = 11.60 m`)
//     with 4 pairs of taut alloy stay cables suspending the cantilevered sky-pier deck
//   - Vertical circular gateway halo torus framing the pier entry, X-axis-tilted panoramic prow
//     horizon ring, horizontal compass-rose deck halo, and glowing prow compass finial
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   cantilevered sky-pier overlook projecting along +z, symmetric across x = 0, CCW outward
//   triangles on closed 2-manifold solids. No colour is stored; looks come from per-model
//   material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ONEILL_STRIP_SKY_PIER_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ONEILL_STRIP_SKY_PIER_MATERIALS`. */
export const ONEILL_STRIP_SKY_PIER_MATERIAL = {
  /** Cantilevered sky-pier side walkways, counterweight anchor housing, and prow deck rim. */
  primary: 0,
  /** Recessed structural alloy truss keel underside and cable anchor recesses. */
  secondary: 1,
  /** Pier edge guide strips, mast strobe finials, and glowing prow compass-rose beacon. */
  accent: 2,
  /** Twin inclined cable-stayed mast pylons, stay cables, gateway halo, and prow calibration rings. */
  metal: 3,
  /** Promenade safety guardrails, anchor moldings, cable fairleads, and prow fascia. */
  trim: 4,
  /** Grounded 3-tier basalt counterweight foundation and `-z` approach entry steps (`y = 0`). */
  stone: 5,
  /** Panoramic translucent viewing-floor sky-glass deck panels and cantilevered prow window. */
  glass: 6,
} as const;

export type OneillStripSkyPierMaterialId =
  (typeof ONEILL_STRIP_SKY_PIER_MATERIAL)[keyof typeof ONEILL_STRIP_SKY_PIER_MATERIAL];

/** Nominal bounding dimensions of the O'Neill Strip Sky-Pier (metres). */
export const ONEILL_STRIP_SKY_PIER_SIZE = {
  widthM: 10.4,
  heightM: 11.6,
  depthM: 16.4,
} as const;

export interface OneillStripSkyPierModel {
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
  readonly mat: OneillStripSkyPierMaterialId;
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
  mat: OneillStripSkyPierMaterialId,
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
  mat: OneillStripSkyPierMaterialId,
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
  mat: OneillStripSkyPierMaterialId,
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
  mat: OneillStripSkyPierMaterialId,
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

/** Closed torus centred at `(0, cy, cz)` tilted around the X-axis by `tiltX` (preserving `x = 0` symmetry). */
function addTiltedTorusX(
  acc: MeshAcc,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  tiltX: number,
  mat: OneillStripSkyPierMaterialId,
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
      const wz = cz + ly * sxRot + lz * cxRot;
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

/** Closed vertical torus in the XY plane centred at `(0, cy, cz)`. */
function addVerticalTorus(
  acc: MeshAcc,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: OneillStripSkyPierMaterialId,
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
      verts.push(pt(r * ct, cy + r * st, cz + minorR * sp));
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

/** Closed 3D structural mast/stay-cable between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: OneillStripSkyPierMaterialId,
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
 * Build the procedural M6 O'Neill Option B Land-Strip Edge Sky-Pier (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildOneillStripSkyPierModel(): OneillStripSkyPierModel {
  const M = ONEILL_STRIP_SKY_PIER_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier basalt counterweight anchor bolted into land-strip edge (`z = -5.6..+1.6 m`) ---
  const hexPhase = Math.PI / 6;
  addFrustum(acc, 0, 0.0, -2.0, 4.95, 4.65, 0.72, 6, M.stone, hexPhase, false);
  addFrustum(acc, 0, 0.7, -2.0, 4.35, 4.12, 0.68, 6, M.stone, hexPhase, false);
  addFrustum(acc, 0, 1.36, -2.0, 3.85, 3.68, 0.64, 6, M.primary, hexPhase, false);
  addFrustum(acc, 0, 1.98, -2.0, 3.88, 3.88, 0.18, 6, M.trim, hexPhase, false);

  // Rear `-z` approach steps ascending onto the sky-pier deck (`y = 0 -> 2.16 m`)
  for (let s = 0; s < 4; s++) {
    const sh = 0.5 * (4 - s);
    const sz = -5.25 - s * 0.36;
    addBox(acc, 0, 0.0, sz, 1.85, sh, 0.22, M.stone);
  }

  // --- 2. Dramatic cantilevered glass-and-alloy sky-pier promenade projecting far along `+z` ---
  // Main cantilevered structural alloy keel (`secondary`) + flank walkways (`primary`) + `glass` floor
  addBox(acc, 0, 1.62, 4.25, 1.65, 0.42, 4.85, M.secondary);
  addBox(acc, 0, 2.02, 4.35, 1.48, 0.14, 4.72, M.glass);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.92, 1.96, 4.25, 0.46, 0.24, 4.88, M.primary);
    addBox(acc, sign * 2.28, 2.18, 4.25, 0.1, 0.96, 4.82, M.trim);
    addBox(acc, sign * 2.12, 2.2, 4.25, 0.07, 0.08, 4.68, M.accent);
    // Diagonal under-deck compression knee braces rooting the cantilever back into the basalt base
    addStrut(acc, [sign * 2.35, 0.65, 0.95], [sign * 1.85, 1.92, 4.65], 0.18, 8, M.metal);
  }

  // Cantilevered semicircular/octagonal prow viewing balcony at `z = +9.45 m` (`maxZ ~ +10.8 m`)
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 1.68, 9.25, 2.85, 3.05, 0.36, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 2.02, 9.25, 2.95, 2.95, 0.16, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 2.14, 9.25, 2.32, 2.32, 0.08, 8, M.glass, octPhase, true);
  // Horizontal compass-rose deck halo ring & prow glowing compass finial
  addTiltedTorusX(acc, 2.34, 9.25, 2.88, 0.11, 28, 10, 0.0, M.metal);
  addFrustum(acc, 0, 2.2, 10.68, 0.32, 0.22, 0.92, 8, M.trim, 0, false);
  addCone(acc, 0, 3.1, 10.68, 0.18, 0.62, 8, M.accent, 0);

  // --- 3. Twin bilaterally symmetric inclined alloy cable-stayed mast pylons (`y = 11.60 m`) ---
  for (const sign of [-1, 1] as const) {
    // Grounded mast pedestal at `(+/-4.45, 0, -0.85)` leaning back toward `-z` for counterweight tension
    addBox(acc, sign * 4.45, 0.0, -0.85, 0.72, 1.65, 0.72, M.stone);
    addBox(acc, sign * 4.45, 1.62, -0.85, 0.78, 0.2, 0.78, M.trim);
    addStrut(acc, [sign * 4.45, 1.78, -0.85], [sign * 2.55, 10.82, -2.25], 0.26, 10, M.metal);
    // Glowing masthead aviation/orbital beacon tip reaching exact `y = 11.60 m`
    addCone(acc, sign * 2.55, 10.8, -2.25, 0.16, 0.8, 8, M.accent, 0);

    // 4 taut alloy stay cables per mast suspending the cantilevered `+z` promenade & prow (staggered)
    const stayAnchors: readonly [number, number][] = [
      [8.25, 3.25],
      [9.15, 5.45],
      [9.95, 7.65],
      [10.65, 9.85],
    ];
    for (let k = 0; k < stayAnchors.length; k++) {
      const [mastY, deckZ] = at(stayAnchors, k);
      const frac = (mastY - 1.78) / (10.82 - 1.78);
      const mx = sign * (4.45 + (2.55 - 4.45) * frac);
      const mz = -0.85 + (-2.25 - -0.85) * frac;
      addStrut(acc, [mx, mastY, mz], [sign * 2.18, 2.22, deckZ], 0.06, 6, M.metal);
    }
    // Rear backstay anchor cable tying masthead down into `-z` counterweight bedrock
    addStrut(acc, [sign * 2.62, 10.45, -2.2], [sign * 3.25, 1.48, -4.75], 0.09, 6, M.metal);
  }
  // High transverse tie beam bridging the twin inclined masts
  addStrut(acc, [-2.75, 9.85, -2.08], [2.75, 9.85, -2.08], 0.15, 8, M.metal);

  // --- 4. Dual vertical circular gateway halo tori & panoramic prow horizon rings ---
  addVerticalTorus(acc, 5.15, 0.65, 2.65, 0.14, 32, 10, M.metal);
  addVerticalTorus(acc, 5.15, 2.15, 2.25, 0.1, 28, 10, M.accent);
  // X-axis-tilted panoramic sky-horizon rings soaring over the cantilevered prow (`x = 0` symmetric)
  addTiltedTorusX(acc, 4.45, 9.25, 2.55, 0.11, 30, 10, -0.58, M.metal);
  addTiltedTorusX(acc, 5.45, 9.25, 1.85, 0.09, 26, 10, -0.35, M.trim);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ONEILL_STRIP_SKY_PIER_MATERIALS };
}
