// Procedural Tepui Sky-Bridge generator (`ModelKind = 'station'`).
//
// Cloud-forest tepui cliff-anchor tower & cantilevered cable-stayed sky-bridge overlook pairing
// with `cloud-forest-v1` ("Tepui Cloud Forest"): a ~9.6 m wide x 14.2 m tall x 12.6 m deep station:
//   - Stepped mossy sandstone cliff-anchor piers (`x = ±2.55 m`, grounded flush on `y = 0.000 m`),
//     linked by a terraced stone plinth, 6 flared rock-bolted buttresses, and rear approach stairs
//   - Twin tapered suspension pylons rising to `y = 13.40 m` with portal cross-beams, X-bracing,
//     bronze cable saddles, and twin lightning-arrestor finials reaching exact `y = 14.20 m`
//   - Long cantilevered `+z` cable-stayed overlook deck projecting to `z = +8.40 m` (`maxZ > |minZ|`)
//     with deep trussed box spine, diagonal cliff knee-braces, flared hexagonal prow balcony,
//     inset translucent `glass` skywalk grate, perimeter stanchions & rails, 6 pairs of taut
//     forestay cables, and 2 pairs of rear backstay anchor cables
//   - Sheltered 24-mullion translucent `glass` rain-lantern observatory (`y = 3.80 -> 9.80 m`)
//     nestled between the pylons beneath an overhanging tiered cloud-forest canopy roof & cupola
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   cantilevered cable-stayed overlook deck facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const TEPUI_SKY_BRIDGE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `TEPUI_SKY_BRIDGE_MATERIALS`. */
export const TEPUI_SKY_BRIDGE_MATERIAL = {
  /** Cantilevered deck planking, overhanging rain-shelter canopy roof, and prow deck framing. */
  primary: 0,
  /** Under-deck box truss spine, canopy soffit eaves, and recessed observatory wall drum. */
  secondary: 1,
  /** Cable-saddle chevrons, pylon finial collars, prow beacon bands, and cupola weather-vane. */
  accent: 2,
  /** Forestay & backstay suspension cables, pylon saddles, lantern mullions, and lightning spires. */
  metal: 3,
  /** Upper suspension pylon masts, portal cross-beams, deck handrails, and radial roof rafters. */
  trim: 4,
  /** Stepped mossy tepui sandstone piers, buttresses, rear stairs, and cable anchor blocks. */
  stone: 5,
  /** Inset prow skywalk viewing grate, 16-bay observatory lantern glazing, and upper clerestory. */
  glass: 6,
} as const;

export type TepuiSkyBridgeMaterialId =
  (typeof TEPUI_SKY_BRIDGE_MATERIAL)[keyof typeof TEPUI_SKY_BRIDGE_MATERIAL];

/** Nominal bounding dimensions of the Tepui Sky-Bridge (metres). */
export const TEPUI_SKY_BRIDGE_SIZE = {
  widthM: 9.6,
  heightM: 14.2,
  depthM: 12.6,
} as const;

export interface TepuiSkyBridgeModel {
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
  readonly mat: TepuiSkyBridgeMaterialId;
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

function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Emit a closed 2-manifold solid from indexed vertices and triangle specs with automatic outward
 * orientation verification (positive signed volume).
 */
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

/** Closed axis-aligned or yaw-rotated rectangular prism (`hx`, `hy`, `hz` half-extents). */
function addBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: TepuiSkyBridgeMaterialId,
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
    [0, 1, 2, 3], // -y
    [4, 7, 6, 5], // +y
    [0, 4, 5, 1], // -z
    [2, 6, 7, 3], // +z
    [0, 3, 7, 4], // -x
    [1, 5, 6, 2], // +x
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

/** Closed tapered rectangular frustum between `y0` and `y1` around `(cx, cz)`. */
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
  mat: TepuiSkyBridgeMaterialId,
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
  readonly mat?: TepuiSkyBridgeMaterialId;
}

/** Closed polygonal lathe solid around vertical axis `(cx, cz)` with `sides >= 3`. */
function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: TepuiSkyBridgeMaterialId,
  angleOffset = 0,
  capBottomMat?: TepuiSkyBridgeMaterialId,
  capTopMat?: TepuiSkyBridgeMaterialId,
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
  const bMat = capBottomMat ?? first.mat ?? defaultMat;
  for (let s = 0; s < sides; s++) {
    const sn = (s + 1) % sides;
    const u0 = s / sides;
    const u1 = (s + 1) / sides;
    tris.push({
      a: botCenter,
      b: botStart + s,
      c: botStart + sn,
      uvA: [0.5, 0.5],
      uvB: [u0, 0],
      uvC: [u1, 0],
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
  const tMat = capTopMat ?? last.mat ?? defaultMat;
  for (let s = 0; s < sides; s++) {
    const sn = (s + 1) % sides;
    const u0 = s / sides;
    const u1 = (s + 1) / sides;
    tris.push({
      a: topCenter,
      b: topStart + sn,
      c: topStart + s,
      uvA: [0.5, 0.5],
      uvB: [u1, 1],
      uvC: [u0, 1],
      mat: tMat,
    });
  }
  emitSolid(acc, verts, tris);
}

/** Closed polygonal strut/cable between `p0 -> p1` with radii `r0 -> r1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: TepuiSkyBridgeMaterialId,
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
 * Build the procedural Tepui Sky-Bridge (`station`) mesh and material table.
 * Grounded on `y = 0`, symmetric across `x = 0`, cantilevered cable-stayed overlook facing `+z`.
 */
export function buildTepuiSkyBridgeModel(): TepuiSkyBridgeModel {
  const M = TEPUI_SKY_BRIDGE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // 1. Stepped mossy sandstone cliff-anchor base terrace grounded flush at `y = 0.000 m`.
  addTaperedBox(acc, 0, -1.0, 0.0, 1.38, 4.78, 3.16, 4.46, 2.94, M.stone);
  addTaperedBox(acc, 0, -0.95, 1.34, 2.52, 4.24, 2.74, 3.94, 2.52, M.stone);
  addTaperedBox(acc, 0, -0.92, 2.48, 3.38, 3.74, 2.34, 3.58, 2.22, M.secondary);

  // Rear stone approach stairs (`z = -4.20..-2.90 m`) ascending to the cliff-anchor terrace.
  for (let step = 0; step < 6; step++) {
    const yBot = step === 0 ? 0.0 : step * 0.56 - 0.03;
    const yTop = (step + 1) * 0.56 + 0.02;
    const zCenter = -4.02 + step * 0.21;
    const hx = 1.48 - step * 0.028;
    addBox(acc, 0, (yBot + yTop) * 0.5, zCenter, hx, (yTop - yBot) * 0.5, 0.17, M.stone);
  }

  // Twin rear cable backstay anchor blocks grounded flush at `y = 0.000 m` (`x = ±2.95 m, z = -3.72 m`).
  for (const side of [-1, 1] as const) {
    const ax = side * 2.95;
    addTaperedBox(acc, ax, -3.72, 0.0, 1.42, 0.78, 0.52, 0.62, 0.42, M.stone);
    addBox(acc, ax, 1.5, -3.72, 0.52, 0.12, 0.34, M.metal);
    addBox(acc, ax, 1.66, -3.72, 0.28, 0.08, 0.2, M.accent);
  }

  // Six flared rock-bolted sandstone buttress piers anchoring the cliff edge (grounded on `y = 0`).
  for (const side of [-1, 1] as const) {
    for (const [bz, bxOff] of [
      [-2.8, 4.46],
      [-0.85, 4.58],
      [1.22, 4.32],
    ] as const) {
      addTaperedBox(acc, side * bxOff, bz, 0.0, 2.26, 0.42, 0.38, 0.24, 0.26, M.stone);
      addBox(acc, side * bxOff, 2.34, bz, 0.27, 0.1, 0.29, M.trim);
    }
  }

  // 2. Twin tapered suspension pylons (`x = ±2.55 m, z = +0.55 m`, grounded on `y = 0` -> `14.20 m`).
  for (const side of [-1, 1] as const) {
    const px = side * 2.55;
    // Lower massive battered sandstone pier base (`y = 0.00 -> 3.85 m`).
    addTaperedBox(acc, px, 0.55, 0.0, 3.85, 0.92, 0.96, 0.68, 0.72, M.stone);
    // Mid tapered structural timber/steel mast (`y = 3.78 -> 8.85 m`).
    addTaperedBox(acc, px, 0.55, 3.78, 8.85, 0.56, 0.6, 0.46, 0.48, M.trim);
    // Mid-height bronze collar ring (`y = 8.76 -> 9.06 m`).
    addBox(acc, px, 8.91, 0.55, 0.54, 0.15, 0.56, M.metal);
    // Upper tapered suspension mast (`y = 9.00 -> 13.38 m`).
    addTaperedBox(acc, px, 0.55, 9.0, 13.38, 0.44, 0.46, 0.34, 0.36, M.trim);
    // Bronze cable-saddle crown housing (`y = 13.28 -> 13.68 m`).
    addBox(acc, px, 13.48, 0.55, 0.46, 0.2, 0.54, M.metal);
    addBox(acc, px, 13.72, 0.55, 0.32, 0.08, 0.38, M.accent);
    // Lightning arrestor spire finial reaching exact `y = 14.20 m`.
    addLathe(
      acc,
      px,
      0.55,
      16,
      [
        { y: 13.76, r: 0.18, mat: M.metal },
        { y: 13.94, r: 0.11, mat: M.accent },
        { y: 14.2, r: 0.02, mat: M.metal },
      ],
      M.metal,
    );
    // Three stepped cable-anchor saddle brackets projecting on +z & -z pylon faces.
    for (const sy of [11.2, 12.15, 13.05] as const) {
      addBox(acc, px, sy, 0.96, 0.24, 0.14, 0.2, M.metal);
      addBox(acc, px, sy, 1.16, 0.14, 0.09, 0.06, M.accent);
    }
    for (const sy of [11.55, 12.75] as const) {
      addBox(acc, px, sy, 0.14, 0.22, 0.13, 0.18, M.metal);
    }
  }

  // Horizontal portal cross-beams & X-bracing linking the twin suspension pylons above the observatory.
  addBox(acc, 0, 10.22, 0.55, 2.18, 0.24, 0.26, M.trim);
  addBox(acc, 0, 11.72, 0.55, 2.22, 0.22, 0.24, M.trim);
  addBox(acc, 0, 13.18, 0.55, 2.26, 0.24, 0.26, M.metal);
  addBox(acc, 0, 13.44, 0.55, 1.68, 0.1, 0.18, M.accent);
  // Diagonal portal X-braces inside upper bays (distinct endpoints so zero vertex welding).
  addStrut(acc, [-2.08, 10.42, 0.48], [2.08, 11.54, 0.48], 0.085, 0.085, 8, M.metal);
  addStrut(acc, [2.08, 10.42, 0.62], [-2.08, 11.54, 0.62], 0.085, 0.085, 8, M.metal);
  addStrut(acc, [-2.1, 11.92, 0.48], [2.1, 12.98, 0.48], 0.08, 0.08, 8, M.metal);
  addStrut(acc, [2.1, 11.92, 0.62], [-2.1, 12.98, 0.62], 0.08, 0.08, 8, M.metal);

  // 3. Long cantilevered `+z` cable-stayed overlook deck (`z = -2.85..+8.40 m`, `y = 3.30..3.82 m`).
  //    Main deck walkway slab + side curb beams.
  addBox(acc, 0, 3.64, 2.15, 2.18, 0.18, 4.95, M.primary);
  // Deep tapered under-deck structural box spine (`z = 0.80..+7.65 m`).
  addBox(acc, 0, 3.16, 4.22, 1.18, 0.34, 3.42, M.secondary);
  // 8 transverse deck rib cross-girders along the cantilever span (`z = 1.4..7.2 m`).
  for (let i = 0; i < 8; i++) {
    const gz = 1.45 + i * 0.82;
    addBox(acc, 0, 3.38, gz, 2.24, 0.14, 0.12, M.trim);
  }
  // Open lattice under-deck diagonal truss braces flanking the box spine (`x = ±1.48 m`).
  for (const side of [-1, 1] as const) {
    const tx = side * 1.48;
    for (let i = 0; i < 6; i++) {
      const zA = 1.65 + i * 0.82;
      const zB = zA + 0.68;
      addStrut(acc, [tx, 2.94, zA], [tx, 3.44, zB], 0.055, 0.055, 8, M.metal);
    }
  }
  // Twin diagonal cliff knee-brace struts supporting the deck from the lower stone piers.
  for (const side of [-1, 1] as const) {
    addStrut(acc, [side * 2.12, 0.85, 1.28], [side * 1.62, 3.24, 4.05], 0.22, 0.17, 10, M.trim);
    addStrut(
      acc,
      [side * 1.45, 1.45, 1.42],
      [side * 1.18, 3.12, 3.22],
      0.16,
      0.13,
      10,
      M.secondary,
    );
  }

  // Flared hexagonal prow viewing balcony (`z = +6.80..+8.40 m`, unmistakable `+z` orientation!).
  addLathe(
    acc,
    0,
    7.12,
    6,
    [
      { y: 3.18, r: 1.56, mat: M.secondary },
      { y: 3.44, r: 2.38, mat: M.trim },
      { y: 3.74, r: 2.56, mat: M.primary },
    ],
    M.primary,
    0,
  );
  // Inset translucent `glass` skywalk viewing grate at the prow center (`y = 3.70..3.84 m`).
  addLathe(
    acc,
    0,
    7.24,
    6,
    [
      { y: 3.7, r: 1.24, mat: M.glass },
      { y: 3.84, r: 1.24, mat: M.glass },
    ],
    M.glass,
    0,
  );
  // Forward prow beacon lantern bollard at `z = +8.22 m` (`maxZ = 8.40 m`).
  addLathe(
    acc,
    0,
    8.22,
    10,
    [
      { y: 3.72, r: 0.22, mat: M.trim },
      { y: 4.52, r: 0.18, mat: M.metal },
      { y: 4.86, r: 0.2, mat: M.glass },
      { y: 5.04, r: 0.22, mat: M.accent },
      { y: 5.26, r: 0.05, mat: M.metal },
    ],
    M.metal,
  );

  // Perimeter deck safety stanchions & dual horizontal handrails (`x = ±2.06 m, z = +1.35..+6.45 m`).
  for (const side of [-1, 1] as const) {
    const rx = side * 2.06;
    for (let i = 0; i < 7; i++) {
      const sz = 1.48 + i * 0.82;
      addLathe(
        acc,
        rx,
        sz,
        8,
        [
          { y: 3.78, r: 0.065, mat: M.metal },
          { y: 4.88, r: 0.05, mat: M.trim },
        ],
        M.trim,
      );
    }
    // Upper & mid handrails slightly inset in X so zero shared vertices with stanchion columns.
    addBox(acc, side * 1.97, 4.82, 3.94, 0.05, 0.05, 2.52, M.trim);
    addBox(acc, side * 1.97, 4.32, 3.94, 0.035, 0.035, 2.52, M.metal);
  }

  // Prow balcony angled railing posts & top rails around the hexagonal overlook (`z = +6.5..+8.2 m`).
  const prowAngles = [-Math.PI / 3, 0, Math.PI / 3];
  for (const ang of prowAngles) {
    // Pair of mirrored posts along the front/flank prow rim.
    const px = Math.sin(ang) * 2.26;
    const pz = 7.12 + Math.cos(ang) * 2.26;
    if (Math.abs(ang) > 0.01) {
      addLathe(
        acc,
        px,
        pz,
        8,
        [
          { y: 3.72, r: 0.07, mat: M.metal },
          { y: 4.86, r: 0.055, mat: M.trim },
        ],
        M.trim,
      );
      // Angled handrail bar connecting flank stanchion (`±2.06, 6.40`) to prow post (`px, pz`).
      const side = Math.sign(ang);
      addStrut(acc, [side * 1.96, 4.8, 6.48], [px * 0.94, 4.8, pz - 0.14], 0.048, 0.048, 8, M.trim);
      // Angled front-prow rail connecting prow post to central prow beacon (`0, 8.22`).
      addStrut(
        acc,
        [px * 0.9, 4.76, pz + 0.06],
        [side * 0.24, 4.76, 8.18],
        0.045,
        0.045,
        8,
        M.metal,
      );
    }
  }

  // 4. Taut cable-stay fan: 6 pairs of forestays (12 cables) + 2 pairs of rear backstays (4 cables).
  //    Every cable anchor shoe & endpoint has unique coordinates so zero vertex welding.
  const forestaySpecs: readonly (readonly [number, number, number])[] = [
    [11.2, 2.75, 2.26],
    [12.15, 4.95, 2.28],
    [13.05, 7.12, 2.36],
  ];
  for (const side of [-1, 1] as const) {
    for (let k = 0; k < forestaySpecs.length; k++) {
      const [py, dz, dx] = at(forestaySpecs, k);
      // Deck anchor shoe housing.
      addBox(acc, side * dx, 3.84, dz, 0.15, 0.14, 0.18, M.metal);
      addBox(acc, side * dx, 4.02, dz, 0.1, 0.06, 0.11, M.accent);
      // Dual parallel stay cables offset slightly in X (`±0.08 m`) for crisp silhouette & zero welding.
      for (const cableOff of [-0.075, 0.075] as const) {
        addStrut(
          acc,
          [side * 2.55 + cableOff, py, 1.06],
          [side * dx + cableOff * 0.7, 3.92, dz],
          0.036,
          0.032,
          12,
          M.metal,
        );
      }
    }
    // Rear backstay tension cables down to grounded stone anchor blocks (`z = -3.72 m`).
    for (const [py, zOff] of [
      [11.55, -3.56],
      [12.75, -3.86],
    ] as const) {
      addStrut(acc, [side * 2.55, py, 0.08], [side * 2.95, 1.54, zOff], 0.044, 0.04, 12, M.metal);
    }
  }

  // 5. Sheltered 24-mullion translucent `glass` rain-lantern observatory (`z = -1.05 m`, `y = 3.32 -> 9.80 m`).
  const obsZ = -1.05;
  // Lower fluted stone drum & gallery sill (`y = 3.32 -> 4.62 m`).
  addLathe(
    acc,
    0,
    obsZ,
    24,
    [
      { y: 3.32, r: 2.26, mat: M.stone },
      { y: 4.38, r: 2.18, mat: M.secondary },
      { y: 4.62, r: 2.28, mat: M.trim },
    ],
    M.secondary,
    Math.PI / 24,
  );
  // Panoramic 24-sided translucent `glass` observatory drum (`y = 4.58 -> 7.08 m`).
  addLathe(
    acc,
    0,
    obsZ,
    24,
    [
      { y: 4.58, r: 2.04, mat: M.glass },
      { y: 7.08, r: 2.04, mat: M.glass },
    ],
    M.glass,
    Math.PI / 24,
  );
  // 24 vertical bronze observatory window mullions positioned outside glass (`r = 2.13 m`).
  for (let i = 0; i < 24; i++) {
    const ang = (i / 24) * TAU;
    const mx = Math.cos(ang) * 2.13;
    const mz = obsZ + Math.sin(ang) * 2.13;
    addLathe(
      acc,
      mx,
      mz,
      8,
      [
        { y: 4.56, r: 0.052, mat: M.metal },
        { y: 7.08, r: 0.052, mat: M.metal },
      ],
      M.metal,
      ang,
    );
  }
  // Sweeping overhanging rain-shelter cloud-forest canopy roof (`y = 7.02 -> 8.16 m`, `r = 3.12 m`).
  addLathe(
    acc,
    0,
    obsZ,
    24,
    [
      { y: 7.02, r: 2.18, mat: M.secondary },
      { y: 7.16, r: 3.12, mat: M.trim },
      { y: 7.36, r: 3.06, mat: M.primary },
      { y: 7.82, r: 2.12, mat: M.primary },
      { y: 8.16, r: 1.46, mat: M.trim },
    ],
    M.primary,
    Math.PI / 24,
  );
  // 24 radial eaves rafters beneath the canopy overhang (staggered below soffit so zero collisions).
  for (let i = 0; i < 24; i++) {
    const ang = (i / 24) * TAU;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    addStrut(
      acc,
      [ca * 2.14, 6.94, obsZ + sa * 2.14],
      [ca * 2.94, 7.1, obsZ + sa * 2.94],
      0.055,
      0.042,
      8,
      M.trim,
    );
  }
  // Upper translucent `glass` clerestory cupola + weather-vane beacon finial (`y = 8.10 -> 9.80 m`).
  addLathe(
    acc,
    0,
    obsZ,
    24,
    [
      { y: 8.1, r: 1.24, mat: M.glass },
      { y: 8.76, r: 1.18, mat: M.glass },
    ],
    M.glass,
    Math.PI / 24,
  );
  addLathe(
    acc,
    0,
    obsZ,
    24,
    [
      { y: 8.72, r: 1.56, mat: M.trim },
      { y: 8.88, r: 1.52, mat: M.primary },
      { y: 9.28, r: 0.68, mat: M.primary },
      { y: 9.48, r: 0.24, mat: M.accent },
      { y: 9.8, r: 0.03, mat: M.metal },
    ],
    M.primary,
    Math.PI / 24,
  );

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: TEPUI_SKY_BRIDGE_MATERIALS,
  };
}
