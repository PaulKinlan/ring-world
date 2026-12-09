// Procedural Octagonal Dark-Basalt Sea-Stack Lighthouse generator (`ModelKind = 'station'`).
//
// Columnar coastal-headland landmark silhouette pairing with `basalt-columns-v1`: an ~8.4 m wide x
// 14.8 m tall x 9.6 m deep dark-basalt sea lighthouse grounded flush on `y = 0.000 m`:
//   - Stepped hexagonal-buttressed dark-basalt sea-stack foundation (`y = 0..2.65 m`) encircled
//     by 12 staggered natural hexagonal basalt column clusters gripping the coastal rock
//   - Vaulted keeper's annex facing `+z` (`z = +1.9..+4.95 m`, grounded on `y = 0`) with stepped
//     stone landing, recessed arched entry portal, pitched masonry roof, and glazed porthole windows
//   - Tall battered octagonal stone-and-basalt lighthouse shaft rising smoothly from `y = 2.45 m`
//     to `y = 10.75 m` with banded marine-visibility courses, narrow vertical slit windows (`glass`),
//     and 8 corbeled stone gallery brackets
//   - Cantilevered octagonal iron gallery catwalk (`r = 2.68 m`, `y = 10.65..11.85 m`) with 16
//     perimeter balustrade stanchions, double safety rails, and exterior foghorn projector drum
//   - Faceted 16-sided `glass` Fresnel lantern room (`y = 10.95..12.88 m`) housing an internal
//     multi-ring optical Fresnel prism drum, crowned by a ribbed bronze cupola dome, wind-vane
//     ball & lightning finial reaching exact `y = 14.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   vaulted keeper's annex & sea-approach stair facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const BASALT_SEA_LIGHTHOUSE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `BASALT_SEA_LIGHTHOUSE_MATERIALS`. */
export const BASALT_SEA_LIGHTHOUSE_MATERIAL = {
  /** Dressed octagonal lighthouse masonry shaft and vaulted keeper's annex walls. */
  primary: 0,
  /** Dark recessed basalt column flanks, pitched annex roof slates, and gallery soffit. */
  secondary: 1,
  /** Maritime daymark visibility band, Fresnel beacon core, foghorn bell, and cupola ball. */
  accent: 2,
  /** Cantilevered iron gallery catwalk, lantern cupola dome, mullions, and lightning spire. */
  metal: 3,
  /** Corbeled gallery brackets, window surrounds, stringcourses, and balustrade rails. */
  trim: 4,
  /** Stepped hexagonal-buttressed sea-stack basalt foundation and 12 basalt column clusters. */
  stone: 5,
  /** Faceted 16-sided Fresnel lantern glazing, annex windows, and vertical stair slit windows. */
  glass: 6,
} as const;

export type BasaltSeaLighthouseMaterialId =
  (typeof BASALT_SEA_LIGHTHOUSE_MATERIAL)[keyof typeof BASALT_SEA_LIGHTHOUSE_MATERIAL];

/** Nominal bounding dimensions of the Basalt Sea Lighthouse (metres). */
export const BASALT_SEA_LIGHTHOUSE_SIZE = {
  widthM: 8.4,
  heightM: 14.8,
  depthM: 9.6,
} as const;

export interface BasaltSeaLighthouseModel {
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
  readonly mat: BasaltSeaLighthouseMaterialId;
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
  creaseDeg = 38,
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
    mat: BasaltSeaLighthouseMaterialId,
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
  matFn: (ringIdx: number, segIdx: number) => BasaltSeaLighthouseMaterialId,
  capStartMat: BasaltSeaLighthouseMaterialId,
  capEndMat: BasaltSeaLighthouseMaterialId,
  creaseDeg = 38,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => BasaltSeaLighthouseMaterialId,
  botMat: BasaltSeaLighthouseMaterialId,
  topMat: BasaltSeaLighthouseMaterialId,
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
  mat: BasaltSeaLighthouseMaterialId,
  topMat: BasaltSeaLighthouseMaterialId = mat,
  frontMat: BasaltSeaLighthouseMaterialId = mat,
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
    m: BasaltSeaLighthouseMaterialId,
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
  mat: BasaltSeaLighthouseMaterialId,
  capMat: BasaltSeaLighthouseMaterialId = mat,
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
 * Build the procedural Octagonal Dark-Basalt Sea-Stack Lighthouse (`station`) mesh and materials.
 * Pure, deterministic, zero randomness or wall-clock reads.
 */
export function buildBasaltSeaLighthouseModel(): BasaltSeaLighthouseModel {
  const M = BASALT_SEA_LIGHTHOUSE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  const tz = -0.35;

  // =========================================================================
  // 1. Stepped Hexagonal-Buttressed Sea-Stack Basalt Foundation (y = 0)
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    tz,
    16,
    Math.PI / 16,
    [
      { y: 0.0, rx: 3.62, rz: 3.62 },
      { y: 0.85, rx: 3.44, rz: 3.44 },
      { y: 1.05, rx: 3.16, rz: 3.16 },
      { y: 1.95, rx: 2.98, rz: 2.98 },
      { y: 2.2, rx: 2.74, rz: 2.74 },
      { y: 2.65, rx: 2.68, rz: 2.68 },
    ],
    (r) => (r === 4 ? M.trim : M.stone),
    M.stone,
    M.trim,
    30,
  );

  // 12 staggered natural hexagonal basalt column clusters gripping the sea-stack foundation
  const colHeights = [1.85, 2.32, 1.56, 2.15, 2.48, 1.72, 1.72, 2.48, 2.15, 1.56, 2.32, 1.85];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU + Math.PI / 12;
    const h = at(colHeights, i);
    const rad = i % 2 === 0 ? 3.55 : 3.74;
    const cx = Math.cos(a) * rad;
    const cz = tz + Math.sin(a) * rad;
    addStackedPolygon(
      acc,
      cx,
      cz,
      6,
      Math.PI / 6,
      [
        { y: 0.0, rx: 0.56, rz: 0.56 },
        { y: h * 0.45, rx: 0.54, rz: 0.54 },
        { y: h * 0.86, rx: 0.52, rz: 0.52 },
        { y: h, rx: 0.44, rz: 0.44 },
      ],
      (r) => (r === 2 ? M.secondary : M.stone),
      M.stone,
      M.secondary,
      24,
    );
    // Secondary lower companion hexagonal basalt pillar flanking each main column
    const rad2 = rad + 0.48;
    const cx2 = Math.cos(a + 0.08) * rad2;
    const cz2 = tz + Math.sin(a + 0.08) * rad2;
    addStackedPolygon(
      acc,
      cx2,
      cz2,
      6,
      0,
      [
        { y: 0.0, rx: 0.38, rz: 0.38 },
        { y: h * 0.52, rx: 0.35, rz: 0.35 },
        { y: h * 0.6, rx: 0.3, rz: 0.3 },
      ],
      () => M.stone,
      M.stone,
      M.secondary,
      24,
    );
  }

  // =========================================================================
  // 2. Vaulted Keeper's Annex Facing +z (grounded flush on y = 0)
  // =========================================================================
  // Stepped sea-landing plinth + annex main walls (`z = +1.75..+4.45 m`)
  addBox(acc, -2.05, 0.0, 1.65, 2.05, 1.18, 4.58, M.stone, M.trim, M.stone);
  addBox(acc, -1.78, 1.14, 1.75, 1.78, 3.35, 4.35, M.primary, M.trim, M.primary);
  // Vaulted pitched stone-slate roof lofted along Z
  const annexRoofRings: Vec3[][] = [
    [
      pt(-1.94, 3.3, 1.68),
      pt(1.94, 3.3, 1.68),
      pt(1.24, 4.18, 1.68),
      pt(0.0, 4.56, 1.68),
      pt(-1.24, 4.18, 1.68),
    ],
    [
      pt(-1.94, 3.3, 4.52),
      pt(1.94, 3.3, 4.52),
      pt(1.24, 4.18, 4.52),
      pt(0.0, 4.56, 4.52),
      pt(-1.24, 4.18, 4.52),
    ],
  ];
  addClosedLoft(acc, annexRoofRings, () => M.secondary, M.primary, M.trim, 26);

  // +z entry stairs descending to y = 0 at z = +5.25 m + glazed arched entry vestibule
  for (let s = 0; s < 4; s++) {
    const y0 = s === 0 ? 0.0 : s * 0.28 - 0.02;
    const hx = 0.92 - s * 0.005;
    addBox(
      acc,
      -hx,
      y0,
      4.24 - s * 0.01,
      hx,
      (s + 1) * 0.28,
      5.25 - s * 0.24,
      M.stone,
      M.trim,
      M.secondary,
    );
  }
  addBox(acc, -0.78, 1.12, 4.3, 0.78, 2.95, 4.52, M.trim, M.trim, M.secondary);
  addBox(acc, -0.52, 1.24, 4.48, 0.52, 2.68, 4.62, M.glass, M.trim, M.glass);

  // Twin side annex glazed porthole windows
  for (const side of [-1, 1] as const) {
    const x0 = side > 0 ? 1.74 : -1.92;
    const x1 = side > 0 ? 1.92 : -1.74;
    addBox(acc, x0, 1.88, 2.72, x1, 2.74, 3.48, M.trim, M.trim);
    const gx0 = side > 0 ? 1.88 : -1.98;
    const gx1 = side > 0 ? 1.98 : -1.88;
    addBox(acc, gx0, 2.02, 2.86, gx1, 2.6, 3.34, M.glass, M.glass);
  }

  // =========================================================================
  // 3. Battered Octagonal Lighthouse Shaft & Slit Windows (y = 2.55..10.75 m)
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    tz,
    16,
    Math.PI / 16,
    [
      { y: 2.52, rx: 2.58, rz: 2.58 },
      { y: 4.95, rx: 2.34, rz: 2.34 },
      { y: 5.12, rx: 2.42, rz: 2.42 },
      { y: 7.45, rx: 2.12, rz: 2.12 },
      { y: 7.62, rx: 2.2, rz: 2.2 },
      { y: 8.85, rx: 2.02, rz: 2.02 },
      { y: 9.02, rx: 2.1, rz: 2.1 },
      { y: 10.55, rx: 1.92, rz: 1.92 },
      { y: 10.72, rx: 2.32, rz: 2.32 },
    ],
    (r) => (r === 1 || r === 3 || r === 5 ? M.trim : r === 4 ? M.accent : M.primary),
    M.stone,
    M.trim,
    30,
  );

  // 8 vertical staircase slit windows (`glass`) spiralling cleanly up the lighthouse faces
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const wy = 4.2 + i * 0.72;
    const frac = (wy - 2.52) / (10.55 - 2.52);
    const r = 2.48 - frac * 0.56;
    const wx = Math.cos(a) * r;
    const wz = tz + Math.sin(a) * r;
    addStackedPolygon(
      acc,
      wx,
      wz,
      6,
      0,
      [
        { y: wy, rx: 0.22, rz: 0.22 },
        { y: wy + 0.08, rx: 0.18, rz: 0.18 },
        { y: wy + 0.84, rx: 0.18, rz: 0.18 },
        { y: wy + 0.92, rx: 0.22, rz: 0.22 },
      ],
      (rIdx) => (rIdx === 1 ? M.glass : M.trim),
      M.trim,
      M.trim,
    );
  }

  // 8 corbeled stone brackets supporting the cantilevered gallery catwalk
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      pt(ca * 1.88, 9.72, tz + sa * 1.88),
      pt(ca * 2.62, 10.72, tz + sa * 2.62),
      0.16,
      0.13,
      6,
      M.trim,
    );
  }

  // =========================================================================
  // 4. Cantilevered Octagonal Iron Gallery Catwalk & Foghorn Drum
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    tz,
    16,
    Math.PI / 16,
    [
      { y: 10.62, rx: 2.46, rz: 2.46 },
      { y: 10.76, rx: 2.74, rz: 2.74 },
      { y: 10.98, rx: 2.76, rz: 2.76 },
      { y: 11.06, rx: 2.66, rz: 2.66 },
    ],
    (r) => (r === 1 ? M.metal : M.trim),
    M.secondary,
    M.metal,
    36,
  );

  // 16 iron gallery balustrade posts + double horizontal rails
  const railN = 16;
  const railR = 2.62;
  for (let i = 0; i < railN; i++) {
    const a = (i / railN) * TAU;
    const px = Math.cos(a) * railR;
    const pz = tz + Math.sin(a) * railR;
    addStrut(acc, pt(px, 11.02, pz), pt(px, 11.96, pz), 0.042, 0.038, 8, M.metal);
  }
  for (let i = 0; i < railN; i++) {
    const a0 = (i / railN) * TAU;
    const a1 = ((i + 1) / railN) * TAU;
    const rTop = railR - (i % 2 === 0 ? 0.01 : 0.018);
    const rMid = railR - (i % 2 === 0 ? 0.01 : 0.018);
    const p0Top = pt(Math.cos(a0) * rTop, 11.92, tz + Math.sin(a0) * rTop);
    const p1Top = pt(Math.cos(a1) * rTop, 11.92, tz + Math.sin(a1) * rTop);
    addStrut(acc, p0Top, p1Top, 0.044, 0.044, 8, M.trim);
    const p0Mid = pt(Math.cos(a0) * rMid, 11.48, tz + Math.sin(a0) * rMid);
    const p1Mid = pt(Math.cos(a1) * rMid, 11.48, tz + Math.sin(a1) * rMid);
    addStrut(acc, p0Mid, p1Mid, 0.028, 0.028, 8, M.metal);
  }

  // Forward +z maritime foghorn projector trumpet mounted on the gallery parapet
  addStrut(
    acc,
    pt(0, 11.42, tz + 1.85),
    pt(0, 11.55, tz + 2.95),
    0.14,
    0.34,
    12,
    M.accent,
    M.metal,
  );

  // =========================================================================
  // 5. Faceted 16-Sided Glass Fresnel Lantern Room & Cupola Dome (y = 14.80 m)
  // =========================================================================
  // Lower iron lantern base parapet + 16-sided panoramic glass glazing + cornice eaves
  addStackedPolygon(
    acc,
    0,
    tz,
    16,
    0,
    [
      { y: 11.0, rx: 1.78, rz: 1.78 },
      { y: 11.46, rx: 1.74, rz: 1.74 },
      { y: 11.52, rx: 1.66, rz: 1.66 },
      { y: 12.82, rx: 1.66, rz: 1.66 },
      { y: 12.88, rx: 1.92, rz: 1.92 },
      { y: 13.06, rx: 1.94, rz: 1.94 },
    ],
    (r) => (r === 2 ? M.glass : r === 0 ? M.metal : M.trim),
    M.metal,
    M.metal,
    42,
  );

  // Internal rotating Fresnel optical beacon prism core visible through lantern glass
  addStackedPolygon(
    acc,
    0,
    tz,
    12,
    0,
    [
      { y: 11.54, rx: 0.72, rz: 0.72 },
      { y: 11.88, rx: 0.88, rz: 0.88 },
      { y: 12.2, rx: 0.94, rz: 0.94 },
      { y: 12.52, rx: 0.88, rz: 0.88 },
      { y: 12.78, rx: 0.64, rz: 0.64 },
    ],
    (r) => (r === 1 || r === 2 ? M.accent : M.trim),
    M.metal,
    M.accent,
    40,
  );

  // 8 diagonal/vertical iron lantern astragal mullions framing the glass drum
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const mx = Math.cos(a) * 1.72;
    const mz = tz + Math.sin(a) * 1.72;
    addStrut(acc, pt(mx, 11.42, mz), pt(mx, 12.92, mz), 0.052, 0.052, 6, M.metal);
  }

  // Ribbed curved bronze lantern cupola dome (`y = 13.02..14.08 m`)
  const cupolaBaseY = 13.02;
  const cupolaR = 1.76;
  const cupolaH = 1.06;
  const cupolaLayers: { y: number; rx: number; rz: number }[] = [];
  for (let i = 0; i <= 5; i++) {
    const phi = (i / 5) * Math.PI * 0.46;
    cupolaLayers.push({
      y: cupolaBaseY + Math.sin(phi) * cupolaH,
      rx: Math.cos(phi) * cupolaR,
      rz: Math.cos(phi) * cupolaR,
    });
  }
  addStackedPolygon(acc, 0, tz, 16, 0, cupolaLayers, () => M.metal, M.metal, M.accent, 52);

  // 8 curved cupola meridian ribs + ventilator ball & lightning rod finial to exact y = 14.80 m
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let k = 0; k < 4; k++) {
      const phi0 = (k / 4) * Math.PI * 0.46;
      const phi1 = ((k + 1) / 4) * Math.PI * 0.46;
      const rBoost = k % 2 === 0 ? 0.045 : 0.052;
      const r0 = Math.cos(phi0) * (cupolaR + rBoost);
      const y0 = cupolaBaseY + Math.sin(phi0) * (cupolaH + 0.03);
      const r1 = Math.cos(phi1) * (cupolaR + rBoost);
      const y1 = cupolaBaseY + Math.sin(phi1) * (cupolaH + 0.03);
      addStrut(
        acc,
        pt(ca * r0, y0, tz + sa * r0),
        pt(ca * r1, y1, tz + sa * r1),
        0.046,
        0.04,
        8,
        M.trim,
      );
    }
  }

  const spireTopY = BASALT_SEA_LIGHTHOUSE_SIZE.heightM;
  addStackedPolygon(
    acc,
    0,
    tz,
    10,
    0,
    [
      { y: 13.98, rx: 0.24, rz: 0.24 },
      { y: 14.12, rx: 0.34, rz: 0.34 },
      { y: 14.28, rx: 0.34, rz: 0.34 },
      { y: 14.38, rx: 0.12, rz: 0.12 },
      { y: spireTopY - 0.18, rx: 0.06, rz: 0.06 },
      { y: spireTopY, rx: 0.025, rz: 0.025 },
    ],
    (r) => (r === 1 || r === 2 ? M.accent : M.metal),
    M.metal,
    M.accent,
    40,
  );

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: BASALT_SEA_LIGHTHOUSE_MATERIALS,
  };
}
