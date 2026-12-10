// Procedural M3/M6 Tundra Cryo Weather Dome (`ModelKind = 'station'`).
//
// Polar Permafrost Cryogenic Barometer & Wind-Profiler Weather Dome (~15.1 m wide x 15.95 m
// tall x 16.0 m deep), designed for `tundra-steppes-v1` / `arctic-shelves-v1` permafrost plains:
//   - Grounded thermal-break octagonal permafrost bastion (`y = 0.000 m`) braced by 8 raking frost
//     buttresses and a projecting `+z` insulated ramp & airlock entry flanked by twin blizzard
//     beacons (`maxZ > |minZ|`)
//   - Elevated circular meteorological rotunda (`primary` + `glass` heated observation cupola +
//     `trim` snow-shed cornices) encircled by dual storm-deck guardrails (`metal`)
//   - Twin bilaterally symmetric `+/-x` wind-profiler towers carrying vertical XY-plane sonic
//     anemometer rings (`metal`) and crystalline telemetry indicators (`glass`), tied by
//     cross-braced overhead trusses
//   - Upper three-ring polar telemetry crown (`metal` tori) and de-icing mast reaching exact
//     `y = 15.95 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   insulated ramp & airlock entry facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const TUNDRA_CRYO_WEATHER_DOME_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `TUNDRA_CRYO_WEATHER_DOME_MATERIALS`. */
export const TUNDRA_CRYO_WEATHER_DOME_MATERIAL = {
  /** Meteorological rotunda hull, wind-profiler towers, and airlock canopy. */
  primary: 0,
  /** Recessed heat-exchanger vents, shadowed airlock portal, and bastion niches. */
  secondary: 1,
  /** Blizzard beacon caps, profiler tower strobes, and crowning de-icing apex. */
  accent: 2,
  /** Storm-deck guardrails, vertical anemometer rings, telemetry tori, and trusses. */
  metal: 3,
  /** Snow-shed cornice bands, ramp balustrade curbs, and cupola bezels. */
  trim: 4,
  /** Grounded permafrost bastion, frost buttresses, and `+z` ramp (`y = 0`). */
  stone: 5,
  /** Heated observation cupola glazing, telemetry indicators, and upper lantern. */
  glass: 6,
} as const;

export type TundraCryoWeatherDomeMaterialId =
  (typeof TUNDRA_CRYO_WEATHER_DOME_MATERIAL)[keyof typeof TUNDRA_CRYO_WEATHER_DOME_MATERIAL];

/** Nominal bounding dimensions of the Tundra Cryo Weather Dome (metres). */
export const TUNDRA_CRYO_WEATHER_DOME_SIZE = {
  widthM: 15.1,
  heightM: 15.95,
  depthM: 16.0,
} as const;

export interface TundraCryoWeatherDomeModel {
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
  readonly mat: TundraCryoWeatherDomeMaterialId;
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
  mat: TundraCryoWeatherDomeMaterialId,
  uvA: Vec2 = [0, 0],
  uvB: Vec2 = [1, 0],
  uvC: Vec2 = [1, 1],
  uvD: Vec2 = [0, 1],
): void {
  tris.push({ a, b, c, uvA, uvB, uvC, mat }, { a, b: c, c: d, uvA, uvB: uvC, uvC: uvD, mat });
}

function addBox(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: TundraCryoWeatherDomeMaterialId,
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

function addRampWedge(
  acc: MeshAcc,
  cx: number,
  hx: number,
  z0: number,
  z1: number,
  yBase: number,
  h0: number,
  h1: number,
  mat: TundraCryoWeatherDomeMaterialId,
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

function addFrustum(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r0: number,
  r1: number,
  height: number,
  sides: number,
  mat: TundraCryoWeatherDomeMaterialId,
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

function addCone(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r: number,
  height: number,
  sides: number,
  mat: TundraCryoWeatherDomeMaterialId,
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

function addHorizontalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: TundraCryoWeatherDomeMaterialId,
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

function addVerticalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: TundraCryoWeatherDomeMaterialId,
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

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: TundraCryoWeatherDomeMaterialId,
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
 * Build the procedural M3/M6 Tundra Cryo Weather Dome (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildTundraCryoWeatherDomeModel(): TundraCryoWeatherDomeModel {
  const M = TUNDRA_CRYO_WEATHER_DOME_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const octPhase = Math.PI / 8;

  // --- 1. Grounded Thermal-Break Permafrost Bastion (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, 0, 6.12, 5.64, 0.77, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.75, 0, 5.16, 5.0, 0.44, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 1.17, 0, 5.02, 4.32, 1.36, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 2.51, 0, 4.52, 4.36, 0.39, 8, M.trim, octPhase, false);

  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 5.52, 0.42, sa * 5.52], [ca * 3.7, 3.56, sa * 3.7], 0.26, 6, M.stone);
    addBox(acc, ca * 5.52, 0.0, sa * 5.52, 0.42, 0.66, 0.42, M.secondary);
  }

  // --- 2. Projecting +z Insulated Ramp, Airlock Entry & Blizzard Beacons ---
  addRampWedge(acc, 0, 1.76, 4.28, 9.2, 0.0, 1.44, 0.28, M.stone);
  for (const sx of [-1, 1] as const) {
    addRampWedge(acc, sx * 1.94, 0.2, 4.28, 9.2, 0.0, 1.82, 0.56, M.trim);
  }
  addBox(acc, 0, 1.3, 4.32, 1.62, 3.08, 0.9, M.primary);
  addBox(acc, 0, 1.42, 5.16, 0.98, 2.2, 0.2, M.secondary);
  addBox(acc, 0, 4.02, 4.56, 1.76, 0.38, 0.82, M.trim);
  addRampWedge(acc, 0, 1.66, 3.3, 5.42, 4.38, 5.12, 4.52, M.primary);
  addBox(acc, 0, 3.72, 5.3, 0.92, 0.19, 0.09, M.accent);

  for (const sx of [-1, 1] as const) {
    const px = sx * 2.74;
    const pz = 8.42;
    addFrustum(acc, px, 0.0, pz, 0.62, 0.5, 0.51, 6, M.stone, 0, false);
    addFrustum(acc, px, 0.49, pz, 0.38, 0.3, 1.24, 6, M.primary, 0, false);
    addFrustum(acc, px, 1.71, pz, 0.33, 0.27, 0.66, 6, M.glass, 0, false);
    addFrustum(acc, px, 2.35, pz, 0.4, 0.32, 0.2, 6, M.trim, 0, false);
    addCone(acc, px, 2.53, pz, 0.27, 0.68, 6, M.accent, 0);
  }

  addBox(acc, 0, 0.0, -5.48, 0.88, 3.84, 0.7, M.stone);
  addFrustum(acc, 0, 0.0, -6.02, 0.8, 0.45, 3.06, 6, M.secondary, 0, false);

  // --- 3. Meteorological Rotunda, Heated Observation Cupola & Guardrails ---
  addFrustum(acc, 0, 2.88, 0, 3.96, 3.64, 1.5, 12, M.primary, 0, true);
  addFrustum(acc, 0, 4.36, 0, 4.52, 4.4, 0.45, 12, M.trim, 0, false);
  addHorizontalTorus(acc, 0, 5.22, 0, 4.46, 0.11, 34, 8, M.metal);
  addHorizontalTorus(acc, 0, 5.76, 0, 4.46, 0.11, 34, 8, M.metal);

  addFrustum(acc, 0, 4.79, 0, 3.42, 3.08, 2.46, 12, M.glass, 0, true);
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    addStrut(
      acc,
      [Math.cos(a) * 3.62, 4.71, Math.sin(a) * 3.62],
      [Math.cos(a) * 3.26, 7.39, Math.sin(a) * 3.26],
      0.19,
      6,
      M.primary,
    );
  }
  addFrustum(acc, 0, 7.23, 0, 3.54, 3.38, 0.45, 12, M.trim, 0, false);
  addFrustum(acc, 0, 7.66, 0, 2.96, 2.24, 1.14, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 8.78, 0, 2.38, 2.14, 0.44, 8, M.secondary, octPhase, false);

  // --- 4. Twin Symmetric +/-x Wind-Profiler Towers ---
  for (const sx of [-1, 1] as const) {
    const tx = sx * 6.3;
    addFrustum(acc, tx, 0.0, 0, 1.1, 0.82, 1.48, 6, M.stone, 0, false);
    addFrustum(acc, tx, 1.46, 0, 0.66, 0.44, 5.82, 6, M.primary, 0, true);
    addFrustum(acc, tx, 4.42, 0, 0.72, 0.66, 0.4, 6, M.trim, 0, false);
    addFrustum(acc, tx, 7.26, 0, 0.56, 0.48, 0.58, 6, M.secondary, 0, false);
    addVerticalTorus(acc, tx, 8.8, 0, 1.08, 0.12, 28, 8, M.metal);
    addBox(acc, tx, 8.18, 0, 0.56, 1.2, 0.17, M.glass);
    addCone(acc, tx, 9.86, 0, 0.26, 0.86, 6, M.accent, 0);

    addStrut(acc, [sx * 5.88, 4.62, 0.39], [sx * 3.96, 4.62, 0.39], 0.14, 6, M.primary);
    addStrut(acc, [sx * 5.88, 4.62, -0.39], [sx * 3.96, 4.62, -0.39], 0.14, 6, M.primary);
    addStrut(acc, [sx * 5.96, 7.1, 0], [sx * 3.2, 7.52, 0], 0.13, 6, M.metal);
    addStrut(acc, [sx * 5.96, 2.4, 0], [sx * 4.32, 4.22, 0], 0.14, 6, M.metal);
  }

  // --- 5. Upper Polar Telemetry Crown & De-Icing Mast (`y = 9.20..15.95`) ---
  addFrustum(acc, 0, 9.2, 0, 2.0, 1.62, 1.08, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 10.26, 0, 1.4, 1.08, 2.66, 8, M.glass, octPhase, false);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    addStrut(
      acc,
      [Math.cos(a) * 1.58, 10.18, Math.sin(a) * 1.58],
      [Math.cos(a) * 1.24, 13.08, Math.sin(a) * 1.24],
      0.13,
      6,
      M.primary,
    );
  }

  addHorizontalTorus(acc, 0, 10.38, 0, 2.82, 0.14, 32, 8, M.metal);
  addHorizontalTorus(acc, 0, 11.66, 0, 2.5, 0.14, 32, 8, M.metal);
  addHorizontalTorus(acc, 0, 12.92, 0, 2.08, 0.13, 30, 8, M.metal);

  addFrustum(acc, 0, 12.9, 0, 1.34, 1.26, 0.44, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 13.32, 0, 1.08, 0.62, 0.72, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 14.02, 0, 0.54, 0.4, 0.62, 8, M.accent, octPhase, false);
  addFrustum(acc, 0, 14.62, 0, 0.27, 0.14, 0.65, 6, M.metal, 0, true);
  addCone(acc, 0, 15.25, 0, 0.17, 0.7, 6, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: TUNDRA_CRYO_WEATHER_DOME_MATERIALS };
}
