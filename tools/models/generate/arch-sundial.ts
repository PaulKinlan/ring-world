// Procedural Ringworld Meridian Arch-Dial Sanctuary generator (`ModelKind = 'ruin'`).
//
// Monumental astronomical silhouette: a 14.0 m wide x 12.0 m tall x 8.0 m deep ancient Builder
// Meridian Arch-Dial Sanctuary (`ModelKind = 'ruin'`):
//   - Stepped carved stone terrace plinth (`14.0 m` wide x `8.0 m` deep) resting flush on y = 0,
//     with a projecting +z ceremonial approach stair ramp & recessed azimuth compass deck
//   - Paired monumental faceted sightline pylons (+/-x) inlaid with accent telemetry chevrons
//     and cantilevered metal equinox calibration arms
//   - Sweeping inclined meridian dial arch rising over the sanctuary to y = 12.00 m, crowned
//     with 11 graduated trim/accent solstice hour-marker fins along its outer spine
//   - Suspended metallic horizon-ring encircling the focal heart & a faceted glass solar-focus
//     prism cradled by 4 diagonal metal tension struts (dramatic dawn/dusk silhouette!)
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   ceremonial sightline approach facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ARCH_SUNDIAL_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ARCH_SUNDIAL_MATERIALS`. */
export const ARCH_SUNDIAL_MATERIAL = {
  /** Monolithic meridian arch rib blocks and upper pylon shafts. */
  primary: 0,
  /** Recessed sanctuary terrace deck, pylon shadow bays, and inner arch bevels. */
  secondary: 1,
  /** Carved solstice chevron bands, meridian zenith marker, and horizon ring ticks. */
  accent: 2,
  /** Suspended horizon-ring, equinox calibration arms, and prism cradle struts. */
  metal: 3,
  /** Graduated dial hour-marker fins, terrace stair treads, and arch cornice rails. */
  trim: 4,
  /** Stepped carved stone sanctuary plinth, pylon bases, and ceremonial approach stairs. */
  stone: 5,
  /** Central suspended faceted solar-focus prism crystal and deck sightline lens. */
  glass: 6,
} as const;

export type ArchSundialMaterialId =
  (typeof ARCH_SUNDIAL_MATERIAL)[keyof typeof ARCH_SUNDIAL_MATERIAL];

/** Nominal bounding dimensions of the Meridian Arch-Dial Sanctuary (metres). */
export const ARCH_SUNDIAL_SIZE = {
  widthM: 14.0,
  heightM: 12.0,
  depthM: 8.0,
} as const;

export interface ArchSundialModel {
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
  readonly mat: ArchSundialMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: ArchSundialMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => ArchSundialMaterialId,
  capStartMat: ArchSundialMaterialId,
  capEndMat: ArchSundialMaterialId,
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

/** Emit a closed cyclic revolved torus/ring around a tilted or horizontal plane. */
function addTiltedRing(
  acc: MeshAcc,
  sectors: number,
  center: Vec3,
  tiltXRad: number,
  profile: readonly { r: number; y: number }[],
  matFn: (sectorIdx: number, profIdx: number) => ArchSundialMaterialId,
  creaseDeg = 36,
): void {
  const pLen = profile.length;
  if (sectors < 3 || pLen < 3) return;
  const cosX = Math.cos(tiltXRad);
  const sinX = Math.sin(tiltXRad);
  const pts: Vec3[] = [];
  for (let i = 0; i < sectors; i++) {
    const a = (i / sectors) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (const pr of profile) {
      const lx = ca * pr.r;
      const ly = pr.y;
      const lz = sa * pr.r;
      const ry = ly * cosX - lz * sinX;
      const rz = ly * sinX + lz * cosX;
      pts.push(pt(center[0] + lx, center[1] + ry, center[2] + rz));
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
  sideMatFn: (layerIdx: number, sideIdx: number) => ArchSundialMaterialId,
  botMat: ArchSundialMaterialId,
  topMat: ArchSundialMaterialId,
  creaseDeg = 34,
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
  mat: ArchSundialMaterialId,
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

/** Build the stepped carved stone terrace plinth (`14.0 × 8.0 m`) and +z ceremonial approach stairs. */
function addSanctuaryPlinth(acc: MeshAcc): void {
  // Lower stepped stone foundation reaching x = +/-7.00 m, z = +/-3.45 m, flush on y = 0.000 m.
  const makeOctRect = (y: number, hx: number, hz: number, cut: number): Vec3[] => [
    pt(-hx + cut, y, -hz),
    pt(hx - cut, y, -hz),
    pt(hx, y, -hz + cut),
    pt(hx, y, hz - cut),
    pt(hx - cut, y, hz),
    pt(-hx + cut, y, hz),
    pt(-hx, y, hz - cut),
    pt(-hx, y, -hz + cut),
  ];

  addClosedLoft(
    acc,
    [
      makeOctRect(0.0, 7.0, 3.45, 1.05),
      makeOctRect(0.45, 6.85, 3.35, 1.0),
      makeOctRect(0.58, 6.52, 3.12, 0.94),
      makeOctRect(0.95, 6.32, 2.98, 0.88),
      makeOctRect(1.06, 6.08, 2.82, 0.84),
    ],
    (r) => (r === 1 || r === 3 ? ARCH_SUNDIAL_MATERIAL.trim : ARCH_SUNDIAL_MATERIAL.stone),
    ARCH_SUNDIAL_MATERIAL.stone,
    ARCH_SUNDIAL_MATERIAL.secondary,
    28,
  );

  // Projecting +z ceremonial approach steps reaching z = +4.45 m (depth = 3.45 + 4.45 = 7.90 m!).
  for (let s = 0; s < 4; s++) {
    const y0 = s * 0.26;
    const y1 = (s + 1) * 0.26;
    const zBack = 2.8;
    const zFront = 4.45 - s * 0.34;
    const hw = 2.45 - s * 0.16;
    addClosedLoft(
      acc,
      [
        [pt(-hw, y0, zBack), pt(hw, y0, zBack), pt(hw, y0, zFront), pt(-hw, y0, zFront)],
        [pt(-hw, y1, zBack), pt(hw, y1, zBack), pt(hw, y1, zFront), pt(-hw, y1, zFront)],
      ],
      () => ARCH_SUNDIAL_MATERIAL.stone,
      ARCH_SUNDIAL_MATERIAL.stone,
      ARCH_SUNDIAL_MATERIAL.trim,
      24,
    );
  }

  // Recessed central solar-noon medallion and inlaid glass sightline lens on sanctuary deck (`y = 1.06 m`).
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 1.04, rx: 2.35, rz: 2.35 },
      { y: 1.2, rx: 2.22, rz: 2.22 },
      { y: 1.26, rx: 1.98, rz: 1.98 },
    ],
    (l) => (l === 0 ? ARCH_SUNDIAL_MATERIAL.metal : ARCH_SUNDIAL_MATERIAL.accent),
    ARCH_SUNDIAL_MATERIAL.stone,
    ARCH_SUNDIAL_MATERIAL.secondary,
    34,
  );
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    0,
    [
      { y: 1.24, rx: 0.72, rz: 0.72 },
      { y: 1.38, rx: 0.62, rz: 0.62 },
      { y: 1.46, rx: 0.38, rz: 0.38 },
    ],
    (l) => (l === 0 ? ARCH_SUNDIAL_MATERIAL.trim : ARCH_SUNDIAL_MATERIAL.glass),
    ARCH_SUNDIAL_MATERIAL.metal,
    ARCH_SUNDIAL_MATERIAL.glass,
    38,
  );
}

/** Build the paired monumental sightline pylons (+/-x) and sweeping inclined meridian dial arch (`y = 12.0 m`). */
function addSightlinePylonsAndMeridianArch(acc: MeshAcc): void {
  // Paired monumental carved sightline pylons anchored at x = +/-5.25 m.
  for (const side of [-1, 1] as const) {
    const px = side * 5.25;
    const makePylon = (y: number, dxIn: number, dxOut: number, hz: number): Vec3[] => [
      pt(px - side * dxIn, y, -hz),
      pt(px + side * dxOut, y, -hz * 0.78),
      pt(px + side * dxOut, y, hz * 0.78),
      pt(px - side * dxIn, y, hz),
    ];
    addClosedLoft(
      acc,
      [
        makePylon(0.95, 0.85, 1.05, 1.42),
        makePylon(2.6, 0.72, 0.92, 1.24),
        makePylon(5.1, 0.58, 0.76, 1.02),
        makePylon(7.4, 0.44, 0.62, 0.82),
        makePylon(8.65, 0.32, 0.45, 0.62),
      ],
      (r, s) => {
        if (r === 2 && (s === 0 || s === 2)) return ARCH_SUNDIAL_MATERIAL.accent;
        if (r === 3) return ARCH_SUNDIAL_MATERIAL.trim;
        return r === 0 ? ARCH_SUNDIAL_MATERIAL.stone : ARCH_SUNDIAL_MATERIAL.primary;
      },
      ARCH_SUNDIAL_MATERIAL.stone,
      ARCH_SUNDIAL_MATERIAL.trim,
      28,
    );

    // Cantilevered bronze/metal equinox calibration pointer arms projecting inward from each pylon.
    addStrut(
      acc,
      pt(px - side * 0.45, 5.45, 0.0),
      pt(side * 3.12, 5.95, 0.0),
      0.16,
      0.085,
      12,
      ARCH_SUNDIAL_MATERIAL.metal,
    );
    addStrut(
      acc,
      pt(px - side * 0.38, 7.65, 0.0),
      pt(side * 3.85, 7.95, 0.0),
      0.12,
      0.065,
      10,
      ARCH_SUNDIAL_MATERIAL.metal,
    );
  }

  // Sweeping inclined meridian dial arch spanning x ∈ [-5.35, +5.35] up to y = 11.45 m
  // (tilted slightly forward along +z toward the solstice sky!).
  const archSteps = 56;
  const archRings: Vec3[][] = [];
  const archCenters: Vec3[] = [];
  const archNormals: Vec3[] = [];
  const tiltRad = 0.22; // gentle ceremonial tilt toward +z
  const cosTilt = Math.cos(tiltRad);
  const sinTilt = Math.sin(tiltRad);

  for (let i = 0; i <= archSteps; i++) {
    const u = i / archSteps; // 0 -> left pylon, 0.5 -> zenith, 1 -> right pylon
    const theta = Math.PI * (1 - u); // PI -> 0
    const rx = 5.35;
    const ry = 9.45;
    const lx = Math.cos(theta) * rx;
    const lyLocal = Math.sin(theta) * ry;
    const x = lx;
    const y = 2.0 + lyLocal * cosTilt;
    const z = -0.55 + lyLocal * sinTilt;
    archCenters.push(pt(x, y, z));

    // Radial outward direction in arch plane.
    const nxL = Math.cos(theta);
    const nyL = Math.sin(theta);
    const nOut = normalize3(nxL, nyL * cosTilt, nyL * sinTilt);
    archNormals.push(nOut);
    const binorm = normalize3(0, -sinTilt, cosTilt);

    const depthR = 0.56 - 0.12 * Math.sin(theta);
    const halfZ = 0.46 - 0.08 * Math.sin(theta);

    // 8-point chamfered architectural arch cross-section.
    const profile: readonly [number, number][] = [
      [-depthR, -halfZ * 0.65],
      [-depthR * 0.65, -halfZ],
      [depthR * 0.65, -halfZ],
      [depthR, -halfZ * 0.65],
      [depthR, halfZ * 0.65],
      [depthR * 0.65, halfZ],
      [-depthR * 0.65, halfZ],
      [-depthR, halfZ * 0.65],
    ];
    archRings.push(
      profile.map(([dr, dz]) =>
        pt(
          x + nOut[0] * dr + binorm[0] * dz,
          y + nOut[1] * dr + binorm[1] * dz,
          z + nOut[2] * dr + binorm[2] * dz,
        ),
      ),
    );
  }

  addClosedLoft(
    acc,
    archRings,
    (r, s) => {
      if (r === archSteps / 2 - 1 || r === archSteps / 2) return ARCH_SUNDIAL_MATERIAL.accent;
      if (s === 3 || s === 4) return ARCH_SUNDIAL_MATERIAL.trim;
      if (s === 0 || s === 7) return ARCH_SUNDIAL_MATERIAL.secondary;
      return r % 2 === 0 ? ARCH_SUNDIAL_MATERIAL.primary : ARCH_SUNDIAL_MATERIAL.secondary;
    },
    ARCH_SUNDIAL_MATERIAL.stone,
    ARCH_SUNDIAL_MATERIAL.stone,
    34,
  );

  // 11 graduated solstice hour-marker fins arrayed along the outer crest of the meridian arch
  // (center zenith fin reaches exact y = 12.00 m!).
  for (let k = 0; k < 11; k++) {
    const idx = Math.round(3 + (k / 10) * (archSteps - 6));
    const isZenith = k === 5;
    const c = at(archCenters, idx);
    const n = at(archNormals, idx);
    const finLen = isZenith ? 0.88 : 0.48;
    const pBase: Vec3 = [c[0] + n[0] * 0.48, c[1] + n[1] * 0.48, c[2] + n[2] * 0.48];
    const pTip: Vec3 = [
      c[0] + n[0] * (0.48 + finLen),
      Math.min(ARCH_SUNDIAL_SIZE.heightM, c[1] + n[1] * (0.48 + finLen)),
      c[2] + n[2] * (0.48 + finLen),
    ];
    addStrut(
      acc,
      pBase,
      pTip,
      isZenith ? 0.14 : 0.085,
      isZenith ? 0.05 : 0.035,
      12,
      isZenith ? ARCH_SUNDIAL_MATERIAL.accent : ARCH_SUNDIAL_MATERIAL.trim,
    );
  }
}

/** Build the suspended metallic horizon-ring, tension cradles, and central faceted glass solar-focus prism. */
function addHorizonRingAndSolarPrism(acc: MeshAcc): void {
  const focusCenter: Vec3 = [0, 5.95, 0.35];

  // Suspended tilted metallic horizon-ring encircling the sanctuary focal heart (`r = 3.05 m`).
  addTiltedRing(
    acc,
    64,
    focusCenter,
    -0.24,
    [
      { r: 2.86, y: -0.14 },
      { r: 3.16, y: -0.09 },
      { r: 3.16, y: 0.09 },
      { r: 2.86, y: 0.14 },
      { r: 2.74, y: 0.0 },
    ],
    (sec, profIdx) => {
      if (sec % 16 === 0 && (profIdx === 1 || profIdx === 2)) return ARCH_SUNDIAL_MATERIAL.accent;
      return profIdx === 3 || profIdx === 0
        ? ARCH_SUNDIAL_MATERIAL.trim
        : ARCH_SUNDIAL_MATERIAL.metal;
    },
    36,
  );

  // Secondary inner gimbal ring tilted opposite to create a striking armillary silhouette.
  addTiltedRing(
    acc,
    56,
    focusCenter,
    0.42,
    [
      { r: 1.72, y: -0.08 },
      { r: 1.88, y: -0.05 },
      { r: 1.88, y: 0.05 },
      { r: 1.72, y: 0.08 },
    ],
    (sec) => (sec % 14 === 0 ? ARCH_SUNDIAL_MATERIAL.accent : ARCH_SUNDIAL_MATERIAL.metal),
    36,
  );

  // 4 diagonal tension cradle struts locking the focal prism cleanly to the inner gimbal ring.
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * TAU + Math.PI / 4;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const rOuter = 1.76;
    const cosT = Math.cos(0.42);
    const sinT = Math.sin(0.42);
    const ox = ca * rOuter;
    const oy = -sa * rOuter * sinT;
    const oz = sa * rOuter * cosT;
    addStrut(
      acc,
      pt(focusCenter[0] + ox, focusCenter[1] + oy, focusCenter[2] + oz),
      pt(focusCenter[0] + ox * 0.42, focusCenter[1] + oy * 0.42, focusCenter[2] + oz * 0.42),
      0.065,
      0.048,
      8,
      ARCH_SUNDIAL_MATERIAL.metal,
    );
  }

  // Central suspended faceted glass solar-focus prism bipyramid crystal!
  addStackedPolygon(
    acc,
    focusCenter[0],
    focusCenter[2],
    12,
    0,
    [
      { y: focusCenter[1] - 1.38, rx: 0.04, rz: 0.04 },
      { y: focusCenter[1] - 0.72, rx: 0.56, rz: 0.56 },
      { y: focusCenter[1], rx: 0.88, rz: 0.88 },
      { y: focusCenter[1] + 0.72, rx: 0.56, rz: 0.56 },
      { y: focusCenter[1] + 1.38, rx: 0.04, rz: 0.04 },
    ],
    (l) => (l === 1 || l === 2 ? ARCH_SUNDIAL_MATERIAL.glass : ARCH_SUNDIAL_MATERIAL.accent),
    ARCH_SUNDIAL_MATERIAL.metal,
    ARCH_SUNDIAL_MATERIAL.metal,
    30,
  );
}

/** Build the complete Ringworld Meridian Arch-Dial Sanctuary model `{ mesh, materials }`. */
export function buildArchSundialModel(): ArchSundialModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addSanctuaryPlinth(acc);
  addSightlinePylonsAndMeridianArch(acc);
  addHorizonRingAndSolarPrism(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ARCH_SUNDIAL_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildArchSundial(): SourceMesh {
  return buildArchSundialModel().mesh;
}

export default buildArchSundialModel;
