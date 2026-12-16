// Deterministic ring-wide seasonal migration flow field & active migration corridors
// (`packages/worldgen/src/ecology/migration.ts`, M3 Living Ring Ecosystem, design 12).
// Pure @arcward/detmath arithmetic (zero host Math.sin/cos/atan2/sqrt), zero per-call heap
// allocations on `sampleMigrationFlowInto`, exact toroidal `s = 0 / C` wrap continuity,
// reflective no-flux rim walls, and O'Neill Option B even/odd glass-window exclusion.
import { absS, floorMod, type RingPos, type RingSpec } from '@arcward/core';
import { clamp, datan2, dcos, dhypot, dsin } from '@arcward/detmath';
import type { Habitat } from '../life/tree-of-life/index.ts';
import { ECOLOGY_ROLE_ID, HABITAT_ID } from './food-web.ts';
import { type EcologyGrid, ecologyCellIndex } from './grid.ts';
import { ECOLOGY_Q_MAX } from './layout.ts';
import {
  evalFlowStencilWasm,
  prepareScanCorridorsWasm,
  runScanCorridorsKernel,
} from './migration-wasm/runtime.ts';
import {
  isOneillOptionBWindowAtS,
  ONEILL_ECOLOGY_WINDOW_MARGIN_FRAC,
  resolveEcologyProfileForSpec,
} from './profiles.ts';
import { createSeasonForcing, evalSeasonForcing, type SeasonForcing } from './season.ts';

const Q16_ONE = 65_536;
const INV_Q16 = 1 / Q16_ONE;
const TWO_PI = 2 * Math.PI;
const ROLE_PRODUCER = ECOLOGY_ROLE_ID.producer;
const ROLE_FILTER_FEEDER = ECOLOGY_ROLE_ID['filter-feeder'];
const HABITAT_LAND = HABITAT_ID.land;
const HABITAT_AIR = HABITAT_ID.air;

/** Four canonical seasonal quarters derived from `SeasonForcing.phaseQ16`. */
export type SeasonQuarter = 'spring-bloom' | 'summer-peak' | 'autumn-drift' | 'winter-refuge';

/** Zero-allocation output struct populated in place by `sampleMigrationFlowInto`. */
export interface EcologyMigrationFlow {
  /** Live seasonal quarter (`spring-bloom` | `summer-peak` | `autumn-drift` | `winter-refuge`). */
  seasonQuarter: SeasonQuarter;
  /** Normalized seasonal cycle phase in `[0, 1)`. */
  seasonPhase: number;
  /** Normalized circumferential flow component along `+s` (`[-1, 1]`). */
  dirS: number;
  /** Normalized cross-ring flow component along `+u` (`[-1, 1]`). */
  dirU: number;
  /** Deterministic migration heading in `[-pi, pi)` (`0 = +s`, `+pi/2 = +u`). */
  headingRad: number;
  /** Local seasonal migration wave intensity in `[0, 1]`. */
  intensity: number;
  /** Local producer / forage richness index in `[0, 1]`. */
  forageIndex: number;
  /** Ecology species slot with strongest local migratory flux (`-1` if none). */
  dominantSlot: number;
  /** Species ID for `dominantSlot` (or `''` if none). */
  dominantSpeciesId: string;
}

/** Options controlling `sampleMigrationFlowInto`. */
export interface SampleMigrationFlowOptions {
  /** Optional explicit seasonal forcing (defaults to `evalSeasonForcing(grid.season, grid.stepIndex, grid.stepGameS)`). */
  readonly seasonForcing?: Readonly<SeasonForcing>;
  /** Optional habitat filter (`'land' | 'sea' | 'air' | 'wall'`). */
  readonly habitat?: Habitat;
  /** Optional `RingSpec` enabling O'Neill Option B recessed glass-window exclusion for terrestrial flow. */
  readonly ring?: RingSpec;
}

/** Ranked ring-wide seasonal migration corridor hotspot returned by `listActiveMigrationCorridors`. */
export interface MigrationCorridor {
  readonly rank: number;
  readonly col: number;
  readonly row: number;
  readonly sM: number;
  readonly uM: number;
  readonly headingRad: number;
  readonly intensity: number;
  readonly forageIndex: number;
  readonly seasonQuarter: SeasonQuarter;
  readonly dominantSpeciesId: string;
  readonly habitat: Habitat;
}

/** Options controlling `listActiveMigrationCorridors`. */
export interface ListMigrationCorridorsOptions {
  /** Maximum corridors returned (`1..32`, default `8`). */
  readonly maxCorridors?: number;
  /** Minimum Manhattan cell spacing between distinct corridors (default `2`). */
  readonly minSpacingCells?: number;
  /** Optional habitat filter (`'land' | 'sea' | 'air' | 'wall'`). */
  readonly habitat?: Habitat;
  /** Optional explicit seasonal forcing override. */
  readonly seasonForcing?: Readonly<SeasonForcing>;
  /** Optional `RingSpec` excluding O'Neill Option B glass window strips for terrestrial corridors. */
  readonly ring?: RingSpec;
}

const scratchSeason = createSeasonForcing();
const scratchCorridorFlow = createEcologyMigrationFlow();
const scratchWasmFlowVec = { dirS: 1, dirU: 0, intensity: 0, forageIndex: 0, dominantSlot: -1 };
let tsForageScratch = new Float64Array(0);
const tsStencilT = new Float64Array(6);
const tsStencilW = new Float64Array(6);
const tsStencilD = new Float64Array(6);

function setStencilEnv(k: number, ci: number, g: Readonly<EcologyGrid>, td: number, ws: number) {
  tsStencilT[k] = (g.baseTempC[ci] ?? 0) + td;
  tsStencilW[k] = clamp((g.baseWetnessQ16[ci] ?? 0) * INV_Q16 * ws, 0, 1);
  tsStencilD[k] = clamp(1 - (g.damageQ16[ci] ?? 0) * INV_Q16 * 0.9, 0.05, 1);
}

function suitK(
  suitArr: Uint16Array,
  base: number,
  k: number,
  s: number,
  t: number,
  it: number,
  w: number,
): number {
  const b = (suitArr[base + s] ?? 0) * INV_Q16;
  if (b <= 0) return 0;
  const tp = clamp(Math.abs((tsStencilT[k] ?? 0) - t) * it * INV_Q16, 0, 0.85);
  return clamp(
    b * (1 - tp) * (1 - Math.abs((tsStencilW[k] ?? 0) - w) * 0.45) * (tsStencilD[k] ?? 1),
    0,
    1,
  );
}

function zeroFlow(out: EcologyMigrationFlow, forageIndex: number): EcologyMigrationFlow {
  out.dirS = 1;
  out.dirU = 0;
  out.headingRad = 0;
  out.intensity = 0;
  out.forageIndex = forageIndex;
  out.dominantSlot = -1;
  out.dominantSpeciesId = '';
  return out;
}

/** Allocates a reusable `EcologyMigrationFlow` scratch struct. */
export function createEcologyMigrationFlow(): EcologyMigrationFlow {
  return {
    seasonQuarter: 'spring-bloom',
    seasonPhase: 0,
    dirS: 1,
    dirU: 0,
    headingRad: 0,
    intensity: 0,
    forageIndex: 0,
    dominantSlot: -1,
    dominantSpeciesId: '',
  };
}

/** Maps a Q0.16 seasonal phase (`0..65_535`) to its canonical `SeasonQuarter`. */
export function classifySeasonQuarter(phaseQ16: number): SeasonQuarter {
  const safe = Number.isFinite(phaseQ16) ? Math.trunc(phaseQ16) & ECOLOGY_Q_MAX : 0;
  if (safe < 16_384) return 'spring-bloom';
  if (safe < 32_768) return 'summer-peak';
  if (safe < 49_152) return 'autumn-drift';
  return 'winter-refuge';
}

/**
 * Returns `true` when circumferential position `sM` (with optional `marginFrac`) sits inside
 * an O'Neill Option B recessed glass window strip (`[0.5, 1.0)` of each alternating Land+Window pair),
 * normalizing even (`6`), odd (`3`), and defaulted (`oneill-banded-v1`) bands.
 */
export function isOneillOptionBWindowS(
  ring: RingSpec | undefined,
  sM: number,
  marginFrac = ONEILL_ECOLOGY_WINDOW_MARGIN_FRAC,
): boolean {
  return isOneillOptionBWindowAtS(ring, sM, marginFrac);
}

/**
 * Evaluates live seasonal habitat suitability (`[0, 1]`) for `(cellIndex, slot)` combining static
 * cell suitability, seasonal temperature delta vs species thermal optimum, wetness scaling, and
 * environmental damage penalty.
 */
export function evalDynamicCellSuitability(
  grid: Readonly<EcologyGrid>,
  cellIndex: number,
  slot: number,
  season: Readonly<SeasonForcing>,
): number {
  const spCount = grid.layout.speciesCount;
  if (cellIndex < 0 || cellIndex >= grid.layout.cellCount || slot < 0 || slot >= spCount) return 0;
  setStencilEnv(
    5,
    cellIndex,
    grid,
    season.tempDeltaC,
    clamp(season.wetnessScaleQ16 * INV_Q16, 0.25, 1.75),
  );
  const sp = grid.foodWeb.species[slot];
  return suitK(
    grid.suitabilityQ16,
    cellIndex * spCount,
    5,
    slot,
    grid.optTempTenths[slot] ?? 0,
    grid.invTempTolQ16[slot] ?? 0,
    sp ? sp.optimalWetnessQ16 * INV_Q16 : 0.5,
  );
}

function cellForageIndex(grid: Readonly<EcologyGrid>, cellIndex: number): number {
  const spCount = grid.layout.speciesCount;
  if (spCount <= 0) return 0;
  const roleIds = grid.foodWeb.roleIds;
  const cur = grid.current;
  const base = cellIndex * spCount;
  let sum = 0;
  let count = 0;
  for (let s = 0; s < spCount; s++) {
    const role = roleIds[s] ?? 0;
    if (role === ROLE_PRODUCER || role === ROLE_FILTER_FEEDER) {
      sum += (cur[base + s] ?? 0) * INV_Q16;
      count++;
    }
  }
  if (count <= 0) return 0;
  return clamp(sum / count, 0, 1);
}

function resolveSeasonForcing(
  grid: Readonly<EcologyGrid>,
  override: Readonly<SeasonForcing> | undefined,
): Readonly<SeasonForcing> {
  if (override) return override;
  return evalSeasonForcing(grid.season, grid.stepIndex, grid.stepGameS, scratchSeason);
}

function evalFlowAtCell(
  grid: Readonly<EcologyGrid>,
  col: number,
  row: number,
  season: Readonly<SeasonForcing>,
  habitatFilterId: number,
  ring: RingSpec | undefined,
  out: EcologyMigrationFlow,
  forageCache?: Float64Array,
): EcologyMigrationFlow {
  const { cols, rows, speciesCount, circumferenceM } = grid.layout;
  const phaseQ16 = season.phaseQ16 & ECOLOGY_Q_MAX;
  out.seasonQuarter = classifySeasonQuarter(phaseQ16);
  out.seasonPhase = phaseQ16 * INV_Q16;

  if (speciesCount <= 0 || cols < 1 || rows < 1) return zeroFlow(out, 0);

  const cellIdx = ecologyCellIndex(rows, col, row);
  const colW = floorMod(col - 1, cols);
  const colE = floorMod(col + 1, cols);
  const rowS = row > 0 ? row - 1 : row;
  const rowN = row + 1 < rows ? row + 1 : row;

  const cellW = ecologyCellIndex(rows, colW, row);
  const cellE = ecologyCellIndex(rows, colE, row);
  const cellS = ecologyCellIndex(rows, col, rowS);
  const cellN = ecologyCellIndex(rows, col, rowN);

  const cellSM = ((col + 0.5) / cols) * circumferenceM;
  const inGlassStrip = ring !== undefined && isOneillOptionBWindowS(ring, cellSM);
  const westInGlass =
    ring !== undefined && isOneillOptionBWindowS(ring, ((colW + 0.5) / cols) * circumferenceM);
  const eastInGlass =
    ring !== undefined && isOneillOptionBWindowS(ring, ((colE + 0.5) / cols) * circumferenceM);

  // Explicit non-aerial habitat query inside an O'Neill Option B glass window strip has zero flow.
  if (inGlassStrip && habitatFilterId >= 0 && habitatFilterId !== HABITAT_AIR) {
    return zeroFlow(
      out,
      forageCache ? (forageCache[cellIdx] ?? 0) : cellForageIndex(grid, cellIdx),
    );
  }

  // Deterministic seasonal synoptic wave bias: spring/summer drift spinward & away from rim chill,
  // autumn/winter drift counter-spinward toward equatorial thermal refuge.
  const seasonAngle = phaseQ16 * INV_Q16 * TWO_PI;
  const uNorm = rows > 1 ? (row / (rows - 1)) * 2 - 1 : 0; // -1..+1 across ring width
  const waveS = dcos(seasonAngle) * 0.16;
  const waveU = -uNorm * dsin(seasonAngle) * 0.12;
  const wetScale = clamp(season.wetnessScaleQ16 * INV_Q16, 0.25, 1.75);
  const migScale = ring ? resolveEcologyProfileForSpec(ring).migrationScale : 1;

  if (
    !forageCache &&
    evalFlowStencilWasm(
      grid,
      cellIdx,
      cellW,
      cellE,
      cellS,
      cellN,
      row,
      rows,
      habitatFilterId,
      inGlassStrip,
      westInGlass,
      eastInGlass,
      season.tempDeltaC,
      wetScale,
      waveS,
      waveU,
      scratchWasmFlowVec,
    )
  ) {
    out.forageIndex = scratchWasmFlowVec.forageIndex;
    out.dirS = scratchWasmFlowVec.dirS;
    out.dirU = scratchWasmFlowVec.dirU;
    const rawInt = scratchWasmFlowVec.intensity;
    out.intensity = migScale === 1 ? rawInt : clamp(rawInt * migScale, 0, 1);
    const domSlot = scratchWasmFlowVec.dominantSlot;
    out.dominantSlot = domSlot;
    if (domSlot >= 0) {
      out.headingRad = datan2(out.dirU, out.dirS);
      out.dominantSpeciesId = grid.foodWeb.species[domSlot]?.id ?? '';
    } else {
      out.headingRad = 0;
      out.dominantSpeciesId = '';
    }
    return out;
  }

  const forageC = forageCache ? (forageCache[cellIdx] ?? 0) : cellForageIndex(grid, cellIdx);
  const forageW = forageCache ? (forageCache[cellW] ?? 0) : cellForageIndex(grid, cellW);
  const forageE = forageCache ? (forageCache[cellE] ?? 0) : cellForageIndex(grid, cellE);
  const forageS = forageCache ? (forageCache[cellS] ?? 0) : cellForageIndex(grid, cellS);
  const forageN = forageCache ? (forageCache[cellN] ?? 0) : cellForageIndex(grid, cellN);
  out.forageIndex = forageC;

  const {
    current: cur,
    suitabilityQ16: suitArr,
    optTempTenths: optTempArr,
    invTempTolQ16: invTolArr,
  } = grid;
  const { species: spList, migrationRateQ16: migRates, habitatIds: habIds, roleIds } = grid.foodWeb;
  const td = season.tempDeltaC;
  const bC = cellIdx * speciesCount,
    bW = cellW * speciesCount,
    bE = cellE * speciesCount,
    bS = cellS * speciesCount,
    bN = cellN * speciesCount;

  setStencilEnv(0, cellIdx, grid, td, wetScale);
  setStencilEnv(1, cellW, grid, td, wetScale);
  setStencilEnv(2, cellE, grid, td, wetScale);
  setStencilEnv(3, cellS, grid, td, wetScale);
  setStencilEnv(4, cellN, grid, td, wetScale);

  let vecS = 0;
  let vecU = 0;
  let totalWeight = 0;
  let bestSlot = -1;
  let bestFlux = -1;

  for (let slot = 0; slot < speciesCount; slot++) {
    const hab = habIds[slot] ?? 0;
    if (habitatFilterId >= 0 && hab !== habitatFilterId) continue;
    if (inGlassStrip && hab === HABITAT_LAND) continue;

    const mob = (migRates[slot] ?? 0) * INV_Q16;
    if (mob <= 0.001) continue;

    const optTemp = optTempArr[slot] ?? 0;
    const invTol = invTolArr[slot] ?? 0;
    const sp = spList[slot];
    const optWet = sp ? sp.optimalWetnessQ16 * INV_Q16 : 0.5;
    const mass = (cur[bC + slot] ?? 0) * INV_Q16;
    const suitC = suitK(suitArr, bC, 0, slot, optTemp, invTol, optWet);
    const weight = mob * (0.2 + mass * 1.4) * (0.35 + suitC * 0.65);
    if (weight <= 1e-4) continue;

    const suitW =
      hab === HABITAT_LAND && westInGlass
        ? 0
        : suitK(suitArr, bW, 1, slot, optTemp, invTol, optWet);
    const suitE =
      hab === HABITAT_LAND && eastInGlass
        ? 0
        : suitK(suitArr, bE, 2, slot, optTemp, invTol, optWet);
    const suitS = suitK(suitArr, bS, 3, slot, optTemp, invTol, optWet);
    const suitN = suitK(suitArr, bN, 4, slot, optTemp, invTol, optWet);

    const forageWeight = (roleIds[slot] ?? 0) === ROLE_PRODUCER ? 0.1 : 0.45;
    const oneMinusFw = 1 - forageWeight;
    const gradS =
      (suitE - suitW) * oneMinusFw +
      (forageE - forageW) * forageWeight +
      (hab === HABITAT_LAND && (westInGlass || eastInGlass) ? 0 : waveS);
    const gradU =
      row === 0
        ? Math.max(0, (suitN - suitC) * oneMinusFw + (forageN - forageC) * forageWeight + waveU)
        : row === rows - 1
          ? Math.min(0, (suitC - suitS) * oneMinusFw + (forageC - forageS) * forageWeight + waveU)
          : (suitN - suitS) * oneMinusFw + (forageN - forageS) * forageWeight + waveU;

    const flux = weight * dhypot(gradS, gradU);
    if (flux > bestFlux) {
      bestFlux = flux;
      bestSlot = slot;
    }
    vecS += gradS * weight;
    vecU += gradU * weight;
    totalWeight += weight;
  }

  // Enforce reflective no-flux rim walls strictly at top/bottom rows.
  if (row === 0 && vecU < 0) vecU = 0;
  if (row === rows - 1 && vecU > 0) vecU = 0;

  if (totalWeight <= 1e-5) return zeroFlow(out, out.forageIndex);

  const avgS = vecS / totalWeight;
  const avgU = vecU / totalWeight;
  const mag = dhypot(avgS, avgU);

  if (mag > 1e-6) {
    out.dirS = avgS / mag;
    out.dirU = avgU / mag;
    out.headingRad = datan2(out.dirU, out.dirS);
  } else {
    out.dirS = 1;
    out.dirU = 0;
    out.headingRad = 0;
  }

  const baseIntensity = clamp(mag * 2.4, 0, 1);
  out.intensity = migScale === 1 ? baseIntensity : clamp(baseIntensity * migScale, 0, 1);
  out.dominantSlot = bestSlot;
  out.dominantSpeciesId = bestSlot >= 0 ? (grid.foodWeb.species[bestSlot]?.id ?? '') : '';
  return out;
}

/**
 * Multi-tile precision wrapper around `sampleMigrationFlowInto` accepting a `RingPos`
 * (`absS(pos)`, `pos.u`) with zero heap allocations.
 */
export function sampleMigrationFlowAtPosInto(
  grid: Readonly<EcologyGrid>,
  pos: Pick<RingPos, 'ts0' | 's' | 'u'>,
  out: EcologyMigrationFlow,
  opts?: SampleMigrationFlowOptions,
): EcologyMigrationFlow {
  if (!pos || typeof pos !== 'object') {
    throw new RangeError('sampleMigrationFlowAtPosInto: invalid RingPos');
  }
  const sAbs = Number.isFinite(pos.ts0) && Number.isFinite(pos.s) ? absS(pos as RingPos) : 0;
  return sampleMigrationFlowInto(grid, sAbs, pos.u, out, opts);
}

/**
 * Samples the ring-wide seasonal migration flow vector at `(sM, uM)` strictly in place with
 * zero heap allocations. Wraps `sM` toroidally across `s = 0 / circumferenceM` and clamps `uM`
 * against reflective rim walls.
 */
export function sampleMigrationFlowInto(
  grid: Readonly<EcologyGrid>,
  sM: number,
  uM: number,
  out: EcologyMigrationFlow,
  opts?: SampleMigrationFlowOptions,
): EcologyMigrationFlow {
  if (!grid || typeof grid !== 'object' || !grid.layout) {
    throw new RangeError('sampleMigrationFlowInto: invalid EcologyGrid');
  }
  if (!out || typeof out !== 'object') {
    throw new RangeError('sampleMigrationFlowInto: invalid output struct');
  }
  const { cols, rows, circumferenceM, widthM } = grid.layout;
  const safeS = Number.isFinite(sM) ? floorMod(sM, circumferenceM) : 0;
  const halfW = widthM * 0.5;
  const safeU = Number.isFinite(uM) ? clamp(uM, -halfW, halfW) : 0;

  const col = floorMod(Math.floor((safeS / circumferenceM) * cols), cols);
  const uFrac = widthM > 0 ? clamp((safeU + halfW) / widthM, 0, 0.999_999) : 0.5;
  const row = Math.max(0, Math.min(rows - 1, Math.floor(uFrac * rows)));

  const season = resolveSeasonForcing(grid, opts?.seasonForcing);
  const habitatFilterId = opts?.habitat !== undefined ? HABITAT_ID[opts.habitat] : -1;
  return evalFlowAtCell(grid, col, row, season, habitatFilterId, opts?.ring, out);
}

/**
 * Deterministically scans `grid` and returns the strongest spatially separated seasonal migration
 * corridors across the ring, sorted descending by `intensity` (tie-breaking by `(col, row)`).
 */
export function listActiveMigrationCorridors(
  grid: Readonly<EcologyGrid>,
  opts: ListMigrationCorridorsOptions = {},
): readonly MigrationCorridor[] {
  if (!grid || typeof grid !== 'object' || !grid.layout) {
    throw new RangeError('listActiveMigrationCorridors: invalid EcologyGrid');
  }
  const maxCorridors = Math.max(
    1,
    Math.min(
      32,
      Math.floor(Number.isFinite(opts.maxCorridors) ? (opts.maxCorridors as number) : 8),
    ),
  );
  const minSpacing = Math.max(
    1,
    Math.floor(Number.isFinite(opts.minSpacingCells) ? (opts.minSpacingCells as number) : 2),
  );

  const { cols, rows, circumferenceM, widthM } = grid.layout;
  const halfW = widthM * 0.5;
  const season = resolveSeasonForcing(grid, opts.seasonForcing);
  const habitatFilterId = opts.habitat !== undefined ? HABITAT_ID[opts.habitat] : -1;

  type Candidate = Omit<MigrationCorridor, 'rank'>;

  const candidates: Candidate[] = [];
  const ringSpec = opts.ring;
  const migScale = ringSpec ? resolveEcologyProfileForSpec(ringSpec).migrationScale : 1;
  const hasRingGlass = ringSpec !== undefined;
  const skipGlassCols = hasRingGlass && opts.habitat !== 'air';
  const wasmRt = prepareScanCorridorsWasm(
    grid,
    hasRingGlass,
    hasRingGlass
      ? (mask, colCount) => {
          for (let col = 0; col < colCount; col++) {
            const sM = ((col + 0.5) / colCount) * circumferenceM;
            mask[col] = isOneillOptionBWindowS(ringSpec, sM) ? 1 : 0;
          }
        }
      : null,
  );
  if (wasmRt !== null) {
    const phaseQ16 = season.phaseQ16 & ECOLOGY_Q_MAX;
    const quarter = classifySeasonQuarter(phaseQ16);
    const seasonAngle = phaseQ16 * INV_Q16 * TWO_PI;
    const waveS = dcos(seasonAngle) * 0.16;
    const waveUBase = -dsin(seasonAngle);
    const wetScale = clamp(season.wetnessScaleQ16 * INV_Q16, 0.25, 1.75);
    const count = runScanCorridorsKernel(
      wasmRt,
      cols,
      rows,
      grid.layout.speciesCount,
      habitatFilterId,
      hasRingGlass,
      skipGlassCols,
      season.tempDeltaC,
      wetScale,
      waveS,
      waveUBase,
    );
    const bufI = wasmRt.corridorBufI32;
    const bufF = wasmRt.corridorBufF64;
    const spList = grid.foodWeb.species;
    for (let idx = 0; idx < count; idx++) {
      const iBase = idx * 12;
      const fBase = idx * 6;
      const col = bufI[iBase] ?? 0;
      const row = bufI[iBase + 1] ?? 0;
      const domSlot = bufI[iBase + 2] ?? -1;
      const sp = spList[domSlot];
      if (!sp) continue;
      const dirS = bufF[fBase + 2] ?? 1;
      const dirU = bufF[fBase + 3] ?? 0;
      const rawIntensity = bufF[fBase + 4] ?? 0;
      const intensity = migScale === 1 ? rawIntensity : clamp(rawIntensity * migScale, 0, 1);
      if (intensity <= 0.01) continue;
      const forageIndex = bufF[fBase + 5] ?? 0;
      candidates.push({
        col,
        row,
        sM: ((col + 0.5) / cols) * circumferenceM,
        uM: ((row + 0.5) / rows) * widthM - halfW,
        headingRad: datan2(dirU, dirS),
        intensity,
        forageIndex,
        seasonQuarter: quarter,
        dominantSpeciesId: sp.id,
        habitat: sp.habitat,
      });
    }
  } else {
    const totalCells = grid.layout.cellCount;
    if (tsForageScratch.length < totalCells) tsForageScratch = new Float64Array(totalCells);
    for (let idx = 0; idx < totalCells; idx++) tsForageScratch[idx] = cellForageIndex(grid, idx);
    for (let col = 0; col < cols; col++) {
      const sM = ((col + 0.5) / cols) * circumferenceM;
      if (opts.ring && opts.habitat !== 'air' && isOneillOptionBWindowS(opts.ring, sM)) {
        continue;
      }
      for (let row = 0; row < rows; row++) {
        const flow = evalFlowAtCell(
          grid,
          col,
          row,
          season,
          habitatFilterId,
          opts.ring,
          scratchCorridorFlow,
          tsForageScratch,
        );
        if (flow.intensity <= 0.01 || flow.dominantSlot < 0) continue;
        const sp = grid.foodWeb.species[flow.dominantSlot];
        if (!sp) continue;
        const uM = ((row + 0.5) / rows) * widthM - halfW;
        candidates.push({
          col,
          row,
          sM,
          uM,
          headingRad: flow.headingRad,
          intensity: flow.intensity,
          forageIndex: flow.forageIndex,
          seasonQuarter: flow.seasonQuarter,
          dominantSpeciesId: flow.dominantSpeciesId,
          habitat: sp.habitat,
        });
      }
    }
  }

  candidates.sort((a, b) => b.intensity - a.intensity || a.col - b.col || a.row - b.row);

  const selected: MigrationCorridor[] = [];
  for (let i = 0; i < candidates.length && selected.length < maxCorridors; i++) {
    const c = candidates[i];
    if (!c) continue;
    let tooClose = false;
    for (let j = 0; j < selected.length; j++) {
      const prev = selected[j];
      if (!prev) continue;
      const rawDs = Math.abs(c.col - prev.col);
      const wrapDs = Math.min(rawDs, cols - rawDs);
      const du = Math.abs(c.row - prev.row);
      if (wrapDs + du < minSpacing) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;
    selected.push({ ...c, rank: selected.length + 1 });
  }

  return selected;
}
