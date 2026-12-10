// Procedural Delta Reed Pavilion generator (`ModelKind = 'ruin'`).
//
// Stilt-elevated river-delta ferry & watcher pavilion pairing with `braided-delta-v1`,
// `archipelago-v1`, and `coral-atoll-v1`: a ~9.4 m wide x 10.4 m tall x 10.8 m deep timber,
// reed-thatch, and river-stone wetland landmark:
//   - 8 flood-piling stone masonry footings grounded flush on `y = 0.000 m`, rising into 8 tall
//     iron-banded timber pilings braced by symmetric diagonal X-ties above high-water mark
//   - Terraced timber-and-stone boardwalk deck (`y = 2.46..2.84 m`) with cantilevered perimeter
//     viewing gallery, carved handrail posts, and rear delta windbreak screen
//   - Projecting `+z` ferry mooring jetty & 6 ascending stone/timber mooring steps (`maxZ > |minZ|`)
//     flanked by twin bronze mooring bollards with rope rings and glowing ferry-landing beacons
//   - 8 slender octagonal pavilion columns supporting a two-tier flared curved reed-thatch roof
//     with upturned sweeping corner eaves, radial fascia ribs, and hanging corner bells
//   - Central octagonal translucent `glass` lantern shrine alcove framed by 8 radially offset
//     mullions, crowned by a ridged roof finial & summit lotus spire reaching exact `y = 10.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   ferry mooring jetty & landing stairs facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const DELTA_REED_PAVILION_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `DELTA_REED_PAVILION_MATERIALS`. */
export const DELTA_REED_PAVILION_MATERIAL = {
  /** Flared two-tier curved reed-thatch roof eaves, boardwalk decking, and windbreak panels. */
  primary: 0,
  /** Elevated flood pilings, diagonal X-bracing, deck joists, and shadowed eave soffits. */
  secondary: 1,
  /** Shrine hearth emblem, eave corner bells, mooring marker caps, and summit lotus finial. */
  accent: 2,
  /** Iron piling strap collars, bronze mooring bollards & rope rings, and lantern shrine brackets. */
  metal: 3,
  /** Octagonal pavilion columns, curved eave corner ribs, balustrade rails, and shrine mullions. */
  trim: 4,
  /** Grounded river-stone flood footings, lower jetty foundation piers, and mooring stair treads. */
  stone: 5,
  /** Central octagonal lantern shrine alcove glazing and twin `+z` ferry-landing beacon lanterns. */
  glass: 6,
} as const;

export type DeltaReedPavilionMaterialId =
  (typeof DELTA_REED_PAVILION_MATERIAL)[keyof typeof DELTA_REED_PAVILION_MATERIAL];

/** Nominal bounding dimensions of the Delta Reed Pavilion (metres). */
export const DELTA_REED_PAVILION_SIZE = {
  widthM: 9.4,
  heightM: 10.4,
  depthM: 10.8,
} as const;

export interface DeltaReedPavilionModel {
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
  readonly mat: DeltaReedPavilionMaterialId;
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
  mat: DeltaReedPavilionMaterialId,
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
  readonly mat?: DeltaReedPavilionMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: DeltaReedPavilionMaterialId,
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

/**
 * Flared octagonal curved reed-thatch roof tier with swept upturned corners (symmetric across x = 0).
 * Builds a closed thick shell (outer thatch slope + perimeter lip + recessed soffit underside).
 */
function addFlaredThatchRoofTier(
  acc: MeshAcc,
  cx: number,
  cz: number,
  baseY: number,
  topY: number,
  outerR: number,
  innerR: number,
  cornerFlare: number,
  thickness: number,
  thatchMat: DeltaReedPavilionMaterialId,
  soffitMat: DeltaReedPavilionMaterialId,
): void {
  const sides = 16; // 8 corners + 8 mid-eave points for crisp swept pagoda eaves
  const phase = Math.PI / 8; // puts corners at ±22.5, ±67.5, ±112.5, ±157.5 deg -> exact x = 0 symmetry
  const profileSteps = 4;

  const rings: { t: number; top: boolean; mat: DeltaReedPavilionMaterialId }[] = [];
  // Outer roof slope from eave (t = 0) up to ridge (t = 1)
  for (let k = 0; k <= profileSteps; k++) {
    rings.push({ t: k / profileSteps, top: true, mat: thatchMat });
  }
  // Underside soffit returning from ridge back out to eave
  for (let k = profileSteps; k >= 0; k--) {
    rings.push({ t: k / profileSteps, top: false, mat: soffitMat });
  }

  const verts: Vec3[] = [];
  const ringStarts: number[] = [];
  for (const ring of rings) {
    ringStarts.push(verts.length);
    const t = ring.t;
    // Concave swept curve: drops smoothly toward eaves, lifts slightly at outer corners
    const baseRadius = outerR * (1 - t) + innerR * t;
    const curveY = baseY + (topY - baseY) * (t * 0.55 + t * t * 0.45);
    const yOff = ring.top ? 0 : -thickness;
    const rOff = ring.top ? 0 : -0.06 * (1 - t);
    for (let i = 0; i < sides; i++) {
      const a = phase + (i / sides) * TAU;
      const isCorner = i % 2 === 0;
      const cornerFactor = isCorner ? 1 : 0.88;
      const r = Math.max(0.18, (baseRadius + rOff) * (1 + (cornerFactor - 1) * (1 - t * 0.6)));
      const upLift = isCorner ? cornerFlare * (1 - t) ** 2.2 : 0;
      verts.push([cx + Math.cos(a) * r, curveY + upLift + yOff, cz + Math.sin(a) * r]);
    }
  }

  const topHub = verts.length;
  verts.push([cx, topY + 0.04, cz]);
  const botHub = verts.length;
  verts.push([cx, topY - thickness - 0.04, cz]);

  const tris: TriSpec[] = [];
  // Connect top slope rings (0 .. profileSteps)
  for (let k = 0; k < profileSteps; k++) {
    const s0 = at(ringStarts, k);
    const s1 = at(ringStarts, k + 1);
    const v0 = k / profileSteps;
    const v1 = (k + 1) / profileSteps;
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
          mat: thatchMat,
        },
        {
          a: s0 + i,
          b: s1 + next,
          c: s0 + next,
          uvA: [u0, v0],
          uvB: [u1, v1],
          uvC: [u1, v0],
          mat: thatchMat,
        },
      );
    }
  }
  // Top ridge cap
  const topRing = at(ringStarts, profileSteps);
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    tris.push({
      a: topHub,
      b: topRing + next,
      c: topRing + i,
      uvA: [0.5, 0.5],
      uvB: [(i + 1) / sides, 1],
      uvC: [i / sides, 1],
      mat: thatchMat,
    });
  }
  // Underside soffit rings (profileSteps + 1 .. rings.length - 1)
  const botRidgeRing = at(ringStarts, profileSteps + 1);
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    tris.push({
      a: botHub,
      b: botRidgeRing + i,
      c: botRidgeRing + next,
      uvA: [0.5, 0.5],
      uvB: [i / sides, 0],
      uvC: [(i + 1) / sides, 0],
      mat: soffitMat,
    });
  }
  for (let k = profileSteps + 1; k < rings.length - 1; k++) {
    const s0 = at(ringStarts, k);
    const s1 = at(ringStarts, k + 1);
    const v0 = (k - profileSteps - 1) / profileSteps;
    const v1 = (k - profileSteps) / profileSteps;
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
          mat: soffitMat,
        },
        {
          a: s0 + i,
          b: s1 + next,
          c: s0 + next,
          uvA: [u0, v0],
          uvB: [u1, v1],
          uvC: [u1, v0],
          mat: soffitMat,
        },
      );
    }
  }
  // Eave fascia rim closing outer eave (ring 0) to soffit eave (last ring)
  const eaveTop = at(ringStarts, 0);
  const eaveBot = at(ringStarts, rings.length - 1);
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push(
      {
        a: eaveBot + i,
        b: eaveTop + i,
        c: eaveTop + next,
        uvA: [u0, 0],
        uvB: [u0, 1],
        uvC: [u1, 1],
        mat: soffitMat,
      },
      {
        a: eaveBot + i,
        b: eaveTop + next,
        c: eaveBot + next,
        uvA: [u0, 0],
        uvB: [u1, 1],
        uvC: [u1, 0],
        mat: soffitMat,
      },
    );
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
  mat: DeltaReedPavilionMaterialId,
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
  mat: DeltaReedPavilionMaterialId,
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
 * Generate the deterministic Delta Reed Pavilion procedural 3D model.
 */
export function buildDeltaReedPavilionModel(): DeltaReedPavilionModel {
  const M = DELTA_REED_PAVILION_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // 1. 8 flood pilings grounded flush on y = 0.000 m with stone footings, timber shafts & iron straps
  // Symmetric across x = 0: 6 under main octagonal boardwalk + 2 forward jetty pilings
  const pilings: readonly (readonly [number, number])[] = [
    [-3.15, -2.15],
    [3.15, -2.15],
    [-3.15, 1.45],
    [3.15, 1.45],
    [-1.45, -3.25],
    [1.45, -3.25],
    [-1.75, 3.65],
    [1.75, 3.65],
  ];
  for (const [px, pz] of pilings) {
    // Tapered river-stone flood footing grounded at y = 0.000 m
    addLathe(
      acc,
      px,
      pz,
      12,
      [
        { y: 0.0, r: 0.54, mat: M.stone },
        { y: 0.56, r: 0.44, mat: M.stone },
        { y: 0.84, r: 0.36, mat: M.stone },
      ],
      M.stone,
    );
    // Tall timber flood piling shaft
    addLathe(
      acc,
      px,
      pz,
      12,
      [
        { y: 0.78, r: 0.25, mat: M.secondary },
        { y: 2.58, r: 0.23, mat: M.secondary },
      ],
      M.secondary,
    );
    // Iron high-water reinforcement strap band (radially outset -> 0 shared vertices)
    addLathe(
      acc,
      px,
      pz,
      12,
      [
        { y: 1.48, r: 0.275, mat: M.metal },
        { y: 1.66, r: 0.275, mat: M.metal },
      ],
      M.metal,
    );
  }

  // Symmetric diagonal X-bracing beams linking flood piling pairs above the waterline
  const bracePairs: readonly (readonly [Vec3, Vec3])[] = [
    [
      [-3.15, 1.02, -1.92],
      [-3.15, 2.34, 1.22],
    ],
    [
      [-3.15, 2.34, -1.92],
      [-3.15, 1.02, 1.22],
    ],
    [
      [3.15, 1.02, -1.92],
      [3.15, 2.34, 1.22],
    ],
    [
      [3.15, 2.34, -1.92],
      [3.15, 1.02, 1.22],
    ],
    [
      [-1.22, 1.04, -3.25],
      [1.22, 2.32, -3.25],
    ],
    [
      [-1.22, 2.32, -3.25],
      [1.22, 1.04, -3.25],
    ],
    [
      [-1.52, 1.04, 3.65],
      [1.52, 2.26, 3.65],
    ],
    [
      [-1.52, 2.26, 3.65],
      [1.52, 1.04, 3.65],
    ],
  ];
  for (const [p0, p1] of bracePairs) {
    addStrut(acc, p0, p1, 0.075, 0.075, 6, M.secondary);
  }

  // 2. Terraced timber-and-stone boardwalk deck & under-deck cross joists (y = 2.38..2.88 m)
  addBox(acc, 0, 2.42, -0.35, 6.75, 0.22, 0.26, M.secondary);
  addBox(acc, 0, 2.42, -2.15, 6.75, 0.22, 0.26, M.secondary);
  addBox(acc, 0, 2.42, 1.45, 6.75, 0.22, 0.26, M.secondary);
  addBox(acc, -3.15, 2.42, -0.35, 0.26, 0.22, 4.35, M.secondary);
  addBox(acc, 3.15, 2.42, -0.35, 0.26, 0.22, 4.35, M.secondary);

  // Lower stone/timber octagonal main terrace slab + upper sanctuary plinth
  addLathe(
    acc,
    0,
    -0.25,
    16,
    [
      { y: 2.5, r: 4.18, mat: M.secondary },
      { y: 2.72, r: 4.24, mat: M.primary },
      { y: 2.82, r: 4.12, mat: M.trim },
    ],
    M.primary,
    Math.PI / 16,
  );
  addLathe(
    acc,
    0,
    -0.25,
    16,
    [
      { y: 2.78, r: 3.18, mat: M.stone },
      { y: 2.98, r: 3.08, mat: M.stone },
    ],
    M.stone,
    Math.PI / 16,
  );

  // Perimeter carved balustrade posts & rails around the boardwalk (open at +z jetty entrance)
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    if (sa > 0.72 && Math.abs(ca) < 0.65) continue; // keep +z mooring approach open
    addBox(acc, ca * 3.88, 3.3, -0.25 + sa * 3.88, 0.14, 1.02, 0.14, M.trim, -a);
    addBox(acc, ca * 3.88, 3.86, -0.25 + sa * 3.88, 0.2, 0.12, 0.2, M.accent, -a);
  }
  // Rear wooden delta windbreak lattice screen (z = -3.45 m, symmetric in x = 0)
  addBox(acc, 0, 3.92, -3.46, 3.18, 2.08, 0.18, M.primary);
  addBox(acc, 0, 5.02, -3.46, 3.42, 0.18, 0.26, M.trim);

  // 3. Projecting `+z` ferry mooring jetty, 6 ascending stone/timber steps & twin mooring bollards
  // Jetty deck platform (z = 2.65..4.55 m)
  addBox(acc, 0, 2.64, 3.58, 3.92, 0.28, 2.05, M.primary);
  addBox(acc, 0, 2.46, 3.65, 3.66, 0.2, 1.78, M.secondary);
  // 6 descending mooring steps reaching down to water level y = 0.000 m at z = +6.28 m
  // Each step narrows slightly in X so consecutive steps share zero vertices
  for (let s = 0; s < 6; s++) {
    const stepTop = 2.52 - s * 0.4;
    const stepW = 2.68 - s * 0.05;
    const stepZ = 4.62 + s * 0.31;
    addBox(acc, 0, stepTop * 0.5, stepZ, stepW, stepTop, 0.36, s % 2 === 0 ? M.stone : M.primary);
  }
  // Twin sloped stair stringers & handrails
  for (const side of [-1, 1] as const) {
    addStrut(acc, [side * 1.42, 2.74, 4.48], [side * 1.42, 0.42, 6.26], 0.09, 0.09, 6, M.secondary);
    addStrut(acc, [side * 1.42, 3.58, 4.48], [side * 1.42, 1.24, 6.26], 0.055, 0.055, 6, M.trim);
    // Grounded front mooring post + ferry-landing beacon lantern (glass + cap)
    addLathe(
      acc,
      side * 1.44,
      6.28,
      10,
      [
        { y: 0.0, r: 0.28, mat: M.stone },
        { y: 0.45, r: 0.24, mat: M.stone },
        { y: 1.38, r: 0.14, mat: M.trim },
      ],
      M.trim,
    );
    addLathe(
      acc,
      side * 1.44,
      6.28,
      10,
      [
        { y: 1.36, r: 0.16, mat: M.glass },
        { y: 1.84, r: 0.16, mat: M.glass },
      ],
      M.glass,
    );
    addLathe(
      acc,
      side * 1.44,
      6.28,
      10,
      [
        { y: 1.82, r: 0.26, mat: M.metal },
        { y: 2.02, r: 0.12, mat: M.metal },
        { y: 2.12, r: 0.05, mat: M.accent },
      ],
      M.metal,
    );
    // Bronze mooring bollard on jetty corner with coiled rope torus ring
    addLathe(
      acc,
      side * 1.72,
      4.34,
      12,
      [
        { y: 2.76, r: 0.22, mat: M.metal },
        { y: 3.24, r: 0.16, mat: M.metal },
        { y: 3.36, r: 0.24, mat: M.metal },
        { y: 3.44, r: 0.18, mat: M.accent },
      ],
      M.metal,
    );
    addTorus(acc, side * 1.72, 2.98, 4.34, 0.22, 0.055, 14, 6, M.secondary);
  }

  // 4. 8 octagonal pavilion columns supporting the flared two-tier reed-thatch roof
  const pavZ = -0.25;
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    const cx = Math.cos(a) * 2.72;
    const cz = pavZ + Math.sin(a) * 2.72;
    addLathe(
      acc,
      cx,
      cz,
      10,
      [
        { y: 2.94, r: 0.26, mat: M.stone },
        { y: 3.16, r: 0.21, mat: M.stone },
        { y: 3.24, r: 0.16, mat: M.trim },
        { y: 5.56, r: 0.145, mat: M.trim },
        { y: 5.74, r: 0.22, mat: M.secondary },
      ],
      M.trim,
    );
  }
  // Ring beam tying the 8 column capitals together
  addTorus(acc, 0, 5.64, pavZ, 2.72, 0.13, 20, 6, M.secondary);

  // 5. Central octagonal lantern `glass` shrine alcove (x = 0, z = pavZ, y = 2.96..5.52 m)
  // Stone shrine hearth pedestal
  addLathe(
    acc,
    0,
    pavZ,
    12,
    [
      { y: 2.94, r: 1.24, mat: M.stone },
      { y: 3.28, r: 1.12, mat: M.stone },
      { y: 3.44, r: 0.96, mat: M.accent },
      { y: 3.58, r: 0.92, mat: M.trim },
    ],
    M.stone,
  );
  // Faceted octagonal translucent `glass` lantern shrine core
  addLathe(
    acc,
    0,
    pavZ,
    16,
    [
      { y: 3.54, r: 0.82, mat: M.glass },
      { y: 5.18, r: 0.82, mat: M.glass },
    ],
    M.glass,
  );
  // 8 radially offset shrine mullions + upper bronze lantern ring (r = 0.92 -> zero shared vertices)
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    addStrut(
      acc,
      [Math.cos(a) * 0.91, 3.5, pavZ + Math.sin(a) * 0.91],
      [Math.cos(a) * 0.91, 5.26, pavZ + Math.sin(a) * 0.91],
      0.042,
      0.042,
      6,
      M.trim,
    );
  }
  addLathe(
    acc,
    0,
    pavZ,
    12,
    [
      { y: 5.14, r: 1.04, mat: M.metal },
      { y: 5.38, r: 0.94, mat: M.metal },
      { y: 5.56, r: 0.68, mat: M.accent },
    ],
    M.metal,
  );

  // 6. Two-tier flared curved reed-thatch eaves with upturned corners & corner fascia ribs
  // Lower wide sweeping delta eave (radius 4.65 m -> 2.15 m, y = 5.42..7.32 m)
  addFlaredThatchRoofTier(acc, 0, pavZ, 5.42, 7.32, 4.68, 2.12, 0.52, 0.24, M.primary, M.secondary);
  // Upper clerestory drum with 8 slender trim posts between lower & upper eaves
  addLathe(
    acc,
    0,
    pavZ,
    16,
    [
      { y: 7.12, r: 1.88, mat: M.secondary },
      { y: 7.72, r: 1.82, mat: M.glass },
      { y: 7.86, r: 1.92, mat: M.trim },
    ],
    M.secondary,
  );
  // Upper flared reed-thatch crown eave (radius 3.22 m -> 0.56 m, y = 7.68..9.52 m)
  addFlaredThatchRoofTier(acc, 0, pavZ, 7.68, 9.52, 3.24, 0.52, 0.42, 0.2, M.primary, M.secondary);

  // 8 curved corner eave fascia ribs + hanging wind-chime accent bells under the lower upturned eaves
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    // Lower corner hip rib
    addStrut(
      acc,
      [ca * 2.18, 7.36, pavZ + sa * 2.18],
      [ca * 4.72, 5.96, pavZ + sa * 4.72],
      0.065,
      0.055,
      6,
      M.trim,
    );
    // Upper corner hip rib
    addStrut(
      acc,
      [ca * 0.58, 9.54, pavZ + sa * 0.58],
      [ca * 3.26, 8.12, pavZ + sa * 3.26],
      0.055,
      0.045,
      6,
      M.trim,
    );
    // Hanging wind-chime bell under each lower corner tip
    addLathe(
      acc,
      ca * 4.46,
      pavZ + sa * 4.46,
      8,
      [
        { y: 5.26, r: 0.11, mat: M.accent },
        { y: 5.5, r: 0.07, mat: M.accent },
        { y: 5.66, r: 0.035, mat: M.metal },
      ],
      M.accent,
    );
  }

  // 7. Summit ridge collar & lotus-spire finial reaching exact y = 10.40 m
  addLathe(
    acc,
    0,
    pavZ,
    12,
    [
      { y: 9.46, r: 0.58, mat: M.metal },
      { y: 9.68, r: 0.44, mat: M.trim },
      { y: 9.86, r: 0.24, mat: M.metal },
      { y: 10.02, r: 0.3, mat: M.accent },
      { y: 10.22, r: 0.14, mat: M.accent },
      { y: 10.4, r: 0.03, mat: M.accent },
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
    materials: DELTA_REED_PAVILION_MATERIALS,
  };
}
