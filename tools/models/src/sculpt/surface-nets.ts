// Dual Surface-Nets isosurface extraction (`v128` WASM + TS parity),
// Taubin smoothing, and optional grayscale relief-stamp displacement into `SourceMesh`.
import type { SourceMesh } from '@arcward/core';
import { compileSdfBytecode, evalSdfGridTs } from './sdf-dsl.ts';
import { taubinSmooth } from './taubin.ts';
import type { ReliefStampOptions, SdfNode, SurfaceNetsOptions } from './types.ts';
import { computeSculptCreaseNormals, projectUvs } from './uv-normals-glb.ts';
import {
  align16,
  ensureSculptWasmBytes,
  getSdfNetsWasm,
  SDF_NETS_MAX_BYTES,
} from './wasm/runtime.ts';

// 12 cube edge corner pairs matching sdf-nets-kernel.wat
const CUBE_EDGE_LUT = new Uint8Array([
  0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7,
]);

/** Pure TypeScript reference Surface-Nets extractor matching `surface_nets_extract`. */
export function extractSurfaceNetsTs(
  grid: Float32Array,
  nx: number,
  ny: number,
  nz: number,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
): { positions: Float32Array; indices: Uint32Array } {
  const cx = nx - 1;
  const cy = ny - 1;
  const cz = nz - 1;
  const strideY = nx;
  const strideZ = nx * ny;
  const cellVert = new Int32Array(cx * cy * cz);
  const posList: number[] = [];

  for (let iz = 0; iz < cz; iz++) {
    for (let iy = 0; iy < cy; iy++) {
      for (let ix = 0; ix < cx; ix++) {
        const cellIdx = (iz * cy + iy) * cx + ix;
        const cBase = iz * strideZ + iy * strideY + ix;
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const cornerIdx = cBase + (c & 1) + ((c >> 1) & 1) * strideY + (c >> 2) * strideZ;
          if ((grid[cornerIdx] ?? 0) < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) {
          cellVert[cellIdx] = -1;
          continue;
        }
        let sx = 0;
        let sy = 0;
        let sz = 0;
        let crossings = 0;
        for (let e = 0; e < 12; e++) {
          const c0 = CUBE_EDGE_LUT[e * 2] ?? 0;
          const c1 = CUBE_EDGE_LUT[e * 2 + 1] ?? 0;
          if (((mask >> c0) & 1) === ((mask >> c1) & 1)) continue;
          const d0 = grid[cBase + (c0 & 1) + ((c0 >> 1) & 1) * strideY + (c0 >> 2) * strideZ] ?? 0;
          const d1 = grid[cBase + (c1 & 1) + ((c1 >> 1) & 1) * strideY + (c1 >> 2) * strideZ] ?? 0;
          const t = d0 / (d0 - d1);
          const x0 = c0 & 1;
          const y0 = (c0 >> 1) & 1;
          const z0 = c0 >> 2;
          sx += x0 + t * ((c1 & 1) - x0);
          sy += y0 + t * (((c1 >> 1) & 1) - y0);
          sz += z0 + t * ((c1 >> 2) - z0);
          crossings++;
        }
        const inv = 1 / crossings;
        const vId = posList.length / 3;
        posList.push(
          ox + (ix + sx * inv) * dx,
          oy + (iy + sy * inv) * dy,
          oz + (iz + sz * inv) * dz,
        );
        cellVert[cellIdx] = vId;
      }
    }
  }

  const idxList: number[] = [];
  const pushQuad = (a: number, b: number, c: number, d: number, flip: boolean): void => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) {
      idxList.push(a, d, c, a, c, b);
    } else {
      idxList.push(a, b, c, a, c, d);
    }
  };

  for (let iz = 0; iz < cz; iz++) {
    for (let iy = 0; iy < cy; iy++) {
      for (let ix = 0; ix < cx; ix++) {
        const cBase = iz * strideZ + iy * strideY + ix;
        const c0 = (grid[cBase] ?? 0) < 0;
        const cellIdx = (iz * cy + iy) * cx + ix;

        if (iy > 0 && iz > 0) {
          const c1 = (grid[cBase + 1] ?? 0) < 0;
          if (c0 !== c1) {
            pushQuad(
              cellVert[cellIdx] ?? -1,
              cellVert[cellIdx - cx] ?? -1,
              cellVert[cellIdx - cx - cx * cy] ?? -1,
              cellVert[cellIdx - cx * cy] ?? -1,
              !c0,
            );
          }
        }
        if (ix > 0 && iz > 0) {
          const c1 = (grid[cBase + strideY] ?? 0) < 0;
          if (c0 !== c1) {
            pushQuad(
              cellVert[cellIdx] ?? -1,
              cellVert[cellIdx - cx * cy] ?? -1,
              cellVert[cellIdx - 1 - cx * cy] ?? -1,
              cellVert[cellIdx - 1] ?? -1,
              !c0,
            );
          }
        }
        if (ix > 0 && iy > 0) {
          const c1 = (grid[cBase + strideZ] ?? 0) < 0;
          if (c0 !== c1) {
            pushQuad(
              cellVert[cellIdx] ?? -1,
              cellVert[cellIdx - 1] ?? -1,
              cellVert[cellIdx - 1 - cx] ?? -1,
              cellVert[cellIdx - cx] ?? -1,
              !c0,
            );
          }
        }
      }
    }
  }

  return { positions: new Float32Array(posList), indices: new Uint32Array(idxList) };
}

/** Applies bilinear grayscale relief height displacement along smooth surface normals. */
export function applyReliefDisplacement(
  positions: Float32Array,
  normals: Float32Array,
  uvs: Float32Array,
  stamp: ReliefStampOptions,
): Float32Array {
  const out = new Float32Array(positions);
  const { heightMap, width, height, strengthM } = stamp;
  if (width <= 0 || height <= 0 || Math.abs(strengthM) <= 1e-8) return out;
  const isUint8 = heightMap instanceof Uint8Array;
  const vertCount = Math.floor(positions.length / 3);

  const sampleH = (u: number, v: number): number => {
    const fx = Math.max(0, Math.min(1, u)) * (width - 1);
    const fy = Math.max(0, Math.min(1, v)) * (height - 1);
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(width - 1, x0 + 1);
    const y1 = Math.min(height - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const read = (x: number, y: number): number => {
      const val = heightMap[y * width + x] ?? 0;
      return isUint8 ? val / 255 : val;
    };
    const h00 = read(x0, y0);
    const h10 = read(x1, y0);
    const h01 = read(x0, y1);
    const h11 = read(x1, y1);
    const h0 = h00 + (h10 - h00) * tx;
    const h1 = h01 + (h11 - h01) * tx;
    return h0 + (h1 - h0) * ty - 0.5;
  };

  for (let i = 0; i < vertCount; i++) {
    const h = sampleH(uvs[i * 2] ?? 0, uvs[i * 2 + 1] ?? 0) * strengthM;
    const p = i * 3;
    out[p] = (out[p] ?? 0) + (normals[p] ?? 0) * h;
    out[p + 1] = (out[p + 1] ?? 0) + (normals[p + 1] ?? 0) * h;
    out[p + 2] = (out[p + 2] ?? 0) + (normals[p + 2] ?? 0) * h;
  }
  return out;
}

/**
 * Evaluates a declarative SDF node on a bounded grid, extracts the Surface-Nets dual mesh
 * (`v128` WASM + TS parity), smooths via Taubin `(lambda, mu)`, optionally applies a
 * relief-stamp displacement, projects UVs, and computes crease-split outward CCW normals.
 */
export function meshSdfSurfaceNets(node: SdfNode, options: SurfaceNetsOptions): SourceMesh {
  const res = options.resolution ?? 64;
  const [nx, ny, nz] = Array.isArray(res)
    ? [Math.max(4, res[0] | 0), Math.max(4, res[1] | 0), Math.max(4, res[2] | 0)]
    : [Math.max(4, Number(res) | 0), Math.max(4, Number(res) | 0), Math.max(4, Number(res) | 0)];

  const [ox, oy, oz] = options.bounds.min;
  const [mx, my, mz] = options.bounds.max;
  const dx = (mx - ox) / Math.max(1, nx - 1);
  const dy = (my - oy) / Math.max(1, ny - 1);
  const dz = (mz - oz) / Math.max(1, nz - 1);

  const compiled = compileSdfBytecode(node);
  const useWasm = options.useWasm ?? true;
  let positions: Float32Array | null = null;
  let indices: Uint32Array | null = null;

  if (useWasm) {
    const wasm = getSdfNetsWasm();
    if (wasm) {
      const cellCount = (nx - 1) * (ny - 1) * (nz - 1);
      const maxVerts = Math.min(cellCount, 131_072);
      const maxTris = Math.min(cellCount * 3, 524_288);

      let cursor = 0;
      const opsPtr = cursor;
      cursor = align16(opsPtr + compiled.ops.byteLength);
      const paramsPtr = cursor;
      cursor = align16(paramsPtr + Math.max(16, compiled.params.byteLength));
      const coordStackPtr = cursor;
      cursor = align16(coordStackPtr + 64 * 48);
      const valStackPtr = cursor;
      cursor = align16(valStackPtr + 64 * 16);
      const edgeLutPtr = cursor;
      cursor = align16(edgeLutPtr + CUBE_EDGE_LUT.byteLength);
      const countsOutPtr = cursor;
      cursor = align16(countsOutPtr + 16);
      const gridPtr = cursor;
      cursor = align16(gridPtr + nx * ny * nz * 4);
      const cellVertPtr = cursor;
      cursor = align16(cellVertPtr + cellCount * 4);
      const outPosPtr = cursor;
      cursor = align16(outPosPtr + maxVerts * 16);
      const outIdxPtr = cursor;
      const totalBytes = align16(outIdxPtr + maxTris * 12);

      if (ensureSculptWasmBytes(wasm.memory, totalBytes, SDF_NETS_MAX_BYTES)) {
        const buf = wasm.memory.buffer;
        const i32 = new Int32Array(buf);
        const f32 = new Float32Array(buf);
        const u8 = new Uint8Array(buf);

        i32.set(compiled.ops, opsPtr >>> 2);
        if (compiled.params.length > 0) f32.set(compiled.params, paramsPtr >>> 2);
        u8.set(CUBE_EDGE_LUT, edgeLutPtr);

        wasm.eval_sdf_grid_simd(
          nx,
          ny,
          nz,
          ox,
          oy,
          oz,
          dx,
          dy,
          dz,
          compiled.opCount,
          opsPtr,
          paramsPtr,
          gridPtr,
          coordStackPtr,
          valStackPtr,
        );
        wasm.surface_nets_extract(
          nx,
          ny,
          nz,
          ox,
          oy,
          oz,
          dx,
          dy,
          dz,
          gridPtr,
          cellVertPtr,
          edgeLutPtr,
          outPosPtr,
          outIdxPtr,
          countsOutPtr,
        );

        const outBuf = wasm.memory.buffer;
        const outI32 = new Int32Array(outBuf);
        const outF32 = new Float32Array(outBuf);
        const outU32 = new Uint32Array(outBuf);
        const vCount = outI32[countsOutPtr >>> 2] ?? 0;
        const tCount = outI32[(countsOutPtr >>> 2) + 1] ?? 0;

        positions = new Float32Array(vCount * 3);
        const pBase = outPosPtr >>> 2;
        for (let v = 0; v < vCount; v++) {
          const s = pBase + v * 4;
          const d = v * 3;
          positions[d] = outF32[s] ?? 0;
          positions[d + 1] = outF32[s + 1] ?? 0;
          positions[d + 2] = outF32[s + 2] ?? 0;
        }
        const iBase = outIdxPtr >>> 2;
        indices = outU32.slice(iBase, iBase + tCount * 3);
      }
    }
  }

  if (!positions || !indices) {
    const grid = evalSdfGridTs(compiled, nx, ny, nz, ox, oy, oz, dx, dy, dz);
    const extracted = extractSurfaceNetsTs(grid, nx, ny, nz, ox, oy, oz, dx, dy, dz);
    positions = extracted.positions;
    indices = extracted.indices;
  }

  const taubinIters = options.taubinIterations ?? 6;
  if (taubinIters > 0 && positions.length > 0 && indices.length > 0) {
    positions = taubinSmooth(positions, indices, {
      iterations: taubinIters,
      lambda: options.lambda ?? 0.5,
      mu: options.mu ?? -0.53,
      lockBoundary: true,
      useWasm,
    });
  }

  const uvMode = options.uvMode ?? 'box';
  const defMat = options.materialId ?? 0;
  let mesh = computeSculptCreaseNormals(positions, indices, {
    creaseDeg: options.creaseDeg ?? 48,
    uvMode,
    defaultMaterialId: defMat,
  });

  if (options.reliefStamp && mesh.positions.length > 0) {
    const stampUvs =
      options.reliefStamp.projection && options.reliefStamp.projection !== uvMode
        ? projectUvs(mesh.positions, mesh.normals, options.reliefStamp.projection)
        : mesh.uvs;
    const displaced = applyReliefDisplacement(
      mesh.positions,
      mesh.normals,
      stampUvs,
      options.reliefStamp,
    );
    mesh = computeSculptCreaseNormals(displaced, mesh.indices, {
      creaseDeg: options.creaseDeg ?? 48,
      uvs: mesh.uvs,
      materialIds: mesh.materialIds,
      defaultMaterialId: defMat,
    });
  }

  return mesh;
}
