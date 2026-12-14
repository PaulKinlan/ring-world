// Geometry processing adapter for `/wb/sculpt/` (#5860, #5875):
// delegates seam welding & bounded v128 WASM crease-angle normal splitting to `@arcward/render`
// (`packages/render/src/models/mesh-ops/`) while supporting live interactive subdivision/Taubin.
import { type DecodedModel, MODEL_MASK_BYTES, type SourceMesh } from '@arcward/core';
import { computeCreaseNormals, weldVertices } from '@arcward/render';
import { sourceMeshToDecodedModel } from './glb-codec.ts';

export interface SculptOpsParams {
  readonly creaseDeg: number;
  readonly subdivideLevel: 0 | 1 | 2;
  readonly taubinIterations: number;
  readonly sdfBlend: number;
}

export const DEFAULT_SCULPT_PARAMS: SculptOpsParams = {
  creaseDeg: 38,
  subdivideLevel: 0,
  taubinIterations: 0,
  sdfBlend: 0.35,
};

interface ProcessedSculptResult {
  readonly mesh: SourceMesh;
  readonly masks: Uint8Array;
  readonly decoded: DecodedModel;
  readonly edgeIndices: Uint32Array;
  readonly clampedSubdivision: boolean;
}

interface ExternalMeshOpsProvider {
  recomputeNormalsCrease(mesh: SourceMesh, creaseDeg: number): SourceMesh;
  taubinSmooth?(mesh: SourceMesh, iterations: number): SourceMesh;
}

let externalProvider: ExternalMeshOpsProvider | null = null;

/** Allows swapping in `#5855` `packages/render/src/models/mesh-ops/` helpers at zero callsite cost. */
export function registerExternalMeshOps(provider: ExternalMeshOpsProvider | null): void {
  externalProvider = provider;
}

const MAX_SUBDIV_TRIS = 60_000;

function posKey(positions: Float32Array, idx: number): string {
  const x = Math.round((positions[idx * 3] ?? 0) * 1e4);
  const y = Math.round((positions[idx * 3 + 1] ?? 0) * 1e4);
  const z = Math.round((positions[idx * 3 + 2] ?? 0) * 1e4);
  return `${x},${y},${z}`;
}

/**
 * Welds seam duplicates and splits/averages vertex normals via `@arcward/render`'s bounded
 * `v128` WASM `mesh-ops` pipeline across edges exceeding `creaseDeg` (`0..180`), while
 * preserving UV wrap coordinates and `MODEL_MASK_BYTES` (`materialId`, `ao`, `wear`, `spare`).
 */
export function recomputeNormalsCrease(
  mesh: SourceMesh,
  masks: Uint8Array,
  creaseDeg: number,
): { readonly mesh: SourceMesh; readonly masks: Uint8Array } {
  if (externalProvider) {
    return { mesh: externalProvider.recomputeNormalsCrease(mesh, creaseDeg), masks };
  }

  const triCount = Math.floor(mesh.indices.length / 3);
  const vCount = Math.floor(mesh.positions.length / 3);
  if (triCount === 0 || vCount === 0) return { mesh, masks };

  const tags = new Float32Array(vCount);
  for (let i = 0; i < vCount; i++) tags[i] = mesh.materialIds[i] ?? 0;

  // Weld coincident seam vertices (keeping distinct material tags separate) so smooth normals
  // bridge UV wrap edges, then compute area-weighted crease-split normals in `mesh-ops` WASM.
  const welded = weldVertices(
    { positions: mesh.positions, indices: mesh.indices, tags },
    { tolerance: 1e-4, preserveTags: true, preserveUvs: false, dropDegenerate: false },
  );
  const clampedDeg = Math.max(0, Math.min(179.99, creaseDeg));
  const solved = computeCreaseNormals(
    { positions: welded.positions, indices: welded.indices, tags: welded.tags },
    { creaseDeg: clampedDeg, weightMode: 'area', useWasm: true },
  );

  // Remap each triangle corner keeping original corner (UV + masks) + WASM smooth/split normal.
  const outPos: number[] = [];
  const outNrm: number[] = [];
  const outUv: number[] = [];
  const outMat: number[] = [];
  const outMask: number[] = [];
  const cornerCount = triCount * 3;
  const outIdx = new Uint32Array(cornerCount);
  const dedup = new Map<string, number>();

  for (let c = 0; c < cornerCount; c++) {
    const inV = mesh.indices[c] ?? 0;
    const outV = solved.indices[c] ?? 0;
    const key = `${inV}:${outV}`;
    let emitV = dedup.get(key);
    if (emitV === undefined) {
      emitV = outMat.length;
      dedup.set(key, emitV);
      outPos.push(
        mesh.positions[inV * 3] ?? 0,
        mesh.positions[inV * 3 + 1] ?? 0,
        mesh.positions[inV * 3 + 2] ?? 0,
      );
      outNrm.push(
        solved.normals[outV * 3] ?? 0,
        solved.normals[outV * 3 + 1] ?? 1,
        solved.normals[outV * 3 + 2] ?? 0,
      );
      outUv.push(mesh.uvs[inV * 2] ?? 0, mesh.uvs[inV * 2 + 1] ?? 0);
      const matId = mesh.materialIds[inV] ?? 0;
      outMat.push(matId);
      const mBase = inV * MODEL_MASK_BYTES;
      outMask.push(
        masks[mBase] ?? matId,
        masks[mBase + 1] ?? 255,
        masks[mBase + 2] ?? 0,
        masks[mBase + 3] ?? 0,
      );
    }
    outIdx[c] = emitV;
  }

  return {
    mesh: {
      positions: new Float32Array(outPos),
      normals: new Float32Array(outNrm),
      uvs: new Float32Array(outUv),
      materialIds: new Uint8Array(outMat),
      indices: outIdx,
    },
    masks: new Uint8Array(outMask),
  };
}

/** Watertight 1-to-4 triangle midpoint subdivision preserving UVs, materials, and masks. */
export function subdivideMidpoint(
  mesh: SourceMesh,
  masks: Uint8Array,
  levels: 0 | 1 | 2,
): { readonly mesh: SourceMesh; readonly masks: Uint8Array; readonly clamped: boolean } {
  let curMesh = mesh;
  let curMasks = masks;
  let clamped = false;

  for (let lvl = 0; lvl < levels; lvl++) {
    const triCount = Math.floor(curMesh.indices.length / 3);
    if (triCount * 4 > MAX_SUBDIV_TRIS) {
      clamped = true;
      break;
    }

    const pos: number[] = Array.from(curMesh.positions);
    const nrm: number[] = Array.from(curMesh.normals);
    const uv: number[] = Array.from(curMesh.uvs);
    const mat: number[] = Array.from(curMesh.materialIds);
    const msk: number[] = Array.from(curMasks);
    const edgeCache = new Map<string, number>();

    const midpoint = (a: number, b: number): number => {
      const ka = `${posKey(curMesh.positions, a)}|${curMesh.materialIds[a]}|${Math.round((curMesh.uvs[a * 2] ?? 0) * 1000)},${Math.round((curMesh.uvs[a * 2 + 1] ?? 0) * 1000)}`;
      const kb = `${posKey(curMesh.positions, b)}|${curMesh.materialIds[b]}|${Math.round((curMesh.uvs[b * 2] ?? 0) * 1000)},${Math.round((curMesh.uvs[b * 2 + 1] ?? 0) * 1000)}`;
      const key = ka < kb ? `${ka}::${kb}` : `${kb}::${ka}`;
      const existing = edgeCache.get(key);
      if (existing !== undefined) return existing;

      const idx = mat.length;
      edgeCache.set(key, idx);
      pos.push(
        ((curMesh.positions[a * 3] ?? 0) + (curMesh.positions[b * 3] ?? 0)) * 0.5,
        ((curMesh.positions[a * 3 + 1] ?? 0) + (curMesh.positions[b * 3 + 1] ?? 0)) * 0.5,
        ((curMesh.positions[a * 3 + 2] ?? 0) + (curMesh.positions[b * 3 + 2] ?? 0)) * 0.5,
      );
      const nx = (curMesh.normals[a * 3] ?? 0) + (curMesh.normals[b * 3] ?? 0);
      const ny = (curMesh.normals[a * 3 + 1] ?? 0) + (curMesh.normals[b * 3 + 1] ?? 0);
      const nz = (curMesh.normals[a * 3 + 2] ?? 0) + (curMesh.normals[b * 3 + 2] ?? 0);
      const nl = Math.hypot(nx, ny, nz) || 1;
      nrm.push(nx / nl, ny / nl, nz / nl);
      uv.push(
        ((curMesh.uvs[a * 2] ?? 0) + (curMesh.uvs[b * 2] ?? 0)) * 0.5,
        ((curMesh.uvs[a * 2 + 1] ?? 0) + (curMesh.uvs[b * 2 + 1] ?? 0)) * 0.5,
      );
      mat.push(curMesh.materialIds[a] ?? 0);
      msk.push(
        curMasks[a * 4] ?? 0,
        Math.round(((curMasks[a * 4 + 1] ?? 255) + (curMasks[b * 4 + 1] ?? 255)) * 0.5),
        Math.round(((curMasks[a * 4 + 2] ?? 0) + (curMasks[b * 4 + 2] ?? 0)) * 0.5),
        0,
      );
      return idx;
    };

    const nextIdx = new Uint32Array(triCount * 12);
    for (let t = 0; t < triCount; t++) {
      const a = curMesh.indices[t * 3] ?? 0;
      const b = curMesh.indices[t * 3 + 1] ?? 0;
      const c = curMesh.indices[t * 3 + 2] ?? 0;
      const ab = midpoint(a, b);
      const bc = midpoint(b, c);
      const ca = midpoint(c, a);
      const o = t * 12;
      nextIdx[o] = a;
      nextIdx[o + 1] = ab;
      nextIdx[o + 2] = ca;
      nextIdx[o + 3] = ab;
      nextIdx[o + 4] = b;
      nextIdx[o + 5] = bc;
      nextIdx[o + 6] = ca;
      nextIdx[o + 7] = bc;
      nextIdx[o + 8] = c;
      nextIdx[o + 9] = ab;
      nextIdx[o + 10] = bc;
      nextIdx[o + 11] = ca;
    }

    curMesh = {
      positions: new Float32Array(pos),
      normals: new Float32Array(nrm),
      uvs: new Float32Array(uv),
      materialIds: new Uint8Array(mat),
      indices: nextIdx,
    };
    curMasks = new Uint8Array(msk);
  }

  return { mesh: curMesh, masks: curMasks, clamped };
}

/**
 * Shrink-free Taubin Laplacian smoothing (`λ = 0.5`, `μ = -0.53`) operating over welded
 * spatial neighborhoods so UV/material seam splits move identically with zero surface tearing.
 */
export function taubinSmooth(
  mesh: SourceMesh,
  iterations: number,
  lambda = 0.5,
  mu = -0.53,
): SourceMesh {
  const iters = Math.max(0, Math.min(25, Math.round(iterations)));
  if (iters === 0) return mesh;
  if (externalProvider?.taubinSmooth) {
    return externalProvider.taubinSmooth(mesh, iters);
  }

  const vCount = mesh.positions.length / 3;
  const keyToUnique = new Map<string, number>();
  const vertToUnique = new Int32Array(vCount);
  const uniqPos: number[] = [];

  for (let i = 0; i < vCount; i++) {
    const k = posKey(mesh.positions, i);
    let uid = keyToUnique.get(k);
    if (uid === undefined) {
      uid = uniqPos.length / 3;
      keyToUnique.set(k, uid);
      uniqPos.push(
        mesh.positions[i * 3] ?? 0,
        mesh.positions[i * 3 + 1] ?? 0,
        mesh.positions[i * 3 + 2] ?? 0,
      );
    }
    vertToUnique[i] = uid;
  }

  const uniqueCount = uniqPos.length / 3;
  const neighbors: Set<number>[] = Array.from({ length: uniqueCount }, () => new Set<number>());
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const u0 = vertToUnique[mesh.indices[t] ?? 0] ?? 0;
    const u1 = vertToUnique[mesh.indices[t + 1] ?? 0] ?? 0;
    const u2 = vertToUnique[mesh.indices[t + 2] ?? 0] ?? 0;
    if (u0 !== u1) {
      neighbors[u0]?.add(u1);
      neighbors[u1]?.add(u0);
    }
    if (u1 !== u2) {
      neighbors[u1]?.add(u2);
      neighbors[u2]?.add(u1);
    }
    if (u2 !== u0) {
      neighbors[u2]?.add(u0);
      neighbors[u0]?.add(u2);
    }
  }

  const neighborLists = neighbors.map((s) => [...s]);
  const aBuf = new Float32Array(uniqPos);
  const bBuf = new Float32Array(uniqPos.length);

  const step = (src: Float32Array, dst: Float32Array, factor: number) => {
    for (let u = 0; u < uniqueCount; u++) {
      const nb = neighborLists[u] ?? [];
      const x = src[u * 3] ?? 0;
      const y = src[u * 3 + 1] ?? 0;
      const z = src[u * 3 + 2] ?? 0;
      if (nb.length === 0) {
        dst[u * 3] = x;
        dst[u * 3 + 1] = y;
        dst[u * 3 + 2] = z;
        continue;
      }
      let ax = 0;
      let ay = 0;
      let az = 0;
      for (const n of nb) {
        ax += src[n * 3] ?? 0;
        ay += src[n * 3 + 1] ?? 0;
        az += src[n * 3 + 2] ?? 0;
      }
      const inv = 1 / nb.length;
      dst[u * 3] = x + factor * (ax * inv - x);
      dst[u * 3 + 1] = y + factor * (ay * inv - y);
      dst[u * 3 + 2] = z + factor * (az * inv - z);
    }
  };

  for (let i = 0; i < iters; i++) {
    step(aBuf, bBuf, lambda);
    step(bBuf, aBuf, mu);
  }

  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < vCount; i++) {
    const u = vertToUnique[i] ?? 0;
    positions[i * 3] = aBuf[u * 3] ?? 0;
    positions[i * 3 + 1] = aBuf[u * 3 + 1] ?? 0;
    positions[i * 3 + 2] = aBuf[u * 3 + 2] ?? 0;
  }

  return {
    ...mesh,
    positions,
  };
}

/** Extracts unique undirected edge index pairs (`line-list`) for crisp WebGPU wireframe overlay. */
export function buildWireframeEdgeIndices(indices: Uint32Array | Uint16Array): Uint32Array {
  const seen = new Set<number>();
  const out: number[] = [];
  const addEdge = (a: number, b: number) => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = lo * 262144 + hi;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(lo, hi);
  };
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] ?? 0;
    const b = indices[i + 1] ?? 0;
    const c = indices[i + 2] ?? 0;
    addEdge(a, b);
    addEdge(b, c);
    addEdge(c, a);
  }
  return new Uint32Array(out);
}

/** Runs the full interactive sculpt stack (`subdivide -> taubinSmooth -> recomputeNormalsCrease -> wire edges`). */
export function processSculptMesh(
  baseMesh: SourceMesh,
  baseMasks: Uint8Array,
  params: SculptOpsParams,
): ProcessedSculptResult {
  const sub = subdivideMidpoint(baseMesh, baseMasks, params.subdivideLevel);
  const smoothed = taubinSmooth(sub.mesh, params.taubinIterations);
  const normalStage = recomputeNormalsCrease(smoothed, sub.masks, params.creaseDeg);
  const decoded = sourceMeshToDecodedModel(normalStage.mesh, normalStage.masks);
  const edgeIndices = buildWireframeEdgeIndices(normalStage.mesh.indices);
  return {
    mesh: normalStage.mesh,
    masks: normalStage.masks,
    decoded,
    edgeIndices,
    clampedSubdivision: sub.clamped,
  };
}
