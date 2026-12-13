// Shared undirected edge indexing, Pixar semi-sharp crease weight rules, and
// 16-byte aligned Vec4 position packing shared by Catmull-Clark & Loop subdivision.
import type { CreaseEdge } from './types.ts';

export const EDGE_KEY_STRIDE = 1_048_576;

export function makeEdgeKey(a: number, b: number): number {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  return hi * EDGE_KEY_STRIDE + lo;
}

export function buildCreaseMap(creases: readonly CreaseEdge[] | undefined): Map<number, number> {
  const map = new Map<number, number>();
  if (!creases) return map;
  for (let i = 0; i < creases.length; i++) {
    const c = creases[i];
    if (!c || c.a === c.b || c.weight <= 0) continue;
    const k = makeEdgeKey(c.a, c.b);
    const prev = map.get(k) ?? 0;
    if (c.weight > prev) map.set(k, c.weight);
  }
  return map;
}

export function nextLevelWeight(w: number): number {
  if (!Number.isFinite(w)) return Number.POSITIVE_INFINITY;
  return Math.max(0, w - 1);
}

/**
 * Computes `[ruleType (0=smooth, 1=crease, 2=corner), blend f32, sharpNbrA, sharpNbrB]`
 * (`16 B` / vertex) following Pixar semi-sharp subdivision rules.
 */
export function buildVertRules(
  vertCount: number,
  edgePairs: readonly (readonly [number, number])[],
  edgeWeights: Float32Array,
  edgeBoundary: Uint8Array,
): { ruleBytes: Int32Array; ruleBlend: Float32Array } {
  const sharpLists: { nbr: number; w: number }[][] = Array.from({ length: vertCount }, () => []);
  const boundaryCount = new Int32Array(vertCount);

  for (let e = 0; e < edgePairs.length; e++) {
    const pair = edgePairs[e];
    if (!pair) continue;
    const [a, b] = pair;
    const isBnd = (edgeBoundary[e] ?? 0) !== 0;
    const w = isBnd ? 1 : (edgeWeights[e] ?? 0);
    if (w > 0) {
      sharpLists[a]?.push({ nbr: b, w });
      sharpLists[b]?.push({ nbr: a, w });
    }
    if (isBnd) {
      boundaryCount[a] = (boundaryCount[a] ?? 0) + 1;
      boundaryCount[b] = (boundaryCount[b] ?? 0) + 1;
    }
  }

  const ruleBytes = new Int32Array(vertCount * 4);
  const ruleBlend = new Float32Array(ruleBytes.buffer);

  for (let v = 0; v < vertCount; v++) {
    const o = v * 4;
    const sharps = sharpLists[v] ?? [];
    const bnd = boundaryCount[v] ?? 0;
    if (bnd >= 3 || (bnd === 0 && sharps.length >= 3) || (bnd > 0 && sharps.length >= 3)) {
      let minW = Number.POSITIVE_INFINITY;
      let sumW = 0;
      for (const s of sharps) {
        sumW += Math.min(1, s.w);
        if (s.w < minW) minW = s.w;
      }
      ruleBytes[o] = 2; // corner
      ruleBlend[o + 1] = bnd >= 3 ? 1 : Math.min(1, sumW / sharps.length);
      ruleBytes[o + 2] = 0;
      ruleBytes[o + 3] = 0;
    } else if (sharps.length === 2) {
      const s0 = sharps[0];
      const s1 = sharps[1];
      if (s0 && s1) {
        ruleBytes[o] = 1; // crease
        ruleBlend[o + 1] = Math.min(1, 0.5 * (Math.min(1, s0.w) + Math.min(1, s1.w)));
        ruleBytes[o + 2] = s0.nbr;
        ruleBytes[o + 3] = s1.nbr;
      }
    } else {
      ruleBytes[o] = 0; // smooth
      ruleBlend[o + 1] = 0;
      ruleBytes[o + 2] = 0;
      ruleBytes[o + 3] = 0;
    }
  }

  return { ruleBytes, ruleBlend };
}

export function packVec3ToVec4(positions: Float32Array, count: number): Float32Array {
  const out = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const s = i * 3;
    const d = i * 4;
    out[d] = positions[s] ?? 0;
    out[d + 1] = positions[s + 1] ?? 0;
    out[d + 2] = positions[s + 2] ?? 0;
  }
  return out;
}

export function unpackVec4ToVec3(vec4: Float32Array, count: number): Float32Array {
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const s = i * 4;
    const d = i * 3;
    out[d] = vec4[s] ?? 0;
    out[d + 1] = vec4[s + 1] ?? 0;
    out[d + 2] = vec4[s + 2] ?? 0;
  }
  return out;
}
