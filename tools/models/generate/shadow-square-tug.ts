// Procedural Niven Ringworld Shadow-Square Orbital Tensioning Tug generator (`ModelKind = 'craft'`).
//
// Architectural silhouette (`~11.0 m wide x 4.2 m tall x 12.6 m long`):
//   - Heavy orbital tug hull (`z = -6.0 .. +6.6 m`) resting on twin wide grappling/landing skids
//     at `min.y === 0.000 m`, nose grapple arms & alignment laser mast pointing forward (`+z`)
//   - Armored fusion reactor core (`secondary`) & twin spherical propellant tanks (`stone` thermal
//     insulation tiles + `metal` manifold collars)
//   - Elevated faceted bridge observation cupola (`glass` + `trim` coaming)
//   - Twin wide swept thermal radiator wing-booms (`x = +/-5.50 m`, `marking` + `accent` wingtips)
//   - Aft twin heavy ion-fusion reaction drive bells (`metal` + `stone` refractory throats).
//
// Coordinate frame (`packages/core/src/models.ts`):
//   Metres, right-handed, +y up, origin (0, 0, 0) at centre of base (`min.y === 0`),
//   grapple bow pointing +z, symmetric across x = 0, closed outward-CCW 2-manifold solids.
import { MODEL_BASE_MATERIALS, type SourceMesh } from '@arcward/core';

/** All 8 base material names used by the Shadow-Square Tug (`MODEL_BASE_MATERIALS`). */
export const SHADOW_SQUARE_TUG_MATERIALS: readonly string[] = [...MODEL_BASE_MATERIALS];

export const SHADOW_SQUARE_TUG_MATERIAL = {
  primary: 0,
  secondary: 1,
  accent: 2,
  metal: 3,
  trim: 4,
  stone: 5,
  marking: 6,
  glass: 7,
} as const;

type MatId = (typeof SHADOW_SQUARE_TUG_MATERIAL)[keyof typeof SHADOW_SQUARE_TUG_MATERIAL];

export const SHADOW_SQUARE_TUG_SIZE = {
  widthM: 11.0,
  heightM: 4.2,
  lengthM: 12.6,
} as const;

export interface ShadowSquareTugModel {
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
  creaseDeg = 38,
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

function addTugHullAndBridge(acc: MeshAcc): void {
  // Armored industrial tug spine fuselage (`z = -5.4 .. +5.6 m`, extruded to grapple boom at `+6.6 m`).
  const M = 40;
  const fKeys = [
    { z: -5.4, cy: 1.55, rx: 1.15, ry: 0.92 },
    { z: -3.2, cy: 1.62, rx: 1.48, ry: 1.05 },
    { z: -0.4, cy: 1.58, rx: 1.42, ry: 1.0 },
    { z: 2.5, cy: 1.48, rx: 1.12, ry: 0.86 },
    { z: 4.5, cy: 1.32, rx: 0.72, ry: 0.56 },
    { z: 5.8, cy: 1.22, rx: 0.36, ry: 0.3 },
    { z: 6.6, cy: 1.18, rx: 0.16, ry: 0.14 },
  ];
  const stations: typeof fKeys = [];
  for (let i = 0; i < fKeys.length - 1; i++) {
    const a = at(fKeys, i);
    const b = at(fKeys, i + 1);
    for (let k = 0; k < 4; k++) {
      const t = k / 4;
      stations.push({
        z: a.z + (b.z - a.z) * t,
        cy: a.cy + (b.cy - a.cy) * t,
        rx: a.rx + (b.rx - a.rx) * t,
        ry: a.ry + (b.ry - a.ry) * t,
      });
    }
  }
  stations.push(at(fKeys, fKeys.length - 1));
  const rings = stations.map((st) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < M; s++) {
      const a = (s / M) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      ring.push(pt(Math.sign(ca) * Math.abs(ca) ** 0.78 * st.rx, st.cy + sa * st.ry, st.z));
    }
    return ring;
  });
  addClosedLoft(
    acc,
    rings,
    (r, s) => {
      const sa = Math.sin(((s + 0.5) / M) * TAU);
      if (r >= 16 && r < 20) return SHADOW_SQUARE_TUG_MATERIAL.accent;
      if (r >= 10 && r < 14 && sa > 0.35) return SHADOW_SQUARE_TUG_MATERIAL.marking;
      if (sa < -0.35) return SHADOW_SQUARE_TUG_MATERIAL.stone;
      return SHADOW_SQUARE_TUG_MATERIAL.primary;
    },
    SHADOW_SQUARE_TUG_MATERIAL.metal,
    SHADOW_SQUARE_TUG_MATERIAL.accent,
    40,
  );

  // Bridge command module (`y = 2.45 .. 4.20 m`) + faceted panoramic observation viewport (`glass`).
  const bKeys = [
    { z: 0.4, cy: 2.85, rx: 0.75, ry: 0.55 },
    { z: 1.35, cy: 3.35, rx: 0.88, ry: 0.85 },
    { z: 2.35, cy: 3.12, rx: 0.72, ry: 0.65 },
    { z: 3.15, cy: 2.65, rx: 0.42, ry: 0.34 },
  ];
  const bridgeStations: typeof bKeys = [];
  for (let i = 0; i < bKeys.length - 1; i++) {
    const a = at(bKeys, i);
    const b = at(bKeys, i + 1);
    for (let k = 0; k < 3; k++) {
      const t = k / 3;
      bridgeStations.push({
        z: a.z + (b.z - a.z) * t,
        cy: a.cy + (b.cy - a.cy) * t,
        rx: a.rx + (b.rx - a.rx) * t,
        ry: a.ry + (b.ry - a.ry) * t,
      });
    }
  }
  bridgeStations.push(at(bKeys, bKeys.length - 1));
  const bM = 28;
  const bridgeRings = bridgeStations.map((st) => {
    const ring: Vec3[] = [];
    for (let s = 0; s < bM; s++) {
      const a = (s / bM) * TAU;
      ring.push(pt(Math.cos(a) * st.rx, st.cy + Math.sin(a) * st.ry, st.z));
    }
    return ring;
  });
  addClosedLoft(
    acc,
    bridgeRings,
    (r, s) => {
      const sa = Math.sin(((s + 0.5) / bM) * TAU);
      if (r >= 5 && sa > 0.1) return SHADOW_SQUARE_TUG_MATERIAL.glass;
      return SHADOW_SQUARE_TUG_MATERIAL.trim;
    },
    SHADOW_SQUARE_TUG_MATERIAL.trim,
    SHADOW_SQUARE_TUG_MATERIAL.trim,
    42,
  );
}

function addRadiatorWingsPodsAndSkids(acc: MeshAcc): void {
  // Twin wide thermal radiator-sail wing booms (`+/-5.50 m` span -> `11.0 m` width) + outer ion pods.
  for (const side of [-1, 1] as const) {
    const wingRings = [
      { x: side * 1.35, zLe: 1.5, zTe: -4.2, y: 1.62, th: 0.16 },
      { x: side * 3.4, zLe: 0.65, zTe: -4.35, y: 1.75, th: 0.11 },
      { x: side * 5.1, zLe: -0.2, zTe: -4.5, y: 1.92, th: 0.08 },
      { x: side * 5.5, zLe: -0.65, zTe: -4.55, y: 2.08, th: 0.05 },
    ].map((ws) => [
      pt(ws.x, ws.y, ws.zLe),
      pt(ws.x, ws.y + ws.th, ws.zLe * 0.5 + ws.zTe * 0.5),
      pt(ws.x, ws.y, ws.zTe),
      pt(ws.x, ws.y - ws.th * 0.8, ws.zLe * 0.5 + ws.zTe * 0.5),
    ]);
    addClosedLoft(
      acc,
      wingRings,
      (r, s) => {
        if (r === 2) return SHADOW_SQUARE_TUG_MATERIAL.accent;
        if (r === 1 && s <= 1) return SHADOW_SQUARE_TUG_MATERIAL.marking;
        return SHADOW_SQUARE_TUG_MATERIAL.secondary;
      },
      SHADOW_SQUARE_TUG_MATERIAL.trim,
      SHADOW_SQUARE_TUG_MATERIAL.accent,
      30,
    );

    // Twin heavy drive thruster nacelles & ceramic nozzles (`z = -6.00 .. -2.60 m`).
    const podKeys = [
      { z: -6.0, r: 0.36, mat: SHADOW_SQUARE_TUG_MATERIAL.stone },
      { z: -5.5, r: 0.52, mat: SHADOW_SQUARE_TUG_MATERIAL.metal },
      { z: -4.1, r: 0.58, mat: SHADOW_SQUARE_TUG_MATERIAL.primary },
      { z: -2.6, r: 0.42, mat: SHADOW_SQUARE_TUG_MATERIAL.secondary },
    ];
    const podStations: typeof podKeys = [];
    for (let i = 0; i < podKeys.length - 1; i++) {
      const a = at(podKeys, i);
      const b = at(podKeys, i + 1);
      for (let k = 0; k < 4; k++) {
        const t = k / 4;
        podStations.push({ z: a.z + (b.z - a.z) * t, r: a.r + (b.r - a.r) * t, mat: a.mat });
      }
    }
    podStations.push(at(podKeys, podKeys.length - 1));
    const podM = 32;
    const podRings = podStations.map((ps) => {
      const ring: Vec3[] = [];
      for (let s = 0; s < podM; s++) {
        const a = (s / podM) * TAU;
        ring.push(pt(side * 1.95 + Math.cos(a) * ps.r, 1.52 + Math.sin(a) * ps.r, ps.z));
      }
      return ring;
    });
    addClosedLoft(
      acc,
      podRings,
      (r) => at(podStations, r).mat,
      SHADOW_SQUARE_TUG_MATERIAL.stone,
      SHADOW_SQUARE_TUG_MATERIAL.metal,
      36,
    );

    // Grounded heavy maintenance landing/docking skid touching `y = 0.000 m`.
    const sx = side * 1.25;
    const skidRings = [
      { z: -4.5, y0: 0.14, y1: 0.3, w: 0.16 },
      { z: -3.6, y0: 0.0, y1: 0.18, w: 0.18 },
      { z: 3.1, y0: 0.0, y1: 0.18, w: 0.18 },
      { z: 4.1, y0: 0.16, y1: 0.32, w: 0.14 },
    ].map((sk) => [
      pt(sx - sk.w, sk.y1, sk.z),
      pt(sx + sk.w, sk.y1, sk.z),
      pt(sx + sk.w, sk.y0, sk.z),
      pt(sx - sk.w, sk.y0, sk.z),
    ]);
    addClosedLoft(
      acc,
      skidRings,
      () => SHADOW_SQUARE_TUG_MATERIAL.metal,
      SHADOW_SQUARE_TUG_MATERIAL.trim,
      SHADOW_SQUARE_TUG_MATERIAL.trim,
      25,
    );

    // Skid vertical struts attaching cleanly to belly frame (`y = 0.72 m`).
    for (const sz of [-2.4, 2.0]) {
      const bot = [
        pt(sx - 0.11, 0.15, sz - 0.14),
        pt(sx + 0.11, 0.15, sz - 0.14),
        pt(sx + 0.11, 0.15, sz + 0.14),
        pt(sx - 0.11, 0.15, sz + 0.14),
      ];
      const top = [
        pt(sx * 0.75 - 0.11, 0.76, sz - 0.14),
        pt(sx * 0.75 + 0.11, 0.76, sz - 0.14),
        pt(sx * 0.75 + 0.11, 0.76, sz + 0.14),
        pt(sx * 0.75 - 0.11, 0.76, sz + 0.14),
      ];
      addClosedLoft(
        acc,
        [bot, top],
        () => SHADOW_SQUARE_TUG_MATERIAL.trim,
        SHADOW_SQUARE_TUG_MATERIAL.trim,
        SHADOW_SQUARE_TUG_MATERIAL.trim,
        25,
      );
    }
  }
}

/** Build the complete Niven Shadow-Square Orbital Tensioning Tug `{ mesh, materials }`. */
export function buildShadowSquareTugModel(): ShadowSquareTugModel {
  const acc: MeshAcc = {
    positions: [],
    normals: [],
    uvs: [],
    materialIds: [],
    indices: [],
  };

  addTugHullAndBridge(acc);
  addRadiatorWingsPodsAndSkids(acc);

  const mesh: SourceMesh = {
    positions: new Float32Array(acc.positions),
    normals: new Float32Array(acc.normals),
    uvs: new Float32Array(acc.uvs),
    materialIds: new Uint8Array(acc.materialIds),
    indices: new Uint32Array(acc.indices),
  };

  return { mesh, materials: SHADOW_SQUARE_TUG_MATERIALS };
}

export function buildShadowSquareTug(): SourceMesh {
  return buildShadowSquareTugModel().mesh;
}

export default buildShadowSquareTugModel;
