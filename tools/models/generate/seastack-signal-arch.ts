// Procedural Seastack Signal Arch generator (`ModelKind = 'station'`).
//
// Coastal headland stone-arch signal tower pairing with `sea-stacks-v1`: a ~10.4 m wide x
// 14.4 m tall x 9.4 m deep maritime landmark straddling a wave-carved granite sea arch:
//   - Twin sea-battered granite piers (`x = ±3.45 m`) grounded flush on `y = 0.000 m` on flared
//     wave-breaker cutwater footings, bridged by a 9-voussoir stone arch span leaving an open
//     maritime passage beneath
//   - Elevated stone-and-trim arch bridge deck (`y = 6.20..7.00 m`) with twin flanking storm-signal
//     halyard masts (`x = ±3.45 m`), corner pilasters, and `+z` seaward approach stair & gallery
//   - Sculpted `+z` bronze parabolic foghorn bell mounted on an acoustic iron cradle projecting
//     seaward (`maxZ > |minZ|`), built as a closed double-walled flared acoustic horn with resonance
//     throat and pressure pipes
//   - Central octagonal coastal watch-tower drum topped by a translucent `glass` Fresnel beacon
//     cupola (28-sided glass drum + 24-sided glass crown dome + 8 radially offset bronze mullions),
//     internal prism core, and summit wind-vane finial reaching exact `y = 14.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   foghorn bell & seaward signal gallery facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const SEASTACK_SIGNAL_ARCH_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `SEASTACK_SIGNAL_ARCH_MATERIALS`. */
export const SEASTACK_SIGNAL_ARCH_MATERIAL = {
  /** Elevated bridge deck slabs, octagonal watch-tower drum walls, and flared gallery cornice. */
  primary: 0,
  /** Wet tide-line basalt collars, arch soffit lintels, machinery housing, and louver shutters. */
  secondary: 1,
  /** Internal Fresnel prism core, foghorn throat ring, mast beacons, and summit wind-vane finial. */
  accent: 2,
  /** Bronze parabolic foghorn bell, storm-signal halyard masts, cupola dome ribs, and acoustic pipes. */
  metal: 3,
  /** Pier corner pilasters, arch coping trim, handrail parapets, and radially offset lantern mullions. */
  trim: 4,
  /** Grounded granite sea-arch piers, wave-breaker cutwaters, 9-voussoir arch ring, and approach steps. */
  stone: 5,
  /** Translucent coastal beacon cupola glazing, glass skylight crown, and watch-room bay windows. */
  glass: 6,
} as const;

export type SeastackSignalArchMaterialId =
  (typeof SEASTACK_SIGNAL_ARCH_MATERIAL)[keyof typeof SEASTACK_SIGNAL_ARCH_MATERIAL];

/** Nominal bounding dimensions of the Seastack Signal Arch (metres). */
export const SEASTACK_SIGNAL_ARCH_SIZE = {
  widthM: 10.4,
  heightM: 14.4,
  depthM: 9.4,
} as const;

export interface SeastackSignalArchModel {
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
  readonly mat: SeastackSignalArchMaterialId;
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
  mat: SeastackSignalArchMaterialId,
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

/** Closed box rotated around Z axis (for stone arch voussoir blocks in the XY plane). */
function addBoxRotZ(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  rotZ: number,
  mat: SeastackSignalArchMaterialId,
): void {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const c = Math.cos(rotZ);
  const s = Math.sin(rotZ);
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
  const verts = local.map(([x, y, z]): Vec3 => [cx + x * c - y * s, cy + x * s + y * c, cz + z]);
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
  readonly mat?: SeastackSignalArchMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: SeastackSignalArchMaterialId,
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
    tris.push({
      a: botCenter,
      b: r0 + i,
      c: r0 + next,
      uvA: [0.5, 0.5],
      uvB: [u0, 0],
      uvC: [u1, 0],
      mat: botMat,
    });
    tris.push({
      a: topCenter,
      b: rLast + next,
      c: rLast + i,
      uvA: [0.5, 0.5],
      uvB: [u1, 1],
      uvC: [u0, 1],
      mat: topMat,
    });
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

/** Closed double-walled bronze parabolic foghorn bell aimed along `+z` (symmetric across x = 0). */
function addFoghornBell(
  acc: MeshAcc,
  cx: number,
  cy: number,
  throatZ: number,
  lengthZ: number,
  throatR: number,
  mouthR: number,
  wallThick: number,
  sides: number,
  steps: number,
  outerMat: SeastackSignalArchMaterialId,
  innerMat: SeastackSignalArchMaterialId,
): void {
  const rings: { z: number; r: number; mat: SeastackSignalArchMaterialId }[] = [];
  // Outer flared exponential horn contour from throat -> mouth
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const z = throatZ + lengthZ * t;
    const r = throatR + (mouthR - throatR) * (t * 0.25 + t * t * t * 0.75);
    rings.push({ z, r, mat: outerMat });
  }
  // Rolled acoustic mouth lip
  rings.push({ z: throatZ + lengthZ + 0.06, r: mouthR + 0.04, mat: outerMat });
  rings.push({ z: throatZ + lengthZ + 0.04, r: mouthR - wallThick, mat: innerMat });
  // Inner concave throat returning mouth -> back plate
  for (let k = steps - 1; k >= 0; k--) {
    const t = k / steps;
    const z = throatZ + 0.14 + (lengthZ - 0.14) * t;
    const outerR = throatR + (mouthR - throatR) * (t * 0.25 + t * t * t * 0.75);
    const r = Math.max(0.08, outerR - wallThick);
    rings.push({ z, r, mat: innerMat });
  }

  const verts: Vec3[] = [];
  const ringStarts: number[] = [];
  for (const ring of rings) {
    ringStarts.push(verts.length);
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * TAU;
      verts.push([cx + Math.cos(a) * ring.r, cy + Math.sin(a) * ring.r, ring.z]);
    }
  }
  const backHub = verts.length;
  verts.push([cx, cy, throatZ - 0.04]);
  const innerHub = verts.length;
  verts.push([cx, cy, throatZ + 0.16]);

  const tris: TriSpec[] = [];
  const firstStart = at(ringStarts, 0);
  const lastStart = at(ringStarts, rings.length - 1);
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push(
      {
        a: backHub,
        b: firstStart + i,
        c: firstStart + next,
        uvA: [0.5, 0.5],
        uvB: [u0, 0],
        uvC: [u1, 0],
        mat: outerMat,
      },
      {
        a: innerHub,
        b: lastStart + next,
        c: lastStart + i,
        uvA: [0.5, 0.5],
        uvB: [u1, 1],
        uvC: [u0, 1],
        mat: innerMat,
      },
    );
  }
  for (let k = 0; k < rings.length - 1; k++) {
    const s0 = at(ringStarts, k);
    const s1 = at(ringStarts, k + 1);
    const v0 = k / (rings.length - 1);
    const v1 = (k + 1) / (rings.length - 1);
    const segMat = at(rings, k).mat;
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

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: SeastackSignalArchMaterialId,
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

function addTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: SeastackSignalArchMaterialId,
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

/**
 * Generate the deterministic Seastack Signal Arch procedural 3D model.
 */
export function buildSeastackSignalArchModel(): SeastackSignalArchModel {
  const M = SEASTACK_SIGNAL_ARCH_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // 1. Twin sea-battered granite piers grounded flush on y = 0.000 m (x = ±3.45 m)
  // Leaves a clear ~4.1 m wide x ~5.3 m tall sea-arch passage beneath the span
  for (const side of [-1, 1] as const) {
    const px = side * 3.45;
    // Stepped wave-breaker granite base & wet basalt tide-line collar
    addLathe(
      acc,
      px,
      0,
      18,
      [
        { y: 0.0, r: 1.72, mat: M.stone },
        { y: 0.85, r: 1.54, mat: M.stone },
        { y: 1.48, r: 1.38, mat: M.secondary },
        { y: 2.15, r: 1.32, mat: M.secondary },
        { y: 2.35, r: 1.24, mat: M.stone },
        { y: 6.18, r: 1.08, mat: M.stone },
        { y: 6.48, r: 1.28, mat: M.trim },
      ],
      M.stone,
      Math.PI / 18,
    );
    // Heavy bronze tide-line reinforcement collar & upper mooring ring on each granite pier
    addTorus(acc, px, 2.25, 0, 1.34, 0.075, 18, 6, M.metal);
    addTorus(acc, px, 5.65, 0, 1.18, 0.065, 18, 6, M.trim);
    // Projecting seaward (+z) & leeward (-z) triangular cutwater prows grounded at y = 0
    addBox(acc, px, 1.32, 1.56, 1.12, 2.64, 1.08, M.stone, Math.PI / 4);
    addBox(acc, px, 1.18, -1.48, 1.06, 2.36, 0.98, M.stone, Math.PI / 4);
    // 4 vertical corner pilasters bracing each granite pier
    for (const [dx, dz] of [
      [-0.92, 0.92],
      [0.92, 0.92],
      [-0.92, -0.92],
      [0.92, -0.92],
    ] as const) {
      addBox(acc, px + dx, 4.18, dz, 0.34, 4.12, 0.34, M.trim);
    }

    // Flanking storm-signal halyard mast atop each pier (x = ±3.45 m, y = 6.95..11.15 m)
    addLathe(
      acc,
      px,
      0,
      10,
      [
        { y: 6.86, r: 0.36, mat: M.secondary },
        { y: 7.25, r: 0.24, mat: M.metal },
        { y: 10.65, r: 0.1, mat: M.metal },
        { y: 11.15, r: 0.04, mat: M.accent },
      ],
      M.metal,
    );
    // Signal yardarm crosstree + hanging bronze storm-cone marker
    addStrut(acc, [px - 0.85, 9.65, 0], [px + 0.85, 9.65, 0], 0.045, 0.045, 6, M.metal);
    addStrut(acc, [px, 9.55, -0.52], [px, 9.55, 0.52], 0.04, 0.04, 6, M.trim);
    addLathe(
      acc,
      px + side * 0.72,
      0,
      8,
      [
        { y: 9.05, r: 0.16, mat: M.accent },
        { y: 9.48, r: 0.04, mat: M.accent },
      ],
      M.accent,
    );
  }

  // 2. 9-voussoir segmented granite sea-arch spanning x = -2.45 .. +2.45 m (arch crown at y = 5.65 m)
  const archCenterY = 3.15;
  const archR = 2.48;
  for (let i = 0; i < 9; i++) {
    // Angles from 16 deg to 164 deg (symmetric across x = 0, i = 4 is vertical keystone at 90 deg)
    const deg = 16 + i * 18.5;
    const rad = (deg * Math.PI) / 180;
    const vx = Math.cos(rad) * archR;
    const vy = archCenterY + Math.sin(rad) * archR;
    const isKeystone = i === 4;
    const blockH = isKeystone ? 0.96 : 0.78;
    const blockW = isKeystone ? 0.82 : 0.88;
    const blockD = isKeystone ? 2.52 : 2.34;
    addBoxRotZ(
      acc,
      vx,
      vy,
      0,
      blockW,
      blockH,
      blockD,
      rad - Math.PI / 2,
      isKeystone ? M.trim : M.stone,
    );
  }
  // Spandrel infill walls locking the stone arch into the horizontal bridge deck
  for (const side of [-1, 1] as const) {
    addBox(acc, side * 1.98, 5.72, 0, 1.48, 1.04, 2.12, M.stone);
    addBox(acc, side * 1.05, 6.02, 0, 0.96, 0.56, 2.08, M.secondary);
  }

  // 3. Elevated stone-and-trim arch bridge deck (y = 6.24..6.98 m) + parapet balustrades
  addBox(acc, 0, 6.46, 0, 9.25, 0.44, 3.18, M.primary);
  addBox(acc, 0, 6.82, 0, 9.52, 0.28, 3.44, M.trim);
  // Front (+z) & back (-z) crenellated sea-wall parapets
  for (const zSide of [-1, 1] as const) {
    addBox(acc, 0, 7.26, zSide * 1.56, 9.18, 0.62, 0.24, M.stone);
    for (let p = -4; p <= 4; p++) {
      if (zSide === 1 && Math.abs(p) <= 1) continue; // open front center for foghorn gallery
      addBox(acc, p * 1.04, 7.66, zSide * 1.56, 0.34, 0.28, 0.32, M.trim);
    }
  }

  // Projecting `+z` cantilevered foghorn gallery & headland masonry pier base (`maxZ > |minZ|`)
  addBox(acc, 0, 6.54, 2.38, 3.12, 0.52, 1.88, M.primary);
  addBox(acc, 0, 6.86, 2.48, 3.36, 0.22, 2.02, M.trim);
  // Twin diagonal granite corbel brackets supporting the cantilevered foghorn deck
  for (const side of [-1, 1] as const) {
    addStrut(acc, [side * 1.18, 5.45, 1.15], [side * 1.18, 6.45, 3.12], 0.18, 0.16, 8, M.stone);
    addBox(acc, side * 1.56, 7.32, 2.42, 0.2, 0.72, 1.86, M.trim);
  }

  // 4. Bronze parabolic foghorn bell mounted on acoustic iron cradle projecting seaward (+z)
  // Acoustic compressor tank + cradle frame on the cantilevered gallery
  addBox(acc, 0, 7.36, 2.02, 1.48, 0.76, 1.16, M.secondary);
  for (const side of [-1, 1] as const) {
    addStrut(acc, [side * 0.56, 7.12, 2.55], [side * 0.42, 8.05, 2.75], 0.08, 0.07, 8, M.metal);
    // Curved pressure feed pipes
    addStrut(acc, [side * 0.48, 7.68, 1.95], [side * 0.24, 8.12, 2.56], 0.06, 0.055, 8, M.metal);
  }
  // Double-walled flared bronze parabolic foghorn bell aiming along +z (reaching z = +4.92 m!)
  addFoghornBell(acc, 0, 8.12, 2.42, 2.44, 0.24, 0.94, 0.08, 24, 5, M.metal, M.accent);
  // Decorative acoustic throat collar ring & resonance pressure rings
  addTorus(acc, 0, 8.12, 2.46, 0.28, 0.055, 18, 6, M.accent);

  // 5. Central octagonal coastal watch-tower drum (y = 6.94..10.46 m)
  addLathe(
    acc,
    0,
    -0.08,
    24,
    [
      { y: 6.94, r: 2.02, mat: M.stone },
      { y: 7.45, r: 1.92, mat: M.primary },
      { y: 9.76, r: 1.78, mat: M.primary },
      { y: 10.12, r: 2.06, mat: M.trim },
      { y: 10.46, r: 1.98, mat: M.primary },
    ],
    M.primary,
    Math.PI / 24,
  );
  // 8 vertical structural ribs + watch-room windows facing +z and -z
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      [ca * 1.96, 7.05, -0.08 + sa * 1.96],
      [ca * 1.84, 10.08, -0.08 + sa * 1.84],
      0.11,
      0.095,
      6,
      M.trim,
    );
  }
  // Watch-room arched bay windows & storm-shutter frames on +z and -z faces
  for (const zDir of [-1, 1] as const) {
    addBox(acc, 0, 8.95, -0.08 + zDir * 1.88, 0.96, 1.06, 0.16, M.secondary);
    addBox(acc, 0, 8.95, -0.08 + zDir * 1.94, 0.72, 0.84, 0.1, M.glass);
  }

  // Lantern gallery parapet ring & handrail stanchions
  const towZ = -0.08;
  addTorus(acc, 0, 10.92, towZ, 1.94, 0.05, 24, 6, M.metal);
  addTorus(acc, 0, 10.68, towZ, 1.94, 0.035, 20, 6, M.trim);
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    addStrut(
      acc,
      [Math.cos(a) * 1.94, 10.42, towZ + Math.sin(a) * 1.94],
      [Math.cos(a) * 1.94, 10.96, towZ + Math.sin(a) * 1.94],
      0.04,
      0.04,
      8,
      M.trim,
    );
  }

  // 6. Translucent `glass` coastal beacon cupola (y = 10.44..13.28 m)
  // Base lantern pedestal
  addLathe(
    acc,
    0,
    towZ,
    24,
    [
      { y: 10.42, r: 1.56, mat: M.secondary },
      { y: 10.74, r: 1.46, mat: M.trim },
    ],
    M.trim,
  );
  // 28-sided translucent Fresnel beacon glass drum
  addLathe(
    acc,
    0,
    towZ,
    28,
    [
      { y: 10.7, r: 1.32, mat: M.glass },
      { y: 12.12, r: 1.32, mat: M.glass },
    ],
    M.glass,
  );
  // Internal glowing Fresnel rotating prism core inside the glass drum
  addLathe(
    acc,
    0,
    towZ,
    18,
    [
      { y: 10.78, r: 0.42, mat: M.metal },
      { y: 11.12, r: 0.64, mat: M.accent },
      { y: 11.58, r: 0.64, mat: M.accent },
      { y: 11.92, r: 0.36, mat: M.metal },
    ],
    M.accent,
  );
  // 8 radially offset bronze lantern mullions (r = 1.42 -> zero shared verts with glass!)
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    addStrut(
      acc,
      [Math.cos(a) * 1.41, 10.68, towZ + Math.sin(a) * 1.41],
      [Math.cos(a) * 1.41, 12.18, towZ + Math.sin(a) * 1.41],
      0.048,
      0.048,
      8,
      M.trim,
    );
    // Angled cupola roof ribs bracing the skylight crown
    addStrut(
      acc,
      [Math.cos(a) * 1.4, 12.16, towZ + Math.sin(a) * 1.4],
      [Math.cos(a) * 0.58, 13.18, towZ + Math.sin(a) * 0.58],
      0.044,
      0.036,
      8,
      M.metal,
    );
  }
  // Upper lantern eave torus + translucent glass skylight crown + copper storm dome
  addTorus(acc, 0, 12.16, towZ, 1.42, 0.085, 24, 6, M.metal);
  addLathe(
    acc,
    0,
    towZ,
    24,
    [
      { y: 12.14, r: 1.3, mat: M.glass },
      { y: 12.64, r: 1.02, mat: M.glass },
      { y: 12.74, r: 1.08, mat: M.metal },
      { y: 13.18, r: 0.54, mat: M.metal },
      { y: 13.48, r: 0.18, mat: M.trim },
    ],
    M.metal,
  );

  // 7. Summit copper lightning-rod & wind-vane finial reaching exact y = 14.40 m
  addLathe(
    acc,
    0,
    towZ,
    10,
    [
      { y: 13.42, r: 0.12, mat: M.metal },
      { y: 13.78, r: 0.18, mat: M.accent },
      { y: 13.98, r: 0.08, mat: M.metal },
      { y: 14.4, r: 0.025, mat: M.accent },
    ],
    M.accent,
  );
  // Cardinal compass wind-vane crossbars (symmetric across x = 0)
  addStrut(acc, [-0.52, 13.96, towZ], [0.52, 13.96, towZ], 0.025, 0.025, 6, M.accent);
  addStrut(acc, [0, 13.96, towZ - 0.52], [0, 13.96, towZ + 0.52], 0.025, 0.025, 6, M.accent);

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: SEASTACK_SIGNAL_ARCH_MATERIALS,
  };
}
