// Stage-4 WASM output extraction, 3+ contributor overflow tie-breaker, and idle timer refresh.
import {
  quantiseWaterFlow,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  WATER_KIND_IDS,
} from '@arcward/core';
import { type CarveSet, carveInSet } from '../valley.ts';
import { scrOverflowInfo, scrRowU } from './runtime-scratch.ts';
import {
  type CarveTileResult,
  HEIGHT_COUNT,
  MATERIAL_COUNT,
  type TileCarveWasmRuntime,
  touchTileCarveWasmIdle,
} from './runtime-wasm.ts';

function copyWaterArrays(
  srcSurf: Float32Array,
  srcFlow: Int8Array,
  srcKind: Uint8Array,
): { waterSurface: Float32Array; waterFlow: Int8Array; waterKind: Uint8Array } {
  const waterSurface = new Float32Array(MATERIAL_COUNT);
  const waterFlow = new Int8Array(MATERIAL_COUNT * 2);
  const waterKind = new Uint8Array(MATERIAL_COUNT);
  waterSurface.set(srcSurf);
  waterFlow.set(srcFlow);
  waterKind.set(srcKind);
  return { waterSurface, waterFlow, waterKind };
}

export function finalizeTileCarveResult(
  rt: TileCarveWasmRuntime,
  segInited: boolean,
  waterLevelM: number,
  outHeights: Float32Array,
  tileSet: CarveSet,
  colSAbs: Float64Array,
  baseH: Float64Array,
  gullies: boolean,
): CarveTileResult {
  if (!segInited) {
    const anyWater = rt.glExports.finalizeSimple(waterLevelM) !== 0;
    outHeights.set(rt.glOutHeights);
    const minH = rt.glSummaryF64[0] as number;
    const maxH = rt.glSummaryF64[1] as number;
    let waterSurface: Float32Array | undefined;
    let waterFlow: Int8Array | undefined;
    let waterKind: Uint8Array | undefined;
    if (anyWater) {
      ({ waterSurface, waterFlow, waterKind } = copyWaterArrays(
        rt.glOutWaterSurf,
        rt.glOutWaterFlow,
        rt.glOutWaterKind,
      ));
    }
    touchTileCarveWasmIdle();
    return { minH, maxH, anyWater, waterSurface, waterFlow, waterKind };
  }

  const packed = rt.segExports.finalizeFull(waterLevelM);
  let anyWater = (packed & 1) !== 0;
  const ovCount = packed >>> 1;
  outHeights.set(rt.segOutHeights);
  let minH = rt.segSummaryF64[0] as number;
  let maxH = rt.segSummaryF64[1] as number;

  let waterSurface: Float32Array | undefined;
  let waterFlow: Int8Array | undefined;
  let waterKind: Uint8Array | undefined;
  if (anyWater) {
    ({ waterSurface, waterFlow, waterKind } = copyWaterArrays(
      rt.segOutWaterSurf,
      rt.segOutWaterFlow,
      rt.segOutWaterKind,
    ));
  }

  // Exact 0-ULP tie-breaker for the rare pixels hit by 3+ overlapping contributors with raise > 0.
  if (ovCount > 0) {
    for (let oi = 0; oi < ovCount; oi++) {
      const idx = rt.segOverflowList[oi] as number;
      const row = (idx / TILE_HEIGHT_SAMPLES) | 0;
      const col = idx - row * TILE_HEIGHT_SAMPLES;
      const interior =
        row >= 1 && row <= TILE_MATERIAL_SAMPLES && col >= 1 && col <= TILE_MATERIAL_SAMPLES;
      const h = carveInSet(
        tileSet,
        colSAbs[col] as number,
        scrRowU[row] as number,
        baseH[idx] as number,
        gullies,
        interior ? scrOverflowInfo : null,
      );
      outHeights[idx] = Math.fround(h);
      if (interior) {
        const m = (row - 1) * TILE_MATERIAL_SAMPLES + (col - 1);
        if (scrOverflowInfo.kind !== WATER_KIND_IDS.none) {
          if (!waterSurface || !waterFlow || !waterKind) {
            waterSurface = new Float32Array(MATERIAL_COUNT);
            waterSurface.fill(Number.NaN);
            waterFlow = new Int8Array(MATERIAL_COUNT * 2);
            waterKind = new Uint8Array(MATERIAL_COUNT);
          }
          waterKind[m] = scrOverflowInfo.kind;
          waterSurface[m] = scrOverflowInfo.surfaceM;
          waterFlow[2 * m] =
            scrOverflowInfo.flowS !== 0 ? quantiseWaterFlow(scrOverflowInfo.flowS) : 0;
          waterFlow[2 * m + 1] =
            scrOverflowInfo.flowU !== 0 ? quantiseWaterFlow(scrOverflowInfo.flowU) : 0;
          anyWater = true;
        } else if (waterSurface && waterFlow && waterKind) {
          waterKind[m] = WATER_KIND_IDS.none;
          waterSurface[m] = Number.NaN;
          waterFlow[2 * m] = 0;
          waterFlow[2 * m + 1] = 0;
        }
      }
    }
    minH = Number.POSITIVE_INFINITY;
    maxH = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < HEIGHT_COUNT; i++) {
      const hf = outHeights[i] as number;
      if (hf < minH) minH = hf;
      if (hf > maxH) maxH = hf;
    }
    if (anyWater && waterKind) {
      anyWater = false;
      for (let m = 0; m < MATERIAL_COUNT; m++) {
        if ((waterKind[m] as number) !== WATER_KIND_IDS.none) {
          anyWater = true;
          break;
        }
      }
      if (!anyWater) {
        waterSurface = undefined;
        waterFlow = undefined;
        waterKind = undefined;
      }
    }
  }

  touchTileCarveWasmIdle();
  return { minH, maxH, anyWater, waterSurface, waterFlow, waterKind };
}
