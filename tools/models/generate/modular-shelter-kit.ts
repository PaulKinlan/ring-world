// Procedural M5 Modular Shelter Kit generators (`ModelKind = 'prop'`).
//
// Three snap-grid survival shelter building parts for M5 Opt-In Survival & Building:
//   1. `buildShelterWallModule` (`~4.0 m wide x 3.2 m tall x 1.2 m deep`): grounded stone sill,
//      twin snap-lock corner clamp posts, insulated composite wall panels, translucent `glass`
//      storm viewport with radially offset mullions, and `+z` weather awning hood.
//   2. `buildShelterRoofCanopy` (`~4.4 m wide x 3.6 m tall x 4.8 m deep`): 4 grounded corner truss
//      stanchions supporting a pitched insulated roof canopy with integrated translucent `glass`
//      skylight/solar panels, bronze purlins, ridge vent cowl, and `+z` cantilevered rain eave.
//   3. `buildShelterHearthBeacon` (`~2.6 m wide x 3.8 m tall x 2.8 m deep`): stepped octagonal
//      stone hearth plinth, finned cast-iron thermal stove drum, translucent `glass` ember-chamber
//      glazing around a glowing thermal core, `+z` hearthstone step, insulated flue stack, and
//      summit shelter-waypoint beacon lantern reaching exact `y = 3.80 m`.
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   exterior facade / rain eave / hearthstep facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const MODULAR_SHELTER_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `MODULAR_SHELTER_MATERIALS`. */
export const MODULAR_SHELTER_MATERIAL = {
  /** Insulated composite wall panels, pitched roof decking, and hearth flue jacket. */
  primary: 0,
  /** Weather-seal gasket channels, thermal stove radiator fins, and shadowed soffit ribs. */
  secondary: 1,
  /** Status beacon strips, thermal hearth ember core, and summit rescue waypoint lamp. */
  accent: 2,
  /** Snap-lock clamp lugs, roof purlins, cast-iron stove drum, flue collars, and awning struts. */
  metal: 3,
  /** Corner structural posts, viewport mullions, eave gutter fascia, and hearth bezel trim. */
  trim: 4,
  /** Grounded stone wall sill, corner anchor footings, octagonal hearth plinth, and `+z` step. */
  stone: 5,
  /** Storm-shutter wall viewport, roof skylight/solar glazing, and hearth ember-chamber window. */
  glass: 6,
} as const;

export type ModularShelterMaterialId =
  (typeof MODULAR_SHELTER_MATERIAL)[keyof typeof MODULAR_SHELTER_MATERIAL];

export const SHELTER_WALL_SIZE = { widthM: 4.0, heightM: 3.2, depthM: 1.3 } as const;
export const SHELTER_ROOF_SIZE = { widthM: 4.4, heightM: 3.6, depthM: 4.8 } as const;
export const SHELTER_HEARTH_SIZE = { widthM: 2.6, heightM: 3.8, depthM: 2.8 } as const;

export interface ModularShelterModel {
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
  readonly mat: ModularShelterMaterialId;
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
  mat: ModularShelterMaterialId,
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

function addBoxRotX(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  rotX: number,
  mat: ModularShelterMaterialId,
): void {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const c = Math.cos(rotX);
  const s = Math.sin(rotX);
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
  const verts = local.map(([x, y, z]): Vec3 => [cx + x, cy + y * c - z * s, cz + y * s + z * c]);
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
  readonly mat?: ModularShelterMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: ModularShelterMaterialId,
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
  mat: ModularShelterMaterialId,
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
  mat: ModularShelterMaterialId,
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

function finishModel(acc: MeshAcc): ModularShelterModel {
  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: MODULAR_SHELTER_MATERIALS,
  };
}

/**
 * Part 1: Snap-grid M5 insulated modular shelter wall panel (`prop`, 4.0 x 3.2 x 1.3 m).
 */
export function buildShelterWallModule(): ModularShelterModel {
  const M = MODULAR_SHELTER_MATERIAL;
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  // Grounded stone foundation sill + weather-seal base gasket (flush on y = 0.000 m)
  addBox(acc, 0, 0.22, 0, 4.0, 0.44, 0.66, M.stone);
  addBox(acc, 0, 0.49, 0, 3.86, 0.14, 0.56, M.secondary);

  // Twin corner snap-lock structural posts with cylindrical anchor bolts & clamp rings
  for (const side of [-1, 1] as const) {
    addBox(acc, side * 1.84, 1.62, 0, 0.34, 2.98, 0.48, M.trim);
    // Snap-lock cylindrical coupling sockets on outer flanks (for snapping adjacent modules)
    for (const ly of [0.92, 1.78, 2.64] as const) {
      addStrut(acc, [side * 1.94, ly, -0.1], [side * 2.04, ly, -0.1], 0.08, 0.08, 12, M.metal);
      addStrut(acc, [side * 1.94, ly, 0.1], [side * 2.04, ly, 0.1], 0.08, 0.08, 12, M.metal);
    }
    // Corner top roof-locator socket collar
    addLathe(
      acc,
      side * 1.84,
      0,
      12,
      [
        { y: 3.06, r: 0.14, mat: M.metal },
        { y: 3.2, r: 0.11, mat: M.accent },
      ],
      M.metal,
    );
  }

  // Insulated composite main wall body framing a central recessed viewport
  addBox(acc, 0, 0.96, 0, 3.38, 0.84, 0.42, M.primary);
  addBox(acc, 0, 2.68, 0, 3.38, 0.68, 0.42, M.primary);
  addBox(acc, -1.24, 1.86, 0, 0.92, 1.04, 0.42, M.primary);
  addBox(acc, 1.24, 1.86, 0, 0.92, 1.04, 0.42, M.primary);
  // Top structural header cap beam
  addBox(acc, 0, 3.04, 0, 3.92, 0.24, 0.54, M.trim);

  // Translucent `glass` storm viewport pane + exterior mullion cage
  addBox(acc, 0, 1.86, 0, 1.56, 0.96, 0.16, M.glass);
  addBox(acc, 0, 1.36, 0.04, 1.66, 0.12, 0.36, M.secondary);
  addBox(acc, 0, 2.36, 0.04, 1.66, 0.12, 0.36, M.secondary);
  for (const mx of [-0.46, 0, 0.46] as const) {
    addStrut(acc, [mx, 1.38, 0.18], [mx, 2.34, 0.18], 0.032, 0.032, 8, M.trim);
  }

  // Projecting `+z` storm awning hood, support struts & utility handrail (`maxZ > |minZ|`)
  addBoxRotX(acc, 0, 2.64, 0.52, 2.52, 0.12, 0.72, 0.26, M.primary);
  addBox(acc, 0, 2.74, 0.22, 2.62, 0.14, 0.16, M.trim);
  addBox(acc, 0, 2.94, 0.28, 1.44, 0.1, 0.12, M.accent);
  for (const side of [-1, 1] as const) {
    addStrut(acc, [side * 1.14, 2.08, 0.22], [side * 1.14, 2.54, 0.78], 0.04, 0.035, 10, M.metal);
    // Exterior cargo-tie bollard rings on lower +z wall face
    addTorus(acc, side * 1.18, 0.96, 0.28, 0.12, 0.035, 16, 8, M.metal);
  }
  // Exterior `+z` insulated conduit pipe & cylindrical pressure canister bank
  addStrut(acc, [-1.52, 0.72, 0.29], [1.52, 0.72, 0.29], 0.048, 0.048, 12, M.metal);
  for (const side of [-1, 1] as const) {
    addLathe(
      acc,
      side * 1.24,
      0.32,
      14,
      [
        { y: 0.48, r: 0.14, mat: M.secondary },
        { y: 1.18, r: 0.14, mat: M.metal },
        { y: 1.32, r: 0.09, mat: M.accent },
      ],
      M.metal,
    );
  }

  return finishModel(acc);
}

/**
 * Part 2: Snap-grid M5 pitched shelter roof & rainwater-solar canopy (`prop`, 4.4 x 3.6 x 4.8 m).
 */
export function buildShelterRoofCanopy(): ModularShelterModel {
  const M = MODULAR_SHELTER_MATERIAL;
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  // 4 grounded corner anchor piers & tubular stanchions (`x = ±1.84, z = ±1.84`, flush on y = 0)
  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      const px = sx * 1.84;
      const pz = sz * 1.84;
      addLathe(
        acc,
        px,
        pz,
        12,
        [
          { y: 0.0, r: 0.28, mat: M.stone },
          { y: 0.34, r: 0.22, mat: M.stone },
          { y: 0.42, r: 0.14, mat: M.trim },
          { y: 2.52, r: 0.12, mat: M.trim },
          { y: 2.68, r: 0.18, mat: M.metal },
        ],
        M.trim,
      );
      // Corner knee-brace struts tying stanchions to perimeter ring beam (staggered y -> 0 shared verts)
      addStrut(acc, [px, 2.02, pz], [px - sx * 0.62, 2.62, pz], 0.045, 0.045, 8, M.metal);
      addStrut(acc, [px, 2.14, pz], [px, 2.62, pz - sz * 0.62], 0.045, 0.045, 8, M.metal);
    }
  }

  // Perimeter roof ring beams (y = 2.62 m)
  addBox(acc, 0, 2.64, 1.84, 3.86, 0.18, 0.22, M.secondary);
  addBox(acc, 0, 2.64, -1.84, 3.86, 0.18, 0.22, M.secondary);
  addBox(acc, -1.84, 2.64, 0, 0.22, 0.18, 3.52, M.secondary);
  addBox(acc, 1.84, 2.64, 0, 0.22, 0.18, 3.52, M.secondary);

  // Pitched insulated double-slope roof deck (cantilevered farther forward along +z -> maxZ > |minZ|)
  addBoxRotX(acc, 0, 3.04, 1.18, 4.38, 0.18, 2.58, 0.24, M.primary);
  addBoxRotX(acc, 0, 3.08, -1.04, 4.38, 0.18, 2.24, -0.24, M.primary);

  // Integrated translucent `glass` skylight & solar catchment panels on both slopes
  for (const side of [-1, 1] as const) {
    addBoxRotX(acc, side * 1.05, 3.16, 1.12, 1.48, 0.08, 1.56, 0.24, M.glass);
    addBoxRotX(acc, side * 1.05, 3.2, -0.96, 1.48, 0.08, 1.38, -0.24, M.glass);
    // Longitudinal bronze purlin rafters framing the glass panels (staggered ridge endpoints)
    addStrut(acc, [side * 1.82, 2.74, 2.42], [side * 1.82, 3.36, 0.12], 0.045, 0.045, 8, M.metal);
    addStrut(acc, [side * 0.26, 2.74, 2.42], [side * 0.26, 3.36, 0.12], 0.045, 0.045, 8, M.metal);
    addStrut(acc, [side * 1.82, 2.82, -2.14], [side * 1.82, 3.36, -0.06], 0.045, 0.045, 8, M.metal);
  }

  // Cantilevered `+z` rain-drip gutter trough & shelter beacon lip (`z = +2.54 m`)
  addBox(acc, 0, 2.7, 2.48, 4.42, 0.16, 0.22, M.trim);
  addBox(acc, 0, 2.82, 2.54, 1.18, 0.09, 0.1, M.accent);

  // Elevated ventilated ridge cowl & twin cylindrical turbine vents reaching exact y = 3.60 m
  addBox(acc, 0, 3.38, 0.05, 4.18, 0.22, 0.48, M.trim);
  for (const side of [-1, 1] as const) {
    addLathe(
      acc,
      side * 1.12,
      0.05,
      16,
      [
        { y: 3.44, r: 0.24, mat: M.metal },
        { y: 3.54, r: 0.3, mat: M.trim },
        { y: 3.6, r: 0.14, mat: M.accent },
      ],
      M.metal,
    );
  }

  return finishModel(acc);
}

/**
 * Part 3: M5 Survival warmth hearth & rescue waypoint beacon (`prop`, 2.6 x 3.8 x 2.8 m).
 */
export function buildShelterHearthBeacon(): ModularShelterModel {
  const M = MODULAR_SHELTER_MATERIAL;
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  // Stepped octagonal river-stone hearth plinth grounded flush on y = 0.000 m
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 0.0, r: 1.32, mat: M.stone },
      { y: 0.24, r: 1.26, mat: M.stone },
      { y: 0.3, r: 1.12, mat: M.stone },
      { y: 0.52, r: 1.04, mat: M.secondary },
    ],
    M.stone,
    Math.PI / 16,
  );

  // Projecting `+z` stone fueling hearthstep & twin tool-rest bollards (`maxZ > |minZ|`)
  addBox(acc, 0, 0.14, 1.32, 1.22, 0.28, 0.62, M.stone);
  addBox(acc, 0, 0.32, 1.16, 1.04, 0.14, 0.38, M.trim);
  for (const side of [-1, 1] as const) {
    addLathe(
      acc,
      side * 0.56,
      1.48,
      10,
      [
        { y: 0.0, r: 0.12, mat: M.stone },
        { y: 0.44, r: 0.08, mat: M.metal },
        { y: 0.54, r: 0.1, mat: M.accent },
      ],
      M.metal,
    );
  }

  // Cast-iron lower stove firebox drum + 8 radial heat-radiator fins
  addLathe(
    acc,
    0,
    0,
    20,
    [
      { y: 0.5, r: 0.82, mat: M.metal },
      { y: 0.96, r: 0.78, mat: M.metal },
      { y: 1.04, r: 0.86, mat: M.trim },
    ],
    M.metal,
  );
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    addBox(acc, Math.cos(a) * 0.82, 0.74, Math.sin(a) * 0.82, 0.08, 0.42, 0.22, M.secondary, -a);
  }

  // Translucent `glass` thermal ember-chamber glazing wrapping glowing accent core (y = 1.02..1.76 m)
  addLathe(
    acc,
    0,
    0,
    20,
    [
      { y: 1.02, r: 0.68, mat: M.glass },
      { y: 1.76, r: 0.68, mat: M.glass },
    ],
    M.glass,
  );
  // Internal glowing hearth ember core
  addLathe(
    acc,
    0,
    0,
    14,
    [
      { y: 1.06, r: 0.34, mat: M.accent },
      { y: 1.36, r: 0.42, mat: M.accent },
      { y: 1.66, r: 0.24, mat: M.accent },
    ],
    M.accent,
  );
  // 8 radially offset protective cage mullions around glass ember chamber (r = 0.76 -> 0 shared verts)
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    addStrut(
      acc,
      [Math.cos(a) * 0.76, 0.98, Math.sin(a) * 0.76],
      [Math.cos(a) * 0.76, 1.82, Math.sin(a) * 0.76],
      0.032,
      0.032,
      8,
      M.trim,
    );
  }

  // Upper stove hood, insulated flue chimney stack & dual heat-exchanger torus collars
  addLathe(
    acc,
    0,
    0,
    18,
    [
      { y: 1.74, r: 0.84, mat: M.metal },
      { y: 2.02, r: 0.52, mat: M.primary },
      { y: 2.22, r: 0.3, mat: M.primary },
      { y: 3.24, r: 0.24, mat: M.primary },
      { y: 3.38, r: 0.34, mat: M.trim },
    ],
    M.primary,
  );
  addTorus(acc, 0, 2.48, 0, 0.34, 0.048, 18, 6, M.metal);
  addTorus(acc, 0, 2.94, 0, 0.32, 0.048, 18, 6, M.metal);

  // Summit shelter-waypoint beacon lantern reaching exact y = 3.80 m
  addLathe(
    acc,
    0,
    0,
    14,
    [
      { y: 3.36, r: 0.2, mat: M.glass },
      { y: 3.62, r: 0.2, mat: M.glass },
    ],
    M.glass,
  );
  addLathe(
    acc,
    0,
    0,
    12,
    [
      { y: 3.6, r: 0.32, mat: M.metal },
      { y: 3.72, r: 0.16, mat: M.trim },
      { y: 3.8, r: 0.04, mat: M.accent },
    ],
    M.metal,
  );

  return finishModel(acc);
}
