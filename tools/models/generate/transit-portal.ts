// Procedural Monumental Ringworld Builder Transit Portal generator (Concept Sweep Lens 2 #2).
//
// Architectural silhouette: a 18.0 m wide x 16.0 m tall x 6.4 m deep Builder Transit Portal
// (`ModelKind = 'station'`) with:
//   - Stepped octagonal threshold plinth with beveled +/-z boarding ramps & metal guide rails
//   - Paired monumental swept faceted pylons (+/-x) with recessed bays, anchor ribs, and
//     carved accent chevron telemetry bands
//   - Beveled circular ring aperture (11.2 m outer diameter, 8.0 m clear walk/fly-through bore)
//     with alternating primary/secondary structural blocks, inner metal gimbal ring, trim bezel,
//     and 8 cardinal/diagonal alignment fins
//   - Four cardinal energy emitter housings focusing into a faceted inner glass conduit ring,
//     topped by a crowned keystone beacon & crystal resonator at y = 16.0 m.
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   portal bore aligned with +z, symmetric in x and z, CCW outward triangles on closed solids.
//   No colour is stored; looks come from per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const TRANSIT_PORTAL_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'glass',
];

/** Semantic material slot ids matching `TRANSIT_PORTAL_MATERIALS`. */
export const TRANSIT_PORTAL_MATERIAL = {
  /** Monolithic pylon faces and outer arch blocks. */
  primary: 0,
  /** Stepped plinth, buttress bays, and alternating arch segments. */
  secondary: 1,
  /** Carved chevron telemetry bands, alignment fins, and emitter foci. */
  accent: 2,
  /** Inner gimbal ring, guide rails, tension struts, and crown cradle. */
  metal: 3,
  /** Beveled stair risers, bezel frames, vertical anchor ribs, and housing collars. */
  trim: 4,
  /** Inner energy conduit ring and keystone resonator crystal. */
  glass: 5,
} as const;

export type TransitPortalMaterialId =
  (typeof TRANSIT_PORTAL_MATERIAL)[keyof typeof TRANSIT_PORTAL_MATERIAL];

/** Nominal bounding dimensions of the Builder Transit Portal (metres). */
export const TRANSIT_PORTAL_SIZE = {
  widthM: 18.0,
  heightM: 16.0,
  depthM: 6.4,
  apertureCenterYM: 7.4,
  apertureClearRadiusM: 4.0,
} as const;

export interface TransitPortalModel {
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
  readonly mat: TransitPortalMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: TransitPortalMaterialId): number => {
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

/** Emits a closed lofted solid with centroid end-caps. */
function addLoft(
  acc: MeshAcc,
  rings: readonly (readonly Vec3[])[],
  segMats: readonly TransitPortalMaterialId[],
  capStartMat: TransitPortalMaterialId,
  capEndMat: TransitPortalMaterialId,
  creaseDeg = 35,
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
  const startCenterIdx = pts.length;
  pts.push(centroid(at(rings, 0)));
  const endCenterIdx = pts.length;
  pts.push(centroid(at(rings, ringCount - 1)));

  const tris: TriSpec[] = [];
  const invSeg = 1 / Math.max(1, ringCount - 1);
  const invN = 1 / n;

  for (let s = 0; s < ringCount - 1; s++) {
    const mat = at(segMats, Math.min(s, segMats.length - 1));
    const v0 = s * invSeg;
    const v1 = (s + 1) * invSeg;
    const r0 = s * n;
    const r1 = (s + 1) * n;
    for (let i = 0; i < n; i++) {
      const iNext = (i + 1) % n;
      const u0 = i * invN;
      const u1 = (i + 1) * invN;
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

  // Start cap (opposite winding to ring progression)
  for (let i = 0; i < n; i++) {
    const iNext = (i + 1) % n;
    const a0 = (i / n) * TAU;
    const a1 = ((i + 1) / n) * TAU;
    tris.push({
      a: startCenterIdx,
      b: iNext,
      c: i,
      uvA: [0.5, 0.5],
      uvB: [0.5 + 0.5 * Math.cos(a1), 0.5 + 0.5 * Math.sin(a1)],
      uvC: [0.5 + 0.5 * Math.cos(a0), 0.5 + 0.5 * Math.sin(a0)],
      mat: capStartMat,
    });
  }

  // End cap
  const lastBase = (ringCount - 1) * n;
  for (let i = 0; i < n; i++) {
    const iNext = (i + 1) % n;
    const a0 = (i / n) * TAU;
    const a1 = ((i + 1) / n) * TAU;
    tris.push({
      a: endCenterIdx,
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

/** Emits a closed toroidal tube (rings wrap seamlessly end-to-start with zero open edges). */
function addClosedTorus(
  acc: MeshAcc,
  rings: readonly (readonly Vec3[])[],
  ringMat: (ringIdx: number, profileIdx: number) => TransitPortalMaterialId,
  creaseDeg = 42,
): void {
  const m = rings.length;
  const n = at(rings, 0).length;
  const pts: Vec3[] = [];
  for (const r of rings) {
    for (const p of r) pts.push(p);
  }
  const tris: TriSpec[] = [];
  const invM = 1 / m;
  const invN = 1 / n;
  for (let s = 0; s < m; s++) {
    const sNext = (s + 1) % m;
    const r0 = s * n;
    const r1 = sNext * n;
    const u0 = s * invM;
    const u1 = (s + 1) * invM;
    for (let i = 0; i < n; i++) {
      const iNext = (i + 1) % n;
      const v0 = i * invN;
      const v1 = (i + 1) * invN;
      const mat = ringMat(s, i);
      const a = r0 + i;
      const b = r0 + iNext;
      const c = r1 + iNext;
      const d = r1 + i;
      tris.push(
        { a, b, c, uvA: [u0, v0], uvB: [u0, v1], uvC: [u1, v1], mat },
        { a, b: c, c: d, uvA: [u0, v0], uvB: [u1, v1], uvC: [u1, v0], mat },
      );
    }
  }
  emitClosedSolid(acc, pts, tris, creaseDeg);
}

/** Emits a closed box centred at `(cx, cy, cz)` with full sizes `(sx, sy, sz)` and optional Z/Y roll. */
function addBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  mat: TransitPortalMaterialId,
  rotZ = 0,
  rotY = 0,
): void {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const czR = Math.cos(rotZ);
  const szR = Math.sin(rotZ);
  const cyR = Math.cos(rotY);
  const syR = Math.sin(rotY);

  const xform = (lx: number, ly: number, lz: number): Vec3 => {
    const rx = lx * czR - ly * szR;
    const ry = lx * szR + ly * czR;
    const wx = rx * cyR + lz * syR;
    const wz = -rx * syR + lz * cyR;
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
  addLoft(acc, [r0, r1], [mat], mat, mat, 20);
}

/** Chamfered octagonal rectangle profile in XZ at height `y`. */
function chamferRectRing(
  cx: number,
  y: number,
  cz: number,
  hx: number,
  hz: number,
  chamfer: number,
): Vec3[] {
  const c = Math.min(chamfer, hx * 0.45, hz * 0.45);
  return [
    pt(cx + hx, y, cz + hz - c),
    pt(cx + hx - c, y, cz + hz),
    pt(cx - hx + c, y, cz + hz),
    pt(cx - hx, y, cz + hz - c),
    pt(cx - hx, y, cz - hz + c),
    pt(cx - hx + c, y, cz - hz),
    pt(cx + hx - c, y, cz - hz),
    pt(cx + hx, y, cz - hz + c),
  ];
}

/** Regular N-gon ring in XZ centred at `(cx, y, cz)`. */
function polygonRing(
  cx: number,
  y: number,
  cz: number,
  rx: number,
  rz: number,
  sides: number,
  phase = 0,
): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * TAU;
    out.push(pt(cx + Math.cos(a) * rx, y, cz + Math.sin(a) * rz));
  }
  return out;
}

/** Builds the stepped octagonal threshold plinth, front/back ramps, and metal guide rails. */
function buildPlinth(acc: MeshAcc): void {
  const M = TRANSIT_PORTAL_MATERIAL;
  // Single continuous stepped octagonal threshold plinth sitting flush at y = 0..1.35 m.
  const rings: Vec3[][] = [
    chamferRectRing(0, 0.0, 0, 9.0, 3.2, 0.9),
    chamferRectRing(0, 0.42, 0, 8.85, 3.05, 0.85),
    chamferRectRing(0, 0.52, 0, 8.35, 2.72, 0.78),
    chamferRectRing(0, 0.92, 0, 8.2, 2.6, 0.72),
    chamferRectRing(0, 1.04, 0, 7.65, 2.32, 0.62),
    chamferRectRing(0, 1.35, 0, 7.5, 2.2, 0.58),
  ];
  addLoft(acc, rings, [M.secondary, M.trim, M.secondary, M.trim, M.primary], M.trim, M.secondary);

  // Front and back beveled boarding ramps (+/-z) providing a monumental walk-up into the bore.
  for (const sign of [-1, 1] as const) {
    const zNear = sign * 2.12;
    const zFar = sign * 3.16;
    const rampRings: Vec3[][] = [
      [pt(-3.2, 0.02, zFar), pt(3.2, 0.02, zFar), pt(3.2, 0.02, zNear), pt(-3.2, 0.02, zNear)],
      [
        pt(-3.0, 0.24, zFar - sign * 0.06),
        pt(3.0, 0.24, zFar - sign * 0.06),
        pt(3.0, 1.32, zNear + sign * 0.04),
        pt(-3.0, 1.32, zNear + sign * 0.04),
      ],
    ];
    addLoft(acc, rampRings, [M.trim], M.trim, M.primary, 20);

    // Side ramp curb rails (accent inlays on metal bollards).
    for (const sx of [-1, 1] as const) {
      addBox(acc, sx * 3.18, 0.76, sign * 2.62, 0.22, 0.92, 0.96, M.metal);
      addBox(acc, sx * 3.18, 1.26, sign * 2.62, 0.26, 0.12, 0.86, M.accent);
    }
  }

  // Twin recessed metal transit deck rails running straight through the portal bore.
  for (const sx of [-1, 1] as const) {
    addBox(acc, sx * 1.45, 1.41, 0, 0.24, 0.12, 4.18, M.metal);
    addBox(acc, sx * 2.55, 1.39, 0, 0.14, 0.08, 4.02, M.trim);
  }
  // Centreline accent threshold beacon strip.
  addBox(acc, 0, 1.39, 0, 0.36, 0.08, 3.85, M.accent);
}

/** Builds paired monumental swept pylons (+/-x) with buttresses, tension struts, and chevron inlays. */
function buildPylons(acc: MeshAcc): void {
  const M = TRANSIT_PORTAL_MATERIAL;
  for (const side of [-1, 1] as const) {
    // Primary monumental pylon tower rising from plinth (y = 1.30 m) to upper crown shoulder (14.4 m).
    const towerSpec: readonly [number, number, number, number, number][] = [
      // [y, centerX, halfX, halfZ, chamfer]
      [1.3, 6.25, 1.55, 1.72, 0.36],
      [3.4, 6.05, 1.44, 1.56, 0.34],
      [6.2, 5.82, 1.32, 1.4, 0.3],
      [9.4, 5.58, 1.2, 1.24, 0.26],
      [12.2, 5.32, 1.05, 1.08, 0.24],
      [13.6, 4.95, 0.88, 0.92, 0.2],
      [14.45, 4.55, 0.64, 0.7, 0.16],
    ];
    const towerRings = towerSpec.map(([y, cx, hx, hz, ch]) =>
      chamferRectRing(side * cx, y, 0, hx, hz, ch),
    );
    addLoft(
      acc,
      towerRings,
      [M.secondary, M.primary, M.primary, M.secondary, M.primary, M.trim],
      M.trim,
      M.metal,
      30,
    );

    // Outer raked buttress fin bracing each pylon against the outer plinth wing.
    const buttressRings: Vec3[][] = [
      chamferRectRing(side * 7.85, 0.9, 0, 0.72, 1.15, 0.2),
      chamferRectRing(side * 7.45, 3.2, 0, 0.62, 0.95, 0.18),
      chamferRectRing(side * 6.9, 6.4, 0, 0.5, 0.74, 0.14),
      chamferRectRing(side * 6.35, 9.2, 0, 0.38, 0.52, 0.1),
    ];
    addLoft(acc, buttressRings, [M.secondary, M.primary, M.trim], M.trim, M.metal, 25);

    // Vertical structural trim ribs on front & back pylon faces.
    for (const fz of [-1, 1] as const) {
      addBox(acc, side * 5.72, 7.6, fz * 1.28, 0.28, 11.4, 0.26, M.trim, side * 0.06);
      // Four carved accent chevron telemetry plaques stepping up each pylon face.
      for (let k = 0; k < 4; k++) {
        const py = 3.2 + k * 2.55;
        const px = side * (6.02 - k * 0.18);
        const pz = fz * (1.42 - k * 0.08);
        addBox(acc, px, py, pz, 0.96 - k * 0.08, 0.26, 0.18, M.accent, side * 0.14);
        addBox(acc, px, py + 0.32, pz, 0.72 - k * 0.06, 0.1, 0.14, M.metal, side * 0.14);
      }
    }

    // Twin diagonal metal tension struts locking each pylon into the circular portal ring.
    addBox(acc, side * 5.1, 4.4, 0, 0.34, 2.35, 0.56, M.metal, side * 0.58);
    addBox(acc, side * 5.1, 10.4, 0, 0.34, 2.35, 0.56, M.metal, -side * 0.58);

    // Upper pylon spire finial cap.
    const capRings: Vec3[][] = [
      polygonRing(side * 4.55, 14.48, 0, 0.52, 0.56, 6),
      polygonRing(side * 4.48, 15.15, 0, 0.28, 0.3, 6),
      polygonRing(side * 4.44, 15.48, 0, 0.1, 0.12, 6),
    ];
    addLoft(acc, capRings, [M.metal, M.accent], M.metal, M.accent, 25);
  }
}

/** Builds the beveled circular ring aperture, inner gimbal ring, bezel, emitter housings, and glass conduit. */
function buildPortalRing(acc: MeshAcc): void {
  const M = TRANSIT_PORTAL_MATERIAL;
  const cy = TRANSIT_PORTAL_SIZE.apertureCenterYM;

  // Helper to sweep a 2D (radialOffset, zOffset) cross-section around the XY ring circle.
  const sweepApertureTorus = (
    majorRadius: number,
    profile: readonly (readonly [number, number])[],
    ringSegs: number,
    matFn: (s: number, p: number) => TransitPortalMaterialId,
    creaseDeg = 35,
  ): void => {
    const rings: Vec3[][] = [];
    for (let s = 0; s < ringSegs; s++) {
      const a = (s / ringSegs) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const ring: Vec3[] = [];
      for (const [dr, dz] of profile) {
        const r = majorRadius + dr;
        ring.push(pt(ca * r, cy + sa * r, dz));
      }
      rings.push(ring);
    }
    addClosedTorus(acc, rings, matFn, creaseDeg);
  };

  // 1. Monumental outer beveled structural arch ring (outer radius 5.6 m, inner radius 4.45 m)
  //    with 12-facet chamfered profile and 96 radial segments for a silk-smooth circular arch.
  const outerProfile: readonly (readonly [number, number])[] = [
    [-0.58, -0.78],
    [-0.44, -1.04],
    [-0.24, -1.16],
    [0.24, -1.16],
    [0.44, -1.04],
    [0.58, -0.78],
    [0.58, 0.78],
    [0.44, 1.04],
    [0.24, 1.16],
    [-0.24, 1.16],
    [-0.44, 1.04],
    [-0.58, 0.78],
  ];
  sweepApertureTorus(
    5.02,
    outerProfile,
    96,
    (s, p) => {
      // Beveled front/back trim ribs on faces 2 and 8, alternating primary/secondary structural blocks.
      if (p === 2 || p === 8) return M.trim;
      return Math.floor(s / 6) % 2 === 0 ? M.primary : M.secondary;
    },
    32,
  );

  // 2. Inner precision-machined metal gimbal ring (radius 4.32 m, 8-facet chamfered profile).
  const gimbalProfile: readonly (readonly [number, number])[] = [
    [-0.18, -0.56],
    [-0.08, -0.74],
    [0.08, -0.74],
    [0.18, -0.56],
    [0.18, 0.56],
    [0.08, 0.74],
    [-0.08, 0.74],
    [-0.18, 0.56],
  ];
  sweepApertureTorus(
    4.32,
    gimbalProfile,
    84,
    (_s, p) => (p === 1 || p === 5 ? M.trim : M.metal),
    40,
  );

  // 3. Translucent faceted glass/energy conduit ring seated inside the bore rim (radius 4.02 m).
  const glassProfile: readonly (readonly [number, number])[] = [
    [-0.11, -0.24],
    [-0.04, -0.36],
    [0.04, -0.36],
    [0.11, -0.24],
    [0.11, 0.24],
    [0.04, 0.36],
    [-0.04, 0.36],
    [-0.11, 0.24],
  ];
  sweepApertureTorus(4.02, glassProfile, 72, () => M.glass, 48);

  // 4. Sixteen radial alignment fins (4 cardinal + 4 diagonal + 8 minor calibration ticks)
  //    & cardinal energy emitter housings around the aperture.
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    const isCardinal = i % 4 === 0;
    const isDiagonal = i % 4 === 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const rFin = isCardinal ? 5.65 : isDiagonal ? 5.56 : 5.52;
    const finLen = isCardinal ? 0.92 : isDiagonal ? 0.62 : 0.36;
    const finW = isCardinal ? 0.54 : isDiagonal ? 0.34 : 0.18;
    const finD = isCardinal ? 1.56 : isDiagonal ? 1.04 : 0.68;
    addBox(
      acc,
      ca * rFin,
      cy + sa * rFin,
      0,
      finLen,
      finW,
      finD,
      isCardinal ? M.trim : M.secondary,
      a,
    );
    // Accent marker stripe along each fin spine.
    addBox(
      acc,
      ca * (rFin + finLen * 0.36),
      cy + sa * (rFin + finLen * 0.36),
      0,
      isCardinal ? 0.26 : 0.16,
      finW * 0.52,
      finD * 0.76,
      M.accent,
      a,
    );

    // Four cardinal inward-focusing energy emitter nozzles pointing directly at the glass conduit.
    if (isCardinal) {
      const rEmit = 4.22;
      addBox(acc, ca * rEmit, cy + sa * rEmit, 0, 0.44, 0.56, 1.12, M.metal, a);
      addBox(acc, ca * (rEmit - 0.18), cy + sa * (rEmit - 0.18), 0, 0.16, 0.28, 0.72, M.glass, a);
    }
  }
}

/** Builds the crowned keystone crest & diamond beacon resonator reaching y = 16.0 m. */
function buildCrownKeystone(acc: MeshAcc): void {
  const M = TRANSIT_PORTAL_MATERIAL;
  // Architectural keystone saddle resting cleanly atop the upper ring at y = 12.95..14.65 m.
  const crownRings: Vec3[][] = [
    chamferRectRing(0, 12.95, 0, 2.35, 1.28, 0.36),
    chamferRectRing(0, 13.75, 0, 1.85, 1.06, 0.28),
    chamferRectRing(0, 14.35, 0, 1.26, 0.82, 0.22),
    chamferRectRing(0, 14.68, 0, 0.86, 0.58, 0.16),
  ];
  addLoft(acc, crownRings, [M.primary, M.trim, M.metal], M.trim, M.metal, 28);

  // Twin horizontal crown wing vanes framing the zenith resonator.
  for (const side of [-1, 1] as const) {
    addBox(acc, side * 1.95, 13.85, 0, 1.45, 0.32, 0.76, M.secondary, side * 0.24);
    addBox(acc, side * 2.48, 14.08, 0, 0.58, 0.14, 0.54, M.accent, side * 0.24);
  }

  // Faceted glass zenith beacon crystal (bipyramid prism peaking cleanly at y = 16.0 m).
  const crystalRings: Vec3[][] = [
    polygonRing(0, 14.74, 0, 0.16, 0.16, 6),
    polygonRing(0, 15.22, 0, 0.42, 0.42, 6),
    polygonRing(0, 15.72, 0, 0.24, 0.24, 6),
    polygonRing(0, 16.0, 0, 0.05, 0.05, 6),
  ];
  addLoft(acc, crystalRings, [M.glass, M.glass, M.glass], M.metal, M.glass, 24);
}

/** Builds the Builder Transit Portal mesh and its per-model material names. Deterministic. */
export function buildTransitPortalModel(): TransitPortalModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };
  buildPlinth(acc);
  buildPylons(acc);
  buildPortalRing(acc);
  buildCrownKeystone(acc);
  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: TRANSIT_PORTAL_MATERIALS,
  };
}

/** Builds the Builder Transit Portal source mesh alone. */
export function buildTransitPortal(): SourceMesh {
  return buildTransitPortalModel().mesh;
}

export default buildTransitPortalModel;
