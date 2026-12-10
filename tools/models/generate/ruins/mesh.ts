// Mesh building for the ruin kit. Every piece is a set of closed solids: bevelled hexahedra
// (blocks, lifts, voussoirs, panels, inlay strips) and prisms (column stubs). Solids never share
// a vertex, because real joints separate them, so every edge of the finished mesh belongs to
// exactly two triangles of one solid. Normals are smoothed inside a crease angle, so a block's
// faces stay crisp while a slightly warped face shades as one surface.
import type { SourceMesh } from '@arcward/core';

export type Vec3 = readonly [number, number, number];

/**
 * Material ids written into SourceMesh.materialIds. They are the shared model material slots
 * (proposed decision 2026-12-09-model-material-slots, PR #1128), so a ruin is coloured by the
 * same culture palette as every other model: structure is stone, panels the secondary colour,
 * inlay and glyphs are markings, and fresh fracture faces take the accent, used sparingly.
 */
export const RUIN_MATERIAL = { structure: 5, panel: 1, inlay: 6, brokenCore: 2 } as const;
export type RuinMaterialId = (typeof RUIN_MATERIAL)[keyof typeof RUIN_MATERIAL];
/** Slot names by id, as the model manifest lists them (`materials[id]`). */
export const RUIN_MATERIALS: readonly string[] = [
  'primary',
  'secondary',
  'accent',
  'metal',
  'trim',
  'stone',
  'marking',
  'glass',
];

/** Normals of faces closer than this are smoothed together. */
const CREASE_COS = Math.cos((32 * Math.PI) / 180);
/** Positions are welded at this precision (metres) for smoothing and closure. */
const WELD = 1e-4;

export interface HexaOptions {
  /** Edge bevel in metres; 0 for a sharp box. Clamped to under half the shortest edge. */
  bevel: number;
  /** Material of the faces. */
  mat: RuinMaterialId;
  /** Material of the +y face and the bevels that touch it; default `mat`. */
  top?: RuinMaterialId;
}

/**
 * Collects triangles. Positions in metres, +y up, counter-clockwise front faces.
 */
export class MeshBuilder {
  private readonly pos: number[] = [];
  private readonly mats: number[] = [];

  get triangleCount(): number {
    return this.mats.length;
  }

  tri(a: Vec3, b: Vec3, c: Vec3, mat: number): void {
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this.mats.push(mat);
  }

  /**
   * A hexahedron given by its eight corners, indexed by bits: 1 = +x, 2 = +y, 4 = +z. Any
   * convex, non-inverted hexahedron works (tapered blocks, voussoirs, sloped broken tops).
   * The bevelled unit cube is mapped through the corners by trilinear interpolation, so the
   * solid stays closed whatever the corners are.
   */
  hexa(c: readonly Vec3[], opt: HexaOptions): void {
    if (!Array.isArray(c) || c.length !== 8) throw new Error('hexa needs 8 corners');
    if (!opt || typeof opt !== 'object' || Array.isArray(opt)) {
      throw new Error('hexa options must be an object');
    }
    const len = (a: number, b: number): number => {
      const p = c[a] as Vec3;
      const q = c[b] as Vec3;
      return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    };
    const lx = (len(0, 1) + len(2, 3) + len(4, 5) + len(6, 7)) / 4;
    const ly = (len(0, 2) + len(1, 3) + len(4, 6) + len(5, 7)) / 4;
    const lz = (len(0, 4) + len(1, 5) + len(2, 6) + len(3, 7)) / 4;
    const minLen = Math.min(lx, ly, lz);
    if (!Number.isFinite(minLen) || minLen <= 0) return;
    const rawBevel = Number.isFinite(opt.bevel) ? Math.max(0, opt.bevel) : 0;
    const bevel = Math.min(rawBevel, minLen * 0.3);
    const b = bevel > 1e-3 ? [bevel / lx, bevel / ly, bevel / lz] : [0, 0, 0];
    const top = opt.top ?? opt.mat;
    // A mirrored corner layout would turn the solid inside out; flip the winding back.
    const c0 = c[0] as Vec3;
    const handed = dot(cross(sub(c[1] as Vec3, c0), sub(c[2] as Vec3, c0)), sub(c[4] as Vec3, c0));
    const mirrored = handed < 0;
    const map = (u: number, v: number, w: number): Vec3 => {
      let ox = 0;
      let oy = 0;
      let oz = 0;
      for (let i = 0; i < 8; i++) {
        const wx = i & 1 ? u : 1 - u;
        const wy = i & 2 ? v : 1 - v;
        const wz = i & 4 ? w : 1 - w;
        const k = wx * wy * wz;
        const p = c[i] as Vec3;
        ox += p[0] * k;
        oy += p[1] * k;
        oz += p[2] * k;
      }
      return [ox, oy, oz];
    };
    // Point of corner `corner` (bits) on the face of axis `axis`: moved inward on the other axes.
    const pt = (corner: number, axis: number): Vec3 => {
      const uvw = [0, 1, 2].map((a) => {
        const s = (corner >> a) & 1;
        if (a === axis) return s;
        const ba = b[a] as number;
        return s ? 1 - ba : ba;
      });
      return [uvw[0] as number, uvw[1] as number, uvw[2] as number];
    };
    const emit = (unit: Vec3[], mat: number): void => {
      // Fix the winding in unit space, where the solid is a convex cube.
      const [a, bb, cc] = unit as [Vec3, Vec3, Vec3];
      const n = cross(sub(bb, a), sub(cc, a));
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (const p of unit) {
        cx += p[0];
        cy += p[1];
        cz += p[2];
      }
      const k = 1 / unit.length;
      const out = dot(n, [cx * k - 0.5, cy * k - 0.5, cz * k - 0.5]) >= 0;
      const ordered = out !== mirrored ? unit : [...unit].reverse();
      const world = ordered.map((p) => map(p[0], p[1], p[2]));
      for (let i = 1; i + 1 < world.length; i++) {
        this.tri(world[0] as Vec3, world[i] as Vec3, world[i + 1] as Vec3, mat);
      }
    };
    const bevelled = (b[0] as number) > 0;
    // Six faces.
    for (let axis = 0; axis < 3; axis++) {
      const p = (axis + 1) % 3;
      const q = (axis + 2) % 3;
      for (let s = 0; s < 2; s++) {
        const quad: Vec3[] = [];
        for (const [sp, sq] of [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ] as const) {
          const corner = (s << axis) | (sp << p) | (sq << q);
          quad.push(bevelled ? pt(corner, axis) : pt(corner, -1));
        }
        emit(quad, axis === 1 && s === 1 ? top : opt.mat);
      }
    }
    if (!bevelled) return;
    // Twelve edge strips.
    for (let axis = 0; axis < 3; axis++) {
      const p = (axis + 1) % 3;
      const q = (axis + 2) % 3;
      for (let sp = 0; sp < 2; sp++) {
        for (let sq = 0; sq < 2; sq++) {
          const c0 = (sp << p) | (sq << q);
          const c1 = c0 | (1 << axis);
          const touchesTop = (p === 1 && sp === 1) || (q === 1 && sq === 1);
          emit([pt(c0, p), pt(c1, p), pt(c1, q), pt(c0, q)], touchesTop ? top : opt.mat);
        }
      }
    }
    // Eight corner triangles.
    for (let corner = 0; corner < 8; corner++) {
      emit([pt(corner, 0), pt(corner, 1), pt(corner, 2)], corner & 2 ? top : opt.mat);
    }
  }

  /**
   * A vertical prism: a convex polygon in xz (counter-clockwise seen from above) from y0 up to
   * per-vertex top heights. The top cap is a fan round a centre at `topCentre`, so a broken
   * column top can be jagged. Closed.
   */
  prism(
    ringIn: readonly (readonly [number, number])[],
    y0: number,
    topsIn: readonly number[],
    topCentre: number,
    mat: RuinMaterialId,
    topMat: RuinMaterialId,
  ): void {
    if (!Array.isArray(ringIn) || ringIn.length < 3) {
      throw new RangeError('prism ring needs at least 3 vertices');
    }
    if (!Array.isArray(topsIn) || topsIn.length !== ringIn.length) {
      throw new RangeError('prism tops length must match ring length');
    }
    let ring = ringIn;
    let tops = topsIn;
    const n = ring.length;
    // Signed area in the xz plane; positive is the winding the sides below assume.
    let area = 0;
    for (let i = 0; i < n; i++) {
      const a = ring[i] as readonly [number, number];
      const b = ring[(i + 1) % n] as readonly [number, number];
      area += a[0] * b[1] - b[0] * a[1];
    }
    if (area < 0) {
      ring = [...ring].reverse();
      tops = [...tops].reverse();
    }
    let cx = 0;
    let cz = 0;
    for (const [x, z] of ring) {
      cx += x;
      cz += z;
    }
    cx /= n;
    cz /= n;
    const bottomC: Vec3 = [cx, y0, cz];
    const topC: Vec3 = [cx, topCentre, cz];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const [x0, z0] = ring[i] as readonly [number, number];
      const [x1, z1] = ring[j] as readonly [number, number];
      const t0 = tops[i] as number;
      const t1 = tops[j] as number;
      const b0: Vec3 = [x0, y0, z0];
      const b1: Vec3 = [x1, y0, z1];
      const u0: Vec3 = [x0, t0, z0];
      const u1: Vec3 = [x1, t1, z1];
      // Side, seen from outside: counter-clockwise ring means outward is to the right of i->j.
      this.tri(b0, u1, b1, mat);
      this.tri(b0, u0, u1, mat);
      this.tri(bottomC, b0, b1, mat);
      this.tri(topC, u1, u0, topMat);
    }
  }

  /** The finished mesh. Same input gives the same bytes. */
  build(): SourceMesh {
    return finishMesh(this.pos, this.mats);
  }
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Rounds a coordinate to the weld grid and returns it as an integer. */
function q(v: number): number {
  return Math.round(v / WELD);
}

function finishMesh(pos: readonly number[], mats: readonly number[]): SourceMesh {
  const triCount = mats.length;
  // Weld positions.
  const weldIndex = new Map<string, number>();
  const welded: number[] = [];
  const corner = new Int32Array(triCount * 3);
  for (let i = 0; i < triCount * 3; i++) {
    const x = pos[i * 3] as number;
    const y = pos[i * 3 + 1] as number;
    const z = pos[i * 3 + 2] as number;
    const key = `${q(x)},${q(y)},${q(z)}`;
    let idx = weldIndex.get(key);
    if (idx === undefined) {
      idx = welded.length / 3;
      weldIndex.set(key, idx);
      welded.push(q(x) * WELD, q(y) * WELD, q(z) * WELD);
    }
    corner[i] = idx;
  }
  // Face normals (area weighted); drop degenerate triangles.
  const keep: number[] = [];
  const faceN: Vec3[] = [];
  const P = (i: number): Vec3 => [
    welded[i * 3] as number,
    welded[i * 3 + 1] as number,
    welded[i * 3 + 2] as number,
  ];
  for (let t = 0; t < triCount; t++) {
    const a = corner[t * 3] as number;
    const b = corner[t * 3 + 1] as number;
    const c = corner[t * 3 + 2] as number;
    if (a === b || b === c || a === c) continue;
    const n = cross(sub(P(b), P(a)), sub(P(c), P(a)));
    if (Math.hypot(n[0], n[1], n[2]) < 1e-9) continue;
    keep.push(t);
    faceN.push(n);
  }
  const nVerts = welded.length / 3;
  const incident: number[][] = Array.from({ length: nVerts }, () => []);
  keep.forEach((t, k) => {
    for (let j = 0; j < 3; j++) (incident[corner[t * 3 + j] as number] as number[]).push(k);
  });
  // Bounds for uvs.
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxE = 0;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < nVerts; i++) {
    const [x, y, z] = P(i);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  maxE = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-6);

  const unit = (n: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 => {
    const l = Math.hypot(n[0], n[1], n[2]);
    return l > 0 && Number.isFinite(l) ? [n[0] / l, n[1] / l, n[2] / l] : fallback;
  };
  const unitFace = faceN.map((n) => unit(n));
  const outPos: number[] = [];
  const outNrm: number[] = [];
  const outUv: number[] = [];
  const outMat: number[] = [];
  const outIdx: number[] = [];
  const vertIndex = new Map<string, number>();
  keep.forEach((t, k) => {
    const fn = unitFace[k] as Vec3;
    const ax = Math.abs(fn[0]);
    const ay = Math.abs(fn[1]);
    const az = Math.abs(fn[2]);
    const mat = mats[t] as number;
    for (let j = 0; j < 3; j++) {
      const v = corner[t * 3 + j] as number;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (const o of incident[v] as number[]) {
        if (dot(unitFace[o] as Vec3, fn) < CREASE_COS) continue;
        const n = faceN[o] as Vec3;
        sx += n[0];
        sy += n[1];
        sz += n[2];
      }
      const n = unit([sx, sy, sz], fn);
      const [x, y, z] = P(v);
      // Box projection by the face's main axis, one uniform scale over the whole model so
      // detail textures keep the same density everywhere (uv = metres / largest extent).
      let u: number;
      let w: number;
      if (ay >= ax && ay >= az) {
        u = (x - minX) / maxE;
        w = (z - minZ) / maxE;
      } else if (ax >= az) {
        u = (z - minZ) / maxE;
        w = (y - minY) / maxE;
      } else {
        u = (x - minX) / maxE;
        w = (y - minY) / maxE;
      }
      const nq = [Math.round(n[0] * 4096), Math.round(n[1] * 4096), Math.round(n[2] * 4096)];
      const uq = [Math.round(u * 65535), Math.round(w * 65535)];
      const key = `${v}|${nq[0]},${nq[1]},${nq[2]}|${mat}|${uq[0]},${uq[1]}`;
      let idx = vertIndex.get(key);
      if (idx === undefined) {
        idx = outMat.length;
        vertIndex.set(key, idx);
        outPos.push(x, y, z);
        outNrm.push(n[0], n[1], n[2]);
        outUv.push((uq[0] as number) / 65535, (uq[1] as number) / 65535);
        outMat.push(mat);
      }
      outIdx.push(idx);
    }
  });
  return {
    positions: new Float32Array(outPos),
    normals: new Float32Array(outNrm),
    uvs: new Float32Array(outUv),
    materialIds: new Uint8Array(outMat),
    indices: new Uint32Array(outIdx),
  };
}

/** Eight corners of an axis-aligned box. */
export function boxCorners(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  const c: Vec3[] = [];
  for (let i = 0; i < 8; i++) c.push([i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0]);
  return c;
}

/** Eight corners of a box of size (sx, sy, sz) centred at `c`, turned by yaw, then pitch, roll. */
export function orientedBox(
  centre: Vec3,
  size: Vec3,
  yaw: number,
  pitch: number,
  roll: number,
): Vec3[] {
  const out: Vec3[] = [];
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  for (let i = 0; i < 8; i++) {
    let x = (i & 1 ? 0.5 : -0.5) * size[0];
    let y = (i & 2 ? 0.5 : -0.5) * size[1];
    let z = (i & 4 ? 0.5 : -0.5) * size[2];
    // roll about z
    [x, y] = [x * cr - y * sr, x * sr + y * cr];
    // pitch about x
    [y, z] = [y * cp - z * sp, y * sp + z * cp];
    // yaw about y
    [x, z] = [x * cy + z * sy, -x * sy + z * cy];
    out.push([centre[0] + x, centre[1] + y, centre[2] + z]);
  }
  return out;
}
