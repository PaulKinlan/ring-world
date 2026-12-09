// Procedural No Man's Sky Elevated Starship Landing Pad generator (`ModelKind = 'station'`).
//
// Architectural silhouette (`~14.0 m wide x 4.4 m tall x 14.0 m deep`):
//   - Heavy grounded octagonal concrete/stone foundation plinth (`min.y === 0.000 m`) with 8 angled
//     support piers holding an elevated armored octagonal starship landing deck (`r = 6.0 m`)
//   - Raised concentric holo-pad target ring (`marking` + `accent`) & segmented clamp collars
//   - Four angled perimeter exhaust blast-deflector shields (`stone` refractory liners + `secondary`)
//   - Four corner approach guidance beacon pylons rising cleanly to `y = 4.40 m` (`glass` beacons)
//   - Asymmetric-detail refueling gantry stanchion & articulated transfer conduit pipe (`metal`/`trim`)
//     anchored flush on the `-x` apron.
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (`min.y === 0`),
//   primary approach corridor facing +z, closed outward-CCW 2-manifold solids.
import { MODEL_BASE_MATERIALS, type SourceMesh } from '@arcward/core';

/** All 8 base material names used by the Starship Landing Pad (`MODEL_BASE_MATERIALS`). */
export const STARSHIP_LANDING_PAD_MATERIALS: readonly string[] = [...MODEL_BASE_MATERIALS];

export const STARSHIP_LANDING_PAD_MATERIAL = {
  primary: 0,
  secondary: 1,
  accent: 2,
  metal: 3,
  trim: 4,
  stone: 5,
  marking: 6,
  glass: 7,
} as const;

type MatId = (typeof STARSHIP_LANDING_PAD_MATERIAL)[keyof typeof STARSHIP_LANDING_PAD_MATERIAL];

export const STARSHIP_LANDING_PAD_SIZE = {
  widthM: 14.0,
  heightM: 4.4,
  depthM: 14.0,
} as const;

export interface StarshipLandingPadModel {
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
  readonly mat: MatId;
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
  creaseDeg = 42,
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

  const emitVertex = (pi: number, ti: number, uv: Vec2, mat: MatId): number => {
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

function addClosedLoft(
  acc: MeshAcc,
  rings: readonly (readonly Vec3[])[],
  matFn: (r: number, s: number) => MatId,
  capStartMat: MatId,
  capEndMat: MatId,
  creaseDeg = 35,
): void {
  const R = rings.length;
  if (R < 2) return;
  const M = at(rings, 0).length;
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
    return pt(sx / M, sy / M, sz / M);
  };
  const startCapIdx = pts.length;
  pts.push(centroid(at(rings, 0)));
  const endCapIdx = pts.length;
  pts.push(centroid(at(rings, R - 1)));

  const tris: TriSpec[] = [];
  for (let r = 0; r < R - 1; r++) {
    const v0 = r / (R - 1);
    const v1 = (r + 1) / (R - 1);
    for (let s = 0; s < M; s++) {
      const sNext = (s + 1) % M;
      const u0 = s / M;
      const u1 = (s + 1) / M;
      const a = r * M + s;
      const b = r * M + sNext;
      const c = (r + 1) * M + sNext;
      const d = (r + 1) * M + s;
      const m = matFn(r, s);
      tris.push({ a, b, c, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat: m });
      tris.push({ a, b: c, c: d, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat: m });
    }
  }

  for (let s = 0; s < M; s++) {
    const sNext = (s + 1) % M;
    tris.push({
      a: startCapIdx,
      b: sNext,
      c: s,
      uvA: [0.5, 0.5],
      uvB: [(s + 1) / M, 0],
      uvC: [s / M, 0],
      mat: capStartMat,
    });
    const base = (R - 1) * M;
    tris.push({
      a: endCapIdx,
      b: base + s,
      c: base + sNext,
      uvA: [0.5, 0.5],
      uvB: [s / M, 1],
      uvC: [(s + 1) / M, 1],
      mat: capEndMat,
    });
  }

  emitClosedSolid(acc, pts, tris, creaseDeg);
}

function addClosedTorus(
  acc: MeshAcc,
  centerY: number,
  majorR: number,
  minorRx: number,
  minorRy: number,
  majorSegs: number,
  minorSegs: number,
  matFn: (maj: number, min: number) => MatId,
): void {
  const pts: Vec3[] = [];
  for (let i = 0; i < majorSegs; i++) {
    const phi = (i / majorSegs) * TAU;
    const cp = Math.cos(phi);
    const sp = Math.sin(phi);
    for (let j = 0; j < minorSegs; j++) {
      const th = (j / minorSegs) * TAU;
      const r = majorR + Math.cos(th) * minorRx;
      pts.push(pt(cp * r, centerY + Math.sin(th) * minorRy, sp * r));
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
      const a = i * minorSegs + j;
      const b = iNext * minorSegs + j;
      const c = iNext * minorSegs + jNext;
      const d = i * minorSegs + jNext;
      const m = matFn(i, j);
      tris.push({ a, b, c, uvA: [u0, v0], uvB: [u1, v0], uvC: [u1, v1], mat: m });
      tris.push({ a, b: c, c: d, uvA: [u0, v0], uvB: [u1, v1], uvC: [u0, v1], mat: m });
    }
  }
  emitClosedSolid(acc, pts, tris, 45);
}

function addOctagonalDeckAndPlinth(acc: MeshAcc): void {
  // Grounded stone masonry plinth + beveled elevated octagonal armored landing deck (`y = 0 .. 1.05 m`).
  const octSegs = 64; // High-density beveled octagon (8 flat walls + corner chamfers).
  const deckProfile = (rScale: number, angle: number): number => {
    const sector = ((angle + Math.PI / 8) % (Math.PI / 4)) - Math.PI / 8;
    const octR = 1 / Math.cos(sector);
    return rScale * (0.94 + 0.06 * octR);
  };
  const stations = [
    { y: 0.0, r: 6.55, mat: STARSHIP_LANDING_PAD_MATERIAL.stone },
    { y: 0.28, r: 6.42, mat: STARSHIP_LANDING_PAD_MATERIAL.stone },
    { y: 0.56, r: 5.75, mat: STARSHIP_LANDING_PAD_MATERIAL.secondary },
    { y: 0.78, r: 6.45, mat: STARSHIP_LANDING_PAD_MATERIAL.primary },
    { y: 1.04, r: 6.22, mat: STARSHIP_LANDING_PAD_MATERIAL.trim },
    { y: 1.12, r: 5.9, mat: STARSHIP_LANDING_PAD_MATERIAL.secondary },
  ];
  const rings = stations.map((st) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < octSegs; s++) {
      const a = (s / octSegs) * TAU;
      const rad = deckProfile(st.r, a);
      ring.push(pt(Math.cos(a) * rad, st.y, Math.sin(a) * rad));
    }
    return ring;
  });
  addClosedLoft(
    acc,
    rings,
    (r) => at(stations, r).mat,
    STARSHIP_LANDING_PAD_MATERIAL.stone,
    STARSHIP_LANDING_PAD_MATERIAL.secondary,
    28,
  );

  // Inner raised center pad plate + bullseye chevron markings.
  addClosedTorus(acc, 1.13, 3.85, 0.22, 0.075, 64, 16, (i) =>
    i % 8 < 4 ? STARSHIP_LANDING_PAD_MATERIAL.accent : STARSHIP_LANDING_PAD_MATERIAL.marking,
  );

  // Holographic guidance ring suspended along outer rim collar (`y = 1.28 m`).
  addClosedTorus(acc, 1.26, 4.95, 0.14, 0.11, 72, 16, (i) =>
    i % 6 === 0 ? STARSHIP_LANDING_PAD_MATERIAL.glass : STARSHIP_LANDING_PAD_MATERIAL.metal,
  );

  // Inner concentric blast-pit grate torus ring (`y = 1.15 m`).
  addClosedTorus(acc, 1.15, 2.25, 0.18, 0.06, 48, 12, () => STARSHIP_LANDING_PAD_MATERIAL.metal);
}

function addApproachBeaconsAndBlastDeflectors(acc: MeshAcc): void {
  // Four corner approach beacon pylons (`r = 6.20 m`, rising to `y = 4.40 m`) with glass lanterns.
  const angles = [Math.PI * 0.25, Math.PI * 0.75, Math.PI * 1.25, Math.PI * 1.75];
  for (let bi = 0; bi < angles.length; bi++) {
    const ang = at(angles, bi);
    const cx = Math.cos(ang) * 6.0;
    const cz = Math.sin(ang) * 6.0;
    const forward = cz > 0;
    const pylonKeys = [
      { y: 1.05, r: 0.42, ox: 0, oz: 0, mat: STARSHIP_LANDING_PAD_MATERIAL.trim },
      {
        y: 1.85,
        r: 0.34,
        ox: -Math.cos(ang) * 0.08,
        oz: -Math.sin(ang) * 0.08,
        mat: STARSHIP_LANDING_PAD_MATERIAL.primary,
      },
      {
        y: 2.95,
        r: 0.26,
        ox: -Math.cos(ang) * 0.18,
        oz: -Math.sin(ang) * 0.18,
        mat: forward ? STARSHIP_LANDING_PAD_MATERIAL.accent : STARSHIP_LANDING_PAD_MATERIAL.primary,
      },
      {
        y: 3.72,
        r: 0.22,
        ox: -Math.cos(ang) * 0.22,
        oz: -Math.sin(ang) * 0.22,
        mat: STARSHIP_LANDING_PAD_MATERIAL.glass,
      },
      {
        y: 4.4,
        r: 0.1,
        ox: -Math.cos(ang) * 0.22,
        oz: -Math.sin(ang) * 0.22,
        mat: STARSHIP_LANDING_PAD_MATERIAL.metal,
      },
    ];
    const pylonStations: typeof pylonKeys = [];
    for (let i = 0; i < pylonKeys.length - 1; i++) {
      const a = at(pylonKeys, i);
      const b = at(pylonKeys, i + 1);
      for (let k = 0; k < 2; k++) {
        const t = k / 2;
        pylonStations.push({
          y: a.y + (b.y - a.y) * t,
          r: a.r + (b.r - a.r) * t,
          ox: a.ox + (b.ox - a.ox) * t,
          oz: a.oz + (b.oz - a.oz) * t,
          mat: a.mat,
        });
      }
    }
    pylonStations.push(at(pylonKeys, pylonKeys.length - 1));
    const rings = pylonStations.map((ps) => {
      const ring: Vec3[] = [];
      for (let s = 0; s < 16; s++) {
        const a = (s / 16) * TAU;
        ring.push(pt(cx + ps.ox + Math.cos(a) * ps.r, ps.y, cz + ps.oz + Math.sin(a) * ps.r));
      }
      return ring;
    });
    addClosedLoft(
      acc,
      rings,
      (r) => at(pylonStations, r).mat,
      STARSHIP_LANDING_PAD_MATERIAL.trim,
      STARSHIP_LANDING_PAD_MATERIAL.metal,
      36,
    );
  }

  // Four angled perimeter exhaust blast-deflector shields along cardinal edges (`+/-x`, `+/-z`).
  for (const dir of [
    { ax: 1, az: 0 },
    { ax: -1, az: 0 },
    { ax: 0, az: -1 },
    { ax: 0, az: 1 },
  ]) {
    const px = -dir.az;
    const pz = dir.ax;
    const baseDist = 6.15;
    const shieldHalfW = 2.05;
    const shieldRings = [
      { y: 1.06, d: baseDist, th: 0.14 },
      { y: 1.48, d: baseDist + 0.28, th: 0.12 },
      { y: 1.92, d: baseDist + 0.54, th: 0.09 },
    ].map((sr) => [
      pt(
        dir.ax * (sr.d - sr.th) - px * shieldHalfW,
        sr.y,
        dir.az * (sr.d - sr.th) - pz * shieldHalfW,
      ),
      pt(
        dir.ax * (sr.d - sr.th) + px * shieldHalfW,
        sr.y,
        dir.az * (sr.d - sr.th) + pz * shieldHalfW,
      ),
      pt(
        dir.ax * (sr.d + sr.th) + px * shieldHalfW,
        sr.y,
        dir.az * (sr.d + sr.th) + pz * shieldHalfW,
      ),
      pt(
        dir.ax * (sr.d + sr.th) - px * shieldHalfW,
        sr.y,
        dir.az * (sr.d + sr.th) - pz * shieldHalfW,
      ),
    ]);
    addClosedLoft(
      acc,
      shieldRings,
      (r, s) => {
        if (s === 0) return STARSHIP_LANDING_PAD_MATERIAL.stone;
        if (r === 1 && s === 2) return STARSHIP_LANDING_PAD_MATERIAL.marking;
        return STARSHIP_LANDING_PAD_MATERIAL.secondary;
      },
      STARSHIP_LANDING_PAD_MATERIAL.trim,
      STARSHIP_LANDING_PAD_MATERIAL.trim,
      25,
    );
  }
}

function addRefuelingConduitStation(acc: MeshAcc): void {
  // Grounded fuel pump terminal tower on the `-x` perimeter (`y = 0.000 .. 2.70 m`) + articulated
  // overhead cryogenic hose conduit sweeping cleanly onto the deck (`x = -6.95 .. -4.45 m`).
  const pumpRings = [
    { y: 0.0, w: 0.65, d: 0.72 },
    { y: 0.35, w: 0.58, d: 0.65 },
    { y: 2.05, w: 0.5, d: 0.55 },
    { y: 2.65, w: 0.38, d: 0.42 },
  ].map((st) => [
    pt(-6.35 - st.w, st.y, -st.d),
    pt(-6.35 + st.w, st.y, -st.d),
    pt(-6.35 + st.w, st.y, st.d),
    pt(-6.35 - st.w, st.y, st.d),
  ]);
  addClosedLoft(
    acc,
    pumpRings,
    (r) => (r === 2 ? STARSHIP_LANDING_PAD_MATERIAL.accent : STARSHIP_LANDING_PAD_MATERIAL.primary),
    STARSHIP_LANDING_PAD_MATERIAL.stone,
    STARSHIP_LANDING_PAD_MATERIAL.metal,
    28,
  );

  // Articulated overhead refueling pipe conduit loft (`16` radial segs x `9` curve steps).
  const pipeStations = [
    { x: -6.2, y: 2.35, z: 0.0, r: 0.16 },
    { x: -5.85, y: 2.68, z: 0.08, r: 0.14 },
    { x: -5.45, y: 2.55, z: 0.15, r: 0.14 },
    { x: -5.05, y: 2.05, z: 0.22, r: 0.14 },
    { x: -4.72, y: 1.48, z: 0.28, r: 0.16 },
    { x: -4.52, y: 1.08, z: 0.3, r: 0.2 },
  ];
  const pipeRings = pipeStations.map((ps) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < 16; s++) {
      const a = (s / 16) * TAU;
      ring.push(pt(ps.x, ps.y + Math.sin(a) * ps.r, ps.z + Math.cos(a) * ps.r));
    }
    return ring;
  });
  addClosedLoft(
    acc,
    pipeRings,
    (r) =>
      r === 0 || r === 4
        ? STARSHIP_LANDING_PAD_MATERIAL.accent
        : STARSHIP_LANDING_PAD_MATERIAL.metal,
    STARSHIP_LANDING_PAD_MATERIAL.trim,
    STARSHIP_LANDING_PAD_MATERIAL.trim,
    38,
  );

  // Opposite (`+x`) symmetrical telemetry beacon mast (`x = +6.95 m`, keeping `x` balanced within 0.05).
  const eastPlinthRings = [
    { y: 0.0, w: 0.55, d: 0.58 },
    { y: 1.65, w: 0.42, d: 0.46 },
  ].map((st) => [
    pt(6.45 - st.w, st.y, -st.d),
    pt(6.45 + st.w, st.y, -st.d),
    pt(6.45 + st.w, st.y, st.d),
    pt(6.45 - st.w, st.y, st.d),
  ]);
  addClosedLoft(
    acc,
    eastPlinthRings,
    () => STARSHIP_LANDING_PAD_MATERIAL.secondary,
    STARSHIP_LANDING_PAD_MATERIAL.stone,
    STARSHIP_LANDING_PAD_MATERIAL.metal,
    28,
  );
}

/** Build the complete No Man's Sky Elevated Starship Landing Pad `{ mesh, materials }`. */
export function buildStarshipLandingPadModel(): StarshipLandingPadModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addOctagonalDeckAndPlinth(acc);
  addApproachBeaconsAndBlastDeflectors(acc);
  addRefuelingConduitStation(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: STARSHIP_LANDING_PAD_MATERIALS };
}

export function buildStarshipLandingPad(): SourceMesh {
  return buildStarshipLandingPadModel().mesh;
}

export default buildStarshipLandingPadModel;
