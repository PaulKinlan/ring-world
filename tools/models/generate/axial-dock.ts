// Procedural O'Neill Zero-G Axial Docking Hub & Beacon Spire generator (`ModelKind = 'station'`).
//
// Architectural silhouette: a 16.0 m wide x 13.0 m tall x 16.0 m deep O'Neill Cylinder zero-G
// axial docking hub & zenith navigation beacon (`ModelKind = 'station'`):
//   - Heavy stepped octagonal landing collar plinth resting flush on y = 0 with beveled docking
//     aprons, radial cable conduits, and perimeter stanchions
//   - Four radial docking arms extending along +/-x and +/-z to r = 8.0 m (16.0 m span), each
//     with pressurized transfer tunnel, segmented clamp collars, diagonal under-braces, and paired
//     guide-light bollards (with an extended +z primary approach gantry & accent docking ring)
//   - Central octagonal pressurized hub core flanked by 8 vertical thermal radiator fins and
//     crowned by a panoramic faceted glass observation cupola & collar ring
//   - Tall zenith alignment mast rising smoothly to y = 13.00 m with stacked attitude-beacon
//     rings, 4 orthogonal navigation stabilizer vanes, and faceted glass zenith beacon crystal
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   primary docking bay facing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and the
//   province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const AXIAL_DOCK_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `AXIAL_DOCK_MATERIALS`. */
export const AXIAL_DOCK_MATERIAL = {
  /** Pressurized hub core hull, docking arm outer shells, and cupola crown ribs. */
  primary: 0,
  /** Recessed hull bulkheads, radiator fin panels, and lower deck plates. */
  secondary: 1,
  /** Primary +z docking collar ring, guide-light chevrons, and zenith beacon bands. */
  accent: 2,
  /** Docking clamps, structural struts, transfer airlock rings, and zenith mast truss. */
  metal: 3,
  /** Collar bezels, walkway curbs, radiator headers, and cupola mullion frames. */
  trim: 4,
  /** Heavy octagonal landing collar foundation plinth and anchor blocks. */
  stone: 5,
  /** Panoramic observation cupola glazing, guide-light lenses, and zenith beacon crystal. */
  glass: 6,
} as const;

export type AxialDockMaterialId = (typeof AXIAL_DOCK_MATERIAL)[keyof typeof AXIAL_DOCK_MATERIAL];

/** Nominal bounding dimensions of the O'Neill Axial Docking Hub (metres). */
export const AXIAL_DOCK_SIZE = {
  widthM: 16.0,
  heightM: 13.0,
  depthM: 16.0,
  armReachM: 8.0,
} as const;

export interface AxialDockModel {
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
  readonly mat: AxialDockMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: AxialDockMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => AxialDockMaterialId,
  capStartMat: AxialDockMaterialId,
  capEndMat: AxialDockMaterialId,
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

/** Emit a closed cyclic ring/torus loft around the Y axis. */
function addRevolvedRing(
  acc: MeshAcc,
  sectors: number,
  phaseRad: number,
  profile: readonly { r: number; y: number }[],
  matFn: (sectorIdx: number, profIdx: number) => AxialDockMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => AxialDockMaterialId,
  botMat: AxialDockMaterialId,
  topMat: AxialDockMaterialId,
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

/** Emit a closed cylindrical/polygonal strut between two 3D points. */
function addStrut(
  acc: MeshAcc,
  a: Vec3,
  b: Vec3,
  rA: number,
  rB: number,
  sides: number,
  mat: AxialDockMaterialId,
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

/** Build the heavy stepped octagonal landing collar plinth resting flush on y = 0. */
function addOctagonalLandingCollar(acc: MeshAcc): void {
  // Primary stepped octagonal foundation plinth (r = 6.2 m) resting flush on y = 0.000 m.
  addStackedPolygon(
    acc,
    0,
    0,
    8,
    Math.PI / 8,
    [
      { y: 0.0, rx: 6.2, rz: 6.2 },
      { y: 0.42, rx: 6.02, rz: 6.02 },
      { y: 0.58, rx: 5.64, rz: 5.64 },
      { y: 0.92, rx: 5.38, rz: 5.38 },
      { y: 1.08, rx: 5.05, rz: 5.05 },
    ],
    (l) => {
      if (l === 1 || l === 3) return AXIAL_DOCK_MATERIAL.trim;
      if (l === 2) return AXIAL_DOCK_MATERIAL.metal;
      return AXIAL_DOCK_MATERIAL.stone;
    },
    AXIAL_DOCK_MATERIAL.stone,
    AXIAL_DOCK_MATERIAL.secondary,
    28,
  );

  // Raised octagonal metallic docking ring deck collar (`y = 1.06..1.46 m`).
  addRevolvedRing(
    acc,
    32,
    Math.PI / 32,
    [
      { r: 4.15, y: 1.06 },
      { r: 4.92, y: 1.06 },
      { r: 4.92, y: 1.24 },
      { r: 4.78, y: 1.44 },
      { r: 4.25, y: 1.44 },
      { r: 4.15, y: 1.24 },
    ],
    (sec, profIdx) => {
      if (profIdx === 3 && sec % 2 === 0) return AXIAL_DOCK_MATERIAL.accent;
      return profIdx === 1 || profIdx === 2 ? AXIAL_DOCK_MATERIAL.metal : AXIAL_DOCK_MATERIAL.trim;
    },
    32,
  );
}

/** Build the 4 radial zero-G docking arms extending along +/-x and +/-z to r = 8.00 m. */
function addRadialDockingArms(acc: MeshAcc): void {
  // Arm headings: 0 = +z (primary front bay!), 1 = +x, 2 = -z, 3 = -x.
  const headings: readonly { dx: number; dz: number; isFront: boolean }[] = [
    { dx: 0, dz: 1, isFront: true },
    { dx: 1, dz: 0, isFront: false },
    { dx: 0, dz: -1, isFront: false },
    { dx: -1, dz: 0, isFront: false },
  ];

  for (const h of headings) {
    const px = -h.dz;
    const pz = h.dx;
    const reach = h.isFront ? AXIAL_DOCK_SIZE.armReachM : 7.82; // +z reaches full 8.00 m!

    // Pressurized octagonal transfer tunnel loft extending radially from core (r = 2.8 m) to arm tip.
    const stations: readonly { r: number; yMid: number; rx: number; ry: number }[] = [
      { r: 2.75, yMid: 2.75, rx: 1.12, ry: 1.06 },
      { r: 4.2, yMid: 2.75, rx: 0.96, ry: 0.92 },
      { r: 5.9, yMid: 2.75, rx: 0.88, ry: 0.84 },
      { r: 6.95, yMid: 2.75, rx: 1.1, ry: 1.08 },
      { r: reach - 0.35, yMid: 2.75, rx: 1.14, ry: 1.12 },
      { r: reach, yMid: 2.75, rx: 0.94, ry: 0.94 },
    ];
    const sides = 16;
    const rings: Vec3[][] = [];
    for (const st of stations) {
      const ring: Vec3[] = [];
      for (let s = 0; s < sides; s++) {
        const a = Math.PI / 16 + (s / sides) * TAU;
        const ca = Math.cos(a) * st.rx;
        const sa = Math.sin(a) * st.ry;
        ring.push(pt(h.dx * st.r + px * ca, st.yMid + sa, h.dz * st.r + pz * ca));
      }
      rings.push(ring);
    }
    addClosedLoft(
      acc,
      rings,
      (ringIdx, segIdx) => {
        if (ringIdx === 3) {
          return h.isFront ? AXIAL_DOCK_MATERIAL.accent : AXIAL_DOCK_MATERIAL.metal;
        }
        if (ringIdx === 4) return AXIAL_DOCK_MATERIAL.trim;
        return segIdx % 2 === 0 ? AXIAL_DOCK_MATERIAL.primary : AXIAL_DOCK_MATERIAL.secondary;
      },
      AXIAL_DOCK_MATERIAL.metal,
      AXIAL_DOCK_MATERIAL.metal,
      34,
    );

    // Recessed glass airlock viewport on the docking port end cap.
    const vpR0 = reach - 0.02;
    const vpR1 = reach + 0.04;
    const makePortRing = (rDist: number, rad: number): Vec3[] => {
      const ring: Vec3[] = [];
      for (let s = 0; s < 8; s++) {
        const a = (s / 8) * TAU;
        const ca = Math.cos(a) * rad;
        const sa = Math.sin(a) * rad;
        ring.push(pt(h.dx * rDist + px * ca, 2.75 + sa, h.dz * rDist + pz * ca));
      }
      return ring;
    };
    addClosedLoft(
      acc,
      [makePortRing(vpR0, 0.58), makePortRing(vpR1, 0.46)],
      () => AXIAL_DOCK_MATERIAL.metal,
      AXIAL_DOCK_MATERIAL.metal,
      h.isFront ? AXIAL_DOCK_MATERIAL.glass : AXIAL_DOCK_MATERIAL.secondary,
      30,
    );

    // Outer ground support pylon + twin diagonal metal under-braces anchoring each docking arm.
    const footR = 6.75;
    addStackedPolygon(
      acc,
      h.dx * footR,
      h.dz * footR,
      6,
      0,
      [
        { y: 0.0, rx: 0.62, rz: 0.62 },
        { y: 0.45, rx: 0.54, rz: 0.54 },
        { y: 1.85, rx: 0.34, rz: 0.34 },
      ],
      (l) => (l === 0 ? AXIAL_DOCK_MATERIAL.stone : AXIAL_DOCK_MATERIAL.metal),
      AXIAL_DOCK_MATERIAL.stone,
      AXIAL_DOCK_MATERIAL.trim,
      30,
    );

    for (const side of [-1, 1] as const) {
      addStrut(
        acc,
        pt(h.dx * 5.2 + px * side * 0.85, 0.96, h.dz * 5.2 + pz * side * 0.85),
        pt(h.dx * 6.55 + px * side * 0.68, 2.15, h.dz * 6.55 + pz * side * 0.68),
        0.11,
        0.09,
        10,
        AXIAL_DOCK_MATERIAL.metal,
      );
      addStrut(
        acc,
        pt(h.dx * 3.35 + px * side * 1.05, 4.15, h.dz * 3.35 + pz * side * 1.05),
        pt(h.dx * 5.85 + px * side * 0.82, 3.38, h.dz * 5.85 + pz * side * 0.82),
        0.085,
        0.075,
        10,
        AXIAL_DOCK_MATERIAL.metal,
      );

      // Guide-light approach bollards flanking each docking collar (`accent` + `glass`).
      const bx = h.dx * (reach - 0.55) + px * side * 1.38;
      const bz = h.dz * (reach - 0.55) + pz * side * 1.38;
      addStackedPolygon(
        acc,
        bx,
        bz,
        12,
        0,
        [
          { y: 2.22, rx: 0.12, rz: 0.12 },
          { y: 2.75, rx: 0.16, rz: 0.16 },
          { y: 3.16, rx: 0.14, rz: 0.14 },
          { y: 3.34, rx: 0.08, rz: 0.08 },
        ],
        (l) =>
          l === 1
            ? AXIAL_DOCK_MATERIAL.glass
            : l === 2
              ? AXIAL_DOCK_MATERIAL.accent
              : AXIAL_DOCK_MATERIAL.metal,
        AXIAL_DOCK_MATERIAL.metal,
        AXIAL_DOCK_MATERIAL.trim,
        36,
      );
    }

    // Extra twin forward approach guide rails on the primary +z docking bay (unmistakable +z front!).
    if (h.isFront) {
      for (const side of [-1, 1] as const) {
        addStrut(
          acc,
          pt(side * 1.48, 0.08, 6.1),
          pt(side * 1.48, 0.08, 7.88),
          0.09,
          0.08,
          6,
          AXIAL_DOCK_MATERIAL.metal,
        );
        addStackedPolygon(
          acc,
          side * 1.48,
          7.75,
          8,
          0,
          [
            { y: 0.0, rx: 0.24, rz: 0.24 },
            { y: 0.78, rx: 0.17, rz: 0.17 },
            { y: 1.12, rx: 0.19, rz: 0.19 },
            { y: 1.35, rx: 0.09, rz: 0.09 },
          ],
          (l) =>
            l === 1
              ? AXIAL_DOCK_MATERIAL.accent
              : l === 2
                ? AXIAL_DOCK_MATERIAL.glass
                : AXIAL_DOCK_MATERIAL.metal,
          AXIAL_DOCK_MATERIAL.stone,
          AXIAL_DOCK_MATERIAL.trim,
          34,
        );
      }
    }
  }
}

/** Build the central pressurized hub core, 8 vertical radiator fins, and panoramic glass cupola. */
function addPressurizedCoreAndCupola(acc: MeshAcc): void {
  // Central 24-sided pressurized hub tower rising from the plinth up to the observation cupola.
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    Math.PI / 24,
    [
      { y: 1.04, rx: 3.45, rz: 3.45 },
      { y: 2.1, rx: 3.32, rz: 3.32 },
      { y: 4.05, rx: 3.22, rz: 3.22 },
      { y: 4.55, rx: 3.48, rz: 3.48 },
      { y: 5.05, rx: 3.12, rz: 3.12 },
      { y: 5.35, rx: 2.9, rz: 2.9 },
    ],
    (l, s) => {
      if (l === 2 || l === 3) return AXIAL_DOCK_MATERIAL.trim;
      if (l === 4) return AXIAL_DOCK_MATERIAL.metal;
      return s % 2 === 0 ? AXIAL_DOCK_MATERIAL.primary : AXIAL_DOCK_MATERIAL.secondary;
    },
    AXIAL_DOCK_MATERIAL.stone,
    AXIAL_DOCK_MATERIAL.metal,
    36,
  );

  // 4 diagonal external thermal radiator fin assemblies tucked cleanly between the 4 docking arms.
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + (k / 4) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const tz = ca;
    const makeFinRing = (y: number, rIn: number, rOut: number, hw: number): Vec3[] => [
      pt(ca * rIn - tx * hw, y, sa * rIn - tz * hw),
      pt(ca * rOut - tx * (hw * 0.55), y, sa * rOut - tz * (hw * 0.55)),
      pt(ca * rOut + tx * (hw * 0.55), y, sa * rOut + tz * (hw * 0.55)),
      pt(ca * rIn + tx * hw, y, sa * rIn + tz * hw),
    ];
    addClosedLoft(
      acc,
      [
        makeFinRing(1.45, 3.15, 4.45, 0.22),
        makeFinRing(3.45, 3.1, 4.3, 0.2),
        makeFinRing(4.85, 2.95, 3.7, 0.16),
      ],
      (r, s) =>
        r === 1 && s === 1
          ? AXIAL_DOCK_MATERIAL.accent
          : s % 2 === 0
            ? AXIAL_DOCK_MATERIAL.secondary
            : AXIAL_DOCK_MATERIAL.trim,
      AXIAL_DOCK_MATERIAL.metal,
      AXIAL_DOCK_MATERIAL.trim,
      26,
    );
  }

  // Panoramic faceted glass observation cupola (`y = 5.32..7.78 m`).
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    Math.PI / 24,
    [
      { y: 5.32, rx: 2.86, rz: 2.86 },
      { y: 5.72, rx: 2.96, rz: 2.96 },
      { y: 6.72, rx: 2.74, rz: 2.74 },
      { y: 7.36, rx: 2.08, rz: 2.08 },
      { y: 7.72, rx: 1.38, rz: 1.38 },
      { y: 7.92, rx: 1.12, rz: 1.12 },
    ],
    (l) => {
      if (l === 1 || l === 2) return AXIAL_DOCK_MATERIAL.glass;
      if (l === 3) return AXIAL_DOCK_MATERIAL.primary;
      return AXIAL_DOCK_MATERIAL.trim;
    },
    AXIAL_DOCK_MATERIAL.metal,
    AXIAL_DOCK_MATERIAL.metal,
    34,
  );

  // 12 vertical cupola mullion guard ribs framing the observation glass deck.
  for (let k = 0; k < 12; k++) {
    const a = Math.PI / 12 + (k / 12) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      pt(ca * 2.98, 5.56, sa * 2.98),
      pt(ca * 2.12, 7.42, sa * 2.12),
      0.075,
      0.065,
      10,
      AXIAL_DOCK_MATERIAL.metal,
    );
  }
}

/** Build the zenith alignment mast, stacked beacon rings, stabilizer vanes, and crystal (`y = 13.00 m`). */
function addZenithAlignmentMast(acc: MeshAcc): void {
  // Tapered zenith mast core rising from cupola crown (`y = 7.82 m`) to `y = 13.00 m`.
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 7.82, rx: 1.05, rz: 1.05 },
      { y: 8.65, rx: 0.72, rz: 0.72 },
      { y: 10.1, rx: 0.44, rz: 0.44 },
      { y: 11.4, rx: 0.34, rz: 0.34 },
      { y: 11.82, rx: 0.52, rz: 0.52 },
      { y: 12.36, rx: 0.42, rz: 0.42 },
      { y: 12.68, rx: 0.18, rz: 0.18 },
      { y: AXIAL_DOCK_SIZE.heightM, rx: 0.04, rz: 0.04 },
    ],
    (l) => {
      if (l === 4) return AXIAL_DOCK_MATERIAL.glass;
      if (l === 5 || l === 6) return AXIAL_DOCK_MATERIAL.accent;
      if (l === 1 || l === 3) return AXIAL_DOCK_MATERIAL.trim;
      return AXIAL_DOCK_MATERIAL.metal;
    },
    AXIAL_DOCK_MATERIAL.metal,
    AXIAL_DOCK_MATERIAL.accent,
    36,
  );

  // Two concentric zero-G docking alignment rings encircling the zenith mast (`y = 9.45` & `10.85 m`).
  for (const [ry, rad, mat] of [
    [9.45, 1.48, AXIAL_DOCK_MATERIAL.metal],
    [10.85, 1.06, AXIAL_DOCK_MATERIAL.accent],
  ] as const) {
    addRevolvedRing(
      acc,
      32,
      0,
      [
        { r: rad - 0.11, y: ry - 0.1 },
        { r: rad + 0.11, y: ry - 0.07 },
        { r: rad + 0.11, y: ry + 0.07 },
        { r: rad - 0.11, y: ry + 0.1 },
      ],
      () => mat,
      36,
    );

    // 4 radial spokes tying each alignment ring cleanly into the mast shaft.
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      addStrut(
        acc,
        pt(ca * 0.42, ry, sa * 0.42),
        pt(ca * (rad - 0.08), ry, sa * (rad - 0.08)),
        0.06,
        0.055,
        10,
        AXIAL_DOCK_MATERIAL.metal,
      );
    }
  }

  // 4 tall orthogonal attitude-beacon fins framing the lower mast section (`y = 7.9..10.4 m`).
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * TAU + Math.PI / 4;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const tz = ca;
    const makeVane = (y: number, rIn: number, rOut: number, hw: number): Vec3[] => [
      pt(ca * rIn - tx * hw, y, sa * rIn - tz * hw),
      pt(ca * rOut - tx * (hw * 0.4), y, sa * rOut - tz * (hw * 0.4)),
      pt(ca * rOut + tx * (hw * 0.4), y, sa * rOut + tz * (hw * 0.4)),
      pt(ca * rIn + tx * hw, y, sa * rIn + tz * hw),
    ];
    addClosedLoft(
      acc,
      [
        makeVane(7.92, 0.72, 1.85, 0.1),
        makeVane(9.15, 0.56, 1.38, 0.08),
        makeVane(10.35, 0.42, 0.78, 0.06),
      ],
      (_r, s) => (s === 1 ? AXIAL_DOCK_MATERIAL.accent : AXIAL_DOCK_MATERIAL.primary),
      AXIAL_DOCK_MATERIAL.trim,
      AXIAL_DOCK_MATERIAL.accent,
      26,
    );
  }
}

/** Build the complete O'Neill Axial Docking Hub model `{ mesh, materials }`. */
export function buildAxialDockModel(): AxialDockModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addOctagonalLandingCollar(acc);
  addRadialDockingArms(acc);
  addPressurizedCoreAndCupola(acc);
  addZenithAlignmentMast(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: AXIAL_DOCK_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildAxialDock(): SourceMesh {
  return buildAxialDockModel().mesh;
}

export default buildAxialDockModel;
