// Procedural Atmospheric Telemetry Mast & Tethered Sounding Aerostat generator (`ModelKind = 'station'`).
//
// Highland & Ringworld atmospheric station silhouette: a 4.8 m wide x 14.0 m tall x 4.8 m deep
// weather telemetry mast & tethered sounding balloon pairing with `?flags=wind-ribbons` & `?flags=weather`:
//   - Heavy anchored stepped stone tripod foundation plinth resting flush on `y = 0.000 m` with
//     3 radiating stone anchor pads and a projecting `+z` equipment cabinet
//   - Tapered structural metal telemetry mast + 3 inclined tripod bracing legs rising to `y = 8.4 m`
//     with twin angled `+z`-facing solar telemetry wing panels
//   - Upper anemometer cross-arms (`y = 7.45 m`) with 4 perimeter cup assemblies & `+z` directional
//     wind-vane bore arrow + tail fin
//   - Tension tether cable rising to a ribbed faceted `glass`/fabric atmospheric sounding aerostat
//     sphere (`y = 9.90..14.00 m`, radius `1.95 m`) with equatorial stabilizing ring, 12 meridian
//     pressure ribs, and 3 rear aerodynamic tail fins
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   wind-vane bore & equipment bay facing +z, symmetric across x = 0, CCW outward triangles on
//   closed 2-manifold solids. No colour is stored; looks come from per-model material names and
//   the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const WEATHER_MAST_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `WEATHER_MAST_MATERIALS`. */
export const WEATHER_MAST_MATERIAL = {
  /** Sounding aerostat envelope gore panels, telemetry housing shroud, and stabilizer fins. */
  primary: 0,
  /** Recessed electronics cabinet bay, solar array backing frames, and aerostat lower gondola. */
  secondary: 1,
  /** Aerostat aviation visibility bands, wind-vane chevron, and zenith pressure-valve cap. */
  accent: 2,
  /** Tapered telemetry mast, tripod anchor legs, anemometer cross-arms, and tether cable. */
  metal: 3,
  /** Aerostat meridian structural ribs, equatorial collar ring, and solar panel bezels. */
  trim: 4,
  /** Heavy stepped octagonal anchored alpine stone plinth and 3 tripod anchor footings. */
  stone: 5,
  /** Translucent glass-fabric upper aerostat skylight gores and photovoltaic solar cell panes. */
  glass: 6,
} as const;

export type WeatherMastMaterialId =
  (typeof WEATHER_MAST_MATERIAL)[keyof typeof WEATHER_MAST_MATERIAL];

/** Nominal bounding dimensions of the Atmospheric Telemetry Mast & Aerostat (metres). */
export const WEATHER_MAST_SIZE = {
  widthM: 4.8,
  heightM: 14.0,
  depthM: 4.8,
} as const;

export interface WeatherMastModel {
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
  readonly mat: WeatherMastMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: WeatherMastMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => WeatherMastMaterialId,
  capStartMat: WeatherMastMaterialId,
  capEndMat: WeatherMastMaterialId,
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
  sideMatFn: (layerIdx: number, sideIdx: number) => WeatherMastMaterialId,
  botMat: WeatherMastMaterialId,
  topMat: WeatherMastMaterialId,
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

/** Emit a closed strut between two 3D points. */
function addStrut(
  acc: MeshAcc,
  a: Vec3,
  b: Vec3,
  rA: number,
  rB: number,
  sides: number,
  mat: WeatherMastMaterialId,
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
  matFn: (sectorIdx: number, profIdx: number) => WeatherMastMaterialId,
  creaseDeg = 38,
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

/** Build the anchored tripod stone plinth (`y = 0`), telemetry mast, solar panels, and anemometer arms. */
function addTripodPlinthMastAndInstruments(acc: MeshAcc): void {
  // Central stepped octagonal stone pedestal resting flush on `y = 0.000 m`.
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    Math.PI / 16,
    [
      { y: 0.0, rx: 1.48, rz: 1.48 },
      { y: 0.42, rx: 1.38, rz: 1.38 },
      { y: 0.62, rx: 1.12, rz: 1.12 },
      { y: 1.24, rx: 0.96, rz: 0.96 },
    ],
    (l) => (l === 1 ? WEATHER_MAST_MATERIAL.trim : WEATHER_MAST_MATERIAL.stone),
    WEATHER_MAST_MATERIAL.stone,
    WEATHER_MAST_MATERIAL.secondary,
    32,
  );

  // 3 radiating anchored stone tripod footing pads grounded on `y = 0.000 m` (symmetric across x = 0!).
  const legAngles = [Math.PI / 2, Math.PI / 2 + TAU / 3, Math.PI / 2 + (2 * TAU) / 3];
  for (let k = 0; k < 3; k++) {
    const a = at(legAngles, k);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const fx = ca * 1.98;
    const fz = sa * 1.98;

    addStackedPolygon(
      acc,
      fx,
      fz,
      12,
      0,
      [
        { y: 0.0, rx: 0.46, rz: 0.46 },
        { y: 0.34, rx: 0.38, rz: 0.38 },
        { y: 0.56, rx: 0.24, rz: 0.24 },
      ],
      (l) => (l === 1 ? WEATHER_MAST_MATERIAL.trim : WEATHER_MAST_MATERIAL.stone),
      WEATHER_MAST_MATERIAL.stone,
      WEATHER_MAST_MATERIAL.metal,
      34,
    );

    // Inclined tripod structural leg strut bracing the central mast (`y = 0.48..4.65 m`).
    addStrut(
      acc,
      pt(fx * 0.96, 0.48, fz * 0.96),
      pt(ca * 0.28, 4.65, sa * 0.28),
      0.095,
      0.072,
      14,
      WEATHER_MAST_MATERIAL.metal,
    );
    // Horizontal lower tie-bar connecting the footing cleanly back to the central plinth.
    addStrut(
      acc,
      pt(fx * 0.88, 0.42, fz * 0.88),
      pt(ca * 1.05, 0.82, sa * 1.05),
      0.06,
      0.06,
      10,
      WEATHER_MAST_MATERIAL.metal,
    );
  }

  // Central tapered metal telemetry mast & winch collar housing (`y = 1.18..8.35 m`).
  addStackedPolygon(
    acc,
    0,
    0,
    24,
    0,
    [
      { y: 1.18, rx: 0.42, rz: 0.42 },
      { y: 2.35, rx: 0.34, rz: 0.34 },
      { y: 4.55, rx: 0.28, rz: 0.28 },
      { y: 4.88, rx: 0.38, rz: 0.38 },
      { y: 7.25, rx: 0.2, rz: 0.2 },
      { y: 7.72, rx: 0.3, rz: 0.3 },
      { y: 8.35, rx: 0.16, rz: 0.16 },
    ],
    (l) => {
      if (l === 2 || l === 4) return WEATHER_MAST_MATERIAL.accent;
      if (l === 3) return WEATHER_MAST_MATERIAL.primary;
      return WEATHER_MAST_MATERIAL.metal;
    },
    WEATHER_MAST_MATERIAL.metal,
    WEATHER_MAST_MATERIAL.trim,
    40,
  );

  // Projecting `+z` armored telemetry logger cabinet mounted on the lower mast (`z = +0.25..+0.92 m`).
  addClosedLoft(
    acc,
    [
      [pt(-0.42, 1.38, 0.22), pt(0.42, 1.38, 0.22), pt(0.42, 2.32, 0.22), pt(-0.42, 2.32, 0.22)],
      [pt(-0.36, 1.44, 0.92), pt(0.36, 1.44, 0.92), pt(0.36, 2.26, 0.82), pt(-0.36, 2.26, 0.82)],
    ],
    () => WEATHER_MAST_MATERIAL.secondary,
    WEATHER_MAST_MATERIAL.metal,
    WEATHER_MAST_MATERIAL.accent,
    26,
  );

  // Twin angled `+z`-facing photovoltaic solar telemetry wing panels (`y = 5.35 m`, span `4.2 m`)!
  for (const side of [-1, 1] as const) {
    const x0 = side * 0.38;
    const x1 = side * 2.12;
    addClosedLoft(
      acc,
      [
        [
          pt(Math.min(x0, x1), 5.05, -0.34),
          pt(Math.max(x0, x1), 5.05, -0.34),
          pt(Math.max(x0, x1), 5.75, 0.34),
          pt(Math.min(x0, x1), 5.75, 0.34),
        ],
        [
          pt(Math.min(x0, x1), 5.14, -0.43),
          pt(Math.max(x0, x1), 5.14, -0.43),
          pt(Math.max(x0, x1), 5.84, 0.25),
          pt(Math.min(x0, x1), 5.84, 0.25),
        ],
      ],
      (_r, s) => (s === 2 ? WEATHER_MAST_MATERIAL.trim : WEATHER_MAST_MATERIAL.secondary),
      WEATHER_MAST_MATERIAL.secondary,
      WEATHER_MAST_MATERIAL.glass,
      24,
    );
    // Support boom strut holding each solar wing cleanly to the central mast.
    addStrut(
      acc,
      pt(side * 0.22, 5.24, -0.05),
      pt(side * 1.42, 5.34, -0.06),
      0.05,
      0.04,
      10,
      WEATHER_MAST_MATERIAL.metal,
    );
  }

  // Upper anemometer cross-arms (`y = 7.45 m`, reach `±1.48 m`) with 4 cup assemblies + `+z` wind-vane!
  addStrut(acc, pt(-1.48, 7.45, 0), pt(1.48, 7.45, 0), 0.04, 0.04, 12, WEATHER_MAST_MATERIAL.metal);
  addStrut(
    acc,
    pt(0, 7.45, -1.25),
    pt(0, 7.45, 1.65),
    0.042,
    0.028,
    12,
    WEATHER_MAST_MATERIAL.accent,
  );
  // Vertical tail fin on `-z` end of the wind-vane arrow!
  addClosedLoft(
    acc,
    [
      [
        pt(-0.025, 7.22, -1.28),
        pt(0.025, 7.22, -1.28),
        pt(0.025, 7.76, -1.28),
        pt(-0.025, 7.76, -1.28),
      ],
      [
        pt(-0.025, 7.36, -0.78),
        pt(0.025, 7.36, -0.78),
        pt(0.025, 7.58, -0.78),
        pt(-0.025, 7.58, -0.78),
      ],
    ],
    () => WEATHER_MAST_MATERIAL.accent,
    WEATHER_MAST_MATERIAL.accent,
    WEATHER_MAST_MATERIAL.accent,
    24,
  );
  for (const [cx, cz] of [
    [-1.44, 0],
    [1.44, 0],
    [0, -1.12],
    [0, 1.12],
  ] as const) {
    addStackedPolygon(
      acc,
      cx,
      cz,
      12,
      0,
      [
        { y: 7.48, rx: 0.045, rz: 0.045 },
        { y: 7.68, rx: 0.11, rz: 0.11 },
        { y: 7.82, rx: 0.11, rz: 0.11 },
        { y: 7.88, rx: 0.04, rz: 0.04 },
      ],
      () => WEATHER_MAST_MATERIAL.accent,
      WEATHER_MAST_MATERIAL.metal,
      WEATHER_MAST_MATERIAL.trim,
      36,
    );
  }
}

/** Build the tension tether cable and ribbed faceted `glass`/fabric tethered sounding aerostat (`y = 14.00 m`). */
function addTetheredSoundingAerostat(acc: MeshAcc): void {
  // Tension tether cable rising from mast winch collar (`y = 8.28 m`) to aerostat lower gondola (`y = 9.95 m`).
  addStrut(acc, pt(0, 8.28, 0), pt(0, 9.95, 0), 0.036, 0.036, 12, WEATHER_MAST_MATERIAL.metal);

  // Under-balloon telemetry sonde basket suspended at `y = 9.85..10.35 m`.
  addStackedPolygon(
    acc,
    0,
    0,
    16,
    0,
    [
      { y: 9.86, rx: 0.34, rz: 0.34 },
      { y: 10.12, rx: 0.42, rz: 0.42 },
      { y: 10.38, rx: 0.3, rz: 0.3 },
    ],
    (l) => (l === 1 ? WEATHER_MAST_MATERIAL.accent : WEATHER_MAST_MATERIAL.secondary),
    WEATHER_MAST_MATERIAL.metal,
    WEATHER_MAST_MATERIAL.trim,
    36,
  );

  // Ribbed faceted `glass`/fabric atmospheric sounding aerostat sphere (`y = 10.32..14.00 m`, `r = 1.98 m`)!
  const cy = 12.16;
  const rSphere = 1.84; // `12.16 + 1.84 = exact 14.00 m`!
  const latSteps = 32;
  const lonSides = 56;
  const sphereRings: Vec3[][] = [];

  for (let i = 0; i <= latSteps; i++) {
    // Polar angle from `0.06 pi` (bottom neck) to `0.94 pi` (zenith valve cap) -> smooth closed caps!
    const phi = 0.06 * Math.PI + (i / latSteps) * 0.88 * Math.PI;
    const y = cy - Math.cos(phi) * rSphere;
    const rBase = Math.sin(phi) * rSphere;
    const ring: Vec3[] = [];
    for (let s = 0; s < lonSides; s++) {
      const a = (s / lonSides) * TAU;
      // Subtle 14-gore fluted structural pressure lobes along the aerostat envelope!
      const lobe = 1 + 0.025 * Math.abs(Math.sin(a * 7));
      const r = rBase * lobe;
      ring.push(pt(Math.cos(a) * r, y, Math.sin(a) * r));
    }
    sphereRings.push(ring);
  }

  addClosedLoft(
    acc,
    sphereRings,
    (r, s) => {
      // Meridian structural seam ribs (`s % 4 === 0`).
      if (s % 4 === 0) return WEATHER_MAST_MATERIAL.trim;
      // Equatorial aviation visibility accent belt (`r = 15 || r = 16`).
      if (r === 15 || r === 16) return WEATHER_MAST_MATERIAL.accent;
      // Translucent glass-fabric upper solar-heating skylight gores (`r = 20..26`).
      if (r >= 20 && r <= 26 && s % 2 === 1) return WEATHER_MAST_MATERIAL.glass;
      return WEATHER_MAST_MATERIAL.primary;
    },
    WEATHER_MAST_MATERIAL.metal,
    WEATHER_MAST_MATERIAL.accent,
    44,
  );

  // Equatorial structural stabilizing ring encircling the sounding aerostat (`y = 12.16 m`, `r = 2.02 m`).
  addRevolvedRing(
    acc,
    56,
    0,
    [
      { r: 1.92, y: cy - 0.07 },
      { r: 2.04, y: cy - 0.04 },
      { r: 2.04, y: cy + 0.04 },
      { r: 1.92, y: cy + 0.07 },
    ],
    (s) => (s % 14 === 0 ? WEATHER_MAST_MATERIAL.accent : WEATHER_MAST_MATERIAL.trim),
    38,
  );

  // 3 outward aerodynamic stabilizer fins (symmetric across x = 0!) reaching `width = 4.80 m`!
  const finAngles = [Math.PI / 2 + TAU / 3, Math.PI / 2 + (2 * TAU) / 3, Math.PI / 2];
  for (let k = 0; k < 3; k++) {
    const a = at(finAngles, k);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const tz = ca;
    const r0 = 1.65;
    const r1 = 2.4; // `2.40 * 2 = 4.80 m` nominal width/depth!
    addClosedLoft(
      acc,
      [
        [
          pt(ca * r0 + tx * 0.04, cy - 0.52, sa * r0 + tz * 0.04),
          pt(ca * r0 - tx * 0.04, cy - 0.52, sa * r0 - tz * 0.04),
          pt(ca * r0 - tx * 0.04, cy + 0.52, sa * r0 - tz * 0.04),
          pt(ca * r0 + tx * 0.04, cy + 0.52, sa * r0 + tz * 0.04),
        ],
        [
          pt(ca * r1 + tx * 0.02, cy - 0.28, sa * r1 + tz * 0.02),
          pt(ca * r1 - tx * 0.02, cy - 0.28, sa * r1 - tz * 0.02),
          pt(ca * r1 - tx * 0.02, cy + 0.28, sa * r1 - tz * 0.02),
          pt(ca * r1 + tx * 0.02, cy + 0.28, sa * r1 + tz * 0.02),
        ],
      ],
      () => WEATHER_MAST_MATERIAL.primary,
      WEATHER_MAST_MATERIAL.trim,
      WEATHER_MAST_MATERIAL.accent,
      26,
    );
  }
}

/** Build the complete Atmospheric Telemetry Mast & Sounding Aerostat model `{ mesh, materials }`. */
export function buildWeatherMastModel(): WeatherMastModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addTripodPlinthMastAndInstruments(acc);
  addTetheredSoundingAerostat(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: WEATHER_MAST_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildWeatherMast(): SourceMesh {
  return buildWeatherMastModel().mesh;
}

export default buildWeatherMastModel;
