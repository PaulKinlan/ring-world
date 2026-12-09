// Procedural Geothermal Hot-Spring Bathhouse Pavilion generator (`ModelKind = 'ruin'`).
//
// Volcanic & caldera silhouette: a 7.4 m wide x 5.8 m tall x 8.2 m deep stepped basalt-and-bronze
// hot-spring pavilion pairing with `?flags=geothermal-plumes` & `volcanic-caldera-v1`:
//   - Heavy stepped octagonal basalt masonry terrace resting flush on `y = 0.000 m` with a
//     projecting `+z` ceremonial entrance stairway & approach threshold
//   - Recessed tiered hot-spring mineral basins holding translucent shimmering `glass` thermal water
//   - 4 corner recessed bronze/alloy geothermal steam vent chimneys with louvered exhaust caps
//   - 8 faceted timber-and-alloy colonnade pillars supporting stepped structural lintel beams
//   - Dramatic upturned cantilevered pavilion eaves & tiered upper steam-exhaust lantern cupola
//     rising to exact `y = 5.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   ceremonial entrance stair pointing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names
//   and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const GEOTHERMAL_BATHHOUSE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `GEOTHERMAL_BATHHOUSE_MATERIALS`. */
export const GEOTHERMAL_BATHHOUSE_MATERIAL = {
  /** Cantilevered pavilion roof slopes, timber/alloy pillars, and upper cupola roof. */
  primary: 0,
  /** Recessed under-eave soffits, shadowed basin stone walls, and steam vent interiors. */
  secondary: 1,
  /** Bronze roof ridge finials, cupola lantern band, and entrance threshold inlay. */
  accent: 2,
  /** Corner bronze geothermal steam vent chimneys, tie brackets, and pillar bases. */
  metal: 3,
  /** Upturned eave fascia rafters, basin coping rims, and stair nosing moldings. */
  trim: 4,
  /** Heavy stepped octagonal basalt terrace plinth, terraced basin rims, and entry stairs. */
  stone: 5,
  /** Translucent shimmering mineral hot-spring water pools & cupola clerestory glazing. */
  glass: 6,
} as const;

export type GeothermalBathhouseMaterialId =
  (typeof GEOTHERMAL_BATHHOUSE_MATERIAL)[keyof typeof GEOTHERMAL_BATHHOUSE_MATERIAL];

/** Nominal bounding dimensions of the Geothermal Hot-Spring Bathhouse Pavilion (metres). */
export const GEOTHERMAL_BATHHOUSE_SIZE = {
  widthM: 7.4,
  heightM: 5.8,
  depthM: 8.2,
} as const;

export interface GeothermalBathhouseModel {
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
  readonly mat: GeothermalBathhouseMaterialId;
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

  const emitVertex = (
    pi: number,
    ti: number,
    uv: Vec2,
    mat: GeothermalBathhouseMaterialId,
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
  matFn: (ringIdx: number, segIdx: number) => GeothermalBathhouseMaterialId,
  capStartMat: GeothermalBathhouseMaterialId,
  capEndMat: GeothermalBathhouseMaterialId,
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

/** Emit a closed cyclic revolved ring around the Y axis. */
function addRevolvedRing(
  acc: MeshAcc,
  sectors: number,
  phaseRad: number,
  profile: readonly { r: number; y: number }[],
  matFn: (sectorIdx: number, profIdx: number) => GeothermalBathhouseMaterialId,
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

/** Emit a stacked polygonal prism (vertical loft with closed caps). */
function addStackedPolygon(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  phaseRad: number,
  layers: readonly { y: number; rx: number; rz: number }[],
  sideMatFn: (layerIdx: number, sideIdx: number) => GeothermalBathhouseMaterialId,
  botMat: GeothermalBathhouseMaterialId,
  topMat: GeothermalBathhouseMaterialId,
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
  mat: GeothermalBathhouseMaterialId,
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
  sideMat: GeothermalBathhouseMaterialId,
  topMat: GeothermalBathhouseMaterialId = sideMat,
  botMat: GeothermalBathhouseMaterialId = sideMat,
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

/** Build the stepped basalt masonry terrace (`y = 0`), tiered hot-spring basins, and +z approach steps. */
function addBasaltTerraceAndPools(acc: MeshAcc): void {
  // Heavy stepped octagonal basalt foundation terrace resting flush on `y = 0.000 m`.
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    Math.PI / 16,
    [
      { y: 0.0, rx: 3.68, rz: 3.68 },
      { y: 0.42, rx: 3.55, rz: 3.55 },
      { y: 0.56, rx: 3.22, rz: 3.22 },
      { y: 0.96, rx: 3.12, rz: 3.12 },
    ],
    (l) => (l === 1 ? GEOTHERMAL_BATHHOUSE_MATERIAL.trim : GEOTHERMAL_BATHHOUSE_MATERIAL.stone),
    GEOTHERMAL_BATHHOUSE_MATERIAL.stone,
    GEOTHERMAL_BATHHOUSE_MATERIAL.secondary,
    30,
  );

  // Outer carved basalt basin rim curbing ring (`y = 0.96..1.38 m`) surrounding the hot-spring pool!
  addRevolvedRing(
    acc,
    24,
    0,
    [
      { r: 2.02, y: 0.94 },
      { r: 2.52, y: 0.94 },
      { r: 2.58, y: 1.28 },
      { r: 2.46, y: 1.4 },
      { r: 2.08, y: 1.4 },
      { r: 1.98, y: 1.28 },
    ],
    (_s, p) =>
      p === 3 || p === 4 ? GEOTHERMAL_BATHHOUSE_MATERIAL.trim : GEOTHERMAL_BATHHOUSE_MATERIAL.stone,
    34,
  );

  // Inner terraced circular basalt soaking rim (`y = 0.96..1.58 m`) creating a dramatic 2-tier thermal spring!
  addRevolvedRing(
    acc,
    24,
    0,
    [
      { r: 0.94, y: 0.96 },
      { r: 1.24, y: 0.96 },
      { r: 1.28, y: 1.5 },
      { r: 1.18, y: 1.6 },
      { r: 0.98, y: 1.6 },
      { r: 0.9, y: 1.5 },
    ],
    (_s, p) =>
      p === 3 || p === 4
        ? GEOTHERMAL_BATHHOUSE_MATERIAL.accent
        : GEOTHERMAL_BATHHOUSE_MATERIAL.stone,
    34,
  );

  // Shimmering translucent `glass` thermal mineral water discs nested inside both terraced basins!
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 0.98, rx: 2.06, rz: 2.06 },
      { y: 1.24, rx: 2.06, rz: 2.06 },
    ],
    () => GEOTHERMAL_BATHHOUSE_MATERIAL.glass,
    GEOTHERMAL_BATHHOUSE_MATERIAL.secondary,
    GEOTHERMAL_BATHHOUSE_MATERIAL.glass,
    36,
  );
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 1.24, rx: 0.96, rz: 0.96 },
      { y: 1.48, rx: 0.96, rz: 0.96 },
    ],
    () => GEOTHERMAL_BATHHOUSE_MATERIAL.glass,
    GEOTHERMAL_BATHHOUSE_MATERIAL.secondary,
    GEOTHERMAL_BATHHOUSE_MATERIAL.glass,
    36,
  );

  // Projecting `+z` ceremonial basalt entrance stair flight (`z = +2.85..+4.52 m`, `min.y = 0.000 m`)!
  const steps: readonly { y0: number; y1: number; z0: number; z1: number; hx: number }[] = [
    { y0: 0.0, y1: 0.34, z0: 3.1, z1: 4.52, hx: 1.38 },
    { y0: 0.34, y1: 0.66, z0: 3.0, z1: 4.02, hx: 1.24 },
    { y0: 0.66, y1: 0.98, z0: 2.86, z1: 3.54, hx: 1.12 },
  ];
  for (let i = 0; i < steps.length; i++) {
    const st = at(steps, i);
    addBox(
      acc,
      -st.hx,
      st.hx,
      st.y0,
      st.y1,
      st.z0,
      st.z1,
      GEOTHERMAL_BATHHOUSE_MATERIAL.stone,
      i === 2 ? GEOTHERMAL_BATHHOUSE_MATERIAL.accent : GEOTHERMAL_BATHHOUSE_MATERIAL.trim,
      GEOTHERMAL_BATHHOUSE_MATERIAL.stone,
    );
  }
}

/** Build the 4 bronze geothermal steam vent chimneys, 8 colonnade pillars, and upturned pavilion roof. */
function addVentsColonnadeAndRoof(acc: MeshAcc): void {
  // 4 corner bronze/metal recessed geothermal steam vent chimneys with louvered exhaust hoods!
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * TAU + Math.PI / 4;
    const vx = Math.cos(a) * 2.95;
    const vz = Math.sin(a) * 2.95;
    addStackedPolygon(
      acc,
      vx,
      vz,
      14,
      0,
      [
        { y: 0.94, rx: 0.34, rz: 0.34 },
        { y: 1.35, rx: 0.28, rz: 0.28 },
        { y: 2.25, rx: 0.22, rz: 0.22 },
        { y: 2.48, rx: 0.34, rz: 0.34 },
        { y: 2.66, rx: 0.28, rz: 0.28 },
        { y: 2.84, rx: 0.08, rz: 0.08 },
      ],
      (l) => {
        if (l === 2 || l === 3) return GEOTHERMAL_BATHHOUSE_MATERIAL.accent;
        if (l === 0) return GEOTHERMAL_BATHHOUSE_MATERIAL.stone;
        return GEOTHERMAL_BATHHOUSE_MATERIAL.metal;
      },
      GEOTHERMAL_BATHHOUSE_MATERIAL.stone,
      GEOTHERMAL_BATHHOUSE_MATERIAL.accent,
      36,
    );
  }

  // 8 faceted timber-and-alloy colonnade pillars (`r = 2.74 m`, `y = 0.95..3.52 m`) + brace brackets!
  const pillarCount = 8;
  for (let k = 0; k < pillarCount; k++) {
    const a = (k / pillarCount) * TAU + Math.PI / 8;
    const px = Math.cos(a) * 2.74;
    const pz = Math.sin(a) * 2.74;
    addStackedPolygon(
      acc,
      px,
      pz,
      12,
      0,
      [
        { y: 0.94, rx: 0.24, rz: 0.24 },
        { y: 1.24, rx: 0.18, rz: 0.18 },
        { y: 3.16, rx: 0.15, rz: 0.15 },
        { y: 3.36, rx: 0.22, rz: 0.22 },
        { y: 3.56, rx: 0.26, rz: 0.26 },
      ],
      (l) => {
        if (l === 0 || l === 3) return GEOTHERMAL_BATHHOUSE_MATERIAL.metal;
        if (l === 2) return GEOTHERMAL_BATHHOUSE_MATERIAL.trim;
        return GEOTHERMAL_BATHHOUSE_MATERIAL.primary;
      },
      GEOTHERMAL_BATHHOUSE_MATERIAL.stone,
      GEOTHERMAL_BATHHOUSE_MATERIAL.trim,
      36,
    );

    // Outward angled eave support bracket strut tying each pillar capital to the overhanging roof!
    addStrut(
      acc,
      pt(Math.cos(a) * 2.78, 3.05, Math.sin(a) * 2.78),
      pt(Math.cos(a) * 3.45, 3.68, Math.sin(a) * 3.45),
      0.065,
      0.055,
      10,
      GEOTHERMAL_BATHHOUSE_MATERIAL.metal,
    );
  }

  // Continuous octagonal timber-and-metal architrave beam ring uniting all 8 pillar capitals!
  addRevolvedRing(
    acc,
    16,
    Math.PI / 16,
    [
      { r: 2.52, y: 3.44 },
      { r: 2.94, y: 3.44 },
      { r: 2.94, y: 3.74 },
      { r: 2.52, y: 3.74 },
    ],
    (_s, p) =>
      p === 1 ? GEOTHERMAL_BATHHOUSE_MATERIAL.trim : GEOTHERMAL_BATHHOUSE_MATERIAL.secondary,
    30,
  );

  // Sweeping upturned cantilevered octagonal pavilion roof canopy (`r = 3.74 m`, width `7.40 m`)!
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    Math.PI / 24,
    [
      { y: 3.68, rx: 3.12, rz: 3.12 },
      { y: 3.56, rx: 3.68, rz: 3.68 },
      { y: 3.72, rx: 3.74, rz: 3.74 },
      { y: 3.92, rx: 3.32, rz: 3.32 },
      { y: 4.38, rx: 2.24, rz: 2.24 },
      { y: 4.74, rx: 1.48, rz: 1.48 },
    ],
    (l) => {
      if (l === 0) return GEOTHERMAL_BATHHOUSE_MATERIAL.secondary;
      if (l === 1 || l === 2) return GEOTHERMAL_BATHHOUSE_MATERIAL.trim;
      if (l === 4) return GEOTHERMAL_BATHHOUSE_MATERIAL.accent;
      return GEOTHERMAL_BATHHOUSE_MATERIAL.primary;
    },
    GEOTHERMAL_BATHHOUSE_MATERIAL.secondary,
    GEOTHERMAL_BATHHOUSE_MATERIAL.trim,
    34,
  );

  // 8 radial bronze hip ridge ribs sweeping down the pavilion roof slopes!
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      pt(ca * 1.44, 4.76, sa * 1.44),
      pt(ca * 3.68, 3.74, sa * 3.68),
      0.06,
      0.075,
      8,
      GEOTHERMAL_BATHHOUSE_MATERIAL.trim,
    );
  }

  // Tiered upper steam-exhaust lantern cupola & bronze finial reaching exact `y = 5.80 m`!
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    Math.PI / 16,
    [
      { y: 4.68, rx: 1.24, rz: 1.24 },
      { y: 5.12, rx: 1.18, rz: 1.18 },
      { y: 5.18, rx: 1.48, rz: 1.48 },
      { y: 5.32, rx: 1.42, rz: 1.42 },
      { y: 5.62, rx: 0.42, rz: 0.42 },
      { y: GEOTHERMAL_BATHHOUSE_SIZE.heightM, rx: 0.05, rz: 0.05 },
    ],
    (l) => {
      if (l === 0) return GEOTHERMAL_BATHHOUSE_MATERIAL.glass;
      if (l === 1 || l === 2) return GEOTHERMAL_BATHHOUSE_MATERIAL.trim;
      if (l === 4) return GEOTHERMAL_BATHHOUSE_MATERIAL.accent;
      return GEOTHERMAL_BATHHOUSE_MATERIAL.primary;
    },
    GEOTHERMAL_BATHHOUSE_MATERIAL.secondary,
    GEOTHERMAL_BATHHOUSE_MATERIAL.accent,
    36,
  );
}

/** Build the complete Geothermal Hot-Spring Bathhouse Pavilion model `{ mesh, materials }`. */
export function buildGeothermalBathhouseModel(): GeothermalBathhouseModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addBasaltTerraceAndPools(acc);
  addVentsColonnadeAndRoof(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: GEOTHERMAL_BATHHOUSE_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildGeothermalBathhouse(): SourceMesh {
  return buildGeothermalBathhouseModel().mesh;
}

export default buildGeothermalBathhouseModel;
