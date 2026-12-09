// Procedural Highland Darrieus Helical Wind-Vane & Weather Spire generator (`ModelKind = 'station'`).
//
// Highland silhouette: a 5.0 m wide x 13.5 m tall x 5.0 m deep vertical-axis helical
// Darrieus wind turbine & alpine weather telemetry spire (`ModelKind = 'station'`):
//   - Heavy stepped octagonal anchored stone foundation pedestal (`5.0 m` footprint) resting
//     flush on y = 0, with a projecting +z service access vestibule & approach step
//   - Tapered 4-leg structural metal lattice mast + central tubular rotor shaft rising from
//     y = 1.9 m up to y = 12.6 m with intermediate maintenance collar and diagonal cross-braces
//   - Three sweeping helical Darrieus vertical-axis turbine airfoil blades spiraling 120 deg
//     azimuthally from y = 4.6 m to y = 11.4 m at radius ~2.35 m, linked to the central hub
//     by 6 streamlined radial spoke arms
//   - Upper anemometer telemetry ring + +z-pointing directional wind-vane arrow (`y = 11.8 m`)
//   - Faceted `glass` aviation/weather warning beacon & zenith lightning finial at y = 13.50 m
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   service access hatch & wind-vane aligned with +z, symmetric base across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ALPINE_TURBINE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ALPINE_TURBINE_MATERIALS`. */
export const ALPINE_TURBINE_MATERIAL = {
  /** Helical Darrieus turbine airfoil blades and upper generator cowling. */
  primary: 0,
  /** Recessed pedestal access bay, generator housing skirt, and blade underside. */
  secondary: 1,
  /** Helical blade tip warning stripes, wind-vane chevron, and zenith beacon rings. */
  accent: 2,
  /** Tapered 4-leg lattice mast, central rotor shaft, spoke arms, and anemometer ring. */
  metal: 3,
  /** Blade leading-edge spar strips, pedestal coping, and maintenance deck curb. */
  trim: 4,
  /** Heavy stepped octagonal anchored alpine stone pedestal and anchor piers. */
  stone: 5,
  /** Zenith aviation warning beacon crystal and service hatch viewport. */
  glass: 6,
} as const;

export type AlpineTurbineMaterialId =
  (typeof ALPINE_TURBINE_MATERIAL)[keyof typeof ALPINE_TURBINE_MATERIAL];

/** Nominal bounding dimensions of the Highland Darrieus Wind Spire (metres). */
export const ALPINE_TURBINE_SIZE = {
  widthM: 5.0,
  heightM: 13.5,
  depthM: 5.0,
} as const;

export interface AlpineTurbineModel {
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
  readonly mat: AlpineTurbineMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: AlpineTurbineMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => AlpineTurbineMaterialId,
  capStartMat: AlpineTurbineMaterialId,
  capEndMat: AlpineTurbineMaterialId,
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

/** Emit a closed cyclic revolved ring around the Y axis. */
function addRevolvedRing(
  acc: MeshAcc,
  sectors: number,
  phaseRad: number,
  profile: readonly { r: number; y: number }[],
  matFn: (sectorIdx: number, profIdx: number) => AlpineTurbineMaterialId,
  creaseDeg = 36,
): void {
  const pLen = profile.length;
  if (sectors < 3 || pLen < 3) return;
  const pts: Vec3[] = [];
  for (let i = 0; i < sectors; i++) {
    const a = phaseRad + (i / sectors) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (const pr of profile) {
      pts.push(pt(ca * pr.r, pr.y, sa * pr.r));
    }
  }

  const tris: TriSpec[] = [];
  for (let i = 0; i < sectors; i++) {
    const inext = (i + 1) % sectors;
    const u0 = i / sectors;
    const u1 = (i + 1) / sectors;
    const row0 = i * pLen;
    const row1 = inext * pLen;
    for (let j = 0; j < pLen; j++) {
      const jnext = (j + 1) % pLen;
      const v0 = j / pLen;
      const v1 = (j + 1) / pLen;
      const a = row0 + j;
      const b = row0 + jnext;
      const c = row1 + jnext;
      const d = row1 + j;
      const mat = matFn(i, j);
      tris.push(
        { a, b, c, uvA: [u0, v0], uvB: [u0, v1], uvC: [u1, v1], mat },
        { a, b: c, c: d, uvA: [u0, v0], uvB: [u1, v1], uvC: [u1, v0], mat },
      );
    }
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
  sideMatFn: (layerIdx: number, sideIdx: number) => AlpineTurbineMaterialId,
  botMat: AlpineTurbineMaterialId,
  topMat: AlpineTurbineMaterialId,
  creaseDeg = 36,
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

/** Emit a closed strut between two 3D points. */
function addStrut(
  acc: MeshAcc,
  a: Vec3,
  b: Vec3,
  rA: number,
  rB: number,
  sides: number,
  mat: AlpineTurbineMaterialId,
): void {
  const dir = sub3(b, a);
  if (Math.hypot(dir[0], dir[1], dir[2]) < 1e-4) return;
  const tangent = normalize3(dir[0], dir[1], dir[2]);
  const ref: Vec3 = Math.abs(tangent[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const rightRaw = cross3(tangent, ref);
  const right = normalize3(rightRaw[0], rightRaw[1], rightRaw[2]);
  const upRaw = cross3(right, tangent);
  const up = normalize3(upRaw[0], upRaw[1], upRaw[2]);

  const makeRing = (pos: Vec3, r: number): Vec3[] => {
    const ring: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * TAU;
      const ca = Math.cos(ang) * r;
      const sa = Math.sin(ang) * r;
      ring.push(
        pt(
          pos[0] + right[0] * ca + up[0] * sa,
          pos[1] + right[1] * ca + up[1] * sa,
          pos[2] + right[2] * ca + up[2] * sa,
        ),
      );
    }
    return ring;
  };
  addClosedLoft(acc, [makeRing(a, rA), makeRing(b, rB)], () => mat, mat, mat, 38);
}

/** Build the stepped anchored alpine stone pedestal (`r = 2.48 m`) with +z service access hatch. */
function addStonePedestalAndLatticeMast(acc: MeshAcc): void {
  // Heavy stepped octagonal alpine stone pedestal resting flush on y = 0.000 m (`~5.0 m` wide).
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    Math.PI / 24,
    [
      { y: 0.0, rx: 2.48, rz: 2.48 },
      { y: 0.52, rx: 2.38, rz: 2.38 },
      { y: 0.68, rx: 2.08, rz: 2.08 },
      { y: 1.75, rx: 1.78, rz: 1.78 },
      { y: 2.05, rx: 1.56, rz: 1.56 },
    ],
    (l) => (l === 1 || l === 3 ? ALPINE_TURBINE_MATERIAL.trim : ALPINE_TURBINE_MATERIAL.stone),
    ALPINE_TURBINE_MATERIAL.stone,
    ALPINE_TURBINE_MATERIAL.secondary,
    32,
  );

  // Projecting +z armored service hatch & approach step (`z = +1.5..+2.64 m`).
  addClosedLoft(
    acc,
    [
      [pt(-0.62, 0.0, 1.85), pt(0.62, 0.0, 1.85), pt(0.62, 0.0, 2.62), pt(-0.62, 0.0, 2.62)],
      [pt(-0.56, 0.34, 1.88), pt(0.56, 0.34, 1.88), pt(0.56, 0.34, 2.54), pt(-0.56, 0.34, 2.54)],
    ],
    () => ALPINE_TURBINE_MATERIAL.stone,
    ALPINE_TURBINE_MATERIAL.stone,
    ALPINE_TURBINE_MATERIAL.trim,
    24,
  );
  addClosedLoft(
    acc,
    [
      [pt(-0.48, 0.34, 1.65), pt(0.48, 0.34, 1.65), pt(0.48, 1.65, 1.65), pt(-0.48, 1.65, 1.65)],
      [pt(-0.42, 0.4, 2.22), pt(0.42, 0.4, 2.22), pt(0.42, 1.58, 2.04), pt(-0.42, 1.58, 2.04)],
    ],
    () => ALPINE_TURBINE_MATERIAL.metal,
    ALPINE_TURBINE_MATERIAL.metal,
    ALPINE_TURBINE_MATERIAL.glass,
    26,
  );

  // Tapered 4-leg structural metal lattice mast (`y = 1.95..4.65 m`) supporting the generator nacelle.
  const legDirs: readonly [number, number][] = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ];
  const rBot = 1.15;
  const rTop = 0.56;
  for (let k = 0; k < 4; k++) {
    const [dx, dz] = at(legDirs, k);
    const [nx, nz] = at(legDirs, (k + 1) % 4);
    const inv = Math.SQRT1_2;
    addStrut(
      acc,
      pt(dx * inv * rBot, 1.95, dz * inv * rBot),
      pt(dx * inv * rTop, 4.65, dz * inv * rTop),
      0.1,
      0.075,
      12,
      ALPINE_TURBINE_MATERIAL.metal,
    );
    // Diagonal lattice cross-bracing between neighboring mast legs (slight vertical offset at mid node).
    const rMid = (rBot + rTop) * 0.5;
    addStrut(
      acc,
      pt(dx * inv * rBot * 0.94, 2.15, dz * inv * rBot * 0.94),
      pt(nx * inv * rMid, 3.32, nz * inv * rMid),
      0.048,
      0.048,
      10,
      ALPINE_TURBINE_MATERIAL.metal,
    );
    addStrut(
      acc,
      pt(nx * inv * rMid, 3.4, nz * inv * rMid),
      pt(dx * inv * rTop * 1.06, 4.48, dz * inv * rTop * 1.06),
      0.048,
      0.048,
      10,
      ALPINE_TURBINE_MATERIAL.metal,
    );
  }

  // Generator housing cowling & central vertical tubular rotor shaft (`y = 4.2..12.4 m`).
  addStackedPolygon(
    acc,
    0,
    0,
    36,
    0,
    [
      { y: 4.18, rx: 0.72, rz: 0.72 },
      { y: 4.55, rx: 0.86, rz: 0.86 },
      { y: 5.15, rx: 0.78, rz: 0.78 },
      { y: 5.45, rx: 0.42, rz: 0.42 },
      { y: 11.2, rx: 0.28, rz: 0.28 },
      { y: 11.55, rx: 0.48, rz: 0.48 },
      { y: 12.15, rx: 0.24, rz: 0.24 },
    ],
    (l) => {
      if (l === 0) return ALPINE_TURBINE_MATERIAL.secondary;
      if (l === 1 || l === 4) return ALPINE_TURBINE_MATERIAL.primary;
      if (l === 5) return ALPINE_TURBINE_MATERIAL.accent;
      return ALPINE_TURBINE_MATERIAL.metal;
    },
    ALPINE_TURBINE_MATERIAL.metal,
    ALPINE_TURBINE_MATERIAL.trim,
    40,
  );
}

/** Build the 3 sweeping helical Darrieus vertical-axis turbine blades (`y = 4.7..11.3 m`) & spokes. */
function addHelicalDarrieusBlades(acc: MeshAcc): void {
  const bladeCount = 3;
  const steps = 48;
  const yStart = 4.75;
  const yEnd = 11.25;
  const twistTotalRad = (Math.PI * 2) / 3; // 120 deg graceful spiral per blade!

  for (let b = 0; b < bladeCount; b++) {
    const azBase = (b / bladeCount) * TAU;
    const rings: Vec3[][] = [];

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const y = yStart + (yEnd - yStart) * t;
      // Classic troposkien / Darrieus eggbeater radial curve bulging cleanly to r = 2.32 m!
      const bulge = Math.sin(t * Math.PI) ** 0.78;
      const r = 0.44 + 1.88 * bulge;
      const az = azBase + t * twistTotalRad;
      const ca = Math.cos(az);
      const sa = Math.sin(az);
      // Tangential direction along rotation (`-sa, +ca`) and outward radial (`ca, sa`).
      const tx = -sa;
      const tz = ca;

      const chord = 0.22 + 0.16 * bulge;
      const thick = 0.048 + 0.022 * bulge;
      // 10-point streamlined symmetric NACA airfoil cross-section around `(ca*r, y, sa*r)`.
      const profile: readonly [number, number][] = [
        [0.5 * chord, 0],
        [0.36 * chord, thick * 0.88],
        [0.14 * chord, thick],
        [-0.16 * chord, thick * 0.74],
        [-0.5 * chord, thick * 0.2],
        [-0.5 * chord, -thick * 0.2],
        [-0.16 * chord, -thick * 0.74],
        [0.14 * chord, -thick],
        [0.36 * chord, -thick * 0.88],
      ];
      rings.push(
        profile.map(([dt, dr]) => pt(ca * (r + dr) + tx * dt, y, sa * (r + dr) + tz * dt)),
      );
    }

    addClosedLoft(
      acc,
      rings,
      (ringIdx, segIdx) => {
        if (ringIdx <= 3 || ringIdx >= steps - 4) return ALPINE_TURBINE_MATERIAL.accent;
        if (segIdx === 0 || segIdx === 8) return ALPINE_TURBINE_MATERIAL.trim;
        if (segIdx >= 1 && segIdx <= 4) return ALPINE_TURBINE_MATERIAL.primary;
        return ALPINE_TURBINE_MATERIAL.secondary;
      },
      ALPINE_TURBINE_MATERIAL.metal,
      ALPINE_TURBINE_MATERIAL.metal,
      44,
    );

    // Paired radial streamlined metal spoke arms tying each helical blade at t = 0.28 and t = 0.72.
    for (const tSpoke of [0.28, 0.72]) {
      const yS = yStart + (yEnd - yStart) * tSpoke;
      const bulgeS = Math.sin(tSpoke * Math.PI) ** 0.78;
      const rS = 0.44 + 1.88 * bulgeS;
      const azS = azBase + tSpoke * twistTotalRad;
      addStrut(
        acc,
        pt(Math.cos(azS) * 0.24, yS, Math.sin(azS) * 0.24),
        pt(Math.cos(azS) * (rS - 0.03), yS, Math.sin(azS) * (rS - 0.03)),
        0.06,
        0.048,
        12,
        ALPINE_TURBINE_MATERIAL.metal,
      );
    }
  }
}

/** Build the upper anemometer ring, +z wind-vane arrow, and zenith faceted glass beacon (`y = 13.50 m`). */
function addAnemometerAndZenithBeacon(acc: MeshAcc): void {
  // Circumferential metal anemometer telemetry ring (`y = 11.95 m`, `r = 0.96 m`).
  addRevolvedRing(
    acc,
    36,
    0,
    [
      { r: 0.9, y: 11.92 },
      { r: 0.95, y: 11.89 },
      { r: 1.0, y: 11.92 },
      { r: 1.0, y: 11.98 },
      { r: 0.95, y: 12.01 },
      { r: 0.9, y: 11.98 },
    ],
    (s) => (s % 9 === 0 ? ALPINE_TURBINE_MATERIAL.accent : ALPINE_TURBINE_MATERIAL.metal),
    38,
  );
  // 4 anemometer cross-spokes & perimeter anemometer cups tying the ring to the upper shaft.
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * TAU;
    const cx = Math.cos(a) * 0.98;
    const cz = Math.sin(a) * 0.98;
    addStrut(
      acc,
      pt(Math.cos(a) * 0.22, 11.95, Math.sin(a) * 0.22),
      pt(Math.cos(a) * 0.92, 11.95, Math.sin(a) * 0.92),
      0.036,
      0.032,
      10,
      ALPINE_TURBINE_MATERIAL.metal,
    );
    addStackedPolygon(
      acc,
      cx,
      cz,
      12,
      0,
      [
        { y: 11.88, rx: 0.04, rz: 0.04 },
        { y: 12.08, rx: 0.09, rz: 0.09 },
        { y: 12.22, rx: 0.09, rz: 0.09 },
        { y: 12.28, rx: 0.04, rz: 0.04 },
      ],
      () => ALPINE_TURBINE_MATERIAL.accent,
      ALPINE_TURBINE_MATERIAL.metal,
      ALPINE_TURBINE_MATERIAL.trim,
      36,
    );
  }

  // Directional alpine wind-vane pointer aligned along +z (`z = -1.05..+1.35 m`, `y = 12.35 m`).
  addStrut(
    acc,
    pt(0, 12.35, -1.05),
    pt(0, 12.35, 1.35),
    0.038,
    0.025,
    12,
    ALPINE_TURBINE_MATERIAL.accent,
  );
  // Wind-vane vertical tail stabilizer fin at -z and arrowhead collar at +z.
  addClosedLoft(
    acc,
    [
      [
        pt(-0.025, 12.16, -1.06),
        pt(0.025, 12.16, -1.06),
        pt(0.025, 12.64, -1.06),
        pt(-0.025, 12.64, -1.06),
      ],
      [
        pt(-0.025, 12.28, -0.58),
        pt(0.025, 12.28, -0.58),
        pt(0.025, 12.48, -0.58),
        pt(-0.025, 12.48, -0.58),
      ],
    ],
    () => ALPINE_TURBINE_MATERIAL.accent,
    ALPINE_TURBINE_MATERIAL.accent,
    ALPINE_TURBINE_MATERIAL.accent,
    24,
  );

  // Zenith faceted glass aviation warning beacon & lightning finial reaching exact y = 13.50 m!
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 12.12, rx: 0.24, rz: 0.24 },
      { y: 12.48, rx: 0.34, rz: 0.34 },
      { y: 12.92, rx: 0.34, rz: 0.34 },
      { y: 13.08, rx: 0.4, rz: 0.4 },
      { y: 13.24, rx: 0.16, rz: 0.16 },
      { y: ALPINE_TURBINE_SIZE.heightM, rx: 0.03, rz: 0.03 },
    ],
    (l) => {
      if (l === 1) return ALPINE_TURBINE_MATERIAL.glass;
      if (l === 2 || l === 3) return ALPINE_TURBINE_MATERIAL.trim;
      if (l === 4) return ALPINE_TURBINE_MATERIAL.accent;
      return ALPINE_TURBINE_MATERIAL.metal;
    },
    ALPINE_TURBINE_MATERIAL.metal,
    ALPINE_TURBINE_MATERIAL.accent,
    38,
  );
}

/** Build the complete Highland Darrieus Wind-Vane & Weather Spire model `{ mesh, materials }`. */
export function buildAlpineTurbineModel(): AlpineTurbineModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addStonePedestalAndLatticeMast(acc);
  addHelicalDarrieusBlades(acc);
  addAnemometerAndZenithBeacon(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ALPINE_TURBINE_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildAlpineTurbine(): SourceMesh {
  return buildAlpineTurbineModel().mesh;
}

export default buildAlpineTurbineModel;
