// Procedural M3/M5 Alpine Fjord Cable Terminal (`ModelKind = 'station'`).
//
// Steep Stone-and-Alloy Mountain Tramway Summit Station (~15.2 m wide x 14.8 m tall x 15.6 m
// deep) with a paired 50.9 m approach span, designed for `alpine-peaks-v1` / `fjord-coast-v1` sheer cliffside tramway overlooks:
//   - Grounded granite summit plinth (`y = 0.000 m`) with splayed rock-anchor buttresses and a
//     cantilevered `+z` tramway arrival ramp & twin glowing docking beacons (`maxZ > |minZ|`)
//   - Elevated circular concourse deck (`y = 3.40 m`) encircled by dual alloy guardrail tori,
//     panoramic `glass` alpine-view waiting lounge, and vaulted avalanche-shed cupola with dual
//     snow-melt alloy halo tori crowned by a weather-beacon spire reaching exact `y = 14.80 m`
//   - Twin bilaterally symmetric cable-sheave gantry outrigger towers (`+/-x`) topped by vertical
//     XY-plane bullwheel sheave tori (`metal`) and glowing cable-guide beacons
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   tramway arrival deck & docking ramp facing +z, symmetric across x = 0, CCW outward triangles
//   on closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ALPINE_FJORD_CABLE_TERMINAL_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ALPINE_FJORD_CABLE_TERMINAL_MATERIALS`. */
export const ALPINE_FJORD_CABLE_TERMINAL_MATERIAL = {
  /** Summit concourse deck, timber-and-alloy cabin, cupola dome, and gantry legs. */
  primary: 0,
  /** Recessed under-deck machinery vault, avalanche-shed soffits, and cable-drive bays. */
  secondary: 1,
  /** Docking ramp beacons, cable-sheave guide lamps, and summit weather-beacon spire apex. */
  accent: 2,
  /** Vertical bullwheel sheave tori, dual guardrail rings, snow-melt halos, and truss braces. */
  metal: 3,
  /** Concourse curb moldings, cornice rings, and tramway boarding guide rails. */
  trim: 4,
  /** Grounded granite summit plinths, rock-anchor footings, and `+z` arrival ramp (`y = 0`). */
  stone: 5,
  /** Panoramic alpine-view waiting lounge glazing and upper summit lantern drum. */
  glass: 6,
} as const;

export type AlpineFjordCableTerminalMaterialId =
  (typeof ALPINE_FJORD_CABLE_TERMINAL_MATERIAL)[keyof typeof ALPINE_FJORD_CABLE_TERMINAL_MATERIAL];

/** Nominal bounding dimensions of the Alpine Fjord Cable Terminal (metres). */
export const ALPINE_FJORD_CABLE_TERMINAL_SIZE = {
  widthM: 15.2,
  heightM: 14.8,
  depthM: 56.9,
} as const;

export interface AlpineFjordCableTerminalModel {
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
  readonly mat: AlpineFjordCableTerminalMaterialId;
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
  mat: AlpineFjordCableTerminalMaterialId,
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
  mat: AlpineFjordCableTerminalMaterialId,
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
  mat: AlpineFjordCableTerminalMaterialId,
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
  mat: AlpineFjordCableTerminalMaterialId,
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
  mat: AlpineFjordCableTerminalMaterialId,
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

/** Closed vaulted dome resting on flat base cap at `y0` with height `height`. */
function addDome(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  radius: number,
  height: number,
  lonSegs: number,
  latSegs: number,
  mat: AlpineFjordCableTerminalMaterialId,
): void {
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y0 + height, cz)];
  for (let r = 0; r < latSegs; r++) {
    const phi = (r / latSegs) * (Math.PI * 0.5);
    const ringR = Math.cos(phi) * radius;
    const ringY = y0 + Math.sin(phi) * height;
    for (let i = 0; i < lonSegs; i++) {
      const a = (i / lonSegs) * TAU;
      verts.push(pt(cx + Math.cos(a) * ringR, ringY, cz + Math.sin(a) * ringR));
    }
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < lonSegs; i++) {
    const ni = (i + 1) % lonSegs;
    tris.push({
      a: 0,
      b: 2 + i,
      c: 2 + ni,
      uvA: [0.5, 0.5],
      uvB: [i / lonSegs, 0],
      uvC: [(i + 1) / lonSegs, 0],
      mat,
    });
  }
  for (let r = 0; r < latSegs - 1; r++) {
    const base0 = 2 + r * lonSegs;
    const base1 = 2 + (r + 1) * lonSegs;
    const v0 = r / latSegs;
    const v1 = (r + 1) / latSegs;
    for (let i = 0; i < lonSegs; i++) {
      const ni = (i + 1) % lonSegs;
      const u0 = i / lonSegs;
      const u1 = (i + 1) / lonSegs;
      addQuad(
        tris,
        base0 + i,
        base1 + i,
        base1 + ni,
        base0 + ni,
        mat,
        [u0, v0],
        [u0, v1],
        [u1, v1],
        [u1, v0],
      );
    }
  }
  const topBase = 2 + (latSegs - 1) * lonSegs;
  for (let i = 0; i < lonSegs; i++) {
    const ni = (i + 1) % lonSegs;
    tris.push({
      a: topBase + i,
      b: 1,
      c: topBase + ni,
      uvA: [i / lonSegs, 0.9],
      uvB: [0.5, 1],
      uvC: [(i + 1) / lonSegs, 0.9],
      mat,
    });
  }
  emitClosedSolid(acc, verts, tris, true);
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
  mat: AlpineFjordCableTerminalMaterialId,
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
  mat: AlpineFjordCableTerminalMaterialId,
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
  mat: AlpineFjordCableTerminalMaterialId,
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
  // u × v points along dir, so both rings wind CCW viewed from p1.
  for (const centre of [p0, p1]) {
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * TAU;
      const off = add3(scale3(u, Math.cos(a) * radius), scale3(v, Math.sin(a) * radius));
      verts.push(pt(...add3(centre, off)));
    }
  }

  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const a0 = s0 + i;
    const a1 = s0 + next;
    const b0 = s1 + i;
    const b1 = s1 + next;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    addQuad(tris, a0, a1, b1, b0, mat, [u0, 0], [u1, 0], [u1, 1], [u0, 1]);
    tris.push({ a: 0, b: a1, c: a0, uvA: [0.5, 0.5], uvB: [u1, 0], uvC: [u0, 0], mat });
    tris.push({ a: 1, b: b0, c: b1, uvA: [0.5, 0.5], uvB: [u0, 1], uvC: [u1, 1], mat });
  }
  emitClosedSolid(acc, verts, tris, false);
}

/**
 * Build the procedural M3/M5 Alpine Fjord Cable Terminal (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildAlpineFjordCableTerminalModel(): AlpineFjordCableTerminalModel {
  const M = ALPINE_FJORD_CABLE_TERMINAL_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const cz = -0.9;
  const octPhase = Math.PI / 8;

  // --- 1. Grounded granite summit plinth & machinery vault (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, cz, 4.85, 4.25, 1.55, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.52, cz, 3.65, 3.35, 1.88, 8, M.secondary, octPhase, false);

  // Projecting `+z` tramway arrival deck, docking ramp & glowing beacons (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.75, 2.08, 1.78, 1.52, M.stone);
  addBox(acc, 0, 1.76, 4.75, 1.92, 1.62, 1.38, M.primary);
  addBox(acc, 0, 3.36, 4.75, 2.08, 0.22, 1.52, M.trim);
  addRampWedge(acc, 0, 1.82, 6.22, 9.55, 3.36, 0.22, M.stone);
  addRampWedge(acc, 0, 1.48, 6.22, 9.25, 3.48, 0.34, M.primary);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 2.04, 0.0, 8.78, 0.32, 1.24, 0.32, M.stone);
    addCone(acc, sign * 2.04, 1.22, 8.78, 0.24, 0.68, 6, M.accent, 0);
  }

  // --- 2. Circular concourse deck & dual alloy guardrail tori (`y = 3.40 m`) ---
  addFrustum(acc, 0, 3.16, cz, 4.78, 5.02, 0.26, 24, M.secondary, 0, false);
  addFrustum(acc, 0, 3.4, cz, 5.14, 5.14, 0.24, 24, M.primary, 0, true);
  addFrustum(acc, 0, 3.62, cz, 5.22, 5.22, 0.16, 24, M.trim, 0, false);
  addHorizontalTorus(acc, 0, 3.92, cz, 5.08, 0.09, 36, 10, M.metal);
  addHorizontalTorus(acc, 0, 4.56, cz, 5.08, 0.09, 36, 10, M.metal);

  // --- 3. Panoramic alpine lounge, vaulted avalanche cupola & weather spire (`y = 14.80 m`) ---
  addFrustum(acc, 0, 3.76, cz, 3.45, 3.34, 1.15, 20, M.primary, 0, true);
  addFrustum(acc, 0, 4.88, cz, 3.58, 3.58, 0.2, 20, M.trim, 0, false);
  addFrustum(acc, 0, 5.06, cz, 3.18, 3.12, 2.25, 20, M.glass, 0, true);
  addFrustum(acc, 0, 7.28, cz, 3.65, 3.42, 0.34, 20, M.trim, 0, false);

  addDome(acc, 0, 7.58, cz, 3.32, 2.75, 24, 8, M.primary);
  addHorizontalTorus(acc, 0, 7.72, cz, 3.56, 0.12, 34, 10, M.metal);
  addHorizontalTorus(acc, 0, 9.48, cz, 2.34, 0.1, 30, 10, M.metal);

  addFrustum(acc, 0, 10.12, cz, 1.08, 0.84, 1.55, 12, M.glass, 0, true);
  addFrustum(acc, 0, 11.65, cz, 0.94, 0.44, 0.92, 8, M.metal, octPhase, true);
  addCone(acc, 0, 12.55, cz, 0.28, 2.25, 8, M.accent, octPhase);

  // --- 4. Terminal and approach share one transform and LOD chain. ---
  // The central support leaves both cabin paths clear, beyond the last trolley
  // position (+46.5 m) plus the half-length of the cabin (2.7 m).
  const endZ = 50;
  const lineY = 8.45;
  addFrustum(acc, 0, 0, endZ, 0.8, 0.62, 1.25, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.22, endZ, 0.44, 0.28, 7.3, 8, M.primary, octPhase, true);
  addBox(acc, 0, lineY - 0.18, endZ, 6.7, 0.36, 0.22, M.metal);
  for (const sign of [-1, 1] as const) {
    const gx = sign * 6.45;
    addFrustum(acc, gx, 0.0, cz, 1.08, 0.82, 1.65, 8, M.stone, octPhase, false);
    addFrustum(acc, gx, 1.62, cz, 0.62, 0.46, 5.85, 8, M.primary, octPhase, true);
    // Vertical XY-plane cable bullwheel sheave torus facing `+z`
    addVerticalTorus(acc, gx, lineY, cz, 1.15, 0.14, 32, 10, M.metal);
    // Spokes seat the cable socket in the otherwise empty centre of the wheel.
    addStrut(acc, [gx - 1.15, lineY, cz], [gx + 1.15, lineY, cz], 0.085, 6, M.metal);
    addStrut(acc, [gx, lineY - 1.15, cz], [gx, lineY + 1.15, cz], 0.085, 6, M.metal);
    addStrut(acc, [gx, lineY, cz - 0.17], [gx, lineY, cz + 0.23], 0.22, 8, M.trim);
    addStrut(acc, [gx, lineY, cz], [gx, lineY, endZ], 0.07, 8, M.metal);
    addStrut(acc, [sign * 0.18, 6.4, endZ], [sign * 5.6, lineY, endZ], 0.13, 6, M.metal);
    addCone(acc, gx, lineY + 0.16, endZ, 0.16, 0.45, 8, M.accent, 0);
    addCone(acc, gx, 9.55, cz, 0.24, 0.95, 8, M.accent, 0);
    // Twin diagonal alloy gantry truss ties into the main summit cabin
    addStrut(acc, [sign * 6.05, 3.55, cz], [sign * 4.75, 3.55, cz], 0.16, 6, M.metal);
    addStrut(acc, [sign * 6.15, 7.15, cz], [sign * 3.45, 7.35, cz], 0.15, 6, M.metal);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ALPINE_FJORD_CABLE_TERMINAL_MATERIALS };
}
