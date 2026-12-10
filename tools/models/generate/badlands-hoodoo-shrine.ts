// Procedural Badlands Hoodoo Shrine generator (`ModelKind = 'ruin'`).
//
// Stratified sandstone canyon sanctuary pairing with `badlands-hoodoos-v1` ("Painted Badlands &
// Hoodoos"): a ~9.6 m wide x 11.4 m tall x 10.2 m deep desert ruin landmark:
//   - 3-tier stratified canyon sandstone plinth grounded flush on `y = 0.000 m`, framing a
//     recessed octagonal stone ceremonial plaza with translucent `glass` desert-quartz meridian
//     inlay and central sundial altar
//   - Projecting `+z` processional stair causeway (`z = +3.10 -> +5.10 m`, `maxZ > |minZ|`)
//     flanked symmetrically by twin grounded bronze-capped offering braziers
//   - Four eroded badlands hoodoo obelisk pillars (symmetric pairs at rear `y = 9.40 m` & front
//     `y = 7.60 m`) with narrow wind-carved necks, overhanging capstone rims & bronze inlays
//   - Soaring segmented sandstone-and-bronze solar alignment arch (`y = 2.00 -> 11.40 m`) with
//     13 tapered voussoir blocks, suspended inner alignment sighting ring & crowning zenith prism
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   processional stairs & solar alignment axis facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const BADLANDS_HOODOO_SHRINE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `BADLANDS_HOODOO_SHRINE_MATERIALS`. */
export const BADLANDS_HOODOO_SHRINE_MATERIAL = {
  /** Warm terracotta sandstone terrace slabs, arch voussoirs, and upper hoodoo capstones. */
  primary: 0,
  /** Darker sienna sediment strata bands, recessed plaza walls, and brazier bowls. */
  secondary: 1,
  /** Solar alignment keystone emblem, obelisk collar rings, and zenith disc inlay. */
  accent: 2,
  /** Suspended solar sighting torus ring, arch tie-pins, and obelisk finials. */
  metal: 3,
  /** Carved cornice ledges, arch jamb capitals, and plaza bezel curb blocks. */
  trim: 4,
  /** Broad canyon foundation plinth, hoodoo base shafts, and processional stairs. */
  stone: 5,
  /** Recessed desert-quartz meridian pool inlay and crowning translucent solar zenith prism. */
  glass: 6,
} as const;

export type BadlandsHoodooShrineMaterialId =
  (typeof BADLANDS_HOODOO_SHRINE_MATERIAL)[keyof typeof BADLANDS_HOODOO_SHRINE_MATERIAL];

/** Nominal bounding dimensions of the Badlands Hoodoo Shrine (metres). */
export const BADLANDS_HOODOO_SHRINE_SIZE = {
  widthM: 9.6,
  heightM: 11.4,
  depthM: 10.2,
} as const;

export interface BadlandsHoodooShrineModel {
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
  readonly mat: BadlandsHoodooShrineMaterialId;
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

function addOrientedBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: BadlandsHoodooShrineMaterialId,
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

interface LatheRing {
  readonly y: number;
  readonly r: number;
  readonly mat?: BadlandsHoodooShrineMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: BadlandsHoodooShrineMaterialId,
  angleOffset = 0,
  capBottomMat?: BadlandsHoodooShrineMaterialId,
  capTopMat?: BadlandsHoodooShrineMaterialId,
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
  const bMat = capBottomMat ?? first.mat ?? defaultMat;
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
  const tMat = capTopMat ?? last.mat ?? defaultMat;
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

function addHollowPolygonRing(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  innerR: number,
  outerR: number,
  yBot: number,
  yTop: number,
  mat: BadlandsHoodooShrineMaterialId,
  angleOffset = 0,
): void {
  const verts: Vec3[] = [];
  for (let s = 0; s < sides; s++) {
    const ang = angleOffset + (s / sides) * TAU;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    verts.push(
      pt(cx + ca * outerR, yBot, cz + sa * outerR),
      pt(cx + ca * outerR, yTop, cz + sa * outerR),
      pt(cx + ca * innerR, yTop, cz + sa * innerR),
      pt(cx + ca * innerR, yBot, cz + sa * innerR),
    );
  }
  const tris: TriSpec[] = [];
  for (let s = 0; s < sides; s++) {
    const sn = (s + 1) % sides;
    const u0 = s / sides;
    const u1 = (s + 1) / sides;
    const b0 = s * 4;
    const b1 = sn * 4;
    for (let k = 0; k < 4; k++) {
      const kn = (k + 1) % 4;
      const v0 = k / 4;
      const v1 = (k + 1) / 4;
      tris.push(
        { a: b0 + k, b: b1 + k, c: b1 + kn, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat },
        { a: b0 + k, b: b1 + kn, c: b0 + kn, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat },
      );
    }
  }
  emitSolid(acc, verts, tris);
}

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
  mat: BadlandsHoodooShrineMaterialId,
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

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: BadlandsHoodooShrineMaterialId,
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

/**
 * Build the procedural Badlands Hoodoo Shrine (`ruin`) mesh and material table.
 * Grounded on `y = 0`, symmetric across `x = 0`, processional stairs facing `+z`.
 */
export function buildBadlandsHoodooShrineModel(): BadlandsHoodooShrineModel {
  const M = BADLANDS_HOODOO_SHRINE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const OCT_OFF = Math.PI / 8;

  // 1. Stratified 3-tier canyon sandstone octagonal plinth grounded flush at `y = 0.000 m`.
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 0.0, r: 4.82, mat: M.stone },
      { y: 0.64, r: 4.68, mat: M.stone },
      { y: 0.74, r: 4.54, mat: M.secondary },
    ],
    M.stone,
    OCT_OFF,
  );
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 0.7, r: 4.22, mat: M.secondary },
      { y: 1.32, r: 4.08, mat: M.primary },
      { y: 1.42, r: 3.96, mat: M.trim },
    ],
    M.primary,
    OCT_OFF,
  );
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 1.38, r: 3.64, mat: M.primary },
      { y: 1.88, r: 3.54, mat: M.primary },
      { y: 2.0, r: 3.44, mat: M.trim },
    ],
    M.primary,
    OCT_OFF,
    M.stone,
    M.secondary,
  );

  // 2. Recessed octagonal stone ceremonial plaza rim (`y = 1.96..2.32 m`) + quartz meridian inlay + altar.
  addHollowPolygonRing(acc, 0, 0.25, 16, 1.88, 2.34, 1.96, 2.34, M.trim, OCT_OFF);
  addLathe(
    acc,
    0,
    0.25,
    16,
    [
      { y: 1.96, r: 1.84, mat: M.glass },
      { y: 2.08, r: 1.84, mat: M.glass },
    ],
    M.glass,
  );
  // Central stepped canyon sundial altar pedestal inside the recessed plaza.
  addLathe(
    acc,
    0,
    0.25,
    16,
    [
      { y: 2.02, r: 0.92, mat: M.stone },
      { y: 2.42, r: 0.78, mat: M.secondary },
      { y: 2.84, r: 0.68, mat: M.primary },
      { y: 3.02, r: 0.76, mat: M.trim },
      { y: 3.16, r: 0.56, mat: M.accent },
    ],
    M.primary,
    OCT_OFF,
  );

  // 3. Projecting `+z` processional stair causeway (`z = +3.10 -> +5.15 m`, `maxZ > |minZ|`).
  for (let step = 0; step < 6; step++) {
    const yBot = step === 0 ? 0.0 : step * 0.34 - 0.02;
    const yTop = (step + 1) * 0.34 + 0.01;
    const zCenter = 4.94 - step * 0.3;
    const hx = 1.38 - step * 0.032;
    addOrientedBox(acc, 0, (yBot + yTop) * 0.5, zCenter, hx, (yTop - yBot) * 0.5, 0.2, M.stone);
  }
  // Projecting `+z` sandstone meridian marker threshold slab (`z = +5.05..+5.32 m`).
  addOrientedBox(acc, 0, 0.14, 5.18, 0.72, 0.14, 0.16, M.primary);
  addOrientedBox(acc, 0, 0.31, 5.2, 0.44, 0.05, 0.11, M.accent);

  // Twin ceremonial bronze-capped offering braziers flanking the `+z` stairs (`x = ±1.82 m, z = +4.42 m`).
  for (const side of [-1, 1] as const) {
    addLathe(
      acc,
      side * 1.82,
      4.42,
      16,
      [
        { y: 0.0, r: 0.46, mat: M.stone },
        { y: 0.72, r: 0.36, mat: M.secondary },
        { y: 1.82, r: 0.28, mat: M.primary },
        { y: 2.02, r: 0.42, mat: M.trim },
        { y: 2.34, r: 0.48, mat: M.metal },
        { y: 2.48, r: 0.24, mat: M.accent },
      ],
      M.stone,
    );
  }

  // 4. Four carved eroded badlands hoodoo obelisk pillars (symmetric across `x = 0`):
  //    - Tall rear pair (`x = ±3.18 m, z = -1.78 m`, grounded on `y = 0` -> `y = 9.40 m`)
  for (const side of [-1, 1] as const) {
    addLathe(
      acc,
      side * 3.18,
      -1.78,
      18,
      [
        { y: 0.0, r: 0.92, mat: M.stone },
        { y: 1.55, r: 0.76, mat: M.stone },
        { y: 2.65, r: 0.84, mat: M.secondary },
        { y: 3.95, r: 0.54, mat: M.primary }, // wind-carved eroded neck
        { y: 5.15, r: 0.46, mat: M.stone },
        { y: 5.75, r: 0.72, mat: M.secondary },
        { y: 6.35, r: 1.06, mat: M.primary }, // flared hoodoo mushroom capstone
        { y: 6.85, r: 0.98, mat: M.trim },
        { y: 7.25, r: 0.62, mat: M.metal },
        { y: 8.65, r: 0.34, mat: M.primary }, // carved crowning obelisk spire
        { y: 8.92, r: 0.4, mat: M.accent },
        { y: 9.4, r: 0.06, mat: M.metal },
      ],
      M.primary,
    );
    // Flanking front pair (`x = ±2.92 m, z = +2.12 m`, grounded on `y = 0` -> `y = 7.60 m`)
    addLathe(
      acc,
      side * 2.92,
      2.12,
      18,
      [
        { y: 0.0, r: 0.8, mat: M.stone },
        { y: 1.4, r: 0.66, mat: M.stone },
        { y: 2.4, r: 0.72, mat: M.secondary },
        { y: 3.6, r: 0.42, mat: M.primary },
        { y: 4.65, r: 0.38, mat: M.stone },
        { y: 5.2, r: 0.88, mat: M.primary },
        { y: 5.65, r: 0.82, mat: M.trim },
        { y: 6.0, r: 0.48, mat: M.metal },
        { y: 7.1, r: 0.26, mat: M.primary },
        { y: 7.3, r: 0.32, mat: M.accent },
        { y: 7.6, r: 0.05, mat: M.metal },
      ],
      M.primary,
    );
  }

  // 5. Soaring Solar Alignment Arch (`z = -0.82 m`, `y = 1.94 -> 11.40 m`):
  const archZ = -0.82;
  // Twin stepped sandstone arch pylon jambs (`x = ±2.32 m`, `y = 1.94 -> 7.45 m`).
  for (const side of [-1, 1] as const) {
    const jx = side * 2.32;
    addOrientedBox(acc, jx, 3.25, archZ, 0.64, 1.32, 0.72, M.stone);
    addOrientedBox(acc, jx, 5.25, archZ, 0.56, 0.84, 0.64, M.secondary);
    addOrientedBox(acc, jx, 6.6, archZ, 0.52, 0.62, 0.6, M.primary);
    addOrientedBox(acc, jx, 7.34, archZ, 0.64, 0.16, 0.72, M.trim);
    addOrientedBox(acc, jx, 7.52, archZ, 0.54, 0.06, 0.62, M.accent);
  }

  // 13 segmented sandstone & bronze arch voussoir blocks arching from `0` to `PI` around `(0, 7.55, archZ)`.
  const archCenterY = 7.55;
  const archR = 2.32;
  const numVoussoirs = 13;
  for (let i = 0; i < numVoussoirs; i++) {
    const frac = (i + 0.5) / numVoussoirs;
    const ang = frac * Math.PI;
    const isKeystone = i === 6;
    const rOff = isKeystone ? 0.1 : i % 2 === 0 ? 0.02 : -0.02;
    const vx = Math.cos(ang) * (archR + rOff);
    const vy = archCenterY + Math.sin(ang) * (archR + rOff);
    const roll = ang - Math.PI * 0.5;
    const mat = isKeystone ? M.accent : i % 2 === 0 ? M.primary : M.secondary;
    addOrientedBox(
      acc,
      vx,
      vy,
      archZ,
      isKeystone ? 0.34 : 0.25,
      isKeystone ? 0.56 : 0.42,
      isKeystone ? 0.58 : 0.5,
      mat,
      roll,
    );
  }

  // Suspended inner bronze solar-alignment sighting ring (`r = 1.46 m`) held inside the arch by 4 bronze pins.
  addTorusRing(
    acc,
    [0, archCenterY + 0.18, archZ],
    [1, 0, 0],
    [0, 1, 0],
    1.46,
    0.08,
    0.095,
    36,
    10,
    M.metal,
  );
  for (const angDeg of [35, 145, 215, 325] as const) {
    const a = (angDeg * Math.PI) / 180;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      [ca * 1.54, archCenterY + 0.18 + sa * 1.54, archZ],
      [ca * 2.12, archCenterY + 0.18 + sa * 2.12, archZ],
      0.055,
      0.055,
      10,
      M.metal,
    );
  }

  // Crowning translucent `glass` zenith solar prism & bronze finial atop the arch keystone (`y = 10.35 -> 11.40 m`).
  addLathe(
    acc,
    0,
    archZ,
    16,
    [
      { y: 10.35, r: 0.38, mat: M.trim },
      { y: 10.62, r: 0.44, mat: M.metal },
      { y: 10.92, r: 0.5, mat: M.glass },
      { y: 11.2, r: 0.26, mat: M.accent },
      { y: 11.4, r: 0.04, mat: M.metal },
    ],
    M.glass,
  );

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: BADLANDS_HOODOO_SHRINE_MATERIALS,
  };
}
