// Procedural Ringworld Parabolic Arch Footbridge generator (`ModelKind = 'station'`).
//
// Landscape-crossing silhouette: a 16.0 m span x 6.2 m tall x 4.8 m wide sweeping parabolic
// arch footbridge (`ModelKind = 'station'`):
//   - Heavy stepped stone bridgehead abutments & approach ramps at +/-x resting flush on y = 0
//   - Cambered boardwalk deck spanning x = -7.6..+7.6 m with a subtle +z central overlook bay
//   - Twin sweeping parabolic structural metal arch ribs (z = +/-2.05 m) rising to y = 6.20 m,
//     braced overhead by 5 transverse tie beams & central accent keystone markers
//   - 14 vertical metal suspender rods tying the parabolic arch ribs cleanly into the deck edge
//   - Continuous deck safety railings (18 stanchions + 4 continuous handrails) & 4 corner
//     stone/metal bridgehead lantern posts with faceted glass lanterns
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (min.y === 0),
//   scenic overlook bay facing +z, symmetric across x = 0, CCW outward triangles on closed
//   2-manifold solids. No colour is stored; looks come from per-model material names and the
//   province palette.
import type { SourceMesh } from '@arcward/core';

/**
 * Per-model material names indexed by material id (`decision 2026-12-09-per-model-material-names`).
 * All names belong to `MODEL_BASE_MATERIALS` and satisfy `isModelMaterialName`.
 */
export const ARCH_FOOTBRIDGE_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'glass',
];

/** Semantic material slot ids matching `ARCH_FOOTBRIDGE_MATERIALS`. */
export const ARCH_FOOTBRIDGE_MATERIAL = {
  /** Cambered bridge boardwalk deck top and outer arch flange plates. */
  primary: 0,
  /** Deck underside soffit, abutment recessed panels, and overlook apron. */
  secondary: 1,
  /** Arch crown keystone stripes, lantern beacon collars, and overlook markers. */
  accent: 2,
  /** Twin parabolic arch ribs, 14 suspender rods, wind braces, and railings. */
  metal: 3,
  /** Deck curb beams, boardwalk fascia, lantern hoods, and abutment copings. */
  trim: 4,
  /** Heavy stepped stone bridgehead abutments, wing walls, and lantern plinths. */
  stone: 5,
  /** Four corner bridgehead lantern crystal chambers and overlook deck strip. */
  glass: 6,
} as const;

export type ArchFootbridgeMaterialId =
  (typeof ARCH_FOOTBRIDGE_MATERIAL)[keyof typeof ARCH_FOOTBRIDGE_MATERIAL];

/** Nominal bounding dimensions of the Parabolic Arch Footbridge (metres). */
export const ARCH_FOOTBRIDGE_SIZE = {
  spanM: 16.0,
  heightM: 6.2,
  widthM: 4.8,
} as const;

export interface ArchFootbridgeModel {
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
  readonly mat: ArchFootbridgeMaterialId;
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: ArchFootbridgeMaterialId): number => {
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
  matFn: (ringIdx: number, segIdx: number) => ArchFootbridgeMaterialId,
  capStartMat: ArchFootbridgeMaterialId,
  capEndMat: ArchFootbridgeMaterialId,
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

/** Emit a closed swept beam along a 3D spine. */
function addSweptBeam(
  acc: MeshAcc,
  spine: readonly { pos: Vec3; rx: number; ry: number }[],
  sides: number,
  matFn: (ringIdx: number, segIdx: number) => ArchFootbridgeMaterialId,
  capMat: ArchFootbridgeMaterialId,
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

/** Emit a stacked polygonal prism (vertical loft with closed caps). */
function addStackedPolygon(
  acc: MeshAcc,
  cx: number,
  cz: number,
  sides: number,
  phaseRad: number,
  layers: readonly { y: number; rx: number; rz: number }[],
  sideMatFn: (layerIdx: number, sideIdx: number) => ArchFootbridgeMaterialId,
  botMat: ArchFootbridgeMaterialId,
  topMat: ArchFootbridgeMaterialId,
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
  mat: ArchFootbridgeMaterialId,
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

/** Evaluate cambered boardwalk deck top elevation `y(x)` for `x ∈ [-7.6, +7.6]`. */
function evalDeckY(x: number): number {
  const u = Math.min(1, Math.abs(x) / 7.2);
  return 0.72 + 1.08 * (1 - u * u);
}

/** Evaluate parabolic metal arch centerline height `y(x)` for `x ∈ [-6.8, +6.8]` (peaks at `y = 6.02 m`). */
function evalArchY(x: number): number {
  const u = Math.min(1, Math.abs(x) / 6.8);
  return 0.95 + 5.08 * (1 - u * u);
}

/** Build stepped stone abutments at `+/-x` (`span = 16.0 m`), cambered deck, and +z overlook alcove. */
function addAbutmentsAndDeck(acc: MeshAcc): void {
  // Twin heavy stepped stone bridgehead abutments at x = +/-6.45..8.00 m resting flush on y = 0.
  for (const side of [-1, 1] as const) {
    const xOut = side * 8.0;
    const xMid = side * 7.15;
    const xIn = side * 6.2;
    const makeAbutRing = (y: number, insetX: number, hz: number): Vec3[] => [
      pt(xOut - side * insetX, y, -hz),
      pt(xOut - side * insetX, y, hz),
      pt(xIn + side * insetX, y, hz * 0.92),
      pt(xIn + side * insetX, y, -hz * 0.92),
    ];
    addClosedLoft(
      acc,
      [
        makeAbutRing(0.0, 0.0, 2.38),
        makeAbutRing(0.45, 0.08, 2.28),
        makeAbutRing(0.76, 0.16, 2.18),
      ],
      (r) => (r === 1 ? ARCH_FOOTBRIDGE_MATERIAL.trim : ARCH_FOOTBRIDGE_MATERIAL.stone),
      ARCH_FOOTBRIDGE_MATERIAL.stone,
      ARCH_FOOTBRIDGE_MATERIAL.secondary,
      28,
    );

    // Flanked stone arch-springing pier blocks receiving the parabolic metal ribs.
    for (const zSide of [-1, 1] as const) {
      addStackedPolygon(
        acc,
        xMid,
        zSide * 2.02,
        8,
        Math.PI / 8,
        [
          { y: 0.0, rx: 0.65, rz: 0.38 },
          { y: 0.85, rx: 0.58, rz: 0.34 },
          { y: 1.28, rx: 0.46, rz: 0.28 },
        ],
        (l) => (l === 1 ? ARCH_FOOTBRIDGE_MATERIAL.trim : ARCH_FOOTBRIDGE_MATERIAL.stone),
        ARCH_FOOTBRIDGE_MATERIAL.stone,
        ARCH_FOOTBRIDGE_MATERIAL.metal,
        28,
      );
    }
  }

  // Cambered boardwalk deck spanning x = -7.6..+7.6 m (28 smooth longitudinal stations).
  const deckSteps = 28;
  const deckRings: Vec3[][] = [];
  for (let i = 0; i <= deckSteps; i++) {
    const x = -7.6 + (15.2 * i) / deckSteps;
    const yTop = evalDeckY(x);
    const yBot = yTop - 0.34;
    // Gentle outward scenic overlook swell on the +z side near mid-span (`z = +2.55 m` vs `-2.20 m`!).
    const midBell = Math.max(0, 1 - (x / 2.6) ** 2);
    const zBack = -2.18;
    const zFront = 2.18 + 0.42 * midBell * midBell;
    deckRings.push([
      pt(x, yBot + 0.08, zBack),
      pt(x, yBot, zBack + 0.35),
      pt(x, yBot, zFront - 0.35),
      pt(x, yBot + 0.08, zFront),
      pt(x, yTop, zFront),
      pt(x, yTop + 0.04, (zFront + zBack) * 0.5),
      pt(x, yTop, zBack),
    ]);
  }
  addClosedLoft(
    acc,
    deckRings,
    (r, s) => {
      if (s === 4 || s === 5) return ARCH_FOOTBRIDGE_MATERIAL.primary;
      if (s === 3 || s === 6) return ARCH_FOOTBRIDGE_MATERIAL.trim;
      if (r >= deckSteps / 2 - 2 && r <= deckSteps / 2 + 1 && s === 2) {
        return ARCH_FOOTBRIDGE_MATERIAL.accent;
      }
      return ARCH_FOOTBRIDGE_MATERIAL.secondary;
    },
    ARCH_FOOTBRIDGE_MATERIAL.stone,
    ARCH_FOOTBRIDGE_MATERIAL.stone,
    34,
  );
}

/** Build twin parabolic metal arch ribs (`y = 6.20 m`), transverse wind braces, and 14 suspender rods. */
function addParabolicArchesAndSuspenders(acc: MeshAcc): void {
  const archSteps = 32;
  for (const zSide of [-1, 1] as const) {
    const zArch = zSide * 2.02;
    const spine: { pos: Vec3; rx: number; ry: number }[] = [];
    for (let i = 0; i <= archSteps; i++) {
      const x = -6.8 + (13.6 * i) / archSteps;
      const y = evalArchY(x);
      const u = Math.abs(x) / 6.8;
      spine.push({
        pos: pt(x, y, zArch),
        rx: 0.14 + 0.05 * u,
        ry: 0.17 + 0.06 * u,
      });
    }
    addSweptBeam(
      acc,
      spine,
      10,
      (ringIdx, segIdx) => {
        if (ringIdx >= archSteps / 2 - 2 && ringIdx <= archSteps / 2 + 1) {
          return ARCH_FOOTBRIDGE_MATERIAL.accent;
        }
        return segIdx % 2 === 0 ? ARCH_FOOTBRIDGE_MATERIAL.metal : ARCH_FOOTBRIDGE_MATERIAL.trim;
      },
      ARCH_FOOTBRIDGE_MATERIAL.metal,
      Math.PI / 10,
      38,
    );

    // 7 vertical metal suspender hanger rods per arch rib tying arch cleanly to cambered deck.
    for (const sx of [-4.8, -3.2, -1.6, 0.0, 1.6, 3.2, 4.8]) {
      addStrut(
        acc,
        pt(sx, evalDeckY(sx) - 0.06, zArch),
        pt(sx, evalArchY(sx) - 0.04, zArch),
        0.042,
        0.042,
        10,
        ARCH_FOOTBRIDGE_MATERIAL.metal,
      );
    }
  }

  // 5 overhead transverse wind-bracing tie beams connecting the twin parabolic arch ribs.
  for (const bx of [-3.6, -1.8, 0.0, 1.8, 3.6]) {
    const yBrace = evalArchY(bx);
    addStrut(
      acc,
      pt(bx, yBrace, -2.0),
      pt(bx, yBrace, 2.0),
      0.085,
      0.085,
      10,
      bx === 0 ? ARCH_FOOTBRIDGE_MATERIAL.accent : ARCH_FOOTBRIDGE_MATERIAL.metal,
    );
  }
}

/** Build continuous cambered safety railings and 4 corner glass bridgehead lantern posts. */
function addRailingsAndCornerLanterns(acc: MeshAcc): void {
  for (const zSide of [-1, 1] as const) {
    // Twin continuous cambered handrails along both sides of the bridge deck.
    for (const hOff of [0.54, 1.02]) {
      const railSpine: { pos: Vec3; rx: number; ry: number }[] = [];
      const steps = 20;
      for (let i = 0; i <= steps; i++) {
        const x = -7.0 + (14.0 * i) / steps;
        const midBell = zSide === 1 ? Math.max(0, 1 - (x / 2.6) ** 2) : 0;
        const z = zSide * (2.06 + 0.36 * midBell * midBell);
        railSpine.push({
          pos: pt(x, evalDeckY(x) + hOff, z),
          rx: 0.036,
          ry: 0.036,
        });
      }
      addSweptBeam(
        acc,
        railSpine,
        8,
        () => ARCH_FOOTBRIDGE_MATERIAL.metal,
        ARCH_FOOTBRIDGE_MATERIAL.metal,
        0,
        36,
      );
    }

    // 9 vertical balustrade stanchions per side.
    for (let k = -4; k <= 4; k++) {
      const sx = k * 1.65;
      const midBell = zSide === 1 ? Math.max(0, 1 - (sx / 2.6) ** 2) : 0;
      const z = zSide * (2.06 + 0.36 * midBell * midBell);
      const yDeck = evalDeckY(sx);
      addStrut(
        acc,
        pt(sx, yDeck - 0.04, z),
        pt(sx, yDeck + 1.04, z),
        0.038,
        0.034,
        8,
        ARCH_FOOTBRIDGE_MATERIAL.metal,
      );
    }
  }

  // Four corner bridgehead lantern posts (`x = +/-7.45 m, z = +/-2.10 m`) with faceted glass cores.
  for (const xSide of [-1, 1] as const) {
    for (const zSide of [-1, 1] as const) {
      const lx = xSide * 7.45;
      const lz = zSide * 2.1;
      addStackedPolygon(
        acc,
        lx,
        lz,
        10,
        0,
        [
          { y: 0.72, rx: 0.28, rz: 0.28 },
          { y: 1.45, rx: 0.22, rz: 0.22 },
          { y: 2.15, rx: 0.14, rz: 0.14 },
          { y: 2.32, rx: 0.22, rz: 0.22 },
          { y: 2.78, rx: 0.22, rz: 0.22 },
          { y: 2.94, rx: 0.28, rz: 0.28 },
          { y: 3.16, rx: 0.12, rz: 0.12 },
          { y: 3.3, rx: 0.035, rz: 0.035 },
        ],
        (l) => {
          if (l === 0) return ARCH_FOOTBRIDGE_MATERIAL.stone;
          if (l === 3) return ARCH_FOOTBRIDGE_MATERIAL.glass;
          if (l === 4 || l === 5) return ARCH_FOOTBRIDGE_MATERIAL.trim;
          if (l === 6) return ARCH_FOOTBRIDGE_MATERIAL.accent;
          return ARCH_FOOTBRIDGE_MATERIAL.metal;
        },
        ARCH_FOOTBRIDGE_MATERIAL.stone,
        ARCH_FOOTBRIDGE_MATERIAL.accent,
        36,
      );
    }
  }
}

/** Build the complete Ringworld Parabolic Arch Footbridge model `{ mesh, materials }`. */
export function buildArchFootbridgeModel(): ArchFootbridgeModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addAbutmentsAndDeck(acc);
  addParabolicArchesAndSuspenders(acc);
  addRailingsAndCornerLanterns(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: ARCH_FOOTBRIDGE_MATERIALS };
}

/** Convenience wrapper returning just the `SourceMesh`. */
export function buildArchFootbridge(): SourceMesh {
  return buildArchFootbridgeModel().mesh;
}

export default buildArchFootbridgeModel;
