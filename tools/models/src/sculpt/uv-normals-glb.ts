// UV projection, crease-weighted CCW outward smooth normals, QEM 3-LOD generation,
// mask baking, and runtime `.glb` encoding (`MODEL_VERTEX_LAYOUT`) for sculpt meshes.
import {
  MODEL_LIMITS,
  MODEL_LOD_COUNT,
  MODEL_MASK,
  MODEL_MASK_BYTES,
  type ModelLodRange,
  type SourceMesh,
} from '@arcward/core';
import { encodeModelGlb } from '../glb/glb.ts';
import { bakeMasks } from '../glb/masks.ts';
import { simplifyMeshDetailed } from '../lod/simplify.ts';
import { simplifyQemFast } from './qem.ts';
import type { SculptGlbExportOptions, SculptGlbExportResult, UvProjectionMode } from './types.ts';

const DEG = Math.PI / 180;
const DEDUP_NORMAL_DOT = 0.9998;

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

/**
 * Projects normalized `[0, 1]` UV coordinates across `positions` using `'box'` (triplanar),
 * `'cylindrical'`, or `'planar'` projection.
 */
export function projectUvs(
  positions: Float32Array,
  normals?: Float32Array,
  mode: UvProjectionMode = 'box',
): Float32Array {
  const vertCount = Math.floor(positions.length / 3);
  const uvs = new Float32Array(vertCount * 2);
  if (vertCount === 0) return uvs;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < vertCount; i++) {
    const p = i * 3;
    const x = positions[p] ?? 0;
    const y = positions[p + 1] ?? 0;
    const z = positions[p + 2] ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const spanX = Math.max(1e-5, maxX - minX);
  const spanY = Math.max(1e-5, maxY - minY);
  const spanZ = Math.max(1e-5, maxZ - minZ);
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;

  for (let i = 0; i < vertCount; i++) {
    const p = i * 3;
    const x = positions[p] ?? 0;
    const y = positions[p + 1] ?? 0;
    const z = positions[p + 2] ?? 0;
    const nx = (x - minX) / spanX;
    const ny = (y - minY) / spanY;
    const nz = (z - minZ) / spanZ;

    let u = nx;
    let v = ny;
    if (mode === 'cylindrical') {
      u = Math.atan2(x - cx, z - cz) / (Math.PI * 2) + 0.5;
      v = ny;
    } else if (mode === 'box' && normals && normals.length >= p + 3) {
      const ax = Math.abs(normals[p] ?? 0);
      const ay = Math.abs(normals[p + 1] ?? 0);
      const az = Math.abs(normals[p + 2] ?? 0);
      if (ax >= ay && ax >= az) {
        u = nz;
        v = ny;
      } else if (ay >= ax && ay >= az) {
        u = nx;
        v = nz;
      } else {
        u = nx;
        v = ny;
      }
    }
    uvs[i * 2] = clamp(u, 0, 1);
    uvs[i * 2 + 1] = clamp(v, 0, 1);
  }
  return uvs;
}

/**
 * Computes area-weighted crease-split smooth outward CCW unit normals (`creaseDeg = 42` default),
 * deduplicating corners whose normals agree within `0.9998` while preserving `uvs` and `materialIds`.
 */
export function computeSculptCreaseNormals(
  positions: Float32Array,
  indices: Uint32Array,
  options: {
    readonly creaseDeg?: number;
    readonly uvs?: Float32Array;
    readonly materialIds?: Uint8Array;
    readonly uvMode?: UvProjectionMode;
    readonly defaultMaterialId?: number;
  } = {},
): SourceMesh {
  const vertCount = Math.floor(positions.length / 3);
  const triCount = Math.floor(indices.length / 3);
  const defMat = clamp(Math.floor(options.defaultMaterialId ?? 0), 0, 7);

  if (vertCount === 0 || triCount === 0) {
    return {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      uvs: new Float32Array(0),
      materialIds: new Uint8Array(0),
      indices: new Uint32Array(0),
    };
  }

  const creaseCos = Math.cos(clamp(options.creaseDeg ?? 42, 0, 179.99) * DEG);
  const triUnit = new Float32Array(triCount * 3);
  const triArea = new Float32Array(triCount * 3);

  for (let ti = 0; ti < triCount; ti++) {
    const o = ti * 3;
    const p0 = (indices[o] ?? 0) * 3;
    const p1 = (indices[o + 1] ?? 0) * 3;
    const p2 = (indices[o + 2] ?? 0) * 3;
    const ax = positions[p0] ?? 0;
    const ay = positions[p0 + 1] ?? 0;
    const az = positions[p0 + 2] ?? 0;
    const e1x = (positions[p1] ?? 0) - ax;
    const e1y = (positions[p1 + 1] ?? 0) - ay;
    const e1z = (positions[p1 + 2] ?? 0) - az;
    const e2x = (positions[p2] ?? 0) - ax;
    const e2y = (positions[p2 + 1] ?? 0) - ay;
    const e2z = (positions[p2 + 2] ?? 0) - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-10) {
      const inv = 1 / len;
      triUnit[o] = nx * inv;
      triUnit[o + 1] = ny * inv;
      triUnit[o + 2] = nz * inv;
      triArea[o] = nx;
      triArea[o + 1] = ny;
      triArea[o + 2] = nz;
    }
  }

  // Build CSR vertex -> incident triangle list
  const nCorners = triCount * 3;
  const counts = new Int32Array(vertCount);
  for (let c = 0; c < nCorners; c++) {
    const v = indices[c] ?? 0;
    counts[v] = (counts[v] ?? 0) + 1;
  }
  const offsets = new Int32Array(vertCount + 1);
  const cursor = new Int32Array(vertCount);
  for (let v = 0; v < vertCount; v++) {
    const off = offsets[v] ?? 0;
    cursor[v] = off;
    offsets[v + 1] = off + (counts[v] ?? 0);
  }
  const adj = new Int32Array(offsets[vertCount] ?? 0);
  for (let c = 0; c < nCorners; c++) {
    const v = indices[c] ?? 0;
    const pos = cursor[v] ?? 0;
    adj[pos] = (c / 3) | 0;
    cursor[v] = pos + 1;
  }

  const firstOut = new Int32Array(vertCount);
  firstOut.fill(-1);
  const extraHead = new Int32Array(vertCount);
  extraHead.fill(-1);
  let extraVert = new Int32Array(Math.max(16, Math.ceil(nCorners / 4)));
  let extraNext = new Int32Array(extraVert.length);
  let extraCount = 0;

  const outPos = new Float32Array(nCorners * 3);
  const outNorm = new Float32Array(nCorners * 3);
  const hasInputUvs = options.uvs !== undefined && options.uvs.length >= vertCount * 2;
  const outUvs = new Float32Array(nCorners * 2);
  const outMat = new Uint8Array(nCorners);
  const outIndices = new Uint32Array(nCorners);
  let outVerts = 0;

  for (let c = 0; c < nCorners; c++) {
    const ti = (c / 3) | 0;
    const to = ti * 3;
    const rawIdx = indices[c] ?? 0;
    const tnx = triUnit[to] ?? 0;
    const tny = triUnit[to + 1] ?? 0;
    const tnz = triUnit[to + 2] ?? 0;

    let nx = 0;
    let ny = 1;
    let nz = 0;
    if (tnx * tnx + tny * tny + tnz * tnz > 1e-12) {
      let sx = 0;
      let sy = 0;
      let sz = 0;
      const start = offsets[rawIdx] ?? 0;
      const end = offsets[rawIdx + 1] ?? 0;
      for (let p = start; p < end; p++) {
        const ao = (adj[p] ?? 0) * 3;
        if (
          tnx * (triUnit[ao] ?? 0) + tny * (triUnit[ao + 1] ?? 0) + tnz * (triUnit[ao + 2] ?? 0) >=
          creaseCos
        ) {
          sx += triArea[ao] ?? 0;
          sy += triArea[ao + 1] ?? 0;
          sz += triArea[ao + 2] ?? 0;
        }
      }
      const len = Math.hypot(sx, sy, sz);
      if (len <= 1e-10) {
        nx = tnx;
        ny = tny;
        nz = tnz;
      } else {
        const inv = 1 / len;
        nx = sx * inv;
        ny = sy * inv;
        nz = sz * inv;
        if (nx * tnx + ny * tny + nz * tnz <= 1e-4) {
          nx = tnx;
          ny = tny;
          nz = tnz;
        }
      }
    }

    const matId = options.materialIds ? (options.materialIds[rawIdx] ?? defMat) : defMat;
    let match = -1;
    const fIdx = firstOut[rawIdx] ?? -1;
    if (fIdx !== -1) {
      const fb = fIdx * 3;
      if (
        (outMat[fIdx] ?? 0) === matId &&
        nx * (outNorm[fb] ?? 0) + ny * (outNorm[fb + 1] ?? 0) + nz * (outNorm[fb + 2] ?? 0) >=
          DEDUP_NORMAL_DOT
      ) {
        match = fIdx;
      } else {
        let node = extraHead[rawIdx] ?? -1;
        while (node !== -1) {
          const cIdx = extraVert[node] ?? -1;
          const cb = cIdx * 3;
          if (
            (outMat[cIdx] ?? 0) === matId &&
            nx * (outNorm[cb] ?? 0) + ny * (outNorm[cb + 1] ?? 0) + nz * (outNorm[cb + 2] ?? 0) >=
              DEDUP_NORMAL_DOT
          ) {
            match = cIdx;
            break;
          }
          node = extraNext[node] ?? -1;
        }
      }
    }

    if (match !== -1) {
      outIndices[c] = match;
      continue;
    }

    const outIdx = outVerts++;
    const rp = rawIdx * 3;
    const op = outIdx * 3;
    outPos[op] = positions[rp] ?? 0;
    outPos[op + 1] = positions[rp + 1] ?? 0;
    outPos[op + 2] = positions[rp + 2] ?? 0;
    outNorm[op] = nx;
    outNorm[op + 1] = ny;
    outNorm[op + 2] = nz;
    if (hasInputUvs && options.uvs) {
      outUvs[outIdx * 2] = options.uvs[rawIdx * 2] ?? 0;
      outUvs[outIdx * 2 + 1] = options.uvs[rawIdx * 2 + 1] ?? 0;
    }
    outMat[outIdx] = matId;

    if (fIdx === -1) {
      firstOut[rawIdx] = outIdx;
    } else {
      const eIdx = extraCount++;
      if (eIdx >= extraVert.length) {
        const cap = extraVert.length * 2;
        const nv = new Int32Array(cap);
        nv.set(extraVert);
        extraVert = nv;
        const nn = new Int32Array(cap);
        nn.set(extraNext);
        extraNext = nn;
      }
      extraVert[eIdx] = outIdx;
      extraNext[eIdx] = extraHead[rawIdx] ?? -1;
      extraHead[rawIdx] = eIdx;
    }
    outIndices[c] = outIdx;
  }

  const finalPos = outPos.slice(0, outVerts * 3);
  const finalNorm = outNorm.slice(0, outVerts * 3);
  const finalUvs = hasInputUvs
    ? outUvs.slice(0, outVerts * 2)
    : projectUvs(finalPos, finalNorm, options.uvMode ?? 'box');

  return {
    positions: finalPos,
    normals: finalNorm,
    uvs: finalUvs,
    materialIds: outMat.slice(0, outVerts),
    indices: outIndices,
  };
}

/**
 * Generates 3 QEM LODs (reusing `simplifyMeshDetailed`), bakes AO + edge-wear masks
 * (`bakeMasks`), and packs a deterministic colour-free `MODEL_VERTEX_LAYOUT` `.glb` buffer.
 */
export function buildSculptLodsAndGlb(
  mesh: SourceMesh,
  options: SculptGlbExportOptions = {},
): SculptGlbExportResult {
  const kind = options.kind ?? 'prop';
  const defaultCeilings = MODEL_LIMITS[kind].maxTrianglesPerLod;
  const targets = options.lodTargets ?? [
    defaultCeilings[0] as number,
    defaultCeilings[1] as number,
    defaultCeilings[2] as number,
  ];

  const lodMeshes: SourceMesh[] = [];
  let prev = mesh;
  for (let level = 0; level < MODEL_LOD_COUNT; level++) {
    const ceiling = Math.max(4, Math.floor(targets[level] ?? defaultCeilings[level] ?? 100));
    const fast = simplifyQemFast(prev, ceiling);
    const nextMesh =
      fast.triangles <= ceiling ? fast.mesh : simplifyMeshDetailed(fast.mesh, ceiling).mesh;
    lodMeshes.push(nextMesh);
    prev = nextMesh;
  }

  const lod0 = lodMeshes[0] as SourceMesh;
  const lod1 = lodMeshes[1] as SourceMesh;
  const lod2 = lodMeshes[2] as SourceMesh;

  const masks =
    options.bakeAoWear !== false
      ? bakeMasks(lod0)
      : (() => {
          const vertCount = Math.floor(lod0.positions.length / 3);
          const flat = new Uint8Array(vertCount * MODEL_MASK_BYTES);
          for (let i = 0; i < vertCount; i++) {
            const o = i * MODEL_MASK_BYTES;
            flat[o + MODEL_MASK.materialId] = lod0.materialIds[i] ?? 0;
            flat[o + MODEL_MASK.ambientOcclusion] = 255;
            flat[o + MODEL_MASK.edgeWear] = 0;
            flat[o + MODEL_MASK.spare] = 0;
          }
          return flat;
        })();

  const n0 = lod0.indices.length;
  const n1 = lod1.indices.length;
  const n2 = lod2.indices.length;
  const combinedIndices = new Uint32Array(n0 + n1 + n2);
  combinedIndices.set(lod0.indices, 0);
  combinedIndices.set(lod1.indices, n0);
  combinedIndices.set(lod2.indices, n0 + n1);

  const lodRanges: readonly ModelLodRange[] = [
    { firstIndex: 0, indexCount: n0 },
    { firstIndex: n0, indexCount: n1 },
    { firstIndex: n0 + n1, indexCount: n2 },
  ];

  const glb = encodeModelGlb({ ...lod0, indices: combinedIndices }, masks, { lods: lodRanges });
  return {
    glb,
    lods: [lod0, lod1, lod2],
    masks,
    triangleCounts: [(n0 / 3) | 0, (n1 / 3) | 0, (n2 / 3) | 0],
  };
}
