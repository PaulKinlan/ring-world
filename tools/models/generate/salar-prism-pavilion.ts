// Procedural Salar Prism Pavilion generator (`ModelKind = 'ruin'`).
//
// Crystalline salt-flat astronomical sundial & mirror sanctuary pairing with `salt-flats-v1`
// ("Salar Salt Flats"): a ~8.6 m wide x 10.6 m tall x 8.8 m deep hexagonal monument:
//   - Stepped 3-tier hexagonal crystalline salt plinth grounded flush on `y = 0.000 m`, framed by
//     6 radiating corner buttresses and a recessed translucent `glass` mirror-brine pool basin
//   - Projecting `+z` ceremonial solar-noon causeway with 5 ascending stairs, twin entrance pylons,
//     and an extended azimuth sightline plinth (`maxZ > |minZ|`)
//   - 6 tapered hexagonal stone-and-trim colonnade shafts supporting a faceted astronomical canopy
//     ring with 12 compass degree markers and 6 cantilevered sun-baffle eaves
//   - Twin intersecting closed-torus brass meridian (upright N-S) and ecliptic (pitched 23.5 deg
//     toward `+z`) sundial rings with degree studs, solstice bosses, and an angled `+z` gnomon
//   - Cradled 12-faceted translucent `glass` zenith bipyramid crystal prism inside 6 curved bronze
//     meridian ribs crowned by a solar-disc finial reaching exact `y = 10.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   ceremonial solar-noon causeway & gnomon facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const SALAR_PRISM_PAVILION_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `SALAR_PRISM_PAVILION_MATERIALS`. */
export const SALAR_PRISM_PAVILION_MATERIAL = {
  /** Upper crystalline terrace slabs, canopy frieze ring, and cantilevered sun-baffle eaves. */
  primary: 0,
  /** Recessed sanctuary basin curb, column collars, and secondary eave soffits. */
  secondary: 1,
  /** Compass degree markers, solstice bosses, gnomon tip, and zenith solar-disc finial. */
  accent: 2,
  /** Twin meridian & ecliptic sundial rings, gnomon shaft, and crystal cradle ribs. */
  metal: 3,
  /** Fluted hexagonal column shafts, plinth edge trim, and pylon capitals. */
  trim: 4,
  /** Stepped salt-block masonry plinth, corner piers, entrance pylons, and stairs. */
  stone: 5,
  /** Recessed mirror-brine pool surface and 12-faceted translucent zenith crystal prism. */
  glass: 6,
} as const;

export type SalarPrismPavilionMaterialId =
  (typeof SALAR_PRISM_PAVILION_MATERIAL)[keyof typeof SALAR_PRISM_PAVILION_MATERIAL];

/** Nominal bounding dimensions of the Salar Prism Pavilion (metres). */
export const SALAR_PRISM_PAVILION_SIZE = {
  widthM: 8.6,
  heightM: 10.6,
  depthM: 8.8,
} as const;

export interface SalarPrismPavilionModel {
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
  readonly mat: SalarPrismPavilionMaterialId;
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

/**
 * Emit a closed 2-manifold solid from indexed vertices and triangle specs with automatic outward
 * orientation verification (positive signed volume) and crisp face-averaged normals.
 */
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

/** Closed axis-aligned or yaw-rotated rectangular prism (`hx`, `hy`, `hz` half-extents). */
function addBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: SalarPrismPavilionMaterialId,
  yaw = 0,
): void {
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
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
  const verts = local.map(([lx, ly, lz]) =>
    pt(cx + lx * cs + lz * sn, cy + ly, cz - lx * sn + lz * cs),
  );
  const quads: readonly [number, number, number, number][] = [
    [0, 1, 2, 3], // -y
    [4, 7, 6, 5], // +y
    [0, 4, 5, 1], // -z
    [2, 6, 7, 3], // +z
    [0, 3, 7, 4], // -x
    [1, 5, 6, 2], // +x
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
  readonly mat?: SalarPrismPavilionMaterialId;
}

/**
 * Closed polygonal lathe solid around vertical axis `(cx, cz)` with `sides >= 3`.
 * Caps top and bottom with pole vertices; every ring has strictly positive radius.
 */
function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: SalarPrismPavilionMaterialId,
  angleOffset = 0,
  capBottomMat?: SalarPrismPavilionMaterialId,
  capTopMat?: SalarPrismPavilionMaterialId,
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
    const u0 = s / sides;
    const u1 = (s + 1) / sides;
    tris.push({
      a: botCenter,
      b: botStart + s,
      c: botStart + sn,
      uvA: [0.5, 0.5],
      uvB: [u0, 0],
      uvC: [u1, 0],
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
    const u0 = s / sides;
    const u1 = (s + 1) / sides;
    tris.push({
      a: topCenter,
      b: topStart + sn,
      c: topStart + s,
      uvA: [0.5, 0.5],
      uvB: [u1, 1],
      uvC: [u0, 1],
      mat: tMat,
    });
  }
  emitSolid(acc, verts, tris);
}

/** Closed polygonal strut between two 3D endpoints `p0 -> p1` with tapered radii `r0 -> r1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: SalarPrismPavilionMaterialId,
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
 * Closed seamless torus ring around `center` in the plane spanned by orthonormal `(axisU, axisV)`
 * with normal `axisN = axisU x axisV`. Emits a single closed 2-manifold loop (0 seams).
 */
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
  mat: SalarPrismPavilionMaterialId,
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
 * Closed hollow polygonal ring (e.g. canopy frieze or pool curb) around vertical axis `(0, 0)`
 * with inner/outer radii and bottom/top heights.
 */
function addHollowPolygonRing(
  acc: MeshAcc,
  sides: number,
  innerR: number,
  outerR: number,
  yBot: number,
  yTop: number,
  mat: SalarPrismPavilionMaterialId,
  angleOffset = 0,
): void {
  const verts: Vec3[] = [];
  for (let s = 0; s < sides; s++) {
    const ang = angleOffset + (s / sides) * TAU;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    verts.push(
      pt(ca * outerR, yBot, sa * outerR),
      pt(ca * outerR, yTop, sa * outerR),
      pt(ca * innerR, yTop, sa * innerR),
      pt(ca * innerR, yBot, sa * innerR),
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

/**
 * Build the procedural Salar Prism Pavilion (`ruin`) mesh and material table.
 * Grounded on `y = 0`, symmetric across `x = 0`, ceremonial solar-noon causeway facing `+z`.
 */
export function buildSalarPrismPavilionModel(): SalarPrismPavilionModel {
  const M = SALAR_PRISM_PAVILION_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // Angle offset `Math.PI / 6` places hexagonal vertices at +/-30, +/-90, +/-150 deg
  // so the pavilion is strictly symmetric across `x = 0` with flat faces at +/-z.
  const HEX_OFF = Math.PI / 6;

  // 1. Stepped 3-tier crystalline salt-block hexagonal plinth grounded flush at `y = 0.000 m`.
  //    Each upper tier slightly overlaps the one below (`0.02 m`) so independent closed solids
  //    never share flush coplanar vertices.
  addLathe(
    acc,
    0,
    0,
    6,
    [
      { y: 0.0, r: 4.3, mat: M.stone },
      { y: 0.48, r: 4.22, mat: M.stone },
      { y: 0.56, r: 4.12, mat: M.trim },
    ],
    M.stone,
    HEX_OFF,
    M.stone,
    M.primary,
  );
  addLathe(
    acc,
    0,
    0,
    6,
    [
      { y: 0.52, r: 3.7, mat: M.stone },
      { y: 1.0, r: 3.62, mat: M.primary },
      { y: 1.08, r: 3.52, mat: M.trim },
    ],
    M.primary,
    HEX_OFF,
    M.stone,
    M.primary,
  );
  addLathe(
    acc,
    0,
    0,
    6,
    [
      { y: 1.04, r: 3.08, mat: M.primary },
      { y: 1.48, r: 3.0, mat: M.primary },
      { y: 1.56, r: 2.92, mat: M.trim },
    ],
    M.primary,
    HEX_OFF,
    M.stone,
    M.secondary,
  );

  // 2. Six radiating crystalline salt corner buttress piers grounded on `y = 0` + bronze caps.
  for (let i = 0; i < 6; i++) {
    const ang = HEX_OFF + (i / 6) * TAU;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const px = ca * 3.88;
    const pz = sa * 3.88;
    addLathe(
      acc,
      px,
      pz,
      6,
      [
        { y: 0.0, r: 0.46, mat: M.stone },
        { y: 1.42, r: 0.38, mat: M.stone },
        { y: 1.56, r: 0.42, mat: M.trim },
        { y: 1.72, r: 0.24, mat: M.accent },
      ],
      M.stone,
      ang,
    );
    // Low connecting radiating curb rib from corner pier toward upper deck (cleanly inset).
    addBox(acc, ca * 3.35, 1.18, sa * 3.35, 0.2, 0.28, 0.46, M.secondary, Math.atan2(ca, sa));
  }

  // 3. Recessed reflective mirror-brine pool (`glass`) + hexagonal bezel curb + central sundial pedestal.
  addHollowPolygonRing(acc, 12, 1.62, 1.98, 1.52, 1.74, M.secondary, HEX_OFF);
  addLathe(
    acc,
    0,
    0,
    12,
    [
      { y: 1.52, r: 1.6, mat: M.glass },
      { y: 1.64, r: 1.6, mat: M.glass },
    ],
    M.glass,
    HEX_OFF,
  );
  // Central sundial altar pedestal rising cleanly through the mirror pool.
  addLathe(
    acc,
    0,
    0,
    12,
    [
      { y: 1.58, r: 0.78, mat: M.stone },
      { y: 1.88, r: 0.68, mat: M.trim },
      { y: 2.38, r: 0.56, mat: M.primary },
      { y: 2.54, r: 0.64, mat: M.metal },
      { y: 2.66, r: 0.5, mat: M.accent },
    ],
    M.primary,
    HEX_OFF,
  );

  // 4. Forward `+z` ceremonial solar-noon causeway (`z = +2.65..+4.40 m`):
  //    5 stepped stairs (overlapped vertically and slightly inset in X so zero shared corners),
  //    twin grounded entrance pylons, and projecting `+z` azimuth sightline plinth (`maxZ > |minZ|`).
  for (let step = 0; step < 5; step++) {
    const yBot = step === 0 ? 0.0 : step * 0.31 - 0.02;
    const yTop = (step + 1) * 0.31 + 0.01;
    const zCenter = 3.92 - step * 0.27;
    const hx = 1.14 - step * 0.025;
    addBox(acc, 0, (yBot + yTop) * 0.5, zCenter, hx, (yTop - yBot) * 0.5, 0.19, M.stone);
  }
  // Projecting `+z` azimuth sightline plinth & brass compass pointer (`z = +4.08..+4.42 m`).
  addBox(acc, 0, 0.16, 4.24, 0.58, 0.16, 0.18, M.stone);
  addBox(acc, 0, 0.35, 4.28, 0.36, 0.06, 0.14, M.trim);
  addStrut(acc, [0, 0.44, 4.02], [0, 0.48, 4.44], 0.075, 0.02, 8, M.accent);

  // Twin ceremonial entrance pylons flanking the `+z` causeway (`x = +/-1.52 m, z = +3.62 m`).
  for (const side of [-1, 1] as const) {
    const px = side * 1.52;
    addLathe(
      acc,
      px,
      3.62,
      8,
      [
        { y: 0.0, r: 0.4, mat: M.stone },
        { y: 0.46, r: 0.34, mat: M.stone },
        { y: 2.32, r: 0.26, mat: M.trim },
        { y: 2.48, r: 0.32, mat: M.metal },
        { y: 2.74, r: 0.18, mat: M.glass },
        { y: 2.98, r: 0.06, mat: M.accent },
      ],
      M.stone,
      Math.PI / 8,
    );
  }

  // 5. Six tapered hexagonal pavilion columns around `r = 2.52 m` (`y = 1.50 -> 5.86 m`).
  for (let i = 0; i < 6; i++) {
    const ang = HEX_OFF + (i / 6) * TAU;
    const cx = Math.cos(ang) * 2.52;
    const cz = Math.sin(ang) * 2.52;
    addLathe(
      acc,
      cx,
      cz,
      8,
      [
        { y: 1.5, r: 0.32, mat: M.stone },
        { y: 1.84, r: 0.25, mat: M.secondary },
        { y: 2.02, r: 0.21, mat: M.trim },
        { y: 5.32, r: 0.18, mat: M.trim },
        { y: 5.56, r: 0.24, mat: M.secondary },
        { y: 5.84, r: 0.29, mat: M.metal },
      ],
      M.trim,
      ang,
    );
    // Outward cantilevered sun-baffle eave fin at each column capital (`r = 2.66..3.52 m`).
    const eaveX = Math.cos(ang) * 3.06;
    const eaveZ = Math.sin(ang) * 3.06;
    addBox(
      acc,
      eaveX,
      5.98,
      eaveZ,
      0.26,
      0.09,
      0.52,
      M.primary,
      Math.atan2(Math.cos(ang), Math.sin(ang)),
    );
    addBox(
      acc,
      Math.cos(ang) * 3.44,
      6.08,
      Math.sin(ang) * 3.44,
      0.14,
      0.07,
      0.16,
      M.accent,
      Math.atan2(Math.cos(ang), Math.sin(ang)),
    );
  }

  // 6. Faceted hexagonal astronomical canopy ring (`y = 5.76..6.28 m`) + 12 compass degree markers.
  addHollowPolygonRing(acc, 12, 2.24, 2.86, 5.76, 6.24, M.primary, HEX_OFF);
  addHollowPolygonRing(acc, 12, 2.34, 2.76, 6.2, 6.38, M.trim, HEX_OFF);
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * TAU;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    addBox(acc, ca * 2.9, 6.02, sa * 2.9, 0.07, 0.14, 0.09, M.accent, Math.atan2(ca, sa));
  }

  // 7. Twin intersecting closed-torus brass sundial rings centered at `(0, 4.38, 0)`:
  //    - Outer upright N-S meridian ring (`r = 1.92 m`, lies in the `x = 0` YZ plane)
  //    - Inner tilted ecliptic ring (`r = 1.56 m`, pitched 23.5 deg toward `+z`, well clear of outer ring!)
  const ringCenter: Vec3 = [0, 4.38, 0];
  addTorusRing(acc, ringCenter, [0, 0, 1], [0, 1, 0], 1.92, 0.075, 0.095, 36, 10, M.metal);
  // 12 radial degree-tick bosses along outer meridian ring (`x = 0` plane).
  for (let i = 0; i < 12; i++) {
    const th = (i / 12) * TAU;
    const pz = Math.cos(th) * 2.02;
    const py = 4.38 + Math.sin(th) * 2.02;
    addBox(acc, 0, py, pz, 0.055, 0.055, 0.055, M.accent);
  }

  const tilt = (23.5 * Math.PI) / 180;
  const eclV: Vec3 = [0, Math.sin(tilt), Math.cos(tilt)];
  addTorusRing(acc, ringCenter, [1, 0, 0], eclV, 1.56, 0.065, 0.08, 32, 10, M.metal);
  // 4 cardinal solstice & equinox bosses on the ecliptic ring.
  for (let i = 0; i < 4; i++) {
    const th = (i / 4) * TAU;
    const ct = Math.cos(th);
    const st = Math.sin(th);
    const bx = ct * 1.56;
    const by = 4.38 + st * eclV[1] * 1.56;
    const bz = st * eclV[2] * 1.56;
    addLathe(
      acc,
      bx,
      bz,
      8,
      [
        { y: by - 0.11, r: 0.05, mat: M.accent },
        { y: by, r: 0.13, mat: M.accent },
        { y: by + 0.11, r: 0.05, mat: M.accent },
      ],
      M.accent,
    );
  }

  // Angled `+z` sundial gnomon shaft & accent arrow pointer rising from the central altar.
  addStrut(acc, [0, 2.6, -0.34], [0, 5.26, 0.92], 0.07, 0.04, 10, M.metal);
  addStrut(acc, [0, 5.2, 0.89], [0, 5.66, 1.11], 0.075, 0.018, 8, M.accent);

  // 8. Six curved bronze meridian cradle ribs sweeping from canopy ring (`r = 2.48 m, y = 6.26 m`)
  //    up to the upper zenith collar (`r = 0.56 m, y = 9.58 m`), cleanly staggered at `r` so zero shared vertices.
  addHollowPolygonRing(acc, 12, 0.42, 0.66, 9.48, 9.74, M.metal, HEX_OFF);
  for (let i = 0; i < 6; i++) {
    const ang = HEX_OFF + (i / 6) * TAU;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const pA: Vec3 = [ca * 2.48, 6.28, sa * 2.48];
    const pB: Vec3 = [ca * 1.98, 7.62, sa * 1.98];
    const pC: Vec3 = [ca * 1.28, 8.76, sa * 1.28];
    const pD: Vec3 = [ca * 0.58, 9.54, sa * 0.58];
    // Slight inset along segments so adjacent strut endcaps never weld at identical vertices.
    const pB1: Vec3 = [ca * 1.94, 7.68, sa * 1.94];
    const pC1: Vec3 = [ca * 1.24, 8.82, sa * 1.24];
    addStrut(acc, pA, pB, 0.095, 0.085, 8, M.metal);
    addStrut(acc, pB1, pC, 0.082, 0.072, 8, M.trim);
    addStrut(acc, pC1, pD, 0.07, 0.06, 8, M.metal);
  }

  // 9. Faceted translucent `glass` zenith bipyramid crystal prism (`y = 6.38 -> 9.64 m`) +
  //    solar-disc zenith crown finial reaching exact `y = 10.60 m`.
  addLathe(
    acc,
    0,
    0,
    12,
    [
      { y: 6.38, r: 0.08, mat: M.glass },
      { y: 7.05, r: 0.72, mat: M.glass },
      { y: 7.78, r: 1.14, mat: M.glass },
      { y: 8.12, r: 1.18, mat: M.glass },
      { y: 8.85, r: 0.82, mat: M.glass },
      { y: 9.58, r: 0.14, mat: M.glass },
    ],
    M.glass,
    HEX_OFF,
  );
  // Faceted bronze girdle band framing the crystal equator (slightly outside `r = 1.18 m`).
  addHollowPolygonRing(acc, 12, 1.2, 1.32, 7.86, 8.06, M.accent, HEX_OFF);

  // Crowning solar-disc spire finial (`y = 9.68 -> 10.60 m`).
  addLathe(
    acc,
    0,
    0,
    12,
    [
      { y: 9.68, r: 0.36, mat: M.metal },
      { y: 9.96, r: 0.2, mat: M.trim },
      { y: 10.18, r: 0.28, mat: M.accent },
      { y: 10.38, r: 0.14, mat: M.metal },
      { y: 10.6, r: 0.025, mat: M.accent },
    ],
    M.accent,
    HEX_OFF,
  );

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: SALAR_PRISM_PAVILION_MATERIALS,
  };
}
