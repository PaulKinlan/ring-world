// Procedural Niven Feline Sky-Rider Flycycle Skimmer 3D generator (`ModelKind = 'craft'`).
//
// Silhouette & proportions (`~3.8 m long x 2.1 m wide x 1.25 m tall`):
//   - Razor-swept aerodynamic monocoque hull (`z = -1.90 .. +1.90 m`) with feline ear-vane sensor
//     cowls flanking a sculpted wrap-around glass canopy dome (`glass`) and ergonomic cockpit saddle
//   - Swept ion-glide winglet foils (+X/-X) with wingtip vortex emitters and aerodynamic markings
//   - Twin underslung ion-repulsor drive pods (`metal`), ablative ceramic nozzle cones & belly
//     heat-shield plate (`stone`), intake bezels (`trim`), and twin ground-contact landing skids
//     resting flush at `y = 0.000 m`.
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (`min.y === 0`),
//   nose pointing +z, symmetric across x = 0, closed outward-CCW 2-manifold solids.
import { MODEL_BASE_MATERIALS, type SourceMesh } from '@arcward/core';

/** All 8 base material names used by the Flycycle Skimmer (`MODEL_BASE_MATERIALS`). */
export const FLYCYCLE_SKIMMER_MATERIALS: readonly string[] = [...MODEL_BASE_MATERIALS];

export const FLYCYCLE_SKIMMER_MATERIAL = {
  primary: 0,
  secondary: 1,
  accent: 2,
  metal: 3,
  trim: 4,
  stone: 5,
  marking: 6,
  glass: 7,
} as const;

type MatId = (typeof FLYCYCLE_SKIMMER_MATERIAL)[keyof typeof FLYCYCLE_SKIMMER_MATERIAL];

export const FLYCYCLE_SKIMMER_SIZE = {
  widthM: 2.1,
  heightM: 1.25,
  lengthM: 3.8,
} as const;

export interface FlycycleSkimmerModel {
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

function addHull(acc: MeshAcc): void {
  const M = 48;
  const keys = [
    { z: -1.9, cy: 0.48, rx: 0.14, ry: 0.12, dorsal: 0 },
    { z: -1.45, cy: 0.54, rx: 0.28, ry: 0.22, dorsal: 1 },
    { z: -0.75, cy: 0.58, rx: 0.36, ry: 0.26, dorsal: 1 },
    { z: 0.0, cy: 0.56, rx: 0.4, ry: 0.28, dorsal: 1 },
    { z: 0.72, cy: 0.52, rx: 0.34, ry: 0.24, dorsal: 1 },
    { z: 1.38, cy: 0.44, rx: 0.21, ry: 0.16, dorsal: 0.3 },
    { z: 1.9, cy: 0.37, rx: 0.06, ry: 0.055, dorsal: 0 },
  ];

  const stations: Array<{ z: number; cy: number; rx: number; ry: number; dorsal: number }> = [];
  const sub = 4;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = at(keys, i);
    const b = at(keys, i + 1);
    for (let k = 0; k < sub; k++) {
      const t = k / sub;
      stations.push({
        z: a.z + (b.z - a.z) * t,
        cy: a.cy + (b.cy - a.cy) * t,
        rx: a.rx + (b.rx - a.rx) * t,
        ry: a.ry + (b.ry - a.ry) * t,
        dorsal: a.dorsal + (b.dorsal - a.dorsal) * t,
      });
    }
  }
  stations.push(at(keys, keys.length - 1));

  const rings: Vec3[][] = stations.map((st) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < M; s++) {
      const a = (s / M) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const crest = sa > 0.7 ? (sa - 0.7) * 0.14 * st.dorsal : 0;
      const x = Math.sign(ca) * Math.abs(ca) ** 0.85 * st.rx;
      const y = st.cy + sa * st.ry + crest;
      ring.push(pt(x, y, st.z));
    }
    return ring;
  });

  addClosedLoft(
    acc,
    rings,
    (r, s) => {
      const a = ((s + 0.5) / M) * TAU;
      const sa = Math.sin(a);
      if (r >= 4 && r < 8 && sa > 0.45) return FLYCYCLE_SKIMMER_MATERIAL.accent;
      if (r >= 16 && r < 20 && sa > 0.2) return FLYCYCLE_SKIMMER_MATERIAL.marking;
      if (sa < -0.25) return FLYCYCLE_SKIMMER_MATERIAL.secondary;
      return FLYCYCLE_SKIMMER_MATERIAL.primary;
    },
    FLYCYCLE_SKIMMER_MATERIAL.metal,
    FLYCYCLE_SKIMMER_MATERIAL.accent,
    46,
  );
}

function addCanopyAndSeat(acc: MeshAcc): void {
  // Wrap-around aerodynamic cockpit glass dome (`glass`) + frame/saddle (`trim`).
  const M = 36;
  const gKeys = [
    { z: -0.25, cy: 0.78, rx: 0.21, ry: 0.12 },
    { z: 0.05, cy: 0.86, rx: 0.26, ry: 0.19 },
    { z: 0.55, cy: 0.81, rx: 0.22, ry: 0.16 },
    { z: 0.98, cy: 0.68, rx: 0.14, ry: 0.09 },
    { z: 1.24, cy: 0.57, rx: 0.06, ry: 0.04 },
  ];
  const glassStations: typeof gKeys = [];
  for (let i = 0; i < gKeys.length - 1; i++) {
    const a = at(gKeys, i);
    const b = at(gKeys, i + 1);
    for (let k = 0; k < 3; k++) {
      const t = k / 3;
      glassStations.push({
        z: a.z + (b.z - a.z) * t,
        cy: a.cy + (b.cy - a.cy) * t,
        rx: a.rx + (b.rx - a.rx) * t,
        ry: a.ry + (b.ry - a.ry) * t,
      });
    }
  }
  glassStations.push(at(gKeys, gKeys.length - 1));
  const canopyRings = glassStations.map((st) => {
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
      r < 2 || Math.sin(((s + 0.5) / M) * TAU) < -0.45
        ? FLYCYCLE_SKIMMER_MATERIAL.trim
        : FLYCYCLE_SKIMMER_MATERIAL.glass,
    FLYCYCLE_SKIMMER_MATERIAL.trim,
    FLYCYCLE_SKIMMER_MATERIAL.trim,
    45,
  );

  // Rear rider fairing bolster / cockpit collar (`trim`).
  const seatRings = [
    { z: -0.78, cy: 0.75, rx: 0.22, ry: 0.1 },
    { z: -0.63, cy: 0.79, rx: 0.235, ry: 0.115 },
    { z: -0.48, cy: 0.82, rx: 0.25, ry: 0.13 },
    { z: -0.33, cy: 0.81, rx: 0.23, ry: 0.115 },
    { z: -0.18, cy: 0.79, rx: 0.21, ry: 0.1 },
  ].map((st) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < 28; s++) {
      const a = (s / 28) * TAU;
      ring.push(pt(Math.cos(a) * st.rx, st.cy + Math.sin(a) * st.ry, st.z));
    }
    return ring;
  });
  addClosedLoft(
    acc,
    seatRings,
    () => FLYCYCLE_SKIMMER_MATERIAL.trim,
    FLYCYCLE_SKIMMER_MATERIAL.trim,
    FLYCYCLE_SKIMMER_MATERIAL.trim,
    36,
  );
}

function addFelineVanesAndWings(acc: MeshAcc): void {
  // Twin swept ion-glide wing foils (`+/-x`), spanning +/-1.05 m (`width = 2.10 m`), plus
  // upright feline ear-crest telemetry vanes reaching `y = 1.25 m`.
  for (const side of [-1, 1] as const) {
    const wingStations = [
      { x: side * 0.34, zLe: 0.45, zTe: -0.82, y: 0.52, th: 0.055 },
      { x: side * 0.72, zLe: -0.05, zTe: -0.96, y: 0.58, th: 0.042 },
      { x: side * 1.02, zLe: -0.45, zTe: -1.1, y: 0.68, th: 0.028 },
      { x: side * 1.05, zLe: -0.58, zTe: -1.14, y: 0.86, th: 0.02 },
    ];
    const rings = wingStations.map((ws) => [
      pt(ws.x, ws.y, ws.zLe),
      pt(ws.x, ws.y + ws.th, ws.zLe * 0.65 + ws.zTe * 0.35),
      pt(ws.x, ws.y, ws.zTe),
      pt(ws.x, ws.y - ws.th * 0.7, ws.zLe * 0.55 + ws.zTe * 0.45),
    ]);
    addClosedLoft(
      acc,
      rings,
      (r, s) => {
        if (r === 2) return FLYCYCLE_SKIMMER_MATERIAL.accent;
        if (s === 0 || s === 1) return FLYCYCLE_SKIMMER_MATERIAL.marking;
        return FLYCYCLE_SKIMMER_MATERIAL.primary;
      },
      FLYCYCLE_SKIMMER_MATERIAL.trim,
      FLYCYCLE_SKIMMER_MATERIAL.accent,
      30,
    );

    // Swept feline sensor ear-vane crowning the aft hull (`y = 0.80 .. 1.25 m`).
    const vaneRings = [
      { y: 0.76, x: side * 0.18, zLe: -0.35, zTe: -0.85, w: 0.036 },
      { y: 1.04, x: side * 0.27, zLe: -0.58, zTe: -1.04, w: 0.028 },
      { y: 1.25, x: side * 0.33, zLe: -0.82, zTe: -1.16, w: 0.018 },
    ].map((vs) => [
      pt(vs.x - vs.w, vs.y, vs.zLe),
      pt(vs.x + vs.w, vs.y, vs.zLe * 0.5 + vs.zTe * 0.5),
      pt(vs.x, vs.y, vs.zTe),
      pt(vs.x - vs.w * 0.6, vs.y, vs.zLe * 0.4 + vs.zTe * 0.6),
    ]);
    addClosedLoft(
      acc,
      vaneRings,
      (r) => (r === 1 ? FLYCYCLE_SKIMMER_MATERIAL.accent : FLYCYCLE_SKIMMER_MATERIAL.primary),
      FLYCYCLE_SKIMMER_MATERIAL.trim,
      FLYCYCLE_SKIMMER_MATERIAL.accent,
      28,
    );
  }
}

function addPodsHeatShieldAndSkids(acc: MeshAcc): void {
  // Ventral ceramic thermal-protection belly plate (`stone`).
  const heatShield = [
    { z: -1.15, w: 0.24, yBot: 0.22, yTop: 0.31 },
    { z: -0.2, w: 0.3, yBot: 0.2, yTop: 0.29 },
    { z: 0.75, w: 0.22, yBot: 0.22, yTop: 0.3 },
  ].map((st) => [
    pt(-st.w, st.yTop, st.z),
    pt(st.w, st.yTop, st.z),
    pt(st.w * 0.85, st.yBot, st.z),
    pt(-st.w * 0.85, st.yBot, st.z),
  ]);
  addClosedLoft(
    acc,
    heatShield,
    () => FLYCYCLE_SKIMMER_MATERIAL.stone,
    FLYCYCLE_SKIMMER_MATERIAL.stone,
    FLYCYCLE_SKIMMER_MATERIAL.stone,
    25,
  );

  // Twin side ion-repulsor drive pods (`metal` + `stone` ceramic exhaust diffusers).
  const M = 36;
  for (const side of [-1, 1] as const) {
    const podKeys = [
      { z: -1.68, r: 0.095, mat: FLYCYCLE_SKIMMER_MATERIAL.stone },
      { z: -1.42, r: 0.145, mat: FLYCYCLE_SKIMMER_MATERIAL.metal },
      { z: -0.78, r: 0.165, mat: FLYCYCLE_SKIMMER_MATERIAL.metal },
      { z: -0.15, r: 0.135, mat: FLYCYCLE_SKIMMER_MATERIAL.secondary },
      { z: 0.25, r: 0.075, mat: FLYCYCLE_SKIMMER_MATERIAL.trim },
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
    const rings = podStations.map((ps) => {
      const ring: Vec3[] = [];
      for (let s = 0; s < M; s++) {
        const a = (s / M) * TAU;
        ring.push(pt(side * 0.52 + Math.cos(a) * ps.r, 0.42 + Math.sin(a) * ps.r, ps.z));
      }
      return ring;
    });
    addClosedLoft(
      acc,
      rings,
      (r) => at(podStations, r).mat,
      FLYCYCLE_SKIMMER_MATERIAL.stone,
      FLYCYCLE_SKIMMER_MATERIAL.trim,
      38,
    );

    // Ground-contact landing skid runner touching `y = 0.000 m`.
    const skidX = side * 0.36;
    const skidRings = [
      { z: -1.1, y0: 0.04, y1: 0.1, w: 0.028 },
      { z: -0.82, y0: 0.0, y1: 0.06, w: 0.032 },
      { z: 0.68, y0: 0.0, y1: 0.06, w: 0.032 },
      { z: 1.02, y0: 0.07, y1: 0.13, w: 0.026 },
    ].map((sk) => [
      pt(skidX - sk.w, sk.y1, sk.z),
      pt(skidX + sk.w, sk.y1, sk.z),
      pt(skidX + sk.w, sk.y0, sk.z),
      pt(skidX - sk.w, sk.y0, sk.z),
    ]);
    addClosedLoft(
      acc,
      skidRings,
      () => FLYCYCLE_SKIMMER_MATERIAL.metal,
      FLYCYCLE_SKIMMER_MATERIAL.metal,
      FLYCYCLE_SKIMMER_MATERIAL.metal,
      25,
    );

    // Diagonal landing skid strut joining skid (`y = 0.05`) to belly frame (`y = 0.29`).
    for (const sz of [-0.55, 0.45]) {
      const strutRings = [
        pt(skidX - 0.02, 0.04, sz - 0.025),
        pt(skidX + 0.02, 0.04, sz - 0.025),
        pt(skidX + 0.02, 0.04, sz + 0.025),
        pt(skidX - 0.02, 0.04, sz + 0.025),
      ];
      const topRings = [
        pt(skidX * 0.65 - 0.02, 0.3, sz - 0.025),
        pt(skidX * 0.65 + 0.02, 0.3, sz - 0.025),
        pt(skidX * 0.65 + 0.02, 0.3, sz + 0.025),
        pt(skidX * 0.65 - 0.02, 0.3, sz + 0.025),
      ];
      addClosedLoft(
        acc,
        [strutRings, topRings],
        () => FLYCYCLE_SKIMMER_MATERIAL.metal,
        FLYCYCLE_SKIMMER_MATERIAL.metal,
        FLYCYCLE_SKIMMER_MATERIAL.metal,
        25,
      );
    }
  }
}

/** Build the complete Niven Feline Sky-Rider Flycycle Skimmer model `{ mesh, materials }`. */
export function buildFlycycleSkimmerModel(): FlycycleSkimmerModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addHull(acc);
  addCanopyAndSeat(acc);
  addFelineVanesAndWings(acc);
  addPodsHeatShieldAndSkids(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: FLYCYCLE_SKIMMER_MATERIALS };
}

export function buildFlycycleSkimmer(): SourceMesh {
  return buildFlycycleSkimmerModel().mesh;
}

export default buildFlycycleSkimmerModel;
