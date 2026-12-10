// Procedural Obsidian Monolith Beacon generator (`ModelKind = 'ruin'`).
//
// Paired 1:1 with `obsidian-steppes-v1`: a stepped volcanic basalt-and-brass relay obelisk
// (~9.2 m wide x 13.4 m tall x 10.2 m deep) anchored onto volcanic obsidian tablelands:
//   - 3-tier stepped octagonal obsidian-basalt foundation plinth grounded flush on `y = 0.000 m`,
//     braced by 6 radial volcanic buttress spurs and a `+z` 5-step ceremonial approach stair
//     flanked by twin brass-capped marker obelisks (`maxZ > |minZ|`)
//   - 4-tier stepped faceted obsidian monolith obelisk shaft (`y = 1.45..11.85 m`) with deep
//     shadow reveals, vertical brass relay conduits, carved cornice collars, and recessed
//     translucent obsidian-quartz crystalline resonance slits
//   - Twin sweeping symmetrical resonant acoustic/EM blade fins flanking `+/-x` (`x = +/-4.55 m`)
//     with structural brass frame spars and glowing accent tuning nodes
//   - Cantilevered forward-offset circular brass collector ring (`y = 8.45 m`, `majorR = 2.65 m`)
//     and concentric inner calibration torus carried on 4 angled structural brass trusses, ringed
//     by 6 crystalline harmonic collector prisms
//   - Stepped obsidian pyramidion capstone and zenith relay emitter finial reaching exact `y = 13.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   ceremonial approach stair & cantilevered collector ring facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const OBSIDIAN_MONOLITH_BEACON_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `OBSIDIAN_MONOLITH_BEACON_MATERIALS`. */
export const OBSIDIAN_MONOLITH_BEACON_MATERIAL = {
  /** 4-tier stepped faceted obsidian monolith shaft and upper pyramidion capstone. */
  primary: 0,
  /** Deep shadow reveals between monolith tiers, rear counter-buttress spine, and cradle base. */
  secondary: 1,
  /** Zenith emitter core, apex finial, twin resonant fin tuning tips, and approach lantern cores. */
  accent: 2,
  /** Cantilevered circular brass collector ring, inner calibration torus, trusses, and conduits. */
  metal: 3,
  /** Twin sweeping symmetrical resonant fins, carved cornice collars, and stair border kerbs. */
  trim: 4,
  /** Grounded 3-tier octagonal volcanic basalt plinth, radial buttress spurs, and `+z` steps. */
  stone: 5,
  /** Vertical crystalline quartz resonance slits, 6 harmonic ring prisms, and emitter heart. */
  glass: 6,
} as const;

export type ObsidianMonolithBeaconMaterialId =
  (typeof OBSIDIAN_MONOLITH_BEACON_MATERIAL)[keyof typeof OBSIDIAN_MONOLITH_BEACON_MATERIAL];

/** Nominal bounding dimensions of the Obsidian Monolith Beacon (metres). */
export const OBSIDIAN_MONOLITH_BEACON_SIZE = {
  widthM: 9.2,
  heightM: 13.4,
  depthM: 10.2,
} as const;

export interface ObsidianMonolithBeaconModel {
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
  readonly mat: ObsidianMonolithBeaconMaterialId;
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
  mat: ObsidianMonolithBeaconMaterialId,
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
  mat: ObsidianMonolithBeaconMaterialId,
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

/** Closed vertical tapered prism/frustum centred at `(cx, y0..y0+height, cz)`. */
function addFrustum(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r0: number,
  r1: number,
  height: number,
  sides: number,
  mat: ObsidianMonolithBeaconMaterialId,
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

/** Closed pointed pyramid/cone from `y0` to apex `y0 + height`. */
function addPyramid(
  acc: MeshAcc,
  cx: number,
  y0: number,
  cz: number,
  r: number,
  height: number,
  sides: number,
  mat: ObsidianMonolithBeaconMaterialId,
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

/** Closed bipyramidal crystal octahedron/prism centred at `(cx, cy, cz)`. */
function addCrystal(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
  sides: number,
  mat: ObsidianMonolithBeaconMaterialId,
): void {
  const verts: Vec3[] = [pt(cx, cy - ry, cz), pt(cx, cy + ry, cz)];
  const ringStart = 2;
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    verts.push(pt(cx + Math.cos(a) * rx, cy, cz + Math.sin(a) * rz));
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const r0 = ringStart + i;
    const r1 = ringStart + next;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    // Upper half (outward CCW: r0 -> top -> r1)
    tris.push({ a: r0, b: 1, c: r1, uvA: [u0, 0.5], uvB: [0.5, 1], uvC: [u1, 0.5], mat });
    // Lower half (outward CCW: r1 -> bot -> r0)
    tris.push({ a: r1, b: 0, c: r0, uvA: [u1, 0.5], uvB: [0.5, 0], uvC: [u0, 0.5], mat });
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
  mat: ObsidianMonolithBeaconMaterialId,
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
 * Closed torus tilted forward around the X axis by `tiltRad` (so `tiltRad = 0` lies in the
 * horizontal XZ plane, and `tiltRad > 0` dips the `+z` front edge downward toward approaching
 * travelers). Guaranteed outward CCW winding.
 */
function addTiltedTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  tiltRad: number,
  mat: ObsidianMonolithBeaconMaterialId,
): void {
  const cosTilt = Math.cos(tiltRad);
  const sinTilt = Math.sin(tiltRad);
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
      const lx = r * ct;
      const ly = minorR * sp;
      const lz = r * st;
      // Rotate around X axis by +tiltRad (preserves x = 0 symmetry and right-handed orientation)
      const ry = ly * cosTilt - lz * sinTilt;
      const rz = ly * sinTilt + lz * cosTilt;
      verts.push(pt(cx + lx, cy + ry, cz + rz));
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

/**
 * Closed radial volcanic buttress spur anchored flush at `y = 0` extending outward at azimuth
 * `angle` from inner radius `rIn` to outer radius `rOut`, sloping down from `hIn` to `hOut`.
 */
function addRadialButtress(
  acc: MeshAcc,
  angle: number,
  rIn: number,
  rOut: number,
  hIn: number,
  hOut: number,
  halfWidth: number,
  mat: ObsidianMonolithBeaconMaterialId,
): void {
  const dx = Math.cos(angle);
  const dz = Math.sin(angle);
  // Tangent vector in XZ such that (dir x up) = (-dz, 0, dx) or right-handed frame:
  // Let local +z = outward radial (dx, 0, dz), local +y = (0, 1, 0), so local +x = (-dz, 0, dx).
  const tx = -dz;
  const tz = dx;
  const toWorld = (lx: number, ly: number, lz: number): Vec3 =>
    pt(dx * lz + tx * lx, ly, dz * lz + tz * lx);

  const verts: Vec3[] = [
    toWorld(-halfWidth, 0, rIn), // 0: bottom-left inner
    toWorld(halfWidth, 0, rIn), // 1: bottom-right inner
    toWorld(halfWidth * 0.72, 0, rOut), // 2: bottom-right outer
    toWorld(-halfWidth * 0.72, 0, rOut), // 3: bottom-left outer
    toWorld(-halfWidth * 0.78, hIn, rIn), // 4: top-left inner
    toWorld(halfWidth * 0.78, hIn, rIn), // 5: top-right inner
    toWorld(halfWidth * 0.54, hOut, rOut), // 6: top-right outer
    toWorld(-halfWidth * 0.54, hOut, rOut), // 7: top-left outer
  ];
  const tris: TriSpec[] = [];
  addQuad(tris, 0, 1, 2, 3, mat); // bottom (-y)
  addQuad(tris, 4, 7, 6, 5, mat); // sloped top (+y)
  addQuad(tris, 3, 2, 6, 7, mat); // outer face (+local z)
  addQuad(tris, 1, 0, 4, 5, mat); // inner face (-local z)
  addQuad(tris, 2, 1, 5, 6, mat); // right side (+local x)
  addQuad(tris, 0, 3, 7, 4, mat); // left side (-local x)
  emitClosedSolid(acc, verts, tris, false);
}

/**
 * Closed sweeping resonant acoustic/EM fin vane extending symmetrically along `sign * x`
 * (`sign = -1 | 1`) from inner root `(xIn, yIn0..yIn1)` to canted outer tip `(xOut, yOut0..yOut1)`
 * with tapered Z thickness. Guaranteed outward CCW winding on both `-x` and `+x` mirrors.
 */
function addResonantFinBlade(
  acc: MeshAcc,
  sign: -1 | 1,
  xIn: number,
  yIn0: number,
  yIn1: number,
  xOut: number,
  yOut0: number,
  yOut1: number,
  zCenter: number,
  hzIn: number,
  hzOut: number,
  mat: ObsidianMonolithBeaconMaterialId,
): void {
  const xa = sign * xIn;
  const xb = sign * xOut;
  // Normalize left (smaller x) vs right (larger x) so box winding stays strictly outward CCW.
  const leftIsIn = xa < xb;
  const xL = leftIsIn ? xa : xb;
  const yL0 = leftIsIn ? yIn0 : yOut0;
  const yL1 = leftIsIn ? yIn1 : yOut1;
  const hzL = leftIsIn ? hzIn : hzOut;

  const xR = leftIsIn ? xb : xa;
  const yR0 = leftIsIn ? yOut0 : yIn0;
  const yR1 = leftIsIn ? yOut1 : yIn1;
  const hzR = leftIsIn ? hzOut : hzIn;

  const verts: Vec3[] = [
    pt(xL, yL0, zCenter - hzL), // 0: bottom-left back
    pt(xR, yR0, zCenter - hzR), // 1: bottom-right back
    pt(xR, yR0, zCenter + hzR), // 2: bottom-right front
    pt(xL, yL0, zCenter + hzL), // 3: bottom-left front
    pt(xL, yL1, zCenter - hzL), // 4: top-left back
    pt(xR, yR1, zCenter - hzR), // 5: top-right back
    pt(xR, yR1, zCenter + hzR), // 6: top-right front
    pt(xL, yL1, zCenter + hzL), // 7: top-left front
  ];
  const tris: TriSpec[] = [];
  addQuad(tris, 0, 1, 2, 3, mat); // bottom edge
  addQuad(tris, 4, 7, 6, 5, mat); // top edge
  addQuad(tris, 3, 2, 6, 7, mat); // +z front face
  addQuad(tris, 1, 0, 4, 5, mat); // -z back face
  addQuad(tris, 2, 1, 5, 6, mat); // +x end cap
  addQuad(tris, 0, 3, 7, 4, mat); // -x end cap
  emitClosedSolid(acc, verts, tris, false);
}

/**
 * Build the procedural Obsidian Monolith Beacon (`ModelKind = 'ruin'`).
 * Pure, deterministic, closed 2-manifold geometry grounded at `y = 0`.
 */
export function buildObsidianMonolithBeaconModel(): ObsidianMonolithBeaconModel {
  const M = OBSIDIAN_MONOLITH_BEACON_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // --- 1. Grounded 3-tier octagonal volcanic basalt plinth & radial buttress spurs ---
  const octPhase = Math.PI / 8;
  addFrustum(acc, 0, 0.0, 0, 4.45, 4.15, 0.52, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 0.52, 0, 3.82, 3.54, 0.5, 8, M.stone, octPhase, false);
  addFrustum(acc, 0, 1.02, 0, 3.16, 2.9, 0.48, 8, M.stone, octPhase, false);
  // Dark shadow undercut collar capping the plinth
  addFrustum(acc, 0, 1.5, 0, 2.72, 2.52, 0.24, 8, M.secondary, octPhase, false);

  // 6 symmetric volcanic buttress spurs anchored flush on y = 0 (3 left / 3 right mirror pairs)
  const spurAngles = [
    Math.PI * 0.16,
    Math.PI * 0.84,
    -Math.PI * 0.16,
    -Math.PI * 0.84,
    -Math.PI * 0.36,
    -Math.PI * 0.64,
  ] as const;
  for (const ang of spurAngles) {
    addRadialButtress(acc, ang, 1.95, 4.55, 2.35, 0.48, 0.42, M.stone);
    addRadialButtress(acc, ang, 2.05, 4.35, 2.46, 0.62, 0.14, M.trim);
  }

  // Rear (-z) heavy counter-buttress spine balancing the forward-cantilevered collector ring
  addRadialButtress(acc, -Math.PI / 2, 1.35, 4.35, 4.85, 1.25, 0.68, M.secondary);
  addRadialButtress(acc, -Math.PI / 2, 1.48, 4.1, 5.02, 1.45, 0.22, M.metal);

  // --- 2. +z Ceremonial 5-step approach stair & twin brass-capped marker obelisks ---
  // Extends forward to z = +5.65 m (`maxZ > |minZ|`, depthM = 10.2 m)
  const stepCount = 5;
  for (let s = 0; s < stepCount; s++) {
    const stepH = 0.28 * (s + 1);
    const zBack = 2.85 + (stepCount - 1 - s) * 0.44;
    const zFront = zBack + 0.52;
    const cz = (zBack + zFront) * 0.5;
    const hz = (zFront - zBack) * 0.5;
    const hx = 1.48 - s * 0.06;
    addBox(acc, 0, 0.0, cz, hx, stepH, hz, M.stone);
  }
  // Twin basalt stair cheek walls & trim border kerbs
  for (const sign of [-1, 1] as const) {
    addBox(acc, sign * 1.66, 0.0, 4.22, 0.22, 1.12, 1.38, M.stone);
    addBox(acc, sign * 1.66, 1.12, 4.22, 0.26, 0.12, 1.44, M.trim);
    // Twin +z approach relay marker obelisks at foot of stair (grounded at y = 0)
    const mx = sign * 2.15;
    const mz = 5.25;
    addFrustum(acc, mx, 0.0, mz, 0.44, 0.34, 0.58, 8, M.stone, octPhase, false);
    addFrustum(acc, mx, 0.58, mz, 0.26, 0.2, 1.55, 8, M.primary, octPhase, false);
    addFrustum(acc, mx, 2.13, mz, 0.24, 0.24, 0.14, 8, M.metal, octPhase, false);
    addCrystal(acc, mx, 2.52, mz, 0.16, 0.28, 0.16, 6, M.accent);
  }
  // Ceremonial +z altar plinth slab at top of stair
  addBox(acc, 0, 1.4, 2.92, 1.32, 0.2, 0.58, M.trim);

  // --- 3. 4-tier stepped faceted obsidian monolith obelisk shaft & pyramidion ---
  // Tier 1 (y = 1.74..4.42 m)
  addFrustum(acc, 0, 1.74, 0, 2.18, 1.88, 2.68, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 4.42, 0, 1.72, 1.72, 0.22, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 4.64, 0, 1.98, 1.86, 0.18, 8, M.trim, octPhase, false);

  // Tier 2 (y = 4.82..7.36 m)
  addFrustum(acc, 0, 4.82, 0, 1.78, 1.52, 2.54, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 7.36, 0, 1.38, 1.38, 0.22, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 7.58, 0, 1.62, 1.5, 0.18, 8, M.trim, octPhase, false);

  // Tier 3 (y = 7.76..10.04 m)
  addFrustum(acc, 0, 7.76, 0, 1.44, 1.18, 2.28, 8, M.primary, octPhase, false);
  addFrustum(acc, 0, 10.04, 0, 1.06, 1.06, 0.2, 8, M.secondary, octPhase, false);
  addFrustum(acc, 0, 10.24, 0, 1.28, 1.16, 0.16, 8, M.trim, octPhase, false);

  // Tier 4 (y = 10.40..11.86 m)
  addFrustum(acc, 0, 10.4, 0, 1.1, 0.86, 1.46, 8, M.primary, octPhase, false);
  // Brass crown collar & stepped obsidian pyramidion capstone
  addFrustum(acc, 0, 11.86, 0, 0.94, 0.84, 0.2, 8, M.metal, octPhase, false);
  addPyramid(acc, 0, 12.06, 0, 0.8, 0.86, 8, M.primary, octPhase);
  // Zenith glowing emitter beacon spire reaching exact `y = 13.40 m`
  addFrustum(acc, 0, 12.66, 0, 0.22, 0.14, 0.34, 8, M.metal, 0, false);
  addCrystal(acc, 0, 13.14, 0, 0.15, 0.26, 0.15, 6, M.accent);

  // Vertical brass relay conduit ribs running up all 4 cardinal/diagonal seams
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    const rx0 = Math.cos(a) * 2.04;
    const rz0 = Math.sin(a) * 2.04;
    const rx1 = Math.cos(a) * 0.92;
    const rz1 = Math.sin(a) * 0.92;
    addStrut(acc, [rx0, 1.76, rz0], [rx1, 11.84, rz1], 0.085, 8, M.metal);
  }

  // Recessed translucent obsidian-quartz vertical resonance slits along +z and -z faces
  const slitTiers: readonly [number, number, number][] = [
    [2.25, 4.18, 1.92],
    [5.18, 7.12, 1.56],
    [8.08, 9.82, 1.24],
    [10.62, 11.68, 0.94],
  ];
  for (const [y0, y1, zOff] of slitTiers) {
    const h = y1 - y0;
    addBox(acc, 0, y0, zOff, 0.18, h, 0.14, M.glass);
    addBox(acc, 0, y0, -zOff, 0.16, h, 0.12, M.glass);
  }
  // +z emitter focus reticle frame & glowing heart crystal at mid-tower waist
  addBox(acc, 0, 4.86, 1.76, 0.56, 0.14, 0.22, M.metal);
  addBox(acc, 0, 6.96, 1.62, 0.48, 0.14, 0.22, M.metal);
  addCrystal(acc, 0, 5.95, 1.88, 0.22, 0.42, 0.2, 6, M.accent);

  // --- 4. Twin sweeping symmetrical resonant fins flanking +/-x (`widthM = 9.2 m`) ---
  for (const sign of [-1, 1] as const) {
    // Lower main sweeping basalt-trim fin blade (`x = 1.55 -> 4.58 m`)
    addResonantFinBlade(acc, sign, 1.52, 2.45, 5.25, 4.56, 4.15, 6.15, 0.0, 0.34, 0.12, M.trim);
    // Upper staggered secondary resonant fin vane (`x = 1.24 -> 3.68 m`)
    addResonantFinBlade(acc, sign, 1.22, 6.05, 8.35, 3.66, 7.55, 9.15, 0.0, 0.26, 0.1, M.trim);
    // Structural brass leading/trailing fin spars (staggered endpoints -> 0 shared vertices)
    addStrut(acc, [sign * 1.58, 2.68, 0.16], [sign * 4.46, 4.35, 0.06], 0.085, 8, M.metal);
    addStrut(acc, [sign * 1.48, 5.08, -0.14], [sign * 4.42, 5.98, -0.05], 0.085, 8, M.metal);
    addStrut(acc, [sign * 1.28, 6.24, 0.12], [sign * 3.56, 7.68, 0.05], 0.075, 8, M.metal);
    // Accent tuning node crystals at the outer fin tips
    addCrystal(acc, sign * 4.56, 5.15, 0.0, 0.18, 0.36, 0.18, 6, M.accent);
    addCrystal(acc, sign * 3.66, 8.35, 0.0, 0.15, 0.28, 0.15, 6, M.accent);
  }

  // --- 5. Cantilevered circular brass collector ring & harmonic crystal prisms ---
  // Forward-offset ring (`cy = 8.45 m`, `cz = +0.72 m`, tilted `16 deg` toward +z)
  const ringY = 8.45;
  const ringZ = 0.72;
  const ringTilt = 0.28; // ~16 deg forward dip
  addTiltedTorus(acc, 0, ringY, ringZ, 2.68, 0.18, 32, 12, ringTilt, M.metal);
  addTiltedTorus(acc, 0, ringY, ringZ, 2.12, 0.09, 28, 10, ringTilt, M.metal);

  // 4 symmetric angled brass structural cantilever trusses bracing the ring to the monolith
  const cosT = Math.cos(ringTilt);
  const sinT = Math.sin(ringTilt);
  const ringPoint = (theta: number, r: number): Vec3 => {
    const lx = Math.cos(theta) * r;
    const lz = Math.sin(theta) * r;
    return [lx, ringY - lz * sinT, ringZ + lz * cosT];
  };

  const trussAngles = [Math.PI * 0.22, Math.PI * 0.78, -Math.PI * 0.22, -Math.PI * 0.78] as const;
  for (let i = 0; i < trussAngles.length; i++) {
    const ang = at(trussAngles, i);
    const outerP = ringPoint(ang, 2.58);
    const innerP = ringPoint(ang, 2.14);
    const rootX = Math.cos(ang) * 1.18;
    const rootZ = Math.sin(ang) * 1.18;
    // Lower & upper diagonal cantilever arms (staggered endpoints -> 0 shared vertices)
    addStrut(acc, [rootX, 6.72 + (i % 2) * 0.04, rootZ], outerP, 0.09, 8, M.metal);
    addStrut(acc, [rootX * 0.86, 9.76 - (i % 2) * 0.04, rootZ * 0.86], innerP, 0.075, 8, M.metal);
  }

  // 6 crystalline harmonic collector prisms mounted symmetrically around the brass collector ring
  const prismAngles = [
    Math.PI * 0.5, // +z front apex
    -Math.PI * 0.5, // -z rear apex
    Math.PI * 0.12,
    Math.PI * 0.88,
    -Math.PI * 0.12,
    -Math.PI * 0.88,
  ] as const;
  for (const ang of prismAngles) {
    const p = ringPoint(ang, 2.68);
    addFrustum(acc, p[0], p[1] - 0.18, p[2], 0.22, 0.22, 0.36, 8, M.secondary, 0, false);
    addCrystal(acc, p[0], p[1] + 0.32, p[2], 0.16, 0.28, 0.16, 6, M.glass);
  }

  // Forward (+z) projecting brass emitter focus prow beneath the collector ring
  const prowP = ringPoint(Math.PI * 0.5, 2.68);
  addStrut(acc, [0, 7.12, 1.38], [0, prowP[1] - 0.22, prowP[2]], 0.11, 8, M.metal);
  addCrystal(acc, 0, prowP[1] - 0.36, prowP[2] + 0.22, 0.16, 0.26, 0.22, 6, M.accent);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: OBSIDIAN_MONOLITH_BEACON_MATERIALS };
}
