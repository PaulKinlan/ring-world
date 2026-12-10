// Procedural Ring-Sea Coastal Lighthouse & Tide Beacon Spire generator (`ModelKind = 'station'`).
//
// Maritime silhouette: a 6.0 m wide x 15.0 m tall x 6.0 m deep coastal lighthouse & tide beacon
// spire pairing with turquoise->cobalt water bathymetry (`#2496`) and `archipelago-v1` islands:
//   - Stepped octagonal wave-breaking stone plinth resting flush on y = 0 with armored storm
//     buttresses and a forward +z entry stair landing
//   - Tapered 24-sided ribbed coastal tower with bold daymark bands, 8 vertical structural ribs,
//     3 recessed porthole window frames, and a projecting +z sheltered entry portico
//   - Cantilevered circular gallery deck (`y = 10.6..11.2 m`) braced by 12 curved corbel brackets
//     and ringed by a metal safety balustrade with 12 stanchions
//   - Panoramic faceted `glass` Fresnel lantern chamber framed by 12 helical/vertical metal mullions,
//     enclosing a faceted inner crystal Fresnel beacon drum
//   - Ribbed storm cupola dome, ventilator ball, and zenith lightning/tide-beacon spire to y = 15.0 m
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   entry portico & approach steps facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const LIGHTHOUSE_SPIRE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `LIGHTHOUSE_SPIRE_MATERIALS`. */
export const LIGHTHOUSE_SPIRE_MATERIAL = {
  /** Primary light-colored lighthouse tower masonry & entry portico roof. */
  primary: 0,
  /** Contrasting lower tower skirt, gallery soffit, and recessed porthole wells. */
  secondary: 1,
  /** Bold maritime daymark stripes, portico beacon band, and crown ventilator ball. */
  accent: 2,
  /** Gallery balustrade, corbel brackets, lantern astragals, storm cupola, and spire mast. */
  metal: 3,
  /** Tower belt courses, gallery deck curb, porthole bezels, and vertical rib moldings. */
  trim: 4,
  /** Stepped octagonal breakwater plinth, storm buttresses, and +z approach steps. */
  stone: 5,
  /** Panoramic Fresnel lantern glazing, internal crystal drum, and tower portholes. */
  glass: 6,
} as const;

export type LighthouseSpireMaterialId =
  (typeof LIGHTHOUSE_SPIRE_MATERIAL)[keyof typeof LIGHTHOUSE_SPIRE_MATERIAL];

/** Nominal bounding dimensions of the Coastal Lighthouse Spire (metres). */
export const LIGHTHOUSE_SPIRE_SIZE = {
  widthM: 6.0,
  heightM: 15.0,
  depthM: 6.0,
} as const;

export interface LighthouseSpireModel {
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
  readonly mat: LighthouseSpireMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: LighthouseSpireMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => LighthouseSpireMaterialId,
  capStartMat: LighthouseSpireMaterialId,
  capEndMat: LighthouseSpireMaterialId,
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

/** Emit a closed cyclic revolved ring around the Y axis. */
function addRevolvedRing(
  acc: MeshAcc,
  sectors: number,
  phaseRad: number,
  profile: readonly { r: number; y: number }[],
  matFn: (sectorIdx: number, profIdx: number) => LighthouseSpireMaterialId,
  creaseDeg = 36,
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

/** Emit a stacked polygonal prism (vertical loft with closed bottom and top caps). */
function addStackedPolygon(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  phaseRad: number,
  layers: readonly { y: number; rx: number; rz: number }[],
  sideMatFn: (layerIdx: number, sideIdx: number) => LighthouseSpireMaterialId,
  botMat: LighthouseSpireMaterialId,
  topMat: LighthouseSpireMaterialId,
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
  mat: LighthouseSpireMaterialId,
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

/** Build the stepped octagonal stone breakwater plinth (`r = 3.0 m`, `y = 0.0..1.75 m`) + +z portico. */
function addBreakwaterPlinthAndPortico(acc: MeshAcc): void {
  // Stepped armored stone breakwater base resting flush on y = 0.000 m (`6.0 m` diameter!).
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    Math.PI / 16,
    [
      { y: 0.0, rx: 3.0, rz: 3.0 },
      { y: 0.65, rx: 2.92, rz: 2.92 },
      { y: 0.85, rx: 2.68, rz: 2.68 },
      { y: 1.55, rx: 2.48, rz: 2.48 },
      { y: 1.75, rx: 2.26, rz: 2.26 },
    ],
    (l) => (l === 1 || l === 3 ? LIGHTHOUSE_SPIRE_MATERIAL.trim : LIGHTHOUSE_SPIRE_MATERIAL.stone),
    LIGHTHOUSE_SPIRE_MATERIAL.stone,
    LIGHTHOUSE_SPIRE_MATERIAL.stone,
    30,
  );

  // 8 heavy radial storm-wave buttress spurs around the plinth (leaving +z clear for entry stairs).
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU;
    if (k === 2) continue; // +z reserved for sheltered entry portico & stairs!
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const tz = ca;
    const makeSpur = (y: number, rIn: number, rOut: number, hw: number): Vec3[] => [
      pt(ca * rIn - tx * hw, y, sa * rIn - tz * hw),
      pt(ca * rOut - tx * (hw * 0.6), y, sa * rOut - tz * (hw * 0.6)),
      pt(ca * rOut + tx * (hw * 0.6), y, sa * rOut + tz * (hw * 0.6)),
      pt(ca * rIn + tx * hw, y, sa * rIn + tz * hw),
    ];
    addClosedLoft(
      acc,
      [
        makeSpur(0.0, 2.2, 2.96, 0.34),
        makeSpur(1.15, 2.1, 2.62, 0.28),
        makeSpur(2.45, 1.95, 2.24, 0.2),
      ],
      (r) => (r === 1 ? LIGHTHOUSE_SPIRE_MATERIAL.trim : LIGHTHOUSE_SPIRE_MATERIAL.stone),
      LIGHTHOUSE_SPIRE_MATERIAL.stone,
      LIGHTHOUSE_SPIRE_MATERIAL.trim,
      26,
    );
  }

  // Sheltered entry portico & stepped stone approach stairs facing +z (`z = +1.7..+3.08 m`).
  const makePorticoRing = (z: number, hw: number, hWall: number, hPeak: number): Vec3[] => [
    pt(-hw, 0.65, z),
    pt(hw, 0.65, z),
    pt(hw, hWall, z),
    pt(0, hPeak, z),
    pt(-hw, hWall, z),
  ];
  addClosedLoft(
    acc,
    [
      makePorticoRing(1.62, 1.04, 3.15, 3.82),
      makePorticoRing(2.64, 0.96, 3.05, 3.68),
      makePorticoRing(2.96, 0.88, 2.92, 3.48),
    ],
    (r, s) => {
      if (s === 2 || s === 3) return LIGHTHOUSE_SPIRE_MATERIAL.primary;
      if (r === 1 && (s === 1 || s === 4)) return LIGHTHOUSE_SPIRE_MATERIAL.accent;
      return LIGHTHOUSE_SPIRE_MATERIAL.stone;
    },
    LIGHTHOUSE_SPIRE_MATERIAL.stone,
    LIGHTHOUSE_SPIRE_MATERIAL.trim,
    28,
  );

  // Recessed armored entry door & glass transom window on the +z portico face.
  addClosedLoft(
    acc,
    [
      [pt(-0.48, 0.82, 2.94), pt(0.48, 0.82, 2.94), pt(0.48, 2.46, 2.94), pt(-0.48, 2.46, 2.94)],
      [pt(-0.42, 0.88, 3.01), pt(0.42, 0.88, 3.01), pt(0.42, 2.4, 3.01), pt(-0.42, 2.4, 3.01)],
    ],
    () => LIGHTHOUSE_SPIRE_MATERIAL.metal,
    LIGHTHOUSE_SPIRE_MATERIAL.metal,
    LIGHTHOUSE_SPIRE_MATERIAL.glass,
    24,
  );

  // 3 stepped stone entry stairs descending on the +z face down to y = 0.000 m.
  for (let s = 0; s < 3; s++) {
    const y0 = s * 0.24;
    const y1 = (s + 1) * 0.24;
    const zBack = 2.68;
    const zFront = 3.14 - s * 0.14;
    const hw = 0.84 - s * 0.04;
    addClosedLoft(
      acc,
      [
        [pt(-hw, y0, zBack), pt(hw, y0, zBack), pt(hw, y0, zFront), pt(-hw, y0, zFront)],
        [pt(-hw, y1, zBack), pt(hw, y1, zBack), pt(hw, y1, zFront), pt(-hw, y1, zFront)],
      ],
      () => LIGHTHOUSE_SPIRE_MATERIAL.stone,
      LIGHTHOUSE_SPIRE_MATERIAL.stone,
      LIGHTHOUSE_SPIRE_MATERIAL.trim,
      24,
    );
  }
}

/** Build the tapered 24-sided ribbed coastal tower with bold daymark stripes and portholes (`y = 1.7..10.7 m`). */
function addTaperedRibbedTower(acc: MeshAcc): void {
  // 36-sided smoothly tapered lighthouse masonry shaft with classic bold maritime daymark bands.
  addStackedPolygon(
    acc,
    0,
    0,
    36,
    Math.PI / 36,
    [
      { y: 1.65, rx: 2.22, rz: 2.22 },
      { y: 3.1, rx: 2.02, rz: 2.02 },
      { y: 4.55, rx: 1.88, rz: 1.88 },
      { y: 5.95, rx: 1.74, rz: 1.74 },
      { y: 7.35, rx: 1.61, rz: 1.61 },
      { y: 8.75, rx: 1.49, rz: 1.49 },
      { y: 9.85, rx: 1.41, rz: 1.41 },
      { y: 10.65, rx: 1.38, rz: 1.38 },
    ],
    (l) => {
      if (l === 0) return LIGHTHOUSE_SPIRE_MATERIAL.secondary;
      if (l === 2 || l === 4) return LIGHTHOUSE_SPIRE_MATERIAL.accent;
      if (l === 6) return LIGHTHOUSE_SPIRE_MATERIAL.trim;
      return LIGHTHOUSE_SPIRE_MATERIAL.primary;
    },
    LIGHTHOUSE_SPIRE_MATERIAL.stone,
    LIGHTHOUSE_SPIRE_MATERIAL.trim,
    42,
  );

  // 8 full-height tapered external vertical ribs running cleanly up the lighthouse facade.
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      pt(ca * 2.16, 1.72, sa * 2.16),
      pt(ca * 1.42, 10.48, sa * 1.42),
      0.13,
      0.085,
      12,
      LIGHTHOUSE_SPIRE_MATERIAL.trim,
    );
  }

  // 3 projecting circular brass/metal porthole windows climbing the +z seaward face (`y = 5.2, 7.0, 8.8 m`).
  for (const [py, rTower] of [
    [5.25, 1.81],
    [7.0, 1.64],
    [8.75, 1.49],
  ] as const) {
    for (const dir of [-1, 1] as const) {
      const z0 = dir * (rTower - 0.06);
      const z1 = dir * (rTower + 0.14);
      const z2 = dir * (rTower + 0.18);
      const makeRing = (z: number, r: number): Vec3[] => {
        const ring: Vec3[] = [];
        for (let s = 0; s < 12; s++) {
          const a = (s / 12) * TAU;
          ring.push(pt(Math.cos(a) * r, py + Math.sin(a) * r, z));
        }
        return ring;
      };
      addClosedLoft(
        acc,
        [makeRing(z0, 0.34), makeRing(z1, 0.3), makeRing(z2, 0.22)],
        (r) => (r === 0 ? LIGHTHOUSE_SPIRE_MATERIAL.metal : LIGHTHOUSE_SPIRE_MATERIAL.trim),
        LIGHTHOUSE_SPIRE_MATERIAL.secondary,
        LIGHTHOUSE_SPIRE_MATERIAL.glass,
        36,
      );
    }
  }
}

/** Build the cantilevered gallery deck, 12 corbel brackets, metal balustrade, Fresnel lantern, and spire (`y = 15.0 m`). */
function addGalleryLanternAndSpire(acc: MeshAcc): void {
  // Cantilevered circular gallery deck flaring out to r = 2.26 m (`y = 10.2..11.15 m`).
  addStackedPolygon(
    acc,
    0,
    0,
    36,
    Math.PI / 36,
    [
      { y: 10.18, rx: 1.4, rz: 1.4 },
      { y: 10.65, rx: 1.88, rz: 1.88 },
      { y: 10.85, rx: 2.26, rz: 2.26 },
      { y: 11.14, rx: 2.26, rz: 2.26 },
      { y: 11.2, rx: 2.16, rz: 2.16 },
    ],
    (l) => {
      if (l === 0) return LIGHTHOUSE_SPIRE_MATERIAL.secondary;
      if (l === 2) return LIGHTHOUSE_SPIRE_MATERIAL.metal;
      return LIGHTHOUSE_SPIRE_MATERIAL.trim;
    },
    LIGHTHOUSE_SPIRE_MATERIAL.secondary,
    LIGHTHOUSE_SPIRE_MATERIAL.stone,
    34,
  );

  // 12 curved corbel support brackets under the cantilevered gallery deck.
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      pt(ca * 1.4, 9.75, sa * 1.4),
      pt(ca * 2.1, 10.82, sa * 2.1),
      0.085,
      0.075,
      12,
      LIGHTHOUSE_SPIRE_MATERIAL.metal,
    );
  }

  // Gallery deck safety balustrade: 12 vertical metal stanchions + twin circumferential handrails.
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU;
    const ca = Math.cos(a) * 2.12;
    const sa = Math.sin(a) * 2.12;
    addStrut(
      acc,
      pt(ca, 11.12, sa),
      pt(ca, 12.02, sa),
      0.042,
      0.038,
      12,
      LIGHTHOUSE_SPIRE_MATERIAL.metal,
    );
  }
  for (const ry of [11.58, 12.0]) {
    addRevolvedRing(
      acc,
      36,
      0,
      [
        { r: 2.08, y: ry - 0.035 },
        { r: 2.16, y: ry - 0.035 },
        { r: 2.16, y: ry + 0.035 },
        { r: 2.08, y: ry + 0.035 },
      ],
      () => LIGHTHOUSE_SPIRE_MATERIAL.metal,
      34,
    );
  }

  // Panoramic Fresnel lantern pedestal & faceted glass lantern chamber (`y = 11.18..13.52 m`).
  addStackedPolygon(
    acc,
    0,
    0,
    36,
    Math.PI / 36,
    [
      { y: 11.18, rx: 1.52, rz: 1.52 },
      { y: 11.82, rx: 1.48, rz: 1.48 },
      { y: 11.9, rx: 1.42, rz: 1.42 },
      { y: 13.38, rx: 1.42, rz: 1.42 },
      { y: 13.56, rx: 1.62, rz: 1.62 },
    ],
    (l) => {
      if (l === 2) return LIGHTHOUSE_SPIRE_MATERIAL.glass;
      if (l === 0) return LIGHTHOUSE_SPIRE_MATERIAL.metal;
      return LIGHTHOUSE_SPIRE_MATERIAL.trim;
    },
    LIGHTHOUSE_SPIRE_MATERIAL.metal,
    LIGHTHOUSE_SPIRE_MATERIAL.metal,
    38,
  );

  // 12 vertical metal astragal cage ribs framing the panoramic Fresnel lantern glass.
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU + Math.PI / 12;
    const ca = Math.cos(a) * 1.46;
    const sa = Math.sin(a) * 1.46;
    addStrut(
      acc,
      pt(ca, 11.82, sa),
      pt(ca, 13.5, sa),
      0.048,
      0.044,
      12,
      LIGHTHOUSE_SPIRE_MATERIAL.metal,
    );
  }

  // Internal faceted Fresnel crystal lens drum centered inside the lantern chamber.
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    0,
    [
      { y: 12.02, rx: 0.56, rz: 0.56 },
      { y: 12.22, rx: 0.78, rz: 0.78 },
      { y: 12.64, rx: 0.88, rz: 0.88 },
      { y: 13.06, rx: 0.78, rz: 0.78 },
      { y: 13.24, rx: 0.52, rz: 0.52 },
    ],
    (l) =>
      l === 1 || l === 2 ? LIGHTHOUSE_SPIRE_MATERIAL.glass : LIGHTHOUSE_SPIRE_MATERIAL.accent,
    LIGHTHOUSE_SPIRE_MATERIAL.metal,
    LIGHTHOUSE_SPIRE_MATERIAL.metal,
    38,
  );

  // Ribbed storm cupola dome, accent ventilator ball, and lightning/tide-beacon spire to y = 15.00 m!
  addStackedPolygon(
    acc,
    0,
    0,
    36,
    Math.PI / 36,
    [
      { y: 13.54, rx: 1.56, rz: 1.56 },
      { y: 13.88, rx: 1.32, rz: 1.32 },
      { y: 14.18, rx: 0.82, rz: 0.82 },
      { y: 14.36, rx: 0.34, rz: 0.34 },
      { y: 14.54, rx: 0.42, rz: 0.42 },
      { y: 14.72, rx: 0.24, rz: 0.24 },
      { y: LIGHTHOUSE_SPIRE_SIZE.heightM, rx: 0.035, rz: 0.035 },
    ],
    (l) => {
      if (l === 3 || l === 4) return LIGHTHOUSE_SPIRE_MATERIAL.accent;
      if (l === 5) return LIGHTHOUSE_SPIRE_MATERIAL.trim;
      return LIGHTHOUSE_SPIRE_MATERIAL.metal;
    },
    LIGHTHOUSE_SPIRE_MATERIAL.metal,
    LIGHTHOUSE_SPIRE_MATERIAL.accent,
    40,
  );
}

/** Build the complete Ring-Sea Coastal Lighthouse Spire model `{ mesh, materials }`. */
export function buildLighthouseSpireModel(): LighthouseSpireModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addBreakwaterPlinthAndPortico(acc);
  addTaperedRibbedTower(acc);
  addGalleryLanternAndSpire(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: LIGHTHOUSE_SPIRE_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildLighthouseSpire(): SourceMesh {
  return buildLighthouseSpireModel().mesh;
}

export default buildLighthouseSpireModel;
