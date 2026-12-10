// Procedural M6 O'Neill Mirror-Array Pylon generator (`ModelKind = 'station'`).
//
// M6 Beyond the Ring — O'Neill Cylinder Solar Mirror-Truss Pylon (~13.6 m wide x 14.8 m tall x
// 11.4 m deep): an orbital heliostat superstructure mounted on the cylinder exterior rim to steer
// starlight through Option B window strips while hosting axial transfer beacons:
//   - Heavy octagonal armoured hull-anchor pedestal grounded flush on `y = 0.000 m` with 4 splayed
//     deck-anchor footing pads and a projecting `+z` docking apron & guide-rail cradle
//     (`maxZ > |minZ|`)
//   - Towering 4-chord open lattice space-truss spire (`y = 1.15..11.20 m`) with 5 bays of
//     staggered diagonal X-bracing struts, internal torque core, and structural node collars
//   - Massive bronze gimbal ring torus (`majorR = 2.55 m`, `y = 7.40 m`) with orthogonal trunnion
//     pivot axles and twin sweeping angled 45° reflective solar mirror wings flanking `+/-x`
//     (`x = +/-6.80 m`), each carrying a 3x2 array of beveled `glass` heliostat mirror panes over
//     dark rear thermal radiator baffles and wingtip attitude beacons
//   - Upper docking beacon mast (`y = 11.20..14.80 m`) with optical lens drum, telemetry cross-arm,
//     and zenith strobe finial reaching exact `y = 14.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   docking apron & 45° mirror reflection aperture facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ONEILL_MIRROR_ARRAY_PYLON_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ONEILL_MIRROR_ARRAY_PYLON_MATERIALS`. */
export const ONEILL_MIRROR_ARRAY_PYLON_MATERIAL = {
  /** Twin 45° mirror wing carrier frames, gimbal drive gearbox housing, and docking collar. */
  primary: 0,
  /** Rear thermal radiator baffles behind mirror wings and lower internal pylon torque shaft. */
  secondary: 1,
  /** Upper docking beacon core, zenith strobe finial, wingtip alignment beacons, and guide bars. */
  accent: 2,
  /** Towering 4-chord space-truss spire, diagonal X-braces, bronze gimbal ring torus, and mast. */
  metal: 3,
  /** Wing leading-edge actuator fairings, truss node collars, and `+z` docking fender rails. */
  trim: 4,
  /** Grounded octagonal hull-anchor pedestal, 4 splayed footing pads, and `+z` cradle abutment. */
  stone: 5,
  /** Segmented 3x2 reflective heliostat mirror facets on both 45° wings and beacon optical drum. */
  glass: 6,
} as const;

export type OneillMirrorArrayPylonMaterialId =
  (typeof ONEILL_MIRROR_ARRAY_PYLON_MATERIAL)[keyof typeof ONEILL_MIRROR_ARRAY_PYLON_MATERIAL];

/** Nominal bounding dimensions of the O'Neill Mirror-Array Pylon (metres). */
export const ONEILL_MIRROR_ARRAY_PYLON_SIZE = {
  widthM: 13.6,
  heightM: 14.8,
  depthM: 11.4,
} as const;

export interface OneillMirrorArrayPylonModel {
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
  readonly mat: OneillMirrorArrayPylonMaterialId;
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
  mat: OneillMirrorArrayPylonMaterialId,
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
  mat: OneillMirrorArrayPylonMaterialId,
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
 * Closed rectangular solid rotated around the X axis by `pitchRad` around pivot `(cx, cy, cz)`.
 * Preserves exact `x = 0` symmetry when mirrored at `+/-cx` and guarantees outward CCW winding.
 */
function addPitchBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  localOffY: number,
  localOffZ: number,
  hx: number,
  hy: number,
  hz: number,
  pitchRad: number,
  mat: OneillMirrorArrayPylonMaterialId,
): void {
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  const xform = (lx: number, ly: number, lz: number): Vec3 => {
    const oy = ly + localOffY;
    const oz = lz + localOffZ;
    return pt(cx + lx, cy + oy * cp - oz * sp, cz + oy * sp + oz * cp);
  };
  const verts: Vec3[] = [
    xform(-hx, -hy, -hz), // 0
    xform(hx, -hy, -hz), // 1
    xform(hx, -hy, hz), // 2
    xform(-hx, -hy, hz), // 3
    xform(-hx, hy, -hz), // 4
    xform(hx, hy, -hz), // 5
    xform(hx, hy, hz), // 6
    xform(-hx, hy, hz), // 7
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

/** Closed vertical frustum/prism centred at `(cx, y0..y0+height, cz)`. */
function addFrustum(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r0: number,
  r1: number,
  height: number,
  sides: number,
  mat: OneillMirrorArrayPylonMaterialId,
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
  mat: OneillMirrorArrayPylonMaterialId,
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

/** Closed 3D structural space-truss strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: OneillMirrorArrayPylonMaterialId,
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

/** Closed gimbal torus rotated around the X axis by `pitchRad` centred at `(cx, cy, cz)`. */
function addGimbalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  pitchRad: number,
  mat: OneillMirrorArrayPylonMaterialId,
): void {
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  const verts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const theta = (i / majorSegs) * TAU;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    for (let j = 0; j < minorSegs; j++) {
      const phi = (j / minorSegs) * TAU;
      const cphi = Math.cos(phi);
      const sphi = Math.sin(phi);
      const r = majorR + minorR * cphi;
      const lx = r * ct;
      const ly = minorR * sphi;
      const lz = r * st;
      verts.push(pt(cx + lx, cy + ly * cp - lz * sp, cz + ly * sp + lz * cp));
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
 * Build the procedural M6 O'Neill Cylinder Solar Mirror-Truss Pylon (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildOneillMirrorArrayPylonModel(): OneillMirrorArrayPylonModel {
  const M = ONEILL_MIRROR_ARRAY_PYLON_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Armoured octagonal hull-anchor pedestal & +z docking apron (`min.y === 0`) ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 0.0, 0, 3.85, 3.45, 0.65, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.62, 0, 3.12, 2.74, 0.58, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.18, 0, 2.48, 2.28, 0.24, 8, M.trim, octPhase, false);

  // 4 splayed deck-anchor footing pads anchored flush on y = 0
  const padAngles = [Math.PI * 0.25, Math.PI * 0.75, -Math.PI * 0.25, -Math.PI * 0.75] as const;
  for (const ang of padAngles) {
    const px = Math.cos(ang) * 3.85;
    const pz = Math.sin(ang) * 3.85;
    addFrustum(acc, px, 0.0, pz, 0.78, 0.54, 0.46, 8, M.stone, 0, false);
    addStrut(acc, [px * 0.94, 0.42, pz * 0.94], [px * 0.44, 1.85, pz * 0.44], 0.16, 8, M.metal);
  }

  // Projecting `+z` orbital transfer docking apron & guide-rail fenders (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.75, 1.95, 0.56, 1.45, M.stone);
  addBox(acc, 0, 0.54, 4.82, 1.72, 0.14, 1.24, M.primary);
  for (const sign of [-1, 1] as const) {
    // Docking alignment guide rails & illuminated approach strips
    addBox(acc, sign * 1.56, 0.66, 4.85, 0.14, 0.34, 1.18, M.trim);
    addBox(acc, sign * 1.56, 1.0, 4.85, 0.09, 0.08, 1.04, M.accent);
    // Forward mooring shock bollards
    addFrustum(acc, sign * 1.62, 0.54, 6.02, 0.16, 0.14, 0.54, 8, M.metal, 0, false);
  }

  // --- 2. Towering 4-chord open lattice space-truss spire (`y = 1.15..11.20 m`) ---
  // Internal dark cylindrical torque core shaft
  addFrustum(acc, 0, 1.38, 0, 0.78, 0.56, 5.2, 12, M.secondary, 0, true);
  addFrustum(acc, 0, 8.65, 0, 0.54, 0.42, 2.55, 12, M.secondary, 0, true);

  // 5 stacked truss bays tapering cleanly from half-span 1.48 m at base to 0.78 m at y = 11.20 m
  const bayYs = [1.35, 3.25, 5.2, 7.4, 9.35, 11.2] as const;
  const baySpans = [1.48, 1.34, 1.18, 1.04, 0.9, 0.78] as const;
  const cornerSigns: readonly [number, number][] = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ];

  // 4 continuous tapered primary chord columns
  for (const [sx, sz] of cornerSigns) {
    addStrut(acc, [sx * 1.48, 1.28, sz * 1.48], [sx * 0.78, 11.24, sz * 0.78], 0.115, 8, M.metal);
  }

  // Horizontal bay rings, node collars & staggered diagonal X-bracing per bay
  for (let b = 0; b < bayYs.length; b++) {
    const y = at(bayYs, b);
    const sp = at(baySpans, b);
    // Corner node gusset collars
    for (const [sx, sz] of cornerSigns) {
      addFrustum(acc, sx * sp, y - 0.12, sz * sp, 0.17, 0.17, 0.24, 8, M.trim, 0, false);
    }
    // Horizontal bay girth beams (staggered y by +/-0.02 so X-beams & Z-beams never share verts)
    for (const sz of [-1, 1] as const) {
      addStrut(acc, [-sp, y, sz * sp], [sp, y, sz * sp], 0.068, 8, M.metal);
    }
    for (const sx of [-1, 1] as const) {
      addStrut(acc, [sx * sp, y + 0.02, -sp], [sx * sp, y + 0.02, sp], 0.068, 8, M.metal);
    }

    // Diagonal X-bracing on all 4 faces of bay `b -> b+1`
    if (b + 1 < bayYs.length) {
      const yNext = at(bayYs, b + 1);
      const spNext = at(baySpans, b + 1);
      // Skip front/back X-brace right across the gimbal bay (`b === 2`) to leave clear ring aperture
      if (b !== 2) {
        for (const sz of [-1, 1] as const) {
          addStrut(
            acc,
            [-sp, y + 0.06, sz * (sp + 0.03)],
            [spNext, yNext - 0.06, sz * (spNext + 0.03)],
            0.052,
            6,
            M.metal,
          );
          addStrut(
            acc,
            [sp, y + 0.08, sz * (sp - 0.03)],
            [-spNext, yNext - 0.08, sz * (spNext - 0.03)],
            0.052,
            6,
            M.metal,
          );
        }
      }
      for (const sx of [-1, 1] as const) {
        addStrut(
          acc,
          [sx * (sp + 0.03), y + 0.06, -sp],
          [sx * (spNext + 0.03), yNext - 0.06, spNext],
          0.052,
          6,
          M.metal,
        );
        addStrut(
          acc,
          [sx * (sp - 0.03), y + 0.08, sp],
          [sx * (spNext - 0.03), yNext - 0.08, -spNext],
          0.052,
          6,
          M.metal,
        );
      }
    }
  }

  // --- 3. Central bronze gimbal ring torus, drive gearbox & twin 45° reflective mirror wings ---
  const gimbalY = 7.4;
  const mirrorPitch = Math.PI / 4; // 45° heliostat mirror reflection angle
  // Central gimbal drive gearbox housing
  addFrustum(acc, 0, gimbalY - 0.85, 0, 1.32, 1.32, 1.7, 12, M.primary, 0, false);
  addFrustum(acc, 0, gimbalY - 0.96, 0, 1.42, 1.42, 0.14, 12, M.trim, 0, false);
  addFrustum(acc, 0, gimbalY + 0.82, 0, 1.42, 1.42, 0.14, 12, M.trim, 0, false);

  // Massive outer bronze gimbal ring torus tilted 45° to match mirror plane + horizontal azimuth ring
  addGimbalTorus(acc, 0, gimbalY, 0, 2.55, 0.18, 36, 12, mirrorPitch, M.metal);
  addGimbalTorus(acc, 0, gimbalY, 0, 2.18, 0.11, 30, 10, 0, M.metal);

  // Horizontal X-axis trunnion pivot boom spanning between both mirror wings (`x = -6.55..+6.55 m`)
  addStrut(acc, [-6.55, gimbalY, 0], [6.55, gimbalY, 0], 0.18, 12, M.metal);

  // Twin sweeping symmetrical 45° solar mirror wings flanking +/-x (`widthM = 13.6 m`)
  for (const sign of [-1, 1] as const) {
    // Wing structural carrier frame backing (`x = 2.05..6.65 m`, span 4.6 m, chord 4.2 m)
    const wingCx = sign * 4.35;
    addPitchBox(acc, wingCx, gimbalY, 0, 0, 0, 2.3, 0.12, 2.1, mirrorPitch, M.primary);
    // Leading & trailing aerodynamic/actuator trim rails along +/-chord edges
    addPitchBox(acc, wingCx, gimbalY, 0, 0.04, 2.14, 2.34, 0.16, 0.12, mirrorPitch, M.trim);
    addPitchBox(acc, wingCx, gimbalY, 0, 0.04, -2.14, 2.34, 0.16, 0.12, mirrorPitch, M.trim);
    // Wingtip end-cap fairing (`x = +/-6.72 m`) & glowing attitude marker beacon (`+/-6.82 m`)
    addPitchBox(acc, sign * 6.72, gimbalY, 0, 0.02, 0, 0.1, 0.22, 2.22, mirrorPitch, M.trim);
    addPitchBox(acc, sign * 6.84, gimbalY, 0, 0.04, 0, 0.06, 0.14, 0.56, mirrorPitch, M.accent);

    // 3x2 Segmented beveled reflective `glass` heliostat mirror panes on the `+y/+z` sunward face
    for (let col = 0; col < 3; col++) {
      const paneCx = sign * (2.82 + col * 1.52);
      for (const rowSign of [-1, 1] as const) {
        addPitchBox(
          acc,
          paneCx,
          gimbalY,
          0,
          0.16,
          rowSign * 1.0,
          0.68,
          0.06,
          0.92,
          mirrorPitch,
          M.glass,
        );
      }
    }

    // Rear dark thermal radiator louver fins on the shaded underside (`localOffY = -0.20`)
    for (let fin = 0; fin < 3; fin++) {
      const finCx = sign * (2.82 + fin * 1.52);
      addPitchBox(acc, finCx, gimbalY, 0, -0.21, 0, 0.56, 0.09, 1.65, mirrorPitch, M.secondary);
    }

    // Diagonal tension struts bracing each mirror wing back to the central pylon truss
    addStrut(acc, [sign * 1.02, 5.28, 0.05], [sign * 4.15, gimbalY - 0.22, 0.05], 0.09, 8, M.metal);
    addStrut(
      acc,
      [sign * 0.92, 9.42, -0.05],
      [sign * 4.05, gimbalY + 0.22, -0.05],
      0.09,
      8,
      M.metal,
    );
  }

  // --- 4. Upper docking beacon mast, optical lens drum & telemetry cross-arm (`y = 14.80 m`) ---
  // Top truss crown deck collar (`y = 11.20..11.62 m`)
  addFrustum(acc, 0, 11.2, 0, 1.24, 0.94, 0.42, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 11.6, 0, 0.88, 0.72, 0.18, 8, M.trim, octPhase, false);

  // Docking beacon mast shaft (`y = 11.76..13.28 m`)
  addFrustum(acc, 0, 11.76, 0, 0.3, 0.22, 1.52, 12, M.metal, 0, true);
  // Circular telemetry ring torus & horizontal dipole cross-arm (`y = 12.68 m`)
  addGimbalTorus(acc, 0, 12.68, 0, 1.08, 0.06, 24, 8, 0, M.metal);
  addBox(acc, 0, 12.64, 0, 1.88, 0.08, 0.08, M.metal);
  for (const sign of [-1, 1] as const) {
    addFrustum(acc, sign * 1.84, 12.48, 0, 0.1, 0.06, 0.44, 8, M.accent, 0, false);
  }

  // Docking beacon optical lens glass drum & inner glowing strobe core (`y = 13.26..14.08 m`)
  addFrustum(acc, 0, 13.26, 0, 0.46, 0.46, 0.82, 14, M.glass, 0, true);
  addFrustum(acc, 0, 13.36, 0, 0.24, 0.24, 0.62, 10, M.accent, 0, true);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    addFrustum(
      acc,
      Math.cos(a) * 0.5,
      13.22,
      Math.sin(a) * 0.5,
      0.036,
      0.036,
      0.9,
      6,
      M.metal,
      0,
      false,
    );
  }

  // Upper beacon cap & zenith docking strobe finial reaching exact `y = 14.80 m`
  addFrustum(acc, 0, 14.06, 0, 0.54, 0.18, 0.3, 14, M.metal, 0, false);
  addCone(acc, 0, 14.34, 0, 0.14, 0.46, 10, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ONEILL_MIRROR_ARRAY_PYLON_MATERIALS };
}
