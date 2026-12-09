// Procedural Cliff-Edge Multi-Tiered Pagoda Belvedere generator (`ModelKind = 'ruin'`).
//
// Karst & terraced-garden overlook silhouette: a 6.6 m wide x 11.4 m tall x 7.6 m deep
// multi-tiered timber-and-stone scenic overlook pavilion pairing with `karst-towers-v1` &
// `terraced-garden-v1`:
//   - Heavy stepped octagonal carved stone plinth resting flush on `y = 0.000 m` with a
//     projecting `+z` cantilevered scenic vista deck, stone corbel piers, & timber balustrade
//   - Three progressively tapering octagonal pavilion stories (`y = 0.92..9.65 m`) featuring
//     fluted timber-and-alloy corner colonnades, wrap-around viewing balconies, and sweeping
//     upturned cantilevered pagoda eaves
//   - Crowning translucent `glass` zenith lantern chamber & ornate bronze spire finial reaching
//     exact `y = 11.40 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   scenic vista balcony deck pointing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const PAGODA_BELVEDERE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `PAGODA_BELVEDERE_MATERIALS`. */
export const PAGODA_BELVEDERE_MATERIAL = {
  /** Sweeping pagoda roof slopes, upper story core walls, and timber deck surface. */
  primary: 0,
  /** Recessed under-eave soffits, shadowed inner gallery walls, and corbel recesses. */
  secondary: 1,
  /** Upturned eave ridge finials, bronze zenith spire rings, and vista deck threshold inlay. */
  accent: 2,
  /** Corner column bronze base shoes, roof hip brackets, and zenith lightning finial. */
  metal: 3,
  /** Carved timber eave fascia rafters, balcony balustrades, and fluted column shafts. */
  trim: 4,
  /** Heavy stepped octagonal cliff-anchor stone plinth, vista deck corbels, and stairs. */
  stone: 5,
  /** Glowing translucent zenith lantern chamber glazing and upper belvedere clerestory panes. */
  glass: 6,
} as const;

export type PagodaBelvedereMaterialId =
  (typeof PAGODA_BELVEDERE_MATERIAL)[keyof typeof PAGODA_BELVEDERE_MATERIAL];

/** Nominal bounding dimensions of the Cliff-Edge Pagoda Belvedere (metres). */
export const PAGODA_BELVEDERE_SIZE = {
  widthM: 6.6,
  heightM: 11.4,
  depthM: 7.6,
} as const;

export interface PagodaBelvedereModel {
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
  readonly mat: PagodaBelvedereMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: PagodaBelvedereMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => PagodaBelvedereMaterialId,
  capStartMat: PagodaBelvedereMaterialId,
  capEndMat: PagodaBelvedereMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => PagodaBelvedereMaterialId,
  botMat: PagodaBelvedereMaterialId,
  topMat: PagodaBelvedereMaterialId,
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

/** Emit a closed cyclic revolved ring around the Y axis. */
function addRevolvedRing(
  acc: MeshAcc,
  sectors: number,
  phaseRad: number,
  profile: readonly { r: number; y: number }[],
  matFn: (sectorIdx: number, profIdx: number) => PagodaBelvedereMaterialId,
  creaseDeg = 34,
): void {
  const pLen = profile.length;
  if (sectors < 3 || pLen < 3) return;
  const pts: Vec3[] = [];
  for (let i = 0; i < sectors; i++) {
    const a = phaseRad + (i / sectors) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (const pr of profile) {
      pts.push(pt(ca * pr.r, pr.y, sa * pr.r));
    }
  }

  const tris: TriSpec[] = [];
  for (let i = 0; i < sectors; i++) {
    const inext = (i + 1) % sectors;
    const u0 = i / sectors;
    const u1 = (i + 1) / sectors;
    const row0 = i * pLen;
    const row1 = inext * pLen;
    for (let j = 0; j < pLen; j++) {
      const jnext = (j + 1) % pLen;
      const v0 = j / pLen;
      const v1 = (j + 1) / pLen;
      const a = row0 + j;
      const b = row0 + jnext;
      const c = row1 + jnext;
      const d = row1 + j;
      const mat = matFn(i, j);
      tris.push(
        { a, b, c, uvA: [u0, v0], uvB: [u0, v1], uvC: [u1, v1], mat },
        { a, b: c, c: d, uvA: [u0, v0], uvB: [u1, v1], uvC: [u1, v0], mat },
      );
    }
  }
  emitClosedSolid(acc, pts, tris, creaseDeg);
}

/** Emit a closed strut between two 3D points. */
function addStrut(
  acc: MeshAcc,
  a: Vec3,
  b: Vec3,
  rA: number,
  rB: number,
  sides: number,
  mat: PagodaBelvedereMaterialId,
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
  sideMat: PagodaBelvedereMaterialId,
  topMat: PagodaBelvedereMaterialId = sideMat,
  botMat: PagodaBelvedereMaterialId = sideMat,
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

/** Build the stepped octagonal cliff-anchor stone plinth (`y = 0`) and projecting `+z` vista deck. */
function addPlinthAndVistaDeck(acc: MeshAcc): void {
  // Heavy stepped octagonal stone foundation plinth resting flush on `y = 0.000 m`.
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    Math.PI / 16,
    [
      { y: 0.0, rx: 3.18, rz: 3.18 },
      { y: 0.42, rx: 3.05, rz: 3.05 },
      { y: 0.6, rx: 2.78, rz: 2.78 },
      { y: 0.96, rx: 2.66, rz: 2.66 },
    ],
    (l) => (l === 1 ? PAGODA_BELVEDERE_MATERIAL.trim : PAGODA_BELVEDERE_MATERIAL.stone),
    PAGODA_BELVEDERE_MATERIAL.stone,
    PAGODA_BELVEDERE_MATERIAL.primary,
    30,
  );

  // Projecting `+z` cliff-edge cantilevered scenic vista overlook deck (`z = +2.3..+4.22 m`)!
  // Total depth spans `z = -3.38 m` (rear upturned eave) to `+4.22 m` (vista balcony) = `7.60 m`!
  addBox(
    acc,
    -1.68,
    1.68,
    0.72,
    0.98,
    2.25,
    4.22,
    PAGODA_BELVEDERE_MATERIAL.trim,
    PAGODA_BELVEDERE_MATERIAL.primary,
    PAGODA_BELVEDERE_MATERIAL.secondary,
  );
  // Twin grounded stone corbel support piers under the `+z` vista overlook deck (`min.y = 0.000 m`).
  for (const side of [-1, 1] as const) {
    addClosedLoft(
      acc,
      [
        [
          pt(side * 1.18 - 0.24, 0.0, 2.55),
          pt(side * 1.18 + 0.24, 0.0, 2.55),
          pt(side * 1.18 + 0.24, 0.0, 3.35),
          pt(side * 1.18 - 0.24, 0.0, 3.35),
        ],
        [
          pt(side * 1.18 - 0.28, 0.74, 2.5),
          pt(side * 1.18 + 0.28, 0.74, 2.5),
          pt(side * 1.18 + 0.28, 0.74, 3.98),
          pt(side * 1.18 - 0.28, 0.74, 3.98),
        ],
      ],
      () => PAGODA_BELVEDERE_MATERIAL.stone,
      PAGODA_BELVEDERE_MATERIAL.stone,
      PAGODA_BELVEDERE_MATERIAL.trim,
      26,
    );
  }

  // Timber & bronze balustrade framing the `+z` scenic vista balcony (`y = 0.98..1.92 m`).
  for (const [px, pz] of [
    [-1.56, 2.85],
    [-1.56, 4.08],
    [-0.55, 4.08],
    [0.55, 4.08],
    [1.56, 4.08],
    [1.56, 2.85],
  ] as const) {
    addStackedPolygon(
      acc,
      px,
      pz,
      8,
      0,
      [
        { y: 0.96, rx: 0.09, rz: 0.09 },
        { y: 1.84, rx: 0.075, rz: 0.075 },
        { y: 1.96, rx: 0.1, rz: 0.1 },
      ],
      (l) => (l === 1 ? PAGODA_BELVEDERE_MATERIAL.accent : PAGODA_BELVEDERE_MATERIAL.trim),
      PAGODA_BELVEDERE_MATERIAL.trim,
      PAGODA_BELVEDERE_MATERIAL.accent,
      32,
    );
  }
  // Balustrade top rails along the front & sides of the vista deck.
  addBox(acc, -1.62, 1.62, 1.78, 1.88, 4.01, 4.15, PAGODA_BELVEDERE_MATERIAL.trim);
  for (const side of [-1, 1] as const) {
    addBox(
      acc,
      side * 1.56 - 0.07,
      side * 1.56 + 0.07,
      1.78,
      1.88,
      2.65,
      4.12,
      PAGODA_BELVEDERE_MATERIAL.trim,
    );
  }
}

/** Build the 3 tapering octagonal pagoda tiers with upturned cantilevered eaves & crowning lantern (`y = 11.40 m`). */
function addPagodaTiersAndLanternSpire(acc: MeshAcc): void {
  // Three progressively tapering octagonal pagoda stories!
  const tiers: readonly {
    yBase: number;
    yEave: number;
    rCore: number;
    rCol: number;
    rEave: number;
    eaveRise: number;
  }[] = [
    { yBase: 0.96, yEave: 3.55, rCore: 1.82, rCol: 2.38, rEave: 3.36, eaveRise: 0.92 },
    { yBase: 4.18, yEave: 6.45, rCore: 1.46, rCol: 1.9, rEave: 2.74, eaveRise: 0.78 },
    { yBase: 7.0, yEave: 8.95, rCore: 1.12, rCol: 1.44, rEave: 2.16, eaveRise: 0.68 },
  ];

  for (let t = 0; t < tiers.length; t++) {
    const tr = at(tiers, t);

    // Octagonal inner sanctuary wall core with clerestory `glass` bays on upper stories.
    addStackedPolygon(
      acc,
      0,
      0,
      16,
      Math.PI / 16,
      [
        { y: tr.yBase, rx: tr.rCore, rz: tr.rCore },
        { y: tr.yBase + 0.32, rx: tr.rCore * 0.96, rz: tr.rCore * 0.96 },
        { y: tr.yEave - 0.45, rx: tr.rCore * 0.96, rz: tr.rCore * 0.96 },
        { y: tr.yEave, rx: tr.rCore * 1.04, rz: tr.rCore * 1.04 },
      ],
      (l, s) => {
        if (l === 1 && s % 2 === 1) return PAGODA_BELVEDERE_MATERIAL.glass;
        if (l === 2) return PAGODA_BELVEDERE_MATERIAL.trim;
        return PAGODA_BELVEDERE_MATERIAL.secondary;
      },
      PAGODA_BELVEDERE_MATERIAL.stone,
      PAGODA_BELVEDERE_MATERIAL.secondary,
      32,
    );

    // 8 fluted outer veranda columns + angled bracket struts around each story!
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * TAU + Math.PI / 8;
      const cx = Math.cos(a) * tr.rCol;
      const cz = Math.sin(a) * tr.rCol;
      addStackedPolygon(
        acc,
        cx,
        cz,
        10,
        0,
        [
          { y: tr.yBase, rx: 0.14 - t * 0.015, rz: 0.14 - t * 0.015 },
          { y: tr.yBase + 0.22, rx: 0.11 - t * 0.012, rz: 0.11 - t * 0.012 },
          { y: tr.yEave - 0.16, rx: 0.1 - t * 0.01, rz: 0.1 - t * 0.01 },
          { y: tr.yEave + 0.04, rx: 0.14 - t * 0.012, rz: 0.14 - t * 0.012 },
        ],
        (l) => (l === 0 ? PAGODA_BELVEDERE_MATERIAL.metal : PAGODA_BELVEDERE_MATERIAL.trim),
        PAGODA_BELVEDERE_MATERIAL.stone,
        PAGODA_BELVEDERE_MATERIAL.trim,
        34,
      );

      // Swept bronze/trim corner hip ridge rib curving outward toward each upturned eave corner!
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      addStrut(
        acc,
        pt(ca * tr.rCore * 0.9, tr.yEave + tr.eaveRise + 0.08, sa * tr.rCore * 0.9),
        pt(ca * (tr.rEave + 0.04), tr.yEave + 0.12, sa * (tr.rEave + 0.04)),
        0.045,
        0.055,
        8,
        PAGODA_BELVEDERE_MATERIAL.accent,
      );
    }

    // Wrap-around viewing gallery balustrade ring on stories 2 and 3!
    if (t >= 1) {
      addRevolvedRing(
        acc,
        16,
        Math.PI / 16,
        [
          { r: tr.rCol - 0.08, y: tr.yBase },
          { r: tr.rCol + 0.18, y: tr.yBase },
          { r: tr.rCol + 0.18, y: tr.yBase + 0.62 },
          { r: tr.rCol + 0.06, y: tr.yBase + 0.62 },
          { r: tr.rCol + 0.06, y: tr.yBase + 0.16 },
          { r: tr.rCol - 0.08, y: tr.yBase + 0.16 },
        ],
        (_s, p) => (p === 2 ? PAGODA_BELVEDERE_MATERIAL.accent : PAGODA_BELVEDERE_MATERIAL.trim),
        32,
      );
    }

    // Sweeping upturned octagonal cantilevered pagoda roof eave canopy!
    // Built with 8 dramatic upturned corner flares (`s % 3 === 0`) across 24 perimeter sectors!
    const roofLayers: readonly { yOff: number; rScale: number; flareY: number }[] = [
      { yOff: -0.06, rScale: 0.78, flareY: 0.0 },
      { yOff: -0.14, rScale: 0.96, flareY: 0.16 },
      { yOff: 0.02, rScale: 1.0, flareY: 0.24 },
      { yOff: 0.28, rScale: 0.82, flareY: 0.08 },
      { yOff: tr.eaveRise * 0.65, rScale: 0.62, flareY: 0.02 },
      { yOff: tr.eaveRise, rScale: 0.48, flareY: 0.0 },
    ];
    const roofRings: Vec3[][] = roofLayers.map((rl) => {
      const ring: Vec3[] = [];
      for (let s = 0; s < 24; s++) {
        const a = Math.PI / 8 + (s / 24) * TAU;
        const cornerPeak = s % 3 === 0 ? 1.0 : 0.0;
        const r = tr.rEave * rl.rScale * (1 + 0.04 * cornerPeak);
        const y = tr.yEave + rl.yOff + rl.flareY * cornerPeak;
        ring.push(pt(Math.cos(a) * r, y, Math.sin(a) * r));
      }
      return ring;
    });
    addClosedLoft(
      acc,
      roofRings,
      (r) => {
        if (r === 0) return PAGODA_BELVEDERE_MATERIAL.secondary;
        if (r === 1) return PAGODA_BELVEDERE_MATERIAL.trim;
        if (r === 4) return PAGODA_BELVEDERE_MATERIAL.accent;
        return PAGODA_BELVEDERE_MATERIAL.primary;
      },
      PAGODA_BELVEDERE_MATERIAL.secondary,
      PAGODA_BELVEDERE_MATERIAL.trim,
      36,
    );
  }

  // Crowning translucent `glass` zenith lantern cupola & bronze spire finial reaching exact `y = 11.40 m`!
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    Math.PI / 16,
    [
      { y: 9.55, rx: 0.86, rz: 0.86 },
      { y: 9.75, rx: 0.72, rz: 0.72 },
      { y: 10.28, rx: 0.68, rz: 0.68 },
      { y: 10.42, rx: 0.88, rz: 0.88 },
      { y: 10.72, rx: 0.32, rz: 0.32 },
      { y: 11.02, rx: 0.14, rz: 0.14 },
      { y: PAGODA_BELVEDERE_SIZE.heightM, rx: 0.035, rz: 0.035 },
    ],
    (l, s) => {
      if (l === 1)
        return s % 4 === 0 ? PAGODA_BELVEDERE_MATERIAL.trim : PAGODA_BELVEDERE_MATERIAL.glass;
      if (l === 2 || l === 3) return PAGODA_BELVEDERE_MATERIAL.trim;
      if (l === 4 || l === 5) return PAGODA_BELVEDERE_MATERIAL.accent;
      return PAGODA_BELVEDERE_MATERIAL.metal;
    },
    PAGODA_BELVEDERE_MATERIAL.secondary,
    PAGODA_BELVEDERE_MATERIAL.accent,
    38,
  );
}

/** Build the complete Cliff-Edge Pagoda Belvedere model `{ mesh, materials }`. */
export function buildPagodaBelvedereModel(): PagodaBelvedereModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addPlinthAndVistaDeck(acc);
  addPagodaTiersAndLanternSpire(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: PAGODA_BELVEDERE_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildPagodaBelvedere(): SourceMesh {
  return buildPagodaBelvedereModel().mesh;
}

export default buildPagodaBelvedereModel;
