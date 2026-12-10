// Procedural M3/M6 Monumental Builder Orbital Ring Arch Gate (`ModelKind = 'station'`).
//
// Monumental Builder Orbital Launch / Transit Gateway Arch (~16.4 m wide x 15.6 m tall x 12.2 m
// deep), designed for ring-arc transit corridors, orbital sky-lanes, and O'Neill hub approaches:
//   - Grounded twin volcanic-stone abutment plinths (`y = 0.000 m`) framing a recessed magnetic
//     launch channel (`secondary`) with a projecting `+z` approach ramp and twin threshold beacon
//     bollards (`maxZ > |minZ|`)
//   - Twin symmetric Builder gateway arch ribs rising to `y = 14.20 m`, suspending a monumental
//     vertical XY-plane orbital transit ring torus (`metal`) + inner harmonic conduit ring (`glass`)
//     anchored by radial alloy tension struts and topped by a cantilevered traffic-control bridge
//   - Twin bilaterally symmetric flanking beacon pylons (`+/-x`) with panoramic telemetry lanterns,
//     dual circular beacon halo tori, and glowing spire apexes reaching exact `y = 15.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   launch approach causeway facing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and the
//   province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ORBITAL_RING_ARCH_GATE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ORBITAL_RING_ARCH_GATE_MATERIALS`. */
export const ORBITAL_RING_ARCH_GATE_MATERIAL = {
  /** Builder arch ribs, pylon shafts, and orbital deck framing. */
  primary: 0,
  /** Recessed magnetic launch runway trough, shadowed soffits, and vent housings. */
  secondary: 1,
  /** Glowing threshold bollards, keystone transit beacon, and twin pylon apex spires. */
  accent: 2,
  /** Monumental vertical transit ring torus, radial tension struts, and pylon halo rings. */
  metal: 3,
  /** Machined arch collar moldings, causeway curb rails, and keystone bridge fascia. */
  trim: 4,
  /** Grounded splayed volcanic-stone abutment plinths, pylon footings, and `+z` approach ramp. */
  stone: 5,
  /** Inner harmonic conduit ring, keystone control glazing, and pylon telemetry lanterns. */
  glass: 6,
} as const;

export type OrbitalRingArchGateMaterialId =
  (typeof ORBITAL_RING_ARCH_GATE_MATERIAL)[keyof typeof ORBITAL_RING_ARCH_GATE_MATERIAL];

/** Nominal bounding dimensions of the Orbital Ring Arch Gate (metres). */
export const ORBITAL_RING_ARCH_GATE_SIZE = {
  widthM: 16.4,
  heightM: 15.6,
  depthM: 12.2,
} as const;

export interface OrbitalRingArchGateModel {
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
  readonly mat: OrbitalRingArchGateMaterialId;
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
  mat: OrbitalRingArchGateMaterialId,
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
  mat: OrbitalRingArchGateMaterialId,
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

/** Closed sloped ramp wedge grounded flush on `y = 0` descending along `+z`. */
function addRampWedge(
  acc: MeshAcc,
  cx: number,
  hx: number,
  z0: number,
  z1: number,
  h0: number,
  h1: number,
  mat: OrbitalRingArchGateMaterialId,
): void {
  const verts: Vec3[] = [
    pt(cx - hx, 0, z0),
    pt(cx + hx, 0, z0),
    pt(cx + hx, 0, z1),
    pt(cx - hx, 0, z1),
    pt(cx - hx, h0, z0),
    pt(cx + hx, h0, z0),
    pt(cx + hx, h1, z1),
    pt(cx - hx, h1, z1),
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
  mat: OrbitalRingArchGateMaterialId,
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
  mat: OrbitalRingArchGateMaterialId,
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
  mat: OrbitalRingArchGateMaterialId,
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

/** Closed vertical torus in the XY plane facing `+z`, centred at `(cx, cy, cz)`. */
function addVerticalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: OrbitalRingArchGateMaterialId,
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

/** Closed 3D structural strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: OrbitalRingArchGateMaterialId,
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
 * Build the procedural M3/M6 Monumental Builder Orbital Ring Arch Gate (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildOrbitalRingArchGateModel(): OrbitalRingArchGateModel {
  const M = ORBITAL_RING_ARCH_GATE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded launch causeway, magnetic channel & twin abutment plinths (`y = 0.000 m`) ---
  addBox(acc, 0, 0.0, -0.45, 5.45, 0.96, 4.15, M.stone);
  addBox(acc, 0, 0.94, -0.45, 3.25, 0.28, 3.95, M.secondary);
  addBox(acc, 0, 0.96, -0.45, 0.42, 0.34, 3.85, M.glass);

  // Projecting `+z` magnetic approach ramp, curb rails & threshold beacons (`maxZ > |minZ|`)
  addRampWedge(acc, 0, 3.45, 3.62, 7.25, 0.96, 0.14, M.stone);
  addRampWedge(acc, 0, 1.85, 3.62, 6.95, 1.08, 0.22, M.secondary);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 3.55, 0.0, 4.45, 0.36, 1.38, 1.85, M.trim);
    addBox(acc, sign * 3.55, 0.0, 6.85, 0.34, 1.18, 0.34, M.stone);
    addBox(acc, sign * 3.55, 1.16, 6.85, 0.22, 0.56, 0.22, M.accent);
    // Rear transit anchor bollards (`-z`)
    addBox(acc, sign * 3.55, 0.0, -4.45, 0.38, 1.24, 0.38, M.stone);
    addBox(acc, sign * 3.55, 1.22, -4.45, 0.24, 0.42, 0.24, M.trim);
  }

  // Twin monumental arch abutment piers (`+/-x`, grounded at `y = 0`)
  for (const sign of [-1, 1] as const) {
    const ax = sign * 5.65;
    addBox(acc, ax, 0.0, -0.45, 1.32, 2.45, 2.35, M.stone);
    addBox(acc, ax, 2.42, -0.45, 1.12, 1.85, 1.85, M.primary);
    addBox(acc, ax, 4.24, -0.45, 1.22, 0.32, 1.98, M.trim);
    // Diagonal pier tension buttresses into the launch pad
    addStrut(acc, [sign * 4.55, 0.95, 1.35], [sign * 5.25, 3.85, 0.35], 0.22, 6, M.metal);
    addStrut(acc, [sign * 4.55, 0.95, -2.25], [sign * 5.25, 3.85, -1.25], 0.22, 6, M.metal);
  }

  // --- 2. Monumental Twin-Rib Parabolic Builder Gateway Arch (`y = 4.2..13.8 m`) ---
  const archSteps = 12;
  for (const zOff of [-0.95, 0.05] as const) {
    const zPos = -0.45 + zOff;
    for (let i = 0; i < archSteps; i++) {
      const t0 = i / archSteps;
      const t1 = (i + 1) / archSteps;
      const a0 = Math.PI * (1 - t0);
      const a1 = Math.PI * (1 - t1);
      // Slight inward overlap along chord so closed segments never share coincident cap vertices
      const x0 = Math.cos(a0) * 5.65;
      const y0 = 4.15 + Math.sin(a0) * 9.55;
      const x1 = Math.cos(a1) * 5.65;
      const y1 = 4.15 + Math.sin(a1) * 9.55;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      const ext = len > 1e-5 ? 0.04 / len : 0;
      const p0: Vec3 = [x0 - dx * ext, y0 - dy * ext, zPos];
      const p1: Vec3 = [x1 + dx * ext, y1 + dy * ext, zPos];
      addStrut(acc, p0, p1, 0.44, 8, M.primary);
    }
  }
  // Cross-bracing trim collars between front and rear arch ribs
  for (let i = 1; i < archSteps; i++) {
    const t = i / archSteps;
    const a = Math.PI * (1 - t);
    const rx = Math.cos(a) * 5.65;
    const ry = 4.15 + Math.sin(a) * 9.55;
    addStrut(acc, [rx, ry, -1.42], [rx, ry, -0.38], 0.18, 6, M.trim);
  }

  // --- 3. Vertical XY-Plane Orbital Transit Ring & Harmonic Conduit (`y = 8.15 m`) ---
  const ringY = 8.15;
  const ringZ = -0.45;
  addVerticalTorus(acc, 0, ringY, ringZ, 4.12, 0.24, 38, 10, M.metal);
  addVerticalTorus(acc, 0, ringY, ringZ, 3.68, 0.12, 34, 8, M.glass);
  addVerticalTorus(acc, 0, ringY, ringZ + 0.36, 3.92, 0.08, 30, 8, M.trim);

  // 8 radial alloy tension struts anchoring the orbital ring to the arch & abutments
  for (let i = 0; i < 8; i++) {
    const a = Math.PI / 8 + (i / 8) * TAU;
    const ix = Math.cos(a) * 4.22;
    const iy = ringY + Math.sin(a) * 4.22;
    const ox = Math.cos(a) * 5.38;
    const oy = Math.max(1.25, ringY + Math.sin(a) * 5.35);
    addStrut(acc, [ix, iy, ringZ], [ox, oy, ringZ], 0.13, 6, M.metal);
  }

  // --- 4. Keystone Orbital Traffic-Control Bridge (`y = 13.4..15.2 m`) ---
  addBox(acc, 0, 13.35, ringZ, 1.95, 0.34, 1.35, M.trim);
  addBox(acc, 0, 13.68, ringZ, 1.65, 0.92, 1.05, M.glass);
  addBox(acc, 0, 14.58, ringZ, 1.85, 0.26, 1.25, M.primary);
  addCone(acc, 0, 14.82, ringZ, 0.24, 0.72, 8, M.accent, 0);

  // --- 5. Twin Flanking Glowing Beacon Pylons (`+/-x = +/-7.25 m`, `y = 15.60 m`) ---
  for (const sign of [-1, 1] as const) {
    const px = sign * 7.25;
    addFrustum(acc, px, 0.0, ringZ, 1.02, 0.82, 1.85, 8, M.stone, Math.PI / 8, false);
    addFrustum(acc, px, 1.82, ringZ, 0.72, 0.48, 8.65, 8, M.primary, Math.PI / 8, true);
    addFrustum(acc, px, 10.45, ringZ, 0.58, 0.58, 0.26, 8, M.trim, Math.PI / 8, false);
    addFrustum(acc, px, 10.68, ringZ, 0.46, 0.44, 1.95, 12, M.glass, 0, true);
    addFrustum(acc, px, 12.6, ringZ, 0.56, 0.34, 0.78, 8, M.metal, Math.PI / 8, true);
    // Dual circular beacon halo tori + glowing accent spire reaching exact `y = 15.60 m`
    addHorizontalTorus(acc, px, 11.15, ringZ, 0.98, 0.1, 22, 8, M.metal);
    addHorizontalTorus(acc, px, 12.35, ringZ, 0.86, 0.09, 20, 8, M.metal);
    addCone(acc, px, 13.36, ringZ, 0.26, 2.24, 8, M.accent, 0);
    // Twin horizontal alloy tie-beams locking each pylon to the main gateway arch
    addStrut(acc, [sign * 6.85, 4.35, ringZ], [sign * 5.75, 4.35, ringZ], 0.16, 6, M.metal);
    addStrut(acc, [sign * 6.95, 8.35, ringZ], [sign * 5.15, 8.35, ringZ], 0.15, 6, M.metal);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ORBITAL_RING_ARCH_GATE_MATERIALS };
}
