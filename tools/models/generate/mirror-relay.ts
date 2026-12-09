// Procedural Optical Heliostat & Solar-Mirror Relay Tower generator (`ModelKind = 'station'`).
//
// High-altitude Ringworld & O'Neill habitat optical landmark: a 5.4 m wide x 12.8 m tall x
// 5.4 m deep steerable heliostat & parabolic solar-mirror relay station:
//   - Heavy stepped octagonal anchored stone service plinth resting flush on y = 0.000 m with
//     a projecting +z maintenance access vestibule & approach step
//   - Triangulated 3-leg structural metal lattice mast + central optical conduit rising from
//     y = 1.85 m to y = 7.70 m with intermediate telemetry collar rings and offset diagonal
//     cross-bracing struts
//   - Heavy azimuth-elevation gimbal turret & twin cantilevered yoke arms (`y = 7.5..9.6 m`)
//     balanced by twin cylindrical counterweight drums projecting toward `-z`
//   - Large concave parabolic `glass`/`metal` optical reflector dish (`radius = 2.45 m`, rising
//     to `y = 12.80 m`) tilted cleanly along the `+z` optical boresight, backed by 12 radial
//     structural ribs and fronted by a 3-strut secondary receiver horn tripod
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   optical dish boresight & service hatch facing +z, symmetric across x = 0, CCW outward
//   triangles on closed 2-manifold solids. No colour is stored; looks come from per-model
//   material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const MIRROR_RELAY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `MIRROR_RELAY_MATERIALS`. */
export const MIRROR_RELAY_MATERIAL = {
  /** Parabolic reflector outer backing shell, gimbal turret shroud, and receiver horn body. */
  primary: 0,
  /** Recessed gimbal shadow housing, counterweight drum cores, and plinth maintenance deck. */
  secondary: 1,
  /** Dish optical calibration rim markers, counterweight warning bands, and zenith sensor tip. */
  accent: 2,
  /** Triangulated 3-leg lattice mast, yoke arms, radial dish backing ribs, and tripod struts. */
  metal: 3,
  /** Dish perimeter bezel ring, plinth cornice coping, and gimbal bearing collars. */
  trim: 4,
  /** Heavy stepped octagonal anchored alpine stone service plinth and approach step. */
  stone: 5,
  /** Faceted concave parabolic optical mirror dish face and receiver collector lens. */
  glass: 6,
} as const;

export type MirrorRelayMaterialId =
  (typeof MIRROR_RELAY_MATERIAL)[keyof typeof MIRROR_RELAY_MATERIAL];

/** Nominal bounding dimensions of the Optical Heliostat & Solar-Mirror Relay Tower (metres). */
export const MIRROR_RELAY_SIZE = {
  widthM: 5.4,
  heightM: 12.8,
  depthM: 5.4,
} as const;

export interface MirrorRelayModel {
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
  readonly mat: MirrorRelayMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: MirrorRelayMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => MirrorRelayMaterialId,
  capStartMat: MirrorRelayMaterialId,
  capEndMat: MirrorRelayMaterialId,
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

/** Emit a stacked polygonal prism (vertical loft with closed caps). */
function addStackedPolygon(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  phaseRad: number,
  layers: readonly { y: number; rx: number; rz: number }[],
  sideMatFn: (layerIdx: number, sideIdx: number) => MirrorRelayMaterialId,
  botMat: MirrorRelayMaterialId,
  topMat: MirrorRelayMaterialId,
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
  mat: MirrorRelayMaterialId,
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

/** Emit a closed cyclic revolved ring around the Y axis. */
function addRevolvedRing(
  acc: MeshAcc,
  sectors: number,
  phaseRad: number,
  profile: readonly { r: number; y: number }[],
  matFn: (sectorIdx: number, profIdx: number) => MirrorRelayMaterialId,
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

/** Build the stepped anchored stone service plinth (`y = 0`) and triangulated 3-leg lattice mast. */
function addPlinthAndLatticeTower(acc: MeshAcc): void {
  // Stepped octagonal anchored stone service plinth resting flush on y = 0.000 m (`~5.4 m` wide).
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    Math.PI / 24,
    [
      { y: 0.0, rx: 2.68, rz: 2.68 },
      { y: 0.48, rx: 2.54, rz: 2.54 },
      { y: 0.66, rx: 2.22, rz: 2.22 },
      { y: 1.62, rx: 1.92, rz: 1.92 },
      { y: 1.9, rx: 1.72, rz: 1.72 },
    ],
    (l) => (l === 1 || l === 3 ? MIRROR_RELAY_MATERIAL.trim : MIRROR_RELAY_MATERIAL.stone),
    MIRROR_RELAY_MATERIAL.stone,
    MIRROR_RELAY_MATERIAL.secondary,
    32,
  );

  // Projecting +z armored maintenance hatch vestibule & approach step (`z = +1.7..+2.68 m`).
  addClosedLoft(
    acc,
    [
      [pt(-0.68, 0.0, 1.96), pt(0.68, 0.0, 1.96), pt(0.68, 0.0, 2.68), pt(-0.68, 0.0, 2.68)],
      [pt(-0.6, 0.34, 1.98), pt(0.6, 0.34, 1.98), pt(0.6, 0.34, 2.6), pt(-0.6, 0.34, 2.6)],
    ],
    () => MIRROR_RELAY_MATERIAL.stone,
    MIRROR_RELAY_MATERIAL.stone,
    MIRROR_RELAY_MATERIAL.trim,
    24,
  );
  addClosedLoft(
    acc,
    [
      [pt(-0.5, 0.34, 1.76), pt(0.5, 0.34, 1.76), pt(0.5, 1.56, 1.76), pt(-0.5, 1.56, 1.76)],
      [pt(-0.42, 0.4, 2.34), pt(0.42, 0.4, 2.34), pt(0.42, 1.48, 2.18), pt(-0.42, 1.48, 2.18)],
    ],
    () => MIRROR_RELAY_MATERIAL.metal,
    MIRROR_RELAY_MATERIAL.metal,
    MIRROR_RELAY_MATERIAL.glass,
    26,
  );

  // Triangulated 3-leg structural metal lattice mast (`y = 1.85..7.65 m`, symmetric across x = 0!).
  const legAngles = [Math.PI / 2, Math.PI / 2 + TAU / 3, Math.PI / 2 + (2 * TAU) / 3];
  const rBot = 1.38;
  const rTop = 0.72;
  const bays = 4;

  for (let k = 0; k < 3; k++) {
    const a0 = at(legAngles, k);
    const a1 = at(legAngles, (k + 1) % 3);
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    // Main inclined tubular leg column.
    addStrut(
      acc,
      pt(c0 * rBot, 1.82, s0 * rBot),
      pt(c0 * rTop, 7.68, s0 * rTop),
      0.115,
      0.088,
      14,
      MIRROR_RELAY_MATERIAL.metal,
    );

    // 4 triangulated lattice X-bracing bays with non-coincident node offsets (0 non-manifold!).
    for (let b = 0; b < bays; b++) {
      const t0 = b / bays;
      const t1 = (b + 1) / bays;
      const y0 = 2.02 + t0 * 5.38;
      const y1 = 2.02 + t1 * 5.38;
      const r0 = rBot + (rTop - rBot) * t0;
      const r1 = rBot + (rTop - rBot) * t1;
      addStrut(
        acc,
        pt(c0 * r0 * 0.96, y0 + 0.04, s0 * r0 * 0.96),
        pt(c1 * r1 * 0.96, y1 - 0.04, s1 * r1 * 0.96),
        0.046,
        0.046,
        10,
        MIRROR_RELAY_MATERIAL.metal,
      );
      addStrut(
        acc,
        pt(c1 * r0 * 0.96, y0 + 0.08, s1 * r0 * 0.96),
        pt(c0 * r1 * 0.96, y1 - 0.08, s0 * r1 * 0.96),
        0.046,
        0.046,
        10,
        MIRROR_RELAY_MATERIAL.metal,
      );
    }
  }

  // Central optical power conduit shaft + 2 intermediate maintenance collar rings (`y = 1.85..7.8 m`).
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 1.84, rx: 0.46, rz: 0.46 },
      { y: 4.5, rx: 0.36, rz: 0.36 },
      { y: 7.45, rx: 0.34, rz: 0.34 },
      { y: 7.72, rx: 0.96, rz: 0.96 },
      { y: 8.15, rx: 1.04, rz: 1.04 },
      { y: 8.58, rx: 0.86, rz: 0.86 },
    ],
    (l) => {
      if (l === 3) return MIRROR_RELAY_MATERIAL.accent;
      if (l === 4) return MIRROR_RELAY_MATERIAL.primary;
      if (l === 2) return MIRROR_RELAY_MATERIAL.trim;
      return MIRROR_RELAY_MATERIAL.metal;
    },
    MIRROR_RELAY_MATERIAL.metal,
    MIRROR_RELAY_MATERIAL.secondary,
    38,
  );

  for (const ringY of [3.8, 5.75]) {
    const t = (ringY - 1.82) / (7.68 - 1.82);
    const rr = rBot + (rTop - rBot) * t;
    addRevolvedRing(
      acc,
      24,
      0,
      [
        { r: rr - 0.08, y: ringY - 0.05 },
        { r: rr + 0.06, y: ringY - 0.05 },
        { r: rr + 0.06, y: ringY + 0.05 },
        { r: rr - 0.08, y: ringY + 0.05 },
      ],
      (s) => (s % 8 === 0 ? MIRROR_RELAY_MATERIAL.accent : MIRROR_RELAY_MATERIAL.trim),
      34,
    );
  }
}

/** Build the azimuth-elevation gimbal yoke, rear `-z` counterweights, and `+z` parabolic mirror dish. */
function addGimbalAndParabolicMirror(acc: MeshAcc): void {
  // Elevation pivot hub centre `(0, 10.15, 0.15)` tilted `24 deg` upward toward `+z` optical boresight!
  const cx = 0;
  const cy = 10.15;
  const cz = 0.12;
  const pitchRad = (24 * Math.PI) / 180; // Tilts boresight `+z` gently skyward (`+z` + `+y`)!
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);

  // Transform dish-local `(lx, ly, lz)` (where `+lz` is optical boresight outward!) to world `(x, y, z)`.
  const dishToWorld = (lx: number, ly: number, lz: number): Vec3 =>
    pt(cx + lx, cy + ly * cp + lz * sp, cz - ly * sp + lz * cp);

  // Twin splayed elevation gimbal yoke arms rising from the turret (`y = 8.45 m`) to the dish trunnions.
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      pt(side * 0.72, 8.42, 0.0),
      pt(side * 1.56, 10.15, 0.12),
      0.16,
      0.14,
      14,
      MIRROR_RELAY_MATERIAL.primary,
    );
    // Trunnion bearing cap housing on each yoke arm.
    addStrut(
      acc,
      pt(side * 1.38, 10.15, 0.12),
      pt(side * 1.72, 10.15, 0.12),
      0.24,
      0.21,
      16,
      MIRROR_RELAY_MATERIAL.trim,
    );
  }

  // Elevation drive axle connecting both yoke arms behind the reflector vertex.
  addStrut(
    acc,
    pt(-1.42, 10.15, 0.12),
    pt(1.42, 10.15, 0.12),
    0.15,
    0.15,
    16,
    MIRROR_RELAY_MATERIAL.metal,
  );

  // Rear `-z` counterweight boom arms + twin heavy cylindrical counterweight drums!
  for (const side of [-1, 1] as const) {
    addStrut(
      acc,
      dishToWorld(side * 0.78, 0, -0.18),
      dishToWorld(side * 0.78, 0, -1.68),
      0.085,
      0.075,
      12,
      MIRROR_RELAY_MATERIAL.metal,
    );
    const drumRings: Vec3[][] = [];
    const drumSlices: readonly { z: number; r: number }[] = [
      { z: -1.35, r: 0.24 },
      { z: -1.42, r: 0.34 },
      { z: -1.86, r: 0.34 },
      { z: -1.94, r: 0.22 },
    ];
    for (const sl of drumSlices) {
      const ring: Vec3[] = [];
      for (let s = 0; s < 16; s++) {
        const a = (s / 16) * TAU;
        ring.push(dishToWorld(side * 0.78 + Math.cos(a) * sl.r, Math.sin(a) * sl.r, sl.z));
      }
      drumRings.push(ring);
    }
    addClosedLoft(
      acc,
      drumRings,
      (r) => (r === 1 ? MIRROR_RELAY_MATERIAL.accent : MIRROR_RELAY_MATERIAL.secondary),
      MIRROR_RELAY_MATERIAL.trim,
      MIRROR_RELAY_MATERIAL.trim,
      38,
    );
  }

  // Large concave parabolic `glass`/`metal` optical mirror dish (`R = 2.48 m`, reaching `y = 12.80 m`)!
  // Built as a closed thick parabolic shell (front concave mirror surface -> rim bevel -> back hull -> hub).
  const sectors = 56;
  const rMax = 2.48;
  const depthK = 0.135; // Concave paraboloid curvature (`lz = depthK * r^2`)
  const shellProfile: readonly { r: number; lz: number; mat: MirrorRelayMaterialId }[] = [
    // Front concave mirror face from center hub outward to perimeter bezel.
    { r: 0.34, lz: 0.14 + depthK * 0.34 * 0.34, mat: MIRROR_RELAY_MATERIAL.metal },
    { r: 0.68, lz: 0.14 + depthK * 0.68 * 0.68, mat: MIRROR_RELAY_MATERIAL.glass },
    { r: 1.06, lz: 0.14 + depthK * 1.06 * 1.06, mat: MIRROR_RELAY_MATERIAL.glass },
    { r: 1.46, lz: 0.14 + depthK * 1.46 * 1.46, mat: MIRROR_RELAY_MATERIAL.glass },
    { r: 1.88, lz: 0.14 + depthK * 1.88 * 1.88, mat: MIRROR_RELAY_MATERIAL.glass },
    { r: 2.34, lz: 0.14 + depthK * 2.34 * 2.34, mat: MIRROR_RELAY_MATERIAL.glass },
    // Perimeter optical bezel rim & calibration edge.
    { r: rMax, lz: 0.18 + depthK * rMax * rMax, mat: MIRROR_RELAY_MATERIAL.trim },
    { r: rMax + 0.04, lz: 0.02 + depthK * rMax * rMax, mat: MIRROR_RELAY_MATERIAL.accent },
    // Back structural aerodynamic backing shell returning to rear hub.
    { r: 2.28, lz: -0.14 + depthK * 2.28 * 2.28, mat: MIRROR_RELAY_MATERIAL.primary },
    { r: 1.84, lz: -0.19 + depthK * 1.84 * 1.84, mat: MIRROR_RELAY_MATERIAL.primary },
    { r: 1.38, lz: -0.23 + depthK * 1.38 * 1.38, mat: MIRROR_RELAY_MATERIAL.primary },
    { r: 0.88, lz: -0.26 + depthK * 0.88 * 0.88, mat: MIRROR_RELAY_MATERIAL.secondary },
    { r: 0.42, lz: -0.3, mat: MIRROR_RELAY_MATERIAL.metal },
  ];

  const dishRings: Vec3[][] = shellProfile.map((prof) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < sectors; s++) {
      const a = (s / sectors) * TAU;
      ring.push(dishToWorld(Math.cos(a) * prof.r, Math.sin(a) * prof.r, prof.lz));
    }
    return ring;
  });

  addClosedLoft(
    acc,
    dishRings,
    (r, s) => {
      const p = at(shellProfile, r);
      if (r === 6 && s % 14 === 0) return MIRROR_RELAY_MATERIAL.accent;
      return p.mat;
    },
    MIRROR_RELAY_MATERIAL.metal,
    MIRROR_RELAY_MATERIAL.metal,
    42,
  );

  // 16 radial metal stiffening ribs bolted across the rear face of the parabolic reflector dish!
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      dishToWorld(ca * 0.48, sa * 0.48, -0.26),
      dishToWorld(ca * 2.32, sa * 2.32, -0.08 + depthK * 2.32 * 2.32),
      0.055,
      0.042,
      10,
      MIRROR_RELAY_MATERIAL.metal,
    );
  }

  // Forward `+z` secondary optical receiver horn & 3-strut focal tripod suspended in front of the dish!
  const focalZ = 1.92;
  const hornRings: Vec3[][] = [];
  const hornLayers: readonly { z: number; r: number }[] = [
    { z: focalZ - 0.16, r: 0.34 },
    { z: focalZ + 0.04, r: 0.28 },
    { z: focalZ + 0.32, r: 0.18 },
    { z: focalZ + 0.44, r: 0.05 },
  ];
  for (const hl of hornLayers) {
    const ring: Vec3[] = [];
    for (let s = 0; s < 16; s++) {
      const a = (s / 16) * TAU;
      ring.push(dishToWorld(Math.cos(a) * hl.r, Math.sin(a) * hl.r, hl.z));
    }
    hornRings.push(ring);
  }
  addClosedLoft(
    acc,
    hornRings,
    (r) => (r === 1 ? MIRROR_RELAY_MATERIAL.accent : MIRROR_RELAY_MATERIAL.primary),
    MIRROR_RELAY_MATERIAL.glass,
    MIRROR_RELAY_MATERIAL.accent,
    38,
  );

  // 3 focal tripod legs spanning from dish bezel (`r = 2.15 m`) to the receiver horn collar.
  for (let k = 0; k < 3; k++) {
    const a = Math.PI / 2 + (k / 3) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      dishToWorld(ca * 2.18, sa * 2.18, 0.16 + depthK * 2.18 * 2.18),
      dishToWorld(ca * 0.26, sa * 0.26, focalZ + 0.06),
      0.045,
      0.036,
      10,
      MIRROR_RELAY_MATERIAL.metal,
    );
  }

  // Zenith optical alignment sensor fin reaching exact `y = 12.80 m` at the top rim of the dish!
  addStackedPolygon(
    acc,
    0,
    -0.52,
    12,
    0,
    [
      { y: 12.18, rx: 0.11, rz: 0.11 },
      { y: 12.56, rx: 0.08, rz: 0.08 },
      { y: MIRROR_RELAY_SIZE.heightM, rx: 0.03, rz: 0.03 },
    ],
    (l) => (l === 1 ? MIRROR_RELAY_MATERIAL.accent : MIRROR_RELAY_MATERIAL.metal),
    MIRROR_RELAY_MATERIAL.metal,
    MIRROR_RELAY_MATERIAL.accent,
    36,
  );
}

/** Build the complete Optical Heliostat & Solar-Mirror Relay Tower model `{ mesh, materials }`. */
export function buildMirrorRelayModel(): MirrorRelayModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addPlinthAndLatticeTower(acc);
  addGimbalAndParabolicMirror(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: MIRROR_RELAY_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildMirrorRelay(): SourceMesh {
  return buildMirrorRelayModel().mesh;
}

export default buildMirrorRelayModel;
