// Procedural Volcanic Forge Vent generator (`ModelKind = 'station'`).
//
// Geothermal caldera steam-condenser & energy-tap tower pairing with `volcanic-caldera-v1`:
// a ~9.4 m wide x 14.0 m tall x 9.8 m deep industrial geothermal landmark:
//   - Stepped 3-tier octagonal volcanic basalt plinth grounded flush on `y = 0.000 m`, buttressed
//     by 8 chamfered hexagonal basalt anchor piers with bronze expansion clamps
//   - Forward `+z` armored geothermal intake conduit & access bay (`z = +2.60 -> +5.25 m`,
//     `maxZ > |minZ|`) with 5 basalt stairs, twin insulated pressure pipes, and valve manifold
//   - Pressurized 24-sided cylindrical steam-condenser core encircled by 16 radial heat-exchanger
//     cooling fins and dual closed-torus coolant collector manifold rings
//   - Elevated 16-mullion translucent `glass` inspection gallery collar plus a cantilevered `+z`
//     faceted translucent `glass` geothermal inspection dome with bronze rib cage
//   - Triple soaring geothermal exhaust stacks (central primary stack reaching exact `y = 14.00 m`
//     flanked symmetrically by twin lateral vent stacks at `y = 12.15 m`) with bronze diffuser
//     baffles, intake cowls, equalizer cross-pipes, and tension guy-braces
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   geothermal intake conduit & inspection dome facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const VOLCANIC_FORGE_VENT_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `VOLCANIC_FORGE_VENT_MATERIALS`. */
export const VOLCANIC_FORGE_VENT_MATERIAL = {
  /** Armored condenser outer shroud panels, stack casings, and inspection cupola collar. */
  primary: 0,
  /** Recessed vessel core drum, heat-exchanger fin webs, and conduit saddle housings. */
  secondary: 1,
  /** Thermal expansion bands, pressure-manifold gauge rings, and stack diffuser accent rims. */
  accent: 2,
  /** Coolant collector torus rings, exhaust nozzles, pressure conduits, and dome armor ribs. */
  metal: 3,
  /** Heavy condenser flange rings, buttress expansion clamps, and stack baffle brackets. */
  trim: 4,
  /** Stepped octagonal volcanic basalt plinth, hexagonal anchor piers, and access stairs. */
  stone: 5,
  /** Elevated inspection gallery glazing and forward `+z` faceted geothermal inspection dome. */
  glass: 6,
} as const;

export type VolcanicForgeVentMaterialId =
  (typeof VOLCANIC_FORGE_VENT_MATERIAL)[keyof typeof VOLCANIC_FORGE_VENT_MATERIAL];

/** Nominal bounding dimensions of the Volcanic Forge Vent (metres). */
export const VOLCANIC_FORGE_VENT_SIZE = {
  widthM: 9.4,
  heightM: 14.0,
  depthM: 9.8,
} as const;

export interface VolcanicForgeVentModel {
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
  readonly mat: VolcanicForgeVentMaterialId;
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

function addBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: VolcanicForgeVentMaterialId,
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
  readonly mat?: VolcanicForgeVentMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: VolcanicForgeVentMaterialId,
  angleOffset = 0,
  capBottomMat?: VolcanicForgeVentMaterialId,
  capTopMat?: VolcanicForgeVentMaterialId,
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
  const tMat = capTopMat ?? last.mat ?? defaultMat;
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

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: VolcanicForgeVentMaterialId,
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
  mat: VolcanicForgeVentMaterialId,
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
 * Build the procedural Volcanic Forge Vent (`station`) mesh and material table.
 * Grounded on `y = 0`, symmetric across `x = 0`, armored intake conduit & inspection dome facing `+z`.
 */
export function buildVolcanicForgeVentModel(): VolcanicForgeVentModel {
  const M = VOLCANIC_FORGE_VENT_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // Angle offset `Math.PI / 8` makes the octagonal plinth flat at ±x and ±z (strictly x-symmetric).
  const OCT_OFF = Math.PI / 8;

  // 1. Stepped 3-tier octagonal volcanic basalt plinth grounded flush at `y = 0.000 m`.
  addLathe(
    acc,
    0,
    0,
    8,
    [
      { y: 0.0, r: 4.68, mat: M.stone },
      { y: 0.92, r: 4.52, mat: M.stone },
      { y: 1.06, r: 4.38, mat: M.trim },
    ],
    M.stone,
    OCT_OFF,
  );
  addLathe(
    acc,
    0,
    0,
    8,
    [
      { y: 1.02, r: 4.02, mat: M.stone },
      { y: 1.76, r: 3.86, mat: M.stone },
      { y: 1.88, r: 3.74, mat: M.trim },
    ],
    M.stone,
    OCT_OFF,
  );
  addLathe(
    acc,
    0,
    0,
    8,
    [
      { y: 1.84, r: 3.52, mat: M.secondary },
      { y: 2.38, r: 3.42, mat: M.primary },
      { y: 2.52, r: 3.3, mat: M.metal },
    ],
    M.primary,
    OCT_OFF,
  );

  // Eight chamfered hexagonal volcanic basalt anchor buttresses around the plinth (`y = 0 -> 2.86 m`).
  for (let i = 0; i < 8; i++) {
    const ang = OCT_OFF + (i / 8) * TAU;
    const bx = Math.cos(ang) * 4.24;
    const bz = Math.sin(ang) * 4.24;
    addLathe(
      acc,
      bx,
      bz,
      6,
      [
        { y: 0.0, r: 0.54, mat: M.stone },
        { y: 2.32, r: 0.42, mat: M.stone },
        { y: 2.52, r: 0.46, mat: M.trim },
        { y: 2.74, r: 0.34, mat: M.metal },
        { y: 2.88, r: 0.2, mat: M.accent },
      ],
      M.stone,
      ang,
    );
  }

  // 2. Forward `+z` armored geothermal intake conduit & access bay (`z = +2.80 -> +5.25 m`, `maxZ > |minZ|`).
  for (let step = 0; step < 5; step++) {
    const yBot = step === 0 ? 0.0 : step * 0.46 - 0.03;
    const yTop = (step + 1) * 0.46 + 0.02;
    const zCenter = 4.92 - step * 0.28;
    const hx = 1.24 - step * 0.03;
    addBox(acc, 0, (yBot + yTop) * 0.5, zCenter, hx, (yTop - yBot) * 0.5, 0.19, M.stone);
  }
  // Forward `+z` armored geothermal collector manifold vault (`z = +4.40..+5.25 m`).
  addBox(acc, 0, 0.56, 4.94, 1.54, 0.56, 0.34, M.secondary);
  addBox(acc, 0, 1.18, 4.96, 1.38, 0.12, 0.28, M.trim);
  // Twin insulated geothermal pressure-intake pipes running from `+z` manifold into core vessel.
  for (const side of [-1, 1] as const) {
    const px = side * 0.92;
    addStrut(acc, [px, 1.46, 5.02], [px, 2.84, 2.95], 0.24, 0.24, 14, M.metal);
    // Pressure valve gauge collars along each intake pipe.
    addLathe(
      acc,
      px,
      4.98,
      12,
      [
        { y: 1.22, r: 0.32, mat: M.metal },
        { y: 1.54, r: 0.36, mat: M.accent },
        { y: 1.72, r: 0.22, mat: M.trim },
      ],
      M.metal,
    );
  }

  // 3. Pressurized 24-sided cylindrical steam-condenser core (`y = 2.46 -> 7.45 m`).
  addLathe(
    acc,
    0,
    0,
    24,
    [
      { y: 2.46, r: 2.54, mat: M.secondary },
      { y: 2.74, r: 2.66, mat: M.trim },
      { y: 3.12, r: 2.46, mat: M.primary },
      { y: 4.86, r: 2.46, mat: M.primary },
      { y: 5.06, r: 2.64, mat: M.metal },
      { y: 5.26, r: 2.52, mat: M.accent },
      { y: 7.06, r: 2.42, mat: M.primary },
      { y: 7.36, r: 2.62, mat: M.trim },
      { y: 7.52, r: 2.5, mat: M.metal },
    ],
    M.primary,
  );

  // 16 radial heat-exchanger cooling fins projecting around the condenser core (`r = 2.50..3.64 m`).
  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * TAU;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const fx = ca * 3.04;
    const fz = sa * 3.04;
    const yaw = Math.atan2(ca, sa);
    // Main vertical radiator fin blade.
    addBox(acc, fx, 4.92, fz, 0.11, 2.04, 0.56, M.secondary, yaw);
    // Outer metallic heat-sink spine rib along each cooling fin.
    addBox(acc, ca * 3.58, 4.92, sa * 3.58, 0.065, 1.92, 0.12, M.metal, yaw);
    addBox(acc, ca * 3.66, 6.72, sa * 3.66, 0.08, 0.12, 0.1, M.accent, yaw);
  }

  // Dual closed-torus horizontal coolant collector manifold rings binding the 16 cooling fins.
  addTorusRing(acc, [0, 3.34, 0], [1, 0, 0], [0, 0, 1], 3.36, 0.14, 0.14, 32, 10, M.metal);
  addTorusRing(acc, [0, 6.42, 0], [1, 0, 0], [0, 0, 1], 3.36, 0.14, 0.14, 32, 10, M.metal);

  // 4. Elevated 16-mullion translucent `glass` inspection gallery collar (`y = 7.46 -> 8.68 m`) +
  //    cantilevered forward `+z` faceted `glass` geothermal inspection dome!
  addLathe(
    acc,
    0,
    0,
    24,
    [
      { y: 7.46, r: 2.18, mat: M.glass },
      { y: 8.62, r: 2.18, mat: M.glass },
    ],
    M.glass,
  );
  // 16 vertical bronze armor mullions encircling the inspection gallery (`r = 2.28 m`).
  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * TAU;
    const mx = Math.cos(ang) * 2.28;
    const mz = Math.sin(ang) * 2.28;
    addLathe(
      acc,
      mx,
      mz,
      8,
      [
        { y: 7.42, r: 0.072, mat: M.metal },
        { y: 8.68, r: 0.072, mat: M.metal },
      ],
      M.metal,
    );
  }
  // Upper crown ring plate sealing the condenser gallery (`y = 8.58 -> 9.04 m`).
  addLathe(
    acc,
    0,
    0,
    24,
    [
      { y: 8.58, r: 2.52, mat: M.trim },
      { y: 8.84, r: 2.46, mat: M.primary },
      { y: 9.04, r: 2.26, mat: M.metal },
    ],
    M.primary,
  );

  // Forward `+z` cantilevered faceted translucent `glass` inspection cupola dome (`z = +2.22 m`).
  const domeZ = 2.22;
  addLathe(
    acc,
    0,
    domeZ,
    16,
    [
      { y: 7.36, r: 1.08, mat: M.trim },
      { y: 7.66, r: 1.32, mat: M.metal },
      { y: 7.82, r: 1.24, mat: M.glass },
      { y: 8.38, r: 1.2, mat: M.glass },
      { y: 8.86, r: 0.92, mat: M.glass },
      { y: 9.22, r: 0.44, mat: M.glass },
      { y: 9.38, r: 0.14, mat: M.accent },
    ],
    M.glass,
  );
  // 8 external curved bronze dome rib struts framing the inspection cupola.
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * TAU;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    addStrut(
      acc,
      [ca * 1.28, 7.72, domeZ + sa * 1.28],
      [ca * 0.2, 9.32, domeZ + sa * 0.2],
      0.048,
      0.036,
      8,
      M.metal,
    );
  }

  // 5. Triple soaring geothermal exhaust stacks (symmetric across `x = 0`):
  //    - Central main steam-condenser exhaust stack (`x = 0, z = -0.58 m`, `y = 8.92 -> 14.00 m`)
  addLathe(
    acc,
    0,
    -0.58,
    24,
    [
      { y: 8.92, r: 0.96, mat: M.trim },
      { y: 9.48, r: 0.88, mat: M.primary },
      { y: 10.65, r: 0.82, mat: M.primary },
      { y: 10.85, r: 0.94, mat: M.metal },
      { y: 11.05, r: 0.8, mat: M.accent },
      { y: 12.6, r: 0.72, mat: M.primary },
      { y: 12.82, r: 0.84, mat: M.metal },
      { y: 13.02, r: 0.68, mat: M.trim },
      { y: 13.72, r: 0.64, mat: M.metal },
      { y: 14.0, r: 0.78, mat: M.accent },
    ],
    M.primary,
  );
  // Top diffuser exhaust cap ring slightly inset below stack mouth (`y = 13.86 m`).
  addTorusRing(acc, [0, 13.88, -0.58], [1, 0, 0], [0, 0, 1], 0.84, 0.08, 0.08, 24, 8, M.metal);

  //    - Twin symmetrical lateral secondary geothermal exhaust stacks (`x = ±1.62 m, z = -0.82 m`, `y = 8.92 -> 12.15 m`)
  for (const side of [-1, 1] as const) {
    const sx = side * 1.62;
    addLathe(
      acc,
      sx,
      -0.82,
      20,
      [
        { y: 8.92, r: 0.66, mat: M.trim },
        { y: 9.38, r: 0.58, mat: M.primary },
        { y: 10.55, r: 0.54, mat: M.primary },
        { y: 10.75, r: 0.64, mat: M.metal },
        { y: 10.95, r: 0.5, mat: M.accent },
        { y: 11.88, r: 0.46, mat: M.metal },
        { y: 12.15, r: 0.58, mat: M.accent },
      ],
      M.primary,
    );
    // Horizontal steam-equalizer cross-pipe bridging each lateral stack into the central main stack.
    addStrut(
      acc,
      [side * 0.76, 10.85, -0.62],
      [side * 1.24, 10.85, -0.78],
      0.16,
      0.16,
      12,
      M.metal,
    );
    // Diagonal tension guy-brace strut anchoring each lateral stack down to the upper crown plate.
    addStrut(acc, [side * 2.24, 8.98, 0.35], [sx, 11.42, -0.72], 0.068, 0.06, 8, M.trim);
  }
  // Twin rear tension guy-braces anchoring the central primary stack to the rear crown rim.
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      [side * 1.18, 8.98, -2.04],
      [side * 0.56, 12.68, -0.86],
      0.072,
      0.064,
      8,
      M.metal,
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
    materials: VOLCANIC_FORGE_VENT_MATERIALS,
  };
}
