// Procedural M5 Survival Workbench generator (`ModelKind = 'prop'`).
//
// M5 shelter crafting & salvage repair workstation: a ~2.6 m wide x 2.4 m tall x 1.6 m deep
// timber-and-alloy field workshop bench:
//   - Grounded stone anti-vibration footing blocks (`min.y === 0`) under 4 braced timber-and-alloy
//     workbench legs, lower salvage storage shelf, and recessed dual tool drawers
//   - Heavy composite tabletop (`y = 0.88..1.04 m`) with a projecting `+z` operator bench-vise
//     clamp & front lip (`maxZ > |minZ|`), flanking salvage trays, and an inset bronze anvil &
//     thermal crucible forge bay
//   - Translucent `glass` flora & salvage analyzer bell-dome perched on a brass telemetry plinth
//     with internal accent scanner core and 4 radially offset calibration ribs
//   - Twin rear uprights supporting an arched overhead tool rack with hanging tool silhouettes,
//     a translucent work-lamp shade, and warm lamp finial reaching exact `y = 2.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   operator bench-vise & front drawers facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const SURVIVAL_WORKBENCH_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `SURVIVAL_WORKBENCH_MATERIALS`. */
export const SURVIVAL_WORKBENCH_MATERIAL = {
  /** Timber-and-composite tabletop slab, lower salvage shelf, and side drawer fronts. */
  primary: 0,
  /** Recessed drawer housings, tool-rack backboard rails, and shadowed under-frame gussets. */
  secondary: 1,
  /** Crucible induction ring, analyzer scanner core, status indicator bar, and warm lamp finial. */
  accent: 2,
  /** Bronze anvil & crucible bay, bench vise jaws, overhead arched tool rack, and hanging tools. */
  metal: 3,
  /** Heavy corner legs, tabletop edge guards, analyzer dome ribs, and lamp shade collar. */
  trim: 4,
  /** Grounded stone anti-vibration footing blocks and heat-resistant crucible hearth tile. */
  stone: 5,
  /** Translucent flora/salvage analyzer bell-dome and overhead work-lamp diffuser globe. */
  glass: 6,
} as const;

export type SurvivalWorkbenchMaterialId =
  (typeof SURVIVAL_WORKBENCH_MATERIAL)[keyof typeof SURVIVAL_WORKBENCH_MATERIAL];

/** Nominal bounding dimensions of the Survival Workbench (metres). */
export const SURVIVAL_WORKBENCH_SIZE = {
  widthM: 2.6,
  heightM: 2.4,
  depthM: 1.6,
} as const;

export interface SurvivalWorkbenchModel {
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
  readonly mat: SurvivalWorkbenchMaterialId;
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
  mat: SurvivalWorkbenchMaterialId,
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
  readonly mat?: SurvivalWorkbenchMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: SurvivalWorkbenchMaterialId,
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

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: SurvivalWorkbenchMaterialId,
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
  mat: SurvivalWorkbenchMaterialId,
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
 * Generate the deterministic M5 Survival Workbench procedural 3D model.
 */
export function buildSurvivalWorkbenchModel(): SurvivalWorkbenchModel {
  const M = SURVIVAL_WORKBENCH_MATERIAL;
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  // 1. 4 grounded stone anti-vibration footing blocks + braced timber-and-alloy workbench legs
  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      const lx = sx * 1.12;
      const lz = sz * 0.46;
      // Stone footing grounded flush at y = 0.000 m
      addBox(acc, lx, 0.08, lz, 0.28, 0.16, 0.28, M.stone);
      // Alloy-reinforced timber leg shaft
      addBox(acc, lx, 0.52, lz, 0.14, 0.78, 0.14, M.trim);
      addBox(acc, lx, 0.2, lz, 0.18, 0.08, 0.18, M.metal);
    }
    // Lower side stretcher beam
    addBox(acc, sx * 1.12, 0.34, 0, 0.1, 0.08, 0.82, M.secondary);
    // Symmetric salvage tool drawer module hanging beneath tabletop
    addBox(acc, sx * 0.72, 0.74, 0.04, 0.68, 0.26, 0.86, M.secondary);
    addBox(acc, sx * 0.72, 0.74, 0.48, 0.62, 0.22, 0.06, M.primary);
    addStrut(acc, [sx * 0.6, 0.74, 0.54], [sx * 0.84, 0.74, 0.54], 0.02, 0.02, 8, M.metal);
  }
  // Lower full-width salvage storage shelf & cross-ties
  addBox(acc, 0, 0.34, 0, 2.18, 0.08, 0.88, M.primary);
  // 2 spare salvage cylinders resting symmetrically on lower shelf
  for (const side of [-1, 1] as const) {
    addLathe(
      acc,
      side * 0.78,
      0.06,
      14,
      [
        { y: 0.37, r: 0.14, mat: M.metal },
        { y: 0.58, r: 0.14, mat: M.metal },
        { y: 0.63, r: 0.09, mat: M.accent },
      ],
      M.metal,
    );
  }

  // 2. Heavy composite tabletop slab (`y = 0.88..1.04 m`) + projecting `+z` bench vise (`maxZ > |minZ|`)
  addBox(acc, 0, 0.96, 0.02, 2.54, 0.14, 1.18, M.primary);
  addBox(acc, 0, 0.96, 0.62, 2.6, 0.16, 0.08, M.trim);
  addBox(acc, 0, 0.96, -0.58, 2.6, 0.16, 0.08, M.trim);

  // Projecting `+z` heavy bronze bench-vise clamp assembly centered at x = 0, z = +0.76 m
  addBox(acc, 0, 0.98, 0.74, 0.44, 0.18, 0.24, M.metal);
  addBox(acc, 0, 1.07, 0.68, 0.46, 0.12, 0.08, M.trim);
  addBox(acc, 0, 1.07, 0.82, 0.46, 0.12, 0.08, M.trim);
  addStrut(acc, [0, 0.98, 0.84], [0, 0.98, 0.98], 0.038, 0.038, 10, M.metal);
  addStrut(acc, [-0.2, 0.98, 0.96], [0.2, 0.98, 0.96], 0.022, 0.022, 8, M.accent);

  // 3. Inset bronze anvil & crucible forge bay on the work surface (`x = ±0.78 m` symmetric!)
  // Left & right heat-resistant stone hearth pads + twin bronze salvage tools/crucibles
  for (const side of [-1, 1] as const) {
    // Stone work tile inset on tabletop
    addBox(acc, side * 0.82, 1.05, 0.06, 0.62, 0.05, 0.66, M.stone);
    // Circular bronze salvage crucible / quench pot with induction accent coil
    addLathe(
      acc,
      side * 0.82,
      0.06,
      18,
      [
        { y: 1.06, r: 0.24, mat: M.metal },
        { y: 1.24, r: 0.22, mat: M.metal },
        { y: 1.32, r: 0.26, mat: M.trim },
        { y: 1.36, r: 0.19, mat: M.accent },
      ],
      M.metal,
    );
    addTorus(acc, side * 0.82, 1.18, 0.06, 0.25, 0.032, 18, 6, M.accent);
  }
  // Central sculpted tabletop bronze anvil horn (`x = 0, z = +0.28 m`)
  addBox(acc, 0, 1.09, 0.28, 0.36, 0.1, 0.22, M.secondary);
  addBox(acc, 0, 1.18, 0.28, 0.24, 0.12, 0.16, M.metal);
  addBox(acc, 0, 1.26, 0.28, 0.44, 0.08, 0.18, M.metal);
  addStrut(acc, [-0.22, 1.26, 0.28], [-0.38, 1.27, 0.28], 0.06, 0.02, 8, M.metal);
  addStrut(acc, [0.22, 1.26, 0.28], [0.38, 1.27, 0.28], 0.06, 0.02, 8, M.metal);

  // 4. Central translucent `glass` flora & salvage analyzer bell-dome (`x = 0, z = -0.22 m`)
  const domZ = -0.22;
  addLathe(
    acc,
    0,
    domZ,
    20,
    [
      { y: 1.02, r: 0.36, mat: M.secondary },
      { y: 1.14, r: 0.32, mat: M.trim },
    ],
    M.trim,
  );
  // 20-sided translucent glass bell jar dome (`y = 1.12..1.72 m`)
  addLathe(
    acc,
    0,
    domZ,
    20,
    [
      { y: 1.12, r: 0.27, mat: M.glass },
      { y: 1.5, r: 0.27, mat: M.glass },
      { y: 1.64, r: 0.21, mat: M.glass },
      { y: 1.72, r: 0.11, mat: M.glass },
    ],
    M.glass,
  );
  // Internal glowing specimen analyzer emitter core
  addLathe(
    acc,
    0,
    domZ,
    12,
    [
      { y: 1.16, r: 0.11, mat: M.metal },
      { y: 1.38, r: 0.13, mat: M.accent },
      { y: 1.54, r: 0.07, mat: M.accent },
    ],
    M.accent,
  );
  // 4 radially offset external brass calibration ribs around the analyzer dome
  for (let i = 0; i < 4; i++) {
    const a = (i + 0.5) * (TAU / 4);
    addStrut(
      acc,
      [Math.cos(a) * 0.31, 1.12, domZ + Math.sin(a) * 0.31],
      [Math.cos(a) * 0.29, 1.56, domZ + Math.sin(a) * 0.29],
      0.018,
      0.016,
      6,
      M.trim,
    );
  }
  addTorus(acc, 0, 1.52, domZ, 0.3, 0.024, 18, 6, M.metal);

  // 5. Arched overhead tool rack, hanging tools & warm work-lamp finial (`y = 2.40 m`)
  const rackZ = -0.48;
  for (const side of [-1, 1] as const) {
    // Vertical rear uprights rising from tabletop to y = 2.02 m
    addStrut(acc, [side * 1.14, 1.0, rackZ], [side * 1.14, 2.02, rackZ], 0.055, 0.048, 10, M.metal);
    // Curved/angled arch shoulder ribs meeting central lamp crown
    addStrut(acc, [side * 1.14, 2.0, rackZ], [side * 0.56, 2.26, rackZ], 0.046, 0.044, 10, M.metal);
    addStrut(acc, [side * 0.58, 2.25, rackZ], [side * 0.12, 2.3, rackZ], 0.044, 0.042, 10, M.metal);
    // Hanging salvaged wrench & caliper silhouettes on each side of the crossbar
    addBox(acc, side * 0.72, 1.72, rackZ + 0.08, 0.07, 0.32, 0.04, M.metal);
    addBox(acc, side * 0.44, 1.76, rackZ + 0.08, 0.1, 0.24, 0.04, M.trim);
  }
  // Horizontal tool-peg crossbar & forward cantilevered work-lamp boom
  addBox(acc, 0, 1.92, rackZ, 2.26, 0.1, 0.08, M.secondary);
  addStrut(acc, [0, 2.26, rackZ], [0, 2.24, 0.08], 0.042, 0.036, 10, M.metal);

  // Warm overhead work-lamp hood, translucent diffuser globe & finial reaching exact y = 2.40 m
  addLathe(
    acc,
    0,
    0.08,
    18,
    [
      { y: 2.02, r: 0.28, mat: M.trim },
      { y: 2.16, r: 0.18, mat: M.metal },
      { y: 2.28, r: 0.1, mat: M.metal },
      { y: 2.4, r: 0.035, mat: M.accent },
    ],
    M.metal,
  );
  addLathe(
    acc,
    0,
    0.08,
    14,
    [
      { y: 1.92, r: 0.14, mat: M.glass },
      { y: 2.04, r: 0.17, mat: M.glass },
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
    materials: SURVIVAL_WORKBENCH_MATERIALS,
  };
}
