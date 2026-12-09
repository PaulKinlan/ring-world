// Procedural Coastal Harbor Jetty Pier & Mooring Crane generator (`ModelKind = 'station'`).
//
// Maritime harbor silhouette: a 5.2 m wide x 4.6 m tall x 14.0 m long coastal jetty pier &
// mooring crane pairing with `hydro-skiff`, `lighthouse-spire`, and `?flags=sea-traffic`:
//   - Heavy stepped stone quay abutment at -z (`z = -7.0..-3.8 m`) resting flush on y = 0
//   - 14 cylindrical timber/composite jetty pilings grounded flush on y = 0 with diagonal
//     under-deck cross-bracing struts
//   - Planked jetty deck extending boldly seaward to +z (`z = +7.00 m`) with continuous rub
//     curbs, 6 heavy metal T-shaped mooring cleats, and twin approach fenders
//   - Swept cantilevered harbor crane davit rising to y = 4.60 m with crane hoist collar &
//     boom stay struts
//   - Seaward +z pierhead navigation beacon post with faceted glass harbor lantern
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   seaward pierhead approach pointing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names
//   and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const HARBOR_PIER_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `HARBOR_PIER_MATERIALS`. */
export const HARBOR_PIER_MATERIAL = {
  /** Planked timber/composite jetty deck surface and crane arm fairing. */
  primary: 0,
  /** Under-deck stringer beams, quay wall shadow bays, and fender pads. */
  secondary: 1,
  /** Pierhead approach stripe, crane warning collar, and lantern finial. */
  accent: 2,
  /** Harbor crane davit boom, hoist block, 6 mooring cleats, and cross-braces. */
  metal: 3,
  /** Timber pilings, edge rub-curbs, bollard caps, and lantern storm hood. */
  trim: 4,
  /** Heavy stepped stone quay abutment wall and pierhead base plinth. */
  stone: 5,
  /** Seaward pierhead navigation beacon lantern crystal chamber. */
  glass: 6,
} as const;

export type HarborPierMaterialId = (typeof HARBOR_PIER_MATERIAL)[keyof typeof HARBOR_PIER_MATERIAL];

/** Nominal bounding dimensions of the Coastal Harbor Jetty Pier (metres). */
export const HARBOR_PIER_SIZE = {
  widthM: 5.2,
  heightM: 4.6,
  lengthM: 14.0,
} as const;

export interface HarborPierModel {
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
  readonly mat: HarborPierMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: HarborPierMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => HarborPierMaterialId,
  capStartMat: HarborPierMaterialId,
  capEndMat: HarborPierMaterialId,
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

/** Emit a closed swept beam along a 3D spine. */
function addSweptBeam(
  acc: MeshAcc,
  spine: readonly { pos: Vec3; rx: number; ry: number }[],
  sides: number,
  matFn: (ringIdx: number, segIdx: number) => HarborPierMaterialId,
  capMat: HarborPierMaterialId,
  creaseDeg = 38,
): void {
  if (spine.length < 2) return;
  const rings: Vec3[][] = [];
  let prevUp: Vec3 = [0, 1, 0];
  for (let i = 0; i < spine.length; i++) {
    const cur = at(spine, i);
    const pPrev = at(spine, Math.max(0, i - 1)).pos;
    const pNext = at(spine, Math.min(spine.length - 1, i + 1)).pos;
    const tangent = normalize3(pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2]);
    let ref: Vec3 = prevUp;
    if (Math.abs(tangent[0] * ref[0] + tangent[1] * ref[1] + tangent[2] * ref[2]) > 0.94) {
      ref = Math.abs(tangent[0]) < 0.8 ? [1, 0, 0] : [0, 0, 1];
    }
    const rightRaw = cross3(tangent, ref);
    const right = normalize3(rightRaw[0], rightRaw[1], rightRaw[2]);
    const upRaw = cross3(right, tangent);
    const up = normalize3(upRaw[0], upRaw[1], upRaw[2]);
    prevUp = up;

    const ring: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * TAU;
      const ca = Math.cos(a) * cur.rx;
      const sa = Math.sin(a) * cur.ry;
      ring.push(
        pt(
          cur.pos[0] + right[0] * ca + up[0] * sa,
          cur.pos[1] + right[1] * ca + up[1] * sa,
          cur.pos[2] + right[2] * ca + up[2] * sa,
        ),
      );
    }
    rings.push(ring);
  }
  addClosedLoft(acc, rings, matFn, capMat, capMat, creaseDeg);
}

/** Emit a stacked polygonal prism (vertical loft with closed caps). */
function addStackedPolygon(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  phaseRad: number,
  layers: readonly { y: number; rx: number; rz: number }[],
  sideMatFn: (layerIdx: number, sideIdx: number) => HarborPierMaterialId,
  botMat: HarborPierMaterialId,
  topMat: HarborPierMaterialId,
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
  mat: HarborPierMaterialId,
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
  sideMat: HarborPierMaterialId,
  topMat: HarborPierMaterialId = sideMat,
  botMat: HarborPierMaterialId = sideMat,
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

/** Build the stepped stone quay abutment (-z), timber pilings, cross-braces, and planked jetty deck (+z). */
function addQuayPilingsAndDeck(acc: MeshAcc): void {
  // Heavy stepped stone quay abutment at -z (`z = -7.00..-3.85 m`, `width = 5.20 m`) flush on y = 0.
  addClosedLoft(
    acc,
    [
      [pt(-2.6, 0.0, -7.0), pt(2.6, 0.0, -7.0), pt(2.6, 0.0, -3.85), pt(-2.6, 0.0, -3.85)],
      [pt(-2.5, 0.72, -6.92), pt(2.5, 0.72, -6.92), pt(2.5, 0.72, -3.95), pt(-2.5, 0.72, -3.95)],
      [pt(-2.4, 1.32, -6.84), pt(2.4, 1.32, -6.84), pt(2.4, 1.32, -4.05), pt(-2.4, 1.32, -4.05)],
    ],
    (r) => (r === 1 ? HARBOR_PIER_MATERIAL.trim : HARBOR_PIER_MATERIAL.stone),
    HARBOR_PIER_MATERIAL.stone,
    HARBOR_PIER_MATERIAL.stone,
    28,
  );

  // 14 cylindrical timber pilings grounded flush on y = 0.000 m + diagonal cross-braces!
  const pilingZ = [-2.8, -1.2, 0.4, 2.0, 3.6, 5.2, 6.55];
  for (let i = 0; i < pilingZ.length; i++) {
    const pz = at(pilingZ, i);
    const isPierhead = i === pilingZ.length - 1;
    for (const side of [-1, 1] as const) {
      const px = side * 1.98;
      // Sturdy 20-sided timber piling with stone collar base and beveled bollard cap above deck.
      addStackedPolygon(
        acc,
        px,
        pz,
        20,
        0,
        [
          { y: 0.0, rx: 0.25, rz: 0.25 },
          { y: 0.35, rx: 0.21, rz: 0.21 },
          { y: 1.34, rx: 0.19, rz: 0.19 },
          { y: isPierhead ? 2.1 : 1.78, rx: 0.19, rz: 0.19 },
          { y: isPierhead ? 2.22 : 1.88, rx: 0.12, rz: 0.12 },
        ],
        (l) => {
          if (l === 0) return HARBOR_PIER_MATERIAL.stone;
          if (l === 3) return isPierhead ? HARBOR_PIER_MATERIAL.accent : HARBOR_PIER_MATERIAL.metal;
          return HARBOR_PIER_MATERIAL.trim;
        },
        HARBOR_PIER_MATERIAL.stone,
        HARBOR_PIER_MATERIAL.metal,
        38,
      );
    }

    // Transverse timber cross-head beam & diagonal X-braces between each pair of pilings.
    addBox(acc, -2.08, 2.08, 0.86, 1.08, pz - 0.14, pz + 0.14, HARBOR_PIER_MATERIAL.secondary);
    addStrut(
      acc,
      pt(-1.82, 0.24, pz),
      pt(1.82, 0.96, pz),
      0.06,
      0.06,
      10,
      HARBOR_PIER_MATERIAL.metal,
    );
    addStrut(
      acc,
      pt(1.82, 0.24, pz),
      pt(-1.82, 0.96, pz),
      0.06,
      0.06,
      10,
      HARBOR_PIER_MATERIAL.metal,
    );
  }

  // Planked timber/composite jetty deck extending cleanly from quay (-4.1 m) to seaward pierhead (+7.00 m).
  const numPlanks = 22;
  const zStart = -4.1;
  const zEnd = 7.0;
  const stepZ = (zEnd - zStart) / numPlanks;
  for (let p = 0; p < numPlanks; p++) {
    const z0 = zStart + p * stepZ + 0.02;
    const z1 = zStart + (p + 1) * stepZ - 0.02;
    const isSeawardTip = p >= numPlanks - 2;
    addBox(
      acc,
      -2.25,
      2.25,
      1.08,
      1.34,
      z0,
      z1,
      HARBOR_PIER_MATERIAL.secondary,
      isSeawardTip
        ? HARBOR_PIER_MATERIAL.accent
        : p % 2 === 0
          ? HARBOR_PIER_MATERIAL.primary
          : HARBOR_PIER_MATERIAL.trim,
      HARBOR_PIER_MATERIAL.secondary,
    );
  }

  // Continuous side rub-curb beams & 6 heavy metal T-shaped mooring cleats along both flanks.
  for (const side of [-1, 1] as const) {
    const xCurb = side * 2.16;
    addBox(acc, xCurb - 0.12, xCurb + 0.12, 1.32, 1.48, -4.05, 6.92, HARBOR_PIER_MATERIAL.trim);
    for (const cz of [-1.95, 1.2, 4.4]) {
      // Mooring cleat stem + horizontal horn bar.
      addStackedPolygon(
        acc,
        side * 2.14,
        cz,
        16,
        0,
        [
          { y: 1.46, rx: 0.13, rz: 0.13 },
          { y: 1.56, rx: 0.1, rz: 0.1 },
          { y: 1.66, rx: 0.085, rz: 0.085 },
        ],
        () => HARBOR_PIER_MATERIAL.metal,
        HARBOR_PIER_MATERIAL.metal,
        HARBOR_PIER_MATERIAL.metal,
        36,
      );
      addStrut(
        acc,
        pt(side * 2.14, 1.65, cz - 0.28),
        pt(side * 2.14, 1.65, cz + 0.28),
        0.048,
        0.048,
        12,
        HARBOR_PIER_MATERIAL.metal,
      );
    }
  }
}

/** Build the cantilevered harbor mooring crane davit (`y = 4.60 m`) and seaward +z glass beacon lantern. */
function addCraneDavitAndPierheadBeacon(acc: MeshAcc): void {
  // Heavy circular metal slewing pedestal for the harbor cargo/craft davit crane (`z = +2.85 m`).
  const cz = 2.85;
  addStackedPolygon(
    acc,
    0,
    cz,
    28,
    0,
    [
      { y: 1.32, rx: 0.68, rz: 0.68 },
      { y: 1.62, rx: 0.56, rz: 0.56 },
      { y: 2.02, rx: 0.44, rz: 0.44 },
      { y: 2.25, rx: 0.48, rz: 0.48 },
    ],
    (l) => (l === 2 ? HARBOR_PIER_MATERIAL.accent : HARBOR_PIER_MATERIAL.metal),
    HARBOR_PIER_MATERIAL.stone,
    HARBOR_PIER_MATERIAL.metal,
    38,
  );

  // Swept curved harbor crane davit boom arching forward toward the +z seaward slipway (`y = 4.60 m`!).
  addSweptBeam(
    acc,
    [
      { pos: pt(0, 2.12, cz), rx: 0.22, ry: 0.24 },
      { pos: pt(0, 2.58, cz + 0.06), rx: 0.21, ry: 0.225 },
      { pos: pt(0, 3.05, cz + 0.18), rx: 0.19, ry: 0.21 },
      { pos: pt(0, 3.52, cz + 0.4), rx: 0.175, ry: 0.195 },
      { pos: pt(0, 3.92, cz + 0.68), rx: 0.16, ry: 0.18 },
      { pos: pt(0, 4.24, cz + 1.02), rx: 0.145, ry: 0.16 },
      { pos: pt(0, 4.44, cz + 1.36), rx: 0.13, ry: 0.14 },
      { pos: pt(0, 4.49, cz + 1.72), rx: 0.12, ry: 0.13 },
      { pos: pt(0, 4.48, cz + 2.08), rx: 0.11, ry: 0.12 },
    ],
    16,
    (r) => (r === 4 || r === 5 ? HARBOR_PIER_MATERIAL.accent : HARBOR_PIER_MATERIAL.metal),
    HARBOR_PIER_MATERIAL.trim,
    40,
  );

  // Crane hoist pulley block & suspended mooring hook collar hanging beneath the davit tip.
  addStackedPolygon(
    acc,
    0,
    cz + 1.98,
    16,
    0,
    [
      { y: 3.72, rx: 0.06, rz: 0.06 },
      { y: 3.92, rx: 0.15, rz: 0.15 },
      { y: 4.18, rx: 0.15, rz: 0.15 },
      { y: 4.4, rx: 0.05, rz: 0.05 },
    ],
    (l) => (l === 1 ? HARBOR_PIER_MATERIAL.accent : HARBOR_PIER_MATERIAL.metal),
    HARBOR_PIER_MATERIAL.metal,
    HARBOR_PIER_MATERIAL.metal,
    36,
  );

  // Twin rear counter-stay struts bracing the crane mast cleanly to the jetty deck.
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      pt(side * 0.18, 3.45, cz + 0.32),
      pt(side * 1.15, 1.38, cz - 0.95),
      0.065,
      0.075,
      12,
      HARBOR_PIER_MATERIAL.metal,
    );
  }

  // Seaward +z pierhead harbor beacon post with faceted glass lantern chamber (`z = +6.55 m`).
  addStackedPolygon(
    acc,
    0,
    6.55,
    24,
    0,
    [
      { y: 1.32, rx: 0.36, rz: 0.36 },
      { y: 2.15, rx: 0.24, rz: 0.24 },
      { y: 2.48, rx: 0.34, rz: 0.34 },
      { y: 3.08, rx: 0.34, rz: 0.34 },
      { y: 3.24, rx: 0.42, rz: 0.42 },
      { y: 3.48, rx: 0.18, rz: 0.18 },
      { y: 3.75, rx: 0.04, rz: 0.04 },
    ],
    (l) => {
      if (l === 2) return HARBOR_PIER_MATERIAL.glass;
      if (l === 3 || l === 4) return HARBOR_PIER_MATERIAL.trim;
      if (l === 5) return HARBOR_PIER_MATERIAL.accent;
      return HARBOR_PIER_MATERIAL.metal;
    },
    HARBOR_PIER_MATERIAL.stone,
    HARBOR_PIER_MATERIAL.accent,
    38,
  );

  // 4 vertical metal guard cage bars framing the seaward harbor beacon glass.
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * TAU + Math.PI / 4;
    const gx = Math.cos(a) * 0.36;
    const gz = 6.55 + Math.sin(a) * 0.36;
    addStrut(acc, pt(gx, 2.45, gz), pt(gx, 3.22, gz), 0.028, 0.028, 8, HARBOR_PIER_MATERIAL.metal);
  }
}

/** Build the complete Coastal Harbor Jetty Pier model `{ mesh, materials }`. */
export function buildHarborPierModel(): HarborPierModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addQuayPilingsAndDeck(acc);
  addCraneDavitAndPierheadBeacon(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: HARBOR_PIER_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildHarborPier(): SourceMesh {
  return buildHarborPierModel().mesh;
}

export default buildHarborPierModel;
