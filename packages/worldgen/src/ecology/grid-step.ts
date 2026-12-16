// Allocation-free column-slice and full-ring ecological step kernel (WASM fast path + exact integer TS reference).
import { ECOLOGY_ROLE_ID } from './food-web.ts';
import {
  ensureColScratch,
  ensureLinkIntakeScratch,
  fillColDynSuit,
  scratchBaseMort,
  scratchColC,
  scratchColE,
  scratchColW,
  scratchDynSuit,
  scratchEffGrowth,
  scratchGain,
  scratchLoss,
  scratchMigRate,
  scratchMigrated,
  scratchSeason,
} from './grid-scratch.ts';
import {
  DEFAULT_DAMAGE_RECOVERY_Q16,
  type EcologyGrid,
  type EcologyStepConfig,
  mulQ16,
  Q16_ONE,
  scaleQ16,
  validateStepScale,
} from './grid-types.ts';
import { ECOLOGY_Q_MAX } from './layout.ts';
import { evalSeasonForcing } from './season.ts';
import { stepEcologyColsWasm } from './wasm/runtime.ts';

const ROLE_PRODUCER = ECOLOGY_ROLE_ID.producer;
const ROLE_FILTER_FEEDER = ECOLOGY_ROLE_ID['filter-feeder'];
const ROLE_SCAVENGER = ECOLOGY_ROLE_ID.scavenger;
const ROLE_DECOMPOSER = ECOLOGY_ROLE_ID.decomposer;

/**
 * Advances columns `[startCol, startCol + colCount)` of `grid` strictly from `grid.current`
 * into `grid.next` using pure 32-bit integer math and zero heap allocations (via synchronous
 * WAT Wasm kernel when available, falling back transparently to pure TypeScript).
 * Call `commitEcologyStep(grid)` after all columns `[0, layout.cols)` have been stepped.
 */
export function stepEcologyCols(
  grid: EcologyGrid,
  startCol: number,
  colCount: number,
  config?: Readonly<EcologyStepConfig>,
): void {
  stepEcologyColsCore(grid, startCol, colCount, config, true);
}

/**
 * Pure TypeScript reference path for `stepEcologyCols` (also used as transparent fallback when
 * synchronous WebAssembly compilation is unavailable or grid bounds exceed kernel tables).
 */
export function stepEcologyColsTs(
  grid: EcologyGrid,
  startCol: number,
  colCount: number,
  config?: Readonly<EcologyStepConfig>,
): void {
  stepEcologyColsCore(grid, startCol, colCount, config, false);
}

function stepEcologyColsCore(
  grid: EcologyGrid,
  startCol: number,
  colCount: number,
  config: Readonly<EcologyStepConfig> | undefined,
  allowWasm: boolean,
): void {
  const { cols, rows, speciesCount } = grid.layout;
  if (!Number.isSafeInteger(cols) || cols <= 0 || !Number.isSafeInteger(rows) || rows <= 0) {
    throw new RangeError(`stepEcologyCols: invalid layout ${cols}x${rows}`);
  }
  if (!Number.isInteger(startCol) || !Number.isInteger(colCount)) {
    throw new RangeError(
      `stepEcologyCols: startCol=${startCol} colCount=${colCount} must be integers`,
    );
  }
  if (colCount === 0) return;
  if (startCol < 0 || colCount < 0 || startCol + colCount > cols) {
    throw new RangeError(
      `stepEcologyCols: range [${startCol}, ${startCol + colCount}) out of [0, ${cols})`,
    );
  }

  const growthScale = validateStepScale('growthScaleQ16', config?.growthScaleQ16, Q16_ONE, 131_072);
  const intakeScale = validateStepScale('intakeScaleQ16', config?.intakeScaleQ16, Q16_ONE, 131_072);
  const mortalityScale = validateStepScale(
    'mortalityScaleQ16',
    config?.mortalityScaleQ16,
    Q16_ONE,
    131_072,
  );
  const migrationScale = validateStepScale(
    'migrationScaleQ16',
    config?.migrationScaleQ16,
    Q16_ONE,
    131_072,
  );
  const damageRecovery = validateStepScale(
    'damageRecoveryQ16',
    config?.damageRecoveryQ16,
    DEFAULT_DAMAGE_RECOVERY_Q16,
    ECOLOGY_Q_MAX,
  );

  const override = config?.seasonForcingOverride;
  let seasonTempDelta: number;
  let seasonWetScale: number;
  let seasonGrowthScale: number;
  if (override !== undefined) {
    if (!Number.isFinite(override.tempDeltaC)) {
      throw new RangeError(
        `stepEcologyCols: invalid seasonForcingOverride.tempDeltaC ${override.tempDeltaC}`,
      );
    }
    seasonTempDelta = Math.round(override.tempDeltaC);
    seasonWetScale = validateStepScale(
      'seasonForcingOverride.wetnessScaleQ16',
      override.wetnessScaleQ16,
      Q16_ONE,
      131_072,
    );
    seasonGrowthScale = validateStepScale(
      'seasonForcingOverride.growthScaleQ16',
      override.growthScaleQ16,
      Q16_ONE,
      131_072,
    );
  } else {
    const forcing = evalSeasonForcing(grid.season, grid.stepIndex, grid.stepGameS, scratchSeason);
    seasonTempDelta = forcing.tempDeltaC;
    seasonWetScale = forcing.wetnessScaleQ16;
    seasonGrowthScale = forcing.growthScaleQ16;
  }

  grid.inStep = true;
  if (speciesCount === 0) return;

  const runBiology = growthScale !== 0 || intakeScale !== 0 || mortalityScale !== 0;

  const curArr = grid.current;
  const nextArr = grid.next;
  const suitArr = grid.suitabilityQ16;
  const tempArr = grid.baseTempC;
  const damageArr = grid.damageQ16;
  const optTemp = grid.optTempTenths;
  const invTol = grid.invTempTolQ16;

  const fw = grid.foodWeb;
  const roleIds = fw.roleIds;
  const growthRates = fw.growthRateQ16;
  const mortRates = fw.mortalityRateQ16;
  const migRates = fw.migrationRateQ16;
  const carryingScales = fw.carryingScaleQ16;
  const linkCount = fw.linkConsumer.length;
  const linkCons = fw.linkConsumer;
  const linkRes = fw.linkResource;
  const linkIntake = fw.linkIntakeQ16;
  const linkEff = fw.linkEfficiencyQ16;

  // Hoist per-species and per-link effective rates once per slice call (zero per-cell recompute).
  let hasRecyclers = false;
  for (let sp = 0; sp < speciesCount; sp++) {
    scratchMigRate[sp] =
      migrationScale === Q16_ONE
        ? (migRates[sp] as number)
        : scaleQ16(migRates[sp] as number, migrationScale);
    scratchEffGrowth[sp] =
      growthScale === 0
        ? 0
        : scaleQ16(scaleQ16(growthRates[sp] as number, growthScale), seasonGrowthScale);
    scratchBaseMort[sp] =
      mortalityScale === 0 ? 0 : scaleQ16(mortRates[sp] as number, mortalityScale);
    const r = roleIds[sp] as number;
    if (r === ROLE_SCAVENGER || r === ROLE_DECOMPOSER) hasRecyclers = true;
  }
  const effLinkIntake =
    intakeScale !== 0 && linkCount > 0 ? ensureLinkIntakeScratch(linkCount) : null;
  if (effLinkIntake !== null) {
    for (let l = 0; l < linkCount; l++) {
      effLinkIntake[l] =
        intakeScale === Q16_ONE
          ? (linkIntake[l] as number)
          : scaleQ16(linkIntake[l] as number, intakeScale);
    }
  }

  const hasTempShift = seasonTempDelta !== 0;
  const hasWetShift = seasonWetScale !== Q16_ONE;
  const wetBlend = 49_152 + (seasonWetScale >>> 2);

  if (
    allowWasm &&
    stepEcologyColsWasm(
      grid,
      startCol,
      colCount,
      scratchMigRate,
      scratchEffGrowth,
      scratchBaseMort,
      effLinkIntake ?? ensureLinkIntakeScratch(0),
      seasonTempDelta,
      wetBlend,
      hasTempShift,
      hasWetShift,
      runBiology,
      growthScale !== 0,
      intakeScale !== 0,
      mortalityScale !== 0,
      hasRecyclers,
      damageRecovery,
    )
  ) {
    return;
  }

  // Sliding 3-column cache of seasonal `dynSuit` cuts redundant suitability evaluations by 5x.
  const colSlots = rows * speciesCount;
  ensureColScratch(colSlots);

  let colSuitW = scratchColW;
  let colSuitC = scratchColC;
  let colSuitE = scratchColE;
  const firstW = startCol === 0 ? cols - 1 : startCol - 1;
  const firstE = startCol + 1 === cols ? 0 : startCol + 1;
  fillColDynSuit(
    firstW,
    rows,
    speciesCount,
    suitArr,
    tempArr,
    optTemp,
    invTol,
    seasonTempDelta,
    wetBlend,
    hasTempShift,
    hasWetShift,
    colSuitW,
  );
  fillColDynSuit(
    startCol,
    rows,
    speciesCount,
    suitArr,
    tempArr,
    optTemp,
    invTol,
    seasonTempDelta,
    wetBlend,
    hasTempShift,
    hasWetShift,
    colSuitC,
  );
  fillColDynSuit(
    firstE,
    rows,
    speciesCount,
    suitArr,
    tempArr,
    optTemp,
    invTol,
    seasonTempDelta,
    wetBlend,
    hasTempShift,
    hasWetShift,
    colSuitE,
  );

  const endCol = startCol + colCount;
  const maxRow = rows - 1;

  for (let col = startCol; col < endCol; col++) {
    if (col > startCol) {
      const prevW = colSuitW;
      colSuitW = colSuitC;
      colSuitC = colSuitE;
      colSuitE = prevW;
      const nextE = col + 1 === cols ? 0 : col + 1;
      fillColDynSuit(
        nextE,
        rows,
        speciesCount,
        suitArr,
        tempArr,
        optTemp,
        invTol,
        seasonTempDelta,
        wetBlend,
        hasTempShift,
        hasWetShift,
        colSuitE,
      );
    }

    const westCol = col === 0 ? cols - 1 : col - 1;
    const eastCol = col + 1 === cols ? 0 : col + 1;
    const colOff = col * rows;
    const westOff = westCol * rows;
    const eastOff = eastCol * rows;

    for (let row = 0; row < rows; row++) {
      const cell = colOff + row;
      const cellW = westOff + row;
      const cellE = eastOff + row;
      const hasN = row > 0;
      const hasS = row < maxRow;
      const cellN = hasN ? cell - 1 : 0;
      const cellS = hasS ? cell + 1 : 0;

      const base = cell * speciesCount;
      const baseW = cellW * speciesCount;
      const baseE = cellE * speciesCount;
      const baseN = cellN * speciesCount;
      const baseS = cellS * speciesCount;
      const rowOff = row * speciesCount;
      const rowNOff = rowOff - speciesCount;
      const rowSOff = rowOff + speciesCount;

      // 1. Exact symmetric integer migration across orthogonal neighbours (toroidal s, clamped u).
      for (let sp = 0; sp < speciesCount; sp++) {
        const cur = curArr[base + sp] as number;
        const vW = curArr[baseW + sp] as number;
        const vE = curArr[baseE + sp] as number;
        const vN = hasN ? (curArr[baseN + sp] as number) : 0;
        const vS = hasS ? (curArr[baseS + sp] as number) : 0;

        if (cur === 0 && vW === 0 && vE === 0 && vN === 0 && vS === 0) {
          scratchMigrated[sp] = 0;
          scratchDynSuit[sp] = 0;
          continue;
        }

        const sC = colSuitC[rowOff + sp] as number;
        scratchDynSuit[sp] = sC;

        const mRate = scratchMigRate[sp] as number;
        if (mRate === 0) {
          scratchMigrated[sp] = cur;
          continue;
        }

        let val = cur;

        if (cur !== 0 || vW !== 0) {
          const sW = colSuitW[rowOff + sp] as number;
          if (cur !== 0) {
            let b = 32_768 + ((sW - sC) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val -= (Math.imul(cur, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
          if (vW !== 0) {
            let b = 32_768 + ((sC - sW) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val += (Math.imul(vW, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
        }
        if (cur !== 0 || vE !== 0) {
          const sE = colSuitE[rowOff + sp] as number;
          if (cur !== 0) {
            let b = 32_768 + ((sE - sC) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val -= (Math.imul(cur, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
          if (vE !== 0) {
            let b = 32_768 + ((sC - sE) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val += (Math.imul(vE, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
        }
        if (hasN && (cur !== 0 || vN !== 0)) {
          const sN = colSuitC[rowNOff + sp] as number;
          if (cur !== 0) {
            let b = 32_768 + ((sN - sC) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val -= (Math.imul(cur, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
          if (vN !== 0) {
            let b = 32_768 + ((sC - sN) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val += (Math.imul(vN, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
        }
        if (hasS && (cur !== 0 || vS !== 0)) {
          const sS = colSuitC[rowSOff + sp] as number;
          if (cur !== 0) {
            let b = 32_768 + ((sS - sC) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val -= (Math.imul(cur, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
          if (vS !== 0) {
            let b = 32_768 + ((sC - sS) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val += (Math.imul(vS, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
        }

        scratchMigrated[sp] = val;
      }

      if (!runBiology) {
        for (let sp = 0; sp < speciesCount; sp++) {
          const v = scratchMigrated[sp] as number;
          nextArr[base + sp] = v <= 0 ? 0 : Math.min(v, ECOLOGY_Q_MAX);
        }
        continue;
      }

      // 2. Fixed-point logistic producer/filter-feeder growth, trophic links, mortality, damage.
      const dmg = damageArr[cell] as number;
      const healthQ16 = ECOLOGY_Q_MAX - dmg;

      for (let sp = 0; sp < speciesCount; sp++) {
        scratchGain[sp] = 0;
        scratchLoss[sp] = 0;
      }

      if (effLinkIntake !== null) {
        for (let l = 0; l < linkCount; l++) {
          const cSlot = linkCons[l] as number;
          const rSlot = linkRes[l] as number;
          const cVal = scratchMigrated[cSlot] as number;
          const rVal = scratchMigrated[rSlot] as number;
          if (cVal <= 0 || rVal <= 0) continue;
          const clampedC = Math.min(cVal, ECOLOGY_Q_MAX);
          const clampedR = Math.min(rVal, ECOLOGY_Q_MAX);
          const enc = (Math.imul(clampedC, clampedR) >>> 0) >>> 16;
          const eat = (Math.imul(enc, effLinkIntake[l] as number) >>> 0) >>> 16;
          if (eat <= 0) continue;
          scratchLoss[rSlot] = (scratchLoss[rSlot] as number) + eat;
          scratchGain[cSlot] =
            (scratchGain[cSlot] as number) + ((Math.imul(eat, linkEff[l] as number) >>> 0) >>> 16);
        }
      }

      let mortPool = 0;

      for (let sp = 0; sp < speciesCount; sp++) {
        const cur = scratchMigrated[sp] as number;
        const gainSp = scratchGain[sp] as number;
        if (cur <= 0 && gainSp === 0) {
          nextArr[base + sp] = 0;
          continue;
        }
        const clampedCur = cur > ECOLOGY_Q_MAX ? ECOLOGY_Q_MAX : Math.max(cur, 0);
        const suit = scratchDynSuit[sp] as number;
        const role = roleIds[sp] as number;
        const cap = mulQ16(mulQ16(suit, carryingScales[sp] as number), healthQ16);

        let delta = gainSp - (scratchLoss[sp] as number);
        if (delta < -clampedCur) delta = -clampedCur;

        if ((role === ROLE_PRODUCER || role === ROLE_FILTER_FEEDER) && growthScale !== 0) {
          if (clampedCur < cap && cap > 0) {
            const headroomQ16 = Math.floor(((cap - clampedCur) * Q16_ONE) / cap);
            delta += mulQ16(mulQ16(clampedCur, scratchEffGrowth[sp] as number), headroomQ16);
          } else if (clampedCur > cap) {
            const excess = clampedCur - cap;
            const decay = mulQ16(excess, 12_288);
            delta -= decay;
            mortPool += decay;
          }
        } else if (clampedCur > cap) {
          const excess = clampedCur - cap;
          const decay = mulQ16(excess, 6_144);
          delta -= decay;
          mortPool += decay;
        }

        if (mortalityScale !== 0 && clampedCur > 0) {
          const baseMort = scratchBaseMort[sp] as number;
          const stressQ16 = Q16_ONE + (ECOLOGY_Q_MAX - suit);
          const effMort = scaleQ16(baseMort, stressQ16);
          const died = mulQ16(clampedCur, effMort);
          delta -= died;
          mortPool += died;
        }

        const outVal = clampedCur + delta;
        nextArr[base + sp] = outVal <= 0 ? 0 : Math.min(outVal, ECOLOGY_Q_MAX);
      }

      if (hasRecyclers && mortPool > 0 && intakeScale !== 0) {
        const clampedPool = Math.min(mortPool, ECOLOGY_Q_MAX);
        for (let sp = 0; sp < speciesCount; sp++) {
          const role = roleIds[sp] as number;
          if (role !== ROLE_SCAVENGER && role !== ROLE_DECOMPOSER) continue;
          const cur = nextArr[base + sp] as number;
          if (cur <= 0) continue;
          const cap = mulQ16(
            mulQ16(scratchDynSuit[sp] as number, carryingScales[sp] as number),
            healthQ16,
          );
          if (cur >= cap) continue;
          const recycle = mulQ16(clampedPool, role === ROLE_DECOMPOSER ? 16_384 : 12_288);
          const updated = cur + recycle;
          nextArr[base + sp] = Math.min(updated, cap);
        }
      }

      if (dmg > 0 && damageRecovery > 0) {
        const heal = mulQ16(dmg, damageRecovery) + 1;
        damageArr[cell] = dmg > heal ? dmg - heal : 0;
      }
    }
  }
}

/** Swaps double buffers (`current` <-> `next`), clears `grid.inStep`, and increments `grid.stepIndex` by 1. */
export function commitEcologyStep(grid: EcologyGrid): void {
  const prev = grid.current;
  grid.current = grid.next;
  grid.next = prev;
  grid.inStep = false;
  grid.stepIndex += 1;
}

/** Convenience helper executing one full whole-ring step across `[0, layout.cols)` and committing. */
export function stepEcologyGrid(grid: EcologyGrid, config?: Readonly<EcologyStepConfig>): void {
  stepEcologyCols(grid, 0, grid.layout.cols, config);
  commitEcologyStep(grid);
}
