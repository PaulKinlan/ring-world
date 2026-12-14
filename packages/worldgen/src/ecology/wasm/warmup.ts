// Zero-copy single-band WASM warmup runner for `createEcologyGrid` (#6124).
import { ECOLOGY_MAX_SPECIES } from '../layout.ts';
import { type EcologyWasmGridView, getWarmupKernelBridge } from './runtime.ts';

const MEM_BASE_DYNAMIC = 4096;
const MAX_WASM_BYTES = 32 * 1024 * 1024;
const MAX_WASM_LINKS = 256;
const TARGET_BAND_CELLS = 2048;

const FLAG_TEMP_SHIFT = 1;
const FLAG_WET_SHIFT = 2;
const FLAG_RUN_BIOLOGY = 4;
const FLAG_GROWTH_ACTIVE = 8;
const FLAG_INTAKE_ACTIVE = 16;
const FLAG_MORTALITY_ACTIVE = 32;
const FLAG_HAS_RECYCLERS = 64;
const SEASON_TEMP_SATURATE = 1_000_000_000;

function align8(n: number): number {
  return (n + 7) & ~7;
}

function clampSeasonDeltaI32(delta: number): number {
  if (delta > SEASON_TEMP_SATURATE) return SEASON_TEMP_SATURATE;
  if (delta < -SEASON_TEMP_SATURATE) return -SEASON_TEMP_SATURATE;
  return delta | 0;
}

/**
 * Executes `warmupSteps` full-grid ecology steps in-place inside `ecology-step-kernel.wasm`
 * when the whole grid fits in a single kernel band (`cols * rows <= TARGET_BAND_CELLS`),
 * avoiding `2 * (warmupSteps - 1)` JS<->WASM marshaling copies while maintaining 0-ULP parity.
 */
export function warmupEcologyGridWasm(
  grid: EcologyWasmGridView & { current: Uint16Array; next: Uint16Array },
  warmupSteps: number,
  damageRecovery: number,
  evalForcing: (stepIndex: number) => {
    readonly tempDeltaC: number;
    readonly wetnessScaleQ16: number;
    readonly growthScaleQ16: number;
  },
  scaleQ16: (a: number, scale: number) => number,
): boolean {
  const { cols, rows, speciesCount } = grid.layout;
  const totalCells = cols * rows;
  if (
    warmupSteps <= 0 ||
    totalCells > TARGET_BAND_CELLS ||
    !Number.isSafeInteger(cols) ||
    cols <= 0 ||
    !Number.isSafeInteger(rows) ||
    rows <= 0 ||
    !Number.isSafeInteger(speciesCount) ||
    speciesCount <= 0 ||
    speciesCount > ECOLOGY_MAX_SPECIES
  ) {
    return false;
  }

  const fw = grid.foodWeb as EcologyWasmGridView['foodWeb'] & {
    readonly growthRateQ16: Uint16Array;
    readonly mortalityRateQ16: Uint16Array;
    readonly migrationRateQ16: Uint16Array;
    readonly linkIntakeQ16: Uint16Array;
  };
  const linkCount = fw.linkConsumer.length;
  const totalSlots = totalCells * speciesCount;
  if (
    linkCount > MAX_WASM_LINKS ||
    grid.current.length < totalSlots ||
    grid.next.length < totalSlots ||
    grid.suitabilityQ16.length < totalSlots ||
    grid.baseTempC.length < totalCells ||
    grid.damageQ16.length < totalCells
  ) {
    return false;
  }

  const bridge = getWarmupKernelBridge();
  if (bridge === null) return false;
  const { rt, refresh } = bridge;

  const colSpStride = rows * speciesCount;
  const haloCols = cols + 2;
  const curPtr = MEM_BASE_DYNAMIC;
  const suitPtr = align8(curPtr + haloCols * colSpStride * 2);
  const tempPtr = align8(suitPtr + haloCols * colSpStride * 2);
  const nextPtr = align8(tempPtr + haloCols * rows * 2);
  const dmgPtr = align8(nextPtr + cols * colSpStride * 2);
  const colSuitPtr = align8(dmgPtr + cols * rows * 2);
  const totalBytes = colSuitPtr + 3 * colSpStride * 2 + 64;
  if (totalBytes > MAX_WASM_BYTES) return false;

  if (totalBytes > rt.buffer.byteLength) {
    const pagesNeeded = Math.ceil((totalBytes - rt.buffer.byteLength) / 65_536);
    try {
      rt.exports.mem.grow(pagesNeeded);
    } catch {
      return false;
    }
    if (!refresh()) return false;
  }

  rt.roleIds.set(fw.roleIds.subarray(0, speciesCount));
  rt.optTemp.set(grid.optTempTenths.subarray(0, speciesCount));
  rt.invTol.set(grid.invTempTolQ16.subarray(0, speciesCount));
  rt.carrying.set(fw.carryingScaleQ16.subarray(0, speciesCount));
  rt.migRate.set(fw.migrationRateQ16.subarray(0, speciesCount));
  rt.baseMort.set(fw.mortalityRateQ16.subarray(0, speciesCount));

  let hasRecyclers = false;
  for (let sp = 0; sp < speciesCount; sp++) {
    const r = fw.roleIds[sp] ?? 0;
    if (r === 4 || r === 6) hasRecyclers = true;
  }
  if (linkCount > 0) {
    rt.linkCons.set(fw.linkConsumer.subarray(0, linkCount));
    rt.linkRes.set(fw.linkResource.subarray(0, linkCount));
    rt.linkIntake.set(fw.linkIntakeQ16.subarray(0, linkCount));
    rt.linkEff.set(fw.linkEfficiencyQ16.subarray(0, linkCount));
  }

  const { u16, i16 } = rt;
  const curWord = curPtr >>> 1;
  const suitWord = suitPtr >>> 1;
  const tempWord = tempPtr >>> 1;
  const nextWord = nextPtr >>> 1;
  const dmgWord = dmgPtr >>> 1;
  const {
    current: curArr,
    next: nextArr,
    suitabilityQ16: suitArr,
    baseTempC: tempArr,
    damageQ16: damageArr,
  } = grid;
  const westSlotOff = (cols - 1) * colSpStride;
  const westRowOff = (cols - 1) * rows;

  u16.set(curArr.subarray(westSlotOff, westSlotOff + colSpStride), curWord);
  u16.set(curArr.subarray(0, totalSlots), curWord + colSpStride);
  u16.set(curArr.subarray(0, colSpStride), curWord + colSpStride + totalSlots);

  u16.set(suitArr.subarray(westSlotOff, westSlotOff + colSpStride), suitWord);
  u16.set(suitArr.subarray(0, totalSlots), suitWord + colSpStride);
  u16.set(suitArr.subarray(0, colSpStride), suitWord + colSpStride + totalSlots);

  i16.set(tempArr.subarray(westRowOff, westRowOff + rows), tempWord);
  i16.set(tempArr.subarray(0, totalCells), tempWord + rows);
  i16.set(tempArr.subarray(0, rows), tempWord + rows + totalCells);
  u16.set(damageArr.subarray(0, totalCells), dmgWord);

  const stepBandFn = rt.exports.stepEcologyBand;
  const baseFlags =
    FLAG_RUN_BIOLOGY |
    FLAG_GROWTH_ACTIVE |
    FLAG_INTAKE_ACTIVE |
    FLAG_MORTALITY_ACTIVE |
    (hasRecyclers ? FLAG_HAS_RECYCLERS : 0);

  let prevGrowthScale = -1;
  for (let w = 0; w < warmupSteps; w++) {
    const forcing = evalForcing(w);
    if (forcing.growthScaleQ16 !== prevGrowthScale) {
      for (let sp = 0; sp < speciesCount; sp++) {
        rt.effGrowth[sp] = scaleQ16(fw.growthRateQ16[sp] ?? 0, forcing.growthScaleQ16);
      }
      prevGrowthScale = forcing.growthScaleQ16;
    }

    const tempDelta = forcing.tempDeltaC;
    const wetScale = forcing.wetnessScaleQ16;
    const hasTempShift = tempDelta !== 0;
    const hasWetShift = wetScale !== 65_536;
    const flags =
      baseFlags | (hasTempShift ? FLAG_TEMP_SHIFT : 0) | (hasWetShift ? FLAG_WET_SHIFT : 0);

    try {
      stepBandFn(
        cols,
        rows,
        speciesCount,
        linkCount,
        curPtr,
        suitPtr,
        tempPtr,
        nextPtr,
        dmgPtr,
        colSuitPtr,
        hasTempShift ? clampSeasonDeltaI32(tempDelta) : 0,
        49_152 + (wetScale >>> 2),
        damageRecovery,
        flags,
      );
    } catch {
      return false;
    }

    if (w + 1 < warmupSteps) {
      u16.copyWithin(curWord, nextWord + westSlotOff, nextWord + totalSlots);
      u16.copyWithin(curWord + colSpStride, nextWord, nextWord + totalSlots);
      u16.copyWithin(curWord + colSpStride + totalSlots, nextWord, nextWord + colSpStride);
    }
  }

  curArr.set(u16.subarray(nextWord, nextWord + totalSlots));
  nextArr.set(u16.subarray(curWord + colSpStride, curWord + colSpStride + totalSlots));
  if (damageRecovery > 0) damageArr.set(u16.subarray(dmgWord, dmgWord + totalCells));
  return true;
}
