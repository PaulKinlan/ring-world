// Spatial vertex welding with zero-object-allocation quantized grid hashing.
// Guarantees exact Euclidean `||a - b|| <= tolerance` equivalence across cell boundaries
// by inspecting the 27 adjacent hash cells when `tolerance > 0`.
import type { MeshGeometry, MeshInput, WeldVerticesOptions } from './types.ts';

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function hashCell(ix: number, iy: number, iz: number, mask: number): number {
  const h = (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) >>> 0;
  return h & mask;
}

/**
 * Welds spatially coincident vertices within `tolerance` while preserving optional
 * `tags` and `uvs` splits, remapping indices, and dropping collapsed triangles.
 */
export function weldVertices(mesh: MeshInput, options: WeldVerticesOptions = {}): MeshGeometry {
  const inPos = mesh.positions;
  const inNorm = mesh.normals;
  const inUvs = mesh.uvs;
  const inTags = mesh.tags;
  const inIdx = mesh.indices;

  const rawCount = Math.floor(inPos.length / 3);
  const rawTriCount = Math.floor(inIdx.length / 3);
  if (rawCount === 0 || rawTriCount === 0) {
    return {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      uvs: inUvs ? new Float32Array(0) : undefined,
      tags: inTags ? new Float32Array(0) : undefined,
      indices: new Uint32Array(0),
      vertexCount: 0,
      triangleCount: 0,
    };
  }

  const tol = Math.max(0, options.tolerance ?? 1e-5);
  const tolSq = tol * tol;
  const preserveTags = options.preserveTags ?? true;
  const preserveUvs = options.preserveUvs ?? false;
  const uvTol = Math.max(0, options.uvTolerance ?? 1e-4);
  const uvTolSq = uvTol * uvTol;
  const dropDegenerate = options.dropDegenerate ?? true;

  const cellSize = tol > 0 ? Math.max(tol, 1e-6) : 1e-5;
  const invCell = 1 / cellSize;
  const searchRadius = tol > 0 ? 1 : 0;

  const tableSize = nextPow2(Math.max(16, rawCount * 2));
  const mask = tableSize - 1;
  const bucketHead = new Int32Array(tableSize);
  bucketHead.fill(-1);
  const nextInBucket = new Int32Array(rawCount);
  const outToCell = new Int32Array(rawCount * 3);

  const remap = new Int32Array(rawCount);
  const outPos = new Float32Array(rawCount * 3);
  const outNorm = new Float32Array(rawCount * 3);
  const outUvs = inUvs ? new Float32Array(rawCount * 2) : undefined;
  const outTags = inTags ? new Float32Array(rawCount) : undefined;
  let outVertCount = 0;

  for (let i = 0; i < rawCount; i++) {
    const p = i * 3;
    const x = inPos[p] ?? 0;
    const y = inPos[p + 1] ?? 0;
    const z = inPos[p + 2] ?? 0;
    const ix = Math.floor(x * invCell) | 0;
    const iy = Math.floor(y * invCell) | 0;
    const iz = Math.floor(z * invCell) | 0;
    const tag = preserveTags && inTags ? (inTags[i] ?? 0) : 0;
    const u = preserveUvs && inUvs ? (inUvs[i * 2] ?? 0) : 0;
    const v = preserveUvs && inUvs ? (inUvs[i * 2 + 1] ?? 0) : 0;

    let match = -1;
    search: for (let dz = -searchRadius; dz <= searchRadius; dz++) {
      for (let dy = -searchRadius; dy <= searchRadius; dy++) {
        for (let dx = -searchRadius; dx <= searchRadius; dx++) {
          const cx = (ix + dx) | 0;
          const cy = (iy + dy) | 0;
          const cz = (iz + dz) | 0;
          const slot = hashCell(cx, cy, cz, mask);
          let cand = bucketHead[slot] ?? -1;
          while (cand !== -1) {
            const cc = cand * 3;
            if (outToCell[cc] === cx && outToCell[cc + 1] === cy && outToCell[cc + 2] === cz) {
              const ddx = (outPos[cc] ?? 0) - x;
              const ddy = (outPos[cc + 1] ?? 0) - y;
              const ddz = (outPos[cc + 2] ?? 0) - z;
              const distOk =
                tol === 0
                  ? ddx === 0 && ddy === 0 && ddz === 0
                  : ddx * ddx + ddy * ddy + ddz * ddz <= tolSq;
              if (distOk) {
                const tagOk =
                  !preserveTags || !outTags || Math.abs((outTags[cand] ?? 0) - tag) <= 1e-4;
                if (tagOk) {
                  let uvOk = true;
                  if (preserveUvs && outUvs) {
                    const du = (outUvs[cand * 2] ?? 0) - u;
                    const dv = (outUvs[cand * 2 + 1] ?? 0) - v;
                    uvOk = du * du + dv * dv <= uvTolSq;
                  }
                  if (uvOk) {
                    match = cand;
                    break search;
                  }
                }
              }
            }
            cand = nextInBucket[cand] ?? -1;
          }
        }
      }
    }

    if (match !== -1) {
      remap[i] = match;
      continue;
    }

    const id = outVertCount++;
    remap[i] = id;
    const ob = id * 3;
    outPos[ob] = x;
    outPos[ob + 1] = y;
    outPos[ob + 2] = z;
    if (inNorm) {
      outNorm[ob] = inNorm[p] ?? 0;
      outNorm[ob + 1] = inNorm[p + 1] ?? 0;
      outNorm[ob + 2] = inNorm[p + 2] ?? 1;
    } else {
      outNorm[ob + 2] = 1;
    }
    if (outUvs && inUvs) {
      outUvs[id * 2] = inUvs[i * 2] ?? 0;
      outUvs[id * 2 + 1] = inUvs[i * 2 + 1] ?? 0;
    }
    if (outTags && inTags) {
      outTags[id] = inTags[i] ?? 0;
    }

    outToCell[ob] = ix;
    outToCell[ob + 1] = iy;
    outToCell[ob + 2] = iz;
    const slot = hashCell(ix, iy, iz, mask);
    nextInBucket[id] = bucketHead[slot] ?? -1;
    bucketHead[slot] = id;
  }

  const outIndices = new Uint32Array(rawTriCount * 3);
  let outTriCount = 0;
  for (let ti = 0; ti < rawTriCount; ti++) {
    const o = ti * 3;
    const r0 = inIdx[o] ?? 0;
    const r1 = inIdx[o + 1] ?? 0;
    const r2 = inIdx[o + 2] ?? 0;
    if (r0 >= rawCount || r1 >= rawCount || r2 >= rawCount) continue;

    const a = remap[r0] ?? 0;
    const b = remap[r1] ?? 0;
    const c = remap[r2] ?? 0;
    if (a === b || b === c || c === a) continue;

    if (dropDegenerate) {
      const pa = a * 3;
      const pb = b * 3;
      const pc = c * 3;
      const e1x = (outPos[pb] ?? 0) - (outPos[pa] ?? 0);
      const e1y = (outPos[pb + 1] ?? 0) - (outPos[pa + 1] ?? 0);
      const e1z = (outPos[pb + 2] ?? 0) - (outPos[pa + 2] ?? 0);
      const e2x = (outPos[pc] ?? 0) - (outPos[pa] ?? 0);
      const e2y = (outPos[pc + 1] ?? 0) - (outPos[pa + 1] ?? 0);
      const e2z = (outPos[pc + 2] ?? 0) - (outPos[pa + 2] ?? 0);
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      if (cx * cx + cy * cy + cz * cz <= 1e-24) continue;
    }

    const to = outTriCount * 3;
    outIndices[to] = a;
    outIndices[to + 1] = b;
    outIndices[to + 2] = c;
    outTriCount++;
  }

  return {
    positions: outPos.slice(0, outVertCount * 3),
    normals: outNorm.slice(0, outVertCount * 3),
    uvs: outUvs ? outUvs.slice(0, outVertCount * 2) : undefined,
    tags: outTags ? outTags.slice(0, outVertCount) : undefined,
    indices: outIndices.slice(0, outTriCount * 3),
    vertexCount: outVertCount,
    triangleCount: outTriCount,
  };
}
