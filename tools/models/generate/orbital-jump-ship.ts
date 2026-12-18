// Procedural M6 Orbital Jump Ship generator (`ModelKind = 'craft'`).
//
// M6 Inter-Ring Player Jump Ship pairing with `builders-jump-gate` and `system-space`:
// a ~8.4 m wide x 3.2 m tall x 9.6 m long faceted delta-hull orbital explorer craft:
//   - Three grounded landing skids (`min.y === 0`: twin aft skids + forward nose skid) with
//     hydraulic struts lifting the sleek chined delta fuselage cleanly off the launch pad
//   - Faceted delta-hull fuselage sweeping forward to a crisp `+z` sensor nose (`maxZ > |minZ|`),
//     flanked by wide delta wings with upturned winglet stabilizers & ventral docking collar
//   - Panoramic translucent `glass` cockpit canopy framed by radially offset external canopy bow
//     frames, plus glowing cockpit telemetry strip
//   - Twin cantilevered wingtip ring-resonance warp nacelles (`x = ±3.45 m`), each encircled by
//     3 concentric closed-torus bronze phase-coils, intake emitter cones, and stern stabilizers
//   - Twin recessed double-walled stern ion-bell thrusters with glowing inner core rings and a
//     dorsal inter-ring sensor mast reaching exact `y = 3.20 m`
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   nose & cockpit canopy facing +z, symmetric across x = 0,
//   CCW outward triangles on closed 2-manifold solids. No colour is stored; looks come from
//   per-model material names and the province palette.

import type { SourceMesh } from '@arcward/core';
import { phaseRails } from './fleet-fittings.ts';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ORBITAL_JUMP_SHIP_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ORBITAL_JUMP_SHIP_MATERIALS`. */
export const ORBITAL_JUMP_SHIP_MATERIAL = {
  /** Faceted delta fuselage armor, swept main wings, and warp nacelle forward fairings. */
  primary: 0,
  /** Ventral heat-shield belly tiles, recessed intake ducts, and wing root chines. */
  secondary: 1,
  /** Nacelle intake emitters, ion-bell core rings, wingtip nav strobes, and dorsal beacon. */
  accent: 2,
  /** Concentric warp-nacelle phase-coil tori, stern ion-bell nozzles, and landing gear struts. */
  metal: 3,
  /** Canopy bow frames, wing leading-edge trim ribs, dorsal spine fin, and sensor mast. */
  trim: 4,
  /** Grounded ceramic-composite landing skid contact pads (`min.y === 0`) and thermal nose cap. */
  stone: 5,
  /** Panoramic streamlined cockpit canopy glazing and forward optical horizon sensor lenses. */
  glass: 6,
} as const;

export type OrbitalJumpShipMaterialId =
  (typeof ORBITAL_JUMP_SHIP_MATERIAL)[keyof typeof ORBITAL_JUMP_SHIP_MATERIAL];

/** Nominal bounding dimensions of the Orbital Jump Ship (metres). */
export const ORBITAL_JUMP_SHIP_SIZE = {
  widthM: 8.4,
  heightM: 3.2,
  depthM: 9.6,
} as const;

export interface OrbitalJumpShipModel {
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
  readonly mat: OrbitalJumpShipMaterialId;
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
  mat: OrbitalJumpShipMaterialId,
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

/** Closed lofted fuselage / canopy / nacelle along the Z axis (elliptical cross-sections). */
interface ZLoftRing {
  readonly z: number;
  readonly cy: number;
  readonly rx: number;
  readonly ryTop: number;
  readonly ryBot: number;
  readonly mat?: OrbitalJumpShipMaterialId;
}

function addZLoft(
  acc: MeshAcc,
  cx: number,
  sides: number,
  rings: readonly ZLoftRing[],
  defaultMat: OrbitalJumpShipMaterialId,
): void {
  const verts: Vec3[] = [];
  const ringStarts: number[] = [];
  for (const ring of rings) {
    ringStarts.push(verts.length);
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const ry = sa >= 0 ? ring.ryTop : ring.ryBot;
      verts.push([cx + ca * ring.rx, ring.cy + sa * ry, ring.z]);
    }
  }
  const first = at(rings, 0);
  const last = at(rings, rings.length - 1);
  const c0 = verts.length;
  verts.push([cx, first.cy, first.z]);
  const c1 = verts.length;
  verts.push([cx, last.cy, last.z]);

  const tris: TriSpec[] = [];
  const sFirst = at(ringStarts, 0);
  const sLast = at(ringStarts, rings.length - 1);
  const mFirst = first.mat ?? defaultMat;
  const mLast = last.mat ?? defaultMat;
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push(
      {
        a: c0,
        b: sFirst + i,
        c: sFirst + next,
        uvA: [0.5, 0.5],
        uvB: [u0, 0],
        uvC: [u1, 0],
        mat: mFirst,
      },
      {
        a: c1,
        b: sLast + next,
        c: sLast + i,
        uvA: [0.5, 0.5],
        uvB: [u1, 1],
        uvC: [u0, 1],
        mat: mLast,
      },
    );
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

/** Closed double-walled stern ion-bell nozzle aimed along `-z`. */
function addIonBellNozzle(
  acc: MeshAcc,
  cx: number,
  cy: number,
  throatZ: number,
  lengthZ: number,
  throatR: number,
  exitR: number,
  wallThick: number,
  sides: number,
  steps: number,
  outerMat: OrbitalJumpShipMaterialId,
  innerMat: OrbitalJumpShipMaterialId,
): void {
  const rings: { z: number; r: number; mat: OrbitalJumpShipMaterialId }[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const z = throatZ - lengthZ * t;
    const r = throatR + (exitR - throatR) * (t * 0.35 + t * t * 0.65);
    rings.push({ z, r, mat: outerMat });
  }
  rings.push({ z: throatZ - lengthZ - 0.03, r: exitR - wallThick, mat: innerMat });
  for (let k = steps - 1; k >= 0; k--) {
    const t = k / steps;
    const z = throatZ - 0.1 - (lengthZ - 0.1) * t;
    const rOut = throatR + (exitR - throatR) * (t * 0.35 + t * t * 0.65);
    rings.push({ z, r: Math.max(0.08, rOut - wallThick), mat: innerMat });
  }

  const verts: Vec3[] = [];
  const ringStarts: number[] = [];
  for (const ring of rings) {
    ringStarts.push(verts.length);
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * TAU;
      verts.push([cx + Math.cos(a) * ring.r, cy + Math.sin(a) * ring.r, ring.z]);
    }
  }
  const backHub = verts.length;
  verts.push([cx, cy, throatZ + 0.03]);
  const innerHub = verts.length;
  verts.push([cx, cy, throatZ - 0.12]);

  const tris: TriSpec[] = [];
  const firstStart = at(ringStarts, 0);
  const lastStart = at(ringStarts, rings.length - 1);
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    tris.push(
      {
        a: backHub,
        b: firstStart + i,
        c: firstStart + next,
        uvA: [0.5, 0.5],
        uvB: [u0, 0],
        uvC: [u1, 0],
        mat: outerMat,
      },
      {
        a: innerHub,
        b: lastStart + next,
        c: lastStart + i,
        uvA: [0.5, 0.5],
        uvB: [u1, 1],
        uvC: [u0, 1],
        mat: innerMat,
      },
    );
  }
  for (let k = 0; k < rings.length - 1; k++) {
    const s0 = at(ringStarts, k);
    const s1 = at(ringStarts, k + 1);
    const v0 = k / (rings.length - 1);
    const v1 = (k + 1) / (rings.length - 1);
    const segMat = at(rings, k).mat;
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

/** Torus encircling the Z axis (warp nacelle ring-resonance phase coils). */
function addTorusZ(
  acc: MeshAcc,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  minorR: number,
  majorSegs: number,
  minorSegs: number,
  mat: OrbitalJumpShipMaterialId,
): void {
  const verts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const a = (i / majorSegs) * TAU;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let j = 0; j < minorSegs; j++) {
      const b = (j / minorSegs) * TAU;
      const r = majorR + Math.cos(b) * minorR;
      verts.push([cx + ca * r, cy + sa * r, cz + Math.sin(b) * minorR]);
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

/** Swept closed delta wing slab bridging inner root chord to outer tip chord. */
function addSweptWing(
  acc: MeshAcc,
  side: -1 | 1,
  rootX: number,
  tipX: number,
  rootY: number,
  tipY: number,
  rootLeadZ: number,
  rootTrailZ: number,
  tipLeadZ: number,
  tipTrailZ: number,
  rootThick: number,
  tipThick: number,
  mat: OrbitalJumpShipMaterialId,
): void {
  const rx = side * rootX;
  const tx = side * tipX;
  const rt = rootThick * 0.5;
  const tt = tipThick * 0.5;
  const verts: readonly Vec3[] = [
    // Root quad (0..3)
    [rx, rootY - rt, rootTrailZ],
    [rx, rootY - rt, rootLeadZ],
    [rx, rootY + rt, rootLeadZ],
    [rx, rootY + rt, rootTrailZ],
    // Tip quad (4..7)
    [tx, tipY - tt, tipTrailZ],
    [tx, tipY - tt, tipLeadZ],
    [tx, tipY + tt, tipLeadZ],
    [tx, tipY + tt, tipTrailZ],
  ];
  const faces: readonly (readonly [number, number, number, number])[] = [
    [0, 1, 2, 3],
    [5, 4, 7, 6],
    [1, 5, 6, 2],
    [4, 0, 3, 7],
    [3, 2, 6, 7],
    [4, 5, 1, 0],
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

function addStrut(
  acc: MeshAcc,
  p0: Vec3,
  p1: Vec3,
  r0: number,
  r1: number,
  sides: number,
  mat: OrbitalJumpShipMaterialId,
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

/**
 * Generate the deterministic M6 Orbital Jump Ship procedural 3D model.
 */
export function buildOrbitalJumpShipModel(): OrbitalJumpShipModel {
  const M = ORBITAL_JUMP_SHIP_MATERIAL;
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };

  // 1. Three grounded landing skids (`min.y === 0`) + hydraulic struts lifting belly to y = 0.86 m
  // Forward nose skid (`x = 0, z = +2.85 m`)
  addBox(acc, 0, 0.08, 2.85, 0.52, 0.16, 1.38, M.stone);
  addBox(acc, 0, 0.2, 2.85, 0.36, 0.1, 1.12, M.metal);
  addStrut(acc, [0, 0.24, 2.85], [0, 1.12, 2.55], 0.09, 0.11, 10, M.metal);
  // Twin aft main landing skids (`x = ±1.85 m, z = -1.65 m`)
  for (const side of [-1, 1] as const) {
    addBox(acc, side * 1.85, 0.08, -1.65, 0.58, 0.16, 2.15, M.stone);
    addBox(acc, side * 1.85, 0.2, -1.65, 0.38, 0.1, 1.82, M.metal);
    addStrut(acc, [side * 1.85, 0.24, -1.15], [side * 1.35, 1.24, -1.15], 0.095, 0.11, 10, M.metal);
    addStrut(acc, [side * 1.85, 0.24, -2.15], [side * 1.35, 1.24, -2.15], 0.095, 0.11, 10, M.metal);
  }
  // 2. Sleek faceted delta-hull explorer fuselage (`z = -3.65 .. +5.65 m`, maxZ > |minZ|)
  addZLoft(
    acc,
    0,
    18,
    [
      { z: -3.65, cy: 1.56, rx: 1.58, ryTop: 0.62, ryBot: 0.46, mat: M.secondary },
      { z: -2.4, cy: 1.62, rx: 1.84, ryTop: 0.78, ryBot: 0.62, mat: M.primary },
      { z: -0.4, cy: 1.64, rx: 1.72, ryTop: 0.84, ryBot: 0.68, mat: M.primary },
      { z: 1.6, cy: 1.56, rx: 1.38, ryTop: 0.68, ryBot: 0.56, mat: M.primary },
      { z: 3.45, cy: 1.44, rx: 0.92, ryTop: 0.42, ryBot: 0.36, mat: M.primary },
      { z: 4.95, cy: 1.34, rx: 0.42, ryTop: 0.22, ryBot: 0.18, mat: M.trim },
      { z: 5.65, cy: 1.3, rx: 0.12, ryTop: 0.08, ryBot: 0.08, mat: M.stone },
    ],
    M.primary,
  );
  // Ventral dark ceramic heat-shield keel plate & nose optical sensor lens
  addBox(acc, 0, 0.96, 0.2, 1.92, 0.16, 5.4, M.secondary);
  addBox(acc, 0, 1.32, 5.15, 0.28, 0.14, 0.44, M.glass);
  // 3. Panoramic streamlined translucent `glass` cockpit canopy (`z = +0.15 .. +3.55 m`)
  addZLoft(
    acc,
    0,
    18,
    [
      { z: 0.15, cy: 2.1, rx: 0.88, ryTop: 0.46, ryBot: 0.12, mat: M.trim },
      { z: 0.95, cy: 2.12, rx: 0.98, ryTop: 0.56, ryBot: 0.12, mat: M.glass },
      { z: 2.05, cy: 2.02, rx: 0.84, ryTop: 0.48, ryBot: 0.1, mat: M.glass },
      { z: 3.05, cy: 1.82, rx: 0.54, ryTop: 0.26, ryBot: 0.08, mat: M.glass },
      { z: 3.55, cy: 1.66, rx: 0.24, ryTop: 0.1, ryBot: 0.06, mat: M.trim },
    ],
    M.glass,
  );
  // 2 external curved cockpit canopy bow frames & dorsal telemetry accent strip
  addTorusZ(acc, 0, 2.08, 1.45, 0.96, 0.045, 18, 6, M.trim);
  addTorusZ(acc, 0, 1.96, 2.45, 0.74, 0.04, 18, 6, M.trim);
  addBox(acc, 0, 2.52, -0.85, 0.34, 0.18, 2.15, M.trim);
  addBox(acc, 0, 2.64, -0.85, 0.14, 0.08, 1.65, M.accent);

  // 4. Twin swept delta main wings + cantilevered ring-resonance warp nacelles (`x = ±3.45 m`)
  for (const side of [-1, 1] as const) {
    // Inner primary delta wing + leading-edge dark thermal chine
    addSweptWing(
      acc,
      side,
      1.28,
      3.35,
      1.54,
      1.52,
      1.85,
      -3.25,
      -0.15,
      -2.95,
      0.36,
      0.2,
      M.primary,
    );
    addSweptWing(
      acc,
      side,
      1.38,
      3.32,
      1.52,
      1.52,
      2.02,
      1.58,
      0.02,
      -0.25,
      0.24,
      0.16,
      M.secondary,
    );
    // Upturned outer wingtip stabilizer fin (`x = ±3.85..±4.20 m`)
    addSweptWing(acc, side, 3.58, 4.18, 1.56, 2.38, -0.55, -2.85, -1.25, -2.98, 0.16, 0.09, M.trim);
    addBox(acc, side * 4.18, 2.42, -2.12, 0.12, 0.14, 0.56, M.accent);

    // Cantilevered ring-resonance warp nacelle (`x = ±3.45 m, y = 1.54 m, z = -3.25 .. +1.25 m`)
    const nx = side * 3.45;
    addZLoft(
      acc,
      nx,
      18,
      [
        { z: -3.25, cy: 1.54, rx: 0.34, ryTop: 0.34, ryBot: 0.34, mat: M.metal },
        { z: -2.45, cy: 1.54, rx: 0.48, ryTop: 0.48, ryBot: 0.48, mat: M.primary },
        { z: 0.45, cy: 1.54, rx: 0.48, ryTop: 0.48, ryBot: 0.48, mat: M.primary },
        { z: 1.05, cy: 1.54, rx: 0.32, ryTop: 0.32, ryBot: 0.32, mat: M.trim },
        { z: 1.32, cy: 1.54, rx: 0.14, ryTop: 0.14, ryBot: 0.14, mat: M.accent },
      ],
      M.primary,
    );
    // 3 concentric bronze ring-resonance warp-field phase-coil tori encircling each nacelle
    for (const cz of [-1.85, -0.85, 0.15] as const) {
      addTorusZ(acc, nx, 1.54, cz, 0.64, 0.068, 22, 8, M.metal);
    }
    // Glowing accent phase-limiter ring at nacelle intake
    addTorusZ(acc, nx, 1.54, 0.92, 0.46, 0.045, 20, 6, M.accent);
  }

  // 5. Twin recessed double-walled stern ion-bell thrusters (`x = ±0.88 m, z = -3.45 .. -4.45 m`)
  for (const side of [-1, 1] as const) {
    addIonBellNozzle(
      acc,
      side * 0.88,
      1.52,
      -3.45,
      0.95,
      0.34,
      0.62,
      0.07,
      20,
      4,
      M.metal,
      M.accent,
    );
    addTorusZ(acc, side * 0.88, 1.52, -3.52, 0.44, 0.055, 18, 6, M.trim);
  }

  // 6. Dorsal inter-ring navigation sensor mast & calibration beacon reaching exact y = 3.20 m
  addBox(acc, 0, 2.66, -2.55, 0.24, 0.72, 1.48, M.trim);
  addStrut(acc, [0, 2.75, -2.55], [0, 3.16, -2.68], 0.055, 0.032, 10, M.metal);
  addBox(acc, 0, 3.16, -2.68, 0.12, 0.08, 0.16, M.accent);
  // Symmetric twin dorsal antenna dipoles
  addStrut(acc, [-0.52, 2.98, -2.62], [0.52, 2.98, -2.62], 0.022, 0.022, 8, M.metal);
  phaseRails(acc);
  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      materialIds: new Uint8Array(acc.materialIds),
      indices: new Uint32Array(acc.indices),
    },
    materials: ORBITAL_JUMP_SHIP_MATERIALS,
  };
}
