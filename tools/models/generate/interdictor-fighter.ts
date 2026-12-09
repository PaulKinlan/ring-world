// Procedural No Man's Sky Delta-Wing Interdictor Fighter generator (`ModelKind = 'craft'`).
//
// Aggressive needle-nose delta interceptor silhouette: 11.6 m wide x 3.4 m tall x 12.8 m long:
//   - Smoothly beveled 18-station chined fuselage lofted from aft turbine bulkhead (`z = -5.4 m`)
//     forward to sculpted interceptor nose cone (`z = +6.8 m`) with `stone` thermal belly &
//     `accent` dorsal squadron spine (~5,000+ triangles on LOD0 -> 3 progressive LODs)
//   - Panoramic 20-segment bubble `glass` cockpit canopy with armored `trim` frame hoops
//   - Wide swept multi-station sharp delta main wings (`span = 11.6 m`) with `trim` leading-edge
//     cuffs, drooped winglets, `marking` squadron chevrons, and twin multi-stage wingtip sensor cannons
//   - Twin beveled side-mounted ram air intakes & triple aft vectored afterburner thruster bells (`-z`)
//   - Tall swept dorsal stabilizer fin (`y = 3.4 m`) & grounded tricycle landing skids (`y = 0`)
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (`min.y === 0`),
//   nose pointing +z, symmetric across x = 0, CCW outward triangles on closed 2-manifold solids.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All 8 names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const INTERDICTOR_FIGHTER_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'marking',
  'glass',
];

export const INTERDICTOR_FIGHTER_MATERIAL = {
  primary: 0,
  secondary: 1,
  accent: 2,
  metal: 3,
  trim: 4,
  stone: 5,
  marking: 6,
  glass: 7,
} as const;

export type InterdictorFighterMaterialId =
  (typeof INTERDICTOR_FIGHTER_MATERIAL)[keyof typeof INTERDICTOR_FIGHTER_MATERIAL];

/** Nominal bounding dimensions of the Interdictor Fighter (metres). */
export const INTERDICTOR_FIGHTER_SIZE = {
  widthM: 11.6,
  heightM: 3.4,
  lengthM: 12.8,
} as const;

export interface InterdictorFighterModel {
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
  readonly mat: InterdictorFighterMaterialId;
}

interface MeshAcc {
  positions: number[];
  normals: number[];
  uvs: number[];
  materialIds: number[];
  indices: number[];
}

const TAU = Math.PI * 2;
const M = INTERDICTOR_FIGHTER_MATERIAL;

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
    mat: InterdictorFighterMaterialId,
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

function addClosedLoft(
  acc: MeshAcc,
  rings: readonly (readonly Vec3[])[],
  matFn: (ringIdx: number, segIdx: number) => InterdictorFighterMaterialId,
  capStartMat: InterdictorFighterMaterialId,
  capEndMat: InterdictorFighterMaterialId,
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

function addClosedBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  mat: InterdictorFighterMaterialId,
): void {
  const ring0: Vec3[] = [
    pt(cx - hx, cy - hy, cz - hz),
    pt(cx + hx, cy - hy, cz - hz),
    pt(cx + hx, cy + hy, cz - hz),
    pt(cx - hx, cy + hy, cz - hz),
  ];
  const ring1: Vec3[] = [
    pt(cx - hx, cy - hy, cz + hz),
    pt(cx + hx, cy - hy, cz + hz),
    pt(cx + hx, cy + hy, cz + hz),
    pt(cx - hx, cy + hy, cz + hz),
  ];
  addClosedLoft(acc, [ring0, ring1], () => mat, mat, mat, 25);
}

function addClosedStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  rx: number,
  rz: number,
  sides: number,
  mat: InterdictorFighterMaterialId,
): void {
  const ringA: Vec3[] = [];
  const ringB: Vec3[] = [];
  const ringM: Vec3[] = [];
  for (let s = 0; s < sides; s++) {
    const a = (s / sides) * TAU;
    const dx = Math.cos(a) * rx;
    const dz = Math.sin(a) * rz;
    ringA.push(pt(p0[0] + dx, p0[1], p0[2] + dz));
    ringM.push(
      pt(
        (p0[0] + p1[0]) * 0.5 + dx * 0.85,
        (p0[1] + p1[1]) * 0.5,
        (p0[2] + p1[2]) * 0.5 + dz * 0.85,
      ),
    );
    ringB.push(pt(p1[0] + dx, p1[1], p1[2] + dz));
  }
  addClosedLoft(acc, [ringA, ringM, ringB], (r) => (r === 1 ? M.metal : mat), mat, mat, 42);
}

function addClosedTubeZ(
  acc: MeshAcc,
  cx: number,
  cy: number,
  stations: readonly { z: number; rx: number; ry: number }[],
  sides: number,
  matFn: (r: number, s: number) => InterdictorFighterMaterialId,
  capStart: InterdictorFighterMaterialId,
  capEnd: InterdictorFighterMaterialId,
  creaseDeg = 42,
): void {
  const rings: Vec3[][] = [];
  for (const st of stations) {
    const ring: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * TAU;
      ring.push(pt(cx + Math.sin(a) * st.rx, cy + Math.cos(a) * st.ry, st.z));
    }
    rings.push(ring);
  }
  addClosedLoft(acc, rings, matFn, capStart, capEnd, creaseDeg);
}

/** 16-vertex smoothly chined fuselage cross-section ordered clockwise/CCW around +Z. */
function makeFuselageRing(
  z: number,
  yBot: number,
  yChine: number,
  yShoulder: number,
  yTop: number,
  wBelly: number,
  wChine: number,
  wShoulder: number,
  wSpine: number,
): Vec3[] {
  const yMidTop = (yShoulder + yTop) * 0.5;
  const wMidTop = (wShoulder + wSpine) * 0.55;
  const yMidLow = (yBot + yChine) * 0.52;
  const wMidLow = (wBelly + wChine) * 0.58;
  return [
    pt(0, yTop, z),
    pt(wSpine, yTop - 0.03, z),
    pt(wMidTop, yMidTop, z),
    pt(wShoulder, yShoulder, z),
    pt(wChine, yChine, z),
    pt(wMidLow, yMidLow, z),
    pt(wBelly, yBot + 0.04, z),
    pt(wBelly * 0.45, yBot + 0.01, z),
    pt(0, yBot, z),
    pt(-wBelly * 0.45, yBot + 0.01, z),
    pt(-wBelly, yBot + 0.04, z),
    pt(-wMidLow, yMidLow, z),
    pt(-wChine, yChine, z),
    pt(-wShoulder, yShoulder, z),
    pt(-wMidTop, yMidTop, z),
    pt(-wSpine, yTop - 0.03, z),
  ];
}

function addChinedFuselage(acc: MeshAcc): void {
  const keyStations = [
    {
      z: -5.4,
      yBot: 0.72,
      yChine: 1.05,
      yShoulder: 1.56,
      yTop: 1.92,
      wBelly: 0.68,
      wChine: 1.15,
      wShoulder: 0.92,
      wSpine: 0.28,
    },
    {
      z: -3.2,
      yBot: 0.6,
      yChine: 1.02,
      yShoulder: 1.64,
      yTop: 2.0,
      wBelly: 0.74,
      wChine: 1.28,
      wShoulder: 1.0,
      wSpine: 0.33,
    },
    {
      z: -0.8,
      yBot: 0.56,
      yChine: 1.04,
      yShoulder: 1.66,
      yTop: 2.01,
      wBelly: 0.75,
      wChine: 1.32,
      wShoulder: 0.99,
      wSpine: 0.32,
    },
    {
      z: 1.4,
      yBot: 0.6,
      yChine: 1.02,
      yShoulder: 1.58,
      yTop: 1.9,
      wBelly: 0.65,
      wChine: 1.14,
      wShoulder: 0.84,
      wSpine: 0.27,
    },
    {
      z: 3.4,
      yBot: 0.66,
      yChine: 0.96,
      yShoulder: 1.42,
      yTop: 1.64,
      wBelly: 0.44,
      wChine: 0.82,
      wShoulder: 0.56,
      wSpine: 0.2,
    },
    {
      z: 5.2,
      yBot: 0.74,
      yChine: 0.93,
      yShoulder: 1.22,
      yTop: 1.36,
      wBelly: 0.22,
      wChine: 0.46,
      wShoulder: 0.31,
      wSpine: 0.11,
    },
    {
      z: 6.3,
      yBot: 0.81,
      yChine: 0.92,
      yShoulder: 1.08,
      yTop: 1.16,
      wBelly: 0.09,
      wChine: 0.18,
      wShoulder: 0.12,
      wSpine: 0.05,
    },
    {
      z: 6.8,
      yBot: 0.84,
      yChine: 0.92,
      yShoulder: 1.01,
      yTop: 1.06,
      wBelly: 0.04,
      wChine: 0.08,
      wShoulder: 0.06,
      wSpine: 0.03,
    },
  ];

  // Subdivide each axial span x5 smoothly (`32` total stations).
  const rings: Vec3[][] = [];
  for (let i = 0; i < keyStations.length - 1; i++) {
    const a = at(keyStations, i);
    const b = at(keyStations, i + 1);
    const sub = i === keyStations.length - 2 ? 3 : 5;
    for (let k = 0; k < sub; k++) {
      const t = k / sub;
      rings.push(
        makeFuselageRing(
          lerp(a.z, b.z, t),
          lerp(a.yBot, b.yBot, t),
          lerp(a.yChine, b.yChine, t),
          lerp(a.yShoulder, b.yShoulder, t),
          lerp(a.yTop, b.yTop, t),
          lerp(a.wBelly, b.wBelly, t),
          lerp(a.wChine, b.wChine, t),
          lerp(a.wShoulder, b.wShoulder, t),
          lerp(a.wSpine, b.wSpine, t),
        ),
      );
    }
  }
  const last = at(keyStations, keyStations.length - 1);
  rings.push(
    makeFuselageRing(
      last.z,
      last.yBot,
      last.yChine,
      last.yShoulder,
      last.yTop,
      last.wBelly,
      last.wChine,
      last.wShoulder,
      last.wSpine,
    ),
  );

  addClosedLoft(
    acc,
    rings,
    (r, s) => {
      if (s >= 6 && s <= 10) return M.stone;
      if (s === 4 || s === 12) return M.trim;
      if (s === 0 || s === 15) return r >= 6 && r <= 12 ? M.accent : M.primary;
      if (r >= 13 && r <= 16) return M.marking;
      return s <= 2 || s >= 14 ? M.primary : M.secondary;
    },
    M.metal,
    M.accent,
    38,
  );
}

function addCanopy(acc: MeshAcc): void {
  const numZ = 14;
  const sides = 24;
  const rings: Vec3[][] = [];
  for (let iz = 0; iz <= numZ; iz++) {
    const u = iz / numZ;
    const z = lerp(-0.6, 3.5, u);
    const arch = Math.sin(u * Math.PI);
    const w = 0.14 + 0.42 * arch ** 0.72;
    const yBase = lerp(1.82, 1.44, u);
    const h = 0.16 + 0.48 * Math.sin(u ** 0.85 * Math.PI);
    const ring: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * TAU;
      const sx = Math.sin(a) * w;
      const cy = Math.cos(a);
      const y = cy >= 0 ? yBase + h * cy : yBase + h * 0.22 * cy;
      ring.push(pt(sx, y, z));
    }
    rings.push(ring);
  }

  addClosedLoft(
    acc,
    rings,
    (r, s) => {
      if (s >= 8 && s <= 16) return M.trim;
      if (r === 0 || r === 5 || r === 10 || r === 12) return M.trim;
      return M.glass;
    },
    M.trim,
    M.trim,
    40,
  );
}

function addDeltaWingSide(acc: MeshAcc, sign: -1 | 1): void {
  const keyRibs = [
    { x: sign * 1.05, zLead: 2.2, zTrail: -4.9, yLead: 1.08, yTrail: 1.02, thick: 0.24 },
    { x: sign * 2.1, zLead: 0.85, zTrail: -4.72, yLead: 1.04, yTrail: 0.98, thick: 0.2 },
    { x: sign * 3.35, zLead: -0.75, zTrail: -4.58, yLead: 0.98, yTrail: 0.93, thick: 0.16 },
    { x: sign * 4.4, zLead: -2.08, zTrail: -4.56, yLead: 0.91, yTrail: 0.87, thick: 0.13 },
    { x: sign * 5.25, zLead: -3.1, zTrail: -4.75, yLead: 0.84, yTrail: 0.82, thick: 0.1 },
    { x: sign * 5.8, zLead: -4.0, zTrail: -5.2, yLead: 0.48, yTrail: 0.46, thick: 0.08 },
  ];

  // Interpolate spanwise into 15 smooth airfoil stations; each airfoil uses a 12-point cambered section.
  const rings: Vec3[][] = [];
  const chordSteps = 5;
  for (let i = 0; i < keyRibs.length - 1; i++) {
    const a = at(keyRibs, i);
    const b = at(keyRibs, i + 1);
    const sub = i === keyRibs.length - 2 ? 2 : 3;
    for (let k = 0; k < sub; k++) {
      const t = k / sub;
      const x = lerp(a.x, b.x, t);
      const zLead = lerp(a.zLead, b.zLead, t);
      const zTrail = lerp(a.zTrail, b.zTrail, t);
      const yLead = lerp(a.yLead, b.yLead, t);
      const yTrail = lerp(a.yTrail, b.yTrail, t);
      const thick = lerp(a.thick, b.thick, t);
      rings.push(makeAirfoilSection(x, zLead, zTrail, yLead, yTrail, thick, chordSteps));
    }
  }
  const lr = at(keyRibs, keyRibs.length - 1);
  rings.push(
    makeAirfoilSection(lr.x, lr.zLead, lr.zTrail, lr.yLead, lr.yTrail, lr.thick, chordSteps),
  );

  addClosedLoft(
    acc,
    rings,
    (r, s) => {
      if (s === 0 || s === 11) return M.trim;
      if (r >= 6 && r <= 9) return M.marking;
      if (r >= 12) return M.accent;
      return s >= 4 && s <= 7 ? M.secondary : M.primary;
    },
    M.secondary,
    M.accent,
    26,
  );

  // Wingtip weapon/sensor cannon pod with cooling fins & barrel (`20` radial sides, `10` stations).
  addClosedTubeZ(
    acc,
    sign * 5.32,
    0.83,
    [
      { z: -5.1, rx: 0.12, ry: 0.12 },
      { z: -4.7, rx: 0.16, ry: 0.16 },
      { z: -4.0, rx: 0.16, ry: 0.16 },
      { z: -3.2, rx: 0.17, ry: 0.17 },
      { z: -2.9, rx: 0.12, ry: 0.12 },
      { z: -2.4, rx: 0.1, ry: 0.1 },
      { z: -1.75, rx: 0.06, ry: 0.06 },
      { z: -1.65, rx: 0.08, ry: 0.08 },
      { z: -1.45, rx: 0.05, ry: 0.05 },
    ],
    18,
    (r) => (r === 2 || r === 3 ? M.secondary : r >= 6 ? M.accent : M.metal),
    M.accent,
    M.metal,
    40,
  );
}

function makeAirfoilSection(
  x: number,
  zLead: number,
  zTrail: number,
  yLead: number,
  yTrail: number,
  thick: number,
  chordSteps: number,
): Vec3[] {
  const pts: Vec3[] = [];
  pts.push(pt(x, yLead, zLead));
  for (let i = 1; i < chordSteps; i++) {
    const f = i / chordSteps;
    const bulge = Math.sin(f * Math.PI);
    pts.push(pt(x, lerp(yLead, yTrail, f) + thick * bulge, lerp(zLead, zTrail, f)));
  }
  pts.push(pt(x, yTrail, zTrail));
  for (let i = chordSteps - 1; i >= 1; i--) {
    const f = i / chordSteps;
    const bulge = Math.sin(f * Math.PI);
    pts.push(pt(x, lerp(yLead, yTrail, f) - thick * 0.65 * bulge, lerp(zLead, zTrail, f)));
  }
  return pts;
}

function addIntakeNacelleSide(acc: MeshAcc, sign: -1 | 1): void {
  const cx = sign * 1.48;
  const ringStations = [
    { z: -5.55, w: 0.38, h: 0.38, cy: 1.24 },
    { z: -4.2, w: 0.45, h: 0.44, cy: 1.26 },
    { z: -2.8, w: 0.48, h: 0.46, cy: 1.26 },
    { z: -1.4, w: 0.48, h: 0.46, cy: 1.26 },
    { z: -0.2, w: 0.47, h: 0.45, cy: 1.26 },
    { z: 0.7, w: 0.44, h: 0.42, cy: 1.26 },
    { z: 1.25, w: 0.4, h: 0.38, cy: 1.25 },
    { z: 1.5, w: 0.36, h: 0.34, cy: 1.25 },
  ];
  const rings: Vec3[][] = ringStations.map((st) => {
    const ch = 0.08;
    return [
      pt(cx - st.w + ch, st.cy + st.h, st.z),
      pt(cx + st.w - ch, st.cy + st.h, st.z),
      pt(cx + st.w, st.cy + st.h - ch, st.z),
      pt(cx + st.w * 1.05, st.cy - st.h * 0.55, st.z),
      pt(cx + st.w - ch, st.cy - st.h * 0.72, st.z),
      pt(cx - st.w + ch, st.cy - st.h * 0.72, st.z),
      pt(cx - st.w * 1.05, st.cy - st.h * 0.55, st.z),
      pt(cx - st.w, st.cy + st.h - ch, st.z),
    ];
  });
  addClosedLoft(
    acc,
    rings,
    (r, s) => (r === 5 ? M.accent : s <= 1 ? M.primary : M.secondary),
    M.metal,
    M.trim,
    30,
  );
}

function addEngines(acc: MeshAcc): void {
  // Stepped central afterburner shroud + nozzle petals + luminous ion core (`24` sides).
  addClosedTubeZ(
    acc,
    0,
    1.28,
    [
      { z: -6.02, rx: 0.41, ry: 0.41 },
      { z: -5.84, rx: 0.49, ry: 0.49 },
      { z: -5.68, rx: 0.56, ry: 0.56 },
      { z: -5.45, rx: 0.55, ry: 0.55 },
      { z: -5.15, rx: 0.52, ry: 0.52 },
    ],
    32,
    (r, s) => (r === 0 ? (s % 2 === 0 ? M.metal : M.trim) : M.trim),
    M.glass,
    M.metal,
    42,
  );

  // Twin outboard nacelle thruster bells (`28` sides each).
  for (const sign of [-1, 1] as const) {
    addClosedTubeZ(
      acc,
      sign * 1.48,
      1.24,
      [
        { z: -5.96, rx: 0.27, ry: 0.27 },
        { z: -5.76, rx: 0.32, ry: 0.32 },
        { z: -5.58, rx: 0.36, ry: 0.36 },
        { z: -5.3, rx: 0.33, ry: 0.33 },
      ],
      28,
      (r, s) => (r === 0 ? (s % 2 === 0 ? M.metal : M.trim) : M.trim),
      M.glass,
      M.metal,
      42,
    );
  }
}

function addDorsalFin(acc: MeshAcc): void {
  const stations = [
    { y: 1.75, zLead: -1.6, zTrail: -5.35, t: 0.14 },
    { y: 2.05, zLead: -2.2, zTrail: -5.39, t: 0.12 },
    { y: 2.38, zLead: -2.85, zTrail: -5.43, t: 0.11 },
    { y: 2.7, zLead: -3.45, zTrail: -5.47, t: 0.09 },
    { y: 3.05, zLead: -4.05, zTrail: -5.51, t: 0.07 },
    { y: 3.4, zLead: -4.65, zTrail: -5.55, t: 0.05 },
  ];
  const rings: Vec3[][] = stations.map((st) => makeFinSection(st.y, st.zLead, st.zTrail, st.t));
  addClosedLoft(
    acc,
    rings,
    (r) => (r === 4 ? M.accent : r >= 2 ? M.marking : M.primary),
    M.trim,
    M.accent,
    24,
  );
}

function makeFinSection(y: number, zLead: number, zTrail: number, t: number): Vec3[] {
  return [
    pt(0, y, zLead),
    pt(t * 0.8, y, lerp(zLead, zTrail, 0.25)),
    pt(t, y, lerp(zLead, zTrail, 0.55)),
    pt(t * 0.5, y, lerp(zLead, zTrail, 0.85)),
    pt(0, y, zTrail),
    pt(-t * 0.5, y, lerp(zLead, zTrail, 0.85)),
    pt(-t, y, lerp(zLead, zTrail, 0.55)),
    pt(-t * 0.8, y, lerp(zLead, zTrail, 0.25)),
  ];
}

function addLandingGear(acc: MeshAcc): void {
  addClosedBox(acc, 0, 0.07, 3.65, 0.26, 0.07, 0.56, M.metal);
  addClosedStrut(acc, pt(0, 0.12, 3.55), pt(0, 0.78, 3.25), 0.08, 0.09, 12, M.trim);

  for (const sign of [-1, 1] as const) {
    const gx = sign * 1.58;
    addClosedBox(acc, gx, 0.07, -2.05, 0.28, 0.07, 0.92, M.metal);
    addClosedStrut(acc, pt(gx, 0.12, -1.55), pt(sign * 1.38, 1.02, -1.7), 0.08, 0.09, 12, M.trim);
    addClosedStrut(acc, pt(gx, 0.12, -2.55), pt(sign * 1.38, 1.02, -2.4), 0.08, 0.09, 12, M.trim);
  }
}

/** Build the No Man's Sky Delta-Wing Interdictor Fighter mesh and per-model material table. */
export function buildInterdictorFighterModel(): InterdictorFighterModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addChinedFuselage(acc);
  addCanopy(acc);
  addDeltaWingSide(acc, -1);
  addDeltaWingSide(acc, 1);
  addIntakeNacelleSide(acc, -1);
  addIntakeNacelleSide(acc, 1);
  addEngines(acc);
  addDorsalFin(acc);
  addLandingGear(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: INTERDICTOR_FIGHTER_MATERIALS };
}
