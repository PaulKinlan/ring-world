// Procedural M3/M6 Ringworld Archlight Sundial & Calibration Obelisk (`ModelKind = 'ruin'`).
//
// M3/M6 Ringworld Archlight Calibration Obelisk (~9.2 m wide x 15.2 m tall x 10.6 m deep):
//   - 3-tier octagonal stepped stone terrace grounded flush on `y = 0.000 m` with inlaid bronze
//     meridian hour-marker bars and a projecting `+z` solstice calibration walkway & sight
//     bollards (`maxZ > |minZ|`)
//   - Tapered monolithic obelisk shaft accented by recessed dark meridian shadow-grooves and
//     vertical translucent `glass` archlight vernier sight-bars
//   - Twin bilaterally symmetric stepped gnomon buttress wings (`+/-x`) framed by alloy sighting
//     chords and trim brackets
//   - Slotted bronze vertical zenith ring (twin symmetric closed C-arcs leaving an authentic
//     overhead zenith light-slit for the Ringworld arch!), plus equatorial and X-axis-tilted
//     oblique archlight-plane calibration tori
//   - Faceted octagonal `glass` prism crown enclosing a luminous `accent` calibration core
//     reaching exact `y = 15.20 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   meridian calibration walkway facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ARCHLIGHT_SUNDIAL_OBELISK_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ARCHLIGHT_SUNDIAL_OBELISK_MATERIALS`. */
export const ARCHLIGHT_SUNDIAL_OBELISK_MATERIAL = {
  /** Tapered monolithic obelisk masonry, twin stepped gnomon wings, and plinth upper deck. */
  primary: 0,
  /** Recessed dark meridian shadow-grooves and calibration aperture backing plates. */
  secondary: 1,
  /** Solstice sight bollards, inner zenith calibration ring, and luminous prism tip core. */
  accent: 2,
  /** Slotted bronze zenith ring arcs, equatorial/oblique calibration tori, and gnomon chords. */
  metal: 3,
  /** Terrace stair kerbs, obelisk cornice collars, gnomon ribs, and prism cradle brackets. */
  trim: 4,
  /** Grounded 3-tier octagonal stepped stone terrace and `+z` meridian walkway (`y = 0`). */
  stone: 5,
  /** Vertical archlight vernier sight-glass bars and faceted octagonal prism tip shell. */
  glass: 6,
} as const;

export type ArchlightSundialObeliskMaterialId =
  (typeof ARCHLIGHT_SUNDIAL_OBELISK_MATERIAL)[keyof typeof ARCHLIGHT_SUNDIAL_OBELISK_MATERIAL];

/** Nominal bounding dimensions of the Archlight Sundial Obelisk (metres). */
export const ARCHLIGHT_SUNDIAL_OBELISK_SIZE = {
  widthM: 9.2,
  heightM: 15.2,
  depthM: 10.6,
} as const;

export interface ArchlightSundialObeliskModel {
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
  readonly mat: ArchlightSundialObeliskMaterialId;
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
  mat: ArchlightSundialObeliskMaterialId,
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
  mat: ArchlightSundialObeliskMaterialId,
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
  mat: ArchlightSundialObeliskMaterialId,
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

/** Closed faceted bi-pyramid prism tip from `yBot` through equator `(yMid, radius)` to `yTop`. */
function addBiPyramid(
  acc: MeshAcc,
  cx: number,
  yBot: number,
  yMid: number,
  yTop: number,
  cz: number,
  radius: number,
  sides: number,
  mat: ArchlightSundialObeliskMaterialId,
  phase = 0,
): void {
  const verts: Vec3[] = [pt(cx, yBot, cz), pt(cx, yTop, cz)];
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * TAU;
    verts.push(pt(cx + Math.cos(a) * radius, yMid, cz + Math.sin(a) * radius));
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const ni = (i + 1) % sides;
    const e0 = 2 + i;
    const e1 = 2 + ni;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push({ a: e0, b: 1, c: e1, uvA: [u0, 0.5], uvB: [0.5, 1], uvC: [u1, 0.5], mat });
    tris.push({ a: 0, b: e0, c: e1, uvA: [0.5, 0], uvB: [u0, 0.5], uvC: [u1, 0.5], mat });
  }
  emitClosedSolid(acc, verts, tris, false);
}

/** Closed torus centred at `(0, cy, 0)` tilted around the X-axis by `tiltX` (preserving `x = 0` symmetry). */
function addTiltedTorusX(
  acc: MeshAcc,
  cy: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  tiltX: number,
  mat: ArchlightSundialObeliskMaterialId,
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
      const wz = ly * sxRot + lz * cxRot;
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

/** Closed capped vertical C-arc tube in the XY plane from `thetaStart` to `thetaEnd` (`thetaEnd > thetaStart`). */
function addCappedVerticalArc(
  acc: MeshAcc,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  thetaStart: number,
  thetaEnd: number,
  arcSegs: number,
  minorSegs: number,
  mat: ArchlightSundialObeliskMaterialId,
): void {
  const verts: Vec3[] = [
    pt(majorR * Math.cos(thetaStart), cy + majorR * Math.sin(thetaStart), cz),
    pt(majorR * Math.cos(thetaEnd), cy + majorR * Math.sin(thetaEnd), cz),
  ];
  const ringBase = 2;
  for (let i = 0; i <= arcSegs; i++) {
    const theta = thetaStart + (i / arcSegs) * (thetaEnd - thetaStart);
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
  for (let i = 0; i < arcSegs; i++) {
    const u0 = i / arcSegs;
    const u1 = (i + 1) / arcSegs;
    for (let j = 0; j < minorSegs; j++) {
      const nj = (j + 1) % minorSegs;
      const v0 = j / minorSegs;
      const v1 = (j + 1) / minorSegs;
      const p00 = ringBase + i * minorSegs + j;
      const p10 = ringBase + (i + 1) * minorSegs + j;
      const p11 = ringBase + (i + 1) * minorSegs + nj;
      const p01 = ringBase + i * minorSegs + nj;
      // Outward CCW winding matching vertical XY torus
      addQuad(tris, p00, p10, p11, p01, mat, [u0, v0], [u1, v0], [u1, v1], [u0, v1]);
    }
  }
  // Start cap (normal pointing along -theta tangent)
  for (let j = 0; j < minorSegs; j++) {
    const nj = (j + 1) % minorSegs;
    const p0 = ringBase + j;
    const p1 = ringBase + nj;
    tris.push({
      a: 0,
      b: p0,
      c: p1,
      uvA: [0.5, 0.5],
      uvB: [j / minorSegs, 0],
      uvC: [nj / minorSegs, 0],
      mat,
    });
  }
  // End cap (normal pointing along +theta tangent)
  const endRing = ringBase + arcSegs * minorSegs;
  for (let j = 0; j < minorSegs; j++) {
    const nj = (j + 1) % minorSegs;
    const p0 = endRing + j;
    const p1 = endRing + nj;
    tris.push({
      a: 1,
      b: p1,
      c: p0,
      uvA: [0.5, 0.5],
      uvB: [nj / minorSegs, 1],
      uvC: [j / minorSegs, 1],
      mat,
    });
  }
  emitClosedSolid(acc, verts, tris, false);
}

/** Closed 3D structural gnomon chord/strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: ArchlightSundialObeliskMaterialId,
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
 * Build the procedural M3/M6 Ringworld Archlight Calibration Obelisk (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildArchlightSundialObeliskModel(): ArchlightSundialObeliskModel {
  const M = ARCHLIGHT_SUNDIAL_OBELISK_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier octagonal stepped stone terrace (`y = 0.000 m`, `phase = pi/8`) ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 0.0, 0.0, 4.65, 4.46, 0.48, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.46, 0.0, 4.02, 3.84, 0.44, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.88, 0.0, 3.36, 3.24, 0.42, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 1.28, 0.0, 3.32, 3.32, 0.14, 8, M.trim, octPhase, false);

  // Inlaid bronze radial sundial hour-marker bars around the upper terrace deck
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const cx = Math.cos(a);
    const cz = Math.sin(a);
    addStrut(acc, [cx * 1.65, 1.44, cz * 1.65], [cx * 3.05, 1.44, cz * 3.05], 0.06, 6, M.metal);
  }

  // Projecting `+z` solstice meridian calibration walkway, stairs & sight bollards (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.35, 1.42, 0.9, 1.15, M.stone);
  addBox(acc, 0, 0.88, 4.35, 0.42, 0.08, 1.05, M.metal);
  for (let s = 0; s < 3; s++) {
    const sh = 0.28 * (3 - s);
    const sz = 5.45 + s * 0.34;
    addBox(acc, 0, 0.0, sz, 1.24, sh, 0.22, M.stone);
  }
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.38, 0.0, 5.75, 0.22, 0.96, 0.22, M.trim);
    addBox(acc, sign * 1.38, 0.94, 5.75, 0.14, 0.42, 0.14, M.accent);
  }

  // --- 2. Tapered monolithic obelisk shaft & vertical archlight vernier sight-glass bars ---
  addFrustum(acc, 0, 1.4, 0.0, 1.64, 1.26, 4.45, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 5.82, 0.0, 1.36, 1.36, 0.24, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 6.04, 0.0, 1.22, 0.88, 6.45, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 12.46, 0.0, 1.02, 1.02, 0.22, 8, M.trim, octPhase, false);

  // Recessed dark meridian shadow-grooves & translucent `glass` vernier sight-bars on `+/-z` and `+/-x`
  for (const sign of [-1, 1] as const) {
    addBox(acc, 0, 2.05, sign * 1.28, 0.36, 3.45, 0.14, M.secondary);
    addBox(acc, 0, 2.25, sign * 1.38, 0.16, 3.05, 0.08, M.glass);
    addBox(acc, 0, 6.45, sign * 0.98, 0.28, 5.45, 0.12, M.secondary);
    addBox(acc, 0, 6.65, sign * 1.06, 0.12, 5.05, 0.07, M.glass);
    addBox(acc, sign * 0.98, 6.45, 0, 0.12, 5.45, 0.24, M.secondary);
  }

  // --- 3. Twin bilaterally symmetric stepped gnomon buttress wings (`+/-x`) ---
  for (const sign of [-1, 1] as const) {
    // 3 stepped stone/primary gnomon wing tiers stepping inward as they climb (`x = +/-1.4..3.75 m`)
    addBox(acc, sign * 2.55, 1.38, 0.0, 1.12, 1.65, 0.42, M.primary);
    addBox(acc, sign * 2.22, 3.01, 0.0, 0.88, 1.85, 0.36, M.primary);
    addBox(acc, sign * 1.85, 4.84, 0.0, 0.64, 1.95, 0.3, M.primary);
    // Decorative trim ribs capping each gnomon terrace step
    addBox(acc, sign * 2.55, 2.98, 0.0, 1.18, 0.12, 0.48, M.trim);
    addBox(acc, sign * 2.22, 4.8, 0.0, 0.94, 0.12, 0.42, M.trim);
    addBox(acc, sign * 1.85, 6.74, 0.0, 0.7, 0.12, 0.36, M.trim);
    // Sweeping outer bronze gnomon sighting chord & upper stabilizer strut
    addStrut(acc, [sign * 3.72, 1.42, 0.0], [sign * 1.18, 9.25, 0.0], 0.14, 8, M.metal);
    addStrut(acc, [sign * 3.18, 3.12, 0.26], [sign * 1.34, 7.65, 0.22], 0.08, 6, M.trim);
    addStrut(acc, [sign * 3.18, 3.12, -0.26], [sign * 1.34, 7.65, -0.22], 0.08, 6, M.trim);
  }

  // --- 4. Slotted bronze zenith calibration ring & equatorial/oblique archlight tori ---
  // Twin symmetric closed bronze C-arcs forming an authentic overhead zenith light-slit (`pi/2 +/- 0.16 rad`)
  addCappedVerticalArc(
    acc,
    9.65,
    0.0,
    2.68,
    0.15,
    -Math.PI * 0.5 + 0.16,
    Math.PI * 0.5 - 0.16,
    18,
    10,
    M.metal,
  );
  addCappedVerticalArc(
    acc,
    9.65,
    0.0,
    2.68,
    0.15,
    Math.PI * 0.5 + 0.16,
    Math.PI * 1.5 - 0.16,
    18,
    10,
    M.metal,
  );
  // Equatorial horizontal bronze calibration torus & X-axis-tilted oblique archlight-plane torus
  addTiltedTorusX(acc, 9.65, 2.42, 0.12, 34, 10, 0.0, M.metal);
  addTiltedTorusX(acc, 9.65, 2.95, 0.1, 34, 10, 0.48, M.metal);
  // Inner glowing archlight vernier focus ring
  addTiltedTorusX(acc, 9.65, 1.72, 0.09, 28, 10, 0.0, M.accent);

  // Horizontal suspension spokes linking the calibration rings to the obelisk shaft
  for (const sign of [-1, 1] as const) {
    addStrut(acc, [sign * 0.96, 9.65, 0.0], [sign * 2.58, 9.65, 0.0], 0.08, 6, M.trim);
    addStrut(acc, [0.0, 9.65, sign * 0.96], [0.0, 9.65, sign * 2.34], 0.08, 6, M.trim);
  }

  // --- 5. Faceted octagonal prism tip & luminous archlight crystal core (`y = 15.20 m`) ---
  addFrustum(acc, 0, 12.66, 0.0, 0.96, 0.68, 0.36, 8, M.metal, octPhase, false);
  // Faceted octagonal translucent `glass` prism crown + glowing inner `accent` calibration core
  addBiPyramid(acc, 0, 13.0, 13.92, 14.82, 0.0, 0.64, 8, M.glass, octPhase);
  addBiPyramid(acc, 0, 13.28, 14.22, 15.2, 0.0, 0.34, 8, M.accent, octPhase);
  // 4 slender bronze zenith-sight prongs framing the faceted prism crown
  for (const [sx, sz] of [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ] as const) {
    addStrut(
      acc,
      [sx * 0.72 * Math.SQRT1_2, 12.96, sz * 0.72 * Math.SQRT1_2],
      [sx * 0.48 * Math.SQRT1_2, 14.78, sz * 0.48 * Math.SQRT1_2],
      0.055,
      6,
      M.metal,
    );
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ARCHLIGHT_SUNDIAL_OBELISK_MATERIALS };
}
