// Synchronous WASM runtime & batch 67x67 tile-carve orchestrator (0-ULP parity vs carveInSet + gullyDepth).
import { floorMod, TILE_HEIGHT_SAMPLES } from '@arcward/core';
import type { RingContext } from '../../../context/ring-context.ts';
import { interiorRimU } from '../../fine/sublattice.ts';
import type { ProvinceCarve } from '../prepare.ts';
import type { CarveSet } from '../valley.ts';
import { finalizeTileCarveResult } from './runtime-finalize.ts';
import { applyCoarseGullies, applyFineGullies } from './runtime-gullies.ts';
import { applyCoarseProvinceLakes, applyFineLakes } from './runtime-lakes.ts';
import { scrColSw, scrRowU, scrRowUIn } from './runtime-scratch.ts';
import { runBlockSegments } from './runtime-segments.ts';
import { type CarveTileResult, getTileCarveWasmRuntime, HEIGHT_COUNT } from './runtime-wasm.ts';

export {
  type CarveTileResult,
  disposeTileCarveWasmInstances,
  getTileCarveWasmMemoryBytesForTest,
  getTileGullyLakeKernelWasmBytes,
  getTileSegKernelWasmBytes,
  hasTileCarveWasmRuntime,
  setForceTileCarveTsFallback,
} from './runtime-wasm.ts';

/**
 * Batch-carve a full 67x67 tile grid in WebAssembly with strict 0-ULP parity vs `carveInSet`.
 * Returns `null` if Wasm is unavailable or inputs fall outside fast-path preconditions so the
 * caller transparently runs its pure-TS `carveInSet` loop.
 */
export function carveTileGridWasm(
  ctx: RingContext,
  tileSet: CarveSet,
  colSAbs: Float64Array,
  baseTuVert: number,
  step: number,
  baseH: Float64Array,
  gullies: boolean,
  outHeights: Float32Array,
): CarveTileResult | null {
  const rt = getTileCarveWasmRuntime();
  if (rt === null) return null;
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !ctx.spec ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(ctx.waterLevelM) ||
    !Number.isFinite(ctx.halfWidthM) ||
    ctx.halfWidthM <= 0 ||
    !tileSet ||
    tileSet.ctx !== ctx ||
    !Number.isFinite(step) ||
    step <= 0 ||
    !Number.isFinite(baseTuVert) ||
    baseH.length < HEIGHT_COUNT ||
    colSAbs.length < TILE_HEIGHT_SAMPLES ||
    outHeights.length < HEIGHT_COUNT
  ) {
    return null;
  }

  const C = ctx.spec.circumferenceM;
  const fg = tileSet.fineGrid;
  if (fg !== null && fg.blocksAround < 3) {
    // Tiny synthetic test rings where fine block halo wraps onto itself use TS fallback.
    return null;
  }

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sAbs = colSAbs[col] as number;
    if (!Number.isFinite(sAbs)) return null;
    scrColSw[col] = sAbs >= 0 && sAbs < C ? sAbs : floorMod(sAbs, C);
  }
  const halfW = ctx.halfWidthM;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const u = (baseTuVert + (row - 1)) * step;
    if (!Number.isFinite(u)) return null;
    scrRowU[row] = u;
    if (gullies && fg !== null) {
      scrRowUIn[row] = interiorRimU(u, halfW);
    }
  }

  // Copy raw base heights into gully-lake WASM linear memory (35.9 KiB).
  rt.glBaseH.set(baseH.length === HEIGHT_COUNT ? baseH : baseH.subarray(0, HEIGHT_COUNT));

  // ---- Stage 1: Gullies (L0..L2 only) ----
  const provinces = tileSet.provinces;
  const np = provinces.length;
  if (gullies) {
    if (fg !== null && fg.cols > 0 && fg.rows > 0) {
      applyFineGullies(rt, fg, C);
    } else if (fg === null && np > 0) {
      applyCoarseGullies(rt, provinces, colSAbs, C);
    }
  }

  // ---- Stage 2 & 3: Lazy Segment & Lake Carving ----
  let segInited = false;
  const ensureSegInit = (): void => {
    if (!segInited) {
      rt.segBaseH.set(rt.glBaseH);
      rt.segExports.resetCarveBuffers();
      segInited = true;
    }
  };

  if (fg !== null) {
    if (fg.cols > 0 && fg.rows > 0 && (fg.hasSegments || fg.hasLakes)) {
      if (fg.hasSegments) {
        const blocks = fg.blocks;
        const totalBlocks = fg.rows * fg.cols;
        for (let bIdx = 0; bIdx < totalBlocks; bIdx++) {
          const p = blocks[bIdx];
          if (!p || p.count === 0) continue;
          runBlockSegments(rt, p, step, C, colSAbs, true, ensureSegInit);
        }
      }
      if (fg.hasLakes) {
        applyFineLakes(rt, fg, ctx.provinceSeed, C, ensureSegInit);
      }
    }
  } else {
    // Coarse provinces: preserve exact per-province `(segments, lakes)` order (`valley.ts`).
    for (let pi = 0; pi < np; pi++) {
      const p = provinces[pi] as ProvinceCarve;
      if (p.count > 0) {
        runBlockSegments(rt, p, step, C, colSAbs, false, ensureSegInit);
      }
      if (p.lakeLevel.length > 0) {
        applyCoarseProvinceLakes(rt, p, colSAbs, C, ensureSegInit);
      }
    }
  }

  // ---- Stage 4: Finalize ----
  return finalizeTileCarveResult(
    rt,
    segInited,
    ctx.waterLevelM,
    outHeights,
    tileSet,
    colSAbs,
    baseH,
    gullies,
  );
}
