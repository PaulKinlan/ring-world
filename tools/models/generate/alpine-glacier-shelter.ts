// Procedural M5 Alpine Glacier Shelter generator (`ModelKind = 'station'`).
//
// M5 High-Altitude Thermal Bivouac Dome (~10.4 m wide x 10.6 m tall x 11.4 m deep), paired 1:1
// with `glacial-lagoons-v1`:
//   - 2-tier stepped octagonal stone snow-plinth grounded flush on `y = 0.000 m`, anchored by 6
//     glacial ice-anchor buttress piers and a projecting `+z` stepped snow-clearing entry stair
//     (`maxZ > |minZ|`)
//   - Faceted 12-sided alloy geodesic thermal bivouac dome (`y = 1.65..6.35 m`) braced by 12
//     radial arch ribs and 6 guy-wire tension struts, with a panoramic glazed `glass` hearth
//     viewport band, warm glowing inner hearth core, and a projecting `+z` pressurized storm
//     vestibule hood
//   - Perimeter tubular bronze snow-deck safety ring torus, twin rear solar-thermal collector
//     wings, and a roof-mounted vertical-axis wind-turbine mast with dual shroud tori, 3 rotor
//     blades, and zenith rescue strobe finial reaching exact `y = 10.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   pressurized storm vestibule & entry stairs facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ALPINE_GLACIER_SHELTER_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ALPINE_GLACIER_SHELTER_MATERIALS`. */
export const ALPINE_GLACIER_SHELTER_MATERIAL = {
  /** Faceted 12-sided thermal alloy bivouac dome shell and `+z` storm vestibule hood. */
  primary: 0,
  /** Insulated thermal subfloor skirt, vestibule airlock door, and rear heat-exchanger louvers. */
  secondary: 1,
  /** Warm inner hearth core, `+z` blizzard-homing lintel bar, entry beacons, and zenith strobe. */
  accent: 2,
  /** Snow-deck safety ring torus, guy-wire struts, wind-turbine mast, shroud tori, and blades. */
  metal: 3,
  /** 12 Dome structural arch ribs, snow-guard cornice ring, vestibule collar, and handrails. */
  trim: 4,
  /** Grounded 2-tier octagonal stone snow-plinth, 6 ice-anchor piers, and `+z` steps (`y = 0`). */
  stone: 5,
  /** Glazed panoramic hearth viewport bay panels, vestibule transom, and dome zenith oculus. */
  glass: 6,
} as const;

export type AlpineGlacierShelterMaterialId =
  (typeof ALPINE_GLACIER_SHELTER_MATERIAL)[keyof typeof ALPINE_GLACIER_SHELTER_MATERIAL];

/** Nominal bounding dimensions of the Alpine Glacier Shelter (metres). */
export const ALPINE_GLACIER_SHELTER_SIZE = {
  widthM: 10.4,
  heightM: 10.6,
  depthM: 11.4,
} as const;

export interface AlpineGlacierShelterModel {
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
  readonly mat: AlpineGlacierShelterMaterialId;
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
  mat: AlpineGlacierShelterMaterialId,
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
  mat: AlpineGlacierShelterMaterialId,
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
  mat: AlpineGlacierShelterMaterialId,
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
  mat: AlpineGlacierShelterMaterialId,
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

/** Closed faceted geodesic alloy dome grounded at `y0` rising to `y0 + height`. */
function addFacetedDome(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  radius: number,
  height: number,
  sides: number,
  rings: number,
  mat: AlpineGlacierShelterMaterialId,
  smooth = false,
): void {
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y0 + height, cz)];
  const ringStarts: number[] = [];
  for (let k = 0; k < rings; k++) {
    ringStarts.push(verts.length);
    const elev = (k / rings) * (Math.PI * 0.5);
    const rr = Math.cos(elev) * radius;
    const yy = y0 + Math.sin(elev) * height;
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * TAU + Math.PI / sides;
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
  emitClosedSolid(acc, verts, tris, smooth);
}

/** Closed 3D structural strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: AlpineGlacierShelterMaterialId,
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
  mat: AlpineGlacierShelterMaterialId,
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
 * Build the procedural M5 Alpine Glacier Shelter (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildAlpineGlacierShelterModel(): AlpineGlacierShelterModel {
  const M = ALPINE_GLACIER_SHELTER_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 2-tier stone snow-plinth, 6 ice-anchor piers & +z entry steps (`y = 0`) ---
  const dodecPhase = Math.PI / 12;
  addFrustum(acc, 0, 0.0, 0, 5.05, 4.72, 0.72, 12, M.stone, dodecPhase, false);
  addFrustum(acc, 0, 0.68, 0, 4.58, 4.38, 0.68, 12, M.stone, dodecPhase, false);
  addFrustum(acc, 0, 1.32, 0, 4.46, 4.32, 0.16, 12, M.trim, dodecPhase, false);

  // 6 Symmetric glacial ice-anchor buttress piers & tension guy-wire struts (`widthM = 10.4 m`)
  const anchorAngles = [
    0,
    Math.PI,
    Math.PI * 0.28,
    Math.PI * 0.72,
    -Math.PI * 0.28,
    -Math.PI * 0.72,
  ] as const;
  for (const ang of anchorAngles) {
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    addFrustum(acc, ca * 4.88, 0.0, sa * 4.88, 0.42, 0.3, 1.48, 8, M.stone, ang, false);
    addFrustum(acc, ca * 4.88, 1.44, sa * 4.88, 0.32, 0.24, 0.22, 8, M.metal, ang, false);
    addStrut(acc, [ca * 4.85, 1.56, sa * 4.85], [ca * 3.12, 4.42, sa * 3.12], 0.065, 6, M.metal);
  }

  // Perimeter snow-deck tubular safety ring tori (`y = 2.28 m` & mid-rail `y = 1.88 m`) + stanchions
  addHorizontalTorus(acc, 0, 2.28, 0, 4.48, 0.065, 32, 8, M.metal);
  addHorizontalTorus(acc, 0, 1.88, 0, 4.48, 0.045, 32, 8, M.metal);
  for (let i = 0; i < 12; i++) {
    const a = dodecPhase + (i / 12) * TAU;
    // Leave +z vestibule opening clear
    if (Math.sin(a) > 0.85) continue;
    addFrustum(acc, Math.cos(a) * 4.48, 1.44, Math.sin(a) * 4.48, 0.055, 0.05, 0.88, 6, M.trim, 0);
  }

  // --- 2. Faceted 12-sided thermal alloy bivouac dome & glazed hearth viewport band ---
  // Dark insulated thermal subfloor skirt (`y = 1.44..1.88 m`)
  addFrustum(acc, 0, 1.44, 0, 4.18, 4.12, 0.44, 12, M.secondary, dodecPhase, false);
  // Faceted geodesic alloy bivouac dome shell (`y = 1.84..6.34 m`, `r = 4.14 m`) + waist thermal ring
  addFacetedDome(acc, 0, 1.84, 0, 4.14, 4.5, 16, 6, M.primary, false);
  addHorizontalTorus(acc, 0, 4.24, 0, 3.68, 0.08, 28, 8, M.trim);

  // Curved glazed panoramic hearth viewport bays on the +/-x and +z flanks (`y = 2.60..4.05 m`)
  const viewportAngles = [
    Math.PI * 0.14,
    Math.PI * 0.86,
    -Math.PI * 0.14,
    -Math.PI * 0.86,
  ] as const;
  for (const ang of viewportAngles) {
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const vx = ca * 3.68;
    const vz = sa * 3.68;
    addFrustum(acc, vx, 2.58, vz, 0.78, 0.66, 1.42, 8, M.trim, ang, false);
    addFrustum(acc, ca * 3.84, 2.72, sa * 3.84, 0.58, 0.5, 1.14, 8, M.glass, ang, true);
    // Warm glowing interior hearth radiance core behind each glazed viewport
    addFrustum(acc, ca * 3.62, 2.86, sa * 3.62, 0.34, 0.3, 0.82, 8, M.accent, ang, false);
  }

  // 12 Radial alloy structural arch ribs wrapping the faceted dome exterior (staggered chord joints)
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU + dodecPhase;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 4.22, 1.9, sa * 4.22], [ca * 3.55, 3.75, sa * 3.55], 0.085, 6, M.trim);
    addStrut(acc, [ca * 3.6, 3.72, sa * 3.6], [ca * 2.02, 5.65, sa * 2.02], 0.085, 6, M.trim);
    addStrut(
      acc,
      [ca * 2.06, 5.62, sa * 2.06],
      [ca * 0.62, 6.32 + (i % 2) * 0.02, sa * 0.62],
      0.085,
      6,
      M.trim,
    );
  }

  // Zenith skylight oculus glass lens ring around mast base (`y = 6.12..6.52 m`)
  addFrustum(acc, 0, 6.1, 0, 1.18, 0.96, 0.28, 12, M.trim, 0, false);
  addFrustum(acc, 0, 6.32, 0, 0.92, 0.72, 0.22, 12, M.glass, 0, true);

  // --- 3. Projecting +z pressurized storm vestibule hood & snow-clearing entry stairs (`maxZ > |minZ|`) ---
  addBox(acc, 0, 1.44, 4.35, 1.42, 2.52, 1.05, M.primary);
  addBox(acc, 0, 3.92, 4.38, 1.54, 0.26, 1.18, M.trim);
  // Recessed airlock door & transom glazing + blizzard-homing lintel bar
  addBox(acc, 0, 1.52, 5.36, 0.88, 1.88, 0.14, M.secondary);
  addBox(acc, 0, 3.46, 5.38, 0.96, 0.3, 0.12, M.glass);
  addBox(acc, 0, 3.8, 5.44, 1.12, 0.14, 0.12, M.accent);

  // 4 Stepped snow-clearing entry stairs descending to `y = 0.000 m` at `z = +6.35 m`
  for (let s = 0; s < 4; s++) {
    const sh = 0.36 * (4 - s);
    const sz = 5.42 + s * 0.28;
    addBox(acc, 0, 0.0, sz, 1.38 - s * 0.04, sh, 0.22, M.stone);
  }
  // Twin +z entry snow-marker beacons flanking the steps (`z = +6.20 m`)
  for (const sign of [-1, 1] as const) {
    const bx = sign * 1.62;
    const bz = 6.12;
    addFrustum(acc, bx, 0.0, bz, 0.26, 0.2, 1.68, 8, M.stone, 0, false);
    addFrustum(acc, bx, 1.64, bz, 0.16, 0.16, 0.28, 8, M.accent, 0, false);
    addCone(acc, bx, 1.9, bz, 0.2, 0.18, 8, M.metal, 0);
  }

  // Rear (-z) heat-exchanger louvers & twin angled solar-thermal collector wings
  addBox(acc, 0, 1.68, -4.18, 1.25, 1.15, 0.34, M.secondary);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 2.15, 1.72, -4.25, 0.72, 1.28, 0.16, M.metal);
    addBox(acc, sign * 2.15, 1.84, -4.38, 0.58, 1.04, 0.08, M.glass);
  }

  // --- 4. Roof-mounted vertical-axis wind-turbine mast & rescue strobe finial (`y = 10.60 m`) ---
  addFrustum(acc, 0, 6.46, 0, 0.56, 0.34, 0.42, 10, M.metal, 0, false);
  addFrustum(acc, 0, 6.84, 0, 0.18, 0.12, 3.22, 10, M.metal, 0, true);
  // Dual circular turbine shroud tori (`y = 7.45 m` & `y = 9.35 m`)
  addHorizontalTorus(acc, 0, 7.45, 0, 1.08, 0.07, 32, 10, M.metal);
  addHorizontalTorus(acc, 0, 9.35, 0, 1.08, 0.07, 32, 10, M.metal);
  // 3 Vertical Darrieus wind-turbine rotor blades & hub spoke arms (staggered endpoints)
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + Math.PI / 6;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      [ca * 0.14, 7.45 + i * 0.02, sa * 0.14],
      [ca * 1.04, 7.45 + i * 0.02, sa * 1.04],
      0.048,
      6,
      M.metal,
    );
    addStrut(
      acc,
      [ca * 0.14, 9.35 + i * 0.02, sa * 0.14],
      [ca * 1.04, 9.35 + i * 0.02, sa * 1.04],
      0.048,
      6,
      M.metal,
    );
    addFrustum(acc, ca * 1.08, 7.38, sa * 1.08, 0.14, 0.14, 2.04, 6, M.trim, a, false);
  }

  // Zenith rescue strobe beacon reaching exact `y = 10.60 m`
  addFrustum(acc, 0, 10.02, 0, 0.24, 0.14, 0.22, 10, M.metal, 0, false);
  addCone(acc, 0, 10.22, 0, 0.12, 0.38, 10, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ALPINE_GLACIER_SHELTER_MATERIALS };
}
