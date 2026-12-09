// Procedural Solar-Shaded Nomad Oasis Pavilion generator (`ModelKind = 'station'`).
//
// Desert & dune oasis silhouette: a 7.6 m wide x 5.4 m tall x 8.2 m deep tensioned-canopy
// desert waystation pairing directly with `desert-dunes-v1` & `?flags=sand-devils`:
//   - Heavy stepped sandstone plinth & planked raised timber deck resting flush on `y = 0.000 m`
//     with a projecting `+z` ceremonial approach ramp & steps
//   - 4 inclined corner structural timber-and-alloy shade masts rising to `y = 5.40 m` anchored
//     by outward tension guy-stays and crowned by brass/accent mast finials
//   - Sweeping hyperbolic-paraboloid tensioned shade cloth canopy (`30 x 30` closed thick surface!)
//     arching boldly across the pavilion with a projecting `+z` entry shade awning
//   - Cylindrical rear `-z` atmospheric water-harvesting cistern drum with horizontal alloy bands
//     and an inclined translucent `glass` solar dew-condenser collector panel
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   awning entry steps pointing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and the
//   province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const DESERT_PAVILION_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `DESERT_PAVILION_MATERIALS`. */
export const DESERT_PAVILION_MATERIAL = {
  /** Tensioned hyperbolic shade cloth canopy and planked oasis timber deck surface. */
  primary: 0,
  /** Under-canopy shade lining, recessed cistern base shadow ring, and under-deck beams. */
  secondary: 1,
  /** Canopy woven desert border stripes, corner mast finials, and `+z` entry threshold inlay. */
  accent: 2,
  /** Corner mast collars, tension guy cables, cistern pressure hoops, and awning struts. */
  metal: 3,
  /** Timber deck rub-curbs, corner mast shafts, canopy tension hems, and condenser bezel. */
  trim: 4,
  /** Heavy stepped sandstone foundation plinth, masonry cistern cradle, and entry steps. */
  stone: 5,
  /** Inclined translucent glass solar atmospheric dew-condenser collector panel. */
  glass: 6,
} as const;

export type DesertPavilionMaterialId =
  (typeof DESERT_PAVILION_MATERIAL)[keyof typeof DESERT_PAVILION_MATERIAL];

/** Nominal bounding dimensions of the Solar-Shaded Nomad Oasis Pavilion (metres). */
export const DESERT_PAVILION_SIZE = {
  widthM: 7.6,
  heightM: 5.4,
  depthM: 8.2,
} as const;

export interface DesertPavilionModel {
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
  readonly mat: DesertPavilionMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: DesertPavilionMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => DesertPavilionMaterialId,
  capStartMat: DesertPavilionMaterialId,
  capEndMat: DesertPavilionMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => DesertPavilionMaterialId,
  botMat: DesertPavilionMaterialId,
  topMat: DesertPavilionMaterialId,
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

/** Emit a closed strut between two 3D points. */
function addStrut(
  acc: MeshAcc,
  a: Vec3,
  b: Vec3,
  rA: number,
  rB: number,
  sides: number,
  mat: DesertPavilionMaterialId,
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
  sideMat: DesertPavilionMaterialId,
  topMat: DesertPavilionMaterialId = sideMat,
  botMat: DesertPavilionMaterialId = sideMat,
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

/** Emit a closed thickened 2D grid sheet `(nx+1) x (nz+1)` with top, bottom, and stitched perimeter walls. */
function addThickCanopyGrid(
  acc: MeshAcc,
  nx: number,
  nz: number,
  evalTop: (u: number, v: number) => Vec3,
  thickM: number,
  topMatFn: (ix: number, iz: number) => DesertPavilionMaterialId,
  botMat: DesertPavilionMaterialId,
  edgeMat: DesertPavilionMaterialId,
): void {
  const cols = nx + 1;
  const rows = nz + 1;
  const count = cols * rows;
  const pts: Vec3[] = [];

  for (let iz = 0; iz <= nz; iz++) {
    const v = iz / nz;
    for (let ix = 0; ix <= nx; ix++) {
      const u = ix / nx;
      pts.push(evalTop(u, v));
    }
  }
  for (let i = 0; i < count; i++) {
    const p = at(pts, i);
    pts.push(pt(p[0], p[1] - thickM, p[2]));
  }

  const tris: TriSpec[] = [];
  for (let iz = 0; iz < nz; iz++) {
    const v0 = iz / nz;
    const v1 = (iz + 1) / nz;
    for (let ix = 0; ix < nx; ix++) {
      const u0 = ix / nx;
      const u1 = (ix + 1) / nx;
      const a = iz * cols + ix;
      const b = a + 1;
      const c = a + cols + 1;
      const d = a + cols;
      const tm = topMatFn(ix, iz);
      // Top surface.
      tris.push(
        { a, b: c, c: b, uvA: [u0, v0], uvB: [u1, v1], uvC: [u1, v0], mat: tm },
        { a, b: d, c, uvA: [u0, v0], uvB: [u0, v1], uvC: [u1, v1], mat: tm },
      );
      // Bottom surface (opposite winding).
      const ba = count + a;
      const bb = count + b;
      const bc = count + c;
      const bd = count + d;
      tris.push(
        { a: ba, b: bb, c: bc, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat: botMat },
        { a: ba, b: bc, c: bd, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat: botMat },
      );
    }
  }

  // Stitch all 4 perimeter edges cleanly (guaranteed closed 2-manifold!).
  const stitchEdge = (i0: number, i1: number): void => {
    const b0 = count + i0;
    const b1 = count + i1;
    tris.push(
      { a: i0, b: i1, c: b1, uvA: [0, 0], uvB: [1, 0], uvC: [1, 1], mat: edgeMat },
      { a: i0, b: b1, c: b0, uvA: [0, 0], uvB: [1, 1], uvC: [0, 1], mat: edgeMat },
    );
  };
  for (let ix = 0; ix < nx; ix++) {
    stitchEdge(ix, ix + 1); // v = 0 edge
    stitchEdge(nz * cols + ix + 1, nz * cols + ix); // v = 1 edge
  }
  for (let iz = 0; iz < nz; iz++) {
    stitchEdge((iz + 1) * cols, iz * cols); // u = 0 edge
    stitchEdge(iz * cols + nx, (iz + 1) * cols + nx); // u = 1 edge
  }

  emitClosedSolid(acc, pts, tris, 44);
}

/** Build the stepped sandstone plinth (`y = 0`), planked timber deck, +z stairs, and cistern drum. */
function addPlinthDeckAndWaterCistern(acc: MeshAcc): void {
  // Heavy stepped sandstone plinth resting flush on `y = 0.000 m`.
  addClosedLoft(
    acc,
    [
      [pt(-3.15, 0.0, -3.55), pt(3.15, 0.0, -3.55), pt(3.15, 0.0, 2.95), pt(-3.15, 0.0, 2.95)],
      [pt(-3.0, 0.44, -3.4), pt(3.0, 0.44, -3.4), pt(3.0, 0.44, 2.82), pt(-3.0, 0.44, 2.82)],
      [pt(-2.88, 0.62, -3.28), pt(2.88, 0.62, -3.28), pt(2.88, 0.62, 2.7), pt(-2.88, 0.62, 2.7)],
    ],
    (r) => (r === 1 ? DESERT_PAVILION_MATERIAL.trim : DESERT_PAVILION_MATERIAL.stone),
    DESERT_PAVILION_MATERIAL.stone,
    DESERT_PAVILION_MATERIAL.secondary,
    28,
  );

  // Raised planked oasis timber deck (`14` individual planks spanning `z = -2.4..+2.65 m`).
  const numPlanks = 14;
  const z0Deck = -2.4;
  const z1Deck = 2.65;
  const dz = (z1Deck - z0Deck) / numPlanks;
  for (let p = 0; p < numPlanks; p++) {
    const za = z0Deck + p * dz + 0.018;
    const zb = z0Deck + (p + 1) * dz - 0.018;
    addBox(
      acc,
      -2.76,
      2.76,
      0.62,
      0.76,
      za,
      zb,
      DESERT_PAVILION_MATERIAL.secondary,
      p === numPlanks - 1
        ? DESERT_PAVILION_MATERIAL.accent
        : p % 2 === 0
          ? DESERT_PAVILION_MATERIAL.primary
          : DESERT_PAVILION_MATERIAL.trim,
      DESERT_PAVILION_MATERIAL.secondary,
    );
  }

  // Projecting `+z` sandstone entrance stairway reaching `z = +3.95 m` (`min.y = 0.000 m`).
  addBox(
    acc,
    -1.45,
    1.45,
    0.0,
    0.34,
    2.82,
    3.95,
    DESERT_PAVILION_MATERIAL.stone,
    DESERT_PAVILION_MATERIAL.trim,
    DESERT_PAVILION_MATERIAL.stone,
  );
  addBox(
    acc,
    -1.26,
    1.26,
    0.34,
    0.66,
    2.74,
    3.42,
    DESERT_PAVILION_MATERIAL.stone,
    DESERT_PAVILION_MATERIAL.accent,
    DESERT_PAVILION_MATERIAL.stone,
  );

  // Cylindrical atmospheric water cistern drum nested on the rear `-z` sandstone terrace (`z = -3.05 m`)!
  addStackedPolygon(
    acc,
    0,
    -3.05,
    28,
    0,
    [
      { y: 0.6, rx: 1.02, rz: 1.02 },
      { y: 0.85, rx: 1.08, rz: 1.08 },
      { y: 1.55, rx: 1.08, rz: 1.08 },
      { y: 2.25, rx: 1.08, rz: 1.08 },
      { y: 2.52, rx: 0.94, rz: 0.94 },
      { y: 2.74, rx: 0.36, rz: 0.36 },
    ],
    (l) => {
      if (l === 1 || l === 3) return DESERT_PAVILION_MATERIAL.metal;
      if (l === 4) return DESERT_PAVILION_MATERIAL.accent;
      return DESERT_PAVILION_MATERIAL.stone;
    },
    DESERT_PAVILION_MATERIAL.stone,
    DESERT_PAVILION_MATERIAL.trim,
    40,
  );

  // Inclined translucent `glass` solar atmospheric dew-condenser collector panels flanking the cistern!
  for (const side of [-1, 1] as const) {
    const xA = side * 1.25;
    const xB = side * 2.55;
    addClosedLoft(
      acc,
      [
        [
          pt(Math.min(xA, xB), 0.78, -3.42),
          pt(Math.max(xA, xB), 0.78, -3.42),
          pt(Math.max(xA, xB), 1.92, -2.55),
          pt(Math.min(xA, xB), 1.92, -2.55),
        ],
        [
          pt(Math.min(xA, xB), 0.88, -3.52),
          pt(Math.max(xA, xB), 0.88, -3.52),
          pt(Math.max(xA, xB), 2.02, -2.65),
          pt(Math.min(xA, xB), 2.02, -2.65),
        ],
      ],
      () => DESERT_PAVILION_MATERIAL.trim,
      DESERT_PAVILION_MATERIAL.secondary,
      DESERT_PAVILION_MATERIAL.glass,
      26,
    );
  }
}

/** Build the 4 inclined corner masts (`y = 5.40 m`), guy stays, and sweeping tensioned shade canopy. */
function addMastsStaysAndTensionedCanopy(acc: MeshAcc): void {
  // 4 inclined timber-and-alloy corner masts reaching exact `y = 5.40 m` + anchored stone pads on `y = 0`!
  const corners: readonly { bx: number; bz: number; tx: number; tz: number; ty: number }[] = [
    { bx: -2.65, bz: -2.45, tx: -3.28, tz: -3.1, ty: DESERT_PAVILION_SIZE.heightM },
    { bx: 2.65, bz: -2.45, tx: 3.28, tz: -3.1, ty: DESERT_PAVILION_SIZE.heightM },
    { bx: -2.65, bz: 2.45, tx: -3.28, tz: 3.1, ty: 4.88 },
    { bx: 2.65, bz: 2.45, tx: 3.28, tz: 3.1, ty: 4.88 },
  ];

  for (const c of corners) {
    const sx = c.tx > 0 ? 1 : -1;
    const sz = c.tz > 0 ? 1 : -1;
    addStrut(
      acc,
      pt(c.bx, 0.56, c.bz),
      pt(c.tx, c.ty, c.tz),
      0.13,
      0.085,
      16,
      DESERT_PAVILION_MATERIAL.trim,
    );
    // Decorative brass/accent finial cap crowning each inclined corner mast.
    addStackedPolygon(
      acc,
      c.tx,
      c.tz,
      12,
      0,
      [
        { y: c.ty - 0.16, rx: 0.13, rz: 0.13 },
        { y: c.ty, rx: 0.04, rz: 0.04 },
      ],
      () => DESERT_PAVILION_MATERIAL.accent,
      DESERT_PAVILION_MATERIAL.metal,
      DESERT_PAVILION_MATERIAL.accent,
      36,
    );
    // Outward tension guy cable anchoring mast top to a grounded sandstone tie-block (`|x| = 3.80 m`)!
    const ax = sx * 3.8;
    const az = sz * 3.85;
    addStackedPolygon(
      acc,
      ax,
      az,
      10,
      0,
      [
        { y: 0.0, rx: 0.24, rz: 0.24 },
        { y: 0.26, rx: 0.16, rz: 0.16 },
      ],
      () => DESERT_PAVILION_MATERIAL.stone,
      DESERT_PAVILION_MATERIAL.stone,
      DESERT_PAVILION_MATERIAL.metal,
      32,
    );
    addStrut(
      acc,
      pt(c.tx * 0.98, c.ty - 0.28, c.tz * 0.98),
      pt(ax, 0.22, az),
      0.028,
      0.028,
      8,
      DESERT_PAVILION_MATERIAL.metal,
    );
  }

  // Sweeping hyperbolic-paraboloid tensioned oasis shade canopy (`34 x 34` grid -> ~4,750 tris)!
  // Extends forward to `+z` entry awning (`z = -3.45..+4.25 m`, `width = 7.4 m`)!
  addThickCanopyGrid(
    acc,
    34,
    34,
    (u, v) => {
      const s = u * 2 - 1; // -1..+1 across width
      const t = v * 2 - 1; // -1..+1 aft-to-fore (+z awning)
      // Scalloped catenary inward pinch along mid-sides for authentic tensioned fabric silhouette!
      const pinchX = 1 - 0.12 * (1 - t * t);
      const pinchZ = 1 - 0.08 * (1 - s * s);
      const x = s * 3.68 * pinchX;
      const z = (t * 3.82 + 0.35) * pinchZ;
      // Graceful saddle-arch: high at rear corners & central crown, swept shade-dip at flanks & `+z` awning!
      const cornerLift = 0.72 * s * s * t * t;
      const centralDome = 0.56 * (1 - 0.65 * s * s) * (1 - 0.55 * t * t);
      const rearTilt = -0.22 * t;
      const y = 3.92 + cornerLift + centralDome + rearTilt;
      return pt(x, y, z);
    },
    0.075,
    (ix, iz) => {
      // Woven desert accent border stripe around the canopy perimeter & central runner!
      if (ix <= 1 || ix >= 32 || iz <= 1 || iz >= 32) return DESERT_PAVILION_MATERIAL.accent;
      if (ix === 16 || ix === 17 || iz === 29) return DESERT_PAVILION_MATERIAL.trim;
      return DESERT_PAVILION_MATERIAL.primary;
    },
    DESERT_PAVILION_MATERIAL.secondary,
    DESERT_PAVILION_MATERIAL.trim,
  );
}

/** Build the complete Solar-Shaded Nomad Oasis Pavilion model `{ mesh, materials }`. */
export function buildDesertPavilionModel(): DesertPavilionModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addPlinthDeckAndWaterCistern(acc);
  addMastsStaysAndTensionedCanopy(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: DESERT_PAVILION_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildDesertPavilion(): SourceMesh {
  return buildDesertPavilionModel().mesh;
}

export default buildDesertPavilionModel;
