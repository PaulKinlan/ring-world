// Procedural M3/M6 Starlight Rimwall Signal Beacon (`ModelKind = 'station'`).
//
// High-Altitude Rimwall Navigation Relay & Deep-Space Optical Beacon (~15.4 m wide x 16.2 m tall x
// 15.8 m deep), designed for `rimwall-foothills-v1` cliff-edge watchposts & night-side corridors:
//   - Grounded octagonal rimwall anchor bastion (`y = 0.000 m`, `stone` + `secondary` shear-key
//     recesses) braced by 8 raking fortress buttresses and a projecting `+z` supply airlock ramp &
//     landing pad flanked by twin docking guidance pylons (`maxZ > |minZ|`)
//   - Elevated starlight telemetry rotunda (`primary` + `trim` cornices) with panoramic `glass`
//     observation gallery, dual exterior catwalk guardrail tori (`metal`), and twin bilaterally
//     symmetric `+/-x` outrigger relay-dish towers each carrying a vertical XY-plane dish torus
//     (`metal`) and crystalline focal lens (`glass`)
//   - Stepped upper collimator crown encircled by three horizontal harmonic signal tori (`metal`),
//     a faceted `glass` starlight lantern core, and a pulse emitter spire reaching exact `y = 16.20 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   supply airlock ramp & landing pad facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const STARLIGHT_RIMWALL_SIGNAL_BEACON_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `STARLIGHT_RIMWALL_SIGNAL_BEACON_MATERIALS`. */
export const STARLIGHT_RIMWALL_SIGNAL_BEACON_MATERIAL = {
  /** Telemetry rotunda hull, outrigger relay towers, collimator crown, and airlock hood. */
  primary: 0,
  /** Recessed shear-key anchor trenches, shaded airlock bay, and thermal exhaust louvers. */
  secondary: 1,
  /** Docking guidance beacons, relay-dish focal emitters, and starlight pulse spire apex. */
  accent: 2,
  /** Dual catwalk guardrail tori, vertical relay-dish tori, harmonic rings, and truss struts. */
  metal: 3,
  /** Rotunda cornice moldings, landing-pad curb rails, and optical bezel flanges. */
  trim: 4,
  /** Grounded octagonal rimwall anchor bastion, tower footings, and `+z` supply ramp (`y = 0`). */
  stone: 5,
  /** Panoramic observation gallery glazing, outrigger dish lenses, and starlight lantern core. */
  glass: 6,
} as const;

export type StarlightRimwallSignalBeaconMaterialId =
  (typeof STARLIGHT_RIMWALL_SIGNAL_BEACON_MATERIAL)[keyof typeof STARLIGHT_RIMWALL_SIGNAL_BEACON_MATERIAL];

/** Nominal bounding dimensions of the Starlight Rimwall Signal Beacon (metres). */
export const STARLIGHT_RIMWALL_SIGNAL_BEACON_SIZE = {
  widthM: 15.4,
  heightM: 16.2,
  depthM: 15.8,
} as const;

export interface StarlightRimwallSignalBeaconModel {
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
  readonly mat: StarlightRimwallSignalBeaconMaterialId;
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
  mat: StarlightRimwallSignalBeaconMaterialId,
  uvA: Vec2 = [0, 0],
  uvB: Vec2 = [1, 0],
  uvC: Vec2 = [1, 1],
  uvD: Vec2 = [0, 1],
): void {
  tris.push({ a, b, c, uvA, uvB, uvC, mat }, { a, b: c, c: d, uvA, uvB: uvC, uvC: uvD, mat });
}

/** Closed axis-aligned box with outward CCW winding (`y0` to `y0 + hy`). */
function addBox(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: StarlightRimwallSignalBeaconMaterialId,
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

/** Closed sloped ramp wedge grounded on `yBase`, descending from `h0` at `z0` to `h1` at `z1`. */
function addRampWedge(
  acc: MeshAcc,
  cx: number,
  hx: number,
  z0: number,
  z1: number,
  yBase: number,
  h0: number,
  h1: number,
  mat: StarlightRimwallSignalBeaconMaterialId,
): void {
  const verts: Vec3[] = [
    pt(cx - hx, yBase, z0),
    pt(cx + hx, yBase, z0),
    pt(cx + hx, yBase, z1),
    pt(cx - hx, yBase, z1),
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
  mat: StarlightRimwallSignalBeaconMaterialId,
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
  mat: StarlightRimwallSignalBeaconMaterialId,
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
  mat: StarlightRimwallSignalBeaconMaterialId,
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
  mat: StarlightRimwallSignalBeaconMaterialId,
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
  mat: StarlightRimwallSignalBeaconMaterialId,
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
 * Build the procedural M3/M6 Starlight Rimwall Signal Beacon (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildStarlightRimwallSignalBeaconModel(): StarlightRimwallSignalBeaconModel {
  const M = STARLIGHT_RIMWALL_SIGNAL_BEACON_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const octPhase = Math.PI / 8;

  // --- 1. Grounded Octagonal Rimwall Anchor Bastion (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, 0, 6.35, 5.85, 0.76, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.74, 0, 5.35, 5.2, 0.48, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 1.2, 0, 5.25, 4.45, 1.36, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 2.54, 0, 4.65, 4.5, 0.42, 8, M.trim, octPhase, false);

  // 8 raking fortress buttresses braced around the anchor bastion
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 5.75, 0.45, sa * 5.75], [ca * 3.85, 3.65, sa * 3.85], 0.28, 6, M.stone);
    addBox(acc, ca * 5.75, 0.0, sa * 5.75, 0.46, 0.7, 0.46, M.secondary);
  }

  // --- 2. Projecting +z Supply Airlock Ramp, Landing Pad & Docking Pylons ---
  addRampWedge(acc, 0, 1.8, 4.5, 9.25, 0.0, 1.45, 0.32, M.stone);
  for (const sx of [-1, 1] as const) {
    addRampWedge(acc, sx * 2.02, 0.21, 4.5, 9.25, 0.0, 1.88, 0.62, M.trim);
  }
  addBox(acc, 0, 1.35, 4.45, 1.68, 3.2, 0.9, M.primary);
  addBox(acc, 0, 1.48, 5.28, 1.02, 2.35, 0.2, M.secondary);
  addBox(acc, 0, 4.14, 4.7, 1.82, 0.42, 0.82, M.trim);
  addRampWedge(acc, 0, 1.72, 3.45, 5.55, 4.56, 5.35, 4.68, M.primary);
  addBox(acc, 0, 3.88, 5.42, 0.95, 0.2, 0.09, M.accent);

  // Twin optical docking guidance pylons flanking the ramp toe (`x = +/-2.85, z = 8.45`)
  for (const sx of [-1, 1] as const) {
    const px = sx * 2.85;
    const pz = 8.45;
    addFrustum(acc, px, 0.0, pz, 0.68, 0.56, 0.56, 6, M.stone, 0, false);
    addFrustum(acc, px, 0.54, pz, 0.42, 0.34, 1.32, 6, M.primary, 0, false);
    addFrustum(acc, px, 1.84, pz, 0.36, 0.3, 0.72, 6, M.glass, 0, false);
    addFrustum(acc, px, 2.54, pz, 0.44, 0.36, 0.22, 6, M.trim, 0, false);
    addCone(acc, px, 2.74, pz, 0.3, 0.72, 6, M.accent, 0);
  }

  // Rear `-z` counterbalance keel (kept well shorter than `+z` ramp so `maxZ > |minZ|`)
  addBox(acc, 0, 0.0, -5.75, 0.92, 4.0, 0.75, M.stone);
  addFrustum(acc, 0, 0.0, -6.35, 0.88, 0.48, 3.25, 6, M.secondary, 0, false);

  // --- 3. Elevated Starlight Telemetry Rotunda & Dual Catwalk Guardrail Tori ---
  addFrustum(acc, 0, 2.94, 0, 3.95, 3.65, 1.62, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 4.54, 0, 4.75, 4.65, 0.52, 12, M.trim, 0, false);
  addHorizontalTorus(acc, 0, 5.55, 0, 4.62, 0.11, 34, 8, M.metal);
  addHorizontalTorus(acc, 0, 6.08, 0, 4.62, 0.11, 34, 8, M.metal);

  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    addBox(acc, Math.cos(a) * 4.58, 5.02, Math.sin(a) * 4.58, 0.08, 1.1, 0.08, M.trim);
  }

  addFrustum(acc, 0, 5.04, 0, 3.45, 3.25, 2.52, 12, M.glass, 0, true);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + Math.PI / 6;
    addStrut(
      acc,
      [Math.cos(a) * 3.62, 4.95, Math.sin(a) * 3.62],
      [Math.cos(a) * 3.42, 7.75, Math.sin(a) * 3.42],
      0.18,
      6,
      M.primary,
    );
  }

  addFrustum(acc, 0, 7.54, 0, 3.72, 3.6, 0.52, 12, M.trim, 0, false);
  addFrustum(acc, 0, 8.04, 0, 3.15, 2.35, 1.02, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 9.04, 0, 2.48, 2.25, 0.46, 8, M.secondary, octPhase, false);

  // --- 4. Twin Symmetric +/-x Outrigger Relay-Dish Towers ---
  for (const sx of [-1, 1] as const) {
    const tx = sx * 6.55;
    addFrustum(acc, tx, 0.0, 0, 1.15, 0.88, 1.56, 6, M.stone, 0, false);
    addFrustum(acc, tx, 1.54, 0, 0.72, 0.48, 6.02, 6, M.primary, 0, true);
    addFrustum(acc, tx, 4.64, 0, 0.78, 0.72, 0.42, 6, M.trim, 0, false);
    addFrustum(acc, tx, 7.54, 0, 0.62, 0.54, 0.62, 6, M.secondary, 0, false);
    addVerticalTorus(acc, tx, 9.15, 0, 1.12, 0.12, 28, 8, M.metal);
    addBox(acc, tx, 8.52, 0, 0.62, 1.25, 0.17, M.glass);
    addCone(acc, tx, 10.24, 0, 0.28, 0.92, 6, M.accent, 0);

    // Cross-braced bridge truss struts tying the outrigger tower to the central rotunda
    addStrut(acc, [sx * 6.1, 4.82, 0.42], [sx * 4.2, 4.82, 0.42], 0.15, 6, M.primary);
    addStrut(acc, [sx * 6.1, 4.82, -0.42], [sx * 4.2, 4.82, -0.42], 0.15, 6, M.primary);
    addStrut(acc, [sx * 6.2, 7.35, 0], [sx * 3.35, 7.82, 0], 0.13, 6, M.metal);
    addStrut(acc, [sx * 6.2, 2.55, 0], [sx * 4.55, 4.42, 0], 0.14, 6, M.metal);
  }

  // --- 5. Upper Collimator Crown, Harmonic Signal Tori & Pulse Spire (`y = 9.48..16.20`) ---
  addFrustum(acc, 0, 9.48, 0, 2.15, 1.75, 1.08, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 10.54, 0, 1.48, 1.15, 2.72, 8, M.glass, octPhase, false);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    addStrut(
      acc,
      [Math.cos(a) * 1.68, 10.45, Math.sin(a) * 1.68],
      [Math.cos(a) * 1.32, 13.45, Math.sin(a) * 1.32],
      0.13,
      6,
      M.primary,
    );
  }

  addHorizontalTorus(acc, 0, 10.65, 0, 2.88, 0.14, 32, 8, M.metal);
  addHorizontalTorus(acc, 0, 11.95, 0, 2.58, 0.14, 32, 8, M.metal);
  addHorizontalTorus(acc, 0, 13.25, 0, 2.18, 0.13, 30, 8, M.metal);

  addFrustum(acc, 0, 13.24, 0, 1.42, 1.35, 0.44, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 13.66, 0, 1.18, 0.68, 0.7, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 14.34, 0, 0.56, 0.42, 0.62, 8, M.accent, octPhase, false);
  addFrustum(acc, 0, 14.94, 0, 0.28, 0.14, 0.62, 6, M.metal, 0, true);
  addCone(acc, 0, 15.54, 0, 0.18, 0.66, 6, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: STARLIGHT_RIMWALL_SIGNAL_BEACON_MATERIALS };
}
