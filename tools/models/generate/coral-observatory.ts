// Procedural Coastal/Atoll Glass-Domed Marine Research Pavilion generator (`ModelKind = 'station'`).
//
// Coastal, archipelago, and coral-atoll landmark silhouette: a 9.6 m wide x 10.2 m tall x 10.6 m
// deep marine observatory pavilion elevated on battered stone-and-alloy stilts:
//   - 8 outward-battered stone caisson footings grounded flush on `y = 0.000 m` paired with alloy
//     stilt columns, diagonal X-brace tie struts, and a central submerged coral moonpool caisson
//     with translucent `glass` viewing collar
//   - Projecting `+z` reef-dive landing pier (`z = +3.1..+5.3 m`) on 4 battered stone pilings
//     with timber/alloy deck, 4 mooring bollards, and twin safety handrails
//   - Cantilevered 24-sided circular observation deck (`r = 4.45 m`, `y = 2.95..3.35 m`) with
//     radial underside girders, perimeter stanchion balustrade, and a sweeping 18-step exterior
//     spiral access gallery ascending `200 deg` to the upper cornice promenade (`y = 5.55 m`)
//   - 24-sided panoramic `glass` observation rotunda (`y = 3.30..5.55 m`) framed by 12 alloy
//     mullions, cantilevered circular solar-shade cornice overhang, and a ribbed hemispherical
//     `glass` observation dome (`y = 5.65..8.25 m`) with 12 meridian arch ribs & cupola lantern
//   - Tapered tidal-gauge & oceanographic telemetry mast rising to exact `y = 10.20 m` with twin
//     anemometer/tide-radar booms, angled solar collector fins, and an `accent` beacon finial
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   reef-dive landing pier facing +z, CCW outward triangles on closed 2-manifold solids.
//   No colour is stored; looks come from per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CORAL_OBSERVATORY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CORAL_OBSERVATORY_MATERIALS`. */
export const CORAL_OBSERVATORY_MATERIAL = {
  /** Circular observation deck fascia, rotunda spandrel wall, and cupola drum. */
  primary: 0,
  /** Underside floor girders, reef pier planking, spiral stair risers, and lab utility bay. */
  secondary: 1,
  /** Maritime safety bollards, tide-gauge marker bands, cornice accent trim, and mast beacon. */
  accent: 2,
  /** Alloy stilt columns, diagonal X-bracing, dome meridian arch ribs, and telemetry mast. */
  metal: 3,
  /** Rotunda vertical mullions, balustrade rails, spiral handrail posts, and cornice lip. */
  trim: 4,
  /** Battered cylindrical reef stone caisson footings, pier pilings, and moonpool collar. */
  stone: 5,
  /** Panoramic rotunda curtain wall, hemispherical observation dome, moonpool ring, and solar fins. */
  glass: 6,
} as const;

export type CoralObservatoryMaterialId =
  (typeof CORAL_OBSERVATORY_MATERIAL)[keyof typeof CORAL_OBSERVATORY_MATERIAL];

/** Nominal bounding dimensions of the Coastal Coral Observatory Pavilion (metres). */
export const CORAL_OBSERVATORY_SIZE = {
  widthM: 9.6,
  heightM: 10.2,
  depthM: 10.6,
} as const;

export interface CoralObservatoryModel {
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
  readonly mat: CoralObservatoryMaterialId;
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
    mat: CoralObservatoryMaterialId,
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
  matFn: (ringIdx: number, segIdx: number) => CoralObservatoryMaterialId,
  capStartMat: CoralObservatoryMaterialId,
  capEndMat: CoralObservatoryMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => CoralObservatoryMaterialId,
  botMat: CoralObservatoryMaterialId,
  topMat: CoralObservatoryMaterialId,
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
  mat: CoralObservatoryMaterialId,
  topMat: CoralObservatoryMaterialId = mat,
  frontMat: CoralObservatoryMaterialId = mat,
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
    m: CoralObservatoryMaterialId,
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
  mat: CoralObservatoryMaterialId,
  capMat: CoralObservatoryMaterialId = mat,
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

/** Emit a closed cylindrical arc wedge (used for spiral gallery steps and curved deck arcs). */
function addArcWedge(
  acc: MeshAcc,
  rIn: number,
  rOut: number,
  yBot: number,
  yTop: number,
  a0: number,
  a1: number,
  mat: CoralObservatoryMaterialId,
  topMat: CoralObservatoryMaterialId = mat,
): void {
  const c0 = Math.cos(a0);
  const s0 = Math.sin(a0);
  const c1 = Math.cos(a1);
  const s1 = Math.sin(a1);
  const ringBot: Vec3[] = [
    pt(c0 * rIn, yBot, s0 * rIn),
    pt(c0 * rOut, yBot, s0 * rOut),
    pt(c1 * rOut, yBot, s1 * rOut),
    pt(c1 * rIn, yBot, s1 * rIn),
  ];
  const ringTop: Vec3[] = [
    pt(c0 * rIn, yTop, s0 * rIn),
    pt(c0 * rOut, yTop, s0 * rOut),
    pt(c1 * rOut, yTop, s1 * rOut),
    pt(c1 * rIn, yTop, s1 * rIn),
  ];
  addClosedLoft(acc, [ringBot, ringTop], () => mat, mat, topMat, 25);
}

/**
 * Build the procedural Coastal Coral Observatory Pavilion (`station`) mesh and materials.
 * Pure, deterministic, zero randomness or wall-clock reads.
 */
export function buildCoralObservatoryModel(): CoralObservatoryModel {
  const M = CORAL_OBSERVATORY_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // =========================================================================
  // 1. Battered Stone-and-Alloy Stilt Substructure & Moonpool Caisson (y = 0)
  // =========================================================================
  // Central submerged coral-sampling moonpool caisson with glass observation collar
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 0.0, rx: 1.56, rz: 1.56 },
      { y: 0.85, rx: 1.44, rz: 1.44 },
      { y: 1.15, rx: 1.3, rz: 1.3 },
      { y: 1.32, rx: 1.36, rz: 1.36 },
      { y: 2.38, rx: 1.32, rz: 1.32 },
      { y: 2.58, rx: 1.4, rz: 1.4 },
      { y: 3.05, rx: 1.36, rz: 1.36 },
    ],
    (r) => (r === 3 ? M.glass : r === 2 || r === 4 ? M.trim : M.stone),
    M.stone,
    M.secondary,
    42,
  );

  // 8 outward-battered stone caisson footings grounded flush on y = 0 + alloy stilt columns
  const stiltCount = 8;
  const rFoot = 3.85;
  const rDeckStilt = 3.22;
  const stiltTops: Vec3[] = [];
  const stiltMids: Vec3[] = [];

  for (let i = 0; i < stiltCount; i++) {
    const a = (i / stiltCount) * TAU + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const fx = ca * rFoot;
    const fz = sa * rFoot;
    const mx = ca * (rFoot * 0.65 + rDeckStilt * 0.35);
    const mz = sa * (rFoot * 0.65 + rDeckStilt * 0.35);
    const tx = ca * rDeckStilt;
    const tz = sa * rDeckStilt;
    stiltMids.push(pt(mx, 1.35, mz));
    stiltTops.push(pt(tx, 3.04, tz));

    // Battered stone caisson pier grounded flush on y = 0
    const ring0: Vec3[] = [];
    const ring1: Vec3[] = [];
    const ring2: Vec3[] = [];
    const sides = 10;
    for (let s = 0; s < sides; s++) {
      const th = (s / sides) * TAU;
      const cs = Math.cos(th);
      const ss = Math.sin(th);
      ring0.push(pt(fx + cs * 0.56, 0.0, fz + ss * 0.56));
      ring1.push(pt(fx * 0.94 + tx * 0.06 + cs * 0.44, 0.92, fz * 0.94 + tz * 0.06 + ss * 0.44));
      ring2.push(pt(mx + cs * 0.34, 1.42, mz + ss * 0.34));
    }
    addClosedLoft(acc, [ring0, ring1, ring2], (r) => (r === 1 ? M.trim : M.stone), M.stone, M.trim);

    // Upper alloy stilt column battered inward to support the main deck ring
    addStrut(acc, pt(mx, 1.28, mz), pt(tx, 3.06, tz), 0.24, 0.22, 10, M.metal, M.trim);

    // Radial tie-strut anchoring each stilt to the central moonpool caisson
    addStrut(acc, pt(ca * 1.28, 1.45, sa * 1.28), pt(mx, 1.45, mz), 0.085, 0.085, 8, M.metal);
  }

  // Perimeter diagonal X-bracing between adjacent stilt columns
  for (let i = 0; i < stiltCount; i++) {
    const next = (i + 1) % stiltCount;
    const m0 = at(stiltMids, i);
    const t0 = at(stiltTops, i);
    const m1 = at(stiltMids, next);
    const t1 = at(stiltTops, next);
    addStrut(acc, m0, t1, 0.072, 0.072, 8, M.metal);
    addStrut(acc, m1, t0, 0.072, 0.072, 8, M.metal);
  }

  // =========================================================================
  // 2. Projecting +z Reef-Dive Landing Pier (z = +3.0..+5.30 m, y = 0..3.0 m)
  // =========================================================================
  const pierFrontZ = 5.3;
  const pierY = 2.96;

  // 4 battered stone pilings + alloy posts supporting the landing pier
  for (const sx of [-1.22, 1.22] as const) {
    for (const pz of [3.75, 4.95] as const) {
      addStackedPolygon(
        acc,
        sx,
        pz,
        8,
        Math.PI / 8,
        [
          { y: 0.0, rx: 0.34, rz: 0.34 },
          { y: 1.15, rx: 0.25, rz: 0.25 },
          { y: 1.32, rx: 0.2, rz: 0.2 },
          { y: pierY + 0.02, rx: 0.17, rz: 0.17 },
        ],
        (r) => (r === 0 ? M.stone : r === 1 ? M.trim : M.metal),
        M.stone,
        M.trim,
      );
    }
  }

  // Pier main deck slab, twin side stringers, and maritime safety bollards
  addBox(acc, -1.52, pierY - 0.24, 3.05, 1.52, pierY, pierFrontZ, M.secondary, M.primary, M.trim);
  addBox(acc, -1.58, pierY - 0.18, 3.05, -1.42, pierY + 0.12, pierFrontZ + 0.04, M.trim, M.trim);
  addBox(acc, 1.42, pierY - 0.18, 3.05, 1.58, pierY + 0.12, pierFrontZ + 0.04, M.trim, M.trim);

  // 4 accent maritime mooring bollards + twin side handrails along pier
  for (const sx of [-1.36, 1.36] as const) {
    for (const bz of [4.15, 5.12] as const) {
      addStackedPolygon(
        acc,
        sx,
        bz,
        8,
        0,
        [
          { y: pierY, rx: 0.12, rz: 0.12 },
          { y: pierY + 0.34, rx: 0.1, rz: 0.1 },
          { y: pierY + 0.42, rx: 0.14, rz: 0.14 },
        ],
        (r) => (r === 1 ? M.accent : M.metal),
        M.metal,
        M.accent,
      );
    }
    // Pier side handrail posts & top rail
    addStrut(acc, pt(sx, pierY, 3.65), pt(sx, pierY + 0.96, 3.65), 0.045, 0.045, 6, M.trim);
    addStrut(acc, pt(sx, pierY, 4.65), pt(sx, pierY + 0.96, 4.65), 0.045, 0.045, 6, M.trim);
    addStrut(acc, pt(sx, pierY + 0.92, 3.55), pt(sx, pierY + 0.92, 4.72), 0.048, 0.048, 6, M.trim);
  }

  // =========================================================================
  // 3. Cantilevered 24-Sided Circular Observation Deck & Balustrade
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 2.92, rx: 4.18, rz: 4.18 },
      { y: 3.04, rx: 4.46, rz: 4.46 },
      { y: 3.3, rx: 4.48, rz: 4.48 },
      { y: 3.38, rx: 4.38, rz: 4.38 },
    ],
    (r) => (r === 1 ? M.primary : M.trim),
    M.secondary,
    M.secondary,
    38,
  );

  // 12 radial underside structural floor girders
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    addStrut(
      acc,
      pt(Math.cos(a) * 1.25, 2.84, Math.sin(a) * 1.25),
      pt(Math.cos(a) * 4.22, 2.94, Math.sin(a) * 4.22),
      0.12,
      0.085,
      6,
      M.secondary,
    );
  }

  // Perimeter deck balustrade stanchions + segmented top/mid ring rails (gap at +z pier entry)
  const railPosts = 20;
  const railR = 4.32;
  const railPostAngles: number[] = [];
  for (let i = 0; i < railPosts; i++) {
    const a = (i / railPosts) * TAU;
    // Leave open walkway gateway facing +z pier (sin(a) > 0.92)
    if (Math.sin(a) > 0.92) continue;
    railPostAngles.push(a);
    const px = Math.cos(a) * railR;
    const pz = Math.sin(a) * railR;
    addStrut(acc, pt(px, 3.34, pz), pt(px, 4.26, pz), 0.044, 0.04, 6, M.trim);
  }
  for (let i = 0; i < railPosts; i++) {
    const a0 = (i / railPosts) * TAU;
    const a1 = ((i + 1) / railPosts) * TAU;
    const midA = (a0 + a1) * 0.5;
    if (Math.sin(midA) > 0.9) continue;
    const p0Top = pt(Math.cos(a0) * railR, 4.24, Math.sin(a0) * railR);
    const p1Top = pt(Math.cos(a1) * railR, 4.24, Math.sin(a1) * railR);
    addStrut(acc, p0Top, p1Top, 0.045, 0.045, 6, M.trim);
    const p0Mid = pt(Math.cos(a0) * railR, 3.82, Math.sin(a0) * railR);
    const p1Mid = pt(Math.cos(a1) * railR, 3.82, Math.sin(a1) * railR);
    addStrut(acc, p0Mid, p1Mid, 0.028, 0.028, 6, M.metal);
  }

  // =========================================================================
  // 4. Sweeping 18-Step Exterior Spiral Access Gallery (y = 3.35..5.60 m)
  // =========================================================================
  // Climbs smoothly 200 degrees from east-front (+z/+x) around the rim to the upper cornice deck
  const stepCount = 18;
  const startAngle = 0.28 * Math.PI;
  const sweepAngle = -1.12 * Math.PI; // sweeps clockwise around eastern & rear flanks
  const spiralRIn = 3.12;
  const spiralROut = 4.62;
  const spiralH0 = 3.36;
  const spiralH1 = 5.56;

  let prevRailPt: Vec3 | null = null;
  for (let i = 0; i < stepCount; i++) {
    const t0 = i / stepCount;
    const t1 = (i + 1) / stepCount;
    const a0 = startAngle + sweepAngle * t0;
    const a1 = startAngle + sweepAngle * t1;
    const yTop = spiralH0 + (spiralH1 - spiralH0) * t1;
    const yBot = yTop - 0.16;

    // Closed step wedge tread + solid riser lip
    addArcWedge(
      acc,
      spiralRIn,
      spiralROut,
      yBot,
      yTop,
      Math.min(a0, a1),
      Math.max(a0, a1),
      M.secondary,
      M.trim,
    );

    // Outer helical handrail stanchion & continuous ascending handrail segment
    const aMid = (a0 + a1) * 0.5;
    const rx = Math.cos(aMid) * (spiralROut - 0.1);
    const rz = Math.sin(aMid) * (spiralROut - 0.1);
    const railTop = pt(rx, yTop + 0.92, rz);
    if (i % 2 === 0 || i === stepCount - 1) {
      addStrut(acc, pt(rx, yBot, rz), railTop, 0.042, 0.038, 6, M.trim);
    }
    if (prevRailPt !== null) {
      addStrut(acc, prevRailPt, railTop, 0.046, 0.046, 6, M.accent);
    }
    prevRailPt = railTop;
  }

  // =========================================================================
  // 5. Panoramic Glass Observation Rotunda & Cantilevered Cornice Overhang
  // =========================================================================
  // Lower spandrel plinth + panoramic 24-sided glass curtain wall + upper header collar
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 3.32, rx: 3.16, rz: 3.16 },
      { y: 3.74, rx: 3.14, rz: 3.14 },
      { y: 3.8, rx: 3.02, rz: 3.02 },
      { y: 5.38, rx: 3.02, rz: 3.02 },
      { y: 5.44, rx: 3.18, rz: 3.18 },
      { y: 5.66, rx: 3.22, rz: 3.22 },
    ],
    (r) => (r === 2 ? M.glass : r === 0 ? M.primary : M.trim),
    M.secondary,
    M.primary,
    42,
  );

  // 12 vertical alloy rotunda curtain-wall mullions
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    const mx = Math.cos(a) * 3.1;
    const mz = Math.sin(a) * 3.1;
    addStrut(acc, pt(mx, 3.36, mz), pt(mx, 5.56, mz), 0.075, 0.075, 6, M.metal, M.trim);
  }

  // +z entry airlock vestibule portal frame facing the dive pier
  addBox(acc, -0.96, 3.34, 2.88, 0.96, 5.38, 3.48, M.primary, M.trim, M.trim);
  addBox(acc, -0.68, 3.44, 3.44, 0.68, 5.14, 3.56, M.glass, M.trim, M.glass);

  // Cantilevered circular upper solar-shade cornice overhang & promenade collar
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 5.46, rx: 3.26, rz: 3.26 },
      { y: 5.56, rx: 4.12, rz: 4.12 },
      { y: 5.72, rx: 4.18, rz: 4.18 },
      { y: 5.82, rx: 3.92, rz: 3.92 },
      { y: 5.86, rx: 3.12, rz: 3.12 },
    ],
    (r) => (r === 1 ? M.accent : r === 2 ? M.trim : M.primary),
    M.secondary,
    M.primary,
    36,
  );

  // =========================================================================
  // 6. Ribbed Hemispherical Glass Observation Dome & Cupola Lantern
  // =========================================================================
  const domeBaseY = 5.78;
  const domeR = 2.98;
  const domeH = 2.52;
  const domeLayers: { y: number; rx: number; rz: number }[] = [];
  const latSteps = 7;
  for (let i = 0; i <= latSteps; i++) {
    const t = i / latSteps;
    const phi = t * Math.PI * 0.44; // smoothly curves to cupola ring
    const r = Math.cos(phi) * domeR;
    const y = domeBaseY + Math.sin(phi) * domeH;
    domeLayers.push({ y, rx: r, rz: r });
  }
  addStackedPolygon(acc, 0, 0, 24, 0, domeLayers, () => M.glass, M.secondary, M.trim, 58);

  // 12 curved meridian alloy arch ribs hugging the glass dome exterior
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const ribSegs = 6;
    for (let k = 0; k < ribSegs; k++) {
      const phi0 = (k / ribSegs) * Math.PI * 0.44;
      const phi1 = ((k + 1) / ribSegs) * Math.PI * 0.44;
      const r0 = Math.cos(phi0) * (domeR + 0.05);
      const y0 = domeBaseY + Math.sin(phi0) * (domeH + 0.04);
      const r1 = Math.cos(phi1) * (domeR + 0.05);
      const y1 = domeBaseY + Math.sin(phi1) * (domeH + 0.04);
      addStrut(acc, pt(ca * r0, y0, sa * r0), pt(ca * r1, y1, sa * r1), 0.068, 0.058, 6, M.metal);
    }
  }

  // Crowning cupola lantern drum at dome apex (`y = 8.15..8.75 m`)
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    0,
    [
      { y: 8.12, rx: 0.96, rz: 0.96 },
      { y: 8.24, rx: 1.04, rz: 1.04 },
      { y: 8.54, rx: 0.92, rz: 0.92 },
      { y: 8.68, rx: 0.98, rz: 0.98 },
      { y: 8.78, rx: 0.62, rz: 0.62 },
    ],
    (r) => (r === 1 ? M.glass : r === 2 ? M.trim : M.primary),
    M.primary,
    M.trim,
    40,
  );

  // =========================================================================
  // 7. Tapered Tidal-Gauge & Oceanographic Telemetry Mast (to y = 10.20 m)
  // =========================================================================
  const mastTopY = CORAL_OBSERVATORY_SIZE.heightM;
  addStackedPolygon(
    acc,
    0,
    0,
    10,
    0,
    [
      { y: 8.7, rx: 0.19, rz: 0.19 },
      { y: 9.35, rx: 0.13, rz: 0.13 },
      { y: 9.48, rx: 0.21, rz: 0.21 },
      { y: 9.64, rx: 0.21, rz: 0.21 },
      { y: 9.72, rx: 0.09, rz: 0.09 },
      { y: mastTopY - 0.18, rx: 0.065, rz: 0.065 },
      { y: mastTopY, rx: 0.025, rz: 0.025 },
    ],
    (r) => (r === 2 ? M.accent : r === 4 || r === 5 ? M.accent : M.metal),
    M.metal,
    M.accent,
    38,
  );

  // Twin cross-arm anemometer & tidal-radar telemetry booms
  addStrut(acc, pt(-1.18, 9.54, 0), pt(1.18, 9.54, 0), 0.048, 0.048, 8, M.trim);
  addStrut(acc, pt(0, 9.26, -0.78), pt(0, 9.26, 0.92), 0.042, 0.042, 8, M.trim);

  // Twin vertical anemometer sensor drums on cross-arm tips
  for (const sx of [-1.14, 1.14] as const) {
    addStackedPolygon(
      acc,
      sx,
      0,
      8,
      0,
      [
        { y: 9.46, rx: 0.11, rz: 0.11 },
        { y: 9.76, rx: 0.11, rz: 0.11 },
        { y: 9.84, rx: 0.05, rz: 0.05 },
      ],
      (r) => (r === 0 ? M.accent : M.trim),
      M.metal,
      M.accent,
    );
  }

  // Twin angled photovoltaic solar collector fins flanking the cupola base
  for (const side of [-1, 1] as const) {
    const x0 = side * 0.34;
    const x1 = side * 1.18;
    addBox(
      acc,
      Math.min(x0, x1),
      8.96,
      -0.38,
      Math.max(x0, x1),
      9.05,
      0.38,
      M.trim,
      M.glass,
      M.trim,
    );
  }

  // Verify balustrade post list generated cleanly
  if (railPostAngles.length === 0) {
    throw new Error('Expected balustrade posts around observatory deck');
  }

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: CORAL_OBSERVATORY_MATERIALS,
  };
}
