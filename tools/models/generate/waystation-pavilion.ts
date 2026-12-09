// Procedural Ringworld Trailhead / Expedition Waystation Pavilion generator (`ModelKind = 'station'`).
//
// Architectural silhouette: a 14.0 m wide x 8.6 m tall x 12.4 m deep sheltered Expedition
// Waystation Pavilion pairing with `?flags=expedition-loop` (`#2422`) and `?flags=weather-coupled`
// (`#2477`):
//   - Stepped octagonal stone foundation plinth & chamfered pavilion deck resting flush on y = 0,
//     centered around a raised metal compass plinth with 8-point accent compass rose (elongated
//     +z heading needle) and glass survey core
//   - Forward cantilevered landing pad apron (+z front, z = +3.6..+7.2 m) with beveled boarding
//     ramp, metal perimeter guide rails, and 4 corner accent touchdown bollards
//   - 5 swept arching structural canopy ribs spanning +/-x anchor piers up to a wind-shedding
//     vaulted roof, supporting curved segmented shelter panels, drip eaves, and a crown glass
//     clerestory skylight strip
//   - Faceted curved stone/louvered windbreak wall on the sheltered -z rear face, paired interior
//     trailhead benches, a central +z-facing wayfinder console, and 4 storm-lantern bollards
//   - Swept cantilevered metal beacon lantern mast rising from the rear anchor pier over the roof
//     crown to y = 8.60 m with tension stays, anemometer arms, faceted glass lantern core, and finial
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   front entrance and landing pad facing +z, symmetric across x = 0, CCW outward triangles
//   on closed 2-manifold solids. No colour is stored; looks come from per-model material names
//   and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const WAYSTATION_PAVILION_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `WAYSTATION_PAVILION_MATERIALS`. */
export const WAYSTATION_PAVILION_MATERIAL = {
  /** Outer curved weather-canopy shell panels and awning ribs. */
  primary: 0,
  /** Inner canopy liner, chamfered deck inlay, windbreak louvers, and console body. */
  secondary: 1,
  /** Compass rose needles, landing pad touchdown bollards, beacon rings, and console trim. */
  accent: 2,
  /** Arched canopy ribs, cantilevered lantern mast, stays, guide rails, and lantern cages. */
  metal: 3,
  /** Roof drip eaves, gusset collars, bench seats, parapet cap rail, and storm hood. */
  trim: 4,
  /** Stepped octagonal foundation plinth, anchor piers, and rear windbreak parapet. */
  stone: 5,
  /** Clerestory skylight strip, compass core, wayfinder screen, bollards, and beacon crystal. */
  glass: 6,
} as const;

export type WaystationPavilionMaterialId =
  (typeof WAYSTATION_PAVILION_MATERIAL)[keyof typeof WAYSTATION_PAVILION_MATERIAL];

/** Nominal bounding dimensions of the Waystation Pavilion (metres). */
export const WAYSTATION_PAVILION_SIZE = {
  widthM: 14.0,
  heightM: 8.6,
  depthM: 12.4,
  frontPadZM: 7.2,
  rearWallZM: -5.2,
  deckYM: 0.56,
} as const;

export interface WaystationPavilionModel {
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
  readonly mat: WaystationPavilionMaterialId;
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

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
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

  const emitVertex = (
    pi: number,
    ti: number,
    uv: Vec2,
    mat: WaystationPavilionMaterialId,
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

/** Emit a closed loft through ordered rings of equal vertex count `M`, capped with centroid fans. */
function addClosedLoft(
  acc: MeshAcc,
  rings: readonly (readonly Vec3[])[],
  matFn: (ringIdx: number, segIdx: number) => WaystationPavilionMaterialId,
  capStartMat: WaystationPavilionMaterialId,
  capEndMat: WaystationPavilionMaterialId,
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

/** Emit a closed chamfered polygonal prism stacked across vertical layers. */
function addStackedPolygon(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  phaseRad: number,
  layers: readonly { y: number; rx: number; rz: number }[],
  sideMatFn: (layerIdx: number, sideIdx: number) => WaystationPavilionMaterialId,
  botMat: WaystationPavilionMaterialId,
  topMat: WaystationPavilionMaterialId,
  creaseDeg = 32,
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

/** Emit a closed axis-aligned tapered box from bottom rectangle to top rectangle. */
function addTaperedBox(
  acc: MeshAcc,
  cx: number,
  cz: number,
  y0: number,
  y1: number,
  w0: number,
  d0: number,
  w1: number,
  d1: number,
  matSide: WaystationPavilionMaterialId,
  matTop: WaystationPavilionMaterialId = matSide,
  matBot: WaystationPavilionMaterialId = matSide,
): void {
  const hw0 = w0 * 0.5;
  const hd0 = d0 * 0.5;
  const hw1 = w1 * 0.5;
  const hd1 = d1 * 0.5;
  const rings: Vec3[][] = [
    [
      pt(cx - hw0, y0, cz - hd0),
      pt(cx + hw0, y0, cz - hd0),
      pt(cx + hw0, y0, cz + hd0),
      pt(cx - hw0, y0, cz + hd0),
    ],
    [
      pt(cx - hw1, y1, cz - hd1),
      pt(cx + hw1, y1, cz - hd1),
      pt(cx + hw1, y1, cz + hd1),
      pt(cx - hw1, y1, cz + hd1),
    ],
  ];
  addClosedLoft(acc, rings, () => matSide, matBot, matTop, 25);
}

/** Emit a closed swept beam/tube along a 3D spine with rectangular or elliptical profile. */
function addSweptProfile(
  acc: MeshAcc,
  spine: readonly { pos: Vec3; rx: number; ry: number }[],
  sides: number,
  matFn: (ringIdx: number, segIdx: number) => WaystationPavilionMaterialId,
  capMat: WaystationPavilionMaterialId,
  phaseRad = 0,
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
      const a = phaseRad + (s / sides) * TAU;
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

/** Emit a closed cylindrical/polygonal strut between two 3D points. */
function addStrut(
  acc: MeshAcc,
  a: Vec3,
  b: Vec3,
  rA: number,
  rB: number,
  sides: number,
  mat: WaystationPavilionMaterialId,
): void {
  const dir = sub3(b, a);
  if (Math.hypot(dir[0], dir[1], dir[2]) < 1e-4) return;
  const mid: Vec3 = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
  addSweptProfile(
    acc,
    [
      { pos: a, rx: rA, ry: rA },
      { pos: mid, rx: (rA + rB) * 0.5, ry: (rA + rB) * 0.5 },
      { pos: b, rx: rB, ry: rB },
    ],
    sides,
    () => mat,
    mat,
  );
}

/** Build the stepped octagonal stone foundation plinth, compass rose, and +z landing pad apron. */
function addPlinthAndLandingPad(acc: MeshAcc): void {
  // Lower octagonal stone plinth resting flush on y = 0.000 m.
  addStackedPolygon(
    acc,
    0,
    -0.2,
    8,
    Math.PI / 8,
    [
      { y: 0.0, rx: 6.7, rz: 5.0 },
      { y: 0.28, rx: 6.55, rz: 4.88 },
      { y: 0.36, rx: 6.32, rz: 4.68 },
    ],
    (l) => (l === 1 ? WAYSTATION_PAVILION_MATERIAL.trim : WAYSTATION_PAVILION_MATERIAL.stone),
    WAYSTATION_PAVILION_MATERIAL.stone,
    WAYSTATION_PAVILION_MATERIAL.stone,
    28,
  );

  // Upper chamfered pavilion deck (y = 0.34..0.56 m).
  addStackedPolygon(
    acc,
    0,
    -0.2,
    8,
    Math.PI / 8,
    [
      { y: 0.34, rx: 5.95, rz: 4.4 },
      { y: 0.5, rx: 5.82, rz: 4.3 },
      { y: WAYSTATION_PAVILION_SIZE.deckYM, rx: 5.64, rz: 4.16 },
    ],
    (l) => (l === 1 ? WAYSTATION_PAVILION_MATERIAL.trim : WAYSTATION_PAVILION_MATERIAL.secondary),
    WAYSTATION_PAVILION_MATERIAL.stone,
    WAYSTATION_PAVILION_MATERIAL.secondary,
    28,
  );

  // Raised central metal compass plinth + octagonal rim + faceted glass survey core.
  const deckY = WAYSTATION_PAVILION_SIZE.deckYM;
  addStackedPolygon(
    acc,
    0,
    0.1,
    16,
    0,
    [
      { y: deckY - 0.02, rx: 2.35, rz: 2.35 },
      { y: deckY + 0.08, rx: 2.25, rz: 2.25 },
      { y: deckY + 0.12, rx: 2.05, rz: 2.05 },
    ],
    (l) => (l === 0 ? WAYSTATION_PAVILION_MATERIAL.metal : WAYSTATION_PAVILION_MATERIAL.trim),
    WAYSTATION_PAVILION_MATERIAL.metal,
    WAYSTATION_PAVILION_MATERIAL.stone,
    36,
  );

  // 8-point accent compass rose needles inlaid atop the compass plinth; +z forward needle elongated.
  for (let k = 0; k < 8; k++) {
    const angle = (k / 8) * TAU; // k = 2 -> +z forward!
    const isForward = k === 2;
    const isCardinal = k % 2 === 0;
    const len = isForward ? 1.88 : isCardinal ? 1.52 : 1.08;
    const baseW = isCardinal ? 0.14 : 0.095;
    const r0 = 0.42;
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    const px = -dz;
    const pz = dx;
    const y0 = deckY + 0.1;
    const y1 = deckY + 0.165;
    const cx = 0;
    const cz = 0.1;
    const ringBot: Vec3[] = [
      pt(cx + dx * r0 - px * baseW, y0, cz + dz * r0 - pz * baseW),
      pt(cx + dx * r0 + px * baseW, y0, cz + dz * r0 + pz * baseW),
      pt(cx + dx * len + px * 0.025, y0, cz + dz * len + pz * 0.025),
      pt(cx + dx * len - px * 0.025, y0, cz + dz * len - pz * 0.025),
    ];
    const ringTop: Vec3[] = [
      pt(cx + dx * r0 - px * (baseW * 0.55), y1, cz + dz * r0 - pz * (baseW * 0.55)),
      pt(cx + dx * r0 + px * (baseW * 0.55), y1, cz + dz * r0 + pz * (baseW * 0.55)),
      pt(cx + dx * (len - 0.06) + px * 0.015, y1, cz + dz * (len - 0.06) + pz * 0.015),
      pt(cx + dx * (len - 0.06) - px * 0.015, y1, cz + dz * (len - 0.06) - pz * 0.015),
    ];
    addClosedLoft(
      acc,
      [ringBot, ringTop],
      () => (isForward ? WAYSTATION_PAVILION_MATERIAL.accent : WAYSTATION_PAVILION_MATERIAL.metal),
      WAYSTATION_PAVILION_MATERIAL.metal,
      WAYSTATION_PAVILION_MATERIAL.accent,
      25,
    );
  }

  // Central glass survey beacon medallion at compass center.
  addStackedPolygon(
    acc,
    0,
    0.1,
    12,
    0,
    [
      { y: deckY + 0.1, rx: 0.48, rz: 0.48 },
      { y: deckY + 0.2, rx: 0.42, rz: 0.42 },
      { y: deckY + 0.26, rx: 0.24, rz: 0.24 },
    ],
    (l) => (l === 0 ? WAYSTATION_PAVILION_MATERIAL.metal : WAYSTATION_PAVILION_MATERIAL.glass),
    WAYSTATION_PAVILION_MATERIAL.metal,
    WAYSTATION_PAVILION_MATERIAL.glass,
    38,
  );

  // Forward cantilevered landing pad apron extending to z = +7.20 m (+z front entrance!).
  const padRings: Vec3[][] = [
    [
      pt(-3.9, 0.0, 3.65),
      pt(3.9, 0.0, 3.65),
      pt(3.55, 0.0, 6.75),
      pt(2.6, 0.0, WAYSTATION_PAVILION_SIZE.frontPadZM),
      pt(-2.6, 0.0, WAYSTATION_PAVILION_SIZE.frontPadZM),
      pt(-3.55, 0.0, 6.75),
    ],
    [
      pt(-3.78, 0.38, 3.72),
      pt(3.78, 0.38, 3.72),
      pt(3.42, 0.34, 6.62),
      pt(2.48, 0.14, 7.1),
      pt(-2.48, 0.14, 7.1),
      pt(-3.42, 0.34, 6.62),
    ],
  ];
  addClosedLoft(
    acc,
    padRings,
    () => WAYSTATION_PAVILION_MATERIAL.stone,
    WAYSTATION_PAVILION_MATERIAL.stone,
    WAYSTATION_PAVILION_MATERIAL.secondary,
    28,
  );

  // Beveled entry stairs bridging the landing pad (y = 0.38) up onto the pavilion deck (y = 0.56).
  addTaperedBox(
    acc,
    0,
    3.92,
    0.34,
    0.46,
    4.2,
    0.72,
    4.08,
    0.66,
    WAYSTATION_PAVILION_MATERIAL.trim,
    WAYSTATION_PAVILION_MATERIAL.stone,
  );
  addTaperedBox(
    acc,
    0,
    3.58,
    0.44,
    0.56,
    3.9,
    0.62,
    3.82,
    0.56,
    WAYSTATION_PAVILION_MATERIAL.trim,
    WAYSTATION_PAVILION_MATERIAL.stone,
  );

  // Recessed landing-pad metal guide rails & 4 corner accent touchdown bollards on +z apron.
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      pt(side * 3.46, 0.42, 4.05),
      pt(side * 3.22, 0.4, 6.42),
      0.06,
      0.055,
      8,
      WAYSTATION_PAVILION_MATERIAL.metal,
    );
    // Landing pad corner bollards (`z = 4.25` and `z = 6.38`).
    for (const [bx, bz, yBase] of [
      [side * 3.36, 4.25, 0.36],
      [side * 3.1, 6.38, 0.32],
    ] as const) {
      addStackedPolygon(
        acc,
        bx,
        bz,
        8,
        0,
        [
          { y: yBase - 0.02, rx: 0.18, rz: 0.18 },
          { y: yBase + 0.34, rx: 0.14, rz: 0.14 },
          { y: yBase + 0.52, rx: 0.11, rz: 0.11 },
          { y: yBase + 0.64, rx: 0.06, rz: 0.06 },
        ],
        (l) =>
          l === 1
            ? WAYSTATION_PAVILION_MATERIAL.accent
            : l === 2
              ? WAYSTATION_PAVILION_MATERIAL.glass
              : WAYSTATION_PAVILION_MATERIAL.metal,
        WAYSTATION_PAVILION_MATERIAL.metal,
        WAYSTATION_PAVILION_MATERIAL.trim,
        36,
      );
    }
  }
}

/**
 * Evaluate the curved parabolic-catenary canopy arch profile at parameter `t` in `[-1, 1]`
 * for a given longitudinal `z` bay position.
 */
function evalCanopyPoint(t: number, z: number): Vec3 {
  // Slight forward flare toward the +z open entrance, narrowing gently toward the -z windbreak.
  const zNorm = (z + 3.8) / 6.8; // 0 at rear (-3.8), 1 at front (+3.0)
  const halfSpan = lerp(5.9, 6.45, zNorm);
  const peakY = lerp(4.45, 5.02, zNorm);
  const baseY = 0.58;

  const x = t * halfSpan;
  // Crisp wind-shedding pointed-vault arch profile.
  const u = Math.abs(t);
  const arch = Math.max(0, 1 - u * u) ** 0.72;
  const y = baseY + (peakY - baseY) * arch;
  return pt(x, y, z);
}

/** Build 5 swept arching structural canopy ribs, stone anchor piers, and vaulted shelter roof. */
function addCanopyStructure(acc: MeshAcc): void {
  const ribZPositions = [-3.8, -2.05, -0.3, 1.45, 3.0];

  // Heavy outer stone anchor piers at x = +/-6.6..7.0 m grounding the canopy arches on y = 0.
  for (const rz of ribZPositions) {
    const zNorm = (rz + 3.8) / 6.8;
    const xBase = lerp(6.05, 6.58, zNorm);
    for (const side of [-1, 1] as const) {
      addTaperedBox(
        acc,
        side * (xBase + 0.14),
        rz,
        0.0,
        0.92,
        0.56,
        0.62,
        0.44,
        0.48,
        WAYSTATION_PAVILION_MATERIAL.stone,
        WAYSTATION_PAVILION_MATERIAL.trim,
      );
    }
  }

  // 5 swept arching metal ribs spanning from left anchor pier over the vault to right anchor pier.
  for (const rz of ribZPositions) {
    const spine: { pos: Vec3; rx: number; ry: number }[] = [];
    const steps = 22;
    for (let i = 0; i <= steps; i++) {
      const t = -1 + (2 * i) / steps;
      const p = evalCanopyPoint(t, rz);
      const crownBoost = 1 + 0.32 * (1 - t * t);
      spine.push({
        pos: p,
        rx: 0.14,
        ry: 0.16 * crownBoost,
      });
    }
    addSweptProfile(
      acc,
      spine,
      8,
      (_r, s) =>
        s % 2 === 0 ? WAYSTATION_PAVILION_MATERIAL.metal : WAYSTATION_PAVILION_MATERIAL.trim,
      WAYSTATION_PAVILION_MATERIAL.metal,
      Math.PI / 8,
      34,
    );
  }

  // Segmented curved weather-canopy roof shells spanning each of the 4 bays between ribs.
  for (let b = 0; b < ribZPositions.length - 1; b++) {
    const z0 = at(ribZPositions, b) + 0.11;
    const z1 = at(ribZPositions, b + 1) - 0.11;
    const zMid = (z0 + z1) * 0.5;

    // Left and right main canopy shell halves leaving a recessed skylight clerestory at |t| < 0.12.
    for (const side of [-1, 1] as const) {
      const tSamples = 14;
      const rings: Vec3[][] = [];
      for (let i = 0; i <= tSamples; i++) {
        const frac = i / tSamples;
        const t = side * lerp(0.11, 0.94, frac);
        const p0 = evalCanopyPoint(t, z0);
        const pm = evalCanopyPoint(t, zMid);
        const p1 = evalCanopyPoint(t, z1);
        const thick = 0.13;
        // Outward normal approx radially away from (0, 0.6, z).
        const nx = p0[0];
        const ny = Math.max(0.2, p0[1] - 0.5);
        const nl = Math.hypot(nx, ny);
        const ox = (nx / nl) * thick;
        const oy = (ny / nl) * thick;
        // Closed 6-point cross-section (top surface slightly crowned along zMid for weather runoff).
        rings.push([
          pt(p0[0] + ox * 0.4, p0[1] + oy * 0.4, z0),
          pt(pm[0] + ox * 0.55, pm[1] + oy * 0.55, zMid),
          pt(p1[0] + ox * 0.4, p1[1] + oy * 0.4, z1),
          pt(p1[0] + ox * 1.45, p1[1] + oy * 1.45, z1),
          pt(pm[0] + ox * 1.72, pm[1] + oy * 1.72, zMid),
          pt(p0[0] + ox * 1.45, p0[1] + oy * 1.45, z0),
        ]);
      }
      addClosedLoft(
        acc,
        rings,
        (ringIdx, segIdx) => {
          // Outer drip eave molding at lowest edge.
          if (ringIdx >= tSamples - 2) return WAYSTATION_PAVILION_MATERIAL.trim;
          // Outer weather-shedding faces primary, underside liner secondary.
          if (segIdx >= 3 && segIdx <= 4) return WAYSTATION_PAVILION_MATERIAL.primary;
          if (segIdx === 0 || segIdx === 1) return WAYSTATION_PAVILION_MATERIAL.secondary;
          return WAYSTATION_PAVILION_MATERIAL.trim;
        },
        WAYSTATION_PAVILION_MATERIAL.trim,
        WAYSTATION_PAVILION_MATERIAL.trim,
        36,
      );
    }

    // Crown glass clerestory skylight panel spanning |t| <= 0.11 along the vault apex.
    const skyRings: Vec3[][] = [];
    for (const zs of [z0, zMid, z1]) {
      const pL = evalCanopyPoint(-0.12, zs);
      const pC = evalCanopyPoint(0, zs);
      const pR = evalCanopyPoint(0.12, zs);
      skyRings.push([
        pt(pL[0], pL[1] + 0.12, zs),
        pt(pC[0], pC[1] + 0.16, zs),
        pt(pR[0], pR[1] + 0.12, zs),
        pt(pR[0], pR[1] + 0.25, zs),
        pt(pC[0], pC[1] + 0.34, zs),
        pt(pL[0], pL[1] + 0.25, zs),
      ]);
    }
    addClosedLoft(
      acc,
      skyRings,
      (_r, s) =>
        s === 3 || s === 4 ? WAYSTATION_PAVILION_MATERIAL.glass : WAYSTATION_PAVILION_MATERIAL.trim,
      WAYSTATION_PAVILION_MATERIAL.trim,
      WAYSTATION_PAVILION_MATERIAL.trim,
      30,
    );
  }

  // Longitudinal metal purlin beams tying the 5 arches together at mid-height on both flanks.
  for (const side of [-1, 1] as const) {
    for (const tPurlin of [0.38, 0.72]) {
      const pStart = evalCanopyPoint(side * tPurlin, -3.85);
      const pEnd = evalCanopyPoint(side * tPurlin, 3.05);
      addStrut(acc, pStart, pEnd, 0.08, 0.08, 8, WAYSTATION_PAVILION_MATERIAL.metal);
    }
  }
}

/** Build the sheltered -z rear windbreak wall, trailhead benches, console, and storm bollards. */
function addShelterFixtures(acc: MeshAcc): void {
  const deckY = WAYSTATION_PAVILION_SIZE.deckYM;

  // Faceted curved stone windbreak parapet along the -z rear edge (z = -4.25..-3.55 m).
  const wallSegs = 8;
  const wallRings: Vec3[][] = [];
  for (let i = 0; i <= wallSegs; i++) {
    const u = -1 + (2 * i) / wallSegs;
    const x = u * 4.4;
    const zOuter = -4.38 + 0.52 * u * u;
    const zInner = zOuter + 0.42;
    const hTop = 2.65 - 0.45 * u * u;
    wallRings.push([
      pt(x, deckY - 0.02, zOuter),
      pt(x, deckY - 0.02, zInner),
      pt(x, hTop - 0.16, zInner),
      pt(x, hTop, zInner - 0.08),
      pt(x, hTop, zOuter + 0.08),
      pt(x, hTop - 0.16, zOuter),
    ]);
  }
  addClosedLoft(
    acc,
    wallRings,
    (_r, s) =>
      s === 3 || s === 4 ? WAYSTATION_PAVILION_MATERIAL.trim : WAYSTATION_PAVILION_MATERIAL.stone,
    WAYSTATION_PAVILION_MATERIAL.stone,
    WAYSTATION_PAVILION_MATERIAL.stone,
    28,
  );

  // 3 horizontal storm-louver baffles floating cleanly above the stone parapet (y = 2.85..3.45 m).
  for (let k = 0; k < 3; k++) {
    const ly = 2.82 + k * 0.28;
    const halfW = 3.55 - k * 0.38;
    addTaperedBox(
      acc,
      0,
      -4.05,
      ly,
      ly + 0.12,
      halfW * 2,
      0.24,
      halfW * 2 - 0.12,
      0.16,
      WAYSTATION_PAVILION_MATERIAL.secondary,
      WAYSTATION_PAVILION_MATERIAL.trim,
    );
  }

  // Paired sheltered expedition trailhead benches along +/-x alcoves (`x = +/-3.75 m`).
  for (const side of [-1, 1] as const) {
    const bx = side * 3.75;
    // Sculpted bench seat plank (`z = -1.6..+1.2 m`).
    addTaperedBox(
      acc,
      bx,
      -0.2,
      deckY + 0.44,
      deckY + 0.56,
      0.62,
      2.8,
      0.66,
      2.86,
      WAYSTATION_PAVILION_MATERIAL.trim,
      WAYSTATION_PAVILION_MATERIAL.trim,
    );
    // 3 metal bench pedestals per bench.
    for (const bz of [-1.2, -0.2, 0.8]) {
      addTaperedBox(
        acc,
        bx,
        bz,
        deckY - 0.02,
        deckY + 0.45,
        0.48,
        0.14,
        0.42,
        0.12,
        WAYSTATION_PAVILION_MATERIAL.metal,
      );
    }
  }

  // Central +z-facing Expedition Wayfinder Console & Supply Locker (`z = -2.45 m`).
  addTaperedBox(
    acc,
    0,
    -2.55,
    deckY - 0.02,
    deckY + 1.04,
    1.65,
    0.72,
    1.42,
    0.58,
    WAYSTATION_PAVILION_MATERIAL.secondary,
    WAYSTATION_PAVILION_MATERIAL.metal,
  );
  // Slanted glass holographic survey map tablet facing +z.
  const screenRings: Vec3[][] = [
    [
      pt(-0.62, deckY + 1.0, -2.3),
      pt(0.62, deckY + 1.0, -2.3),
      pt(0.62, deckY + 1.12, -2.26),
      pt(-0.62, deckY + 1.12, -2.26),
    ],
    [
      pt(-0.56, deckY + 1.48, -2.72),
      pt(0.56, deckY + 1.48, -2.72),
      pt(0.56, deckY + 1.58, -2.62),
      pt(-0.56, deckY + 1.58, -2.62),
    ],
  ];
  addClosedLoft(
    acc,
    screenRings,
    (_r, s) => (s === 2 ? WAYSTATION_PAVILION_MATERIAL.glass : WAYSTATION_PAVILION_MATERIAL.metal),
    WAYSTATION_PAVILION_MATERIAL.trim,
    WAYSTATION_PAVILION_MATERIAL.accent,
    25,
  );

  // 4 perimeter storm-lantern deck bollards (`x = +/-4.65 m, z = +/-2.1 m`).
  for (const side of [-1, 1] as const) {
    for (const bz of [-2.1, 2.1]) {
      addStackedPolygon(
        acc,
        side * 4.65,
        bz,
        8,
        0,
        [
          { y: deckY - 0.02, rx: 0.2, rz: 0.2 },
          { y: deckY + 0.72, rx: 0.14, rz: 0.14 },
          { y: deckY + 1.04, rx: 0.16, rz: 0.16 },
          { y: deckY + 1.16, rx: 0.22, rz: 0.22 },
          { y: deckY + 1.24, rx: 0.08, rz: 0.08 },
        ],
        (l) =>
          l === 1
            ? WAYSTATION_PAVILION_MATERIAL.glass
            : l === 2
              ? WAYSTATION_PAVILION_MATERIAL.trim
              : WAYSTATION_PAVILION_MATERIAL.metal,
        WAYSTATION_PAVILION_MATERIAL.metal,
        WAYSTATION_PAVILION_MATERIAL.trim,
        36,
      );
    }
  }
}

/** Build the swept cantilevered beacon lantern mast rising from rear pier (`z = -5.2 m`) to `y = 8.60 m`. */
function addCantileverLanternMast(acc: MeshAcc): void {
  // Heavy stepped rear stone anchor monolith grounding the mast at z = -4.65..-5.20 m, y = 0.
  addTaperedBox(
    acc,
    0,
    -4.68,
    0.0,
    1.85,
    1.56,
    1.04,
    1.12,
    0.82,
    WAYSTATION_PAVILION_MATERIAL.stone,
    WAYSTATION_PAVILION_MATERIAL.trim,
  );

  // Swept cantilevered metal mast spine curving smoothly up and forward over the pavilion crown.
  const mastSpine: { pos: Vec3; rx: number; ry: number }[] = [
    { pos: pt(0, 1.55, -4.65), rx: 0.34, ry: 0.38 },
    { pos: pt(0, 3.05, -4.45), rx: 0.28, ry: 0.32 },
    { pos: pt(0, 4.55, -3.72), rx: 0.24, ry: 0.28 },
    { pos: pt(0, 5.85, -2.52), rx: 0.21, ry: 0.24 },
    { pos: pt(0, 6.85, -1.15), rx: 0.18, ry: 0.2 },
    { pos: pt(0, 7.36, 0.2), rx: 0.16, ry: 0.17 },
    { pos: pt(0, 7.42, 0.65), rx: 0.14, ry: 0.14 },
  ];
  addSweptProfile(
    acc,
    mastSpine,
    8,
    (ringIdx, segIdx) => {
      if (ringIdx === 3 || ringIdx === 5) return WAYSTATION_PAVILION_MATERIAL.accent;
      return segIdx % 2 === 0
        ? WAYSTATION_PAVILION_MATERIAL.metal
        : WAYSTATION_PAVILION_MATERIAL.trim;
    },
    WAYSTATION_PAVILION_MATERIAL.metal,
    Math.PI / 8,
    36,
  );

  // Paired diagonal structural tension stays bracing the cantilevered mast to the canopy arches.
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      pt(side * 0.16, 6.55, -1.55),
      pt(side * 2.15, 4.48, -2.05),
      0.048,
      0.056,
      8,
      WAYSTATION_PAVILION_MATERIAL.metal,
    );
    addStrut(
      acc,
      pt(side * 0.14, 7.12, -0.35),
      pt(side * 1.95, 4.72, -0.3),
      0.044,
      0.052,
      8,
      WAYSTATION_PAVILION_MATERIAL.metal,
    );
  }

  // Cross-arm anemometer & weather telemetry sensor boom (`y = 6.95 m`, pairing with `#2477`).
  addStrut(
    acc,
    pt(-1.15, 6.95, -0.82),
    pt(1.15, 6.95, -0.82),
    0.042,
    0.042,
    8,
    WAYSTATION_PAVILION_MATERIAL.metal,
  );
  for (const side of [-1, 1] as const) {
    addStackedPolygon(
      acc,
      side * 1.12,
      -0.82,
      8,
      0,
      [
        { y: 6.92, rx: 0.08, rz: 0.08 },
        { y: 7.16, rx: 0.12, rz: 0.12 },
        { y: 7.28, rx: 0.05, rz: 0.05 },
      ],
      () => WAYSTATION_PAVILION_MATERIAL.accent,
      WAYSTATION_PAVILION_MATERIAL.metal,
      WAYSTATION_PAVILION_MATERIAL.accent,
      36,
    );
  }

  // Cantilevered Beacon Lantern Housing & Spire Finial centered at `(0, 7.15..8.60 m, +0.62 m)`.
  const lx = 0;
  const lz = 0.62;
  // Lower collar & faceted glass beacon crystal core.
  addStackedPolygon(
    acc,
    lx,
    lz,
    10,
    0,
    [
      { y: 6.92, rx: 0.14, rz: 0.14 },
      { y: 7.12, rx: 0.36, rz: 0.36 },
      { y: 7.26, rx: 0.44, rz: 0.44 },
      { y: 7.72, rx: 0.44, rz: 0.44 },
      { y: 7.9, rx: 0.56, rz: 0.56 },
      { y: 8.12, rx: 0.28, rz: 0.28 },
      { y: 8.38, rx: 0.1, rz: 0.1 },
      { y: WAYSTATION_PAVILION_SIZE.heightM, rx: 0.025, rz: 0.025 },
    ],
    (l) => {
      if (l === 2) return WAYSTATION_PAVILION_MATERIAL.glass;
      if (l === 3 || l === 4) return WAYSTATION_PAVILION_MATERIAL.trim;
      if (l === 5) return WAYSTATION_PAVILION_MATERIAL.accent;
      return WAYSTATION_PAVILION_MATERIAL.metal;
    },
    WAYSTATION_PAVILION_MATERIAL.metal,
    WAYSTATION_PAVILION_MATERIAL.accent,
    36,
  );

  // 4 vertical metal lantern cage guard ribs framing the faceted glass beacon core.
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * TAU + Math.PI / 4;
    const rx = Math.cos(a) * 0.47;
    const rz = Math.sin(a) * 0.47;
    addStrut(
      acc,
      pt(lx + rx, 7.18, lz + rz),
      pt(lx + rx, 7.88, lz + rz),
      0.036,
      0.036,
      6,
      WAYSTATION_PAVILION_MATERIAL.metal,
    );
  }
}

/** Build the complete Waystation Pavilion model `{ mesh, materials }` for `tools/models`. */
export function buildWaystationPavilionModel(): WaystationPavilionModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addPlinthAndLandingPad(acc);
  addCanopyStructure(acc);
  addShelterFixtures(acc);
  addCantileverLanternMast(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: WAYSTATION_PAVILION_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildWaystationPavilion(): SourceMesh {
  return buildWaystationPavilionModel().mesh;
}

export default buildWaystationPavilionModel;
