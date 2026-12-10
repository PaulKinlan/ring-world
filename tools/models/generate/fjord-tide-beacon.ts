// Procedural M3/M4 Fjord Tide Beacon generator (`ModelKind = 'station'`).
//
// M3/M4 Coastal Fjord Tidal Lighthouse (~10.6 m wide x 14.4 m tall x 11.8 m deep), paired 1:1
// with `bioluminescent-fjords-v1`:
//   - 3-tier terraced octagonal basalt seawall pier grounded flush on `y = 0.000 m`, braced by 6
//     radial wave-breaker buttress spurs and a projecting `+z` stone boat-landing quay & stepped
//     pier stairs flanked by twin harbor marker lanterns (`maxZ > |minZ|`)
//   - Tall tapered 12-sided coastal lighthouse tower (`y = 2.20..9.85 m`) with stone belt courses,
//     vertical staircase viewports, `+z` weather-sealed keeper's entry porch, and an arched
//     cantilevered storm-gallery deck carried on 8 corbelled brackets
//   - Double bronze storm-gallery handrail tori surrounding a panoramic 16-sided `glass` Fresnel
//     lantern drum framed by 8 bronze astragal ribs, housing a faceted glowing sea-beacon lens
//     core, crowned by a bronze cupola and zenith finial reaching exact `y = 14.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   boat-landing quay & keeper's entry porch facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const FJORD_TIDE_BEACON_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `FJORD_TIDE_BEACON_MATERIALS`. */
export const FJORD_TIDE_BEACON_MATERIAL = {
  /** Tapered 12-sided lighthouse shaft, cantilevered storm-gallery deck, and `+z` keeper's porch. */
  primary: 0,
  /** Recessed gallery arch soffits, window embrasure reveals, and recessed keeper's door. */
  secondary: 1,
  /** Faceted Fresnel beacon core, `+z` harbor entry beacons, entry lintel signal, and finial. */
  accent: 2,
  /** Double gallery handrail tori, 8 lantern astragal ribs, cupola roof, and mooring bollards. */
  metal: 3,
  /** Arched gallery corbels, tower stringcourse belt rings, balustrade stanchions, and curbs. */
  trim: 4,
  /** Grounded 3-tier terraced basalt seawall pier, wave-breaker spurs, and `+z` quay (`y = 0`). */
  stone: 5,
  /** Panoramic 16-sided Fresnel lantern glass drum and vertical lighthouse staircase viewports. */
  glass: 6,
} as const;

export type FjordTideBeaconMaterialId =
  (typeof FJORD_TIDE_BEACON_MATERIAL)[keyof typeof FJORD_TIDE_BEACON_MATERIAL];

/** Nominal bounding dimensions of the Fjord Tide Beacon (metres). */
export const FJORD_TIDE_BEACON_SIZE = {
  widthM: 10.6,
  heightM: 14.4,
  depthM: 11.8,
} as const;

export interface FjordTideBeaconModel {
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
  readonly mat: FjordTideBeaconMaterialId;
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
  mat: FjordTideBeaconMaterialId,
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
  mat: FjordTideBeaconMaterialId,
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

/** Closed radial basalt wave-breaker buttress spur anchored flush at `y = 0`. */
function addRadialButtress(
  acc: MeshAcc,
  angle: number,
  rIn: number,
  rOut: number,
  hIn: number,
  hOut: number,
  halfWidth: number,
  mat: FjordTideBeaconMaterialId,
): void {
  const dx = Math.cos(angle);
  const dz = Math.sin(angle);
  const tx = -dz;
  const tz = dx;
  const toWorld = (lx: number, ly: number, lz: number): Vec3 =>
    pt(dx * lz + tx * lx, ly, dz * lz + tz * lx);

  const verts: Vec3[] = [
    toWorld(-halfWidth, 0, rIn),
    toWorld(halfWidth, 0, rIn),
    toWorld(halfWidth * 0.7, 0, rOut),
    toWorld(-halfWidth * 0.7, 0, rOut),
    toWorld(-halfWidth * 0.78, hIn, rIn),
    toWorld(halfWidth * 0.78, hIn, rIn),
    toWorld(halfWidth * 0.54, hOut, rOut),
    toWorld(-halfWidth * 0.54, hOut, rOut),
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
  mat: FjordTideBeaconMaterialId,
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
  mat: FjordTideBeaconMaterialId,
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

/** Closed hemispherical sea-beacon cupola dome grounded at `y0` rising to `y0 + height`. */
function addDome(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  radius: number,
  height: number,
  sides: number,
  rings: number,
  mat: FjordTideBeaconMaterialId,
): void {
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y0 + height, cz)];
  const ringStarts: number[] = [];
  for (let k = 0; k < rings; k++) {
    ringStarts.push(verts.length);
    const elev = (k / rings) * (Math.PI * 0.5);
    const rr = Math.cos(elev) * radius;
    const yy = y0 + Math.sin(elev) * height;
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * TAU;
      verts.push(pt(cx + Math.cos(a) * rr, yy, cz + Math.sin(a) * rr));
    }
  }
  const tris: TriSpec[] = [];
  const baseStart = at(ringStarts, 0);
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push({
      a: 0,
      b: baseStart + i,
      c: baseStart + next,
      uvA: [0.5, 0.5],
      uvB: [u0, 0],
      uvC: [u1, 0],
      mat,
    });
  }
  for (let k = 0; k + 1 < rings; k++) {
    const s0 = at(ringStarts, k);
    const s1 = at(ringStarts, k + 1);
    const v0 = k / rings;
    const v1 = (k + 1) / rings;
    for (let i = 0; i < sides; i++) {
      const next = (i + 1) % sides;
      const u0 = i / sides;
      const u1 = (i + 1) / sides;
      addQuad(
        tris,
        s0 + i,
        s1 + i,
        s1 + next,
        s0 + next,
        mat,
        [u0, v0],
        [u0, v1],
        [u1, v1],
        [u1, v0],
      );
    }
  }
  const topStart = at(ringStarts, rings - 1);
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push({
      a: topStart + i,
      b: 1,
      c: topStart + next,
      uvA: [u0, 0.85],
      uvB: [0.5, 1],
      uvC: [u1, 0.85],
      mat,
    });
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
  mat: FjordTideBeaconMaterialId,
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
  mat: FjordTideBeaconMaterialId,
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
 * Build the procedural M3/M4 Fjord Tide Beacon (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildFjordTideBeaconModel(): FjordTideBeaconModel {
  const M = FJORD_TIDE_BEACON_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier terraced basalt seawall pier & wave-breaker spurs (`y = 0`) ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 0.0, 0, 5.15, 4.72, 0.78, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.74, 0, 4.45, 4.12, 0.76, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.46, 0, 3.85, 3.62, 0.76, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 2.18, 0, 3.72, 3.55, 0.16, 8, M.trim, octPhase, false);

  // 6 Symmetric basalt wave-breaker buttress spurs gripping the fjord rock (`widthM = 10.6 m`)
  const spurAngles = [
    0,
    Math.PI,
    Math.PI * 0.22,
    Math.PI * 0.78,
    -Math.PI * 0.28,
    -Math.PI * 0.72,
  ] as const;
  for (const ang of spurAngles) {
    addRadialButtress(acc, ang, 2.55, 5.3, 2.65, 0.56, 0.44, M.stone);
    addRadialButtress(acc, ang, 2.65, 5.05, 2.76, 0.68, 0.14, M.trim);
  }

  // --- 2. +z Boat-landing quay, stepped pier stairs & twin harbor lanterns (`maxZ > |minZ|`) ---
  addBox(acc, 0, 0.0, 5.45, 2.15, 0.82, 1.25, M.stone);
  addBox(acc, 0, 0.78, 5.95, 1.98, 0.12, 0.65, M.trim);
  for (let s = 0; s < 4; s++) {
    const sy = 0.8 + s * 0.36;
    const sz = 5.15 - s * 0.42;
    addBox(acc, 0, 0.0, sz, 1.38 - s * 0.04, sy + 0.32, 0.26, M.stone);
  }
  for (const sign of [-1, 1] as const) {
    // Mooring bollards & harbor entry beacon lanterns (`z = +6.35 m`)
    const lx = sign * 1.82;
    const lz = 6.32;
    addFrustum(acc, lx, 0.8, lz, 0.24, 0.2, 1.32, 8, M.metal, 0, false);
    addFrustum(acc, lx, 2.1, lz, 0.22, 0.22, 0.38, 10, M.glass, 0, true);
    addFrustum(acc, lx, 2.16, lz, 0.12, 0.12, 0.24, 8, M.accent, 0, false);
    addCone(acc, lx, 2.46, lz, 0.26, 0.22, 10, M.metal, 0);
  }

  // --- 3. Tapered 12-sided lighthouse shaft, belt courses, viewports & keeper's porch ---
  addFrustum(acc, 0, 2.24, 0, 2.88, 2.46, 2.65, 12, M.primary, 0, true);
  addHorizontalTorus(acc, 0, 4.88, 0, 2.52, 0.1, 32, 8, M.trim);
  addFrustum(acc, 0, 4.86, 0, 2.48, 2.14, 2.6, 12, M.primary, 0, true);
  addHorizontalTorus(acc, 0, 7.45, 0, 2.2, 0.1, 32, 8, M.trim);
  addFrustum(acc, 0, 7.42, 0, 2.16, 1.88, 2.38, 12, M.primary, 0, true);

  // Projecting `+z` weather-sealed keeper's entry porch (`y = 2.24..4.55 m`)
  addBox(acc, 0, 2.24, 3.05, 1.12, 2.25, 0.72, M.primary);
  addBox(acc, 0, 4.44, 3.08, 1.24, 0.22, 0.84, M.trim);
  addBox(acc, 0, 2.32, 3.74, 0.72, 1.78, 0.12, M.secondary);
  addBox(acc, 0, 4.18, 3.78, 0.86, 0.16, 0.12, M.accent);

  // Recessed staircase viewport embrasures on cardinal faces (`y = 5.45 m` & `y = 8.05 m`)
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addFrustum(acc, ca * 2.26, 5.45, sa * 2.26, 0.34, 0.34, 1.18, 6, M.secondary, a, false);
    addFrustum(acc, ca * 2.36, 5.56, sa * 2.36, 0.22, 0.22, 0.96, 6, M.glass, a, false);
    addFrustum(acc, ca * 1.98, 8.05, sa * 1.98, 0.3, 0.3, 1.05, 6, M.secondary, a, false);
    addFrustum(acc, ca * 2.08, 8.14, sa * 2.08, 0.2, 0.2, 0.86, 6, M.glass, a, false);
  }

  // --- 4. Arched cantilevered storm-gallery deck, 8 corbels & double bronze handrails ---
  // Dark vaulted under-gallery soffit collar (`y = 9.40..9.82 m`)
  addFrustum(acc, 0, 9.4, 0, 1.92, 2.95, 0.42, 16, M.secondary, 0, false);
  // Cantilevered circular storm-gallery floor deck (`y = 9.78..10.22 m`, `r = 3.04 m`)
  addFrustum(acc, 0, 9.78, 0, 3.02, 3.06, 0.44, 16, M.primary, 0, false);
  addFrustum(acc, 0, 10.18, 0, 3.04, 3.04, 0.14, 16, M.trim, 0, false);

  // 8 Arched stone-and-trim storm-gallery corbel brackets + perimeter gallery arches
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const nextA = octPhase + ((i + 1) / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 1.88, 8.82, sa * 1.88], [ca * 2.92, 9.78, sa * 2.92], 0.16, 8, M.trim);
    // Gallery arched brace connecting adjacent corbel tips
    const mx = (ca + Math.cos(nextA)) * 1.44;
    const mz = (sa + Math.sin(nextA)) * 1.44;
    addStrut(acc, [ca * 2.86, 9.52, sa * 2.86], [mx, 9.74, mz], 0.09, 6, M.trim);
  }

  // Double bronze storm-gallery handrail tori (`y = 10.72 m` & `11.18 m`) + 16 stanchions
  addHorizontalTorus(acc, 0, 11.18, 0, 2.92, 0.068, 36, 10, M.metal);
  addHorizontalTorus(acc, 0, 10.72, 0, 2.92, 0.048, 36, 8, M.metal);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    addFrustum(acc, Math.cos(a) * 2.92, 10.26, Math.sin(a) * 2.92, 0.055, 0.05, 0.94, 6, M.trim, 0);
  }

  // --- 5. Panoramic 16-sided Fresnel lantern glass drum, astragal ribs & sea-beacon crown (`14.40 m`) ---
  // Lower lantern murette dado wall (`y = 10.22..10.72 m`)
  addFrustum(acc, 0, 10.22, 0, 1.82, 1.76, 0.5, 16, M.primary, 0, true);
  // Panoramic 16-sided Fresnel lantern glass drum (`y = 10.68..12.56 m`)
  addFrustum(acc, 0, 10.68, 0, 1.66, 1.66, 1.88, 16, M.glass, 0, true);
  // Glowing faceted Fresnel sea-beacon lens core suspended inside the glass drum
  addFrustum(acc, 0, 10.96, 0, 0.86, 0.86, 1.32, 12, M.accent, 0, false);
  addHorizontalTorus(acc, 0, 11.62, 0, 1.02, 0.09, 28, 8, M.accent);

  // 8 Vertical bronze lantern-drum astragal ribs & upper bronze crown cornice torus
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    addFrustum(
      acc,
      Math.cos(a) * 1.74,
      10.66,
      Math.sin(a) * 1.74,
      0.068,
      0.068,
      1.94,
      6,
      M.metal,
      a,
    );
  }
  addHorizontalTorus(acc, 0, 12.58, 0, 1.82, 0.11, 32, 10, M.metal);

  // Bronze hemispherical sea-beacon cupola dome (`y = 12.56..13.78 m`) & zenith finial (`14.40 m`)
  addDome(acc, 0, 12.56, 0, 1.76, 1.22, 18, 5, M.metal);
  addFrustum(acc, 0, 13.7, 0, 0.28, 0.16, 0.24, 10, M.metal, 0, false);
  addCone(acc, 0, 13.92, 0, 0.14, 0.48, 10, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: FJORD_TIDE_BEACON_MATERIALS };
}
