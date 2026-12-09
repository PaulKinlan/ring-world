// Procedural Karst Cliff-Edge Pavilion generator (`ModelKind = 'ruin'`).
//
// Karst limestone pinnacle landmark silhouette pairing with `karst-towers-v1`: a ~7.4 m wide x
// 9.8 m tall x 8.2 m deep cantilevered stone-and-timber mountain sanctuary:
//   - Stepped 12-sided carved limestone masonry foundation grounded flush on `y = 0.000 m` with
//     6 radiating stone corbel buttresses and a projecting `+z` cantilevered cloud-bridge balcony
//     supported by diagonal knee braces & perimeter timber balustrade
//   - Twin battered suspension-cable anchor pylons (`x = ±2.95 m`, grounded on `y = 0`) with
//     bronze cable saddles, rear tie-back tension cables, and forward `+z` approach cable stubs
//   - Two-tiered open timber pavilion with fluted columns, inner sanctuary core & translucent
//     `glass` clerestory panels, radial dougong eaves brackets, and sweeping curved upturned roofs
//   - Crowning 12-sided translucent `glass` zenith sky-lantern chamber & bronze spire finial
//     reaching exact `y = 9.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   cantilevered cloud-bridge balcony & cable pylons facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const KARST_CLIFF_PAVILION_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `KARST_CLIFF_PAVILION_MATERIALS`. */
export const KARST_CLIFF_PAVILION_MATERIAL = {
  /** Sweeping curved tiled roof tiers, balcony deck planking, and sanctuary outer frieze. */
  primary: 0,
  /** Recessed sanctuary wall bays, roof soffit eaves, and structural timber knee braces. */
  secondary: 1,
  /** Upturned eave-tip finials, suspension saddle chevrons, and zenith spire bands. */
  accent: 2,
  /** Suspension tension cables, bronze cable saddles, and lantern framing ribs. */
  metal: 3,
  /** Fluted pavilion columns, dougong roof brackets, balustrade rails, and ridge beams. */
  trim: 4,
  /** Stepped karst limestone masonry plinth, corbel buttresses, and anchor pylon bases. */
  stone: 5,
  /** Sanctuary clerestory glazing and 12-sided translucent zenith sky-lantern panes. */
  glass: 6,
} as const;

export type KarstCliffPavilionMaterialId =
  (typeof KARST_CLIFF_PAVILION_MATERIAL)[keyof typeof KARST_CLIFF_PAVILION_MATERIAL];

/** Nominal bounding dimensions of the Karst Cliff Pavilion (metres). */
export const KARST_CLIFF_PAVILION_SIZE = {
  widthM: 7.4,
  heightM: 9.8,
  depthM: 8.2,
} as const;

export interface KarstCliffPavilionModel {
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
  readonly mat: KarstCliffPavilionMaterialId;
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
    mat: KarstCliffPavilionMaterialId,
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
  matFn: (ringIdx: number, segIdx: number) => KarstCliffPavilionMaterialId,
  capStartMat: KarstCliffPavilionMaterialId,
  capEndMat: KarstCliffPavilionMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => KarstCliffPavilionMaterialId,
  botMat: KarstCliffPavilionMaterialId,
  topMat: KarstCliffPavilionMaterialId,
  creaseDeg = 36,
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
  mat: KarstCliffPavilionMaterialId,
  topMat: KarstCliffPavilionMaterialId = mat,
  frontMat: KarstCliffPavilionMaterialId = mat,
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
    m: KarstCliffPavilionMaterialId,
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
  mat: KarstCliffPavilionMaterialId,
  capMat: KarstCliffPavilionMaterialId = mat,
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

/** Emit a sweeping curved octagonal pagoda roof with upturned eave corners. */
function addCurvedRoof(
  acc: MeshAcc,
  sides: number,
  baseY: number,
  peakY: number,
  eaveR: number,
  topR: number,
  upturnM: number,
  matRoof: KarstCliffPavilionMaterialId,
  matSoffit: KarstCliffPavilionMaterialId,
  matTrim: KarstCliffPavilionMaterialId,
): void {
  const phase = Math.PI / sides;
  const soffitY = baseY - 0.12;
  const ringProfile: { y: number; r: number; cornerBoost: number }[] = [
    { y: soffitY, r: eaveR * 0.72, cornerBoost: 0 },
    { y: soffitY - 0.04, r: eaveR * 0.98, cornerBoost: upturnM * 0.75 },
    { y: baseY + 0.08, r: eaveR * 1.03, cornerBoost: upturnM },
    {
      y: baseY + (peakY - baseY) * 0.34,
      r: eaveR * 0.78 + topR * 0.22,
      cornerBoost: upturnM * 0.3,
    },
    { y: baseY + (peakY - baseY) * 0.72, r: eaveR * 0.42 + topR * 0.58, cornerBoost: 0.04 },
    { y: peakY, r: topR, cornerBoost: 0 },
  ];

  // Subdivide each octagonal side into 2 segments (16 verts/ring) so corners flare gracefully
  const subSides = sides * 2;
  const rings: Vec3[][] = [];
  for (const prof of ringProfile) {
    const ring: Vec3[] = [];
    for (let s = 0; s < subSides; s++) {
      const isCorner = s % 2 === 0;
      const a = phase + (s / subSides) * TAU;
      const rBoost = isCorner ? prof.r * 1.06 : prof.r * 0.96;
      const yBoost = isCorner ? prof.y + prof.cornerBoost : prof.y;
      ring.push(pt(Math.cos(a) * rBoost, yBoost, Math.sin(a) * rBoost));
    }
    rings.push(ring);
  }

  addClosedLoft(
    acc,
    rings,
    (r) => (r === 0 ? matSoffit : r === 1 ? matTrim : matRoof),
    matSoffit,
    matTrim,
    30,
  );
}

/**
 * Build the procedural Karst Cliff-Edge Pavilion (`ruin`) mesh and materials.
 * Pure, deterministic, zero randomness or wall-clock reads.
 */
export function buildKarstCliffPavilionModel(): KarstCliffPavilionModel {
  const M = KARST_CLIFF_PAVILION_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // =========================================================================
  // 1. Stepped Limestone Masonry Foundation Plinth (grounded flush on y = 0)
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    -0.25,
    12,
    Math.PI / 12,
    [
      { y: 0.0, rx: 3.18, rz: 3.18 },
      { y: 0.65, rx: 3.04, rz: 3.04 },
      { y: 0.85, rx: 2.76, rz: 2.76 },
      { y: 1.55, rx: 2.62, rz: 2.62 },
      { y: 1.8, rx: 2.46, rz: 2.46 },
      { y: 2.28, rx: 2.54, rz: 2.54 },
      { y: 2.42, rx: 2.44, rz: 2.44 },
    ],
    (r) => (r === 5 ? M.trim : M.stone),
    M.stone,
    M.primary,
    34,
  );

  // 6 radiating battered limestone cliff buttresses grounded flush on y = 0
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + Math.PI / 6;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const tz = ca;
    const p = (rad: number, t: number, y: number): Vec3 =>
      pt(ca * rad + tx * t, y, -0.25 + sa * rad + tz * t);
    const ringBot: Vec3[] = [
      p(2.2, -0.28, 0.0),
      p(3.52, -0.22, 0.0),
      p(3.52, 0.22, 0.0),
      p(2.2, 0.28, 0.0),
    ];
    const ringMid: Vec3[] = [
      p(2.15, -0.24, 1.15),
      p(3.05, -0.18, 0.95),
      p(3.05, 0.18, 0.95),
      p(2.15, 0.24, 1.15),
    ];
    const ringTop: Vec3[] = [
      p(2.1, -0.2, 2.24),
      p(2.58, -0.16, 2.18),
      p(2.58, 0.16, 2.18),
      p(2.1, 0.2, 2.24),
    ];
    addClosedLoft(acc, [ringBot, ringMid, ringTop], () => M.stone, M.stone, M.trim, 28);
  }

  // =========================================================================
  // 2. Cantilevered +z Cloud-Bridge Balcony & Diagonal Knee Braces
  // =========================================================================
  const deckY = 2.38;
  const deckFrontZ = 4.18;
  addBox(acc, -1.78, deckY - 0.26, 1.75, 1.78, deckY, deckFrontZ, M.secondary, M.primary, M.trim);
  addBox(acc, -1.88, deckY - 0.18, 1.85, 1.88, deckY + 0.06, deckFrontZ + 0.08, M.trim, M.primary);

  // Twin diagonal stone-and-timber cantilever knee braces supporting the +z balcony
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      pt(side * 1.48, 0.48, 2.15),
      pt(side * 1.48, deckY - 0.2, 3.88),
      0.18,
      0.14,
      8,
      M.secondary,
    );
    addStrut(
      acc,
      pt(side * 0.72, 0.85, 2.25),
      pt(side * 0.72, deckY - 0.2, 3.88),
      0.14,
      0.12,
      8,
      M.secondary,
    );
  }

  // Balcony timber balustrade posts & top/mid rails along sides & front edge
  for (const sx of [-1.72, 1.72] as const) {
    for (const pz of [2.45, 3.28, 4.08] as const) {
      addStrut(acc, pt(sx, deckY, pz), pt(sx, deckY + 0.94, pz), 0.062, 0.052, 6, M.trim);
    }
    addStrut(acc, pt(sx, deckY + 0.9, 2.35), pt(sx, deckY + 0.9, 4.12), 0.056, 0.056, 6, M.trim);
    addStrut(
      acc,
      pt(sx, deckY + 0.48, 2.35),
      pt(sx, deckY + 0.48, 4.12),
      0.036,
      0.036,
      6,
      M.secondary,
    );
  }
  for (const fx of [-0.95, 0.95] as const) {
    addStrut(acc, pt(fx, deckY, 4.08), pt(fx, deckY + 0.94, 4.08), 0.062, 0.052, 6, M.trim);
  }
  addStrut(
    acc,
    pt(-1.74, deckY + 0.9, 4.08),
    pt(-0.92, deckY + 0.9, 4.08),
    0.056,
    0.056,
    6,
    M.trim,
  );
  addStrut(acc, pt(0.92, deckY + 0.9, 4.08), pt(1.74, deckY + 0.9, 4.08), 0.056, 0.056, 6, M.trim);

  // =========================================================================
  // 3. Twin Flanking Suspension-Cable Anchor Pylons (grounded on y = 0)
  // =========================================================================
  for (const side of [-1, 1] as const) {
    const px = side * 2.95;
    const pz = 2.48;
    // Battered stone-and-alloy suspension pylon tower grounded flush on y = 0
    addStackedPolygon(
      acc,
      px,
      pz,
      8,
      Math.PI / 8,
      [
        { y: 0.0, rx: 0.68, rz: 0.68 },
        { y: 1.85, rx: 0.54, rz: 0.54 },
        { y: 2.35, rx: 0.58, rz: 0.58 },
        { y: 2.55, rx: 0.46, rz: 0.46 },
        { y: 5.45, rx: 0.34, rz: 0.34 },
        { y: 5.75, rx: 0.44, rz: 0.44 },
        { y: 6.18, rx: 0.36, rz: 0.36 },
        { y: 6.52, rx: 0.18, rz: 0.18 },
      ],
      (r) => (r <= 1 ? M.stone : r === 2 || r === 5 ? M.accent : r === 4 ? M.trim : M.stone),
      M.stone,
      M.metal,
      32,
    );

    // Horizontal cross-beam tying pylon cleanly into balcony flank
    addStrut(
      acc,
      pt(side * 1.72, deckY - 0.12, pz),
      pt(px, deckY - 0.12, pz),
      0.14,
      0.14,
      8,
      M.trim,
    );

    // Bronze cable saddle crown + rear tie-back tension cable + forward +z catenary anchor stub
    const saddlePt = pt(px, 5.95, pz);
    const rearAnchor = pt(side * 2.42, 1.35, -1.55);
    const frontStub = pt(side * 2.38, 3.65, 4.45);
    addStrut(acc, rearAnchor, saddlePt, 0.055, 0.055, 8, M.metal);
    addStrut(acc, saddlePt, frontStub, 0.055, 0.045, 8, M.metal);

    // Vertical suspender hanger rod dropping from forward cable down to balcony corner
    addStrut(
      acc,
      pt(side * 2.65, 4.75, 3.55),
      pt(side * 1.72, deckY + 0.88, 3.55),
      0.036,
      0.036,
      6,
      M.metal,
    );
  }

  // =========================================================================
  // 4. Lower Octagonal Pavilion Tier, Clerestory Glass & Curved Bracket Roof
  // =========================================================================
  const cz = -0.25;
  // Inner sanctuary masonry/wood core with recessed translucent glass clerestory band
  addStackedPolygon(
    acc,
    0,
    cz,
    8,
    Math.PI / 8,
    [
      { y: 2.36, rx: 1.56, rz: 1.56 },
      { y: 3.18, rx: 1.54, rz: 1.54 },
      { y: 3.24, rx: 1.46, rz: 1.46 },
      { y: 4.38, rx: 1.46, rz: 1.46 },
      { y: 4.46, rx: 1.6, rz: 1.6 },
      { y: 4.92, rx: 1.62, rz: 1.62 },
    ],
    (r) => (r === 2 ? M.glass : r === 0 ? M.secondary : M.trim),
    M.stone,
    M.secondary,
    30,
  );

  // 8 fluted perimeter timber columns + dougong radial eaves brackets
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const colR = 2.18;
    const cxCol = ca * colR;
    const czCol = cz + sa * colR;
    addStackedPolygon(
      acc,
      cxCol,
      czCol,
      8,
      0,
      [
        { y: 2.36, rx: 0.17, rz: 0.17 },
        { y: 2.54, rx: 0.13, rz: 0.13 },
        { y: 4.64, rx: 0.115, rz: 0.115 },
        { y: 4.82, rx: 0.19, rz: 0.19 },
      ],
      (r) => (r === 0 ? M.stone : M.trim),
      M.stone,
      M.trim,
    );
    // Radial bracket strut flaring outward to support lower sweeping eaves
    addStrut(
      acc,
      pt(cxCol, 4.46, czCol),
      pt(ca * 3.18, 4.88, cz + sa * 3.18),
      0.085,
      0.065,
      6,
      M.secondary,
    );
  }

  // Lower sweeping curved upturned octagonal roof (`y = 4.88..5.95 m`)
  addCurvedRoof(acc, 8, 4.88, 5.95, 3.62, 1.88, 0.34, M.primary, M.secondary, M.trim);

  // 8 decorative accent eave-tip finials around lower roof corners
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + Math.PI / 8;
    const fx = Math.cos(a) * 3.85;
    const fz = cz + Math.sin(a) * 3.85;
    addStackedPolygon(
      acc,
      fx,
      fz,
      6,
      0,
      [
        { y: 5.2, rx: 0.08, rz: 0.08 },
        { y: 5.46, rx: 0.055, rz: 0.055 },
        { y: 5.62, rx: 0.02, rz: 0.02 },
      ],
      () => M.accent,
      M.trim,
      M.accent,
    );
  }

  // =========================================================================
  // 5. Upper Tapering Octagonal Viewing Gallery & Curved Upper Roof
  // =========================================================================
  // Upper gallery floor collar & glazed core
  addStackedPolygon(
    acc,
    0,
    cz,
    8,
    Math.PI / 8,
    [
      { y: 5.75, rx: 1.76, rz: 1.76 },
      { y: 5.96, rx: 1.72, rz: 1.72 },
      { y: 6.02, rx: 1.18, rz: 1.18 },
      { y: 7.12, rx: 1.18, rz: 1.18 },
      { y: 7.22, rx: 1.32, rz: 1.32 },
    ],
    (r) => (r === 2 ? M.glass : r === 0 ? M.trim : M.secondary),
    M.secondary,
    M.trim,
  );

  // 8 slender upper gallery columns & eaves brackets
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const colR = 1.56;
    const cxCol = ca * colR;
    const czCol = cz + sa * colR;
    addStrut(acc, pt(cxCol, 5.92, czCol), pt(cxCol, 7.28, czCol), 0.095, 0.085, 8, M.trim);
    addStrut(
      acc,
      pt(cxCol, 6.96, czCol),
      pt(ca * 2.38, 7.3, cz + sa * 2.38),
      0.068,
      0.052,
      6,
      M.secondary,
    );
  }

  // Upper sweeping curved upturned octagonal roof (`y = 7.28..8.26 m`)
  addCurvedRoof(acc, 8, 7.28, 8.26, 2.72, 0.92, 0.28, M.primary, M.secondary, M.trim);

  // =========================================================================
  // 6. Zenith Glass Sky-Lantern Chamber & Bronze Spire Finial (y = 9.80 m)
  // =========================================================================
  const spireTopY = KARST_CLIFF_PAVILION_SIZE.heightM;
  addStackedPolygon(
    acc,
    0,
    cz,
    12,
    0,
    [
      { y: 8.12, rx: 0.78, rz: 0.78 },
      { y: 8.28, rx: 0.84, rz: 0.84 },
      { y: 8.34, rx: 0.68, rz: 0.68 },
      { y: 8.98, rx: 0.66, rz: 0.66 },
      { y: 9.04, rx: 0.82, rz: 0.82 },
      { y: 9.22, rx: 0.44, rz: 0.44 },
      { y: 9.42, rx: 0.14, rz: 0.14 },
      { y: spireTopY - 0.16, rx: 0.075, rz: 0.075 },
      { y: spireTopY, rx: 0.025, rz: 0.025 },
    ],
    (r) => (r === 2 ? M.glass : r === 4 || r === 6 || r === 7 ? M.accent : M.metal),
    M.metal,
    M.accent,
    40,
  );

  // 6 vertical bronze lantern mullions framing the zenith glass sky-lantern
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    const lx = Math.cos(a) * 0.72;
    const lz = cz + Math.sin(a) * 0.72;
    addStrut(acc, pt(lx, 8.26, lz), pt(lx, 9.06, lz), 0.042, 0.042, 6, M.metal);
  }

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: KARST_CLIFF_PAVILION_MATERIALS,
  };
}
