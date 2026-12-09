// Procedural Braided-Delta Stilted Wind-Mill & Sluice Station generator (`ModelKind = 'station'`).
//
// Alluvial river-delta landmark silhouette pairing with `braided-delta-v1`: a ~9.6 m wide x
// 12.6 m tall x 10.4 m deep stilted wind-mill and tidal sluice station:
//   - 8 outward-battered stone-and-timber river pilings grounded flush on `y = 0.000 m` with
//     diagonal timber cross-bracing and a central tidal sluice-channel housing + waterwheel drum
//   - Cantilevered `+z` riverboat landing pier (`z = +2.6..+5.30 m`) on 4 battered stone pilings
//     with maritime mooring bollards, twin safety rails, and an overhanging cargo davit beam
//   - Wide 16-sided cantilevered alluvial work deck (`r = 3.95 m`, `y = 2.95..3.35 m`) carrying
//     a tapered 12-sided stone-and-timber millhouse tower rising to `y = 9.25 m` with recessed
//     `glass` windows and a rotatable upper yaw-cap collar
//   - Forward `+z` 4-blade ribbed lattice sail rotor (centered at `y = 7.85 m`, `z = +2.45 m`,
//     4.55 m radius X-array with tapered spars, 5 lattice cross-ribs per blade, and sail panels)
//   - Crowning 16-sided panoramic `glass` hydro-gauge observation cupola, conical rain-cap, and
//     tidal telemetry mast reaching exact `y = 12.60 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   boat-landing pier & sail rotor facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const DELTA_STILTED_MILL_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `DELTA_STILTED_MILL_MATERIALS`. */
export const DELTA_STILTED_MILL_MATERIAL = {
  /** Tapered millhouse siding, 4 ribbed rotor sail panels, and conical cupola rain-cap. */
  primary: 0,
  /** River deck planking, timber cross-bracing, sluice wheel paddles, and pier substructure. */
  secondary: 1,
  /** Rotor hub spinner, river mooring bollards, yaw-cap accent band, and telemetry finial. */
  accent: 2,
  /** Rotor main shaft, sluice gate guides, cargo davit hoist, and hydro-telemetry mast. */
  metal: 3,
  /** Rotor sail lattice spars & ribs, balustrade rails, cupola mullions, and tower stringers. */
  trim: 4,
  /** Heavy battered river stone piling footings and central submerged sluice foundation piers. */
  stone: 5,
  /** Panoramic hydro-gauge cupola glazing, millhouse arched windows, and sluice water sill. */
  glass: 6,
} as const;

export type DeltaStiltedMillMaterialId =
  (typeof DELTA_STILTED_MILL_MATERIAL)[keyof typeof DELTA_STILTED_MILL_MATERIAL];

/** Nominal bounding dimensions of the Braided-Delta Stilted Wind-Mill Station (metres). */
export const DELTA_STILTED_MILL_SIZE = {
  widthM: 9.6,
  heightM: 12.6,
  depthM: 10.4,
} as const;

export interface DeltaStiltedMillModel {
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
  readonly mat: DeltaStiltedMillMaterialId;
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

  const emitVertex = (
    pi: number,
    ti: number,
    uv: Vec2,
    mat: DeltaStiltedMillMaterialId,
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

/** Emit a closed loft through ordered rings of equal vertex count `M`, capped at both ends. */
function addClosedLoft(
  acc: MeshAcc,
  rings: readonly (readonly Vec3[])[],
  matFn: (ringIdx: number, segIdx: number) => DeltaStiltedMillMaterialId,
  capStartMat: DeltaStiltedMillMaterialId,
  capEndMat: DeltaStiltedMillMaterialId,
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

/** Emit a stacked polygonal prism (vertical loft with closed caps). */
function addStackedPolygon(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  phaseRad: number,
  layers: readonly { y: number; rx: number; rz: number }[],
  sideMatFn: (layerIdx: number, sideIdx: number) => DeltaStiltedMillMaterialId,
  botMat: DeltaStiltedMillMaterialId,
  topMat: DeltaStiltedMillMaterialId,
  creaseDeg = 38,
): void {
  const rings: Vec3[][] = [];
  for (const lay of layers) {
    const ring: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const a = phaseRad + (s / sides) * TAU;
      ring.push(pt(cx + Math.cos(a) * lay.rx, lay.y, cz + Math.sin(a) * lay.rz));
    }
    rings.push(ring);
  }
  addClosedLoft(acc, rings, sideMatFn, botMat, topMat, creaseDeg);
}

/** Emit a closed axis-aligned rectangular box. */
function addBox(
  acc: MeshAcc,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  mat: DeltaStiltedMillMaterialId,
  topMat: DeltaStiltedMillMaterialId = mat,
  frontMat: DeltaStiltedMillMaterialId = mat,
): void {
  const pts: Vec3[] = [
    pt(minX, minY, minZ),
    pt(maxX, minY, minZ),
    pt(maxX, minY, maxZ),
    pt(minX, minY, maxZ),
    pt(minX, maxY, minZ),
    pt(maxX, maxY, minZ),
    pt(maxX, maxY, maxZ),
    pt(minX, maxY, maxZ),
  ];
  const quad = (
    a: number,
    b: number,
    c: number,
    d: number,
    m: DeltaStiltedMillMaterialId,
  ): TriSpec[] => [
    { a, b, c, uvA: [0, 0], uvB: [1, 0], uvC: [1, 1], mat: m },
    { a, b: c, c: d, uvA: [0, 0], uvB: [1, 1], uvC: [0, 1], mat: m },
  ];
  const tris: TriSpec[] = [
    ...quad(0, 1, 2, 3, mat),
    ...quad(4, 7, 6, 5, topMat),
    ...quad(3, 2, 6, 7, frontMat),
    ...quad(1, 0, 4, 5, mat),
    ...quad(0, 3, 7, 4, mat),
    ...quad(2, 1, 5, 6, mat),
  ];
  emitClosedSolid(acc, pts, tris, 25);
}

/** Emit a closed polygonal strut connecting `p0` to `p1` with radii `r0` -> `r1`. */
function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: DeltaStiltedMillMaterialId,
  capMat: DeltaStiltedMillMaterialId = mat,
  creaseDeg = 42,
): void {
  const dir = sub3(p1, p0);
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (len < 1e-5) return;
  const fwd = normalize3(dir[0], dir[1], dir[2]);
  const ref: Vec3 = Math.abs(fwd[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
  const rightRaw = cross3(fwd, ref);
  const right = normalize3(rightRaw[0], rightRaw[1], rightRaw[2]);
  const up = cross3(right, fwd);

  const ringAt = (origin: Vec3, radius: number): Vec3[] => {
    const out: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * TAU;
      const ca = Math.cos(a) * radius;
      const sa = Math.sin(a) * radius;
      out.push(
        pt(
          origin[0] + right[0] * ca + up[0] * sa,
          origin[1] + right[1] * ca + up[1] * sa,
          origin[2] + right[2] * ca + up[2] * sa,
        ),
      );
    }
    return out;
  };

  addClosedLoft(acc, [ringAt(p0, r0), ringAt(p1, r1)], () => mat, capMat, capMat, creaseDeg);
}

/** Emit a closed flat oriented sail panel lofted along a blade spar. */
function addSailPanel(
  acc: MeshAcc,
  hubX: number,
  hubY: number,
  hubZ: number,
  angleRad: number,
  rStart: number,
  rEnd: number,
  leadWidth: number,
  trailWidth: number,
  pitchRad: number,
  mat: DeltaStiltedMillMaterialId,
): void {
  const ca = Math.cos(angleRad);
  const sa = Math.sin(angleRad);
  // Radial unit vector in XY plane: uR = (ca, sa, 0)
  // Tangential unit vector in XY plane: uT = (-sa, ca, 0)
  // Forward axis: (0, 0, 1)
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  const thick = 0.045;

  const sections = 5;
  const rings: Vec3[][] = [];
  for (let i = 0; i <= sections; i++) {
    const t = i / sections;
    const r = rStart + (rEnd - rStart) * t;
    // Graceful slight flare toward outer mid-blade
    const wTrail = trailWidth * (0.78 + 0.34 * Math.sin(t * Math.PI * 0.72));
    const wLead = leadWidth;
    const cx = hubX + ca * r;
    const cy = hubY + sa * r;
    const cz = hubZ;

    // Cross-section chord offsets in (uT, +z) rotated by pitchRad
    const corner = (chord: number, normOff: number): Vec3 => {
      const tOff = chord * cp - normOff * sp;
      const zOff = chord * sp + normOff * cp;
      return pt(cx - sa * tOff, cy + ca * tOff, cz + zOff);
    };
    rings.push([
      corner(-wLead, -thick),
      corner(wTrail, -thick),
      corner(wTrail, thick),
      corner(-wLead, thick),
    ]);
  }
  addClosedLoft(acc, rings, () => mat, mat, mat, 28);
}

/**
 * Build the procedural Braided-Delta Stilted Wind-Mill & Sluice Station (`station`) mesh and materials.
 * Pure, deterministic, zero randomness or wall-clock reads.
 */
export function buildDeltaStiltedMillModel(): DeltaStiltedMillModel {
  const M = DELTA_STILTED_MILL_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // =========================================================================
  // 1. Heavy River Pilings & Central Tidal Sluice Channel Housing (y = 0)
  // =========================================================================
  // Central twin stone sluice guide piers flanking an alluvial water-sill & paddle wheel
  for (const side of [-1, 1] as const) {
    addBox(acc, side * 1.15 - 0.36, 0.0, -1.65, side * 1.15 + 0.36, 2.98, 1.85, M.stone, M.trim);
    // Vertical metal sluice-gate guide channels
    addBox(acc, side * 0.82 - 0.08, 0.25, 0.35, side * 0.82 + 0.08, 2.96, 0.56, M.metal, M.metal);
  }
  // Shimmering recessed glass water sill between the twin sluice piers (grounded on y = 0)
  addBox(acc, -0.82, 0.0, -1.45, 0.82, 0.28, 1.65, M.glass, M.glass, M.glass);

  // Sluice undershot waterwheel drum & 8 radial wooden paddles
  const wheelY = 1.48;
  const wheelZ = -0.35;
  addStrut(acc, pt(-0.92, wheelY, wheelZ), pt(0.92, wheelY, wheelZ), 0.16, 0.16, 10, M.metal);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const sy0 = wheelY + Math.sin(a) * 0.18;
    const sz0 = wheelZ + Math.cos(a) * 0.18;
    const py = wheelY + Math.sin(a) * 0.88;
    const pz = wheelZ + Math.cos(a) * 0.88;
    addStrut(acc, pt(-0.62, sy0, sz0), pt(-0.62, py, pz), 0.052, 0.046, 6, M.secondary);
    addStrut(acc, pt(0.62, sy0, sz0), pt(0.62, py, pz), 0.052, 0.046, 6, M.secondary);
    addStrut(acc, pt(-0.68, py, pz), pt(0.68, py, pz), 0.075, 0.075, 6, M.trim);
  }

  // 8 battered stone-and-timber outer river pilings grounded flush on y = 0
  const pilingCount = 8;
  const rFoot = 3.55;
  const rDeck = 2.95;
  const pilingMids: Vec3[] = [];
  const pilingTops: Vec3[] = [];

  for (let i = 0; i < pilingCount; i++) {
    const a = (i / pilingCount) * TAU + Math.PI / 8;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const fx = ca * rFoot;
    const fz = sa * rFoot;
    const mx = ca * (rFoot * 0.6 + rDeck * 0.4);
    const mz = sa * (rFoot * 0.6 + rDeck * 0.4);
    const tx = ca * rDeck;
    const tz = sa * rDeck;
    pilingMids.push(pt(mx, 1.38, mz));
    pilingTops.push(pt(tx, 2.98, tz));

    addStackedPolygon(
      acc,
      fx,
      fz,
      10,
      0,
      [
        { y: 0.0, rx: 0.48, rz: 0.48 },
        { y: 1.05, rx: 0.36, rz: 0.36 },
        { y: 1.32, rx: 0.28, rz: 0.28 },
      ],
      (r) => (r === 1 ? M.trim : M.stone),
      M.stone,
      M.trim,
    );
    addStrut(acc, pt(fx, 1.15, fz), pt(tx, 3.0, tz), 0.22, 0.2, 10, M.secondary, M.trim);
  }

  // Perimeter diagonal timber X-bracing between outer river pilings
  for (let i = 0; i < pilingCount; i++) {
    const next = (i + 1) % pilingCount;
    addStrut(acc, at(pilingMids, i), at(pilingTops, next), 0.075, 0.075, 6, M.secondary);
    addStrut(acc, at(pilingMids, next), at(pilingTops, i), 0.075, 0.075, 6, M.secondary);
  }

  // =========================================================================
  // 2. Cantilevered +z Riverboat Landing Pier & Cargo Davit (z = +2.6..+5.3 m)
  // =========================================================================
  const pierY = 2.98;
  const pierFrontZ = 5.32;
  for (const sx of [-1.32, 1.32] as const) {
    for (const pz of [3.85, 5.02] as const) {
      addStackedPolygon(
        acc,
        sx,
        pz,
        8,
        Math.PI / 8,
        [
          { y: 0.0, rx: 0.34, rz: 0.34 },
          { y: 1.1, rx: 0.25, rz: 0.25 },
          { y: 1.28, rx: 0.19, rz: 0.19 },
          { y: pierY + 0.02, rx: 0.17, rz: 0.17 },
        ],
        (r) => (r === 0 ? M.stone : r === 1 ? M.trim : M.secondary),
        M.stone,
        M.trim,
      );
    }
  }
  addBox(acc, -1.62, pierY - 0.24, 2.75, 1.62, pierY, pierFrontZ, M.secondary, M.primary, M.trim);

  // 4 river mooring bollards & twin timber pier rails
  for (const sx of [-1.44, 1.44] as const) {
    for (const bz of [4.18, 5.14] as const) {
      addStackedPolygon(
        acc,
        sx,
        bz,
        8,
        0,
        [
          { y: pierY, rx: 0.12, rz: 0.12 },
          { y: pierY + 0.34, rx: 0.1, rz: 0.1 },
          { y: pierY + 0.42, rx: 0.14, rz: 0.14 },
        ],
        (r) => (r === 1 ? M.accent : M.metal),
        M.metal,
        M.accent,
      );
    }
    addStrut(acc, pt(sx, pierY, 3.65), pt(sx, pierY + 0.94, 3.65), 0.048, 0.045, 6, M.trim);
    addStrut(acc, pt(sx, pierY, 4.65), pt(sx, pierY + 0.94, 4.65), 0.048, 0.045, 6, M.trim);
    addStrut(acc, pt(sx, pierY + 0.9, 3.52), pt(sx, pierY + 0.9, 4.74), 0.048, 0.048, 6, M.trim);
  }

  // Twin symmetrical cargo loading davit booms flanking the pier entry
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      pt(side * 1.48, pierY, 3.92),
      pt(side * 1.48, pierY + 1.85, 3.92),
      0.075,
      0.065,
      6,
      M.metal,
    );
    addStrut(
      acc,
      pt(side * 1.48, pierY + 1.82, 3.85),
      pt(side * 1.48, pierY + 1.98, 4.68),
      0.06,
      0.05,
      6,
      M.metal,
    );
    addStrut(
      acc,
      pt(side * 1.48, pierY + 1.15, 3.92),
      pt(side * 1.48, pierY + 1.88, 4.46),
      0.045,
      0.045,
      6,
      M.trim,
    );
  }

  // =========================================================================
  // 3. Cantilevered 16-Sided Work Deck & Tapered 12-Sided Millhouse Tower
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    Math.PI / 16,
    [
      { y: 2.92, rx: 3.74, rz: 3.74 },
      { y: 3.04, rx: 4.02, rz: 4.02 },
      { y: 3.3, rx: 4.04, rz: 4.04 },
      { y: 3.38, rx: 3.94, rz: 3.94 },
    ],
    (r) => (r === 1 ? M.secondary : M.trim),
    M.secondary,
    M.secondary,
    36,
  );

  // 16 perimeter work-deck balustrade posts + top rail (gap at +z pier entrance)
  const deckRailN = 16;
  const deckRailR = 3.86;
  for (let i = 0; i < deckRailN; i++) {
    const a = (i / deckRailN) * TAU;
    if (Math.sin(a) > 0.88) continue;
    const px = Math.cos(a) * deckRailR;
    const pz = Math.sin(a) * deckRailR;
    addStrut(acc, pt(px, 3.34, pz), pt(px, 4.24, pz), 0.046, 0.042, 6, M.trim);
  }
  for (let i = 0; i < deckRailN; i++) {
    const a0 = (i / deckRailN) * TAU;
    const a1 = ((i + 1) / deckRailN) * TAU;
    const midA = (a0 + a1) * 0.5;
    if (Math.sin(midA) > 0.85) continue;
    addStrut(
      acc,
      pt(Math.cos(a0) * deckRailR, 4.22, Math.sin(a0) * deckRailR),
      pt(Math.cos(a1) * deckRailR, 4.22, Math.sin(a1) * deckRailR),
      0.048,
      0.048,
      6,
      M.trim,
    );
  }

  // Tapered 12-sided stone-and-timber millhouse tower (`y = 3.32..9.25 m`)
  addStackedPolygon(
    acc,
    0,
    0,
    12,
    Math.PI / 12,
    [
      { y: 3.32, rx: 2.66, rz: 2.66 },
      { y: 4.62, rx: 2.48, rz: 2.48 },
      { y: 4.78, rx: 2.54, rz: 2.54 },
      { y: 6.42, rx: 2.24, rz: 2.24 },
      { y: 6.56, rx: 2.3, rz: 2.3 },
      { y: 8.58, rx: 1.88, rz: 1.88 },
      { y: 8.72, rx: 2.12, rz: 2.12 },
      { y: 9.02, rx: 2.14, rz: 2.14 },
      { y: 9.25, rx: 1.96, rz: 1.96 },
    ],
    (r) => (r === 0 ? M.stone : r === 1 || r === 3 ? M.trim : r === 6 ? M.accent : M.primary),
    M.stone,
    M.trim,
    36,
  );

  // 6 recessed arched observation windows (`glass`) around millhouse middle story
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + Math.PI / 6;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const wx = ca * 2.28;
    const wz = sa * 2.28;
    addStackedPolygon(
      acc,
      wx,
      wz,
      6,
      0,
      [
        { y: 5.15, rx: 0.28, rz: 0.28 },
        { y: 5.25, rx: 0.24, rz: 0.24 },
        { y: 6.08, rx: 0.24, rz: 0.24 },
        { y: 6.18, rx: 0.28, rz: 0.28 },
      ],
      (r) => (r === 1 ? M.glass : M.trim),
      M.trim,
      M.trim,
    );
  }

  // =========================================================================
  // 4. Forward +z 4-Blade Ribbed Sail Rotor Assembly (hub y = 7.85 m, z = +2.45 m)
  // =========================================================================
  const hubY = 7.85;
  const hubZ = 2.45;
  const bladeRadius = 4.55;

  // Heavy horizontal alloy wind-shaft nacelle projecting +z out of upper tower
  addStrut(acc, pt(0, hubY, -1.65), pt(0, hubY, hubZ + 0.15), 0.34, 0.28, 14, M.metal, M.trim);

  // Rear yaw-tail rudder fin stabilizing the wind-mill cap (-z)
  addStrut(acc, pt(0, hubY, -1.55), pt(0, hubY + 0.35, -3.45), 0.12, 0.08, 8, M.metal);
  addBox(acc, -0.09, hubY - 0.55, -3.82, 0.09, hubY + 1.05, -2.62, M.primary, M.trim, M.accent);

  // Sculpted rotor hub drum & forward conical spinner cap (+z)
  const hubRings: Vec3[][] = [];
  const hubSides = 16;
  const hubProfile = [
    { z: hubZ - 0.32, r: 0.48 },
    { z: hubZ - 0.18, r: 0.58 },
    { z: hubZ + 0.18, r: 0.58 },
    { z: hubZ + 0.42, r: 0.42 },
    { z: hubZ + 0.78, r: 0.08 },
  ];
  for (const hp of hubProfile) {
    const ring: Vec3[] = [];
    for (let s = 0; s < hubSides; s++) {
      const a = (s / hubSides) * TAU;
      ring.push(pt(Math.cos(a) * hp.r, hubY + Math.sin(a) * hp.r, hp.z));
    }
    hubRings.push(ring);
  }
  addClosedLoft(acc, hubRings, (r) => (r >= 2 ? M.accent : M.metal), M.metal, M.accent, 42);

  // 4 symmetrical X-array ribbed sail blades (45, 135, 225, 315 deg -> clears deck cleanly!)
  for (let b = 0; b < 4; b++) {
    const a = Math.PI / 4 + (b / 4) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const ty = ca;

    // Tapered main timber/alloy sail spar
    addStrut(
      acc,
      pt(ca * 0.35, hubY + sa * 0.35, hubZ),
      pt(ca * bladeRadius, hubY + sa * bladeRadius, hubZ),
      0.11,
      0.06,
      8,
      M.trim,
    );

    // Tapered pitched sail panel carried along trailing side of the spar
    addSailPanel(acc, 0, hubY, hubZ, a, 0.85, bladeRadius - 0.08, 0.16, 0.94, 0.24, M.primary);

    // 5 structural lattice cross-ribs stiffening each sail blade
    for (let k = 0; k < 5; k++) {
      const r = 1.05 + k * 0.82;
      const cx = ca * r;
      const cy = hubY + sa * r;
      const wTrail =
        0.96 * (0.78 + 0.34 * Math.sin(((r - 0.85) / (bladeRadius - 0.93)) * Math.PI * 0.72));
      const pLead = pt(cx - tx * 0.2, cy - ty * 0.2, hubZ - 0.04);
      const pTrail = pt(cx + tx * wTrail, cy + ty * wTrail, hubZ + 0.22);
      addStrut(acc, pLead, pTrail, 0.04, 0.036, 6, M.trim);
    }

    // Diagonal tension guy-rod bracing each sail spar to the forward spinner collar
    addStrut(
      acc,
      pt(ca * 0.12, hubY + sa * 0.12, hubZ + 0.44),
      pt(ca * 2.55, hubY + sa * 2.55, hubZ + 0.04),
      0.032,
      0.028,
      6,
      M.metal,
    );
  }

  // =========================================================================
  // 5. Panoramic Glass Hydro-Gauge Cupola & Telemetry Mast (to y = 12.60 m)
  // =========================================================================
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    0,
    [
      { y: 9.18, rx: 1.62, rz: 1.62 },
      { y: 9.48, rx: 1.56, rz: 1.56 },
      { y: 9.54, rx: 1.44, rz: 1.44 },
      { y: 10.68, rx: 1.44, rz: 1.44 },
      { y: 10.74, rx: 1.88, rz: 1.88 },
      { y: 10.92, rx: 1.94, rz: 1.94 },
      { y: 11.42, rx: 0.96, rz: 0.96 },
      { y: 11.68, rx: 0.36, rz: 0.36 },
    ],
    (r) => (r === 2 ? M.glass : r === 4 ? M.trim : r >= 5 ? M.primary : M.trim),
    M.trim,
    M.accent,
    42,
  );

  // 8 vertical alloy mullions framing the panoramic glass hydro-gauge cupola
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const mx = Math.cos(a) * 1.5;
    const mz = Math.sin(a) * 1.5;
    addStrut(acc, pt(mx, 9.42, mz), pt(mx, 10.78, mz), 0.058, 0.055, 6, M.trim);
  }

  // Slender hydro-telemetry & weather-vane mast reaching exact y = 12.60 m
  const mastTopY = DELTA_STILTED_MILL_SIZE.heightM;
  addStackedPolygon(
    acc,
    0,
    0,
    8,
    0,
    [
      { y: 11.58, rx: 0.14, rz: 0.14 },
      { y: 12.12, rx: 0.09, rz: 0.09 },
      { y: 12.24, rx: 0.16, rz: 0.16 },
      { y: 12.34, rx: 0.07, rz: 0.07 },
      { y: mastTopY, rx: 0.025, rz: 0.025 },
    ],
    (r) => (r === 2 || r === 3 ? M.accent : M.metal),
    M.metal,
    M.accent,
  );

  // Cross-arm hydro-telemetry wind vane at y = 12.14 / 12.22 m
  addStrut(acc, pt(-0.78, 12.14, 0), pt(0.78, 12.14, 0), 0.036, 0.036, 6, M.trim);
  addStrut(acc, pt(0, 12.22, -0.68), pt(0, 12.22, 0.78), 0.036, 0.036, 6, M.accent);

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: DELTA_STILTED_MILL_MATERIALS,
  };
}
