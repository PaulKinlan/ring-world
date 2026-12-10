// Quadric edge-collapse mesh simplifier (Garland and Heckbert 1997), in the style of
// meshoptimizer's simplifier: every collapse moves one position onto a neighbouring one, so no
// new vertices are made and the output indexes the input's own vertex arrays. That lets every
// level of detail of a model share one vertex buffer (DecodedModel in @arcward/core).
//
// What it keeps, in its first (strict) pass:
// - open edges: a vertex on an open edge only slides along that edge, so no hole opens;
// - material borders and normal or uv seams: where a position has two vertices (a seam), it
//   only slides along the seam, and every corner keeps its material id;
// - corners where three or more seams or open edges meet never move, nor do the positions
//   that hold the bounding box;
// - no triangle flips or folds over (normal turns less than about 75 degrees), and no collapse
//   that would make an edge shared by more than two triangles (the link condition).
// If the strict pass cannot reach the target, a second pass lets seam and border vertices move
// off their lines, and a third lets the locked corners move. Flip and link checks always hold.
// Deterministic: the same input gives the same output, byte for byte.
import type { SourceMesh } from '@arcward/core';

/** Where a position stands in the mesh, which decides how it may move. */
const MANIFOLD = 0;
const BORDER = 1;
const SEAM = 2;
const LOCKED = 3;

/** How far the simplifier relaxed its rules to reach the target. */
export type Relaxation = 0 | 1 | 2;

export interface SimplifyResult {
  mesh: SourceMesh;
  triangles: number;
  /** 0: borders, seams and corners all kept. 1: seams and borders could move. 2: corners too. */
  relaxation: Relaxation;
  /** Largest quadric error of any collapse made, in square metres (0 if none). */
  maxError: number;
}

/** Weight of the planes that hold open edges and material borders in place. */
const BORDER_WEIGHT = 10;
/** Weight of the planes that hold normal and uv seams. */
const SEAM_WEIGHT = 1;
/** A triangle's normal may turn by at most acos(0.25), about 75 degrees, in one collapse. */
const MAX_NORMAL_TURN_COS = 0.25;
const MAX_PASSES = 64;

/**
 * Simplifies `mesh` to at most `targetTriangles` triangles, keeping its silhouette, open edges
 * and material borders. The result shares the input's vertex arrays; only `indices` is new.
 * A mesh already at or under the target is returned unchanged (the same object).
 */
export function simplifyMesh(mesh: SourceMesh, targetTriangles: number): SourceMesh {
  return simplifyMeshDetailed(mesh, targetTriangles).mesh;
}

/** `simplifyMesh` with a report of how it got there. */
export function simplifyMeshDetailed(mesh: SourceMesh, targetTriangles: number): SimplifyResult {
  if (!mesh || typeof mesh !== 'object' || Array.isArray(mesh)) {
    throw new RangeError('simplifyMeshDetailed: mesh must be an object');
  }
  if (
    !(mesh.positions instanceof Float32Array) ||
    !(mesh.normals instanceof Float32Array) ||
    !(mesh.uvs instanceof Float32Array) ||
    !(mesh.materialIds instanceof Uint8Array) ||
    !(mesh.indices instanceof Uint32Array)
  ) {
    throw new RangeError('simplifyMeshDetailed: mesh arrays must be typed arrays');
  }
  if (mesh.positions.length % 3 !== 0) {
    throw new RangeError(`positions length ${mesh.positions.length} is not a multiple of 3`);
  }
  const vCount = mesh.positions.length / 3;
  if (mesh.normals.length !== vCount * 3) {
    throw new RangeError(`normals length ${mesh.normals.length} does not match ${vCount * 3}`);
  }
  if (mesh.uvs.length !== vCount * 2) {
    throw new RangeError(`uvs length ${mesh.uvs.length} does not match ${vCount * 2}`);
  }
  if (mesh.materialIds.length !== vCount) {
    throw new RangeError(`materialIds length ${mesh.materialIds.length} does not match ${vCount}`);
  }
  if (!Number.isInteger(targetTriangles) || targetTriangles < 0) {
    throw new RangeError(`targetTriangles must be a whole number >= 0, got ${targetTriangles}`);
  }
  if (mesh.indices.length % 3 !== 0) {
    throw new RangeError(`indices length ${mesh.indices.length} is not a multiple of 3`);
  }
  const triangles = mesh.indices.length / 3;
  if (triangles <= targetTriangles) return { mesh, triangles, relaxation: 0, maxError: 0 };

  const s = new Simplifier(mesh);
  let relaxation: Relaxation = 0;
  for (const r of [0, 1, 2] as const) {
    relaxation = r;
    s.run(targetTriangles, r);
    if (s.aliveTriangles <= targetTriangles) break;
  }
  const indices = s.output();
  return {
    mesh: {
      positions: mesh.positions,
      normals: mesh.normals,
      uvs: mesh.uvs,
      materialIds: mesh.materialIds,
      indices,
    },
    triangles: indices.length / 3,
    relaxation,
    maxError: s.maxError,
  };
}

/** A min-heap of candidate collapses, ordered by cost then by push order (for determinism). */
class CollapseHeap {
  private cost: number[] = [];
  private seq: number[] = [];
  private from: number[] = [];
  private to: number[] = [];
  private verFrom: number[] = [];
  private verTo: number[] = [];
  private heap: number[] = [];
  private nextSeq = 0;

  get size(): number {
    return this.heap.length;
  }

  clear(): void {
    this.cost.length = 0;
    this.seq.length = 0;
    this.from.length = 0;
    this.to.length = 0;
    this.verFrom.length = 0;
    this.verTo.length = 0;
    this.heap.length = 0;
    this.nextSeq = 0;
  }

  push(cost: number, from: number, to: number, verFrom: number, verTo: number): void {
    const id = this.cost.length;
    this.cost.push(cost);
    this.seq.push(this.nextSeq++);
    this.from.push(from);
    this.to.push(to);
    this.verFrom.push(verFrom);
    this.verTo.push(verTo);
    const h = this.heap;
    let i = h.length;
    h.push(id);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(id, h[p] as number)) break;
      h[i] = h[p] as number;
      i = p;
    }
    h[i] = id;
  }

  /** Removes the cheapest entry and returns its id, for `entry`. */
  pop(): number {
    const h = this.heap;
    const top = h[0] as number;
    const last = h.pop() as number;
    if (h.length > 0) {
      let i = 0;
      const n = h.length;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && this.less(h[r] as number, h[l] as number) ? r : l;
        if (!this.less(h[c] as number, last)) break;
        h[i] = h[c] as number;
        i = c;
      }
      h[i] = last;
    }
    return top;
  }

  entry(id: number): [cost: number, from: number, to: number, verFrom: number, verTo: number] {
    return [
      this.cost[id] as number,
      this.from[id] as number,
      this.to[id] as number,
      this.verFrom[id] as number,
      this.verTo[id] as number,
    ];
  }

  private less(a: number, b: number): boolean {
    const ca = this.cost[a] as number;
    const cb = this.cost[b] as number;
    return ca < cb || (ca === cb && (this.seq[a] as number) < (this.seq[b] as number));
  }
}

class Simplifier {
  private readonly mesh: SourceMesh;
  /** Welded position id of every vertex. */
  private readonly posOf: Int32Array;
  private readonly px: Float64Array;
  private readonly posCount: number;
  /** Triangle corners, as vertex indices; rewritten as positions collapse. */
  private readonly tris: Uint32Array;
  private readonly triAlive: Uint8Array;
  /** Triangles that touch each position (may hold dead ones; filtered when read). */
  private readonly posTris: number[][];
  private readonly posAlive: Uint8Array;
  private readonly kind: Uint8Array;
  private readonly onBorder: Uint8Array;
  /** Positions that hold the bounding box: never moved, in any pass. */
  private readonly pinned: Uint8Array;
  private readonly version: Uint32Array;
  /** Error quadric per position: a2 ab ac ad b2 bc bd c2 cd d2. */
  private readonly q: Float64Array;
  private readonly heap = new CollapseHeap();
  aliveTriangles = 0;
  maxError = 0;

  constructor(mesh: SourceMesh) {
    this.mesh = mesh;
    const vCount = mesh.positions.length / 3;
    const triCount = mesh.indices.length / 3;

    // Weld vertices that share a position exactly: seams split vertices, not positions.
    const posOf = new Int32Array(vCount).fill(-1);
    const weld = new Map<string, number>();
    const px: number[] = [];
    const idx = mesh.indices;
    for (let i = 0; i < idx.length; i++) {
      const v = idx[i] as number;
      if (v >= vCount) throw new RangeError(`index ${v} out of range (${vCount} vertices)`);
      if (posOf[v] !== -1) continue;
      const x = mesh.positions[3 * v] as number;
      const y = mesh.positions[3 * v + 1] as number;
      const z = mesh.positions[3 * v + 2] as number;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new RangeError(`position at vertex ${v} is not finite`);
      }
      const key = `${x},${y},${z}`;
      let p = weld.get(key);
      if (p === undefined) {
        p = px.length / 3;
        weld.set(key, p);
        px.push(x, y, z);
      }
      posOf[v] = p;
    }
    this.posOf = posOf;
    this.px = Float64Array.from(px);
    const P = px.length / 3;
    this.posCount = P;

    // Vertices identical in every attribute are one vertex, so a needless split is no seam.
    this.tris = Uint32Array.from(idx);
    const same = new Map<string, number>();
    const canon = new Int32Array(vCount).fill(-1);
    for (let i = 0; i < this.tris.length; i++) {
      const v = this.tris[i] as number;
      if (canon[v] === -1) {
        const n = mesh.normals;
        const key = `${posOf[v]},${n[3 * v]},${n[3 * v + 1]},${n[3 * v + 2]},${mesh.uvs[2 * v]},${mesh.uvs[2 * v + 1]},${mesh.materialIds[v]}`;
        let c = same.get(key);
        if (c === undefined) {
          c = v;
          same.set(key, v);
        }
        canon[v] = c;
      }
      this.tris[i] = canon[v] as number;
    }
    this.triAlive = new Uint8Array(triCount);
    this.posTris = Array.from({ length: P }, () => [] as number[]);
    this.posAlive = new Uint8Array(P);
    this.kind = new Uint8Array(P);
    this.onBorder = new Uint8Array(P);
    this.pinned = new Uint8Array(P);
    this.version = new Uint32Array(P);
    this.q = new Float64Array(P * 10);

    for (let t = 0; t < triCount; t++) {
      const a = posOf[idx[3 * t] as number] as number;
      const b = posOf[idx[3 * t + 1] as number] as number;
      const c = posOf[idx[3 * t + 2] as number] as number;
      if (a === b || b === c || c === a) continue; // degenerate: dropped
      this.triAlive[t] = 1;
      this.aliveTriangles++;
      this.posTris[a]?.push(t);
      this.posTris[b]?.push(t);
      this.posTris[c]?.push(t);
      this.posAlive[a] = 1;
      this.posAlive[b] = 1;
      this.posAlive[c] = 1;
      this.addFaceQuadric(a, b, c);
    }
    this.classify();
    this.pinBounds();
  }

  /**
   * Pins the first position at each of the six faces of the bounding box. Collapses only move
   * positions onto other positions, so the bounds (and the culling sphere) then stay exact.
   */
  private pinBounds(): void {
    for (let axis = 0; axis < 3; axis++) {
      let lo = -1;
      let hi = -1;
      for (let p = 0; p < this.posCount; p++) {
        if (!this.posAlive[p]) continue;
        const x = this.px[3 * p + axis] as number;
        // Ties go to the position least free to move (a corner before a seam before a face),
        // so a pin does not stop a seam or a face from simplifying.
        const k = this.kind[p] as number;
        if (lo < 0) lo = p;
        else {
          const xl = this.px[3 * lo + axis] as number;
          if (x < xl || (x === xl && k > (this.kind[lo] as number))) lo = p;
        }
        if (hi < 0) hi = p;
        else {
          const xh = this.px[3 * hi + axis] as number;
          if (x > xh || (x === xh && k > (this.kind[hi] as number))) hi = p;
        }
      }
      if (lo >= 0) this.pinned[lo] = 1;
      if (hi >= 0) this.pinned[hi] = 1;
    }
  }

  private addFaceQuadric(a: number, b: number, c: number): void {
    const n = this.faceNormal(a, b, c);
    const len = Math.hypot(n[0], n[1], n[2]);
    if (!Number.isFinite(len) || len === 0) return;
    const area = len / 2;
    const nx = n[0] / len;
    const ny = n[1] / len;
    const nz = n[2] / len;
    const px = this.px;
    const d = -(
      nx * (px[3 * a] as number) +
      ny * (px[3 * a + 1] as number) +
      nz * (px[3 * a + 2] as number)
    );
    for (const p of [a, b, c]) this.addPlane(p, nx, ny, nz, d, area);
  }

  private addPlane(p: number, a: number, b: number, c: number, d: number, w: number): void {
    const q = this.q;
    const o = p * 10;
    q[o] = (q[o] as number) + w * a * a;
    q[o + 1] = (q[o + 1] as number) + w * a * b;
    q[o + 2] = (q[o + 2] as number) + w * a * c;
    q[o + 3] = (q[o + 3] as number) + w * a * d;
    q[o + 4] = (q[o + 4] as number) + w * b * b;
    q[o + 5] = (q[o + 5] as number) + w * b * c;
    q[o + 6] = (q[o + 6] as number) + w * b * d;
    q[o + 7] = (q[o + 7] as number) + w * c * c;
    q[o + 8] = (q[o + 8] as number) + w * c * d;
    q[o + 9] = (q[o + 9] as number) + w * d * d;
  }

  /** Error of moving position `u` onto position `v`, with the two quadrics summed. */
  private collapseCost(u: number, v: number): number {
    const q = this.q;
    const ou = u * 10;
    const ov = v * 10;
    const x = this.px[3 * v] as number;
    const y = this.px[3 * v + 1] as number;
    const z = this.px[3 * v + 2] as number;
    const s = (k: number) => (q[ou + k] as number) + (q[ov + k] as number);
    const e =
      s(0) * x * x +
      2 * s(1) * x * y +
      2 * s(2) * x * z +
      2 * s(3) * x +
      s(4) * y * y +
      2 * s(5) * y * z +
      2 * s(6) * y +
      s(7) * z * z +
      2 * s(8) * z +
      s(9);
    return Number.isFinite(e) ? Math.max(e, 0) : Number.POSITIVE_INFINITY;
  }

  private faceNormal(a: number, b: number, c: number): [number, number, number] {
    const p = this.px;
    const ax = p[3 * a] as number;
    const ay = p[3 * a + 1] as number;
    const az = p[3 * a + 2] as number;
    const ux = (p[3 * b] as number) - ax;
    const uy = (p[3 * b + 1] as number) - ay;
    const uz = (p[3 * b + 2] as number) - az;
    const vx = (p[3 * c] as number) - ax;
    const vy = (p[3 * c + 1] as number) - ay;
    const vz = (p[3 * c + 2] as number) - az;
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  }

  /**
   * Finds open edges, seams (where the two triangles of an edge use different vertices at the
   * same positions) and non-manifold edges; adds their constraint planes; sets each position's
   * kind.
   */
  private classify(): void {
    const P = this.posCount;
    const tris = this.tris;
    const posOf = this.posOf;
    interface EdgeInfo {
      count: number;
      tri: number;
      /** Vertex at the lower and higher position id, in the first triangle. */
      vLo: number;
      vHi: number;
      seam: boolean;
      materialBorder: boolean;
    }
    const edges = new Map<number, EdgeInfo>();
    const order: number[] = [];
    const mat = this.mesh.materialIds;
    for (let t = 0; t < this.triAlive.length; t++) {
      if (!this.triAlive[t]) continue;
      for (let k = 0; k < 3; k++) {
        const va = tris[3 * t + k] as number;
        const vb = tris[3 * t + ((k + 1) % 3)] as number;
        const pa = posOf[va] as number;
        const pb = posOf[vb] as number;
        const lo = Math.min(pa, pb);
        const hi = Math.max(pa, pb);
        const vLo = pa < pb ? va : vb;
        const vHi = pa < pb ? vb : va;
        const key = lo * P + hi;
        const e = edges.get(key);
        if (!e) {
          edges.set(key, { count: 1, tri: t, vLo, vHi, seam: false, materialBorder: false });
          order.push(key);
        } else {
          e.count++;
          if (e.vLo !== vLo || e.vHi !== vHi) {
            e.seam = true;
            if (mat[e.vLo] !== mat[vLo] || mat[e.vHi] !== mat[vHi]) e.materialBorder = true;
          }
        }
      }
    }

    const borderEdges = new Uint16Array(P);
    const seamEdges = new Uint16Array(P);
    const nonManifold = new Uint8Array(P);
    for (const key of order) {
      const e = edges.get(key) as EdgeInfo;
      const lo = Math.floor(key / P);
      const hi = key - lo * P;
      if (e.count > 2) {
        nonManifold[lo] = 1;
        nonManifold[hi] = 1;
      } else if (e.count === 1) {
        borderEdges[lo] = (borderEdges[lo] as number) + 1;
        borderEdges[hi] = (borderEdges[hi] as number) + 1;
        this.onBorder[lo] = 1;
        this.onBorder[hi] = 1;
        this.addEdgePlane(e.tri, lo, hi, BORDER_WEIGHT);
      } else if (e.seam) {
        seamEdges[lo] = (seamEdges[lo] as number) + 1;
        seamEdges[hi] = (seamEdges[hi] as number) + 1;
        this.addEdgePlane(e.tri, lo, hi, e.materialBorder ? BORDER_WEIGHT : SEAM_WEIGHT);
      }
    }

    // Distinct vertices (wedges) per position.
    const wedges = new Uint16Array(P);
    const seen = new Uint8Array(this.posOf.length);
    for (let t = 0; t < this.triAlive.length; t++) {
      if (!this.triAlive[t]) continue;
      for (let k = 0; k < 3; k++) {
        const v = tris[3 * t + k] as number;
        if (seen[v]) continue;
        seen[v] = 1;
        const p = posOf[v] as number;
        wedges[p] = (wedges[p] as number) + 1;
      }
    }

    for (let p = 0; p < P; p++) {
      const b = borderEdges[p] as number;
      const s = seamEdges[p] as number;
      const w = wedges[p] as number;
      let k = LOCKED;
      if (nonManifold[p]) k = LOCKED;
      // One vertex here: any seam on its edges is a split at the far end (a uv sphere's pole,
      // say), which the vertex mapping in tryCollapse keeps.
      else if (b === 0 && w === 1) k = MANIFOLD;
      else if (b === 2 && w === 1) k = BORDER;
      else if (b === 0 && s === 2 && w === 2) k = SEAM;
      this.kind[p] = k;
    }
  }

  /** A plane through edge lo-hi, at right angles to triangle `t`, weighted by length squared. */
  private addEdgePlane(t: number, lo: number, hi: number, weight: number): void {
    const tris = this.tris;
    const posOf = this.posOf;
    const n = this.faceNormal(
      posOf[tris[3 * t] as number] as number,
      posOf[tris[3 * t + 1] as number] as number,
      posOf[tris[3 * t + 2] as number] as number,
    );
    const nl = Math.hypot(n[0], n[1], n[2]);
    if (!Number.isFinite(nl) || nl === 0) return;
    const p = this.px;
    const ex = (p[3 * hi] as number) - (p[3 * lo] as number);
    const ey = (p[3 * hi + 1] as number) - (p[3 * lo + 1] as number);
    const ez = (p[3 * hi + 2] as number) - (p[3 * lo + 2] as number);
    const e2 = ex * ex + ey * ey + ez * ez;
    if (!Number.isFinite(e2) || e2 === 0) return;
    // m = e x n, the in-surface direction at right angles to the edge.
    let mx = ey * n[2] - ez * n[1];
    let my = ez * n[0] - ex * n[2];
    let mz = ex * n[1] - ey * n[0];
    const ml = Math.hypot(mx, my, mz);
    if (!Number.isFinite(ml) || ml === 0) return;
    mx /= ml;
    my /= ml;
    mz /= ml;
    const d = -(
      mx * (p[3 * lo] as number) +
      my * (p[3 * lo + 1] as number) +
      mz * (p[3 * lo + 2] as number)
    );
    this.addPlane(lo, mx, my, mz, d, weight * e2);
    this.addPlane(hi, mx, my, mz, d, weight * e2);
  }

  private mayMove(u: number, relax: Relaxation): boolean {
    if (this.pinned[u]) return false;
    const k = this.kind[u] as number;
    return k !== LOCKED || relax >= 2;
  }

  private pushCandidates(p: number, relax: Relaxation): void {
    // Neighbours in a fixed order: by triangle, then by corner.
    const seen = new Set<number>();
    for (const t of this.posTris[p] as number[]) {
      if (!this.triAlive[t]) continue;
      for (let k = 0; k < 3; k++) {
        const w = this.posOf[this.tris[3 * t + k] as number] as number;
        if (w === p || seen.has(w)) continue;
        seen.add(w);
        this.pushEdge(p, w, relax);
        this.pushEdge(w, p, relax);
      }
    }
  }

  private pushEdge(u: number, v: number, relax: Relaxation): void {
    if (!this.mayMove(u, relax)) return;
    this.heap.push(
      this.collapseCost(u, v),
      u,
      v,
      this.version[u] as number,
      this.version[v] as number,
    );
  }

  /** Collapses until at most `target` triangles remain or no collapse is allowed. */
  run(target: number, relax: Relaxation): void {
    for (let pass = 0; pass < MAX_PASSES && this.aliveTriangles > target; pass++) {
      this.heap.clear();
      const seenEdge = new Set<number>();
      const P = this.posCount;
      for (let t = 0; t < this.triAlive.length; t++) {
        if (!this.triAlive[t]) continue;
        for (let k = 0; k < 3; k++) {
          const a = this.posOf[this.tris[3 * t + k] as number] as number;
          const b = this.posOf[this.tris[3 * t + ((k + 1) % 3)] as number] as number;
          const key = a < b ? a * P + b : b * P + a;
          if (seenEdge.has(key)) continue;
          seenEdge.add(key);
          this.pushEdge(a, b, relax);
          this.pushEdge(b, a, relax);
        }
      }
      let collapsed = 0;
      while (this.heap.size > 0 && this.aliveTriangles > target) {
        const [cost, u, v, vu, vv] = this.heap.entry(this.heap.pop());
        if (!this.posAlive[u] || !this.posAlive[v]) continue;
        if (this.version[u] !== vu || this.version[v] !== vv) continue;
        if (this.tryCollapse(u, v, relax)) {
          collapsed++;
          if (cost > this.maxError) this.maxError = cost;
          this.pushCandidates(v, relax);
        }
      }
      if (collapsed === 0) break;
    }
  }

  private aliveTrisOf(p: number): number[] {
    const list = (this.posTris[p] as number[]).filter((t) => this.triAlive[t] === 1);
    this.posTris[p] = list;
    return list;
  }

  private vertexAt(t: number, p: number): number {
    for (let k = 0; k < 3; k++) {
      const v = this.tris[3 * t + k] as number;
      if (this.posOf[v] === p) return v;
    }
    return -1;
  }

  /** Moves position `u` onto position `v` if every rule allows it. */
  private tryCollapse(u: number, v: number, relax: Relaxation): boolean {
    const tu = this.aliveTrisOf(u);
    const tv = this.aliveTrisOf(v);
    const shared: number[] = [];
    const others: number[] = [];
    for (const t of tu) (this.vertexAt(t, v) >= 0 ? shared : others).push(t);
    if (shared.length === 0) return false;

    // Kind rules (strict pass): borders slide along open edges, seams along seams.
    const ku = this.kind[u] as number;
    if (relax === 0) {
      if (ku === LOCKED) return false;
      if (ku === BORDER && shared.length !== 1) return false;
      if (ku === SEAM) {
        if (shared.length !== 2) return false;
        const t0 = shared[0] as number;
        const t1 = shared[1] as number;
        if (
          this.vertexAt(t0, u) === this.vertexAt(t1, u) &&
          this.vertexAt(t0, v) === this.vertexAt(t1, v)
        ) {
          return false; // not a seam edge
        }
      }
    } else if (ku === LOCKED && relax < 2) {
      return false;
    }
    if (shared.length > 2) return false;

    // Never join two open edges across the surface (that pinches the mesh).
    if (shared.length === 2 && this.onBorder[u] && this.onBorder[v]) return false;

    // Link condition: u and v may share no neighbour except the far corners of shared triangles.
    const nu = new Set<number>();
    for (const t of tu) {
      for (let k = 0; k < 3; k++) nu.add(this.posOf[this.tris[3 * t + k] as number] as number);
    }
    let common = 0;
    const nv = new Set<number>();
    for (const t of tv) {
      for (let k = 0; k < 3; k++) {
        const w = this.posOf[this.tris[3 * t + k] as number] as number;
        if (w === u || w === v || nv.has(w)) continue;
        nv.add(w);
        if (nu.has(w)) common++;
      }
    }
    if (common !== shared.length) return false;

    // Which vertex at v each vertex at u becomes.
    const map = new Map<number, number>();
    for (const t of shared) {
      const a = this.vertexAt(t, u);
      const b = this.vertexAt(t, v);
      const m = map.get(a);
      if (m === undefined) map.set(a, b);
      else if (m !== b && relax === 0) return false;
    }
    const mat = this.mesh.materialIds;
    for (const t of others) {
      const a = this.vertexAt(t, u);
      if (map.has(a)) continue;
      if (relax === 0) return false;
      const nearest = this.nearestVertexAt(a, tv, v);
      if (nearest < 0) return false;
      map.set(a, nearest);
    }
    if (relax === 0) {
      for (const [a, b] of map) if (mat[a] !== mat[b]) return false;
    }

    // No triangle may flip, fold or collapse to nothing.
    for (const t of others) {
      const c0 = this.posOf[this.tris[3 * t] as number] as number;
      const c1 = this.posOf[this.tris[3 * t + 1] as number] as number;
      const c2 = this.posOf[this.tris[3 * t + 2] as number] as number;
      const n0 = this.faceNormal(c0, c1, c2);
      const n1 = this.faceNormal(c0 === u ? v : c0, c1 === u ? v : c1, c2 === u ? v : c2);
      const l0 = Math.hypot(n0[0], n0[1], n0[2]);
      const l1 = Math.hypot(n1[0], n1[1], n1[2]);
      if (l1 <= l0 * 1e-6 || l1 === 0) return false;
      const dot = n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2];
      if (dot < MAX_NORMAL_TURN_COS * l0 * l1) return false;
      // Nor may it end up facing away from its own shading normals.
      let shade = 0;
      for (let k = 0; k < 3; k++) {
        let c = this.tris[3 * t + k] as number;
        if (this.posOf[c] === u) c = map.get(c) as number;
        const nrm = this.mesh.normals;
        shade +=
          n1[0] * (nrm[3 * c] as number) +
          n1[1] * (nrm[3 * c + 1] as number) +
          n1[2] * (nrm[3 * c + 2] as number);
      }
      if (shade <= 0) return false;
    }

    // Apply.
    for (const t of shared) {
      this.triAlive[t] = 0;
      this.aliveTriangles--;
    }
    const vList = this.posTris[v] as number[];
    for (const t of others) {
      for (let k = 0; k < 3; k++) {
        const a = this.tris[3 * t + k] as number;
        if (this.posOf[a] === u) this.tris[3 * t + k] = map.get(a) as number;
      }
      vList.push(t);
    }
    this.posTris[u] = [];
    this.posAlive[u] = 0;
    if (this.onBorder[u]) this.onBorder[v] = 1;
    for (let k = 0; k < 10; k++) {
      this.q[v * 10 + k] = (this.q[v * 10 + k] as number) + (this.q[u * 10 + k] as number);
    }
    this.version[v] = (this.version[v] as number) + 1;
    this.version[u] = (this.version[u] as number) + 1;
    return true;
  }

  /** The vertex at position `v` (among triangles `tv`) closest in material, normal and uv to `a`. */
  private nearestVertexAt(a: number, tv: readonly number[], v: number): number {
    const m = this.mesh;
    let best = -1;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const t of tv) {
      const b = this.vertexAt(t, v);
      if (b < 0) continue;
      let score = m.materialIds[a] === m.materialIds[b] ? 0 : 100;
      for (let k = 0; k < 3; k++) {
        const d = (m.normals[3 * a + k] as number) - (m.normals[3 * b + k] as number);
        score += d * d;
      }
      for (let k = 0; k < 2; k++) {
        const d = (m.uvs[2 * a + k] as number) - (m.uvs[2 * b + k] as number);
        score += d * d;
      }
      if (score < bestScore || (score === bestScore && b < best)) {
        bestScore = score;
        best = b;
      }
    }
    return best;
  }

  /** The surviving triangles, in their original order. */
  output(): Uint32Array {
    const out = new Uint32Array(this.aliveTriangles * 3);
    let o = 0;
    for (let t = 0; t < this.triAlive.length; t++) {
      if (!this.triAlive[t]) continue;
      out[o++] = this.tris[3 * t] as number;
      out[o++] = this.tris[3 * t + 1] as number;
      out[o++] = this.tris[3 * t + 2] as number;
    }
    return out;
  }
}
