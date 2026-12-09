// Procedural No Man's Sky Needle-Nose Atmospheric Starship 3D generator (`ModelKind = 'craft'`).
//
// Silhouette & proportions (`~9.6 m long x 7.2 m wide x 2.6 m tall`):
//   - Razor-tapered needle-nose interceptor fuselage (`z = -4.20 .. +5.40 m`) with primary dorsal
//     spine, dark secondary ventral keel, bright interceptor nose collar (`accent`), and ventral
//     ceramic thermal re-entry heat-shield strake (`stone`)
//   - Panoramic tear-drop bubble canopy (`glass`) framed by dark canopy coaming (`trim`)
//   - Cranked swept delta wings (`+/-3.60 m` span) with crisp wing striping (`marking`), dual
//     wingtip turbo-ramjet pods (`metal`), towering dorsal tail stabilizer fin (`y = 2.60 m`),
//     central heavy vector thruster cowling, and tripod landing struts touching `y = 0.000 m`.
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (`min.y === 0`),
//   needle nose pointing +z, symmetric across x = 0, closed outward-CCW 2-manifold solids.
import { MODEL_BASE_MATERIALS, type SourceMesh } from '@arcward/core';

/** All 8 base material names used by the Needle-Nose Starship (`MODEL_BASE_MATERIALS`). */
export const NEEDLE_STARSHIP_MATERIALS: readonly string[] = [...MODEL_BASE_MATERIALS];

export const NEEDLE_STARSHIP_MATERIAL = {
  primary: 0,
  secondary: 1,
  accent: 2,
  metal: 3,
  trim: 4,
  stone: 5,
  marking: 6,
  glass: 7,
} as const;

type MatId = (typeof NEEDLE_STARSHIP_MATERIAL)[keyof typeof NEEDLE_STARSHIP_MATERIAL];

export const NEEDLE_STARSHIP_SIZE = {
  widthM: 7.2,
  heightM: 2.6,
  lengthM: 9.6,
} as const;

export interface NeedleStarshipModel {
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
  readonly mat: MatId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: MatId): number => {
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
  matFn: (r: number, s: number) => MatId,
  capStartMat: MatId,
  capEndMat: MatId,
  creaseDeg = 42,
): void {
  const R = rings.length;
  if (R < 2) return;
  const M = at(rings, 0).length;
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
    return pt(sx / M, sy / M, sz / M);
  };
  const startCapIdx = pts.length;
  pts.push(centroid(at(rings, 0)));
  const endCapIdx = pts.length;
  pts.push(centroid(at(rings, R - 1)));

  const tris: TriSpec[] = [];
  for (let r = 0; r < R - 1; r++) {
    const v0 = r / (R - 1);
    const v1 = (r + 1) / (R - 1);
    for (let s = 0; s < M; s++) {
      const sNext = (s + 1) % M;
      const u0 = s / M;
      const u1 = (s + 1) / M;
      const a = r * M + s;
      const b = r * M + sNext;
      const c = (r + 1) * M + sNext;
      const d = (r + 1) * M + s;
      const m = matFn(r, s);
      tris.push({ a, b, c, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat: m });
      tris.push({ a, b: c, c: d, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat: m });
    }
  }

  for (let s = 0; s < M; s++) {
    const sNext = (s + 1) % M;
    tris.push({
      a: startCapIdx,
      b: sNext,
      c: s,
      uvA: [0.5, 0.5],
      uvB: [(s + 1) / M, 0],
      uvC: [s / M, 0],
      mat: capStartMat,
    });
    const base = (R - 1) * M;
    tris.push({
      a: endCapIdx,
      b: base + s,
      c: base + sNext,
      uvA: [0.5, 0.5],
      uvB: [s / M, 1],
      uvC: [(s + 1) / M, 1],
      mat: capEndMat,
    });
  }

  emitClosedSolid(acc, pts, tris, creaseDeg);
}

function addNeedleFuselage(acc: MeshAcc): void {
  // Long sharp needle-nose interceptor fuselage (`z = -4.20 .. +5.40 m`, total length `9.60 m`).
  const M = 48;
  const fKeys = [
    { z: -4.2, cy: 1.02, rx: 0.48, ry: 0.42 },
    { z: -2.8, cy: 1.05, rx: 0.72, ry: 0.52 },
    { z: -1.1, cy: 1.04, rx: 0.78, ry: 0.54 },
    { z: 0.8, cy: 0.98, rx: 0.58, ry: 0.44 },
    { z: 2.7, cy: 0.88, rx: 0.34, ry: 0.26 },
    { z: 4.3, cy: 0.78, rx: 0.16, ry: 0.12 },
    { z: 5.4, cy: 0.72, rx: 0.045, ry: 0.04 },
  ];
  const stations: typeof fKeys = [];
  const sub = 4;
  for (let i = 0; i < fKeys.length - 1; i++) {
    const a = at(fKeys, i);
    const b = at(fKeys, i + 1);
    for (let k = 0; k < sub; k++) {
      const t = k / sub;
      stations.push({
        z: a.z + (b.z - a.z) * t,
        cy: a.cy + (b.cy - a.cy) * t,
        rx: a.rx + (b.rx - a.rx) * t,
        ry: a.ry + (b.ry - a.ry) * t,
      });
    }
  }
  stations.push(at(fKeys, fKeys.length - 1));
  const rings = stations.map((st) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < M; s++) {
      const a = (s / M) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      ring.push(pt(Math.sign(ca) * Math.abs(ca) ** 0.88 * st.rx, st.cy + sa * st.ry, st.z));
    }
    return ring;
  });
  addClosedLoft(
    acc,
    rings,
    (r, s) => {
      const sa = Math.sin(((s + 0.5) / M) * TAU);
      if (r >= 16 && r < 20) return NEEDLE_STARSHIP_MATERIAL.accent;
      if (r >= 12 && r < 16 && sa > 0.3) return NEEDLE_STARSHIP_MATERIAL.marking;
      if (sa < -0.3) return NEEDLE_STARSHIP_MATERIAL.secondary;
      return NEEDLE_STARSHIP_MATERIAL.primary;
    },
    NEEDLE_STARSHIP_MATERIAL.metal,
    NEEDLE_STARSHIP_MATERIAL.metal,
    40,
  );
}

function addBubbleCanopyAndHeatShield(acc: MeshAcc): void {
  // Panoramic tear-drop cockpit glass dome (`glass`) + coaming (`trim`).
  const M = 36;
  const cKeys = [
    { z: -1.55, cy: 1.48, rx: 0.34, ry: 0.22 },
    { z: -0.75, cy: 1.62, rx: 0.42, ry: 0.32 },
    { z: 0.15, cy: 1.54, rx: 0.36, ry: 0.28 },
    { z: 0.95, cy: 1.38, rx: 0.23, ry: 0.16 },
    { z: 1.48, cy: 1.24, rx: 0.09, ry: 0.06 },
  ];
  const cStations: typeof cKeys = [];
  for (let i = 0; i < cKeys.length - 1; i++) {
    const a = at(cKeys, i);
    const b = at(cKeys, i + 1);
    for (let k = 0; k < 3; k++) {
      const t = k / 3;
      cStations.push({
        z: a.z + (b.z - a.z) * t,
        cy: a.cy + (b.cy - a.cy) * t,
        rx: a.rx + (b.rx - a.rx) * t,
        ry: a.ry + (b.ry - a.ry) * t,
      });
    }
  }
  cStations.push(at(cKeys, cKeys.length - 1));
  const canopyRings = cStations.map((st) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < M; s++) {
      const a = (s / M) * TAU;
      ring.push(pt(Math.cos(a) * st.rx, st.cy + Math.sin(a) * st.ry, st.z));
    }
    return ring;
  });
  addClosedLoft(
    acc,
    canopyRings,
    (r, s) =>
      r < 2 || Math.sin(((s + 0.5) / M) * TAU) < -0.5
        ? NEEDLE_STARSHIP_MATERIAL.trim
        : NEEDLE_STARSHIP_MATERIAL.glass,
    NEEDLE_STARSHIP_MATERIAL.trim,
    NEEDLE_STARSHIP_MATERIAL.trim,
    45,
  );

  // Ventral ablative ceramic heat-shield keel (`stone`).
  const shieldRings = [
    { z: -3.2, w: 0.44, y0: 0.42, y1: 0.56 },
    { z: -1.0, w: 0.5, y0: 0.4, y1: 0.54 },
    { z: 1.8, w: 0.26, y0: 0.48, y1: 0.6 },
    { z: 3.6, w: 0.12, y0: 0.58, y1: 0.68 },
  ].map((st) => [
    pt(-st.w, st.y1, st.z),
    pt(st.w, st.y1, st.z),
    pt(st.w * 0.8, st.y0, st.z),
    pt(-st.w * 0.8, st.y0, st.z),
  ]);
  addClosedLoft(
    acc,
    shieldRings,
    () => NEEDLE_STARSHIP_MATERIAL.stone,
    NEEDLE_STARSHIP_MATERIAL.stone,
    NEEDLE_STARSHIP_MATERIAL.stone,
    25,
  );
}

function addSweptWingsFinAndThrusters(acc: MeshAcc): void {
  // Cranked delta interceptor wings (`+/-3.60 m` span -> `7.20 m` total width) + wingtip ramjets.
  const M = 32;
  for (const side of [-1, 1] as const) {
    const wingRings = [
      { x: side * 0.68, zLe: 0.55, zTe: -3.35, y: 0.94, th: 0.11 },
      { x: side * 1.95, zLe: -0.75, zTe: -3.55, y: 0.88, th: 0.08 },
      { x: side * 3.15, zLe: -1.95, zTe: -3.72, y: 0.84, th: 0.055 },
      { x: side * 3.6, zLe: -2.45, zTe: -3.82, y: 0.98, th: 0.036 },
    ].map((ws) => [
      pt(ws.x, ws.y, ws.zLe),
      pt(ws.x, ws.y + ws.th, ws.zLe * 0.6 + ws.zTe * 0.4),
      pt(ws.x, ws.y, ws.zTe),
      pt(ws.x, ws.y - ws.th * 0.75, ws.zLe * 0.55 + ws.zTe * 0.45),
    ]);
    addClosedLoft(
      acc,
      wingRings,
      (r, s) => {
        if (r === 2) return NEEDLE_STARSHIP_MATERIAL.accent;
        if (r === 1 && s <= 1) return NEEDLE_STARSHIP_MATERIAL.marking;
        return s >= 2 ? NEEDLE_STARSHIP_MATERIAL.secondary : NEEDLE_STARSHIP_MATERIAL.primary;
      },
      NEEDLE_STARSHIP_MATERIAL.trim,
      NEEDLE_STARSHIP_MATERIAL.accent,
      30,
    );

    // Wingtip turbine nacelle (`metal` intake + `stone` ceramic exhaust throat).
    const podKeys = [
      { z: -3.88, r: 0.14, mat: NEEDLE_STARSHIP_MATERIAL.stone },
      { z: -3.55, r: 0.22, mat: NEEDLE_STARSHIP_MATERIAL.metal },
      { z: -2.55, r: 0.24, mat: NEEDLE_STARSHIP_MATERIAL.primary },
      { z: -1.85, r: 0.18, mat: NEEDLE_STARSHIP_MATERIAL.metal },
    ];
    const podStations: typeof podKeys = [];
    for (let i = 0; i < podKeys.length - 1; i++) {
      const a = at(podKeys, i);
      const b = at(podKeys, i + 1);
      for (let k = 0; k < 3; k++) {
        const t = k / 3;
        podStations.push({ z: a.z + (b.z - a.z) * t, r: a.r + (b.r - a.r) * t, mat: a.mat });
      }
    }
    podStations.push(at(podKeys, podKeys.length - 1));
    const podRings = podStations.map((ps) => {
      const ring: Vec3[] = [];
      for (let s = 0; s < M; s++) {
        const a = (s / M) * TAU;
        ring.push(pt(side * 3.12 + Math.cos(a) * ps.r, 0.85 + Math.sin(a) * ps.r, ps.z));
      }
      return ring;
    });
    addClosedLoft(
      acc,
      podRings,
      (r) => at(podStations, r).mat,
      NEEDLE_STARSHIP_MATERIAL.stone,
      NEEDLE_STARSHIP_MATERIAL.metal,
      36,
    );
  }

  // Towering dorsal tail stabilizer fin rising cleanly to `y = 2.60 m`.
  const finRings = [
    { y: 1.4, zLe: -1.9, zTe: -3.95, w: 0.085 },
    { y: 2.0, zLe: -2.45, zTe: -4.08, w: 0.055 },
    { y: 2.6, zLe: -3.15, zTe: -4.18, w: 0.028 },
  ].map((fs) => [
    pt(-fs.w, fs.y, fs.zLe),
    pt(fs.w, fs.y, fs.zLe * 0.5 + fs.zTe * 0.5),
    pt(0, fs.y, fs.zTe),
    pt(-fs.w * 0.7, fs.y, fs.zLe * 0.4 + fs.zTe * 0.6),
  ]);
  addClosedLoft(
    acc,
    finRings,
    (r) => (r === 1 ? NEEDLE_STARSHIP_MATERIAL.accent : NEEDLE_STARSHIP_MATERIAL.marking),
    NEEDLE_STARSHIP_MATERIAL.trim,
    NEEDLE_STARSHIP_MATERIAL.accent,
    28,
  );

  // Heavy central fusion thruster cowling + ceramic bell (`metal` + `stone`).
  const nozzleRings = [
    { z: -4.45, r: 0.34 },
    { z: -4.3, r: 0.44 },
    { z: -4.15, r: 0.52 },
    { z: -3.9, r: 0.55 },
    { z: -3.65, r: 0.56 },
  ].map((ns) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < 36; s++) {
      const a = (s / 36) * TAU;
      ring.push(pt(Math.cos(a) * ns.r, 1.02 + Math.sin(a) * ns.r, ns.z));
    }
    return ring;
  });
  addClosedLoft(
    acc,
    nozzleRings,
    (r) => (r <= 1 ? NEEDLE_STARSHIP_MATERIAL.stone : NEEDLE_STARSHIP_MATERIAL.metal),
    NEEDLE_STARSHIP_MATERIAL.stone,
    NEEDLE_STARSHIP_MATERIAL.metal,
    38,
  );
}

function addLandingGear(acc: MeshAcc): void {
  // Three landing gear struts + articulated footpads touching `y = 0.000 m`.
  const legs: Array<{ readonly x: number; readonly z: number; readonly topY: number }> = [
    { x: 0.0, z: 2.05, topY: 0.62 },
    { x: -1.45, z: -2.15, topY: 0.85 },
    { x: 1.45, z: -2.15, topY: 0.85 },
  ];
  for (const leg of legs) {
    const strut = [
      { y: 0.08, r: 0.065 },
      { y: leg.topY, r: 0.075 },
    ].map((st) => [
      pt(leg.x - st.r, st.y, leg.z - st.r),
      pt(leg.x + st.r, st.y, leg.z - st.r),
      pt(leg.x + st.r, st.y, leg.z + st.r),
      pt(leg.x - st.r, st.y, leg.z + st.r),
    ]);
    addClosedLoft(
      acc,
      strut,
      () => NEEDLE_STARSHIP_MATERIAL.metal,
      NEEDLE_STARSHIP_MATERIAL.metal,
      NEEDLE_STARSHIP_MATERIAL.metal,
      25,
    );

    // Wide footpad resting flat at `min.y = 0.000 m`.
    const pad = [
      { y: 0.0, w: 0.16, l: 0.24 },
      { y: 0.09, w: 0.11, l: 0.16 },
    ].map((p) => [
      pt(leg.x - p.w, p.y, leg.z - p.l),
      pt(leg.x + p.w, p.y, leg.z - p.l),
      pt(leg.x + p.w, p.y, leg.z + p.l),
      pt(leg.x - p.w, p.y, leg.z + p.l),
    ]);
    addClosedLoft(
      acc,
      pad,
      () => NEEDLE_STARSHIP_MATERIAL.trim,
      NEEDLE_STARSHIP_MATERIAL.trim,
      NEEDLE_STARSHIP_MATERIAL.trim,
      25,
    );
  }
}

/** Build the complete No Man's Sky Needle-Nose Atmospheric Starship model `{ mesh, materials }`. */
export function buildNeedleStarshipModel(): NeedleStarshipModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addNeedleFuselage(acc);
  addBubbleCanopyAndHeatShield(acc);
  addSweptWingsFinAndThrusters(acc);
  addLandingGear(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: NEEDLE_STARSHIP_MATERIALS };
}

export function buildNeedleStarship(): SourceMesh {
  return buildNeedleStarshipModel().mesh;
}

export default buildNeedleStarshipModel;
