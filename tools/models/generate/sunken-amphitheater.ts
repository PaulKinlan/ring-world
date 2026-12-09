// Procedural Sunken Semicircular Acoustic Amphitheater generator (`ModelKind = 'ruin'`).
//
// Pastoral & coastal sanctuary silhouette: a 12.0 m wide x 5.4 m tall x 9.6 m deep semicircular
// tiered stone-and-alloy acoustic amphitheater pairing with `terraced-garden-v1`, `coral-atoll-v1`,
// & `beacon-chimes`:
//   - Heavy semicircular stepped masonry foundation terrace grounded flush on `y = 0.000 m`
//   - 5 concentric ascending semicircular stone-and-trim seating tiers curving around the `-z`
//     auditorium bowl (`r = 2.6..6.0 m`, `y = 0.35..2.35 m`)
//   - Recessed circular acoustic orchestra court with translucent shimmering `glass` acoustic
//     reflector inlay & central bronze harmonic resonator plinth (`y = 0.30..2.10 m`)
//   - Projecting `+z` carved ceremonial stage proscenium deck & twin approach steps (`z = +3.6 m`)
//   - 9 weathered fluted stone-and-alloy colonnade pillars crowning the outer upper auditorium rim
//     linked by curved partial architrave lintel beams rising cleanly to exact `y = 5.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   ceremonial stage axis pointing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and the
//   province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const SUNKEN_AMPHITHEATER_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `SUNKEN_AMPHITHEATER_MATERIALS`. */
export const SUNKEN_AMPHITHEATER_MATERIAL = {
  /** Dressed auditorium seating risers, fluted colonnade shafts, and stage proscenium face. */
  primary: 0,
  /** Recessed orchestra floor shadow slab, under-step risers, and colonnade soffits. */
  secondary: 1,
  /** Central acoustic resonator bell, stage proscenium emblem, and colonnade frieze inlays. */
  accent: 2,
  /** Bronze harmonic resonator chimes, pillar capital collars, and acoustic tension ribs. */
  metal: 3,
  /** Tiered seating nosing copings, curved architrave cornice moldings, and stair treads. */
  trim: 4,
  /** Heavy semicircular stepped foundation masonry, outer retaining drum, and plinth bases. */
  stone: 5,
  /** Shimmering translucent acoustic water/crystal mirror ring encircling the resonator plinth. */
  glass: 6,
} as const;

export type SunkenAmphitheaterMaterialId =
  (typeof SUNKEN_AMPHITHEATER_MATERIAL)[keyof typeof SUNKEN_AMPHITHEATER_MATERIAL];

/** Nominal bounding dimensions of the Sunken Acoustic Amphitheater (metres). */
export const SUNKEN_AMPHITHEATER_SIZE = {
  widthM: 12.0,
  heightM: 5.4,
  depthM: 9.6,
} as const;

export interface SunkenAmphitheaterModel {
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
  readonly mat: SunkenAmphitheaterMaterialId;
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

function emitClosedSolid(
  acc: MeshAcc,
  pts: readonly Vec3[],
  tris: readonly TriSpec[],
  creaseDeg = 34,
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
    mat: SunkenAmphitheaterMaterialId,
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
  matFn: (ringIdx: number, segIdx: number) => SunkenAmphitheaterMaterialId,
  capStartMat: SunkenAmphitheaterMaterialId,
  capEndMat: SunkenAmphitheaterMaterialId,
  creaseDeg = 34,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => SunkenAmphitheaterMaterialId,
  botMat: SunkenAmphitheaterMaterialId,
  topMat: SunkenAmphitheaterMaterialId,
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

/** Emit a closed semicircular arc-ring loft (spanning `thetaStart..thetaEnd` in `steps` arcs). */
function addArcBand(
  acc: MeshAcc,
  thetaStart: number,
  thetaEnd: number,
  steps: number,
  profile: readonly { r: number; y: number }[],
  matFn: (stepIdx: number, profIdx: number) => SunkenAmphitheaterMaterialId,
  capMat: SunkenAmphitheaterMaterialId,
  creaseDeg = 32,
): void {
  const rings: Vec3[][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = thetaStart + (i / steps) * (thetaEnd - thetaStart);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    rings.push(profile.map((p) => pt(ca * p.r, p.y, sa * p.r)));
  }
  addClosedLoft(acc, rings, matFn, capMat, capMat, creaseDeg);
}

/** Emit an axis-aligned closed box. */
function addBox(
  acc: MeshAcc,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  sideMat: SunkenAmphitheaterMaterialId,
  topMat: SunkenAmphitheaterMaterialId = sideMat,
  botMat: SunkenAmphitheaterMaterialId = sideMat,
): void {
  addClosedLoft(
    acc,
    [
      [pt(x0, y0, z0), pt(x1, y0, z0), pt(x1, y0, z1), pt(x0, y0, z1)],
      [pt(x0, y1, z0), pt(x1, y1, z0), pt(x1, y1, z1), pt(x0, y1, z1)],
    ],
    () => sideMat,
    botMat,
    topMat,
    24,
  );
}

/** Build the 5 concentric semicircular ascending stone seating tiers (`r = 2.6..6.0 m`, `y = 0..2.4 m`). */
function addTieredAuditoriumBowl(acc: MeshAcc): void {
  // Semicircular auditorium sweeps across `-z` (`theta = PI..2*PI`, i.e., `z <= 0`, `x ∈ [-6.0, +6.0]`)!
  const tiers: readonly { rIn: number; rOut: number; yTop: number; steps: number }[] = [
    { rIn: 2.55, rOut: 3.35, yTop: 0.68, steps: 20 },
    { rIn: 3.25, rOut: 4.02, yTop: 1.08, steps: 22 },
    { rIn: 3.92, rOut: 4.68, yTop: 1.48, steps: 24 },
    { rIn: 4.58, rOut: 5.34, yTop: 1.9, steps: 26 },
    { rIn: 5.24, rOut: 6.0, yTop: 2.34, steps: 28 },
  ];

  for (let t = 0; t < tiers.length; t++) {
    const tr = at(tiers, t);
    const isOuter = t === tiers.length - 1;
    // Stepped cross-section grounded flush on `y = 0.000 m` with beveled bench nosing lip!
    addArcBand(
      acc,
      Math.PI,
      TAU,
      tr.steps,
      [
        { r: tr.rIn, y: 0.0 },
        { r: tr.rOut, y: 0.0 },
        { r: tr.rOut, y: tr.yTop - 0.1 },
        { r: tr.rOut - 0.06, y: tr.yTop },
        { r: tr.rIn - 0.04, y: tr.yTop },
        { r: tr.rIn - 0.04, y: tr.yTop - 0.12 },
      ],
      (_step, p) => {
        if (p === 3 || p === 4) return SUNKEN_AMPHITHEATER_MATERIAL.trim;
        if (p === 1 && isOuter) return SUNKEN_AMPHITHEATER_MATERIAL.stone;
        if (p === 5) return SUNKEN_AMPHITHEATER_MATERIAL.primary;
        return SUNKEN_AMPHITHEATER_MATERIAL.stone;
      },
      SUNKEN_AMPHITHEATER_MATERIAL.stone,
      30,
    );
  }
}

/** Build the recessed acoustic orchestra court, glass mirror inlay, resonator plinth, and +z stage. */
function addOrchestraResonatorAndStage(acc: MeshAcc): void {
  // Recessed circular orchestra court base slab grounded flush on `y = 0.000 m` (`r = 2.65 m`).
  addStackedPolygon(
    acc,
    0,
    0,
    28,
    0,
    [
      { y: 0.0, rx: 2.65, rz: 2.65 },
      { y: 0.28, rx: 2.62, rz: 2.62 },
    ],
    () => SUNKEN_AMPHITHEATER_MATERIAL.stone,
    SUNKEN_AMPHITHEATER_MATERIAL.stone,
    SUNKEN_AMPHITHEATER_MATERIAL.secondary,
    34,
  );

  // Shimmering translucent `glass` circular acoustic water/crystal mirror inlay (`r = 1.92 m`)!
  addStackedPolygon(
    acc,
    0,
    0,
    28,
    0,
    [
      { y: 0.26, rx: 1.92, rz: 1.92 },
      { y: 0.34, rx: 1.88, rz: 1.88 },
    ],
    () => SUNKEN_AMPHITHEATER_MATERIAL.trim,
    SUNKEN_AMPHITHEATER_MATERIAL.secondary,
    SUNKEN_AMPHITHEATER_MATERIAL.glass,
    36,
  );

  // Central bronze-and-stone acoustic harmonic resonator plinth & bell spire (`y = 0.30..2.25 m`)!
  addStackedPolygon(
    acc,
    0,
    0,
    20,
    0,
    [
      { y: 0.28, rx: 0.88, rz: 0.88 },
      { y: 0.62, rx: 0.72, rz: 0.72 },
      { y: 1.12, rx: 0.44, rz: 0.44 },
      { y: 1.48, rx: 0.56, rz: 0.56 },
      { y: 1.86, rx: 0.34, rz: 0.34 },
      { y: 2.25, rx: 0.06, rz: 0.06 },
    ],
    (l) => {
      if (l === 0) return SUNKEN_AMPHITHEATER_MATERIAL.stone;
      if (l === 2 || l === 4) return SUNKEN_AMPHITHEATER_MATERIAL.accent;
      return SUNKEN_AMPHITHEATER_MATERIAL.metal;
    },
    SUNKEN_AMPHITHEATER_MATERIAL.stone,
    SUNKEN_AMPHITHEATER_MATERIAL.accent,
    40,
  );

  // Projecting `+z` carved ceremonial stage proscenium deck & twin approach steps (`z = +1.9..+3.60 m`)!
  // Total depth spans `z = -6.00 m` (outer auditorium arc) to `+3.60 m` (stage front step) = `9.60 m`!
  addBox(
    acc,
    -3.8,
    3.8,
    0.0,
    0.72,
    1.95,
    3.05,
    SUNKEN_AMPHITHEATER_MATERIAL.primary,
    SUNKEN_AMPHITHEATER_MATERIAL.trim,
    SUNKEN_AMPHITHEATER_MATERIAL.stone,
  );
  addBox(
    acc,
    -2.9,
    2.9,
    0.0,
    0.38,
    3.02,
    3.6,
    SUNKEN_AMPHITHEATER_MATERIAL.stone,
    SUNKEN_AMPHITHEATER_MATERIAL.accent,
    SUNKEN_AMPHITHEATER_MATERIAL.stone,
  );
  // Twin low flank stage podiums framing the `+z` ceremonial approach (`x = ±3.35 m`).
  for (const side of [-1, 1] as const) {
    addStackedPolygon(
      acc,
      side * 3.35,
      2.52,
      12,
      0,
      [
        { y: 0.7, rx: 0.44, rz: 0.44 },
        { y: 1.42, rx: 0.34, rz: 0.34 },
        { y: 1.62, rx: 0.4, rz: 0.4 },
      ],
      (l) => (l === 1 ? SUNKEN_AMPHITHEATER_MATERIAL.accent : SUNKEN_AMPHITHEATER_MATERIAL.stone),
      SUNKEN_AMPHITHEATER_MATERIAL.stone,
      SUNKEN_AMPHITHEATER_MATERIAL.metal,
      36,
    );
  }
}

/** Build the 9 weathered colonnade pillars crowning the outer upper rim & curved architrave (`y = 5.40 m`). */
function addUpperRimColonnade(acc: MeshAcc): void {
  const pillarCount = 9;
  const rCol = 5.62;
  // Span symmetrically across the semicircular outer rim (`theta = PI + 0.14 .. TAU - 0.14`).
  const thMin = Math.PI + 0.14;
  const thMax = TAU - 0.14;

  for (let k = 0; k < pillarCount; k++) {
    const a = thMin + (k / (pillarCount - 1)) * (thMax - thMin);
    const px = Math.cos(a) * rCol;
    const pz = Math.sin(a) * rCol;
    // Slight romantic ruin variation on the two outer end pillars while keeping exact x = 0 symmetry!
    const isOuterEnd = k === 0 || k === pillarCount - 1;
    const topY = isOuterEnd ? 4.45 : 5.02;

    addStackedPolygon(
      acc,
      px,
      pz,
      14,
      0,
      [
        { y: 2.3, rx: 0.32, rz: 0.32 },
        { y: 2.54, rx: 0.25, rz: 0.25 },
        { y: topY - 0.24, rx: 0.2, rz: 0.2 },
        { y: topY, rx: 0.3, rz: 0.3 },
      ],
      (l) => {
        if (l === 0) return SUNKEN_AMPHITHEATER_MATERIAL.stone;
        if (l === 2) return SUNKEN_AMPHITHEATER_MATERIAL.metal;
        return SUNKEN_AMPHITHEATER_MATERIAL.primary;
      },
      SUNKEN_AMPHITHEATER_MATERIAL.stone,
      SUNKEN_AMPHITHEATER_MATERIAL.trim,
      38,
    );
  }

  // Curved continuous stone-and-alloy architrave lintel spanning the central 7 intact pillars (`y = 5.00..5.40 m`)!
  const aInnerStart = thMin + (1 / (pillarCount - 1)) * (thMax - thMin) - 0.06;
  const aInnerEnd = thMin + ((pillarCount - 2) / (pillarCount - 1)) * (thMax - thMin) + 0.06;
  addArcBand(
    acc,
    aInnerStart,
    aInnerEnd,
    24,
    [
      { r: rCol - 0.28, y: 4.98 },
      { r: rCol + 0.28, y: 4.98 },
      { r: rCol + 0.34, y: 5.28 },
      { r: rCol + 0.26, y: SUNKEN_AMPHITHEATER_SIZE.heightM },
      { r: rCol - 0.26, y: SUNKEN_AMPHITHEATER_SIZE.heightM },
      { r: rCol - 0.34, y: 5.28 },
    ],
    (step, p) => {
      if (p === 2 || p === 3) return SUNKEN_AMPHITHEATER_MATERIAL.trim;
      if (p === 1 && step % 4 === 0) return SUNKEN_AMPHITHEATER_MATERIAL.accent;
      if (p === 0) return SUNKEN_AMPHITHEATER_MATERIAL.secondary;
      return SUNKEN_AMPHITHEATER_MATERIAL.primary;
    },
    SUNKEN_AMPHITHEATER_MATERIAL.stone,
    30,
  );
}

/** Build the complete Sunken Acoustic Amphitheater model `{ mesh, materials }`. */
export function buildSunkenAmphitheaterModel(): SunkenAmphitheaterModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addTieredAuditoriumBowl(acc);
  addOrchestraResonatorAndStage(acc);
  addUpperRimColonnade(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: SUNKEN_AMPHITHEATER_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildSunkenAmphitheater(): SourceMesh {
  return buildSunkenAmphitheaterModel().mesh;
}

export default buildSunkenAmphitheaterModel;
