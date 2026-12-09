// Pure, deterministic Naive Surface Nets isosurface extractor (`docs/tasks/m2-digging-mesh.md`).
//
// Partitioning rule (seam-free across adjacent chunks including the `s = 0` wrap seam):
// - Dual vertices are generated for cells whose lower corner lies in `[pad - step, pad + span)`.
// - Each vertex's position, trilinear gradient normal, and dominant solid material depend strictly
//   on that cell's own 8 corners, so shared apron cells in neighbouring chunks emit bit-identical
//   positions, normals, and materials with 0 m seam gap.
// - Quads are emitted exclusively for the half-open lattice of crossing edges starting at
//   `(ls, lu, lh)` with `pad <= ls, lu, lh < pad + span` (step `step`), guaranteeing zero duplicate
//   triangles and watertight stitching between neighbouring chunks.
//
// Winding follows `decision 2026-12-08-render-pass-conventions` (`frontFace: 'cw'` in the mirrored
// camera-relative frame): for every emitted triangle `(v0, v1, v2)`, `(v1 - v0) x (v2 - v0)` points
// outward from solid into air (matching `packages/render/src/terrain/mesh.ts`).
import {
  type DensityChunkView,
  DIG_FOUNDATION_FLAG,
  DIG_MATERIAL_MASK,
  DIG_VERTEX_STRIDE_BYTES,
  type DigChunkBounds,
  type DigChunkMesh,
  UNTOUCHED_FACE,
} from './types.ts';
import { runSurfaceNetsWasm } from './wasm/runtime.ts';

// 12 edges of a unit cube indexed by corner bits `(ds) | (du << 1) | (dh << 2)`.
const EDGE_A = new Uint8Array([0, 2, 4, 6, 0, 1, 4, 5, 0, 1, 2, 3]);
const EDGE_B = new Uint8Array([1, 3, 5, 7, 2, 3, 6, 7, 4, 5, 6, 7]);
const CORNER_S = new Uint8Array([0, 1, 0, 1, 0, 1, 0, 1]);
const CORNER_U = new Uint8Array([0, 0, 1, 1, 0, 0, 1, 1]);
const CORNER_H = new Uint8Array([0, 0, 0, 0, 1, 1, 1, 1]);

const EMPTY_POS = new Float32Array(0);
const EMPTY_NORM = new Int8Array(0);
const EMPTY_MAT = new Uint8Array(0);
const EMPTY_IDX = new Uint32Array(0);

function emptyBounds(): DigChunkBounds {
  return { minS: 0, minU: 0, minH: 0, maxS: 0, maxU: 0, maxH: 0 };
}

function emptyMesh(): DigChunkMesh {
  return {
    positions: EMPTY_POS,
    normals: EMPTY_NORM,
    materials: EMPTY_MAT,
    indices: EMPTY_IDX,
    vertexCount: 0,
    indexCount: 0,
    bounds: emptyBounds(),
  };
}

/**
 * Reusable growing typed-array workspace passed to `meshDensityChunk` to avoid steady-state
 * allocations across worker remeshes. Returned `DigChunkMesh` typed arrays alias this scratch
 * until the next call using the same instance; copy or `.slice()` before transferring.
 */
export class DigMesherScratch {
  cellVertex = new Int32Array(0);
  positions = new Float32Array(0);
  normals = new Int8Array(0);
  materials = new Uint8Array(0);
  indices = new Uint32Array(0);
  readonly cornerVal = new Float32Array(8);
  readonly cornerMat = new Uint8Array(8);
  readonly normalScratch: [number, number, number] = [0, 0, 1];
  readonly snapScratch: [number, number, number] = [0, 0, 0];
  readonly bounds: DigChunkBounds = emptyBounds();

  ensureCells(count: number): Int32Array {
    if (this.cellVertex.length < count) {
      this.cellVertex = new Int32Array(count);
    }
    this.cellVertex.fill(-1, 0, count);
    return this.cellVertex;
  }

  ensureVertices(count: number): void {
    const needPos = count * 3;
    if (this.positions.length >= needPos) return;
    let cap = Math.max(256, this.materials.length);
    while (cap < count) cap *= 2;
    const nextPos = new Float32Array(cap * 3);
    nextPos.set(this.positions);
    this.positions = nextPos;
    const nextNorm = new Int8Array(cap * 4);
    nextNorm.set(this.normals);
    this.normals = nextNorm;
    const nextMat = new Uint8Array(cap);
    nextMat.set(this.materials);
    this.materials = nextMat;
  }

  ensureIndices(count: number): void {
    if (this.indices.length >= count) return;
    let cap = Math.max(1024, this.indices.length);
    while (cap < count) cap *= 2;
    const nextIdx = new Uint32Array(cap);
    nextIdx.set(this.indices);
    this.indices = nextIdx;
  }
}

function encodeSnorm8(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const clamped = Math.max(-1, Math.min(1, v));
  const q = Math.round(clamped * 127);
  return q === 0 ? 0 : q;
}

function hasZeroCrossing(sdf: Int8Array | Float32Array, total: number, sign: number): boolean {
  let hasSolid = false;
  let hasAir = false;
  for (let i = 0; i < total; i++) {
    const raw = sdf[i] ?? 0;
    const v = raw * sign;
    if (v >= 0) {
      hasSolid = true;
    } else {
      hasAir = true;
    }
    if (hasSolid && hasAir) return true;
  }
  return false;
}

/** Deterministic dominant material across solid corners (`foundationMaterialId` takes priority). */
function pickCellMaterial(
  cornerVal: Float32Array,
  cornerMat: Uint8Array,
  foundationId: number,
): number {
  let bestMat = 0;
  let bestCount = 0;
  for (let i = 0; i < 8; i++) {
    if ((cornerVal[i] ?? -1) < 0) continue;
    const mat = (cornerMat[i] ?? 0) & DIG_MATERIAL_MASK;
    if (mat === foundationId) {
      return foundationId | DIG_FOUNDATION_FLAG;
    }
    let count = 1;
    for (let j = i + 1; j < 8; j++) {
      if ((cornerVal[j] ?? -1) >= 0 && ((cornerMat[j] ?? 0) & DIG_MATERIAL_MASK) === mat) {
        count += 1;
      }
    }
    if (count > bestCount || (count === bestCount && mat < bestMat)) {
      bestCount = count;
      bestMat = mat;
    }
  }
  return bestMat;
}

/** Trilinear outward-into-air normal (negative gradient of the solid-positive field) inside [0, 1]^3. */
function writeTrilinearNormal(
  c: Float32Array,
  fx: number,
  fy: number,
  fz: number,
  out: [number, number, number],
): void {
  const c000 = c[0] ?? 0;
  const c100 = c[1] ?? 0;
  const c010 = c[2] ?? 0;
  const c110 = c[3] ?? 0;
  const c001 = c[4] ?? 0;
  const c101 = c[5] ?? 0;
  const c011 = c[6] ?? 0;
  const c111 = c[7] ?? 0;
  const ix = 1 - fx;
  const iy = 1 - fy;
  const iz = 1 - fz;

  const gx =
    (c100 - c000) * iy * iz +
    (c110 - c010) * fy * iz +
    (c101 - c001) * iy * fz +
    (c111 - c011) * fy * fz;
  const gy =
    (c010 - c000) * ix * iz +
    (c110 - c100) * fx * iz +
    (c011 - c001) * ix * fz +
    (c111 - c101) * fx * fz;
  const gz =
    (c001 - c000) * ix * iy +
    (c101 - c100) * fx * iy +
    (c011 - c010) * ix * fy +
    (c111 - c110) * fx * fy;

  // Negate gradient so normals point from solid (>= 0) toward air (< 0).
  const nx = -gx;
  const ny = -gy;
  const nz = -gz;
  const len = Math.hypot(nx, ny, nz);
  if (Number.isFinite(len) && len > 1e-12) {
    const inv = 1 / len;
    out[0] = nx * inv;
    out[1] = ny * inv;
    out[2] = nz * inv;
  } else {
    out[0] = 0;
    out[1] = 0;
    out[2] = 1;
  }
}

function snapBoundaryToHeightField(
  snapNegS: boolean,
  snapPosS: boolean,
  snapNegU: boolean,
  snapPosU: boolean,
  cs: number,
  cu: number,
  ch: number,
  cellDim: number,
  cellWorldM: number,
  spanWorldM: number,
  cellH0: number,
  cellH1: number,
  v2: number,
  v3: number,
  v6: number,
  v7: number,
  v1: number,
  v5: number,
  px: number,
  py: number,
  originH: number,
  heightAt: (localS: number, localU: number) => number,
  outPos: [number, number, number],
): boolean {
  if (!Number.isFinite(originH)) return false;
  const snapX = snapNegS ? 0 : snapPosS ? spanWorldM : cs * cellWorldM;
  const snapY = snapNegU ? 0 : snapPosU ? spanWorldM : cu * cellWorldM;
  const cornerH = heightAt(snapX, snapY) - originH;
  const inCell =
    Number.isFinite(cornerH) &&
    (ch === cellDim - 1
      ? cornerH >= cellH0 && cornerH <= cellH1
      : cornerH >= cellH0 && cornerH < cellH1);
  if (inCell && v3 >= 0 && v7 <= 0) {
    outPos[0] = snapX;
    outPos[1] = snapY;
    outPos[2] = cornerH;
    return true;
  }
  // When a sloped height field crosses an integer elevation inside the boundary face cell,
  // place the vertex strictly on the piecewise-linear terrain/mesh.ts edge joining adjacent
  // integer grid samples while leaving deeper subsurface cavity cells completely untouched.
  const onSFace = snapNegS || snapPosS;
  const onUFace = snapNegU || snapPosU;
  if (onSFace && !onUFace && cu > 0) {
    const u0 = (cu - 1) * cellWorldM;
    const u1 = cu * cellWorldM;
    const h0 = heightAt(snapX, u0) - originH;
    const h1 = heightAt(snapX, u1) - originH;
    if (Number.isFinite(h0) && Number.isFinite(h1)) {
      const lo = Math.min(h0, h1);
      const hi = Math.max(h0, h1);
      // Boundary plane `snapX` sits at `gs1` (`ds = 1`): corners v1 (1,0,0), v3 (1,1,0), v5 (1,0,1), v7 (1,1,1).
      const faceHasSurface = (v1 >= 0 || v3 >= 0) && (v5 <= 0 || v7 <= 0);
      if (faceHasSurface && hi >= cellH0 && lo <= cellH1) {
        const clampedU = Math.max(u0, Math.min(u1, py));
        const t = (clampedU - u0) / cellWorldM;
        outPos[0] = snapX;
        outPos[1] = clampedU;
        outPos[2] = h0 * (1 - t) + h1 * t;
        return true;
      }
    }
  }
  if (onUFace && !onSFace && cs > 0) {
    const s0 = (cs - 1) * cellWorldM;
    const s1 = cs * cellWorldM;
    const h0 = heightAt(s0, snapY) - originH;
    const h1 = heightAt(s1, snapY) - originH;
    if (Number.isFinite(h0) && Number.isFinite(h1)) {
      const lo = Math.min(h0, h1);
      const hi = Math.max(h0, h1);
      // Boundary plane `snapY` sits at `gu1` (`du = 1`): corners v2 (0,1,0), v3 (1,1,0), v6 (0,1,1), v7 (1,1,1).
      const faceHasSurface = (v2 >= 0 || v3 >= 0) && (v6 <= 0 || v7 <= 0);
      if (faceHasSurface && hi >= cellH0 && lo <= cellH1) {
        const clampedS = Math.max(s0, Math.min(s1, px));
        const t = (clampedS - s0) / cellWorldM;
        outPos[0] = clampedS;
        outPos[1] = snapY;
        outPos[2] = h0 * (1 - t) + h1 * t;
        return true;
      }
    }
  }
  return false;
}

function emitQuad(
  scratch: DigMesherScratch,
  indexCount: number,
  a: number,
  b: number,
  c: number,
  d: number,
  flip: boolean,
): number {
  if (a < 0 || b < 0 || c < 0 || d < 0) return indexCount;
  const q1 = flip ? d : b;
  const q3 = flip ? b : d;
  if (a === c || q1 === q3) return indexCount;

  const p = scratch.positions;
  const ax = p[a * 3] ?? 0;
  const ay = p[a * 3 + 1] ?? 0;
  const az = p[a * 3 + 2] ?? 0;
  const bx = p[q1 * 3] ?? 0;
  const by = p[q1 * 3 + 1] ?? 0;
  const bz = p[q1 * 3 + 2] ?? 0;
  const cx = p[c * 3] ?? 0;
  const cy = p[c * 3 + 1] ?? 0;
  const cz = p[c * 3 + 2] ?? 0;
  const dx = p[q3 * 3] ?? 0;
  const dy = p[q3 * 3 + 1] ?? 0;
  const dz = p[q3 * 3 + 2] ?? 0;

  const d02 = (cx - ax) * (cx - ax) + (cy - ay) * (cy - ay) + (cz - az) * (cz - az);
  const d13 = (dx - bx) * (dx - bx) + (dy - by) * (dy - by) + (dz - bz) * (dz - bz);

  scratch.ensureIndices(indexCount + 6);
  const idx = scratch.indices;
  let out = indexCount;

  const pushTri = (i0: number, i1: number, i2: number): void => {
    if (i0 === i1 || i1 === i2 || i2 === i0) return;
    const x0 = p[i0 * 3] ?? 0;
    const y0 = p[i0 * 3 + 1] ?? 0;
    const z0 = p[i0 * 3 + 2] ?? 0;
    const e1x = (p[i1 * 3] ?? 0) - x0;
    const e1y = (p[i1 * 3 + 1] ?? 0) - y0;
    const e1z = (p[i1 * 3 + 2] ?? 0) - z0;
    const e2x = (p[i2 * 3] ?? 0) - x0;
    const e2y = (p[i2 * 3 + 1] ?? 0) - y0;
    const e2z = (p[i2 * 3 + 2] ?? 0) - z0;
    const crx = e1y * e2z - e1z * e2y;
    const cry = e1z * e2x - e1x * e2z;
    const crz = e1x * e2y - e1y * e2x;
    const areaSq = crx * crx + cry * cry + crz * crz;
    if (!Number.isFinite(areaSq) || areaSq <= 1e-18) return;
    idx[out++] = i0;
    idx[out++] = i1;
    idx[out++] = i2;
  };

  if (d02 <= d13) {
    pushTri(a, q1, c);
    pushTri(a, c, q3);
  } else {
    pushTri(a, q1, q3);
    pushTri(q1, c, q3);
  }
  return out;
}

/**
 * Extracts a smooth, indexed triangle mesh from a padded density chunk using Naive Surface Nets.
 * Uses the synchronous WebAssembly fast path when available and no perimeter `heightAt` callbacks
 * are needed, falling back seamlessly to the bit-exact TypeScript reference `meshDensityChunkTs`.
 * Returns zero vertices and zero indices immediately when the volume is uniformly solid or air.
 */
export function meshDensityChunk(
  chunk: DensityChunkView,
  scratch: DigMesherScratch = new DigMesherScratch(),
): DigChunkMesh {
  const size = chunk.size;
  const pad = chunk.pad ?? 1;
  const voxelSizeM = chunk.voxelSizeM ?? 1;
  const step = chunk.subsample ?? 1;
  const sign = chunk.positiveIsSolid === false ? -1 : 1;
  const foundationId =
    chunk.foundationMaterialId === undefined ? -1 : chunk.foundationMaterialId & DIG_MATERIAL_MASK;
  const span = size - 2 * pad;

  if (!Number.isInteger(size) || !Number.isInteger(pad) || pad < 1 || span <= 0) {
    throw new RangeError(`invalid padded chunk geometry: size=${size}, pad=${pad}`);
  }
  if (step !== 1 && step !== 2) {
    throw new RangeError(`subsample must be 1 or 2, got ${String(step)}`);
  }
  if (pad < step) {
    throw new RangeError(
      `pad (${pad}) must be >= subsample (${step}) for seamless boundaries; pass a pre-coarsened pad=1 field with subsample=1 instead`,
    );
  }
  if (span % step !== 0) {
    throw new RangeError(`chunk interior span (${span}) must be divisible by subsample (${step})`);
  }
  if (!(voxelSizeM > 0) || !Number.isFinite(voxelSizeM)) {
    throw new RangeError(`voxelSizeM must be finite and positive, got ${voxelSizeM}`);
  }

  const totalSamples = size * size * size;
  if (chunk.sdf.length < totalSamples || chunk.material.length < totalSamples) {
    throw new RangeError(
      `chunk buffers shorter than size^3 (${totalSamples}): sdf=${chunk.sdf.length}, material=${chunk.material.length}`,
    );
  }

  const untouched = chunk.untouchedFaces ?? 0;
  if (untouched === 0 || chunk.heightAt === undefined) {
    const wasmRes = runSurfaceNetsWasm(
      chunk,
      size,
      pad,
      span,
      step,
      sign,
      foundationId,
      voxelSizeM,
      scratch,
    );
    if (wasmRes !== null) {
      if (wasmRes.vertexCount === 0 || wasmRes.indexCount === 0) {
        return emptyMesh();
      }
      return {
        positions: scratch.positions.subarray(0, wasmRes.vertexCount * 3),
        normals: scratch.normals.subarray(0, wasmRes.vertexCount * 4),
        materials: scratch.materials.subarray(0, wasmRes.vertexCount),
        indices: scratch.indices.subarray(0, wasmRes.indexCount),
        vertexCount: wasmRes.vertexCount,
        indexCount: wasmRes.indexCount,
        bounds: scratch.bounds,
      };
    }
  }

  return meshDensityChunkTs(chunk, scratch);
}

/**
 * Pure TypeScript Naive Surface Nets reference implementation (graceful fallback when WebAssembly
 * is unavailable and parity oracle for the WAT/WASM fast path).
 */
export function meshDensityChunkTs(
  chunk: DensityChunkView,
  scratch: DigMesherScratch = new DigMesherScratch(),
): DigChunkMesh {
  const size = chunk.size;
  const pad = chunk.pad ?? 1;
  const voxelSizeM = chunk.voxelSizeM ?? 1;
  const step = chunk.subsample ?? 1;
  const sign = chunk.positiveIsSolid === false ? -1 : 1;
  const foundationId =
    chunk.foundationMaterialId === undefined ? -1 : chunk.foundationMaterialId & DIG_MATERIAL_MASK;
  const span = size - 2 * pad;

  if (!Number.isInteger(size) || !Number.isInteger(pad) || pad < 1 || span <= 0) {
    throw new RangeError(`invalid padded chunk geometry: size=${size}, pad=${pad}`);
  }
  if (step !== 1 && step !== 2) {
    throw new RangeError(`subsample must be 1 or 2, got ${String(step)}`);
  }
  if (pad < step) {
    throw new RangeError(
      `pad (${pad}) must be >= subsample (${step}) for seamless boundaries; pass a pre-coarsened pad=1 field with subsample=1 instead`,
    );
  }
  if (span % step !== 0) {
    throw new RangeError(`chunk interior span (${span}) must be divisible by subsample (${step})`);
  }
  if (!(voxelSizeM > 0) || !Number.isFinite(voxelSizeM)) {
    throw new RangeError(`voxelSizeM must be finite and positive, got ${voxelSizeM}`);
  }

  const totalSamples = size * size * size;
  if (chunk.sdf.length < totalSamples || chunk.material.length < totalSamples) {
    throw new RangeError(
      `chunk buffers shorter than size^3 (${totalSamples}): sdf=${chunk.sdf.length}, material=${chunk.material.length}`,
    );
  }

  const { sdf, material } = chunk;
  if (!hasZeroCrossing(sdf, totalSamples, sign)) {
    return emptyMesh();
  }

  const spanCells = span / step;
  // Extra leading apron cell (`c = 0`, grid coordinate `pad - step`) supports half-open edges at `pad`.
  const cellDim = spanCells + 1;
  const cellSlice = cellDim * cellDim;
  const cellVertex = scratch.ensureCells(cellDim * cellSlice);
  const rowStride = size;
  const sliceStride = size * size;
  const baseG = pad - step;
  const cellWorldM = voxelSizeM * step;
  const spanWorldM = span * voxelSizeM;
  const untouched = chunk.untouchedFaces ?? 0;
  const heightAt = untouched !== 0 ? chunk.heightAt : undefined;
  const normalAt = heightAt ? chunk.normalAt : undefined;
  const originH = chunk.originH ?? 0;
  const snapScratch = scratch.snapScratch;

  const cornerVal = scratch.cornerVal;
  const cornerMat = scratch.cornerMat;
  const normalScratch = scratch.normalScratch;

  let vertexCount = 0;
  let minS = Number.POSITIVE_INFINITY;
  let minU = Number.POSITIVE_INFINITY;
  let minH = Number.POSITIVE_INFINITY;
  let maxS = Number.NEGATIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  // Pass 1: emit one dual vertex per sign-changing cell strictly from its 8 corners.
  for (let ch = 0; ch < cellDim; ch++) {
    const gh0 = baseG + ch * step;
    const gh1 = gh0 + step;
    const zh0 = gh0 * sliceStride;
    const zh1 = gh1 * sliceStride;
    const cellBaseH = ch * cellSlice;
    const cellH0 = (gh0 - pad) * voxelSizeM;
    const cellH1 = cellH0 + cellWorldM;

    for (let cu = 0; cu < cellDim; cu++) {
      const gu0 = baseG + cu * step;
      const gu1 = gu0 + step;
      const yu0 = gu0 * rowStride;
      const yu1 = gu1 * rowStride;
      const cellBaseHU = cellBaseH + cu * cellDim;

      const snapNegU = (untouched & UNTOUCHED_FACE.negU) !== 0 && cu === 0;
      const snapPosU = (untouched & UNTOUCHED_FACE.posU) !== 0 && cu === spanCells;

      for (let cs = 0; cs < cellDim; cs++) {
        const gs0 = baseG + cs * step;
        const gs1 = gs0 + step;

        const i0 = zh0 + yu0 + gs0;
        const i1 = zh0 + yu0 + gs1;
        const i2 = zh0 + yu1 + gs0;
        const i3 = zh0 + yu1 + gs1;
        const i4 = zh1 + yu0 + gs0;
        const i5 = zh1 + yu0 + gs1;
        const i6 = zh1 + yu1 + gs0;
        const i7 = zh1 + yu1 + gs1;

        const v0 = (sdf[i0] ?? 0) * sign;
        const v1 = (sdf[i1] ?? 0) * sign;
        const v2 = (sdf[i2] ?? 0) * sign;
        const v3 = (sdf[i3] ?? 0) * sign;
        const v4 = (sdf[i4] ?? 0) * sign;
        const v5 = (sdf[i5] ?? 0) * sign;
        const v6 = (sdf[i6] ?? 0) * sign;
        const v7 = (sdf[i7] ?? 0) * sign;

        const mask =
          (v0 >= 0 ? 1 : 0) |
          (v1 >= 0 ? 2 : 0) |
          (v2 >= 0 ? 4 : 0) |
          (v3 >= 0 ? 8 : 0) |
          (v4 >= 0 ? 16 : 0) |
          (v5 >= 0 ? 32 : 0) |
          (v6 >= 0 ? 64 : 0) |
          (v7 >= 0 ? 128 : 0);
        if (mask === 0 || mask === 255) continue;

        cornerVal[0] = v0;
        cornerVal[1] = v1;
        cornerVal[2] = v2;
        cornerVal[3] = v3;
        cornerVal[4] = v4;
        cornerVal[5] = v5;
        cornerVal[6] = v6;
        cornerVal[7] = v7;

        cornerMat[0] = material[i0] ?? 0;
        cornerMat[1] = material[i1] ?? 0;
        cornerMat[2] = material[i2] ?? 0;
        cornerMat[3] = material[i3] ?? 0;
        cornerMat[4] = material[i4] ?? 0;
        cornerMat[5] = material[i5] ?? 0;
        cornerMat[6] = material[i6] ?? 0;
        cornerMat[7] = material[i7] ?? 0;

        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        let crossings = 0;
        for (let e = 0; e < 12; e++) {
          const ea = EDGE_A[e] ?? 0;
          const eb = EDGE_B[e] ?? 0;
          const sa = (mask >> ea) & 1;
          const sb = (mask >> eb) & 1;
          if (sa === sb) continue;
          const va = cornerVal[ea] ?? 0;
          const vb = cornerVal[eb] ?? 0;
          const denom = va - vb;
          const rawT = denom === 0 ? 0.5 : va / denom;
          const t = Number.isFinite(rawT) ? Math.max(0, Math.min(1, rawT)) : 0.5;
          const ax = CORNER_S[ea] ?? 0;
          const ay = CORNER_U[ea] ?? 0;
          const az = CORNER_H[ea] ?? 0;
          sumX += ax + ((CORNER_S[eb] ?? 0) - ax) * t;
          sumY += ay + ((CORNER_U[eb] ?? 0) - ay) * t;
          sumZ += az + ((CORNER_H[eb] ?? 0) - az) * t;
          crossings += 1;
        }
        const invCross = 1 / crossings;
        const fx = sumX * invCross;
        const fy = sumY * invCross;
        const fz = sumZ * invCross;

        let px = (gs0 - pad) * voxelSizeM + fx * cellWorldM;
        let py = (gu0 - pad) * voxelSizeM + fy * cellWorldM;
        let pz = cellH0 + fz * cellWorldM;

        const snapNegS = (untouched & UNTOUCHED_FACE.negS) !== 0 && cs === 0;
        const snapPosS = (untouched & UNTOUCHED_FACE.posS) !== 0 && cs === spanCells;
        const snapped =
          heightAt !== undefined &&
          (snapNegS || snapPosS || snapNegU || snapPosU) &&
          snapBoundaryToHeightField(
            snapNegS,
            snapPosS,
            snapNegU,
            snapPosU,
            cs,
            cu,
            ch,
            cellDim,
            cellWorldM,
            spanWorldM,
            cellH0,
            cellH1,
            v2,
            v3,
            v6,
            v7,
            v1,
            v5,
            px,
            py,
            originH,
            heightAt,
            snapScratch,
          );
        if (snapped) {
          px = snapScratch[0];
          py = snapScratch[1];
          pz = snapScratch[2];
        }

        if (snapped && normalAt) {
          normalAt(px, py, normalScratch);
          const nLen = Math.hypot(normalScratch[0], normalScratch[1], normalScratch[2]);
          if (Number.isFinite(nLen) && nLen > 1e-12) {
            normalScratch[0] /= nLen;
            normalScratch[1] /= nLen;
            normalScratch[2] /= nLen;
          } else {
            writeTrilinearNormal(cornerVal, fx, fy, fz, normalScratch);
          }
        } else {
          writeTrilinearNormal(cornerVal, fx, fy, fz, normalScratch);
        }

        const vid = vertexCount++;
        cellVertex[cellBaseHU + cs] = vid;
        scratch.ensureVertices(vertexCount);
        const po = vid * 3;
        scratch.positions[po] = px;
        scratch.positions[po + 1] = py;
        scratch.positions[po + 2] = pz;
        const no = vid * 4;
        scratch.normals[no] = encodeSnorm8(normalScratch[0]);
        scratch.normals[no + 1] = encodeSnorm8(normalScratch[1]);
        scratch.normals[no + 2] = encodeSnorm8(normalScratch[2]);
        scratch.normals[no + 3] = 0;
        scratch.materials[vid] = pickCellMaterial(cornerVal, cornerMat, foundationId);

        if (px < minS) minS = px;
        if (py < minU) minU = py;
        if (pz < minH) minH = pz;
        if (px > maxS) maxS = px;
        if (py > maxU) maxU = py;
        if (pz > maxH) maxH = pz;
      }
    }
  }

  if (vertexCount === 0) {
    return emptyMesh();
  }

  // Pass 2: emit one oriented quad per owned half-open sign-changing edge `[pad, pad + span)`.
  let indexCount = 0;
  for (let ch = 1; ch <= spanCells; ch++) {
    const gh = baseG + ch * step;
    const zh = gh * sliceStride;
    const zhp = (gh + step) * sliceStride;
    const cH = ch * cellSlice;
    const cHm = (ch - 1) * cellSlice;

    for (let cu = 1; cu <= spanCells; cu++) {
      const gu = baseG + cu * step;
      const yu = gu * rowStride;
      const yup = (gu + step) * rowStride;
      const cU = cu * cellDim;
      const cUm = (cu - 1) * cellDim;

      for (let cs = 1; cs <= spanCells; cs++) {
        const gs = baseG + cs * step;
        const cOriginSolid = (sdf[zh + yu + gs] ?? 0) * sign >= 0;

        // +s edge: shared by the 4 cells at cs across (cu - 1..cu, ch - 1..ch).
        const cPosSSolid = (sdf[zh + yu + (gs + step)] ?? 0) * sign >= 0;
        if (cOriginSolid !== cPosSSolid) {
          indexCount = emitQuad(
            scratch,
            indexCount,
            cellVertex[cHm + cUm + cs] ?? -1,
            cellVertex[cHm + cU + cs] ?? -1,
            cellVertex[cH + cU + cs] ?? -1,
            cellVertex[cH + cUm + cs] ?? -1,
            !cOriginSolid,
          );
        }

        // +u edge: shared by the 4 cells at cu across (cs - 1..cs, ch - 1..ch).
        const cPosUSolid = (sdf[zh + yup + gs] ?? 0) * sign >= 0;
        if (cOriginSolid !== cPosUSolid) {
          indexCount = emitQuad(
            scratch,
            indexCount,
            cellVertex[cHm + cU + (cs - 1)] ?? -1,
            cellVertex[cH + cU + (cs - 1)] ?? -1,
            cellVertex[cH + cU + cs] ?? -1,
            cellVertex[cHm + cU + cs] ?? -1,
            !cOriginSolid,
          );
        }

        // +h edge: shared by the 4 cells at ch across (cs - 1..cs, cu - 1..cu).
        const cPosHSolid = (sdf[zhp + yu + gs] ?? 0) * sign >= 0;
        if (cOriginSolid !== cPosHSolid) {
          indexCount = emitQuad(
            scratch,
            indexCount,
            cellVertex[cH + cUm + (cs - 1)] ?? -1,
            cellVertex[cH + cUm + cs] ?? -1,
            cellVertex[cH + cU + cs] ?? -1,
            cellVertex[cH + cU + (cs - 1)] ?? -1,
            !cOriginSolid,
          );
        }
      }
    }
  }

  if (indexCount === 0) {
    return emptyMesh();
  }

  scratch.bounds.minS = minS;
  scratch.bounds.minU = minU;
  scratch.bounds.minH = minH;
  scratch.bounds.maxS = maxS;
  scratch.bounds.maxU = maxU;
  scratch.bounds.maxH = maxH;

  return {
    positions: scratch.positions.subarray(0, vertexCount * 3),
    normals: scratch.normals.subarray(0, vertexCount * 4),
    materials: scratch.materials.subarray(0, vertexCount),
    indices: scratch.indices.subarray(0, indexCount),
    vertexCount,
    indexCount,
    bounds: scratch.bounds,
  };
}

/**
 * Packs a `DigChunkMesh` into interleaved 20-byte GPU vertices:
 * `[f32 ds, f32 du, f32 dh, i8 nx, i8 ny, i8 nz, i8 0, u8 material, u8 0, u8 0, u8 0]`.
 */
export function packDigVertices(mesh: DigChunkMesh, out?: Uint8Array): Uint8Array {
  const byteLength = mesh.vertexCount * DIG_VERTEX_STRIDE_BYTES;
  const target = out && out.byteLength >= byteLength ? out : new Uint8Array(byteLength);
  const view = new DataView(target.buffer, target.byteOffset, byteLength);
  const { positions, normals, materials, vertexCount } = mesh;
  for (let i = 0; i < vertexCount; i++) {
    const bo = i * DIG_VERTEX_STRIDE_BYTES;
    const po = i * 3;
    const no = i * 4;
    view.setFloat32(bo, positions[po] ?? 0, true);
    view.setFloat32(bo + 4, positions[po + 1] ?? 0, true);
    view.setFloat32(bo + 8, positions[po + 2] ?? 0, true);
    view.setInt8(bo + 12, normals[no] ?? 0);
    view.setInt8(bo + 13, normals[no + 1] ?? 0);
    view.setInt8(bo + 14, normals[no + 2] ?? 0);
    view.setInt8(bo + 15, 0);
    view.setUint8(bo + 16, materials[i] ?? 0);
    view.setUint8(bo + 17, 0);
    view.setUint16(bo + 18, 0, true);
  }
  return target.subarray(0, byteLength);
}
