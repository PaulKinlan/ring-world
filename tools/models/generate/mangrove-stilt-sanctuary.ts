// Procedural M3/M5 Mangrove Stilt Sanctuary generator (`ModelKind = 'station'`).
//
// M3/M5 Elevated Tidal Stilt Sanctuary (~11.8 m wide x 11.4 m tall x 13.6 m deep), paired 1:1
// with `mangrove-deltas-v1`:
//   - 10 weathered octagonal basalt piling piers grounded flush on `y = 0.000 m` supporting
//     braced composite-timber stilts, bolted bronze flood collars, and staggered diagonal root
//     bracing struts
//   - Octagonal elevated sanctuary deck (`y = 4.08..4.42 m`) accessed by a sweeping arched timber
//     `+z` walkway bridge descending to twin grounded stone boat-landing abutments (`maxZ > |minZ|`),
//     plus symmetric `+/-x` cantilevered fishing/lookout balconies
//   - Central octagonal sanctuary pavilion with translucent lattice-glazed observation windows,
//     rear elevated rainwater-catchment cistern tank with twin bronze binding tori, and a sweeping
//     2-tier overhanging woven monsoon canopy roof
//   - Crowning bronze beacon lantern drum, hanging eave ring torus, and zenith sanctuary finial
//     reaching exact `y = 11.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   arched timber walkway bridge & boat landing facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const MANGROVE_STILT_SANCTUARY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `MANGROVE_STILT_SANCTUARY_MATERIALS`. */
export const MANGROVE_STILT_SANCTUARY_MATERIAL = {
  /** Elevated octagonal sanctuary deck, pavilion walls, and 2-tier woven monsoon canopy roof. */
  primary: 0,
  /** Timber stilts, staggered diagonal root braces, under-deck beams, and dark inner core. */
  secondary: 1,
  /** Crowning beacon lantern heart, zenith finial, `+z` bridge entry lanterns, and lintel bar. */
  accent: 2,
  /** Bronze piling flood collars, rear rainwater cistern & binding tori, and lantern frame. */
  metal: 3,
  /** Arched `+z` timber walkway bridge, perimeter balustrades, roof rafters, and balcony curbs. */
  trim: 4,
  /** Grounded weathered basalt piling footings and `+z` boat-landing bridge abutments (`y = 0`). */
  stone: 5,
  /** Panoramic pavilion observation glazing drum and crowning beacon lantern glass cylinder. */
  glass: 6,
} as const;

export type MangroveStiltSanctuaryMaterialId =
  (typeof MANGROVE_STILT_SANCTUARY_MATERIAL)[keyof typeof MANGROVE_STILT_SANCTUARY_MATERIAL];

/** Nominal bounding dimensions of the Mangrove Stilt Sanctuary (metres). */
export const MANGROVE_STILT_SANCTUARY_SIZE = {
  widthM: 11.8,
  heightM: 11.4,
  depthM: 13.6,
} as const;

export interface MangroveStiltSanctuaryModel {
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
  readonly mat: MangroveStiltSanctuaryMaterialId;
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
  mat: MangroveStiltSanctuaryMaterialId,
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
  mat: MangroveStiltSanctuaryMaterialId,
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

/** Closed sloped bridge plank slab spanning `(cx, yA, zA) -> (cx, yB, zB)` with half-width `hx`. */
function addSlopedSlab(
  acc: MeshAcc,
  cx: number,
  yStart: number,
  zStart: number,
  yEnd: number,
  zEnd: number,
  hx: number,
  halfT: number,
  mat: MangroveStiltSanctuaryMaterialId,
): void {
  const zA = Math.min(zStart, zEnd);
  const yA = zStart <= zEnd ? yStart : yEnd;
  const zB = Math.max(zStart, zEnd);
  const yB = zStart <= zEnd ? yEnd : yStart;
  const verts: Vec3[] = [
    pt(cx - hx, yA - halfT, zA),
    pt(cx + hx, yA - halfT, zA),
    pt(cx + hx, yB - halfT, zB),
    pt(cx - hx, yB - halfT, zB),
    pt(cx - hx, yA + halfT, zA),
    pt(cx + hx, yA + halfT, zA),
    pt(cx + hx, yB + halfT, zB),
    pt(cx - hx, yB + halfT, zB),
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
  mat: MangroveStiltSanctuaryMaterialId,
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
  mat: MangroveStiltSanctuaryMaterialId,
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

/** Closed 3D structural strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: MangroveStiltSanctuaryMaterialId,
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
  mat: MangroveStiltSanctuaryMaterialId,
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
 * Build the procedural M3/M5 Mangrove Stilt Sanctuary (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildMangroveStiltSanctuaryModel(): MangroveStiltSanctuaryModel {
  const M = MANGROVE_STILT_SANCTUARY_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded weathered basalt pilings, timber stilts & root bracing (`y = 0`) ---
  const octPhase = Math.PI / 8;
  const ringPierCount = 8;
  const pierR = 4.25;
  for (let i = 0; i < ringPierCount; i++) {
    const a = octPhase + (i / ringPierCount) * TAU;
    const nextA = octPhase + ((i + 1) / ringPierCount) * TAU;
    const px = Math.cos(a) * pierR;
    const pz = Math.sin(a) * pierR;
    const nx = Math.cos(nextA) * pierR;
    const nz = Math.sin(nextA) * pierR;

    // Grounded weathered basalt footing (`y = 0.000..1.25 m`)
    addFrustum(acc, px, 0.0, pz, 0.62, 0.4, 1.25, 8, M.stone, a, false);
    // Composite-timber stilt column rising to sanctuary deck soffit (`y = 1.18..4.12 m`)
    addFrustum(acc, px, 1.18, pz, 0.28, 0.24, 2.94, 8, M.secondary, 0, true);
    // Bolted bronze flood-collar sleeve
    addFrustum(acc, px, 3.42, pz, 0.31, 0.31, 0.32, 8, M.metal, 0, false);

    // Staggered diagonal root-bracing struts around the perimeter ring
    addStrut(acc, [px * 0.99, 1.48, pz * 0.99], [nx * 1.01, 3.58, nz * 1.01], 0.09, 6, M.secondary);
    addStrut(acc, [px * 1.02, 3.48, pz * 1.02], [nx * 0.98, 1.58, nz * 0.98], 0.09, 6, M.secondary);
  }
  // 2 Inner central stabilizer pilings grounded at `y = 0`
  for (const sign of [-1, 1] as const) {
    addFrustum(acc, sign * 1.45, 0.0, 0, 0.54, 0.36, 1.15, 8, M.stone, 0, false);
    addFrustum(acc, sign * 1.45, 1.1, 0, 0.26, 0.24, 3.0, 8, M.secondary, 0, true);
  }

  // --- 2. Elevated octagonal sanctuary deck, +/-x lookout balconies & perimeter balustrades ---
  // Dark under-deck beam soffit collar (`y = 3.82..4.10 m`)
  addFrustum(acc, 0, 3.82, 0, 4.55, 4.92, 0.28, 8, M.secondary, octPhase, false);
  // Main elevated octagonal deck slab (`y = 4.08..4.42 m`, `r = 5.05 m`)
  addFrustum(acc, 0, 4.08, 0, 5.05, 5.12, 0.34, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 4.4, 0, 5.02, 5.02, 0.1, 8, M.trim, octPhase, false);

  // Twin cantilevered `+/-x` tidal lookout balconies (`widthM = 11.8 m`)
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 5.25, 4.08, 0, 0.65, 0.34, 1.55, M.primary);
    addBox(acc, sign * 5.82, 4.42, 0, 0.08, 0.98, 1.52, M.trim);
    addStrut(acc, [sign * 4.25, 2.25, 0.85], [sign * 5.72, 4.08, 0.85], 0.1, 6, M.secondary);
    addStrut(acc, [sign * 4.25, 2.25, -0.85], [sign * 5.72, 4.08, -0.85], 0.1, 6, M.secondary);
  }

  // Perimeter bronze-and-timber balustrade ring torus (`y = 5.42 m`) + stanchions
  addHorizontalTorus(acc, 0, 5.42, 0, 4.86, 0.062, 32, 8, M.trim);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    if (Math.sin(a) > 0.82) continue; // Keep +z arched bridge entry clear
    addFrustum(acc, Math.cos(a) * 4.86, 4.46, Math.sin(a) * 4.86, 0.06, 0.055, 0.98, 6, M.trim, 0);
  }

  // --- 3. Sweeping arched +z timber walkway bridge & grounded stone boat-landing abutments (`maxZ > |minZ|`) ---
  // 3-Segment gracefully humped arched walkway descending from `(y = 4.25, z = 4.35)` to `(y = 0.82, z = 7.45)`
  addSlopedSlab(acc, 0, 4.24, 4.35, 3.65, 5.35, 1.24, 0.13, M.trim);
  addSlopedSlab(acc, 0, 3.62, 5.32, 2.28, 6.42, 1.24, 0.13, M.trim);
  addSlopedSlab(acc, 0, 2.25, 6.38, 0.84, 7.45, 1.24, 0.13, M.trim);
  // Arched bridge side handrails & grounded stone boat-landing abutments (`z = +7.45 m`)
  for (const sign of [-1, 1] as const) {
    addSlopedSlab(acc, sign * 1.18, 5.22, 4.38, 4.62, 5.34, 0.055, 0.045, M.trim);
    addSlopedSlab(acc, sign * 1.18, 4.58, 5.34, 3.24, 6.4, 0.055, 0.045, M.trim);
    addSlopedSlab(acc, sign * 1.18, 3.2, 6.4, 1.82, 7.4, 0.055, 0.045, M.trim);
    // Grounded stone boat-landing pier & glowing welcome lantern (`y = 0.000 m`)
    const lx = sign * 1.56;
    const lz = 7.42;
    addFrustum(acc, lx, 0.0, lz, 0.56, 0.38, 1.48, 8, M.stone, 0, false);
    addFrustum(acc, lx, 1.44, lz, 0.24, 0.2, 0.92, 8, M.trim, 0, false);
    addFrustum(acc, lx, 2.34, lz, 0.2, 0.2, 0.34, 8, M.glass, 0, true);
    addFrustum(acc, lx, 2.4, lz, 0.11, 0.11, 0.22, 6, M.accent, 0, false);
    addCone(acc, lx, 2.66, lz, 0.24, 0.22, 8, M.metal, 0);
  }
  // Boat-landing float deck grounded on stone sub-piers (`y = 0.000..0.82 m`)
  addBox(acc, 0, 0.54, 7.75, 1.95, 0.28, 0.62, M.primary);
  for (const sign of [-1, 1] as const) {
    addFrustum(acc, sign * 1.25, 0.0, 7.82, 0.38, 0.26, 0.58, 8, M.stone, 0, false);
  }

  // --- 4. Octagonal sanctuary pavilion, translucent glazing & rear rainwater cistern ---
  addFrustum(acc, 0, 4.4, 0, 3.55, 3.45, 0.86, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 5.22, 0, 3.12, 3.12, 1.18, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 5.24, 0, 3.36, 3.36, 1.14, 16, M.glass, 0, true);
  addFrustum(acc, 0, 6.36, 0, 3.45, 3.56, 0.72, 8, M.primary, octPhase, false);
  // 8 Pavilion timber corner posts & `+z` doorway surround with warm threshold bar
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    addFrustum(acc, Math.cos(a) * 3.46, 4.42, Math.sin(a) * 3.46, 0.18, 0.17, 2.66, 6, M.trim, a);
  }
  addBox(acc, 0, 4.42, 3.48, 0.96, 2.15, 0.22, M.trim);
  addBox(acc, 0, 4.46, 3.58, 0.72, 1.88, 0.1, M.secondary);
  addBox(acc, 0, 6.44, 3.6, 0.94, 0.16, 0.12, M.accent);

  // Rear (-z) elevated rainwater-catchment cistern tank with twin bronze binding tori
  const cisternZ = -4.22;
  addFrustum(acc, 0, 4.42, cisternZ, 0.88, 0.88, 2.38, 14, M.metal, 0, true);
  addFrustum(acc, 0, 6.76, cisternZ, 0.86, 0.34, 0.38, 14, M.metal, 0, false);
  addHorizontalTorus(acc, 0, 5.15, cisternZ, 0.91, 0.055, 22, 8, M.trim);
  addHorizontalTorus(acc, 0, 6.08, cisternZ, 0.91, 0.055, 22, 8, M.trim);

  // --- 5. Sweeping 2-tier overhanging woven monsoon canopy roof & crowning beacon lantern (`11.40 m`) ---
  // Lower overhanging woven canopy skirt (`y = 6.96..8.46 m`, eaves out to `r = 5.45 m`)
  addFrustum(acc, 0, 6.96, 0, 5.45, 2.85, 1.52, 8, M.primary, octPhase, false);
  // Eave hanging bronze lantern ring torus (`y = 6.92 m`)
  addHorizontalTorus(acc, 0, 6.92, 0, 4.95, 0.07, 32, 8, M.metal);
  // Clerestory monsoon vent drum (`y = 8.42..8.96 m`)
  addFrustum(acc, 0, 8.42, 0, 2.52, 2.42, 0.56, 8, M.secondary, octPhase, false);
  // Upper woven pagoda canopy cap (`y = 8.90..9.88 m`)
  addFrustum(acc, 0, 8.9, 0, 3.35, 1.05, 0.98, 8, M.primary, octPhase, false);
  // 8 Sloped timber canopy hip rafters along the lower roof corners
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 5.52, 6.96, sa * 5.52], [ca * 2.88, 8.5, sa * 2.88], 0.1, 6, M.trim);
  }

  // Crowning bronze beacon lantern drum & zenith sanctuary finial reaching exact `y = 11.40 m`
  addFrustum(acc, 0, 9.84, 0, 0.88, 0.68, 0.28, 12, M.metal, 0, false);
  addHorizontalTorus(acc, 0, 10.12, 0, 0.82, 0.06, 22, 8, M.metal);
  addFrustum(acc, 0, 10.1, 0, 0.54, 0.54, 0.72, 14, M.glass, 0, true);
  addFrustum(acc, 0, 10.18, 0, 0.28, 0.28, 0.54, 10, M.accent, 0, true);
  addFrustum(acc, 0, 10.8, 0, 0.68, 0.18, 0.26, 12, M.metal, 0, false);
  addCone(acc, 0, 11.04, 0, 0.13, 0.36, 10, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: MANGROVE_STILT_SANCTUARY_MATERIALS };
}
