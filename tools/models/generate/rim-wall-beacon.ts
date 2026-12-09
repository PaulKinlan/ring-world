// Procedural Niven Ringworld 1,600 km Rim-Wall Atmospheric Warning Beacon Tower (`ModelKind = 'station'`).
//
// Architectural silhouette (`~8.4 m wide x 16.4 m tall x 8.4 m deep`):
//   - Heavy stepped octagonal basalt/stone foundation plinth (`min.y === 0.000 m`) with 4 radial
//     buttress flying fins anchored into the rim-wall rock sill
//   - Battered scrith-armored beacon pylon shaft (`y = 1.4 .. 11.2 m`, `primary`/`secondary`/`marking`)
//   - Cantilevered upper sensor catwalk torus collar (`metal`/`trim`) with 4 perimeter strobe pods
//   - Illuminated panoramic beacon optical prism lantern chamber (`glass` + `accent` crown)
//   - Swept zenith warning antenna mast + 4 high-altitude wind-stabilizer vanes (`y = 16.40 m`).
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (`min.y === 0`),
//   symmetric across x = 0, closed outward-CCW 2-manifold solids.
import { MODEL_BASE_MATERIALS, type SourceMesh } from '@arcward/core';

/** All 8 base material names used by the Rim-Wall Beacon Tower (`MODEL_BASE_MATERIALS`). */
export const RIM_WALL_BEACON_MATERIALS: readonly string[] = [...MODEL_BASE_MATERIALS];

export const RIM_WALL_BEACON_MATERIAL = {
  primary: 0,
  secondary: 1,
  accent: 2,
  metal: 3,
  trim: 4,
  stone: 5,
  marking: 6,
  glass: 7,
} as const;

type MatId = (typeof RIM_WALL_BEACON_MATERIAL)[keyof typeof RIM_WALL_BEACON_MATERIAL];

export const RIM_WALL_BEACON_SIZE = {
  widthM: 8.4,
  heightM: 16.4,
  depthM: 8.4,
} as const;

export interface RimWallBeaconModel {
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
  creaseDeg = 36,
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

function addClosedTorus(
  acc: MeshAcc,
  centerY: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  matFn: (maj: number, min: number) => MatId,
): void {
  const pts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const phi = (i / majorSegs) * TAU;
    const cp = Math.cos(phi);
    const sp = Math.sin(phi);
    for (let j = 0; j < minorSegs; j++) {
      const th = (j / minorSegs) * TAU;
      const r = majorR + Math.cos(th) * minorR;
      pts.push(pt(cp * r, centerY + Math.sin(th) * minorR, sp * r));
    }
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const iNext = (i + 1) % majorSegs;
    const u0 = i / majorSegs;
    const u1 = (i + 1) / majorSegs;
    for (let j = 0; j < minorSegs; j++) {
      const jNext = (j + 1) % minorSegs;
      const v0 = j / minorSegs;
      const v1 = (j + 1) / minorSegs;
      const a = i * minorSegs + j;
      const b = iNext * minorSegs + j;
      const c = iNext * minorSegs + jNext;
      const d = i * minorSegs + jNext;
      const m = matFn(i, j);
      tris.push({ a, b, c, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat: m });
      tris.push({ a, b: c, c: d, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat: m });
    }
  }
  emitClosedSolid(acc, pts, tris, 45);
}

function addBeaconTower(acc: MeshAcc): void {
  // Grounded stone plinth & tapered armored scrith pylon tower (`y = 0.000 .. 16.40 m`).
  const M = 48;
  const tKeys = [
    { y: 0.0, r: 4.2, mat: RIM_WALL_BEACON_MATERIAL.stone },
    { y: 0.9, r: 3.9, mat: RIM_WALL_BEACON_MATERIAL.stone },
    { y: 1.6, r: 3.1, mat: RIM_WALL_BEACON_MATERIAL.trim },
    { y: 4.2, r: 2.35, mat: RIM_WALL_BEACON_MATERIAL.secondary },
    { y: 7.4, r: 1.75, mat: RIM_WALL_BEACON_MATERIAL.primary },
    { y: 9.6, r: 1.38, mat: RIM_WALL_BEACON_MATERIAL.marking },
    { y: 10.6, r: 1.65, mat: RIM_WALL_BEACON_MATERIAL.trim },
    { y: 11.4, r: 1.48, mat: RIM_WALL_BEACON_MATERIAL.glass },
    { y: 12.9, r: 1.42, mat: RIM_WALL_BEACON_MATERIAL.glass },
    { y: 13.4, r: 0.95, mat: RIM_WALL_BEACON_MATERIAL.accent },
    { y: 14.5, r: 0.42, mat: RIM_WALL_BEACON_MATERIAL.metal },
    { y: 16.4, r: 0.14, mat: RIM_WALL_BEACON_MATERIAL.accent },
  ];
  const stations: typeof tKeys = [];
  for (let i = 0; i < tKeys.length - 1; i++) {
    const a = at(tKeys, i);
    const b = at(tKeys, i + 1);
    for (let k = 0; k < 3; k++) {
      const t = k / 3;
      stations.push({ y: a.y + (b.y - a.y) * t, r: a.r + (b.r - a.r) * t, mat: a.mat });
    }
  }
  stations.push(at(tKeys, tKeys.length - 1));
  const rings = stations.map((st) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < M; s++) {
      const a = (s / M) * TAU;
      ring.push(pt(Math.cos(a) * st.r, st.y, Math.sin(a) * st.r));
    }
    return ring;
  });
  addClosedLoft(
    acc,
    rings,
    (r) => at(stations, r).mat,
    RIM_WALL_BEACON_MATERIAL.stone,
    RIM_WALL_BEACON_MATERIAL.metal,
    38,
  );

  // Upper catwalk gallery torus collar & warning pulse ring.
  addClosedTorus(acc, 10.65, 2.35, 0.24, 56, 16, (i) =>
    i % 7 === 0 ? RIM_WALL_BEACON_MATERIAL.accent : RIM_WALL_BEACON_MATERIAL.metal,
  );
  addClosedTorus(acc, 13.25, 1.85, 0.18, 48, 14, (i) =>
    i % 4 === 0 ? RIM_WALL_BEACON_MATERIAL.accent : RIM_WALL_BEACON_MATERIAL.trim,
  );
}

function addButtressFinsAndLanternPods(acc: MeshAcc): void {
  // 4 orthogonal heavy buttress flying fins (`+/-x`, `+/-z`, spanning `+/-4.20 m`, touching `y = 0.000 m`).
  for (const dir of [
    { ax: 1, az: 0 },
    { ax: -1, az: 0 },
    { ax: 0, az: 1 },
    { ax: 0, az: -1 },
  ]) {
    const px = -dir.az;
    const pz = dir.ax;
    const finRings = [
      { y: 0.0, d0: 2.2, d1: 4.2, w: 0.34, mat: RIM_WALL_BEACON_MATERIAL.stone },
      { y: 1.5, d0: 2.0, d1: 3.7, w: 0.28, mat: RIM_WALL_BEACON_MATERIAL.secondary },
      { y: 5.5, d0: 1.5, d1: 2.8, w: 0.22, mat: RIM_WALL_BEACON_MATERIAL.primary },
      { y: 9.8, d0: 1.1, d1: 2.2, w: 0.16, mat: RIM_WALL_BEACON_MATERIAL.accent },
    ].map((fr) => [
      pt(dir.ax * fr.d0 - px * fr.w, fr.y, dir.az * fr.d0 - pz * fr.w),
      pt(dir.ax * fr.d0 + px * fr.w, fr.y, dir.az * fr.d0 + pz * fr.w),
      pt(dir.ax * fr.d1 + px * fr.w * 0.65, fr.y, dir.az * fr.d1 + pz * fr.w * 0.65),
      pt(dir.ax * fr.d1 - px * fr.w * 0.65, fr.y, dir.az * fr.d1 - pz * fr.w * 0.65),
    ]);
    addClosedLoft(
      acc,
      finRings,
      (r) =>
        r === 1
          ? RIM_WALL_BEACON_MATERIAL.marking
          : r === 2
            ? RIM_WALL_BEACON_MATERIAL.accent
            : RIM_WALL_BEACON_MATERIAL.primary,
      RIM_WALL_BEACON_MATERIAL.stone,
      RIM_WALL_BEACON_MATERIAL.metal,
      28,
    );

    // Upper wind-vane antenna stabilizer blade on zenith spire (`y = 14.0 .. 16.2 m`).
    const vaneRings = [
      { y: 13.8, d0: 0.45, d1: 1.65, w: 0.09 },
      { y: 15.0, d0: 0.28, d1: 1.25, w: 0.065 },
      { y: 16.2, d0: 0.14, d1: 0.55, w: 0.04 },
    ].map((vr) => [
      pt(dir.ax * vr.d0 - px * vr.w, vr.y, dir.az * vr.d0 - pz * vr.w),
      pt(dir.ax * vr.d0 + px * vr.w, vr.y, dir.az * vr.d0 + pz * vr.w),
      pt(dir.ax * vr.d1 + px * vr.w * 0.5, vr.y, dir.az * vr.d1 + pz * vr.w * 0.5),
      pt(dir.ax * vr.d1 - px * vr.w * 0.5, vr.y, dir.az * vr.d1 - pz * vr.w * 0.5),
    ]);
    addClosedLoft(
      acc,
      vaneRings,
      (r) => (r === 0 ? RIM_WALL_BEACON_MATERIAL.metal : RIM_WALL_BEACON_MATERIAL.accent),
      RIM_WALL_BEACON_MATERIAL.trim,
      RIM_WALL_BEACON_MATERIAL.accent,
      26,
    );
  }
}

/** Build the complete Niven Rim-Wall Atmospheric Warning Beacon Tower `{ mesh, materials }`. */
export function buildRimWallBeaconModel(): RimWallBeaconModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addBeaconTower(acc);
  addButtressFinsAndLanternPods(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: RIM_WALL_BEACON_MATERIALS };
}

export function buildRimWallBeacon(): SourceMesh {
  return buildRimWallBeaconModel().mesh;
}

export default buildRimWallBeaconModel;
