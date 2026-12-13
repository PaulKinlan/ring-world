// Crease-angle area/angle-weighted smooth normal computation with hard-edge splitting.
// Uses the bounded v128 WASM kernel for `'area'` weighting when available, with exact
// fail-closed fallback to pure TypeScript (`CompileError`, `RangeError`, or `'angle'` mode).
import { clamp, computeSignedVolume, computeVertexCentroid, orientOutwardCw } from './cw.ts';
import type {
  ComputeCreaseNormalsOptions,
  MeshGeometry,
  MeshInput,
  NormalWeightMode,
} from './types.ts';
import { getMeshOpsWasmKernel } from './wasm/runtime.ts';

const DEG = Math.PI / 180;
const DEDUP_NORMAL_DOT = 0.9998;

/**
 * Pure TypeScript corner-normal solver matching `mesh-ops-kernel.wat` (`compute_tri_faces_simd`
 * + `build_csr` + `accumulate_crease_normals_simd`), plus optional corner-angle weighting.
 */
export function computeCornerNormalsTs(
  positions: Float32Array,
  vertCount: number,
  indices: Uint32Array,
  triCount: number,
  creaseCos: number,
  weightMode: NormalWeightMode,
  orientMode: 0 | 1 | 2,
  hints: Float32Array | null,
  center: readonly [number, number, number],
): Float32Array {
  const triUnit = new Float32Array(triCount * 3);
  const triArea = new Float32Array(triCount * 3);
  const [cx, cy, cz] = center;

  for (let ti = 0; ti < triCount; ti++) {
    const o = ti * 3;
    const i0 = indices[o] ?? 0;
    let i1 = indices[o + 1] ?? 0;
    let i2 = indices[o + 2] ?? 0;

    const p0 = i0 * 3;
    let p1 = i1 * 3;
    let p2 = i2 * 3;

    const ax = positions[p0] ?? 0;
    const ay = positions[p0 + 1] ?? 0;
    const az = positions[p0 + 2] ?? 0;
    const bx = positions[p1] ?? 0;
    const by = positions[p1 + 1] ?? 0;
    const bz = positions[p1 + 2] ?? 0;
    const px2 = positions[p2] ?? 0;
    const py2 = positions[p2 + 1] ?? 0;
    const pz2 = positions[p2 + 2] ?? 0;

    let e1x = bx - ax;
    let e1y = by - ay;
    let e1z = bz - az;
    let e2x = px2 - ax;
    let e2y = py2 - ay;
    let e2z = pz2 - az;

    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;

    if (orientMode !== 0) {
      let hx: number;
      let hy: number;
      let hz: number;
      if (orientMode === 1) {
        hx = (ax + bx + px2) / 3 - cx;
        hy = (ay + by + py2) / 3 - cy;
        hz = (az + bz + pz2) / 3 - cz;
      } else {
        hx = hints ? (hints[o] ?? 0) : 0;
        hy = hints ? (hints[o + 1] ?? 0) : 0;
        hz = hints ? (hints[o + 2] ?? 0) : 0;
      }
      if (nx * hx + ny * hy + nz * hz < 0) {
        const tmp = i1;
        i1 = i2;
        i2 = tmp;
        indices[o + 1] = i1;
        indices[o + 2] = i2;
        p1 = i1 * 3;
        p2 = i2 * 3;
        e1x = (positions[p1] ?? 0) - ax;
        e1y = (positions[p1 + 1] ?? 0) - ay;
        e1z = (positions[p1 + 2] ?? 0) - az;
        e2x = (positions[p2] ?? 0) - ax;
        e2y = (positions[p2 + 1] ?? 0) - ay;
        e2z = (positions[p2 + 2] ?? 0) - az;
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
    }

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

  // CSR vertex -> incident triangles adjacency
  const counts = new Int32Array(vertCount);
  const nCorners = triCount * 3;
  for (let i = 0; i < nCorners; i++) {
    const v = indices[i] ?? 0;
    counts[v] = (counts[v] ?? 0) + 1;
  }
  const offsets = new Int32Array(vertCount + 1);
  const cursor = new Int32Array(vertCount);
  for (let i = 0; i < vertCount; i++) {
    const off = offsets[i] ?? 0;
    cursor[i] = off;
    offsets[i + 1] = off + (counts[i] ?? 0);
  }
  const adj = new Int32Array(offsets[vertCount] ?? 0);
  const adjCorner = weightMode === 'angle' ? new Uint8Array(offsets[vertCount] ?? 0) : null;
  for (let i = 0; i < nCorners; i++) {
    const v = indices[i] ?? 0;
    const pos = cursor[v] ?? 0;
    adj[pos] = (i / 3) | 0;
    if (adjCorner) adjCorner[pos] = i % 3;
    cursor[v] = pos + 1;
  }

  let triCornerAngle: Float32Array | null = null;
  if (weightMode === 'angle') {
    triCornerAngle = new Float32Array(nCorners);
    for (let ti = 0; ti < triCount; ti++) {
      const o = ti * 3;
      const p0 = (indices[o] ?? 0) * 3;
      const p1 = (indices[o + 1] ?? 0) * 3;
      const p2 = (indices[o + 2] ?? 0) * 3;
      const coords = [
        positions[p0] ?? 0,
        positions[p0 + 1] ?? 0,
        positions[p0 + 2] ?? 0,
        positions[p1] ?? 0,
        positions[p1 + 1] ?? 0,
        positions[p1 + 2] ?? 0,
        positions[p2] ?? 0,
        positions[p2 + 1] ?? 0,
        positions[p2 + 2] ?? 0,
      ];
      for (let c = 0; c < 3; c++) {
        const cA = c * 3;
        const cB = ((c + 1) % 3) * 3;
        const cC = ((c + 2) % 3) * 3;
        const ux = (coords[cB] as number) - (coords[cA] as number);
        const uy = (coords[cB + 1] as number) - (coords[cA + 1] as number);
        const uz = (coords[cB + 2] as number) - (coords[cA + 2] as number);
        const vx = (coords[cC] as number) - (coords[cA] as number);
        const vy = (coords[cC + 1] as number) - (coords[cA + 1] as number);
        const vz = (coords[cC + 2] as number) - (coords[cA + 2] as number);
        const denom = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz);
        if (denom > 1e-12) {
          const d = clamp((ux * vx + uy * vy + uz * vz) / denom, -1, 1);
          triCornerAngle[o + c] = Math.acos(d);
        }
      }
    }
  }

  const outCornerNorms = new Float32Array(nCorners * 3);
  for (let ti = 0; ti < triCount; ti++) {
    const to = ti * 3;
    const tnx = triUnit[to] ?? 0;
    const tny = triUnit[to + 1] ?? 0;
    const tnz = triUnit[to + 2] ?? 0;
    const degenerate = tnx * tnx + tny * tny + tnz * tnz <= 1e-12;

    for (let c = 0; c < 3; c++) {
      const cornerIdx = to + c;
      const outOff = cornerIdx * 3;
      if (degenerate) {
        outCornerNorms[outOff + 2] = 1;
        continue;
      }
      const v = indices[cornerIdx] ?? 0;
      const start = offsets[v] ?? 0;
      const end = offsets[v + 1] ?? 0;
      let sx = 0;
      let sy = 0;
      let sz = 0;

      for (let p = start; p < end; p++) {
        const adjTri = adj[p] ?? 0;
        const ao = adjTri * 3;
        const anx = triUnit[ao] ?? 0;
        const any = triUnit[ao + 1] ?? 0;
        const anz = triUnit[ao + 2] ?? 0;
        if (tnx * anx + tny * any + tnz * anz >= creaseCos) {
          if (triCornerAngle && adjCorner) {
            const w = triCornerAngle[ao + (adjCorner[p] ?? 0)] ?? 0;
            sx += anx * w;
            sy += any * w;
            sz += anz * w;
          } else {
            sx += triArea[ao] ?? 0;
            sy += triArea[ao + 1] ?? 0;
            sz += triArea[ao + 2] ?? 0;
          }
        }
      }

      const len = Math.hypot(sx, sy, sz);
      if (len <= 1e-10) {
        outCornerNorms[outOff] = tnx;
        outCornerNorms[outOff + 1] = tny;
        outCornerNorms[outOff + 2] = tnz;
      } else {
        const inv = 1 / len;
        const nx = sx * inv;
        const ny = sy * inv;
        const nz = sz * inv;
        if (nx * tnx + ny * tny + nz * tnz <= 1e-4) {
          outCornerNorms[outOff] = tnx;
          outCornerNorms[outOff + 1] = tny;
          outCornerNorms[outOff + 2] = tnz;
        } else {
          outCornerNorms[outOff] = nx;
          outCornerNorms[outOff + 1] = ny;
          outCornerNorms[outOff + 2] = nz;
        }
      }
    }
  }

  return outCornerNorms;
}

function emitSplitVerticesFromCornerNormals(
  positions: Float32Array,
  uvs: Float32Array | undefined,
  tags: Float32Array | undefined,
  indices: Uint32Array,
  cornerNorms: Float32Array,
  vertCount: number,
  triCount: number,
): MeshGeometry {
  const nCorners = triCount * 3;
  const firstOut = new Int32Array(vertCount);
  firstOut.fill(-1);
  const extraHead = new Int32Array(vertCount);
  extraHead.fill(-1);
  let extraVert = new Int32Array(Math.max(16, Math.ceil(nCorners / 4)));
  let extraNext = new Int32Array(extraVert.length);
  let extraCount = 0;

  const outPos = new Float32Array(nCorners * 3);
  const outNorm = new Float32Array(nCorners * 3);
  const outUvs = uvs ? new Float32Array(nCorners * 2) : undefined;
  const outTags = tags ? new Float32Array(nCorners) : undefined;
  const outIndices = new Uint32Array(nCorners);
  let outVertCount = 0;

  for (let cornerIdx = 0; cornerIdx < nCorners; cornerIdx++) {
    const rawIdx = indices[cornerIdx] ?? 0;
    const nb = cornerIdx * 3;
    const nx = cornerNorms[nb] ?? 0;
    const ny = cornerNorms[nb + 1] ?? 0;
    const nz = cornerNorms[nb + 2] ?? 1;

    let match = -1;
    const fIdx = firstOut[rawIdx] ?? -1;
    if (fIdx !== -1) {
      const fb = fIdx * 3;
      if (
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
      outIndices[cornerIdx] = match;
      continue;
    }

    const outIdx = outVertCount++;
    const rp = rawIdx * 3;
    const op = outIdx * 3;
    outPos[op] = positions[rp] ?? 0;
    outPos[op + 1] = positions[rp + 1] ?? 0;
    outPos[op + 2] = positions[rp + 2] ?? 0;
    outNorm[op] = nx;
    outNorm[op + 1] = ny;
    outNorm[op + 2] = nz;
    if (outUvs && uvs) {
      outUvs[outIdx * 2] = uvs[rawIdx * 2] ?? 0;
      outUvs[outIdx * 2 + 1] = uvs[rawIdx * 2 + 1] ?? 0;
    }
    if (outTags && tags) {
      outTags[outIdx] = tags[rawIdx] ?? 0;
    }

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
    outIndices[cornerIdx] = outIdx;
  }

  return {
    positions: outPos.slice(0, outVertCount * 3),
    normals: outNorm.slice(0, outVertCount * 3),
    uvs: outUvs ? outUvs.slice(0, outVertCount * 2) : undefined,
    tags: outTags ? outTags.slice(0, outVertCount) : undefined,
    indices: outIndices,
    vertexCount: outVertCount,
    triangleCount: triCount,
  };
}

/**
 * Computes crease-angle weighted smooth normals on an indexed mesh, splitting sharp
 * hard edges (`angle > creaseDeg`, default `38`) while keeping curved faces welded.
 */
export function computeCreaseNormals(
  mesh: MeshInput,
  options: ComputeCreaseNormalsOptions = {},
): MeshGeometry {
  const positions = mesh.positions;
  const vertCount = Math.floor(positions.length / 3);
  const triCount = Math.floor(mesh.indices.length / 3);
  if (vertCount === 0 || triCount === 0) {
    return {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      uvs: mesh.uvs ? new Float32Array(0) : undefined,
      tags: mesh.tags ? new Float32Array(0) : undefined,
      indices: new Uint32Array(0),
      vertexCount: 0,
      triangleCount: 0,
    };
  }

  const workIndices = new Uint32Array(mesh.indices.subarray(0, triCount * 3));
  for (let i = 0; i < workIndices.length; i++) {
    const idx = workIndices[i] ?? 0;
    if (idx >= vertCount) {
      throw new RangeError(
        `computeCreaseNormals: index ${idx} out of bounds for ${vertCount} vertices`,
      );
    }
  }

  const creaseDeg = clamp(options.creaseDeg ?? 38, 0, 179.99);
  const creaseCos = Math.cos(creaseDeg * DEG);
  const weightMode = options.weightMode ?? 'area';
  const useWasm = (options.useWasm ?? true) && weightMode === 'area';

  let orientMode: 0 | 1 | 2 = 0;
  let hints: Float32Array | null = null;
  let center: readonly [number, number, number] = [0, 0, 0];

  if (options.orient) {
    const reqMode = options.orient.mode ?? (options.orient.hints ? 'hints' : 'centroid');
    if (reqMode === 'closed-volume') {
      if (computeSignedVolume(positions, workIndices) < 0) {
        orientOutwardCw(
          { positions, indices: workIndices },
          { mode: 'closed-volume', inPlace: true },
        );
      }
      orientMode = 0;
    } else if (reqMode === 'hints' && options.orient.hints) {
      orientMode = 2;
      hints = options.orient.hints;
    } else {
      orientMode = 1;
      center = options.orient.center ?? computeVertexCentroid(positions);
    }
  }

  let cornerNorms: Float32Array | null = null;
  if (useWasm) {
    const kernel = getMeshOpsWasmKernel();
    if (kernel) {
      cornerNorms = kernel.runCornerNormals(
        positions,
        vertCount,
        workIndices,
        triCount,
        creaseCos,
        orientMode,
        hints,
        center,
      );
    }
  }

  if (!cornerNorms) {
    cornerNorms = computeCornerNormalsTs(
      positions,
      vertCount,
      workIndices,
      triCount,
      creaseCos,
      weightMode,
      orientMode,
      hints,
      center,
    );
  }

  return emitSplitVerticesFromCornerNormals(
    positions,
    mesh.uvs,
    mesh.tags,
    workIndices,
    cornerNorms,
    vertCount,
    triCount,
  );
}

/** Pure TS variant forcing `useWasm: false` (for parity testing and ABBA benchmarks). */
export function computeCreaseNormalsTs(
  mesh: MeshInput,
  options: Omit<ComputeCreaseNormalsOptions, 'useWasm'> = {},
): MeshGeometry {
  return computeCreaseNormals(mesh, { ...options, useWasm: false });
}

/** Bounded v128 WASM variant (`weightMode: 'area'`), throwing only if WASM is unavailable. */
export function computeCreaseNormalsWasm(
  mesh: MeshInput,
  options: Omit<ComputeCreaseNormalsOptions, 'useWasm' | 'weightMode'> = {},
): MeshGeometry {
  return computeCreaseNormals(mesh, { ...options, weightMode: 'area', useWasm: true });
}
