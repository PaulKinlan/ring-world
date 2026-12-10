// Procedural Stepped Sandstone Solar-Alignment Sanctuary generator (`ModelKind = 'ruin'`).
//
// Stratified desert-mesa landmark silhouette pairing with `mesa-buttes-v1`: a ~9.4 m wide x
// 8.6 m tall x 10.6 m deep sandstone solar temple grounded flush on `y = 0.000 m`:
//   - Three-tier stepped sandstone ziggurat terrace foundation (`y = 0..2.10 m`) with recessed
//     stratified stringcourses and a broad `+z` ceremonial approach staircase rising to a
//     cantilevered `+z` solar altar terrace
//   - Twin monumental battered sandstone pylons (`x = ±2.55 m`, `y = 0..7.25 m`) with bronze
//     solar-disc relief medallions and an overhead lintel framing a crisp solstice sightline portal
//   - Colonnaded inner sanctum peristyle (10 fluted sandstone columns + carved architrave beams)
//     and 4 corner braziers framing an octagonal sunken solar mirror basin
//   - Central circular translucent `glass` solar oculus dome (`r = 1.92 m`, `y = 4.65..6.85 m`)
//     ringed by 12 bronze meridian ribs and crowned by a tapered solstice gnomon obelisk spire
//     reaching exact `y = 8.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   ceremonial staircase, cantilevered altar terrace & solstice portal facing +z, symmetric across
//   x = 0, CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const MESA_SUN_TEMPLE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `MESA_SUN_TEMPLE_MATERIALS`. */
export const MESA_SUN_TEMPLE_MATERIAL = {
  /** Warm dressed sandstone pylon faces, upper temple entablature, and sanctum paving. */
  primary: 0,
  /** Recessed shadow friezes, inner sanctum niches, and stepped stair risers. */
  secondary: 1,
  /** Solar-disc bronze medallions, solstice alignment markers, brazier flames, and gnomon tip. */
  accent: 2,
  /** Oculus dome meridian ribs, solstice gnomon spire, and bronze portal tie-rods. */
  metal: 3,
  /** Carved cornices, column capitals, stepped coping ledges, and altar frame moldings. */
  trim: 4,
  /** Heavy stepped sandstone ziggurat terraces, pylon bases, and fluted columns. */
  stone: 5,
  /** Central translucent solar oculus dome, solstice portal lens ring, and sunken mirror basin. */
  glass: 6,
} as const;

export type MesaSunTempleMaterialId =
  (typeof MESA_SUN_TEMPLE_MATERIAL)[keyof typeof MESA_SUN_TEMPLE_MATERIAL];

/** Nominal bounding dimensions of the Mesa Sun Temple (metres). */
export const MESA_SUN_TEMPLE_SIZE = {
  widthM: 9.4,
  heightM: 8.6,
  depthM: 10.6,
} as const;

export interface MesaSunTempleModel {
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
  readonly mat: MesaSunTempleMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: MesaSunTempleMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => MesaSunTempleMaterialId,
  capStartMat: MesaSunTempleMaterialId,
  capEndMat: MesaSunTempleMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => MesaSunTempleMaterialId,
  botMat: MesaSunTempleMaterialId,
  topMat: MesaSunTempleMaterialId,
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
  mat: MesaSunTempleMaterialId,
  topMat: MesaSunTempleMaterialId = mat,
  frontMat: MesaSunTempleMaterialId = mat,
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
    m: MesaSunTempleMaterialId,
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
  mat: MesaSunTempleMaterialId,
  capMat: MesaSunTempleMaterialId = mat,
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

/** Emit a battered rectangular sandstone pylon lofted from y0 to y1. */
function addBatteredPylon(
  acc: MeshAcc,
  cx: number,
  cz: number,
  layers: readonly { y: number; hx: number; hz: number }[],
  sideMatFn: (layerIdx: number, sideIdx: number) => MesaSunTempleMaterialId,
  botMat: MesaSunTempleMaterialId,
  topMat: MesaSunTempleMaterialId,
): void {
  const rings: Vec3[][] = layers.map((l) => [
    pt(cx - l.hx, l.y, cz - l.hz),
    pt(cx + l.hx, l.y, cz - l.hz),
    pt(cx + l.hx, l.y, cz + l.hz),
    pt(cx - l.hx, l.y, cz + l.hz),
  ]);
  addClosedLoft(acc, rings, sideMatFn, botMat, topMat, 25);
}

/**
 * Build the procedural Stepped Sandstone Solar-Alignment Sanctuary (`ruin`) mesh and materials.
 * Pure, deterministic, zero randomness or wall-clock reads.
 */
export function buildMesaSunTempleModel(): MesaSunTempleModel {
  const M = MESA_SUN_TEMPLE_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // =========================================================================
  // 1. Three-Tier Stepped Sandstone Ziggurat Foundation (grounded on y = 0)
  // =========================================================================
  addBatteredPylon(
    acc,
    0,
    -0.6,
    [
      { y: 0.0, hx: 4.72, hz: 4.55 },
      { y: 0.68, hx: 4.56, hz: 4.4 },
      { y: 0.78, hx: 4.24, hz: 4.08 },
      { y: 1.42, hx: 4.1, hz: 3.94 },
      { y: 1.54, hx: 3.78, hz: 3.62 },
      { y: 2.08, hx: 3.68, hz: 3.52 },
      { y: 2.18, hx: 3.74, hz: 3.58 },
    ],
    (r) => (r === 1 || r === 3 ? M.secondary : r === 5 ? M.trim : M.stone),
    M.stone,
    M.primary,
  );

  // =========================================================================
  // 2. Cantilevered +z Solar Altar Terrace & Ceremonial Staircase (y = 0..2.2 m)
  // =========================================================================
  // Projecting +z sandstone altar terrace cantilevered out over stepped corbels
  addBox(acc, -2.35, 1.56, 2.85, 2.35, 2.16, 4.95, M.primary, M.trim, M.trim);
  addBox(acc, -2.1, 1.24, 3.05, 2.1, 1.56, 4.42, M.stone, M.stone, M.secondary);
  // 6 stepped ceremonial approach stairs descending cleanly to y = 0 at z = +5.38 m
  for (let s = 0; s < 6; s++) {
    const y0 = s === 0 ? 0.0 : s * 0.34 - 0.02;
    const y1 = (s + 1) * 0.34;
    const zMax = 5.38 - s * 0.34;
    const zMin = 3.24 - s * 0.01;
    const hx = 1.52 - s * 0.004;
    addBox(acc, -hx, y0, zMin, hx, y1, zMax, M.stone, M.primary, M.secondary);
  }
  // Flanking stepped stair cheek balustrades
  for (const side of [-1, 1] as const) {
    const x0 = side > 0 ? 1.56 : -1.96;
    const x1 = side > 0 ? 1.96 : -1.56;
    addBox(acc, x0, 0.0, 3.25, x1, 0.98, 5.42, M.stone, M.trim, M.primary);
    addBox(acc, x0 + 0.04, 0.94, 3.35, x1 - 0.04, 1.88, 4.45, M.stone, M.trim, M.primary);
  }

  // Central carved sandstone & solar-glass offering altar on the +z terrace
  addBox(acc, -0.96, 2.12, 3.55, 0.96, 2.74, 4.45, M.stone, M.trim, M.primary);
  addBox(acc, -0.78, 2.71, 3.72, 0.78, 2.88, 4.28, M.trim, M.glass, M.accent);

  // =========================================================================
  // 3. Twin Monumental Battered Solstice Pylons & Sightline Portal
  // =========================================================================
  const pylonZ = 1.65;
  for (const side of [-1, 1] as const) {
    const px = side * 2.58;
    addBatteredPylon(
      acc,
      px,
      pylonZ,
      [
        { y: 0.0, hx: 1.24, hz: 1.02 },
        { y: 2.15, hx: 1.14, hz: 0.94 },
        { y: 2.32, hx: 1.18, hz: 0.98 },
        { y: 6.45, hx: 0.88, hz: 0.74 },
        { y: 6.68, hx: 1.02, hz: 0.86 },
        { y: 7.05, hx: 1.06, hz: 0.9 },
        { y: 7.22, hx: 0.92, hz: 0.78 },
      ],
      (r) => (r === 1 || r === 4 ? M.trim : r === 5 ? M.accent : M.primary),
      M.stone,
      M.trim,
    );

    // Bronze solar-disc relief medallion mounted on the +z face of each pylon
    const discZ = pylonZ + 0.88;
    const discY = 4.65;
    const discRings: Vec3[][] = [];
    const discSides = 16;
    for (const lay of [
      { z: discZ - 0.08, r: 0.54 },
      { z: discZ + 0.06, r: 0.56 },
      { z: discZ + 0.14, r: 0.42 },
    ]) {
      const ring: Vec3[] = [];
      for (let s = 0; s < discSides; s++) {
        const a = (s / discSides) * TAU;
        ring.push(pt(px + Math.cos(a) * lay.r, discY + Math.sin(a) * lay.r, lay.z));
      }
      discRings.push(ring);
    }
    addClosedLoft(acc, discRings, (r) => (r === 1 ? M.accent : M.metal), M.metal, M.accent, 38);
  }

  // Monumental overhead solstice sightline lintel spanning between twin pylons
  addBox(acc, -2.52, 5.75, pylonZ - 0.54, 2.52, 6.44, pylonZ + 0.54, M.primary, M.trim, M.trim);
  addBox(acc, -2.72, 6.41, pylonZ - 0.68, 2.72, 6.72, pylonZ + 0.68, M.trim, M.trim, M.accent);

  // Circular solstice alignment oculus ring suspended cleanly under the portal lintel
  const portalY = 5.15;
  const portalRingSegs = 12;
  for (let i = 0; i < portalRingSegs; i++) {
    const a0 = (i / portalRingSegs) * TAU;
    const a1 = ((i + 1) / portalRingSegs) * TAU;
    const r = 0.62;
    const zOff = i % 2 === 0 ? 0.008 : -0.008;
    const p0 = pt(Math.cos(a0) * r, portalY + Math.sin(a0) * r, pylonZ + zOff);
    const p1 = pt(Math.cos(a1) * r, portalY + Math.sin(a1) * r, pylonZ + zOff);
    addStrut(acc, p0, p1, 0.068, 0.068, 6, M.metal, M.accent);
  }
  addStrut(acc, pt(-1.62, portalY, pylonZ), pt(-0.68, portalY, pylonZ), 0.052, 0.052, 6, M.metal);
  addStrut(acc, pt(0.68, portalY, pylonZ), pt(1.62, portalY, pylonZ), 0.052, 0.052, 6, M.metal);

  // =========================================================================
  // 4. Inner Sanctum Peristyle Colonnade, Corner Braziers & Mirror Basin
  // =========================================================================
  const courtZ = -1.25;
  // Octagonal sunken reflective glass solar mirror basin at court center
  addStackedPolygon(
    acc,
    0,
    courtZ,
    16,
    0,
    [
      { y: 2.14, rx: 1.74, rz: 1.74 },
      { y: 2.42, rx: 1.66, rz: 1.66 },
      { y: 2.48, rx: 1.44, rz: 1.44 },
    ],
    (r) => (r === 0 ? M.trim : M.accent),
    M.stone,
    M.glass,
    38,
  );

  // 10 fluted sandstone peristyle columns ringing the sanctum (`y = 2.16..4.78 m`)
  const colPositions: readonly Vec2[] = [
    [-2.95, 0.25],
    [2.95, 0.25],
    [-2.95, -1.25],
    [2.95, -1.25],
    [-2.95, -2.75],
    [2.95, -2.75],
    [-1.78, -3.55],
    [-0.6, -3.55],
    [0.6, -3.55],
    [1.78, -3.55],
  ];
  for (const [cx, cz] of colPositions) {
    addStackedPolygon(
      acc,
      cx,
      cz,
      10,
      0,
      [
        { y: 2.16, rx: 0.34, rz: 0.34 },
        { y: 2.44, rx: 0.27, rz: 0.27 },
        { y: 4.38, rx: 0.22, rz: 0.22 },
        { y: 4.56, rx: 0.32, rz: 0.32 },
        { y: 4.78, rx: 0.36, rz: 0.36 },
      ],
      (r) => (r === 0 || r === 3 ? M.trim : M.stone),
      M.stone,
      M.trim,
      36,
    );
  }

  // Peristyle sandstone architrave beams spanning columns along left, right & rear colonnades
  addBox(acc, -3.32, 4.76, -3.88, -2.58, 5.26, 0.62, M.primary, M.trim);
  addBox(acc, 2.58, 4.76, -3.88, 3.32, 5.26, 0.62, M.primary, M.trim);
  addBox(acc, -2.62, 4.78, -3.86, 2.62, 5.24, -3.2, M.primary, M.trim);

  // 4 corner bronze solar braziers on stone pedestals
  for (const [bx, bz] of [
    [-3.45, 3.25],
    [3.45, 3.25],
    [-3.45, -3.65],
    [3.45, -3.65],
  ] as const) {
    addStackedPolygon(
      acc,
      bx,
      bz,
      8,
      Math.PI / 8,
      [
        { y: 2.14, rx: 0.42, rz: 0.42 },
        { y: 2.86, rx: 0.32, rz: 0.32 },
        { y: 3.04, rx: 0.46, rz: 0.46 },
        { y: 3.26, rx: 0.36, rz: 0.36 },
        { y: 3.52, rx: 0.16, rz: 0.16 },
      ],
      (r) => (r <= 1 ? M.stone : r === 2 ? M.metal : M.accent),
      M.stone,
      M.accent,
    );
  }

  // =========================================================================
  // 5. Central Translucent Glass Solar Oculus Dome & Solstice Gnomon (8.60 m)
  // =========================================================================
  // Circular sandstone drum supporting the glass solar oculus over the sanctum
  addStackedPolygon(
    acc,
    0,
    courtZ,
    24,
    0,
    [
      { y: 4.64, rx: 2.24, rz: 2.24 },
      { y: 4.92, rx: 2.32, rz: 2.32 },
      { y: 5.26, rx: 2.12, rz: 2.12 },
    ],
    (r) => (r === 0 ? M.trim : M.primary),
    M.secondary,
    M.trim,
    40,
  );

  // 4 radial masonry bridge piers linking the oculus drum to the peristyle architraves
  addBox(acc, -2.62, 4.76, courtZ - 0.32, -2.02, 5.22, courtZ + 0.32, M.primary, M.trim);
  addBox(acc, 2.02, 4.76, courtZ - 0.32, 2.62, 5.22, courtZ + 0.32, M.primary, M.trim);
  addBox(acc, -0.32, 4.76, -3.22, 0.32, 5.22, courtZ - 2.02, M.primary, M.trim);
  addBox(acc, -0.32, 4.76, courtZ + 2.02, 0.32, 5.22, pylonZ - 0.42, M.primary, M.trim);

  // Hemispherical translucent glass solar oculus dome (`y = 5.22..6.95 m`)
  const domeBaseY = 5.22;
  const domeR = 1.98;
  const domeH = 1.72;
  const domeLayers: { y: number; rx: number; rz: number }[] = [];
  for (let i = 0; i <= 6; i++) {
    const phi = (i / 6) * Math.PI * 0.43;
    domeLayers.push({
      y: domeBaseY + Math.sin(phi) * domeH,
      rx: Math.cos(phi) * domeR,
      rz: Math.cos(phi) * domeR,
    });
  }
  addStackedPolygon(acc, 0, courtZ, 24, 0, domeLayers, () => M.glass, M.secondary, M.metal, 58);

  // 12 bronze meridian ribs embracing the solar oculus dome
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let k = 0; k < 5; k++) {
      const phi0 = (k / 5) * Math.PI * 0.43;
      const phi1 = ((k + 1) / 5) * Math.PI * 0.43;
      const rBoost = k % 2 === 0 ? 0.045 : 0.052;
      const r0 = Math.cos(phi0) * (domeR + rBoost);
      const y0 = domeBaseY + Math.sin(phi0) * (domeH + 0.035);
      const r1 = Math.cos(phi1) * (domeR + rBoost);
      const y1 = domeBaseY + Math.sin(phi1) * (domeH + 0.035);
      addStrut(
        acc,
        pt(ca * r0, y0, courtZ + sa * r0),
        pt(ca * r1, y1, courtZ + sa * r1),
        0.055,
        0.048,
        6,
        M.metal,
      );
    }
  }

  // Crowning bronze solstice gnomon obelisk spire reaching exact y = 8.60 m
  const spireTopY = MESA_SUN_TEMPLE_SIZE.heightM;
  addStackedPolygon(
    acc,
    0,
    courtZ,
    8,
    Math.PI / 8,
    [
      { y: 6.82, rx: 0.58, rz: 0.58 },
      { y: 7.04, rx: 0.64, rz: 0.64 },
      { y: 7.22, rx: 0.34, rz: 0.34 },
      { y: 8.24, rx: 0.16, rz: 0.16 },
      { y: spireTopY, rx: 0.025, rz: 0.025 },
    ],
    (r) => (r === 1 || r === 3 ? M.accent : M.metal),
    M.metal,
    M.accent,
    36,
  );

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: MESA_SUN_TEMPLE_MATERIALS,
  };
}
