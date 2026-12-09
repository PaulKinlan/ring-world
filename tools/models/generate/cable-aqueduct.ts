// Procedural Monumental Cable-Stayed Irrigation Aqueduct Span generator (`ModelKind = 'ruin'`).
//
// Pastoral & highland silhouette: a 4.8 m wide x 9.6 m tall x 16.0 m long ancient-meets-alloy
// arched stone irrigation aqueduct span pairing with `terraced-garden-v1` & `alpine-fjord-v1`:
//   - Three monumental stepped stone masonry piers with pointed upstream/downstream cutwaters
//     resting flush on y = 0.000 m (`z = -6.0, 0.0, +6.0 m`)
//   - Twin elliptical masonry vaulted arch ribs spanning smoothly between the piers (`y = 3.2..5.4 m`)
//   - Recessed upper stone-and-alloy aqueduct water trough (`y = 5.4..6.55 m`, `z = -8.0..+8.0 m`)
//     with continuous parapet copings, weathered crystalline `glass` water-film channel bed,
//     and a projecting `+z` carved alloy outfall sluice lip
//   - Twin tapered alloy suspension pylon masts rising from the central pier (`y = 6.2..9.60 m`)
//     with cross-beam lintel, accent finial beacons, and 12 angled tension suspension stay rods
//     bracing both aqueduct spans cleanly to the trough flanks
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   outfall sluice pointing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CABLE_AQUEDUCT_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CABLE_AQUEDUCT_MATERIALS`. */
export const CABLE_AQUEDUCT_MATERIAL = {
  /** Dressed aqueduct spandrel facings and upper trough outer cheek walls. */
  primary: 0,
  /** Recessed masonry arch intrados, pier shadow courses, and channel trough bed liner. */
  secondary: 1,
  /** Pylon beacon collars, arch keystone plaques, and +z outfall sluice marker band. */
  accent: 2,
  /** Suspension pylon masts, tension stay cables, tie-rods, and outfall sluice chute. */
  metal: 3,
  /** Pier capital cornices, parapet coping ledges, and arch voussoir moldings. */
  trim: 4,
  /** Stepped masonry pier plinths, pointed cutwaters, and weathered masonry courses. */
  stone: 5,
  /** Shimmering translucent water-channel ribbon running along the recessed aqueduct bed. */
  glass: 6,
} as const;

export type CableAqueductMaterialId =
  (typeof CABLE_AQUEDUCT_MATERIAL)[keyof typeof CABLE_AQUEDUCT_MATERIAL];

/** Nominal bounding dimensions of the Cable-Stayed Aqueduct Span (metres). */
export const CABLE_AQUEDUCT_SIZE = {
  widthM: 4.8,
  heightM: 9.6,
  lengthM: 16.0,
} as const;

export interface CableAqueductModel {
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
  readonly mat: CableAqueductMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: CableAqueductMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => CableAqueductMaterialId,
  capStartMat: CableAqueductMaterialId,
  capEndMat: CableAqueductMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => CableAqueductMaterialId,
  botMat: CableAqueductMaterialId,
  topMat: CableAqueductMaterialId,
  creaseDeg = 34,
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

/** Emit a closed strut between two 3D points. */
function addStrut(
  acc: MeshAcc,
  a: Vec3,
  b: Vec3,
  rA: number,
  rB: number,
  sides: number,
  mat: CableAqueductMaterialId,
): void {
  const dir = sub3(b, a);
  if (Math.hypot(dir[0], dir[1], dir[2]) < 1e-4) return;
  const tangent = normalize3(dir[0], dir[1], dir[2]);
  const ref: Vec3 = Math.abs(tangent[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const rightRaw = cross3(tangent, ref);
  const right = normalize3(rightRaw[0], rightRaw[1], rightRaw[2]);
  const upRaw = cross3(right, tangent);
  const up = normalize3(upRaw[0], upRaw[1], upRaw[2]);

  const makeRing = (pos: Vec3, r: number): Vec3[] => {
    const ring: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * TAU;
      const ca = Math.cos(ang) * r;
      const sa = Math.sin(ang) * r;
      ring.push(
        pt(
          pos[0] + right[0] * ca + up[0] * sa,
          pos[1] + right[1] * ca + up[1] * sa,
          pos[2] + right[2] * ca + up[2] * sa,
        ),
      );
    }
    return ring;
  };
  addClosedLoft(acc, [makeRing(a, rA), makeRing(b, rB)], () => mat, mat, mat, 38);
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
  sideMat: CableAqueductMaterialId,
  topMat: CableAqueductMaterialId = sideMat,
  botMat: CableAqueductMaterialId = sideMat,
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

/** Build the 3 monumental stepped stone masonry piers grounded flush on y = 0.000 m. */
function addMasonryPiers(acc: MeshAcc): void {
  const pierZ = [-6.0, 0.0, 6.0];
  for (let i = 0; i < pierZ.length; i++) {
    const pz = at(pierZ, i);
    const isCenter = i === 1;
    const zScale = isCenter ? 1.12 : 0.96;
    const xScale = isCenter ? 1.0 : 0.92;

    // 8-sided chamfered hexagonal-cutwater masonry pier profile (sharp cutwater noses along +/-x).
    const makeCutwaterRing = (y: number, hx: number, hz: number, shoulder: number): Vec3[] => [
      pt(hx, y, 0 + pz),
      pt(shoulder, y, hz + pz),
      pt(-shoulder, y, hz + pz),
      pt(-hx, y, 0 + pz),
      pt(-shoulder, y, -hz + pz),
      pt(shoulder, y, -hz + pz),
    ];

    addClosedLoft(
      acc,
      [
        makeCutwaterRing(0.0, 2.4 * xScale, 1.38 * zScale, 1.65 * xScale),
        makeCutwaterRing(0.62, 2.24 * xScale, 1.28 * zScale, 1.56 * xScale),
        makeCutwaterRing(0.84, 1.98 * xScale, 1.12 * zScale, 1.44 * xScale),
        makeCutwaterRing(3.15, 1.72 * xScale, 1.02 * zScale, 1.32 * xScale),
        makeCutwaterRing(3.45, 1.94 * xScale, 1.16 * zScale, 1.46 * xScale),
        makeCutwaterRing(3.7, 1.76 * xScale, 1.06 * zScale, 1.38 * xScale),
        makeCutwaterRing(5.45, 1.68 * xScale, 1.02 * zScale, 1.32 * xScale),
      ],
      (r) => {
        if (r === 1 || r === 3 || r === 4) return CABLE_AQUEDUCT_MATERIAL.trim;
        if (r === 2) return CABLE_AQUEDUCT_MATERIAL.stone;
        if (r === 5) return CABLE_AQUEDUCT_MATERIAL.primary;
        return CABLE_AQUEDUCT_MATERIAL.stone;
      },
      CABLE_AQUEDUCT_MATERIAL.stone,
      CABLE_AQUEDUCT_MATERIAL.trim,
      30,
    );

    // Decorative weathered masonry pilaster buttresses on both +/-x flanks of each pier.
    for (const side of [-1, 1] as const) {
      addStackedPolygon(
        acc,
        side * (1.72 * xScale),
        pz,
        12,
        0,
        [
          { y: 0.6, rx: 0.28, rz: 0.32 },
          { y: 3.35, rx: 0.22, rz: 0.26 },
          { y: 3.68, rx: 0.3, rz: 0.34 },
          { y: 5.38, rx: 0.2, rz: 0.24 },
        ],
        (l) => (l === 1 ? CABLE_AQUEDUCT_MATERIAL.trim : CABLE_AQUEDUCT_MATERIAL.stone),
        CABLE_AQUEDUCT_MATERIAL.stone,
        CABLE_AQUEDUCT_MATERIAL.trim,
        36,
      );
    }
  }
}

/** Build the twin masonry vaulted arch ribs, recessed aqueduct trough, glass water film, and +z outfall. */
function addVaultedArchesAndWaterTrough(acc: MeshAcc): void {
  // Twin elliptical masonry vaulted arch ribs spanning z = -5.15..-0.85 m and z = +0.85..+5.15 m.
  const archCenters = [-3.0, 3.0];
  const halfSpan = 2.25;
  const archSteps = 22;

  for (const cz of archCenters) {
    // Main vaulted stone arch barrel lofted smoothly along the elliptical arch curve!
    const barrelRings: Vec3[][] = [];
    for (let i = 0; i <= archSteps; i++) {
      const th = Math.PI - (i / archSteps) * Math.PI;
      const z = cz + Math.cos(th) * halfSpan;
      const yInner = 3.25 + Math.sin(th) * 1.98;
      const yOuter = 5.42;
      const xHalf = 1.48;
      // 6-point closed cross-section at each arch station (with slight bevel on bottom intrados).
      barrelRings.push([
        pt(-xHalf, yInner + 0.14, z),
        pt(-xHalf + 0.18, yInner, z),
        pt(xHalf - 0.18, yInner, z),
        pt(xHalf, yInner + 0.14, z),
        pt(xHalf, yOuter, z),
        pt(-xHalf, yOuter, z),
      ]);
    }
    addClosedLoft(
      acc,
      barrelRings,
      (r, s) => {
        if (r === archSteps / 2 - 1 || r === archSteps / 2) {
          return CABLE_AQUEDUCT_MATERIAL.accent;
        }
        if (s === 1) return CABLE_AQUEDUCT_MATERIAL.secondary;
        if (s === 0 || s === 2) return CABLE_AQUEDUCT_MATERIAL.trim;
        return CABLE_AQUEDUCT_MATERIAL.primary;
      },
      CABLE_AQUEDUCT_MATERIAL.stone,
      CABLE_AQUEDUCT_MATERIAL.stone,
      32,
    );

    // Molded twin exterior voussoir arch trim ribs hugging both +/-x flanks of each arch!
    for (const side of [-1, 1] as const) {
      const ribRings: Vec3[][] = [];
      for (let i = 0; i <= archSteps; i++) {
        const th = Math.PI - (i / archSteps) * Math.PI;
        const z = cz + Math.cos(th) * (halfSpan + 0.04);
        const yBot = 3.18 + Math.sin(th) * 1.96;
        const yTop = yBot + 0.34;
        const xIn = side * 1.44;
        const xOut = side * 1.62;
        ribRings.push([
          pt(Math.min(xIn, xOut), yBot, z),
          pt(Math.max(xIn, xOut), yBot, z),
          pt(Math.max(xIn, xOut), yTop, z),
          pt(Math.min(xIn, xOut), yTop, z),
        ]);
      }
      addClosedLoft(
        acc,
        ribRings,
        (r) =>
          r === archSteps / 2 - 1 || r === archSteps / 2
            ? CABLE_AQUEDUCT_MATERIAL.accent
            : CABLE_AQUEDUCT_MATERIAL.trim,
        CABLE_AQUEDUCT_MATERIAL.stone,
        CABLE_AQUEDUCT_MATERIAL.stone,
        30,
      );
    }
  }

  // Continuous aqueduct bed slab (`z = -7.85..+7.55 m`, `y = 5.38..5.74 m`).
  addBox(
    acc,
    -1.66,
    1.66,
    5.38,
    5.74,
    -7.85,
    7.55,
    CABLE_AQUEDUCT_MATERIAL.trim,
    CABLE_AQUEDUCT_MATERIAL.secondary,
    CABLE_AQUEDUCT_MATERIAL.stone,
  );

  // Twin recessed water-trough parapet walls with beveled stone coping (`z = -7.85..+7.55 m`).
  for (const side of [-1, 1] as const) {
    const xInner = side * 1.08;
    const xOuter = side * 1.58;
    addBox(
      acc,
      Math.min(xInner, xOuter),
      Math.max(xInner, xOuter),
      5.72,
      6.42,
      -7.85,
      7.55,
      CABLE_AQUEDUCT_MATERIAL.primary,
      CABLE_AQUEDUCT_MATERIAL.trim,
      CABLE_AQUEDUCT_MATERIAL.stone,
    );
    // Overhanging cornice coping cap along both sides of the trough.
    addBox(
      acc,
      Math.min(side * 1.02, side * 1.68),
      Math.max(side * 1.02, side * 1.68),
      6.4,
      6.56,
      -7.92,
      7.62,
      CABLE_AQUEDUCT_MATERIAL.trim,
    );
  }

  // Shimmering translucent `glass` water-channel ribbon nested cleanly inside the recessed aqueduct trough!
  addBox(
    acc,
    -1.06,
    1.06,
    5.76,
    6.16,
    -7.82,
    7.78,
    CABLE_AQUEDUCT_MATERIAL.glass,
    CABLE_AQUEDUCT_MATERIAL.glass,
    CABLE_AQUEDUCT_MATERIAL.secondary,
  );

  // Projecting `+z` cantilevered alloy outfall sluice lip & water weir (`z = +7.40..+8.00 m`).
  addClosedLoft(
    acc,
    [
      [pt(-1.12, 5.5, 7.4), pt(1.12, 5.5, 7.4), pt(1.24, 6.26, 7.4), pt(-1.24, 6.26, 7.4)],
      [pt(-0.88, 5.42, 8.0), pt(0.88, 5.42, 8.0), pt(0.98, 6.08, 8.0), pt(-0.98, 6.08, 8.0)],
    ],
    (_r, s) => (s === 2 ? CABLE_AQUEDUCT_MATERIAL.accent : CABLE_AQUEDUCT_MATERIAL.metal),
    CABLE_AQUEDUCT_MATERIAL.metal,
    CABLE_AQUEDUCT_MATERIAL.accent,
    28,
  );
  // Rear `-z` intake headwall block (`z = -8.00..-7.68 m`).
  addBox(
    acc,
    -1.72,
    1.72,
    5.36,
    6.64,
    -8.0,
    -7.68,
    CABLE_AQUEDUCT_MATERIAL.stone,
    CABLE_AQUEDUCT_MATERIAL.trim,
    CABLE_AQUEDUCT_MATERIAL.stone,
  );
}

/** Build the twin central alloy suspension pylons (`y = 9.60 m`) and 12 angled stay cables. */
function addSuspensionPylonsAndStays(acc: MeshAcc): void {
  // Twin tapered 16-sided alloy suspension pylon masts rising from the central pier flanks (`z = 0`).
  for (const side of [-1, 1] as const) {
    addStackedPolygon(
      acc,
      side * 1.48,
      0.0,
      16,
      0,
      [
        { y: 5.5, rx: 0.32, rz: 0.36 },
        { y: 6.6, rx: 0.28, rz: 0.3 },
        { y: 8.65, rx: 0.2, rz: 0.22 },
        { y: 9.02, rx: 0.25, rz: 0.25 },
        { y: 9.25, rx: 0.14, rz: 0.14 },
        { y: CABLE_AQUEDUCT_SIZE.heightM, rx: 0.035, rz: 0.035 },
      ],
      (l) => {
        if (l === 2 || l === 3) return CABLE_AQUEDUCT_MATERIAL.accent;
        if (l === 0) return CABLE_AQUEDUCT_MATERIAL.trim;
        return CABLE_AQUEDUCT_MATERIAL.metal;
      },
      CABLE_AQUEDUCT_MATERIAL.stone,
      CABLE_AQUEDUCT_MATERIAL.accent,
      38,
    );

    // 6 angled tension suspension stay rods per side (3 fore +z, 3 aft -z) with distinct anchor offsets!
    const anchors: readonly { yTop: number; zDeck: number }[] = [
      { yTop: 8.92, zDeck: 6.85 },
      { yTop: 8.58, zDeck: 4.55 },
      { yTop: 8.24, zDeck: 2.35 },
      { yTop: 8.92, zDeck: -6.85 },
      { yTop: 8.58, zDeck: -4.55 },
      { yTop: 8.24, zDeck: -2.35 },
    ];
    for (let k = 0; k < anchors.length; k++) {
      const anc = at(anchors, k);
      const zSign = anc.zDeck > 0 ? 1 : -1;
      addStrut(
        acc,
        pt(side * 1.48, anc.yTop, zSign * 0.14),
        pt(side * 1.54, 6.46, anc.zDeck),
        0.036,
        0.036,
        10,
        CABLE_AQUEDUCT_MATERIAL.metal,
      );
      // Anchor saddle collar on the aqueduct parapet where each stay cable lands.
      addStackedPolygon(
        acc,
        side * 1.54,
        anc.zDeck,
        10,
        0,
        [
          { y: 6.38, rx: 0.12, rz: 0.14 },
          { y: 6.62, rx: 0.09, rz: 0.1 },
        ],
        () => CABLE_AQUEDUCT_MATERIAL.metal,
        CABLE_AQUEDUCT_MATERIAL.trim,
        CABLE_AQUEDUCT_MATERIAL.accent,
        34,
      );
    }
  }

  // Upper portal cross-beam lintel tying the twin suspension pylons overhead (`y = 8.70..9.04 m`).
  addBox(
    acc,
    -1.42,
    1.42,
    8.7,
    9.04,
    -0.18,
    0.18,
    CABLE_AQUEDUCT_MATERIAL.metal,
    CABLE_AQUEDUCT_MATERIAL.trim,
    CABLE_AQUEDUCT_MATERIAL.secondary,
  );
  // Central medallion emblem on the overhead portal cross-beam.
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    0,
    [
      { y: 8.62, rx: 0.28, rz: 0.28 },
      { y: 9.14, rx: 0.28, rz: 0.28 },
      { y: 9.3, rx: 0.14, rz: 0.14 },
    ],
    () => CABLE_AQUEDUCT_MATERIAL.accent,
    CABLE_AQUEDUCT_MATERIAL.metal,
    CABLE_AQUEDUCT_MATERIAL.accent,
    36,
  );
}

/** Build the complete Cable-Stayed Irrigation Aqueduct model `{ mesh, materials }`. */
export function buildCableAqueductModel(): CableAqueductModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addMasonryPiers(acc);
  addVaultedArchesAndWaterTrough(acc);
  addSuspensionPylonsAndStays(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: CABLE_AQUEDUCT_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildCableAqueduct(): SourceMesh {
  return buildCableAqueductModel().mesh;
}

export default buildCableAqueductModel;
