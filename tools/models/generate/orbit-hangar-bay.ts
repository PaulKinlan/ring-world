// Procedural Ringworld Orbital Drydock Hangar Bay generator (`ModelKind = 'station'`).
//
// Semi-open starship maintenance & refueling hangar bay: 16.0 m wide x 8.6 m tall x 18.0 m deep:
//   - Stepped reinforced landing pad plinth & apron grounded flush on `y = 0.000 m` with proud
//     `marking` taxi strips, 8 tie-down anchor rings, and flanking dockside beacon bollards
//   - 6 continuous arched cantilever steel-truss portal ribs (`metal` piers + curved chamfered
//     `primary` roof vaults, > 5,000 tris on LOD0 -> clean 3 progressive station LODs)
//   - Aft armored blast-door bulkhead (`z = -8.6..-7.4 m`) with ribbed shutter doors, locking rams,
//     and 4 smooth 24-segment curved cryo-fuel storage tanks with dome endcaps & collar rings
//   - Twin elevated side observation/control blisters (`glass` panes + `trim` mullions) and
//     crowned orbital telemetry dish spire (`y = 8.60 m`) + overhead traveling crane gantry
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (`min.y === 0`),
//   open hangar apron facing +z, symmetric across x = 0, CCW outward triangles on closed 2-manifold solids.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All 8 names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ORBIT_HANGAR_BAY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'marking',
  'glass',
];

export const ORBIT_HANGAR_BAY_MATERIAL = {
  primary: 0,
  secondary: 1,
  accent: 2,
  metal: 3,
  trim: 4,
  stone: 5,
  marking: 6,
  glass: 7,
} as const;

export type OrbitHangarBayMaterialId =
  (typeof ORBIT_HANGAR_BAY_MATERIAL)[keyof typeof ORBIT_HANGAR_BAY_MATERIAL];

/** Nominal bounding dimensions of the Orbital Drydock Hangar Bay (metres). */
export const ORBIT_HANGAR_BAY_SIZE = {
  widthM: 16.0,
  heightM: 8.6,
  depthM: 18.0,
} as const;

export interface OrbitHangarBayModel {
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
  readonly mat: OrbitHangarBayMaterialId;
}

interface MeshAcc {
  positions: number[];
  normals: number[];
  uvs: number[];
  materialIds: number[];
  indices: number[];
}

const TAU = Math.PI * 2;
const M = ORBIT_HANGAR_BAY_MATERIAL;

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
  creaseDeg = 35,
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: OrbitHangarBayMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => OrbitHangarBayMaterialId,
  capStartMat: OrbitHangarBayMaterialId,
  capEndMat: OrbitHangarBayMaterialId,
  creaseDeg = 35,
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
  mat: OrbitHangarBayMaterialId,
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

function addClosedLatheY(
  acc: MeshAcc,
  cx: number,
  cz: number,
  profile: readonly { y: number; r: number }[],
  sides: number,
  matFn: (r: number, s: number) => OrbitHangarBayMaterialId,
  capMat: OrbitHangarBayMaterialId,
): void {
  const rings: Vec3[][] = [];
  for (const st of profile) {
    const ring: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * TAU;
      ring.push(pt(cx + Math.cos(a) * st.r, st.y, cz + Math.sin(a) * st.r));
    }
    rings.push(ring);
  }
  addClosedLoft(acc, rings, matFn, capMat, capMat, 42);
}

function addFoundationDeck(acc: MeshAcc): void {
  // Base stepped concrete plinth touching y = 0.000 m across full 16.0 m x 18.0 m footprint.
  addClosedBox(acc, 0, 0.28, 0, 8.0, 0.28, 9.0, M.stone);

  // Armored landing deck apron (`y in [0.56, 0.72]`).
  addClosedBox(acc, 0, 0.64, 0.4, 7.1, 0.08, 8.2, M.secondary);

  // Side safety curbing, taxi lines, tie-down pad rings, and threshold beacon bollards.
  for (const sign of [-1, 1] as const) {
    addClosedBox(acc, sign * 7.45, 0.68, 0, 0.45, 0.12, 8.85, M.trim);
    addClosedBox(acc, sign * 4.35, 0.75, 1.4, 0.22, 0.04, 6.8, M.marking);

    // Threshold approach beacon pylons (`20`-sided rounded collars + glowing cap).
    addClosedLatheY(
      acc,
      sign * 6.85,
      8.45,
      [
        { y: 0.56, r: 0.42 },
        { y: 1.15, r: 0.34 },
        { y: 1.35, r: 0.26 },
        { y: 1.58, r: 0.2 },
      ],
      20,
      (r) => (r >= 2 ? M.accent : M.trim),
      M.accent,
    );

    // Flush cylindrical deck tie-down pad rings along landing lanes.
    for (const tz of [-4.0, -0.5, 3.0, 6.2]) {
      addClosedLatheY(
        acc,
        sign * 2.8,
        tz,
        [
          { y: 0.71, r: 0.48 },
          { y: 0.77, r: 0.42 },
          { y: 0.79, r: 0.24 },
        ],
        18,
        (r) => (r === 1 ? M.accent : M.metal),
        M.trim,
      );
    }
  }
  addClosedBox(acc, 0, 0.75, 1.6, 0.32, 0.04, 6.6, M.marking);
}

/**
 * Emits one curved multi-segment watertight steel portal arch spanning x in [-7.5, +7.5]
 * around `zCenter` (`y in [0.56 .. 7.55]`), 16 arc stations along an octagon cross-section.
 */
function addCurvedPortalArch(acc: MeshAcc, zCenter: number, isFrontPortal: boolean): void {
  const hz = isFrontPortal ? 0.54 : 0.4;
  const hw = 0.55;
  const arcPts: Array<{ x: number; y: number; nx: number; ny: number }> = [
    { x: -6.85, y: 0.56, nx: 1, ny: 0 },
    { x: -6.85, y: 2.6, nx: 1, ny: 0 },
    { x: -6.85, y: 4.5, nx: 1, ny: 0 },
    { x: -6.55, y: 5.7, nx: 0.85, ny: -0.53 },
    { x: -5.65, y: 6.72, nx: 0.55, ny: -0.83 },
    { x: -4.2, y: 7.22, nx: 0.22, ny: -0.97 },
    { x: -2.2, y: 7.38, nx: 0.08, ny: -0.99 },
    { x: 0, y: 7.42, nx: 0, ny: -1 },
    { x: 2.2, y: 7.38, nx: -0.08, ny: -0.99 },
    { x: 4.2, y: 7.22, nx: -0.22, ny: -0.97 },
    { x: 5.65, y: 6.72, nx: -0.55, ny: -0.83 },
    { x: 6.55, y: 5.7, nx: -0.85, ny: -0.53 },
    { x: 6.85, y: 4.5, nx: -1, ny: 0 },
    { x: 6.85, y: 2.6, nx: -1, ny: 0 },
    { x: 6.85, y: 0.56, nx: -1, ny: 0 },
  ];

  const rings: Vec3[][] = arcPts.map((ap) => {
    const ch = 0.14;
    const tx = ap.nx;
    const ty = ap.ny;
    return [
      pt(ap.x - tx * hw, ap.y - ty * hw, zCenter - hz + ch),
      pt(ap.x - tx * hw, ap.y - ty * hw, zCenter + hz - ch),
      pt(ap.x - tx * (hw - ch), ap.y - ty * (hw - ch), zCenter + hz),
      pt(ap.x + tx * (hw - ch), ap.y + ty * (hw - ch), zCenter + hz),
      pt(ap.x + tx * hw, ap.y + ty * hw, zCenter + hz - ch),
      pt(ap.x + tx * hw, ap.y + ty * hw, zCenter - hz + ch),
      pt(ap.x + tx * (hw - ch), ap.y + ty * (hw - ch), zCenter - hz),
      pt(ap.x - tx * (hw - ch), ap.y - ty * (hw - ch), zCenter - hz),
    ];
  });

  addClosedLoft(
    acc,
    rings,
    (r, s) => {
      if (isFrontPortal && r >= 5 && r <= 8 && s >= 2 && s <= 5) return M.accent;
      if (r <= 1 || r >= 12) return M.metal;
      return s % 2 === 0 ? M.primary : M.metal;
    },
    M.stone,
    M.stone,
    30,
  );
}

function addWallsRoofAndBulkhead(acc: MeshAcc): void {
  for (const sign of [-1, 1] as const) {
    addClosedBox(acc, sign * 7.25, 2.9, -1.5, 0.35, 2.25, 6.3, M.primary);
    addClosedBox(acc, sign * 7.62, 3.4, -1.5, 0.12, 0.32, 6.1, M.accent);
    addClosedBox(acc, sign * 5.55, 6.8, -1.5, 0.38, 0.36, 6.5, M.trim);
  }

  // Longitudinal overhead structural roof purlins tying all 6 portal frames.
  for (const px of [-3.6, -1.8, 0, 1.8, 3.6]) {
    addClosedBox(acc, px, 7.28, -1.5, 0.18, 0.18, 6.5, M.trim);
  }

  // Segmented roof cladding plates.
  addClosedBox(acc, 0, 7.58, -1.5, 5.2, 0.22, 6.4, M.secondary);

  // Solid aft blast-door bulkhead (`z = -8.6..-7.4 m`).
  addClosedBox(acc, 0, 3.65, -8.1, 6.8, 3.1, 0.52, M.stone);
  for (const sign of [-1, 1] as const) {
    addClosedBox(acc, sign * 2.15, 2.95, -7.52, 1.95, 2.25, 0.24, M.metal);
    // Horizontal corrugated reinforcement bars across blast door leaves.
    for (const ry of [1.4, 2.4, 3.4, 4.4]) {
      addClosedBox(acc, sign * 2.15, ry, -7.26, 1.75, 0.11, 0.1, M.trim);
    }
  }
  addClosedBox(acc, 0, 3.05, -7.42, 0.28, 2.35, 0.3, M.trim);
  addClosedBox(acc, 0, 5.55, -7.4, 4.4, 0.24, 0.28, M.marking);
}

function addObservationPodsCryoTanksAndGantry(acc: MeshAcc): void {
  // Symmetrical cantilevered control/observation blisters (`x = +-7.1 m`).
  for (const sign of [-1, 1] as const) {
    addClosedBox(acc, sign * 7.25, 4.15, 5.4, 0.65, 0.85, 1.45, M.secondary);
    addClosedBox(acc, sign * 6.95, 4.15, 6.25, 0.48, 0.52, 0.68, M.glass);
    addClosedBox(acc, sign * 7.25, 4.82, 5.4, 0.72, 0.12, 1.52, M.trim);

    // Pair of smooth 24-segment curved cryo-fuel vertical storage cylinders per flank (4 total!).
    for (const [tz, rad, topY] of [
      [-5.4, 0.66, 3.95],
      [-7.1, 0.54, 3.35],
    ] as const) {
      addClosedLatheY(
        acc,
        sign * 7.18,
        tz,
        [
          { y: 0.56, r: rad * 0.92 },
          { y: 0.85, r: rad },
          { y: 1.7, r: rad },
          { y: 1.85, r: rad * 1.07 },
          { y: 2.0, r: rad },
          { y: topY - 0.35, r: rad },
          { y: topY - 0.15, r: rad * 0.72 },
          { y: topY, r: rad * 0.32 },
        ],
        24,
        (r) => (r === 2 || r === 3 ? M.accent : r >= 6 ? M.metal : M.secondary),
        M.metal,
      );
    }
  }

  // Overhead drydock gantry crane bridge, trolley, and twin cylindrical hoist drums.
  addClosedBox(acc, 0, 5.95, 1.0, 5.4, 0.24, 0.45, M.metal);
  addClosedBox(acc, 0, 5.52, 1.0, 0.95, 0.28, 0.62, M.accent);
  for (const sign of [-1, 1] as const) {
    addClosedLatheY(
      acc,
      sign * 0.5,
      1.0,
      [
        { y: 5.0, r: 0.14 },
        { y: 5.3, r: 0.24 },
        { y: 5.55, r: 0.22 },
      ],
      16,
      () => M.trim,
      M.metal,
    );
  }

  // Crowned orbital comms pedestal + parabolic dish + top beacon spire (`y = 8.60 m`).
  addClosedBox(acc, 0, 7.95, 0.5, 2.2, 0.22, 1.4, M.trim);
  addClosedLatheY(
    acc,
    0,
    0.5,
    [
      { y: 8.12, r: 0.42 },
      { y: 8.22, r: 0.88 },
      { y: 8.32, r: 0.54 },
      { y: 8.44, r: 0.22 },
      { y: 8.6, r: 0.12 },
    ],
    24,
    (r) => (r >= 3 ? M.accent : r === 1 ? M.primary : M.metal),
    M.accent,
  );
}

/** Build the Ringworld Orbital Drydock Hangar Bay mesh and per-model material table. */
export function buildOrbitHangarBayModel(): OrbitHangarBayModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addFoundationDeck(acc);
  for (const [zCenter, isFront] of [
    [4.8, true],
    [2.4, false],
    [0.0, false],
    [-2.4, false],
    [-4.8, false],
    [-7.2, false],
  ] as const) {
    addCurvedPortalArch(acc, zCenter, isFront);
  }
  addWallsRoofAndBulkhead(acc);
  addObservationPodsCryoTanksAndGantry(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ORBIT_HANGAR_BAY_MATERIALS };
}
