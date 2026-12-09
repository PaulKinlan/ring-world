// Procedural Articulated Solar Mirror Heliostat Array generator (`ModelKind = 'station'`).
//
// O'Neill cylinder & Ringworld solar-collector landmark silhouette: an ~8.4 m wide x 9.6 m tall x
// 7.2 m deep articulated solar heliostat array with hex-segmented glass reflector dish:
//   - Beveled 16-sided stepped stone & alloy anchor plinth grounded flush on `y = 0.000 m` with
//     8 radiating structural buttresses, 12 tie-down bolts, and a `+z` service step & control box
//   - Azimuth slewing-ring gear drum (`y = 1.05..2.10 m`) supporting a heavy rotating turntable
//     saddle and twin outward-canted forged A-frame elevation yoke arms rising to `y = 6.20 m`
//   - Twin cylindrical elevation trunnion housings, hydraulic pitch actuators, and a ribbed rear
//     space-frame counterweight truss carrying sculpted twin cast-alloy balance blocks (`-z`)
//   - 19-cell honeycomb hex-segmented `glass` solar mirror dish (1 central + 6 inner + 12 outer
//     beveled hexagonal facets mounted in chamfered alloy bezels, tilted 38 deg skyward toward `+z`)
//   - Forward tripod optical flux-sensor boom (`+z`) and upper solar-tracking collimation spire
//     finial reaching exact `y = 9.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   reflector aperture & flux-sensor boom facing +z, symmetric across x = 0, CCW outward triangles
//   on closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const MIRROR_HELIOSTAT_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `MIRROR_HELIOSTAT_MATERIALS`. */
export const MIRROR_HELIOSTAT_MATERIAL = {
  /** Turntable saddle, forged yoke outer plates, and upper tracker shroud. */
  primary: 0,
  /** Recessed azimuth gear housing, rear dish backing hubs, and control box body. */
  secondary: 1,
  /** Optical alignment bands, trunnion warning collars, flux sensor target, and spire finial. */
  accent: 2,
  /** Structural space-frame struts, hydraulic rams, counterweight blocks, and hex mirror bezels. */
  metal: 3,
  /** Chamfered hex facet edge frames, slewing ring flanges, and sensor mast collars. */
  trim: 4,
  /** Heavy beveled stepped stone anchor plinth and 8 radiating foundation buttresses. */
  stone: 5,
  /** 19 faceted hexagonal solar mirror reflector plates and flux monitor optical dome. */
  glass: 6,
} as const;

export type MirrorHeliostatMaterialId =
  (typeof MIRROR_HELIOSTAT_MATERIAL)[keyof typeof MIRROR_HELIOSTAT_MATERIAL];

/** Nominal bounding dimensions of the Articulated Solar Mirror Heliostat Array (metres). */
export const MIRROR_HELIOSTAT_SIZE = {
  widthM: 8.4,
  heightM: 9.6,
  depthM: 7.2,
} as const;

export interface MirrorHeliostatModel {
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
  readonly mat: MirrorHeliostatMaterialId;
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

function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: MirrorHeliostatMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => MirrorHeliostatMaterialId,
  capStartMat: MirrorHeliostatMaterialId,
  capEndMat: MirrorHeliostatMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => MirrorHeliostatMaterialId,
  botMat: MirrorHeliostatMaterialId,
  topMat: MirrorHeliostatMaterialId,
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
  mat: MirrorHeliostatMaterialId,
  topMat: MirrorHeliostatMaterialId = mat,
  frontMat: MirrorHeliostatMaterialId = mat,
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
    m: MirrorHeliostatMaterialId,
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
  mat: MirrorHeliostatMaterialId,
  capMat: MirrorHeliostatMaterialId = mat,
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

/** Emit a closed polygonal prism oriented along an orthonormal frame `(right, up, normal)`. */
function addFramedPolygonLoft(
  acc: MeshAcc,
  origin: Vec3,
  right: Vec3,
  up: Vec3,
  normal: Vec3,
  sides: number,
  phaseRad: number,
  layers: readonly { n: number; r: number }[],
  sideMatFn: (layerIdx: number, sideIdx: number) => MirrorHeliostatMaterialId,
  backMat: MirrorHeliostatMaterialId,
  frontMat: MirrorHeliostatMaterialId,
  creaseDeg = 32,
): void {
  const rings: Vec3[][] = [];
  for (const lay of layers) {
    const ring: Vec3[] = [];
    const base = add3(origin, scale3(normal, lay.n));
    for (let s = 0; s < sides; s++) {
      const a = phaseRad + (s / sides) * TAU;
      const cx = Math.cos(a) * lay.r;
      const cy = Math.sin(a) * lay.r;
      ring.push(
        pt(
          base[0] + right[0] * cx + up[0] * cy,
          base[1] + right[1] * cx + up[1] * cy,
          base[2] + right[2] * cx + up[2] * cy,
        ),
      );
    }
    rings.push(ring);
  }
  addClosedLoft(acc, rings, sideMatFn, backMat, frontMat, creaseDeg);
}

/** Emit a closed UV sphere loft (polar caps with tiny radius rings so zero degenerate tris). */
function addSphere(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  sides: number,
  latRings: number,
  matFn: (ringIdx: number, segIdx: number) => MirrorHeliostatMaterialId,
  capMat: MirrorHeliostatMaterialId,
): void {
  const rings: Vec3[][] = [];
  for (let i = 0; i <= latRings; i++) {
    const t = i / latRings;
    const phi = -Math.PI * 0.46 + t * Math.PI * 0.92;
    const y = cy + Math.sin(phi) * radius;
    const r = Math.max(0.025, Math.cos(phi) * radius);
    const ring: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * TAU;
      ring.push(pt(cx + Math.cos(a) * r, y, cz + Math.sin(a) * r));
    }
    rings.push(ring);
  }
  addClosedLoft(acc, rings, matFn, capMat, capMat, 55);
}

/**
 * Build the procedural Articulated Solar Mirror Heliostat Array (`station`) mesh and materials.
 * Pure, deterministic, zero randomness or wall-clock reads.
 */
export function buildMirrorHeliostatModel(): MirrorHeliostatModel {
  const M = MIRROR_HELIOSTAT_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // =========================================================================
  // 1. Beveled Stepped Stone & Alloy Anchor Plinth (grounded flush on y = 0)
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    Math.PI / 16,
    [
      { y: 0.0, rx: 3.15, rz: 3.15 },
      { y: 0.34, rx: 3.08, rz: 3.08 },
      { y: 0.46, rx: 2.74, rz: 2.74 },
      { y: 0.88, rx: 2.66, rz: 2.66 },
      { y: 1.04, rx: 2.32, rz: 2.32 },
      { y: 1.18, rx: 2.15, rz: 2.15 },
    ],
    (r) => (r === 4 ? M.trim : M.stone),
    M.stone,
    M.stone,
    34,
  );

  // 8 radiating structural stone anchor buttresses grounded flush on y = 0
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const tz = ca;
    const rIn = 1.95;
    const rOut = 3.42;
    const hwBot = 0.24;
    const hwTop = 0.16;
    const p = (rad: number, t: number, y: number): Vec3 =>
      pt(ca * rad + tx * t, y, sa * rad + tz * t);
    const ringBot: Vec3[] = [
      p(rIn, -hwBot, 0.0),
      p(rOut, -hwBot * 0.8, 0.0),
      p(rOut, hwBot * 0.8, 0.0),
      p(rIn, hwBot, 0.0),
    ];
    const ringMid: Vec3[] = [
      p(rIn, -hwBot * 0.92, 0.46),
      p(rOut - 0.18, -hwTop, 0.38),
      p(rOut - 0.18, hwTop, 0.38),
      p(rIn, hwBot * 0.92, 0.46),
    ];
    const ringTop: Vec3[] = [
      p(rIn, -hwTop, 1.14),
      p(rIn + 0.56, -hwTop * 0.85, 1.06),
      p(rIn + 0.56, hwTop * 0.85, 1.06),
      p(rIn, hwTop, 1.14),
    ];
    addClosedLoft(acc, [ringBot, ringMid, ringTop], () => M.stone, M.stone, M.trim, 28);
  }

  // +z service apron steps & telemetry junction cabinet (grounded on y = 0)
  addBox(acc, -1.05, 0.0, 2.75, 1.05, 0.24, 3.62, M.stone, M.trim);
  addBox(acc, -0.88, 0.24, 2.55, 0.88, 0.48, 3.32, M.stone, M.trim);
  addBox(acc, -0.58, 0.48, 2.55, 0.58, 1.38, 3.08, M.secondary, M.trim, M.primary);
  addBox(acc, -0.44, 0.88, 3.05, 0.44, 1.24, 3.16, M.glass, M.trim, M.glass);
  addBox(acc, -0.48, 0.66, 3.05, 0.48, 0.78, 3.14, M.accent, M.accent, M.accent);

  // =========================================================================
  // 2. Azimuth Slewing-Ring Gear Drum & Rotating Turntable Saddle
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 1.08, rx: 1.98, rz: 1.98 },
      { y: 1.32, rx: 1.92, rz: 1.92 },
      { y: 1.42, rx: 1.66, rz: 1.66 },
      { y: 1.76, rx: 1.66, rz: 1.66 },
      { y: 1.88, rx: 1.84, rz: 1.84 },
      { y: 2.12, rx: 1.78, rz: 1.78 },
      { y: 2.24, rx: 1.48, rz: 1.48 },
    ],
    (r) => (r === 2 ? M.secondary : r === 4 ? M.accent : r === 0 ? M.trim : M.metal),
    M.metal,
    M.primary,
    40,
  );

  // 12 perimeter anchor tie-down bolts around plinth collar
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    const bx = Math.cos(a) * 2.12;
    const bz = Math.sin(a) * 2.12;
    addStackedPolygon(
      acc,
      bx,
      bz,
      6,
      0,
      [
        { y: 1.02, rx: 0.11, rz: 0.11 },
        { y: 1.28, rx: 0.11, rz: 0.11 },
        { y: 1.34, rx: 0.08, rz: 0.08 },
      ],
      () => M.metal,
      M.metal,
      M.trim,
      28,
    );
  }

  // Heavy turntable cross-beam saddle carrying twin elevation yoke arms
  addBox(acc, -2.35, 2.02, -0.78, 2.35, 2.62, 0.88, M.primary, M.trim);
  addBox(acc, -2.18, 2.58, -0.58, 2.18, 2.84, 0.66, M.secondary, M.metal);

  // =========================================================================
  // 3. Twin Articulated Azimuth/Elevation Yoke Arms & Trunnion Bearings
  // =========================================================================
  const pivotY = 5.95;
  const pivotZ = 0.18;
  const yokeX = 2.08;

  for (const side of [-1, 1] as const) {
    const sx = side * yokeX;
    // Forged twin-web A-frame yoke column rising from turntable to elevation trunnion
    const yLayers = [
      { y: 2.48, xIn: side * 1.48, xOut: side * 2.32, zMin: -0.72, zMax: 0.84 },
      { y: 3.72, xIn: side * 1.66, xOut: side * 2.36, zMin: -0.56, zMax: 0.72 },
      { y: 5.05, xIn: side * 1.76, xOut: side * 2.36, zMin: -0.36, zMax: 0.62 },
      { y: 6.28, xIn: side * 1.78, xOut: side * 2.34, zMin: -0.22, zMax: 0.56 },
    ];
    const rings: Vec3[][] = yLayers.map((l) => {
      const x0 = Math.min(l.xIn, l.xOut);
      const x1 = Math.max(l.xIn, l.xOut);
      return [pt(x0, l.y, l.zMin), pt(x1, l.y, l.zMin), pt(x1, l.y, l.zMax), pt(x0, l.y, l.zMax)];
    });
    addClosedLoft(acc, rings, (r) => (r === 2 ? M.trim : M.primary), M.metal, M.trim, 26);

    // Outer forged stiffener rib & accent alignment stripe on yoke flank
    addStrut(acc, pt(side * 2.36, 2.55, -0.45), pt(side * 2.34, 5.92, 0.14), 0.13, 0.1, 8, M.metal);
    addStrut(acc, pt(side * 2.36, 2.55, 0.58), pt(side * 2.34, 5.92, 0.22), 0.13, 0.1, 8, M.metal);

    // Circular elevation trunnion bearing drum along X axis
    const trunDir: Vec3 = [side, 0, 0];
    const trunRight: Vec3 = [0, 0, 1];
    const trunUp: Vec3 = [0, 1, 0];
    addFramedPolygonLoft(
      acc,
      pt(sx, pivotY, pivotZ),
      trunRight,
      trunUp,
      trunDir,
      18,
      0,
      [
        { n: -0.44, r: 0.42 },
        { n: -0.36, r: 0.56 },
        { n: 0.28, r: 0.56 },
        { n: 0.36, r: 0.44 },
        { n: 0.48, r: 0.32 },
      ],
      (r) => (r === 1 ? M.metal : r === 2 ? M.accent : M.trim),
      M.secondary,
      M.trim,
      36,
    );
  }

  // Central elevation torque axle spanning between left and right trunnion drums
  addStrut(
    acc,
    pt(-yokeX, pivotY, pivotZ),
    pt(yokeX, pivotY, pivotZ),
    0.26,
    0.26,
    14,
    M.metal,
    M.trim,
  );

  // =========================================================================
  // 4. Dish Local Coordinate Frame (tilted 38 deg skyward toward +z)
  // =========================================================================
  const tiltRad = (38 * Math.PI) / 180;
  const sinT = Math.sin(tiltRad);
  const cosT = Math.cos(tiltRad);
  const dishRight: Vec3 = [1, 0, 0];
  const dishNormal: Vec3 = [0, sinT, cosT]; // faces forward (+z) and upward (+y)
  const dishUp: Vec3 = [0, cosT, -sinT]; // climbs upward and slightly rearward (-z)
  const dishOrigin: Vec3 = pt(0, pivotY + 0.25, pivotZ + 0.35);

  const dishPoint = (rx: number, uy: number, nz: number): Vec3 =>
    pt(
      dishOrigin[0] + dishRight[0] * rx + dishUp[0] * uy + dishNormal[0] * nz,
      dishOrigin[1] + dishRight[1] * rx + dishUp[1] * uy + dishNormal[1] * nz,
      dishOrigin[2] + dishRight[2] * rx + dishUp[2] * uy + dishNormal[2] * nz,
    );

  // Twin elevation hydraulic pitch actuators linking turntable (+z) to lower dish spine
  for (const side of [-1, 1] as const) {
    const baseA = pt(side * 1.05, 2.66, 0.56);
    const topA = dishPoint(side * 1.05, -1.65, -0.34);
    const midA = pt(
      baseA[0] + (topA[0] - baseA[0]) * 0.56,
      baseA[1] + (topA[1] - baseA[1]) * 0.56,
      baseA[2] + (topA[2] - baseA[2]) * 0.56,
    );
    addStrut(acc, baseA, midA, 0.15, 0.14, 10, M.secondary, M.trim);
    addStrut(acc, midA, topA, 0.085, 0.085, 10, M.trim, M.accent);
  }

  // =========================================================================
  // 5. Ribbed Counterweight Truss & Sculpted Rear Balance Blocks (-z)
  // =========================================================================
  const cwLeft = dishPoint(-1.32, -0.95, -2.05);
  const cwRight = dishPoint(1.32, -0.95, -2.05);
  const cwMid = dishPoint(0, -0.95, -2.05);
  const hubBack = dishPoint(0, 0, -0.58);
  const trunL = pt(-1.62, pivotY, pivotZ);
  const trunR = pt(1.62, pivotY, pivotZ);

  // Space-frame counterweight boom struts
  addStrut(acc, hubBack, cwMid, 0.14, 0.12, 8, M.metal);
  addStrut(acc, trunL, cwLeft, 0.12, 0.11, 8, M.metal);
  addStrut(acc, trunR, cwRight, 0.12, 0.11, 8, M.metal);
  addStrut(acc, trunL, cwMid, 0.09, 0.09, 8, M.trim);
  addStrut(acc, trunR, cwMid, 0.09, 0.09, 8, M.trim);
  addStrut(acc, cwLeft, cwRight, 0.13, 0.13, 8, M.metal);
  addStrut(acc, dishPoint(-1.45, 1.45, -0.45), cwLeft, 0.08, 0.08, 8, M.metal);
  addStrut(acc, dishPoint(1.45, 1.45, -0.45), cwRight, 0.08, 0.08, 8, M.metal);

  // Sculpted twin cast-alloy counterweight blocks + accent ballast collars
  for (const side of [-1, 1] as const) {
    const cCenter = dishPoint(side * 1.18, -0.95, -2.18);
    addFramedPolygonLoft(
      acc,
      cCenter,
      dishRight,
      dishUp,
      dishNormal,
      8,
      Math.PI / 8,
      [
        { n: -0.44, r: 0.42 },
        { n: -0.34, r: 0.56 },
        { n: 0.24, r: 0.56 },
        { n: 0.36, r: 0.42 },
      ],
      (r) => (r === 1 ? M.secondary : M.accent),
      M.metal,
      M.trim,
      30,
    );
  }

  // Central rear torque hub ring behind mirror array
  addFramedPolygonLoft(
    acc,
    dishOrigin,
    dishRight,
    dishUp,
    dishNormal,
    12,
    0,
    [
      { n: -0.78, r: 0.72 },
      { n: -0.58, r: 1.05 },
      { n: -0.22, r: 1.12 },
      { n: -0.1, r: 0.92 },
    ],
    (r) => (r === 1 ? M.secondary : M.primary),
    M.metal,
    M.trim,
    34,
  );

  // =========================================================================
  // 6. 19-Cell Honeycomb Hex-Segmented Glass Solar Reflector Dish
  // =========================================================================
  const hexPitch = 1.62;
  const hexBezelR = 0.87;
  const hexGlassR = 0.77;
  const sqrt3 = Math.sqrt(3);

  const hexCenters: Vec3[] = [];
  for (let q = -2; q <= 2; q++) {
    for (let r = -2; r <= 2; r++) {
      if (Math.abs(q + r) > 2) continue;
      const hx = hexPitch * (q + r * 0.5);
      const hy = hexPitch * (r * sqrt3 * 0.5);
      // Slight parabolic dish curvature: outer cells cant subtly forward toward focal axis
      const distSq = hx * hx + hy * hy;
      const dishCurveN = 0.036 * distSq;
      const cellCenter = dishPoint(hx, hy, dishCurveN);
      hexCenters.push(cellCenter);

      // Local tilted normal subtly focused toward forward optical focal point
      const focusN = normalize3(
        dishNormal[0] - dishRight[0] * hx * 0.048 - dishUp[0] * hy * 0.048,
        dishNormal[1] - dishRight[1] * hx * 0.048 - dishUp[1] * hy * 0.048,
        dishNormal[2] - dishRight[2] * hx * 0.048 - dishUp[2] * hy * 0.048,
      );
      const localRightRaw = cross3(dishUp, focusN);
      const localRight = normalize3(localRightRaw[0], localRightRaw[1], localRightRaw[2]);
      const localUp = cross3(focusN, localRight);

      // Chamfered hexagonal alloy backing bezel
      addFramedPolygonLoft(
        acc,
        cellCenter,
        localRight,
        localUp,
        focusN,
        6,
        Math.PI / 6,
        [
          { n: -0.18, r: hexBezelR * 0.82 },
          { n: -0.09, r: hexBezelR },
          { n: 0.02, r: hexBezelR },
          { n: 0.08, r: hexBezelR * 0.94 },
        ],
        (lr) => (lr === 2 ? M.trim : M.metal),
        M.secondary,
        M.trim,
        24,
      );

      // Inset hexagonal reflective glass mirror facet slightly proud of bezel
      addFramedPolygonLoft(
        acc,
        cellCenter,
        localRight,
        localUp,
        focusN,
        6,
        Math.PI / 6,
        [
          { n: 0.04, r: hexGlassR },
          { n: 0.11, r: hexGlassR },
          { n: 0.135, r: hexGlassR * 0.95 },
        ],
        () => M.trim,
        M.trim,
        M.glass,
        20,
      );

      // Rear mounting socket tying hex bezel cleanly into the backing truss plane
      const backAnchor = dishPoint(hx * 0.88, hy * 0.88, -0.34);
      addStrut(acc, backAnchor, add3(cellCenter, scale3(focusN, -0.14)), 0.085, 0.075, 6, M.metal);
    }
  }

  // Rear radial & hexagonal ring space-frame backing truss connecting all 19 hex sockets
  for (let i = 0; i < 6; i++) {
    const a0 = (i / 6) * TAU;
    const a1 = ((i + 1) / 6) * TAU;
    const rInner = 1.55;
    const rOuter = 3.05;
    const pIn0 = dishPoint(Math.cos(a0) * rInner, Math.sin(a0) * rInner, -0.36);
    const pIn1 = dishPoint(Math.cos(a1) * rInner, Math.sin(a1) * rInner, -0.36);
    const pOut0 = dishPoint(Math.cos(a0) * rOuter, Math.sin(a0) * rOuter, -0.3);
    const pOut1 = dishPoint(Math.cos(a1) * rOuter, Math.sin(a1) * rOuter, -0.3);
    addStrut(acc, hubBack, pIn0, 0.11, 0.095, 8, M.metal);
    addStrut(acc, pIn0, pIn1, 0.09, 0.09, 8, M.metal);
    addStrut(acc, pIn0, pOut0, 0.09, 0.08, 8, M.metal);
    addStrut(acc, pOut0, pOut1, 0.08, 0.08, 8, M.trim);
  }

  // =========================================================================
  // 7. Forward Tripod Optical Flux-Sensor Boom (+z) & Upper Collimation Spire
  // =========================================================================
  const focalPt = dishPoint(0, 0, 2.52);
  for (let i = 0; i < 3; i++) {
    const a = Math.PI / 2 + (i / 3) * TAU;
    const legRoot = dishPoint(Math.cos(a) * 2.22, Math.sin(a) * 2.22, 0.16);
    addStrut(acc, legRoot, focalPt, 0.068, 0.048, 8, M.trim, M.metal);
  }

  // Flux monitor housing & translucent glass optical dome at dish focus
  addFramedPolygonLoft(
    acc,
    focalPt,
    dishRight,
    dishUp,
    dishNormal,
    12,
    0,
    [
      { n: -0.24, r: 0.2 },
      { n: -0.14, r: 0.34 },
      { n: 0.18, r: 0.32 },
      { n: 0.32, r: 0.18 },
    ],
    (r) => (r === 1 ? M.accent : M.primary),
    M.glass,
    M.trim,
    38,
  );
  const sensorSphereCenter = add3(focalPt, scale3(dishNormal, -0.24));
  addSphere(
    acc,
    sensorSphereCenter[0],
    sensorSphereCenter[1],
    sensorSphereCenter[2],
    0.2,
    12,
    6,
    () => M.glass,
    M.glass,
  );

  // Upper vertical solar-tracking collimation mast rising above the dish to exact y = 9.60 m
  const mastBase = dishPoint(0, 2.95, -0.26);
  const mastTopY = MIRROR_HELIOSTAT_SIZE.heightM;
  addStackedPolygon(
    acc,
    0,
    mastBase[2],
    10,
    0,
    [
      { y: mastBase[1] - 0.15, rx: 0.16, rz: 0.16 },
      { y: mastTopY - 0.85, rx: 0.12, rz: 0.12 },
      { y: mastTopY - 0.74, rx: 0.22, rz: 0.22 },
      { y: mastTopY - 0.58, rx: 0.22, rz: 0.22 },
      { y: mastTopY - 0.5, rx: 0.09, rz: 0.09 },
      { y: mastTopY - 0.16, rx: 0.06, rz: 0.06 },
      { y: mastTopY, rx: 0.025, rz: 0.025 },
    ],
    (r) => (r === 2 ? M.glass : r === 4 || r === 5 ? M.accent : M.trim),
    M.metal,
    M.accent,
    36,
  );

  // Twin side bracing struts anchoring the collimation mast to top outer hex frame
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      dishPoint(side * 1.5, 2.75, -0.25),
      pt(0, mastTopY - 0.7, mastBase[2]),
      0.055,
      0.045,
      6,
      M.metal,
    );
  }

  // Silence unused variable lint check while keeping hexCenters verified non-empty
  if (hexCenters.length !== 19) {
    throw new Error(`Expected 19 hex mirror facets, got ${hexCenters.length}`);
  }

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: MIRROR_HELIOSTAT_MATERIALS,
  };
}
