// Procedural Canyon Wind Spire generator (`ModelKind = 'station'`).
//
// Sculpted aeolian wind-harvester & canyon weather spire pairing with `canyon-rift-v1` and
// `desert-dunes-v1`: a ~9.0 m wide x 14.2 m tall x 9.6 m deep atmospheric landmark:
//   - Stepped octagonal canyon sandstone bastion plinth grounded flush on `y = 0.000 m`, flanked
//     by 8 battered masonry buttresses and a projecting `+z` wind-tunnel intake porch with 5 entry
//     stairs & twin wind-deflector pylons (`maxZ > |minZ|`)
//   - Fluted stone-and-alloy weather spire core supporting twin symmetrical vertical helical
//     bronze Darrieus-style wind-harvester vanes (`x = ±1.85 m`, exact mirror-symmetric across `x = 0`)
//     anchored between lower and upper cantilevered rotor ring collars
//   - Elevated 16-mullion translucent `glass` barometer observation collar (`y = 9.40 -> 11.20 m`)
//     crowned by a faceted weather dome, anemometer ring & summit beacon reaching exact `y = 14.20 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   wind-tunnel intake porch facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CANYON_WIND_SPIRE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CANYON_WIND_SPIRE_MATERIALS`. */
export const CANYON_WIND_SPIRE_MATERIAL = {
  /** Upper spire shroud panels, intake porch lintel, and crowning weather-dome roof. */
  primary: 0,
  /** Recessed bastion masonry reveals, wind-tunnel soffit, and central shaft recesses. */
  secondary: 1,
  /** Helical rotor balance rings, anemometer cups, and summit beacon hazard bands. */
  accent: 2,
  /** Twin vertical helical bronze wind-vanes, rotor collars, mullions, and summit spire. */
  metal: 3,
  /** Bastion coping ledges, cantilever rotor brackets, and barometer collar sills. */
  trim: 4,
  /** Stepped canyon sandstone bastion plinth, corner buttresses, and entry stairs. */
  stone: 5,
  /** Elevated 16-mullion translucent barometer observation collar & summit lantern lens. */
  glass: 6,
} as const;

export type CanyonWindSpireMaterialId =
  (typeof CANYON_WIND_SPIRE_MATERIAL)[keyof typeof CANYON_WIND_SPIRE_MATERIAL];

/** Nominal bounding dimensions of the Canyon Wind Spire (metres). */
export const CANYON_WIND_SPIRE_SIZE = {
  widthM: 9.0,
  heightM: 14.2,
  depthM: 9.6,
} as const;

export interface CanyonWindSpireModel {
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
  readonly mat: CanyonWindSpireMaterialId;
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
  mat: CanyonWindSpireMaterialId,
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
  readonly mat?: CanyonWindSpireMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: CanyonWindSpireMaterialId,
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

/** Closed swept helical bronze wind-vane blade following `points[0..N-1]` with aerodynamic elliptical cross-section. */
function addSweptVane(
  acc: MeshAcc,
  points: readonly Vec3[],
  radA: number,
  radB: number,
  sides: number,
  mat: CanyonWindSpireMaterialId,
): void {
  const nPts = points.length;
  if (nPts < 2) return;
  const verts: Vec3[] = [];
  const p0 = at(points, 0);
  const pLast = at(points, nPts - 1);
  const cap0 = verts.length;
  verts.push(pt(p0[0], p0[1], p0[2]));
  const ringStarts: number[] = [];

  for (let i = 0; i < nPts; i++) {
    const curr = at(points, i);
    const prev = at(points, Math.max(0, i - 1));
    const next = at(points, Math.min(nPts - 1, i + 1));
    const tang = normalize3(...sub3(next, prev));
    // Radial outward direction from vertical axis `(curr[0], curr[2])` or fallback +X.
    const radLen = Math.hypot(curr[0], curr[2]);
    const outRef: Vec3 = radLen > 1e-4 ? [curr[0] / radLen, 0, curr[2] / radLen] : [1, 0, 0];
    const binorm = normalize3(...cross3(tang, outRef));
    const norm = normalize3(...cross3(binorm, tang));
    ringStarts.push(verts.length);
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * TAU;
      const cn = Math.cos(ang) * radA;
      const sb = Math.sin(ang) * radB;
      verts.push(
        pt(
          curr[0] + norm[0] * cn + binorm[0] * sb,
          curr[1] + norm[1] * cn + binorm[1] * sb,
          curr[2] + norm[2] * cn + binorm[2] * sb,
        ),
      );
    }
  }
  const cap1 = verts.length;
  verts.push(pt(pLast[0], pLast[1], pLast[2]));

  const tris: TriSpec[] = [];
  const r0Start = at(ringStarts, 0);
  for (let s = 0; s < sides; s++) {
    const sn = (s + 1) % sides;
    tris.push({
      a: cap0,
      b: r0Start + sn,
      c: r0Start + s,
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
  mat: CanyonWindSpireMaterialId,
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
  mat: CanyonWindSpireMaterialId,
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
 * Build the procedural Canyon Wind Spire (`station`) mesh and material table.
 * Grounded on `y = 0`, symmetric across `x = 0`, wind-tunnel intake porch facing `+z`.
 */
export function buildCanyonWindSpireModel(): CanyonWindSpireModel {
  const M = CANYON_WIND_SPIRE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const OCT_OFF = Math.PI / 8;

  // 1. Stepped octagonal canyon sandstone bastion plinth grounded flush at `y = 0.000 m`.
  addLathe(
    acc,
    0,
    0,
    8,
    [
      { y: 0.0, r: 4.5, mat: M.stone },
      { y: 1.05, r: 4.3, mat: M.stone },
      { y: 1.2, r: 4.14, mat: M.trim },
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
      { y: 1.15, r: 3.74, mat: M.stone },
      { y: 2.25, r: 3.48, mat: M.secondary },
      { y: 2.42, r: 3.36, mat: M.trim },
    ],
    M.stone,
    OCT_OFF,
  );

  // Eight battered masonry anchor buttresses around the octagonal bastion (`y = 0 -> 2.75 m`).
  for (let i = 0; i < 8; i++) {
    const ang = OCT_OFF + (i / 8) * TAU;
    const bx = Math.cos(ang) * 4.05;
    const bz = Math.sin(ang) * 4.05;
    addLathe(
      acc,
      bx,
      bz,
      6,
      [
        { y: 0.0, r: 0.48, mat: M.stone },
        { y: 2.35, r: 0.36, mat: M.stone },
        { y: 2.55, r: 0.4, mat: M.trim },
        { y: 2.75, r: 0.22, mat: M.accent },
      ],
      M.stone,
      ang,
    );
  }

  // 2. Projecting `+z` wind-tunnel intake porch & 5 entry stairs (`z = +2.85 -> +5.25 m`, `maxZ > |minZ|`).
  for (let step = 0; step < 5; step++) {
    const yBot = step === 0 ? 0.0 : step * 0.46 - 0.03;
    const yTop = (step + 1) * 0.46 + 0.02;
    const zCenter = 5.02 - step * 0.3;
    const hx = 1.28 - step * 0.03;
    addBox(acc, 0, (yBot + yTop) * 0.5, zCenter, hx, (yTop - yBot) * 0.5, 0.19, M.stone);
  }
  // Twin wind-deflector entrance pylons flanking `+z` porch + overhead intake hood lintel.
  for (const side of [-1, 1] as const) {
    addBox(acc, side * 1.48, 1.95, 4.18, 0.32, 1.95, 0.42, M.stone);
    addBox(acc, side * 1.48, 4.02, 4.18, 0.36, 0.14, 0.46, M.trim);
  }
  addBox(acc, 0, 4.18, 3.85, 1.88, 0.22, 0.92, M.primary);
  addBox(acc, 0, 4.44, 4.18, 1.42, 0.09, 0.42, M.accent);

  // 3. Fluted stone-and-alloy central weather spire shaft (`y = 2.35 -> 9.48 m`).
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 2.35, r: 1.72, mat: M.stone },
      { y: 3.1, r: 1.46, mat: M.secondary },
      { y: 3.35, r: 1.64, mat: M.trim },
      { y: 6.25, r: 1.32, mat: M.primary },
      { y: 6.45, r: 1.48, mat: M.metal },
      { y: 9.22, r: 1.18, mat: M.primary },
      { y: 9.48, r: 1.56, mat: M.trim },
    ],
    M.primary,
  );

  // 4. Twin symmetrical vertical helical bronze wind-vanes (`y = 3.55 -> 9.05 m`, mirror-symmetric across `x = 0`!).
  //    Lower & upper horizontal collector rotor torus rings (`r = 2.42 m`).
  addTorusRing(acc, [0, 3.62, 0], [1, 0, 0], [0, 0, 1], 2.42, 0.13, 0.13, 32, 10, M.metal);
  addTorusRing(acc, [0, 8.98, 0], [1, 0, 0], [0, 0, 1], 2.42, 0.13, 0.13, 32, 10, M.metal);
  addTorusRing(acc, [0, 6.3, 0], [1, 0, 0], [0, 0, 1], 2.66, 0.085, 0.085, 28, 8, M.accent);
  // 4 radial cantilever rotor arms per collar (`±x`, `±z`, starting on shaft `r = 1.18` out to ring `2.38`).
  for (const ry of [3.62, 8.98] as const) {
    for (let i = 0; i < 4; i++) {
      const ang = (i / 4) * TAU;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      addStrut(acc, [ca * 1.18, ry, sa * 1.18], [ca * 2.38, ry, sa * 2.38], 0.11, 0.09, 10, M.trim);
    }
  }
  // Twin mirror-symmetric swept vertical helical bronze blades (`side = +1` & `side = -1`, plus 2 secondary counter-blades!).
  const helixSegs = 24;
  for (const side of [-1, 1] as const) {
    for (const [zPhase, mat] of [
      [0.0, M.metal],
      [Math.PI, M.accent],
    ] as const) {
      const pts: Vec3[] = [];
      for (let i = 0; i <= helixSegs; i++) {
        const t = i / helixSegs;
        const y = 3.68 + t * 5.24;
        // Bow outward slightly in the middle (`r = 2.40 -> 2.74 -> 2.40 m`) like a sculptural Darrieus rotor.
        const bulge = Math.sin(t * Math.PI);
        const r = 2.4 + bulge * 0.34;
        // Exact mirror symmetry across `x = 0`: `x = side * cos(phi)`, `z = sin(phi)`!
        const phi = zPhase + (t - 0.5) * Math.PI * 0.85;
        pts.push([side * Math.cos(phi) * r, y, Math.sin(phi) * r]);
      }
      addSweptVane(acc, pts, 0.12, 0.24, 10, mat);
    }
  }

  // 5. Elevated 16-mullion translucent `glass` barometer observation collar (`y = 9.45 -> 11.45 m`).
  addLathe(
    acc,
    0,
    0,
    24,
    [
      { y: 9.45, r: 1.54, mat: M.trim },
      { y: 9.72, r: 1.72, mat: M.metal },
    ],
    M.metal,
  );
  addLathe(
    acc,
    0,
    0,
    24,
    [
      { y: 9.68, r: 1.48, mat: M.glass },
      { y: 11.38, r: 1.48, mat: M.glass },
    ],
    M.glass,
  );
  // 16 vertical barometer collar mullions positioned cleanly outside the glass (`r = 1.56 m`).
  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * TAU;
    const mx = Math.cos(ang) * 1.56;
    const mz = Math.sin(ang) * 1.56;
    addLathe(
      acc,
      mx,
      mz,
      8,
      [
        { y: 9.66, r: 0.048, mat: M.metal },
        { y: 11.4, r: 0.048, mat: M.metal },
      ],
      M.metal,
    );
  }

  // 6. Crowning faceted weather dome, anemometer arms & summit beacon reaching exact `y = 14.20 m`.
  addLathe(
    acc,
    0,
    0,
    24,
    [
      { y: 11.34, r: 1.88, mat: M.trim },
      { y: 11.56, r: 1.82, mat: M.primary },
      { y: 12.18, r: 1.18, mat: M.primary },
      { y: 12.48, r: 0.56, mat: M.metal },
      { y: 12.88, r: 0.42, mat: M.glass },
      { y: 13.12, r: 0.48, mat: M.accent },
      { y: 13.56, r: 0.16, mat: M.metal },
      { y: 14.2, r: 0.025, mat: M.metal },
    ],
    M.primary,
  );
  // 4 radial anemometer cup arms projecting cleanly from the summit collar (`y = 13.26 m`).
  for (let i = 0; i < 4; i++) {
    const ang = Math.PI / 4 + (i / 4) * TAU;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    addStrut(
      acc,
      [ca * 0.24, 13.26, sa * 0.24],
      [ca * 0.96, 13.26, sa * 0.96],
      0.04,
      0.032,
      8,
      M.metal,
    );
    addLathe(
      acc,
      ca * 1.02,
      sa * 1.02,
      8,
      [
        { y: 13.14, r: 0.06, mat: M.accent },
        { y: 13.26, r: 0.14, mat: M.accent },
        { y: 13.38, r: 0.06, mat: M.accent },
      ],
      M.accent,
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
    materials: CANYON_WIND_SPIRE_MATERIALS,
  };
}
