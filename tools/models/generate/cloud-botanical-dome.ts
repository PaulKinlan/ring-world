// Procedural Cloud Botanical Dome generator (`ModelKind = 'ruin'`).
//
// Octagonal timber-and-stone terraced botanical conservatory pairing with `cloud-forest-v1`,
// `terraced-garden-v1`, and `oneill-banded-v1`: a ~9.8 m wide x 10.8 m tall x 10.6 m deep ruin:
//   - Stepped 2-tier octagonal stone conservatory terrace grounded flush on `y = 0.000 m`, framed
//     by 8 buttressed raised stone planter beds and carved timber coping sills
//   - Projecting `+z` arched colonnade entry portico (`z = +3.25 -> +5.30 m`, `maxZ > |minZ|`)
//     with 5 ascending stone stairs, twin fluted timber columns, and a segmented stone arch
//   - Octagonal timber-and-stone conservatory drum (`y = 1.60 -> 5.40 m`) with 8 corner piers,
//     8 panoramic arched conservatory glazing bays (`glass`), and projecting eaves cornice
//   - Soaring faceted translucent `glass` botanical dome cupola (`y = 5.30 -> 10.80 m`) framed by
//     8 curved meridian bronze-and-timber dome ribs, mid-latitude collar ring & zenith lantern
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   arched colonnade entry portico facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CLOUD_BOTANICAL_DOME_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CLOUD_BOTANICAL_DOME_MATERIALS`. */
export const CLOUD_BOTANICAL_DOME_MATERIAL = {
  /** Conservatory roof eaves, portico entablature, and terraced planter cap slabs. */
  primary: 0,
  /** Recessed masonry spandrels, planter bed soil ledges, and cornice soffits. */
  secondary: 1,
  /** Portico keystone emblem, dome rib finial bosses, and zenith lantern crown rings. */
  accent: 2,
  /** Curved meridian dome rib spines, tension collar ring, and zenith weather finial. */
  metal: 3,
  /** Fluted conservatory timber columns, cornice brackets, and glazing frame mullions. */
  trim: 4,
  /** Stepped octagonal conservatory terrace, buttressed planter beds, and entry stairs. */
  stone: 5,
  /** Panoramic conservatory drum glazing, faceted botanical dome cupola, and zenith lantern. */
  glass: 6,
} as const;

export type CloudBotanicalDomeMaterialId =
  (typeof CLOUD_BOTANICAL_DOME_MATERIAL)[keyof typeof CLOUD_BOTANICAL_DOME_MATERIAL];

/** Nominal bounding dimensions of the Cloud Botanical Dome (metres). */
export const CLOUD_BOTANICAL_DOME_SIZE = {
  widthM: 9.8,
  heightM: 10.8,
  depthM: 10.6,
} as const;

export interface CloudBotanicalDomeModel {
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
  readonly mat: CloudBotanicalDomeMaterialId;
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
  mat: CloudBotanicalDomeMaterialId,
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

interface LatheRing {
  readonly y: number;
  readonly r: number;
  readonly mat?: CloudBotanicalDomeMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: CloudBotanicalDomeMaterialId,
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
  mat: CloudBotanicalDomeMaterialId,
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
  mat: CloudBotanicalDomeMaterialId,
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
 * Build the procedural Cloud Botanical Dome (`ruin`) mesh and material table.
 * Grounded on `y = 0`, symmetric across `x = 0`, arched colonnade entry portico facing `+z`.
 */
export function buildCloudBotanicalDomeModel(): CloudBotanicalDomeModel {
  const M = CLOUD_BOTANICAL_DOME_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // Angle offset `Math.PI / 8` places flat octagonal faces at ±x and ±z (strictly x-symmetric).
  const OCT_OFF = Math.PI / 8;

  // 1. Stepped 2-tier octagonal stone conservatory terrace grounded flush at `y = 0.000 m`.
  addLathe(
    acc,
    0,
    0,
    8,
    [
      { y: 0.0, r: 4.9, mat: M.stone },
      { y: 0.78, r: 4.78, mat: M.stone },
      { y: 0.9, r: 4.66, mat: M.trim },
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
      { y: 0.86, r: 4.24, mat: M.stone },
      { y: 1.56, r: 4.12, mat: M.primary },
      { y: 1.68, r: 4.02, mat: M.trim },
    ],
    M.primary,
    OCT_OFF,
  );

  // 7 buttressed raised stone botanical planter beds around the non-entry octagonal faces (`i != 2` which is +z).
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * TAU; // flat-face normals: i=2 is +z (ang = PI/2)!
    if (i === 2) continue;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const yaw = Math.atan2(ca, sa);
    // Raised stone planter trough & coping rim grounded on terrace (`y = 0.84 -> 1.88 m`).
    addOrientedBox(acc, ca * 4.12, 1.36, sa * 4.12, 1.15, 0.52, 0.44, M.stone, 0, yaw);
    addOrientedBox(acc, ca * 4.12, 1.92, sa * 4.12, 1.22, 0.08, 0.5, M.trim, 0, yaw);
    addOrientedBox(acc, ca * 4.12, 1.82, sa * 4.12, 0.96, 0.1, 0.3, M.secondary, 0, yaw);
  }

  // 2. Projecting `+z` arched colonnade entry portico (`z = +3.55 -> +5.45 m`, `maxZ > |minZ|`).
  for (let step = 0; step < 5; step++) {
    const yBot = step === 0 ? 0.0 : step * 0.34 - 0.02;
    const yTop = (step + 1) * 0.34 + 0.01;
    const zCenter = 5.28 - step * 0.28;
    const hx = 1.48 - step * 0.03;
    addOrientedBox(acc, 0, (yBot + yTop) * 0.5, zCenter, hx, (yTop - yBot) * 0.5, 0.19, M.stone);
  }
  // Twin fluted timber portico columns flanking the `+z` entrance (`x = ±1.48 m, z = +4.48 m`, grounded on `y = 0`).
  for (const side of [-1, 1] as const) {
    addLathe(
      acc,
      side * 1.48,
      4.48,
      14,
      [
        { y: 0.0, r: 0.44, mat: M.stone },
        { y: 1.48, r: 0.36, mat: M.stone },
        { y: 1.66, r: 0.32, mat: M.secondary },
        { y: 4.68, r: 0.24, mat: M.trim },
        { y: 4.92, r: 0.34, mat: M.primary },
        { y: 5.08, r: 0.38, mat: M.metal },
      ],
      M.trim,
    );
  }
  // Portico entablature roof canopy & segmented stone arch over `+z` colonnade (`z = +4.48 m`).
  addOrientedBox(acc, 0, 5.26, 4.18, 2.02, 0.22, 0.94, M.primary);
  addOrientedBox(acc, 0, 5.52, 4.18, 1.84, 0.1, 0.82, M.trim);
  for (let i = 0; i < 7; i++) {
    const frac = (i + 0.5) / 7;
    const ang = frac * Math.PI;
    const isKey = i === 3;
    const vx = Math.cos(ang) * 1.24;
    const vy = 4.02 + Math.sin(ang) * 0.96;
    addOrientedBox(
      acc,
      vx,
      vy,
      4.56,
      isKey ? 0.22 : 0.18,
      isKey ? 0.3 : 0.22,
      0.24,
      isKey ? M.accent : M.stone,
      ang - Math.PI * 0.5,
    );
  }

  // 3. Octagonal timber-and-stone conservatory drum (`y = 1.62 -> 5.45 m`) + panoramic `glass` bays.
  //    Lower stone wainscoting wall ring (`y = 1.62 -> 2.48 m`).
  addLathe(
    acc,
    0,
    0,
    8,
    [
      { y: 1.62, r: 3.68, mat: M.stone },
      { y: 2.38, r: 3.62, mat: M.secondary },
      { y: 2.52, r: 3.74, mat: M.trim },
    ],
    M.stone,
    OCT_OFF,
  );
  // Panoramic 16-sided translucent `glass` conservatory glazing drum (`y = 2.48 -> 5.28 m`).
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 2.48, r: 3.36, mat: M.glass },
      { y: 5.28, r: 3.36, mat: M.glass },
    ],
    M.glass,
    OCT_OFF,
  );
  // 8 heavy fluted corner timber-and-stone piers framing the conservatory bays (`r = 3.68 m`).
  for (let i = 0; i < 8; i++) {
    const ang = OCT_OFF + (i / 8) * TAU;
    const px = Math.cos(ang) * 3.68;
    const pz = Math.sin(ang) * 3.68;
    addLathe(
      acc,
      px,
      pz,
      12,
      [
        { y: 1.6, r: 0.34, mat: M.stone },
        { y: 2.45, r: 0.28, mat: M.secondary },
        { y: 5.15, r: 0.24, mat: M.trim },
        { y: 5.42, r: 0.32, mat: M.metal },
      ],
      M.trim,
    );
  }
  // 8 slender intermediate vertical mullions bisecting each glazing bay (`r = 3.46 m`).
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * TAU;
    const mx = Math.cos(ang) * 3.46;
    const mz = Math.sin(ang) * 3.46;
    addLathe(
      acc,
      mx,
      mz,
      8,
      [
        { y: 2.48, r: 0.06, mat: M.metal },
        { y: 5.28, r: 0.06, mat: M.metal },
      ],
      M.metal,
    );
  }
  // Overhanging octagonal eaves cornice ring crowning the conservatory drum (`y = 5.24 -> 5.76 m`).
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 5.24, r: 3.62, mat: M.secondary },
      { y: 5.42, r: 4.16, mat: M.trim },
      { y: 5.66, r: 4.06, mat: M.primary },
      { y: 5.82, r: 3.62, mat: M.metal },
    ],
    M.primary,
    OCT_OFF,
  );

  // 4. Soaring faceted translucent `glass` botanical dome cupola (`y = 5.72 -> 9.35 m`, 16-sided faceted dome).
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 5.72, r: 3.38, mat: M.glass },
      { y: 6.45, r: 3.22, mat: M.glass },
      { y: 7.25, r: 2.86, mat: M.glass },
      { y: 8.02, r: 2.26, mat: M.glass },
      { y: 8.68, r: 1.54, mat: M.glass },
      { y: 9.22, r: 0.88, mat: M.glass },
    ],
    M.glass,
    OCT_OFF,
  );
  // Mid-latitude horizontal bronze tension ring encircling the faceted dome (`y = 7.28 m`, `r = 2.96 m`).
  addTorusRing(acc, [0, 7.28, 0], [1, 0, 0], [0, 0, 1], 2.96, 0.09, 0.1, 32, 10, M.metal);

  // 8 segmented curved meridian bronze-and-timber dome ribs arching cleanly outside the glass dome.
  for (let i = 0; i < 8; i++) {
    const ang = OCT_OFF + (i / 8) * TAU;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    // 3 non-touching arched segments per meridian rib (staggered slightly so zero vertex welding!).
    addStrut(acc, [ca * 3.52, 5.78, sa * 3.52], [ca * 3.04, 7.2, sa * 3.04], 0.11, 0.1, 10, M.trim);
    addStrut(
      acc,
      [ca * 2.96, 7.36, sa * 2.96],
      [ca * 2.18, 8.26, sa * 2.18],
      0.095,
      0.085,
      10,
      M.metal,
    );
    addStrut(acc, [ca * 2.1, 8.34, sa * 2.1], [ca * 0.98, 9.24, sa * 0.98], 0.08, 0.07, 10, M.trim);
  }

  // 5. Crowning octagonal translucent `glass` zenith cupola lantern & bronze finial (`y = 9.16 -> 10.80 m`).
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 9.16, r: 1.08, mat: M.trim },
      { y: 9.36, r: 0.92, mat: M.metal },
      { y: 9.42, r: 0.78, mat: M.glass },
      { y: 10.02, r: 0.76, mat: M.glass },
      { y: 10.08, r: 1.04, mat: M.primary },
      { y: 10.36, r: 0.56, mat: M.primary },
      { y: 10.52, r: 0.24, mat: M.accent },
      { y: 10.8, r: 0.03, mat: M.metal },
    ],
    M.primary,
    OCT_OFF,
  );

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: CLOUD_BOTANICAL_DOME_MATERIALS,
  };
}
