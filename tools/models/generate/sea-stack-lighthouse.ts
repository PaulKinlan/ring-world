// Procedural M3/M4 Wave-Carved Basalt Sea-Stack Lighthouse (`ModelKind = 'station'`).
//
// M3/M4 Wave-Carved Basalt Sea-Stack Lighthouse (~10.8 m wide x 16.4 m tall x 12.2 m deep),
// designed for `sea-stacks-v1` coastal headland & sea-arch beacons:
//   - 4-tier wave-carved octagonal basalt sea-cliff plinth grounded flush on `y = 0.000 m`, with
//     flank wave-breaker spurs, a projecting `+z` stone boat-landing quay, storm steps, keeper's
//     porch, and twin harbor lantern bollards (`maxZ > |minZ|`)
//   - Tapered 24-sided masonry lighthouse shaft with recessed storm-shuttered slit windows, carved
//     belt-courses, paired symmetric climbing stone stair-gallery brackets, and a cantilevered
//     upper watch-gallery deck encircled by dual brass guardrail tori
//   - Translucent `glass` Fresnel lantern room housing an illuminated multi-tier Fresnel lens core
//     framed by brass muntins and concentric optical ring tori
//   - Ribbed brass cupola dome, upper acoustic fog-horn ring torus with twin symmetric brass
//     fog-horn trumpets (`+/-x`), and lightning-vane beacon finial reaching exact `y = 16.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   boat-landing quay & keeper's porch facing +z, symmetric across x = 0, CCW outward triangles
//   on closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const SEA_STACK_LIGHTHOUSE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `SEA_STACK_LIGHTHOUSE_MATERIALS`. */
export const SEA_STACK_LIGHTHOUSE_MATERIAL = {
  /** Tapered circular masonry lighthouse tower shaft and keeper's entry porch walls. */
  primary: 0,
  /** Recessed storm-shuttered slit windows, porch entry recess, and dark gallery soffits. */
  secondary: 1,
  /** Harbor quay lantern bollards, illuminated Fresnel lens core, and lightning-vane beacon. */
  accent: 2,
  /** Brass watch-gallery rails, Fresnel optical rings, ribbed cupola dome, and fog-horn trumpets. */
  metal: 3,
  /** Carved basalt belt-courses, climbing gallery brackets, porch eaves, and quay kerbs. */
  trim: 4,
  /** Grounded 4-tier wave-carved basalt sea-cliff plinth, wave-breakers, and `+z` quay (`y = 0`). */
  stone: 5,
  /** Circular Fresnel lantern room glazing and keeper's porch watch-window. */
  glass: 6,
} as const;

export type SeaStackLighthouseMaterialId =
  (typeof SEA_STACK_LIGHTHOUSE_MATERIAL)[keyof typeof SEA_STACK_LIGHTHOUSE_MATERIAL];

/** Nominal bounding dimensions of the Sea-Stack Lighthouse (metres). */
export const SEA_STACK_LIGHTHOUSE_SIZE = {
  widthM: 10.8,
  heightM: 16.4,
  depthM: 12.2,
} as const;

export interface SeaStackLighthouseModel {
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
  readonly mat: SeaStackLighthouseMaterialId;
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
  mat: SeaStackLighthouseMaterialId,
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
  mat: SeaStackLighthouseMaterialId,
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
  mat: SeaStackLighthouseMaterialId,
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
  mat: SeaStackLighthouseMaterialId,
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

/** Closed vaulted brass cupola dome resting on flat base cap at `y0` with height `height`. */
function addDome(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  radius: number,
  height: number,
  lonSegs: number,
  latSegs: number,
  mat: SeaStackLighthouseMaterialId,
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
  mat: SeaStackLighthouseMaterialId,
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

/** Closed tapered 3D horn/strut between arbitrary endpoints `p0` (radius `r0`) and `p1` (radius `r1`). */
function addTaperedStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: SeaStackLighthouseMaterialId,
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
    const off = add3(scale3(u, Math.cos(a) * r0), scale3(v, Math.sin(a) * r0));
    const q = add3(p0, off);
    verts.push(pt(q[0], q[1], q[2]));
  }
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    const off = add3(scale3(u, Math.cos(a) * r1), scale3(v, Math.sin(a) * r1));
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
 * Build the procedural M3/M4 Wave-Carved Basalt Sea-Stack Lighthouse (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildSeaStackLighthouseModel(): SeaStackLighthouseModel {
  const M = SEA_STACK_LIGHTHOUSE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 4-tier wave-carved basalt sea-cliff plinth (`y = 0.000 m`) ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 0.0, 0.0, 5.4, 5.02, 0.64, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.62, 0.0, 4.68, 4.35, 0.56, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.16, 0.0, 3.96, 3.68, 0.52, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.66, 0.0, 3.36, 3.22, 0.44, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 2.08, 0.0, 3.28, 3.28, 0.18, 12, M.trim, 0, false);

  // Twin flank basalt wave-breaker spurs (`+/-x`)
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 4.55, 0.0, -0.35, 0.92, 1.38, 1.45, M.stone);
    addBox(acc, sign * 4.55, 1.36, -0.35, 0.72, 0.24, 1.24, M.trim);
  }

  // Projecting `+z` stone boat-landing quay, storm steps, keeper's porch & bollards (`maxZ > |minZ|`)
  addBox(acc, 0, 0.0, 4.55, 2.12, 1.56, 1.35, M.stone);
  addBox(acc, 0, 1.54, 4.55, 1.98, 0.16, 1.24, M.trim);
  for (let s = 0; s < 4; s++) {
    const sh = 0.36 * (4 - s);
    const sz = 5.85 + s * 0.36;
    addBox(acc, 0, 0.0, sz, 1.48, sh, 0.22, M.stone);
  }
  // Keeper's entry cottage porch hugging `+z` side of tower base
  addBox(acc, 0, 1.68, 3.55, 1.48, 2.25, 1.12, M.primary);
  addBox(acc, 0, 1.82, 4.64, 0.76, 1.68, 0.14, M.secondary);
  addBox(acc, 0, 2.86, 4.72, 0.54, 0.46, 0.1, M.glass);
  addBox(acc, 0, 3.9, 3.55, 1.62, 0.24, 1.24, M.trim);
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.92, 0.0, 6.45, 0.26, 1.08, 0.26, M.stone);
    addBox(acc, sign * 1.92, 1.06, 6.45, 0.18, 0.46, 0.18, M.accent);
  }

  // --- 2. Tapered circular lighthouse tower shaft & paired symmetric spiral stone gallery ---
  addFrustum(acc, 0, 2.22, 0.0, 2.88, 2.38, 4.45, 24, M.primary, 0, true);
  addFrustum(acc, 0, 6.64, 0.0, 2.54, 2.54, 0.24, 24, M.trim, 0, false);
  addFrustum(acc, 0, 6.86, 0.0, 2.36, 1.92, 4.32, 24, M.primary, 0, true);

  // Paired symmetric climbing stone stair-gallery corbel landings (`x = 0` symmetric double spiral)
  const steps = 8;
  for (let i = 0; i < steps; i++) {
    const f = i / (steps - 1);
    const y = 3.1 + f * 7.25;
    const r = 2.82 - f * 0.72;
    const ang = -0.35 * Math.PI + f * (0.7 * Math.PI);
    for (const sign of [-1, 1] as const) {
      const gx = sign * Math.cos(ang) * r;
      const gz = Math.sin(ang) * r;
      addBox(acc, gx, y, gz, 0.34, 0.22, 0.34, M.trim);
    }
  }
  // Recessed storm-shuttered slit windows along `+z`, `-z`, and `+/-x`
  for (const wy of [4.45, 7.95, 9.65] as const) {
    const wr = wy < 6.5 ? 2.66 : wy < 9.0 ? 2.24 : 2.06;
    addBox(acc, 0, wy, wr, 0.24, 0.68, 0.12, M.secondary);
    addBox(acc, 0, wy, -wr, 0.24, 0.68, 0.12, M.secondary);
    addBox(acc, wr, wy, 0, 0.12, 0.68, 0.24, M.secondary);
    addBox(acc, -wr, wy, 0, 0.12, 0.68, 0.24, M.secondary);
  }

  // Cantilevered upper watch-gallery deck, radial stone corbels & dual brass guardrail tori
  addFrustum(acc, 0, 11.12, 0.0, 2.68, 2.74, 0.32, 24, M.trim, 0, false);
  addFrustum(acc, 0, 10.96, 0.0, 2.48, 2.48, 0.18, 24, M.secondary, 0, false);
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const cx = Math.cos(a);
    const cz = Math.sin(a);
    addTaperedStrut(
      acc,
      [cx * 1.88, 10.35, cz * 1.88],
      [cx * 2.58, 11.12, cz * 2.58],
      0.14,
      0.11,
      6,
      M.stone,
    );
    addTaperedStrut(
      acc,
      [cx * 2.54, 11.42, cz * 2.54],
      [cx * 2.54, 12.18, cz * 2.54],
      0.07,
      0.06,
      6,
      M.metal,
    );
  }
  addHorizontalTorus(acc, 0, 11.48, 0.0, 2.62, 0.1, 36, 10, M.metal);
  addHorizontalTorus(acc, 0, 12.18, 0.0, 2.62, 0.1, 36, 10, M.metal);

  // --- 3. Brass Fresnel lantern room, glowing Fresnel core & ribbed brass cupola (`y = 16.40 m`) ---
  addFrustum(acc, 0, 11.42, 0.0, 1.86, 1.86, 0.56, 20, M.primary, 0, true);
  // Translucent `glass` Fresnel lantern cylinder enclosing illuminated `accent` lens drum
  addFrustum(acc, 0, 11.96, 0.0, 1.72, 1.72, 1.88, 24, M.glass, 0, true);
  addFrustum(acc, 0, 12.24, 0.0, 0.96, 0.96, 1.32, 16, M.accent, 0, true);
  // Concentric brass optical-housing ring tori & 8 brass lantern muntins
  addHorizontalTorus(acc, 0, 12.02, 0.0, 1.84, 0.09, 34, 10, M.metal);
  addHorizontalTorus(acc, 0, 13.78, 0.0, 1.84, 0.09, 34, 10, M.metal);
  for (let i = 0; i < 8; i++) {
    const a = octPhase + (i / 8) * TAU;
    const cx = Math.cos(a) * 1.78;
    const cz = Math.sin(a) * 1.78;
    addTaperedStrut(acc, [cx, 11.98, cz], [cx, 13.84, cz], 0.06, 0.06, 6, M.metal);
  }

  // Ribbed brass cupola dome, upper acoustic fog-horn ring torus & twin flared fog-horn trumpets
  addFrustum(acc, 0, 13.82, 0.0, 1.96, 1.88, 0.24, 24, M.trim, 0, false);
  addDome(acc, 0, 14.04, 0.0, 1.78, 1.48, 24, 8, M.metal);
  addHorizontalTorus(acc, 0, 14.68, 0.0, 1.46, 0.09, 28, 10, M.metal);
  for (const sign of [-1, 1] as const) {
    // Symmetric flared brass fog-horn trumpet projecting along `+/-x`
    addTaperedStrut(
      acc,
      [sign * 1.25, 14.68, 0.0],
      [sign * 2.52, 14.84, 0.0],
      0.12,
      0.34,
      10,
      M.metal,
    );
  }
  // Lightning-vane beacon finial reaching exact `y = 16.40 m`
  addFrustum(acc, 0, 15.42, 0.0, 0.36, 0.14, 0.44, 8, M.metal, 0, true);
  addCone(acc, 0, 15.84, 0.0, 0.14, 0.56, 8, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: SEA_STACK_LIGHTHOUSE_MATERIALS };
}
