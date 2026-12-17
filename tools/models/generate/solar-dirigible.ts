// Procedural Arcward Solar Observation Dirigible / Gondola generator (`ModelKind = 'craft'`).
//
// Lighter-than-air silhouette: a 6.8 m wide x 6.4 m tall x 16.0 m long solar-heated observation
// dirigible pairing with Ringworld thermal surfing and O'Neill cylinder interior skies:
//   - Sleek 32-station ribbed teardrop-lenticular lifting envelope (`z = -8.0..+8.0 m`) with
//     dorsal solar-collector collector bands, 8 external longitudinal structural ribs, and a
//     pointed metallic mooring nose cone at +z (`z = +8.00 m`)
//   - Underslung panoramic observation gondola (`y = 0.2..1.95 m`) with wrap-around faceted
//     glass lounge windows, 6 diagonal metal suspension struts, and twin landing skids resting
//     flush on y = 0.000 m
//   - Twin side-outrigger ducted electric propulsor nacelles on streamlined airfoil pylons
//   - Four swept aerodynamic tail stabilizer fins (`+/-x`, `+/-y`) with accent rudder tips
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   mooring nose pointing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.

import type { SourceMesh } from '@arcward/core';
import { propellers } from './fleet-fittings.ts';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const SOLAR_DIRIGIBLE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'glass',
];

/** Semantic material slot ids matching `SOLAR_DIRIGIBLE_MATERIALS`. */
export const SOLAR_DIRIGIBLE_MATERIAL = {
  /** Main lifting envelope skin, gondola hull, and tail stabilizer planes. */
  primary: 0,
  /** Dorsal dark solar-absorber collector bands and lower gondola keel. */
  secondary: 1,
  /** Envelope racing stripe, mooring nose band, nacelle rings, and tail rudder tips. */
  accent: 2,
  /** Mooring nose cap, suspension struts, landing skids, and propulsor ducts. */
  metal: 3,
  /** Longitudinal envelope ribs, gondola rub-rail, and stabilizer leading edges. */
  trim: 4,
  /** Panoramic wrap-around observation gondola windows and forward bow viewport. */
  glass: 5,
} as const;

export type SolarDirigibleMaterialId =
  (typeof SOLAR_DIRIGIBLE_MATERIAL)[keyof typeof SOLAR_DIRIGIBLE_MATERIAL];

/** Nominal bounding dimensions of the Solar Observation Dirigible (metres). */
export const SOLAR_DIRIGIBLE_SIZE = {
  widthM: 6.8,
  heightM: 6.4,
  lengthM: 16.0,
  noseZM: 8.0,
  tailZM: -8.0,
} as const;

export interface SolarDirigibleModel {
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
  readonly mat: SolarDirigibleMaterialId;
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
  creaseDeg = 42,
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: SolarDirigibleMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => SolarDirigibleMaterialId,
  capStartMat: SolarDirigibleMaterialId,
  capEndMat: SolarDirigibleMaterialId,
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

/** Emit a closed swept tube along a 3D spine. */
function addSweptTube(
  acc: MeshAcc,
  spine: readonly { pos: Vec3; rx: number; ry: number }[],
  sides: number,
  mat: SolarDirigibleMaterialId,
  creaseDeg = 42,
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

/** Emit a closed strut between two 3D points. */
function addStrut(
  acc: MeshAcc,
  a: Vec3,
  b: Vec3,
  rA: number,
  rB: number,
  sides: number,
  mat: SolarDirigibleMaterialId,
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

/**
 * Evaluate the sleek lenticular-teardrop dirigible envelope radius `(rx, ry)` at `t ∈ [0, 1]`
 * where `t = 0` is aft tail (`z = -8.0 m`) and `t = 1` is forward mooring nose (`z = +8.0 m`).
 */
function evalEnvelopeSection(t: number): { z: number; rx: number; ry: number } {
  const z = -8.0 + t * 16.0;
  // Classic fuller-forward aerodynamic airship teardrop peaking around t = 0.62 (z = +1.9 m).
  const base = Math.sin(Math.PI * t ** 0.78);
  const env = Math.max(0.03, base ** 0.72);
  // Subtle lenticular cross-section: slightly wider than tall (6.6 m wide x 4.2 m envelope height).
  return { z, rx: 3.3 * env, ry: 2.1 * env };
}

/** Build the ribbed solar-heated teardrop lifting envelope (`yCenter = 4.30 m`, top `y = 6.40 m`). */
function addLiftingEnvelope(acc: MeshAcc): void {
  const yCenter = 4.3;
  const zSteps = 32;
  const radSides = 32;
  const rings: Vec3[][] = [];

  for (let i = 0; i <= zSteps; i++) {
    const t = i / zSteps;
    const sec = evalEnvelopeSection(t);
    const ring: Vec3[] = [];
    for (let s = 0; s < radSides; s++) {
      const a = (s / radSides) * TAU;
      ring.push(pt(Math.cos(a) * sec.rx, yCenter + Math.sin(a) * sec.ry, sec.z));
    }
    rings.push(ring);
  }

  addClosedLoft(
    acc,
    rings,
    (ringIdx, segIdx) => {
      // Pointed metallic mooring nose cap at +z (`ringIdx >= zSteps - 2`).
      if (ringIdx >= zSteps - 2) return SOLAR_DIRIGIBLE_MATERIAL.metal;
      // Forward accent nose collar ring.
      if (ringIdx === zSteps - 3 || ringIdx === zSteps - 4) return SOLAR_DIRIGIBLE_MATERIAL.accent;
      // Dorsal solar-collector thermal-absorber panels along the upper crown (`segIdx ∈ [4..11]`).
      const isSolarCrown = segIdx >= 4 && segIdx <= 11;
      if (isSolarCrown && ringIdx >= 6 && ringIdx <= zSteps - 6) {
        return SOLAR_DIRIGIBLE_MATERIAL.secondary;
      }
      // Mid-flank horizontal racing stripe (`segIdx === 0, 15, 16, 31`).
      if (segIdx === 0 || segIdx === 15 || segIdx === 16 || segIdx === 31) {
        return SOLAR_DIRIGIBLE_MATERIAL.accent;
      }
      return SOLAR_DIRIGIBLE_MATERIAL.primary;
    },
    SOLAR_DIRIGIBLE_MATERIAL.trim,
    SOLAR_DIRIGIBLE_MATERIAL.metal,
    46,
  );

  // 8 external longitudinal structural envelope ribs hugging the hull from tail to nose collar.
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const spine: { pos: Vec3; rx: number; ry: number }[] = [];
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const t = 0.08 + (i / steps) * 0.82;
      const sec = evalEnvelopeSection(t);
      spine.push({
        pos: pt(ca * (sec.rx + 0.03), yCenter + sa * (sec.ry + 0.03), sec.z),
        rx: 0.045,
        ry: 0.055,
      });
    }
    addSweptTube(acc, spine, 6, SOLAR_DIRIGIBLE_MATERIAL.trim, 36);
  }
}

/** Build the underslung panoramic glass observation gondola, suspension struts, and y = 0 skids. */
function addObservationGondolaAndSkids(acc: MeshAcc): void {
  // Streamlined observation gondola cabin (`z = -2.7..+3.5 m`, `y = 0.24..1.92 m`).
  const stations: readonly {
    z: number;
    rx: number;
    yBot: number;
    yTop: number;
    hasWindows: boolean;
  }[] = [
    { z: -2.75, rx: 0.16, yBot: 0.85, yTop: 1.2, hasWindows: false },
    { z: -2.15, rx: 0.62, yBot: 0.45, yTop: 1.62, hasWindows: false },
    { z: -1.35, rx: 0.96, yBot: 0.28, yTop: 1.88, hasWindows: true },
    { z: -0.2, rx: 1.06, yBot: 0.24, yTop: 1.94, hasWindows: true },
    { z: 1.05, rx: 1.04, yBot: 0.24, yTop: 1.94, hasWindows: true },
    { z: 2.15, rx: 0.92, yBot: 0.28, yTop: 1.84, hasWindows: true },
    { z: 2.95, rx: 0.68, yBot: 0.42, yTop: 1.56, hasWindows: true },
    { z: 3.45, rx: 0.34, yBot: 0.64, yTop: 1.24, hasWindows: false },
    { z: 3.68, rx: 0.12, yBot: 0.82, yTop: 1.04, hasWindows: false },
  ];
  const gSides = 24;
  const rings: Vec3[][] = [];
  for (const st of stations) {
    const ring: Vec3[] = [];
    const yMid = (st.yBot + st.yTop) * 0.5;
    const ry = (st.yTop - st.yBot) * 0.5;
    for (let s = 0; s < gSides; s++) {
      const a = (s / gSides) * TAU;
      ring.push(pt(Math.cos(a) * st.rx, yMid + Math.sin(a) * ry, st.z));
    }
    rings.push(ring);
  }
  addClosedLoft(
    acc,
    rings,
    (ringIdx, segIdx) => {
      const st = at(stations, ringIdx);
      // Panoramic wrap-around glass observation windows along the upper sides & forward bow.
      const isWindowBand = (segIdx >= 0 && segIdx <= 4) || (segIdx >= 7 && segIdx <= 12);
      if (st.hasWindows && isWindowBand) return SOLAR_DIRIGIBLE_MATERIAL.glass;
      if (ringIdx === stations.length - 2) return SOLAR_DIRIGIBLE_MATERIAL.accent;
      if (segIdx === 5 || segIdx === 6) return SOLAR_DIRIGIBLE_MATERIAL.primary;
      return segIdx >= 13 ? SOLAR_DIRIGIBLE_MATERIAL.secondary : SOLAR_DIRIGIBLE_MATERIAL.trim;
    },
    SOLAR_DIRIGIBLE_MATERIAL.trim,
    SOLAR_DIRIGIBLE_MATERIAL.glass,
    42,
  );

  // 6 diagonal metal suspension struts cradling the gondola cleanly up to the envelope belly.
  for (const side of [-1, 1] as const) {
    for (const [zLow, zHigh] of [
      [-1.4, -1.75],
      [0.35, 0.35],
      [2.05, 2.4],
    ] as const) {
      addStrut(
        acc,
        pt(side * 0.88, 1.72, zLow),
        pt(side * 1.48, 2.65, zHigh),
        0.048,
        0.056,
        8,
        SOLAR_DIRIGIBLE_MATERIAL.metal,
      );
    }
  }

  // Twin upturned gondola landing skids resting EXACTLY on y = 0.000 m at x = +/-0.76 m.
  for (const side of [-1, 1] as const) {
    const sx = side * 0.76;
    const skidR = 0.045;
    const skidY = skidR; // bottom touches y = 0.000 m exact!
    addSweptTube(
      acc,
      [
        { pos: pt(sx, skidY + 0.14, -1.85), rx: 0.032, ry: 0.032 },
        { pos: pt(sx, skidY, -1.45), rx: skidR, ry: skidR },
        { pos: pt(sx, skidY, 0.2), rx: skidR, ry: skidR },
        { pos: pt(sx, skidY, 1.85), rx: skidR, ry: skidR },
        { pos: pt(sx, skidY + 0.18, 2.35), rx: 0.032, ry: 0.032 },
      ],
      10,
      SOLAR_DIRIGIBLE_MATERIAL.metal,
      40,
    );
    addStrut(
      acc,
      pt(sx, skidY + 0.02, -1.1),
      pt(side * 0.62, 0.36, -0.95),
      0.036,
      0.042,
      8,
      SOLAR_DIRIGIBLE_MATERIAL.metal,
    );
    addStrut(
      acc,
      pt(sx, skidY + 0.02, 1.45),
      pt(side * 0.62, 0.36, 1.35),
      0.036,
      0.042,
      8,
      SOLAR_DIRIGIBLE_MATERIAL.metal,
    );
  }
}

/** Build twin outrigger ducted electric propulsor nacelles and 4 swept aerodynamic tail fins. */
function addPropulsorsAndTailFins(acc: MeshAcc): void {
  // Twin side-outrigger electric propulsor nacelles (`x = +/-2.65 m`, `y = 2.05 m`, `z = -0.35 m`).
  for (const side of [-1, 1] as const) {
    const nx = side * 2.65;
    const ny = 2.05;
    // Streamlined pylon strut linking gondola flank to propulsor nacelle.
    addStrut(
      acc,
      pt(side * 0.96, 1.48, -0.35),
      pt(nx - side * 0.32, ny, -0.35),
      0.075,
      0.065,
      10,
      SOLAR_DIRIGIBLE_MATERIAL.trim,
    );

    const nacStations: readonly { z: number; r: number }[] = [
      { z: -1.45, r: 0.12 },
      { z: -1.18, r: 0.36 },
      { z: -0.65, r: 0.44 },
      { z: 0.15, r: 0.42 },
      { z: 0.55, r: 0.34 },
      { z: 0.78, r: 0.14 },
    ];
    const rings: Vec3[][] = [];
    for (const ns of nacStations) {
      const ring: Vec3[] = [];
      for (let s = 0; s < 16; s++) {
        const a = (s / 16) * TAU;
        ring.push(pt(nx + Math.cos(a) * ns.r, ny + Math.sin(a) * ns.r, ns.z));
      }
      rings.push(ring);
    }
    addClosedLoft(
      acc,
      rings,
      (r) => {
        if (r === 1 || r === 4) return SOLAR_DIRIGIBLE_MATERIAL.accent;
        if (r === 0) return SOLAR_DIRIGIBLE_MATERIAL.metal;
        return SOLAR_DIRIGIBLE_MATERIAL.primary;
      },
      SOLAR_DIRIGIBLE_MATERIAL.metal,
      SOLAR_DIRIGIBLE_MATERIAL.metal,
      44,
    );
  }

  // Four swept cruciform tail stabilizer fins (`+/-x` horizontal elevators, `+/-y` vertical rudders)
  // extending out to x = +/-3.40 m (`width = 6.80 m`) and y up to 6.38 m.
  const yCenter = 4.3;
  const finDirs: readonly { dx: number; dy: number; span: number }[] = [
    { dx: 1, dy: 0, span: 3.4 },
    { dx: -1, dy: 0, span: 3.4 },
    { dx: 0, dy: 1, span: 2.08 },
    { dx: 0, dy: -1, span: 1.92 },
  ];

  for (const fd of finDirs) {
    const px = -fd.dy;
    const py = fd.dx;
    const finStations: readonly { r: number; zLead: number; zTrail: number; th: number }[] = [
      { r: 0.92, zLead: -4.1, zTrail: -7.25, th: 0.14 },
      { r: fd.span * 0.62, zLead: -5.25, zTrail: -7.52, th: 0.095 },
      { r: fd.span, zLead: -6.15, zTrail: -7.7, th: 0.048 },
    ];
    const rings: Vec3[][] = [];
    for (const fs of finStations) {
      const cx = fd.dx * fs.r;
      const cy = yCenter + fd.dy * fs.r;
      const zMid = fs.zLead + (fs.zTrail - fs.zLead) * 0.34;
      rings.push([
        pt(cx, cy, fs.zLead),
        pt(cx + px * fs.th, cy + py * fs.th, zMid),
        pt(cx + px * fs.th * 0.28, cy + py * fs.th * 0.28, fs.zTrail),
        pt(cx - px * fs.th * 0.28, cy - py * fs.th * 0.28, fs.zTrail),
        pt(cx - px * fs.th, cy - py * fs.th, zMid),
      ]);
    }
    addClosedLoft(
      acc,
      rings,
      (r, s) => {
        if (r === finStations.length - 2) return SOLAR_DIRIGIBLE_MATERIAL.accent;
        if (s === 0 || s === 4) return SOLAR_DIRIGIBLE_MATERIAL.trim;
        return SOLAR_DIRIGIBLE_MATERIAL.primary;
      },
      SOLAR_DIRIGIBLE_MATERIAL.trim,
      SOLAR_DIRIGIBLE_MATERIAL.accent,
      34,
    );
  }
}

/** Build the complete Arcward Solar Observation Dirigible model `{ mesh, materials }`. */
export function buildSolarDirigibleModel(): SolarDirigibleModel {
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  addLiftingEnvelope(acc);
  addObservationGondolaAndSkids(acc);
  addPropulsorsAndTailFins(acc);
  propellers(acc);
  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: SOLAR_DIRIGIBLE_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildSolarDirigible(): SourceMesh {
  return buildSolarDirigibleModel().mesh;
}

export default buildSolarDirigibleModel;
