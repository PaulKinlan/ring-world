// Volume-preserving Taubin (lambda | mu) Laplacian smoothing with boundary locking,
// accelerated by bounded v128 WASM (`taubin_smooth_simd`) with bit-equivalent TS fallback.
import type { TaubinSmoothOptions } from './types.ts';
import {
  align16,
  ensureSculptWasmBytes,
  getSubdTaubinWasm,
  SUBD_TAUBIN_MAX_BYTES,
} from './wasm/runtime.ts';

export interface VertexAdjacency {
  readonly offsets: Int32Array;
  readonly adj: Int32Array;
  readonly isBoundary: Uint8Array;
}

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/** Builds CSR unique vertex-neighbor adjacency with zero Set/Map allocations. */
export function buildVertexAdjacency(vertCount: number, indices: Uint32Array): VertexAdjacency {
  const triCount = Math.floor(indices.length / 3);
  const isBoundary = new Uint8Array(vertCount);
  if (vertCount === 0 || triCount === 0) {
    return { offsets: new Int32Array(vertCount + 1), adj: new Int32Array(0), isBoundary };
  }

  const maxEdges = triCount * 3;
  const tableSize = nextPow2(Math.max(32, maxEdges * 2));
  const mask = tableSize - 1;
  const head = new Int32Array(tableSize);
  head.fill(-1);

  const eA = new Int32Array(maxEdges);
  const eB = new Int32Array(maxEdges);
  const eCount = new Uint8Array(maxEdges);
  const deg = new Int32Array(vertCount);
  let uniqueEdges = 0;

  const touchEdge = (aIn: number, bIn: number): void => {
    if (aIn === bIn || aIn >= vertCount || bIn >= vertCount) return;
    const lo = Math.min(aIn, bIn);
    const hi = Math.max(aIn, bIn);
    let slot = ((Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663)) >>> 0) & mask;
    while (true) {
      const idx = head[slot] ?? -1;
      if (idx === -1) {
        const eid = uniqueEdges++;
        eA[eid] = lo;
        eB[eid] = hi;
        eCount[eid] = 1;
        head[slot] = eid;
        deg[lo] = (deg[lo] ?? 0) + 1;
        deg[hi] = (deg[hi] ?? 0) + 1;
        break;
      }
      if (eA[idx] === lo && eB[idx] === hi) {
        eCount[idx] = Math.min(255, (eCount[idx] ?? 0) + 1);
        break;
      }
      slot = (slot + 1) & mask;
    }
  };

  for (let ti = 0; ti < triCount; ti++) {
    const o = ti * 3;
    const a = indices[o] ?? 0;
    const b = indices[o + 1] ?? 0;
    const c = indices[o + 2] ?? 0;
    touchEdge(a, b);
    touchEdge(b, c);
    touchEdge(c, a);
  }

  const offsets = new Int32Array(vertCount + 1);
  const cursor = new Int32Array(vertCount);
  let total = 0;
  for (let v = 0; v < vertCount; v++) {
    offsets[v] = total;
    cursor[v] = total;
    total += deg[v] ?? 0;
  }
  offsets[vertCount] = total;

  const adj = new Int32Array(total);
  for (let e = 0; e < uniqueEdges; e++) {
    const a = eA[e] ?? 0;
    const b = eB[e] ?? 0;
    if ((eCount[e] ?? 0) === 1) {
      isBoundary[a] = 1;
      isBoundary[b] = 1;
    }
    adj[cursor[a] ?? 0] = b;
    cursor[a] = (cursor[a] ?? 0) + 1;
    adj[cursor[b] ?? 0] = a;
    cursor[b] = (cursor[b] ?? 0) + 1;
  }

  return { offsets, adj, isBoundary };
}

/** Pure TypeScript reference Taubin smoothing matching `taubin_smooth_simd`. */
export function taubinSmoothTs(
  positions: Float32Array,
  vertCount: number,
  adjacency: VertexAdjacency,
  iterations: number,
  lambda: number,
  mu: number,
  lockBoundary: boolean,
): Float32Array {
  let src = new Float32Array(positions.subarray(0, vertCount * 3));
  let dst = new Float32Array(vertCount * 3);
  const { offsets, adj, isBoundary } = adjacency;

  for (let it = 0; it < iterations; it++) {
    for (let pass = 0; pass < 2; pass++) {
      const factor = pass === 0 ? lambda : mu;
      for (let v = 0; v < vertCount; v++) {
        const vp = v * 3;
        const vx = src[vp] ?? 0;
        const vy = src[vp + 1] ?? 0;
        const vz = src[vp + 2] ?? 0;
        if (lockBoundary && (isBoundary[v] ?? 0) !== 0) {
          dst[vp] = vx;
          dst[vp + 1] = vy;
          dst[vp + 2] = vz;
          continue;
        }
        const start = offsets[v] ?? 0;
        const end = offsets[v + 1] ?? 0;
        const deg = end - start;
        if (deg <= 0) {
          dst[vp] = vx;
          dst[vp + 1] = vy;
          dst[vp + 2] = vz;
          continue;
        }
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (let p = start; p < end; p++) {
          const np = (adj[p] ?? 0) * 3;
          sx += src[np] ?? 0;
          sy += src[np + 1] ?? 0;
          sz += src[np + 2] ?? 0;
        }
        const inv = 1 / deg;
        dst[vp] = vx + (sx * inv - vx) * factor;
        dst[vp + 1] = vy + (sy * inv - vy) * factor;
        dst[vp + 2] = vz + (sz * inv - vz) * factor;
      }
      const tmp = src;
      src = dst;
      dst = tmp;
    }
  }
  return src;
}

/**
 * Applies `iterations` alternating `(lambda, mu)` Taubin Laplacian passes to smooth
 * staircases without shrinking mesh volume (`mu < -lambda`, default `0.5 / -0.53`).
 */
export function taubinSmooth(
  positions: Float32Array,
  indices: Uint32Array,
  options: TaubinSmoothOptions = {},
): Float32Array {
  const vertCount = Math.floor(positions.length / 3);
  const iterations = Math.max(0, Math.floor(options.iterations ?? 6));
  if (vertCount === 0 || indices.length === 0 || iterations === 0) {
    return new Float32Array(positions);
  }
  const lambda = options.lambda ?? 0.5;
  const mu = options.mu ?? -0.53;
  const lockBoundary = options.lockBoundary ?? true;
  const adjacency = buildVertexAdjacency(vertCount, indices);

  if (options.useWasm !== false) {
    const wasm = getSubdTaubinWasm();
    if (wasm) {
      let cursor = 0;
      const posAPtr = cursor;
      cursor = align16(posAPtr + vertCount * 16);
      const posBPtr = cursor;
      cursor = align16(posBPtr + vertCount * 16);
      const offsetsPtr = cursor;
      cursor = align16(offsetsPtr + (vertCount + 1) * 4);
      const adjPtr = cursor;
      cursor = align16(adjPtr + adjacency.adj.length * 4);
      const lockPtr = cursor;
      const totalBytes = align16(lockPtr + vertCount);

      if (ensureSculptWasmBytes(wasm.memory, totalBytes, SUBD_TAUBIN_MAX_BYTES)) {
        const buf = wasm.memory.buffer;
        const f32 = new Float32Array(buf);
        const i32 = new Int32Array(buf);
        const u8 = new Uint8Array(buf);

        const posABase = posAPtr >>> 2;
        for (let v = 0; v < vertCount; v++) {
          const s = v * 3;
          const d = posABase + v * 4;
          f32[d] = positions[s] ?? 0;
          f32[d + 1] = positions[s + 1] ?? 0;
          f32[d + 2] = positions[s + 2] ?? 0;
          f32[d + 3] = 0;
        }
        i32.set(adjacency.offsets, offsetsPtr >>> 2);
        i32.set(adjacency.adj, adjPtr >>> 2);
        if (lockBoundary) {
          u8.set(adjacency.isBoundary, lockPtr);
        } else {
          u8.fill(0, lockPtr, lockPtr + vertCount);
        }

        wasm.taubin_smooth_simd(
          vertCount,
          posAPtr,
          posBPtr,
          offsetsPtr,
          adjPtr,
          lockPtr,
          iterations,
          lambda,
          mu,
        );

        const out = new Float32Array(vertCount * 3);
        const outF32 = new Float32Array(wasm.memory.buffer);
        for (let v = 0; v < vertCount; v++) {
          const s = posABase + v * 4;
          const d = v * 3;
          out[d] = outF32[s] ?? 0;
          out[d + 1] = outF32[s + 1] ?? 0;
          out[d + 2] = outF32[s + 2] ?? 0;
        }
        return out;
      }
    }
  }

  return taubinSmoothTs(positions, vertCount, adjacency, iterations, lambda, mu, lockBoundary);
}
