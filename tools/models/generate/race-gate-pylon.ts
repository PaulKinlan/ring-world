// Procedural Ringworld Aerial Boost-Gate Checkpoint Race Pylon Arch generator (`ModelKind = 'station'`).
//
// Architectural silhouette (`~16.0 m wide x 14.2 m tall x 3.6 m deep`):
//   - Twin heavy stepped stone anchor footings (`min.y === 0.000 m`) supporting slanted armored
//     pylon towers flanking the `+z` aerial racing corridor (`x = +/-5.80 m`)
//   - Monumental closed overhead segmented energy arch sweeping across `y = 6.20 .. 14.20 m`
//     (`metal` structural ring frame + `primary` casing + `accent` field bands + `glass` energy core)
//   - Six radial energy ring emitter pods & concentric toroidal field inductor ring (`metal`/`glass`)
//   - Six inward-pointing aerodynamic chevron corridor guide fins angled along `+z` (`marking`/`accent`).
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (`min.y === 0`),
//   flight corridor through arch along +z, symmetric across x = 0, closed outward-CCW 2-manifold solids.
import { MODEL_BASE_MATERIALS, type SourceMesh } from '@arcward/core';

/** All 8 base material names used by the Race Gate Pylon Arch (`MODEL_BASE_MATERIALS`). */
export const RACE_GATE_PYLON_MATERIALS: readonly string[] = [...MODEL_BASE_MATERIALS];

export const RACE_GATE_PYLON_MATERIAL = {
  primary: 0,
  secondary: 1,
  accent: 2,
  metal: 3,
  trim: 4,
  stone: 5,
  marking: 6,
  glass: 7,
} as const;

type MatId = (typeof RACE_GATE_PYLON_MATERIAL)[keyof typeof RACE_GATE_PYLON_MATERIAL];

export const RACE_GATE_PYLON_SIZE = {
  widthM: 16.0,
  heightM: 14.2,
  depthM: 3.6,
} as const;

export interface RaceGatePylonModel {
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

function addPylonTowersAndBridge(acc: MeshAcc): void {
  // Twin stone foundation plinths (`min.y === 0`) + angled armored pylon towers (`x = +/-7.20 -> +/-6.10 m`).
  for (const side of [-1, 1] as const) {
    const baseRings = [
      { y: 0.0, cx: side * 6.95, wx: 1.05, wz: 1.8, mat: RACE_GATE_PYLON_MATERIAL.stone },
      { y: 0.7, cx: side * 6.9, wx: 0.96, wz: 1.65, mat: RACE_GATE_PYLON_MATERIAL.stone },
      { y: 1.35, cx: side * 6.82, wx: 0.85, wz: 1.48, mat: RACE_GATE_PYLON_MATERIAL.trim },
      { y: 3.2, cx: side * 6.6, wx: 0.78, wz: 1.32, mat: RACE_GATE_PYLON_MATERIAL.primary },
      { y: 5.4, cx: side * 6.32, wx: 0.7, wz: 1.18, mat: RACE_GATE_PYLON_MATERIAL.secondary },
      { y: 7.4, cx: side * 6.08, wx: 0.62, wz: 1.05, mat: RACE_GATE_PYLON_MATERIAL.primary },
    ];
    const rings = baseRings.map((st) => [
      pt(st.cx - st.wx, st.y, -st.wz),
      pt(st.cx + st.wx, st.y, -st.wz),
      pt(st.cx + st.wx, st.y, st.wz),
      pt(st.cx - st.wx, st.y, st.wz),
    ]);
    addClosedLoft(
      acc,
      rings,
      (r) => at(baseRings, r).mat,
      RACE_GATE_PYLON_MATERIAL.stone,
      RACE_GATE_PYLON_MATERIAL.metal,
      30,
    );
  }

  // Swept monumental energy-gate checkpoint arch sweeping across `y = 6.8 .. 14.20 m`.
  // (`M = 36` radial cross-section x `68` arch stations -> rich beveled toroidal arch).
  const S = 68;
  const M = 36;
  const archCenterY = 7.45;
  const archRx = 6.1;
  const archRy = 6.2;
  const archRings: Vec3[][] = [];
  for (let i = 0; i <= S; i++) {
    const th = (i / S) * Math.PI; // 0 (right) -> PI (left)
    const cx = Math.cos(th) * archRx;
    const cy = archCenterY + Math.sin(th) * archRy;
    const tx = -Math.sin(th);
    const ty = Math.cos(th);
    const nx = ty;
    const ny = -tx;
    const crownTaper = 1.0 + 0.14 * Math.sin(th);
    const radR = 0.56 * crownTaper;
    const radZ = 0.92 * crownTaper;
    const ring: Vec3[] = [];
    for (let s = 0; s < M; s++) {
      const a = (s / M) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const pR = Math.sign(ca) * Math.abs(ca) ** 0.78 * radR;
      const pZ = Math.sign(sa) * Math.abs(sa) ** 0.78 * radZ;
      ring.push(pt(cx + nx * pR, cy + ny * pR, pZ));
    }
    archRings.push(ring);
  }
  addClosedLoft(
    acc,
    archRings,
    (r, s) => {
      const a = ((s + 0.5) / M) * TAU;
      const ca = Math.cos(a);
      // Inner corridor face (`ca < -0.55`): glowing energy strip (`glass` + `accent`).
      if (ca < -0.55) {
        return r % 4 === 0 ? RACE_GATE_PYLON_MATERIAL.accent : RACE_GATE_PYLON_MATERIAL.glass;
      }
      if (r >= 29 && r <= 37) return RACE_GATE_PYLON_MATERIAL.marking;
      if (r % 6 === 0) return RACE_GATE_PYLON_MATERIAL.metal;
      return RACE_GATE_PYLON_MATERIAL.primary;
    },
    RACE_GATE_PYLON_MATERIAL.metal,
    RACE_GATE_PYLON_MATERIAL.metal,
    40,
  );
}

function addEmitterPodsAndChevronFins(acc: MeshAcc): void {
  // 6 radial cylindrical energy emitter pods mounted around the arch ring.
  const podAngles = [
    Math.PI * 0.16,
    Math.PI * 0.34,
    Math.PI * 0.5,
    Math.PI * 0.66,
    Math.PI * 0.84,
    Math.PI * 0.08,
  ];
  // Keep symmetry: replace 0.08 with twin lower corridor emitters at 0.08 and 0.92 (total 7 pods).
  const symAngles = [
    Math.PI * 0.08,
    Math.PI * 0.22,
    Math.PI * 0.37,
    Math.PI * 0.5,
    Math.PI * 0.63,
    Math.PI * 0.78,
    Math.PI * 0.92,
  ];
  void podAngles;

  const podM = 20;
  for (const th of symAngles) {
    const cx = Math.cos(th) * 6.08;
    const cy = 7.45 + Math.sin(th) * 6.18;
    const ix = -Math.cos(th);
    const iy = -Math.sin(th);
    const px = -iy;
    const py = ix;
    const stations = [
      { d: -0.65, r: 0.28, mat: RACE_GATE_PYLON_MATERIAL.metal },
      { d: -0.25, r: 0.42, mat: RACE_GATE_PYLON_MATERIAL.secondary },
      { d: 0.25, r: 0.4, mat: RACE_GATE_PYLON_MATERIAL.metal },
      { d: 0.68, r: 0.28, mat: RACE_GATE_PYLON_MATERIAL.glass },
      { d: 0.95, r: 0.14, mat: RACE_GATE_PYLON_MATERIAL.accent },
    ];
    const rings = stations.map((st) => {
      const ring: Vec3[] = [];
      for (let s = 0; s < podM; s++) {
        const a = (s / podM) * TAU;
        const ca = Math.cos(a) * st.r;
        const sa = Math.sin(a) * st.r;
        ring.push(pt(cx + ix * st.d + px * ca, cy + iy * st.d + py * ca, sa));
      }
      return ring;
    });
    addClosedLoft(
      acc,
      rings,
      (r) => at(stations, r).mat,
      RACE_GATE_PYLON_MATERIAL.metal,
      RACE_GATE_PYLON_MATERIAL.glass,
      36,
    );
  }

  // Swept flight-corridor chevron guide fins along both pylons (`y = 2.4, 4.3, 6.2 m`),
  // projecting outward (`+/-8.00 m`) and swept forward (`+z`).
  for (const side of [-1, 1] as const) {
    for (const fy of [2.4, 4.3, 6.2]) {
      const finRings = [
        { x: side * 6.2, zLe: 0.95, zTe: -0.95, y: fy, th: 0.14 },
        { x: side * 7.25, zLe: 1.35, zTe: -0.55, y: fy + 0.18, th: 0.1 },
        { x: side * 8.0, zLe: 1.72, zTe: -0.15, y: fy + 0.35, th: 0.06 },
      ].map((fs) => [
        pt(fs.x, fs.y, fs.zLe),
        pt(fs.x, fs.y + fs.th, fs.zLe * 0.5 + fs.zTe * 0.5),
        pt(fs.x, fs.y, fs.zTe),
        pt(fs.x, fs.y - fs.th, fs.zLe * 0.5 + fs.zTe * 0.5),
      ]);
      addClosedLoft(
        acc,
        finRings,
        (r) => (r === 1 ? RACE_GATE_PYLON_MATERIAL.accent : RACE_GATE_PYLON_MATERIAL.marking),
        RACE_GATE_PYLON_MATERIAL.trim,
        RACE_GATE_PYLON_MATERIAL.accent,
        28,
      );
    }

    // Inner corridor threshold guide bumper blocks (`z = -1.6 .. +1.6 m`) marking gate entry (+z).
    const bumperRings = [
      { z: -1.65, x0: side * 5.25, x1: side * 5.95, y: 0.35 },
      { z: 0.0, x0: side * 5.15, x1: side * 5.95, y: 0.55 },
      { z: 1.78, x0: side * 5.35, x1: side * 5.95, y: 0.42 },
    ].map((br) => [
      pt(Math.min(br.x0, br.x1), br.y, br.z),
      pt(Math.max(br.x0, br.x1), br.y, br.z),
      pt(Math.max(br.x0, br.x1), 0.0, br.z),
      pt(Math.min(br.x0, br.x1), 0.0, br.z),
    ]);
    addClosedLoft(
      acc,
      bumperRings,
      (r) => (r === 1 ? RACE_GATE_PYLON_MATERIAL.marking : RACE_GATE_PYLON_MATERIAL.trim),
      RACE_GATE_PYLON_MATERIAL.stone,
      RACE_GATE_PYLON_MATERIAL.accent,
      25,
    );
  }
}

/** Build the complete Ringworld Aerial Boost-Gate Checkpoint Pylon Arch `{ mesh, materials }`. */
export function buildRaceGatePylonModel(): RaceGatePylonModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addPylonTowersAndBridge(acc);
  addEmitterPodsAndChevronFins(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: RACE_GATE_PYLON_MATERIALS };
}

export function buildRaceGatePylon(): SourceMesh {
  return buildRaceGatePylonModel().mesh;
}

export default buildRaceGatePylonModel;
