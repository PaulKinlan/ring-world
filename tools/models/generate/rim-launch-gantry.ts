// Procedural Rim Launch Gantry generator (`ModelKind = 'station'`).
//
// M6 "Beyond the Ring" Rim Launch Port orbital ascent gantry: a ~11.2 m wide x 15.6 m tall x
// 11.4 m deep steel-and-granite launch pad & umbilical gantry matching ring spin velocity:
//   - Heavy reinforced granite blast-trench plinth grounded flush on `y = 0.000 m` with a recessed
//     central exhaust flame-diverter channel, 6 magnetic hold-down clamps, and a projecting `+z`
//     thruster blast-deflector apron & elevated boarding gangway (`maxZ > |minZ|`)
//   - Twin mirror-symmetric sloped steel A-frame lattice blast towers (`x = ±4.15 m`) rising to
//     `y = 13.6 m` with diagonal truss X-bracing, twin rear cryo-propellant tanks with spherical
//     caps, and 4 retractable inward umbilical service arms
//   - Elevated upper gantry service bridge spanning the launch pad (`y = 12.1..12.8 m`), crowned
//     by a panoramic translucent `glass` launch-control blister cab framed by radially offset
//     mullions and dual orbital tracking telemetry dishes
//   - Summit orbital clearance beacon & spin-vector mast reaching exact `y = 15.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   blast-deflector apron, gangway & control blister facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const RIM_LAUNCH_GANTRY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `RIM_LAUNCH_GANTRY_MATERIALS`. */
export const RIM_LAUNCH_GANTRY_MATERIAL = {
  /** Cryo-propellant tanks, launch-control cab armor housing, and upper gantry bridge cladding. */
  primary: 0,
  /** Blast-trench heat-shield plates, flame diverter wedge, and umbilical counterweight housings. */
  secondary: 1,
  /** Hold-down clamp beacons, hazard approach markers, telemetry emitters, and summit strobe. */
  accent: 2,
  /** Twin A-frame lattice tower trusses, umbilical service arms, propellant manifolds, and dishes. */
  metal: 3,
  /** Tower corner girders, launch cradle ring collar, gangway railings, and control cab mullions. */
  trim: 4,
  /** Grounded granite blast-pad plinth, tower foundation piers, and `+z` approach steps. */
  stone: 5,
  /** Panoramic launch-control blister cab glazing and twin lower deck safety observation ports. */
  glass: 6,
} as const;

export type RimLaunchGantryMaterialId =
  (typeof RIM_LAUNCH_GANTRY_MATERIAL)[keyof typeof RIM_LAUNCH_GANTRY_MATERIAL];

/** Nominal bounding dimensions of the Rim Launch Gantry (metres). */
export const RIM_LAUNCH_GANTRY_SIZE = {
  widthM: 11.2,
  heightM: 15.6,
  depthM: 11.4,
} as const;

export interface RimLaunchGantryModel {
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
  readonly mat: RimLaunchGantryMaterialId;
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
  mat: RimLaunchGantryMaterialId,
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
  readonly mat?: RimLaunchGantryMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: RimLaunchGantryMaterialId,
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

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: RimLaunchGantryMaterialId,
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
  mat: RimLaunchGantryMaterialId,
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
 * Generate the deterministic Rim Launch Gantry procedural 3D model.
 */
export function buildRimLaunchGantryModel(): RimLaunchGantryModel {
  const M = RIM_LAUNCH_GANTRY_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // 1. Grounded reinforced granite blast-pad foundation plinth (y = 0.000..1.18 m)
  addBox(acc, 0, 0.36, 0, 10.6, 0.72, 7.8, M.stone);
  addBox(acc, 0, 0.92, 0, 9.8, 0.48, 7.1, M.secondary);
  // Central recessed blast-diverter deflector cone & launch cradle ring (y = 1.12..1.72 m)
  addLathe(
    acc,
    0,
    0,
    24,
    [
      { y: 1.12, r: 2.65, mat: M.secondary },
      { y: 1.48, r: 2.38, mat: M.metal },
      { y: 1.66, r: 1.92, mat: M.secondary },
      { y: 1.98, r: 0.42, mat: M.metal },
    ],
    M.secondary,
  );
  addTorus(acc, 0, 1.54, 0, 2.52, 0.16, 28, 8, M.trim);
  // 6 radial magnetic launch hold-down clamps around the cradle ring
  for (let i = 0; i < 6; i++) {
    const a = (i + 0.5) * (TAU / 6);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addBox(acc, ca * 2.56, 1.92, sa * 2.56, 0.42, 0.68, 0.58, M.metal, -a);
    addBox(acc, ca * 2.36, 2.32, sa * 2.36, 0.24, 0.22, 0.24, M.accent, -a);
  }

  // 2. Projecting `+z` thruster blast-deflector apron & boarding gangway (`maxZ > |minZ|`, z = +6.95 m)
  addBox(acc, 0, 0.32, 4.92, 5.24, 0.64, 2.86, M.stone);
  addBox(acc, 0, 0.74, 4.86, 4.62, 0.28, 2.52, M.secondary);
  // 4 descending boarding steps reaching z = +6.95 m (inset in width for zero shared verts)
  for (let s = 0; s < 4; s++) {
    const topY = 0.86 - s * 0.19;
    const stepW = 2.84 - s * 0.06;
    const stepZ = 5.76 + s * 0.34;
    addBox(acc, 0, topY * 0.5, stepZ, stepW, topY, 0.38, M.stone);
  }
  // Twin launch-apron guidance pylons & safety observation glass ports
  for (const side of [-1, 1] as const) {
    addBox(acc, side * 1.92, 0.82, 6.42, 0.44, 1.64, 0.44, M.stone);
    addBox(acc, side * 1.92, 1.76, 6.42, 0.32, 0.28, 0.32, M.accent);
    // Lower blast-shield bunker viewports on front apron flanks
    addBox(acc, side * 3.12, 1.56, 3.68, 1.24, 0.82, 0.64, M.primary);
    addBox(acc, side * 3.12, 1.6, 4.02, 0.88, 0.44, 0.1, M.glass);
  }

  // 3. Twin mirror-symmetric sloped steel A-frame lattice blast towers (`x = ±4.15 m`, y = 0..13.5 m)
  for (const side of [-1, 1] as const) {
    const tx = side * 4.15;
    // Heavy granite tower foundation footings grounded flush on y = 0.000 m
    addBox(acc, tx, 0.56, 0, 2.38, 1.12, 5.2, M.stone);
    addBox(acc, tx, 1.28, 0, 2.04, 0.42, 4.6, M.trim);

    // 4 main sloped corner legs per A-frame tower rising from y = 1.25 -> y = 12.65 m
    const botXOut = tx + side * 0.78;
    const botXIn = tx - side * 0.78;
    const topXOut = tx + side * 0.46;
    const topXIn = tx - side * 0.64;
    const legPairs: readonly (readonly [Vec3, Vec3])[] = [
      [
        [botXOut, 1.24, -1.78],
        [topXOut, 12.68, -1.12],
      ],
      [
        [botXOut, 1.24, 1.78],
        [topXOut, 12.68, 1.12],
      ],
      [
        [botXIn, 1.24, -1.78],
        [topXIn, 12.68, -1.12],
      ],
      [
        [botXIn, 1.24, 1.78],
        [topXIn, 12.68, 1.12],
      ],
    ];
    for (const [p0, p1] of legPairs) {
      addStrut(acc, p0, p1, 0.19, 0.14, 8, M.trim);
    }

    // 4 horizontal collar frames + diagonal X-bracing lattice bays per tower
    for (let bay = 0; bay < 4; bay++) {
      const t0 = bay / 4;
      const t1 = (bay + 1) / 4;
      const y0 = 1.65 + t0 * 10.6;
      const y1 = 1.65 + t1 * 10.6;
      const xOut0 = botXOut + (topXOut - botXOut) * t0;
      const xOut1 = botXOut + (topXOut - botXOut) * t1;
      const xIn1 = botXIn + (topXIn - botXIn) * t1;
      const z0 = 1.78 - t0 * 0.66;
      const z1 = 1.78 - t1 * 0.66;
      // Horizontal Z-struts & X-crossbars at y1
      addStrut(acc, [xOut1, y1, -z1], [xOut1, y1, z1], 0.08, 0.08, 6, M.metal);
      addStrut(acc, [xIn1, y1, -z1], [xIn1, y1, z1], 0.08, 0.08, 6, M.metal);
      addStrut(acc, [xOut1, y1, z1], [xIn1, y1, z1], 0.08, 0.08, 6, M.metal);
      addStrut(acc, [xOut1, y1, -z1], [xIn1, y1, -z1], 0.08, 0.08, 6, M.metal);
      // Outer face X-brace
      addStrut(acc, [xOut0, y0, -z0], [xOut1, y1, z1], 0.06, 0.06, 6, M.metal);
      addStrut(acc, [xOut0, y0, z0], [xOut1, y1, -z1], 0.06, 0.06, 6, M.metal);
    }

    // 2 retractable inward umbilical service arms per tower (y = 5.6 m and y = 9.2 m)
    for (const uy of [5.6, 9.2] as const) {
      addBox(acc, tx - side * 1.48, uy, 0, 2.24, 0.36, 0.56, M.metal);
      addBox(acc, tx - side * 2.66, uy, 0, 0.34, 0.52, 0.72, M.secondary);
      addBox(acc, tx - side * 2.86, uy, 0, 0.14, 0.24, 0.24, M.accent);
      // Diagonal suspension cable bracing umbilical arm to tower above
      addStrut(
        acc,
        [tx - side * 0.66, uy + 1.55, 0],
        [tx - side * 2.42, uy + 0.16, 0],
        0.045,
        0.045,
        6,
        M.trim,
      );
    }

    // Rear cylindrical cryo-propellant tank per side (x = ±4.25 m, z = -3.12 m, grounded at y = 0)
    addLathe(
      acc,
      tx + side * 0.12,
      -3.12,
      16,
      [
        { y: 0.0, r: 1.06, mat: M.stone },
        { y: 0.65, r: 0.96, mat: M.secondary },
        { y: 1.05, r: 0.92, mat: M.primary },
        { y: 5.45, r: 0.92, mat: M.primary },
        { y: 5.95, r: 0.76, mat: M.trim },
        { y: 6.32, r: 0.42, mat: M.primary },
        { y: 6.52, r: 0.16, mat: M.accent },
      ],
      M.primary,
    );
    // Cryo-tank thermal collar rings + horizontal propellant manifold pipe into tower
    addTorus(acc, tx + side * 0.12, 2.65, -3.12, 0.96, 0.06, 18, 6, M.metal);
    addTorus(acc, tx + side * 0.12, 4.45, -3.12, 0.96, 0.06, 18, 6, M.metal);
    addStrut(
      acc,
      [tx + side * 0.12, 3.65, -2.2],
      [tx - side * 0.52, 3.65, -1.42],
      0.11,
      0.11,
      8,
      M.metal,
    );
  }

  // 4. Elevated upper gantry service bridge spanning the launch pad (y = 12.15..12.88 m)
  addBox(acc, 0, 12.42, 0, 9.82, 0.58, 2.52, M.primary);
  addBox(acc, 0, 12.78, 0, 10.12, 0.22, 2.74, M.trim);
  // Twin lower bridge truss chords & side handrails
  for (const zSide of [-1, 1] as const) {
    addStrut(acc, [-4.2, 11.75, zSide * 1.12], [4.2, 11.75, zSide * 1.12], 0.11, 0.11, 8, M.metal);
    addStrut(acc, [-4.8, 13.38, zSide * 1.28], [4.8, 13.38, zSide * 1.28], 0.05, 0.05, 6, M.trim);
  }

  // 5. Central translucent `glass` launch-control blister cab atop the bridge (y = 12.86..14.48 m)
  // Base deck housing
  addLathe(
    acc,
    0,
    0.22,
    20,
    [
      { y: 12.84, r: 1.92, mat: M.secondary },
      { y: 13.14, r: 1.82, mat: M.trim },
    ],
    M.trim,
  );
  // Panoramic 24-sided translucent `glass` launch-control blister drum
  addLathe(
    acc,
    0,
    0.22,
    24,
    [
      { y: 13.12, r: 1.66, mat: M.glass },
      { y: 14.08, r: 1.78, mat: M.glass },
    ],
    M.glass,
  );
  // 8 radially offset external cab mullions (r = 1.84 -> zero shared verts with glass!)
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    addStrut(
      acc,
      [Math.cos(a) * 1.76, 13.08, 0.22 + Math.sin(a) * 1.76],
      [Math.cos(a) * 1.86, 14.12, 0.22 + Math.sin(a) * 1.86],
      0.048,
      0.048,
      6,
      M.trim,
    );
  }
  // Armored blister roof cap & tracking telemetry halo torus
  addLathe(
    acc,
    0,
    0.22,
    20,
    [
      { y: 14.06, r: 1.92, mat: M.primary },
      { y: 14.36, r: 1.62, mat: M.primary },
      { y: 14.54, r: 0.92, mat: M.metal },
    ],
    M.primary,
  );
  addTorus(acc, 0, 14.14, 0.22, 1.94, 0.065, 24, 6, M.metal);

  // Twin flanking orbital tracking telemetry beacons on outer bridge wings (`x = ±4.15 m`)
  for (const side of [-1, 1] as const) {
    addLathe(
      acc,
      side * 4.15,
      0,
      14,
      [
        { y: 12.84, r: 0.68, mat: M.secondary },
        { y: 13.52, r: 0.44, mat: M.metal },
        { y: 13.98, r: 0.72, mat: M.trim },
        { y: 14.32, r: 0.22, mat: M.accent },
      ],
      M.metal,
    );
  }

  // 6. Summit orbital clearance beacon & spin-vector mast reaching exact y = 15.60 m
  addLathe(
    acc,
    0,
    0.22,
    12,
    [
      { y: 14.5, r: 0.26, mat: M.metal },
      { y: 15.12, r: 0.14, mat: M.trim },
      { y: 15.32, r: 0.22, mat: M.accent },
      { y: 15.6, r: 0.04, mat: M.accent },
    ],
    M.accent,
  );
  // Spin-vector cross-dipole bar (symmetric across x = 0)
  addStrut(acc, [-0.92, 15.05, 0.22], [0.92, 15.05, 0.22], 0.032, 0.032, 6, M.metal);

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: RIM_LAUNCH_GANTRY_MATERIALS,
  };
}
