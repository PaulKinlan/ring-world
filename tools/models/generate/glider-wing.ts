// Procedural Arcward Swept Rigid-Wing Glider generator (`ModelKind = 'craft'`).
//
// Aerodynamic silhouette: an 8.5 m wingspan swept rigid-wing / ribbed-canopy glider pairing
// with the flycycle (`#2410`) and Suit -> Glider handoff (`#2467`, `?flags=traversal-feel`):
//   - Continuous gull-swept cambered NACA-style airfoil main wing (8.5 m span) tapering into
//     upturned forward-swept aerodynamic wingtips
//   - 14 external aerodynamic structural canopy ribs hugging the upper wing camber
//   - Sculpted central fuselage pod with pointed +z nose fairing, dorsal glass canopy visor,
//     pitot/variometer probe, and accent spine telemetry fin
//   - Underslung ergonomic pilot harness cradle, trapezoid A-frame control bar, and twin
//     upturned landing skids resting flush on y = 0
//   - Twin swept aft control booms carrying an angled V-tail stabilizer and horizontal bridge,
//     plus paired under-wing thermal-sensor pods
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   nose pointing +z (matching `flycycle.ts`), symmetric across x = 0, CCW outward triangles
//   on closed 2-manifold solids. No colour is stored; looks come from per-model material names
//   and the province palette.

import type { SourceMesh } from '@arcward/core';
import { flyingWires } from './fleet-fittings.ts';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const GLIDER_WING_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'glass',
];

/** Semantic material slot ids matching `GLIDER_WING_MATERIALS`. */
export const GLIDER_WING_MATERIAL = {
  /** Upper rigid-wing canopy skin, fuselage fairing, and V-tail outer planes. */
  primary: 0,
  /** Lower airfoil cambered skin, fuselage belly, and pilot harness shell. */
  secondary: 1,
  /** Wingtip aero stripes, dorsal ridge chevron, V-tail tips, and sensor collars. */
  accent: 2,
  /** Control A-frame, twin aft booms, landing skids, struts, and pitot probe. */
  metal: 3,
  /** Leading-edge spar, structural canopy ribs, harness bolsters, and tail bridge. */
  trim: 4,
  /** Dorsal canopy visor and under-wing thermal-sensor nose lenses. */
  glass: 5,
} as const;

export type GliderWingMaterialId = (typeof GLIDER_WING_MATERIAL)[keyof typeof GLIDER_WING_MATERIAL];

/** Nominal bounding dimensions of the Arcward Glider (metres). */
export const GLIDER_WING_SIZE = {
  spanM: 8.5,
  lengthM: 2.6,
  heightM: 1.42,
  noseZM: 1.3,
  tailZM: -1.3,
} as const;

export interface GliderWingModel {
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
  readonly mat: GliderWingMaterialId;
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

function smoothstep(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: GliderWingMaterialId): number => {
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

/**
 * Emit a closed loft through ordered rings of equal vertex count `M`, capped with centroid fans
 * at both ends. Every segment receives a deterministic material chosen by `matFn`.
 */
function addClosedLoft(
  acc: MeshAcc,
  rings: readonly (readonly Vec3[])[],
  matFn: (ringIdx: number, segIdx: number) => GliderWingMaterialId,
  capStartMat: GliderWingMaterialId,
  capEndMat: GliderWingMaterialId,
  creaseDeg = 42,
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

/** Emit a closed swept tube along a 3D centerline with per-station elliptical radii. */
function addSweptTube(
  acc: MeshAcc,
  spine: readonly { pos: Vec3; rx: number; ry: number }[],
  sides: number,
  mat: GliderWingMaterialId,
  creaseDeg = 46,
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

/** Emit a closed strut connecting two 3D points with tapered circular ends. */
function addStrut(
  acc: MeshAcc,
  a: Vec3,
  b: Vec3,
  rA: number,
  rB: number,
  sides: number,
  mat: GliderWingMaterialId,
): void {
  const dir = sub3(b, a);
  if (Math.hypot(dir[0], dir[1], dir[2]) < 1e-4) return;
  const mid: Vec3 = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
  addSweptTube(
    acc,
    [
      { pos: a, rx: rA, ry: rA },
      { pos: mid, rx: (rA + rB) * 0.5, ry: (rA + rB) * 0.5 },
      { pos: b, rx: rB, ry: rB },
    ],
    sides,
    mat,
  );
}

interface WingStation {
  x: number;
  yBase: number;
  zLead: number;
  chord: number;
  thickness: number;
  camber: number;
  twistRad: number;
  cantRad: number;
}

/**
 * Evaluate the continuous gull-swept rigid-wing geometry at span fraction `u` in `[-1, 1]`.
 * Leading edge faces `+z`, trailing edge `-z`, with upturned forward-swept aerodynamic wingtips.
 */
function evalWingStation(u: number): WingStation {
  const a = Math.abs(u);
  const halfSpan = GLIDER_WING_SIZE.spanM * 0.5; // 4.25 m

  // Spanwise x coordinate reaches exact +/-4.25 m at |u| = 1.
  const x = u * halfSpan;

  // Gentle gull dihedral across main span, curving cleanly up into winglets beyond a = 0.84.
  const wingletT = smoothstep((a - 0.82) / 0.18);
  const gullY = 1.05 + 0.14 * Math.sin(a * Math.PI * 0.78) + 0.05 * a;
  const yBase = lerp(gullY, 1.385, wingletT);

  // Leading edge sweeps gracefully aft over mid-wing, then hooks forward at the winglet tip
  // while staying safely behind the central nose fairing apex (z = +1.30 m).
  const midSweep = 0.94 - 0.44 * a ** 1.15;
  const forwardHook = 0.3 * wingletT * wingletT;
  const zLead = midSweep + forwardHook;

  // Smooth elliptical-trapezoidal chord taper down to sleek 0.24 m wingtip.
  const chord = lerp(1.36, 0.56, a ** 1.12) * (1 - 0.58 * wingletT);

  // Airfoil thickness and camber taper cleanly toward tips; stays strictly positive for clean manifold.
  const thickness = lerp(0.155, 0.068, a) * (1 - 0.35 * wingletT);
  const camber = lerp(0.088, 0.042, a) * (1 - 0.45 * wingletT);

  // Washout twist (slight nose-down at tips) and winglet cant roll angle.
  const twistRad = -0.055 * a;
  const cantRad = Math.sign(u) * 0.76 * wingletT;

  return { x, yBase, zLead, chord, thickness, camber, twistRad, cantRad };
}

/**
 * Compute one closed airfoil ring of `N` points (strictly non-zero trailing edge thickness)
 * ordered counter-clockwise around the cross-section.
 */
function buildAirfoilRing(st: WingStation, samples: number): Vec3[] {
  const ring: Vec3[] = [];
  const cosT = Math.cos(st.twistRad);
  const sinT = Math.sin(st.twistRad);
  const cosC = Math.cos(st.cantRad);
  const sinC = Math.sin(st.cantRad);

  // Parametric angle around airfoil: 0 = leading edge (+z), PI = trailing edge (-z).
  // Upper surface for theta in (0, PI), lower surface for theta in (PI, TAU).
  for (let i = 0; i < samples; i++) {
    const theta = (i / samples) * TAU;
    const isUpper = i > 0 && i < samples / 2;
    const isTrail = i === samples / 2;
    const s = 0.5 * (1 - Math.cos(theta)); // 0 at LE, 1 at TE

    // NACA 4-digit-inspired finite-TE thickness distribution (min 14% at TE for crisp bevel).
    const yt =
      st.thickness *
      (1.45 * Math.sqrt(Math.max(0, s)) - 0.62 * s - 0.58 * s * s - 0.16 * s * s * s + 0.055 * s);
    // Reflexed flying-wing camber line peaking around 35% chord.
    const yc = st.camber * (4 * s * (1 - s) * (1 - 0.32 * s));

    const localY = isTrail ? yc : isUpper ? yc + yt : yc - yt * 0.76;
    // Local z relative to 30% chord pivot (positive toward +z leading edge).
    const localZ = (0.3 - s) * st.chord;

    // Apply washout pitch twist around local x axis.
    const zTw = localZ * cosT - localY * sinT;
    const yTw = localZ * sinT + localY * cosT;

    // Apply winglet cant roll around local z axis.
    const xOut = st.x - yTw * sinC;
    const yOut = st.yBase + yTw * cosC;
    const zOut = st.zLead - 0.3 * st.chord + zTw;

    ring.push(pt(xOut, yOut, zOut));
  }
  return ring;
}

/** Build the continuous gull-swept rigid-wing main airfoil (`-4.25 m` to `+4.25 m`). */
function addMainWing(acc: MeshAcc): void {
  const spanSegs = 64;
  const ringPts = 20;
  const rings: Vec3[][] = [];
  const uList: number[] = [];

  for (let i = 0; i <= spanSegs; i++) {
    const u = -1 + (2 * i) / spanSegs;
    uList.push(u);
    rings.push(buildAirfoilRing(evalWingStation(u), ringPts));
  }

  addClosedLoft(
    acc,
    rings,
    (ringIdx, segIdx) => {
      const uMid = Math.abs(0.5 * (at(uList, ringIdx) + at(uList, ringIdx + 1)));
      // Forward-swept wingtips carry accent racing stripes.
      if (uMid > 0.85) return GLIDER_WING_MATERIAL.accent;
      // Reinforced leading-edge spar strip around theta = 0.
      if (segIdx === 0 || segIdx === ringPts - 1) return GLIDER_WING_MATERIAL.trim;
      // Trailing edge flap trim strip.
      if (segIdx === ringPts / 2 - 1 || segIdx === ringPts / 2) return GLIDER_WING_MATERIAL.trim;
      // Upper surface primary, lower surface secondary.
      if (segIdx < ringPts / 2) return GLIDER_WING_MATERIAL.primary;
      return GLIDER_WING_MATERIAL.secondary;
    },
    GLIDER_WING_MATERIAL.accent,
    GLIDER_WING_MATERIAL.accent,
    44,
  );
}

/** Build 14 external aerodynamic canopy ribs (7 per wing) hugging the upper wing contour. */
function addCanopyRibs(acc: MeshAcc): void {
  const ribFractions = [0.16, 0.28, 0.4, 0.52, 0.64, 0.75, 0.84];
  for (const side of [-1, 1] as const) {
    for (let ri = 0; ri < ribFractions.length; ri++) {
      const u = side * at(ribFractions, ri);
      const st = evalWingStation(u);
      const ribMat = ri % 3 === 0 ? GLIDER_WING_MATERIAL.metal : GLIDER_WING_MATERIAL.trim;
      const spine: { pos: Vec3; rx: number; ry: number }[] = [];
      const steps = 10;
      const cosT = Math.cos(st.twistRad);
      const sinT = Math.sin(st.twistRad);
      const cosC = Math.cos(st.cantRad);
      const sinC = Math.sin(st.cantRad);

      for (let k = 0; k <= steps; k++) {
        const frac = k / steps;
        const s = lerp(0.06, 0.94, frac);
        const yt =
          st.thickness *
          (1.45 * Math.sqrt(s) - 0.62 * s - 0.58 * s * s - 0.16 * s * s * s + 0.055 * s);
        const yc = st.camber * (4 * s * (1 - s) * (1 - 0.32 * s));
        const localY = yc + yt + 0.011;
        const localZ = (0.3 - s) * st.chord;
        const zTw = localZ * cosT - localY * sinT;
        const yTw = localZ * sinT + localY * cosT;
        const xOut = st.x - yTw * sinC;
        const yOut = st.yBase + yTw * cosC;
        const zOut = st.zLead - 0.3 * st.chord + zTw;
        const taper = 0.65 + 0.35 * Math.sin(frac * Math.PI);
        spine.push({
          pos: pt(xOut, yOut, zOut),
          rx: 0.016 * taper,
          ry: 0.019 * taper,
        });
      }
      addSweptTube(acc, spine, 6, ribMat, 36);
    }
  }
}

/** Build the sculpted central fuselage fairing pod with pointed +z nose (`z = +1.30 m`). */
function addFuselagePod(acc: MeshAcc): void {
  const stations: readonly {
    z: number;
    yCenter: number;
    rx: number;
    ryTop: number;
    ryBot: number;
  }[] = [
    { z: -0.78, yCenter: 0.96, rx: 0.055, ryTop: 0.055, ryBot: 0.05 },
    { z: -0.58, yCenter: 0.92, rx: 0.16, ryTop: 0.14, ryBot: 0.18 },
    { z: -0.32, yCenter: 0.87, rx: 0.25, ryTop: 0.21, ryBot: 0.25 },
    { z: -0.02, yCenter: 0.84, rx: 0.3, ryTop: 0.25, ryBot: 0.27 },
    { z: 0.3, yCenter: 0.82, rx: 0.29, ryTop: 0.25, ryBot: 0.24 },
    { z: 0.62, yCenter: 0.78, rx: 0.24, ryTop: 0.2, ryBot: 0.19 },
    { z: 0.92, yCenter: 0.74, rx: 0.16, ryTop: 0.14, ryBot: 0.13 },
    { z: 1.14, yCenter: 0.71, rx: 0.085, ryTop: 0.075, ryBot: 0.07 },
    { z: GLIDER_WING_SIZE.noseZM, yCenter: 0.69, rx: 0.026, ryTop: 0.024, ryBot: 0.024 },
  ];

  const ringPts = 16;
  const rings: Vec3[][] = [];
  for (const st of stations) {
    const ring: Vec3[] = [];
    for (let s = 0; s < ringPts; s++) {
      const a = (s / ringPts) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const ry = sa >= 0 ? st.ryTop : st.ryBot;
      ring.push(pt(ca * st.rx, st.yCenter + sa * ry, st.z));
    }
    rings.push(ring);
  }

  addClosedLoft(
    acc,
    rings,
    (ringIdx, segIdx) => {
      // Forward nose cone tip accent chevron.
      if (ringIdx >= stations.length - 2) return GLIDER_WING_MATERIAL.accent;
      // Dorsal glass canopy skylight visor over the forward-mid crown.
      const isUpperCrown = segIdx >= 2 && segIdx <= 5;
      if (isUpperCrown && ringIdx >= 3 && ringIdx <= 6) return GLIDER_WING_MATERIAL.glass;
      // Upper fairing primary, lower belly secondary.
      if (segIdx < ringPts / 2) return GLIDER_WING_MATERIAL.primary;
      return GLIDER_WING_MATERIAL.secondary;
    },
    GLIDER_WING_MATERIAL.trim,
    GLIDER_WING_MATERIAL.accent,
    44,
  );

  // Dorsal aero spine fin running along the top ridge of the fuselage.
  const finRings: Vec3[][] = [];
  const finZ = [-0.66, -0.35, -0.04, 0.24, 0.42];
  const finH = [0.05, 0.14, 0.17, 0.11, 0.03];
  const finYBase = [1.04, 1.07, 1.08, 1.06, 1.02];
  for (let i = 0; i < finZ.length; i++) {
    const z = at(finZ, i);
    const h = at(finH, i);
    const yb = at(finYBase, i);
    const wBot = 0.038;
    const wTop = 0.012;
    finRings.push([pt(-wBot, yb, z), pt(wBot, yb, z), pt(wTop, yb + h, z), pt(-wTop, yb + h, z)]);
  }
  addClosedLoft(
    acc,
    finRings,
    (_r, s) => (s === 2 ? GLIDER_WING_MATERIAL.accent : GLIDER_WING_MATERIAL.trim),
    GLIDER_WING_MATERIAL.trim,
    GLIDER_WING_MATERIAL.accent,
    30,
  );

  // Underside pitot / variometer sensor mast as one continuous swept tube (stays <= +1.26 m).
  addSweptTube(
    acc,
    [
      { pos: pt(0, 0.65, 0.72), rx: 0.019, ry: 0.019 },
      { pos: pt(0, 0.56, 0.96), rx: 0.014, ry: 0.014 },
      { pos: pt(0, 0.56, 1.24), rx: 0.008, ry: 0.008 },
    ],
    8,
    GLIDER_WING_MATERIAL.metal,
    40,
  );
}

/** Build the underslung pilot harness cradle, trapezoid control A-frame, and twin skids (y = 0). */
function addHarnessAndSkids(acc: MeshAcc): void {
  // Sculpted pilot harness cradle slung beneath the fuselage pod (y = 0.16..0.52).
  const harnessStations: readonly {
    z: number;
    yCenter: number;
    rx: number;
    ryTop: number;
    ryBot: number;
  }[] = [
    { z: -0.54, yCenter: 0.34, rx: 0.11, ryTop: 0.09, ryBot: 0.09 },
    { z: -0.34, yCenter: 0.32, rx: 0.21, ryTop: 0.13, ryBot: 0.13 },
    { z: -0.08, yCenter: 0.3, rx: 0.26, ryTop: 0.15, ryBot: 0.14 },
    { z: 0.18, yCenter: 0.31, rx: 0.24, ryTop: 0.14, ryBot: 0.13 },
    { z: 0.42, yCenter: 0.35, rx: 0.15, ryTop: 0.1, ryBot: 0.1 },
    { z: 0.54, yCenter: 0.39, rx: 0.06, ryTop: 0.055, ryBot: 0.055 },
  ];
  const hRings: Vec3[][] = [];
  const hSides = 12;
  for (const st of harnessStations) {
    const ring: Vec3[] = [];
    for (let s = 0; s < hSides; s++) {
      const a = (s / hSides) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      ring.push(pt(ca * st.rx, st.yCenter + sa * (sa >= 0 ? st.ryTop : st.ryBot), st.z));
    }
    hRings.push(ring);
  }
  addClosedLoft(
    acc,
    hRings,
    (_r, s) => (s < hSides / 2 ? GLIDER_WING_MATERIAL.trim : GLIDER_WING_MATERIAL.secondary),
    GLIDER_WING_MATERIAL.trim,
    GLIDER_WING_MATERIAL.trim,
    40,
  );

  // Twin vertical suspension pylons tying the harness cradle into the central fuselage keel.
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      pt(side * 0.16, 0.41, 0.16),
      pt(side * 0.19, 0.72, 0.2),
      0.022,
      0.026,
      8,
      GLIDER_WING_MATERIAL.metal,
    );
    addStrut(
      acc,
      pt(side * 0.15, 0.4, -0.24),
      pt(side * 0.18, 0.73, -0.22),
      0.022,
      0.026,
      8,
      GLIDER_WING_MATERIAL.metal,
    );
  }

  // Classic swept trapezoid control A-frame + horizontal pilot control bar at z = +0.62 m.
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      pt(side * 0.24, 0.9, 0.42),
      pt(side * 0.55, 0.31, 0.62),
      0.02,
      0.018,
      8,
      GLIDER_WING_MATERIAL.metal,
    );
  }
  addStrut(
    acc,
    pt(-0.58, 0.32, 0.62),
    pt(0.58, 0.32, 0.62),
    0.019,
    0.019,
    10,
    GLIDER_WING_MATERIAL.trim,
  );

  // Twin upturned landing skids resting EXACTLY on y = 0.000 m at x = +/-0.44 m.
  for (const side of [-1, 1] as const) {
    const sx = side * 0.44;
    const skidR = 0.024;
    const skidY = skidR; // bottom of tube touches y = 0.0 exactly!
    const skidSpine: { pos: Vec3; rx: number; ry: number }[] = [
      { pos: pt(sx, skidY + 0.055, -0.66), rx: 0.016, ry: 0.016 },
      { pos: pt(sx, skidY, -0.52), rx: skidR, ry: skidR },
      { pos: pt(sx, skidY, -0.15), rx: skidR, ry: skidR },
      { pos: pt(sx, skidY, 0.25), rx: skidR, ry: skidR },
      { pos: pt(sx, skidY, 0.52), rx: skidR, ry: skidR },
      { pos: pt(sx, skidY + 0.09, 0.7), rx: 0.018, ry: 0.018 },
    ];
    addSweptTube(acc, skidSpine, 8, GLIDER_WING_MATERIAL.metal, 42);

    // Paired swept struts connecting each skid to the harness cradle & wing root.
    addStrut(
      acc,
      pt(sx, skidY + 0.01, 0.34),
      pt(side * 0.21, 0.28, 0.22),
      0.018,
      0.02,
      8,
      GLIDER_WING_MATERIAL.metal,
    );
    addStrut(
      acc,
      pt(sx, skidY + 0.01, -0.34),
      pt(side * 0.2, 0.29, -0.26),
      0.018,
      0.02,
      8,
      GLIDER_WING_MATERIAL.metal,
    );
  }
}

/** Build twin swept aft control booms and angled V-tail stabilizer extending back to z = -1.30 m. */
function addTailBoomsAndVTail(acc: MeshAcc): void {
  for (const side of [-1, 1] as const) {
    // Tapered aft control boom from wing root pylon back to tail yoke.
    addSweptTube(
      acc,
      [
        { pos: pt(side * 0.62, 0.97, -0.18), rx: 0.036, ry: 0.032 },
        { pos: pt(side * 0.56, 0.94, -0.58), rx: 0.028, ry: 0.026 },
        { pos: pt(side * 0.48, 0.91, -0.98), rx: 0.024, ry: 0.022 },
        { pos: pt(side * 0.44, 0.9, -1.24), rx: 0.02, ry: 0.019 },
      ],
      10,
      GLIDER_WING_MATERIAL.metal,
      44,
    );

    // Swept angled V-tail fin rising outward from each boom end back to z = -1.30 m.
    const finStations: readonly {
      t: number;
      xOff: number;
      yOff: number;
      zLead: number;
      chord: number;
      thick: number;
    }[] = [
      { t: 0, xOff: 0, yOff: 0, zLead: -0.9, chord: 0.36, thick: 0.028 },
      { t: 0.5, xOff: 0.16, yOff: 0.22, zLead: -0.99, chord: 0.29, thick: 0.022 },
      { t: 1, xOff: 0.3, yOff: 0.4, zLead: -1.08, chord: 0.22, thick: 0.016 },
    ];
    const finRings: Vec3[][] = [];
    for (const fs of finStations) {
      const cx = side * (0.44 + fs.xOff);
      const cy = 0.9 + fs.yOff;
      const zL = fs.zLead;
      const zT = fs.zLead - fs.chord; // reaches -1.30 m at tip
      const zMid = lerp(zL, zT, 0.36);
      const th = fs.thick;
      // Closed symmetric 6-point diamond airfoil in the horizontal plane.
      finRings.push([
        pt(cx, cy, zL),
        pt(cx + side * th, cy - th * 0.5, zMid),
        pt(cx + side * th * 0.25, cy - th * 0.15, zT),
        pt(cx - side * th * 0.25, cy + th * 0.15, zT),
        pt(cx - side * th, cy + th * 0.5, zMid),
      ]);
    }
    addClosedLoft(
      acc,
      finRings,
      (ringIdx) =>
        ringIdx === finStations.length - 2
          ? GLIDER_WING_MATERIAL.accent
          : GLIDER_WING_MATERIAL.primary,
      GLIDER_WING_MATERIAL.trim,
      GLIDER_WING_MATERIAL.accent,
      36,
    );
  }

  // Horizontal trim stabilizer bridge connecting the two aft booms (`x ∈ [-0.46, +0.46]`).
  const bridgeX = [-0.46, -0.22, 0, 0.22, 0.46];
  const bridgeRings: Vec3[][] = [];
  for (const bx of bridgeX) {
    const zLead = -0.96;
    const zTrail = -1.24;
    const zMid = -1.05;
    const yC = 0.905;
    const th = 0.022;
    bridgeRings.push([
      pt(bx, yC, zLead),
      pt(bx, yC + th, zMid),
      pt(bx, yC + th * 0.28, zTrail),
      pt(bx, yC - th * 0.28, zTrail),
      pt(bx, yC - th * 0.85, zMid),
    ]);
  }
  addClosedLoft(
    acc,
    bridgeRings,
    (_r, s) => (s <= 1 ? GLIDER_WING_MATERIAL.trim : GLIDER_WING_MATERIAL.secondary),
    GLIDER_WING_MATERIAL.trim,
    GLIDER_WING_MATERIAL.trim,
    36,
  );
}

/** Build paired under-wing thermal-sensor pods (`x = +/-1.85 m`) with glass nose lenses. */
function addThermalSensorPods(acc: MeshAcc): void {
  for (const side of [-1, 1] as const) {
    const st = evalWingStation(side * 0.435);
    const px = st.x;
    const py = st.yBase - 0.14;
    const pzFront = st.zLead - 0.08;

    // Pylon connecting sensor pod cleanly to lower wing surface.
    addStrut(
      acc,
      pt(px, py + 0.03, pzFront - 0.26),
      pt(px, st.yBase + 0.02, pzFront - 0.24),
      0.02,
      0.026,
      8,
      GLIDER_WING_MATERIAL.trim,
    );

    // Streamlined sensor pod body with glass thermal dome lens facing +z.
    const podStations: readonly { z: number; r: number }[] = [
      { z: pzFront - 0.56, r: 0.014 },
      { z: pzFront - 0.44, r: 0.044 },
      { z: pzFront - 0.2, r: 0.056 },
      { z: pzFront - 0.04, r: 0.052 },
      { z: pzFront + 0.05, r: 0.034 },
      { z: pzFront + 0.09, r: 0.012 },
    ];
    const rings: Vec3[][] = [];
    const sides = 12;
    for (const ps of podStations) {
      const ring: Vec3[] = [];
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * TAU;
        ring.push(pt(px + Math.cos(a) * ps.r, py + Math.sin(a) * ps.r, ps.z));
      }
      rings.push(ring);
    }
    addClosedLoft(
      acc,
      rings,
      (ringIdx) => {
        if (ringIdx >= podStations.length - 2) return GLIDER_WING_MATERIAL.glass;
        if (ringIdx === podStations.length - 3) return GLIDER_WING_MATERIAL.accent;
        return GLIDER_WING_MATERIAL.metal;
      },
      GLIDER_WING_MATERIAL.trim,
      GLIDER_WING_MATERIAL.glass,
      44,
    );
  }
}

/** Build the complete Arcward Glider model `{ mesh, materials }` for `tools/models`. */
export function buildGliderWingModel(): GliderWingModel {
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  addMainWing(acc);
  addCanopyRibs(acc);
  addFuselagePod(acc);
  addHarnessAndSkids(acc);
  addTailBoomsAndVTail(acc);
  addThermalSensorPods(acc);
  flyingWires(acc);
  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: GLIDER_WING_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildGliderWing(): SourceMesh {
  return buildGliderWingModel().mesh;
}

export default buildGliderWingModel;
