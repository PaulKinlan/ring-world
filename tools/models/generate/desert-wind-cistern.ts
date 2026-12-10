// Procedural M3/M5 Desert Wind-Catcher & Dew-Condenser Cistern Pavilion (`ModelKind = 'station'`).
//
// M3/M5 Arid Wind-Catcher & Dew-Condenser Cistern Pavilion (~11.6 m wide x 12.2 m tall x 12.4 m deep),
// designed for `desert-dunes-v1` and `salt-flats-v1` oasis waystations:
//   - 3-tier octagonal stepped sandstone foundation grounded flush on `y = 0.000 m`, with a
//     projecting `+z` shaded water-dispensing portico, approach stairs, and twin level-gauge
//     bollards (`maxZ > |minZ|`)
//   - Central circular pressurized dew-cistern drum ringed by 8 radial sandstone arch buttresses,
//     a translucent `glass` condenser clerestory gallery, and carved cornice trim rings
//   - Vaulted alloy dew-collector dome crowned by an upper condensation halo torus, equatorial
//     heat-radiator cooling ring, lower gutter catch-ring, and glowing oculus lantern
//   - Twin bilaterally symmetric slatted wind-catcher towers (`badgir`, `+/-x`) with stacked
//     airflow louvers, glazed wind-vane lanterns, circular intake cowls, and beacon spires
//     reaching exact `y = 12.20 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   shaded portico & approach stair facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const DESERT_WIND_CISTERN_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `DESERT_WIND_CISTERN_MATERIALS`. */
export const DESERT_WIND_CISTERN_MATERIAL = {
  /** Sun-baked cistern drum walls, wind-catcher tower shafts, and portico canopy masonry. */
  primary: 0,
  /** Shaded recessed cistern sump collar, intake baffles, and dark portico soffits. */
  secondary: 1,
  /** Water-level gauge bollards, portico lantern, dome oculus beacon, and tower strobe finials. */
  accent: 2,
  /** Vaulted alloy dew-collector dome, cooling radiator tori, intake cowls, and tension struts. */
  metal: 3,
  /** Carved sandstone cornices, wind-catcher airflow louvers, portico fascia, and stair curbs. */
  trim: 4,
  /** Grounded 3-tier octagonal stepped sandstone plinth, buttress bases, and `+z` steps (`y = 0`). */
  stone: 5,
  /** Cistern condenser clerestory glazing, portico skylight, dome oculus, and tower lanterns. */
  glass: 6,
} as const;

export type DesertWindCisternMaterialId =
  (typeof DESERT_WIND_CISTERN_MATERIAL)[keyof typeof DESERT_WIND_CISTERN_MATERIAL];

/** Nominal bounding dimensions of the Desert Wind Cistern Pavilion (metres). */
export const DESERT_WIND_CISTERN_SIZE = {
  widthM: 11.6,
  heightM: 12.2,
  depthM: 12.4,
} as const;

export interface DesertWindCisternModel {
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
  readonly mat: DesertWindCisternMaterialId;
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
  mat: DesertWindCisternMaterialId,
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
  mat: DesertWindCisternMaterialId,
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
  mat: DesertWindCisternMaterialId,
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
  mat: DesertWindCisternMaterialId,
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

/** Closed vaulted hemispherical dome resting on flat base cap at `y0` with height `height`. */
function addDome(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  radius: number,
  height: number,
  lonSegs: number,
  latSegs: number,
  mat: DesertWindCisternMaterialId,
): void {
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y0 + height, cz)];
  // Rings r = 0..latSegs-1 from equator (`y0`) up to last ring below apex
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
  // Bottom cap on ring 0
  for (let i = 0; i < lonSegs; i++) {
    const ni = (i + 1) % lonSegs;
    const b0 = 2 + i;
    const b1 = 2 + ni;
    tris.push({
      a: 0,
      b: b0,
      c: b1,
      uvA: [0.5, 0.5],
      uvB: [i / lonSegs, 0],
      uvC: [(i + 1) / lonSegs, 0],
      mat,
    });
  }
  // Lateral bands between consecutive rings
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
  // Apex cap from top ring to vertex 1
  const topBase = 2 + (latSegs - 1) * lonSegs;
  for (let i = 0; i < lonSegs; i++) {
    const ni = (i + 1) % lonSegs;
    const u0 = i / lonSegs;
    const u1 = (i + 1) / lonSegs;
    tris.push({
      a: topBase + i,
      b: 1,
      c: topBase + ni,
      uvA: [u0, 0.9],
      uvB: [0.5, 1],
      uvC: [u1, 0.9],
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
  mat: DesertWindCisternMaterialId,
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
      // Outward CCW winding for horizontal XZ torus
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
  mat: DesertWindCisternMaterialId,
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
 * Build the procedural M3/M5 Desert Wind-Catcher & Dew-Condenser Cistern Pavilion
 * (`ModelKind = 'station'`). Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildDesertWindCisternModel(): DesertWindCisternModel {
  const M = DESERT_WIND_CISTERN_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier octagonal stepped sandstone plinth (`y = 0.000 m`) ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 0.0, 0.0, 5.75, 5.55, 0.48, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.46, 0.0, 5.15, 4.95, 0.44, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.88, 0.0, 4.55, 4.42, 0.4, 8, M.primary, octPhase, false);
  // Subtle recessed dark water-drainage trough ring around the upper plinth rim
  addFrustum(acc, 0, 1.24, 0.0, 3.85, 3.85, 0.12, 16, M.secondary, 0, false);

  // Projecting `+z` shaded water-dispensing portico & sandstone approach stair (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.85, 2.05, 1.26, 1.15, M.stone);
  for (let s = 0; s < 4; s++) {
    const sh = 0.3 * (4 - s);
    const sz = 5.95 + s * 0.34;
    addBox(acc, 0, 0.0, sz, 1.55, sh, 0.22, M.stone);
  }
  // Portico columns, shaded roof canopy, skylight, and glowing water-gauge bollards
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.72, 0.0, 6.45, 0.24, 0.92, 0.24, M.trim);
    addBox(acc, sign * 1.72, 0.9, 6.45, 0.16, 0.42, 0.16, M.accent);
    addFrustum(acc, sign * 1.55, 1.24, 5.45, 0.22, 0.18, 2.95, 8, M.primary, 0, true);
    addBox(acc, sign * 1.55, 1.24, 5.45, 0.32, 0.22, 0.32, M.trim);
  }
  addBox(acc, 0, 4.14, 4.85, 2.12, 0.24, 1.25, M.primary);
  addBox(acc, 0, 4.02, 4.85, 1.88, 0.14, 1.04, M.secondary);
  addBox(acc, 0, 4.36, 4.85, 1.48, 0.14, 0.78, M.glass);
  addBox(acc, 0, 4.22, 5.98, 1.98, 0.22, 0.14, M.trim);
  addBox(acc, 0, 3.88, 5.88, 0.56, 0.22, 0.14, M.accent);

  // --- 2. Central pressurized dew-cistern drum, glazed clerestory & 8 radial buttresses ---
  addFrustum(acc, 0, 1.28, 0.0, 3.35, 3.25, 2.25, 24, M.primary, 0, true);
  addFrustum(acc, 0, 3.5, 0.0, 3.45, 3.45, 0.22, 24, M.trim, 0, false);
  // Translucent `glass` condenser clerestory gallery ring
  addFrustum(acc, 0, 3.7, 0.0, 3.12, 3.12, 0.72, 24, M.glass, 0, true);
  addFrustum(acc, 0, 4.4, 0.0, 3.42, 3.36, 0.22, 24, M.trim, 0, false);

  // 8 symmetric radial sandstone arch buttresses anchoring the cistern ring
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const bx = Math.cos(a) * 3.72;
    const bz = Math.sin(a) * 3.72;
    addFrustum(acc, bx, 1.26, bz, 0.36, 0.26, 2.55, 6, M.stone, octPhase, false);
    addStrut(
      acc,
      [Math.cos(a) * 3.68, 3.55, Math.sin(a) * 3.68],
      [Math.cos(a) * 3.16, 4.46, Math.sin(a) * 3.16],
      0.13,
      6,
      M.metal,
    );
  }

  // --- 3. Vaulted alloy dew-collector dome & triple condenser cooling tori ---
  addDome(acc, 0, 4.58, 0.0, 3.08, 3.02, 24, 8, M.metal);
  // Lower dew-gutter catch-ring, mid-dome radiator halo, and upper condensation collector ring
  addHorizontalTorus(acc, 0, 4.66, 0.0, 3.28, 0.14, 36, 10, M.metal);
  addHorizontalTorus(acc, 0, 6.18, 0.0, 2.66, 0.12, 36, 10, M.metal);
  addHorizontalTorus(acc, 0, 7.45, 0.0, 1.48, 0.13, 36, 12, M.metal);
  // Glazed dome oculus lantern & glowing dew-yield telemetry crown
  addFrustum(acc, 0, 7.46, 0.0, 0.88, 0.72, 0.62, 12, M.glass, 0, true);
  addFrustum(acc, 0, 8.06, 0.0, 0.82, 0.56, 0.2, 12, M.trim, 0, false);
  addCone(acc, 0, 8.24, 0.0, 0.28, 0.86, 8, M.accent, 0);

  // --- 4. Twin bilaterally symmetric slatted wind-catcher towers (`badgir`, `y = 12.20 m`) ---
  for (const sign of [-1, 1] as const) {
    const tx = sign * 3.92;
    const tz = -1.55;
    // Heavy grounded sandstone tower plinth & tapered shaft (`y = 0.000..9.35 m`)
    addBox(acc, tx, 0.0, tz, 1.18, 1.38, 1.18, M.stone);
    addBox(acc, tx, 1.36, tz, 0.96, 5.25, 0.96, M.primary);
    addBox(acc, tx, 6.58, tz, 1.06, 0.22, 1.06, M.trim);
    // Dark recessed airflow intake core surrounded by 6 stacked horizontal airflow louvers
    addBox(acc, tx, 6.78, tz, 0.68, 2.45, 0.68, M.secondary);
    for (let l = 0; l < 6; l++) {
      const ly = 6.95 + l * 0.36;
      addBox(acc, tx, ly, tz, 0.98, 0.1, 0.98, M.trim);
    }
    // Glazed upper wind-vane lantern & alloy cowl cap
    addBox(acc, tx, 9.2, tz, 0.88, 0.76, 0.88, M.glass);
    addBox(acc, tx, 9.94, tz, 1.02, 0.24, 1.02, M.metal);
    // Circular alloy wind-capture halo torus + lower intake collar torus
    addHorizontalTorus(acc, tx, 9.56, tz, 1.18, 0.11, 24, 8, M.metal);
    addHorizontalTorus(acc, tx, 6.74, tz, 1.24, 0.1, 20, 8, M.trim);
    // Diagonal alloy cross-bridge brace tying each wind-catcher tower back into the cistern ring
    addStrut(acc, [sign * 3.22, 5.45, -1.22], [sign * 2.45, 4.65, -0.78], 0.14, 6, M.metal);
    addStrut(acc, [sign * 3.22, 7.65, -1.22], [sign * 2.15, 6.32, -0.72], 0.11, 6, M.metal);
    // Upper tower mast & glowing desert beacon spire reaching exact `y = 12.20 m`
    addFrustum(acc, tx, 10.16, tz, 0.36, 0.14, 1.18, 8, M.metal, 0, true);
    addCone(acc, tx, 11.32, tz, 0.15, 0.88, 8, M.accent, 0);
  }

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: DESERT_WIND_CISTERN_MATERIALS };
}
