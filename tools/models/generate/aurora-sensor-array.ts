// Procedural Aurora Sensor Array generator (`ModelKind = 'station'`).
//
// Cryo-insulated polar & ring-rim magnetosphere observatory pairing with `glacial-icecap-v1`,
// `alpine-fjord-v1`, and `ring-v1` rim aurora vistas: a ~10.4 m wide x 14.6 m tall x 10.2 m deep
// research station:
//   - Stepped octagonal permafrost foundation plinth grounded flush on `y = 0.000 m`, braced by
//     8 radiating stone anchor piers and a projecting `+z` insulated airlock entry stair & ramp
//   - Cryo-insulated octagonal observatory module with beveled armor wall facets, 8 corner structural
//     buttress ribs, rear/flank cryogenic radiator fin banks, and `+z` airlock vestibule with viewports
//   - Central translucent `glass` all-sky aurora camera cupola: panoramic 20-sided glass drum +
//     18-sided hemispherical geodesic glass dome framed by 8 curved external bronze meridian ribs
//     and an equatorial telemetry collar
//   - Twin mirror-symmetric parabolic magnetosphere dishes mounted on elevated port/starboard gimbal
//     pedestals (`x = ±3.65 m`), canted skyward toward `+z` with double-walled closed-shell parabolic
//     reflectors, perimeter trim tori, 3-strut feed tripods, receiver horns, and rear counterweights
//   - Rear-central lattice telemetry mast rising to exact `y = 14.60 m` with twin magnetometer torus
//     rings, 3 stacked dipole cross-arm arrays, diagonal roof stays, and summit aurora beacon sphere
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   airlock vestibule & dish sightlines facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const AURORA_SENSOR_ARRAY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `AURORA_SENSOR_ARRAY_MATERIALS`. */
export const AURORA_SENSOR_ARRAY_MATERIAL = {
  /** Cryo-insulated octagonal observatory armor panels, airlock housing, and deck parapet. */
  primary: 0,
  /** Sub-floor thermal-break collar, cryogenic radiator fin banks, and dish counterweight drums. */
  secondary: 1,
  /** Dish feed-horn emitter cones, airlock beacons, mast status rings, and summit calibration sphere. */
  accent: 2,
  /** Parabolic magnetosphere dishes, gimbal yokes, cupola ribs, and telemetry mast lattice. */
  metal: 3,
  /** Octagonal corner buttresses, dish rim tori, handrail parapet caps, and airlock frame. */
  trim: 4,
  /** Grounded permafrost foundation plinth, 8 radial anchor piers, and `+z` entry steps. */
  stone: 5,
  /** Central all-sky aurora camera glass cupola, panoramic ring, and airlock viewport panes. */
  glass: 6,
} as const;

export type AuroraSensorArrayMaterialId =
  (typeof AURORA_SENSOR_ARRAY_MATERIAL)[keyof typeof AURORA_SENSOR_ARRAY_MATERIAL];

/** Nominal bounding dimensions of the Aurora Sensor Array (metres). */
export const AURORA_SENSOR_ARRAY_SIZE = {
  widthM: 10.4,
  heightM: 14.6,
  depthM: 10.2,
} as const;

export interface AuroraSensorArrayModel {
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
  readonly mat: AuroraSensorArrayMaterialId;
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
  mat: AuroraSensorArrayMaterialId,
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
  readonly mat?: AuroraSensorArrayMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: AuroraSensorArrayMaterialId,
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
  mat: AuroraSensorArrayMaterialId,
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
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const off = add3(scale3(u, ca * r0), scale3(v, sa * r0));
    verts.push(add3(p0, off));
  }
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const off = add3(scale3(u, ca * r1), scale3(v, sa * r1));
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
      {
        a: i,
        b: next,
        c: sides + next,
        uvA: [u0, 0],
        uvB: [u1, 0],
        uvC: [u1, 1],
        mat,
      },
      {
        a: i,
        b: sides + next,
        c: sides + i,
        uvA: [u0, 0],
        uvB: [u1, 1],
        uvC: [u0, 1],
        mat,
      },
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

function addTorusFrame(
  acc: MeshAcc,
  center: Vec3,
  uAxis: Vec3,
  vAxis: Vec3,
  nAxis: Vec3,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: AuroraSensorArrayMaterialId,
): void {
  const verts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const a = (i / majorSegs) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const radial = add3(scale3(uAxis, ca), scale3(vAxis, sa));
    const ringCenter = add3(center, scale3(radial, majorR));
    for (let j = 0; j < minorSegs; j++) {
      const b = (j / minorSegs) * TAU;
      const cb = Math.cos(b);
      const sb = Math.sin(b);
      const offset = add3(scale3(radial, cb * minorR), scale3(nAxis, sb * minorR));
      verts.push(add3(ringCenter, offset));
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

/** Closed double-walled parabolic dish solid oriented along local basis `(uAxis, vAxis, aimAxis)`. */
function addParabolicDish(
  acc: MeshAcc,
  vertexCenter: Vec3,
  uAxis: Vec3,
  vAxis: Vec3,
  aimAxis: Vec3,
  radius: number,
  depth: number,
  shellThick: number,
  sides: number,
  radialSteps: number,
  frontMat: AuroraSensorArrayMaterialId,
  backMat: AuroraSensorArrayMaterialId,
): void {
  // Profile runs from front apex (r = 0.08 -> radius) around outer lip to back apex (radius -> 0.08),
  // capped cleanly at front center and back center so it is a closed 2-manifold thick shell.
  const rings: { r: number; z: number; mat: AuroraSensorArrayMaterialId }[] = [];
  for (let k = 0; k <= radialSteps; k++) {
    const t = k / radialSteps;
    const r = 0.14 + (radius - 0.14) * t;
    const z = depth * (r / radius) * (r / radius);
    rings.push({ r, z, mat: frontMat });
  }
  // Outer bevel lip
  rings.push({ r: radius + 0.04, z: depth - shellThick * 0.35, mat: backMat });
  for (let k = radialSteps; k >= 0; k--) {
    const t = k / radialSteps;
    const r = 0.14 + (radius - 0.14) * t;
    const z = depth * (r / radius) * (r / radius) - shellThick * (1.25 - 0.35 * t);
    rings.push({ r, z, mat: backMat });
  }

  const verts: Vec3[] = [];
  const ringStarts: number[] = [];
  for (const ring of rings) {
    ringStarts.push(verts.length);
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * TAU;
      const rad = add3(scale3(uAxis, Math.cos(a) * ring.r), scale3(vAxis, Math.sin(a) * ring.r));
      verts.push(add3(add3(vertexCenter, rad), scale3(aimAxis, ring.z)));
    }
  }
  const frontHub = verts.length;
  verts.push(add3(vertexCenter, scale3(aimAxis, 0.01)));
  const backHub = verts.length;
  verts.push(add3(vertexCenter, scale3(aimAxis, -shellThick * 1.32)));

  const tris: TriSpec[] = [];
  const firstStart = at(ringStarts, 0);
  const lastStart = at(ringStarts, rings.length - 1);
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push(
      {
        a: frontHub,
        b: firstStart + i,
        c: firstStart + next,
        uvA: [0.5, 0.5],
        uvB: [u0, 0],
        uvC: [u1, 0],
        mat: frontMat,
      },
      {
        a: backHub,
        b: lastStart + next,
        c: lastStart + i,
        uvA: [0.5, 0.5],
        uvB: [u1, 1],
        uvC: [u0, 1],
        mat: backMat,
      },
    );
  }
  for (let k = 0; k < rings.length - 1; k++) {
    const s0 = at(ringStarts, k);
    const s1 = at(ringStarts, k + 1);
    const v0 = k / (rings.length - 1);
    const v1 = (k + 1) / (rings.length - 1);
    const segMat = at(rings, k).mat;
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

/** Build a closed curved dome meridian rib from base angle `phi` up to crown ring. */
function addDomeMeridianRib(
  acc: MeshAcc,
  cx: number,
  cz: number,
  baseY: number,
  domeR: number,
  phi: number,
  halfW: number,
  thick: number,
  steps: number,
  mat: AuroraSensorArrayMaterialId,
): void {
  const cp = Math.cos(phi);
  const sp = Math.sin(phi);
  const tx = -sp;
  const tz = cp;
  const verts: Vec3[] = [];
  // Theta from 0.08 to 1.38 rad (just below zenith crown collar so ribs never touch at apex)
  const tStart = 0.06;
  const tEnd = 1.36;
  for (let k = 0; k <= steps; k++) {
    const theta = tStart + ((tEnd - tStart) * k) / steps;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    const rIn = domeR + 0.03;
    const rOut = domeR + 0.03 + thick;
    const yIn = baseY + rIn * st;
    const yOut = baseY + rOut * st;
    const radIn = rIn * ct;
    const radOut = rOut * ct;
    const inC: Vec3 = [cx + cp * radIn, yIn, cz + sp * radIn];
    const outC: Vec3 = [cx + cp * radOut, yOut, cz + sp * radOut];
    verts.push(
      [inC[0] - tx * halfW, inC[1], inC[2] - tz * halfW],
      [inC[0] + tx * halfW, inC[1], inC[2] + tz * halfW],
      [outC[0] + tx * halfW, outC[1], outC[2] + tz * halfW],
      [outC[0] - tx * halfW, outC[1], outC[2] - tz * halfW],
    );
  }
  const tris: TriSpec[] = [];
  for (let k = 0; k < steps; k++) {
    const b0 = k * 4;
    const b1 = (k + 1) * 4;
    const v0 = k / steps;
    const v1 = (k + 1) / steps;
    for (let side = 0; side < 4; side++) {
      const sn = (side + 1) % 4;
      const u0 = side / 4;
      const u1 = (side + 1) / 4;
      tris.push(
        {
          a: b0 + side,
          b: b0 + sn,
          c: b1 + sn,
          uvA: [u0, v0],
          uvB: [u1, v0],
          uvC: [u1, v1],
          mat,
        },
        {
          a: b0 + side,
          b: b1 + sn,
          c: b1 + side,
          uvA: [u0, v0],
          uvB: [u1, v1],
          uvC: [u0, v1],
          mat,
        },
      );
    }
  }
  // End caps
  const e = steps * 4;
  tris.push(
    { a: 0, b: 3, c: 2, uvA: [0, 0], uvB: [0, 1], uvC: [1, 1], mat },
    { a: 0, b: 2, c: 1, uvA: [0, 0], uvB: [1, 1], uvC: [1, 0], mat },
    { a: e + 0, b: e + 1, c: e + 2, uvA: [0, 0], uvB: [1, 0], uvC: [1, 1], mat },
    { a: e + 0, b: e + 2, c: e + 3, uvA: [0, 0], uvB: [1, 1], uvC: [0, 1], mat },
  );
  emitSolid(acc, verts, tris);
}

/**
 * Generate the deterministic Aurora Sensor Array procedural 3D model.
 */
export function buildAuroraSensorArrayModel(): AuroraSensorArrayModel {
  const M = AURORA_SENSOR_ARRAY_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // 1. Grounded stepped octagonal permafrost foundation plinth (flush on y = 0.000 m)
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 0.0, r: 4.15, mat: M.stone },
      { y: 0.42, r: 4.02, mat: M.stone },
      { y: 0.48, r: 3.74, mat: M.stone },
      { y: 0.88, r: 3.64, mat: M.secondary },
      { y: 0.94, r: 3.45, mat: M.secondary },
    ],
    M.stone,
    Math.PI / 16,
  );

  // 8 radial permafrost anchor piers around the foundation (exact x = 0 symmetry via phase PI/8)
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addBox(acc, ca * 3.92, 0.24, sa * 3.92, 0.72, 0.48, 0.92, M.stone, -a);
    addBox(acc, ca * 3.52, 0.62, sa * 3.52, 0.46, 0.52, 0.68, M.trim, -a);
  }

  // 2. Cryo-insulated octagonal observatory main module (y = 0.90..3.92 m)
  addLathe(
    acc,
    0,
    0,
    16,
    [
      { y: 0.9, r: 3.38, mat: M.secondary },
      { y: 1.18, r: 3.52, mat: M.primary },
      { y: 3.36, r: 3.34, mat: M.primary },
      { y: 3.62, r: 3.58, mat: M.trim },
      { y: 3.92, r: 3.52, mat: M.primary },
    ],
    M.primary,
    Math.PI / 16,
  );

  // 8 corner vertical cryo-buttress ribs + perimeter deck cryo-status markers
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      [ca * 3.62, 0.84, sa * 3.62],
      [ca * 3.44, 3.88, sa * 3.44],
      0.16,
      0.13,
      8,
      M.trim,
    );
    addBox(acc, ca * 3.36, 4.02, sa * 3.36, 0.22, 0.22, 0.22, M.accent, -a);
  }

  // Upper observation deck parapet ring & handrail stanchions
  addTorusFrame(acc, [0, 4.18, 0], [1, 0, 0], [0, 0, 1], [0, 1, 0], 3.38, 0.06, 24, 6, M.trim);

  // Cryogenic radiator fin banks on the rear/flank faces (symmetric across x = 0)
  for (const side of [-1, 1] as const) {
    for (let f = 0; f < 5; f++) {
      const zFin = -1.75 - f * 0.28;
      const xFin = side * (2.92 - f * 0.16);
      addBox(acc, xFin, 2.26, zFin, 0.12, 1.56, 0.44, M.secondary, side * 0.58);
    }
  }

  // 3. Projecting `+z` insulated airlock vestibule & stepped permafrost entry stair
  // (ensures clear +z forward alignment with maxZ > |minZ|)
  addBox(acc, 0, 2.22, 3.62, 2.36, 2.52, 1.62, M.primary);
  addBox(acc, 0, 3.56, 3.66, 2.56, 0.26, 1.82, M.trim);
  // Airlock door recess & frame
  addBox(acc, 0, 2.02, 4.44, 1.38, 1.98, 0.16, M.secondary);
  addBox(acc, -0.78, 2.04, 4.46, 0.18, 2.12, 0.22, M.trim);
  addBox(acc, 0.78, 2.04, 4.46, 0.18, 2.12, 0.22, M.trim);
  addBox(acc, 0, 3.12, 4.48, 1.78, 0.22, 0.26, M.trim);
  // Twin airlock glass viewports + accent status bar above portal
  addBox(acc, -0.34, 2.32, 4.53, 0.36, 0.52, 0.08, M.glass);
  addBox(acc, 0.34, 2.32, 4.53, 0.36, 0.52, 0.08, M.glass);
  addBox(acc, 0, 3.3, 4.54, 1.12, 0.12, 0.1, M.accent);
  // 5 stepped entry stairs reaching z = +5.62 m (each step inset in width for 0 shared vertices)
  for (let s = 0; s < 5; s++) {
    const stepTopY = 0.94 - s * 0.18;
    const stepW = 2.08 - s * 0.04;
    const stepZ = 4.52 + s * 0.26;
    addBox(acc, 0, stepTopY * 0.5, stepZ, stepW, stepTopY, 0.34, M.stone);
  }
  // Twin entry stair handrails (symmetric across x = 0)
  for (const side of [-1, 1] as const) {
    addStrut(acc, [side * 1.06, 1.56, 4.42], [side * 1.06, 0.78, 5.56], 0.045, 0.045, 6, M.metal);
    addBox(acc, side * 1.06, 0.42, 5.56, 0.16, 0.84, 0.16, M.stone);
    addBox(acc, side * 1.06, 0.9, 5.56, 0.18, 0.14, 0.18, M.accent);
  }

  // 4. Central translucent `glass` all-sky aurora camera cupola (x = 0, z = +0.28 m)
  const cupZ = 0.28;
  // Base collar
  addLathe(
    acc,
    0,
    cupZ,
    20,
    [
      { y: 3.86, r: 2.32, mat: M.secondary },
      { y: 4.18, r: 2.24, mat: M.trim },
      { y: 4.32, r: 2.08, mat: M.trim },
    ],
    M.trim,
  );
  // Panoramic glass observation drum (y = 4.28..5.16 m)
  addLathe(
    acc,
    0,
    cupZ,
    20,
    [
      { y: 4.28, r: 1.94, mat: M.glass },
      { y: 5.16, r: 1.94, mat: M.glass },
    ],
    M.glass,
  );
  // 10 external mullions around the panoramic glass drum (radially outset by 0.08 m -> 0 shared verts)
  for (let i = 0; i < 10; i++) {
    const a = (i + 0.5) * (TAU / 10);
    addStrut(
      acc,
      [Math.cos(a) * 2.04, 4.22, cupZ + Math.sin(a) * 2.04],
      [Math.cos(a) * 2.04, 5.22, cupZ + Math.sin(a) * 2.04],
      0.055,
      0.055,
      6,
      M.trim,
    );
  }
  // Equatorial metal telemetry collar torus between panoramic drum and hemispherical dome
  addTorusFrame(acc, [0, 5.2, cupZ], [1, 0, 0], [0, 0, 1], [0, 1, 0], 2.02, 0.11, 18, 6, M.metal);

  // Hemispherical translucent glass all-sky camera dome (y = 5.18..7.08 m, 18 sides x 5 rings)
  const domeBaseY = 5.18;
  const domeR = 1.9;
  const domeRings: LatheRing[] = [];
  for (let k = 0; k <= 5; k++) {
    const theta = (k / 5) * (Math.PI * 0.46);
    domeRings.push({
      y: domeBaseY + Math.sin(theta) * domeR,
      r: Math.max(0.24, Math.cos(theta) * domeR),
      mat: M.glass,
    });
  }
  addLathe(acc, 0, cupZ, 18, domeRings, M.glass);

  // 8 curved external bronze meridian dome ribs (symmetric across x = 0)
  for (let i = 0; i < 8; i++) {
    const phi = (i + 0.5) * (TAU / 8);
    addDomeMeridianRib(acc, 0, cupZ, domeBaseY, domeR, phi, 0.045, 0.075, 4, M.metal);
  }
  // Zenith optical aperture cap & internal all-sky camera optical housing
  addLathe(
    acc,
    0,
    cupZ,
    16,
    [
      { y: 6.96, r: 0.42, mat: M.metal },
      { y: 7.16, r: 0.36, mat: M.trim },
      { y: 7.26, r: 0.22, mat: M.accent },
    ],
    M.metal,
  );
  // Internal optical lens turret visible inside the cupola
  addLathe(
    acc,
    0,
    cupZ,
    12,
    [
      { y: 4.3, r: 0.72, mat: M.secondary },
      { y: 5.05, r: 0.56, mat: M.metal },
      { y: 5.55, r: 0.42, mat: M.accent },
    ],
    M.secondary,
  );

  // 5. Twin mirror-symmetric parabolic magnetosphere dish assemblies (x = ±3.65 m, z = +0.20 m)
  // Aimed skyward (~36 deg above horizon) and slightly outward + forward toward +z
  for (const side of [-1, 1] as const) {
    const px = side * 3.55;
    const pz = 0.22;
    // Outrigger truss & permafrost support column grounded flush at y = 0.000 m
    addLathe(
      acc,
      px,
      pz,
      12,
      [
        { y: 0.0, r: 0.88, mat: M.stone },
        { y: 0.55, r: 0.76, mat: M.stone },
        { y: 0.65, r: 0.58, mat: M.secondary },
        { y: 3.65, r: 0.48, mat: M.metal },
        { y: 4.05, r: 0.62, mat: M.trim },
      ],
      M.metal,
    );
    // Horizontal bridge struts linking pedestal into observatory core
    addStrut(
      acc,
      [side * 2.95, 2.05, pz - 0.32],
      [side * 3.55, 2.05, pz - 0.32],
      0.14,
      0.14,
      8,
      M.metal,
    );
    addStrut(
      acc,
      [side * 2.95, 2.05, pz + 0.32],
      [side * 3.55, 2.05, pz + 0.32],
      0.14,
      0.14,
      8,
      M.metal,
    );
    addStrut(acc, [side * 2.85, 3.62, pz], [side * 3.55, 3.62, pz], 0.16, 0.16, 8, M.trim);

    // Azimuth gimbal yoke arms + elevation axle drum
    const pivot: Vec3 = [px, 5.15, pz];
    addBox(acc, px, 4.32, pz, 0.92, 0.48, 0.92, M.secondary);
    addStrut(acc, [px - 0.42, 4.42, pz], [px - 0.42, 5.22, pz], 0.11, 0.11, 8, M.metal);
    addStrut(acc, [px + 0.42, 4.42, pz], [px + 0.42, 5.22, pz], 0.11, 0.11, 8, M.metal);
    addStrut(acc, [px - 0.54, 5.15, pz], [px + 0.54, 5.15, pz], 0.16, 0.16, 10, M.trim);

    // Dish local orthonormal basis: symmetric across x = 0
    const aimAxis = normalize3(side * 0.24, 0.68, 0.69);
    const uAxis = normalize3(...cross3([0, 1, 0], aimAxis));
    const vAxis = normalize3(...cross3(aimAxis, uAxis));

    const dishVertex = add3(pivot, scale3(aimAxis, 0.42));
    const dishR = 1.62;
    const dishDepth = 0.56;
    addParabolicDish(
      acc,
      dishVertex,
      uAxis,
      vAxis,
      aimAxis,
      dishR,
      dishDepth,
      0.11,
      18,
      3,
      M.metal,
      M.secondary,
    );
    // Dish rim trim torus
    const rimCenter = add3(dishVertex, scale3(aimAxis, dishDepth));
    addTorusFrame(acc, rimCenter, uAxis, vAxis, aimAxis, dishR + 0.04, 0.055, 18, 6, M.trim);

    // Rear counterweight drum & actuator arm
    const cwEnd = add3(pivot, scale3(aimAxis, -0.78));
    addStrut(acc, pivot, cwEnd, 0.18, 0.24, 10, M.secondary);
    addStrut(
      acc,
      add3(pivot, scale3(aimAxis, -0.68)),
      add3(pivot, scale3(aimAxis, -0.96)),
      0.34,
      0.32,
      12,
      M.trim,
    );

    // 3-strut feed tripod + magnetosphere dipole receiver horn + accent emitter cone
    const focalPt = add3(dishVertex, scale3(aimAxis, 1.38));
    for (let leg = 0; leg < 3; leg++) {
      const la = (leg / 3) * TAU + (side > 0 ? 0 : Math.PI);
      const baseOff = add3(
        scale3(uAxis, Math.cos(la) * (dishR * 0.78)),
        scale3(vAxis, Math.sin(la) * (dishR * 0.78)),
      );
      const legStart = add3(
        add3(dishVertex, baseOff),
        scale3(aimAxis, dishDepth * 0.78 * 0.78 + 0.02),
      );
      const legEnd = add3(
        add3(focalPt, scale3(uAxis, Math.cos(la) * 0.14)),
        scale3(vAxis, Math.sin(la) * 0.14),
      );
      addStrut(acc, legStart, legEnd, 0.036, 0.028, 6, M.metal);
    }
    addStrut(
      acc,
      add3(focalPt, scale3(aimAxis, -0.18)),
      add3(focalPt, scale3(aimAxis, 0.22)),
      0.16,
      0.11,
      10,
      M.metal,
    );
    addStrut(
      acc,
      add3(focalPt, scale3(aimAxis, 0.2)),
      add3(focalPt, scale3(aimAxis, 0.44)),
      0.1,
      0.035,
      10,
      M.accent,
    );
  }

  // 6. Rear-central telemetry mast rising to exact y = 14.60 m (x = 0, z = -2.28 m)
  const mastZ = -2.28;
  // Grounded rear mast pier foot + deck transition collar
  addLathe(
    acc,
    0,
    mastZ,
    12,
    [
      { y: 3.84, r: 0.62, mat: M.secondary },
      { y: 4.35, r: 0.48, mat: M.trim },
      { y: 4.55, r: 0.34, mat: M.metal },
      { y: 11.4, r: 0.22, mat: M.metal },
      { y: 13.85, r: 0.11, mat: M.trim },
      { y: 14.32, r: 0.075, mat: M.metal },
    ],
    M.metal,
  );

  // Twin diagonal rear stay struts anchoring mast into upper observatory deck
  for (const side of [-1, 1] as const) {
    addStrut(acc, [side * 2.15, 3.86, -1.25], [side * 0.22, 8.65, mastZ], 0.075, 0.055, 8, M.metal);
    addStrut(acc, [side * 1.45, 3.86, -2.65], [side * 0.2, 6.85, mastZ], 0.065, 0.05, 8, M.trim);
  }

  // Twin horizontal magnetometer torus sensor rings on the mast (y = 8.4 m and y = 11.2 m)
  addTorusFrame(acc, [0, 8.4, mastZ], [1, 0, 0], [0, 0, 1], [0, 1, 0], 1.15, 0.055, 20, 6, M.metal);
  addTorusFrame(
    acc,
    [0, 11.2, mastZ],
    [1, 0, 0],
    [0, 0, 1],
    [0, 1, 0],
    0.78,
    0.045,
    18,
    6,
    M.accent,
  );
  // Radial spokes supporting each magnetometer ring (starting at r >= 0.24 so zero shared verts with mast)
  for (let i = 0; i < 4; i++) {
    const a = (i + 0.5) * (TAU / 4);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      [ca * 0.24, 8.4, mastZ + sa * 0.24],
      [ca * 1.12, 8.4, mastZ + sa * 1.12],
      0.032,
      0.028,
      6,
      M.trim,
    );
    addStrut(
      acc,
      [ca * 0.2, 11.2, mastZ + sa * 0.2],
      [ca * 0.76, 11.2, mastZ + sa * 0.76],
      0.028,
      0.024,
      6,
      M.trim,
    );
  }

  // 3 stacked symmetric dipole cross-arm antenna arrays
  for (const [cy, span] of [
    [9.65, 1.55],
    [12.35, 1.12],
    [13.35, 0.76],
  ] as const) {
    addStrut(acc, [-span, cy, mastZ], [span, cy, mastZ], 0.038, 0.038, 6, M.metal);
    for (const side of [-1, 1] as const) {
      addStrut(
        acc,
        [side * span, cy - 0.36, mastZ],
        [side * span, cy + 0.36, mastZ],
        0.026,
        0.026,
        6,
        M.trim,
      );
      addBox(acc, side * span, cy + 0.4, mastZ, 0.09, 0.09, 0.09, M.accent);
    }
  }

  // Summit aurora calibration beacon sphere reaching exact y = 14.60 m
  addLathe(
    acc,
    0,
    mastZ,
    12,
    [
      { y: 14.24, r: 0.08, mat: M.accent },
      { y: 14.34, r: 0.18, mat: M.accent },
      { y: 14.46, r: 0.18, mat: M.accent },
      { y: 14.56, r: 0.09, mat: M.accent },
      { y: 14.6, r: 0.03, mat: M.accent },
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
    materials: AURORA_SENSOR_ARRAY_MATERIALS,
  };
}
