// Procedural M4 Maglev Transit Car generator (`ModelKind = 'craft'`).
//
// M4 Under-Floor Tube & Rim-Wall Pressurized Panoramic Maglev Coach: a ~4.3 m wide x 3.6 m tall x
// 12.4 m long high-speed inter-regional observation transit coach:
//   - Under-slung articulated front & rear electromagnetic levitation bogie skirts grounded on
//     ceramic-composite emergency brake skids (`min.y === 0`), fitted with twin rows of bronze
//     linear-induction levitation torus coils
//   - Pressurized aerodynamic coach fuselage with a chamfered `+z` bullet nose fairing (`maxZ > |minZ|`),
//     sloped panoramic observation windshield, recessed port/starboard observation window bays with
//     radially offset external mullions, and an arched translucent `glass` skylight clerestory
//   - Aft pressurized inter-car bellows coupler ring & stern beacon cluster (`z = -5.60 m`)
//   - Dorsal dual-busbar electromagnetic collector rail on ceramic insulator pylons with swept
//     collector stabilizer fins reaching exact `y = 3.60 m`
//
// Core model frame: +y up, +z nose, base at y=0. CCW closed solids, province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const MAGLEV_TRANSIT_CAR_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `MAGLEV_TRANSIT_CAR_MATERIALS`. */
export const MAGLEV_TRANSIT_CAR_MATERIAL = {
  /** Aerodynamic pressurized coach fuselage cladding, chamfered nose shell, and roof fairing. */
  primary: 0,
  /** Under-slung aerodynamic bogie skirts, recessed window sill bands, and aft bellows diaphragm. */
  secondary: 1,
  /** Twin nose lidar headlights, flank transit-line speed stripes, and stern tail beacons. */
  accent: 2,
  /** Linear-induction levitation coil tori, dorsal power collector busbars, and nose coupler. */
  metal: 3,
  /** Radially offset panoramic window mullions, roof clerestory ribs, and nose trim chines. */
  trim: 4,
  /** Grounded ceramic emergency-brake skids (`min.y === 0`) and dorsal collector insulator bases. */
  stone: 5,
  /** Panoramic side observation bays, sloped forward cab windshield, and dorsal skylight vault. */
  glass: 6,
} as const;

export type MaglevTransitCarMaterialId =
  (typeof MAGLEV_TRANSIT_CAR_MATERIAL)[keyof typeof MAGLEV_TRANSIT_CAR_MATERIAL];

/** Nominal bounding dimensions of the Maglev Transit Car (metres). */
export const MAGLEV_TRANSIT_CAR_SIZE = {
  widthM: 4.3,
  heightM: 3.6,
  depthM: 12.4,
} as const;

export interface MaglevTransitCarModel {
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
  readonly mat: MaglevTransitCarMaterialId;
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
  mat: MaglevTransitCarMaterialId,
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

interface ZLoftRing {
  readonly z: number;
  readonly cy: number;
  readonly rx: number;
  readonly ryTop: number;
  readonly ryBot: number;
  readonly mat?: MaglevTransitCarMaterialId;
}

/** Closed lofted aerodynamic coach shell along the Z axis (rounded octagonal cross-section). */
function addCoachLoft(
  acc: MeshAcc,
  cx: number,
  sides: number,
  rings: readonly ZLoftRing[],
  defaultMat: MaglevTransitCarMaterialId,
): void {
  const verts: Vec3[] = [];
  const ringStarts: number[] = [];
  for (const ring of rings) {
    ringStarts.push(verts.length);
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // Slight superellipse squaring for sleek pressurized rail-coach walls
      const sx = Math.sign(ca) * Math.abs(ca) ** 0.78;
      const sy = Math.sign(sa) * Math.abs(sa) ** 0.82;
      const ry = sa >= 0 ? ring.ryTop : ring.ryBot;
      verts.push([cx + sx * ring.rx, ring.cy + sy * ry, ring.z]);
    }
  }
  const first = at(rings, 0);
  const last = at(rings, rings.length - 1);
  const c0 = verts.length;
  verts.push([cx, first.cy, first.z]);
  const c1 = verts.length;
  verts.push([cx, last.cy, last.z]);

  const tris: TriSpec[] = [];
  const sFirst = at(ringStarts, 0);
  const sLast = at(ringStarts, rings.length - 1);
  const mFirst = first.mat ?? defaultMat;
  const mLast = last.mat ?? defaultMat;
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push(
      {
        a: c0,
        b: sFirst + i,
        c: sFirst + next,
        uvA: [0.5, 0.5],
        uvB: [u0, 0],
        uvC: [u1, 0],
        mat: mFirst,
      },
      {
        a: c1,
        b: sLast + next,
        c: sLast + i,
        uvA: [0.5, 0.5],
        uvB: [u1, 1],
        uvC: [u0, 1],
        mat: mLast,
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
  mat: MaglevTransitCarMaterialId,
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

function addTorusZ(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: MaglevTransitCarMaterialId,
): void {
  const verts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const a = (i / majorSegs) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let j = 0; j < minorSegs; j++) {
      const b = (j / minorSegs) * TAU;
      const r = majorR + Math.cos(b) * minorR;
      verts.push([cx + ca * r, cy + sa * r, cz + Math.sin(b) * minorR]);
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
  mat: MaglevTransitCarMaterialId,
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
 * Generate the deterministic M4 Maglev Transit Car procedural 3D model.
 */
export function buildMaglevTransitCarModel(): MaglevTransitCarModel {
  const M = MAGLEV_TRANSIT_CAR_MATERIAL;
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  // 1. Under-slung maglev bogie skirts, grounded emergency brake pads (min.y === 0) & levitation coils
  for (const bz of [-3.35, 3.15] as const) {
    // Central articulated maglev chassis beam
    addBox(acc, 0, 0.56, bz, 2.36, 0.44, 3.05, M.secondary);
    for (const side of [-1, 1] as const) {
      // Grounded ceramic-composite emergency landing skid pad flush at y = 0.000 m
      addBox(acc, side * 1.18, 0.09, bz, 0.44, 0.18, 2.55, M.stone);
      // Aerodynamic outer bogie skirt fairing
      addBox(acc, side * 1.62, 0.62, bz, 0.34, 0.56, 3.24, M.secondary);
      addBox(acc, side * 1.78, 0.52, bz, 0.1, 0.18, 2.86, M.trim);
      // 3 bronze horizontal linear-induction levitation coil tori per bogie flank
      for (const dz of [-0.92, 0, 0.92] as const) {
        addTorusY(acc, side * 1.18, 0.28, bz + dz, 0.34, 0.068, 18, 6, M.metal);
      }
    }
  }
  // Central underbelly aerodynamic keel fairing bridging front & rear bogies
  addBox(acc, 0, 0.68, -0.1, 2.68, 0.42, 4.15, M.secondary);

  // 2. Pressurized aerodynamic coach hull with chamfered `+z` bullet nose (`z = -5.45 .. +6.85 m`)
  addCoachLoft(
    acc,
    0,
    24,
    [
      { z: -5.45, cy: 1.88, rx: 1.56, ryTop: 1.06, ryBot: 0.96, mat: M.secondary },
      { z: -4.95, cy: 1.92, rx: 1.78, ryTop: 1.16, ryBot: 1.04, mat: M.primary },
      { z: 3.15, cy: 1.92, rx: 1.82, ryTop: 1.18, ryBot: 1.04, mat: M.primary },
      { z: 4.55, cy: 1.76, rx: 1.62, ryTop: 0.96, ryBot: 0.88, mat: M.primary },
      { z: 5.75, cy: 1.48, rx: 1.12, ryTop: 0.56, ryBot: 0.54, mat: M.primary },
      { z: 6.45, cy: 1.24, rx: 0.62, ryTop: 0.28, ryBot: 0.28, mat: M.trim },
      { z: 6.85, cy: 1.12, rx: 0.24, ryTop: 0.12, ryBot: 0.12, mat: M.metal },
    ],
    M.primary,
  );

  // Aft pressurized inter-car bellows coupler torus & stern beacon bar (`z = -5.58 m`)
  addTorusZ(acc, 0, 1.9, -5.54, 1.18, 0.16, 24, 8, M.secondary);
  addTorusZ(acc, 0, 1.9, -5.62, 1.04, 0.08, 22, 6, M.metal);
  for (const side of [-1, 1] as const) {
    addBox(acc, side * 1.38, 2.18, -5.46, 0.24, 0.42, 0.12, M.accent);
    // Forward twin recessed lidar headlight strips + side transit accent speed stripes
    addBox(acc, side * 0.72, 1.42, 6.08, 0.36, 0.14, 0.38, M.accent, -side * 0.36);
    addBox(acc, side * 1.84, 1.36, -0.8, 0.08, 0.12, 7.65, M.accent);
  }

  // 3. Panoramic translucent `glass` side observation bays + sloped cab windshield + roof skylight
  // Port & starboard curved panoramic observation glazing bands (`z = -4.35 .. +2.95 m`)
  for (const side of [-1, 1] as const) {
    addBox(acc, side * 1.78, 2.08, -0.7, 0.14, 0.96, 7.35, M.glass);
    // Upper & lower recessed window trim frame rails
    addBox(acc, side * 1.82, 2.6, -0.7, 0.16, 0.12, 7.55, M.trim);
    addBox(acc, side * 1.82, 1.56, -0.7, 0.16, 0.12, 7.55, M.trim);
    // Paired pressure doors at z=-2.44. The step meets the portal curb at
    // y=1.28 with the skids on the .62 m rail; the lintel carries a line lamp.
    addBox(acc, side * 1.8, 0.61, -2.44, 0.7, 0.1, 1.74, M.metal);
    addBox(acc, side * 1.81, 1.71, -2.44, 0.24, 2.11, 1.7, M.secondary);
    addBox(acc, side * 1.92, 2.8, -2.44, 0.2, 0.12, 1.65, M.accent);
    for (const leaf of [-1, 1]) {
      const z = -2.44 + leaf * 0.4;
      addBox(acc, side * 1.94, 1.7, z, 0.08, 2.03, 0.75, M.primary);
      addBox(acc, side * 1.99, 2.13, z, 0.04, 0.84, 0.54, M.glass);
      addBox(acc, side * 2.02, 1.58, z - leaf * 0.28, 0.06, 0.54, 0.05, M.metal);
    }
    // Seat backs and overhead reading lights visible against the panoramic band.
    for (const z of [-3.76, -1.12, -0.24, 0.64, 1.52, 2.4]) {
      addBox(acc, side * 1.855, 1.78, z, 0.024, 0.3, 0.46, M.secondary);
      addBox(acc, side * 1.86, 2.48, z, 0.04, 0.05, 0.55, M.accent);
    }
    for (let m = 0; m < 9; m++) {
      if (m === 2) continue;
      const mz = -4.2 + m * 0.88;
      addStrut(acc, [side * 1.87, 1.52, mz], [side * 1.87, 2.64, mz], 0.042, 0.042, 8, M.trim);
    }
  }
  // Sloped panoramic `+z` observation cab windshield (`z = +3.25 .. +5.45 m`)
  addCoachLoft(
    acc,
    0,
    20,
    [
      { z: 3.2, cy: 2.34, rx: 1.44, ryTop: 0.54, ryBot: 0.12, mat: M.trim },
      { z: 4.15, cy: 2.18, rx: 1.28, ryTop: 0.44, ryBot: 0.1, mat: M.glass },
      { z: 5.05, cy: 1.9, rx: 0.94, ryTop: 0.28, ryBot: 0.08, mat: M.glass },
      { z: 5.55, cy: 1.68, rx: 0.56, ryTop: 0.14, ryBot: 0.06, mat: M.trim },
    ],
    M.glass,
  );
  // Central cab windshield mullion & wiper fairing
  addStrut(acc, [0, 2.86, 3.25], [0, 1.78, 5.48], 0.042, 0.036, 8, M.trim);

  // Arched dorsal translucent `glass` skylight clerestory vault (`z = -4.2 .. +2.6 m`)
  addCoachLoft(
    acc,
    0,
    18,
    [
      { z: -4.25, cy: 2.98, rx: 0.88, ryTop: 0.24, ryBot: 0.08, mat: M.trim },
      { z: -3.65, cy: 3.02, rx: 0.92, ryTop: 0.28, ryBot: 0.08, mat: M.glass },
      { z: 2.15, cy: 3.02, rx: 0.92, ryTop: 0.28, ryBot: 0.08, mat: M.glass },
      { z: 2.75, cy: 2.96, rx: 0.84, ryTop: 0.22, ryBot: 0.08, mat: M.trim },
    ],
    M.glass,
  );

  // 4. Dorsal electromagnetic power collector rail & insulator pylons reaching exact y = 3.60 m
  for (const side of [-1, 1] as const) {
    // Full-length bronze collector busbar rail (`x = ±1.06 m, y = 3.36 m`)
    addStrut(acc, [side * 1.06, 3.36, -4.45], [side * 1.06, 3.36, 2.75], 0.055, 0.055, 10, M.metal);
    // 4 ceramic-insulated roof support pylons per busbar
    for (const pz of [-3.85, -1.65, 0.55, 2.35] as const) {
      addBox(acc, side * 1.06, 3.08, pz, 0.22, 0.22, 0.24, M.stone);
      addStrut(acc, [side * 1.06, 3.16, pz], [side * 1.06, 3.38, pz], 0.048, 0.042, 8, M.trim);
    }
    // Swept aerodynamic dorsal collector stabilizer fins reaching y = 3.58 m
    addBox(acc, side * 1.06, 3.46, -0.55, 0.14, 0.24, 1.85, M.trim);
  }
  // Central dorsal telemetry & tube-guideway contact shoe reaching exact y = 3.60 m
  addBox(acc, 0, 3.42, -0.55, 2.18, 0.14, 0.42, M.metal);
  addBox(acc, 0, 3.54, -0.55, 0.88, 0.12, 0.56, M.accent);

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: MAGLEV_TRANSIT_CAR_MATERIALS,
  };
}
