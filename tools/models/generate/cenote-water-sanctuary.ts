// Procedural Cenote Water Sanctuary generator (`ModelKind = 'ruin'`).
//
// Stepped limestone cenote-rim sanctuary pairing with `limestone-cenotes-v1`: a ~9.6 m wide x
// 10.8 m tall x 11.2 m deep karst water-temple landmark:
//   - 4-tier stepped terraced limestone descending plinth grounded flush on `y = 0.000 m`, framing
//     a recessed turquoise translucent `glass` cenote mirror-pool altar basin & radial water channels
//   - Projecting `+z` ceremonial stepped causeway (`maxZ > |minZ|`) flanked by stepped limestone
//     balustrade walls, twin carved portal stelae, and water-offering bowl finials
//   - 4 tall carved stepped monolith pillars at `(±2.45, ±2.45)` with fluted shafts, tiered karst
//     capitals, and inlaid accent solar-water glyph medallions
//   - Sculpted 4-way limestone entablature frame with cantilevered eaves and 4 diagonal bronze
//     rainwater overflow spouts
//   - Translucent `glass` rainwater-basin roof canopy: an inverted faceted translucent skylight
//     funnel & stepped crystalline rain-catchment vault cradled by bronze meridian ribs, crowned
//     by a zenith rainfall collector finial reaching exact `y = 10.80 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   ceremonial stepped causeway facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const CENOTE_WATER_SANCTUARY_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `CENOTE_WATER_SANCTUARY_MATERIALS`. */
export const CENOTE_WATER_SANCTUARY_MATERIAL = {
  /** Upper terrace slabs, carved limestone entablature beams, and cantilevered canopy eaves. */
  primary: 0,
  /** Recessed moss-dark water-catchment channels, inner basin curb, and shadowed roof soffits. */
  secondary: 1,
  /** Carved glyph medallions, causeway bowl finials, spout collars, and zenith rain-spire finial. */
  accent: 2,
  /** Diagonal bronze rainwater overflow spouts, suspended offering ring, and canopy tie ribs. */
  metal: 3,
  /** 4 tall carved stepped monolith pillar shafts, capitals, and entablature fascia trim. */
  trim: 4,
  /** Grounded 4-tier stepped limestone plinth, corner karst buttresses, and `+z` ceremonial causeway. */
  stone: 5,
  /** Recessed sanctuary cenote mirror-pool glazing and translucent rainwater-basin roof canopy vault. */
  glass: 6,
} as const;

export type CenoteWaterSanctuaryMaterialId =
  (typeof CENOTE_WATER_SANCTUARY_MATERIAL)[keyof typeof CENOTE_WATER_SANCTUARY_MATERIAL];

/** Nominal bounding dimensions of the Cenote Water Sanctuary (metres). */
export const CENOTE_WATER_SANCTUARY_SIZE = {
  widthM: 9.6,
  heightM: 10.8,
  depthM: 11.2,
} as const;

export interface CenoteWaterSanctuaryModel {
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
  readonly mat: CenoteWaterSanctuaryMaterialId;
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

function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function emitSolid(acc: MeshAcc, verts: readonly Vec3[], tris: readonly TriSpec[]): void {
  const baseIdx = acc.positions.length / 3;
  const fverts = verts.map((v) => pt(v[0], v[1], v[2]));
  let vol6 = 0;
  for (const t of tris) {
    const a = at(fverts, t.a);
    const b = at(fverts, t.b);
    const c = at(fverts, t.c);
    vol6 +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) +
      a[1] * (b[2] * c[0] - b[0] * c[2]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  const flip = vol6 < 0;
  let cursor = baseIdx;
  for (const t of tris) {
    const a = at(fverts, t.a);
    const b = at(fverts, flip ? t.c : t.b);
    const c = at(fverts, flip ? t.b : t.c);
    const uvA = t.uvA;
    const uvB = flip ? t.uvC : t.uvB;
    const uvC = flip ? t.uvB : t.uvC;
    const n = normalize3(...cross3(sub3(b, a), sub3(c, a)));
    for (const [v, uv] of [
      [a, uvA],
      [b, uvB],
      [c, uvC],
    ] as const) {
      acc.positions.push(v[0], v[1], v[2]);
      acc.normals.push(f32(n[0]), f32(n[1]), f32(n[2]));
      acc.uvs.push(f32(clamp01(uv[0])), f32(clamp01(uv[1])));
      acc.materialIds.push(t.mat);
    }
    acc.indices.push(cursor, cursor + 1, cursor + 2);
    cursor += 3;
  }
}

function addBox(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  mat: CenoteWaterSanctuaryMaterialId,
  rotY = 0,
): void {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  const local: readonly Vec3[] = [
    [-hx, -hy, -hz],
    [hx, -hy, -hz],
    [hx, hy, -hz],
    [-hx, hy, -hz],
    [-hx, -hy, hz],
    [hx, -hy, hz],
    [hx, hy, hz],
    [-hx, hy, hz],
  ];
  const verts = local.map(([x, y, z]): Vec3 => [cx + x * c + z * s, cy + y, cz - x * s + z * c]);
  const faces: readonly (readonly [number, number, number, number])[] = [
    [4, 5, 6, 7],
    [1, 0, 3, 2],
    [5, 1, 2, 6],
    [0, 4, 7, 3],
    [7, 6, 2, 3],
    [0, 1, 5, 4],
  ];
  const tris: TriSpec[] = [];
  for (const [a, b, c0, d] of faces) {
    tris.push(
      { a, b, c: c0, uvA: [0, 0], uvB: [1, 0], uvC: [1, 1], mat },
      { a, b: c0, c: d, uvA: [0, 0], uvB: [1, 1], uvC: [0, 1], mat },
    );
  }
  emitSolid(acc, verts, tris);
}

interface LatheRing {
  readonly y: number;
  readonly r: number;
  readonly mat?: CenoteWaterSanctuaryMaterialId;
}

function addLathe(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  rings: readonly LatheRing[],
  defaultMat: CenoteWaterSanctuaryMaterialId,
  phase = 0,
): void {
  const verts: Vec3[] = [];
  const ringStarts: number[] = [];
  for (const ring of rings) {
    ringStarts.push(verts.length);
    for (let i = 0; i < sides; i++) {
      const a = phase + (i / sides) * TAU;
      verts.push([cx + Math.cos(a) * ring.r, ring.y, cz + Math.sin(a) * ring.r]);
    }
  }
  const botCenter = verts.length;
  verts.push([cx, at(rings, 0).y, cz]);
  const topCenter = verts.length;
  verts.push([cx, at(rings, rings.length - 1).y, cz]);

  const tris: TriSpec[] = [];
  const botMat = at(rings, 0).mat ?? defaultMat;
  const topMat = at(rings, rings.length - 1).mat ?? defaultMat;

  const r0 = at(ringStarts, 0);
  const rLast = at(ringStarts, rings.length - 1);
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push({
      a: botCenter,
      b: r0 + i,
      c: r0 + next,
      uvA: [0.5, 0.5],
      uvB: [u0, 0],
      uvC: [u1, 0],
      mat: botMat,
    });
    tris.push({
      a: topCenter,
      b: rLast + next,
      c: rLast + i,
      uvA: [0.5, 0.5],
      uvB: [u1, 1],
      uvC: [u0, 1],
      mat: topMat,
    });
  }

  for (let k = 0; k < rings.length - 1; k++) {
    const s0 = at(ringStarts, k);
    const s1 = at(ringStarts, k + 1);
    const v0 = k / Math.max(1, rings.length - 1);
    const v1 = (k + 1) / Math.max(1, rings.length - 1);
    const segMat = at(rings, k).mat ?? defaultMat;
    for (let i = 0; i < sides; i++) {
      const next = (i + 1) % sides;
      const u0 = i / sides;
      const u1 = (i + 1) / sides;
      tris.push(
        {
          a: s0 + i,
          b: s1 + i,
          c: s1 + next,
          uvA: [u0, v0],
          uvB: [u0, v1],
          uvC: [u1, v1],
          mat: segMat,
        },
        {
          a: s0 + i,
          b: s1 + next,
          c: s0 + next,
          uvA: [u0, v0],
          uvB: [u1, v1],
          uvC: [u1, v0],
          mat: segMat,
        },
      );
    }
  }
  emitSolid(acc, verts, tris);
}

/**
 * Closed thick-shell translucent `glass` rainwater-basin roof canopy:
 * an octagonal inverted rain-catchment funnel surrounding a faceted crystalline zenith dome.
 */
function addRainwaterBasinCanopy(
  acc: MeshAcc,
  cx: number,
  cz: number,
  outerR: number,
  innerR: number,
  eaveY: number,
  troughY: number,
  thick: number,
  sides: number,
  glassMat: CenoteWaterSanctuaryMaterialId,
  trimMat: CenoteWaterSanctuaryMaterialId,
): void {
  const phase = Math.PI / sides;
  // Closed toroidal-ring profile: outer eave top -> sloped funnel top -> inner ring -> inner lip ->
  // underside returning to outer eave lip (open oculus in the center so rainwater drips into pool!).
  const profile: readonly { r: number; y: number; mat: CenoteWaterSanctuaryMaterialId }[] = [
    { r: outerR, y: eaveY, mat: glassMat },
    { r: outerR * 0.72 + innerR * 0.28, y: eaveY * 0.62 + troughY * 0.38, mat: glassMat },
    { r: outerR * 0.36 + innerR * 0.64, y: eaveY * 0.24 + troughY * 0.76, mat: glassMat },
    { r: innerR, y: troughY, mat: trimMat },
    { r: innerR - 0.06, y: troughY - thick * 0.55, mat: trimMat },
    { r: innerR + 0.08, y: troughY - thick, mat: glassMat },
    { r: outerR * 0.36 + innerR * 0.64, y: eaveY * 0.24 + troughY * 0.76 - thick, mat: glassMat },
    { r: outerR * 0.72 + innerR * 0.28, y: eaveY * 0.62 + troughY * 0.38 - thick, mat: glassMat },
    { r: outerR - 0.05, y: eaveY - thick, mat: trimMat },
    { r: outerR + 0.06, y: eaveY - thick * 0.45, mat: trimMat },
  ];

  const m = profile.length;
  const verts: Vec3[] = [];
  for (let i = 0; i < sides; i++) {
    const a = phase + (i / sides) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let j = 0; j < m; j++) {
      const p = at(profile, j);
      verts.push([cx + ca * p.r, p.y, cz + sa * p.r]);
    }
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const iNext = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    for (let j = 0; j < m; j++) {
      const jNext = (j + 1) % m;
      const v0 = j / m;
      const v1 = (j + 1) / m;
      const p00 = i * m + j;
      const p10 = iNext * m + j;
      const p11 = iNext * m + jNext;
      const p01 = i * m + jNext;
      const segMat = at(profile, j).mat;
      tris.push(
        { a: p00, b: p10, c: p11, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat: segMat },
        { a: p00, b: p11, c: p01, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat: segMat },
      );
    }
  }
  emitSolid(acc, verts, tris);
}

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: CenoteWaterSanctuaryMaterialId,
): void {
  const axis = sub3(p1, p0);
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len < 1e-5) return;
  const dir = scale3(axis, 1 / len);
  const ref: Vec3 = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize3(...cross3(dir, ref));
  const v = normalize3(...cross3(dir, u));

  const verts: Vec3[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    const off = add3(scale3(u, Math.cos(a) * r0), scale3(v, Math.sin(a) * r0));
    verts.push(add3(p0, off));
  }
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU;
    const off = add3(scale3(u, Math.cos(a) * r1), scale3(v, Math.sin(a) * r1));
    verts.push(add3(p1, off));
  }
  const c0 = verts.length;
  verts.push(p0);
  const c1 = verts.length;
  verts.push(p1);

  const tris: TriSpec[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push(
      { a: i, b: next, c: sides + next, uvA: [u0, 0], uvB: [u1, 0], uvC: [u1, 1], mat },
      { a: i, b: sides + next, c: sides + i, uvA: [u0, 0], uvB: [u1, 1], uvC: [u0, 1], mat },
      { a: c0, b: next, c: i, uvA: [0.5, 0.5], uvB: [u1, 0], uvC: [u0, 0], mat },
      {
        a: c1,
        b: sides + i,
        c: sides + next,
        uvA: [0.5, 0.5],
        uvB: [u0, 1],
        uvC: [u1, 1],
        mat,
      },
    );
  }
  emitSolid(acc, verts, tris);
}

function addTorus(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: CenoteWaterSanctuaryMaterialId,
): void {
  const verts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const a = (i / majorSegs) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let j = 0; j < minorSegs; j++) {
      const b = (j / minorSegs) * TAU;
      const r = majorR + Math.cos(b) * minorR;
      verts.push([cx + ca * r, cy + Math.sin(b) * minorR, cz + sa * r]);
    }
  }
  const tris: TriSpec[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const iNext = (i + 1) % majorSegs;
    const u0 = i / majorSegs;
    const u1 = (i + 1) / majorSegs;
    for (let j = 0; j < minorSegs; j++) {
      const jNext = (j + 1) % minorSegs;
      const v0 = j / minorSegs;
      const v1 = (j + 1) / minorSegs;
      const p00 = i * minorSegs + j;
      const p10 = iNext * minorSegs + j;
      const p11 = iNext * minorSegs + jNext;
      const p01 = i * minorSegs + jNext;
      tris.push(
        { a: p00, b: p10, c: p11, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat },
        { a: p00, b: p11, c: p01, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat },
      );
    }
  }
  emitSolid(acc, verts, tris);
}

/**
 * Generate the deterministic Cenote Water Sanctuary procedural 3D model.
 */
export function buildCenoteWaterSanctuaryModel(): CenoteWaterSanctuaryModel {
  const M = CENOTE_WATER_SANCTUARY_MATERIAL;
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  // 1. Stepped 4-tier terraced limestone cenote-rim plinth grounded flush on y = 0.000 m
  // Each tier slightly inset/overlapped by 0.04 m so zero shared vertices exist
  addLathe(
    acc,
    0,
    -0.25,
    16,
    [
      { y: 0.0, r: 4.78, mat: M.stone },
      { y: 0.42, r: 4.66, mat: M.stone },
      { y: 0.48, r: 4.34, mat: M.stone },
      { y: 0.9, r: 4.22, mat: M.primary },
      { y: 0.96, r: 3.88, mat: M.stone },
      { y: 1.38, r: 3.76, mat: M.primary },
      { y: 1.44, r: 3.42, mat: M.secondary },
      { y: 1.62, r: 3.36, mat: M.primary },
    ],
    M.stone,
    Math.PI / 16,
  );

  // Recessed turquoise translucent `glass` cenote mirror-pool basin & carved water curb
  const sancZ = -0.25;
  addLathe(
    acc,
    0,
    sancZ,
    16,
    [
      { y: 1.56, r: 2.18, mat: M.glass },
      { y: 1.72, r: 2.18, mat: M.glass },
    ],
    M.glass,
  );
  addTorus(acc, 0, 1.78, sancZ, 2.26, 0.14, 24, 6, M.secondary);
  // Central stepped cenote water-altar island plinth rising out of the mirror-pool
  addLathe(
    acc,
    0,
    sancZ,
    12,
    [
      { y: 1.66, r: 0.86, mat: M.stone },
      { y: 2.02, r: 0.72, mat: M.trim },
      { y: 2.18, r: 0.54, mat: M.accent },
      { y: 2.32, r: 0.42, mat: M.secondary },
    ],
    M.stone,
  );

  // 4 diagonal karst corner buttress bastions around the terraced plinth
  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      addBox(acc, sx * 3.52, 0.46, sancZ + sz * 3.52, 1.18, 0.92, 1.18, M.stone, Math.PI / 4);
      addBox(acc, sx * 3.14, 1.12, sancZ + sz * 3.14, 0.84, 0.74, 0.84, M.trim, Math.PI / 4);
    }
  }

  // 2. Projecting `+z` ceremonial stepped causeway (`maxZ > |minZ|`, reaching z = +6.36 m)
  // 6 descending limestone steps from terrace y = 1.62 m down to ground y = 0.000 m
  // Each step inset in width for zero shared vertices
  for (let s = 0; s < 6; s++) {
    const topY = 1.56 - s * 0.24;
    const stepW = 2.86 - s * 0.05;
    const stepZ = 3.52 + s * 0.46;
    addBox(acc, 0, topY * 0.5, stepZ, stepW, topY, 0.52, s % 2 === 0 ? M.stone : M.primary);
  }
  // Twin stepped limestone balustrade walls + carved portal stelae + water-bowl finials
  for (const side of [-1, 1] as const) {
    addBox(acc, side * 1.68, 0.78, 4.46, 0.44, 1.56, 2.38, M.stone);
    addBox(acc, side * 1.68, 1.62, 4.46, 0.52, 0.18, 2.48, M.trim);
    // Front portal stela pillar grounded flush at y = 0.000 m
    addBox(acc, side * 1.72, 1.32, 6.08, 0.62, 2.64, 0.62, M.stone);
    addBox(acc, side * 1.72, 2.74, 6.08, 0.72, 0.24, 0.72, M.trim);
    // Ceremonial fire/water offering bowl finial atop each stela
    addLathe(
      acc,
      side * 1.72,
      6.08,
      10,
      [
        { y: 2.84, r: 0.22, mat: M.metal },
        { y: 3.06, r: 0.34, mat: M.accent },
        { y: 3.22, r: 0.26, mat: M.accent },
      ],
      M.accent,
    );
  }

  // 3. 4 tall carved stepped monolith pillars at `(±2.42, sancZ ± 2.42)` (y = 1.56..6.98 m)
  const pillOff = 2.42;
  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      const px = sx * pillOff;
      const pz = sancZ + sz * pillOff;
      // Stepped limestone base plinth
      addBox(acc, px, 1.88, pz, 1.18, 0.64, 1.18, M.stone);
      addBox(acc, px, 2.32, pz, 0.96, 0.34, 0.96, M.secondary);
      // Tapered 12-sided carved monolith column shaft
      addLathe(
        acc,
        px,
        pz,
        12,
        [
          { y: 2.44, r: 0.44, mat: M.trim },
          { y: 4.35, r: 0.41, mat: M.trim },
          { y: 4.45, r: 0.46, mat: M.secondary },
          { y: 4.65, r: 0.46, mat: M.secondary },
          { y: 4.75, r: 0.39, mat: M.trim },
          { y: 6.46, r: 0.36, mat: M.trim },
        ],
        M.trim,
        Math.PI / 12,
      );
      // Tiered stepped karst capital
      addBox(acc, px, 6.56, pz, 0.94, 0.26, 0.94, M.primary);
      addBox(acc, px, 6.84, pz, 1.24, 0.32, 1.24, M.trim);
      // Carved solar/water glyph medallions inlaid on outer monolith faces
      addBox(acc, px + sx * 0.43, 4.55, pz, 0.08, 0.42, 0.32, M.accent);
      addBox(acc, px, 4.55, pz + sz * 0.43, 0.32, 0.42, 0.08, M.accent);
    }
  }

  // 4. Sculpted 4-way limestone entablature frame + 4 diagonal bronze rainwater overflow spouts
  // Connecting the 4 monolith capitals at y = 6.96..7.62 m
  addBox(acc, 0, 7.22, sancZ + pillOff, 5.72, 0.56, 0.88, M.primary);
  addBox(acc, 0, 7.22, sancZ - pillOff, 5.72, 0.56, 0.88, M.primary);
  addBox(acc, -pillOff, 7.22, sancZ, 0.88, 0.56, 4.18, M.primary);
  addBox(acc, pillOff, 7.22, sancZ, 0.88, 0.56, 4.18, M.primary);
  // Recessed dark water-channel fascia band around the entablature perimeter
  addTorus(acc, 0, 7.56, sancZ, 3.48, 0.14, 20, 6, M.secondary);

  // 4 diagonal bronze rainwater overflow spouts projecting outward from corners
  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      const p0: Vec3 = [sx * 2.55, 7.36, sancZ + sz * 2.55];
      const p1: Vec3 = [sx * 3.62, 7.12, sancZ + sz * 3.62];
      addStrut(acc, p0, p1, 0.14, 0.09, 8, M.metal);
      addStrut(
        acc,
        [sx * 3.55, 7.14, sancZ + sz * 3.55],
        [sx * 3.74, 7.09, sancZ + sz * 3.74],
        0.12,
        0.12,
        8,
        M.accent,
      );
    }
  }

  // Suspended bronze cenote-offering ring hovering cleanly beneath the rainwater oculus
  addTorus(acc, 0, 5.45, sancZ, 1.24, 0.055, 20, 6, M.metal);
  for (let i = 0; i < 4; i++) {
    const a = (i + 0.5) * (TAU / 4);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      [ca * 1.24, 5.48, sancZ + sa * 1.24],
      [ca * 1.38, 7.18, sancZ + sa * 1.38],
      0.025,
      0.025,
      6,
      M.metal,
    );
  }

  // 5. Translucent `glass` rainwater-basin roof canopy (y = 7.45..9.88 m)
  // Inverted faceted glass rainwater-catchment funnel directing rainfall into central oculus
  addRainwaterBasinCanopy(acc, 0, sancZ, 4.18, 1.36, 8.62, 7.52, 0.18, 16, M.glass, M.trim);

  // 8 angled bronze canopy tie ribs bridging the inverted funnel eaves up to the upper skylight crown
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * (TAU / 8);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      acc,
      [ca * 4.02, 8.64, sancZ + sa * 4.02],
      [ca * 1.44, 7.58, sancZ + sa * 1.44],
      0.055,
      0.048,
      6,
      M.metal,
    );
    addStrut(
      acc,
      [ca * 1.48, 7.62, sancZ + sa * 1.48],
      [ca * 0.54, 9.72, sancZ + sa * 0.54],
      0.048,
      0.042,
      6,
      M.metal,
    );
  }

  // Upper translucent crystalline skylight cupola perched above the rainwater oculus
  addLathe(
    acc,
    0,
    sancZ,
    16,
    [
      { y: 8.76, r: 1.56, mat: M.trim },
      { y: 8.94, r: 1.48, mat: M.glass },
      { y: 9.48, r: 1.06, mat: M.glass },
      { y: 9.84, r: 0.48, mat: M.glass },
    ],
    M.glass,
    Math.PI / 16,
  );

  // 6. Zenith rainfall collector collar & carved spire finial reaching exact y = 10.80 m
  addLathe(
    acc,
    0,
    sancZ,
    12,
    [
      { y: 9.78, r: 0.54, mat: M.metal },
      { y: 10.02, r: 0.36, mat: M.trim },
      { y: 10.26, r: 0.26, mat: M.accent },
      { y: 10.52, r: 0.12, mat: M.metal },
      { y: 10.8, r: 0.03, mat: M.accent },
    ],
    M.accent,
  );

  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: CENOTE_WATER_SANCTUARY_MATERIALS,
  };
}
