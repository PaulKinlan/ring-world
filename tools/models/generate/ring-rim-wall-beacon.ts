// Procedural Ringworld Rim-Wall Atmospheric Containment Beacon Tower generator (`ModelKind = 'station'`).
//
// Ringworld rim-wall megastructure landmark silhouette: a ~9.2 m wide x 14.4 m tall x 10.8 m deep
// atmospheric containment overlook & beacon bastion grounded flush on `y = 0.000 m`:
//   - Massive battered 8-sided fortified stone-and-alloy bastion foundation (`y = 0..4.20 m`)
//     flanked by 8 steep battered corner buttress piers and recessed armored service bulkheads
//   - Bold cantilevered `+z` cliffside vista prow (`z = +2.3..+5.85 m`, `y = 3.85..5.15 m`)
//     supported by twin heavy arched steel box-truss brackets with iron safety balustrades &
//     twin inset glass observation bays
//   - Tall 16-flute armored atmospheric watchtower shaft (`y = 4.10..9.85 m`) with 8 vertical
//     slit viewports (`glass`) and horizontal instrumentation galleries
//   - Twin flanking anemometer & rim-wall telemetry relay masts (`x = ±3.25 m`, `y = 4.15..12.85 m`)
//     anchored on outrigger sponsons with cross-arm wind sensors, relay dishes & aviation beacons
//   - Faceted 16-sided `glass` atmospheric beacon lantern crown (`y = 10.25..12.15 m`) housing
//     an internal concentric optical emitter core, stepped alloy dome & spire finial reaching
//     exact `y = 14.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   cantilevered cliffside vista prow facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const RING_RIM_WALL_BEACON_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `RING_RIM_WALL_BEACON_MATERIALS`. */
export const RING_RIM_WALL_BEACON_MATERIAL = {
  /** Upper watchtower armor panels, outrigger sponsons, and vista prow fascia. */
  primary: 0,
  /** Recessed bulkhead doors, under-deck steel trusses, and shadowed soffits. */
  secondary: 1,
  /** Internal optical beacon core, aviation mast strobes, daymark stripes, and spire tip. */
  accent: 2,
  /** Cantilever box-truss brackets, flanking relay masts, lantern ribs, and dome shell. */
  metal: 3,
  /** Balustrade stanchions & rails, gallery cornices, window frames, and relay dish rims. */
  trim: 4,
  /** Massive battered fortified rim-wall bastion masonry base and 8 corner buttresses. */
  stone: 5,
  /** Faceted 16-sided beacon lantern glazing, vista prow floor bays, and tower slit windows. */
  glass: 6,
} as const;

export type RingRimWallBeaconMaterialId =
  (typeof RING_RIM_WALL_BEACON_MATERIAL)[keyof typeof RING_RIM_WALL_BEACON_MATERIAL];

/** Nominal bounding dimensions of the Ring Rim-Wall Beacon Tower (metres). */
export const RING_RIM_WALL_BEACON_SIZE = {
  widthM: 9.2,
  heightM: 14.4,
  depthM: 10.8,
} as const;

export interface RingRimWallBeaconModel {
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
  readonly mat: RingRimWallBeaconMaterialId;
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

function emitClosedSolid(
  acc: MeshAcc,
  pts: readonly Vec3[],
  tris: readonly TriSpec[],
  creaseDeg = 40,
): void {
  if (tris.length === 0) return;

  let vol6 = 0;
  for (const t of tris) {
    const pa = at(pts, t.a);
    const pb = at(pts, t.b);
    const pc = at(pts, t.c);
    vol6 +=
      pa[0] * (pb[1] * pc[2] - pb[2] * pc[1]) +
      pa[1] * (pb[2] * pc[0] - pb[0] * pc[2]) +
      pa[2] * (pb[0] * pc[1] - pb[1] * pc[0]);
  }
  const flip = vol6 < 0;

  const oriented: TriSpec[] = tris.map((t) =>
    flip ? { a: t.a, b: t.c, c: t.b, uvA: t.uvA, uvB: t.uvC, uvC: t.uvB, mat: t.mat } : t,
  );

  const faceNormals: Vec3[] = [];
  const adj: number[][] = Array.from({ length: pts.length }, () => []);
  for (let ti = 0; ti < oriented.length; ti++) {
    const t = at(oriented, ti);
    const pa = at(pts, t.a);
    const pb = at(pts, t.b);
    const pc = at(pts, t.c);
    const e1x = pb[0] - pa[0];
    const e1y = pb[1] - pa[1];
    const e1z = pb[2] - pa[2];
    const e2x = pc[0] - pa[0];
    const e2y = pc[1] - pa[1];
    const e2z = pc[2] - pa[2];
    faceNormals.push(
      normalize3(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x),
    );
    at(adj, t.a).push(ti);
    at(adj, t.b).push(ti);
    at(adj, t.c).push(ti);
  }

  const cosCrease = Math.cos((creaseDeg * Math.PI) / 180);
  const baseVert = acc.positions.length / 3;
  const vertCache = new Map<string, number>();

  const emitVertex = (
    pi: number,
    ti: number,
    uv: Vec2,
    mat: RingRimWallBeaconMaterialId,
  ): number => {
    const fn = at(faceNormals, ti);
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (const nti of at(adj, pi)) {
      const nt = at(oriented, nti);
      if (nt.mat !== mat) continue;
      const nfn = at(faceNormals, nti);
      if (fn[0] * nfn[0] + fn[1] * nfn[1] + fn[2] * nfn[2] >= cosCrease) {
        nx += nfn[0];
        ny += nfn[1];
        nz += nfn[2];
      }
    }
    const n = normalize3(nx, ny, nz);
    const qn = `${Math.round(n[0] * 1e4)},${Math.round(n[1] * 1e4)},${Math.round(n[2] * 1e4)}`;
    const qu = `${Math.round(clamp01(uv[0]) * 1e4)},${Math.round(clamp01(uv[1]) * 1e4)}`;
    const key = `${pi}|${mat}|${qn}|${qu}`;
    const existing = vertCache.get(key);
    if (existing !== undefined) return existing;
    const p = at(pts, pi);
    const id = baseVert + vertCache.size;
    vertCache.set(key, id);
    acc.positions.push(p[0], p[1], p[2]);
    acc.normals.push(f32(n[0]), f32(n[1]), f32(n[2]));
    acc.uvs.push(f32(clamp01(uv[0])), f32(clamp01(uv[1])));
    acc.materialIds.push(mat);
    return id;
  };

  for (let ti = 0; ti < oriented.length; ti++) {
    const t = at(oriented, ti);
    const ia = emitVertex(t.a, ti, t.uvA, t.mat);
    const ib = emitVertex(t.b, ti, t.uvB, t.mat);
    const ic = emitVertex(t.c, ti, t.uvC, t.mat);
    if (ia !== ib && ib !== ic && ic !== ia) {
      acc.indices.push(ia, ib, ic);
    }
  }
}

/** Emit a closed loft through ordered rings of equal vertex count `M`, capped at both ends. */
function addClosedLoft(
  acc: MeshAcc,
  rings: readonly (readonly Vec3[])[],
  matFn: (ringIdx: number, segIdx: number) => RingRimWallBeaconMaterialId,
  capStartMat: RingRimWallBeaconMaterialId,
  capEndMat: RingRimWallBeaconMaterialId,
  creaseDeg = 40,
): void {
  const numRings = rings.length;
  if (numRings < 2) return;
  const ringLen = at(rings, 0).length;
  if (ringLen < 3) return;

  const pts: Vec3[] = [];
  for (const ring of rings) {
    for (const p of ring) pts.push(p);
  }

  const centroid = (ring: readonly Vec3[]): Vec3 => {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const p of ring) {
      sx += p[0];
      sy += p[1];
      sz += p[2];
    }
    const inv = 1 / ring.length;
    return pt(sx * inv, sy * inv, sz * inv);
  };

  const startCenterIdx = pts.length;
  pts.push(centroid(at(rings, 0)));
  const endCenterIdx = pts.length;
  pts.push(centroid(at(rings, numRings - 1)));

  const tris: TriSpec[] = [];
  const denomR = Math.max(1, numRings - 1);

  for (let r = 0; r < numRings - 1; r++) {
    const v0 = r / denomR;
    const v1 = (r + 1) / denomR;
    const row0 = r * ringLen;
    const row1 = (r + 1) * ringLen;
    for (let s = 0; s < ringLen; s++) {
      const sn = (s + 1) % ringLen;
      const u0 = s / ringLen;
      const u1 = (s + 1) / ringLen;
      const a = row0 + s;
      const b = row0 + sn;
      const c = row1 + sn;
      const d = row1 + s;
      const mat = matFn(r, s);
      tris.push(
        { a, b, c, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat },
        { a, b: c, c: d, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat },
      );
    }
  }

  for (let s = 0; s < ringLen; s++) {
    const sn = (s + 1) % ringLen;
    const th0 = (s / ringLen) * TAU;
    const th1 = (sn / ringLen) * TAU;
    const uv0: Vec2 = [0.5 + 0.45 * Math.cos(th0), 0.5 + 0.45 * Math.sin(th0)];
    const uv1: Vec2 = [0.5 + 0.45 * Math.cos(th1), 0.5 + 0.45 * Math.sin(th1)];
    tris.push({
      a: startCenterIdx,
      b: sn,
      c: s,
      uvA: [0.5, 0.5],
      uvB: uv1,
      uvC: uv0,
      mat: capStartMat,
    });
    const lastRow = (numRings - 1) * ringLen;
    tris.push({
      a: endCenterIdx,
      b: lastRow + s,
      c: lastRow + sn,
      uvA: [0.5, 0.5],
      uvB: uv0,
      uvC: uv1,
      mat: capEndMat,
    });
  }

  emitClosedSolid(acc, pts, tris, creaseDeg);
}

/** Emit a stacked polygonal prism (vertical loft with closed caps). */
function addStackedPolygon(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  phaseRad: number,
  layers: readonly { y: number; rx: number; rz: number }[],
  sideMatFn: (layerIdx: number, sideIdx: number) => RingRimWallBeaconMaterialId,
  botMat: RingRimWallBeaconMaterialId,
  topMat: RingRimWallBeaconMaterialId,
  creaseDeg = 38,
): void {
  const rings: Vec3[][] = [];
  for (const lay of layers) {
    const ring: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const a = phaseRad + (s / sides) * TAU;
      ring.push(pt(cx + Math.cos(a) * lay.rx, lay.y, cz + Math.sin(a) * lay.rz));
    }
    rings.push(ring);
  }
  addClosedLoft(acc, rings, sideMatFn, botMat, topMat, creaseDeg);
}

/** Emit a closed axis-aligned rectangular box. */
function addBox(
  acc: MeshAcc,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  mat: RingRimWallBeaconMaterialId,
  topMat: RingRimWallBeaconMaterialId = mat,
  frontMat: RingRimWallBeaconMaterialId = mat,
): void {
  const pts: Vec3[] = [
    pt(minX, minY, minZ),
    pt(maxX, minY, minZ),
    pt(maxX, minY, maxZ),
    pt(minX, minY, maxZ),
    pt(minX, maxY, minZ),
    pt(maxX, maxY, minZ),
    pt(maxX, maxY, maxZ),
    pt(minX, maxY, maxZ),
  ];
  const quad = (
    a: number,
    b: number,
    c: number,
    d: number,
    m: RingRimWallBeaconMaterialId,
  ): TriSpec[] => [
    { a, b, c, uvA: [0, 0], uvB: [1, 0], uvC: [1, 1], mat: m },
    { a, b: c, c: d, uvA: [0, 0], uvB: [1, 1], uvC: [0, 1], mat: m },
  ];
  const tris: TriSpec[] = [
    ...quad(0, 1, 2, 3, mat),
    ...quad(4, 7, 6, 5, topMat),
    ...quad(3, 2, 6, 7, frontMat),
    ...quad(1, 0, 4, 5, mat),
    ...quad(0, 3, 7, 4, mat),
    ...quad(2, 1, 5, 6, mat),
  ];
  emitClosedSolid(acc, pts, tris, 25);
}

/** Emit a closed polygonal strut connecting `p0` to `p1` with radii `r0` -> `r1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: RingRimWallBeaconMaterialId,
  capMat: RingRimWallBeaconMaterialId = mat,
  creaseDeg = 42,
): void {
  const dir = sub3(p1, p0);
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (len < 1e-5) return;
  const fwd = normalize3(dir[0], dir[1], dir[2]);
  const ref: Vec3 = Math.abs(fwd[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
  const rightRaw = cross3(fwd, ref);
  const right = normalize3(rightRaw[0], rightRaw[1], rightRaw[2]);
  const up = cross3(right, fwd);

  const ringAt = (origin: Vec3, radius: number): Vec3[] => {
    const out: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * TAU;
      const ca = Math.cos(a) * radius;
      const sa = Math.sin(a) * radius;
      out.push(
        pt(
          origin[0] + right[0] * ca + up[0] * sa,
          origin[1] + right[1] * ca + up[1] * sa,
          origin[2] + right[2] * ca + up[2] * sa,
        ),
      );
    }
    return out;
  };

  addClosedLoft(acc, [ringAt(p0, r0), ringAt(p1, r1)], () => mat, capMat, capMat, creaseDeg);
}

/**
 * Build the procedural Ringworld Rim-Wall Atmospheric Beacon Tower (`station`) mesh and materials.
 * Pure, deterministic, zero randomness or wall-clock reads.
 */
export function buildRingRimWallBeaconModel(): RingRimWallBeaconModel {
  const M = RING_RIM_WALL_BEACON_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const tz = -0.65;

  // =========================================================================
  // 1. Battered Fortified Masonry Bastion Base (grounded flush on y = 0)
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    tz,
    24,
    Math.PI / 24,
    [
      { y: 0.0, rx: 4.18, rz: 4.18 },
      { y: 1.45, rx: 3.85, rz: 3.85 },
      { y: 1.65, rx: 3.68, rz: 3.68 },
      { y: 3.65, rx: 3.24, rz: 3.24 },
      { y: 3.88, rx: 3.44, rz: 3.44 },
      { y: 4.18, rx: 3.36, rz: 3.36 },
    ],
    (r) => (r === 1 || r === 4 ? M.trim : M.stone),
    M.stone,
    M.primary,
    34,
  );

  // 8 steep battered stone bastion buttress piers grounded flush on y = 0
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const tzDir = ca;
    const p = (rad: number, t: number, y: number): Vec3 =>
      pt(ca * rad + tx * t, y, tz + sa * rad + tzDir * t);
    const ringBot: Vec3[] = [
      p(3.15, -0.34, 0.0),
      p(4.56, -0.24, 0.0),
      p(4.56, 0.24, 0.0),
      p(3.15, 0.34, 0.0),
    ];
    const ringMid: Vec3[] = [
      p(3.0, -0.28, 2.05),
      p(3.88, -0.2, 1.85),
      p(3.88, 0.2, 1.85),
      p(3.0, 0.28, 2.05),
    ];
    const ringTop: Vec3[] = [
      p(2.85, -0.22, 4.05),
      p(3.38, -0.16, 3.92),
      p(3.38, 0.16, 3.92),
      p(2.85, 0.22, 4.05),
    ];
    addClosedLoft(acc, [ringBot, ringMid, ringTop], () => M.stone, M.stone, M.trim, 28);
  }

  // =========================================================================
  // 2. Cantilevered +z Cliffside Vista Prow & Heavy Steel Box-Truss Brackets
  // =========================================================================
  const prowY = 4.18;
  // Tapered trapezoidal wedge-prow jutting dramatically forward to z = +5.85 m
  const prowRings: Vec3[][] = [
    [
      pt(-2.55, prowY - 0.34, 2.15),
      pt(2.55, prowY - 0.34, 2.15),
      pt(1.42, prowY - 0.34, 5.85),
      pt(-1.42, prowY - 0.34, 5.85),
    ],
    [pt(-2.62, prowY, 2.15), pt(2.62, prowY, 2.15), pt(1.48, prowY, 5.92), pt(-1.48, prowY, 5.92)],
  ];
  addClosedLoft(acc, prowRings, () => M.primary, M.secondary, M.primary, 26);

  // Twin inset translucent glass observation floor bays on the cantilevered vista prow
  for (const side of [-1, 1] as const) {
    const x0 = side > 0 ? 0.24 : -1.28;
    const x1 = side > 0 ? 1.28 : -0.24;
    addBox(acc, x0, prowY - 0.02, 3.55, x1, prowY + 0.08, 5.18, M.trim, M.glass, M.trim);
  }

  // Twin heavy arched steel box-truss cantilever brackets supporting the +z vista prow
  for (const side of [-1, 1] as const) {
    const rx = side * 1.48;
    addStrut(acc, pt(rx, 0.85, 2.85), pt(rx, prowY - 0.32, 5.42), 0.22, 0.16, 8, M.metal);
    addStrut(acc, pt(rx, 2.25, 2.65), pt(rx, prowY - 0.32, 4.18), 0.14, 0.12, 8, M.secondary);
    addStrut(acc, pt(rx, 2.38, 3.92), pt(rx, prowY - 0.32, 4.05), 0.11, 0.11, 8, M.metal);
  }

  // Vista prow perimeter safety balustrade posts + rails
  const prowPosts: readonly Vec2[] = [
    [-2.48, 2.55],
    [-2.14, 3.65],
    [-1.78, 4.75],
    [-1.38, 5.78],
    [-0.48, 5.78],
    [0.48, 5.78],
    [1.38, 5.78],
    [1.78, 4.75],
    [2.14, 3.65],
    [2.48, 2.55],
  ];
  for (const [px, pz] of prowPosts) {
    addStrut(acc, pt(px, prowY, pz), pt(px, prowY + 1.02, pz), 0.046, 0.042, 6, M.trim);
  }
  for (let i = 0; i < prowPosts.length - 1; i++) {
    const p0 = at(prowPosts, i);
    const p1 = at(prowPosts, i + 1);
    const yOff = i % 2 === 0 ? 0.98 : 0.96;
    addStrut(
      acc,
      pt(p0[0], prowY + yOff, p0[1]),
      pt(p1[0], prowY + yOff, p1[1]),
      0.048,
      0.048,
      6,
      M.trim,
    );
    addStrut(
      acc,
      pt(p0[0], prowY + yOff - 0.44, p0[1]),
      pt(p1[0], prowY + yOff - 0.44, p1[1]),
      0.03,
      0.03,
      6,
      M.metal,
    );
  }

  // =========================================================================
  // 3. Armored 24-Flute Watchtower Shaft & Slit Viewports (y = 4.10..9.95 m)
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    tz,
    24,
    Math.PI / 24,
    [
      { y: 4.1, rx: 2.86, rz: 2.86 },
      { y: 6.45, rx: 2.58, rz: 2.58 },
      { y: 6.64, rx: 2.74, rz: 2.74 },
      { y: 7.45, rx: 2.66, rz: 2.66 },
      { y: 7.64, rx: 2.48, rz: 2.48 },
      { y: 9.65, rx: 2.28, rz: 2.28 },
      { y: 9.85, rx: 2.68, rz: 2.68 },
    ],
    (r) => (r === 1 || r === 3 ? M.trim : r === 2 ? M.accent : M.primary),
    M.stone,
    M.trim,
    36,
  );

  // 8 vertical armored slit viewports (`glass`) ringing the watchtower
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const wx = Math.cos(a) * 2.52;
    const wz = tz + Math.sin(a) * 2.52;
    addStackedPolygon(
      acc,
      wx,
      wz,
      6,
      0,
      [
        { y: 7.82, rx: 0.24, rz: 0.24 },
        { y: 7.9, rx: 0.2, rz: 0.2 },
        { y: 9.24, rx: 0.2, rz: 0.2 },
        { y: 9.32, rx: 0.24, rz: 0.24 },
      ],
      (r) => (r === 1 ? M.glass : M.trim),
      M.trim,
      M.trim,
    );
  }

  // =========================================================================
  // 4. Twin Flanking Anemometer & Rim-Wall Relay Masts (x = ±3.45 m)
  // =========================================================================
  for (const side of [-1, 1] as const) {
    const mx = side * 3.55;
    // Outrigger sponson pier linking bastion flank cleanly to mast base
    addBox(
      acc,
      Math.min(side * 2.45, side * 4.15),
      3.55,
      tz - 0.68,
      Math.max(side * 2.45, side * 4.15),
      4.22,
      tz + 0.68,
      M.primary,
      M.trim,
    );
    addStrut(acc, pt(side * 3.15, 1.45, tz), pt(mx, 3.6, tz), 0.22, 0.16, 8, M.metal);

    // Tall tapered telemetry & anemometer relay mast rising to y = 12.85 m
    addStackedPolygon(
      acc,
      mx,
      tz,
      10,
      0,
      [
        { y: 4.18, rx: 0.36, rz: 0.36 },
        { y: 8.25, rx: 0.24, rz: 0.24 },
        { y: 8.45, rx: 0.34, rz: 0.34 },
        { y: 11.95, rx: 0.15, rz: 0.15 },
        { y: 12.18, rx: 0.24, rz: 0.24 },
        { y: 12.42, rx: 0.24, rz: 0.24 },
        { y: 12.85, rx: 0.035, rz: 0.035 },
      ],
      (r) => (r === 2 || r === 4 ? M.accent : M.metal),
      M.metal,
      M.accent,
      38,
    );

    // Horizontal bridge tie-brace linking flanking mast to upper watchtower
    addStrut(acc, pt(side * 2.38, 8.35, tz), pt(mx, 8.35, tz), 0.1, 0.09, 8, M.trim);

    // Cross-arm anemometer wind sensor booms at y = 11.45 m
    addStrut(acc, pt(mx - 0.72, 11.45, tz), pt(mx + 0.72, 11.45, tz), 0.04, 0.04, 8, M.trim);
    addStrut(acc, pt(mx, 11.35, tz - 0.68), pt(mx, 11.35, tz + 0.68), 0.04, 0.04, 8, M.trim);

    // Parabolic atmospheric relay dish mounted on +z face of each flanking mast (y = 9.75 m)
    const dishRings: Vec3[][] = [];
    const dishSides = 16;
    for (const lay of [
      { z: tz + 0.2, r: 0.24 },
      { z: tz + 0.34, r: 0.62 },
      { z: tz + 0.56, r: 0.76 },
      { z: tz + 0.62, r: 0.68 },
    ]) {
      const ring: Vec3[] = [];
      for (let s = 0; s < dishSides; s++) {
        const a = (s / dishSides) * TAU;
        ring.push(pt(mx + Math.cos(a) * lay.r, 9.75 + Math.sin(a) * lay.r, lay.z));
      }
      dishRings.push(ring);
    }
    addClosedLoft(acc, dishRings, (r) => (r === 2 ? M.trim : M.metal), M.metal, M.glass, 42);
    addStrut(acc, pt(mx, 9.75, tz + 0.56), pt(mx, 9.75, tz + 1.04), 0.045, 0.075, 8, M.accent);
  }

  // =========================================================================
  // 5. Cantilevered Overlook Gallery & Faceted 24-Sided Glass Beacon Crown
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    tz,
    24,
    Math.PI / 24,
    [
      { y: 9.75, rx: 2.52, rz: 2.52 },
      { y: 9.95, rx: 2.94, rz: 2.94 },
      { y: 10.22, rx: 2.96, rz: 2.96 },
      { y: 10.32, rx: 2.84, rz: 2.84 },
    ],
    (r) => (r === 1 ? M.metal : M.trim),
    M.secondary,
    M.metal,
    38,
  );

  // 16 gallery balustrade posts + top rail
  const galN = 16;
  const galR = 2.8;
  for (let i = 0; i < galN; i++) {
    const a = (i / galN) * TAU;
    const gx = Math.cos(a) * galR;
    const gz = tz + Math.sin(a) * galR;
    addStrut(acc, pt(gx, 10.28, gz), pt(gx, 11.2, gz), 0.044, 0.04, 8, M.trim);
  }
  for (let i = 0; i < galN; i++) {
    const a0 = (i / galN) * TAU;
    const a1 = ((i + 1) / galN) * TAU;
    const rr = galR - (i % 2 === 0 ? 0.01 : 0.02);
    addStrut(
      acc,
      pt(Math.cos(a0) * rr, 11.16, tz + Math.sin(a0) * rr),
      pt(Math.cos(a1) * rr, 11.16, tz + Math.sin(a1) * rr),
      0.046,
      0.046,
      8,
      M.trim,
    );
  }

  // Faceted 24-sided glass atmospheric beacon lantern room (`y = 10.28..12.28 m`)
  addStackedPolygon(
    acc,
    0,
    tz,
    24,
    0,
    [
      { y: 10.28, rx: 1.98, rz: 1.98 },
      { y: 10.68, rx: 1.92, rz: 1.92 },
      { y: 10.74, rx: 1.82, rz: 1.82 },
      { y: 12.12, rx: 1.82, rz: 1.82 },
      { y: 12.18, rx: 2.14, rz: 2.14 },
      { y: 12.38, rx: 2.16, rz: 2.16 },
    ],
    (r) => (r === 2 ? M.glass : r === 0 ? M.metal : M.trim),
    M.metal,
    M.metal,
    42,
  );

  // Internal optical beacon emitter prism core visible inside the glass lantern
  addStackedPolygon(
    acc,
    0,
    tz,
    16,
    0,
    [
      { y: 10.76, rx: 0.82, rz: 0.82 },
      { y: 11.18, rx: 1.06, rz: 1.06 },
      { y: 11.48, rx: 1.12, rz: 1.12 },
      { y: 11.78, rx: 1.04, rz: 1.04 },
      { y: 12.06, rx: 0.72, rz: 0.72 },
    ],
    (r) => (r === 1 || r === 2 ? M.accent : M.trim),
    M.metal,
    M.accent,
    40,
  );

  // 12 vertical alloy mullions framing the faceted glass lantern
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    const lx = Math.cos(a) * 1.9;
    const lz = tz + Math.sin(a) * 1.9;
    addStrut(acc, pt(lx, 10.64, lz), pt(lx, 12.22, lz), 0.056, 0.056, 8, M.metal);
  }

  // Stepped curved alloy lantern dome + spire finial reaching exact y = 14.40 m
  const spireTopY = RING_RIM_WALL_BEACON_SIZE.heightM;
  addStackedPolygon(
    acc,
    0,
    tz,
    24,
    0,
    [
      { y: 12.34, rx: 1.92, rz: 1.92 },
      { y: 12.78, rx: 1.64, rz: 1.64 },
      { y: 13.18, rx: 1.18, rz: 1.18 },
      { y: 13.48, rx: 0.54, rz: 0.54 },
      { y: 13.68, rx: 0.34, rz: 0.34 },
      { y: 13.86, rx: 0.34, rz: 0.34 },
      { y: 13.98, rx: 0.12, rz: 0.12 },
      { y: spireTopY - 0.16, rx: 0.06, rz: 0.06 },
      { y: spireTopY, rx: 0.025, rz: 0.025 },
    ],
    (r) => (r === 4 || r === 5 || r === 7 ? M.accent : M.metal),
    M.metal,
    M.accent,
    46,
  );

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: RING_RIM_WALL_BEACON_MATERIALS,
  };
}
