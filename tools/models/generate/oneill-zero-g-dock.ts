// Procedural O'Neill Cylinder Axial Zero-G Docking Hub Station generator (`ModelKind = 'station'`).
//
// O'Neill habitat megastructure landmark silhouette pairing with `oneill-habitat-v1` &
// `oneill-banded-v1`: an ~11.6 m wide x 13.4 m tall x 12.2 m deep axial zero-G docking hub:
//   - Stepped 16-sided octagonal structural anchor collar grounded flush on `y = 0.000 m` with
//     8 radiating forged tie-down ribs
//   - Central 24-sided pressurized axial docking core rising from `y = 2.15 m` to `y = 9.85 m`
//   - 4 radial pressurized airlock collars (`0, 90, 180, 270 deg` at `y = 4.75 m`) with flanged
//     docking seals, alignment chevrons, glazed viewports, and diagonal truss braces
//   - Cantilevered `+z` shuttle berth apron (`z = +2.8..+6.15 m`) with chamfered approach lip,
//     twin guide-rail fins, glazed flight-control blister, and twin underside support struts
//   - Cantilevered 24-sided panoramic `glass` zero-G observation ring (`y = 7.05..9.25 m`)
//     framed by 12 vertical alloy mullions and twin tension cornice flanges
//   - Central orbital telemetry & guidance spire with twin transponder arrays reaching exact
//     `y = 13.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   cantilevered shuttle berth facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ONEILL_ZERO_G_DOCK_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ONEILL_ZERO_G_DOCK_MATERIALS`. */
export const ONEILL_ZERO_G_DOCK_MATERIAL = {
  /** Pressurized axial hull segments, radial airlock drums, and observation ring cornice. */
  primary: 0,
  /** Recessed hull service bays, shuttle berth deck slab, and transponder backing plates. */
  secondary: 1,
  /** Docking collar alignment bands, shuttle berth approach guide fins, and spire beacon. */
  accent: 2,
  /** Diagonal structural trusses, airlock docking flanges, spire mast, and transponder booms. */
  metal: 3,
  /** Observation ring mullions, collar stiffener rings, and shuttle berth edge moldings. */
  trim: 4,
  /** Heavy stepped octagonal structural foundation collar and 8 anchor buttress footings. */
  stone: 5,
  /** Panoramic 24-sided zero-G observation ring glazing, control blister, and airlock viewports. */
  glass: 6,
} as const;

export type OneillZeroGDockMaterialId =
  (typeof ONEILL_ZERO_G_DOCK_MATERIAL)[keyof typeof ONEILL_ZERO_G_DOCK_MATERIAL];

/** Nominal bounding dimensions of the O'Neill Zero-G Docking Hub (metres). */
export const ONEILL_ZERO_G_DOCK_SIZE = {
  widthM: 11.6,
  heightM: 13.4,
  depthM: 12.2,
} as const;

export interface OneillZeroGDockModel {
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
  readonly mat: OneillZeroGDockMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: OneillZeroGDockMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => OneillZeroGDockMaterialId,
  capStartMat: OneillZeroGDockMaterialId,
  capEndMat: OneillZeroGDockMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => OneillZeroGDockMaterialId,
  botMat: OneillZeroGDockMaterialId,
  topMat: OneillZeroGDockMaterialId,
  creaseDeg = 40,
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
  mat: OneillZeroGDockMaterialId,
  topMat: OneillZeroGDockMaterialId = mat,
  frontMat: OneillZeroGDockMaterialId = mat,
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
    m: OneillZeroGDockMaterialId,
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
  mat: OneillZeroGDockMaterialId,
  capMat: OneillZeroGDockMaterialId = mat,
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

/** Emit a radial cylindrical airlock collar along horizontal angle `angleRad`. */
function addRadialAirlock(
  acc: MeshAcc,
  angleRad: number,
  centerY: number,
  layers: readonly { dist: number; r: number }[],
  sides: number,
  matFn: (layerIdx: number, segIdx: number) => OneillZeroGDockMaterialId,
  endMat: OneillZeroGDockMaterialId,
): void {
  const ca = Math.cos(angleRad);
  const sa = Math.sin(angleRad);
  const tx = -sa;
  const tz = ca;
  const rings: Vec3[][] = [];
  for (const lay of layers) {
    const ring: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const th = (s / sides) * TAU;
      const cth = Math.cos(th) * lay.r;
      const sth = Math.sin(th) * lay.r;
      ring.push(pt(ca * lay.dist + tx * cth, centerY + sth, sa * lay.dist + tz * cth));
    }
    rings.push(ring);
  }
  addClosedLoft(acc, rings, matFn, ONEILL_ZERO_G_DOCK_MATERIAL.secondary, endMat, 38);
}

/**
 * Build the procedural O'Neill Cylinder Axial Zero-G Docking Hub (`station`) mesh and materials.
 * Pure, deterministic, zero randomness or wall-clock reads.
 */
export function buildOneillZeroGDockModel(): OneillZeroGDockModel {
  const M = ONEILL_ZERO_G_DOCK_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // =========================================================================
  // 1. Stepped Octagonal Structural Anchor Collar (grounded flush on y = 0)
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    Math.PI / 24,
    [
      { y: 0.0, rx: 3.92, rz: 3.92 },
      { y: 0.56, rx: 3.78, rz: 3.78 },
      { y: 0.72, rx: 3.42, rz: 3.42 },
      { y: 1.48, rx: 3.24, rz: 3.24 },
      { y: 1.66, rx: 2.94, rz: 2.94 },
      { y: 2.28, rx: 2.84, rz: 2.84 },
    ],
    (r) => (r === 2 ? M.metal : r === 4 ? M.trim : M.stone),
    M.stone,
    M.metal,
    36,
  );

  // 8 radiating forged anchor buttress ribs grounded flush on y = 0
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const tz = ca;
    const p = (rad: number, t: number, y: number): Vec3 =>
      pt(ca * rad + tx * t, y, sa * rad + tz * t);
    const ringBot: Vec3[] = [
      p(2.7, -0.26, 0.0),
      p(4.32, -0.2, 0.0),
      p(4.32, 0.2, 0.0),
      p(2.7, 0.26, 0.0),
    ];
    const ringMid: Vec3[] = [
      p(2.65, -0.22, 0.95),
      p(3.75, -0.16, 0.8),
      p(3.75, 0.16, 0.8),
      p(2.65, 0.22, 0.95),
    ];
    const ringTop: Vec3[] = [
      p(2.6, -0.18, 2.2),
      p(3.08, -0.14, 2.1),
      p(3.08, 0.14, 2.1),
      p(2.6, 0.18, 2.2),
    ];
    addClosedLoft(acc, [ringBot, ringMid, ringTop], () => M.stone, M.stone, M.trim, 28);
  }

  // =========================================================================
  // 2. Central 32-Sided Pressurized Axial Docking Core (y = 2.20..9.85 m)
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    0,
    32,
    0,
    [
      { y: 2.2, rx: 2.52, rz: 2.52 },
      { y: 3.45, rx: 2.48, rz: 2.48 },
      { y: 3.62, rx: 2.66, rz: 2.66 },
      { y: 5.88, rx: 2.66, rz: 2.66 },
      { y: 6.05, rx: 2.42, rz: 2.42 },
      { y: 6.95, rx: 2.42, rz: 2.42 },
      { y: 9.25, rx: 2.38, rz: 2.38 },
      { y: 9.55, rx: 2.12, rz: 2.12 },
      { y: 9.85, rx: 1.56, rz: 1.56 },
    ],
    (r) => (r === 2 ? M.primary : r === 1 || r === 3 ? M.trim : r === 6 ? M.metal : M.secondary),
    M.metal,
    M.trim,
    42,
  );

  // =========================================================================
  // 3. 4 Radial Pressurized Airlock Collars (0, 90, 180, 270 deg at y = 4.78 m)
  // =========================================================================
  const airlockY = 4.78;
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const tz = ca;

    // 24-sided pressurized radial airlock drum + docking seal flange
    addRadialAirlock(
      acc,
      a,
      airlockY,
      [
        { dist: 2.35, r: 1.12 },
        { dist: 3.45, r: 1.06 },
        { dist: 3.62, r: 1.24 },
        { dist: 4.92, r: 1.24 },
        { dist: 5.08, r: 1.38 },
        { dist: 5.44, r: 1.38 },
        { dist: 5.62, r: 1.18 },
        { dist: 5.82, r: 1.02 },
      ],
      24,
      (r) => (r === 2 ? M.primary : r === 4 ? M.accent : r === 5 ? M.trim : M.metal),
      M.glass,
    );

    // Twin diagonal stabilization truss struts bracing each airlock down to plinth
    for (const side of [-1, 1] as const) {
      const root = pt(ca * 3.15 + tx * side * 0.72, 1.85, sa * 3.15 + tz * side * 0.72);
      const tip = pt(ca * 4.82 + tx * side * 0.72, airlockY - 1.05, sa * 4.82 + tz * side * 0.72);
      addStrut(acc, root, tip, 0.11, 0.095, 10, M.metal, M.trim);
    }

    // Upper tension brace linking airlock outer ring to observation deck underside
    addStrut(
      acc,
      pt(ca * 4.82, airlockY + 1.12, sa * 4.82),
      pt(ca * 3.12, 7.02, sa * 3.12),
      0.095,
      0.095,
      10,
      M.trim,
    );
  }

  // 8 perimeter attitude-stabilizer thruster pods around upper core collar (y = 6.18..6.86 m)
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + Math.PI / 8;
    const px = Math.cos(a) * 2.84;
    const pz = Math.sin(a) * 2.84;
    addStackedPolygon(
      acc,
      px,
      pz,
      12,
      0,
      [
        { y: 6.18, rx: 0.24, rz: 0.24 },
        { y: 6.32, rx: 0.34, rz: 0.34 },
        { y: 6.72, rx: 0.34, rz: 0.34 },
        { y: 6.86, rx: 0.22, rz: 0.22 },
      ],
      (r) => (r === 1 ? M.accent : M.metal),
      M.metal,
      M.trim,
      36,
    );
  }

  // =========================================================================
  // 4. Cantilevered +z Shuttle Berth Apron & Flight Control Blister
  // =========================================================================
  const berthY = 2.38;
  const berthFrontZ = 6.18;
  // Main landing deck slab & chamfered approach lip
  addBox(
    acc,
    -2.55,
    berthY - 0.34,
    2.45,
    2.55,
    berthY,
    berthFrontZ,
    M.secondary,
    M.primary,
    M.trim,
  );
  addBox(acc, -2.18, berthY - 0.56, 2.55, 2.18, berthY - 0.32, 5.45, M.metal, M.secondary, M.trim);

  // Twin underside diagonal support struts anchoring shuttle berth to lower plinth
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      pt(side * 1.95, 0.48, 3.35),
      pt(side * 1.95, berthY - 0.34, 5.65),
      0.19,
      0.15,
      8,
      M.metal,
    );
    // Illuminated approach guide-rail fins flanking the shuttle berth
    addBox(
      acc,
      side > 0 ? 2.42 : -2.74,
      berthY - 0.04,
      3.15,
      side > 0 ? 2.74 : -2.42,
      berthY + 0.58,
      berthFrontZ + 0.12,
      M.trim,
      M.accent,
      M.accent,
    );
  }

  // Glazed flight-control blister perched at rear edge of shuttle berth (+z)
  addBox(acc, -1.28, berthY - 0.02, 2.52, 1.28, berthY + 1.15, 3.48, M.primary, M.trim, M.glass);

  // =========================================================================
  // 5. Panoramic 36-Sided Glass Zero-G Observation Ring (y = 6.95..9.35 m)
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    0,
    36,
    0,
    [
      { y: 6.85, rx: 2.56, rz: 2.56 },
      { y: 7.05, rx: 3.74, rz: 3.74 },
      { y: 7.38, rx: 3.82, rz: 3.82 },
      { y: 7.46, rx: 3.58, rz: 3.58 },
      { y: 8.86, rx: 3.58, rz: 3.58 },
      { y: 8.94, rx: 3.84, rz: 3.84 },
      { y: 9.26, rx: 3.68, rz: 3.68 },
      { y: 9.42, rx: 2.56, rz: 2.56 },
    ],
    (r) => (r === 3 ? M.glass : r === 1 || r === 5 ? M.trim : M.primary),
    M.secondary,
    M.primary,
    46,
  );

  // 16 vertical alloy structural mullions framing the panoramic glass observation ring
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    const mx = Math.cos(a) * 3.68;
    const mz = Math.sin(a) * 3.68;
    addStrut(acc, pt(mx, 7.28, mz), pt(mx, 9.04, mz), 0.088, 0.088, 10, M.metal, M.trim);
  }

  // =========================================================================
  // 6. Central Orbital Telemetry & Guidance Spire (y = 9.75..13.40 m)
  // =========================================================================
  const spireTopY = ONEILL_ZERO_G_DOCK_SIZE.heightM;
  addStackedPolygon(
    acc,
    0,
    0,
    18,
    0,
    [
      { y: 9.75, rx: 1.38, rz: 1.38 },
      { y: 10.45, rx: 0.96, rz: 0.96 },
      { y: 10.65, rx: 1.12, rz: 1.12 },
      { y: 11.35, rx: 0.56, rz: 0.56 },
      { y: 11.55, rx: 0.68, rz: 0.68 },
      { y: 12.65, rx: 0.24, rz: 0.24 },
      { y: 12.82, rx: 0.34, rz: 0.34 },
      { y: spireTopY - 0.18, rx: 0.085, rz: 0.085 },
      { y: spireTopY, rx: 0.025, rz: 0.025 },
    ],
    (r) => (r === 2 || r === 6 || r === 7 ? M.accent : r === 4 ? M.glass : M.metal),
    M.metal,
    M.accent,
    40,
  );

  // 4 symmetrical orbital transponder boom arrays (0, 90, 180, 270 deg at y = 11.45 m)
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const yOff = i % 2 === 0 ? 11.45 : 11.12;
    addStrut(
      acc,
      pt(ca * 0.58, yOff, sa * 0.58),
      pt(ca * 1.85, yOff, sa * 1.85),
      0.075,
      0.055,
      8,
      M.metal,
    );
    addStackedPolygon(
      acc,
      ca * 1.82,
      sa * 1.82,
      12,
      0,
      [
        { y: yOff - 0.36, rx: 0.14, rz: 0.14 },
        { y: yOff - 0.1, rx: 0.26, rz: 0.26 },
        { y: yOff + 0.14, rx: 0.26, rz: 0.26 },
        { y: yOff + 0.42, rx: 0.12, rz: 0.12 },
      ],
      (r) => (r === 1 ? M.accent : M.trim),
      M.metal,
      M.accent,
    );
  }

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: ONEILL_ZERO_G_DOCK_MATERIALS,
  };
}
