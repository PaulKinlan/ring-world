// Procedural Glacial Lagoon Pier generator (`ModelKind = 'station'`).
//
// Reinforced timber-and-steel proglacial mooring jetty & acoustic monitoring station pairing with
// `glacial-lagoons-v1` ("Iceberg Glacial Lagoons"): a ~9.2 m wide x 13.8 m tall x 12.8 m deep pier:
//   - Stepped moraine stone shore abutment grounded flush on `y = 0.000 m`, with rear 5-step
//     approach stairs and flared ice-deflector apron cheeks
//   - Projecting `+z` reinforced timber-and-steel proglacial mooring jetty (`z = +0.40 -> +8.60 m`,
//     `maxZ > |minZ|`) on 10 armored steel-shod ice-breaker pilings (grounded flush on `y = 0`),
//     flared octagonal prow mooring dolphin, 6 pairs of heavy mooring bollards, and perimeter rails
//   - Sheltered insulated polar observation cabin (`y = 2.80 -> 6.65 m`) with wrap-around panoramic
//     translucent `glass` glacier-viewing windows, 14 storm mullions, and aerodynamic snow-shed roof
//   - Soaring open-lattice steel ice-calving acoustic monitoring mast (`y = 2.80 -> 13.80 m`) with
//     twin acoustic parabolic telemetry dishes, elevated 16-mullion translucent `glass` navigation
//     beacon lantern, and crowning lightning-arrestor finial reaching exact `y = 13.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   proglacial mooring jetty & prow beacon facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const GLACIAL_LAGOON_PIER_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `GLACIAL_LAGOON_PIER_MATERIALS`. */
export const GLACIAL_LAGOON_PIER_MATERIAL = {
  /** Heavy timber mooring jetty decking, polar cabin cladding, and snow-shed roof panels. */
  primary: 0,
  /** Under-deck longitudinal stringers, cabin wind-baffle skirting, and roof soffit eaves. */
  secondary: 1,
  /** High-visibility ice-warning beacon bands, mooring bollard caps, and acoustic dish rims. */
  accent: 2,
  /** Steel ice-breaker piling shoes, open-lattice acoustic mast, bollards, and dish receivers. */
  metal: 3,
  /** Transverse timber deck ribs, perimeter safety handrails, and cabin structural framing. */
  trim: 4,
  /** Moraine basalt shore abutment, flared ice-deflector cheeks, and rear stone stairs. */
  stone: 5,
  /** Panoramic polar cabin glacier-viewing glazing and 16-mullion navigation beacon lantern. */
  glass: 6,
} as const;

export type GlacialLagoonPierMaterialId =
  (typeof GLACIAL_LAGOON_PIER_MATERIAL)[keyof typeof GLACIAL_LAGOON_PIER_MATERIAL];

/** Nominal bounding dimensions of the Glacial Lagoon Pier (metres). */
export const GLACIAL_LAGOON_PIER_SIZE = {
  widthM: 9.2,
  heightM: 13.8,
  depthM: 12.8,
} as const;

export interface GlacialLagoonPierModel {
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
  readonly mat: GlacialLagoonPierMaterialId;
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
  mat: GlacialLagoonPierMaterialId,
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
  mat: GlacialLagoonPierMaterialId,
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

interface LatheRing {
  readonly y: number;
  readonly r: number;
  readonly mat?: GlacialLagoonPierMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: GlacialLagoonPierMaterialId,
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

/** Closed lathe revolved around an arbitrary forward axis (used for parabolic acoustic dishes). */
function addAxisLathe(
  acc: MeshAcc,
  origin: Vec3,
  axisFwd: Vec3,
  sides: number,
  rings: readonly (readonly [number, number, GlacialLagoonPierMaterialId])[],
): void {
  const fwd = normalize3(axisFwd[0], axisFwd[1], axisFwd[2]);
  const ref: Vec3 = Math.abs(fwd[1]) > 0.92 ? [1, 0, 0] : [0, 1, 0];
  const right = normalize3(...cross3(ref, fwd));
  const up = normalize3(...cross3(fwd, right));

  const verts: Vec3[] = [];
  const first = at(rings, 0);
  const last = at(rings, rings.length - 1);
  const botCenter = verts.length;
  verts.push(
    pt(origin[0] + fwd[0] * first[0], origin[1] + fwd[1] * first[0], origin[2] + fwd[2] * first[0]),
  );
  const ringStarts: number[] = [];
  for (const [d, r] of rings) {
    ringStarts.push(verts.length);
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * TAU;
      const c = Math.cos(ang) * r;
      const sn = Math.sin(ang) * r;
      verts.push(
        pt(
          origin[0] + fwd[0] * d + right[0] * c + up[0] * sn,
          origin[1] + fwd[1] * d + right[1] * c + up[1] * sn,
          origin[2] + fwd[2] * d + right[2] * c + up[2] * sn,
        ),
      );
    }
  }
  const topCenter = verts.length;
  verts.push(
    pt(origin[0] + fwd[0] * last[0], origin[1] + fwd[1] * last[0], origin[2] + fwd[2] * last[0]),
  );

  const tris: TriSpec[] = [];
  const botStart = at(ringStarts, 0);
  for (let s = 0; s < sides; s++) {
    const sn = (s + 1) % sides;
    tris.push({
      a: botCenter,
      b: botStart + sn,
      c: botStart + s,
      uvA: [0.5, 0.5],
      uvB: [(s + 1) / sides, 0],
      uvC: [s / sides, 0],
      mat: first[2],
    });
  }
  const totalV = Math.max(1, rings.length - 1);
  for (let r = 0; r < rings.length - 1; r++) {
    const r0 = at(ringStarts, r);
    const r1 = at(ringStarts, r + 1);
    const mat = at(rings, r)[2];
    const v0 = r / totalV;
    const v1 = (r + 1) / totalV;
    for (let s = 0; s < sides; s++) {
      const sn = (s + 1) % sides;
      const u0 = s / sides;
      const u1 = (s + 1) / sides;
      tris.push(
        { a: r0 + s, b: r0 + sn, c: r1 + sn, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat },
        { a: r0 + s, b: r1 + sn, c: r1 + s, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat },
      );
    }
  }
  const topStart = at(ringStarts, rings.length - 1);
  for (let s = 0; s < sides; s++) {
    const sn = (s + 1) % sides;
    tris.push({
      a: topCenter,
      b: topStart + s,
      c: topStart + sn,
      uvA: [0.5, 0.5],
      uvB: [s / sides, 1],
      uvC: [(s + 1) / sides, 1],
      mat: last[2],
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
  mat: GlacialLagoonPierMaterialId,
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
 * Build the procedural Glacial Lagoon Pier (`station`) mesh and material table.
 * Grounded on `y = 0`, symmetric across `x = 0`, reinforced mooring jetty facing `+z`.
 */
export function buildGlacialLagoonPierModel(): GlacialLagoonPierModel {
  const M = GLACIAL_LAGOON_PIER_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // 1. Stepped moraine basalt shore abutment grounded flush at `y = 0.000 m`.
  addTaperedBox(acc, 0, -1.25, 0.0, 1.55, 4.55, 2.85, 4.15, 2.55, M.stone);
  addTaperedBox(acc, 0, -1.2, 1.5, 2.68, 3.92, 2.38, 3.68, 2.18, M.stone);
  // Flared shore ice-deflector apron cheeks on ±x (`y = 0 -> 2.10 m`).
  for (const side of [-1, 1] as const) {
    addTaperedBox(acc, side * 4.22, -0.45, 0.0, 2.1, 0.44, 1.65, 0.24, 1.35, M.stone);
  }
  // Rear shore approach stone stairs (`z = -4.20..-3.15 m`).
  for (let step = 0; step < 5; step++) {
    const yBot = step === 0 ? 0.0 : step * 0.52 - 0.03;
    const yTop = (step + 1) * 0.52 + 0.02;
    const zCenter = -4.04 + step * 0.22;
    const hx = 1.44 - step * 0.03;
    addOrientedBox(acc, 0, (yBot + yTop) * 0.5, zCenter, hx, (yTop - yBot) * 0.5, 0.16, M.stone);
  }

  // 2. Projecting `+z` reinforced timber-and-steel proglacial mooring jetty (`z = +0.50 -> +8.60 m`).
  //    Main jetty walkway timber deck slab (`z = -3.15..+8.25 m`, `y = 2.62..2.94 m`).
  addOrientedBox(acc, 0, 2.78, 2.55, 2.48, 0.16, 5.68, M.primary);
  // Twin heavy longitudinal under-deck steel-and-timber stringer beams (`x = ±1.72 m`).
  for (const side of [-1, 1] as const) {
    addOrientedBox(acc, side * 1.72, 2.42, 4.25, 0.22, 0.24, 3.85, M.secondary);
  }
  // 8 transverse deck cross-ribs & 10 armored steel-shod cylindrical ice-breaker pilings grounded at `y = 0`.
  for (let i = 0; i < 5; i++) {
    const pz = 1.45 + i * 1.55;
    addOrientedBox(acc, 0, 2.52, pz, 2.56, 0.12, 0.16, M.trim);
    for (const side of [-1, 1] as const) {
      const px = side * 1.88;
      // Armored cylindrical piling with conical ice-breaker deflector collar (`y = 0.0 -> 2.58 m`).
      addLathe(
        acc,
        px,
        pz,
        18,
        [
          { y: 0.0, r: 0.42, mat: M.metal },
          { y: 0.85, r: 0.44, mat: M.metal },
          { y: 1.45, r: 0.28, mat: M.trim },
          { y: 2.58, r: 0.26, mat: M.trim },
        ],
        M.metal,
      );
      // Heavy deck mooring bollard with accent safety collar (`x = ±2.22 m`).
      addLathe(
        acc,
        side * 2.22,
        pz,
        16,
        [
          { y: 2.92, r: 0.18, mat: M.metal },
          { y: 3.36, r: 0.14, mat: M.metal },
          { y: 3.48, r: 0.2, mat: M.accent },
          { y: 3.56, r: 0.14, mat: M.metal },
        ],
        M.metal,
      );
    }
    // Cross-bracing strut between left and right piling pairs (`z = pz`).
    addStrut(acc, [-1.62, 0.95, pz], [1.62, 2.28, pz], 0.075, 0.075, 8, M.metal);
  }

  // Flared octagonal prow mooring dolphin at `z = +7.95 m` (`maxZ = 8.60 m`) + prow beacon.
  addLathe(
    acc,
    0,
    7.95,
    8,
    [
      { y: 0.0, r: 1.28, mat: M.metal },
      { y: 1.25, r: 1.15, mat: M.metal },
      { y: 2.48, r: 1.56, mat: M.secondary },
      { y: 2.86, r: 1.82, mat: M.primary },
    ],
    M.primary,
    Math.PI / 8,
  );
  addLathe(
    acc,
    0,
    8.38,
    10,
    [
      { y: 2.84, r: 0.22, mat: M.metal },
      { y: 3.76, r: 0.16, mat: M.trim },
      { y: 4.08, r: 0.18, mat: M.glass },
      { y: 4.24, r: 0.2, mat: M.accent },
      { y: 4.46, r: 0.04, mat: M.metal },
    ],
    M.metal,
  );

  // Perimeter jetty safety stanchions & dual handrails (`x = ±2.36 m, z = +1.05..+7.05 m`).
  for (const side of [-1, 1] as const) {
    const rx = side * 2.36;
    for (let i = 0; i < 6; i++) {
      const sz = 1.12 + i * 1.18;
      addLathe(
        acc,
        rx,
        sz,
        8,
        [
          { y: 2.92, r: 0.055, mat: M.metal },
          { y: 3.96, r: 0.045, mat: M.trim },
        ],
        M.trim,
      );
    }
    addOrientedBox(acc, side * 2.28, 3.9, 4.08, 0.045, 0.045, 2.96, M.trim);
    addOrientedBox(acc, side * 2.28, 3.44, 4.08, 0.032, 0.032, 2.96, M.metal);
  }

  // 3. Sheltered insulated polar observation cabin (`z = -1.25 m`, `y = 2.88 -> 6.65 m`).
  const cabZ = -1.25;
  // Wind-baffle lower bulkhead core (`y = 2.88 -> 3.92 m`).
  addOrientedBox(acc, 0, 3.4, cabZ, 2.74, 0.52, 1.78, M.secondary);
  // Panoramic wrap-around translucent `glass` glacier-viewing cabin enclosure (`y = 3.88 -> 5.42 m`).
  addOrientedBox(acc, 0, 4.65, cabZ, 2.58, 0.78, 1.64, M.glass);
  // 14 external storm mullions around the observation cabin windows (outside glass).
  for (let i = 0; i < 4; i++) {
    const mz = cabZ - 1.38 + i * 0.92;
    for (const side of [-1, 1] as const) {
      addOrientedBox(acc, side * 2.66, 4.65, mz, 0.068, 0.84, 0.068, M.metal);
    }
  }
  for (let i = 0; i < 3; i++) {
    const mx = -1.72 + i * 1.72;
    addOrientedBox(acc, mx, 4.65, cabZ + 1.72, 0.072, 0.84, 0.068, M.metal);
    addOrientedBox(acc, mx, 4.65, cabZ - 1.72, 0.072, 0.84, 0.068, M.metal);
  }
  // Overhanging aerodynamic snow-shed cabin roof (`y = 5.38 -> 6.65 m`).
  addOrientedBox(acc, 0, 5.52, cabZ, 3.06, 0.14, 2.12, M.trim);
  const cabPitch = (24 * Math.PI) / 180;
  for (const side of [-1, 1] as const) {
    addOrientedBox(acc, side * 1.54, 6.08, cabZ, 1.72, 0.12, 2.18, M.primary, -side * cabPitch);
  }
  addOrientedBox(acc, 0, 6.56, cabZ, 0.24, 0.14, 2.26, M.accent);

  // 4. Soaring open-lattice steel ice-calving acoustic monitoring mast (`z = +2.65 m`, `y = 2.86 -> 13.80 m`).
  const mastZ = 2.65;
  // Heavy octagonal steel mast base collar (`y = 2.86 -> 3.45 m`).
  addLathe(
    acc,
    0,
    mastZ,
    8,
    [
      { y: 2.86, r: 1.24, mat: M.metal },
      { y: 3.38, r: 1.06, mat: M.trim },
    ],
    M.metal,
    Math.PI / 8,
  );
  // Four battered corner lattice legs rising from `y = 3.25 m` (`±0.86 m`) to lantern gallery `y = 10.65 m` (`±0.42 m`).
  const legCorners: readonly (readonly [number, number])[] = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  for (const [sx, sz] of legCorners) {
    addStrut(
      acc,
      [sx * 0.86, 3.25, mastZ + sz * 0.86],
      [sx * 0.42, 10.65, mastZ + sz * 0.42],
      0.095,
      0.072,
      8,
      M.metal,
    );
  }
  // 4 horizontal lattice collar frames + staggered diagonal X-bracing bays along the mast.
  const bayYs = [4.95, 6.75, 8.55, 10.35] as const;
  for (let b = 0; b < bayYs.length; b++) {
    const yCurr = at(bayYs, b);
    const t = (yCurr - 3.25) / (10.65 - 3.25);
    const r = 0.86 * (1 - t) + 0.42 * t;
    addOrientedBox(acc, 0, yCurr, mastZ + r, r * 0.96, 0.065, 0.065, M.trim);
    addOrientedBox(acc, 0, yCurr, mastZ - r, r * 0.96, 0.065, 0.065, M.trim);
    addOrientedBox(acc, r, yCurr, mastZ, 0.065, 0.065, r * 0.96, M.trim);
    addOrientedBox(acc, -r, yCurr, mastZ, 0.065, 0.065, r * 0.96, M.trim);
    if (b < bayYs.length - 1) {
      const yNext = at(bayYs, b + 1);
      const tN = (yNext - 3.25) / (10.65 - 3.25);
      const rN = 0.86 * (1 - tN) + 0.42 * tN;
      // Front & rear bay diagonal braces (staggered endpoints so zero vertex welding).
      addStrut(
        acc,
        [-r * 0.84, yCurr + 0.08, mastZ + r],
        [rN * 0.84, yNext - 0.08, mastZ + rN],
        0.048,
        0.048,
        6,
        M.metal,
      );
      addStrut(
        acc,
        [r * 0.84, yCurr + 0.08, mastZ - r],
        [-rN * 0.84, yNext - 0.08, mastZ - rN],
        0.048,
        0.048,
        6,
        M.metal,
      );
    }
  }

  // Twin mid-mast parabolic ice-calving acoustic telemetry dishes (`x = ±1.12 m, y = 8.55 m`, aimed `+z` lagoon).
  for (const side of [-1, 1] as const) {
    const dx = side * 1.12;
    addStrut(acc, [side * 0.56, 8.55, mastZ], [dx, 8.55, mastZ + 0.14], 0.075, 0.075, 8, M.metal);
    addAxisLathe(acc, [dx, 8.55, mastZ + 0.16], [side * 0.18, 0.12, 0.96], 24, [
      [0.0, 0.18, M.metal],
      [0.14, 0.56, M.primary],
      [0.32, 0.72, M.accent],
      [0.36, 0.66, M.metal],
    ]);
    // Central acoustic microphone feed horn projecting from dish focal center.
    addStrut(
      acc,
      [dx + side * 0.02, 8.57, mastZ + 0.3],
      [dx + side * 0.11, 8.63, mastZ + 0.78],
      0.045,
      0.085,
      8,
      M.accent,
    );
  }

  // 5. Elevated 16-mullion translucent `glass` navigation beacon lantern & crowning finial (`y = 10.52 -> 13.80 m`).
  addLathe(
    acc,
    0,
    mastZ,
    24,
    [
      { y: 10.52, r: 0.72, mat: M.trim },
      { y: 10.82, r: 1.04, mat: M.metal },
      { y: 11.02, r: 0.96, mat: M.accent },
    ],
    M.metal,
  );
  // 24-sided translucent `glass` beacon lantern chamber (`y = 10.98 -> 12.56 m`).
  addLathe(
    acc,
    0,
    mastZ,
    24,
    [
      { y: 10.98, r: 0.84, mat: M.glass },
      { y: 12.56, r: 0.84, mat: M.glass },
    ],
    M.glass,
  );
  // 16 vertical lantern mullions positioned cleanly outside the glass (`r = 0.91 m`).
  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * TAU;
    const mx = Math.cos(ang) * 0.91;
    const mz = mastZ + Math.sin(ang) * 0.91;
    addLathe(
      acc,
      mx,
      mz,
      8,
      [
        { y: 10.96, r: 0.036, mat: M.metal },
        { y: 12.58, r: 0.036, mat: M.metal },
      ],
      M.metal,
    );
  }
  // Domed beacon lantern roof cap & lightning-arrestor spire reaching exact `y = 13.80 m`.
  addLathe(
    acc,
    0,
    mastZ,
    24,
    [
      { y: 12.52, r: 1.12, mat: M.trim },
      { y: 12.68, r: 1.06, mat: M.primary },
      { y: 13.06, r: 0.56, mat: M.primary },
      { y: 13.24, r: 0.24, mat: M.accent },
      { y: 13.8, r: 0.025, mat: M.metal },
    ],
    M.primary,
  );

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: GLACIAL_LAGOON_PIER_MATERIALS,
  };
}
