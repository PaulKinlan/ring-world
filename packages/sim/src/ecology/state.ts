// Per-world WeakMap runtime state and frame-sliced ecology driver for `?flags=ecology`
// (docs/design/12-living-world.md, docs/tasks/worldgen-ecology-grid.md, #537 / #1222).
//
// Strictly dormant (0.000 ms, zero allocations) unless `?flags=ecology` is in `world.flags`.
// Steps bounded column slices per tick so whole-ring updates produce byte-identical output
// to full-ring `stepEcologyGrid` without ever causing a frame spike.
import type { RingPos, RingSpec } from '@arcward/core';
import {
  applyCellDelta,
  commitEcologyStep,
  createEcologyGrid,
  createSeasonForcing,
  decodeEcologyStateInto,
  type EcologyGrid,
  encodeEcologyState,
  evalSeasonForcing,
  generateTreeOfLife,
  type SeasonForcing,
  setCellDamage,
  stepEcologyCols,
  type TreeOfLife,
} from '@arcward/worldgen';
import { type ClockMode, clockMode, ringNowS } from '../clock/clock.ts';
import type { World } from '../core/types.ts';
import { isFullRingSpec } from '../player/system.ts';
import { sharedRingContext } from '../water/state.ts';
import {
  createEcologyLocalCache,
  type EcologyLocalCache,
  invalidateEcologySampleCache,
  populateLocalSampleCached,
  stepNeedsLocalSampleRefresh,
  writeNormalizedCoordsBatch,
} from './local-cache.ts';
import { isEcologyNormSInOptionBWindow } from './option-b.ts';
import {
  createEcologyLocalSample,
  ECOLOGY_SIM_DEFAULT_COLS_PER_TICK,
  ECOLOGY_SIM_DEFAULT_MAX_CELLS,
  ECOLOGY_SIM_DEFAULT_WARMUP_STEPS,
  ECOLOGY_SIM_FLAG,
  ECOLOGY_SIM_MAX_QUEUED_IMPULSES,
  type EcologyDriverStatus,
  type EcologyLocalSample,
  type EcologySimOptions,
} from './types.ts';
import {
  type BatchSampleSummaryOutput,
  createBatchSampleSummaryOutput,
  markSimEcologyGridDirty,
  sampleAndSummarizeBatch,
} from './wasm/index.ts';

interface QueuedDelta {
  readonly col: number;
  readonly row: number;
  readonly speciesSlot: number;
  readonly deltaQ16: number;
}

interface QueuedDamage {
  readonly col: number;
  readonly row: number;
  readonly damageQ16: number;
}

interface EcologyRuntime {
  options: EcologySimOptions;
  ring: RingSpec | null;
  tree: TreeOfLife | null;
  grid: EcologyGrid | null;
  cursorCol: number;
  pendingSteps: number;
  lastClockS: number;
  lastClockMode: ClockMode;
  hasClock: boolean;
  season: SeasonForcing;
  localSample: EcologyLocalSample;
  localCache: EcologyLocalCache;
  hasLocalSample: boolean;
  queuedDeltas: QueuedDelta[];
  queuedDamages: QueuedDamage[];
}

const runtimes = new WeakMap<World, EcologyRuntime>();

function getOrCreateRuntime(world: World): EcologyRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = {
      options: {},
      ring: null,
      tree: null,
      grid: null,
      cursorCol: 0,
      pendingSteps: 0,
      lastClockS: 0,
      lastClockMode: 'free',
      hasClock: false,
      season: createSeasonForcing(),
      localSample: createEcologyLocalSample(),
      localCache: createEcologyLocalCache(),
      hasLocalSample: false,
      queuedDeltas: [],
      queuedDamages: [],
    };
    runtimes.set(world, rt);
  }
  return rt;
}

function resetGridState(rt: EcologyRuntime): void {
  rt.ring = null;
  rt.tree = null;
  rt.grid = null;
  rt.cursorCol = 0;
  rt.pendingSteps = 0;
  rt.hasClock = false;
  rt.hasLocalSample = false;
  rt.queuedDeltas.length = 0;
  rt.queuedDamages.length = 0;
  invalidateEcologySampleCache(rt.localCache);
}

function flushQueuedImpulses(rt: EcologyRuntime): void {
  const grid = rt.grid;
  if (!grid || grid.inStep) return;
  const speciesCount = grid.layout.speciesCount;
  if (rt.queuedDeltas.length > 0) {
    for (let i = 0; i < rt.queuedDeltas.length; i++) {
      const d = rt.queuedDeltas[i];
      if (!d || d.speciesSlot < 0 || d.speciesSlot >= speciesCount) continue;
      applyCellDelta(grid, d.col, d.row, d.speciesSlot, d.deltaQ16);
    }
    rt.queuedDeltas.length = 0;
    markSimEcologyGridDirty(grid);
    invalidateEcologySampleCache(rt.localCache);
  }
  if (rt.queuedDamages.length > 0) {
    for (let i = 0; i < rt.queuedDamages.length; i++) {
      const dmg = rt.queuedDamages[i];
      if (!dmg) continue;
      setCellDamage(grid, dmg.col, dmg.row, dmg.damageQ16);
    }
    rt.queuedDamages.length = 0;
    markSimEcologyGridDirty(grid);
    invalidateEcologySampleCache(rt.localCache);
  }
}

function ensureGrid(world: World, rt: EcologyRuntime): EcologyGrid | null {
  const ring = world.ring;
  if (
    !ring ||
    !isFullRingSpec(ring) ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0
  ) {
    if (rt.grid !== null || rt.ring !== null) resetGridState(rt);
    return null;
  }
  if (rt.ring === ring && rt.grid !== null) {
    return rt.grid;
  }
  resetGridState(rt);
  const ctx = sharedRingContext(ring);
  const tree = generateTreeOfLife(ring);
  const grid = createEcologyGrid(ctx, tree, {
    maxCells: rt.options.maxCells ?? ECOLOGY_SIM_DEFAULT_MAX_CELLS,
    maxSpecies: rt.options.maxSpecies,
    warmupSteps: rt.options.warmupSteps ?? ECOLOGY_SIM_DEFAULT_WARMUP_STEPS,
    stepGameS: rt.options.stepGameS,
  });
  rt.ring = ring;
  rt.tree = tree;
  rt.grid = grid;
  rt.lastClockS = ringNowS(world.clock);
  rt.lastClockMode = clockMode(world.clock);
  rt.hasClock = true;
  if (rt.localSample.densities.length < grid.layout.speciesCount) {
    rt.localSample = createEcologyLocalSample(grid.layout.speciesCount);
  }
  evalSeasonForcing(grid.season, grid.stepIndex, grid.stepGameS, rt.season);
  return grid;
}

function resolveColsPerTick(opts: EcologySimOptions, totalCols: number): number {
  const raw = opts.colsPerTick ?? ECOLOGY_SIM_DEFAULT_COLS_PER_TICK;
  if (!Number.isFinite(raw) || raw < 1)
    return Math.min(totalCols, ECOLOGY_SIM_DEFAULT_COLS_PER_TICK);
  return Math.min(totalCols, Math.floor(raw));
}

/** True when `?flags=ecology` is enabled on `world`. */
export function ecologySimEnabled(world: { flags: ReadonlySet<string> }): boolean {
  return world.flags.has(ECOLOGY_SIM_FLAG);
}

/**
 * Configures runtime options for `world`'s ecology driver (resets any already-built grid so
 * new dimensions/warmup settings take effect cleanly on the next tick).
 */
export function setEcologySimOptions(world: World, options: EcologySimOptions): void {
  const rt = getOrCreateRuntime(world);
  rt.options = { ...options };
  resetGridState(rt);
}

/**
 * Queues a species abundance delta at `(col, row, speciesSlot)`. Applied immediately when at
 * a clean step boundary (`!grid.inStep`), or buffered until the active slice commits so calls
 * never throw mid-step.
 */
export function queueEcologyDelta(
  world: World,
  col: number,
  row: number,
  speciesSlot: number,
  deltaQ16: number,
): boolean {
  if (!world.flags.has(ECOLOGY_SIM_FLAG)) return false;
  if (
    !Number.isInteger(col) ||
    !Number.isInteger(row) ||
    !Number.isInteger(speciesSlot) ||
    speciesSlot < 0 ||
    !Number.isFinite(deltaQ16)
  ) {
    throw new RangeError('queueEcologyDelta: invalid coordinates, slot, or delta');
  }
  const rt = getOrCreateRuntime(world);
  const grid = ensureGrid(world, rt);
  if (!grid) return false;
  if (speciesSlot >= grid.layout.speciesCount) {
    throw new RangeError(
      `queueEcologyDelta: speciesSlot ${speciesSlot} out of [0, ${grid.layout.speciesCount})`,
    );
  }
  if (!grid.inStep) {
    applyCellDelta(grid, col, row, speciesSlot, deltaQ16);
    markSimEcologyGridDirty(grid);
    invalidateEcologySampleCache(rt.localCache);
    return true;
  }
  if (rt.queuedDeltas.length >= ECOLOGY_SIM_MAX_QUEUED_IMPULSES) return false;
  rt.queuedDeltas.push({ col, row, speciesSlot, deltaQ16 });
  return true;
}

/**
 * Queues environmental damage (`0` healthy .. `65_535` devastated) at `(col, row)`. Applied
 * immediately at step boundaries or buffered until the active column slice commits.
 */
export function queueEcologyDamage(
  world: World,
  col: number,
  row: number,
  damageQ16: number,
): boolean {
  if (!world.flags.has(ECOLOGY_SIM_FLAG)) return false;
  if (!Number.isInteger(col) || !Number.isInteger(row) || !Number.isFinite(damageQ16)) {
    throw new RangeError('queueEcologyDamage: invalid coordinates or damage');
  }
  const rt = getOrCreateRuntime(world);
  const grid = ensureGrid(world, rt);
  if (!grid) return false;
  if (!grid.inStep) {
    setCellDamage(grid, col, row, damageQ16);
    markSimEcologyGridDirty(grid);
    invalidateEcologySampleCache(rt.localCache);
    return true;
  }
  if (rt.queuedDamages.length >= ECOLOGY_SIM_MAX_QUEUED_IMPULSES) return false;
  rt.queuedDamages.push({ col, row, damageQ16 });
  return true;
}

/**
 * Per-tick frame-sliced ecology step (`order: 226`). Strictly O(1) zero-allocation no-op when
 * `?flags=ecology` is absent from `world.flags`.
 */
export function stepEcologySim(world: World): void {
  if (!world.flags.has(ECOLOGY_SIM_FLAG)) {
    const existing = runtimes.get(world);
    if (existing && (existing.grid !== null || existing.ring !== null)) {
      resetGridState(existing);
    }
    return;
  }
  const rt = getOrCreateRuntime(world);
  const grid = ensureGrid(world, rt);
  if (!grid || !rt.ring) return;

  // Track ring-time progression (never the previewed clock) and schedule full ecology steps
  // whenever ring time advances by stepGameS.
  const mode = clockMode(world.clock);
  const nowS = ringNowS(world.clock);
  if (!rt.hasClock || rt.lastClockMode !== mode) {
    // First tick or clock mode switched between free and real time: re-anchor cleanly.
    rt.lastClockS = nowS;
    rt.lastClockMode = mode;
    rt.hasClock = true;
  } else if (nowS >= rt.lastClockS) {
    const elapsedS = nowS - rt.lastClockS;
    if (Number.isFinite(grid.stepGameS) && grid.stepGameS > 0 && elapsedS >= grid.stepGameS) {
      const rawSteps = Math.floor(elapsedS / grid.stepGameS);
      const stepsDue = Math.min(8, rawSteps);
      rt.pendingSteps = Math.min(16, rt.pendingSteps + stepsDue);
      const nextClock = rt.lastClockS + rawSteps * grid.stepGameS;
      rt.lastClockS = Number.isFinite(nextClock) ? Math.min(nowS, nextClock) : nowS;
    }
  } else {
    // Clock rewound (e.g. jump or reset): re-anchor without double-stepping.
    rt.lastClockS = nowS;
  }

  // Advance one bounded column slice per tick while a step is in progress or queued.
  if (grid.inStep || rt.pendingSteps > 0) {
    if (!grid.inStep) {
      flushQueuedImpulses(rt);
      rt.cursorCol = 0;
    }
    const cols = grid.layout.cols;
    const slice = Math.min(resolveColsPerTick(rt.options, cols), cols - rt.cursorCol);
    if (slice > 0) {
      stepEcologyCols(grid, rt.cursorCol, slice, rt.options.stepConfig);
      rt.cursorCol += slice;
    }
    if (rt.cursorCol >= cols) {
      commitEcologyStep(grid);
      markSimEcologyGridDirty(grid);
      invalidateEcologySampleCache(rt.localCache);
      rt.cursorCol = 0;
      if (rt.pendingSteps > 0) rt.pendingSteps--;
      flushQueuedImpulses(rt);
      evalSeasonForcing(grid.season, grid.stepIndex, grid.stepGameS, rt.season);
    }
  }

  if (
    !rt.hasLocalSample ||
    stepNeedsLocalSampleRefresh(rt.localCache, grid, rt.season, world.view.pos)
  ) {
    populateLocalSampleCached(
      rt.localCache,
      grid,
      rt.ring,
      world.view.pos,
      rt.season,
      rt.localSample,
      true,
    );
    rt.hasLocalSample = true;
  }
}

/** Returns the active runtime when `?flags=ecology` is enabled and `rt.ring === world.ring`. */
function activeRuntime(world: World): EcologyRuntime | null {
  if (!world.flags.has(ECOLOGY_SIM_FLAG) || !world.ring) return null;
  const rt = runtimes.get(world);
  if (!rt?.grid || rt.ring !== world.ring) return null;
  return rt;
}

/** Returns the live `EcologyGrid` attached to `world`, or `null` when dormant / ring changed. */
export function getEcologyGrid(world: World): EcologyGrid | null {
  return activeRuntime(world)?.grid ?? null;
}

/**
 * The ring time (game seconds) that the live grid's `stepIndex` stands for, or `null` when
 * dormant. Scheduled steps advance `lastClockS` before they run, so the grid lags it by the steps
 * still pending (#5053: the Upcoming panel's migration forecast reads the grid at this time).
 */
export function getEcologyGridTimeS(world: World): number | null {
  const rt = activeRuntime(world);
  if (!rt?.grid || !rt.hasClock) return null;
  const t = rt.lastClockS - rt.pendingSteps * rt.grid.stepGameS;
  return Number.isFinite(t) ? t : null;
}

/** Returns the live `TreeOfLife` attached to `world`, or `null` when dormant / ring changed. */
export function getEcologyTreeOfLife(world: World): TreeOfLife | null {
  return activeRuntime(world)?.tree ?? null;
}

/** Returns the latest local ecology sample around `world.view.pos`, or `null` when dormant. */
export function getLocalEcologySample(world: World): Readonly<EcologyLocalSample> | null {
  const rt = activeRuntime(world);
  return rt?.hasLocalSample ? rt.localSample : null;
}

/** Samples the active ecology grid at an arbitrary `RingPos` into `out` (zero allocations). */
export function sampleLocalEcologyAt(
  world: World,
  pos: RingPos,
  out?: EcologyLocalSample,
): EcologyLocalSample | null {
  const rt = activeRuntime(world);
  if (!rt?.grid || !rt.ring) return null;
  const target = out ?? createEcologyLocalSample(rt.grid.layout.speciesCount);
  return populateLocalSampleCached(rt.localCache, rt.grid, rt.ring, pos, rt.season, target, false);
}

/**
 * Samples and summarises an array of `RingPos` probes in one WAT/WASM batch pass (with
 * incremental dirty-tracked resident caching and `workerd`-safe TypeScript fallback).
 */
export function sampleLocalEcologyBatch(
  world: World,
  positions: readonly RingPos[],
  coordsScratch?: Float32Array,
  batchOut?: BatchSampleSummaryOutput,
): BatchSampleSummaryOutput | null {
  const rt = activeRuntime(world);
  const grid = rt?.grid;
  const ring = rt?.ring;
  if (!grid || !ring || !Array.isArray(positions)) return null;
  const n = positions.length;
  const { speciesCount } = grid.layout;
  const out = batchOut ?? createBatchSampleSummaryOutput(n, speciesCount);
  if (n <= 0) return out;
  const coords =
    coordsScratch && coordsScratch.length >= n * 2 ? coordsScratch : new Float32Array(n * 2);
  writeNormalizedCoordsBatch(rt.localCache, ring, positions, coords);
  const res = sampleAndSummarizeBatch(grid, coords, n, out);
  const sterile = rt.localCache.ringSterile;
  const hasOptionB = rt.localCache.ringHasOptionB;
  if (sterile || hasOptionB) {
    const count = Math.min(n, res.totalProducer.length);
    for (let i = 0; i < count; i++) {
      if (sterile || isEcologyNormSInOptionBWindow(ring, coords[i * 2] ?? 0)) {
        res.totalProducer[i] = 0;
        res.totalConsumer[i] = 0;
        res.dominantDensity[i] = 0;
        res.damage[i] = 0;
        res.dominantSlot[i] = -1;
        const base = i * speciesCount;
        const end = Math.min(res.densities.length, base + speciesCount);
        if (base < end) res.densities.fill(0, base, end);
      }
    }
  }
  return res;
}

/** Returns compact diagnostic status for the frame-sliced driver, or `null` when dormant. */
export function getEcologyDriverStatus(world: World): EcologyDriverStatus | null {
  const rt = activeRuntime(world);
  if (!rt?.grid) return null;
  const { cols, rows, speciesCount } = rt.grid.layout;
  return {
    ringKey: rt.grid.ringKey,
    stepIndex: rt.grid.stepIndex,
    inStep: rt.grid.inStep,
    cursorCol: rt.cursorCol,
    cols,
    rows,
    speciesCount,
    queuedDeltas: rt.queuedDeltas.length,
    queuedDamages: rt.queuedDamages.length,
    season: rt.season,
  };
}

/**
 * Serialises the active `EcologyGrid` to deterministic little-endian bytes (`encodeEcologyState`).
 * If called mid-slice (`grid.inStep === true`), finishes the remaining columns and commits
 * atomically first so the snapshot captures a clean step boundary with zero lost work.
 */
export function exportEcologySnapshot(world: World): Uint8Array | null {
  const rt = activeRuntime(world);
  const grid = rt?.grid;
  if (!rt || !grid) return null;
  if (grid.inStep) {
    const remaining = grid.layout.cols - rt.cursorCol;
    if (remaining > 0) {
      stepEcologyCols(grid, rt.cursorCol, remaining, rt.options.stepConfig);
    }
    commitEcologyStep(grid);
    markSimEcologyGridDirty(grid);
    invalidateEcologySampleCache(rt.localCache);
    rt.cursorCol = 0;
    if (rt.pendingSteps > 0) rt.pendingSteps--;
    flushQueuedImpulses(rt);
    evalSeasonForcing(grid.season, grid.stepIndex, grid.stepGameS, rt.season);
  }
  return encodeEcologyState(grid);
}

/**
 * Restores `world`'s ecology grid from binary snapshot bytes (`decodeEcologyStateInto`),
 * aborting any partial in-progress slice cleanly before atomic validation & commit.
 */
export function importEcologySnapshot(world: World, bytes: Uint8Array): boolean {
  if (!world.flags.has(ECOLOGY_SIM_FLAG)) return false;
  const rt = getOrCreateRuntime(world);
  const grid = ensureGrid(world, rt);
  if (!grid || !rt.ring) return false;
  const prevInStep = grid.inStep;
  const prevCursor = rt.cursorCol;
  grid.inStep = false;
  try {
    decodeEcologyStateInto(bytes, grid);
    markSimEcologyGridDirty(grid);
    invalidateEcologySampleCache(rt.localCache);
  } catch (err) {
    grid.inStep = prevInStep;
    rt.cursorCol = prevCursor;
    throw err;
  }
  rt.cursorCol = 0;
  rt.pendingSteps = 0;
  rt.lastClockS = ringNowS(world.clock);
  rt.lastClockMode = clockMode(world.clock);
  rt.hasClock = true;
  rt.queuedDeltas.length = 0;
  rt.queuedDamages.length = 0;
  evalSeasonForcing(grid.season, grid.stepIndex, grid.stepGameS, rt.season);
  populateLocalSampleCached(
    rt.localCache,
    grid,
    rt.ring,
    world.view.pos,
    rt.season,
    rt.localSample,
    true,
  );
  rt.hasLocalSample = true;
  return true;
}
