// Procedural Gerard K. O'Neill Geodesic Agricultural Terrarium Dome generator (`ModelKind = 'station'`).
//
// Architectural silhouette: a 14.0 m wide x 9.5 m tall x 14.0 m deep O'Neill Cylinder geodesic
// agricultural conservatory dome (`ModelKind = 'station'`):
//   - Stepped dodecagonal stone/metal terrace foundation plinth resting flush on y = 0 with
//     raised perimeter irrigation channel and stepped planter beds
//   - Twin entry airlock vestibules along +/-z (primary arrival portico extending to z = +7.0 m
//     with +z boarding apron and accent beacon collar, rear service airlock at -z)
//   - 12 curved structural meridian ribs + 3 circumferential metal ring purlins framing a
//     faceted glass geodesic conservatory dome shell (with primary/secondary opaque sun-louver
//     lower panels and crystal-clear upper glass bays)
//   - Crown skylight ventilator lantern & internal concentric hydroponic terrace rings surrounding
//     a central light-well spire rising cleanly to y = 9.50 m
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   primary entrance vestibule facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names
//   and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const TERRARIUM_DOME_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `TERRARIUM_DOME_MATERIALS`. */
export const TERRARIUM_DOME_MATERIAL = {
  /** Airlock vestibule shells, lower sun-shield dome skirt, and crown hood. */
  primary: 0,
  /** Inner conservatory lining, planter retaining walls, and recessed bulkhead panels. */
  secondary: 1,
  /** Arrival airlock telemetry stripes, beacon collar bands, and spire rings. */
  accent: 2,
  /** Geodesic meridian arch ribs, ring purlins, tension struts, and lantern cage. */
  metal: 3,
  /** Terrace stair treads, mullion moldings, airlock door bezels, and cap rails. */
  trim: 4,
  /** Stepped foundation plinth, perimeter buttress piers, and terraced garden beds. */
  stone: 5,
  /** Faceted geodesic conservatory glazing panels, skylight lantern, and light-well crystal. */
  glass: 6,
} as const;

export type TerrariumDomeMaterialId =
  (typeof TERRARIUM_DOME_MATERIAL)[keyof typeof TERRARIUM_DOME_MATERIAL];

/** Nominal bounding dimensions of the Geodesic Terrarium Dome (metres). */
export const TERRARIUM_DOME_SIZE = {
  widthM: 14.0,
  heightM: 9.5,
  depthM: 14.0,
  domeRadiusM: 6.2,
} as const;

export interface TerrariumDomeModel {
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
  readonly mat: TerrariumDomeMaterialId;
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

function emitClosedSolid(
  acc: MeshAcc,
  pts: readonly Vec3[],
  tris: readonly TriSpec[],
  creaseDeg = 36,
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: TerrariumDomeMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => TerrariumDomeMaterialId,
  capStartMat: TerrariumDomeMaterialId,
  capEndMat: TerrariumDomeMaterialId,
  creaseDeg = 36,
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

/** Emit a closed cyclic ring/torus loft whose profile loops smoothly around the Y axis. */
function addRevolvedRing(
  acc: MeshAcc,
  sectors: number,
  phaseRad: number,
  profile: readonly { r: number; y: number }[],
  matFn: (sectorIdx: number, profIdx: number) => TerrariumDomeMaterialId,
  creaseDeg = 34,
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

/** Emit a stacked polygonal prism (vertical loft with closed bottom and top caps). */
function addStackedPolygon(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  phaseRad: number,
  layers: readonly { y: number; rx: number; rz: number }[],
  sideMatFn: (layerIdx: number, sideIdx: number) => TerrariumDomeMaterialId,
  botMat: TerrariumDomeMaterialId,
  topMat: TerrariumDomeMaterialId,
  creaseDeg = 32,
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

/** Emit a closed swept beam along a 3D spine. */
function addSweptBeam(
  acc: MeshAcc,
  spine: readonly { pos: Vec3; rx: number; ry: number }[],
  sides: number,
  matFn: (ringIdx: number, segIdx: number) => TerrariumDomeMaterialId,
  capMat: TerrariumDomeMaterialId,
  phaseRad = 0,
  creaseDeg = 36,
): void {
  if (spine.length < 2) return;
  const rings: Vec3[][] = [];
  let prevUp: Vec3 = [0, 1, 0];
  for (let i = 0; i < spine.length; i++) {
    const cur = at(spine, i);
    const pPrev = at(spine, Math.max(0, i - 1)).pos;
    const pNext = at(spine, Math.min(spine.length - 1, i + 1)).pos;
    const tangent = normalize3(pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2]);
    let ref: Vec3 = prevUp;
    if (Math.abs(tangent[0] * ref[0] + tangent[1] * ref[1] + tangent[2] * ref[2]) > 0.94) {
      ref = Math.abs(tangent[0]) < 0.8 ? [1, 0, 0] : [0, 0, 1];
    }
    const rightRaw = cross3(tangent, ref);
    const right = normalize3(rightRaw[0], rightRaw[1], rightRaw[2]);
    const upRaw = cross3(right, tangent);
    const up = normalize3(upRaw[0], upRaw[1], upRaw[2]);
    prevUp = up;

    const ring: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const a = phaseRad + (s / sides) * TAU;
      const ca = Math.cos(a) * cur.rx;
      const sa = Math.sin(a) * cur.ry;
      ring.push(
        pt(
          cur.pos[0] + right[0] * ca + up[0] * sa,
          cur.pos[1] + right[1] * ca + up[1] * sa,
          cur.pos[2] + right[2] * ca + up[2] * sa,
        ),
      );
    }
    rings.push(ring);
  }
  addClosedLoft(acc, rings, matFn, capMat, capMat, creaseDeg);
}

/** Build the stepped dodecagonal stone/metal terrace plinth resting flush on y = 0. */
function addTerracePlinth(acc: MeshAcc): void {
  // Outer stone terrace foundation reaching r = 7.00 m (14.0 m diameter!).
  addStackedPolygon(
    acc,
    0,
    0,
    12,
    Math.PI / 12,
    [
      { y: 0.0, rx: 7.0, rz: 7.0 },
      { y: 0.34, rx: 6.88, rz: 6.88 },
      { y: 0.44, rx: 6.62, rz: 6.62 },
    ],
    (l) => (l === 1 ? TERRARIUM_DOME_MATERIAL.trim : TERRARIUM_DOME_MATERIAL.stone),
    TERRARIUM_DOME_MATERIAL.stone,
    TERRARIUM_DOME_MATERIAL.stone,
    28,
  );

  // Upper metal-rimmed conservatory curb ring (y = 0.42..1.04 m).
  addStackedPolygon(
    acc,
    0,
    0,
    12,
    Math.PI / 12,
    [
      { y: 0.42, rx: 6.42, rz: 6.42 },
      { y: 0.92, rx: 6.32, rz: 6.32 },
      { y: 1.06, rx: 6.12, rz: 6.12 },
    ],
    (l) => (l === 0 ? TERRARIUM_DOME_MATERIAL.stone : TERRARIUM_DOME_MATERIAL.metal),
    TERRARIUM_DOME_MATERIAL.stone,
    TERRARIUM_DOME_MATERIAL.secondary,
    30,
  );

  // 12 radial structural buttress piers anchoring the 12 meridian ribs into the plinth.
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU + Math.PI / 12;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const rCenter = 6.36;
    const px = ca * rCenter;
    const pz = sa * rCenter;
    const tx = -sa;
    const tz = ca;
    const hw0 = 0.24;
    const hd0 = 0.44;
    const hw1 = 0.16;
    const hd1 = 0.26;
    const makeRect = (y: number, hw: number, hd: number, rShift: number): Vec3[] => {
      const cx = px + ca * rShift;
      const cz = pz + sa * rShift;
      return [
        pt(cx - tx * hw - ca * hd, y, cz - tz * hw - sa * hd),
        pt(cx + tx * hw - ca * hd, y, cz + tz * hw - sa * hd),
        pt(cx + tx * hw + ca * hd, y, cz + tz * hw + sa * hd),
        pt(cx - tx * hw + ca * hd, y, cz - tz * hw + sa * hd),
      ];
    };
    addClosedLoft(
      acc,
      [makeRect(0.0, hw0, hd0, 0.08), makeRect(1.28, hw1, hd1, -0.06)],
      () => TERRARIUM_DOME_MATERIAL.metal,
      TERRARIUM_DOME_MATERIAL.stone,
      TERRARIUM_DOME_MATERIAL.trim,
      26,
    );
  }
}

/**
 * Evaluate the geodesic dome curve (slightly pointed O'Neill conservatory ogive)
 * at elevation fraction `t` in `[0, 1]`.
 */
function evalDomeProfile(t: number): { r: number; y: number } {
  const phi = t * Math.PI * 0.46; // 0 at springline (y = 1.02 m), ~82.8 deg at skylight collar
  const r = TERRARIUM_DOME_SIZE.domeRadiusM * Math.cos(phi);
  const y = 1.02 + 6.96 * Math.sin(phi) ** 0.92;
  return { r, y };
}

/** Build the faceted geodesic glass dome shell, 12 meridian arch ribs, and 3 ring purlins. */
function addGeodesicCanopy(acc: MeshAcc): void {
  const sectors = 12;
  const phase = Math.PI / 12;

  // Faceted conservatory dome shell: 6 distinct closed thick shell bands (lower opaque sun-skirt
  // + 5 faceted glass geodesic tiers) so every window bay has crisp architectural bevels.
  const bands = 6;
  for (let b = 0; b < bands; b++) {
    const t0 = b / bands + 0.008;
    const t1 = (b + 1) / bands - 0.008;
    const p0 = evalDomeProfile(t0);
    const p1 = evalDomeProfile(t1);
    const thick = b === 0 ? 0.14 : 0.075;
    const isSkirt = b === 0;
    const outerMat = isSkirt ? TERRARIUM_DOME_MATERIAL.primary : TERRARIUM_DOME_MATERIAL.glass;
    const innerMat = isSkirt ? TERRARIUM_DOME_MATERIAL.secondary : TERRARIUM_DOME_MATERIAL.glass;

    // Slight radial normal offset for each closed shell band.
    const dr = p1.r - p0.r;
    const dy = p1.y - p0.y;
    const dl = Math.hypot(dr, dy);
    const nr = dy / dl;
    const ny = -dr / dl;

    addRevolvedRing(
      acc,
      sectors,
      phase,
      [
        { r: p0.r - nr * thick * 0.5, y: p0.y - ny * thick * 0.5 },
        { r: p1.r - nr * thick * 0.5, y: p1.y - ny * thick * 0.5 },
        { r: p1.r + nr * thick * 0.5, y: p1.y + ny * thick * 0.5 },
        { r: p0.r + nr * thick * 0.5, y: p0.y + ny * thick * 0.5 },
      ],
      (_sec, profIdx) => {
        if (profIdx === 2) return outerMat;
        if (profIdx === 0) return innerMat;
        return TERRARIUM_DOME_MATERIAL.trim;
      },
      24,
    );
  }

  // 12 sweeping curved meridian structural ribs framing every vertical facet seam.
  for (let k = 0; k < sectors; k++) {
    const a = phase + (k / sectors) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const spine: { pos: Vec3; rx: number; ry: number }[] = [];
    const steps = 20;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const p = evalDomeProfile(t);
      const scale = 1 - 0.35 * t;
      spine.push({
        pos: pt(ca * (p.r + 0.06), p.y + 0.04, sa * (p.r + 0.06)),
        rx: 0.1 * scale,
        ry: 0.14 * scale,
      });
    }
    addSweptBeam(
      acc,
      spine,
      8,
      (_r, s) => (s % 2 === 0 ? TERRARIUM_DOME_MATERIAL.metal : TERRARIUM_DOME_MATERIAL.trim),
      TERRARIUM_DOME_MATERIAL.metal,
      0,
      32,
    );
  }

  // 5 circumferential horizontal geodesic ring purlins + tension bracing rings.
  for (const tRing of [0.167, 0.333, 0.5, 0.667, 0.833]) {
    const p = evalDomeProfile(tRing);
    const r = p.r + 0.065;
    const y = p.y;
    const hw = 0.085;
    const hh = 0.075;
    addRevolvedRing(
      acc,
      sectors * 2,
      phase,
      [
        { r: r - hw, y: y - hh },
        { r: r + hw, y: y - hh * 0.7 },
        { r: r + hw, y: y + hh * 0.7 },
        { r: r - hw, y: y + hh },
      ],
      () => (tRing > 0.8 ? TERRARIUM_DOME_MATERIAL.accent : TERRARIUM_DOME_MATERIAL.metal),
      30,
    );
  }
}

/** Build twin entry airlock vestibules along +/-z (primary arrival portico facing +z!). */
function addAirlockVestibules(acc: MeshAcc): void {
  for (const dir of [-1, 1] as const) {
    const isFront = dir === 1;
    // Primary +z vestibule extends slightly further (+6.98 m) with broader arrival frame.
    const zIn = dir * 5.05;
    const zMid = dir * (isFront ? 6.45 : 6.18);
    const zOut = dir * (isFront ? 6.96 : 6.65);

    const makePortalRing = (z: number, hw: number, hSide: number, hPeak: number): Vec3[] => [
      pt(-hw, 0.0, z),
      pt(hw, 0.0, z),
      pt(hw, hSide, z),
      pt(hw * 0.55, hPeak, z),
      pt(-hw * 0.55, hPeak, z),
      pt(-hw, hSide, z),
    ];

    // Main outer airlock barrel shell resting cleanly on y = 0.
    addClosedLoft(
      acc,
      [
        makePortalRing(zIn, 1.85, 2.35, 3.15),
        makePortalRing(zMid, isFront ? 1.72 : 1.56, 2.22, 2.96),
        makePortalRing(zOut, isFront ? 1.48 : 1.36, 1.98, 2.66),
      ],
      (r, s) => {
        if (r === 1 && (s === 2 || s === 3 || s === 4)) {
          return isFront ? TERRARIUM_DOME_MATERIAL.accent : TERRARIUM_DOME_MATERIAL.trim;
        }
        return s === 0 ? TERRARIUM_DOME_MATERIAL.stone : TERRARIUM_DOME_MATERIAL.primary;
      },
      TERRARIUM_DOME_MATERIAL.secondary,
      TERRARIUM_DOME_MATERIAL.trim,
      30,
    );

    // Recessed glass airlock viewport & metal pressure-door frame on outer face.
    const zDoor0 = zOut + dir * 0.015;
    const zDoor1 = zOut + dir * 0.055;
    addClosedLoft(
      acc,
      [
        [
          pt(-0.82, 0.42, zDoor0),
          pt(0.82, 0.42, zDoor0),
          pt(0.82, 2.15, zDoor0),
          pt(-0.82, 2.15, zDoor0),
        ],
        [
          pt(-0.74, 0.48, zDoor1),
          pt(0.74, 0.48, zDoor1),
          pt(0.74, 2.08, zDoor1),
          pt(-0.74, 2.08, zDoor1),
        ],
      ],
      () => TERRARIUM_DOME_MATERIAL.metal,
      TERRARIUM_DOME_MATERIAL.metal,
      TERRARIUM_DOME_MATERIAL.glass,
      24,
    );

    // Flanked arrival beacon bollards on the primary +z entrance apron.
    if (isFront) {
      for (const side of [-1, 1] as const) {
        addStackedPolygon(
          acc,
          side * 1.95,
          6.62,
          8,
          0,
          [
            { y: 0.0, rx: 0.24, rz: 0.24 },
            { y: 0.72, rx: 0.17, rz: 0.17 },
            { y: 1.08, rx: 0.18, rz: 0.18 },
            { y: 1.32, rx: 0.1, rz: 0.1 },
          ],
          (l) =>
            l === 1
              ? TERRARIUM_DOME_MATERIAL.accent
              : l === 2
                ? TERRARIUM_DOME_MATERIAL.glass
                : TERRARIUM_DOME_MATERIAL.metal,
          TERRARIUM_DOME_MATERIAL.stone,
          TERRARIUM_DOME_MATERIAL.trim,
          34,
        );
      }
    }
  }
}

/** Build internal concentric hydroponic planter rings, central light-well spire, and crown lantern (`y = 9.50 m`). */
function addInteriorAndLightWellSpire(acc: MeshAcc): void {
  // Concentric terraced hydroponic planter rings inside the conservatory floor (`y = 1.04..1.72 m`).
  addRevolvedRing(
    acc,
    16,
    0,
    [
      { r: 3.1, y: 1.04 },
      { r: 4.55, y: 1.04 },
      { r: 4.45, y: 1.56 },
      { r: 3.22, y: 1.56 },
    ],
    (_s, p) => (p === 2 ? TERRARIUM_DOME_MATERIAL.secondary : TERRARIUM_DOME_MATERIAL.stone),
    28,
  );
  addRevolvedRing(
    acc,
    16,
    0,
    [
      { r: 1.55, y: 1.04 },
      { r: 2.55, y: 1.04 },
      { r: 2.45, y: 1.88 },
      { r: 1.65, y: 1.88 },
    ],
    (_s, p) => (p === 2 ? TERRARIUM_DOME_MATERIAL.trim : TERRARIUM_DOME_MATERIAL.stone),
    28,
  );

  // Central light-well collector spire rising from the conservatory floor through the skylight
  // cupola up to the exact y = 9.50 m crown finial.
  addStackedPolygon(
    acc,
    0,
    0,
    12,
    0,
    [
      { y: 1.04, rx: 1.25, rz: 1.25 },
      { y: 2.15, rx: 0.92, rz: 0.92 },
      { y: 4.6, rx: 0.56, rz: 0.56 },
      { y: 6.8, rx: 0.44, rz: 0.44 },
      { y: 7.75, rx: 1.48, rz: 1.48 },
      { y: 8.32, rx: 1.54, rz: 1.54 },
      { y: 8.76, rx: 1.12, rz: 1.12 },
      { y: 9.08, rx: 0.42, rz: 0.42 },
      { y: TERRARIUM_DOME_SIZE.heightM, rx: 0.06, rz: 0.06 },
    ],
    (l) => {
      if (l === 1 || l === 2 || l === 4) return TERRARIUM_DOME_MATERIAL.glass;
      if (l === 5) return TERRARIUM_DOME_MATERIAL.primary;
      if (l === 6 || l === 7) return TERRARIUM_DOME_MATERIAL.accent;
      return TERRARIUM_DOME_MATERIAL.metal;
    },
    TERRARIUM_DOME_MATERIAL.stone,
    TERRARIUM_DOME_MATERIAL.accent,
    36,
  );

  // Crown cupola ring collar framing the apex skylight lantern (`y = 7.75..8.45 m`).
  addRevolvedRing(
    acc,
    12,
    Math.PI / 12,
    [
      { r: 1.46, y: 7.76 },
      { r: 1.78, y: 7.92 },
      { r: 1.74, y: 8.38 },
      { r: 1.44, y: 8.48 },
    ],
    (_s, p) => (p === 1 ? TERRARIUM_DOME_MATERIAL.metal : TERRARIUM_DOME_MATERIAL.trim),
    30,
  );
}

/** Build the complete O'Neill Geodesic Terrarium Dome model `{ mesh, materials }`. */
export function buildTerrariumDomeModel(): TerrariumDomeModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addTerracePlinth(acc);
  addGeodesicCanopy(acc);
  addAirlockVestibules(acc);
  addInteriorAndLightWellSpire(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: TERRARIUM_DOME_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildTerrariumDome(): SourceMesh {
  return buildTerrariumDomeModel().mesh;
}

export default buildTerrariumDomeModel;
