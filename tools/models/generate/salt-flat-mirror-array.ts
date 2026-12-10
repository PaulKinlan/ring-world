// Procedural M3/M6 Solar-Calibrated Salt-Flat Mirror Array Shrine (`ModelKind = 'ruin'`).
//
// M3/M6 Salt-Flat Mirror Array Shrine (~10.8 m wide x 13.6 m tall x 11.8 m deep), designed for
// `salt-flats-v1` high-albedo solar calibration shrines:
//   - 3-tier stepped hexagonal crystalline salt-stone dais grounded flush on `y = 0.000 m`
//     (`phase = pi/6` for exact `x = 0` symmetry), with a recessed mirror-salt solar basin and
//     a projecting `+z` ceremonial optical causeway, steps, and alignment bollards (`maxZ > |minZ|`)
//   - Three bilaterally symmetric angled alloy heliostat mirror frames (1 rear axial + 2 twin
//     flank heliostats) mounted on hexagonal salt-stone pedestals and tilted inward toward the
//     central focal crown
//   - Central tapered hexagonal optical focus obelisk with recessed meridian shadow-channels and
//     translucent `glass` prism light-pipes
//   - Triple concentric horizontal alloy optical-focus tori plus an X-axis-tilted solar-ecliptic
//     calibration gimbal torus and a luminous faceted solar-prism crown reaching exact `y = 13.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   optical causeway & steps facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const SALT_FLAT_MIRROR_ARRAY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `SALT_FLAT_MIRROR_ARRAY_MATERIALS`. */
export const SALT_FLAT_MIRROR_ARRAY_MATERIAL = {
  /** Tapered hexagonal optical focus obelisk masonry and upper dais platform. */
  primary: 0,
  /** Recessed dark solar-calibration basin bed and obelisk shadow-grooves. */
  secondary: 1,
  /** Alignment bollards, inner solar-flux ring, and luminous central prism focus core. */
  accent: 2,
  /** Three angled alloy heliostat gimbal frames, optical-focus tori, and focus prongs. */
  metal: 3,
  /** Hexagonal dais cornices, heliostat backing trusses, and obelisk collar moldings. */
  trim: 4,
  /** Grounded 3-tier hexagonal crystalline salt-stone dais, pedestals, and `+z` causeway. */
  stone: 5,
  /** Three angled heliostat mirror panels, crystalline mirror-salt floor, and prism crown. */
  glass: 6,
} as const;

export type SaltFlatMirrorArrayMaterialId =
  (typeof SALT_FLAT_MIRROR_ARRAY_MATERIAL)[keyof typeof SALT_FLAT_MIRROR_ARRAY_MATERIAL];

/** Nominal bounding dimensions of the Salt-Flat Mirror Array Shrine (metres). */
export const SALT_FLAT_MIRROR_ARRAY_SIZE = {
  widthM: 10.8,
  heightM: 13.6,
  depthM: 11.8,
} as const;

export interface SaltFlatMirrorArrayModel {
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
  readonly mat: SaltFlatMirrorArrayMaterialId;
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
  mat: SaltFlatMirrorArrayMaterialId,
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
  mat: SaltFlatMirrorArrayMaterialId,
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

/** Closed rotated box centred at `(cx, cy, cz)`, rotated by `pitchX` then `yawY` (proper SO(3) rotation). */
function addOrientedBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  pitchX: number,
  yawY: number,
  mat: SaltFlatMirrorArrayMaterialId,
): void {
  const cp = Math.cos(pitchX);
  const sp = Math.sin(pitchX);
  const cyaw = Math.cos(yawY);
  const syaw = Math.sin(yawY);

  const localVerts: readonly Vec3[] = [
    [-hx, -hy, -hz],
    [hx, -hy, -hz],
    [hx, -hy, hz],
    [-hx, -hy, hz],
    [-hx, hy, -hz],
    [hx, hy, -hz],
    [hx, hy, hz],
    [-hx, hy, hz],
  ];
  const verts: Vec3[] = localVerts.map(([lx, ly, lz]) => {
    // Rotate around X by pitchX, then around Y by yawY
    const y1 = ly * cp - lz * sp;
    const z1 = ly * sp + lz * cp;
    const x2 = lx * cyaw + z1 * syaw;
    const z2 = -lx * syaw + z1 * cyaw;
    return pt(cx + x2, cy + y1, cz + z2);
  });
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
  mat: SaltFlatMirrorArrayMaterialId,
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

/** Closed faceted bi-pyramid crystal from `yBot` through equator `(yMid, radius)` to `yTop`. */
function addBiPyramid(
  acc: MeshAcc,
  cx: number,
  yBot: number,
  yMid: number,
  yTop: number,
  cz: number,
  radius: number,
  sides: number,
  mat: SaltFlatMirrorArrayMaterialId,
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
  mat: SaltFlatMirrorArrayMaterialId,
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

/** Closed 3D structural strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: SaltFlatMirrorArrayMaterialId,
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

/** Add one solar-calibrated heliostat mirror assembly centred on `(hx, baseY, hz)` facing inward. */
function addHeliostat(
  acc: MeshAcc,
  hx: number,
  baseY: number,
  hz: number,
  yawY: number,
  hexPhase: number,
  M: typeof SALT_FLAT_MIRROR_ARRAY_MATERIAL,
): void {
  // Grounded hexagonal salt-stone pedestal & alloy gimbal trunnion column
  addFrustum(acc, hx, baseY, hz, 0.92, 0.72, 1.05, 6, M.stone, hexPhase, false);
  addFrustum(acc, hx, baseY + 1.02, hz, 0.78, 0.78, 0.16, 6, M.trim, hexPhase, false);
  addFrustum(acc, hx, baseY + 1.16, hz, 0.24, 0.18, 1.65, 8, M.metal, 0, true);

  // Angled alloy heliostat mirror frame & reflective `glass` collector plate tilted upward (`-0.52 rad`)
  const cy = baseY + 3.05;
  const pitchX = -0.52;
  addOrientedBox(acc, hx, cy, hz, 1.38, 1.12, 0.1, pitchX, yawY, M.metal);
  // Subtle forward offset along rotated mirror normal (`+z` local) for recessed reflective glass plate
  const ny = -Math.sin(pitchX);
  const nzLocal = Math.cos(pitchX);
  const nxWorld = nzLocal * Math.sin(yawY);
  const nzWorld = nzLocal * Math.cos(yawY);
  addOrientedBox(
    acc,
    hx + nxWorld * 0.11,
    cy + ny * 0.11,
    hz + nzWorld * 0.11,
    1.18,
    0.94,
    0.05,
    pitchX,
    yawY,
    M.glass,
  );
  // Structural trim backing bar on the rear face (`-z` local)
  addOrientedBox(
    acc,
    hx - nxWorld * 0.12,
    cy - ny * 0.12,
    hz - nzWorld * 0.12,
    1.22,
    0.16,
    0.08,
    pitchX,
    yawY,
    M.trim,
  );
}

/**
 * Build the procedural M3/M6 Salt-Flat Mirror Array Shrine (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildSaltFlatMirrorArrayModel(): SaltFlatMirrorArrayModel {
  const M = SALT_FLAT_MIRROR_ARRAY_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier hexagonal crystalline salt-stone dais (`y = 0.000 m`, `phase = pi/6`) ---
  const hexPhase = Math.PI / 6;
  addFrustum(acc, 0, 0.0, 0.0, 5.4, 5.18, 0.48, 6, M.stone, hexPhase, false);
  addFrustum(acc, 0, 0.46, 0.0, 4.72, 4.52, 0.44, 6, M.stone, hexPhase, false);
  addFrustum(acc, 0, 0.88, 0.0, 4.02, 3.88, 0.42, 6, M.primary, hexPhase, false);
  addFrustum(acc, 0, 1.28, 0.0, 3.94, 3.94, 0.14, 6, M.trim, hexPhase, false);

  // Recessed dark solar-calibration basin & crystalline mirror-salt floor disc
  addFrustum(acc, 0, 1.38, 0.0, 2.86, 2.86, 0.1, 12, M.secondary, 0, false);
  addFrustum(acc, 0, 1.46, 0.0, 2.74, 2.74, 0.06, 12, M.glass, 0, true);

  // Projecting `+z` ceremonial optical causeway, steps & twin alignment bollards (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.85, 1.54, 0.9, 1.05, M.stone);
  addBox(acc, 0, 0.88, 4.85, 1.36, 0.12, 0.92, M.trim);
  for (let s = 0; s < 3; s++) {
    const sh = 0.28 * (3 - s);
    const sz = 5.85 + s * 0.34;
    addBox(acc, 0, 0.0, sz, 1.32, sh, 0.22, M.stone);
  }
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.48, 0.0, 6.22, 0.24, 0.96, 0.24, M.trim);
    addBox(acc, sign * 1.48, 0.94, 6.22, 0.16, 0.42, 0.16, M.accent);
  }

  // --- 2. Three bilaterally symmetric angled alloy heliostat mirror frames ---
  // Rear axial heliostat at `(0, 1.38, -3.55)` facing `+z` toward center (`yaw = 0`)
  addHeliostat(acc, 0.0, 1.38, -3.55, 0.0, hexPhase, M);
  // Twin symmetric flank heliostats at `(+/-3.18, 1.38, +1.72)` angled inward (`yaw = -/+2.10 rad`)
  const flankYaw = Math.atan2(-3.18, -1.72);
  addHeliostat(acc, 3.18, 1.38, 1.72, flankYaw, hexPhase, M);
  addHeliostat(acc, -3.18, 1.38, 1.72, -flankYaw, hexPhase, M);

  // --- 3. Central tapered hexagonal optical focus obelisk & prism light-pipes ---
  addFrustum(acc, 0, 1.5, 0.0, 1.62, 1.24, 3.85, 6, M.primary, hexPhase, false);
  addFrustum(acc, 0, 5.32, 0.0, 1.34, 1.34, 0.22, 6, M.trim, hexPhase, false);
  addFrustum(acc, 0, 5.52, 0.0, 1.18, 0.84, 5.25, 6, M.primary, hexPhase, false);
  addFrustum(acc, 0, 10.74, 0.0, 0.96, 0.96, 0.22, 6, M.trim, hexPhase, false);

  // Recessed shadow channels & translucent `glass` prism light-pipes on `+/-x` and `+/-z`
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.28, 2.05, 0.0, 0.12, 2.95, 0.3, M.secondary);
    addBox(acc, 0.0, 2.05, sign * 1.28, 0.3, 2.95, 0.12, M.secondary);
    addBox(acc, sign * 1.02, 5.95, 0.0, 0.1, 4.35, 0.18, M.glass);
    addBox(acc, 0.0, 5.95, sign * 1.02, 0.18, 4.35, 0.1, M.glass);
  }

  // --- 4. Triple concentric horizontal alloy focus tori & X-tilted solar-ecliptic gimbal ---
  addTiltedTorusX(acc, 6.85, 2.45, 0.12, 32, 10, 0.0, M.metal);
  addTiltedTorusX(acc, 8.45, 2.04, 0.11, 28, 10, 0.0, M.accent);
  addTiltedTorusX(acc, 10.05, 1.64, 0.11, 24, 10, 0.0, M.metal);
  // Oblique X-axis-tilted solar-ecliptic gimbal torus (`x = 0` symmetric)
  addTiltedTorusX(acc, 8.45, 2.78, 0.1, 30, 10, 0.44, M.metal);

  // Radial calibration spokes linking focus rings to the obelisk shaft
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    const cx = Math.cos(a);
    const cz = Math.sin(a);
    addStrut(acc, [cx * 1.08, 6.85, cz * 1.08], [cx * 2.36, 6.85, cz * 2.36], 0.07, 6, M.trim);
    addStrut(acc, [cx * 0.96, 8.45, cz * 0.96], [cx * 1.96, 8.45, cz * 1.96], 0.07, 6, M.trim);
  }

  // --- 5. Faceted solar-collector prism crown & 4 focus prongs (`y = 13.60 m`) ---
  addFrustum(acc, 0, 10.94, 0.0, 0.88, 0.62, 0.36, 6, M.metal, hexPhase, false);
  addBiPyramid(acc, 0, 11.28, 12.22, 13.16, 0.0, 0.62, 8, M.glass, Math.PI / 8);
  addBiPyramid(acc, 0, 11.58, 12.6, 13.6, 0.0, 0.32, 6, M.accent, hexPhase);
  for (const [sx, sz] of [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ] as const) {
    addStrut(
      acc,
      [sx * 0.68 * Math.SQRT1_2, 11.24, sz * 0.68 * Math.SQRT1_2],
      [sx * 0.46 * Math.SQRT1_2, 13.22, sz * 0.46 * Math.SQRT1_2],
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

  return { mesh, materials: SALT_FLAT_MIRROR_ARRAY_MATERIALS };
}
