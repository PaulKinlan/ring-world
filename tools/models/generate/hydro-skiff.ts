// Procedural Arcward Coastal Hydro-Skiff / Hover-Catamaran generator (`ModelKind = 'craft'`).
//
// Maritime silhouette: a 3.4 m wide x 1.8 m tall x 7.2 m long sleek coastal hydro-skiff /
// hover-catamaran pairing with Ringworld turquoise->cobalt bathymetry (`#2496`) and
// `archipelago-v1` islands:
//   - Twin wave-piercing catamaran pontoon hulls (+/-x) with razor-sharp +z bows, stepped
//     hydro-planing chines, and flat keel skids resting flush on y = 0.0
//   - Aerodynamic bridged central deck & swept wave-deflector bow arch linking the twin hulls
//   - Streamlined tear-drop cockpit cabin with panoramic swept glass canopy, twin forward
//     bow navigation lamps, and twin cockpit grab rails
//   - Twin aft ducted hydro-jet thruster nacelles with steerable vectoring nozzles & accent cowls
//   - Swept dorsal maritime comms & lidar mast fin rising to y = 1.80 m
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   twin-hull bows pointing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.

import type { SourceMesh } from '@arcward/core';
import { aftRails } from './fleet-fittings.ts';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const HYDRO_SKIFF_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'glass',
];

/** Semantic material slot ids matching `HYDRO_SKIFF_MATERIALS`. */
export const HYDRO_SKIFF_MATERIAL = {
  /** Upper catamaran hull topsides, bridged deck fairing, and cabin shell. */
  primary: 0,
  /** Below-chine hull planing surfaces, bridge underbelly, and aft deck recess. */
  secondary: 1,
  /** Bow hydro-foil chevrons, nacelle racing bands, and dorsal beacon fin tip. */
  accent: 2,
  /** Hydro-jet nozzles, intake grilles, deck stanchions, grab rails, and hydrofoil struts. */
  metal: 3,
  /** Rub-rails, canopy mullions, stern transom trim, and bow bumper collar. */
  trim: 4,
  /** Swept panoramic cockpit canopy and forward navigation headlamp lenses. */
  glass: 5,
} as const;

export type HydroSkiffMaterialId = (typeof HYDRO_SKIFF_MATERIAL)[keyof typeof HYDRO_SKIFF_MATERIAL];

/** Nominal bounding dimensions of the Coastal Hydro-Skiff (metres). */
export const HYDRO_SKIFF_SIZE = {
  widthM: 3.4,
  heightM: 1.8,
  lengthM: 7.2,
  bowZM: 3.6,
  sternZM: -3.6,
} as const;

export interface HydroSkiffModel {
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
  readonly mat: HydroSkiffMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: HydroSkiffMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => HydroSkiffMaterialId,
  capStartMat: HydroSkiffMaterialId,
  capEndMat: HydroSkiffMaterialId,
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

/** Emit a closed swept tube along a 3D spine with elliptical cross-sections. */
function addSweptTube(
  acc: MeshAcc,
  spine: readonly { pos: Vec3; rx: number; ry: number }[],
  sides: number,
  mat: HydroSkiffMaterialId,
  creaseDeg = 44,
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
      const a = (s / sides) * TAU;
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
  addClosedLoft(acc, rings, () => mat, mat, mat, creaseDeg);
}

/** Build twin wave-piercing catamaran pontoons (+/-x) resting flush on y = 0, bows pointing +z. */
function addTwinCatamaranHulls(acc: MeshAcc): void {
  // Smooth interpolated 23-station wave-piercing hull profile from stern (-3.55 m) to sharp +z bow (+3.60 m).
  const keyStations: readonly {
    z: number;
    xMid: number;
    halfW: number;
    yKeel: number;
    yChine: number;
    yDeck: number;
  }[] = [
    { z: -3.55, xMid: 1.24, halfW: 0.32, yKeel: 0.08, yChine: 0.34, yDeck: 0.66 },
    { z: -3.1, xMid: 1.26, halfW: 0.39, yKeel: 0.02, yChine: 0.34, yDeck: 0.7 },
    { z: -2.4, xMid: 1.28, halfW: 0.42, yKeel: 0.0, yChine: 0.35, yDeck: 0.74 },
    { z: -1.6, xMid: 1.29, halfW: 0.41, yKeel: 0.0, yChine: 0.36, yDeck: 0.77 },
    { z: -0.7, xMid: 1.29, halfW: 0.4, yKeel: 0.0, yChine: 0.37, yDeck: 0.79 },
    { z: 0.2, xMid: 1.28, halfW: 0.38, yKeel: 0.0, yChine: 0.38, yDeck: 0.8 },
    { z: 1.05, xMid: 1.25, halfW: 0.35, yKeel: 0.01, yChine: 0.39, yDeck: 0.79 },
    { z: 1.85, xMid: 1.2, halfW: 0.29, yKeel: 0.05, yChine: 0.4, yDeck: 0.76 },
    { z: 2.55, xMid: 1.14, halfW: 0.22, yKeel: 0.14, yChine: 0.43, yDeck: 0.72 },
    { z: 3.12, xMid: 1.07, halfW: 0.14, yKeel: 0.27, yChine: 0.47, yDeck: 0.67 },
    { z: 3.44, xMid: 1.02, halfW: 0.075, yKeel: 0.38, yChine: 0.51, yDeck: 0.62 },
    { z: HYDRO_SKIFF_SIZE.bowZM, xMid: 0.99, halfW: 0.028, yKeel: 0.46, yChine: 0.53, yDeck: 0.58 },
  ];
  const stations: {
    z: number;
    xMid: number;
    halfW: number;
    yKeel: number;
    yChine: number;
    yDeck: number;
  }[] = [];
  for (let i = 0; i < keyStations.length - 1; i++) {
    const a = at(keyStations, i);
    const b = at(keyStations, i + 1);
    stations.push(a);
    stations.push({
      z: (a.z + b.z) * 0.5,
      xMid: (a.xMid + b.xMid) * 0.5,
      halfW: (a.halfW + b.halfW) * 0.5,
      yKeel: (a.yKeel + b.yKeel) * 0.5,
      yChine: (a.yChine + b.yChine) * 0.5,
      yDeck: (a.yDeck + b.yDeck) * 0.5,
    });
  }
  stations.push(at(keyStations, keyStations.length - 1));

  // 18-point smoothly faceted wave-piercing hull cross-section per station.
  for (const side of [-1, 1] as const) {
    const rings: Vec3[][] = [];
    for (const st of stations) {
      const cx = side * st.xMid;
      const hw = st.halfW;
      const yK = st.yKeel;
      const yC = st.yChine;
      const yD = st.yDeck;
      const yLow1 = yK + (yC - yK) * 0.28;
      const yLow2 = yK + (yC - yK) * 0.65;
      const yHi1 = yC + (yD - yC) * 0.35;
      const yHi2 = yC + (yD - yC) * 0.72;
      const yCrown = yD + hw * 0.18;
      const pts2d: readonly [number, number][] = [
        [0, yK],
        [hw * 0.36, yLow1],
        [hw * 0.74, yLow2],
        [hw, yC],
        [hw * 0.99, yHi1],
        [hw * 0.9, yHi2],
        [hw * 0.66, yD],
        [hw * 0.34, yD + hw * 0.13],
        [0, yCrown],
        [-hw * 0.34, yD + hw * 0.13],
        [-hw * 0.66, yD],
        [-hw * 0.9, yHi2],
        [-hw * 0.99, yHi1],
        [-hw, yC],
        [-hw * 0.74, yLow2],
        [-hw * 0.36, yLow1],
      ];
      rings.push(pts2d.map(([dx, y]) => pt(cx + dx, y, st.z)));
    }
    addClosedLoft(
      acc,
      rings,
      (ringIdx, segIdx) => {
        // Bow racing chevron stripes.
        if (ringIdx >= stations.length - 5) return HYDRO_SKIFF_MATERIAL.accent;
        // Chine rub-rail trim strip.
        if (segIdx === 3 || segIdx === 12) return HYDRO_SKIFF_MATERIAL.trim;
        // Upper topsides primary, planing underside secondary.
        if (segIdx >= 4 && segIdx <= 11) return HYDRO_SKIFF_MATERIAL.primary;
        return HYDRO_SKIFF_MATERIAL.secondary;
      },
      HYDRO_SKIFF_MATERIAL.trim,
      HYDRO_SKIFF_MATERIAL.accent,
      40,
    );

    // Sleek bow rub-rail bumper along outer hull chine.
    const railSpine: { pos: Vec3; rx: number; ry: number }[] = [];
    for (let i = 1; i < stations.length - 1; i++) {
      const st = at(stations, i);
      railSpine.push({
        pos: pt(side * (st.xMid + st.halfW + 0.01), st.yChine + 0.06, st.z),
        rx: 0.028,
        ry: 0.024,
      });
    }
    addSweptTube(acc, railSpine, 12, HYDRO_SKIFF_MATERIAL.trim, 42);
  }
}

/** Build the aerodynamic bridged central deck, forward hydrofoil wing, and swept cockpit cabin. */
function addDeckAndCockpitCanopy(acc: MeshAcc): void {
  // Aerodynamic bridge deck spanning between the twin hulls (`z = -3.1..+2.35 m`, `y = 0.48..0.88 m`).
  const deckStations: readonly {
    z: number;
    hw: number;
    yBot: number;
    yTop: number;
    yCrown: number;
  }[] = [
    { z: -3.15, hw: 1.22, yBot: 0.54, yTop: 0.72, yCrown: 0.76 },
    { z: -2.4, hw: 1.28, yBot: 0.52, yTop: 0.76, yCrown: 0.82 },
    { z: -1.2, hw: 1.32, yBot: 0.52, yTop: 0.82, yCrown: 0.9 },
    { z: 0.1, hw: 1.3, yBot: 0.52, yTop: 0.84, yCrown: 0.92 },
    { z: 1.2, hw: 1.24, yBot: 0.54, yTop: 0.8, yCrown: 0.88 },
    { z: 2.05, hw: 1.15, yBot: 0.56, yTop: 0.73, yCrown: 0.8 },
    { z: 2.55, hw: 0.92, yBot: 0.58, yTop: 0.67, yCrown: 0.71 },
  ];
  const deckRings: Vec3[][] = [];
  for (const ds of deckStations) {
    deckRings.push([
      pt(-ds.hw, ds.yBot + 0.05, ds.z),
      pt(-ds.hw * 0.65, ds.yBot, ds.z),
      pt(ds.hw * 0.65, ds.yBot, ds.z),
      pt(ds.hw, ds.yBot + 0.05, ds.z),
      pt(ds.hw, ds.yTop, ds.z),
      pt(ds.hw * 0.62, ds.yCrown, ds.z),
      pt(0, ds.yCrown + 0.03, ds.z),
      pt(-ds.hw * 0.62, ds.yCrown, ds.z),
      pt(-ds.hw, ds.yTop, ds.z),
    ]);
  }
  addClosedLoft(
    acc,
    deckRings,
    (r, s) => {
      if (r >= deckStations.length - 2 && s >= 4 && s <= 7) return HYDRO_SKIFF_MATERIAL.trim;
      if (s >= 4 && s <= 7) return HYDRO_SKIFF_MATERIAL.primary;
      return HYDRO_SKIFF_MATERIAL.secondary;
    },
    HYDRO_SKIFF_MATERIAL.trim,
    HYDRO_SKIFF_MATERIAL.trim,
    38,
  );

  // Submerged forward cross-hydrofoil wing linking the twin hulls near the bow (`z = +1.75 m`).
  const foilRings: Vec3[][] = [];
  for (const fx of [-1.18, -0.6, 0, 0.6, 1.18]) {
    const zLead = 1.98;
    const zTrail = 1.56;
    const zMid = 1.82;
    const yC = 0.24;
    const th = 0.036;
    foilRings.push([
      pt(fx, yC, zLead),
      pt(fx, yC + th, zMid),
      pt(fx, yC + th * 0.25, zTrail),
      pt(fx, yC - th * 0.25, zTrail),
      pt(fx, yC - th * 0.75, zMid),
    ]);
  }
  addClosedLoft(
    acc,
    foilRings,
    (_r, s) => (s <= 1 ? HYDRO_SKIFF_MATERIAL.metal : HYDRO_SKIFF_MATERIAL.trim),
    HYDRO_SKIFF_MATERIAL.metal,
    HYDRO_SKIFF_MATERIAL.metal,
    36,
  );

  // Streamlined cockpit superstructure & panoramic swept glass canopy (`z = -1.95..+1.85 m`, `y = 0.76..1.52 m`).
  const cabinStations: readonly {
    z: number;
    rx: number;
    yBase: number;
    yTop: number;
    isGlass: boolean;
  }[] = [
    { z: -2.05, rx: 0.42, yBase: 0.78, yTop: 0.96, isGlass: false },
    { z: -1.55, rx: 0.72, yBase: 0.78, yTop: 1.24, isGlass: false },
    { z: -0.95, rx: 0.86, yBase: 0.8, yTop: 1.44, isGlass: false },
    { z: -0.35, rx: 0.9, yBase: 0.82, yTop: 1.52, isGlass: true },
    { z: 0.3, rx: 0.86, yBase: 0.82, yTop: 1.48, isGlass: true },
    { z: 0.95, rx: 0.74, yBase: 0.8, yTop: 1.32, isGlass: true },
    { z: 1.45, rx: 0.56, yBase: 0.78, yTop: 1.12, isGlass: true },
    { z: 1.82, rx: 0.34, yBase: 0.75, yTop: 0.94, isGlass: false },
    { z: 2.02, rx: 0.14, yBase: 0.72, yTop: 0.82, isGlass: false },
  ];
  const cabSides = 28;
  const cabRings: Vec3[][] = [];
  for (const cs of cabinStations) {
    const ring: Vec3[] = [];
    for (let s = 0; s < cabSides; s++) {
      const a = (s / cabSides) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const y = sa >= 0 ? cs.yBase + (cs.yTop - cs.yBase) * sa ** 0.82 : cs.yBase + sa * 0.08;
      ring.push(pt(ca * cs.rx, y, cs.z));
    }
    cabRings.push(ring);
  }
  addClosedLoft(
    acc,
    cabRings,
    (ringIdx, segIdx) => {
      const st = at(cabinStations, ringIdx);
      const isUpperWindow = segIdx >= 2 && segIdx <= 11;
      if (st.isGlass && isUpperWindow) return HYDRO_SKIFF_MATERIAL.glass;
      if (ringIdx === cabinStations.length - 2) return HYDRO_SKIFF_MATERIAL.accent;
      if (segIdx === 0 || segIdx === 1 || segIdx === 12 || segIdx === 13) {
        return HYDRO_SKIFF_MATERIAL.trim;
      }
      return HYDRO_SKIFF_MATERIAL.primary;
    },
    HYDRO_SKIFF_MATERIAL.trim,
    HYDRO_SKIFF_MATERIAL.accent,
    42,
  );

  // Twin side cockpit deck grab rails (`metal`).
  for (const side of [-1, 1] as const) {
    addSweptTube(
      acc,
      [
        { pos: pt(side * 1.06, 0.8, -1.65), rx: 0.022, ry: 0.022 },
        { pos: pt(side * 1.06, 0.98, -1.45), rx: 0.022, ry: 0.022 },
        { pos: pt(side * 1.04, 0.98, 0.85), rx: 0.022, ry: 0.022 },
        { pos: pt(side * 0.98, 0.8, 1.15), rx: 0.022, ry: 0.022 },
      ],
      8,
      HYDRO_SKIFF_MATERIAL.metal,
      40,
    );
  }

  // Twin forward navigation headlamp pods tucked into the bow deck arch (`+z`).
  for (const side of [-1, 1] as const) {
    const lx = side * 0.74;
    const ly = 0.72;
    const podStations: readonly { z: number; r: number }[] = [
      { z: 1.75, r: 0.04 },
      { z: 2.05, r: 0.085 },
      { z: 2.38, r: 0.08 },
      { z: 2.52, r: 0.055 },
      { z: 2.58, r: 0.02 },
    ];
    const rings: Vec3[][] = [];
    for (const ps of podStations) {
      const ring: Vec3[] = [];
      for (let s = 0; s < 10; s++) {
        const a = (s / 10) * TAU;
        ring.push(pt(lx + Math.cos(a) * ps.r, ly + Math.sin(a) * ps.r, ps.z));
      }
      rings.push(ring);
    }
    addClosedLoft(
      acc,
      rings,
      (r) => (r >= podStations.length - 2 ? HYDRO_SKIFF_MATERIAL.glass : HYDRO_SKIFF_MATERIAL.trim),
      HYDRO_SKIFF_MATERIAL.metal,
      HYDRO_SKIFF_MATERIAL.glass,
      40,
    );
  }
}

/** Build twin aft ducted hydro-jet thruster nacelles (`z = -3.60..-1.45 m`) and dorsal comms fin (`y = 1.80 m`). */
function addAftHydroJetsAndCommsFin(acc: MeshAcc): void {
  for (const side of [-1, 1] as const) {
    const nx = side * 1.02;
    const ny = 0.88;
    const nacelleStations: readonly { z: number; rx: number; ry: number }[] = [
      { z: HYDRO_SKIFF_SIZE.sternZM, rx: 0.16, ry: 0.15 },
      { z: -3.42, rx: 0.24, ry: 0.23 },
      { z: -3.12, rx: 0.3, ry: 0.28 },
      { z: -2.45, rx: 0.34, ry: 0.31 },
      { z: -1.85, rx: 0.3, ry: 0.27 },
      { z: -1.42, rx: 0.18, ry: 0.16 },
      { z: -1.26, rx: 0.07, ry: 0.06 },
    ];
    const sides = 24;
    const rings: Vec3[][] = [];
    for (const ns of nacelleStations) {
      const ring: Vec3[] = [];
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * TAU;
        ring.push(pt(nx + Math.cos(a) * ns.rx, ny + Math.sin(a) * ns.ry, ns.z));
      }
      rings.push(ring);
    }
    addClosedLoft(
      acc,
      rings,
      (r) => {
        if (r === 0 || r === 1) return HYDRO_SKIFF_MATERIAL.metal;
        if (r === 2) return HYDRO_SKIFF_MATERIAL.accent;
        if (r === nacelleStations.length - 2) return HYDRO_SKIFF_MATERIAL.trim;
        return HYDRO_SKIFF_MATERIAL.primary;
      },
      HYDRO_SKIFF_MATERIAL.metal,
      HYDRO_SKIFF_MATERIAL.trim,
      44,
    );

    // Swept outer stabilizing rudder fin on each hydro-jet nacelle.
    const finRings: Vec3[][] = [
      [
        pt(nx + side * 0.28, ny + 0.02, -3.28),
        pt(nx + side * 0.28, ny + 0.02, -2.25),
        pt(nx + side * 0.28, ny - 0.06, -2.35),
        pt(nx + side * 0.28, ny - 0.06, -3.32),
      ],
      [
        pt(nx + side * 0.66, ny + 0.24, -3.44),
        pt(nx + side * 0.66, ny + 0.24, -2.74),
        pt(nx + side * 0.66, ny + 0.19, -2.8),
        pt(nx + side * 0.66, ny + 0.19, -3.46),
      ],
    ];
    addClosedLoft(
      acc,
      finRings,
      (_r, s) => (s === 0 ? HYDRO_SKIFF_MATERIAL.accent : HYDRO_SKIFF_MATERIAL.trim),
      HYDRO_SKIFF_MATERIAL.trim,
      HYDRO_SKIFF_MATERIAL.accent,
      30,
    );
  }

  // Swept dorsal maritime comms & lidar fin rising smoothly to y = 1.80 m.
  const finStations: readonly { y: number; zLead: number; zTrail: number; hw: number }[] = [
    { y: 1.32, zLead: -0.42, zTrail: -1.78, hw: 0.095 },
    { y: 1.54, zLead: -0.78, zTrail: -1.96, hw: 0.068 },
    { y: 1.72, zLead: -1.16, zTrail: -2.08, hw: 0.042 },
    { y: HYDRO_SKIFF_SIZE.heightM, zLead: -1.42, zTrail: -2.12, hw: 0.022 },
  ];
  const dorsalRings: Vec3[][] = [];
  for (const fs of finStations) {
    const zMid = fs.zLead + (fs.zTrail - fs.zLead) * 0.34;
    dorsalRings.push([
      pt(0, fs.y, fs.zLead),
      pt(fs.hw, fs.y, zMid),
      pt(fs.hw * 0.3, fs.y, fs.zTrail),
      pt(-fs.hw * 0.3, fs.y, fs.zTrail),
      pt(-fs.hw, fs.y, zMid),
    ]);
  }
  addClosedLoft(
    acc,
    dorsalRings,
    (r) => (r >= finStations.length - 2 ? HYDRO_SKIFF_MATERIAL.accent : HYDRO_SKIFF_MATERIAL.trim),
    HYDRO_SKIFF_MATERIAL.trim,
    HYDRO_SKIFF_MATERIAL.accent,
    32,
  );
}

/** Build the complete Coastal Hydro-Skiff model `{ mesh, materials }`. */
export function buildHydroSkiffModel(): HydroSkiffModel {
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  addTwinCatamaranHulls(acc);
  addDeckAndCockpitCanopy(acc);
  addAftHydroJetsAndCommsFin(acc);
  aftRails(acc);
  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: HYDRO_SKIFF_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildHydroSkiff(): SourceMesh {
  return buildHydroSkiffModel().mesh;
}

export default buildHydroSkiffModel;
