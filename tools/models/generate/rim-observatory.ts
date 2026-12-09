// Procedural Highland Rim-Wall Observatory Dome generator (`ModelKind = 'station'`).
//
// Astronomical silhouette: an 11.0 m wide x 9.2 m tall x 11.0 m deep Highland Rim-Wall
// Observatory Dome (`ModelKind = 'station'`):
//   - Heavy stepped octagonal stone foundation drum (`r = 5.35 m`, `11.0 m` footprint) resting
//     flush on y = 0, with a projecting +z sheltered entry portico & stone approach steps
//   - Cantilevered elevated observation catwalk (`y = 3.65..4.15 m`) braced by 12 corbel struts
//     and enclosed by a 12-stanchion metal safety balustrade with twin handrails
//   - Ribbed metallic shuttered observatory dome (`y = 4.1..8.35 m`, 32-sided hemispherical
//     shell + 12 structural meridian ribs + twin arched viewing-slit shutter rails)
//   - Protruding stepped optical telescope barrel & faceted `glass` objective lens emerging
//     through the dome slit, aimed skyward (+z, +y) toward the overhead Ringworld Arch
//   - Flanking telemetry & deep-sky radio antenna mast on the rear deck rising cleanly to y = 9.20 m
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   entry portico & telescope viewing slit facing +z, symmetric across x = 0, CCW outward
//   triangles on closed 2-manifold solids. No colour is stored; looks come from per-model
//   material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const RIM_OBSERVATORY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `RIM_OBSERVATORY_MATERIALS`. */
export const RIM_OBSERVATORY_MATERIAL = {
  /** Ribbed metallic observatory dome shell panels and portico roof. */
  primary: 0,
  /** Recessed observatory drum wall, shutter tracks, and telescope hood lining. */
  secondary: 1,
  /** Telescope calibration rings, portico beacon band, and telemetry spire tip. */
  accent: 2,
  /** Catwalk balustrade, corbel struts, dome ribs, telescope barrel, and antenna mast. */
  metal: 3,
  /** Catwalk deck curb, shutter moldings, portico door frame, and foundation copings. */
  trim: 4,
  /** Heavy octagonal highland stone foundation plinth, buttresses, and +z steps. */
  stone: 5,
  /** Skyward optical telescope objective lens, portico transom, and control bay viewports. */
  glass: 6,
} as const;

export type RimObservatoryMaterialId =
  (typeof RIM_OBSERVATORY_MATERIAL)[keyof typeof RIM_OBSERVATORY_MATERIAL];

/** Nominal bounding dimensions of the Highland Rim-Wall Observatory (metres). */
export const RIM_OBSERVATORY_SIZE = {
  widthM: 11.0,
  heightM: 9.2,
  depthM: 11.0,
} as const;

export interface RimObservatoryModel {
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
  readonly mat: RimObservatoryMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: RimObservatoryMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => RimObservatoryMaterialId,
  capStartMat: RimObservatoryMaterialId,
  capEndMat: RimObservatoryMaterialId,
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
  matFn: (sectorIdx: number, profIdx: number) => RimObservatoryMaterialId,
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

/** Emit a stacked polygonal prism (vertical loft with closed caps). */
function addStackedPolygon(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  phaseRad: number,
  layers: readonly { y: number; rx: number; rz: number }[],
  sideMatFn: (layerIdx: number, sideIdx: number) => RimObservatoryMaterialId,
  botMat: RimObservatoryMaterialId,
  topMat: RimObservatoryMaterialId,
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
  mat: RimObservatoryMaterialId,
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

/** Build the stepped octagonal stone foundation drum, +z entry portico, and observation catwalk. */
function addFoundationPorticoAndCatwalk(acc: MeshAcc): void {
  // Heavy stepped octagonal highland stone plinth (`r = 5.45 m`, `10.9 m` wide) resting flush on y = 0.
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    Math.PI / 16,
    [
      { y: 0.0, rx: 5.45, rz: 5.45 },
      { y: 0.55, rx: 5.32, rz: 5.32 },
      { y: 0.72, rx: 4.92, rz: 4.92 },
      { y: 2.35, rx: 4.55, rz: 4.55 },
      { y: 3.68, rx: 4.38, rz: 4.38 },
    ],
    (l, s) => {
      if (l === 1) return RIM_OBSERVATORY_MATERIAL.trim;
      if (l === 3 && s % 2 === 0) return RIM_OBSERVATORY_MATERIAL.secondary;
      return RIM_OBSERVATORY_MATERIAL.stone;
    },
    RIM_OBSERVATORY_MATERIAL.stone,
    RIM_OBSERVATORY_MATERIAL.secondary,
    30,
  );

  // Projecting sheltered entry portico & approach stairs facing +z (`z = +4.1..+5.65 m`).
  const makePortico = (z: number, hw: number, hWall: number, hPeak: number): Vec3[] => [
    pt(-hw, 0.55, z),
    pt(hw, 0.55, z),
    pt(hw, hWall, z),
    pt(hw * 0.52, hPeak, z),
    pt(-hw * 0.52, hPeak, z),
    pt(-hw, hWall, z),
  ];
  addClosedLoft(
    acc,
    [
      makePortico(4.1, 1.55, 2.85, 3.35),
      makePortico(5.2, 1.42, 2.72, 3.2),
      makePortico(5.52, 1.28, 2.55, 2.98),
    ],
    (r, s) => {
      if (r === 1 && (s === 2 || s === 3 || s === 4)) return RIM_OBSERVATORY_MATERIAL.accent;
      return s === 0 ? RIM_OBSERVATORY_MATERIAL.stone : RIM_OBSERVATORY_MATERIAL.primary;
    },
    RIM_OBSERVATORY_MATERIAL.stone,
    RIM_OBSERVATORY_MATERIAL.trim,
    28,
  );

  // Recessed armored glass-transom observatory entry door on the +z portico face.
  addClosedLoft(
    acc,
    [
      [pt(-0.68, 0.68, 5.5), pt(0.68, 0.68, 5.5), pt(0.68, 2.28, 5.5), pt(-0.68, 2.28, 5.5)],
      [pt(-0.62, 0.74, 5.56), pt(0.62, 0.74, 5.56), pt(0.62, 2.22, 5.56), pt(-0.62, 2.22, 5.56)],
    ],
    () => RIM_OBSERVATORY_MATERIAL.metal,
    RIM_OBSERVATORY_MATERIAL.metal,
    RIM_OBSERVATORY_MATERIAL.glass,
    24,
  );

  // 3 stepped stone entry stairs descending on the +z face down to y = 0.000 m (`z = 5.75 m`).
  for (let s = 0; s < 3; s++) {
    const y0 = s * 0.2;
    const y1 = (s + 1) * 0.2;
    const zBack = 5.15;
    const zFront = 5.76 - s * 0.16;
    const hw = 1.18 - s * 0.06;
    addClosedLoft(
      acc,
      [
        [pt(-hw, y0, zBack), pt(hw, y0, zBack), pt(hw, y0, zFront), pt(-hw, y0, zFront)],
        [pt(-hw, y1, zBack), pt(hw, y1, zBack), pt(hw, y1, zFront), pt(-hw, y1, zFront)],
      ],
      () => RIM_OBSERVATORY_MATERIAL.stone,
      RIM_OBSERVATORY_MATERIAL.stone,
      RIM_OBSERVATORY_MATERIAL.trim,
      24,
    );
  }

  // Cantilevered circular observation catwalk deck (`r = 5.38 m`, `y = 3.55..4.15 m`).
  addStackedPolygon(
    acc,
    0,
    0,
    32,
    Math.PI / 32,
    [
      { y: 3.45, rx: 4.38, rz: 4.38 },
      { y: 3.85, rx: 5.38, rz: 5.38 },
      { y: 4.14, rx: 5.38, rz: 5.38 },
      { y: 4.2, rx: 5.26, rz: 5.26 },
    ],
    (l) => (l === 1 ? RIM_OBSERVATORY_MATERIAL.metal : RIM_OBSERVATORY_MATERIAL.trim),
    RIM_OBSERVATORY_MATERIAL.secondary,
    RIM_OBSERVATORY_MATERIAL.stone,
    34,
  );

  // 12 diagonal metal corbel brackets + 12 catwalk balustrade stanchions + twin handrails.
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU + Math.PI / 12;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      pt(ca * 4.44, 2.55, sa * 4.44),
      pt(ca * 5.2, 3.84, sa * 5.2),
      0.11,
      0.09,
      10,
      RIM_OBSERVATORY_MATERIAL.metal,
    );
    addStrut(
      acc,
      pt(ca * 5.22, 4.12, sa * 5.22),
      pt(ca * 5.22, 5.1, sa * 5.22),
      0.052,
      0.046,
      10,
      RIM_OBSERVATORY_MATERIAL.metal,
    );
  }
  for (const ry of [4.62, 5.08]) {
    addRevolvedRing(
      acc,
      36,
      0,
      [
        { r: 5.17, y: ry - 0.04 },
        { r: 5.27, y: ry - 0.04 },
        { r: 5.27, y: ry + 0.04 },
        { r: 5.17, y: ry + 0.04 },
      ],
      () => RIM_OBSERVATORY_MATERIAL.metal,
      36,
    );
  }
}

/** Build the ribbed metallic shuttered observatory dome, protruding optical telescope barrel, and antenna mast. */
function addObservatoryDomeTelescopeAndMast(acc: MeshAcc): void {
  // Rotating dome ring base + 36-sided ribbed hemispherical metallic observatory dome (`y = 4.15..8.32 m`).
  const domeLayers: { y: number; rx: number; rz: number }[] = [
    { y: 4.16, rx: 4.26, rz: 4.26 },
    { y: 4.55, rx: 4.34, rz: 4.34 },
  ];
  const latSteps = 8;
  for (let i = 1; i <= latSteps; i++) {
    const phi = (i / latSteps) * (Math.PI * 0.48);
    const r = Math.max(0.32, 4.26 * Math.cos(phi));
    const y = 4.55 + 3.78 * Math.sin(phi);
    domeLayers.push({ y, rx: r, rz: r });
  }
  addStackedPolygon(
    acc,
    0,
    0,
    36,
    Math.PI / 36,
    domeLayers,
    (l, s) => {
      if (l === 0) return RIM_OBSERVATORY_MATERIAL.metal;
      if (l === 1) return RIM_OBSERVATORY_MATERIAL.trim;
      // Highlight the +z viewing slit shutter channel cleanly.
      const angle = ((s + 0.5) / 36) * TAU;
      const isFrontSlit = Math.sin(angle) > 0.88;
      if (isFrontSlit) return RIM_OBSERVATORY_MATERIAL.secondary;
      return s % 3 === 0 ? RIM_OBSERVATORY_MATERIAL.trim : RIM_OBSERVATORY_MATERIAL.primary;
    },
    RIM_OBSERVATORY_MATERIAL.metal,
    RIM_OBSERVATORY_MATERIAL.trim,
    40,
  );

  // Twin continuous arched viewing-slit shutter rib rails framing the +z telescope aperture (`x = +/-0.96 m`).
  for (const side of [-1, 1] as const) {
    const rx = side * 0.96;
    const railSteps = 16;
    const railRings: Vec3[][] = [];
    const rArc = 4.24;
    const hArc = 3.85;
    for (let k = 0; k <= railSteps; k++) {
      const a = 0.06 + (k / railSteps) * 1.44;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const cy = 4.55 + sa * hArc;
      const cz = ca * rArc;
      const nr = normalize3(0, sa, ca);
      const ring: Vec3[] = [];
      for (let s = 0; s < 10; s++) {
        const th = (s / 10) * TAU;
        const cth = Math.cos(th) * 0.12;
        const sth = Math.sin(th) * 0.14;
        ring.push(pt(rx + cth, cy + nr[1] * sth, cz + nr[2] * sth));
      }
      railRings.push(ring);
    }
    addClosedLoft(
      acc,
      railRings,
      () => RIM_OBSERVATORY_MATERIAL.metal,
      RIM_OBSERVATORY_MATERIAL.metal,
      RIM_OBSERVATORY_MATERIAL.metal,
      38,
    );
  }

  // 10 external radial structural meridian ribs hugging the observatory dome shell.
  for (let m = 0; m < 10; m++) {
    const az = ((m + 0.5) / 10) * TAU;
    if (Math.sin(az) > 0.85) continue; // keep +z telescope slit unobstructed
    const caz = Math.cos(az);
    const saz = Math.sin(az);
    const tx = -saz;
    const tz = caz;
    const ribRings: Vec3[][] = [];
    const ribSteps = 12;
    for (let k = 0; k <= ribSteps; k++) {
      const phi = 0.04 + (k / ribSteps) * (Math.PI * 0.44);
      const r = 4.3 * Math.cos(phi);
      const y = 4.55 + 3.82 * Math.sin(phi);
      const nx = caz * Math.cos(phi);
      const ny = Math.sin(phi);
      const nz = saz * Math.cos(phi);
      const ring: Vec3[] = [];
      for (let s = 0; s < 8; s++) {
        const th = (s / 8) * TAU;
        const cth = Math.cos(th) * 0.07;
        const sth = Math.sin(th) * 0.09;
        ring.push(pt(caz * r + tx * cth + nx * sth, y + ny * sth, saz * r + tz * cth + nz * sth));
      }
      ribRings.push(ring);
    }
    addClosedLoft(
      acc,
      ribRings,
      () => RIM_OBSERVATORY_MATERIAL.trim,
      RIM_OBSERVATORY_MATERIAL.metal,
      RIM_OBSERVATORY_MATERIAL.metal,
      36,
    );
  }

  // Protruding optical telescope barrel & faceted glass objective lens aimed skyward (+z, +y at 42 deg!).
  const pitchRad = 0.74; // ~42.4 deg elevation toward the overhead Ringworld Arch!
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);
  const originY = 5.65;
  const originZ = 1.65;
  const barrelStations: readonly { d: number; r: number }[] = [
    { d: 0.0, r: 0.72 },
    { d: 1.5, r: 0.68 },
    { d: 2.85, r: 0.64 },
    { d: 3.15, r: 0.76 },
    { d: 3.55, r: 0.74 },
    { d: 3.72, r: 0.62 },
    { d: 3.82, r: 0.56 },
  ];
  const barrelRings: Vec3[][] = [];
  const bSides = 36;
  for (const bs of barrelStations) {
    const cy = originY + bs.d * sinP;
    const cz = originZ + bs.d * cosP;
    const ring: Vec3[] = [];
    for (let s = 0; s < bSides; s++) {
      const a = (s / bSides) * TAU;
      const ca = Math.cos(a) * bs.r;
      const sa = Math.sin(a) * bs.r;
      // Local up perpendicular to barrel axis is (-sinP along z, +cosP along y).
      ring.push(pt(ca, cy + sa * cosP, cz - sa * sinP));
    }
    barrelRings.push(ring);
  }
  addClosedLoft(
    acc,
    barrelRings,
    (r) => {
      if (r === 2 || r === 3) return RIM_OBSERVATORY_MATERIAL.accent;
      if (r === 4) return RIM_OBSERVATORY_MATERIAL.trim;
      if (r === 5) return RIM_OBSERVATORY_MATERIAL.glass;
      return RIM_OBSERVATORY_MATERIAL.metal;
    },
    RIM_OBSERVATORY_MATERIAL.metal,
    RIM_OBSERVATORY_MATERIAL.glass,
    42,
  );

  // Rear telemetry & deep-sky radio antenna mast rising cleanly on the -z catwalk pier to y = 9.20 m!
  addStackedPolygon(
    acc,
    0,
    -4.65,
    12,
    0,
    [
      { y: 4.12, rx: 0.32, rz: 0.32 },
      { y: 5.8, rx: 0.22, rz: 0.22 },
      { y: 7.45, rx: 0.14, rz: 0.14 },
      { y: 8.45, rx: 0.22, rz: 0.22 },
      { y: 8.82, rx: 0.12, rz: 0.12 },
      { y: RIM_OBSERVATORY_SIZE.heightM, rx: 0.035, rz: 0.035 },
    ],
    (l) => {
      if (l === 3 || l === 4) return RIM_OBSERVATORY_MATERIAL.accent;
      if (l === 2) return RIM_OBSERVATORY_MATERIAL.trim;
      return RIM_OBSERVATORY_MATERIAL.metal;
    },
    RIM_OBSERVATORY_MATERIAL.metal,
    RIM_OBSERVATORY_MATERIAL.accent,
    36,
  );
  // Twin horizontal cross-dipoles on the telemetry mast (`y = 7.65 m`).
  addStrut(
    acc,
    pt(-0.85, 7.65, -4.65),
    pt(0.85, 7.65, -4.65),
    0.04,
    0.04,
    8,
    RIM_OBSERVATORY_MATERIAL.metal,
  );
  // Diagonal brace tying the mast cleanly back into the observatory dome shoulder.
  addStrut(
    acc,
    pt(0, 6.25, -4.6),
    pt(0, 6.45, -3.55),
    0.055,
    0.055,
    8,
    RIM_OBSERVATORY_MATERIAL.metal,
  );
}

/** Build the complete Highland Rim-Wall Observatory Dome model `{ mesh, materials }`. */
export function buildRimObservatoryModel(): RimObservatoryModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addFoundationPorticoAndCatwalk(acc);
  addObservatoryDomeTelescopeAndMast(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: RIM_OBSERVATORY_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildRimObservatory(): SourceMesh {
  return buildRimObservatoryModel().mesh;
}

export default buildRimObservatoryModel;
