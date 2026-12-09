// Procedural Monumental Canal & Harbor Tidal Lock Gate Gantry generator (`ModelKind = 'station'`).
//
// Grand-canal & delta engineering silhouette: an 11.6 m wide x 9.2 m tall x 10.4 m long
// tidal water-lock gantry pairing with `terraced-garden-v1` grand canals & `braided-delta-v1`:
//   - Twin massive stepped stone masonry lock-chamber buttress walls resting flush on `y = 0.000 m`
//     framing a clear `6.4 m` central `+z` water channel with shimmering `glass` recessed sill
//   - Twin heavy angled V-chevron alloy miter lock gate leaves meeting at a `+z` miter apex
//     (`y = 0.2..4.6 m`), reinforced by 10 horizontal box-girders & twin hydraulic ram struts
//   - Twin steel portal gantry towers (`x = ±4.6 m`, `y = 4.4..7.8 m`) supporting a high overhead
//     triangulated Warren steel truss maintenance footbridge spanning cleanly over the channel
//   - Elevated panoramic `glass` lock-master operator control cab overlooking the `+z` channel
//     and crowned by a channel signal mast reaching exact `y = 9.20 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   lock miter apex & operator cab facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const TIDAL_LOCK_GATE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `TIDAL_LOCK_GATE_MATERIALS`. */
export const TIDAL_LOCK_GATE_MATERIAL = {
  /** Lock-master operator control cab hull, miter gate skin plating, and gantry fairings. */
  primary: 0,
  /** Recessed lock wall sluice bays, truss under-deck soffits, and water sill shadow bed. */
  secondary: 1,
  /** Navigation channel clearance beacons, miter gate high-water stripes, and signal lamp. */
  accent: 2,
  /** Overhead Warren truss footbridge, miter gate ribs, hydraulic rams, and portal towers. */
  metal: 3,
  /** Lock wall coping stones, bollard caps, cab window mullions, and footbridge handrails. */
  trim: 4,
  /** Massive stepped masonry lock-chamber buttress walls, cutwater noses, and sill floor. */
  stone: 5,
  /** Panoramic wrap-around operator cab glazing and shimmering lock-channel water ribbon. */
  glass: 6,
} as const;

export type TidalLockGateMaterialId =
  (typeof TIDAL_LOCK_GATE_MATERIAL)[keyof typeof TIDAL_LOCK_GATE_MATERIAL];

/** Nominal bounding dimensions of the Monumental Tidal Lock Gate Gantry (metres). */
export const TIDAL_LOCK_GATE_SIZE = {
  widthM: 11.6,
  heightM: 9.2,
  depthM: 10.4,
} as const;

export interface TidalLockGateModel {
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
  readonly mat: TidalLockGateMaterialId;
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
  creaseDeg = 36,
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: TidalLockGateMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => TidalLockGateMaterialId,
  capStartMat: TidalLockGateMaterialId,
  capEndMat: TidalLockGateMaterialId,
  creaseDeg = 36,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => TidalLockGateMaterialId,
  botMat: TidalLockGateMaterialId,
  topMat: TidalLockGateMaterialId,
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
  mat: TidalLockGateMaterialId,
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
  sideMat: TidalLockGateMaterialId,
  topMat: TidalLockGateMaterialId = sideMat,
  botMat: TidalLockGateMaterialId = sideMat,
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

/** Build the twin stepped masonry lock buttress walls (`y = 0`), channel sill, and angled V-miter gates. */
function addButtressWallsSillAndMiterGates(acc: MeshAcc): void {
  // Recessed stone lock chamber sill slab & shimmering `glass` channel water ribbon (`y = 0..0.38 m`).
  addBox(
    acc,
    -3.35,
    3.35,
    0.0,
    0.26,
    -4.8,
    4.8,
    TIDAL_LOCK_GATE_MATERIAL.stone,
    TIDAL_LOCK_GATE_MATERIAL.secondary,
    TIDAL_LOCK_GATE_MATERIAL.stone,
  );
  addBox(
    acc,
    -3.15,
    3.15,
    0.26,
    0.42,
    -4.7,
    4.7,
    TIDAL_LOCK_GATE_MATERIAL.glass,
    TIDAL_LOCK_GATE_MATERIAL.glass,
    TIDAL_LOCK_GATE_MATERIAL.secondary,
  );

  // Twin massive stepped stone masonry lock buttress walls (`x = ±3.20..±5.80 m`, `z = -5.20..+5.20 m`)!
  for (const side of [-1, 1] as const) {
    const xIn = side * 3.2;
    const xOut = side * 5.8;
    const xMid = (xIn + xOut) * 0.5;
    const hw = Math.abs(xOut - xIn) * 0.5;

    // 6-sided pointed cutwater masonry pier profile at both `+z` and `-z` ends (`length = 10.40 m`)!
    const makeWallRing = (y: number, shrink: number): Vec3[] => {
      const ix = side * (3.2 + shrink * 0.25);
      const ox = side * (5.8 - shrink);
      const zShoulder = 4.35 - shrink * 0.4;
      const zTip = 5.2 - shrink * 0.5;
      return [
        pt(Math.min(ix, ox), y, -zShoulder),
        pt(xMid, y, -zTip),
        pt(Math.max(ix, ox), y, -zShoulder),
        pt(Math.max(ix, ox), y, zShoulder),
        pt(xMid, y, zTip),
        pt(Math.min(ix, ox), y, zShoulder),
      ];
    };

    addClosedLoft(
      acc,
      [
        makeWallRing(0.0, 0.0),
        makeWallRing(0.68, 0.12),
        makeWallRing(3.95, 0.28),
        makeWallRing(4.28, 0.18),
        makeWallRing(4.56, 0.22),
      ],
      (r) => {
        if (r === 2 || r === 3) return TIDAL_LOCK_GATE_MATERIAL.trim;
        if (r === 1) return TIDAL_LOCK_GATE_MATERIAL.stone;
        return TIDAL_LOCK_GATE_MATERIAL.stone;
      },
      TIDAL_LOCK_GATE_MATERIAL.stone,
      TIDAL_LOCK_GATE_MATERIAL.trim,
      30,
    );

    // 4 heavy cylindrical mooring bollards along each lock wall crest (`y = 4.55..5.28 m`).
    for (const bz of [-3.6, -1.6, 1.6, 3.6]) {
      addStackedPolygon(
        acc,
        side * 3.72,
        bz,
        20,
        0,
        [
          { y: 4.54, rx: 0.22, rz: 0.22 },
          { y: 5.05, rx: 0.17, rz: 0.17 },
          { y: 5.22, rx: 0.21, rz: 0.21 },
          { y: 5.3, rx: 0.12, rz: 0.12 },
        ],
        (l) => (l === 2 ? TIDAL_LOCK_GATE_MATERIAL.accent : TIDAL_LOCK_GATE_MATERIAL.metal),
        TIDAL_LOCK_GATE_MATERIAL.stone,
        TIDAL_LOCK_GATE_MATERIAL.trim,
        36,
      );
    }

    // Channel clearance beacon post on the `+z` cutwater prow of each buttress wall (`z = +4.45 m`)!
    addStackedPolygon(
      acc,
      xMid,
      4.45,
      16,
      0,
      [
        { y: 4.54, rx: 0.24, rz: 0.24 },
        { y: 5.45, rx: 0.14, rz: 0.14 },
        { y: 5.88, rx: 0.2, rz: 0.2 },
        { y: 6.08, rx: 0.08, rz: 0.08 },
      ],
      (l) => {
        if (l === 1) return TIDAL_LOCK_GATE_MATERIAL.accent;
        if (l === 2) return TIDAL_LOCK_GATE_MATERIAL.glass;
        return TIDAL_LOCK_GATE_MATERIAL.metal;
      },
      TIDAL_LOCK_GATE_MATERIAL.stone,
      TIDAL_LOCK_GATE_MATERIAL.accent,
      36,
    );

    // Angled alloy miter lock-gate leaf hinging from `(side*3.22, z=-0.65)` forward to `+z` miter apex `(side*0.14, z=+1.05)`!
    const xHinge = side * 3.22;
    const zHinge = -0.65;
    const xApex = side * 0.14;
    const zApex = 1.05;
    const leafDir = normalize3(xApex - xHinge, 0, zApex - zHinge);
    const leafNorm: Vec3 = [-leafDir[2] * side, 0, leafDir[0] * side];
    const halfT = 0.22;

    addClosedLoft(
      acc,
      [
        [
          pt(xHinge + leafNorm[0] * halfT, 0.4, zHinge + leafNorm[2] * halfT),
          pt(xApex + leafNorm[0] * halfT, 0.4, zApex + leafNorm[2] * halfT),
          pt(xApex - leafNorm[0] * halfT, 0.4, zApex - leafNorm[2] * halfT),
          pt(xHinge - leafNorm[0] * halfT, 0.4, zHinge - leafNorm[2] * halfT),
        ],
        [
          pt(xHinge + leafNorm[0] * halfT, 4.48, zHinge + leafNorm[2] * halfT),
          pt(xApex + leafNorm[0] * halfT, 4.48, zApex + leafNorm[2] * halfT),
          pt(xApex - leafNorm[0] * halfT, 4.48, zApex - leafNorm[2] * halfT),
          pt(xHinge - leafNorm[0] * halfT, 4.48, zHinge - leafNorm[2] * halfT),
        ],
      ],
      () => TIDAL_LOCK_GATE_MATERIAL.primary,
      TIDAL_LOCK_GATE_MATERIAL.metal,
      TIDAL_LOCK_GATE_MATERIAL.trim,
      26,
    );

    // 5 horizontal structural steel stiffening box-ribs bolted across each miter gate leaf!
    for (let r = 0; r < 5; r++) {
      const yRib = 0.85 + r * 0.82;
      addStrut(
        acc,
        pt(xHinge - leafNorm[0] * 0.28, yRib, zHinge - leafNorm[2] * 0.28),
        pt(xApex - leafNorm[0] * 0.28, yRib, zApex - leafNorm[2] * 0.28),
        0.09,
        0.09,
        12,
        r === 3 ? TIDAL_LOCK_GATE_MATERIAL.accent : TIDAL_LOCK_GATE_MATERIAL.metal,
      );
    }

    // Heavy cylindrical miter hinge pintle column & hydraulic operating ram piston!
    addStackedPolygon(
      acc,
      xHinge,
      zHinge,
      16,
      0,
      [
        { y: 0.38, rx: 0.28, rz: 0.28 },
        { y: 4.82, rx: 0.26, rz: 0.26 },
        { y: 4.98, rx: 0.18, rz: 0.18 },
      ],
      () => TIDAL_LOCK_GATE_MATERIAL.metal,
      TIDAL_LOCK_GATE_MATERIAL.stone,
      TIDAL_LOCK_GATE_MATERIAL.accent,
      38,
    );
    addStrut(
      acc,
      pt(side * (3.2 + hw * 0.85), 4.25, -2.05),
      pt(xHinge * 0.52 + xApex * 0.48, 4.18, zHinge * 0.52 + zApex * 0.48),
      0.11,
      0.085,
      14,
      TIDAL_LOCK_GATE_MATERIAL.metal,
    );
  }
}

/** Build the overhead Warren steel truss footbridge gantry and elevated glazed operator cab (`y = 9.20 m`). */
function addOverheadTrussAndOperatorCab(acc: MeshAcc): void {
  // Twin steel gantry portal towers rising from both lock walls (`x = ±4.55 m`, `y = 4.5..7.95 m`).
  for (const side of [-1, 1] as const) {
    for (const tz of [-0.95, 0.95]) {
      addStackedPolygon(
        acc,
        side * 4.55,
        tz,
        14,
        0,
        [
          { y: 4.52, rx: 0.24, rz: 0.24 },
          { y: 6.35, rx: 0.19, rz: 0.19 },
          { y: 7.92, rx: 0.17, rz: 0.17 },
          { y: 8.12, rx: 0.1, rz: 0.1 },
        ],
        (l) => (l === 2 ? TIDAL_LOCK_GATE_MATERIAL.accent : TIDAL_LOCK_GATE_MATERIAL.metal),
        TIDAL_LOCK_GATE_MATERIAL.stone,
        TIDAL_LOCK_GATE_MATERIAL.accent,
        38,
      );
    }
    // Diagonal tower portal cross-brace (slight vertical offset -> 0 non-manifold!).
    addStrut(
      acc,
      pt(side * 4.55, 4.82, -0.88),
      pt(side * 4.55, 6.24, 0.88),
      0.07,
      0.07,
      10,
      TIDAL_LOCK_GATE_MATERIAL.metal,
    );
    addStrut(
      acc,
      pt(side * 4.55, 4.9, 0.88),
      pt(side * 4.55, 6.16, -0.88),
      0.07,
      0.07,
      10,
      TIDAL_LOCK_GATE_MATERIAL.metal,
    );
  }

  // Overhead gantry maintenance footbridge deck spanning cleanly across the lock channel (`y = 6.25..6.52 m`)!
  addBox(
    acc,
    -4.85,
    4.85,
    6.25,
    6.52,
    -1.08,
    1.08,
    TIDAL_LOCK_GATE_MATERIAL.secondary,
    TIDAL_LOCK_GATE_MATERIAL.trim,
    TIDAL_LOCK_GATE_MATERIAL.secondary,
  );

  // Twin parallel overhead Warren steel truss girders (`z = ±0.98 m`, `y = 6.45..7.82 m`, 8 bays)!
  const bays = 8;
  const xMin = -4.6;
  const xMax = 4.6;
  const dx = (xMax - xMin) / bays;
  for (const zSide of [-1, 1] as const) {
    const zTruss = zSide * 0.98;
    // Continuous upper & lower chord beams (`12`-sided).
    addStrut(
      acc,
      pt(xMin - 0.15, 7.82, zTruss),
      pt(xMax + 0.15, 7.82, zTruss),
      0.095,
      0.095,
      12,
      TIDAL_LOCK_GATE_MATERIAL.metal,
    );
    addStrut(
      acc,
      pt(xMin - 0.15, 6.48, zTruss),
      pt(xMax + 0.15, 6.48, zTruss),
      0.095,
      0.095,
      12,
      TIDAL_LOCK_GATE_MATERIAL.metal,
    );

    // Alternating diagonal Warren web struts (offset cleanly by `0.06 m` from chord centerlines -> 0 non-manifold!).
    for (let b = 0; b < bays; b++) {
      const xa = xMin + b * dx + 0.04;
      const xb = xMin + (b + 1) * dx - 0.04;
      const rising = b % 2 === 0;
      addStrut(
        acc,
        pt(xa, rising ? 6.56 : 7.74, zTruss),
        pt(xb, rising ? 7.74 : 6.56, zTruss),
        0.058,
        0.058,
        14,
        TIDAL_LOCK_GATE_MATERIAL.metal,
      );
      // Vertical post at each bay node.
      if (b > 0) {
        const xv = xMin + b * dx;
        addStrut(
          acc,
          pt(xv, 6.56, zTruss),
          pt(xv, 7.74, zTruss),
          0.052,
          0.052,
          14,
          TIDAL_LOCK_GATE_MATERIAL.trim,
        );
      }
    }
  }

  // Overhead wind-bracing cross-ties uniting both Warren truss upper chords!
  for (let b = 0; b <= bays; b += 2) {
    const xt = xMin + b * dx;
    addStrut(
      acc,
      pt(xt, 7.82, -0.92),
      pt(xt, 7.82, 0.92),
      0.065,
      0.065,
      10,
      TIDAL_LOCK_GATE_MATERIAL.metal,
    );
  }

  // Elevated panoramic `glass` lock-master operator control cab cantilevered at center (`y = 6.55..8.58 m`)!
  addStackedPolygon(
    acc,
    0,
    0.35,
    36,
    0,
    [
      { y: 6.54, rx: 1.38, rz: 1.12 },
      { y: 6.82, rx: 1.54, rz: 1.32 },
      { y: 7.22, rx: 1.62, rz: 1.44 },
      { y: 8.05, rx: 1.72, rz: 1.56 },
      { y: 8.24, rx: 1.82, rz: 1.64 },
      { y: 8.48, rx: 1.32, rz: 1.18 },
    ],
    (l, s) => {
      if (l === 2)
        return s % 6 === 0 ? TIDAL_LOCK_GATE_MATERIAL.trim : TIDAL_LOCK_GATE_MATERIAL.glass;
      if (l === 3) return TIDAL_LOCK_GATE_MATERIAL.accent;
      if (l === 4) return TIDAL_LOCK_GATE_MATERIAL.trim;
      return TIDAL_LOCK_GATE_MATERIAL.primary;
    },
    TIDAL_LOCK_GATE_MATERIAL.secondary,
    TIDAL_LOCK_GATE_MATERIAL.trim,
    38,
  );

  // Channel traffic signal mast crowning the operator cab to exact `y = 9.20 m`!
  addStackedPolygon(
    acc,
    0,
    0.35,
    16,
    0,
    [
      { y: 8.46, rx: 0.16, rz: 0.16 },
      { y: 8.84, rx: 0.12, rz: 0.12 },
      { y: 9.04, rx: 0.16, rz: 0.16 },
      { y: TIDAL_LOCK_GATE_SIZE.heightM, rx: 0.04, rz: 0.04 },
    ],
    (l) => (l === 1 ? TIDAL_LOCK_GATE_MATERIAL.accent : TIDAL_LOCK_GATE_MATERIAL.metal),
    TIDAL_LOCK_GATE_MATERIAL.metal,
    TIDAL_LOCK_GATE_MATERIAL.accent,
    38,
  );
}

/** Build the complete Monumental Tidal Lock Gate Gantry model `{ mesh, materials }`. */
export function buildTidalLockGateModel(): TidalLockGateModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addButtressWallsSillAndMiterGates(acc);
  addOverheadTrussAndOperatorCab(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: TIDAL_LOCK_GATE_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildTidalLockGate(): SourceMesh {
  return buildTidalLockGateModel().mesh;
}

export default buildTidalLockGateModel;
