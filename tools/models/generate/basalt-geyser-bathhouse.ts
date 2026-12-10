// Procedural M3/M5 Geothermal Basalt Bathhouse & Steam Conservatory (`ModelKind = 'station'`).
//
// M3/M5 Geothermal Basalt Bathhouse & Steam Conservatory (~12.4 m wide x 11.4 m tall x 13.6 m deep),
// designed for `volcanic-caldera-v1` and `obsidian-steppes-v1` thermal waystations:
//   - 3-tier stepped volcanic basalt plinth grounded flush on `y = 0.000 m`, with a projecting `+z`
//     heated thermal terrace basin, cascading basalt entrance steps, and twin amber geothermal
//     lantern bollards (`maxZ > |minZ|`)
//   - Central octagonal/circular basalt bathhouse rotunda wrapped by a translucent `glass` steam
//     conservatory clerestory and flanked by twin arched basalt cloister colonnade wings (`+/-x`)
//   - 8 arched alloy steam-condenser ribs bridging the cloister eaves up to a smoothly shaded
//     vaulted steam lantern dome encircled by triple heat-exchanger tori and twin wing vent cowls
//   - Glazed upper lantern cupola and glowing geothermal beacon finial reaching exact `y = 11.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   heated terrace basin & entrance steps facing +z, symmetric across x = 0, CCW outward triangles
//   on closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const BASALT_GEYSER_BATHHOUSE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `BASALT_GEYSER_BATHHOUSE_MATERIALS`. */
export const BASALT_GEYSER_BATHHOUSE_MATERIAL = {
  /** Carved basalt rotunda masonry, cloister colonnade piers, and steam wing roofs. */
  primary: 0,
  /** Recessed thermal pool liner bed, dark cloister soffits, and vent baffles. */
  secondary: 1,
  /** Warm amber geothermal bollards, cloister hearth braziers, and cupola beacon finial. */
  accent: 2,
  /** Vaulted alloy steam dome, condenser heat-exchanger tori, vent cowls, and arched ribs. */
  metal: 3,
  /** Basalt cornice moldings, pool coping kerbs, pillar capitals, and stair edging. */
  trim: 4,
  /** Grounded 3-tier stepped volcanic basalt foundation, terrace basin walls, and `+z` steps. */
  stone: 5,
  /** Steam conservatory clerestory glazing, thermal pool surface, cloister skylights, and cupola. */
  glass: 6,
} as const;

export type BasaltGeyserBathhouseMaterialId =
  (typeof BASALT_GEYSER_BATHHOUSE_MATERIAL)[keyof typeof BASALT_GEYSER_BATHHOUSE_MATERIAL];

/** Nominal bounding dimensions of the Basalt Geyser Bathhouse (metres). */
export const BASALT_GEYSER_BATHHOUSE_SIZE = {
  widthM: 12.4,
  heightM: 11.4,
  depthM: 13.6,
} as const;

export interface BasaltGeyserBathhouseModel {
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
  readonly mat: BasaltGeyserBathhouseMaterialId;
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

function emitClosedSolid(
  acc: MeshAcc,
  verts: readonly Vec3[],
  tris: readonly TriSpec[],
  smooth = false,
): void {
  const nVerts = verts.length;
  const smoothNormals: Vec3[] = new Array<Vec3>(nVerts);

  if (smooth) {
    const accum = new Float64Array(nVerts * 3);
    for (const tri of tris) {
      const p0 = at(verts, tri.a);
      const p1 = at(verts, tri.b);
      const p2 = at(verts, tri.c);
      const fn = cross3(sub3(p1, p0), sub3(p2, p0));
      accum[tri.a * 3] = (accum[tri.a * 3] ?? 0) + fn[0];
      accum[tri.a * 3 + 1] = (accum[tri.a * 3 + 1] ?? 0) + fn[1];
      accum[tri.a * 3 + 2] = (accum[tri.a * 3 + 2] ?? 0) + fn[2];
      accum[tri.b * 3] = (accum[tri.b * 3] ?? 0) + fn[0];
      accum[tri.b * 3 + 1] = (accum[tri.b * 3 + 1] ?? 0) + fn[1];
      accum[tri.b * 3 + 2] = (accum[tri.b * 3 + 2] ?? 0) + fn[2];
      accum[tri.c * 3] = (accum[tri.c * 3] ?? 0) + fn[0];
      accum[tri.c * 3 + 1] = (accum[tri.c * 3 + 1] ?? 0) + fn[1];
      accum[tri.c * 3 + 2] = (accum[tri.c * 3 + 2] ?? 0) + fn[2];
    }
    for (let i = 0; i < nVerts; i++) {
      smoothNormals[i] = normalize3(
        accum[i * 3] ?? 0,
        accum[i * 3 + 1] ?? 1,
        accum[i * 3 + 2] ?? 0,
      );
    }
  }

  for (const tri of tris) {
    const p0 = at(verts, tri.a);
    const p1 = at(verts, tri.b);
    const p2 = at(verts, tri.c);
    const faceN = normalize3(...cross3(sub3(p1, p0), sub3(p2, p0)));
    const base = acc.positions.length / 3;
    const triVerts: readonly [number, Vec2][] = [
      [tri.a, tri.uvA],
      [tri.b, tri.uvB],
      [tri.c, tri.uvC],
    ];
    for (const [vi, uv] of triVerts) {
      const p = at(verts, vi);
      const n = smooth ? at(smoothNormals, vi) : faceN;
      acc.positions.push(p[0], p[1], p[2]);
      acc.normals.push(f32(n[0]), f32(n[1]), f32(n[2]));
      acc.uvs.push(f32(clamp01(uv[0])), f32(clamp01(uv[1])));
      acc.materialIds.push(tri.mat);
    }
    acc.indices.push(base, base + 1, base + 2);
  }
}

function addQuad(
  tris: TriSpec[],
  a: number,
  b: number,
  c: number,
  d: number,
  mat: BasaltGeyserBathhouseMaterialId,
  uvA: Vec2 = [0, 0],
  uvB: Vec2 = [1, 0],
  uvC: Vec2 = [1, 1],
  uvD: Vec2 = [0, 1],
): void {
  tris.push({ a, b, c, uvA, uvB, uvC, mat }, { a, b: c, c: d, uvA, uvB: uvC, uvC: uvD, mat });
}

/** Closed axis-aligned box with outward CCW winding. */
function addBox(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: BasaltGeyserBathhouseMaterialId,
): void {
  const x0 = cx - hx;
  const x1 = cx + hx;
  const y1 = y0 + hy;
  const z0 = cz - hz;
  const z1 = cz + hz;
  const verts: Vec3[] = [
    pt(x0, y0, z0),
    pt(x1, y0, z0),
    pt(x1, y0, z1),
    pt(x0, y0, z1),
    pt(x0, y1, z0),
    pt(x1, y1, z0),
    pt(x1, y1, z1),
    pt(x0, y1, z1),
  ];
  const tris: TriSpec[] = [];
  addQuad(tris, 0, 1, 2, 3, mat);
  addQuad(tris, 4, 7, 6, 5, mat);
  addQuad(tris, 3, 2, 6, 7, mat);
  addQuad(tris, 1, 0, 4, 5, mat);
  addQuad(tris, 2, 1, 5, 6, mat);
  addQuad(tris, 0, 3, 7, 4, mat);
  emitClosedSolid(acc, verts, tris, false);
}

/** Closed vertical frustum centred at `(cx, y0..y0+height, cz)`. */
function addFrustum(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r0: number,
  r1: number,
  height: number,
  sides: number,
  mat: BasaltGeyserBathhouseMaterialId,
  phase = 0,
  smooth = false,
): void {
  const y1 = y0 + height;
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y1, cz)];
  const botStart = 2;
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * TAU;
    verts.push(pt(cx + Math.cos(a) * r0, y0, cz + Math.sin(a) * r0));
  }
  const topStart = botStart + sides;
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * TAU;
    verts.push(pt(cx + Math.cos(a) * r1, y1, cz + Math.sin(a) * r1));
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const b0 = botStart + i;
    const b1 = botStart + next;
    const t0 = topStart + i;
    const t1 = topStart + next;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    addQuad(tris, b0, t0, t1, b1, mat, [u0, 0], [u0, 1], [u1, 1], [u1, 0]);
    tris.push({ a: 0, b: b0, c: b1, uvA: [0.5, 0.5], uvB: [u0, 0], uvC: [u1, 0], mat });
    tris.push({ a: 1, b: t1, c: t0, uvA: [0.5, 0.5], uvB: [u1, 1], uvC: [u0, 1], mat });
  }
  emitClosedSolid(acc, verts, tris, smooth);
}

/** Closed pointed spire/cone from `y0` to apex `y0 + height`. */
function addCone(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r: number,
  height: number,
  sides: number,
  mat: BasaltGeyserBathhouseMaterialId,
  phase = 0,
): void {
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y0 + height, cz)];
  const ringStart = 2;
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * TAU;
    verts.push(pt(cx + Math.cos(a) * r, y0, cz + Math.sin(a) * r));
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const b0 = ringStart + i;
    const b1 = ringStart + next;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push({ a: b0, b: 1, c: b1, uvA: [u0, 0], uvB: [0.5, 1], uvC: [u1, 0], mat });
    tris.push({ a: 0, b: b0, c: b1, uvA: [0.5, 0.5], uvB: [u0, 0], uvC: [u1, 0], mat });
  }
  emitClosedSolid(acc, verts, tris, false);
}

/** Closed vaulted hemispherical dome resting on flat base cap at `y0` with height `height`. */
function addDome(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  radius: number,
  height: number,
  lonSegs: number,
  latSegs: number,
  mat: BasaltGeyserBathhouseMaterialId,
): void {
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y0 + height, cz)];
  for (let r = 0; r < latSegs; r++) {
    const phi = (r / latSegs) * (Math.PI * 0.5);
    const ringR = Math.cos(phi) * radius;
    const ringY = y0 + Math.sin(phi) * height;
    for (let i = 0; i < lonSegs; i++) {
      const a = (i / lonSegs) * TAU;
      verts.push(pt(cx + Math.cos(a) * ringR, ringY, cz + Math.sin(a) * ringR));
    }
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < lonSegs; i++) {
    const ni = (i + 1) % lonSegs;
    tris.push({
      a: 0,
      b: 2 + i,
      c: 2 + ni,
      uvA: [0.5, 0.5],
      uvB: [i / lonSegs, 0],
      uvC: [(i + 1) / lonSegs, 0],
      mat,
    });
  }
  for (let r = 0; r < latSegs - 1; r++) {
    const base0 = 2 + r * lonSegs;
    const base1 = 2 + (r + 1) * lonSegs;
    const v0 = r / latSegs;
    const v1 = (r + 1) / latSegs;
    for (let i = 0; i < lonSegs; i++) {
      const ni = (i + 1) % lonSegs;
      const u0 = i / lonSegs;
      const u1 = (i + 1) / lonSegs;
      addQuad(
        tris,
        base0 + i,
        base1 + i,
        base1 + ni,
        base0 + ni,
        mat,
        [u0, v0],
        [u0, v1],
        [u1, v1],
        [u1, v0],
      );
    }
  }
  const topBase = 2 + (latSegs - 1) * lonSegs;
  for (let i = 0; i < lonSegs; i++) {
    const ni = (i + 1) % lonSegs;
    tris.push({
      a: topBase + i,
      b: 1,
      c: topBase + ni,
      uvA: [i / lonSegs, 0.9],
      uvB: [0.5, 1],
      uvC: [(i + 1) / lonSegs, 0.9],
      mat,
    });
  }
  emitClosedSolid(acc, verts, tris, true);
}

/** Closed horizontal torus in the XZ plane centred at `(cx, cy, cz)`. */
function addHorizontalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: BasaltGeyserBathhouseMaterialId,
): void {
  const verts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const theta = (i / majorSegs) * TAU;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    for (let j = 0; j < minorSegs; j++) {
      const phi = (j / minorSegs) * TAU;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      const r = majorR + minorR * cp;
      verts.push(pt(cx + r * ct, cy + minorR * sp, cz + r * st));
    }
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const ni = (i + 1) % majorSegs;
    const u0 = i / majorSegs;
    const u1 = (i + 1) / majorSegs;
    for (let j = 0; j < minorSegs; j++) {
      const nj = (j + 1) % minorSegs;
      const v0 = j / minorSegs;
      const v1 = (j + 1) / minorSegs;
      const p00 = i * minorSegs + j;
      const p10 = ni * minorSegs + j;
      const p11 = ni * minorSegs + nj;
      const p01 = i * minorSegs + nj;
      addQuad(tris, p00, p01, p11, p10, mat, [u0, v0], [u0, v1], [u1, v1], [u1, v0]);
    }
  }
  emitClosedSolid(acc, verts, tris, true);
}

/** Closed 3D structural rib/strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: BasaltGeyserBathhouseMaterialId,
): void {
  const axis = sub3(p1, p0);
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len < 1e-5) return;
  const dir = normalize3(axis[0], axis[1], axis[2]);
  const ref: Vec3 = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize3(...cross3(ref, dir));
  const v = normalize3(...cross3(dir, u));

  const verts: Vec3[] = [pt(p0[0], p0[1], p0[2]), pt(p1[0], p1[1], p1[2])];
  const s0 = 2;
  const s1 = 2 + sides;
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    const off = add3(scale3(u, Math.cos(a) * radius), scale3(v, Math.sin(a) * radius));
    const q = add3(p0, off);
    verts.push(pt(q[0], q[1], q[2]));
  }
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    const off = add3(scale3(u, Math.cos(a) * radius), scale3(v, Math.sin(a) * radius));
    const q = add3(p1, off);
    verts.push(pt(q[0], q[1], q[2]));
  }

  const testCross = cross3(sub3(at(verts, s0 + 1), p0), sub3(at(verts, s0), p0));
  const flip = dot3(testCross, dir) > 0;

  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const a0 = s0 + i;
    const a1 = s0 + next;
    const b0 = s1 + i;
    const b1 = s1 + next;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    if (!flip) {
      addQuad(tris, a0, a1, b1, b0, mat, [u0, 0], [u1, 0], [u1, 1], [u0, 1]);
      tris.push({ a: 0, b: a1, c: a0, uvA: [0.5, 0.5], uvB: [u1, 0], uvC: [u0, 0], mat });
      tris.push({ a: 1, b: b0, c: b1, uvA: [0.5, 0.5], uvB: [u0, 1], uvC: [u1, 1], mat });
    } else {
      addQuad(tris, a0, b0, b1, a1, mat, [u0, 0], [u0, 1], [u1, 1], [u1, 0]);
      tris.push({ a: 0, b: a0, c: a1, uvA: [0.5, 0.5], uvB: [u0, 0], uvC: [u1, 0], mat });
      tris.push({ a: 1, b: b1, c: b0, uvA: [0.5, 0.5], uvB: [u1, 1], uvC: [u0, 1], mat });
    }
  }
  emitClosedSolid(acc, verts, tris, false);
}

/**
 * Build the procedural M3/M5 Geothermal Basalt Bathhouse & Steam Conservatory
 * (`ModelKind = 'station'`). Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildBasaltGeyserBathhouseModel(): BasaltGeyserBathhouseModel {
  const M = BASALT_GEYSER_BATHHOUSE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier stepped volcanic basalt foundation (`y = 0.000 m`) ---
  addBox(acc, 0, 0.0, -0.35, 6.2, 0.52, 5.15, M.stone);
  addBox(acc, 0, 0.5, -0.35, 5.75, 0.44, 4.72, M.stone);
  addBox(acc, 0, 0.92, -0.35, 5.25, 0.38, 4.35, M.primary);

  // Projecting `+z` heated geothermal terrace basin & cascading basalt steps (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 5.15, 3.65, 0.88, 1.95, M.stone);
  // Recessed dark basalt pool liner & translucent `glass` steaming thermal water sheet
  addBox(acc, 0, 0.84, 5.15, 2.85, 0.14, 1.38, M.secondary);
  addBox(acc, 0, 0.96, 5.15, 2.74, 0.08, 1.28, M.glass);
  // Pool coping kerbs framing the heated terrace basin
  addBox(acc, 0, 0.86, 6.62, 3.12, 0.22, 0.18, M.trim);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 2.96, 0.86, 5.15, 0.18, 0.22, 1.48, M.trim);
    // Warm amber geothermal lantern bollards flanking the `+z` entrance stairs
    addBox(acc, sign * 2.25, 0.0, 7.65, 0.26, 0.96, 0.26, M.stone);
    addBox(acc, sign * 2.25, 0.94, 7.65, 0.18, 0.42, 0.18, M.accent);
  }
  // Cascading `+z` basalt entry steps descending to `y = 0` at `z = +8.15 m`
  for (let s = 0; s < 4; s++) {
    const sh = 0.24 * (4 - s);
    const sz = 7.05 + s * 0.34;
    addBox(acc, 0, 0.0, sz, 1.65, sh, 0.22, M.stone);
  }

  // --- 2. Central basalt bathhouse rotunda & glazed steam conservatory clerestory ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 1.28, -0.35, 3.68, 3.55, 2.45, 24, M.primary, 0, true);
  addFrustum(acc, 0, 3.7, -0.35, 3.78, 3.78, 0.22, 24, M.trim, 0, false);
  // Translucent `glass` steam conservatory clerestory gallery ring
  addFrustum(acc, 0, 3.9, -0.35, 3.38, 3.38, 1.05, 24, M.glass, 0, true);
  addFrustum(acc, 0, 4.92, -0.35, 3.68, 3.62, 0.24, 24, M.trim, 0, false);

  // 8 radial basalt pilasters & arched alloy steam-condenser ribs rising to dome shoulder
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const cx = Math.cos(a);
    const cz = Math.sin(a);
    addFrustum(
      acc,
      cx * 3.82,
      1.28,
      -0.35 + cz * 3.82,
      0.34,
      0.26,
      2.68,
      6,
      M.stone,
      octPhase,
      false,
    );
    addStrut(
      acc,
      [cx * 3.76, 3.82, -0.35 + cz * 3.76],
      [cx * 3.22, 5.18, -0.35 + cz * 3.22],
      0.13,
      6,
      M.metal,
    );
  }

  // --- 3. Twin arched basalt cloister colonnade wings (`+/-x`) ---
  for (const sign of [-1, 1] as const) {
    const wx = sign * 4.78;
    // 3 Cloister colonnade basalt pillars along `z = -2.85, -0.35, +2.15 m`
    for (const pz of [-2.85, -0.35, 2.15] as const) {
      addFrustum(acc, sign * 5.25, 1.28, pz, 0.3, 0.24, 3.08, 8, M.primary, 0, true);
      addBox(acc, sign * 5.25, 1.28, pz, 0.38, 0.22, 0.38, M.trim);
      addBox(acc, sign * 5.25, 4.28, pz, 0.38, 0.18, 0.38, M.trim);
    }
    // Cloister roof entablature, dark soffit, glazed steam skylight & hearth brazier
    addBox(acc, wx, 4.44, -0.35, 1.18, 0.26, 3.15, M.primary);
    addBox(acc, wx, 4.32, -0.35, 1.02, 0.14, 2.95, M.secondary);
    addBox(acc, wx, 4.68, -0.35, 0.78, 0.16, 2.55, M.glass);
    addBox(acc, sign * 5.88, 4.5, -0.35, 0.14, 0.24, 3.22, M.trim);
    // Warm amber geothermal brazier hearth on the `+z` cloister terrace corner
    addFrustum(acc, sign * 4.55, 1.28, 2.85, 0.42, 0.34, 0.56, 8, M.stone, 0, false);
    addCone(acc, sign * 4.55, 1.82, 2.85, 0.24, 0.52, 8, M.accent, 0);
    // Circular alloy wing steam-vent cowl torus & flue stack above each cloister wing
    addFrustum(acc, wx, 4.82, -0.35, 0.58, 0.46, 0.95, 10, M.metal, 0, true);
    addHorizontalTorus(acc, wx, 5.76, -0.35, 0.72, 0.11, 22, 8, M.metal);
    addStrut(acc, [sign * 4.18, 5.35, -0.35], [sign * 3.12, 6.18, -0.35], 0.11, 6, M.metal);
  }

  // --- 4. Vaulted alloy steam lantern dome, quadruple condenser tori & beacon cupola (`y = 11.40 m`) ---
  addDome(acc, 0, 5.14, -0.35, 3.32, 3.36, 28, 10, M.metal);
  // Horizontal steam heat-exchanger collar tori encircling the dome & lantern cupola
  addHorizontalTorus(acc, 0, 5.24, -0.35, 3.52, 0.14, 38, 10, M.metal);
  addHorizontalTorus(acc, 0, 6.72, -0.35, 2.92, 0.12, 36, 10, M.metal);
  addHorizontalTorus(acc, 0, 8.12, -0.35, 1.66, 0.12, 32, 10, M.trim);
  addHorizontalTorus(acc, 0, 9.6, -0.35, 1.36, 0.09, 30, 10, M.metal);

  // Glazed upper steam lantern cupola & geothermal spire crown reaching exact `y = 11.40 m`
  addFrustum(acc, 0, 8.32, -0.35, 1.18, 1.04, 1.18, 12, M.glass, 0, true);
  addFrustum(acc, 0, 9.48, -0.35, 1.24, 0.88, 0.26, 12, M.trim, 0, false);
  addFrustum(acc, 0, 9.72, -0.35, 0.68, 0.32, 0.72, 10, M.metal, 0, true);
  addCone(acc, 0, 10.42, -0.35, 0.24, 0.98, 8, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: BASALT_GEYSER_BATHHOUSE_MATERIALS };
}
