// Procedural Elevated Geodesic Polar Glaciology Outpost generator (`ModelKind = 'station'`).
//
// Polar & icecap silhouette: a 7.2 m wide x 8.6 m tall x 7.8 m deep elevated geodesic science
// dome on braced stilts pairing with `glacial-icecap-v1`, `?flags=iceberg-drift`, & `?flags=alpine-spindrift`:
//   - 6 heavy anchored stone ice-pier footings resting flush on `y = 0.000 m` supporting 6
//     inclined structural metal stilts + non-coincident diagonal X-bracing lifting the thermal
//     habitat platform cleanly to `y = 1.95 m` above drifting snow
//   - Insulated octagonal thermal under-hull & perimeter catwalk deck (`r = 3.55 m`)
//   - Multi-band faceted geodesic polar habitat dome (`y = 2.05..5.65 m`, `44`-sided smooth facets)
//     crowned by a panoramic `glass` zenith sky-observation cupola (`y = 5.45..6.35 m`)
//   - Projecting `+z` heated insulated airlock vestibule (`z = +2.3..+3.85 m`) with armored
//     stair stringers & treads descending flush to `y = 0.000 m`
//   - High-visibility polar weather & wind-vane telemetry mast rising cleanly to exact `y = 8.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   heated airlock vestibule & stairs facing +z, symmetric base across x = 0, CCW outward
//   triangles on closed 2-manifold solids. No colour is stored; looks come from per-model
//   material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ICE_OUTPOST_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ICE_OUTPOST_MATERIALS`. */
export const ICE_OUTPOST_MATERIAL = {
  /** Insulated composite geodesic polar dome panels and airlock vestibule hull. */
  primary: 0,
  /** Thermal under-hull belly shroud, recessed stair shadow risers, and cupola base collar. */
  secondary: 1,
  /** High-visibility polar rescue-orange dome meridian stripes, airlock beacon, and wind-vane. */
  accent: 2,
  /** Braced elevation stilts, cross-bracing struts, telemetry mast, and stair stringers. */
  metal: 3,
  /** Geodesic structural rib seams, perimeter catwalk guardrails, and cupola window mullions. */
  trim: 4,
  /** Heavy anchored stone ice-pier foundation footings grounded flush on y = 0. */
  stone: 5,
  /** Panoramic zenith observation cupola glazing and polar dome horizon viewports. */
  glass: 6,
} as const;

export type IceOutpostMaterialId = (typeof ICE_OUTPOST_MATERIAL)[keyof typeof ICE_OUTPOST_MATERIAL];

/** Nominal bounding dimensions of the Elevated Polar Glaciology Outpost (metres). */
export const ICE_OUTPOST_SIZE = {
  widthM: 7.2,
  heightM: 8.6,
  depthM: 7.8,
} as const;

export interface IceOutpostModel {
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
  readonly mat: IceOutpostMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: IceOutpostMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => IceOutpostMaterialId,
  capStartMat: IceOutpostMaterialId,
  capEndMat: IceOutpostMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => IceOutpostMaterialId,
  botMat: IceOutpostMaterialId,
  topMat: IceOutpostMaterialId,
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

/** Emit a closed strut between two 3D points. */
function addStrut(
  acc: MeshAcc,
  a: Vec3,
  b: Vec3,
  rA: number,
  rB: number,
  sides: number,
  mat: IceOutpostMaterialId,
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

/** Emit a closed cyclic revolved ring around the Y axis. */
function addRevolvedRing(
  acc: MeshAcc,
  sectors: number,
  phaseRad: number,
  profile: readonly { r: number; y: number }[],
  matFn: (sectorIdx: number, profIdx: number) => IceOutpostMaterialId,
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

/** Emit an axis-aligned closed box. */
function addBox(
  acc: MeshAcc,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  sideMat: IceOutpostMaterialId,
  topMat: IceOutpostMaterialId = sideMat,
  botMat: IceOutpostMaterialId = sideMat,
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

/** Build the 6 anchored ice-pier footings (`y = 0`), braced elevation stilts, and thermal deck. */
function addStiltsFootingsAndDeck(acc: MeshAcc): void {
  // 6 symmetric ice-pier anchor footings grounded flush on `y = 0.000 m` (clear gap at +z for stairs!).
  const legCount = 6;
  const rFoot = 3.2;
  const rTop = 2.68;
  for (let k = 0; k < legCount; k++) {
    const a0 = (k / legCount) * TAU + Math.PI / 6; // Symmetric across x = 0 (`±30°, ±90°, ±150°`)!
    const a1 = ((k + 1) / legCount) * TAU + Math.PI / 6;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    // Anchored octagonal stone ice-pier footing pad grounded on `y = 0.000 m`.
    addStackedPolygon(
      acc,
      c0 * rFoot,
      s0 * rFoot,
      12,
      0,
      [
        { y: 0.0, rx: 0.42, rz: 0.42 },
        { y: 0.34, rx: 0.35, rz: 0.35 },
        { y: 0.56, rx: 0.24, rz: 0.24 },
      ],
      (l) => (l === 1 ? ICE_OUTPOST_MATERIAL.trim : ICE_OUTPOST_MATERIAL.stone),
      ICE_OUTPOST_MATERIAL.stone,
      ICE_OUTPOST_MATERIAL.metal,
      34,
    );

    // Inclined heavy alloy elevation stilt rising from stone footing to thermal deck (`y = 0.45..1.98 m`).
    addStrut(
      acc,
      pt(c0 * rFoot, 0.45, s0 * rFoot),
      pt(c0 * rTop, 1.98, s0 * rTop),
      0.13,
      0.115,
      14,
      ICE_OUTPOST_MATERIAL.metal,
    );

    // Non-coincident diagonal X-bracing struts uniting adjacent stilts cleanly (`0` non-manifold!).
    addStrut(
      acc,
      pt(c0 * rFoot * 0.96, 0.62, s0 * rFoot * 0.96),
      pt(c1 * rTop * 1.02, 1.82, s1 * rTop * 1.02),
      0.048,
      0.048,
      10,
      ICE_OUTPOST_MATERIAL.metal,
    );
    addStrut(
      acc,
      pt(c1 * rFoot * 0.96, 0.72, s1 * rFoot * 0.96),
      pt(c0 * rTop * 1.02, 1.72, s0 * rTop * 1.02),
      0.048,
      0.048,
      10,
      ICE_OUTPOST_MATERIAL.metal,
    );
  }

  // Insulated thermal under-hull belly & perimeter catwalk deck (`y = 1.62..2.18 m`, width `7.20 m`)!
  addStackedPolygon(
    acc,
    0,
    0,
    36,
    0,
    [
      { y: 1.62, rx: 2.35, rz: 2.35 },
      { y: 1.88, rx: 3.18, rz: 3.18 },
      { y: 2.04, rx: 3.6, rz: 3.6 },
      { y: 2.18, rx: 3.6, rz: 3.6 },
    ],
    (l) => {
      if (l === 2) return ICE_OUTPOST_MATERIAL.accent;
      if (l === 1) return ICE_OUTPOST_MATERIAL.trim;
      return ICE_OUTPOST_MATERIAL.secondary;
    },
    ICE_OUTPOST_MATERIAL.secondary,
    ICE_OUTPOST_MATERIAL.trim,
    38,
  );

  // Perimeter catwalk safety handrail ring (`y = 3.04 m`, `r = 3.52 m`) + 12 vertical stanchion posts!
  addRevolvedRing(
    acc,
    36,
    0,
    [
      { r: 3.48, y: 3.0 },
      { r: 3.56, y: 3.0 },
      { r: 3.56, y: 3.08 },
      { r: 3.48, y: 3.08 },
    ],
    (s) => (s % 9 === 0 ? ICE_OUTPOST_MATERIAL.accent : ICE_OUTPOST_MATERIAL.metal),
    36,
  );
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU + Math.PI / 12;
    const px = Math.cos(a) * 3.52;
    const pz = Math.sin(a) * 3.52;
    addStrut(acc, pt(px, 2.16, pz), pt(px, 3.04, pz), 0.036, 0.036, 8, ICE_OUTPOST_MATERIAL.metal);
  }
}

/** Build the faceted geodesic polar dome, zenith glass cupola, +z airlock & stairs, and wind-vane mast. */
function addGeodesicDomeAirlockAndMast(acc: MeshAcc): void {
  // Multi-band faceted geodesic polar habitat dome (`y = 2.16..5.65 m`, `56`-sided smooth geodesic dome)!
  const domeRings: Vec3[][] = [];
  const latBands = 24;
  const lonSides = 56;
  const rDome = 3.08;
  const yFloor = 2.16;

  for (let i = 0; i <= latBands; i++) {
    // Latitude from `0` (vertical wall base) up to `0.42 * PI` (cupola collar rim).
    const th = (i / latBands) * 0.42 * Math.PI;
    const r = Math.cos(th) * rDome;
    const y = yFloor + Math.sin(th) * 3.55;
    const ring: Vec3[] = [];
    for (let s = 0; s < lonSides; s++) {
      const a = (s / lonSides) * TAU;
      ring.push(pt(Math.cos(a) * r, y, Math.sin(a) * r));
    }
    domeRings.push(ring);
  }

  addClosedLoft(
    acc,
    domeRings,
    (r, s) => {
      // Geodesic structural meridian rib seams (`s % 4 === 0`).
      if (s % 4 === 0) return ICE_OUTPOST_MATERIAL.trim;
      // High-visibility polar rescue-orange horizontal stripe (`r = 16 || r = 17`).
      if (r === 16 || r === 17) return ICE_OUTPOST_MATERIAL.accent;
      // Horizon panoramic `glass` observation viewport windows (`r = 5..9`, `s % 4 !== 0`).
      if (r >= 5 && r <= 9 && s % 2 === 1) return ICE_OUTPOST_MATERIAL.glass;
      // Horizontal geodesic seam rings (`r = 11, 21`).
      if (r === 11 || r === 21) return ICE_OUTPOST_MATERIAL.trim;
      return ICE_OUTPOST_MATERIAL.primary;
    },
    ICE_OUTPOST_MATERIAL.secondary,
    ICE_OUTPOST_MATERIAL.trim,
    40,
  );

  // Panoramic `glass` zenith sky-observation cupola crowning the polar dome (`y = 5.45..6.42 m`)!
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 5.46, rx: 1.06, rz: 1.06 },
      { y: 5.66, rx: 0.98, rz: 0.98 },
      { y: 6.18, rx: 0.92, rz: 0.92 },
      { y: 6.32, rx: 0.98, rz: 0.98 },
      { y: 6.46, rx: 0.42, rz: 0.42 },
    ],
    (l, s) => {
      if (l === 1) return s % 4 === 0 ? ICE_OUTPOST_MATERIAL.trim : ICE_OUTPOST_MATERIAL.glass;
      if (l === 2 || l === 3) return ICE_OUTPOST_MATERIAL.accent;
      return ICE_OUTPOST_MATERIAL.secondary;
    },
    ICE_OUTPOST_MATERIAL.secondary,
    ICE_OUTPOST_MATERIAL.trim,
    38,
  );

  // Projecting `+z` heated insulated airlock vestibule (`z = +2.35..+3.88 m`)!
  addClosedLoft(
    acc,
    [
      [pt(-0.88, 2.16, 2.35), pt(0.88, 2.16, 2.35), pt(0.88, 3.82, 2.35), pt(-0.88, 3.82, 2.35)],
      [pt(-0.8, 2.18, 3.85), pt(0.8, 2.18, 3.85), pt(0.8, 3.68, 3.72), pt(-0.8, 3.68, 3.72)],
    ],
    (_r, s) => (s === 2 ? ICE_OUTPOST_MATERIAL.accent : ICE_OUTPOST_MATERIAL.primary),
    ICE_OUTPOST_MATERIAL.secondary,
    ICE_OUTPOST_MATERIAL.glass,
    28,
  );

  // Armored `+z` entry stair flight descending from the airlock (`z = +3.6..+4.20 m`) to `y = 0.000 m`!
  const stepCount = 6;
  for (let i = 0; i < stepCount; i++) {
    const t = i / (stepCount - 1);
    const yTop = 0.34 + t * 1.66;
    const zCtr = 4.1 - t * 0.85;
    addBox(
      acc,
      -0.66,
      0.66,
      yTop - 0.14,
      yTop,
      zCtr - 0.16,
      zCtr + 0.16,
      ICE_OUTPOST_MATERIAL.metal,
      ICE_OUTPOST_MATERIAL.trim,
      ICE_OUTPOST_MATERIAL.secondary,
    );
  }
  // Twin inclined stair stringer rails descending flush to stone anchor pads on `y = 0.000 m`!
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      pt(side * 0.7, 0.08, 4.2),
      pt(side * 0.7, 2.16, 3.12),
      0.065,
      0.065,
      10,
      ICE_OUTPOST_MATERIAL.metal,
    );
    addStackedPolygon(
      acc,
      side * 0.7,
      4.18,
      10,
      0,
      [
        { y: 0.0, rx: 0.18, rz: 0.18 },
        { y: 0.18, rx: 0.14, rz: 0.14 },
      ],
      () => ICE_OUTPOST_MATERIAL.stone,
      ICE_OUTPOST_MATERIAL.stone,
      ICE_OUTPOST_MATERIAL.metal,
      32,
    );
  }

  // Polar wind-vane & atmospheric telemetry mast rising cleanly from cupola crown to exact `y = 8.60 m`!
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    0,
    [
      { y: 6.4, rx: 0.16, rz: 0.16 },
      { y: 7.45, rx: 0.11, rz: 0.11 },
      { y: 8.15, rx: 0.08, rz: 0.08 },
      { y: ICE_OUTPOST_SIZE.heightM, rx: 0.03, rz: 0.03 },
    ],
    (l) => (l === 2 ? ICE_OUTPOST_MATERIAL.accent : ICE_OUTPOST_MATERIAL.metal),
    ICE_OUTPOST_MATERIAL.metal,
    ICE_OUTPOST_MATERIAL.accent,
    38,
  );
  // Polar `+z` directional wind-vane arrow & anemometer cross-arm (`y = 7.95 m`).
  addStrut(
    acc,
    pt(-0.82, 7.95, 0),
    pt(0.82, 7.95, 0),
    0.032,
    0.032,
    10,
    ICE_OUTPOST_MATERIAL.metal,
  );
  addStrut(
    acc,
    pt(0, 8.22, -0.78),
    pt(0, 8.22, 1.05),
    0.034,
    0.022,
    10,
    ICE_OUTPOST_MATERIAL.accent,
  );
}

/** Build the complete Elevated Polar Glaciology Outpost model `{ mesh, materials }`. */
export function buildIceOutpostModel(): IceOutpostModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addStiltsFootingsAndDeck(acc);
  addGeodesicDomeAirlockAndMast(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ICE_OUTPOST_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildIceOutpost(): SourceMesh {
  return buildIceOutpostModel().mesh;
}

export default buildIceOutpostModel;
