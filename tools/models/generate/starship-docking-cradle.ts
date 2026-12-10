// Procedural M6 Starship Docking Cradle generator (`ModelKind = 'station'`).
//
// M6 Rim-Port Orbital Jump-Ship Service Cradle & Fuel Gantry (~13.8 m wide x 13.4 m tall x
// 15.2 m deep), pairing 1:1 with `craft/orbital-jump-ship` and the Rim-Port hangar deck:
//   - Armoured ferro-basalt blast-apron landing pad grounded flush on `y = 0.000 m` with recessed
//     centerline flame-deflector grate trough, perimeter guidance strobes, and a sloped `+z`
//     crew & service-vehicle boarding approach ramp extending to `z = +8.35 m` (`maxZ > |minZ|`)
//   - 4 articulated starship fuselage cradle chocks (`+/-x, +/-z`) contoured along centerline to
//     cradle an orbital jump-ship cleanly during turnaround
//   - Twin symmetrical braced gantry service towers (`x = +/-5.20 m`, `y = 0.65..10.65 m`) with
//     staggered open space-truss X-bracing, elevated launch-control `glass` observation bays,
//     4 cryogenic LH2/LOX propellant storage cylinders with feeder manifolds, and twin inward-
//     reaching articulated swing-arm umbilical fuel booms
//   - Overhead maintenance bridge truss spanning between both towers (`y = 10.65..11.65 m`) with
//     central optical docking-alignment sensor pod and twin orbital-clearance strobe masts
//     reaching exact `y = 13.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   sloped crew/service approach ramp facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const STARSHIP_DOCKING_CRADLE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `STARSHIP_DOCKING_CRADLE_MATERIALS`. */
export const STARSHIP_DOCKING_CRADLE_MATERIAL = {
  /** Twin gantry tower housings, 4 starship fuselage cradle chocks, and overhead bridge deck. */
  primary: 0,
  /** Recessed centerline blast-deflector trench grates, cryogenic manifolds, and soffit beams. */
  secondary: 1,
  /** 8 landing-pad perimeter strobes, `+z` ramp chevrons, cryogenic beacons, and zenith tips. */
  accent: 2,
  /** Gantry space-truss X-bracing, 4 cryogenic propellant tanks, fuel booms, and comms masts. */
  metal: 3,
  /** Blast-apron curb rails, `+z` ramp guardrails, elevator guide rails, and cradle cushions. */
  trim: 4,
  /** Grounded armoured ferro-basalt blast-apron landing pad and `+z` approach ramp (`y = 0`). */
  stone: 5,
  /** Twin elevated launch-control observation bay windows and central docking optical pod. */
  glass: 6,
} as const;

export type StarshipDockingCradleMaterialId =
  (typeof STARSHIP_DOCKING_CRADLE_MATERIAL)[keyof typeof STARSHIP_DOCKING_CRADLE_MATERIAL];

/** Nominal bounding dimensions of the Starship Docking Cradle (metres). */
export const STARSHIP_DOCKING_CRADLE_SIZE = {
  widthM: 13.8,
  heightM: 13.4,
  depthM: 15.2,
} as const;

export interface StarshipDockingCradleModel {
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
  readonly mat: StarshipDockingCradleMaterialId;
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
  mat: StarshipDockingCradleMaterialId,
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
  mat: StarshipDockingCradleMaterialId,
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

/** Closed sloped ramp wedge grounded flush on `y = 0` descending along `+z` from `z0` to `z1`. */
function addRampWedge(
  acc: MeshAcc,
  cx: number,
  hx: number,
  z0: number,
  z1: number,
  h0: number,
  h1: number,
  mat: StarshipDockingCradleMaterialId,
): void {
  const verts: Vec3[] = [
    pt(cx - hx, 0, z0), // 0
    pt(cx + hx, 0, z0), // 1
    pt(cx + hx, 0, z1), // 2
    pt(cx - hx, 0, z1), // 3
    pt(cx - hx, h0, z0), // 4
    pt(cx + hx, h0, z0), // 5
    pt(cx + hx, h1, z1), // 6
    pt(cx - hx, h1, z1), // 7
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
  mat: StarshipDockingCradleMaterialId,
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
  mat: StarshipDockingCradleMaterialId,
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

/** Closed 3D structural strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: StarshipDockingCradleMaterialId,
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
  mat: StarshipDockingCradleMaterialId,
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
 * Build the procedural M6 Starship Docking Cradle & Fuel Gantry (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildStarshipDockingCradleModel(): StarshipDockingCradleModel {
  const M = STARSHIP_DOCKING_CRADLE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded armoured ferro-basalt blast-apron landing pad & +z approach ramp (`y = 0`) ---
  // Left & right structural apron slabs flanking the centerline flame-deflector trench
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 4.25, 0.0, -0.4, 2.65, 0.68, 6.45, M.stone);
    // Outer blast-apron protective trim curb
    addBox(acc, sign * 6.72, 0.66, -0.4, 0.18, 0.24, 6.25, M.trim);
  }
  // Centerline recessed flame-deflector trench floor (`y = 0.000..0.34 m`) + blast grates
  addBox(acc, 0, 0.0, -0.4, 1.72, 0.34, 6.45, M.stone);
  addBox(acc, 0, 0.32, -0.4, 1.54, 0.14, 6.1, M.secondary);
  for (let g = -5; g <= 5; g++) {
    addBox(acc, 0, 0.44, -0.4 + g * 1.04, 1.48, 0.08, 0.14, M.metal);
  }
  // Rear (-z) heavy exhaust deflector blast wall (`z = -6.55 m`)
  addBox(acc, 0, 0.0, -6.55, 6.65, 1.45, 0.36, M.stone);
  addBox(acc, 0, 1.42, -6.55, 6.55, 0.2, 0.42, M.trim);

  // Projecting `+z` sloped service & crew boarding approach ramp (`z = +5.95..+8.35 m`, `maxZ > |minZ|`)
  addRampWedge(acc, 0, 3.15, 5.95, 8.35, 0.68, 0.08, M.stone);
  for (const sign of [-1, 1] as const) {
    addRampWedge(acc, sign * 3.05, 0.18, 6.02, 8.28, 0.96, 0.32, M.trim);
    addBox(acc, sign * 2.45, 0.46, 7.25, 0.12, 0.08, 0.72, M.accent);
  }

  // 8 Landing-pad perimeter touchdown guidance strobe housings
  for (const sign of [-1, 1] as const) {
    for (const sz of [-5.2, -1.8, 1.8, 5.2] as const) {
      addFrustum(acc, sign * 3.1, 0.66, sz, 0.22, 0.16, 0.24, 8, M.metal, 0, false);
      addFrustum(acc, sign * 3.1, 0.88, sz, 0.14, 0.14, 0.12, 8, M.accent, 0, false);
    }
  }

  // --- 2. 4 Articulated starship fuselage cradle chocks contoured along centerline ---
  for (const sign of [-1, 1] as const) {
    for (const cz of [-2.85, 2.25] as const) {
      // Base structural pedestal on the blast apron
      addBox(acc, sign * 2.45, 0.66, cz, 0.68, 1.42, 0.82, M.primary);
      // Angled inward fuselage cradle brace & soft cushion bumper pad
      addStrut(acc, [sign * 2.75, 1.12, cz], [sign * 1.42, 2.52, cz], 0.2, 8, M.metal);
      addBox(acc, sign * 1.55, 2.28, cz, 0.38, 0.56, 0.66, M.trim);
      addBox(acc, sign * 1.98, 1.88, cz, 0.44, 0.44, 0.58, M.primary);
    }
  }

  // --- 3. Twin symmetrical braced gantry service towers (`x = +/-5.20 m`, `y = 0.65..10.65 m`) ---
  const bayYs = [0.72, 4.0, 7.3, 10.6] as const;
  for (const sign of [-1, 1] as const) {
    const tx = sign * 5.2;
    const hx = 1.22;
    const hz = 2.05;
    // Core enclosed service elevator shaft at the outer half of each gantry tower
    addBox(acc, sign * 5.65, 0.66, -0.35, 0.86, 9.96, 1.52, M.primary);
    addBox(acc, sign * 5.65, 0.66, 1.2, 0.22, 9.96, 0.12, M.trim);
    addBox(acc, sign * 5.65, 0.66, -1.9, 0.22, 9.96, 0.12, M.trim);

    // 4 Continuous corner gantry truss columns
    for (const cxOff of [-hx, hx] as const) {
      for (const czOff of [-hz, hz] as const) {
        addStrut(
          acc,
          [tx + cxOff, 0.68, -0.35 + czOff],
          [tx + cxOff, 10.65, -0.35 + czOff],
          0.14,
          8,
          M.metal,
        );
      }
    }

    // Horizontal bay decks & staggered diagonal X-bracing across all 4 vertical bays
    for (let b = 0; b < bayYs.length; b++) {
      const y = at(bayYs, b);
      // Bay girth beams (staggered y -> 0 shared vertices)
      for (const czOff of [-hz, hz] as const) {
        addStrut(acc, [tx - hx, y, -0.35 + czOff], [tx + hx, y, -0.35 + czOff], 0.08, 6, M.metal);
      }
      for (const cxOff of [-hx, hx] as const) {
        addStrut(
          acc,
          [tx + cxOff, y + 0.03, -0.35 - hz],
          [tx + cxOff, y + 0.03, -0.35 + hz],
          0.08,
          6,
          M.metal,
        );
      }
      if (b + 1 < bayYs.length) {
        const yNext = at(bayYs, b + 1);
        // Outer & inner face X-bracing
        const faceX = tx - sign * hx;
        addStrut(
          acc,
          [faceX, y + 0.08, -0.35 - hz + 0.06],
          [faceX, yNext - 0.08, -0.35 + hz - 0.06],
          0.065,
          6,
          M.metal,
        );
        addStrut(
          acc,
          [faceX + sign * 0.05, yNext - 0.08, -0.35 - hz + 0.06],
          [faceX + sign * 0.05, y + 0.08, -0.35 + hz - 0.06],
          0.065,
          6,
          M.metal,
        );
        // Front (+z) & back (-z) tower face diagonal braces
        for (const czOff of [-hz, hz] as const) {
          addStrut(
            acc,
            [tx - hx + 0.06, y + 0.08, -0.35 + czOff],
            [tx + hx - 0.06, yNext - 0.08, -0.35 + czOff],
            0.065,
            6,
            M.metal,
          );
        }
      }
    }

    // Elevated launch-control `glass` observation bay on the inner upper face (`y = 8.20..9.65 m`)
    addBox(acc, sign * 4.35, 8.15, -0.35, 0.72, 1.56, 1.48, M.primary);
    addBox(acc, sign * 3.85, 8.42, -0.35, 0.34, 0.96, 1.24, M.glass);
    addBox(acc, sign * 4.05, 8.34, -0.35, 0.56, 0.12, 1.38, M.trim);
    addBox(acc, sign * 4.05, 9.42, -0.35, 0.56, 0.12, 1.38, M.trim);

    // Twin inward-reaching articulated swing-arm umbilical fuel booms (`y = 6.25 m`)
    addStrut(acc, [sign * 4.05, 6.25, 0.65], [sign * 1.45, 6.25, 0.45], 0.14, 10, M.metal);
    addStrut(acc, [sign * 4.05, 7.65, 0.65], [sign * 1.85, 6.32, 0.45], 0.085, 8, M.metal);
    addFrustum(acc, sign * 1.45, 5.95, 0.45, 0.24, 0.24, 0.58, 10, M.trim, 0, false);
    addFrustum(acc, sign * 1.45, 6.52, 0.45, 0.14, 0.12, 0.16, 8, M.accent, 0, false);

    // 2 Vertical cryogenic LH2/LOX propellant storage cylinders per side (`4` total)
    for (const tz of [-4.45, 3.65] as const) {
      const tankX = sign * 5.35;
      addFrustum(acc, tankX, 0.66, tz, 1.05, 0.92, 0.52, 10, M.secondary, 0, false);
      addFrustum(acc, tankX, 1.14, tz, 0.92, 0.92, 3.85, 10, M.metal, 0, true);
      addFrustum(acc, tankX, 4.95, tz, 0.9, 0.36, 0.62, 10, M.metal, 0, true);
      // Circular tank reinforcement collar tori
      addHorizontalTorus(acc, tankX, 2.35, tz, 0.95, 0.065, 16, 6, M.trim);
      addHorizontalTorus(acc, tankX, 3.95, tz, 0.95, 0.065, 16, 6, M.trim);
      // Cryogenic vent beacon lamp on dome apex
      addFrustum(acc, tankX, 5.54, tz, 0.16, 0.12, 0.28, 6, M.accent, 0, false);
      // Propellant feed pipe linking tank to main gantry tower
      addStrut(acc, [tankX, 3.15, tz], [sign * 5.2, 3.15, tz > 0 ? 1.7 : -2.4], 0.12, 6, M.metal);
    }
  }

  // --- 4. Overhead maintenance bridge truss arch, optical sensor pod & twin strobe masts (`13.40 m`) ---
  // Bridge main box girders spanning `x = -6.4..+6.4 m` at `y = 10.60..11.55 m`
  addBox(acc, 0, 10.62, -0.35, 6.45, 0.44, 1.65, M.primary);
  addBox(acc, 0, 11.04, -1.92, 6.45, 0.56, 0.14, M.trim);
  addBox(acc, 0, 11.04, 1.22, 6.45, 0.56, 0.14, M.trim);
  // Overhead bridge diagonal Warren truss struts on front & back faces (staggered z -> 0 shared verts)
  for (let i = 0; i < 6; i++) {
    const x0 = -5.4 + i * 1.8;
    const x1 = x0 + 1.8;
    const yLo = 10.66;
    const yHi = 11.52;
    const zStagger = i % 2 === 0 ? -0.025 : 0.025;
    for (const bz of [-1.92, 1.22] as const) {
      addStrut(
        acc,
        [x0, i % 2 === 0 ? yLo : yHi, bz + zStagger],
        [x1, i % 2 === 0 ? yHi : yLo, bz + zStagger],
        0.075,
        6,
        M.metal,
      );
    }
  }
  // Underside gantry crane rail & central docking-alignment optical sensor pod
  addBox(acc, 0, 10.42, -0.35, 4.15, 0.22, 0.34, M.secondary);
  addFrustum(acc, 0, 9.72, -0.35, 0.62, 0.84, 0.72, 10, M.trim, 0, false);
  addFrustum(acc, 0, 9.48, -0.35, 0.44, 0.56, 0.26, 10, M.glass, 0, true);
  addFrustum(acc, 0, 9.36, -0.35, 0.2, 0.2, 0.14, 8, M.accent, 0, false);

  // Twin upper orbital-clearance comms & strobe masts rising from gantry crowns to exact `y = 13.40 m`
  for (const sign of [-1, 1] as const) {
    const mx = sign * 5.2;
    const mz = -0.35;
    addFrustum(acc, mx, 11.04, mz, 0.48, 0.26, 0.42, 8, M.metal, 0, false);
    addFrustum(acc, mx, 11.44, mz, 0.16, 0.1, 1.48, 8, M.metal, 0, true);
    addHorizontalTorus(acc, mx, 12.18, mz, 0.68, 0.055, 16, 6, M.metal);
    addCone(acc, mx, 12.9, mz, 0.12, 0.5, 8, M.accent, 0);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: STARSHIP_DOCKING_CRADLE_MATERIALS };
}
