// Procedural Alpine Cableway & O'Neill Inter-Strip Sky-Gondola generator (`ModelKind = 'craft'`).
//
// Highland & O'Neill aerial transit silhouette: a 3.6 m wide x 5.2 m tall x 5.4 m long panoramic
// glass-walled cableway cabin & overhead bogie carriage pairing with `alpine-fjord-v1` & O'Neill cylinders:
//   - Twin bumper-padded landing skids & weighted ceramic-ballast underfloor deck (`stone`)
//     grounded flush on `y = 0.000 m`
//   - Sculpted aerodynamic passenger cabin (`z = -2.70..+2.70 m`) with 360-degree wrap-around
//     panoramic `glass` observation windows framed by curved corner alloy mullions
//   - Forward `+z` streamlined nose bumper & illuminated arrival beacon strip
//   - Swept arched alloy twin-limb hanger yoke rising cleanly from the cabin roof (`y = 2.65..4.45 m`)
//   - Detailed overhead cableway bogie trolley beam (`y = 4.45..5.20 m`) with 4 grooved steel
//     traction sheaves, central cable clamp housing, and twin suspension damper collars
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   forward nose pointing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and the
//   province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const SKY_GONDOLA_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `SKY_GONDOLA_MATERIALS`. */
export const SKY_GONDOLA_MATERIAL = {
  /** Sculpted passenger cabin lower waist body, roof fairing, and nose cowling. */
  primary: 0,
  /** Recessed under-cabin bumper skirt, interior ceiling liner, and bogie shadow cheeks. */
  secondary: 1,
  /** High-visibility alpine/orbital livery band, +z arrival beacon, and trolley warning caps. */
  accent: 2,
  /** Swept overhead hanger yoke arm, bogie carriage beam, 4 grooved sheaves, and floor skids. */
  metal: 3,
  /** Panoramic window mullions, roof rain drip-rail, and cabin rub-bumpers. */
  trim: 4,
  /** Weighted anti-sway ceramic-composite ballast floor plate beneath the cabin deck. */
  stone: 5,
  /** 360-degree wrap-around panoramic observation cabin windows and roof skylight. */
  glass: 6,
} as const;

export type SkyGondolaMaterialId = (typeof SKY_GONDOLA_MATERIAL)[keyof typeof SKY_GONDOLA_MATERIAL];

/** Nominal bounding dimensions of the Alpine & O'Neill Sky-Gondola (metres). */
export const SKY_GONDOLA_SIZE = {
  widthM: 3.6,
  heightM: 5.2,
  lengthM: 5.4,
} as const;

export interface SkyGondolaModel {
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
  readonly mat: SkyGondolaMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: SkyGondolaMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => SkyGondolaMaterialId,
  capStartMat: SkyGondolaMaterialId,
  capEndMat: SkyGondolaMaterialId,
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

/** Emit a closed swept beam along a 3D spine. */
function addSweptBeam(
  acc: MeshAcc,
  spine: readonly { pos: Vec3; rx: number; ry: number }[],
  sides: number,
  matFn: (ringIdx: number, segIdx: number) => SkyGondolaMaterialId,
  capMat: SkyGondolaMaterialId,
  creaseDeg = 38,
): void {
  if (spine.length < 2) return;
  const rings: Vec3[][] = [];
  let prevUp: Vec3 = [0, 0, 1];
  for (let i = 0; i < spine.length; i++) {
    const cur = at(spine, i);
    const pPrev = at(spine, Math.max(0, i - 1)).pos;
    const pNext = at(spine, Math.min(spine.length - 1, i + 1)).pos;
    const tangent = normalize3(pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2]);
    let ref: Vec3 = prevUp;
    if (Math.abs(tangent[0] * ref[0] + tangent[1] * ref[1] + tangent[2] * ref[2]) > 0.94) {
      ref = Math.abs(tangent[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
    }
    const rightRaw = cross3(tangent, ref);
    const right = normalize3(rightRaw[0], rightRaw[1], rightRaw[2]);
    const upRaw = cross3(right, tangent);
    const up = normalize3(upRaw[0], upRaw[1], upRaw[2]);
    prevUp = up;

    const ring: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * TAU;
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

/** Emit a closed strut between two 3D points. */
function addStrut(
  acc: MeshAcc,
  a: Vec3,
  b: Vec3,
  rA: number,
  rB: number,
  sides: number,
  mat: SkyGondolaMaterialId,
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

/** Build the grounded cabin floor skids, panoramic 360-deg glass cabin, and +z nose beacon. */
function addPanoramicCabinAndSkids(acc: MeshAcc): void {
  // Twin floor bumper skids grounded flush on `y = 0.000 m` (`x = ±1.12 m`, `z = -1.75..+1.75 m`).
  for (const side of [-1, 1] as const) {
    const skidSlices: readonly { z: number; yBot: number; yTop: number; rx: number }[] = [
      { z: -1.85, yBot: 0.08, yTop: 0.24, rx: 0.09 },
      { z: -1.55, yBot: 0.0, yTop: 0.2, rx: 0.12 },
      { z: 1.55, yBot: 0.0, yTop: 0.2, rx: 0.12 },
      { z: 1.85, yBot: 0.08, yTop: 0.24, rx: 0.09 },
    ];
    const skidRings: Vec3[][] = skidSlices.map((sk) => {
      const ring: Vec3[] = [];
      const yc = (sk.yBot + sk.yTop) * 0.5;
      const ry = (sk.yTop - sk.yBot) * 0.5;
      for (let s = 0; s < 14; s++) {
        const a = (s / 14) * TAU;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const y = sa < -0.5 ? sk.yBot : yc + sa * ry;
        ring.push(pt(side * 1.12 + ca * sk.rx, y, sk.z));
      }
      return ring;
    });
    addClosedLoft(
      acc,
      skidRings,
      () => SKY_GONDOLA_MATERIAL.metal,
      SKY_GONDOLA_MATERIAL.trim,
      SKY_GONDOLA_MATERIAL.trim,
      36,
    );
  }

  // Sculpted super-elliptical panoramic passenger cabin lofted vertically from `y = 0.16..2.74 m`!
  // Reaches `width = 3.60 m` (`|x| = 1.80 m`) and `length = 5.40 m` (`z = -2.62..+2.78 m`)!
  const cabinLayers: readonly {
    y: number;
    rx: number;
    rzFore: number;
    rzAft: number;
    sq: number;
  }[] = [
    { y: 0.16, rx: 1.38, rzFore: 2.08, rzAft: 2.02, sq: 0.62 },
    { y: 0.23, rx: 1.47, rzFore: 2.2, rzAft: 2.13, sq: 0.62 },
    { y: 0.3, rx: 1.56, rzFore: 2.32, rzAft: 2.24, sq: 0.62 },
    { y: 0.41, rx: 1.65, rzFore: 2.45, rzAft: 2.36, sq: 0.61 },
    { y: 0.52, rx: 1.72, rzFore: 2.56, rzAft: 2.46, sq: 0.6 },
    { y: 0.7, rx: 1.77, rzFore: 2.69, rzAft: 2.56, sq: 0.59 },
    { y: 0.88, rx: 1.8, rzFore: 2.78, rzAft: 2.62, sq: 0.58 },
    { y: 1.12, rx: 1.78, rzFore: 2.72, rzAft: 2.58, sq: 0.58 },
    { y: 1.3, rx: 1.75, rzFore: 2.66, rzAft: 2.53, sq: 0.59 },
    { y: 1.48, rx: 1.72, rzFore: 2.6, rzAft: 2.48, sq: 0.6 },
    { y: 1.67, rx: 1.68, rzFore: 2.52, rzAft: 2.41, sq: 0.6 },
    { y: 1.86, rx: 1.64, rzFore: 2.44, rzAft: 2.34, sq: 0.6 },
    { y: 2.04, rx: 1.59, rzFore: 2.35, rzAft: 2.26, sq: 0.61 },
    { y: 2.22, rx: 1.54, rzFore: 2.26, rzAft: 2.18, sq: 0.62 },
    { y: 2.46, rx: 1.4, rzFore: 2.04, rzAft: 1.98, sq: 0.64 },
    { y: 2.64, rx: 1.16, rzFore: 1.7, rzAft: 1.66, sq: 0.66 },
    { y: 2.76, rx: 0.78, rzFore: 1.18, rzAft: 1.16, sq: 0.68 },
  ];

  const cabinSides = 56;
  const cabinRings: Vec3[][] = cabinLayers.map((lay) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < cabinSides; s++) {
      const a = (s / cabinSides) * TAU; // 0 = +x, pi/2 = +z nose, pi = -x, 3pi/2 = -z aft
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const sx = Math.sign(ca) * Math.abs(ca) ** lay.sq;
      const sz = Math.sign(sa) * Math.abs(sa) ** lay.sq;
      const rz = sa >= 0 ? lay.rzFore : lay.rzAft;
      ring.push(pt(sx * lay.rx, lay.y, sz * rz));
    }
    return ring;
  });

  addClosedLoft(
    acc,
    cabinRings,
    (r, s) => {
      // Weighted ballast floor skirt (`r = 0..1`).
      if (r <= 1) return SKY_GONDOLA_MATERIAL.stone;
      // Lower bumper shadow skirt (`r = 2..3`).
      if (r <= 3) return SKY_GONDOLA_MATERIAL.secondary;
      // High-visibility alpine/O'Neill livery stripe around the waist (`r = 6`).
      if (r === 6) return SKY_GONDOLA_MATERIAL.accent;
      // 360-degree panoramic `glass` observation windows (`r = 7..13`) with 8 vertical mullions!
      if (r >= 7 && r <= 13) {
        if (s % 7 === 0) return SKY_GONDOLA_MATERIAL.trim;
        return SKY_GONDOLA_MATERIAL.glass;
      }
      // Roof rain drip-rail trim (`r = 14`).
      if (r === 14) return SKY_GONDOLA_MATERIAL.trim;
      return SKY_GONDOLA_MATERIAL.primary;
    },
    SKY_GONDOLA_MATERIAL.stone,
    SKY_GONDOLA_MATERIAL.glass,
    40,
  );

  // Forward `+z` streamlined arrival lamp bezel & accent light bar (`z = +2.68..+2.80 m`)!
  addStrut(
    acc,
    pt(-0.62, 0.96, 2.72),
    pt(0.62, 0.96, 2.72),
    0.07,
    0.07,
    12,
    SKY_GONDOLA_MATERIAL.accent,
  );
}

/** Build the swept alloy hanger yoke arm and 4-wheel overhead cableway bogie trolley (`y = 5.20 m`). */
function addHangerYokeAndCableBogie(acc: MeshAcc): void {
  // Twin symmetric swept arched alloy hanger yoke arms rising from cabin roof (`y = 2.60..4.52 m`)!
  for (const side of [-1, 1] as const) {
    addSweptBeam(
      acc,
      [
        { pos: pt(side * 0.68, 2.58, 0.0), rx: 0.14, ry: 0.18 },
        { pos: pt(side * 0.72, 3.02, 0.0), rx: 0.125, ry: 0.16 },
        { pos: pt(side * 0.62, 3.52, 0.0), rx: 0.11, ry: 0.14 },
        { pos: pt(side * 0.42, 4.02, 0.0), rx: 0.1, ry: 0.13 },
        { pos: pt(side * 0.18, 4.44, 0.0), rx: 0.095, ry: 0.12 },
        { pos: pt(side * 0.08, 4.66, 0.0), rx: 0.09, ry: 0.11 },
      ],
      16,
      (r) => (r === 3 ? SKY_GONDOLA_MATERIAL.accent : SKY_GONDOLA_MATERIAL.metal),
      SKY_GONDOLA_MATERIAL.trim,
      40,
    );

    // Fore & aft diagonal pitch-damper struts bracing the roof hub cleanly to the hanger yoke!
    for (const zSign of [-1, 1] as const) {
      addStrut(
        acc,
        pt(side * 0.58, 3.42, zSign * 0.14),
        pt(side * 0.48, 2.66, zSign * 0.96),
        0.045,
        0.055,
        10,
        SKY_GONDOLA_MATERIAL.metal,
      );
    }
  }

  // Central gimbal pivot collar uniting both hanger arms under the overhead bogie (`y = 4.45..4.88 m`).
  addStrut(
    acc,
    pt(-0.34, 4.66, 0.0),
    pt(0.34, 4.66, 0.0),
    0.16,
    0.16,
    20,
    SKY_GONDOLA_MATERIAL.trim,
  );

  // Horizontal overhead cableway bogie carriage beam (`z = -1.65..+1.65 m`, `y = 4.78..5.02 m`).
  const bogieSlices = [-1.68, -1.2, -0.5, 0.5, 1.2, 1.68];
  const bogieRings: Vec3[][] = bogieSlices.map((z) => {
    const rx = Math.abs(z) > 1.4 ? 0.1 : 0.15;
    const ry = Math.abs(z) > 1.4 ? 0.09 : 0.14;
    const ring: Vec3[] = [];
    for (let s = 0; s < 16; s++) {
      const a = (s / 16) * TAU;
      ring.push(pt(Math.cos(a) * rx, 4.86 + Math.sin(a) * ry, z));
    }
    return ring;
  });
  addClosedLoft(
    acc,
    bogieRings,
    (r) => (r === 0 || r === 4 ? SKY_GONDOLA_MATERIAL.accent : SKY_GONDOLA_MATERIAL.metal),
    SKY_GONDOLA_MATERIAL.accent,
    SKY_GONDOLA_MATERIAL.accent,
    38,
  );

  // 4 grooved steel overhead cableway traction sheaves (`z = -1.25, -0.45, +0.45, +1.25 m`, top = `5.20 m`)!
  const wheelZ = [-1.25, -0.45, 0.45, 1.25];
  const wheelProfile: readonly { x: number; r: number }[] = [
    { x: -0.14, r: 0.24 },
    { x: -0.1, r: 0.26 },
    { x: -0.05, r: 0.21 }, // Deep center cable groove!
    { x: 0.05, r: 0.21 },
    { x: 0.1, r: 0.26 },
    { x: 0.14, r: 0.24 },
  ];
  for (const wz of wheelZ) {
    const wRings: Vec3[][] = wheelProfile.map((wp) => {
      const ring: Vec3[] = [];
      for (let s = 0; s < 36; s++) {
        const a = (s / 36) * TAU;
        // Center y = 4.94 + r_max (0.26) = exact `5.20 m`!
        ring.push(pt(wp.x, 4.94 + Math.sin(a) * wp.r, wz + Math.cos(a) * wp.r));
      }
      return ring;
    });
    addClosedLoft(
      acc,
      wRings,
      (r) => (r === 2 ? SKY_GONDOLA_MATERIAL.secondary : SKY_GONDOLA_MATERIAL.metal),
      SKY_GONDOLA_MATERIAL.trim,
      SKY_GONDOLA_MATERIAL.trim,
      40,
    );
  }
}

/** Build the complete Alpine & O'Neill Sky-Gondola model `{ mesh, materials }`. */
export function buildSkyGondolaModel(): SkyGondolaModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addPanoramicCabinAndSkids(acc);
  addHangerYokeAndCableBogie(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: SKY_GONDOLA_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildSkyGondola(): SourceMesh {
  return buildSkyGondolaModel().mesh;
}

export default buildSkyGondolaModel;
