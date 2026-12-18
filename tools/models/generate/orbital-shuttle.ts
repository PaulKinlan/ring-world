// Procedural O'Neill Axial-Port Zero-G Commuter Shuttle generator (`ModelKind = 'craft'`).
//
// O'Neill habitat commuter craft silhouette: a 6.4 m wide x 2.8 m tall x 9.6 m long lifting-body
// orbital-to-axial-dock passenger shuttle pairing with `axial-dock` & `?flags=oneill-cylinder`:
//   - Faceted aerodynamic lifting-body fuselage lofted cleanly from aft engine bulkhead (`z = -4.6 m`)
//     to sculpted `+z` nose cone (`z = +4.80 m`) with ceramic thermal-tile belly (`stone`)
//   - Forward wrap-around panoramic `glass` cockpit canopy fairing & twin cabin skylight strips
//   - Swept stub delta wings (`span = 6.40 m`) with canted outboard winglets & accent nav-stripes
//   - Twin tubular alloy landing skids grounded flush on `y = 0.000 m` via 6 non-coincident
//     angled oleo landing struts
//   - Twin aft vectored parabolic thruster bells (`-z`), dorsal axial docking collar ring (`y = 2.80 m`),
//     and 4 corner RCS vernier thruster pods
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   nose pointing +z, symmetric across x = 0, CCW outward triangles on closed 2-manifold
//   solids. No colour is stored; looks come from per-model material names and the province palette.

import type { SourceMesh } from '@arcward/core';
import { dockingClamps } from './fleet-fittings.ts';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ORBITAL_SHUTTLE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ORBITAL_SHUTTLE_MATERIALS`. */
export const ORBITAL_SHUTTLE_MATERIAL = {
  /** Upper lifting-body fuselage hull, dorsal spine, and swept delta wing surfaces. */
  primary: 0,
  /** Wing root fillets, aft engine bay bulkhead, and RCS vernier pod shrouds. */
  secondary: 1,
  /** Nose livery chevron, wingtip navigation stripes, and dorsal docking target ring. */
  accent: 2,
  /** Twin vectored thruster bells, landing skids, oleo struts, and docking collar clamps. */
  metal: 3,
  /** Canopy frame mullions, wing leading-edge cuffs, and chin chine rails. */
  trim: 4,
  /** Ceramic thermal-protection belly tiles along the underside hull. */
  stone: 5,
  /** Panoramic forward cockpit canopy glazing and twin passenger cabin skylights. */
  glass: 6,
} as const;

export type OrbitalShuttleMaterialId =
  (typeof ORBITAL_SHUTTLE_MATERIAL)[keyof typeof ORBITAL_SHUTTLE_MATERIAL];

/** Nominal bounding dimensions of the O'Neill Orbital Commuter Shuttle (metres). */
export const ORBITAL_SHUTTLE_SIZE = {
  widthM: 6.4,
  heightM: 2.8,
  lengthM: 9.6,
} as const;

export interface OrbitalShuttleModel {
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
  readonly mat: OrbitalShuttleMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: OrbitalShuttleMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => OrbitalShuttleMaterialId,
  capStartMat: OrbitalShuttleMaterialId,
  capEndMat: OrbitalShuttleMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => OrbitalShuttleMaterialId,
  botMat: OrbitalShuttleMaterialId,
  topMat: OrbitalShuttleMaterialId,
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
  mat: OrbitalShuttleMaterialId,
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

/** Build the faceted lifting-body fuselage, panoramic cockpit canopy, and dorsal docking collar. */
function addFuselageCanopyAndDock(acc: MeshAcc): void {
  // Smooth 40-point flattened-belly lifting-body cross-section lofted from z = -4.25 m to +4.80 m!
  const stations: readonly { z: number; rx: number; yBot: number; yTop: number; chineY: number }[] =
    [
      { z: -4.25, rx: 1.38, yBot: 0.72, yTop: 2.26, chineY: 1.02 },
      { z: -3.82, rx: 1.48, yBot: 0.7, yTop: 2.33, chineY: 1.0 },
      { z: -3.4, rx: 1.56, yBot: 0.68, yTop: 2.38, chineY: 0.98 },
      { z: -2.8, rx: 1.62, yBot: 0.67, yTop: 2.44, chineY: 0.97 },
      { z: -2.2, rx: 1.66, yBot: 0.66, yTop: 2.48, chineY: 0.96 },
      { z: -1.55, rx: 1.68, yBot: 0.65, yTop: 2.51, chineY: 0.96 },
      { z: -0.9, rx: 1.68, yBot: 0.65, yTop: 2.52, chineY: 0.96 },
      { z: -0.25, rx: 1.67, yBot: 0.65, yTop: 2.51, chineY: 0.97 },
      { z: 0.4, rx: 1.64, yBot: 0.66, yTop: 2.48, chineY: 0.98 },
      { z: 0.95, rx: 1.59, yBot: 0.67, yTop: 2.42, chineY: 0.99 },
      { z: 1.5, rx: 1.52, yBot: 0.68, yTop: 2.34, chineY: 1.0 },
      { z: 2.0, rx: 1.42, yBot: 0.7, yTop: 2.2, chineY: 1.02 },
      { z: 2.45, rx: 1.3, yBot: 0.72, yTop: 2.04, chineY: 1.04 },
      { z: 2.9, rx: 1.14, yBot: 0.75, yTop: 1.85, chineY: 1.05 },
      { z: 3.35, rx: 0.96, yBot: 0.78, yTop: 1.66, chineY: 1.06 },
      { z: 3.78, rx: 0.76, yBot: 0.82, yTop: 1.48, chineY: 1.06 },
      { z: 4.15, rx: 0.56, yBot: 0.86, yTop: 1.32, chineY: 1.05 },
      { z: 4.44, rx: 0.38, yBot: 0.9, yTop: 1.21, chineY: 1.03 },
      { z: 4.62, rx: 0.24, yBot: 0.94, yTop: 1.14, chineY: 1.02 },
      { z: 4.8, rx: 0.08, yBot: 0.99, yTop: 1.07, chineY: 1.02 },
    ];

  const ringSides = 40;
  const hullRings: Vec3[][] = stations.map((st) => {
    const ring: Vec3[] = [];
    const yMid = st.chineY;
    const hUp = st.yTop - yMid;
    const hDn = yMid - st.yBot;
    for (let s = 0; s < ringSides; s++) {
      const a = (s / ringSides) * TAU; // 0 = +x chine, pi/2 = top crown, pi = -x chine, 3pi/2 = belly
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const x = ca * st.rx;
      // Gently flattened thermal belly (`sa < 0`) and sculpted faceted dorsal dome (`sa >= 0`).
      const y = sa >= 0 ? yMid + sa ** 0.84 * hUp : yMid - Math.abs(sa) ** 0.65 * hDn;
      ring.push(pt(x, y, st.z));
    }
    return ring;
  });

  addClosedLoft(
    acc,
    hullRings,
    (r, s) => {
      // Belly ceramic thermal tiles (`s = 22..37`).
      if (s >= 22 && s <= 37) return ORBITAL_SHUTTLE_MATERIAL.stone;
      // Chine edge trim rails (`s = 0, 19, 20, 21, 38, 39`).
      if (s === 0 || s === 19 || s === 20 || s === 21 || s === 38 || s === 39) {
        return ORBITAL_SHUTTLE_MATERIAL.trim;
      }
      // Nose livery accent band (`r = 14 || r = 15`).
      if ((r === 14 || r === 15) && s >= 3 && s <= 16) return ORBITAL_SHUTTLE_MATERIAL.accent;
      // Cabin side panoramic skylights (`r = 4..8`, `s = 5..7` and `12..14`).
      if (r >= 4 && r <= 8 && ((s >= 5 && s <= 7) || (s >= 12 && s <= 14))) {
        return ORBITAL_SHUTTLE_MATERIAL.glass;
      }
      return ORBITAL_SHUTTLE_MATERIAL.primary;
    },
    ORBITAL_SHUTTLE_MATERIAL.secondary,
    ORBITAL_SHUTTLE_MATERIAL.accent,
    40,
  );

  // Raised forward panoramic `glass` cockpit canopy dome (`z = +1.35..+3.55 m`)!
  const canopySlices: readonly { z: number; rx: number; yBase: number; yCrown: number }[] = [
    { z: 1.35, rx: 0.96, yBase: 2.02, yCrown: 2.52 },
    { z: 1.62, rx: 0.96, yBase: 1.98, yCrown: 2.51 },
    { z: 1.9, rx: 0.94, yBase: 1.92, yCrown: 2.48 },
    { z: 2.2, rx: 0.9, yBase: 1.85, yCrown: 2.4 },
    { z: 2.5, rx: 0.84, yBase: 1.78, yCrown: 2.3 },
    { z: 2.78, rx: 0.75, yBase: 1.68, yCrown: 2.14 },
    { z: 3.05, rx: 0.64, yBase: 1.56, yCrown: 1.96 },
    { z: 3.3, rx: 0.49, yBase: 1.46, yCrown: 1.75 },
    { z: 3.52, rx: 0.32, yBase: 1.36, yCrown: 1.54 },
  ];
  const canopyRings: Vec3[][] = canopySlices.map((sl) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < 28; s++) {
      const a = (s / 28) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const y = sa >= 0 ? sl.yBase + sa ** 0.85 * (sl.yCrown - sl.yBase) : sl.yBase + sa * 0.12;
      ring.push(pt(ca * sl.rx, y, sl.z));
    }
    return ring;
  });
  addClosedLoft(
    acc,
    canopyRings,
    (r, s) => {
      if (s === 0 || s === 13 || s === 14 || s === 27) return ORBITAL_SHUTTLE_MATERIAL.trim;
      if (s >= 15 && s <= 26) return ORBITAL_SHUTTLE_MATERIAL.trim;
      if ((r === 2 || r === 3) && s === 7) return ORBITAL_SHUTTLE_MATERIAL.trim;
      return ORBITAL_SHUTTLE_MATERIAL.glass;
    },
    ORBITAL_SHUTTLE_MATERIAL.trim,
    ORBITAL_SHUTTLE_MATERIAL.trim,
    42,
  );

  // Dorsal O'Neill axial-port docking collar hatch reaching exact `y = 2.80 m` (`z = -0.85 m`)!
  addStackedPolygon(
    acc,
    0,
    -0.85,
    24,
    0,
    [
      { y: 2.42, rx: 0.72, rz: 0.72 },
      { y: 2.6, rx: 0.66, rz: 0.66 },
      { y: 2.72, rx: 0.7, rz: 0.7 },
      { y: ORBITAL_SHUTTLE_SIZE.heightM, rx: 0.58, rz: 0.58 },
    ],
    (l) => (l === 2 ? ORBITAL_SHUTTLE_MATERIAL.accent : ORBITAL_SHUTTLE_MATERIAL.metal),
    ORBITAL_SHUTTLE_MATERIAL.secondary,
    ORBITAL_SHUTTLE_MATERIAL.trim,
    38,
  );
}

/** Build the swept stub delta wings (`span = 6.40 m`), canted winglets, aft thrusters, and y = 0 skids. */
function addWingsThrustersAndLandingSkids(acc: MeshAcc): void {
  // Twin swept stub delta wings + upturned canted winglets (`x = ±1.40..±3.20 m`)!
  for (const side of [-1, 1] as const) {
    const wingSlices: readonly {
      x: number;
      zLead: number;
      zTrail: number;
      yMid: number;
      thick: number;
    }[] = [
      { x: side * 1.38, zLead: 1.45, zTrail: -4.05, yMid: 1.06, thick: 0.24 },
      { x: side * 1.92, zLead: 0.45, zTrail: -4.1, yMid: 1.06, thick: 0.19 },
      { x: side * 2.48, zLead: -0.68, zTrail: -4.12, yMid: 1.08, thick: 0.14 },
      { x: side * 2.98, zLead: -1.85, zTrail: -4.14, yMid: 1.12, thick: 0.1 },
      // Upturned canted aero-winglet tip reaching exact `|x| = 3.20 m` (`width = 6.40 m`)!
      { x: side * 3.12, zLead: -2.42, zTrail: -4.12, yMid: 1.56, thick: 0.08 },
      { x: side * 3.2, zLead: -2.98, zTrail: -4.05, yMid: 2.08, thick: 0.06 },
    ];

    const wingRings: Vec3[][] = wingSlices.map((sl) => {
      const chord = sl.zLead - sl.zTrail;
      const zc = (sl.zLead + sl.zTrail) * 0.5;
      const t = sl.thick;
      // 10-point closed diamond-airfoil cross-section.
      const prof: readonly [number, number][] = [
        [0.5 * chord, 0],
        [0.25 * chord, t * 0.92],
        [0.0, t],
        [-0.25 * chord, t * 0.72],
        [-0.5 * chord, t * 0.18],
        [-0.5 * chord, -t * 0.18],
        [-0.25 * chord, -t * 0.72],
        [0.0, -t * 0.85],
        [0.25 * chord, -t * 0.78],
      ];
      return prof.map(([dz, dy]) => pt(sl.x, sl.yMid + dy, zc + dz));
    });

    addClosedLoft(
      acc,
      wingRings,
      (r, s) => {
        if (s === 0 || s === 8) return ORBITAL_SHUTTLE_MATERIAL.trim;
        if (r >= 4) return ORBITAL_SHUTTLE_MATERIAL.accent;
        if (s >= 5 && s <= 7) return ORBITAL_SHUTTLE_MATERIAL.stone;
        if (r === 0) return ORBITAL_SHUTTLE_MATERIAL.secondary;
        return ORBITAL_SHUTTLE_MATERIAL.primary;
      },
      ORBITAL_SHUTTLE_MATERIAL.secondary,
      ORBITAL_SHUTTLE_MATERIAL.accent,
      36,
    );

    // Twin aft vectored parabolic thruster bells projecting cleanly to `z = -4.80 m` (`length = 9.60 m`)!
    const bellSlices: readonly { z: number; r: number }[] = [
      { z: -4.05, r: 0.42 },
      { z: -4.14, r: 0.37 },
      { z: -4.22, r: 0.34 },
      { z: -4.33, r: 0.4 },
      { z: -4.44, r: 0.46 },
      { z: -4.55, r: 0.52 },
      { z: -4.66, r: 0.56 },
      { z: -4.74, r: 0.59 },
      { z: -4.8, r: 0.6 },
    ];
    const bellRings: Vec3[][] = bellSlices.map((bs) => {
      const ring: Vec3[] = [];
      for (let s = 0; s < 36; s++) {
        const a = (s / 36) * TAU;
        ring.push(pt(side * 0.72 + Math.cos(a) * bs.r, 1.42 + Math.sin(a) * bs.r, bs.z));
      }
      return ring;
    });
    addClosedLoft(
      acc,
      bellRings,
      (r) =>
        r === 2 || r === 3 ? ORBITAL_SHUTTLE_MATERIAL.accent : ORBITAL_SHUTTLE_MATERIAL.metal,
      ORBITAL_SHUTTLE_MATERIAL.secondary,
      ORBITAL_SHUTTLE_MATERIAL.secondary,
      40,
    );

    // Twin tubular landing skids resting flush on `y = 0.000 m` (`x = ±1.42 m`, `z = -2.6..+2.2 m`)!
    const skidSlices: readonly { z: number; yBot: number; yTop: number; rx: number }[] = [
      { z: -2.65, yBot: 0.04, yTop: 0.2, rx: 0.1 },
      { z: -2.35, yBot: 0.0, yTop: 0.18, rx: 0.12 },
      { z: 1.75, yBot: 0.0, yTop: 0.18, rx: 0.12 },
      { z: 2.15, yBot: 0.08, yTop: 0.24, rx: 0.1 },
      { z: 2.42, yBot: 0.22, yTop: 0.34, rx: 0.07 },
    ];
    const skidRings: Vec3[][] = skidSlices.map((sk) => {
      const ring: Vec3[] = [];
      const yc = (sk.yBot + sk.yTop) * 0.5;
      const ry = (sk.yTop - sk.yBot) * 0.5;
      for (let s = 0; s < 14; s++) {
        const a = (s / 14) * TAU;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        // Flat bottom contact pad on `y = 0.000 m` for grounded slices!
        const y = sa < -0.55 ? sk.yBot : yc + sa * ry;
        ring.push(pt(side * 1.42 + ca * sk.rx, y, sk.z));
      }
      return ring;
    });
    addClosedLoft(
      acc,
      skidRings,
      (r) => (r === 3 ? ORBITAL_SHUTTLE_MATERIAL.accent : ORBITAL_SHUTTLE_MATERIAL.metal),
      ORBITAL_SHUTTLE_MATERIAL.trim,
      ORBITAL_SHUTTLE_MATERIAL.trim,
      36,
    );

    // 3 angled tubular oleo landing struts per skid (distinct non-coincident endpoints -> 0 non-manifold!).
    const strutSpecs: readonly { zSkid: number; zHull: number; xHull: number }[] = [
      { zSkid: -1.95, zHull: -1.75, xHull: 0.98 },
      { zSkid: -0.25, zHull: -0.15, xHull: 1.02 },
      { zSkid: 1.45, zHull: 1.25, xHull: 0.92 },
    ];
    for (const st of strutSpecs) {
      addStrut(
        acc,
        pt(side * 1.42, 0.14, st.zSkid),
        pt(side * st.xHull, 0.84, st.zHull),
        0.055,
        0.065,
        12,
        ORBITAL_SHUTTLE_MATERIAL.metal,
      );
    }

    // Forward & aft lateral RCS attitude vernier thruster pods mounted on hull flanks.
    for (const rz of [-3.3, 2.25]) {
      const rxBase = rz > 0 ? 1.24 : 1.56;
      addStrut(
        acc,
        pt(side * rxBase, 1.38, rz - 0.24),
        pt(side * rxBase, 1.38, rz + 0.24),
        0.11,
        0.09,
        12,
        ORBITAL_SHUTTLE_MATERIAL.secondary,
      );
    }
  }
}

/** Build the complete O'Neill Orbital Commuter Shuttle model `{ mesh, materials }`. */
export function buildOrbitalShuttleModel(): OrbitalShuttleModel {
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  addFuselageCanopyAndDock(acc);
  addWingsThrustersAndLandingSkids(acc);
  dockingClamps(acc);
  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ORBITAL_SHUTTLE_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildOrbitalShuttle(): SourceMesh {
  return buildOrbitalShuttleModel().mesh;
}

export default buildOrbitalShuttleModel;
