// Procedural M3 Coral Tide Observatory generator (`ModelKind = 'station'`).
//
// M3 Coastal & Archipelago Tidal Observatory (~11.6 m wide x 12.8 m tall x 12.6 m deep):
//   - 8 grounded flared coral-limestone seawall piers (`y = 0.000..3.60 m`) joined by segmented
//     masonry surge arches around a dark central tide-gauge well drum, plus a projecting `+z`
//     stepped tidal quay jetty & twin harbor marker bollards (`maxZ > |minZ|`)
//   - Circular 16-sided cantilevered promenade deck (`y = 3.60..4.05 m`) with bronze perimeter
//     handrail torus, balustrade stanchions, and 4 symmetric hydrophone winch davit arms
//   - Octagonal observatory rotunda with panoramic wrap-around observation glazing, `+z` covered
//     vestibule porch, and a multi-tiered translucent domed `glass` hydrophone chamber
//     (`y = 6.45..9.55 m`) framed by 8 bronze-trimmed meridian ribs and an equatorial sensor torus
//   - Towering bronze anemometer & wave-radar mast rising from the dome zenith with twin
//     cross-arms, sensor cups, and tide-telemetry beacon finial reaching exact `y = 12.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   tidal quay landing jetty & observatory entry facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CORAL_TIDE_OBSERVATORY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CORAL_TIDE_OBSERVATORY_MATERIALS`. */
export const CORAL_TIDE_OBSERVATORY_MATERIAL = {
  /** Cantilevered circular promenade deck, octagonal rotunda walls, and `+z` entry porch. */
  primary: 0,
  /** Recessed central tide-gauge well drum, underside deck soffit, and acoustic dome collar. */
  secondary: 1,
  /** Suspended hydrophone core, `+z` harbor entry beacons, anemometer cups, and zenith finial. */
  accent: 2,
  /** Bronze handrail & sensor ring tori, hydrophone winch davits, and anemometer mast. */
  metal: 3,
  /** Promenade balustrade stanchions, arch keystones, rotunda cornices, and dome ribs. */
  trim: 4,
  /** Grounded flared coral-limestone seawall piers, surge arches, and `+z` tidal quay (`y = 0`). */
  stone: 5,
  /** Translucent hemispherical domed hydrophone chamber and panoramic rotunda glazing band. */
  glass: 6,
} as const;

export type CoralTideObservatoryMaterialId =
  (typeof CORAL_TIDE_OBSERVATORY_MATERIAL)[keyof typeof CORAL_TIDE_OBSERVATORY_MATERIAL];

/** Nominal bounding dimensions of the Coral Tide Observatory (metres). */
export const CORAL_TIDE_OBSERVATORY_SIZE = {
  widthM: 11.6,
  heightM: 12.8,
  depthM: 12.6,
} as const;

export interface CoralTideObservatoryModel {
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
  readonly mat: CoralTideObservatoryMaterialId;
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
  mat: CoralTideObservatoryMaterialId,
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
  mat: CoralTideObservatoryMaterialId,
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
  mat: CoralTideObservatoryMaterialId,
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
  mat: CoralTideObservatoryMaterialId,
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

/** Closed hemispherical dome cap grounded at `y0` rising to `y0 + height` with smooth normals. */
function addDome(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  radius: number,
  height: number,
  sides: number,
  rings: number,
  mat: CoralTideObservatoryMaterialId,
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
  // Bottom disk (outward -y: 0 -> b0 -> b1)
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
  // Latitude bands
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
  // Top apex fan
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
  mat: CoralTideObservatoryMaterialId,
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

/** Closed horizontal torus centred at `(cx, cy, cz)` in the XZ plane. */
function addHorizontalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: CoralTideObservatoryMaterialId,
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
 * Build the procedural M3 Coral Tide Observatory (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildCoralTideObservatoryModel(): CoralTideObservatoryModel {
  const M = CORAL_TIDE_OBSERVATORY_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. 8 Grounded coral-limestone seawall piers, masonry surge arches & tide-gauge well ---
  const pierCount = 8;
  const pierR = 4.45;
  const pierPhase = Math.PI / 8;

  // Central dark recessed tide-gauge well drum descending beneath the observatory
  addFrustum(acc, 0, 0.0, 0, 1.55, 1.38, 0.65, 12, M.stone, 0, false);
  addFrustum(acc, 0, 0.6, 0, 1.24, 1.18, 3.1, 12, M.secondary, 0, true);
  addFrustum(acc, 0, 2.25, 0, 1.34, 1.34, 0.18, 12, M.metal, 0, false);

  for (let i = 0; i < pierCount; i++) {
    const a0 = pierPhase + (i / pierCount) * TAU;
    const a1 = pierPhase + ((i + 1) / pierCount) * TAU;
    const px = Math.cos(a0) * pierR;
    const pz = Math.sin(a0) * pierR;
    const nx = Math.cos(a1) * pierR;
    const nz = Math.sin(a1) * pierR;

    // Grounded flared coral-stone pier base (`y = 0.000..0.95 m`)
    addFrustum(acc, px, 0.0, pz, 0.88, 0.62, 0.95, 8, M.stone, a0, false);
    // Stone pier shaft rising to arch springline (`y = 0.90..3.62 m`)
    addFrustum(acc, px, 0.9, pz, 0.56, 0.5, 2.72, 8, M.stone, a0, false);
    // Carved stone springline collar (`y = 2.25..2.45 m`)
    addFrustum(acc, px, 2.25, pz, 0.62, 0.62, 0.2, 8, M.trim, a0, false);

    // 3-segment masonry surge arch spanning pier `i -> i+1` (`y = 2.38..3.48 m`, staggered joints)
    const mx = (px + nx) * 0.5;
    const mz = (pz + nz) * 0.5;
    const q1x = px * 0.72 + nx * 0.28;
    const q1z = pz * 0.72 + nz * 0.28;
    const q2x = px * 0.28 + nx * 0.72;
    const q2z = pz * 0.28 + nz * 0.72;
    addStrut(acc, [px * 0.99, 2.36, pz * 0.99], [q1x, 3.16, q1z], 0.3, 6, M.stone);
    addStrut(acc, [q1x, 3.2, q1z], [q2x, 3.2, q2z], 0.28, 6, M.stone);
    addStrut(acc, [q2x, 3.16, q2z], [nx * 1.01, 2.4, nz * 1.01], 0.3, 6, M.stone);
    // Carved masonry arch keystone at crown
    addFrustum(acc, mx, 3.04, mz, 0.24, 0.3, 0.52, 6, M.trim, (a0 + a1) * 0.5, false);
  }

  // --- 2. +z Stepped tidal quay landing jetty & twin harbor marker bollards (`maxZ > |minZ|`) ---
  addBox(acc, 0, 0.0, 5.75, 2.15, 0.72, 1.35, M.stone);
  addBox(acc, 0, 0.68, 5.45, 1.85, 0.62, 1.05, M.stone);
  // Sloped/stepped quay stair ascending from landing jetty (`y = 1.28 m`) to promenade (`y = 3.64 m`)
  for (let s = 0; s < 5; s++) {
    const sy = 1.25 + s * 0.48;
    const sz = 5.45 - s * 0.36;
    addBox(acc, 0, sy - 0.16, sz, 1.26, 0.22, 0.3, M.stone);
    addBox(acc, 0, sy + 0.04, sz + 0.02, 1.18, 0.06, 0.24, M.trim);
  }
  // Twin `+z` harbor breakwater bollards with glowing tide-entry marker lanterns (`z = +6.65 m`)
  for (const sign of [-1, 1] as const) {
    const bx = sign * 1.88;
    const bz = 6.65;
    addFrustum(acc, bx, 0.0, bz, 0.52, 0.38, 1.45, 8, M.stone, 0, false);
    addFrustum(acc, bx, 1.42, bz, 0.34, 0.3, 0.92, 8, M.trim, 0, false);
    addFrustum(acc, bx, 2.32, bz, 0.24, 0.24, 0.42, 10, M.glass, 0, true);
    addFrustum(acc, bx, 2.38, bz, 0.13, 0.13, 0.28, 8, M.accent, 0, false);
    addCone(acc, bx, 2.72, bz, 0.28, 0.24, 10, M.metal, 0);
  }

  // --- 3. Cantilevered circular promenade deck, bronze handrails & 4 hydrophone winch davits ---
  // Dark underside vault soffit ring (`y = 3.44..3.64 m`)
  addFrustum(acc, 0, 3.44, 0, 4.78, 5.38, 0.22, 16, M.secondary, 0, false);
  // Main 16-sided cantilevered promenade deck (`y = 3.62..4.04 m`, `diameter = 11.2 m`)
  addFrustum(acc, 0, 3.62, 0, 5.46, 5.56, 0.42, 16, M.primary, 0, false);
  addFrustum(acc, 0, 4.02, 0, 5.44, 5.44, 0.12, 16, M.trim, 0, false);

  // Bronze perimeter gallery handrail tori (`y = 5.08 m` & mid-rail `y = 4.60 m`) + 16 stanchions
  addHorizontalTorus(acc, 0, 5.08, 0, 5.32, 0.068, 28, 8, M.metal);
  addHorizontalTorus(acc, 0, 4.6, 0, 5.32, 0.042, 28, 6, M.metal);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    addFrustum(acc, Math.cos(a) * 5.32, 4.08, Math.sin(a) * 5.32, 0.06, 0.055, 1.02, 6, M.trim, 0);
  }

  // 4 Symmetric bronze hydrophone winch davit arms projecting slightly past deck rim (`width = 11.6 m`)
  const davitAngles = [0, Math.PI, Math.PI * 0.35, Math.PI * 0.65] as const;
  for (const ang of davitAngles) {
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    addFrustum(acc, ca * 4.95, 4.02, sa * 4.95, 0.16, 0.13, 1.48, 8, M.metal, 0, false);
    addStrut(acc, [ca * 4.95, 5.42, sa * 4.95], [ca * 5.76, 5.92, sa * 5.76], 0.085, 8, M.metal);
    addFrustum(acc, ca * 5.72, 5.26, sa * 5.72, 0.14, 0.14, 0.38, 8, M.secondary, 0, false);
  }

  // --- 4. Octagonal observatory rotunda, panoramic glazing & translucent hydrophone dome ---
  // Lower rotunda dado wall (`y = 4.02..4.98 m`)
  addFrustum(acc, 0, 4.02, 0, 3.86, 3.74, 0.96, 8, M.primary, pierPhase, false);
  // Dark interior acoustic core behind panoramic glazing (`y = 4.94..6.04 m`)
  addFrustum(acc, 0, 4.94, 0, 3.36, 3.36, 1.1, 8, M.secondary, pierPhase, false);
  // Panoramic wrap-around observation glazing drum (`y = 4.96..6.00 m`)
  addFrustum(acc, 0, 4.96, 0, 3.62, 3.62, 1.04, 16, M.glass, 0, true);
  // Upper rotunda frieze & carved cornice belt (`y = 5.98..6.56 m`)
  addFrustum(acc, 0, 5.98, 0, 3.74, 3.84, 0.58, 8, M.primary, pierPhase, false);
  addFrustum(acc, 0, 6.46, 0, 3.92, 3.62, 0.18, 16, M.trim, 0, false);

  // 8 Rotunda corner piers framing the glazing band
  for (let i = 0; i < 8; i++) {
    const a = pierPhase + (i / 8) * TAU;
    addFrustum(acc, Math.cos(a) * 3.72, 4.04, Math.sin(a) * 3.72, 0.22, 0.2, 2.48, 8, M.trim, a);
  }

  // Projecting `+z` covered observatory entry porch (`z = +3.65..+4.35 m`)
  addBox(acc, 0, 4.02, 3.88, 1.18, 2.28, 0.54, M.primary);
  addBox(acc, 0, 4.08, 4.38, 0.84, 1.88, 0.1, M.secondary);
  addBox(acc, 0, 6.08, 4.4, 0.98, 0.16, 0.14, M.accent);

  // Equatorial bronze sensor ring torus & acoustic dome base collar (`y = 6.62 m`)
  addHorizontalTorus(acc, 0, 6.62, 0, 3.48, 0.14, 28, 10, M.metal);
  addFrustum(acc, 0, 6.54, 0, 3.34, 3.24, 0.22, 16, M.secondary, 0, false);

  // Multi-tiered translucent hemispherical domed `glass` hydrophone chamber (`y = 6.72..9.62 m`)
  addDome(acc, 0, 6.72, 0, 3.16, 2.9, 20, 5, M.glass);

  // Suspended glowing acoustic hydrophone resonance sphere inside the dome (`y = 7.75 m`)
  addDome(acc, 0, 7.75, 0, 0.62, 0.62, 12, 4, M.accent);
  addFrustum(acc, 0, 6.72, 0, 0.22, 0.14, 1.08, 8, M.metal, 0, true);

  // 8 Curved meridian bronze-trimmed dome arch ribs (`3` staggered chord segments per rib)
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 3.24, 6.76, sa * 3.24], [ca * 2.74, 8.12, sa * 2.74], 0.085, 6, M.trim);
    addStrut(acc, [ca * 2.78, 8.1, sa * 2.78], [ca * 1.56, 9.22, sa * 1.56], 0.085, 6, M.trim);
    addStrut(
      acc,
      [ca * 1.6, 9.2, sa * 1.6],
      [ca * 0.48, 9.62 + (i % 2) * 0.02, sa * 0.48],
      0.085,
      6,
      M.trim,
    );
  }

  // --- 5. Bronze anemometer & wave-radar mast rising to exact `y = 12.80 m` ---
  // Dome crown cupola base collar (`y = 9.48..9.88 m`)
  addFrustum(acc, 0, 9.48, 0, 0.72, 0.44, 0.4, 12, M.metal, 0, false);
  // Central bronze anemometer mast pole (`y = 9.84..12.24 m`)
  addFrustum(acc, 0, 9.84, 0, 0.18, 0.11, 2.4, 10, M.metal, 0, true);
  // Upper wave-radar calibration ring torus (`y = 11.12 m`)
  addHorizontalTorus(acc, 0, 11.12, 0, 0.86, 0.06, 18, 6, M.metal);

  // Twin orthogonal anemometer cross-arms & glowing sensor cups (`y = 10.65 m` & `y = 11.72 m`)
  addBox(acc, 0, 10.62, 0, 1.62, 0.07, 0.07, M.metal);
  addBox(acc, 0, 11.68, 0, 1.12, 0.06, 0.06, M.metal);
  for (const sign of [-1, 1] as const) {
    addFrustum(acc, sign * 1.58, 10.52, 0, 0.12, 0.07, 0.34, 8, M.accent, 0, false);
    addFrustum(acc, sign * 1.08, 11.6, 0, 0.09, 0.06, 0.26, 8, M.accent, 0, false);
  }

  // Zenith tide-telemetry beacon finial reaching exact `y = 12.80 m`
  addFrustum(acc, 0, 12.2, 0, 0.24, 0.14, 0.22, 10, M.metal, 0, false);
  addCone(acc, 0, 12.4, 0, 0.12, 0.4, 10, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: CORAL_TIDE_OBSERVATORY_MATERIALS };
}
