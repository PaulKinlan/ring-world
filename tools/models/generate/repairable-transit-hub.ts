// Procedural Repairable Transit Hub generator (`ModelKind = 'station'`).
//
// M5/M4 Repairable Under-Floor & Rim-Wall Transit Hub station: a ~11.6 m wide x 13.8 m tall x
// 11.2 m deep inter-regional transit interchange & field-repair depot:
//   - Stepped granite-and-concrete concourse platform grounded flush on `y = 0.000 m` with a
//     projecting `+z` 5-step passenger boarding ramp & twin route-indicator totems (`maxZ > |minZ|`)
//   - Twin symmetric arched tubular transit portal bays (`x = ±3.85 m`) with ribbed alloy tunnel
//     collars & docking status beacons where under-floor/rim pods enter and recharge
//   - Central vaulted translucent `glass` passenger concourse dome (`y = 1.32..7.85 m`) framed by
//     8 radially offset external bronze structural ribs & upper clerestory collar
//   - Rear overhead repair gantry crane (`z = -2.65 m`) with twin A-frame hoist pylons, bridge
//     trolley beam, and suspended coupling grapple for repairing damaged station modules
//   - Twin angled solar-capacitor recharge wings and central transit-network relay beacon spire
//     reaching exact `y = 13.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   passenger boarding ramp & concourse entrance facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const REPAIRABLE_TRANSIT_HUB_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `REPAIRABLE_TRANSIT_HUB_MATERIALS`. */
export const REPAIRABLE_TRANSIT_HUB_MATERIAL = {
  /** Concourse apron cladding, transit portal housings, and upper relay dome armor. */
  primary: 0,
  /** Recessed docking bay channels, repair crane counterweight drums, and soffit collars. */
  secondary: 1,
  /** Docking bay status rings, route totem displays, hoist grapple light, and summit relay strobe. */
  accent: 2,
  /** Arched tunnel portal tori, rear repair gantry crane A-frames, trolley beam, and relay mast. */
  metal: 3,
  /** Radially offset concourse ribs, boarding ramp balustrades, and solar wing frame rails. */
  trim: 4,
  /** Grounded concourse foundation plinth, boarding steps, and repair crane anchor footings. */
  stone: 5,
  /** Central vaulted translucent passenger concourse dome and twin solar-capacitor panel glazing. */
  glass: 6,
} as const;

export type RepairableTransitHubMaterialId =
  (typeof REPAIRABLE_TRANSIT_HUB_MATERIAL)[keyof typeof REPAIRABLE_TRANSIT_HUB_MATERIAL];

/** Nominal bounding dimensions of the Repairable Transit Hub (metres). */
export const REPAIRABLE_TRANSIT_HUB_SIZE = {
  widthM: 11.6,
  heightM: 13.8,
  depthM: 11.2,
} as const;

export interface RepairableTransitHubModel {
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
  readonly mat: RepairableTransitHubMaterialId;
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
  mat: RepairableTransitHubMaterialId,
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

function addBoxRotZ(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  rotZ: number,
  mat: RepairableTransitHubMaterialId,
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
  readonly mat?: RepairableTransitHubMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: RepairableTransitHubMaterialId,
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

/** Torus lying in the YZ plane (portal opening facing +/-X for transverse transit tube bays). */
function addPortalTorusX(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  widthScaleX: number,
  majorSegs: number,
  minorSegs: number,
  mat: RepairableTransitHubMaterialId,
): void {
  const verts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const a = (i / majorSegs) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let j = 0; j < minorSegs; j++) {
      const b = (j / minorSegs) * TAU;
      const r = majorR + Math.cos(b) * minorR;
      const x = cx + Math.sin(b) * minorR * widthScaleX;
      verts.push([x, cy + sa * r, cz + ca * r]);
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

function addTorusY(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: RepairableTransitHubMaterialId,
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

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: RepairableTransitHubMaterialId,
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
 * Generate the deterministic Repairable Transit Hub procedural 3D model.
 */
export function buildRepairableTransitHubModel(): RepairableTransitHubModel {
  const M = REPAIRABLE_TRANSIT_HUB_MATERIAL;
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  // 1. Grounded stepped granite-and-concrete concourse platform (y = 0.000..1.36 m)
  addBox(acc, 0, 0.34, 0, 11.4, 0.68, 7.6, M.stone);
  addBox(acc, 0, 0.88, 0, 10.6, 0.44, 6.8, M.secondary);
  addBox(acc, 0, 1.24, 0, 9.8, 0.32, 6.1, M.primary);

  // Projecting `+z` passenger boarding ramp, 5 steps & twin route-indicator totems (`maxZ > |minZ|`)
  addBox(acc, 0, 0.62, 4.12, 4.38, 1.24, 1.88, M.stone);
  for (let s = 0; s < 5; s++) {
    const topY = 1.18 - s * 0.21;
    const stepW = 3.42 - s * 0.06;
    const stepZ = 5.14 + s * 0.38;
    addBox(acc, 0, topY * 0.5, stepZ, stepW, topY, 0.42, s % 2 === 0 ? M.stone : M.primary);
  }
  for (const side of [-1, 1] as const) {
    // Route-indicator boarding totem grounded flush on y = 0 at z = +6.55 m
    addBox(acc, side * 1.98, 1.15, 6.55, 0.54, 2.3, 0.48, M.stone);
    addBox(acc, side * 1.98, 2.52, 6.55, 0.48, 0.56, 0.38, M.primary);
    addBox(acc, side * 1.98, 2.52, 6.76, 0.32, 0.36, 0.08, M.accent);
    // Boarding ramp handrails
    addStrut(acc, [side * 1.88, 2.04, 4.68], [side * 1.88, 1.06, 6.42], 0.05, 0.05, 6, M.trim);
  }

  // 2. Twin mirror-symmetric tubular transit portal docking bays (`x = ±4.35 m`, opening along ±X)
  for (const side of [-1, 1] as const) {
    const bx = side * 4.35;
    // Recessed dark docking cradle housing
    addBox(acc, bx, 2.72, 0.25, 2.28, 2.86, 3.82, M.secondary);
    addBox(acc, bx, 4.24, 0.25, 2.48, 0.34, 4.02, M.primary);
    // Double concentric ribbed metal transit-tube portal collar tori + glowing status ring
    addPortalTorusX(acc, side * 5.22, 3.05, 0.25, 1.48, 0.24, 1.25, 24, 8, M.metal);
    addPortalTorusX(acc, side * 4.55, 3.05, 0.25, 1.54, 0.16, 1.1, 24, 6, M.trim);
    addPortalTorusX(acc, side * 5.56, 3.05, 0.25, 1.38, 0.08, 0.9, 24, 6, M.accent);

    // Angled solar-capacitor recharge wing perched atop each transit portal bay
    addBoxRotZ(acc, side * 4.45, 5.42, 0.25, 2.85, 0.14, 2.95, -side * 0.24, M.trim);
    addBoxRotZ(acc, side * 4.48, 5.52, 0.25, 2.56, 0.08, 2.64, -side * 0.24, M.glass);
    addStrut(acc, [side * 4.25, 4.35, -0.65], [side * 4.45, 5.38, -0.65], 0.12, 0.1, 8, M.metal);
    addStrut(acc, [side * 4.25, 4.35, 1.15], [side * 4.45, 5.38, 1.15], 0.12, 0.1, 8, M.metal);
  }

  // 3. Central vaulted translucent `glass` passenger concourse dome (`x = 0, z = +0.25 m`)
  const hubZ = 0.25;
  // Concourse base drum & boarding colonnade collar
  addLathe(
    acc,
    0,
    hubZ,
    24,
    [
      { y: 1.32, r: 3.18, mat: M.primary },
      { y: 2.48, r: 3.08, mat: M.primary },
      { y: 2.74, r: 3.24, mat: M.trim },
    ],
    M.primary,
    Math.PI / 24,
  );
  // Panoramic 24-sided translucent `glass` concourse drum + hemispherical skylight vault
  addLathe(
    acc,
    0,
    hubZ,
    24,
    [
      { y: 2.7, r: 2.92, mat: M.glass },
      { y: 4.55, r: 2.92, mat: M.glass },
      { y: 5.52, r: 2.66, mat: M.glass },
      { y: 6.45, r: 2.12, mat: M.glass },
      { y: 7.22, r: 1.36, mat: M.glass },
      { y: 7.64, r: 0.72, mat: M.glass },
    ],
    M.glass,
  );
  // Equatorial bronze reinforcement torus + upper clerestory collar torus
  addTorusY(acc, 0, 4.58, hubZ, 3.02, 0.12, 28, 8, M.metal);
  addTorusY(acc, 0, 7.24, hubZ, 1.44, 0.09, 24, 6, M.trim);
  // 8 radially offset external structural dome ribs (r = 3.04 -> zero shared verts with glass!)
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      [ca * 3.06, 2.68, hubZ + sa * 3.06],
      [ca * 3.06, 4.62, hubZ + sa * 3.06],
      0.085,
      0.08,
      8,
      M.trim,
    );
    addStrut(
      acc,
      [ca * 3.04, 4.62, hubZ + sa * 3.04],
      [ca * 1.42, 7.26, hubZ + sa * 1.42],
      0.075,
      0.06,
      8,
      M.metal,
    );
  }

  // 4. Rear overhead repair gantry crane & spare-part hoist (`z = -2.85 m`, grounded on y = 0)
  const craneZ = -2.85;
  for (const side of [-1, 1] as const) {
    // Grounded crane footing pier
    addBox(acc, side * 3.45, 0.44, craneZ, 1.24, 0.88, 1.62, M.stone);
    // A-frame hoist tower legs rising to y = 9.45 m
    addStrut(
      acc,
      [side * 3.82, 0.84, craneZ - 0.56],
      [side * 3.22, 9.45, craneZ],
      0.16,
      0.12,
      8,
      M.metal,
    );
    addStrut(
      acc,
      [side * 3.82, 0.84, craneZ + 0.56],
      [side * 3.22, 9.45, craneZ],
      0.16,
      0.12,
      8,
      M.metal,
    );
    addStrut(acc, [side * 3.06, 0.84, craneZ], [side * 3.22, 9.45, craneZ], 0.15, 0.12, 8, M.trim);
    // Counterweight drum on lower crane flank
    addBox(acc, side * 3.85, 2.35, craneZ, 0.72, 0.86, 0.92, M.secondary);
  }
  // Overhead horizontal hoist bridge girder + central repair trolley & suspended grapple
  addBox(acc, 0, 9.52, craneZ, 7.42, 0.48, 0.74, M.metal);
  addBox(acc, 0, 9.86, craneZ, 7.64, 0.16, 0.86, M.trim);
  addBox(acc, 0, 9.18, craneZ, 1.12, 0.42, 0.94, M.secondary);
  // Suspended repair grapple cable + coupling ring + accent repair beacon
  addStrut(acc, [0, 8.98, craneZ], [0, 7.45, craneZ], 0.045, 0.045, 8, M.metal);
  addTorusY(acc, 0, 7.36, craneZ, 0.36, 0.065, 16, 6, M.accent);

  // 5. Central transit-network relay crown & summit beacon spire reaching exact y = 13.80 m
  addLathe(
    acc,
    0,
    hubZ,
    18,
    [
      { y: 7.58, r: 0.96, mat: M.primary },
      { y: 8.18, r: 0.78, mat: M.trim },
      { y: 8.62, r: 0.44, mat: M.metal },
      { y: 12.15, r: 0.22, mat: M.metal },
      { y: 13.15, r: 0.14, mat: M.trim },
      { y: 13.48, r: 0.22, mat: M.accent },
      { y: 13.8, r: 0.035, mat: M.accent },
    ],
    M.metal,
  );
  // Dual transit-network telemetry halo rings around the relay mast
  addTorusY(acc, 0, 10.65, hubZ, 1.05, 0.055, 22, 6, M.metal);
  addTorusY(acc, 0, 12.15, hubZ, 0.68, 0.045, 18, 6, M.accent);
  // 4 radial struts holding the lower telemetry halo (starting at r >= 0.26 -> zero shared verts)
  for (let i = 0; i < 4; i++) {
    const a = (i + 0.5) * (TAU / 4);
    addStrut(
      acc,
      [Math.cos(a) * 0.26, 10.65, hubZ + Math.sin(a) * 0.26],
      [Math.cos(a) * 1.02, 10.65, hubZ + Math.sin(a) * 1.02],
      0.03,
      0.028,
      6,
      M.trim,
    );
  }

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: REPAIRABLE_TRANSIT_HUB_MATERIALS,
  };
}
