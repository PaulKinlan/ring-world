// Procedural M3/M5 Sunlit Coral Atoll Tide Pavilion (`ModelKind = 'station'`).
//
// Sunlit Coastal Lagoon Observatory & Causeway Shelter (~14.6 m wide x 10.8 m tall x 15.2 m deep),
// designed for turquoise coral-atoll shallows, coastal reefs, and sunlit lagoon shorelines:
//   - Grounded limestone-and-coral reef footing (`y = 0.000 m`) with 6 radial marine stilt piers,
//     recessed tide-pool undercroft (`secondary`), and a projecting `+z` stepped lagoon causeway &
//     boarding jetty flanked by twin solar channel lanterns (`maxZ > |minZ|`)
//   - Circular elevated boardwalk deck (`y = 2.85 m`) encircled by dual alloy guardrail tori and
//     8 perimeter shade columns supporting a panoramic `glass` lagoon observatory drum
//   - Overhanging vaulted sunlit parasol cupola (`primary` + `trim` brim ring + dual `metal`
//     sea-breeze halo tori) topped by a clerestory lantern and tide-gauge mast reaching `y = 10.80 m`
//   - Twin bilaterally symmetric lagoon outrigger viewing pods (`+/-x`) with grounded coral
//     footings, `glass` tide-pool domes, halo rings, and glowing mooring lanterns
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   lagoon causeway & boarding jetty facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CORAL_ATOLL_TIDE_PAVILION_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CORAL_ATOLL_TIDE_PAVILION_MATERIALS`. */
export const CORAL_ATOLL_TIDE_PAVILION_MATERIAL = {
  /** Sunlit marine-timber boardwalk deck, pavilion columns, parasol canopy, and outrigger piers. */
  primary: 0,
  /** Recessed tide-pool undercroft piers, shaded eave soffits, and breakwater sluice walls. */
  secondary: 1,
  /** Solar channel lanterns, twin outrigger mooring lamps, and tide-gauge beacon apex. */
  accent: 2,
  /** Dual circular boardwalk guardrail tori, sea-breeze halo rings, cross-bracing, and mast. */
  metal: 3,
  /** Sculpted deck fascia, parasol brim moldings, causeway railings, and cornice rings. */
  trim: 4,
  /** Grounded limestone-and-coral reef footings, stilt plinths, and `+z` causeway ramp (`y = 0`). */
  stone: 5,
  /** Panoramic lagoon observatory glazing, clerestory lantern, and outrigger tide-pool domes. */
  glass: 6,
} as const;

export type CoralAtollTidePavilionMaterialId =
  (typeof CORAL_ATOLL_TIDE_PAVILION_MATERIAL)[keyof typeof CORAL_ATOLL_TIDE_PAVILION_MATERIAL];

/** Nominal bounding dimensions of the Coral Atoll Tide Pavilion (metres). */
export const CORAL_ATOLL_TIDE_PAVILION_SIZE = {
  widthM: 14.6,
  heightM: 10.8,
  depthM: 15.2,
} as const;

export interface CoralAtollTidePavilionModel {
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
  readonly mat: CoralAtollTidePavilionMaterialId;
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
  mat: CoralAtollTidePavilionMaterialId,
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
  mat: CoralAtollTidePavilionMaterialId,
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
  mat: CoralAtollTidePavilionMaterialId,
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
  mat: CoralAtollTidePavilionMaterialId,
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
  mat: CoralAtollTidePavilionMaterialId,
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
  mat: CoralAtollTidePavilionMaterialId,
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
  mat: CoralAtollTidePavilionMaterialId,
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

/** Closed 3D structural strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: CoralAtollTidePavilionMaterialId,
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
 * Build the procedural M3/M5 Sunlit Coral Atoll Tide Pavilion (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildCoralAtollTidePavilionModel(): CoralAtollTidePavilionModel {
  const M = CORAL_ATOLL_TIDE_PAVILION_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const cz = -0.8;

  // --- 1. Grounded coral-limestone reef footings & 6 radial marine stilt piers (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, cz, 3.25, 2.85, 1.05, 12, M.stone, 0, false);
  addFrustum(acc, 0, 1.02, cz, 2.45, 2.25, 1.78, 12, M.secondary, 0, true);

  for (let i = 0; i < 6; i++) {
    // Symmetric across x = 0: angles at 30, 90, 150, 210, 270, 330 deg
    const a = Math.PI / 6 + (i / 6) * TAU;
    const px = Math.cos(a) * 4.55;
    const pz = cz + Math.sin(a) * 4.55;
    addFrustum(acc, px, 0.0, pz, 0.68, 0.52, 1.15, 6, M.stone, Math.PI / 6, false);
    addFrustum(acc, px, 1.12, pz, 0.36, 0.32, 1.72, 8, M.primary, 0, true);
    addStrut(
      acc,
      [px, 1.25, pz],
      [Math.cos(a) * 2.35, 2.75, cz + Math.sin(a) * 2.35],
      0.14,
      6,
      M.metal,
    );
  }

  // Projecting `+z` sunlit lagoon causeway, boarding jetty & twin channel lanterns (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 5.15, 1.88, 1.12, 1.35, M.stone);
  addBox(acc, 0, 1.1, 5.15, 1.74, 1.68, 1.24, M.secondary);
  addBox(acc, 0, 2.74, 5.15, 1.92, 0.24, 1.38, M.primary);
  addBox(acc, 0, 2.94, 5.15, 1.98, 0.14, 1.44, M.trim);
  addRampWedge(acc, 0, 1.65, 6.45, 9.15, 2.74, 0.18, M.stone);
  addRampWedge(acc, 0, 1.48, 6.45, 8.95, 2.86, 0.28, M.primary);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.96, 0.0, 8.65, 0.28, 1.05, 0.28, M.stone);
    addBox(acc, sign * 1.96, 1.02, 8.65, 0.18, 0.52, 0.18, M.accent);
    addBox(acc, sign * 1.82, 3.04, 6.25, 0.12, 0.92, 0.12, M.trim);
    addStrut(acc, [sign * 1.82, 3.05, 4.15], [sign * 1.82, 3.85, 6.21], 0.08, 6, M.trim);
    addStrut(acc, [sign * 1.82, 3.85, 6.29], [sign * 1.82, 1.52, 8.55], 0.08, 6, M.trim);
  }

  // --- 2. Circular elevated lagoon boardwalk deck & dual alloy guardrail tori (`y = 2.85 m`) ---
  addFrustum(acc, 0, 2.58, cz, 4.95, 5.18, 0.26, 24, M.secondary, 0, false);
  addFrustum(acc, 0, 2.82, cz, 5.28, 5.28, 0.24, 24, M.primary, 0, true);
  addFrustum(acc, 0, 3.04, cz, 5.36, 5.36, 0.14, 24, M.trim, 0, false);
  addHorizontalTorus(acc, 0, 3.35, cz, 5.22, 0.09, 30, 8, M.metal);
  addHorizontalTorus(acc, 0, 3.96, cz, 5.22, 0.09, 30, 8, M.metal);

  // 8 symmetric perimeter shade columns & tension braces around the boardwalk
  const octPhase = Math.PI / 8;
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const cx = Math.cos(a) * 4.88;
    const pz = cz + Math.sin(a) * 4.88;
    addStrut(
      acc,
      [cx, 3.08, pz],
      [Math.cos(a) * 4.45, 6.18, cz + Math.sin(a) * 4.45],
      0.14,
      8,
      M.primary,
    );
    addStrut(
      acc,
      [cx, 3.96, pz],
      [Math.cos(a) * 3.65, 5.85, cz + Math.sin(a) * 3.65],
      0.08,
      6,
      M.metal,
    );
  }

  // --- 3. Panoramic lagoon glass observatory & overhanging parasol canopy (`y = 10.80 m`) ---
  addFrustum(acc, 0, 3.06, cz, 3.68, 3.62, 0.85, 24, M.primary, 0, true);
  addFrustum(acc, 0, 3.88, cz, 3.78, 3.78, 0.18, 24, M.trim, 0, false);
  addFrustum(acc, 0, 4.04, cz, 3.44, 3.44, 1.98, 24, M.glass, 0, true);
  addFrustum(acc, 0, 5.98, cz, 4.95, 4.65, 0.34, 24, M.trim, 0, false);

  // Vaulted sunlit parasol cupola dome + dual circular sea-breeze halo tori
  addDome(acc, 0, 6.28, cz, 4.55, 2.25, 24, 8, M.primary);
  addHorizontalTorus(acc, 0, 6.42, cz, 4.78, 0.12, 30, 8, M.metal);
  addHorizontalTorus(acc, 0, 7.65, cz, 3.12, 0.1, 26, 8, M.metal);

  // Clerestory glass skylight drum & tide-gauge weather mast reaching exact `y = 10.80 m`
  addFrustum(acc, 0, 8.38, cz, 1.18, 0.96, 0.82, 12, M.glass, 0, true);
  addFrustum(acc, 0, 9.18, cz, 1.05, 0.42, 0.56, 10, M.metal, 0, true);
  addCone(acc, 0, 9.72, cz, 0.22, 1.08, 8, M.accent, 0);

  // --- 4. Twin symmetric lagoon outrigger viewing pods (`+/-x = +/-6.15 m`, `widthM ~ 14.6 m`) ---
  for (const sign of [-1, 1] as const) {
    const ox = sign * 6.15;
    addFrustum(acc, ox, 0.0, cz, 0.95, 0.72, 1.15, 8, M.stone, octPhase, false);
    addFrustum(acc, ox, 1.12, cz, 0.56, 0.48, 1.72, 8, M.primary, octPhase, true);
    addFrustum(acc, ox, 2.82, cz, 1.24, 1.24, 0.22, 12, M.trim, 0, false);
    // Connecting pier walkway from main deck to outrigger pod
    addBox(acc, sign * 5.45, 2.82, cz, 0.65, 0.22, 0.72, M.primary);
    // Miniature glass tide-pool viewing dome + halo ring + glowing mooring lantern
    addDome(acc, ox, 3.02, cz, 0.98, 0.96, 16, 6, M.glass);
    addHorizontalTorus(acc, ox, 3.16, cz, 1.16, 0.08, 24, 8, M.metal);
    addCone(acc, ox, 3.96, cz, 0.18, 0.62, 8, M.accent, 0);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: CORAL_ATOLL_TIDE_PAVILION_MATERIALS };
}
