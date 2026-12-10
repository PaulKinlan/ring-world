// Procedural M3 Starwell Observation Spire generator (`ModelKind = 'ruin'`).
//
// M3 Caves & Starwell Skylight Observatory Plinth: a ~9.6 m wide x 12.6 m tall x 10.4 m deep
// tapered basalt-and-brass cavern-floor beacon plinth built to stand beneath natural starwell shafts:
//   - Stepped 3-tier octagonal basalt foundation plinth grounded flush on `y = 0.000 m`, braced by
//     8 radial cavern buttress spurs and a projecting `+z` ascending stepped causeway flanked by
//     twin brass-capped lantern posts (`maxZ > |minZ|`)
//   - Tapered octagonal basalt-and-brass central shaft wrapped by 8 recessed vertical brass
//     light-conduit ribs and carved stone collar ledges
//   - Cantilevered circular viewing gallery (`y = 6.25..7.55 m`, radius `3.85 m`) carried on 8
//     angled diagonal basalt-and-brass corbel brackets, ringed by a balustrade handrail torus and
//     translucent `glass` starwell observation deck panels
//   - Vertical concentric brass light-collector ring (`majorR = 2.15 m`) cradling an inner
//     translucent `glass` collector lens ring & suspended nadir crystal prism, crowned by a
//     zenith starwell calibration spire reaching exact `y = 12.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   stepped approach causeway & light-collector ring aperture facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const STARWELL_OBSERVATION_SPIRE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `STARWELL_OBSERVATION_SPIRE_MATERIALS`. */
export const STARWELL_OBSERVATION_SPIRE_MATERIAL = {
  /** Tapered basalt tower shaft panels, upper gallery deck floor, and crown cradle housing. */
  primary: 0,
  /** Recessed dark cavern-stone soffits, plinth dado collars, and gallery under-deck brackets. */
  secondary: 1,
  /** Suspended nadir prism core, lantern beacon finials, ring degree bosses, and zenith spire tip. */
  accent: 2,
  /** Vertical concentric brass light-collector ring, vertical conduit ribs, and gallery handrail. */
  metal: 3,
  /** Carved basalt buttress caps, gallery balustrade stanchions, and cradle arm trim ribs. */
  trim: 4,
  /** Grounded 3-tier octagonal basalt foundation plinth, 8 radial spurs, and `+z` approach steps. */
  stone: 5,
  /** Inner translucent light-collector lens ring, suspended crystal facets, and gallery skylight. */
  glass: 6,
} as const;

export type StarwellObservationSpireMaterialId =
  (typeof STARWELL_OBSERVATION_SPIRE_MATERIAL)[keyof typeof STARWELL_OBSERVATION_SPIRE_MATERIAL];

/** Nominal bounding dimensions of the Starwell Observation Spire (metres). */
export const STARWELL_OBSERVATION_SPIRE_SIZE = {
  widthM: 9.6,
  heightM: 12.6,
  depthM: 10.4,
} as const;

export interface StarwellObservationSpireModel {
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
  readonly mat: StarwellObservationSpireMaterialId;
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

function emitSolid(acc: MeshAcc, verts: readonly Vec3[], tris: readonly TriSpec[]): void {
  const baseIdx = acc.positions.length / 3;
  const fverts = verts.map((v) => pt(v[0], v[1], v[2]));
  let vol6 = 0;
  for (const t of tris) {
    const a = at(fverts, t.a);
    const b = at(fverts, t.b);
    const c = at(fverts, t.c);
    vol6 +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) +
      a[1] * (b[2] * c[0] - b[0] * c[2]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  const flip = vol6 < 0;
  let cursor = baseIdx;
  for (const t of tris) {
    const a = at(fverts, t.a);
    const b = at(fverts, flip ? t.c : t.b);
    const c = at(fverts, flip ? t.b : t.c);
    const uvA = t.uvA;
    const uvB = flip ? t.uvC : t.uvB;
    const uvC = flip ? t.uvB : t.uvC;
    const n = normalize3(...cross3(sub3(b, a), sub3(c, a)));
    for (const [v, uv] of [
      [a, uvA],
      [b, uvB],
      [c, uvC],
    ] as const) {
      acc.positions.push(v[0], v[1], v[2]);
      acc.normals.push(f32(n[0]), f32(n[1]), f32(n[2]));
      acc.uvs.push(f32(clamp01(uv[0])), f32(clamp01(uv[1])));
      acc.materialIds.push(t.mat);
    }
    acc.indices.push(cursor, cursor + 1, cursor + 2);
    cursor += 3;
  }
}

function addBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  mat: StarwellObservationSpireMaterialId,
  rotY = 0,
): void {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  const local: readonly Vec3[] = [
    [-hx, -hy, -hz],
    [hx, -hy, -hz],
    [hx, hy, -hz],
    [-hx, hy, -hz],
    [-hx, -hy, hz],
    [hx, -hy, hz],
    [hx, hy, hz],
    [-hx, hy, hz],
  ];
  const verts = local.map(([x, y, z]): Vec3 => [cx + x * c + z * s, cy + y, cz - x * s + z * c]);
  const faces: readonly (readonly [number, number, number, number])[] = [
    [4, 5, 6, 7],
    [1, 0, 3, 2],
    [5, 1, 2, 6],
    [0, 4, 7, 3],
    [7, 6, 2, 3],
    [0, 1, 5, 4],
  ];
  const tris: TriSpec[] = [];
  for (const [a, b, c0, d] of faces) {
    tris.push(
      { a, b, c: c0, uvA: [0, 0], uvB: [1, 0], uvC: [1, 1], mat },
      { a, b: c0, c: d, uvA: [0, 0], uvB: [1, 1], uvC: [0, 1], mat },
    );
  }
  emitSolid(acc, verts, tris);
}

interface LatheRing {
  readonly y: number;
  readonly r: number;
  readonly mat?: StarwellObservationSpireMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: StarwellObservationSpireMaterialId,
  phase = 0,
): void {
  const verts: Vec3[] = [];
  const ringStarts: number[] = [];
  for (const ring of rings) {
    ringStarts.push(verts.length);
    for (let i = 0; i < sides; i++) {
      const a = phase + (i / sides) * TAU;
      verts.push([cx + Math.cos(a) * ring.r, ring.y, cz + Math.sin(a) * ring.r]);
    }
  }
  const botCenter = verts.length;
  verts.push([cx, at(rings, 0).y, cz]);
  const topCenter = verts.length;
  verts.push([cx, at(rings, rings.length - 1).y, cz]);

  const tris: TriSpec[] = [];
  const botMat = at(rings, 0).mat ?? defaultMat;
  const topMat = at(rings, rings.length - 1).mat ?? defaultMat;
  const r0 = at(ringStarts, 0);
  const rLast = at(ringStarts, rings.length - 1);
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push(
      {
        a: botCenter,
        b: r0 + i,
        c: r0 + next,
        uvA: [0.5, 0.5],
        uvB: [u0, 0],
        uvC: [u1, 0],
        mat: botMat,
      },
      {
        a: topCenter,
        b: rLast + next,
        c: rLast + i,
        uvA: [0.5, 0.5],
        uvB: [u1, 1],
        uvC: [u0, 1],
        mat: topMat,
      },
    );
  }

  for (let k = 0; k < rings.length - 1; k++) {
    const s0 = at(ringStarts, k);
    const s1 = at(ringStarts, k + 1);
    const v0 = k / Math.max(1, rings.length - 1);
    const v1 = (k + 1) / Math.max(1, rings.length - 1);
    const segMat = at(rings, k).mat ?? defaultMat;
    for (let i = 0; i < sides; i++) {
      const next = (i + 1) % sides;
      const u0 = i / sides;
      const u1 = (i + 1) / sides;
      tris.push(
        {
          a: s0 + i,
          b: s1 + i,
          c: s1 + next,
          uvA: [u0, v0],
          uvB: [u0, v1],
          uvC: [u1, v1],
          mat: segMat,
        },
        {
          a: s0 + i,
          b: s1 + next,
          c: s0 + next,
          uvA: [u0, v0],
          uvB: [u1, v1],
          uvC: [u1, v0],
          mat: segMat,
        },
      );
    }
  }
  emitSolid(acc, verts, tris);
}

function addTorusY(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: StarwellObservationSpireMaterialId,
): void {
  const verts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const a = (i / majorSegs) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let j = 0; j < minorSegs; j++) {
      const b = (j / minorSegs) * TAU;
      const r = majorR + Math.cos(b) * minorR;
      verts.push([cx + ca * r, cy + Math.sin(b) * minorR, cz + sa * r]);
    }
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const iNext = (i + 1) % majorSegs;
    const u0 = i / majorSegs;
    const u1 = (i + 1) / majorSegs;
    for (let j = 0; j < minorSegs; j++) {
      const jNext = (j + 1) % minorSegs;
      const v0 = j / minorSegs;
      const v1 = (j + 1) / minorSegs;
      const p00 = i * minorSegs + j;
      const p10 = iNext * minorSegs + j;
      const p11 = iNext * minorSegs + jNext;
      const p01 = i * minorSegs + jNext;
      tris.push(
        { a: p00, b: p10, c: p11, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat },
        { a: p00, b: p11, c: p01, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat },
      );
    }
  }
  emitSolid(acc, verts, tris);
}

/** Vertical closed torus in the XY plane (aperture facing +z/-z, symmetric across x = 0). */
function addVerticalTorusZ(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  depthScaleZ: number,
  majorSegs: number,
  minorSegs: number,
  mat: StarwellObservationSpireMaterialId,
): void {
  const verts: Vec3[] = [];
  const phase = Math.PI / majorSegs;
  for (let i = 0; i < majorSegs; i++) {
    const a = phase + (i / majorSegs) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let j = 0; j < minorSegs; j++) {
      const b = (j / minorSegs) * TAU;
      const r = majorR + Math.cos(b) * minorR;
      verts.push([cx + ca * r, cy + sa * r, cz + Math.sin(b) * minorR * depthScaleZ]);
    }
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const iNext = (i + 1) % majorSegs;
    const u0 = i / majorSegs;
    const u1 = (i + 1) / majorSegs;
    for (let j = 0; j < minorSegs; j++) {
      const jNext = (j + 1) % minorSegs;
      const v0 = j / minorSegs;
      const v1 = (j + 1) / minorSegs;
      const p00 = i * minorSegs + j;
      const p10 = iNext * minorSegs + j;
      const p11 = iNext * minorSegs + jNext;
      const p01 = i * minorSegs + jNext;
      tris.push(
        { a: p00, b: p10, c: p11, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat },
        { a: p00, b: p11, c: p01, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat },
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
  mat: StarwellObservationSpireMaterialId,
): void {
  const axis = sub3(p1, p0);
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len < 1e-5) return;
  const dir = scale3(axis, 1 / len);
  const ref: Vec3 = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize3(...cross3(dir, ref));
  const v = normalize3(...cross3(dir, u));

  const verts: Vec3[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    const off = add3(scale3(u, Math.cos(a) * r0), scale3(v, Math.sin(a) * r0));
    verts.push(add3(p0, off));
  }
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    const off = add3(scale3(u, Math.cos(a) * r1), scale3(v, Math.sin(a) * r1));
    verts.push(add3(p1, off));
  }
  const c0 = verts.length;
  verts.push(p0);
  const c1 = verts.length;
  verts.push(p1);

  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push(
      { a: i, b: next, c: sides + next, uvA: [u0, 0], uvB: [u1, 0], uvC: [u1, 1], mat },
      { a: i, b: sides + next, c: sides + i, uvA: [u0, 0], uvB: [u1, 1], uvC: [u0, 1], mat },
      { a: c0, b: next, c: i, uvA: [0.5, 0.5], uvB: [u1, 0], uvC: [u0, 0], mat },
      {
        a: c1,
        b: sides + i,
        c: sides + next,
        uvA: [0.5, 0.5],
        uvB: [u0, 1],
        uvC: [u1, 1],
        mat,
      },
    );
  }
  emitSolid(acc, verts, tris);
}

/**
 * Generate the deterministic M3 Starwell Observation Spire procedural 3D model.
 */
export function buildStarwellObservationSpireModel(): StarwellObservationSpireModel {
  const M = STARWELL_OBSERVATION_SPIRE_MATERIAL;
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  // 1. Stepped 3-tier octagonal basalt cavern-floor plinth grounded flush on y = 0.000 m
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 0.0, r: 4.55, mat: M.stone },
      { y: 0.44, r: 4.42, mat: M.stone },
      { y: 0.52, r: 4.02, mat: M.stone },
      { y: 0.96, r: 3.88, mat: M.secondary },
      { y: 1.04, r: 3.42, mat: M.stone },
      { y: 1.44, r: 3.26, mat: M.trim },
    ],
    M.stone,
    Math.PI / 16,
  );
  // 8 radial basalt cavern-buttress spurs around the base (exact x = 0 symmetry)
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addBox(acc, ca * 4.18, 0.36, sa * 4.18, 0.76, 0.72, 1.06, M.stone, -a);
    addBox(acc, ca * 3.62, 0.88, sa * 3.62, 0.52, 0.64, 0.82, M.trim, -a);
  }

  // Projecting `+z` stepped approach causeway & twin brass lantern posts (`maxZ > |minZ|`, z = +5.95 m)
  for (let s = 0; s < 5; s++) {
    const topY = 1.38 - s * 0.24;
    const stepW = 2.48 - s * 0.05;
    const stepZ = 3.88 + s * 0.44;
    addBox(acc, 0, topY * 0.5, stepZ, stepW, topY, 0.48, s % 2 === 0 ? M.stone : M.primary);
  }
  for (const side of [-1, 1] as const) {
    addLathe(
      acc,
      side * 1.48,
      5.76,
      10,
      [
        { y: 0.0, r: 0.32, mat: M.stone },
        { y: 1.38, r: 0.16, mat: M.trim },
        { y: 1.82, r: 0.19, mat: M.glass },
        { y: 2.08, r: 0.24, mat: M.metal },
        { y: 2.26, r: 0.05, mat: M.accent },
      ],
      M.trim,
    );
  }

  // 2. Tapered octagonal basalt-and-brass central plinth tower (`y = 1.40..6.45 m`)
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 1.4, r: 2.52, mat: M.primary },
      { y: 3.45, r: 2.12, mat: M.primary },
      { y: 3.68, r: 2.34, mat: M.trim },
      { y: 3.92, r: 2.02, mat: M.secondary },
      { y: 6.25, r: 1.66, mat: M.primary },
      { y: 6.55, r: 2.18, mat: M.secondary },
    ],
    M.primary,
    Math.PI / 16,
  );
  // 8 vertical external brass light-conduit ribs & cantilevered gallery diagonal corbel brackets
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      [ca * 2.56, 1.44, sa * 2.56],
      [ca * 1.74, 6.28, sa * 1.74],
      0.11,
      0.085,
      8,
      M.metal,
    );
    // Diagonal structural corbel bracket supporting the wide cantilevered viewing gallery
    addStrut(
      acc,
      [ca * 1.88, 4.45, sa * 1.88],
      [ca * 3.68, 6.48, sa * 3.68],
      0.15,
      0.12,
      8,
      M.secondary,
    );
  }

  // 3. Cantilevered circular viewing gallery (`y = 6.38..7.55 m`, radius 3.85 m)
  addLathe(
    acc,
    0,
    0,
    24,
    [
      { y: 6.38, r: 3.68, mat: M.secondary },
      { y: 6.62, r: 3.88, mat: M.primary },
      { y: 6.82, r: 3.82, mat: M.trim },
    ],
    M.primary,
  );
  // Translucent `glass` starwell observation deck skylight ring inset on gallery floor
  addLathe(
    acc,
    0,
    0,
    24,
    [
      { y: 6.8, r: 2.95, mat: M.glass },
      { y: 6.89, r: 2.95, mat: M.glass },
    ],
    M.glass,
  );
  // Gallery parapet handrail torus + 16 balustrade stanchions
  addTorusY(acc, 0, 7.48, 0, 3.74, 0.065, 28, 6, M.metal);
  addTorusY(acc, 0, 7.16, 0, 3.74, 0.04, 24, 6, M.trim);
  for (let i = 0; i < 16; i++) {
    const a = (i + 0.5) * (TAU / 16);
    addStrut(
      acc,
      [Math.cos(a) * 3.74, 6.8, Math.sin(a) * 3.74],
      [Math.cos(a) * 3.74, 7.52, Math.sin(a) * 3.74],
      0.045,
      0.045,
      6,
      M.trim,
    );
  }

  // 4. Vertical brass light-collector ring, inner glass lens ring & nadir prism (`y = 6.85..12.60 m`)
  // Central brass optical altar pedestal on gallery deck
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 6.86, r: 1.56, mat: M.secondary },
      { y: 7.36, r: 1.32, mat: M.primary },
      { y: 7.64, r: 1.12, mat: M.metal },
    ],
    M.primary,
  );
  const ringCy = 9.85;
  // Twin symmetric brass cradle arms gripping the vertical light-collector ring at `x = ±2.25 m`
  for (const side of [-1, 1] as const) {
    addStrut(acc, [side * 1.18, 7.45, 0], [side * 2.26, ringCy, 0], 0.16, 0.13, 10, M.trim);
    addBox(acc, side * 2.38, ringCy, 0, 0.42, 0.62, 0.58, M.metal);
    addBox(acc, side * 2.64, ringCy, 0, 0.18, 0.36, 0.36, M.accent);
  }
  // Outer vertical brass light-collector torus ring (`majorR = 2.15 m`) + inner translucent `glass` ring
  addVerticalTorusZ(acc, 0, ringCy, 0, 2.15, 0.22, 1.35, 32, 10, M.metal);
  addVerticalTorusZ(acc, 0, ringCy, 0, 1.84, 0.11, 1.15, 28, 8, M.glass);
  // 8 cardinal & diagonal optical calibration studs around the collector ring
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    addStrut(
      acc,
      [Math.cos(a) * 1.82, ringCy + Math.sin(a) * 1.82, 0],
      [Math.cos(a) * 1.48, ringCy + Math.sin(a) * 1.48, 0],
      0.06,
      0.025,
      8,
      M.accent,
    );
  }
  // Central suspended nadir crystal prism inside the collector ring (`y = 9.05..10.65 m`)
  addLathe(
    acc,
    0,
    0,
    12,
    [
      { y: 9.05, r: 0.04, mat: M.accent },
      { y: 9.55, r: 0.48, mat: M.glass },
      { y: 10.15, r: 0.48, mat: M.glass },
      { y: 10.65, r: 0.04, mat: M.accent },
    ],
    M.glass,
  );
  // Fine vertical suspension rods tying the nadir crystal prism to the collector ring top & bottom
  addStrut(acc, [0, 7.68, 0], [0, 9.08, 0], 0.035, 0.03, 8, M.metal);
  addStrut(acc, [0, 10.62, 0], [0, 11.98, 0], 0.03, 0.035, 8, M.metal);

  // 5. Zenith starwell calibration spire finial reaching exact y = 12.60 m
  addLathe(
    acc,
    0,
    0,
    12,
    [
      { y: 11.98, r: 0.32, mat: M.metal },
      { y: 12.18, r: 0.22, mat: M.trim },
      { y: 12.36, r: 0.14, mat: M.accent },
      { y: 12.6, r: 0.03, mat: M.accent },
    ],
    M.accent,
  );

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: STARWELL_OBSERVATION_SPIRE_MATERIALS,
  };
}
