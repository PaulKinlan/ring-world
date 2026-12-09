// Procedural Arch Transit Gate generator (`ModelKind = 'station'`).
//
// Sleek twin-parabolic aerodynamic glider launch & magnetic transit gate pairing with Ringworld
// aerial soaring/autopilot corridors: a ~10.8 m wide x 13.6 m tall x 11.2 m deep landmark:
//   - Grounded stone-and-steel twin plinth piers (`x = ±4.15 m`, grounded flush on `y = 0.000 m`)
//     linked by a low stepped runway threshold apron & projecting `+z` aerodynamic magnetic launch
//     guideway prow (`z = -3.80 -> +7.40 m`, `maxZ > |minZ|`)
//   - Soaring twin-parabolic metallic & trim transit arches sweeping overhead (`y = 1.60 -> 13.60 m`)
//     braced by transverse aerodynamic struts and framing a suspended circular magnetic accelerator
//     coil ring (`r = 3.25 m`, 36-segment closed torus) with 12 accent induction nodes
//   - Elevated cantilevered translucent `glass` telemetry control canopy nestled along the `+z`
//     upper arch collar (`y = 10.60 -> 12.60 m`) with alloy ribs & dual flight-corridor beacons
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   magnetic launch guideway prow & telemetry canopy facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ARCH_TRANSIT_GATE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ARCH_TRANSIT_GATE_MATERIALS`. */
export const ARCH_TRANSIT_GATE_MATERIAL = {
  /** Sleek outer parabolic arch shells, launch guideway fairings, and canopy crown roof. */
  primary: 0,
  /** Recessed magnetic rail trough, inner arch soffits, and plinth machinery housings. */
  secondary: 1,
  /** Electromagnetic induction nodes, launch chevron markers, and corridor beacon bands. */
  accent: 2,
  /** Suspended magnetic accelerator torus coil, arch tie-struts, and telemetry antennas. */
  metal: 3,
  /** Aerodynamic arch leading-edge ribs, guideway side rails, and canopy structural mullions. */
  trim: 4,
  /** Heavy grounded stone plinth piers, stepped threshold apron, and anchor buttresses. */
  stone: 5,
  /** Cantilevered telemetry control canopy glazing and prow guidance beacon lenses. */
  glass: 6,
} as const;

export type ArchTransitGateMaterialId =
  (typeof ARCH_TRANSIT_GATE_MATERIAL)[keyof typeof ARCH_TRANSIT_GATE_MATERIAL];

/** Nominal bounding dimensions of the Arch Transit Gate (metres). */
export const ARCH_TRANSIT_GATE_SIZE = {
  widthM: 10.8,
  heightM: 13.6,
  depthM: 11.2,
} as const;

export interface ArchTransitGateModel {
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
  readonly mat: ArchTransitGateMaterialId;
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

function addOrientedBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: ArchTransitGateMaterialId,
  rollZ = 0,
  yawY = 0,
): void {
  const cr = Math.cos(rollZ);
  const sr = Math.sin(rollZ);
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
    const rx = lx * cr - ly * sr;
    const ry = lx * sr + ly * cr;
    return pt(cx + rx * cyw + lz * syw, cy + ry, cz - rx * syw + lz * cyw);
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
  mat: ArchTransitGateMaterialId,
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
  readonly mat?: ArchTransitGateMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: ArchTransitGateMaterialId,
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

/**
 * Closed swept tubular parabolic arch following `points[0..N-1]` with octagonal/decagonal section
 * (`rx` in-plane arch thickness, `rz` depth along Z) and closed end caps (single 2-manifold solid).
 */
function addSweptArch(
  acc: MeshAcc,
  points: readonly Vec3[],
  rx: number,
  rz: number,
  sides: number,
  mat: ArchTransitGateMaterialId,
): void {
  const nPts = points.length;
  if (nPts < 2) return;
  const verts: Vec3[] = [];
  const pStart = at(points, 0);
  const pEnd = at(points, nPts - 1);
  const cap0 = verts.length;
  verts.push(pt(pStart[0], pStart[1], pStart[2]));
  const ringStarts: number[] = [];

  for (let i = 0; i < nPts; i++) {
    const curr = at(points, i);
    const prev = at(points, Math.max(0, i - 1));
    const next = at(points, Math.min(nPts - 1, i + 1));
    const tang = normalize3(...sub3(next, prev));
    // Arch lies in an XY-dominant plane; binormal is near +Z.
    const binorm: Vec3 = [0, 0, 1];
    const norm = normalize3(...cross3(binorm, tang));
    const trueBinorm = normalize3(...cross3(tang, norm));
    ringStarts.push(verts.length);
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * TAU;
      const cn = Math.cos(ang) * rx;
      const sb = Math.sin(ang) * rz;
      verts.push(
        pt(
          curr[0] + norm[0] * cn + trueBinorm[0] * sb,
          curr[1] + norm[1] * cn + trueBinorm[1] * sb,
          curr[2] + norm[2] * cn + trueBinorm[2] * sb,
        ),
      );
    }
  }
  const cap1 = verts.length;
  verts.push(pt(pEnd[0], pEnd[1], pEnd[2]));

  const tris: TriSpec[] = [];
  const rStart0 = at(ringStarts, 0);
  for (let s = 0; s < sides; s++) {
    const sn = (s + 1) % sides;
    tris.push({
      a: cap0,
      b: rStart0 + sn,
      c: rStart0 + s,
      uvA: [0.5, 0],
      uvB: [(s + 1) / sides, 0],
      uvC: [s / sides, 0],
      mat,
    });
  }
  for (let i = 0; i < nPts - 1; i++) {
    const r0 = at(ringStarts, i);
    const r1 = at(ringStarts, i + 1);
    const v0 = i / (nPts - 1);
    const v1 = (i + 1) / (nPts - 1);
    for (let s = 0; s < sides; s++) {
      const sn = (s + 1) % sides;
      const u0 = s / sides;
      const u1 = (s + 1) / sides;
      tris.push(
        { a: r0 + s, b: r0 + sn, c: r1 + sn, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat },
        { a: r0 + s, b: r1 + sn, c: r1 + s, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat },
      );
    }
  }
  const rEnd = at(ringStarts, nPts - 1);
  for (let s = 0; s < sides; s++) {
    const sn = (s + 1) % sides;
    tris.push({
      a: cap1,
      b: rEnd + s,
      c: rEnd + sn,
      uvA: [0.5, 1],
      uvB: [s / sides, 1],
      uvC: [(s + 1) / sides, 1],
      mat,
    });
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
  mat: ArchTransitGateMaterialId,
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

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: ArchTransitGateMaterialId,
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

/**
 * Build the procedural Arch Transit Gate (`station`) mesh and material table.
 * Grounded on `y = 0`, symmetric across `x = 0`, magnetic launch guideway & telemetry canopy facing `+z`.
 */
export function buildArchTransitGateModel(): ArchTransitGateModel {
  const M = ARCH_TRANSIT_GATE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // 1. Twin grounded stone-and-steel arch plinth piers (`x = ±4.25 m`, grounded flush at `y = 0.000 m`).
  for (const side of [-1, 1] as const) {
    const px = side * 4.25;
    addTaperedBox(acc, px, 0.0, 0.0, 1.85, 1.15, 3.65, 0.92, 3.25, M.stone);
    addTaperedBox(acc, px, 0.0, 1.8, 2.52, 0.88, 3.08, 0.78, 2.86, M.secondary);
    addOrientedBox(acc, px, 2.58, 0.0, 0.84, 0.1, 2.94, M.trim);
    // Exterior flared stone anchor buttresses (`x = ±5.35 m`, grounded on `y = 0`).
    for (const bz of [-1.75, 1.75] as const) {
      addTaperedBox(acc, side * 5.24, bz, 0.0, 1.65, 0.36, 0.56, 0.18, 0.38, M.stone);
    }
    // High-visibility vertical corridor guideway pylon lights flanking the `+z` exit (`z = +3.35 m`).
    addLathe(
      acc,
      side * 3.88,
      3.35,
      12,
      [
        { y: 1.8, r: 0.24, mat: M.metal },
        { y: 3.15, r: 0.18, mat: M.trim },
        { y: 3.55, r: 0.2, mat: M.glass },
        { y: 3.74, r: 0.22, mat: M.accent },
        { y: 3.96, r: 0.04, mat: M.metal },
      ],
      M.metal,
    );
  }

  // 2. Low stepped runway threshold apron & projecting `+z` aerodynamic magnetic launch guideway prow (`z = -3.60..+7.40 m`).
  addTaperedBox(acc, 0, 0.45, 0.0, 0.52, 4.1, 3.45, 3.85, 3.2, M.stone);
  // Central cantilevered `+z` magnetic glider-launch guideway spine (`z = -3.40..+7.40 m`, `maxZ > |minZ|`).
  addOrientedBox(acc, 0, 0.72, 1.95, 2.05, 0.24, 5.15, M.secondary);
  addOrientedBox(acc, 0, 0.98, 2.05, 1.82, 0.09, 5.05, M.primary);
  // Twin grounded forward support pylons under the projecting `+z` launch prow (`z = +5.65 m`, grounded on `y = 0`).
  for (const side of [-1, 1] as const) {
    addTaperedBox(acc, side * 1.48, 5.65, 0.0, 0.68, 0.44, 0.78, 0.32, 0.58, M.stone);
    // Raised electromagnetic launch guide rails flanking the runway (`x = ±1.64 m`).
    addOrientedBox(acc, side * 1.64, 1.18, 2.1, 0.16, 0.16, 5.12, M.metal);
    addOrientedBox(acc, side * 1.64, 1.38, 2.1, 0.08, 0.06, 4.95, M.accent);
  }
  // 8 transverse electromagnetic acceleration induction bars along the launch runway (`z = -2.2..+6.6 m`).
  for (let i = 0; i < 8; i++) {
    const rz = -2.1 + i * 1.24;
    addOrientedBox(acc, 0, 1.09, rz, 1.42, 0.045, 0.14, i % 2 === 0 ? M.accent : M.metal);
  }
  // Aerodynamic tapered prow nose & forward guidance beacon (`z = +7.05..+7.45 m`).
  addOrientedBox(acc, 0, 0.86, 7.22, 1.25, 0.18, 0.24, M.trim);
  addLathe(
    acc,
    0,
    7.24,
    12,
    [
      { y: 1.0, r: 0.24, mat: M.metal },
      { y: 1.42, r: 0.22, mat: M.glass },
      { y: 1.58, r: 0.24, mat: M.accent },
      { y: 1.78, r: 0.04, mat: M.metal },
    ],
    M.metal,
  );

  // 3. Twin soaring parabolic transit arches sweeping overhead (`z = -1.65 m` & `z = +1.65 m`, `y = 2.40 -> 13.05 m`).
  const archSegs = 22;
  const frontPts: Vec3[] = [];
  const rearPts: Vec3[] = [];
  for (let i = 0; i <= archSegs; i++) {
    const u = -1 + (2 * i) / archSegs; // -1 .. +1
    const ax = u * 4.25;
    const ay = 2.4 + (1 - u * u) * 10.55; // exact parabolic arch peak at `y = 12.95 m`
    frontPts.push([ax, ay, 1.65]);
    rearPts.push([ax, ay, -1.65]);
  }
  addSweptArch(acc, frontPts, 0.44, 0.38, 12, M.primary);
  addSweptArch(acc, rearPts, 0.44, 0.38, 12, M.primary);

  // Inner parabolic metallic accent ribs tucked slightly inside each arch (`y = 2.40 -> 12.25 m`).
  const frontRib: Vec3[] = [];
  const rearRib: Vec3[] = [];
  for (let i = 0; i <= archSegs; i++) {
    const u = -1 + (2 * i) / archSegs;
    const ax = u * 3.82;
    const ay = 2.4 + (1 - u * u) * 9.82;
    frontRib.push([ax, ay, 1.42]);
    rearRib.push([ax, ay, -1.42]);
  }
  addSweptArch(acc, frontRib, 0.16, 0.14, 10, M.trim);
  addSweptArch(acc, rearRib, 0.16, 0.14, 10, M.trim);

  // 11 transverse aerodynamic tie-struts linking front and rear parabolic arches cleanly.
  for (let i = 2; i <= archSegs - 2; i += 2) {
    const fp = at(frontPts, i);
    const rp = at(rearPts, i);
    addStrut(
      acc,
      [rp[0], rp[1], rp[2] + 0.28],
      [fp[0], fp[1], fp[2] - 0.28],
      0.14,
      0.14,
      10,
      M.metal,
    );
  }

  // 4. Suspended circular magnetic transit accelerator coil ring (`center (0, 6.95, 0)`, `r = 3.18 m`).
  const coilCenter: Vec3 = [0, 6.95, 0];
  addTorusRing(acc, coilCenter, [1, 0, 0], [0, 1, 0], 3.18, 0.22, 0.28, 36, 12, M.metal);
  addTorusRing(acc, coilCenter, [1, 0, 0], [0, 1, 0], 2.9, 0.085, 0.12, 32, 8, M.accent);
  // 12 radial induction field-emitter nodes around the magnetic accelerator ring.
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * TAU;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    addOrientedBox(
      acc,
      ca * 3.24,
      6.95 + sa * 3.24,
      0,
      0.18,
      0.16,
      0.42,
      i % 2 === 0 ? M.accent : M.trim,
      ang,
    );
  }
  // 6 suspension tie-struts anchoring the accelerator ring radially to the twin arches (`±35°, ±60°, ±85°`).
  for (const side of [-1, 1] as const) {
    for (const [rx, ry, ax, ay] of [
      [2.85, 5.4, 3.62, 5.25],
      [2.52, 8.85, 3.05, 8.95],
      [1.25, 9.88, 1.52, 11.4],
    ] as const) {
      addStrut(acc, [side * rx, ry, 0.12], [side * ax, ay, 1.45], 0.085, 0.085, 8, M.metal);
      addStrut(acc, [side * rx, ry, -0.12], [side * ax, ay, -1.45], 0.085, 0.085, 8, M.metal);
    }
  }

  // 5. Cantilevered `+z` translucent `glass` telemetry control canopy atop the arch crown (`y = 11.45 -> 13.60 m`).
  //    Upper telemetry deck & structural collar spanning between front & rear arch crowns.
  addOrientedBox(acc, 0, 11.68, 0.35, 2.25, 0.22, 2.25, M.secondary);
  addOrientedBox(acc, 0, 11.94, 0.45, 2.08, 0.08, 2.15, M.trim);
  // Panoramic cantilevered translucent `glass` flight-telemetry control pod projecting toward `+z` (`z = -1.2..+2.85 m`).
  addTaperedBox(acc, 0, 0.72, 11.98, 13.05, 1.88, 1.88, 1.56, 1.62, M.glass);
  // 10 external alloy canopy rib frames flanking the telemetry glazing.
  for (let i = 0; i < 5; i++) {
    const mx = -1.48 + i * 0.74;
    addStrut(acc, [mx, 11.96, 2.62], [mx * 0.84, 13.08, 2.38], 0.055, 0.055, 8, M.trim);
    addStrut(acc, [mx, 11.96, -1.18], [mx * 0.84, 13.08, -0.94], 0.055, 0.055, 8, M.trim);
  }
  // Aerodynamic upper canopy roof cap & twin corridor telemetry masts reaching exact `y = 13.60 m`.
  addTaperedBox(acc, 0, 0.65, 13.02, 13.34, 1.98, 2.06, 1.42, 1.56, M.primary);
  addOrientedBox(acc, 0, 13.38, 0.65, 1.15, 0.07, 1.25, M.accent);
  for (const side of [-1, 1] as const) {
    addLathe(
      acc,
      side * 0.86,
      0.65,
      12,
      [
        { y: 13.32, r: 0.12, mat: M.metal },
        { y: 13.48, r: 0.08, mat: M.accent },
        { y: 13.6, r: 0.02, mat: M.metal },
      ],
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
    materials: ARCH_TRANSIT_GATE_MATERIALS,
  };
}
