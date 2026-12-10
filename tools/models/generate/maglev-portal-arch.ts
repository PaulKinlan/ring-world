// Procedural M4 Maglev Portal Arch generator (`ModelKind = 'station'`).
//
// M4 Under-Floor Maglev Portal Arch (~13.6 m wide x 11.8 m tall x 14.4 m deep), pairing 1:1
// with `craft/maglev-transit-car`:
//   - 2-tier stepped basalt track-apron foundation & heavy portal abutment piers grounded flush
//     on `y = 0.000 m`, with a recessed central linear-induction stator trough and projecting `+z`
//     maglev approach viaduct & passenger boarding stairs (`maxZ > |minZ|`)
//   - Twin monumental parabolic outer portal arch legs framing a clear `6.8 m x 6.4 m` maglev
//     tunnel bore, reinforced by twin parallel parabolic alloy induction ribs with staggered
//     cross-ties and an overhead circular induction-coil halo torus
//   - Twin elevated passenger boarding platforms (`+/-x`) sheltered by cantilevered pressurized
//     glazed `glass` boarding canopies with safety handrails and platform edge curbs
//   - Overhead transit-crest glazed observation gallery, glowing lane guide strips, and twin
//     orbital/transit telemetry beacon masts reaching exact `y = 11.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   maglev guideway approach apron & boarding canopies facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const MAGLEV_PORTAL_ARCH_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `MAGLEV_PORTAL_ARCH_MATERIALS`. */
export const MAGLEV_PORTAL_ARCH_MATERIAL = {
  /** Monumental parabolic portal arch piers, boarding platform decks, and canopy housings. */
  primary: 0,
  /** Recessed linear-induction stator trough, coil pads, and dark underside canopy soffits. */
  secondary: 1,
  /** Maglev guideway lane lights, portal clearance chevrons, beacon crest, and strobe tips. */
  accent: 2,
  /** Twin parabolic alloy induction arch ribs, maglev guide rails, halo torus, and masts. */
  metal: 3,
  /** Boarding platform edge kerbs, handrail stanchions, canopy fascias, and abutment cornices. */
  trim: 4,
  /** Grounded stepped basalt track-apron foundation, abutment bases, and `+z` steps (`y = 0`). */
  stone: 5,
  /** Cantilevered pressurized boarding canopy skylights and overhead transit-crest glazing. */
  glass: 6,
} as const;

export type MaglevPortalArchMaterialId =
  (typeof MAGLEV_PORTAL_ARCH_MATERIAL)[keyof typeof MAGLEV_PORTAL_ARCH_MATERIAL];

/** Nominal bounding dimensions of the Maglev Portal Arch (metres). */
export const MAGLEV_PORTAL_ARCH_SIZE = {
  widthM: 13.6,
  heightM: 11.8,
  depthM: 14.4,
} as const;

export interface MaglevPortalArchModel {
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
  readonly mat: MaglevPortalArchMaterialId;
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
  mat: MaglevPortalArchMaterialId,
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
  mat: MaglevPortalArchMaterialId,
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
  mat: MaglevPortalArchMaterialId,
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
  mat: MaglevPortalArchMaterialId,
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
  mat: MaglevPortalArchMaterialId,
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

/** Closed 3D structural arch rib / strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: MaglevPortalArchMaterialId,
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

/** Closed vertical torus in the XY plane centred at `(0, cy, cz)`. */
function addVerticalTorus(
  acc: MeshAcc,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: MaglevPortalArchMaterialId,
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

/**
 * Build the procedural M4 Maglev Portal Arch (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildMaglevPortalArchModel(): MaglevPortalArchModel {
  const M = MAGLEV_PORTAL_ARCH_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded stepped basalt track-apron foundation & central linear-induction trough (`y = 0`) ---
  // Central track-bed slab (`z = -6.20..+6.45 m`) + recessed dark stator trough
  addBox(acc, 0, 0.0, 0.12, 2.25, 0.42, 6.32, M.stone);
  addBox(acc, 0, 0.4, 0.12, 1.85, 0.14, 6.18, M.secondary);
  // Twin gleaming magnetic levitation guide rails & glowing lane guide strips along Z
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.42, 0.5, 0.12, 0.16, 0.24, 6.12, M.metal);
    addBox(acc, sign * 1.12, 0.52, 0.12, 0.08, 0.08, 5.95, M.accent);
  }
  // Linear-induction stator coil pads along track centerline
  for (let c = -5; c <= 5; c++) {
    addBox(acc, 0, 0.5, c * 1.08, 0.72, 0.09, 0.26, M.metal);
  }
  // Projecting `+z` tapered maglev approach viaduct ramp (`z = +6.35..+7.85 m`, `maxZ > |minZ|`)
  addRampWedge(acc, 0, 2.22, 6.35, 7.85, 0.44, 0.08, M.stone);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.42, 0.28, 7.05, 0.14, 0.14, 0.65, M.metal);
    addBox(acc, sign * 1.12, 0.26, 7.12, 0.08, 0.08, 0.62, M.accent);
  }

  // Twin elevated basalt-and-alloy passenger boarding platforms flanking `+/-x` (`widthM = 13.6 m`)
  for (const sign of [-1, 1] as const) {
    // 2-tier grounded basalt platform base (`y = 0.000..1.18 m`)
    addBox(acc, sign * 4.45, 0.0, 0.45, 2.35, 0.66, 5.95, M.stone);
    addBox(acc, sign * 4.45, 0.64, 0.45, 2.12, 0.54, 5.55, M.primary);
    // Track-side boarding edge safety kerb & outer parapet rail
    addBox(acc, sign * 2.48, 1.16, 0.45, 0.16, 0.12, 5.42, M.trim);
    addBox(acc, sign * 6.45, 1.16, 0.45, 0.12, 0.96, 5.25, M.trim);
    // +z Passenger boarding steps descending to `y = 0` at `z = +7.35 m`
    for (let s = 0; s < 4; s++) {
      const sh = 0.29 * (4 - s);
      const sz = 6.12 + s * 0.36;
      addBox(acc, sign * 4.35, 0.0, sz, 1.38, sh, 0.22, M.stone);
    }
    // Portal abutment buttress piers anchoring the twin parabolic arches (`z = -1.6..+1.6 m`)
    addBox(acc, sign * 5.25, 0.0, 0.0, 1.45, 2.35, 2.55, M.stone);
    addBox(acc, sign * 5.25, 2.32, 0.0, 1.54, 0.22, 2.65, M.trim);
  }

  // --- 2. Twin parabolic alloy induction portal arches & triple circular coil halo ---
  // Parabolic curve `y(x) = 9.35 - 0.252 * x^2` spanning `x = -5.35..+5.35 m` (clear height > 5.8 m)
  const archN = 12;
  const archSpan = 5.35;
  const archPt = (t: number, z: number, yOff = 0): Vec3 => {
    const x = -archSpan + t * (2 * archSpan);
    const y = 9.35 + yOff - 0.252 * x * x;
    return [x, y, z];
  };

  for (let i = 0; i < archN; i++) {
    const t0 = i / archN;
    const t1 = (i + 1) / archN;
    // Slight per-segment z stagger (`+/-0.025 m`) so adjacent arch chord struts never share verts
    const zStag = i % 2 === 0 ? -0.025 : 0.025;
    // Front (`z = +1.75 m`) & rear (`z = -1.75 m`) primary outer parabolic arch legs
    addStrut(acc, archPt(t0, 1.75 + zStag), archPt(t1, 1.75 + zStag), 0.34, 10, M.primary);
    addStrut(acc, archPt(t0, -1.75 + zStag), archPt(t1, -1.75 + zStag), 0.34, 10, M.primary);
    // Twin parallel gleaming alloy induction ribs offset slightly outside the primary arch
    addStrut(
      acc,
      archPt(t0, 2.25 - zStag, 0.38),
      archPt(t1, 2.25 - zStag, 0.38),
      0.16,
      10,
      M.metal,
    );
    addStrut(
      acc,
      archPt(t0, -2.25 - zStag, 0.38),
      archPt(t1, -2.25 - zStag, 0.38),
      0.16,
      10,
      M.metal,
    );

    // Transverse structural portal tie-beams bridging front & rear arches
    if (i > 0) {
      const pF = archPt(t0, 1.72, 0.06);
      const pB = archPt(t0, -1.72, 0.06);
      addStrut(acc, pF, pB, 0.14, 8, M.metal);
      // Outrigger tie connecting outer alloy induction rib to main arch
      addStrut(acc, archPt(t0, 1.78, 0.12), archPt(t0, 2.24, 0.36), 0.09, 6, M.trim);
      addStrut(acc, archPt(t0, -1.78, 0.12), archPt(t0, -2.24, 0.36), 0.09, 6, M.trim);
    }
  }

  // Triple overhead circular magnetic-induction coil halo tori suspended inside the arch throat
  addVerticalTorus(acc, 7.65, 0.0, 1.42, 0.14, 36, 12, M.metal);
  addVerticalTorus(acc, 7.55, 1.15, 1.56, 0.11, 30, 10, M.accent);
  addVerticalTorus(acc, 7.55, -1.15, 1.56, 0.11, 30, 10, M.accent);
  // Twin portal-mouth clearance chevron beacons mounted on the inner arch haunches
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 3.15, 5.45, 2.18, 0.24, 0.56, 0.16, M.accent);
    addBox(acc, sign * 3.15, 5.45, -2.18, 0.24, 0.56, 0.16, M.accent);
  }

  // --- 3. Cantilevered pressurized glazed boarding canopies flanking +z (`+/-x`) ---
  for (const sign of [-1, 1] as const) {
    const cx = sign * 4.25;
    // 2 Canopy support columns per platform
    for (const pz of [3.25, 5.45] as const) {
      addFrustum(acc, sign * 5.25, 1.16, pz, 0.22, 0.18, 3.65, 8, M.metal, 0, true);
      addStrut(acc, [sign * 5.25, 3.65, pz], [sign * 3.15, 4.72, pz], 0.11, 6, M.metal);
    }
    // Pressurized boarding canopy roof frame & translucent `glass` skylight panels
    addBox(acc, cx, 4.68, 4.35, 1.92, 0.22, 1.78, M.primary);
    addBox(acc, cx, 4.56, 4.35, 1.74, 0.14, 1.62, M.secondary);
    addBox(acc, cx, 4.88, 4.35, 1.56, 0.14, 1.38, M.glass);
    addBox(acc, sign * 2.42, 4.74, 4.35, 0.14, 0.24, 1.84, M.trim);
    addBox(acc, sign * 2.38, 4.62, 4.35, 0.08, 0.1, 1.48, M.accent);
  }

  // --- 4. Overhead transit-crest glazed observation gallery & twin beacon masts (`11.80 m`) ---
  addBox(acc, 0, 9.18, 0.0, 2.45, 0.36, 2.05, M.primary);
  addBox(acc, 0, 9.52, 0.0, 2.15, 0.68, 1.72, M.glass);
  addBox(acc, 0, 10.18, 0.0, 2.35, 0.24, 1.92, M.trim);
  // Illuminated transit-crest beacon core on `+z` & `-z` faces
  addBox(acc, 0, 9.72, 1.82, 1.48, 0.24, 0.14, M.accent);
  addBox(acc, 0, 9.72, -1.82, 1.48, 0.24, 0.14, M.accent);

  // Twin upper transit telemetry masts rising from the crest gallery to exact `y = 11.80 m`
  for (const sign of [-1, 1] as const) {
    const mx = sign * 1.65;
    addFrustum(acc, mx, 10.38, 0.0, 0.26, 0.14, 0.34, 8, M.metal, 0, false);
    addFrustum(acc, mx, 10.7, 0.0, 0.11, 0.08, 0.72, 8, M.metal, 0, true);
    addCone(acc, mx, 11.4, 0.0, 0.1, 0.4, 8, M.accent, 0);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: MAGLEV_PORTAL_ARCH_MATERIALS };
}
