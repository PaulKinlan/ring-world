// Accelerated exact 0-ULP fine-view water carving for `telescopeView`
// (`packages/worldgen/src/telescope/view.ts`, #6153).
//
// Replaces the blind 16,900-call `carveInSet` loop with exact cell-run & segment bounding-box
// culling: texels outside any river segment bounding box or lake stencil skip `carveInSet`
// completely and evaluate pre-hoisted cell `gullyDepth` + `waterLevelM` sea checks directly,
// preserving strict 0-ULP bit-identical heights and water kinds across coarse provinces, fine
// sublattices, `s = 0` wrap seams, and rim boundaries.
import {
  floorMod,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  WATER_KIND_IDS,
} from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import type { ProvinceCarve } from '../water/carve/prepare.ts';
import { carveTileGridWasm, hasTileCarveWasmRuntime } from '../water/carve/tile-wasm/runtime.ts';
import { type CarveSet, carveInSet } from '../water/carve/valley.ts';
import { interiorRimU } from '../water/fine/sublattice.ts';
import {
  applyGulliesInCellRun,
  buildValidRuns,
  fineGridBlockAt,
  lakeNearEdge,
  markSegmentsForBlock,
  relS,
  scrColC0,
  scrColC1,
  scrColKey,
  scrColLKey,
  scrColRs,
  scrColSw,
  scrColVal,
  scrFgBColC0,
  scrFgBColC1,
  scrFgBColVal,
  scrFgBi,
  scrFgBj,
  scrFgBRowR0,
  scrFgBRowR1,
  scrFgBRowVal,
  scrLColC0,
  scrLColC1,
  scrLColVal,
  scrLRowR0,
  scrLRowR1,
  scrLRowVal,
  scrMask,
  scrRowKey,
  scrRowLKey,
  scrRowR0,
  scrRowR1,
  scrRowRu,
  scrRowUIn,
  scrRowVal,
  scrSubBaseH,
  scrSubColSAbs,
  scrSubOutH,
  scrWasmBorder,
  scrWasmWater,
  scrWaterInfo,
} from './view-carve-mask.ts';
import { isTelescopeWasmAvailable } from './wasm/runtime.ts';

/**
 * Populates `border` & `borderWater` across the `W x W` fine view grid with strict 0-ULP parity
 * vs calling `carveInSet(set, colSAbs[c], rowU[r], border[r*W+c], true, waterInfo)` per texel.
 */
export function carveFineTelescopeBorder(
  ctx: RingContext,
  set: CarveSet,
  W: number,
  colSAbs: Float64Array,
  rowU: Float64Array,
  rowValid: Uint8Array,
  border: Float64Array,
  borderWater: Uint8Array,
): void {
  const waterLevelM = ctx.waterLevelM;
  const total = W * W;
  const fg = set.fineGrid;
  const provinces = set.provinces;
  const np = provinces.length;

  // Initialize default sea / land water kinds and skip carveInSet entirely if no provinces overlap.
  for (let r = 0; r < W; r++) {
    const row = r * W;
    if ((rowValid[r] as number) === 0) {
      borderWater.fill(0, row, row + W);
      continue;
    }
    for (let c = 0; c < W; c++) {
      const idx = row + c;
      borderWater[idx] = (border[idx] as number) < waterLevelM ? WATER_KIND_IDS.sea : 0;
    }
  }

  if (np === 0 && !fg) return;

  const C = ctx.spec.circumferenceM;
  scrMask.fill(0, 0, total);

  if (fg !== null) {
    if (fg.cols > 0 && fg.rows > 0) {
      for (let c = 0; c < W; c++) {
        const sAbs = colSAbs[c] as number;
        scrColSw[c] = sAbs >= 0 && sAbs < C ? sAbs : floorMod(sAbs, C);
      }

      // Phase 1: mark segments and 2x2 cross-block lake cells in scrMask (`1`).
      if (fg.hasSegments) {
        const blocks = fg.blocks;
        const nBlocks = fg.rows * fg.cols;
        for (let bIdx = 0; bIdx < nBlocks; bIdx++) {
          const p = blocks[bIdx];
          if (p && p.count > 0) markSegmentsForBlock(p, W, C, scrColSw, rowU, rowValid);
        }
      }
      if (fg.hasLakes) {
        const cellM = fg.cellM;
        const subDiv = fg.subDiv;
        const cellsAround = fg.blocksAround * subDiv;
        for (let c = 0; c < W; c++) {
          scrColLKey[c] = Math.floor((scrColSw[c] as number) / cellM - 0.5);
        }
        for (let r = 0; r < W; r++) {
          scrRowLKey[r] =
            (rowValid[r] as number) !== 0 ? Math.floor((rowU[r] as number) / cellM - 0.5) : -999999;
        }
        const nColL = buildValidRuns(
          scrColLKey,
          W,
          -1_000_000,
          1_000_000_000,
          null,
          scrLColVal,
          scrLColC0,
          scrLColC1,
        );
        const nRowL = buildValidRuns(
          scrRowLKey,
          W,
          -1_000_000,
          1_000_000_000,
          rowValid,
          scrLRowVal,
          scrLRowR0,
          scrLRowR1,
        );
        for (let lr = 0; lr < nRowL; lr++) {
          const gj0 = scrLRowVal[lr] as number;
          const r0 = scrLRowR0[lr] as number;
          const r1 = scrLRowR1[lr] as number;
          for (let lc = 0; lc < nColL; lc++) {
            const gi0 = scrLColVal[lc] as number;
            const c0 = scrLColC0[lc] as number;
            const c1 = scrLColC1[lc] as number;
            const bi0 = Math.floor(gi0 / subDiv);
            const bj0 = Math.floor(gj0 / subDiv);
            const li0 = gi0 - bi0 * subDiv;
            const lj0 = gj0 - bj0 * subDiv;
            let anyLake = false;
            if (gi0 >= 0 && gi0 + 1 < cellsAround && li0 < subDiv - 1 && lj0 < subDiv - 1) {
              const p = fineGridBlockAt(fg, bi0, bj0);
              if (p && p.lakeLevel.length > 0 && (p.lakeNear[lj0 * p.nx + li0] as number) !== 0) {
                const row0 = lj0 * p.nx + li0;
                const row1 = row0 + p.nx;
                anyLake =
                  p.lakeIndex[row0] !== 0xffff ||
                  p.lakeIndex[row0 + 1] !== 0xffff ||
                  p.lakeIndex[row1] !== 0xffff ||
                  p.lakeIndex[row1 + 1] !== 0xffff;
              }
            } else {
              for (let corner = 0; corner < 4; corner++) {
                const giRaw = gi0 + (corner & 1);
                const gi = giRaw >= 0 && giRaw < cellsAround ? giRaw : floorMod(giRaw, cellsAround);
                const gj = gj0 + (corner >> 1);
                const bi = Math.floor(gi / subDiv);
                const bj = Math.floor(gj / subDiv);
                const p = fineGridBlockAt(fg, bi, bj);
                if (!p || p.lakeLevel.length === 0) continue;
                const lid = p.lakeIndex[(gj - bj * subDiv) * p.nx + (gi - bi * subDiv)] as number;
                if (lid !== 0xffff) {
                  anyLake = true;
                  break;
                }
              }
            }
            if (anyLake) {
              for (let r = r0; r <= r1; r++) scrMask.fill(1, r * W + c0, r * W + c1 + 1);
            }
          }
        }
      }

      // Phase 2: apply gullies on non-segment/non-lake texels grouped by fine block + cell.
      const blockM = fg.blockM;
      const halfW = ctx.halfWidthM;
      for (let c = 0; c < W; c++) scrFgBi[c] = Math.floor((scrColSw[c] as number) / blockM);
      for (let r = 0; r < W; r++) {
        if ((rowValid[r] as number) !== 0) {
          const uIn = interiorRimU(rowU[r] as number, halfW);
          scrRowUIn[r] = uIn;
          scrFgBj[r] = Math.floor(uIn / blockM);
        } else {
          scrFgBj[r] = -999999;
        }
      }
      const nBCol = buildValidRuns(
        scrFgBi,
        W,
        -1_000_000,
        1_000_000_000,
        null,
        scrFgBColVal,
        scrFgBColC0,
        scrFgBColC1,
      );
      const nBRow = buildValidRuns(
        scrFgBj,
        W,
        -1_000_000,
        1_000_000_000,
        rowValid,
        scrFgBRowVal,
        scrFgBRowR0,
        scrFgBRowR1,
      );
      for (let br = 0; br < nBRow; br++) {
        const bj = scrFgBRowVal[br] as number;
        const br0 = scrFgBRowR0[br] as number;
        const br1 = scrFgBRowR1[br] as number;
        for (let bc = 0; bc < nBCol; bc++) {
          const bi = scrFgBColVal[bc] as number;
          const bc0 = scrFgBColC0[bc] as number;
          const bc1 = scrFgBColC1[bc] as number;
          const p = fineGridBlockAt(fg, bi, bj);
          if (!p) continue;
          const cM = p.cellM;
          for (let c = bc0; c <= bc1; c++) {
            const rs = relS(p, scrColSw[c] as number, C);
            scrColRs[c] = rs;
            scrColKey[c] = Math.floor(rs / cM);
          }
          for (let r = br0; r <= br1; r++) {
            const ru = (scrRowUIn[r] as number) - p.originU;
            scrRowRu[r] = ru;
            scrRowKey[r] = Math.floor(ru / cM);
          }
          const nCi = buildValidRuns(
            scrColKey.subarray(bc0, bc1 + 1),
            bc1 - bc0 + 1,
            0,
            p.nx - 1,
            null,
            scrColVal,
            scrColC0,
            scrColC1,
          );
          const nCj = buildValidRuns(
            scrRowKey.subarray(br0, br1 + 1),
            br1 - br0 + 1,
            0,
            p.ny - 1,
            null,
            scrRowVal,
            scrRowR0,
            scrRowR1,
          );
          for (let jr = 0; jr < nCj; jr++) {
            const cj = scrRowVal[jr] as number;
            const rr0 = br0 + (scrRowR0[jr] as number);
            const rr1 = br0 + (scrRowR1[jr] as number);
            const rowOff = cj * p.nx;
            for (let ic = 0; ic < nCi; ic++) {
              const ci = scrColVal[ic] as number;
              const cell = rowOff + ci;
              const dir = p.gullyDir[cell] as number;
              if (dir === 255) continue;
              applyGulliesInCellRun(
                p,
                cell,
                dir,
                ci,
                cj,
                bc0 + (scrColC0[ic] as number),
                bc0 + (scrColC1[ic] as number),
                rr0,
                rr1,
                W,
                waterLevelM,
                false,
                border,
                borderWater,
              );
            }
          }
        }
      }
    }
  } else {
    // Coarse provinces: Phase 1 marks all segments & lakes before Phase 2 evaluates gullies.
    for (let pi = 0; pi < np; pi++) {
      const p = provinces[pi] as ProvinceCarve;
      if (p.count > 0) markSegmentsForBlock(p, W, C, colSAbs, rowU, rowValid);
      if (p.lakeLevel.length > 0) {
        const cM = p.cellM;
        for (let c = 0; c < W; c++) {
          const rs = relS(p, colSAbs[c] as number, C);
          scrColLKey[c] = Math.floor(rs / cM - 0.5);
        }
        for (let r = 0; r < W; r++) {
          scrRowLKey[r] =
            (rowValid[r] as number) !== 0
              ? Math.floor(((rowU[r] as number) - p.originU) / cM - 0.5)
              : -999999;
        }
        const nColL = buildValidRuns(
          scrColLKey,
          W,
          -1,
          p.nx - 1,
          null,
          scrLColVal,
          scrLColC0,
          scrLColC1,
        );
        const nRowL = buildValidRuns(
          scrRowLKey,
          W,
          -1,
          p.ny - 1,
          rowValid,
          scrLRowVal,
          scrLRowR0,
          scrLRowR1,
        );
        for (let lr = 0; lr < nRowL; lr++) {
          const j0 = scrLRowVal[lr] as number;
          const r0 = scrLRowR0[lr] as number;
          const r1 = scrLRowR1[lr] as number;
          for (let lc = 0; lc < nColL; lc++) {
            const i0 = scrLColVal[lc] as number;
            const near =
              i0 >= 0 && j0 >= 0 ? (p.lakeNear[j0 * p.nx + i0] as number) : lakeNearEdge(p, i0, j0);
            if (near === 0) continue;
            const c0 = scrLColC0[lc] as number;
            const c1 = scrLColC1[lc] as number;
            for (let r = r0; r <= r1; r++) scrMask.fill(1, r * W + c0, r * W + c1 + 1);
          }
        }
      }
    }

    const multiProv = np > 1;
    for (let pi = 0; pi < np; pi++) {
      const p = provinces[pi] as ProvinceCarve;
      const cM = p.cellM;
      for (let c = 0; c < W; c++) {
        const rs = relS(p, colSAbs[c] as number, C);
        scrColRs[c] = rs;
        scrColKey[c] = Math.floor(rs / cM);
      }
      for (let r = 0; r < W; r++) {
        if ((rowValid[r] as number) === 0) {
          scrRowKey[r] = -1;
          continue;
        }
        const ru = (rowU[r] as number) - p.originU;
        scrRowRu[r] = ru;
        scrRowKey[r] = Math.floor(ru / cM);
      }
      const nCi = buildValidRuns(scrColKey, W, 0, p.nx - 1, null, scrColVal, scrColC0, scrColC1);
      const nCj = buildValidRuns(
        scrRowKey,
        W,
        0,
        p.ny - 1,
        rowValid,
        scrRowVal,
        scrRowR0,
        scrRowR1,
      );
      for (let jr = 0; jr < nCj; jr++) {
        const cj = scrRowVal[jr] as number;
        const rr0 = scrRowR0[jr] as number;
        const rr1 = scrRowR1[jr] as number;
        const rowOff = cj * p.nx;
        for (let ic = 0; ic < nCi; ic++) {
          const ci = scrColVal[ic] as number;
          const cell = rowOff + ci;
          const dir = p.gullyDir[cell] as number;
          if (dir === 255) continue;
          applyGulliesInCellRun(
            p,
            cell,
            dir,
            ci,
            cj,
            scrColC0[ic] as number,
            scrColC1[ic] as number,
            rr0,
            rr1,
            W,
            waterLevelM,
            multiProv,
            border,
            borderWater,
          );
        }
      }
    }
  }

  // Phase 3: run exact `carveInSet` only on texels overlapping segment boxes or lakes (`scrMask === 1`).
  for (let r = 0; r < W; r++) {
    if ((rowValid[r] as number) === 0) continue;
    const row = r * W;
    const uc = rowU[r] as number;
    for (let c = 0; c < W; c++) {
      const idx = row + c;
      if ((scrMask[idx] as number) !== 1) continue;
      border[idx] = carveInSet(
        set,
        colSAbs[c] as number,
        uc,
        border[idx] as number,
        true,
        scrWaterInfo,
      );
      borderWater[idx] = scrWaterInfo.kind;
    }
  }
}

const WASM_FINE_W = 2 * TILE_MATERIAL_SAMPLES; // 130

function fillDefaultBorderWater(
  W: number,
  waterLevelM: number,
  rowValid: Uint8Array,
  border: Float64Array,
  borderWater: Uint8Array,
): void {
  for (let r = 0; r < W; r++) {
    const row = r * W;
    if ((rowValid[r] as number) === 0) {
      borderWater.fill(0, row, row + W);
      continue;
    }
    for (let c = 0; c < W; c++) {
      const idx = row + c;
      borderWater[idx] = (border[idx] as number) < waterLevelM ? WATER_KIND_IDS.sea : 0;
    }
  }
}

/**
 * Batch-carves the `130 x 130` fine telescope border (`W = 130`) across a `2 x 2` grid of
 * `67 x 67` sub-tiles via `carveTileGridWasm` (`0` new WASM bytes) when WASM is enabled and all
 * rows lie inside `[-halfWidthM, +halfWidthM]` without rim clamping.
 *
 * When the WASM path runs, writes `f32`-precision carved heights into `scrWasmBorder` and water
 * kinds into `scrWasmWater` while leaving `border` untouched (preserving uncarved `f64` base
 * heights) and returns `true`; otherwise runs `carveFineTelescopeBorder` in-place on `border` /
 * `borderWater` and returns `false`.
 */
export function carveFineTelescopeBorderWasm(
  ctx: RingContext,
  set: CarveSet,
  W: number,
  s0: number,
  u0: number,
  step: number,
  colSAbs: Float64Array,
  rowU: Float64Array,
  rowValid: Uint8Array,
  border: Float64Array,
  borderWater: Uint8Array,
): boolean {
  const fg = set.fineGrid;
  if (set.provinces.length === 0 && !fg) {
    fillDefaultBorderWater(W, ctx.waterLevelM, rowValid, border, borderWater);
    return false;
  }

  if (
    W !== WASM_FINE_W ||
    !isTelescopeWasmAvailable() ||
    !hasTileCarveWasmRuntime() ||
    (fg !== null && fg.blocksAround < 3) ||
    u0 - step < -ctx.halfWidthM ||
    u0 + (W - 2) * step > ctx.halfWidthM
  ) {
    carveFineTelescopeBorder(ctx, set, W, colSAbs, rowU, rowValid, border, borderWater);
    return false;
  }

  const C = ctx.spec.circumferenceM;
  const subColSAbs = scrSubColSAbs;
  const subBaseH = scrSubBaseH;
  const subOutH = scrSubOutH;
  const outBorder = scrWasmBorder;
  const outWater = scrWasmWater;

  for (let qy = 0; qy < 2; qy++) {
    const rInt0 = qy * TILE_MATERIAL_SAMPLES;
    const baseTuVert = u0 / step + (rInt0 - 1);
    for (let qx = 0; qx < 2; qx++) {
      const cInt0 = qx * TILE_MATERIAL_SAMPLES;
      for (let tc = 0; tc < TILE_HEIGHT_SAMPLES; tc++) {
        const srcC = cInt0 + tc - 1;
        subColSAbs[tc] =
          srcC >= 0 && srcC < W ? (colSAbs[srcC] as number) : floorMod(s0 + (srcC - 1) * step, C);
      }

      subBaseH.fill(0);
      const cFrom = cInt0 === 0 ? 0 : cInt0 - 1;
      const cTo = cInt0 === 0 ? TILE_HEIGHT_SAMPLES - 1 : WASM_FINE_W;
      const dstCol0 = cInt0 === 0 ? 1 : 0;
      for (let tr = 0; tr < TILE_HEIGHT_SAMPLES; tr++) {
        const srcR = rInt0 + tr - 1;
        if (srcR >= 0 && srcR < W) {
          subBaseH.set(
            border.subarray(srcR * W + cFrom, srcR * W + cTo),
            tr * TILE_HEIGHT_SAMPLES + dstCol0,
          );
        }
      }

      const res = carveTileGridWasm(
        ctx,
        set,
        subColSAbs,
        baseTuVert,
        step,
        subBaseH,
        true,
        subOutH,
      );
      if (res === null) {
        carveFineTelescopeBorder(ctx, set, W, colSAbs, rowU, rowValid, border, borderWater);
        return false;
      }

      const kinds = res.waterKind;
      for (let vy = 0; vy < TILE_MATERIAL_SAMPLES; vy++) {
        const dstOff = (rInt0 + vy) * W + cInt0;
        const hOff = (vy + 1) * TILE_HEIGHT_SAMPLES + 1;
        outBorder.set(subOutH.subarray(hOff, hOff + TILE_MATERIAL_SAMPLES), dstOff);
        if (kinds) {
          const mOff = vy * TILE_MATERIAL_SAMPLES;
          outWater.set(kinds.subarray(mOff, mOff + TILE_MATERIAL_SAMPLES), dstOff);
        } else {
          outWater.fill(0, dstOff, dstOff + TILE_MATERIAL_SAMPLES);
        }
      }
    }
  }

  return true;
}
