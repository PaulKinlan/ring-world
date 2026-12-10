// Procedural Mangrove Stilt Outpost generator (`ModelKind = 'station'`).
//
// Paired 1:1 with `mangrove-deltas-v1`: an elevated tidal waystation (~11.2 m wide x 11.8 m tall x
// 13.2 m deep) built on braced pilings above brackish mangrove channels:
//   - 12 flared stone tidal footing piers grounded flush on `y = 0.000 m` plus 2 `+z` mooring
//     dolphins flanking the tidal landing pier (`maxZ > |minZ|`)
//   - 12 braced timber/composite pilings with staggered diagonal X-braces, steel gusset collars,
//     and deep under-deck cross-girders
//   - Elevated chamfered main deck with wrap-around catwalk apron, perimeter handrail stanchions,
//     and a sloped `+z` boarding ramp with ribbed non-slip treads down to the tidal float landing
//   - Weather-sealed central waystation cabin with panoramic wrap-around observation windows,
//     rear rainwater catchment tanks, and a wide overhanging double-pitched storm canopy roof
//   - Braced steel navigation beacon mast crowned by a circular service ring, Fresnel lantern
//     glass drum, anemometer cross-arm, and navigation finial reaching `y = 11.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   sloped dock ramp & mooring dolphins facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const MANGROVE_STILT_OUTPOST_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `MANGROVE_STILT_OUTPOST_MATERIALS`. */
export const MANGROVE_STILT_OUTPOST_MATERIAL = {
  /** Main outpost deck, weather-sealed cabin walls, sloped storm canopy roof, and ramp deck. */
  primary: 0,
  /** Braced pilings, diagonal X-brace struts, under-deck girders, and dark roof soffit beams. */
  secondary: 1,
  /** Beacon Fresnel core, zenith finial, `+z` mooring dolphin marker lanterns, and lintel signal. */
  accent: 2,
  /** Steel piling gusset collars, navigation beacon mast, service ring torus, and water tanks. */
  metal: 3,
  /** Perimeter catwalk planks, handrail stanchions & rails, cabin corner battens, and bollards. */
  trim: 4,
  /** Grounded flared stone tidal footing piers and `+z` tidal mooring dolphin bases (`y = 0`). */
  stone: 5,
  /** Panoramic cabin observation glazing and upper beacon lantern glass drum. */
  glass: 6,
} as const;

export type MangroveStiltOutpostMaterialId =
  (typeof MANGROVE_STILT_OUTPOST_MATERIAL)[keyof typeof MANGROVE_STILT_OUTPOST_MATERIAL];

/** Nominal bounding dimensions of the Mangrove Stilt Outpost (metres). */
export const MANGROVE_STILT_OUTPOST_SIZE = {
  widthM: 11.2,
  heightM: 11.8,
  depthM: 13.2,
} as const;

export interface MangroveStiltOutpostModel {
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
  readonly mat: MangroveStiltOutpostMaterialId;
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
  mat: MangroveStiltOutpostMaterialId,
  uvA: Vec2 = [0, 0],
  uvB: Vec2 = [1, 0],
  uvC: Vec2 = [1, 1],
  uvD: Vec2 = [0, 1],
): void {
  tris.push({ a, b, c, uvA, uvB, uvC, mat }, { a, b: c, c: d, uvA, uvB: uvC, uvC: uvD, mat });
}

/** Closed axis-aligned box with per-face outward CCW winding. */
function addBox(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: MangroveStiltOutpostMaterialId,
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
  // -y bottom (outward -y)
  addQuad(tris, 0, 1, 2, 3, mat);
  // +y top (outward +y)
  addQuad(tris, 4, 7, 6, 5, mat);
  // +z front (outward +z)
  addQuad(tris, 3, 2, 6, 7, mat);
  // -z back (outward -z)
  addQuad(tris, 1, 0, 4, 5, mat);
  // +x right (outward +x)
  addQuad(tris, 2, 1, 5, 6, mat);
  // -x left (outward -x)
  addQuad(tris, 0, 3, 7, 4, mat);
  emitClosedSolid(acc, verts, tris, false);
}

/**
 * Closed rectangular plank/slab spanning from `(cx, yStart, zStart)` to `(cx, yEnd, zEnd)`
 * with half-width `hx` and vertical half-thickness `halfT`. Guaranteed outward CCW winding.
 */
function addSlopedSlab(
  acc: MeshAcc,
  cx: number,
  yStart: number,
  zStart: number,
  yEnd: number,
  zEnd: number,
  hx: number,
  halfT: number,
  mat: MangroveStiltOutpostMaterialId,
): void {
  // Ensure zStart < zEnd so cross-section winding stays strictly outward CCW.
  const zA = Math.min(zStart, zEnd);
  const yA = zStart <= zEnd ? yStart : yEnd;
  const zB = Math.max(zStart, zEnd);
  const yB = zStart <= zEnd ? yEnd : yStart;

  const verts: Vec3[] = [
    pt(cx - hx, yA - halfT, zA), // 0: bottom-left start
    pt(cx + hx, yA - halfT, zA), // 1: bottom-right start
    pt(cx + hx, yB - halfT, zB), // 2: bottom-right end
    pt(cx - hx, yB - halfT, zB), // 3: bottom-left end
    pt(cx - hx, yA + halfT, zA), // 4: top-left start
    pt(cx + hx, yA + halfT, zA), // 5: top-right start
    pt(cx + hx, yB + halfT, zB), // 6: top-right end
    pt(cx - hx, yB + halfT, zB), // 7: top-left end
  ];
  const tris: TriSpec[] = [];
  addQuad(tris, 0, 1, 2, 3, mat); // bottom
  addQuad(tris, 4, 7, 6, 5, mat); // top
  addQuad(tris, 3, 2, 6, 7, mat); // +z end
  addQuad(tris, 1, 0, 4, 5, mat); // -z start
  addQuad(tris, 2, 1, 5, 6, mat); // +x side
  addQuad(tris, 0, 3, 7, 4, mat); // -x side
  emitClosedSolid(acc, verts, tris, false);
}

/**
 * Closed roof pitch panel spanning across `x` from `xInner` to `xOuter` (on either `+x` or `-x`
 * side), sloping from `yInner` down to `yOuter`, with `z0..z1` length and vertical thickness `thick`.
 */
function addRoofSlopePanel(
  acc: MeshAcc,
  xA: number,
  yA: number,
  xB: number,
  yB: number,
  z0: number,
  z1: number,
  thick: number,
  mat: MangroveStiltOutpostMaterialId,
): void {
  // Normalize so xLeft < xRight for consistent outward CCW winding.
  const xL = Math.min(xA, xB);
  const yL = xA <= xB ? yA : yB;
  const xR = Math.max(xA, xB);
  const yR = xA <= xB ? yB : yA;

  const verts: Vec3[] = [
    pt(xL, yL - thick, z0), // 0
    pt(xR, yR - thick, z0), // 1
    pt(xR, yR - thick, z1), // 2
    pt(xL, yL - thick, z1), // 3
    pt(xL, yL, z0), // 4
    pt(xR, yR, z0), // 5
    pt(xR, yR, z1), // 6
    pt(xL, yL, z1), // 7
  ];
  const tris: TriSpec[] = [];
  addQuad(tris, 0, 1, 2, 3, mat); // soffit
  addQuad(tris, 4, 7, 6, 5, mat); // top
  addQuad(tris, 3, 2, 6, 7, mat); // +z gable
  addQuad(tris, 1, 0, 4, 5, mat); // -z gable
  addQuad(tris, 2, 1, 5, 6, mat); // +x eave/ridge
  addQuad(tris, 0, 3, 7, 4, mat); // -x eave/ridge
  emitClosedSolid(acc, verts, tris, false);
}

/** Closed vertical frustum (prism/cylinder) with optional radius taper. */
function addFrustum(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r0: number,
  r1: number,
  height: number,
  sides: number,
  mat: MangroveStiltOutpostMaterialId,
  phase = 0,
  smooth = false,
): void {
  const y1 = y0 + height;
  const verts: Vec3[] = [];
  const botCenter = 0;
  verts.push(pt(cx, y0, cz));
  const topCenter = 1;
  verts.push(pt(cx, y1, cz));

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

    // Outer side wall (CCW outward when viewed from outside: b0 -> t0 -> t1 -> b1)
    addQuad(tris, b0, t0, t1, b1, mat, [u0, 0], [u0, 1], [u1, 1], [u1, 0]);

    // Bottom cap (outward -y: botCenter -> b0 -> b1)
    tris.push({
      a: botCenter,
      b: b0,
      c: b1,
      uvA: [0.5, 0.5],
      uvB: [u0, 0],
      uvC: [u1, 0],
      mat,
    });

    // Top cap (outward +y: topCenter -> t1 -> t0)
    tris.push({
      a: topCenter,
      b: t1,
      c: t0,
      uvA: [0.5, 0.5],
      uvB: [u1, 1],
      uvC: [u0, 1],
      mat,
    });
  }
  emitClosedSolid(acc, verts, tris, smooth);
}

/** Closed pointed spire/cone frustum (bottom disk at `y0`, apex at `y0 + height`). */
function addCone(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r: number,
  height: number,
  sides: number,
  mat: MangroveStiltOutpostMaterialId,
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
    // Side (outward CCW: b0 -> apex -> b1)
    tris.push({
      a: b0,
      b: 1,
      c: b1,
      uvA: [u0, 0],
      uvB: [0.5, 1],
      uvC: [u1, 0],
      mat,
    });
    // Bottom cap (outward -y: 0 -> b0 -> b1)
    tris.push({
      a: 0,
      b: b0,
      c: b1,
      uvA: [0.5, 0.5],
      uvB: [u0, 0],
      uvC: [u1, 0],
      mat,
    });
  }
  emitClosedSolid(acc, verts, tris, false);
}

/** Closed 3D structural strut between arbitrary endpoints `p0` and `p1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  radius: number,
  sides: number,
  mat: MangroveStiltOutpostMaterialId,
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

  // Verify ring handedness relative to dir so side & cap triangles are strictly outward CCW.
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

/** Closed horizontal torus centred at `(cx, cy, cz)` in the XZ plane. */
function addHorizontalTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: MangroveStiltOutpostMaterialId,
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
      // Outward CCW around XZ torus: p00 -> p01 -> p11 -> p10
      addQuad(tris, p00, p01, p11, p10, mat, [u0, v0], [u0, v1], [u1, v1], [u1, v0]);
    }
  }
  emitClosedSolid(acc, verts, tris, true);
}

/** Closed chamfered octagonal deck/cabin prism extruded vertically from `y0` to `y1`. */
function addChamferedBox(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  chamfer: number,
  mat: MangroveStiltOutpostMaterialId,
): void {
  const c = Math.min(chamfer, hx * 0.45, hz * 0.45);
  // CCW outline in XZ plane when viewed from +y (so +y top cap is center -> i -> next,
  //Wait: in right-handed XZ with +y up, standard CCW from +y has increasing angle from +x toward -z).
  const ring: readonly [number, number][] = [
    [cx + hx, cz - hz + c],
    [cx + hx - c, cz - hz],
    [cx - hx + c, cz - hz],
    [cx - hx, cz - hz + c],
    [cx - hx, cz + hz - c],
    [cx - hx + c, cz + hz],
    [cx + hx - c, cz + hz],
    [cx + hx, cz + hz - c],
  ];
  const sides = ring.length;
  const y1 = y0 + hy;
  const verts: Vec3[] = [pt(cx, y0, cz), pt(cx, y1, cz)];
  const botStart = 2;
  for (const [rx, rz] of ring) verts.push(pt(rx, y0, rz));
  const topStart = botStart + sides;
  for (const [rx, rz] of ring) verts.push(pt(rx, y1, rz));

  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const b0 = botStart + i;
    const b1 = botStart + next;
    const t0 = topStart + i;
    const t1 = topStart + next;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    // Ring goes CCW when viewed from +y -> outward side is b0 -> b1 -> t1 -> t0
    addQuad(tris, b0, b1, t1, t0, mat, [u0, 0], [u1, 0], [u1, 1], [u0, 1]);
    // Bottom cap (outward -y): 0 -> b1 -> b0
    tris.push({ a: 0, b: b1, c: b0, uvA: [0.5, 0.5], uvB: [u1, 0], uvC: [u0, 0], mat });
    // Top cap (outward +y): 1 -> t0 -> t1
    tris.push({ a: 1, b: t0, c: t1, uvA: [0.5, 0.5], uvB: [u0, 1], uvC: [u1, 1], mat });
  }
  emitClosedSolid(acc, verts, tris, false);
}

/**
 * Build the procedural Mangrove Stilt Outpost (`ModelKind = 'station'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildMangroveStiltOutpostModel(): MangroveStiltOutpostModel {
  const M = MANGROVE_STILT_OUTPOST_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded tidal stone footings, pilings, steel collars & diagonal X-braces ---
  const pilingXs = [-4.2, -1.55, 1.55, 4.2] as const;
  const pilingZs = [-3.9, -0.3, 3.3] as const;

  for (const px of pilingXs) {
    for (const pz of pilingZs) {
      // Flared stone tidal footing grounded flush on y = 0.000 m
      addFrustum(acc, px, 0.0, pz, 0.54, 0.34, 0.95, 10, M.stone, Math.PI / 10, false);
      // Tall composite timber piling rising to under-deck girder soffit
      addFrustum(acc, px, 0.88, pz, 0.23, 0.2, 3.22, 10, M.secondary, 0, true);
      // Bolted steel gusset collar near piling head
      addFrustum(acc, px, 3.48, pz, 0.27, 0.27, 0.34, 10, M.metal, 0, false);
      // Mid-tide stainless anti-barnacle band
      addFrustum(acc, px, 1.55, pz, 0.245, 0.245, 0.16, 10, M.metal, 0, false);
    }
  }

  // Diagonal X-bracing between outer & inner bents (staggered y/z endpoints -> 0 shared vertices)
  for (const pz of pilingZs) {
    for (const sign of [-1, 1] as const) {
      const xOut = sign * 4.2;
      const xIn = sign * 1.55;
      addStrut(acc, [xOut, 1.25, pz - 0.05], [xIn, 3.28, pz - 0.05], 0.085, 8, M.secondary);
      addStrut(acc, [xOut, 3.22, pz + 0.06], [xIn, 1.32, pz + 0.06], 0.085, 8, M.secondary);
    }
  }
  // Fore-aft sway bracing along outer piling lines (staggered x endpoints)
  for (const sign of [-1, 1] as const) {
    const px = sign * 4.2;
    addStrut(acc, [px - 0.06, 1.38, -3.9], [px - 0.06, 3.16, -0.3], 0.08, 8, M.secondary);
    addStrut(acc, [px + 0.06, 3.12, -3.9], [px + 0.06, 1.44, -0.3], 0.08, 8, M.secondary);
    addStrut(acc, [px - 0.06, 1.38, -0.3], [px - 0.06, 3.16, 3.3], 0.08, 8, M.secondary);
    addStrut(acc, [px + 0.06, 3.12, -0.3], [px + 0.06, 1.44, 3.3], 0.08, 8, M.secondary);
  }

  // Under-deck longitudinal & transverse structural girders
  for (const px of pilingXs) {
    addBox(acc, px, 3.68, -0.3, 0.19, 0.36, 4.35, M.secondary);
  }
  for (const pz of pilingZs) {
    addBox(acc, 0, 3.62, pz, 4.85, 0.32, 0.18, M.secondary);
  }

  // --- 2. Elevated chamfered outpost deck, catwalk apron & perimeter handrails ---
  // Main structural deck slab (y = 4.02..4.34 m, 10.2 x 9.0 m chamfered)
  addChamferedBox(acc, 0, 4.02, -0.3, 5.1, 0.32, 4.5, 0.85, M.primary);
  // Perimeter catwalk deck trim curb rails (embedded 0.02 m into deck slab -> 0 coplanar edge sharing)
  addBox(acc, 0, 4.32, -4.64, 4.22, 0.12, 0.14, M.trim);
  addBox(acc, -4.94, 4.32, -0.3, 0.14, 0.12, 3.62, M.trim);
  addBox(acc, 4.94, 4.32, -0.3, 0.14, 0.12, 3.62, M.trim);
  // Front (+z) catwalk curbs flanking the central ramp opening (x = +/-1.55..+/-4.25)
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 2.9, 4.32, 4.04, 1.32, 0.12, 0.14, M.trim);
  }

  // Perimeter handrail stanchions & double horizontal rails
  const postXsSide = [-4.86, 4.86] as const;
  const postZsSide = [-3.6, -2.0, -0.3, 1.4, 3.1] as const;
  for (const px of postXsSide) {
    for (const pz of postZsSide) {
      addBox(acc, px, 4.44, pz, 0.055, 1.04, 0.055, M.trim);
    }
    // Top & mid rails along +/-x sides
    addBox(acc, px, 5.42, -0.25, 0.05, 0.06, 3.52, M.trim);
    addBox(acc, px, 4.94, -0.25, 0.04, 0.045, 3.52, M.trim);
  }
  const postXsBack = [-3.9, -2.0, 0.0, 2.0, 3.9] as const;
  for (const px of postXsBack) {
    addBox(acc, px, 4.44, -4.64, 0.055, 1.04, 0.055, M.trim);
  }
  addBox(acc, 0, 5.42, -4.64, 4.1, 0.06, 0.05, M.trim);
  addBox(acc, 0, 4.94, -4.64, 4.1, 0.045, 0.04, M.trim);

  // Front (+z) deck handrail wings flanking the ramp entry
  for (const sign of [-1, 1] as const) {
    for (const rx of [1.65, 2.85, 4.05] as const) {
      addBox(acc, sign * rx, 4.44, 4.04, 0.055, 1.04, 0.055, M.trim);
    }
    addBox(acc, sign * 2.85, 5.42, 4.04, 1.28, 0.06, 0.05, M.trim);
    addBox(acc, sign * 2.85, 4.94, 4.04, 1.28, 0.045, 0.04, M.trim);
  }

  // --- 3. +z Sloped boarding ramp, tidal landing float pier & twin mooring dolphins ---
  // Sloped ramp deck descending from (y = 4.18, z = 4.05) to (y = 0.72, z = 6.75)
  addSlopedSlab(acc, 0, 4.16, 4.05, 0.78, 6.68, 1.38, 0.14, M.primary);
  // Twin under-ramp structural stringers
  for (const sign of [-1, 1] as const) {
    addSlopedSlab(acc, sign * 1.12, 3.9, 4.05, 0.54, 6.68, 0.12, 0.15, M.secondary);
    // Sloped ramp guardrails & stanchions
    addSlopedSlab(acc, sign * 1.32, 5.2, 4.12, 1.82, 6.62, 0.045, 0.04, M.trim);
    addSlopedSlab(acc, sign * 1.32, 4.74, 4.12, 1.36, 6.62, 0.035, 0.03, M.trim);
    for (let s = 0; s <= 3; s++) {
      const t = s / 3;
      const rz = 4.18 + t * (6.56 - 4.18);
      const ry = 4.12 + t * (0.76 - 4.12);
      addBox(acc, sign * 1.32, ry, rz, 0.045, 1.06, 0.045, M.trim);
    }
  }
  // Ribbed non-slip ramp cleats
  for (let c = 0; c < 7; c++) {
    const t = (c + 0.5) / 7;
    const rz = 4.18 + t * (6.52 - 4.18);
    const ry = 4.28 + t * (0.9 - 4.28);
    addBox(acc, 0, ry, rz, 1.18, 0.04, 0.055, M.trim);
  }
  // Steel ramp hinge brackets at upper landing
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.12, 4.18, 4.08, 0.16, 0.18, 0.22, M.metal);
  }

  // Tidal landing pier float at +z foot of ramp (grounded via stone sub-piers to y = 0)
  addBox(acc, 0, 0.52, 7.12, 2.15, 0.28, 0.72, M.primary);
  addBox(acc, 0, 0.8, 7.72, 2.05, 0.08, 0.09, M.trim);
  for (const sign of [-1, 1] as const) {
    addFrustum(acc, sign * 1.55, 0.0, 7.18, 0.44, 0.3, 0.58, 10, M.stone, 0, false);
    // Mooring bollards on the landing float
    addFrustum(acc, sign * 1.72, 0.8, 7.36, 0.13, 0.11, 0.36, 8, M.metal, 0, false);
    addFrustum(acc, sign * 1.72, 1.14, 7.36, 0.16, 0.16, 0.07, 8, M.metal, 0, false);
  }

  // Twin +z tidal mooring dolphins flanking the approach channel (grounded at y = 0)
  for (const sign of [-1, 1] as const) {
    const dx = sign * 3.15;
    const dz = 6.95;
    addFrustum(acc, dx, 0.0, dz, 0.56, 0.36, 1.05, 10, M.stone, Math.PI / 10, false);
    addFrustum(acc, dx, 0.98, dz, 0.24, 0.21, 1.72, 10, M.secondary, 0, true);
    addFrustum(acc, dx, 2.58, dz, 0.28, 0.28, 0.18, 10, M.metal, 0, false);
    // Approach navigation marker lantern atop each dolphin
    addFrustum(acc, dx, 2.76, dz, 0.18, 0.18, 0.36, 10, M.glass, 0, true);
    addFrustum(acc, dx, 2.82, dz, 0.1, 0.1, 0.24, 8, M.accent, 0, false);
    addCone(acc, dx, 3.12, dz, 0.24, 0.22, 10, M.metal, 0);
  }

  // --- 4. Weather-sealed central waystation cabin & panoramic observation windows ---
  // Cabin lower dado wall (y = 4.34..5.28 m)
  addChamferedBox(acc, 0, 4.34, -0.55, 3.35, 0.94, 2.85, 0.48, M.primary);
  // Cabin upper header wall (y = 6.46..7.26 m)
  addChamferedBox(acc, 0, 6.46, -0.55, 3.35, 0.8, 2.85, 0.48, M.primary);
  // Recessed interior dark core behind glazing band (y = 5.26..6.48 m)
  addChamferedBox(acc, 0, 5.26, -0.55, 3.08, 1.22, 2.58, 0.42, M.secondary);
  // Panoramic wrap-around observation glazing band (y = 5.28..6.46 m)
  addChamferedBox(acc, 0, 5.28, -0.55, 3.24, 1.18, 2.74, 0.45, M.glass);

  // Structural corner piers & window mullions (symmetric +/-x)
  for (const sign of [-1, 1] as const) {
    // 4 chamfered corner piers
    addBox(acc, sign * 3.12, 4.34, 2.02, 0.2, 2.92, 0.2, M.trim);
    addBox(acc, sign * 3.12, 4.34, -3.12, 0.2, 2.92, 0.2, M.trim);
    // Side (+/-x) window mullions
    for (const mz of [-1.8, -0.55, 0.7] as const) {
      addBox(acc, sign * 3.27, 5.26, mz, 0.08, 1.22, 0.08, M.trim);
    }
    // Front (+z) & back (-z) mullions
    addBox(acc, sign * 1.45, 5.26, 2.22, 0.08, 1.22, 0.08, M.trim);
    addBox(acc, sign * 1.45, 5.26, -3.32, 0.08, 1.22, 0.08, M.trim);
  }
  // +z doorway surround & illuminated signal lintel bar
  addBox(acc, 0, 4.34, 2.3, 0.92, 2.16, 0.14, M.trim);
  addBox(acc, 0, 4.38, 2.38, 0.74, 1.98, 0.09, M.secondary);
  addBox(acc, 0, 6.52, 2.34, 0.96, 0.18, 0.12, M.accent);

  // Twin rear (-z) rainwater catchment cistern tanks & metal feeder pipes
  for (const sign of [-1, 1] as const) {
    const tx = sign * 2.15;
    const tz = -3.88;
    addFrustum(acc, tx, 4.34, tz, 0.52, 0.52, 2.28, 12, M.metal, 0, true);
    addFrustum(acc, tx, 6.6, tz, 0.5, 0.18, 0.28, 12, M.metal, 0, false);
    // Tank hoop bands
    addFrustum(acc, tx, 4.95, tz, 0.545, 0.545, 0.08, 12, M.trim, 0, false);
    addFrustum(acc, tx, 5.88, tz, 0.545, 0.545, 0.08, 12, M.trim, 0, false);
  }

  // --- 5. Wide overhanging double-pitched storm canopy roof ---
  // Sloped eaves extending to +/-5.60 m width (`widthM = 11.2 m`) and z = -4.85..+3.75 m
  addRoofSlopePanel(acc, 0.04, 9.14, 5.6, 7.18, -4.85, 3.75, 0.24, M.primary);
  addRoofSlopePanel(acc, -5.6, 7.18, -0.04, 9.14, -4.85, 3.75, 0.24, M.primary);
  // Central storm-ridge cap beam
  addBox(acc, 0, 9.02, -0.55, 0.34, 0.28, 4.42, M.trim);
  // Gable & mid roof structural purlin ribs under the overhanging eaves
  for (const rz of [-4.45, -2.5, -0.55, 1.4, 3.35] as const) {
    addRoofSlopePanel(acc, 0.15, 8.9, 5.45, 6.96, rz - 0.09, rz + 0.09, 0.18, M.secondary);
    addRoofSlopePanel(acc, -5.45, 6.96, -0.15, 8.9, rz - 0.09, rz + 0.09, 0.18, M.secondary);
  }
  // Eave gutter channels along +/-5.55 m
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 5.52, 6.88, -0.55, 0.12, 0.16, 4.35, M.metal);
  }
  // Upper storm louver clerestory monitors along the ridge flanks
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 0.92, 8.58, -0.55, 0.32, 0.34, 2.2, M.trim);
  }

  // --- 6. Navigation beacon mast, service ring torus, Fresnel drum & anemometer ---
  const mastZ = -0.55;
  // Steel roof-saddle base flange
  addFrustum(acc, 0, 9.18, mastZ, 0.68, 0.42, 0.36, 12, M.metal, 0, false);
  // Central beacon mast column
  addFrustum(acc, 0, 9.48, mastZ, 0.16, 0.12, 1.18, 12, M.metal, 0, true);
  // 4 splayed quadpod stabilizer struts anchored to the storm canopy
  const strutAnchors: readonly [number, number][] = [
    [1.28, 1.05],
    [-1.28, 1.05],
    [1.28, -1.05],
    [-1.28, -1.05],
  ];
  for (let i = 0; i < strutAnchors.length; i++) {
    const [sx, sz] = at(strutAnchors, i);
    const topY = 10.3 + (i % 2) * 0.04;
    addStrut(acc, [sx, 8.65, mastZ + sz], [sx * 0.14, topY, mastZ + sz * 0.14], 0.06, 8, M.metal);
  }

  // Circular service gallery ring torus around the beacon base (`y = 10.42 m`)
  addHorizontalTorus(acc, 0, 10.42, mastZ, 0.88, 0.065, 24, 10, M.metal);
  addFrustum(acc, 0, 10.34, mastZ, 0.56, 0.56, 0.16, 12, M.trim, 0, false);

  // Beacon Fresnel lantern glass drum & glowing accent emitter core (`y = 10.50..11.18 m`)
  addFrustum(acc, 0, 10.5, mastZ, 0.38, 0.38, 0.68, 14, M.glass, 0, true);
  addFrustum(acc, 0, 10.58, mastZ, 0.21, 0.21, 0.52, 10, M.accent, 0, true);
  // Vertical lantern cage ribs
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    const rx = Math.cos(a) * 0.42;
    const rz = mastZ + Math.sin(a) * 0.42;
    addFrustum(acc, rx, 10.48, rz, 0.032, 0.032, 0.72, 6, M.metal, 0, false);
  }

  // Anemometer / weather sensor cross-arm (`y = 10.02 m`)
  addBox(acc, 0, 9.98, mastZ, 1.38, 0.06, 0.06, M.metal);
  for (const sign of [-1, 1] as const) {
    addFrustum(acc, sign * 1.34, 9.92, mastZ, 0.09, 0.06, 0.26, 8, M.accent, 0, false);
  }

  // Conical beacon hood & zenith navigation finial reaching exact `y = 11.80 m`
  addFrustum(acc, 0, 11.18, mastZ, 0.46, 0.14, 0.26, 14, M.metal, 0, false);
  addCone(acc, 0, 11.44, mastZ, 0.11, 0.36, 10, M.accent, 0);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: MANGROVE_STILT_OUTPOST_MATERIALS };
}
