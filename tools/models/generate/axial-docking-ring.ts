// Procedural M6 Axial Docking Ring generator (`ModelKind = 'station'`).
//
// M6 Beyond the Ring — O'Neill End-Cap Zero-G Axial Docking Collar (~12.8 m wide x 12.6 m tall x
// 10.6 m deep): an octagonal pressurized end-cap docking collar for orbital transfer ships:
//   - Grounded armoured structural hull-mount cradle plinth (`y = 0.000..1.55 m`) with twin
//     splayed cradle piers, bracing struts, and central thrust abutment supporting the ring
//   - Massive octagonal pressurized docking bulkhead collar centred on `(0, 6.20, 0)` (`outerR =
//     4.55 m`, clear central airlock bore `innerR = 3.10 m`), framed by concentric outer and
//     forward alignment docking ring tori
//   - Illuminated octagonal `glass` airlock observation viewport ring around the `+z` docking
//     bulkhead plus a crown flight-control observation blister at 12 o'clock
//   - 4 symmetric radial magnetic grapple capture arms (`+/-45 deg, +/-135 deg`) with turret
//     bases, twin hydraulic linkage struts, and magnetic capture jaws extending forward to
//     `z = +5.35 m` (`maxZ > |minZ|`)
//   - 4 radial telemetry antenna masts & docking approach alignment strobe lights crowning the
//     structure up to exact `y = 12.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   pressurized docking approach collar & magnetic grapple jaws facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const AXIAL_DOCKING_RING_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `AXIAL_DOCKING_RING_MATERIALS`. */
export const AXIAL_DOCKING_RING_MATERIAL = {
  /** Octagonal pressurized outer docking bulkhead segments and forward approach flange. */
  primary: 0,
  /** Recessed zero-G inner docking bore liner, rear umbilical airlock sleeve, and dampers. */
  secondary: 1,
  /** 8 approach alignment strobe lights, 4 grapple lock-on cores, and telemetry strobe tips. */
  accent: 2,
  /** Outer & inner docking ring tori, 4 radial magnetic grapple arms, and telemetry masts. */
  metal: 3,
  /** Octagonal radial rib bulkheads, pressure clamps, bumper guide fins, and blister frame. */
  trim: 4,
  /** Grounded armoured hull-mount cradle plinth, splayed piers, and thrust abutment (`y = 0`). */
  stone: 5,
  /** Illuminated circular glass airlock observation ring viewports and crown control blister. */
  glass: 6,
} as const;

export type AxialDockingRingMaterialId =
  (typeof AXIAL_DOCKING_RING_MATERIAL)[keyof typeof AXIAL_DOCKING_RING_MATERIAL];

/** Nominal bounding dimensions of the Axial Docking Ring (metres). */
export const AXIAL_DOCKING_RING_SIZE = {
  widthM: 12.8,
  heightM: 12.6,
  depthM: 10.6,
} as const;

export interface AxialDockingRingModel {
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
  readonly mat: AxialDockingRingMaterialId;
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
  mat: AxialDockingRingMaterialId,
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
  mat: AxialDockingRingMaterialId,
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

/**
 * Closed rectangular block positioned in the docking ring's XY radial frame at azimuth `theta`
 * around centre `(0, ringY, cz)`, spanning radial `[rIn, rOut]`, tangential `[-ht, +ht]`, and
 * axial `[-hz, +hz]`. Strictly right-handed outward CCW for all `theta`.
 */
function addRingSegmentBox(
  acc: MeshAcc,
  ringY: number,
  cz: number,
  theta: number,
  rIn: number,
  rOut: number,
  htIn: number,
  htOut: number,
  hz: number,
  mat: AxialDockingRingMaterialId,
): void {
  const ct = Math.cos(theta);
  const st = Math.sin(theta);
  // Right-handed local basis: +X_loc = radial (ct, st, 0), +Y_loc = tangent (-st, ct, 0), +Z_loc = (0, 0, 1)
  const xform = (r: number, t: number, z: number): Vec3 =>
    pt(r * ct - t * st, ringY + r * st + t * ct, cz + z);

  const verts: Vec3[] = [
    xform(rIn, -htIn, -hz), // 0
    xform(rOut, -htOut, -hz), // 1
    xform(rOut, -htOut, hz), // 2
    xform(rIn, -htIn, hz), // 3
    xform(rIn, htIn, -hz), // 4
    xform(rOut, htOut, -hz), // 5
    xform(rOut, htOut, hz), // 6
    xform(rIn, htIn, hz), // 7
  ];
  const tris: TriSpec[] = [];
  addQuad(tris, 0, 1, 2, 3, mat); // -tangent
  addQuad(tris, 4, 7, 6, 5, mat); // +tangent
  addQuad(tris, 3, 2, 6, 7, mat); // +z front
  addQuad(tris, 1, 0, 4, 5, mat); // -z back
  addQuad(tris, 2, 1, 5, 6, mat); // +radial outer
  addQuad(tris, 0, 3, 7, 4, mat); // -radial inner
  emitClosedSolid(acc, verts, tris, false);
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
  mat: AxialDockingRingMaterialId,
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
  mat: AxialDockingRingMaterialId,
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
  mat: AxialDockingRingMaterialId,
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

/** Closed 3D structural strut/grapple arm between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: AxialDockingRingMaterialId,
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
 * Build the procedural M6 O'Neill End-Cap Zero-G Axial Docking Collar (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildAxialDockingRingModel(): AxialDockingRingModel {
  const M = AXIAL_DOCKING_RING_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const ringY = 6.2;

  // --- 1. Grounded armoured hull-mount cradle plinth & splayed piers (`min.y === 0`) ---
  addBox(acc, 0, 0.0, -0.25, 4.95, 0.58, 3.15, M.stone);
  addBox(acc, 0, 0.56, -0.25, 4.35, 0.42, 2.75, M.stone);
  addBox(acc, 0, 0.96, -0.25, 3.65, 0.24, 2.35, M.trim);
  // Central lower ring saddle pier
  addBox(acc, 0, 1.18, 0.15, 1.65, 1.08, 1.95, M.stone);

  // Twin splayed structural hull-mount cradle piers & diagonal shock struts (`+/-x`)
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 3.85, 0.0, 0.1, 0.92, 1.65, 2.35, M.stone);
    addBox(acc, sign * 3.85, 1.62, 0.1, 0.82, 0.24, 2.15, M.trim);
    // Twin diagonal cradle struts bracing the octagonal collar waist (staggered z -> 0 shared verts)
    addStrut(acc, [sign * 3.95, 1.75, 1.28], [sign * 4.55, 4.45, 1.12], 0.22, 10, M.metal);
    addStrut(acc, [sign * 3.95, 1.75, -1.08], [sign * 4.55, 4.45, -1.02], 0.22, 10, M.metal);
    // Inner stability tie-struts
    addStrut(acc, [sign * 2.85, 1.15, 1.48], [sign * 2.35, 2.55, 1.25], 0.16, 8, M.metal);
    addStrut(acc, [sign * 2.85, 1.15, -1.32], [sign * 2.35, 2.55, -1.15], 0.16, 8, M.metal);
  }

  // --- 2. Octagonal pressurized docking bulkhead collar & concentric docking ring tori ---
  // 8 octagonal hull bulkhead segments around `(0, ringY, 0)` (clear central bore `rIn = 3.12 m`)
  const octCount = 8;
  for (let i = 0; i < octCount; i++) {
    const theta = (i / octCount) * TAU + Math.PI / 8;
    // Main pressurized hull collar segment (`z = -2.15..+2.55 m`)
    addRingSegmentBox(acc, ringY, 0.2, theta, 3.24, 4.55, 1.32, 1.84, 2.32, M.primary);
    // Dark recessed inner zero-G docking vestibule liner (`r = 3.04..3.28 m`)
    addRingSegmentBox(acc, ringY, 0.2, theta, 3.02, 3.28, 1.22, 1.32, 2.18, M.secondary);
    // Rear (-z) pressurized umbilical sleeve extension (`z = -3.85..-2.05 m`)
    addRingSegmentBox(acc, ringY, -2.95, theta, 3.16, 3.92, 1.28, 1.58, 0.92, M.secondary);
    // Forward (+z) stepped docking approach flange (`z = +2.45..+3.55 m`)
    addRingSegmentBox(acc, ringY, 3.0, theta, 3.12, 3.88, 1.24, 1.54, 0.56, M.primary);

    // Illuminated translucent `glass` airlock observation viewport inlaid on the `+z` docking face
    addRingSegmentBox(acc, ringY, 2.54, theta, 3.82, 4.34, 0.92, 1.06, 0.18, M.trim);
    addRingSegmentBox(acc, ringY, 2.66, theta, 3.9, 4.26, 0.78, 0.88, 0.12, M.glass);

    // Approach alignment strobe light bar on the forward docking flange (`z = +3.60 m`)
    addRingSegmentBox(acc, ringY, 3.6, theta, 3.38, 3.62, 0.34, 0.38, 0.08, M.accent);
  }

  // 8 radial structural bulkhead rib clamps at the octagonal vertices (`i * PI / 4`)
  for (let i = 0; i < octCount; i++) {
    const theta = (i / octCount) * TAU;
    addRingSegmentBox(acc, ringY, 0.2, theta, 3.18, 4.78, 0.18, 0.24, 2.52, M.trim);
    // Forward bumper guide fin on the `+z` capture rim
    addRingSegmentBox(acc, ringY, 3.15, theta, 3.74, 4.24, 0.14, 0.12, 0.68, M.trim);
  }

  // Massive concentric structural metal docking ring tori (vertical in XY plane)
  // Outer pressure-frame collar torus (`majorR = 4.74 m`)
  addVerticalTorus(acc, ringY, 0.2, 4.74, 0.24, 42, 14, M.metal);
  // Forward pressurized alignment guide ring torus (`majorR = 3.22 m`, `z = +3.68 m`)
  addVerticalTorus(acc, ringY, 3.68, 3.22, 0.18, 42, 14, M.metal);
  // Rear umbilical flange ring torus (`majorR = 4.02 m`, `z = -3.72 m`)
  addVerticalTorus(acc, ringY, -3.72, 4.02, 0.16, 38, 12, M.metal);
  // Inner pressurized airlock sealing gasket torus (`majorR = 3.04 m`, `z = +2.42 m`)
  addVerticalTorus(acc, ringY, 2.42, 3.04, 0.11, 32, 10, M.trim);

  // --- 3. 4 Symmetric radial magnetic grapple capture arms extending forward to z = +5.35 m ---
  const grappleAngles = [Math.PI * 0.25, Math.PI * 0.75, -Math.PI * 0.25, -Math.PI * 0.75] as const;
  for (const ang of grappleAngles) {
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    // Radial turret housing mounted on outer collar (`r = 4.75..5.45 m`, `z = +1.85 m`)
    addRingSegmentBox(acc, ringY, 1.85, ang, 4.45, 5.45, 0.42, 0.36, 0.64, M.primary);
    addRingSegmentBox(acc, ringY, 2.38, ang, 4.65, 5.32, 0.34, 0.3, 0.22, M.trim);

    // Outer shoulder joint -> forward articulated elbow -> inward magnetic capture claw (`z = +5.25 m`)
    const shoulderA: Vec3 = [ca * 5.22 - sa * 0.22, ringY + sa * 5.22 + ca * 0.22, 2.42];
    const shoulderB: Vec3 = [ca * 5.22 + sa * 0.22, ringY + sa * 5.22 - ca * 0.22, 2.42];
    const elbow: Vec3 = [ca * 5.15, ringY + sa * 5.15, 4.25];
    const clawTip: Vec3 = [ca * 3.85, ringY + sa * 3.85, 5.22];

    // Twin hydraulic upper linkage struts (staggered endpoints -> 0 shared vertices)
    addStrut(
      acc,
      shoulderA,
      [elbow[0] - sa * 0.18, elbow[1] + ca * 0.18, elbow[2]],
      0.11,
      8,
      M.metal,
    );
    addStrut(
      acc,
      shoulderB,
      [elbow[0] + sa * 0.18, elbow[1] - ca * 0.18, elbow[2]],
      0.11,
      8,
      M.metal,
    );
    // Forearm grapple boom angling inward toward the approach axis
    addStrut(acc, [elbow[0], elbow[1], elbow[2] + 0.08], clawTip, 0.14, 10, M.metal);
    // Elbow actuator drum & magnetic capture claw pad
    addRingSegmentBox(acc, ringY, 4.26, ang, 4.92, 5.38, 0.3, 0.28, 0.24, M.secondary);
    addRingSegmentBox(acc, ringY, 5.22, ang, 3.58, 4.12, 0.36, 0.32, 0.26, M.trim);
    // Glowing magnetic lock-on indicator core at the capture jaw (`z = +5.44 m` -> `maxZ > |minZ|`)
    addRingSegmentBox(acc, ringY, 5.44, ang, 3.7, 3.98, 0.22, 0.2, 0.09, M.accent);
  }

  // --- 4. Crown flight-control observation blister & 4 radial telemetry antenna masts ---
  // 12-o'clock flight-control observation blister (`y = 10.65..11.65 m`)
  addBox(acc, 0, 10.65, 0.65, 1.38, 0.36, 1.42, M.trim);
  addBox(acc, 0, 10.98, 0.72, 1.18, 0.62, 1.12, M.glass);
  addBox(acc, 0, 11.56, 0.65, 1.32, 0.2, 1.26, M.primary);

  // Twin crown telemetry antenna masts flanking the observation blister (`y` up to `12.60 m`)
  for (const sign of [-1, 1] as const) {
    addFrustum(acc, sign * 0.92, 11.72, 0.55, 0.14, 0.08, 0.56, 8, M.metal, 0, false);
    addCone(acc, sign * 0.92, 12.26, 0.55, 0.085, 0.34, 8, M.accent, 0);

    // Side cardinal (`+/-x`) lateral docking radar & telemetry booms (`x = +/-6.40 m`, `widthM = 12.8 m`)
    addStrut(acc, [sign * 4.72, ringY, 0.2], [sign * 6.26, ringY, 0.2], 0.14, 10, M.metal);
    addStrut(
      acc,
      [sign * 4.55, ringY + 0.85, 0.2],
      [sign * 5.85, ringY + 0.1, 0.2],
      0.075,
      8,
      M.metal,
    );
    addStrut(
      acc,
      [sign * 4.55, ringY - 0.85, 0.2],
      [sign * 5.85, ringY - 0.1, 0.2],
      0.075,
      8,
      M.metal,
    );
    addBox(acc, sign * 6.32, ringY - 0.42, 0.2, 0.1, 0.84, 0.44, M.trim);
    addBox(acc, sign * 6.42, ringY - 0.16, 0.2, 0.05, 0.32, 0.18, M.accent);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: AXIAL_DOCKING_RING_MATERIALS };
}
