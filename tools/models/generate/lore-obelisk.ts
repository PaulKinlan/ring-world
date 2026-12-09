// Procedural Ancient Hexagonal Lore Relay Obelisk generator (Concept Sweep Lens 2 #2).
//
// Architectural silhouette: a 4.4 m wide x 11.5 m tall tapered hexagonal Builder Lore Obelisk
// (`ModelKind = 'ruin'`) with:
//   - Three-tier stepped hexagonal plinth with chamfered ledges, recessed trim reveals, and
//     6-fold metal corner tie-down brackets (base sits flush at y = 0)
//   - Tapered 12-edge chamfered hexagonal monolith shaft (y = 1.56..8.75 m) with corner fluting
//   - Three recessed horizontal glyph collars inlaid with raised geometric Builder glyph tablets
//     (`accent` + `trim`) around all six faces
//   - Six-prong curved metallic emitter cradle holding a faceted hexagonal `glass` relay crystal
//   - Hovering tapered hexagonal metallic crown spire (`y = 9.95..11.5 m`) with accent telemetry
//     bands, thin vertical alignment vanes, and a faceted glass zenith finial.
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   6-fold symmetric in x and z, CCW outward triangles on closed 2-manifold solids.
//   No colour is stored; looks come from per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const LORE_OBELISK_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'glass',
];

/** Semantic material slot ids matching `LORE_OBELISK_MATERIALS`. */
export const LORE_OBELISK_MATERIAL = {
  /** Tapered hexagonal monolith shaft body. */
  primary: 0,
  /** Stepped hexagonal plinth masonry and recessed fluting. */
  secondary: 1,
  /** Carved Builder glyph tablets and crown telemetry inlays. */
  accent: 2,
  /** Corner tie-down brackets, emitter prongs, and floating crown spire. */
  metal: 3,
  /** Stepped shadow reveals, glyph collar channels, and alignment vanes. */
  trim: 4,
  /** Central relay crystal and zenith finial tip. */
  glass: 5,
} as const;

export type LoreObeliskMaterialId =
  (typeof LORE_OBELISK_MATERIAL)[keyof typeof LORE_OBELISK_MATERIAL];

/** Nominal bounding dimensions of the Lore Relay Obelisk (metres). */
export const LORE_OBELISK_SIZE = {
  widthM: 4.4,
  heightM: 11.5,
  depthM: 3.81,
  crownGapYM: 0.35,
} as const;

export interface LoreObeliskModel {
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
  readonly mat: LoreObeliskMaterialId;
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
  creaseDeg = 32,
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: LoreObeliskMaterialId): number => {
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
    const va = emitVertex(t.a, ti, t.uvA, t.mat);
    const vb = emitVertex(t.b, ti, t.uvB, t.mat);
    const vc = emitVertex(t.c, ti, t.uvC, t.mat);
    acc.indices.push(va, vb, vc);
  }
}

/** Emits a closed lofted solid with per-segment & per-face material assignment and centroid caps. */
function addLoft(
  acc: MeshAcc,
  rings: readonly (readonly Vec3[])[],
  matFn: (segIdx: number, faceIdx: number) => LoreObeliskMaterialId,
  capStartMat: LoreObeliskMaterialId,
  capEndMat: LoreObeliskMaterialId,
  creaseDeg = 28,
): void {
  const ringCount = rings.length;
  const n = at(rings, 0).length;
  const pts: Vec3[] = [];
  for (const r of rings) {
    for (const p of r) pts.push(p);
  }

  const centroid = (r: readonly Vec3[]): Vec3 => {
    let x = 0;
    let y = 0;
    let z = 0;
    for (const p of r) {
      x += p[0];
      y += p[1];
      z += p[2];
    }
    return pt(x / r.length, y / r.length, z / r.length);
  };
  const startCenter = pts.length;
  pts.push(centroid(at(rings, 0)));
  const endCenter = pts.length;
  pts.push(centroid(at(rings, ringCount - 1)));

  const tris: TriSpec[] = [];
  const invSeg = 1 / Math.max(1, ringCount - 1);
  const invN = 1 / n;

  for (let s = 0; s < ringCount - 1; s++) {
    const v0 = s * invSeg;
    const v1 = (s + 1) * invSeg;
    const r0 = s * n;
    const r1 = (s + 1) * n;
    for (let i = 0; i < n; i++) {
      const iNext = (i + 1) % n;
      const u0 = i * invN;
      const u1 = (i + 1) * invN;
      const mat = matFn(s, i);
      const a = r0 + i;
      const b = r0 + iNext;
      const c = r1 + iNext;
      const d = r1 + i;
      tris.push(
        { a, b, c, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat },
        { a, b: c, c: d, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat },
      );
    }
  }

  for (let i = 0; i < n; i++) {
    const iNext = (i + 1) % n;
    const a0 = (i / n) * TAU;
    const a1 = ((i + 1) / n) * TAU;
    tris.push({
      a: startCenter,
      b: iNext,
      c: i,
      uvA: [0.5, 0.5],
      uvB: [0.5 + 0.5 * Math.cos(a1), 0.5 + 0.5 * Math.sin(a1)],
      uvC: [0.5 + 0.5 * Math.cos(a0), 0.5 + 0.5 * Math.sin(a0)],
      mat: capStartMat,
    });
  }

  const lastBase = (ringCount - 1) * n;
  for (let i = 0; i < n; i++) {
    const iNext = (i + 1) % n;
    const a0 = (i / n) * TAU;
    const a1 = ((i + 1) / n) * TAU;
    tris.push({
      a: endCenter,
      b: lastBase + i,
      c: lastBase + iNext,
      uvA: [0.5, 0.5],
      uvB: [0.5 + 0.5 * Math.cos(a0), 0.5 + 0.5 * Math.sin(a0)],
      uvC: [0.5 + 0.5 * Math.cos(a1), 0.5 + 0.5 * Math.sin(a1)],
      mat: capEndMat,
    });
  }

  emitClosedSolid(acc, pts, tris, creaseDeg);
}

/** Emits a closed N-sided pyramid/cone spire from `yBase` to apex `(0, yApex, 0)`. */
function addApexSpire(
  acc: MeshAcc,
  baseRing: readonly Vec3[],
  apex: Vec3,
  sideMat: LoreObeliskMaterialId,
  baseMat: LoreObeliskMaterialId,
  creaseDeg = 24,
): void {
  const n = baseRing.length;
  const pts: Vec3[] = [...baseRing];
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of baseRing) {
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  const baseCenter = pts.length;
  pts.push(pt(cx / n, cy / n, cz / n));
  const apexIdx = pts.length;
  pts.push(apex);

  const tris: TriSpec[] = [];
  for (let i = 0; i < n; i++) {
    const iNext = (i + 1) % n;
    const u0 = i / n;
    const u1 = (i + 1) / n;
    tris.push({
      a: i,
      b: iNext,
      c: apexIdx,
      uvA: [u0, 0],
      uvB: [u1, 0],
      uvC: [0.5 * (u0 + u1), 1],
      mat: sideMat,
    });
    const a0 = (i / n) * TAU;
    const a1 = ((i + 1) / n) * TAU;
    tris.push({
      a: baseCenter,
      b: iNext,
      c: i,
      uvA: [0.5, 0.5],
      uvB: [0.5 + 0.5 * Math.cos(a1), 0.5 + 0.5 * Math.sin(a1)],
      uvC: [0.5 + 0.5 * Math.cos(a0), 0.5 + 0.5 * Math.sin(a0)],
      mat: baseMat,
    });
  }
  emitClosedSolid(acc, pts, tris, creaseDeg);
}

/** Emits an oriented closed box centred at `(cx, cy, cz)` rotated by `rotY` and optional tilt `rotX`. */
function addOrientedBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  mat: LoreObeliskMaterialId,
  rotY: number,
  tiltRadial = 0,
): void {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const ct = Math.cos(tiltRadial);
  const st = Math.sin(tiltRadial);
  const cyR = Math.cos(rotY);
  const syR = Math.sin(rotY);

  const xform = (lx: number, ly: number, lz: number): Vec3 => {
    // Tilt in the local radial-vertical (X-Y) plane, then rotate around Y to the hex spoke.
    const rx = lx * ct - ly * st;
    const ry = lx * st + ly * ct;
    const wx = rx * cyR - lz * syR;
    const wz = rx * syR + lz * cyR;
    return pt(cx + wx, cy + ry, cz + wz);
  };

  const r0: Vec3[] = [
    xform(-hx, -hy, -hz),
    xform(hx, -hy, -hz),
    xform(hx, -hy, hz),
    xform(-hx, -hy, hz),
  ];
  const r1: Vec3[] = [
    xform(-hx, hy, -hz),
    xform(hx, hy, -hz),
    xform(hx, hy, hz),
    xform(-hx, hy, hz),
  ];
  addLoft(acc, [r0, r1], () => mat, mat, mat, 20);
}

/** Regular hexagon ring in XZ with outer circumradius `r` at height `y`. */
function hexRing(y: number, r: number, phase = 0): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < 6; i++) {
    const a = phase + (i / 6) * TAU;
    out.push(pt(Math.cos(a) * r, y, Math.sin(a) * r));
  }
  return out;
}

/**
 * 24-vertex multi-beveled hexagon ring in XZ: 6 wide main faces separated by triple-beveled
 * fluted corner mouldings so close-up silhouettes catch crisp specular edge highlights.
 */
function chamferHexRing(y: number, r: number, chamferRad = 0.085): Vec3[] {
  const out: Vec3[] = [];
  const inner = chamferRad * 0.42;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    const angles = [a - chamferRad, a - inner, a + inner, a + chamferRad] as const;
    const rads = [r, r * 0.992, r * 0.992, r] as const;
    for (let k = 0; k < 4; k++) {
      const ang = at(angles, k);
      const rk = at(rads, k);
      out.push(pt(Math.cos(ang) * rk, y, Math.sin(ang) * rk));
    }
  }
  return out;
}

/** Builds the 3-tier stepped hexagonal plinth (y = 0..1.56 m) + 6 metal corner tie-down brackets. */
function buildSteppedPlinth(acc: MeshAcc): void {
  const M = LORE_OBELISK_MATERIAL;
  // Continuous stepped 24-edge chamfered hexagonal plinth sitting flush on y = 0.
  const spec: readonly [number, number][] = [
    [0.0, 2.2],
    [0.22, 2.18],
    [0.44, 2.14],
    [0.54, 1.94],
    [0.64, 1.88],
    [0.84, 1.86],
    [1.04, 1.82],
    [1.14, 1.56],
    [1.24, 1.5],
    [1.4, 1.44],
    [1.56, 1.38],
  ];
  const segMats: readonly LoreObeliskMaterialId[] = [
    M.secondary,
    M.secondary,
    M.trim,
    M.trim,
    M.secondary,
    M.secondary,
    M.trim,
    M.trim,
    M.secondary,
    M.secondary,
  ];
  const rings = spec.map(([y, r]) => chamferHexRing(y, r, 0.07));
  addLoft(
    acc,
    rings,
    (s, f) => {
      const base = at(segMats, s);
      // Corner triple-bevel faces (mod 4 < 3) get subtle trim/secondary contrast.
      return f % 4 < 3 && base === M.secondary ? M.trim : base;
    },
    M.trim,
    M.secondary,
    24,
  );

  // Six heavy metal corner tie-down brackets + decorative hex step plaques anchoring the plinth tiers.
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const r = 1.62;
    addOrientedBox(acc, ca * r, 0.88, sa * r, 0.44, 0.96, 0.24, M.metal, a, -0.34);
    addOrientedBox(acc, ca * 1.98, 0.34, sa * 1.98, 0.26, 0.42, 0.28, M.trim, a, -0.15);
    addOrientedBox(acc, ca * 1.32, 1.44, sa * 1.32, 0.24, 0.16, 0.22, M.accent, a, -0.2);
  }
}

/** Builds the tapered chamfered hexagonal monolith shaft (y = 1.58..8.75 m) & 3 carved glyph bands. */
function buildMonolithShaft(acc: MeshAcc): void {
  const M = LORE_OBELISK_MATERIAL;
  // Tapered radius helper from y = 1.58 m (r = 1.08 m) to y = 8.75 m (r = 0.56 m).
  const shaftR = (y: number): number => {
    const t = clamp01((y - 1.58) / (8.75 - 1.58));
    return 1.08 + (0.56 - 1.08) * t;
  };

  // Shaft rings with three recessed horizontal glyph collar channels at y = 3.2, 5.2, 7.2 m
  // and intermediate bevel mouldings so LOD 0 has rich faceted architectural relief.
  const profile: readonly [number, number, LoreObeliskMaterialId][] = [
    [1.58, 1.14, M.trim],
    [1.7, 1.11, M.trim],
    [1.82, shaftR(1.82), M.primary],
    [2.35, shaftR(2.35), M.primary],
    [2.88, shaftR(2.88) + 0.025, M.trim],
    [2.94, shaftR(2.94), M.trim],
    [3.0, shaftR(3.0) - 0.06, M.trim],
    [3.42, shaftR(3.42) - 0.06, M.trim],
    [3.48, shaftR(3.48), M.trim],
    [3.54, shaftR(3.54) + 0.025, M.primary],
    [4.22, shaftR(4.22), M.primary],
    [4.88, shaftR(4.88) + 0.025, M.trim],
    [4.94, shaftR(4.94), M.trim],
    [5.0, shaftR(5.0) - 0.06, M.trim],
    [5.42, shaftR(5.42) - 0.06, M.trim],
    [5.48, shaftR(5.48), M.trim],
    [5.54, shaftR(5.54) + 0.025, M.primary],
    [6.22, shaftR(6.22), M.primary],
    [6.88, shaftR(6.88) + 0.025, M.trim],
    [6.94, shaftR(6.94), M.trim],
    [7.0, shaftR(7.0) - 0.06, M.trim],
    [7.42, shaftR(7.42) - 0.06, M.trim],
    [7.48, shaftR(7.48), M.trim],
    [7.54, shaftR(7.54) + 0.025, M.primary],
    [8.08, shaftR(8.08), M.primary],
    [8.48, shaftR(8.48), M.trim],
    [8.64, 0.64, M.metal],
    [8.75, 0.62, M.metal],
  ];

  const rings = profile.map(([y, r]) => chamferHexRing(y, r, 0.095));
  addLoft(
    acc,
    rings,
    (s, f) => {
      const m = at(profile, s)[2];
      // Fluted secondary chamfers along the six vertical hex corners of the main shaft.
      if (m === M.primary && f % 4 < 3) return M.secondary;
      return m;
    },
    M.trim,
    M.metal,
    24,
  );

  // Carved geometric Builder glyph tablets (accent inlays) seated inside all 3 recessed collars
  // on all 6 faces, plus a vertical spine glyph strip on each face between bands.
  const bandYs = [3.21, 5.21, 7.21] as const;
  for (let b = 0; b < bandYs.length; b++) {
    const by = at(bandYs, b);
    const apothem = (shaftR(by) - 0.03) * Math.cos(Math.PI / 6);
    const faceW = shaftR(by) * 0.72;
    for (let i = 0; i < 6; i++) {
      // Midpoint normal of hex face `i` lies halfway between corner `i` and `i+1`.
      const a = ((i + 0.5) / 6) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // Main horizontal accent glyph bar.
      addOrientedBox(acc, ca * apothem, by, sa * apothem, 0.08, 0.14, faceW * 0.78, M.accent, a);
      // Flanking accent pips and vertical rune bars (alternating per face & band for visual script).
      const pipDir = (i + b) % 2 === 0 ? 1 : -1;
      const tx = -sa;
      const tz = ca;
      for (const sgn of [-1, 1] as const) {
        const off = sgn * faceW * 0.24;
        addOrientedBox(
          acc,
          ca * (apothem + 0.01) + tx * off,
          by + pipDir * 0.12,
          sa * (apothem + 0.01) + tz * off,
          0.07,
          0.08,
          faceW * 0.22,
          M.accent,
          a,
        );
        addOrientedBox(
          acc,
          ca * (apothem + 0.015) + tx * (sgn * faceW * 0.34),
          by - pipDir * 0.09,
          sa * (apothem + 0.015) + tz * (sgn * faceW * 0.34),
          0.06,
          0.11,
          faceW * 0.08,
          M.metal,
          a,
        );
      }
    }
  }

  // Vertical recessed metal spine conduit bars along all 6 primary faces (y = 2.0..8.3 m).
  for (let i = 0; i < 6; i++) {
    const a = ((i + 0.5) / 6) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (const [y0, y1] of [
      [2.05, 2.75],
      [3.75, 4.75],
      [5.75, 6.75],
      [7.72, 8.32],
    ] as const) {
      const ym = 0.5 * (y0 + y1);
      const rMid = shaftR(ym) * Math.cos(Math.PI / 6) + 0.015;
      addOrientedBox(acc, ca * rMid, ym, sa * rMid, 0.06, y1 - y0, 0.12, M.metal, a, -0.072);
    }
  }
}

/** Builds the 6-prong metallic emitter collar, central glass relay crystal, and hovering crown spire. */
function buildEmitterAndFloatingCrown(acc: MeshAcc): void {
  const M = LORE_OBELISK_MATERIAL;

  // 1. Six upward-curving metallic emitter prongs around the shoulder collar (y = 8.65..9.95 m).
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addOrientedBox(acc, ca * 0.64, 9.08, sa * 0.64, 0.16, 0.72, 0.14, M.metal, a, -0.26);
    addOrientedBox(acc, ca * 0.62, 9.64, sa * 0.62, 0.12, 0.54, 0.11, M.metal, a, 0.28);
    addOrientedBox(acc, ca * 0.54, 9.88, sa * 0.54, 0.08, 0.14, 0.09, M.accent, a, 0.28);
  }

  // 2. Central faceted hexagonal glass relay crystal seated cleanly inside the emitter cradle.
  const crystalRings: Vec3[][] = [
    hexRing(8.8, 0.18, Math.PI / 6),
    hexRing(9.18, 0.36, Math.PI / 6),
    hexRing(9.58, 0.22, Math.PI / 6),
  ];
  addLoft(acc, crystalRings, () => M.glass, M.metal, M.glass, 24);

  // 3. Floating tapered hexagonal metallic crown spire hovering cleanly above the cradle
  //    (clear air gap y = 9.58..9.95 m -> 0.37 m levitation gap; spire peaks at y = 11.50 m).
  const crownBase = hexRing(9.95, 0.08);
  const crownShoulder = hexRing(10.22, 0.44);
  const crownBandLo = hexRing(10.52, 0.36);
  const crownBandHi = hexRing(10.74, 0.3);
  const crownNeck = hexRing(11.12, 0.16);
  addLoft(
    acc,
    [crownBase, crownShoulder, crownBandLo, crownBandHi, crownNeck],
    (s) => (s === 2 ? M.accent : s === 0 ? M.trim : M.metal),
    M.trim,
    M.metal,
    24,
  );

  // Faceted glass zenith apex peaking precisely at y = 11.50 m.
  addApexSpire(acc, hexRing(11.14, 0.145), pt(0, 11.5, 0), M.glass, M.metal, 22);

  // Three thin vertical trim alignment vanes orbiting the floating crown waist.
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + Math.PI / 6;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addOrientedBox(acc, ca * 0.52, 10.48, sa * 0.52, 0.08, 0.72, 0.06, M.trim, a, 0.14);
  }
}

/** Builds the Lore Relay Obelisk mesh and its per-model material names. Deterministic. */
export function buildLoreObeliskModel(): LoreObeliskModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };
  buildSteppedPlinth(acc);
  buildMonolithShaft(acc);
  buildEmitterAndFloatingCrown(acc);
  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: LORE_OBELISK_MATERIALS,
  };
}

/** Builds the Lore Relay Obelisk source mesh alone. */
export function buildLoreObelisk(): SourceMesh {
  return buildLoreObeliskModel().mesh;
}

export default buildLoreObeliskModel;
