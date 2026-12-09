// Procedural Geodesic Expedition Bivouac Dome & Solar Wing generator (`ModelKind = 'station'`).
//
// Expedition shelter silhouette: a 5.4 m wide x 3.8 m tall x 5.4 m deep portable geodesic
// bivouac dome & solar-power camp (`ModelKind = 'station'`):
//   - Octagonal insulated composite/stone base deck resting flush on y = 0 with 8 perimeter
//     leveling footpads and thermal skirt
//   - Faceted geodesic expedition shell dome (24-sided segmented dome + 12 curved external
//     structural ribs + 3 circumferential tension rings + crown skylight oculus)
//   - Projecting +z arched entry vestibule with insulated pressure-flap bezel, accent
//     beacon collar, and recessed faceted glass lantern viewport
//   - Twin angled dual solar-collector wings (+/-x out to x = +/-2.72 m) mounted on articulated
//     metal gimbal booms with framed photovoltaic arrays
//   - Collapsible rear telemetry & weather-beacon mast rising cleanly to y = 3.80 m with
//     dipole cross-arms and faceted glass/accent strobe cap
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   arched entry vestibule facing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and the
//   province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const EXPLORER_BIVOUAC_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `EXPLORER_BIVOUAC_MATERIALS`. */
export const EXPLORER_BIVOUAC_MATERIAL = {
  /** Insulated geodesic expedition shell panels and vestibule hood. */
  primary: 0,
  /** Dark photovoltaic solar-wing cells, recessed base thermal skirt, and lower panels. */
  secondary: 1,
  /** High-visibility expedition beacon stripes, vestibule collar, and mast strobe ring. */
  accent: 2,
  /** Geodesic exoskeleton ribs, tension purlins, solar gimbal booms, and beacon mast. */
  metal: 3,
  /** Solar panel frames, vestibule arch moldings, deck curb, and skylight bezel. */
  trim: 4,
  /** Insulated stone/ballast base deck & perimeter leveling footpads. */
  stone: 5,
  /** Vestibule lantern window, crown skylight oculus, and mast beacon crystal. */
  glass: 6,
} as const;

export type ExplorerBivouacMaterialId =
  (typeof EXPLORER_BIVOUAC_MATERIAL)[keyof typeof EXPLORER_BIVOUAC_MATERIAL];

/** Nominal bounding dimensions of the Geodesic Expedition Bivouac (metres). */
export const EXPLORER_BIVOUAC_SIZE = {
  widthM: 5.4,
  heightM: 3.8,
  depthM: 5.4,
} as const;

export interface ExplorerBivouacModel {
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
  readonly mat: ExplorerBivouacMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: ExplorerBivouacMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => ExplorerBivouacMaterialId,
  capStartMat: ExplorerBivouacMaterialId,
  capEndMat: ExplorerBivouacMaterialId,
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

/** Emit a closed cyclic revolved ring around the Y axis. */
function addRevolvedRing(
  acc: MeshAcc,
  sectors: number,
  phaseRad: number,
  profile: readonly { r: number; y: number }[],
  matFn: (sectorIdx: number, profIdx: number) => ExplorerBivouacMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => ExplorerBivouacMaterialId,
  botMat: ExplorerBivouacMaterialId,
  topMat: ExplorerBivouacMaterialId,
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
  mat: ExplorerBivouacMaterialId,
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

/** Build the insulated octagonal base deck (`r = 2.48 m`), perimeter footpads, and geodesic dome shell. */
function addBaseAndGeodesicShell(acc: MeshAcc): void {
  // Insulated octagonal ballast deck resting flush on y = 0.000 m.
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    Math.PI / 16,
    [
      { y: 0.0, rx: 2.48, rz: 2.48 },
      { y: 0.2, rx: 2.42, rz: 2.42 },
      { y: 0.34, rx: 2.28, rz: 2.28 },
    ],
    (l) => (l === 1 ? EXPLORER_BIVOUAC_MATERIAL.trim : EXPLORER_BIVOUAC_MATERIAL.stone),
    EXPLORER_BIVOUAC_MATERIAL.stone,
    EXPLORER_BIVOUAC_MATERIAL.secondary,
    30,
  );

  // 8 perimeter metal/stone leveling anchor pads gripping the ground around the base.
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU + Math.PI / 8;
    const px = Math.cos(a) * 2.45;
    const pz = Math.sin(a) * 2.45;
    addStackedPolygon(
      acc,
      px,
      pz,
      8,
      0,
      [
        { y: 0.0, rx: 0.22, rz: 0.22 },
        { y: 0.14, rx: 0.18, rz: 0.18 },
        { y: 0.38, rx: 0.12, rz: 0.12 },
      ],
      (l) => (l === 0 ? EXPLORER_BIVOUAC_MATERIAL.stone : EXPLORER_BIVOUAC_MATERIAL.metal),
      EXPLORER_BIVOUAC_MATERIAL.stone,
      EXPLORER_BIVOUAC_MATERIAL.trim,
      32,
    );
  }

  // Faceted geodesic expedition shell dome (`y = 0.32..2.65 m`, `24` sides, `7` latitude tiers).
  const domeLayers: { y: number; rx: number; rz: number }[] = [];
  const latSteps = 7;
  for (let i = 0; i <= latSteps; i++) {
    const phi = (i / latSteps) * (Math.PI * 0.48);
    const r = Math.max(0.42, 2.24 * Math.cos(phi));
    const y = 0.32 + 2.34 * Math.sin(phi) ** 0.94;
    domeLayers.push({ y, rx: r, rz: r });
  }
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    Math.PI / 24,
    domeLayers,
    (l, s) => {
      if (l === 0) return EXPLORER_BIVOUAC_MATERIAL.secondary;
      if (l === latSteps - 1) return EXPLORER_BIVOUAC_MATERIAL.glass;
      if (l === 3 && s % 4 === 0) return EXPLORER_BIVOUAC_MATERIAL.accent;
      return (l + s) % 2 === 0
        ? EXPLORER_BIVOUAC_MATERIAL.primary
        : EXPLORER_BIVOUAC_MATERIAL.secondary;
    },
    EXPLORER_BIVOUAC_MATERIAL.secondary,
    EXPLORER_BIVOUAC_MATERIAL.glass,
    26,
  );

  // 12 curved external geodesic meridian ribs hugging the dome shell.
  for (let m = 0; m < 12; m++) {
    const az = (m / 12) * TAU + Math.PI / 12;
    const caz = Math.cos(az);
    const saz = Math.sin(az);
    const tx = -saz;
    const tz = caz;
    const ribRings: Vec3[][] = [];
    const steps = 14;
    for (let k = 0; k <= steps; k++) {
      const phi = 0.04 + (k / steps) * (Math.PI * 0.44);
      const r = 2.28 * Math.cos(phi);
      const y = 0.32 + 2.38 * Math.sin(phi) ** 0.94;
      const nx = caz * Math.cos(phi);
      const ny = Math.sin(phi);
      const nz = saz * Math.cos(phi);
      const ring: Vec3[] = [];
      for (let s = 0; s < 10; s++) {
        const th = (s / 10) * TAU;
        const cth = Math.cos(th) * 0.045;
        const sth = Math.sin(th) * 0.055;
        ring.push(pt(caz * r + tx * cth + nx * sth, y + ny * sth, saz * r + tz * cth + nz * sth));
      }
      ribRings.push(ring);
    }
    addClosedLoft(
      acc,
      ribRings,
      () => EXPLORER_BIVOUAC_MATERIAL.metal,
      EXPLORER_BIVOUAC_MATERIAL.metal,
      EXPLORER_BIVOUAC_MATERIAL.metal,
      36,
    );
  }

  // 3 circumferential tension purlins + crown skylight collar ring.
  for (const [phi, mat] of [
    [0.38, EXPLORER_BIVOUAC_MATERIAL.metal],
    [0.78, EXPLORER_BIVOUAC_MATERIAL.trim],
    [1.18, EXPLORER_BIVOUAC_MATERIAL.accent],
  ] as const) {
    const r = 2.28 * Math.cos(phi);
    const y = 0.32 + 2.38 * Math.sin(phi) ** 0.94;
    addRevolvedRing(
      acc,
      24,
      0,
      [
        { r: r - 0.045, y: y - 0.04 },
        { r: r + 0.055, y: y - 0.03 },
        { r: r + 0.055, y: y + 0.03 },
        { r: r - 0.045, y: y + 0.04 },
      ],
      () => mat,
      36,
    );
  }
}

/** Build the projecting +z arched entry vestibule, dual solar-collector wings, and rear comms mast. */
function addVestibuleSolarWingsAndMast(acc: MeshAcc): void {
  // Projecting +z arched entry vestibule (`z = +1.65..+2.92 m`, extending cleanly toward +z!).
  const makeVestibuleRing = (z: number, hw: number, hSide: number, hPeak: number): Vec3[] => [
    pt(-hw, 0.0, z),
    pt(hw, 0.0, z),
    pt(hw, hSide, z),
    pt(hw * 0.58, hPeak, z),
    pt(-hw * 0.58, hPeak, z),
    pt(-hw, hSide, z),
  ];
  addClosedLoft(
    acc,
    [
      makeVestibuleRing(1.65, 1.02, 1.38, 1.88),
      makeVestibuleRing(2.42, 0.94, 1.28, 1.74),
      makeVestibuleRing(2.86, 0.82, 1.12, 1.54),
    ],
    (r, s) => {
      if (r === 1 && (s === 2 || s === 3 || s === 4)) return EXPLORER_BIVOUAC_MATERIAL.accent;
      return s === 0 ? EXPLORER_BIVOUAC_MATERIAL.stone : EXPLORER_BIVOUAC_MATERIAL.primary;
    },
    EXPLORER_BIVOUAC_MATERIAL.secondary,
    EXPLORER_BIVOUAC_MATERIAL.trim,
    30,
  );

  // Recessed glass lantern viewport & insulated hatch frame on the +z vestibule front.
  addClosedLoft(
    acc,
    [
      [pt(-0.52, 0.34, 2.84), pt(0.52, 0.34, 2.84), pt(0.52, 1.28, 2.84), pt(-0.52, 1.28, 2.84)],
      [pt(-0.46, 0.4, 2.91), pt(0.46, 0.4, 2.91), pt(0.46, 1.22, 2.91), pt(-0.46, 1.22, 2.91)],
    ],
    () => EXPLORER_BIVOUAC_MATERIAL.trim,
    EXPLORER_BIVOUAC_MATERIAL.metal,
    EXPLORER_BIVOUAC_MATERIAL.glass,
    24,
  );

  // Twin angled dual solar-collector wings flanking +/-x out to x = +/-2.74 m (`width = 5.48 m`!).
  for (const side of [-1, 1] as const) {
    // Articulated metal gimbal boom mounting each solar wing cleanly to the base deck.
    addStrut(
      acc,
      pt(side * 1.92, 0.42, -0.35),
      pt(side * 2.38, 1.38, -0.35),
      0.065,
      0.055,
      10,
      EXPLORER_BIVOUAC_MATERIAL.metal,
    );
    addStrut(
      acc,
      pt(side * 2.15, 0.25, -0.35),
      pt(side * 2.38, 1.15, -0.35),
      0.048,
      0.042,
      8,
      EXPLORER_BIVOUAC_MATERIAL.metal,
    );

    // Angled dual photovoltaic collector wing plate tilted toward the Ringworld sun.
    const xIn = side * 1.88;
    const xOut = side * 2.74;
    const yIn = 1.62;
    const yOut = 1.18;
    const thick = 0.055;
    const z0 = -1.28;
    const z1 = 0.56;
    addClosedLoft(
      acc,
      [
        [
          pt(xIn, yIn - thick, z0),
          pt(xOut, yOut - thick, z0),
          pt(xOut, yOut - thick, z1),
          pt(xIn, yIn - thick, z1),
        ],
        [pt(xIn, yIn, z0), pt(xOut, yOut, z0), pt(xOut, yOut, z1), pt(xIn, yIn, z1)],
      ],
      () => EXPLORER_BIVOUAC_MATERIAL.trim,
      EXPLORER_BIVOUAC_MATERIAL.metal,
      EXPLORER_BIVOUAC_MATERIAL.secondary,
      24,
    );
  }

  // Rear collapsible expedition comms & weather-beacon mast rising cleanly to y = 3.80 m!
  addStackedPolygon(
    acc,
    0,
    -2.25,
    12,
    0,
    [
      { y: 0.3, rx: 0.14, rz: 0.14 },
      { y: 1.55, rx: 0.1, rz: 0.1 },
      { y: 2.85, rx: 0.065, rz: 0.065 },
      { y: 3.32, rx: 0.12, rz: 0.12 },
      { y: 3.56, rx: 0.12, rz: 0.12 },
      { y: EXPLORER_BIVOUAC_SIZE.heightM, rx: 0.03, rz: 0.03 },
    ],
    (l) => {
      if (l === 3) return EXPLORER_BIVOUAC_MATERIAL.glass;
      if (l === 4) return EXPLORER_BIVOUAC_MATERIAL.accent;
      return EXPLORER_BIVOUAC_MATERIAL.metal;
    },
    EXPLORER_BIVOUAC_MATERIAL.metal,
    EXPLORER_BIVOUAC_MATERIAL.accent,
    36,
  );
  // Horizontal dipole weather/comms cross-arm & diagonal mast brace back to dome shoulder.
  addStrut(
    acc,
    pt(-0.55, 3.12, -2.25),
    pt(0.55, 3.12, -2.25),
    0.025,
    0.025,
    8,
    EXPLORER_BIVOUAC_MATERIAL.metal,
  );
  addStrut(
    acc,
    pt(0, 1.92, -2.22),
    pt(0, 1.98, -1.55),
    0.036,
    0.036,
    8,
    EXPLORER_BIVOUAC_MATERIAL.metal,
  );
}

/** Build the complete Geodesic Expedition Bivouac model `{ mesh, materials }`. */
export function buildExplorerBivouacModel(): ExplorerBivouacModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addBaseAndGeodesicShell(acc);
  addVestibuleSolarWingsAndMast(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: EXPLORER_BIVOUAC_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildExplorerBivouac(): SourceMesh {
  return buildExplorerBivouacModel().mesh;
}

export default buildExplorerBivouacModel;
