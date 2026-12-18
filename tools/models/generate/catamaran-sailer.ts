// Procedural Hydrofoil Coastal Catamaran & Rigid Wing-Sail generator (`ModelKind = 'craft'`).
//
// Coastal & atoll racing silhouette: a 5.6 m wide x 8.4 m tall x 10.4 m long twin-hull hydrofoil
// sailing catamaran pairing with `#2496` ocean bathymetry, `?flags=sea-traffic`, & `coral-atoll-v1`:
//   - Twin slender wave-piercing asymmetric hulls (`x = ±2.15 m`, `z = -5.0..+5.20 m`) grounded
//     flush on `y = 0.000 m` along their ceramic-ballast keel skegs (`stone`)
//   - Twin swept structural alloy crossbeams & bridged aerodynamic center cockpit cabin with
//     panoramic wrap-around `glass` observation windshield
//   - Twin submerged/retracted canted T-hydrofoils (`span = 5.60 m`) + twin articulated stern rudders
//   - Tall curved cantilevered NACA rigid wing-sail arching cleanly from the center deck to exact
//     `y = 8.40 m` with structural camber battens, accent racing livery stripes, & masthead vane
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   wave-piercing bows pointing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and the
//   province palette.

import type { SourceMesh } from '@arcward/core';
import { sailRigging } from './fleet-fittings.ts';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CATAMARAN_SAILER_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CATAMARAN_SAILER_MATERIALS`. */
export const CATAMARAN_SAILER_MATERIAL = {
  /** Twin wave-piercing hull topsides, bridged cabin roof, and rigid wing-sail skin. */
  primary: 0,
  /** Under-bridge fairing, hull transom recesses, and aft trampoline deck shadow bays. */
  secondary: 1,
  /** Wing-sail racing chevron, bow tip markers, hydrofoil tips, and masthead wind indicator. */
  accent: 2,
  /** Crossbeam spars, hydrofoil struts, rudder stocks, and wing-sail step mast socket. */
  metal: 3,
  /** Hull rub-rails, cabin windshield mullions, and wing-sail leading-edge spar cuff. */
  trim: 4,
  /** Weighted ceramic-composite keel ballast skegs along the grounded hull bottoms. */
  stone: 5,
  /** Wrap-around panoramic bridged cockpit windshield and lateral cabin portholes. */
  glass: 6,
} as const;

export type CatamaranSailerMaterialId =
  (typeof CATAMARAN_SAILER_MATERIAL)[keyof typeof CATAMARAN_SAILER_MATERIAL];

/** Nominal bounding dimensions of the Hydrofoil Coastal Catamaran (metres). */
export const CATAMARAN_SAILER_SIZE = {
  widthM: 5.6,
  heightM: 8.4,
  lengthM: 10.4,
} as const;

export interface CatamaranSailerModel {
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
  readonly mat: CatamaranSailerMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: CatamaranSailerMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => CatamaranSailerMaterialId,
  capStartMat: CatamaranSailerMaterialId,
  capEndMat: CatamaranSailerMaterialId,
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

/** Emit a closed strut between two 3D points. */
function addStrut(
  acc: MeshAcc,
  a: Vec3,
  b: Vec3,
  rA: number,
  rB: number,
  sides: number,
  mat: CatamaranSailerMaterialId,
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

/** Build the twin wave-piercing hulls (`y = 0` keel grounding), rudders, and hydrofoil wings. */
function addTwinHullsFoilsAndRudders(acc: MeshAcc): void {
  // Twin wave-piercing catamaran hulls spanning `z = -5.00..+5.20 m` (with rudders to `-5.20 m`).
  const hullStations: readonly { z: number; rx: number; yKeel: number; yDeck: number }[] = [
    { z: -5.0, rx: 0.42, yKeel: 0.28, yDeck: 1.06 },
    { z: -4.55, rx: 0.46, yKeel: 0.21, yDeck: 1.09 },
    { z: -4.1, rx: 0.5, yKeel: 0.14, yDeck: 1.12 },
    { z: -3.55, rx: 0.53, yKeel: 0.08, yDeck: 1.15 },
    { z: -3.0, rx: 0.55, yKeel: 0.04, yDeck: 1.18 },
    { z: -2.4, rx: 0.57, yKeel: 0.01, yDeck: 1.21 },
    { z: -1.8, rx: 0.58, yKeel: 0.0, yDeck: 1.24 },
    { z: -1.15, rx: 0.58, yKeel: 0.0, yDeck: 1.26 },
    { z: -0.5, rx: 0.58, yKeel: 0.0, yDeck: 1.28 },
    { z: 0.15, rx: 0.57, yKeel: 0.0, yDeck: 1.29 },
    { z: 0.8, rx: 0.56, yKeel: 0.0, yDeck: 1.3 },
    { z: 1.4, rx: 0.53, yKeel: 0.02, yDeck: 1.3 },
    { z: 2.0, rx: 0.5, yKeel: 0.04, yDeck: 1.3 },
    { z: 2.55, rx: 0.45, yKeel: 0.09, yDeck: 1.29 },
    { z: 3.1, rx: 0.4, yKeel: 0.14, yDeck: 1.28 },
    { z: 3.6, rx: 0.33, yKeel: 0.23, yDeck: 1.25 },
    { z: 4.1, rx: 0.26, yKeel: 0.34, yDeck: 1.22 },
    { z: 4.5, rx: 0.18, yKeel: 0.48, yDeck: 1.18 },
    { z: 4.82, rx: 0.12, yKeel: 0.62, yDeck: 1.14 },
    { z: 5.2, rx: 0.04, yKeel: 0.86, yDeck: 1.05 },
  ];

  const hullSides = 36;
  for (const side of [-1, 1] as const) {
    const cx = side * 2.15;
    const rings: Vec3[][] = hullStations.map((st) => {
      const ring: Vec3[] = [];
      const yMid = st.yKeel + (st.yDeck - st.yKeel) * 0.58;
      const hUp = st.yDeck - yMid;
      const hDn = yMid - st.yKeel;
      for (let s = 0; s < hullSides; s++) {
        const a = (s / hullSides) * TAU;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        // Sharp V-keel below (`sa < 0`) and gently cambered foredeck above (`sa >= 0`).
        const x = cx + ca * st.rx * (sa < 0 ? 1 - Math.abs(sa) * 0.38 : 1);
        const y = sa >= 0 ? yMid + sa ** 0.72 * hUp : yMid - Math.abs(sa) ** 1.1 * hDn;
        ring.push(pt(x, y, st.z));
      }
      return ring;
    });

    addClosedLoft(
      acc,
      rings,
      (r, s) => {
        // Weighted ceramic-composite keel ballast strip along hull underside (`s = 23..31`).
        if (s >= 23 && s <= 31) return CATAMARAN_SAILER_MATERIAL.stone;
        // Rub-rail trim stripe along hull shearline (`s = 0, 17, 18, 35`).
        if (s === 0 || s === 17 || s === 18 || s === 35) return CATAMARAN_SAILER_MATERIAL.trim;
        // Bow racing accent nose (`r >= 16`).
        if (r >= 16) return CATAMARAN_SAILER_MATERIAL.accent;
        return CATAMARAN_SAILER_MATERIAL.primary;
      },
      CATAMARAN_SAILER_MATERIAL.secondary,
      CATAMARAN_SAILER_MATERIAL.accent,
      40,
    );

    // Articulated stern hydrofoil rudder blade projecting to exact `z = -5.20 m` (`length = 10.40 m`)!
    const rudderSlices: readonly { y: number; zLead: number; zTrail: number; thick: number }[] = [
      { y: 0.02, zLead: -4.76, zTrail: -5.18, thick: 0.045 },
      { y: 0.48, zLead: -4.72, zTrail: -5.2, thick: 0.055 },
      { y: 1.04, zLead: -4.74, zTrail: -5.14, thick: 0.06 },
    ];
    const rudderRings: Vec3[][] = rudderSlices.map((rs) => {
      const c = rs.zLead - rs.zTrail;
      const zc = (rs.zLead + rs.zTrail) * 0.5;
      const prof: readonly [number, number][] = [
        [0.5 * c, 0],
        [0.15 * c, rs.thick],
        [-0.5 * c, rs.thick * 0.25],
        [-0.5 * c, -rs.thick * 0.25],
        [0.15 * c, -rs.thick],
      ];
      return prof.map(([dz, dx]) => pt(cx + dx, rs.y, zc + dz));
    });
    addClosedLoft(
      acc,
      rudderRings,
      () => CATAMARAN_SAILER_MATERIAL.metal,
      CATAMARAN_SAILER_MATERIAL.accent,
      CATAMARAN_SAILER_MATERIAL.trim,
      36,
    );

    // Outward canted L/T-hydrofoil daggerboard wing extending to exact `|x| = 2.80 m` (`width = 5.60 m`)!
    const foilSlices: readonly { x: number; y: number; chord: number; thick: number }[] = [
      { x: cx, y: 1.24, chord: 0.62, thick: 0.055 },
      { x: cx + side * 0.16, y: 0.66, chord: 0.58, thick: 0.05 },
      { x: cx + side * 0.36, y: 0.22, chord: 0.52, thick: 0.045 },
      { x: cx + side * 0.65, y: 0.08, chord: 0.4, thick: 0.036 },
    ];
    const foilRings: Vec3[][] = foilSlices.map((fs) => {
      const zc = 0.65;
      const prof: readonly [number, number][] = [
        [0.5 * fs.chord, 0],
        [0.18 * fs.chord, fs.thick],
        [-0.2 * fs.chord, fs.thick * 0.72],
        [-0.5 * fs.chord, fs.thick * 0.2],
        [-0.5 * fs.chord, -fs.thick * 0.2],
        [-0.2 * fs.chord, -fs.thick * 0.72],
        [0.18 * fs.chord, -fs.thick],
      ];
      return prof.map(([dz, dy]) => pt(fs.x, fs.y + dy, zc + dz));
    });
    addClosedLoft(
      acc,
      foilRings,
      (r) => (r === 2 ? CATAMARAN_SAILER_MATERIAL.accent : CATAMARAN_SAILER_MATERIAL.metal),
      CATAMARAN_SAILER_MATERIAL.metal,
      CATAMARAN_SAILER_MATERIAL.accent,
      38,
    );
  }
}

/** Build the twin crossbeams, bridged panoramic glass cockpit cabin, and curved rigid wing-sail (`y = 8.40 m`). */
function addBridgeCabinAndWingSail(acc: MeshAcc): void {
  // Twin aerodynamic structural crossbeams tying both hulls (`z = +2.45 m` fore, `z = -3.45 m` aft).
  for (const bz of [-3.45, 2.45]) {
    const beamSlices = [-2.12, -1.2, 0.0, 1.2, 2.12];
    const beamRings: Vec3[][] = beamSlices.map((x) => {
      const arch = (1 - (x / 2.2) ** 2) * 0.18;
      const yc = 1.18 + arch;
      const ring: Vec3[] = [];
      for (let s = 0; s < 16; s++) {
        const a = (s / 16) * TAU;
        ring.push(pt(x, yc + Math.sin(a) * 0.14, bz + Math.cos(a) * 0.26));
      }
      return ring;
    });
    addClosedLoft(
      acc,
      beamRings,
      () => CATAMARAN_SAILER_MATERIAL.metal,
      CATAMARAN_SAILER_MATERIAL.trim,
      CATAMARAN_SAILER_MATERIAL.trim,
      38,
    );
  }

  // Aerodynamic bridged center cockpit cabin (`z = -3.1..+2.1 m`) with panoramic wrap-around `glass`!
  const cabinSlices: readonly { z: number; rx: number; yBot: number; yTop: number }[] = [
    { z: -3.1, rx: 1.48, yBot: 1.12, yTop: 1.88 },
    { z: -2.2, rx: 1.62, yBot: 1.08, yTop: 2.16 },
    { z: -1.1, rx: 1.66, yBot: 1.06, yTop: 2.34 },
    { z: 0.0, rx: 1.62, yBot: 1.06, yTop: 2.38 },
    { z: 1.0, rx: 1.44, yBot: 1.08, yTop: 2.26 },
    { z: 1.75, rx: 1.12, yBot: 1.12, yTop: 1.96 },
    { z: 2.25, rx: 0.62, yBot: 1.18, yTop: 1.56 },
  ];
  const cabinSides = 24;
  const cabinRings: Vec3[][] = cabinSlices.map((sl) => {
    const ring: Vec3[] = [];
    const yMid = sl.yBot + (sl.yTop - sl.yBot) * 0.42;
    const hUp = sl.yTop - yMid;
    const hDn = yMid - sl.yBot;
    for (let s = 0; s < cabinSides; s++) {
      const a = (s / cabinSides) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const y = sa >= 0 ? yMid + sa ** 0.78 * hUp : yMid - Math.abs(sa) ** 0.7 * hDn;
      ring.push(pt(ca * sl.rx, y, sl.z));
    }
    return ring;
  });
  addClosedLoft(
    acc,
    cabinRings,
    (r, s) => {
      // Underside bridge shadow deck (`s = 13..22`).
      if (s >= 13 && s <= 22) return CATAMARAN_SAILER_MATERIAL.secondary;
      // Forward panoramic `glass` windshield & side observation windows (`r >= 2`, `s = 1..4` & `8..11`).
      if (r >= 2 && r <= 5 && ((s >= 1 && s <= 4) || (s >= 8 && s <= 11))) {
        return CATAMARAN_SAILER_MATERIAL.glass;
      }
      // Roof trim frames (`s = 0, 11, 12, 23`).
      if (s === 0 || s === 12 || s === 23) return CATAMARAN_SAILER_MATERIAL.trim;
      return CATAMARAN_SAILER_MATERIAL.primary;
    },
    CATAMARAN_SAILER_MATERIAL.secondary,
    CATAMARAN_SAILER_MATERIAL.glass,
    40,
  );

  // Tall curved cantilevered NACA rigid wing-sail rising cleanly from cabin roof to exact `y = 8.40 m`!
  const sailSteps = 44;
  const yBase = 2.22;
  const yTip = CATAMARAN_SAILER_SIZE.heightM;
  const sailRings: Vec3[][] = [];

  for (let i = 0; i <= sailSteps; i++) {
    const t = i / sailSteps;
    const y = yBase + (yTip - yBase) * t;
    // Swept aerodynamic chord tapering smoothly from `2.55 m` at foot to `0.62 m` at elliptical head!
    const chord = 2.55 * (1 - 0.76 * t ** 1.25);
    const thick = (0.24 - 0.15 * t) * 0.5;
    // Gentle aft rake & graceful camber sweep along height!
    const zLead = 0.92 - t * 1.15 - t * t * 0.45;
    const zCenter = zLead - chord * 0.5;
    // 14-point smooth symmetric NACA wing-sail airfoil section!
    const prof: readonly [number, number][] = [
      [0.5 * chord, 0],
      [0.38 * chord, thick * 0.84],
      [0.2 * chord, thick],
      [0.0, thick * 0.9],
      [-0.22 * chord, thick * 0.65],
      [-0.4 * chord, thick * 0.35],
      [-0.5 * chord, thick * 0.14],
      [-0.5 * chord, -thick * 0.14],
      [-0.4 * chord, -thick * 0.35],
      [-0.22 * chord, -thick * 0.65],
      [0.0, -thick * 0.9],
      [0.2 * chord, -thick],
      [0.38 * chord, -thick * 0.84],
    ];
    sailRings.push(prof.map(([dz, dx]) => pt(dx, y, zCenter + dz)));
  }

  addClosedLoft(
    acc,
    sailRings,
    (r, s) => {
      // Leading-edge carbon spar cuff (`s = 0, 12`).
      if (s === 0 || s === 12) return CATAMARAN_SAILER_MATERIAL.trim;
      // Bold diagonal racing chevron stripes (`r = 16..18` & `r >= 25`).
      if ((r >= 16 && r <= 18) || r >= 25) return CATAMARAN_SAILER_MATERIAL.accent;
      // Horizontal carbon structural batten ribs (`r = 6, 12, 21`).
      if (r === 6 || r === 12 || r === 21) return CATAMARAN_SAILER_MATERIAL.trim;
      return CATAMARAN_SAILER_MATERIAL.primary;
    },
    CATAMARAN_SAILER_MATERIAL.metal,
    CATAMARAN_SAILER_MATERIAL.accent,
    44,
  );

  // Twin lateral alloy forestay/shroud bracing struts tying the lower wing-sail collar to both hulls!
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      pt(side * 0.16, 4.15, 0.25),
      pt(side * 2.08, 1.32, 0.15),
      0.032,
      0.038,
      10,
      CATAMARAN_SAILER_MATERIAL.metal,
    );
  }
}

/** Build the complete Hydrofoil Coastal Catamaran model `{ mesh, materials }`. */
export function buildCatamaranSailerModel(): CatamaranSailerModel {
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  addTwinHullsFoilsAndRudders(acc);
  addBridgeCabinAndWingSail(acc);
  sailRigging(acc);
  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: CATAMARAN_SAILER_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildCatamaranSailer(): SourceMesh {
  return buildCatamaranSailerModel().mesh;
}

export default buildCatamaranSailerModel;
