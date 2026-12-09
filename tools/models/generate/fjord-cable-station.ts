// Procedural Fjord Cable Station generator (`ModelKind = 'station'`).
//
// Alpine-fjord cliffside aerial-tramway terminal pairing with `alpine-fjord-v1`: a ~9.2 m wide x
// 13.4 m tall x 11.8 m deep mountain cableway station:
//   - Stepped battered alpine granite anchor pier grounded flush on `y = 0.000 m`, flanked by
//     6 rock-bolted buttresses, rear covered terrace & 6 stone approach stairs, and forward thrust piers
//   - Elevated panoramic translucent `glass` passenger embarkation deck (`y = 4.10 -> 7.60 m`) with
//     18 steel mullions, timber boarding deck, safety stanchions & dual perimeter handrails
//   - Steep pitched alpine snow-shed A-frame roof (`y = 7.45 -> 12.60 m`) with heavy ridge beam,
//     exposed roof purlins, twin snow-guard rails, glazed gable clerestories, and crowning
//     anemometer/beacon mast reaching exact `y = 13.40 m`
//   - Cantilevered `+z` steel cable-sheave gantry (`z = +2.40 -> +7.60 m`, `maxZ > |minZ|`) with
//     twin spoked 36-segment bullwheel sheaves, diagonal knee-struts, upper tension tie-backs,
//     16 grooved cable guide rollers, and outbound haul-cable stubs
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   cantilevered cable-sheave gantry facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const FJORD_CABLE_STATION_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `FJORD_CABLE_STATION_MATERIALS`. */
export const FJORD_CABLE_STATION_MATERIAL = {
  /** Steep alpine snow-shed roof panels, timber passenger deck, and gable fascia cladding. */
  primary: 0,
  /** Recessed terminal lower bulkhead walls, roof soffit eaves, and gantry box-beam webs. */
  secondary: 1,
  /** Bullwheel sheave safety rims, gantry beacon chevrons, and summit anemometer bands. */
  accent: 2,
  /** Cantilevered steel cable-sheave gantry, spoked bullwheels, guide rollers, and haul cables. */
  metal: 3,
  /** Heavy alpine ridge timber, roof purlins, snow-guard rails, and passenger deck stanchions. */
  trim: 4,
  /** Battered fjord granite cliff-anchor pier, rock-bolted buttresses, and rear stone stairs. */
  stone: 5,
  /** Panoramic wrap-around passenger embarkation hall glazing and gable clerestory windows. */
  glass: 6,
} as const;

export type FjordCableStationMaterialId =
  (typeof FJORD_CABLE_STATION_MATERIAL)[keyof typeof FJORD_CABLE_STATION_MATERIAL];

/** Nominal bounding dimensions of the Fjord Cable Station (metres). */
export const FJORD_CABLE_STATION_SIZE = {
  widthM: 9.2,
  heightM: 13.4,
  depthM: 11.8,
} as const;

export interface FjordCableStationModel {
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
  readonly mat: FjordCableStationMaterialId;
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

function emitSolid(acc: MeshAcc, verts: readonly Vec3[], tris: readonly TriSpec[]): void {
  let vol6 = 0;
  for (const t of tris) {
    const a = at(verts, t.a);
    const b = at(verts, t.b);
    const c = at(verts, t.c);
    vol6 += dot3(a, cross3(b, c));
  }
  const flip = vol6 < 0;
  for (const t of tris) {
    const i0 = t.a;
    const i1 = flip ? t.c : t.b;
    const i2 = flip ? t.b : t.c;
    const uv0 = t.uvA;
    const uv1 = flip ? t.uvC : t.uvB;
    const uv2 = flip ? t.uvB : t.uvC;
    const a = at(verts, i0);
    const b = at(verts, i1);
    const c = at(verts, i2);
    const n = normalize3(...cross3(sub3(b, a), sub3(c, a)));
    const base = acc.positions.length / 3;
    const triV: readonly [Vec3, Vec2][] = [
      [a, uv0],
      [b, uv1],
      [c, uv2],
    ];
    for (const [v, uv] of triV) {
      acc.positions.push(v[0], v[1], v[2]);
      acc.normals.push(f32(n[0]), f32(n[1]), f32(n[2]));
      acc.uvs.push(f32(clamp01(uv[0])), f32(clamp01(uv[1])));
      acc.materialIds.push(t.mat);
    }
    acc.indices.push(base, base + 1, base + 2);
  }
}

/** Closed box rotated around Z (roll) then Y (yaw) for sloped snow-shed roofs and beams. */
function addOrientedBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: FjordCableStationMaterialId,
  rollZ = 0,
  yawY = 0,
): void {
  const cr = Math.cos(rollZ);
  const sr = Math.sin(rollZ);
  const cyw = Math.cos(yawY);
  const syw = Math.sin(yawY);
  const local: readonly Vec3[] = [
    [-hx, -hy, -hz],
    [hx, -hy, -hz],
    [hx, -hy, hz],
    [-hx, -hy, hz],
    [-hx, hy, -hz],
    [hx, hy, -hz],
    [hx, hy, hz],
    [-hx, hy, hz],
  ];
  const verts = local.map(([lx, ly, lz]) => {
    const rx = lx * cr - ly * sr;
    const ry = lx * sr + ly * cr;
    return pt(cx + rx * cyw + lz * syw, cy + ry, cz - rx * syw + lz * cyw);
  });
  const quads: readonly [number, number, number, number][] = [
    [0, 1, 2, 3],
    [4, 7, 6, 5],
    [0, 4, 5, 1],
    [2, 6, 7, 3],
    [0, 3, 7, 4],
    [1, 5, 6, 2],
  ];
  const tris: TriSpec[] = [];
  for (const [q0, q1, q2, q3] of quads) {
    tris.push(
      { a: q0, b: q1, c: q2, uvA: [0, 0], uvB: [1, 0], uvC: [1, 1], mat },
      { a: q0, b: q2, c: q3, uvA: [0, 0], uvB: [1, 1], uvC: [0, 1], mat },
    );
  }
  emitSolid(acc, verts, tris);
}

/** Closed tapered rectangular frustum between `y0` and `y1` around `(cx, cz)`. */
function addTaperedBox(
  acc: MeshAcc,
  cx: number,
  cz: number,
  y0: number,
  y1: number,
  hx0: number,
  hz0: number,
  hx1: number,
  hz1: number,
  mat: FjordCableStationMaterialId,
): void {
  const verts: Vec3[] = [
    pt(cx - hx0, y0, cz - hz0),
    pt(cx + hx0, y0, cz - hz0),
    pt(cx + hx0, y0, cz + hz0),
    pt(cx - hx0, y0, cz + hz0),
    pt(cx - hx1, y1, cz - hz1),
    pt(cx + hx1, y1, cz - hz1),
    pt(cx + hx1, y1, cz + hz1),
    pt(cx - hx1, y1, cz + hz1),
  ];
  const quads: readonly [number, number, number, number][] = [
    [0, 1, 2, 3],
    [4, 7, 6, 5],
    [0, 4, 5, 1],
    [2, 6, 7, 3],
    [0, 3, 7, 4],
    [1, 5, 6, 2],
  ];
  const tris: TriSpec[] = [];
  for (const [q0, q1, q2, q3] of quads) {
    tris.push(
      { a: q0, b: q1, c: q2, uvA: [0, 0], uvB: [1, 0], uvC: [1, 1], mat },
      { a: q0, b: q2, c: q3, uvA: [0, 0], uvB: [1, 1], uvC: [0, 1], mat },
    );
  }
  emitSolid(acc, verts, tris);
}

/** Closed triangular gable prism spanning `z0..z1` with symmetric base `[-hx, +hx]` at `yBot` and peak `(0, yTop)`. */
function addGablePrism(
  acc: MeshAcc,
  z0: number,
  z1: number,
  hx: number,
  yBot: number,
  yTop: number,
  mat: FjordCableStationMaterialId,
): void {
  const verts: Vec3[] = [
    pt(-hx, yBot, z0),
    pt(hx, yBot, z0),
    pt(0, yTop, z0),
    pt(-hx, yBot, z1),
    pt(hx, yBot, z1),
    pt(0, yTop, z1),
  ];
  const tris: TriSpec[] = [
    // -z cap
    { a: 0, b: 2, c: 1, uvA: [0, 0], uvB: [0.5, 1], uvC: [1, 0], mat },
    // +z cap
    { a: 3, b: 4, c: 5, uvA: [0, 0], uvB: [1, 0], uvC: [0.5, 1], mat },
    // bottom
    { a: 0, b: 1, c: 4, uvA: [0, 0], uvB: [1, 0], uvC: [1, 1], mat },
    { a: 0, b: 4, c: 3, uvA: [0, 0], uvB: [1, 1], uvC: [0, 1], mat },
    // -x slope
    { a: 0, b: 3, c: 5, uvA: [0, 0], uvB: [1, 0], uvC: [1, 1], mat },
    { a: 0, b: 5, c: 2, uvA: [0, 0], uvB: [1, 1], uvC: [0, 1], mat },
    // +x slope
    { a: 1, b: 2, c: 5, uvA: [0, 0], uvB: [0, 1], uvC: [1, 1], mat },
    { a: 1, b: 5, c: 4, uvA: [0, 0], uvB: [1, 1], uvC: [1, 0], mat },
  ];
  emitSolid(acc, verts, tris);
}

interface LatheRing {
  readonly y: number;
  readonly r: number;
  readonly mat?: FjordCableStationMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: FjordCableStationMaterialId,
  angleOffset = 0,
): void {
  const verts: Vec3[] = [];
  const first = at(rings, 0);
  const last = at(rings, rings.length - 1);
  const botCenter = verts.length;
  verts.push(pt(cx, first.y, cz));
  const ringStarts: number[] = [];
  for (const ring of rings) {
    ringStarts.push(verts.length);
    for (let s = 0; s < sides; s++) {
      const ang = angleOffset + (s / sides) * TAU;
      verts.push(pt(cx + Math.cos(ang) * ring.r, ring.y, cz + Math.sin(ang) * ring.r));
    }
  }
  const topCenter = verts.length;
  verts.push(pt(cx, last.y, cz));

  const tris: TriSpec[] = [];
  const botStart = at(ringStarts, 0);
  const bMat = first.mat ?? defaultMat;
  for (let s = 0; s < sides; s++) {
    const sn = (s + 1) % sides;
    tris.push({
      a: botCenter,
      b: botStart + s,
      c: botStart + sn,
      uvA: [0.5, 0.5],
      uvB: [s / sides, 0],
      uvC: [(s + 1) / sides, 0],
      mat: bMat,
    });
  }
  const totalV = Math.max(1, rings.length - 1);
  for (let r = 0; r < rings.length - 1; r++) {
    const r0 = at(ringStarts, r);
    const r1 = at(ringStarts, r + 1);
    const mat = at(rings, r).mat ?? defaultMat;
    const v0 = r / totalV;
    const v1 = (r + 1) / totalV;
    for (let s = 0; s < sides; s++) {
      const sn = (s + 1) % sides;
      const u0 = s / sides;
      const u1 = (s + 1) / sides;
      tris.push(
        { a: r0 + s, b: r1 + s, c: r1 + sn, uvA: [u0, v0], uvB: [u0, v1], uvC: [u1, v1], mat },
        { a: r0 + s, b: r1 + sn, c: r0 + sn, uvA: [u0, v0], uvB: [u1, v1], uvC: [u1, v0], mat },
      );
    }
  }
  const topStart = at(ringStarts, rings.length - 1);
  const tMat = last.mat ?? defaultMat;
  for (let s = 0; s < sides; s++) {
    const sn = (s + 1) % sides;
    tris.push({
      a: topCenter,
      b: topStart + sn,
      c: topStart + s,
      uvA: [0.5, 0.5],
      uvB: [(s + 1) / sides, 1],
      uvC: [s / sides, 1],
      mat: tMat,
    });
  }
  emitSolid(acc, verts, tris);
}

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: FjordCableStationMaterialId,
): void {
  const dir = sub3(p1, p0);
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (len < 1e-6) return;
  const fwd = scale3(dir, 1 / len);
  const ref: Vec3 = Math.abs(fwd[1]) > 0.92 ? [1, 0, 0] : [0, 1, 0];
  const right = normalize3(...cross3(ref, fwd));
  const up = normalize3(...cross3(fwd, right));

  const verts: Vec3[] = [pt(p0[0], p0[1], p0[2])];
  const s0 = verts.length;
  for (let s = 0; s < sides; s++) {
    const ang = (s / sides) * TAU;
    const c = Math.cos(ang) * r0;
    const sn = Math.sin(ang) * r0;
    verts.push(
      pt(
        p0[0] + right[0] * c + up[0] * sn,
        p0[1] + right[1] * c + up[1] * sn,
        p0[2] + right[2] * c + up[2] * sn,
      ),
    );
  }
  const s1 = verts.length;
  for (let s = 0; s < sides; s++) {
    const ang = (s / sides) * TAU;
    const c = Math.cos(ang) * r1;
    const sn = Math.sin(ang) * r1;
    verts.push(
      pt(
        p1[0] + right[0] * c + up[0] * sn,
        p1[1] + right[1] * c + up[1] * sn,
        p1[2] + right[2] * c + up[2] * sn,
      ),
    );
  }
  const c1 = verts.length;
  verts.push(pt(p1[0], p1[1], p1[2]));

  const tris: TriSpec[] = [];
  for (let s = 0; s < sides; s++) {
    const sn = (s + 1) % sides;
    const u0 = s / sides;
    const u1 = (s + 1) / sides;
    tris.push(
      { a: 0, b: s0 + sn, c: s0 + s, uvA: [0.5, 0], uvB: [u1, 0], uvC: [u0, 0], mat },
      { a: s0 + s, b: s0 + sn, c: s1 + sn, uvA: [u0, 0], uvB: [u1, 0], uvC: [u1, 1], mat },
      { a: s0 + s, b: s1 + sn, c: s1 + s, uvA: [u0, 0], uvB: [u1, 1], uvC: [u0, 1], mat },
      { a: c1, b: s1 + s, c: s1 + sn, uvA: [0.5, 1], uvB: [u0, 1], uvC: [u1, 1], mat },
    );
  }
  emitSolid(acc, verts, tris);
}

/** Closed seamless torus rim (used for the twin aerial-tramway bullwheel sheaves). */
function addTorusRing(
  acc: MeshAcc,
  center: Vec3,
  axisU: Vec3,
  axisV: Vec3,
  majorR: number,
  tubeRx: number,
  tubeRy: number,
  majorSegs: number,
  minorSegs: number,
  mat: FjordCableStationMaterialId,
): void {
  const axisN = normalize3(...cross3(axisU, axisV));
  const verts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const theta = (i / majorSegs) * TAU;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    const radDir = add3(scale3(axisU, ct), scale3(axisV, st));
    const ringCenter = add3(center, scale3(radDir, majorR));
    for (let j = 0; j < minorSegs; j++) {
      const phi = (j / minorSegs) * TAU;
      const cp = Math.cos(phi) * tubeRx;
      const sp = Math.sin(phi) * tubeRy;
      const p = add3(ringCenter, add3(scale3(radDir, cp), scale3(axisN, sp)));
      verts.push(pt(p[0], p[1], p[2]));
    }
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const inext = (i + 1) % majorSegs;
    const u0 = i / majorSegs;
    const u1 = (i + 1) / majorSegs;
    for (let j = 0; j < minorSegs; j++) {
      const jnext = (j + 1) % minorSegs;
      const v0 = j / minorSegs;
      const v1 = (j + 1) / minorSegs;
      const a = i * minorSegs + j;
      const b = inext * minorSegs + j;
      const c = inext * minorSegs + jnext;
      const d = i * minorSegs + jnext;
      tris.push(
        { a, b, c, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat },
        { a, b: c, c: d, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat },
      );
    }
  }
  emitSolid(acc, verts, tris);
}

/**
 * Build the procedural Fjord Cable Station (`station`) mesh and material table.
 * Grounded on `y = 0`, symmetric across `x = 0`, cantilevered cable-sheave gantry facing `+z`.
 */
export function buildFjordCableStationModel(): FjordCableStationModel {
  const M = FJORD_CABLE_STATION_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // 1. Stepped battered alpine granite cliff-anchor pier grounded flush at `y = 0.000 m`.
  addTaperedBox(acc, 0, -0.75, 0.0, 2.25, 4.45, 3.25, 4.05, 2.95, M.stone);
  addTaperedBox(acc, 0, -0.7, 2.2, 4.2, 3.85, 2.78, 3.55, 2.58, M.stone);
  // Heavy coping ledge & lower machinery gallery band.
  addOrientedBox(acc, 0, 4.3, -0.65, 3.92, 0.16, 2.92, M.secondary);

  // Six flared rock-bolted granite buttresses anchored flush on `y = 0.000 m`.
  for (const side of [-1, 1] as const) {
    for (const bz of [-2.9, -0.7, 1.5] as const) {
      addTaperedBox(acc, side * 4.18, bz, 0.0, 3.55, 0.42, 0.44, 0.24, 0.28, M.stone);
      addOrientedBox(acc, side * 4.18, 3.65, bz, 0.28, 0.11, 0.32, M.trim);
    }
  }

  // Rear stone entry stairs (`z = -4.20..-3.00 m`) ascending to the passenger hall entrance.
  for (let step = 0; step < 6; step++) {
    const yBot = step === 0 ? 0.0 : step * 0.68 - 0.04;
    const yTop = (step + 1) * 0.68 + 0.02;
    const zCenter = -4.02 + step * 0.21;
    const hx = 1.56 - step * 0.03;
    addOrientedBox(acc, 0, (yBot + yTop) * 0.5, zCenter, hx, (yTop - yBot) * 0.5, 0.16, M.stone);
  }

  // 2. Elevated panoramic `glass` passenger embarkation deck (`y = 4.38 -> 7.65 m`).
  //    Extended boarding deck floor slab (`z = -3.25..+4.10 m`).
  addOrientedBox(acc, 0, 4.52, 0.42, 3.72, 0.16, 3.68, M.primary);
  // Recessed terminal bulkhead core (`z = -3.1..+2.1 m`, `y = 4.64..5.48 m`).
  addOrientedBox(acc, 0, 5.06, -0.5, 3.24, 0.44, 2.6, M.secondary);
  // Wrap-around panoramic translucent `glass` passenger lounge enclosure (`y = 5.44..7.54 m`).
  addOrientedBox(acc, 0, 6.49, -0.5, 3.06, 1.06, 2.46, M.glass);
  // 18 external vertical steel window mullions framing the panoramic glass hall (outside glass).
  for (let i = 0; i < 6; i++) {
    const mz = -2.75 + i * 0.9;
    for (const side of [-1, 1] as const) {
      addOrientedBox(acc, side * 3.16, 6.49, mz, 0.075, 1.12, 0.075, M.metal);
    }
  }
  for (let i = 0; i < 3; i++) {
    const mx = -2.1 + i * 2.1;
    addOrientedBox(acc, mx, 6.49, 2.04, 0.08, 1.12, 0.075, M.metal);
    addOrientedBox(acc, mx, 6.49, -3.04, 0.08, 1.12, 0.075, M.metal);
  }
  // Upper panoramic cornice lintel ring (`y = 7.52..7.82 m`).
  addOrientedBox(acc, 0, 7.68, -0.45, 3.58, 0.16, 2.96, M.trim);

  // Exterior cantilevered boarding balcony stanchions & handrails (`z = +2.15..+4.02 m`).
  for (const side of [-1, 1] as const) {
    const rx = side * 3.54;
    for (let i = 0; i < 4; i++) {
      const sz = 2.18 + i * 0.58;
      addLathe(
        acc,
        rx,
        sz,
        8,
        [
          { y: 4.66, r: 0.06, mat: M.metal },
          { y: 5.74, r: 0.048, mat: M.trim },
        ],
        M.trim,
      );
    }
    addOrientedBox(acc, side * 3.44, 5.68, 3.06, 0.048, 0.048, 0.96, M.trim);
    addOrientedBox(acc, side * 3.44, 5.2, 3.06, 0.036, 0.036, 0.96, M.metal);
  }

  // 3. Steep alpine snow-shed A-frame roof (`y = 7.72 -> 12.60 m`) + glazed gable clerestories.
  //    Central gable wall & translucent `glass` triangular clerestory (`z = -2.95..+2.05 m`).
  addGablePrism(acc, -2.92, 2.02, 2.98, 7.78, 11.92, M.secondary);
  // Inset glowing translucent `glass` gable clerestory panels protruding cleanly at +/-z.
  addGablePrism(acc, 2.0, 2.18, 2.18, 8.12, 11.18, M.glass);
  addGablePrism(acc, -3.1, -2.9, 2.18, 8.12, 11.18, M.glass);

  // Two steep overhanging snow-shed roof pitch slabs (`rollZ = ±49°`, slight gap from ridge beam).
  const roofPitch = (49 * Math.PI) / 180;
  for (const side of [-1, 1] as const) {
    addOrientedBox(acc, side * 2.16, 9.84, -0.25, 3.16, 0.16, 3.86, M.primary, -side * roofPitch);
    // Secondary dark soffit underlay slab slightly below roof panel.
    addOrientedBox(acc, side * 2.02, 9.68, -0.25, 2.88, 0.09, 3.62, M.secondary, -side * roofPitch);
    // Twin horizontal alpine snow-guard timber/metal rails mounted above each roof slope.
    for (const [gx, gy] of [
      [3.12, 8.98],
      [2.16, 10.08],
    ] as const) {
      addOrientedBox(acc, side * gx, gy, -0.25, 0.075, 0.12, 3.74, M.metal, -side * roofPitch);
    }
    // Exposed roof eave purlin timber tails (`6` per side).
    for (let i = 0; i < 6; i++) {
      const pz = -3.45 + i * 1.28;
      addOrientedBox(acc, side * 3.78, 7.88, pz, 0.28, 0.13, 0.11, M.trim, -side * roofPitch);
    }
  }
  // Heavy alpine ridge beam capping the roof peak (`y = 12.16..12.56 m`).
  addOrientedBox(acc, 0, 12.34, -0.15, 0.34, 0.24, 4.18, M.trim);
  addOrientedBox(acc, 0, 12.6, -0.15, 0.16, 0.08, 4.08, M.accent);

  // Crowning alpine anemometer / weather-beacon mast reaching exact `y = 13.40 m`.
  addLathe(
    acc,
    0,
    -0.35,
    16,
    [
      { y: 12.56, r: 0.26, mat: M.metal },
      { y: 12.82, r: 0.14, mat: M.trim },
      { y: 13.06, r: 0.2, mat: M.glass },
      { y: 13.22, r: 0.12, mat: M.accent },
      { y: 13.4, r: 0.025, mat: M.metal },
    ],
    M.metal,
  );

  // 4. Cantilevered `+z` steel cable-sheave gantry (`z = +2.20 -> +7.60 m`, `maxZ > |minZ|`).
  for (const side of [-1, 1] as const) {
    const gx = side * 1.92;
    // Lower cantilevered box-girder gantry arm projecting from terminal out to `z = +7.35 m`.
    addOrientedBox(acc, gx, 4.46, 4.78, 0.22, 0.26, 2.58, M.metal);
    // Upper cantilevered haul-beam rail supporting the cable sheaves (`y = 8.48 m`).
    addOrientedBox(acc, gx, 8.48, 4.82, 0.2, 0.22, 2.66, M.metal);
    // Twin vertical steel gantry portal columns (`z = +4.25 m` and `z = +6.65 m`).
    addOrientedBox(acc, gx, 6.46, 4.25, 0.18, 1.92, 0.18, M.trim);
    addOrientedBox(acc, gx, 6.46, 6.65, 0.18, 1.92, 0.18, M.trim);
    // Diagonal steel truss web braces inside each gantry arm (staggered slightly so zero welding).
    addStrut(acc, [gx, 4.74, 4.44], [gx, 8.2, 6.46], 0.085, 0.085, 10, M.metal);
    addStrut(acc, [gx * 0.95, 4.74, 6.46], [gx * 0.95, 8.2, 4.44], 0.08, 0.08, 10, M.metal);
    // Heavy diagonal cliff-anchor knee-strut from lower stone pier (`y = 0.95 m`) up to gantry arm.
    addStrut(acc, [side * 2.42, 0.95, 1.95], [gx, 4.28, 5.25], 0.22, 0.17, 12, M.metal);
    // Upper tension tie-back rod from roof ridge/gable anchor (`y = 11.25 m`) to gantry tip (`z = +6.85 m`).
    addStrut(acc, [side * 1.38, 11.25, 1.88], [gx, 8.66, 6.85], 0.075, 0.068, 10, M.metal);

    // Large spoked 36-segment aerial cable bullwheel sheave (`center (gx + side*0.42, 7.15, 5.45)`).
    const wheelX = side * 2.48;
    const wheelCenter: Vec3 = [wheelX, 7.15, 5.45];
    addTorusRing(acc, wheelCenter, [0, 0, 1], [0, 1, 0], 1.12, 0.11, 0.13, 36, 12, M.metal);
    addTorusRing(acc, wheelCenter, [0, 0, 1], [0, 1, 0], 0.96, 0.055, 0.07, 32, 10, M.accent);
    // Central bullwheel axle hub (cleanly bridges gantry column to wheel center).
    addStrut(
      acc,
      [gx - side * 0.18, 7.15, 5.45],
      [wheelX + side * 0.24, 7.15, 5.45],
      0.24,
      0.24,
      16,
      M.trim,
    );
    // 10 radial bullwheel spokes starting on collar radius `r = 0.24 m` out to `r = 0.94 m`.
    for (let s = 0; s < 10; s++) {
      const ang = (s / 10) * TAU;
      const cz = Math.cos(ang);
      const sy = Math.sin(ang);
      addStrut(
        acc,
        [wheelX, 7.15 + sy * 0.24, 5.45 + cz * 0.24],
        [wheelX, 7.15 + sy * 0.94, 5.45 + cz * 0.94],
        0.055,
        0.048,
        8,
        M.metal,
      );
    }

    // Forward cable-guide roller battery (`6` grooved cylindrical rollers along `z = +5.65..+7.35 m`).
    for (let r = 0; r < 6; r++) {
      const rz = 5.65 + r * 0.34;
      addStrut(acc, [wheelX - 0.14, 8.26, rz], [wheelX + 0.14, 8.26, rz], 0.13, 0.13, 12, M.metal);
    }
    // Outbound aerial haul-cable stub projecting cleanly to `z = +7.60 m` (`maxZ = 7.60 m`).
    addStrut(acc, [wheelX, 8.4, 5.45], [wheelX, 8.4, 7.6], 0.048, 0.042, 10, M.metal);
    // High-visibility gantry prow safety beacon chevron (`z = +7.46 m`).
    addOrientedBox(acc, gx, 8.76, 7.22, 0.16, 0.18, 0.16, M.accent);
  }

  // Transverse gantry portal tie beams linking left & right gantry arms (`x = -1.7..+1.7 m`).
  addOrientedBox(acc, 0, 8.48, 4.25, 1.7, 0.18, 0.18, M.metal);
  addOrientedBox(acc, 0, 8.48, 6.65, 1.7, 0.18, 0.18, M.metal);
  addOrientedBox(acc, 0, 8.74, 6.65, 1.15, 0.09, 0.12, M.accent);
  addOrientedBox(acc, 0, 4.46, 6.65, 1.7, 0.18, 0.18, M.secondary);

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: FJORD_CABLE_STATION_MATERIALS,
  };
}
