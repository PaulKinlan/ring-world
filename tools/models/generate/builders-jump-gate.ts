// Procedural Builders Jump Gate generator (`ModelKind = 'station'`).
//
// M6 "Beyond the Ring" ancient Builders' Inter-Ring Jump Gate: a ~11.8 m wide x 14.8 m tall x
// 9.6 m deep monumental concentric portal aperture for inter-ring transit:
//   - Stepped 3-tier basalt-and-granite foundation plinth grounded flush on `y = 0.000 m`, framed
//     by 4 diagonal anchor bastions and a projecting `+z` ceremonial approach ramp & twin alignment
//     beacon obelisks (`maxZ > |minZ|`)
//   - Twin mirror-symmetric inclined Builder cradle pylons (`x = ±4.75 m`) gripping the giant
//     vertical jump ring cleanly above the plinth, leaving an open ~6.2 m clear portal aperture
//   - Concentric 3-layer vertical closed-torus jump ring (`center = [0, 8.20, 0]`): sculpted heavy
//     stone-alloy outer frame (`majorR = 4.35 m`), bronze phase-coil middle ring (`majorR = 3.72 m`),
//     and translucent `glass` inner phase-lens aperture ring (`majorR = 3.38 m`)
//   - 8 radially symmetric inward-pointing resonance emitter prongs, 8 outer glyph-boss stabilizer
//     fins, twin crown counterweight fins, and zenith calibration spire reaching exact `y = 14.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   ceremonial approach ramp & portal alignment axis facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const BUILDERS_JUMP_GATE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `BUILDERS_JUMP_GATE_MATERIALS`. */
export const BUILDERS_JUMP_GATE_MATERIAL = {
  /** Monumental outer portal ring armor, inclined cradle pylon shells, and crown stabilizer housing. */
  primary: 0,
  /** Recessed basalt conduit trenches, pylon thermal-sink recesses, and inner ring backing collars. */
  secondary: 1,
  /** 8 resonance emitter prong tips, obelisk alignment beacons, ring glyphs, and zenith calibration spire. */
  accent: 2,
  /** Bronze phase-coil torus ring, pylon clamp brackets, emitter prong shafts, and crown fins. */
  metal: 3,
  /** Outer stabilizer ribs, stepped plinth coping bands, portal glyph bosses, and pylon trim rails. */
  trim: 4,
  /** Grounded 3-tier granite-and-basalt foundation plinth, anchor bastions, and `+z` approach ramp. */
  stone: 5,
  /** Inner translucent phase-lens torus ring and recessed central threshold energy-conduit skylight. */
  glass: 6,
} as const;

export type BuildersJumpGateMaterialId =
  (typeof BUILDERS_JUMP_GATE_MATERIAL)[keyof typeof BUILDERS_JUMP_GATE_MATERIAL];

/** Nominal bounding dimensions of the Builders Jump Gate (metres). */
export const BUILDERS_JUMP_GATE_SIZE = {
  widthM: 11.8,
  heightM: 14.8,
  depthM: 9.6,
} as const;

export interface BuildersJumpGateModel {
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
  readonly mat: BuildersJumpGateMaterialId;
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
  mat: BuildersJumpGateMaterialId,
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
  mat: BuildersJumpGateMaterialId,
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
  readonly mat?: BuildersJumpGateMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: BuildersJumpGateMaterialId,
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

/** Vertical closed torus in the XY plane (aperture facing along +z/-z, symmetric across x = 0). */
function addVerticalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  depthScaleZ: number,
  majorSegs: number,
  minorSegs: number,
  mat: BuildersJumpGateMaterialId,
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
      const z = cz + Math.sin(b) * minorR * depthScaleZ;
      verts.push([cx + ca * r, cy + sa * r, z]);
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
  mat: BuildersJumpGateMaterialId,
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
 * Generate the deterministic Builders Jump Gate procedural 3D model.
 */
export function buildBuildersJumpGateModel(): BuildersJumpGateModel {
  const M = BUILDERS_JUMP_GATE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // 1. Grounded 3-tier basalt-and-granite foundation plinth (y = 0.000..1.48 m)
  addBox(acc, 0, 0.28, 0, 11.4, 0.56, 6.2, M.stone);
  addBox(acc, 0, 0.78, 0, 10.4, 0.48, 5.4, M.secondary);
  addBox(acc, 0, 1.24, 0, 9.2, 0.46, 4.5, M.stone);
  // Central recessed translucent `glass` threshold energy conduit running beneath the portal
  addBox(acc, 0, 1.5, 0, 2.24, 0.14, 4.18, M.glass);
  addBox(acc, -1.24, 1.54, 0, 0.22, 0.22, 4.24, M.trim);
  addBox(acc, 1.24, 1.54, 0, 0.22, 0.22, 4.24, M.trim);

  // 4 diagonal anchor bastions locking the plinth to the ring floor
  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      addBox(acc, sx * 5.15, 0.52, sz * 2.45, 1.38, 1.04, 1.38, M.stone, Math.PI / 4);
      addBox(acc, sx * 4.82, 1.18, sz * 2.18, 0.88, 0.56, 0.88, M.trim, Math.PI / 4);
    }
  }

  // 2. Projecting `+z` ceremonial approach ramp & twin alignment beacon obelisks (`maxZ > |minZ|`)
  // 5 stepped ramp slabs descending from y = 1.44 m down to y = 0.000 m at z = +5.95 m
  for (let s = 0; s < 5; s++) {
    const topY = 1.38 - s * 0.25;
    const stepW = 3.92 - s * 0.08;
    const stepZ = 3.18 + s * 0.58;
    addBox(acc, 0, topY * 0.5, stepZ, stepW, topY, 0.64, s % 2 === 0 ? M.stone : M.primary);
  }
  // Twin monolithic alignment beacon obelisks flanking the `+z` approach (`z = +5.65 m`)
  for (const side of [-1, 1] as const) {
    addLathe(
      acc,
      side * 2.52,
      5.65,
      12,
      [
        { y: 0.0, r: 0.62, mat: M.stone },
        { y: 0.82, r: 0.48, mat: M.stone },
        { y: 3.15, r: 0.3, mat: M.primary },
        { y: 3.56, r: 0.36, mat: M.trim },
        { y: 4.18, r: 0.14, mat: M.accent },
        { y: 4.46, r: 0.03, mat: M.accent },
      ],
      M.primary,
      Math.PI / 12,
    );
    // Floating alignment calibration collar ring around each obelisk
    addVerticalTorus(acc, side * 2.52, 3.68, 5.65, 0.48, 0.055, 1.0, 16, 6, M.metal);
    // Low flank alignment walls along approach
    addBox(acc, side * 2.28, 0.72, 4.18, 0.38, 1.44, 2.28, M.secondary);
    addBox(acc, side * 2.28, 1.48, 4.18, 0.46, 0.14, 2.38, M.trim);
  }

  // 3. Twin mirror-symmetric inclined monolithic cradle pylons (`x = ±4.72 m`, y = 0..8.85 m)
  // Gripping the giant vertical jump ring cleanly at the horizontal equator
  const ringCy = 8.15;
  for (const side of [-1, 1] as const) {
    // Primary inclined megalithic cradle column
    addBoxRotZ(acc, side * 4.92, 4.35, 0, 1.38, 7.65, 2.68, side * 0.12, M.primary);
    // Secondary dark thermal-recess spine & outer structural buttress rib
    addBoxRotZ(acc, side * 5.42, 4.18, 0, 0.62, 6.95, 1.92, side * 0.14, M.secondary);
    addBoxRotZ(acc, side * 4.46, 4.52, 0, 0.42, 6.85, 2.94, side * 0.11, M.trim);
    // Twin equatorial ring-clamp collar blocks gripping the portal torus at y = ringCy
    addBox(acc, side * 4.52, ringCy, 0, 1.42, 1.56, 2.86, M.metal);
    addBox(acc, side * 5.26, ringCy, 0, 0.36, 1.84, 2.18, M.accent);
    // Angled stabilizing rear & front pylon braces grounded onto plinth
    addStrut(acc, [side * 4.85, 1.32, -2.15], [side * 4.55, 7.35, -0.95], 0.22, 0.16, 8, M.metal);
    addStrut(acc, [side * 4.85, 1.32, 2.15], [side * 4.55, 7.35, 0.95], 0.22, 0.16, 8, M.metal);
  }

  // 4. Concentric 3-layer monumental vertical closed-torus Builder jump ring (`center = [0, 8.15, 0]`)
  // Layer A: Heavy sculpted primary outer portal ring (`majorR = 4.35 m`, `minorR = 0.56 m`, depth stretched along Z)
  addVerticalTorus(acc, 0, ringCy, 0, 4.35, 0.56, 1.55, 36, 14, M.primary);
  // Layer B: Bronze electromagnetic phase-coil inner ring (`majorR = 3.70 m`, `minorR = 0.18 m`)
  addVerticalTorus(acc, 0, ringCy, 0, 3.7, 0.18, 1.35, 36, 10, M.metal);
  // Layer C: Translucent `glass` inner phase-lens aperture ring (`majorR = 3.38 m`, `minorR = 0.11 m`)
  addVerticalTorus(acc, 0, ringCy, 0, 3.38, 0.11, 1.25, 36, 10, M.glass);

  // Twin flanking secondary accent trim rings on the front (+z) and back (-z) faces of the main torus
  addVerticalTorus(acc, 0, ringCy, 0.82, 4.35, 0.11, 0.9, 32, 8, M.trim);
  addVerticalTorus(acc, 0, ringCy, -0.82, 4.35, 0.11, 0.9, 32, 8, M.trim);

  // 5. 8 radially symmetric inward-pointing resonance emitter prongs & outer glyph-boss stabilizer fins
  // Angles at ±22.5, ±67.5, ±112.5, ±157.5 deg -> exact x = 0 symmetry!
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    // Inward resonance prong shaft + glowing accent tip projecting toward portal center
    addStrut(
      acc,
      [ca * 3.55, ringCy + sa * 3.55, 0],
      [ca * 2.86, ringCy + sa * 2.86, 0],
      0.16,
      0.09,
      12,
      M.metal,
    );
    addStrut(
      acc,
      [ca * 2.9, ringCy + sa * 2.9, 0],
      [ca * 2.62, ringCy + sa * 2.62, 0],
      0.085,
      0.03,
      10,
      M.accent,
    );
    // Twin phase-conduit radial struts bridging outer ring to middle coil on +z and -z faces
    addStrut(
      acc,
      [ca * 4.35, ringCy + sa * 4.35, 0.68],
      [ca * 3.7, ringCy + sa * 3.7, 0.22],
      0.06,
      0.05,
      8,
      M.trim,
    );
    addStrut(
      acc,
      [ca * 4.35, ringCy + sa * 4.35, -0.68],
      [ca * 3.7, ringCy + sa * 3.7, -0.22],
      0.06,
      0.05,
      8,
      M.trim,
    );
    // Outer radial glyph-boss stabilizer fin protruding outside the primary ring
    addBoxRotZ(
      acc,
      ca * 4.92,
      ringCy + sa * 4.92,
      0,
      0.86,
      0.46,
      1.68,
      a,
      i % 2 === 0 ? M.trim : M.secondary,
    );
    // Accent chevron boss on the +z and -z faces of the outer ring at each 45 deg station
    addBoxRotZ(acc, ca * 4.35, ringCy + sa * 4.35, 0.92, 0.42, 0.24, 0.14, a, M.accent);
    addBoxRotZ(acc, ca * 4.35, ringCy + sa * 4.35, -0.92, 0.42, 0.24, 0.14, a, M.accent);
  }

  // 6. Upper Builder crown housing, twin stabilizer horns & zenith calibration spire (`y = 14.80 m`)
  addBox(acc, 0, 12.88, 0, 2.36, 0.92, 2.24, M.primary);
  addBox(acc, 0, 13.44, 0, 1.78, 0.42, 1.86, M.trim);
  // Twin symmetric angled crown stabilizer horns
  for (const side of [-1, 1] as const) {
    addStrut(acc, [side * 0.95, 13.12, 0], [side * 2.15, 14.22, 0], 0.16, 0.06, 8, M.metal);
    addBox(acc, side * 2.18, 14.26, 0, 0.18, 0.18, 0.18, M.accent);
  }
  // Zenith inter-ring calibration spire finial reaching exact y = 14.80 m
  addLathe(
    acc,
    0,
    0,
    12,
    [
      { y: 13.56, r: 0.54, mat: M.metal },
      { y: 13.94, r: 0.34, mat: M.trim },
      { y: 14.26, r: 0.22, mat: M.accent },
      { y: 14.56, r: 0.1, mat: M.metal },
      { y: 14.8, r: 0.03, mat: M.accent },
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
    materials: BUILDERS_JUMP_GATE_MATERIALS,
  };
}
