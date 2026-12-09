// Procedural Personal Ship 3D model generator (docs/tasks/assets-model-personal-ship.md).
// Implements Option A — Swept Delta Cruiser from docs/questions/2026-12-09-personal-ship-silhouette.md:
// a 9.0 m enclosed atmospheric-to-ballistic cruiser with chined lifting-body hull, forward
// panoramic canopy framed around eyeOffsetM = 1.8 m, swept stub delta wings with canted
// winglets, twin shoulder intakes, twin canted tail finlets, a hollow fluted rear thruster
// bell with lateral RCS nozzles, ventral keel, and twin articulated landing skids.
//
// Coordinate frame (matches `packages/core/src/models.ts` in PR #1089 / contract-models):
//   Metres, right-handed, +y is up (the ring's +h), +x is forward (+s), -z is starboard (+u),
//   origin at the centre of the model's base (landing skids rest on y = 0, symmetric in z,
//   centred fore/aft in x). Counter-clockwise outward triangles, one material id per vertex.
//
// Temporary local mirror of `packages/core/src/models.ts` (PR #1089) — swap `SourceMesh` and
// `MODEL_LIMITS` to `@arcward/core` imports once #1095 (`contract-models`) merges onto `main`.

export interface SourceMesh {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  materialIds: Uint8Array;
  indices: Uint32Array;
}

export interface ModelLimits {
  readonly maxTrianglesPerLod: readonly [number, number, number];
  readonly maxMaterials: number;
  readonly maxFileBytes: number;
}

/** Exact local mirror of `MODEL_LIMITS.craft` from `contract-models` (PR #1089). */
export const MODEL_LIMITS_CRAFT: ModelLimits = {
  maxTrianglesPerLod: [15_000, 4_000, 800],
  maxMaterials: 8,
  maxFileBytes: 1_048_576,
};

/** Colour-free semantic material slots (`0 .. maxMaterials - 1`). */
export const PERSONAL_SHIP_MATERIALS = {
  hull: 0,
  trim: 1,
  glass: 2,
  thruster: 3,
  underside: 4,
} as const;

export type PersonalShipMaterialId =
  (typeof PERSONAL_SHIP_MATERIALS)[keyof typeof PERSONAL_SHIP_MATERIALS];

/** Nominal dimensions and pilot eye anchor aligned to `docs/tasks/sim-flycycle-and-boost.md`. */
export const PERSONAL_SHIP_SPEC = {
  lengthM: 9.0,
  wingspanM: 6.2,
  heightM: 2.7,
  eyeOffsetM: 1.8,
  minClearanceM: 1.2,
  /** Pilot eye in SourceMesh coordinates (`+x` forward, `+y` up, `-z` starboard). */
  seatPos: [1.05, 1.8, 0] as readonly [number, number, number],
} as const;

type Vec3 = readonly [number, number, number];
type Vec2 = readonly [number, number];

interface TriSpec {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly uvA: Vec2;
  readonly uvB: Vec2;
  readonly uvC: Vec2;
  readonly mat: PersonalShipMaterialId;
}

interface MeshAccumulator {
  positions: number[];
  normals: number[];
  uvs: number[];
  materialIds: number[];
  indices: number[];
}

function f32(n: number): number {
  return Math.fround(n);
}

/**
 * Orientation-preserving (`det = +1`) map from intuitive ship frame
 * `(fwd = +s, side = +u starboard, up = +h)` into SourceMesh right-handed Y-up `(x, y, z)`.
 */
function shipPt(fwd: number, side: number, up: number): Vec3 {
  return [f32(fwd), f32(up), f32(-side)];
}

function clamp01(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mirrorSide(p: Vec3): Vec3 {
  return [p[0], p[1], f32(-p[2])];
}

function normalize3(x: number, y: number, z: number): Vec3 {
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

function at<T>(arr: readonly T[], index: number): T {
  const value = arr[index];
  if (value === undefined) {
    throw new RangeError(`index ${index} out of range (length ${arr.length})`);
  }
  return value;
}

/**
 * Emits a closed 2-manifold solid with exact `f32` shared corner coordinates and crease-aware
 * outward unit normals. Signed volume guarantees right-handed CCW outward triangle winding.
 */
function emitClosedSolid(
  acc: MeshAccumulator,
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

  const faceNormals: Vec3[] = [];
  const adjByPt: number[][] = Array.from({ length: pts.length }, () => []);

  for (let ti = 0; ti < tris.length; ti++) {
    const t = at(tris, ti);
    const ia = t.a;
    const ib = flip ? t.c : t.b;
    const ic = flip ? t.b : t.c;
    const pa = at(pts, ia);
    const pb = at(pts, ib);
    const pc = at(pts, ic);
    const abx = pb[0] - pa[0];
    const aby = pb[1] - pa[1];
    const abz = pb[2] - pa[2];
    const acx = pc[0] - pa[0];
    const acy = pc[1] - pa[1];
    const acz = pc[2] - pa[2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz) || 1;
    faceNormals.push([nx / len, ny / len, nz / len]);
    at(adjByPt, ia).push(ti);
    at(adjByPt, ib).push(ti);
    at(adjByPt, ic).push(ti);
  }

  const creaseCos = Math.cos((creaseDeg * Math.PI) / 180);
  const vertCache = new Map<string, number>();

  function emitCorner(ptIdx: number, ti: number, uv: Vec2, mat: PersonalShipMaterialId): number {
    const fn = at(faceNormals, ti);
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const nti of at(adjByPt, ptIdx)) {
      const nt = at(tris, nti);
      if (nt.mat !== mat) continue;
      const nfn = at(faceNormals, nti);
      if (fn[0] * nfn[0] + fn[1] * nfn[1] + fn[2] * nfn[2] >= creaseCos) {
        sx += nfn[0];
        sy += nfn[1];
        sz += nfn[2];
      }
    }
    const slen = Math.hypot(sx, sy, sz);
    const nx = slen > 1e-6 ? sx / slen : fn[0];
    const ny = slen > 1e-6 ? sy / slen : fn[1];
    const nz = slen > 1e-6 ? sz / slen : fn[2];

    const u = f32(clamp01(uv[0]));
    const v = f32(clamp01(uv[1]));
    const key = `${ptIdx}|${mat}|${Math.round(nx * 1e4)},${Math.round(ny * 1e4)},${Math.round(nz * 1e4)}|${Math.round(u * 1e4)},${Math.round(v * 1e4)}`;
    const existing = vertCache.get(key);
    if (existing !== undefined) return existing;

    const p = at(pts, ptIdx);
    const outIdx = acc.positions.length / 3;
    acc.positions.push(p[0], p[1], p[2]);
    acc.normals.push(f32(nx), f32(ny), f32(nz));
    acc.uvs.push(u, v);
    acc.materialIds.push(mat);
    vertCache.set(key, outIdx);
    return outIdx;
  }

  for (let ti = 0; ti < tris.length; ti++) {
    const t = at(tris, ti);
    const ia = t.a;
    const ib = flip ? t.c : t.b;
    const ic = flip ? t.b : t.c;
    const uva = t.uvA;
    const uvb = flip ? t.uvC : t.uvB;
    const uvc = flip ? t.uvB : t.uvC;
    const v0 = emitCorner(ia, ti, uva, t.mat);
    const v1 = emitCorner(ib, ti, uvb, t.mat);
    const v2 = emitCorner(ic, ti, uvc, t.mat);
    acc.indices.push(v0, v1, v2);
  }
}

/**
 * Emits a closed lofted tube from ordered rings `rings[0..K-1]` (each of length `N`),
 * automatically capping both ends at their centroids (or supplied pole points).
 */
function addLoftedSolid(
  acc: MeshAccumulator,
  rings: readonly (readonly Vec3[])[],
  quadMat: (ringIdx: number, segIdx: number) => PersonalShipMaterialId,
  options?: {
    frontPole?: Vec3;
    backPole?: Vec3;
    frontCapMat?: PersonalShipMaterialId;
    backCapMat?: PersonalShipMaterialId;
    creaseDeg?: number;
  },
): void {
  const k = rings.length;
  if (k < 2) return;
  const n = at(rings, 0).length;
  const pts: Vec3[] = [];
  const ringStarts: number[] = [];

  for (let i = 0; i < k; i++) {
    ringStarts.push(pts.length);
    const ring = at(rings, i);
    for (let j = 0; j < n; j++) {
      pts.push(at(ring, j));
    }
  }

  const centroidOf = (ring: readonly Vec3[]): Vec3 => {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const p of ring) {
      sx += p[0];
      sy += p[1];
      sz += p[2];
    }
    const inv = 1 / ring.length;
    return [f32(sx * inv), f32(sy * inv), f32(sz * inv)];
  };

  const frontPoleIdx = pts.length;
  pts.push(options?.frontPole ?? centroidOf(at(rings, 0)));
  const backPoleIdx = pts.length;
  pts.push(options?.backPole ?? centroidOf(at(rings, k - 1)));

  const tris: TriSpec[] = [];

  for (let i = 0; i < k - 1; i++) {
    const r0 = at(ringStarts, i);
    const r1 = at(ringStarts, i + 1);
    const u0 = i / (k - 1);
    const u1 = (i + 1) / (k - 1);
    for (let j = 0; j < n; j++) {
      const jn = (j + 1) % n;
      const v0 = j / n;
      const v1 = (j + 1) / n;
      const a = r0 + j;
      const b = r1 + j;
      const c = r1 + jn;
      const d = r0 + jn;
      const mat = quadMat(i, j);
      tris.push({ a, b, c, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat });
      tris.push({ a, b: c, c: d, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat });
    }
  }

  const fMat = options?.frontCapMat ?? quadMat(0, 0);
  const rFirst = at(ringStarts, 0);
  for (let j = 0; j < n; j++) {
    const jn = (j + 1) % n;
    const ang0 = (j / n) * Math.PI * 2;
    const ang1 = ((j + 1) / n) * Math.PI * 2;
    tris.push({
      a: frontPoleIdx,
      b: rFirst + j,
      c: rFirst + jn,
      uvA: [0.5, 0.5],
      uvB: [0.5 + 0.45 * Math.cos(ang0), 0.5 + 0.45 * Math.sin(ang0)],
      uvC: [0.5 + 0.45 * Math.cos(ang1), 0.5 + 0.45 * Math.sin(ang1)],
      mat: fMat,
    });
  }

  const bMat = options?.backCapMat ?? quadMat(k - 2, 0);
  const rLast = at(ringStarts, k - 1);
  for (let j = 0; j < n; j++) {
    const jn = (j + 1) % n;
    const ang0 = (j / n) * Math.PI * 2;
    const ang1 = ((j + 1) / n) * Math.PI * 2;
    tris.push({
      a: backPoleIdx,
      b: rLast + jn,
      c: rLast + j,
      uvA: [0.5, 0.5],
      uvB: [0.5 + 0.45 * Math.cos(ang1), 0.5 + 0.45 * Math.sin(ang1)],
      uvC: [0.5 + 0.45 * Math.cos(ang0), 0.5 + 0.45 * Math.sin(ang0)],
      mat: bMat,
    });
  }

  emitClosedSolid(acc, pts, tris, options?.creaseDeg ?? 42);
}

/** Emits a lofted solid on starboard and its exact bilateral mirror on port. */
function addMirroredLoftedSolid(
  acc: MeshAccumulator,
  rings: readonly (readonly Vec3[])[],
  quadMat: (ringIdx: number, segIdx: number) => PersonalShipMaterialId,
  options?: {
    frontPole?: Vec3;
    backPole?: Vec3;
    frontCapMat?: PersonalShipMaterialId;
    backCapMat?: PersonalShipMaterialId;
    creaseDeg?: number;
  },
): void {
  addLoftedSolid(acc, rings, quadMat, options);
  const mirroredRings = rings.map((r) => r.map(mirrorSide));
  addLoftedSolid(acc, mirroredRings, quadMat, {
    ...options,
    frontPole: options?.frontPole ? mirrorSide(options.frontPole) : undefined,
    backPole: options?.backPole ? mirrorSide(options.backPole) : undefined,
  });
}

/**
 * Emits a continuous closed swept tube along a polyline spine `spine[0..M-1]` using
 * parallel-transported miter frames so bent canopy ribs and arches are single watertight solids
 * with zero duplicate joint caps.
 */
function addSweptTube(
  acc: MeshAccumulator,
  spine: readonly Vec3[],
  rx: number,
  ry: number,
  sides: number,
  mat: PersonalShipMaterialId,
  refHint: Vec3 = [0, 1, 0],
): void {
  const m = spine.length;
  if (m < 2) return;

  const tangents: Vec3[] = [];
  for (let i = 0; i < m; i++) {
    const prev = at(spine, Math.max(0, i - 1));
    const next = at(spine, Math.min(m - 1, i + 1));
    tangents.push(normalize3(next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]));
  }

  const t0 = at(tangents, 0);
  const dotHint = Math.abs(t0[0] * refHint[0] + t0[1] * refHint[1] + t0[2] * refHint[2]);
  const hx = dotHint > 0.9 ? 1 : refHint[0];
  const hy = dotHint > 0.9 ? 0 : refHint[1];
  const hz = dotHint > 0.9 ? 0 : refHint[2];
  let u = normalize3(t0[1] * hz - t0[2] * hy, t0[2] * hx - t0[0] * hz, t0[0] * hy - t0[1] * hx);
  let v = normalize3(
    t0[1] * u[2] - t0[2] * u[1],
    t0[2] * u[0] - t0[0] * u[2],
    t0[0] * u[1] - t0[1] * u[0],
  );

  const rings: Vec3[][] = [];
  for (let i = 0; i < m; i++) {
    const ti = at(tangents, i);
    if (i > 0) {
      const d = u[0] * ti[0] + u[1] * ti[1] + u[2] * ti[2];
      u = normalize3(u[0] - d * ti[0], u[1] - d * ti[1], u[2] - d * ti[2]);
      v = normalize3(
        ti[1] * u[2] - ti[2] * u[1],
        ti[2] * u[0] - ti[0] * u[2],
        ti[0] * u[1] - ti[1] * u[0],
      );
    }
    const c = at(spine, i);
    const ring: Vec3[] = [];
    for (let j = 0; j < sides; j++) {
      const a = (j / sides) * Math.PI * 2 + Math.PI / sides;
      const ca = Math.cos(a) * rx;
      const sa = Math.sin(a) * ry;
      ring.push([
        f32(c[0] + u[0] * ca + v[0] * sa),
        f32(c[1] + u[1] * ca + v[1] * sa),
        f32(c[2] + u[2] * ca + v[2] * sa),
      ]);
    }
    rings.push(ring);
  }

  addLoftedSolid(acc, rings, () => mat, {
    frontCapMat: mat,
    backCapMat: mat,
    creaseDeg: 40,
  });
}

/**
 * Generates a 16-point chined lifting-body fuselage cross-section at longitudinal station `fwd`.
 */
function fuselageRing(
  fwd: number,
  halfW: number,
  bellyUp: number,
  chineUp: number,
  topUp: number,
  bellyFlatness: number,
  dorsalPinch: number,
): Vec3[] {
  const halfProfile: readonly [number, number][] = [
    [0.0, topUp],
    [halfW * (0.28 * (1 - dorsalPinch * 0.35)), lerp(chineUp, topUp, 0.94)],
    [halfW * 0.58, lerp(chineUp, topUp, 0.72)],
    [halfW * 0.88, lerp(chineUp, topUp, 0.34)],
    [halfW, chineUp],
    [halfW * 0.92, lerp(bellyUp, chineUp, 0.62)],
    [halfW * lerp(0.68, 0.78, bellyFlatness), lerp(bellyUp, chineUp, 0.14)],
    [halfW * lerp(0.32, 0.42, bellyFlatness), lerp(bellyUp, chineUp, 0.02)],
    [0.0, bellyUp],
  ];

  const ring: Vec3[] = [];
  for (let i = 0; i <= 8; i++) {
    const [w, up] = at(halfProfile, i);
    ring.push(shipPt(fwd, -w, up));
  }
  for (let i = 7; i >= 1; i--) {
    const [w, up] = at(halfProfile, i);
    ring.push(shipPt(fwd, w, up));
  }
  return ring;
}

/** 1. Chined lifting-body main fuselage (`fwd = +4.50` bow tip -> `-3.74` aft bulkhead). */
function buildFuselage(acc: MeshAccumulator): void {
  const stations: readonly [number, number, number, number, number, number, number][] = [
    [4.26, 0.16, 0.82, 0.92, 1.04, 0.2, 0.1],
    [3.85, 0.4, 0.68, 0.94, 1.24, 0.4, 0.1],
    [3.2, 0.66, 0.58, 0.98, 1.44, 0.7, 0.1],
    [2.45, 0.86, 0.54, 1.02, 1.56, 0.9, 0.05],
    [1.65, 1.02, 0.53, 1.04, 1.62, 1.0, 0.0],
    [0.8, 1.12, 0.53, 1.05, 1.64, 1.0, 0.0],
    [-0.1, 1.18, 0.54, 1.06, 1.98, 1.0, 0.15],
    [-0.7, 1.22, 0.55, 1.07, 2.12, 1.0, 0.22],
    [-1.45, 1.22, 0.57, 1.09, 2.07, 0.95, 0.26],
    [-2.25, 1.16, 0.61, 1.12, 1.99, 0.9, 0.28],
    [-2.95, 1.06, 0.68, 1.15, 1.9, 0.8, 0.25],
    [-3.45, 0.94, 0.76, 1.18, 1.79, 0.65, 0.18],
    [-3.74, 0.82, 0.82, 1.2, 1.68, 0.5, 0.1],
  ];

  const rings = stations.map(([fwd, hw, bz, cz, tz, bf, dp]) =>
    fuselageRing(fwd, hw, bz, cz, tz, bf, dp),
  );

  const M = PERSONAL_SHIP_MATERIALS;
  addLoftedSolid(
    acc,
    rings,
    (ringIdx, segIdx) => {
      if (segIdx >= 5 && segIdx <= 10) return M.underside;
      if (ringIdx === 0) return M.trim;
      if ((segIdx === 4 || segIdx === 11) && ringIdx >= 2 && ringIdx <= 10) return M.trim;
      return M.hull;
    },
    {
      frontPole: shipPt(4.5, 0.0, 0.93),
      backPole: shipPt(-3.76, 0.0, 1.24),
      frontCapMat: M.trim,
      backCapMat: M.trim,
      creaseDeg: 40,
    },
  );
}

/** 2. Forward panoramic teardrop canopy glazing (`glass`) + flush chamfered frame ribs (`trim`). */
function buildCanopyAndFrame(acc: MeshAccumulator): void {
  const M = PERSONAL_SHIP_MATERIALS;

  // Canopy glass dome (`fwd = +2.74` -> `-0.56`, framing seat eye at `up = 1.80 m`).
  const canopyStations: readonly [number, number, number, number][] = [
    [2.56, 0.24, 1.41, 1.56],
    [2.16, 0.45, 1.4, 1.88],
    [1.68, 0.58, 1.4, 2.13],
    [1.12, 0.64, 1.4, 2.25],
    [0.52, 0.62, 1.41, 2.24],
    [-0.02, 0.54, 1.43, 2.14],
    [-0.44, 0.42, 1.48, 1.98],
  ];

  // Profile weights along the canopy arch (shared by glass ring & flush structural ribs).
  const canopyArchPoint = (
    fwd: number,
    hw: number,
    baseUp: number,
    crownUp: number,
    wFrac: number,
    hFrac: number,
    outset = 0,
  ): Vec3 => {
    const h = crownUp - baseUp;
    return shipPt(fwd, hw * wFrac + outset * wFrac, baseUp + h * hFrac + outset * hFrac);
  };

  const makeCanopyRing = (fwd: number, hw: number, baseUp: number, crownUp: number): Vec3[] => {
    const h = crownUp - baseUp;
    const half: readonly [number, number][] = [
      [0.0, crownUp],
      [hw * 0.42, baseUp + h * 0.92],
      [hw * 0.8, baseUp + h * 0.66],
      [hw, baseUp + h * 0.22],
      [hw * 0.94, baseUp - 0.08],
      [hw * 0.48, baseUp - 0.11],
      [0.0, baseUp - 0.12],
    ];
    const r: Vec3[] = [];
    for (let i = 0; i <= 6; i++) {
      const [w, up] = at(half, i);
      r.push(shipPt(fwd, -w, up));
    }
    for (let i = 5; i >= 1; i--) {
      const [w, up] = at(half, i);
      r.push(shipPt(fwd, w, up));
    }
    return r;
  };

  const glassRings = canopyStations.map(([fwd, hw, bz, cz]) => makeCanopyRing(fwd, hw, bz, cz));
  addLoftedSolid(acc, glassRings, () => M.glass, {
    frontPole: shipPt(2.74, 0, 1.45),
    backPole: shipPt(-0.56, 0, 1.72),
    frontCapMat: M.trim,
    backCapMat: M.trim,
    creaseDeg: 52,
  });

  // Flush longitudinal A-pillar ribs hugging the exact `(0.42 * hw, 0.92 * h)` canopy shoulder crease.
  const pillarSpine: Vec3[] = canopyStations.map(([fwd, hw, bz, cz]) =>
    canopyArchPoint(fwd, hw, bz, cz, 0.42, 0.92, 0.008),
  );
  addSweptTube(acc, pillarSpine, 0.024, 0.022, 6, M.trim);
  addSweptTube(acc, pillarSpine.map(mirrorSide), 0.024, 0.022, 6, M.trim);

  // Flush forward header cross-bow (`station 2: fwd = 1.68`) and aft roll-arch (`station 4: fwd = 0.52`).
  for (const idx of [2, 4] as const) {
    const [fwd, hw, bz, cz] = at(canopyStations, idx);
    const h = cz - bz;
    const bowSpine: readonly Vec3[] = [
      shipPt(fwd, -hw * 0.99, bz + h * 0.08),
      shipPt(fwd, -hw * 0.81, bz + h * 0.67),
      shipPt(fwd, -hw * 0.42, bz + h * 0.93),
      shipPt(fwd, 0, cz + 0.008),
      shipPt(fwd, hw * 0.42, bz + h * 0.93),
      shipPt(fwd, hw * 0.81, bz + h * 0.67),
      shipPt(fwd, hw * 0.99, bz + h * 0.08),
    ];
    addSweptTube(acc, bowSpine, 0.024, 0.022, 6, M.trim, [1, 0, 0]);
  }

  // Flush lower canopy sill rails seating glazing smoothly into fuselage collar.
  const sillSpine: Vec3[] = canopyStations.map(([fwd, hw, bz, cz]) =>
    canopyArchPoint(fwd, hw, bz, cz, 0.96, 0.04, 0.004),
  );
  addSweptTube(acc, sillSpine, 0.032, 0.026, 6, M.trim);
  addSweptTube(acc, sillSpine.map(mirrorSide), 0.032, 0.026, 6, M.trim);
}

/** 3. Swept stub delta wings + canted winglets (exact span = 6.20 m: side in [-3.10, +3.10]). */
function buildWingsAndWinglets(acc: MeshAccumulator): void {
  const M = PERSONAL_SHIP_MATERIALS;

  const airfoilRing = (
    side: number,
    leadFwd: number,
    trailFwd: number,
    upCenter: number,
    halfThick: number,
    camber: number,
  ): Vec3[] => {
    const chord = leadFwd - trailFwd;
    const topPts: readonly [number, number][] = [
      [0.0, 0.0],
      [0.14, halfThick * 0.84 + camber * 0.4],
      [0.4, halfThick + camber],
      [0.76, halfThick * 0.52 + camber * 0.3],
      [1.0, halfThick * 0.1],
    ];
    const botPts: readonly [number, number][] = [
      [1.0, -halfThick * 0.1],
      [0.64, -halfThick * 0.56],
      [0.24, -halfThick * 0.72],
    ];
    const r: Vec3[] = [];
    for (const [f, dz] of topPts) r.push(shipPt(leadFwd - f * chord, side, upCenter + dz));
    for (const [f, dz] of botPts) r.push(shipPt(leadFwd - f * chord, side, upCenter + dz));
    return r;
  };

  const wingStations: readonly [number, number, number, number, number, number][] = [
    [0.82, 0.78, -3.18, 0.99, 0.21, 0.05],
    [1.38, 0.05, -3.16, 1.0, 0.17, 0.04],
    [2.05, -0.78, -3.1, 1.02, 0.13, 0.03],
    [2.65, -1.36, -3.02, 1.05, 0.095, 0.02],
    [2.98, -1.56, -2.96, 1.07, 0.075, 0.015],
  ];

  const wingRings = wingStations.map(([side, lx, tx, zc, ht, cb]) =>
    airfoilRing(side, lx, tx, zc, ht, cb),
  );

  addMirroredLoftedSolid(
    acc,
    wingRings,
    (_ringIdx, segIdx) => {
      if (segIdx === 0 || segIdx === 7 || segIdx === 4) return M.trim;
      if (segIdx === 5 || segIdx === 6) return M.underside;
      return M.hull;
    },
    {
      frontCapMat: M.hull,
      backCapMat: M.trim,
      creaseDeg: 35,
    },
  );

  // Canted upturned winglets reaching exact side = +/-3.10 m (wingspan = 6.20 m).
  const wingletRing = (
    side: number,
    up: number,
    leadFwd: number,
    trailFwd: number,
    halfW: number,
  ): Vec3[] => {
    const chord = leadFwd - trailFwd;
    const x1 = leadFwd - chord * 0.25;
    const x2 = leadFwd - chord * 0.78;
    return [
      shipPt(leadFwd, side, up),
      shipPt(x1, side + halfW, up),
      shipPt(x2, side + halfW * 0.75, up),
      shipPt(trailFwd, side + halfW * 0.18, up),
      shipPt(trailFwd, side - halfW * 0.18, up),
      shipPt(x2, side - halfW * 0.75, up),
      shipPt(x1, side - halfW, up),
    ];
  };

  const wingletRings = [
    wingletRing(2.9, 1.0, -1.52, -2.98, 0.065),
    wingletRing(2.98, 1.24, -1.96, -3.06, 0.055),
    wingletRing(3.04, 1.5, -2.44, -3.14, 0.044),
    wingletRing(3.07, 1.66, -2.76, -3.18, 0.03),
  ];

  addMirroredLoftedSolid(
    acc,
    wingletRings,
    (_ringIdx, segIdx) => (segIdx === 0 || segIdx === 6 || segIdx === 3 ? M.trim : M.hull),
    {
      frontCapMat: M.underside,
      backPole: shipPt(-2.98, 3.1, 1.72),
      backCapMat: M.trim,
      creaseDeg: 35,
    },
  );
}

/** 4. Twin shoulder intake nacelles flanking the aft cabin + lateral RCS nozzles. */
function buildIntakeNacelles(acc: MeshAccumulator): void {
  const M = PERSONAL_SHIP_MATERIALS;

  const intakeRing = (fwd: number, cs: number, cu: number, hw: number, hh: number): Vec3[] => [
    shipPt(fwd, cs - hw * 0.58, cu + hh),
    shipPt(fwd, cs - hw, cu + hh * 0.52),
    shipPt(fwd, cs - hw, cu - hh * 0.52),
    shipPt(fwd, cs - hw * 0.58, cu - hh),
    shipPt(fwd, cs + hw * 0.58, cu - hh),
    shipPt(fwd, cs + hw, cu - hh * 0.52),
    shipPt(fwd, cs + hw, cu + hh * 0.52),
    shipPt(fwd, cs + hw * 0.58, cu + hh),
  ];

  const nacelleRings = [
    intakeRing(0.46, 1.06, 1.3, 0.24, 0.21),
    intakeRing(0.28, 1.12, 1.32, 0.3, 0.25),
    intakeRing(-0.55, 1.18, 1.33, 0.33, 0.27),
    intakeRing(-1.75, 1.16, 1.31, 0.32, 0.26),
    intakeRing(-2.85, 1.08, 1.26, 0.27, 0.22),
    intakeRing(-3.48, 0.98, 1.21, 0.21, 0.18),
  ];

  addMirroredLoftedSolid(
    acc,
    nacelleRings,
    (ringIdx, segIdx) => {
      if (ringIdx === 0 || ringIdx === 4) return M.trim;
      if (segIdx === 3) return M.underside;
      return M.hull;
    },
    {
      // Dark anodized recessed air-intake scoop cavity.
      frontPole: shipPt(0.22, 1.06, 1.3),
      frontCapMat: M.trim,
      backPole: shipPt(-3.58, 0.96, 1.2),
      backCapMat: M.trim,
      creaseDeg: 38,
    },
  );

  // Twin lateral auxiliary / RCS nozzles at aft nacelle tails.
  const rcsSides = 12;
  const rcsRing = (fwd: number, cs: number, cu: number, r: number): Vec3[] => {
    const out: Vec3[] = [];
    for (let j = 0; j < rcsSides; j++) {
      const a = (j / rcsSides) * Math.PI * 2;
      out.push(shipPt(fwd, cs - Math.sin(a) * r, cu + Math.cos(a) * r));
    }
    return out;
  };
  const rcsRings = [
    rcsRing(-3.44, 0.98, 1.21, 0.15),
    rcsRing(-3.68, 0.98, 1.21, 0.13),
    rcsRing(-3.92, 0.98, 1.21, 0.17),
  ];
  addMirroredLoftedSolid(acc, rcsRings, () => M.thruster, {
    frontCapMat: M.trim,
    backPole: shipPt(-3.76, 0.98, 1.21),
    backCapMat: M.thruster,
    creaseDeg: 45,
  });
}

/** 5. Twin canted dorsal tail finlets reaching exact height up = 2.70 m. */
function buildTailFinlets(acc: MeshAccumulator): void {
  const M = PERSONAL_SHIP_MATERIALS;

  const finSection = (
    side: number,
    up: number,
    leadFwd: number,
    trailFwd: number,
    halfThick: number,
  ): Vec3[] => {
    const chord = leadFwd - trailFwd;
    const x1 = leadFwd - chord * 0.24;
    const x2 = leadFwd - chord * 0.76;
    return [
      shipPt(leadFwd, side, up),
      shipPt(x1, side + halfThick, up),
      shipPt(x2, side + halfThick * 0.72, up),
      shipPt(trailFwd, side + halfThick * 0.16, up),
      shipPt(trailFwd, side - halfThick * 0.16, up),
      shipPt(x2, side - halfThick * 0.72, up),
      shipPt(x1, side - halfThick, up),
    ];
  };

  const finRings = [
    finSection(0.62, 1.72, -1.78, -3.56, 0.085),
    finSection(0.84, 2.08, -2.36, -3.68, 0.068),
    finSection(1.06, 2.44, -2.92, -3.78, 0.05),
    finSection(1.2, 2.66, -3.26, -3.84, 0.032),
  ];

  addMirroredLoftedSolid(
    acc,
    finRings,
    (_ringIdx, segIdx) => (segIdx === 0 || segIdx === 6 || segIdx === 3 ? M.trim : M.hull),
    {
      frontCapMat: M.hull,
      backPole: shipPt(-3.56, 1.24, 2.7),
      backCapMat: M.trim,
      creaseDeg: 35,
    },
  );
}

/**
 * 6. Hollow parabolic pulse/chord rear thruster bell (exact aft rim fwd = -4.50 m) + gimbal collar.
 * Built as a watertight thin-walled closed profile solid so the concave interior throat reads
 * cleanly from rear and 3/4 views with zero open edges.
 */
function buildRearThrusterBell(acc: MeshAccumulator): void {
  const M = PERSONAL_SHIP_MATERIALS;
  const cUp = 1.24;
  const radialSegs = 24;

  const makeCircleRing = (fwd: number, r: number, fluteAmp = 0): Vec3[] => {
    const ring: Vec3[] = [];
    for (let j = 0; j < radialSegs; j++) {
      const a = (j / radialSegs) * Math.PI * 2;
      const flute = fluteAmp !== 0 ? Math.cos(j * 3 * (Math.PI / 6)) * fluteAmp : 0;
      const rr = r + flute;
      ring.push(shipPt(fwd, -Math.sin(a) * rr, cUp + Math.cos(a) * rr));
    }
    return ring;
  };

  const collarRings = [
    makeCircleRing(-3.58, 0.65),
    makeCircleRing(-3.76, 0.62),
    makeCircleRing(-3.88, 0.54),
  ];
  addLoftedSolid(acc, collarRings, () => M.trim, {
    frontCapMat: M.trim,
    backCapMat: M.trim,
    creaseDeg: 38,
  });

  const bellProfile: readonly [number, number, number, PersonalShipMaterialId][] = [
    [-3.74, 0.47, 0.0, M.thruster],
    [-3.94, 0.51, 0.012, M.thruster],
    [-4.22, 0.58, 0.014, M.thruster],
    [-4.46, 0.63, 0.01, M.thruster],
    [-4.5, 0.61, 0.0, M.trim],
    [-4.47, 0.56, 0.0, M.thruster],
    [-4.2, 0.49, 0.0, M.thruster],
    [-3.96, 0.39, 0.0, M.thruster],
    [-3.84, 0.26, 0.0, M.trim],
  ];

  const bellRings = bellProfile.map(([fwd, r, flute]) => makeCircleRing(fwd, r, flute));
  addLoftedSolid(acc, bellRings, (ringIdx) => at(bellProfile, ringIdx)[3], {
    frontPole: shipPt(-3.72, 0, cUp),
    frontCapMat: M.trim,
    backPole: shipPt(-3.82, 0, cUp),
    backCapMat: M.trim,
    creaseDeg: 45,
  });
}

/** 7. Ventral keel strake / atmospheric-entry heat-shield spine along lower centreline. */
function buildVentralKeel(acc: MeshAccumulator): void {
  const M = PERSONAL_SHIP_MATERIALS;
  const keelRing = (
    fwd: number,
    topW: number,
    botW: number,
    topUp: number,
    botUp: number,
  ): Vec3[] => [
    shipPt(fwd, 0, topUp),
    shipPt(fwd, -topW, topUp - 0.02),
    shipPt(fwd, -botW, botUp + 0.02),
    shipPt(fwd, 0, botUp),
    shipPt(fwd, botW, botUp + 0.02),
    shipPt(fwd, topW, topUp - 0.02),
  ];

  const rings = [
    keelRing(3.15, 0.2, 0.08, 0.64, 0.56),
    keelRing(2.15, 0.34, 0.22, 0.58, 0.48),
    keelRing(0.0, 0.38, 0.26, 0.58, 0.47),
    keelRing(-2.1, 0.34, 0.22, 0.63, 0.51),
    keelRing(-3.15, 0.22, 0.1, 0.76, 0.64),
  ];
  addLoftedSolid(acc, rings, () => M.underside, {
    frontPole: shipPt(3.45, 0, 0.62),
    backPole: shipPt(-3.38, 0, 0.74),
    frontCapMat: M.underside,
    backCapMat: M.underside,
    creaseDeg: 35,
  });
}

/** 8. Twin articulated landing skids (ground contact exact y = 0.00 m) + diagonal oleo struts. */
function buildLandingSkids(acc: MeshAccumulator): void {
  const M = PERSONAL_SHIP_MATERIALS;
  const skidSide = 1.16;

  const skidRing = (fwd: number, botUp: number, topUp: number, halfW: number): Vec3[] => {
    const zm = lerp(botUp, topUp, 0.45);
    return [
      shipPt(fwd, skidSide, topUp),
      shipPt(fwd, skidSide - halfW * 0.78, topUp - 0.015),
      shipPt(fwd, skidSide - halfW, zm),
      shipPt(fwd, skidSide - halfW * 0.82, botUp),
      shipPt(fwd, skidSide + halfW * 0.82, botUp),
      shipPt(fwd, skidSide + halfW, zm),
      shipPt(fwd, skidSide + halfW * 0.78, topUp - 0.015),
    ];
  };

  const runnerRings = [
    skidRing(2.58, 0.12, 0.22, 0.065),
    skidRing(2.22, 0.0, 0.13, 0.085),
    skidRing(1.3, 0.0, 0.14, 0.09),
    skidRing(-1.4, 0.0, 0.14, 0.09),
    skidRing(-2.28, 0.0, 0.13, 0.085),
    skidRing(-2.58, 0.1, 0.2, 0.065),
  ];

  addMirroredLoftedSolid(
    acc,
    runnerRings,
    (_ringIdx, segIdx) => (segIdx === 3 ? M.underside : M.trim),
    {
      frontPole: shipPt(2.7, skidSide, 0.19),
      backPole: shipPt(-2.68, skidSide, 0.17),
      frontCapMat: M.trim,
      backCapMat: M.trim,
      creaseDeg: 35,
    },
  );

  // Diagonal shock-absorbing oleo struts + shear braces (distinct endpoints -> 0 shared vertices).
  const struts: readonly [Vec3, Vec3, number, number][] = [
    [shipPt(1.62, skidSide, 0.09), shipPt(1.16, 0.72, 0.66), 0.055, 0.042],
    [shipPt(-1.68, skidSide, 0.09), shipPt(-1.32, 0.74, 0.68), 0.058, 0.044],
    [shipPt(0.95, skidSide, 0.09), shipPt(1.14, 0.76, 0.64), 0.032, 0.028],
    [shipPt(-0.98, skidSide, 0.09), shipPt(-1.26, 0.78, 0.66), 0.032, 0.028],
  ];

  for (const [p0, p1, rx, ry] of struts) {
    addSweptTube(acc, [p0, p1], rx, ry, 6, M.trim);
    addSweptTube(acc, [mirrorSide(p0), mirrorSide(p1)], rx, ry, 6, M.trim);
  }
}

/** 9. Dorsal spine fairing behind the canopy for crisp top/side silhouette read. */
function buildDorsalSpine(acc: MeshAccumulator): void {
  const M = PERSONAL_SHIP_MATERIALS;
  const spineRing = (fwd: number, halfW: number, baseUp: number, topUp: number): Vec3[] => [
    shipPt(fwd, 0, topUp),
    shipPt(fwd, -halfW * 0.55, lerp(baseUp, topUp, 0.82)),
    shipPt(fwd, -halfW, baseUp),
    shipPt(fwd, 0, baseUp - 0.05),
    shipPt(fwd, halfW, baseUp),
    shipPt(fwd, halfW * 0.55, lerp(baseUp, topUp, 0.82)),
  ];

  const rings = [
    spineRing(-0.42, 0.24, 1.98, 2.18),
    spineRing(-1.15, 0.22, 2.0, 2.22),
    spineRing(-2.15, 0.18, 1.92, 2.12),
    spineRing(-3.18, 0.14, 1.78, 1.94),
  ];
  addLoftedSolid(
    acc,
    rings,
    (_ringIdx, segIdx) => (segIdx === 0 || segIdx === 5 ? M.trim : M.hull),
    {
      frontPole: shipPt(-0.28, 0, 2.02),
      backPole: shipPt(-3.46, 0, 1.8),
      frontCapMat: M.trim,
      backCapMat: M.trim,
      creaseDeg: 35,
    },
  );
}

/**
 * Builds the deterministic, colour-free Level-0 Personal Ship `SourceMesh`.
 *
 * SourceMesh frame (right-handed, `+y` up = ring `+h`, `+x` forward = `+s`, `-z` starboard = `+u`):
 * `9.00 m` long (`x in [-4.50, +4.50]`), `2.70 m` tall (`y in [0.00, +2.70]`),
 * `6.20 m` wingspan (`z in [-3.10, +3.10]`), with panoramic canopy framing `eyeOffsetM = 1.80 m`.
 */
export function buildPersonalShip(): SourceMesh {
  const acc: MeshAccumulator = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  buildFuselage(acc);
  buildCanopyAndFrame(acc);
  buildWingsAndWinglets(acc);
  buildIntakeNacelles(acc);
  buildTailFinlets(acc);
  buildRearThrusterBell(acc);
  buildVentralKeel(acc);
  buildLandingSkids(acc);
  buildDorsalSpine(acc);

  return {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };
}
