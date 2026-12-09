// Procedural O'Neill Mirror Pylon generator (`ModelKind = 'station'`).
//
// Structural solar-mirror hinge & inspection catwalk pylon pairing with O'Neill Option B
// `oneill-banded-v1` land/window strip borders: a ~9.6 m wide x 14.4 m tall x 11.4 m deep landmark:
//   - Stepped armored concrete-and-steel strip-border plinth grounded flush on `y = 0.000 m` with
//     6 radiating tie-down anchor gussets and rear 5-step service stairs (`z = -4.30 -> -3.15 m`)
//   - Faceted open-lattice structural steel truss tower (`y = 2.00 -> 12.20 m`) supporting a heavy
//     cantilevered `+z` mirror-hinge trunnion boom (`z = +1.50 -> +6.95 m`, `maxZ > |minZ|`) with
//     twin hydraulic actuator cylinders and cylindrical hinge bearings
//   - Twin banks of angled translucent `glass` solar-collector mirror vanes framed in brushed alloy
//     ribs cantilevered symmetrically left/right of the hinge boom (`x = ±4.75 m`)
//   - Elevated wrap-around perimeter inspection catwalk (`y = 6.20 m`) with stanchions & handrails
//     plus a crowning cylindrical 16-mullion translucent `glass` warning beacon mast (`y = 14.40 m`)
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   cantilevered solar-mirror hinge boom facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ONEILL_MIRROR_PYLON_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ONEILL_MIRROR_PYLON_MATERIALS`. */
export const ONEILL_MIRROR_PYLON_MATERIAL = {
  /** Cantilevered mirror-hinge boom shroud, vane backing frames, and upper equipment housing. */
  primary: 0,
  /** Recessed machinery core, catwalk grating underside, and actuator cylinder sleeves. */
  secondary: 1,
  /** Strip-border hazard chevrons, hinge bearing collars, and aviation warning beacon rings. */
  accent: 2,
  /** Open-lattice truss legs, hydraulic piston rods, hinge trunnion journals, and beacon spire. */
  metal: 3,
  /** Catwalk safety handrails, structural collar plates, and mirror-vane perimeter ribs. */
  trim: 4,
  /** Stepped strip-border anchor foundation plinth, tie-down gussets, and service stairs. */
  stone: 5,
  /** Angled solar-collector mirror vane glazing and crowning 16-mullion warning beacon dome. */
  glass: 6,
} as const;

export type OneillMirrorPylonMaterialId =
  (typeof ONEILL_MIRROR_PYLON_MATERIAL)[keyof typeof ONEILL_MIRROR_PYLON_MATERIAL];

/** Nominal bounding dimensions of the O'Neill Mirror Pylon (metres). */
export const ONEILL_MIRROR_PYLON_SIZE = {
  widthM: 9.6,
  heightM: 14.4,
  depthM: 11.4,
} as const;

export interface OneillMirrorPylonModel {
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
  readonly mat: OneillMirrorPylonMaterialId;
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

/** Closed box rotated by pitch (X) then yaw (Y) for tilted solar-collector mirror vanes. */
function addTiltedBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: OneillMirrorPylonMaterialId,
  pitchX = 0,
  yawY = 0,
): void {
  const cp = Math.cos(pitchX);
  const sp = Math.sin(pitchX);
  const cyw = Math.cos(yawY);
  const syw = Math.sin(yawY);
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
  const verts = local.map(([lx, ly, lz]) => {
    const py = ly * cp - lz * sp;
    const pz = ly * sp + lz * cp;
    return pt(cx + lx * cyw + pz * syw, cy + py, cz - lx * syw + pz * cyw);
  });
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

function addTaperedBox(
  acc: MeshAcc,
  cx: number,
  cz: number,
  y0: number,
  y1: number,
  hx0: number,
  hz0: number,
  hx1: number,
  hz1: number,
  mat: OneillMirrorPylonMaterialId,
): void {
  const verts: Vec3[] = [
    pt(cx - hx0, y0, cz - hz0),
    pt(cx + hx0, y0, cz - hz0),
    pt(cx + hx0, y0, cz + hz0),
    pt(cx - hx0, y0, cz + hz0),
    pt(cx - hx1, y1, cz - hz1),
    pt(cx + hx1, y1, cz - hz1),
    pt(cx + hx1, y1, cz + hz1),
    pt(cx - hx1, y1, cz + hz1),
  ];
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
  readonly mat?: OneillMirrorPylonMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: OneillMirrorPylonMaterialId,
  angleOffset = 0,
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
  const bMat = first.mat ?? defaultMat;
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
  const tMat = last.mat ?? defaultMat;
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
  mat: OneillMirrorPylonMaterialId,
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

/** Closed seamless torus gear/bearing ring around `center` in plane `(axisU, axisV)`. */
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
  mat: OneillMirrorPylonMaterialId,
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
 * Build the procedural O'Neill Mirror Pylon (`station`) mesh and material table.
 * Grounded on `y = 0`, symmetric across `x = 0`, cantilevered mirror-hinge boom facing `+z`.
 */
export function buildOneillMirrorPylonModel(): OneillMirrorPylonModel {
  const M = ONEILL_MIRROR_PYLON_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // 1. Stepped strip-border anchor plinth grounded flush at `y = 0.000 m`.
  addTaperedBox(acc, 0, -0.45, 0.0, 1.35, 3.65, 3.15, 3.25, 2.8, M.stone);
  addTaperedBox(acc, 0, -0.4, 1.3, 2.25, 3.05, 2.6, 2.75, 2.35, M.secondary);
  addTiltedBox(acc, 0, 2.32, -0.4, 2.92, 0.12, 2.48, M.trim);
  // 6 radiating tie-down anchor gussets grounded on `y = 0`.
  for (const side of [-1, 1] as const) {
    for (const bz of [-2.45, -0.4, 1.65] as const) {
      addTaperedBox(acc, side * 3.56, bz, 0.0, 1.95, 0.42, 0.36, 0.24, 0.24, M.stone);
      addTiltedBox(acc, side * 3.56, 2.04, bz, 0.28, 0.1, 0.28, M.accent);
    }
  }
  // Rear service entry stairs (`z = -4.25..-3.15 m`).
  for (let step = 0; step < 5; step++) {
    const yBot = step === 0 ? 0.0 : step * 0.44 - 0.03;
    const yTop = (step + 1) * 0.44 + 0.02;
    const zCenter = -4.1 + step * 0.22;
    const hx = 1.24 - step * 0.028;
    addTiltedBox(acc, 0, (yBot + yTop) * 0.5, zCenter, hx, (yTop - yBot) * 0.5, 0.16, M.stone);
  }

  // 2. Faceted open-lattice structural steel truss tower (`y = 2.20 -> 12.10 m`, centered at `z = -0.40 m`).
  const towerZ = -0.4;
  // Central armored utility elevator shaft core (`y = 2.20 -> 11.40 m`).
  addLathe(
    acc,
    0,
    towerZ,
    24,
    [
      { y: 2.2, r: 1.04, mat: M.secondary },
      { y: 6.1, r: 0.96, mat: M.secondary },
      { y: 6.32, r: 1.12, mat: M.trim },
      { y: 11.2, r: 0.88, mat: M.primary },
      { y: 11.65, r: 1.06, mat: M.metal },
    ],
    M.secondary,
  );
  // Four battered steel corner truss legs rising to upper hinge platform (`y = 11.80 m`).
  const corners: readonly (readonly [number, number])[] = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  for (const [sx, sz] of corners) {
    addStrut(
      acc,
      [sx * 2.18, 2.24, towerZ + sz * 1.98],
      [sx * 1.38, 11.85, towerZ + sz * 1.32],
      0.16,
      0.12,
      20,
      M.metal,
    );
  }
  // 4 horizontal lattice collar levels + staggered diagonal truss braces (`y = 4.2, 6.4, 8.9, 11.4 m`).
  const bayYs = [4.2, 6.4, 8.9, 11.4] as const;
  for (let b = 0; b < bayYs.length; b++) {
    const yC = at(bayYs, b);
    const t = (yC - 2.24) / (11.85 - 2.24);
    const rx = 2.18 * (1 - t) + 1.38 * t;
    const rz = 1.98 * (1 - t) + 1.32 * t;
    addTiltedBox(acc, 0, yC, towerZ + rz, rx * 0.96, 0.11, 0.11, M.trim);
    addTiltedBox(acc, 0, yC, towerZ - rz, rx * 0.96, 0.11, 0.11, M.trim);
    addTiltedBox(acc, rx, yC, towerZ, 0.11, 0.11, rz * 0.96, M.trim);
    addTiltedBox(acc, -rx, yC, towerZ, 0.11, 0.11, rz * 0.96, M.trim);
    if (b < bayYs.length - 1) {
      const yN = at(bayYs, b + 1);
      const tN = (yN - 2.24) / (11.85 - 2.24);
      const rxN = 2.18 * (1 - tN) + 1.38 * tN;
      const rzN = 1.98 * (1 - tN) + 1.32 * tN;
      addStrut(
        acc,
        [-rx * 0.85, yC + 0.14, towerZ + rz],
        [rxN * 0.85, yN - 0.14, towerZ + rzN],
        0.068,
        0.068,
        12,
        M.metal,
      );
      addStrut(
        acc,
        [rx * 0.85, yC + 0.14, towerZ - rz],
        [-rxN * 0.85, yN - 0.14, towerZ - rzN],
        0.068,
        0.068,
        12,
        M.metal,
      );
      addStrut(
        acc,
        [rx, yC + 0.14, towerZ - rz * 0.85],
        [rxN, yN - 0.14, towerZ + rzN * 0.85],
        0.068,
        0.068,
        12,
        M.metal,
      );
      addStrut(
        acc,
        [-rx, yC + 0.14, towerZ - rz * 0.85],
        [-rxN, yN - 0.14, towerZ + rzN * 0.85],
        0.068,
        0.068,
        12,
        M.metal,
      );
    }
  }

  // 3. Elevated wrap-around inspection catwalk gallery (`y = 6.20 m`) with perimeter stanchions & rails.
  //    Projecting catwalk slabs on all 4 sides around tower (`z = -3.35..+3.55 m`, `x = ±3.15 m`).
  addTiltedBox(acc, 0, 6.24, 0.1, 3.16, 0.14, 3.35, M.secondary);
  addTiltedBox(acc, 0, 6.42, 0.1, 3.06, 0.06, 3.24, M.primary);
  // 16 catwalk safety stanchions + dual handrails around perimeter (`x = ±3.02 m`, `z = -3.12..+3.32 m`).
  for (const side of [-1, 1] as const) {
    for (let i = 0; i < 5; i++) {
      const sz = -2.95 + i * 1.52;
      addLathe(
        acc,
        side * 3.02,
        sz,
        8,
        [
          { y: 6.44, r: 0.055, mat: M.metal },
          { y: 7.48, r: 0.045, mat: M.trim },
        ],
        M.trim,
      );
    }
    addTiltedBox(acc, side * 2.94, 7.42, 0.1, 0.048, 0.048, 3.12, M.trim);
    addTiltedBox(acc, side * 2.94, 6.96, 0.1, 0.036, 0.036, 3.12, M.metal);
  }
  // Front & rear catwalk cross rails (`z = +3.24 m` and `-3.04 m`, inset in X so zero stanchion welding).
  for (const rz of [-3.04, 3.24] as const) {
    addTiltedBox(acc, 0, 7.42, rz, 2.86, 0.048, 0.048, M.trim);
    addTiltedBox(acc, 0, 6.96, rz, 2.86, 0.036, 0.036, M.metal);
  }

  // 4. Heavy cantilevered `+z` solar-mirror hinge trunnion boom (`z = +1.00 -> +7.05 m`, `maxZ > |minZ|`).
  for (const side of [-1, 1] as const) {
    const bx = side * 1.48;
    // Twin cantilevered structural steel hinge arms projecting out over the Option B window strip.
    addTiltedBox(acc, bx, 9.28, 3.65, 0.28, 0.36, 2.95, M.primary);
    addTiltedBox(acc, bx, 9.7, 3.85, 0.16, 0.09, 2.65, M.accent);
    // Twin heavy hydraulic pitch-actuator cylinders anchoring boom back to lower plinth (`y = 2.35 -> 8.95 m`).
    addStrut(acc, [side * 2.15, 2.38, 1.85], [bx, 8.92, 5.15], 0.24, 0.18, 16, M.secondary);
    addStrut(acc, [bx, 6.8, 4.05], [bx, 9.05, 5.22], 0.14, 0.14, 14, M.metal);
    // Upper tension stay rods from tower crown (`y = 11.72 m`) out to boom hinge tip (`z = +6.35 m`).
    addStrut(acc, [side * 1.38, 11.72, 0.92], [bx, 9.62, 6.35], 0.1, 0.09, 12, M.metal);
  }
  // Massive horizontal cylindrical solar-mirror hinge trunnion axle (`x = -4.65..+4.65 m, y = 9.28 m, z = +6.45 m`).
  addStrut(acc, [-4.68, 9.28, 6.45], [4.68, 9.28, 6.45], 0.38, 0.38, 24, M.metal);
  // Twin oversized bronze trunnion bearing housings + rotary gear torus rings (`x = ±1.48 m, z = +6.45 m`).
  for (const side of [-1, 1] as const) {
    addStrut(acc, [side * 1.1, 9.28, 6.45], [side * 1.88, 9.28, 6.45], 0.56, 0.56, 20, M.accent);
    addTorusRing(
      acc,
      [side * 1.48, 9.28, 6.45],
      [0, 0, 1],
      [0, 1, 0],
      0.88,
      0.12,
      0.14,
      32,
      12,
      M.metal,
    );
    // Outer bearing end-cap flanges (`x = ±4.68 m`).
    addStrut(acc, [side * 4.5, 9.28, 6.45], [side * 4.78, 9.28, 6.45], 0.48, 0.42, 18, M.trim);
  }

  // 5. Angled translucent `glass` solar-collector mirror vanes cantilevered left/right (`pitchX = 34°`).
  const vanePitch = (34 * Math.PI) / 180;
  for (const side of [-1, 1] as const) {
    for (const vx of [2.62, 3.88] as const) {
      const cx = side * vx;
      // Alloy structural vane backing frame & perimeter ribs.
      addTiltedBox(acc, cx, 9.52, 6.56, 0.54, 0.08, 1.32, M.trim, vanePitch);
      // Reflective translucent `glass` mirror vane face slightly proud of frame (`+0.07 m`).
      addTiltedBox(acc, cx, 9.6, 6.5, 0.48, 0.05, 1.24, M.glass, vanePitch);
      // Central vane spine bar.
      addTiltedBox(acc, cx, 9.42, 6.62, 0.1, 0.12, 1.38, M.metal, vanePitch);
    }
  }
  // Central collector mirror vane bay spanning between the twin boom arms (`x = 0`).
  addTiltedBox(acc, 0, 9.52, 6.56, 0.96, 0.08, 1.26, M.trim, vanePitch);
  addTiltedBox(acc, 0, 9.6, 6.5, 0.88, 0.05, 1.18, M.glass, vanePitch);

  // 6. Crowning aviation warning beacon lantern & lightning spire (`y = 11.60 -> 14.40 m`, centered on tower).
  addLathe(
    acc,
    0,
    towerZ,
    24,
    [
      { y: 11.6, r: 1.56, mat: M.trim },
      { y: 11.92, r: 1.48, mat: M.primary },
      { y: 12.14, r: 1.12, mat: M.accent },
    ],
    M.primary,
  );
  // 24-sided translucent `glass` beacon lantern chamber (`y = 12.10 -> 13.38 m`).
  addLathe(
    acc,
    0,
    towerZ,
    24,
    [
      { y: 12.1, r: 0.92, mat: M.glass },
      { y: 13.38, r: 0.92, mat: M.glass },
    ],
    M.glass,
  );
  // 16 vertical beacon mullions positioned cleanly outside the glass (`r = 0.99 m`).
  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * TAU;
    const mx = Math.cos(ang) * 0.99;
    const mz = towerZ + Math.sin(ang) * 0.99;
    addLathe(
      acc,
      mx,
      mz,
      8,
      [
        { y: 12.08, r: 0.04, mat: M.metal },
        { y: 13.4, r: 0.04, mat: M.metal },
      ],
      M.metal,
    );
  }
  // Domed beacon cap & warning spire reaching exact `y = 14.40 m`.
  addLathe(
    acc,
    0,
    towerZ,
    24,
    [
      { y: 13.34, r: 1.22, mat: M.trim },
      { y: 13.52, r: 1.14, mat: M.primary },
      { y: 13.86, r: 0.52, mat: M.accent },
      { y: 14.4, r: 0.025, mat: M.metal },
    ],
    M.metal,
  );

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: ONEILL_MIRROR_PYLON_MATERIALS,
  };
}
