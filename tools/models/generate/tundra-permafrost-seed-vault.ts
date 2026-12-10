// Procedural M3/M6 Tundra Permafrost Seed Vault (`ModelKind = 'station'`).
//
// Cryogenic Botanical Ark & Ringworld Biodiversity Vault (~15.6 m wide x 14.8 m tall x 16.0 m
// deep), designed for `tundra-steppes-v1` / `arctic-shelves-v1` permafrost ridges & ice plains:
//   - Grounded armoured octagonal cryo-foundation bastion (`y = 0.000 m`, `stone` + `secondary`
//     thermal-break trenches) braced by 8 snow-deflector buttresses and a projecting `+z`
//     pressurized airlock tunnel & heated convoy ramp flanked by twin amber frost-markers
//     (`maxZ > |minZ|`)
//   - Elevated faceted frost-shielded cryo-dome conservatory (`primary` + `glass` biodome
//     clerestory + `trim` pressure ribs), encircled by dual exterior radiator-loop tori (`metal`)
//   - Twin bilaterally symmetric `+/-x` heat-exchanger condenser towers carrying vertical XY-plane
//     cryo-radiator tori (`metal`) and crystalline coolant sights (`glass`), tied by insulated
//     thermal conduits
//   - Upper three-ring radiative cooling crown (`metal` tori) and auroral vault-status beacon spire
//     reaching exact `y = 14.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   pressurized airlock tunnel & heated convoy ramp facing +z, symmetric across x = 0, CCW outward
//   triangles on closed 2-manifold solids. No colour is stored; looks come from per-model material
//   names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const TUNDRA_PERMAFROST_SEED_VAULT_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `TUNDRA_PERMAFROST_SEED_VAULT_MATERIALS`. */
export const TUNDRA_PERMAFROST_SEED_VAULT_MATERIAL = {
  /** Armoured cryo-dome carapace, heat-exchanger condenser towers, and airlock tunnel hood. */
  primary: 0,
  /** Recessed thermal-break trenches, shaded airlock bulkhead, and intake louver plenums. */
  secondary: 1,
  /** Amber frost-marker beacons, condenser status finials, and crowning vault-status apex. */
  accent: 2,
  /** Exterior radiator-loop tori, vertical cryo-radiator tori, cooling crown, and conduits. */
  metal: 3,
  /** Pressure-rib moldings, convoy ramp curb rails, and biodome cornice collars. */
  trim: 4,
  /** Grounded armoured permafrost bastion, snow-deflector piers, and `+z` convoy ramp (`y = 0`). */
  stone: 5,
  /** Biodome clerestory glazing, condenser coolant sights, and cryo-monitor lantern core. */
  glass: 6,
} as const;

export type TundraPermafrostSeedVaultMaterialId =
  (typeof TUNDRA_PERMAFROST_SEED_VAULT_MATERIAL)[keyof typeof TUNDRA_PERMAFROST_SEED_VAULT_MATERIAL];

/** Nominal bounding dimensions of the Tundra Permafrost Seed Vault (metres). */
export const TUNDRA_PERMAFROST_SEED_VAULT_SIZE = {
  widthM: 15.6,
  heightM: 14.8,
  depthM: 16.0,
} as const;

export interface TundraPermafrostSeedVaultModel {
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
  readonly mat: TundraPermafrostSeedVaultMaterialId;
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
  mat: TundraPermafrostSeedVaultMaterialId,
  uvA: Vec2 = [0, 0],
  uvB: Vec2 = [1, 0],
  uvC: Vec2 = [1, 1],
  uvD: Vec2 = [0, 1],
): void {
  tris.push({ a, b, c, uvA, uvB, uvC, mat }, { a, b: c, c: d, uvA, uvB: uvC, uvC: uvD, mat });
}

function addBox(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: TundraPermafrostSeedVaultMaterialId,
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

function addRampWedge(
  acc: MeshAcc,
  cx: number,
  hx: number,
  z0: number,
  z1: number,
  yBase: number,
  h0: number,
  h1: number,
  mat: TundraPermafrostSeedVaultMaterialId,
): void {
  const verts: Vec3[] = [
    pt(cx - hx, yBase, z0),
    pt(cx + hx, yBase, z0),
    pt(cx + hx, yBase, z1),
    pt(cx - hx, yBase, z1),
    pt(cx - hx, h0, z0),
    pt(cx + hx, h0, z0),
    pt(cx + hx, h1, z1),
    pt(cx - hx, h1, z1),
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

function addFrustum(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r0: number,
  r1: number,
  height: number,
  sides: number,
  mat: TundraPermafrostSeedVaultMaterialId,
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

function addCone(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r: number,
  height: number,
  sides: number,
  mat: TundraPermafrostSeedVaultMaterialId,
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

function addHorizontalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: TundraPermafrostSeedVaultMaterialId,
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

function addVerticalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: TundraPermafrostSeedVaultMaterialId,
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
      verts.push(pt(cx + r * ct, cy + r * st, cz + minorR * sp));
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
      addQuad(tris, p00, p10, p11, p01, mat, [u0, v0], [u1, v0], [u1, v1], [u0, v1]);
    }
  }
  emitClosedSolid(acc, verts, tris, true);
}

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: TundraPermafrostSeedVaultMaterialId,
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
 * Build the procedural M3/M6 Tundra Permafrost Seed Vault (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildTundraPermafrostSeedVaultModel(): TundraPermafrostSeedVaultModel {
  const M = TUNDRA_PERMAFROST_SEED_VAULT_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const octPhase = Math.PI / 8;

  // --- 1. Grounded Armoured Octagonal Cryo-Foundation Bastion (`y = 0.000 m`) ---
  addFrustum(acc, 0, 0.0, 0, 6.55, 6.05, 0.85, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.82, 0, 5.55, 5.38, 0.48, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 1.28, 0, 5.42, 4.65, 1.48, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 2.74, 0, 4.88, 4.72, 0.44, 8, M.trim, octPhase, false);

  // 8 angled snow-deflector buttresses braced around the permafrost foundation
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(acc, [ca * 5.95, 0.48, sa * 5.95], [ca * 4.05, 3.85, sa * 4.05], 0.3, 6, M.stone);
    addBox(acc, ca * 5.95, 0.0, sa * 5.95, 0.48, 0.74, 0.48, M.secondary);
  }

  // --- 2. Projecting +z Pressurized Airlock Tunnel, Heated Convoy Ramp & Frost Markers ---
  addRampWedge(acc, 0, 1.92, 4.65, 9.55, 0.0, 1.56, 0.32, M.stone);
  for (const sx of [-1, 1] as const) {
    addRampWedge(acc, sx * 2.1, 0.21, 4.65, 9.55, 0.0, 1.98, 0.64, M.trim);
  }
  // Pressurized cryo-airlock tunnel vestibule projecting on `+z`
  addBox(acc, 0, 1.42, 4.65, 1.78, 3.35, 1.05, M.primary);
  addBox(acc, 0, 1.55, 5.62, 1.06, 2.38, 0.22, M.secondary);
  addBox(acc, 0, 4.35, 4.92, 1.94, 0.42, 0.94, M.trim);
  addRampWedge(acc, 0, 1.85, 3.55, 5.95, 4.75, 5.55, 4.88, M.primary);
  addBox(acc, 0, 4.02, 5.76, 1.02, 0.2, 0.1, M.accent);

  // Twin amber frost-markers flanking the convoy ramp toe (`x = +/-2.95, z = 8.75`)
  for (const sx of [-1, 1] as const) {
    const px = sx * 2.95;
    const pz = 8.75;
    addFrustum(acc, px, 0.0, pz, 0.7, 0.58, 0.56, 6, M.stone, 0, false);
    addFrustum(acc, px, 0.54, pz, 0.44, 0.36, 1.32, 6, M.primary, 0, false);
    addFrustum(acc, px, 1.84, pz, 0.38, 0.32, 0.72, 6, M.glass, 0, false);
    addFrustum(acc, px, 2.54, pz, 0.46, 0.38, 0.22, 6, M.trim, 0, false);
    addCone(acc, px, 2.74, pz, 0.3, 0.72, 6, M.accent, 0);
  }

  // Rear `-z` permafrost anchor wedge (kept shorter than `+z` ramp so `maxZ > |minZ|`)
  addBox(acc, 0, 0.0, -5.85, 1.02, 4.15, 0.78, M.stone);
  addFrustum(acc, 0, 0.0, -6.4, 0.88, 0.54, 3.25, 6, M.secondary, 0, false);

  // --- 3. Faceted Cryo-Dome Conservatory & Dual Radiator-Loop Tori ---
  addFrustum(acc, 0, 3.16, 0, 4.45, 4.12, 1.48, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 4.62, 0, 4.75, 4.62, 0.46, 12, M.trim, 0, false);
  // Dual exterior coolant radiator-loop tori (`metal`, `34 x 8` each)
  addHorizontalTorus(acc, 0, 5.48, 0, 4.72, 0.12, 34, 8, M.metal);
  addHorizontalTorus(acc, 0, 6.02, 0, 4.72, 0.12, 34, 8, M.metal);

  // Faceted biodome clerestory (`glass`) + vaulted cryo-carapace ribs (`primary`)
  addFrustum(acc, 0, 5.06, 0, 3.92, 3.32, 2.28, 12, M.glass, 0, true);
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    addStrut(
      acc,
      [Math.cos(a) * 4.12, 4.98, Math.sin(a) * 4.12],
      [Math.cos(a) * 3.48, 7.55, Math.sin(a) * 3.48],
      0.22,
      6,
      M.primary,
    );
  }
  addFrustum(acc, 0, 7.32, 0, 3.68, 2.65, 1.25, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 8.54, 0, 2.78, 2.52, 0.44, 8, M.trim, octPhase, false);

  // --- 4. Twin Symmetric +/-x Heat-Exchanger Condenser Towers ---
  for (const sx of [-1, 1] as const) {
    const tx = sx * 6.65;
    addFrustum(acc, tx, 0.0, 0, 1.18, 0.9, 1.56, 6, M.stone, 0, false);
    addFrustum(acc, tx, 1.54, 0, 0.74, 0.52, 5.45, 6, M.primary, 0, true);
    addFrustum(acc, tx, 4.45, 0, 0.8, 0.74, 0.42, 6, M.trim, 0, false);
    addFrustum(acc, tx, 6.96, 0, 0.64, 0.56, 0.62, 6, M.secondary, 0, false);
    // Vertical XY-plane cryo-radiator torus (`metal`, `28 x 8` each)
    addVerticalTorus(acc, tx, 8.55, 0, 1.12, 0.12, 28, 8, M.metal);
    addBox(acc, tx, 7.92, 0, 0.62, 1.24, 0.18, M.glass);
    addCone(acc, tx, 9.64, 0, 0.28, 0.88, 6, M.accent, 0);

    // Insulated dual thermal conduits + diagonal truss braces (separated endpoints)
    addStrut(acc, [sx * 6.2, 4.65, 0.44], [sx * 4.25, 4.65, 0.44], 0.16, 6, M.primary);
    addStrut(acc, [sx * 6.2, 4.65, -0.44], [sx * 4.25, 4.65, -0.44], 0.16, 6, M.primary);
    addStrut(acc, [sx * 6.3, 6.85, 0], [sx * 3.55, 7.45, 0], 0.14, 6, M.metal);
    addStrut(acc, [sx * 6.3, 2.45, 0], [sx * 4.65, 4.35, 0], 0.15, 6, M.metal);
  }

  // --- 5. Upper Three-Ring Radiative Cooling Crown & Status Spire (`y = 8.96..14.80`) ---
  addFrustum(acc, 0, 8.96, 0, 2.25, 1.82, 0.96, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 9.9, 0, 1.52, 1.18, 2.22, 8, M.glass, octPhase, false);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    addStrut(
      acc,
      [Math.cos(a) * 1.72, 9.82, Math.sin(a) * 1.72],
      [Math.cos(a) * 1.34, 12.28, Math.sin(a) * 1.34],
      0.13,
      6,
      M.primary,
    );
  }

  // Three horizontal radiative cooling crown tori (`metal`)
  addHorizontalTorus(acc, 0, 10.02, 0, 2.86, 0.14, 32, 8, M.metal);
  addHorizontalTorus(acc, 0, 11.12, 0, 2.52, 0.14, 32, 8, M.metal);
  addHorizontalTorus(acc, 0, 12.18, 0, 2.12, 0.13, 30, 8, M.metal);

  addFrustum(acc, 0, 12.1, 0, 1.44, 1.34, 0.42, 8, M.trim, octPhase, false);
  addFrustum(acc, 0, 12.5, 0, 1.16, 0.68, 0.64, 8, M.primary, octPhase, true);
  addFrustum(acc, 0, 13.12, 0, 0.56, 0.42, 0.54, 8, M.accent, octPhase, false);
  addFrustum(acc, 0, 13.64, 0, 0.28, 0.14, 0.54, 6, M.metal, 0, true);
  addCone(acc, 0, 14.16, 0, 0.18, 0.64, 6, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: TUNDRA_PERMAFROST_SEED_VAULT_MATERIALS };
}
