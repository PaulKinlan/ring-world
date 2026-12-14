// Per-world WeakMap runtime for `?flags=topopolis-sim` (`order: 54`).
// Strictly dormant (`0.000 ms`, zero heap allocations) whenever the flag is off OR when the
// active `World.ring` generator is not `'topopolis-v1'`.
import type { RingSpec } from '@arcward/core';
import {
  advanceTopopolisYears,
  applyTopopolisScenario,
  createTopopolisBiosphereState,
  type RingContext,
  resolveGeneratorIdForSpec,
  setTopopolisControls,
  stepTopopolisBiosphere,
  summarizeTopopolisBiosphere,
  type TopopolisBiosphereState,
  type TopopolisControlOverrides,
  type TopopolisScenarioId,
} from '@arcward/worldgen';
import { ringNowS } from '../clock/clock.ts';
import type { World } from '../core/types.ts';
import { getEcologyGrid, queueEcologyDamage } from '../ecology/state.ts';
import { isFullRingSpec } from '../player/system.ts';
import { sharedRingContext } from '../water/state.ts';
import { createTopopolisLocalEntityBuffer, stepTopopolisLocalEntities } from './local.ts';
import {
  TOPOPOLIS_SIM_FLAG,
  type TopopolisLocalEntityBuffer,
  type TopopolisSimSnapshot,
} from './types.ts';

interface TopopolisSimRuntime {
  ringRef: RingSpec | null;
  ringKey: string;
  ctx: RingContext | null;
  biosphere: TopopolisBiosphereState | null;
  local: TopopolisLocalEntityBuffer;
  hasClock: boolean;
  lastClockS: number;
  pendingMacroHours: number;
  ecologyCoupleCounter: number;
  ecologyCoupledDrops: number;
}

const runtimes = new WeakMap<World, TopopolisSimRuntime>();

function isTopopolisWorld(world: World): boolean {
  if (!world.flags.has(TOPOPOLIS_SIM_FLAG)) return false;
  const ring = world.ring;
  if (!ring || !isFullRingSpec(ring)) return false;
  return resolveGeneratorIdForSpec(ring) === 'topopolis-v1';
}

function getOrCreateRuntime(world: World): TopopolisSimRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = {
      ringRef: null,
      ringKey: '',
      ctx: null,
      biosphere: null,
      local: createTopopolisLocalEntityBuffer(),
      hasClock: false,
      lastClockS: 0,
      pendingMacroHours: 0,
      ecologyCoupleCounter: 0,
      ecologyCoupledDrops: 0,
    };
    runtimes.set(world, rt);
  }
  return rt;
}

function ensureState(world: World, rt: TopopolisSimRuntime): TopopolisSimRuntime | null {
  const ring = world.ring;
  if (!ring || !isFullRingSpec(ring)) return null;
  const key = `${ring.name}:${String(ring.seed)}:${ring.circumferenceM}:${ring.widthM}`;
  if (rt.ringRef !== ring || rt.ringKey !== key || !rt.biosphere || !rt.ctx) {
    rt.ringRef = ring;
    rt.ringKey = key;
    rt.ctx = sharedRingContext(ring);
    rt.biosphere = createTopopolisBiosphereState(ring.seed, 8);
    rt.local.count = 0;
    rt.hasClock = false;
    rt.lastClockS = 0;
    rt.pendingMacroHours = 0;
    rt.ecologyCoupleCounter = 0;
    rt.ecologyCoupledDrops = 0;
  }
  return rt;
}

function coupleStressToEcologyGrid(world: World, rt: TopopolisSimRuntime): void {
  if (!world.flags.has('ecology') || !rt.biosphere) return;
  const grid = getEcologyGrid(world);
  if (!grid || grid.layout.cols <= 0 || grid.layout.rows <= 0) return;

  rt.ecologyCoupleCounter += 1;
  if (rt.ecologyCoupleCounter % 4 !== 0) return;

  const segs = rt.biosphere.segments;
  const cols = grid.layout.cols;
  const rows = grid.layout.rows;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (!seg) continue;
    const oxygenStress = Math.max(0, 0.72 - seg.meanDissolvedOxygen) * 1.4;
    const heatStress = Math.max(0, seg.tempC - 26) * 0.08;
    const dispersalStress = rt.biosphere.governor.activeDispersalPulse * 0.35;
    const stress = Math.min(1, oxygenStress + heatStress + dispersalStress);
    if (stress <= 0.06) continue;
    const col = Math.min(cols - 1, Math.floor((i * cols) / Math.max(1, segs.length)));
    const row = Math.min(rows - 1, Math.floor(rows * 0.5));
    const dmgQ16 = Math.min(65_535, Math.round(stress * 28_000));
    if (queueEcologyDamage(world, col, row, dmgQ16)) {
      rt.ecologyCoupledDrops += 1;
    }
  }
}

/** Returns true when `topopolis-sim` is active for this `world` (`?flags=topopolis-sim` + `topopolis-v1`). */
export function topopolisSimEnabled(world: World): boolean {
  return isTopopolisWorld(world);
}

/**
 * Steps the coupled frame-sliced macro topopolis biosphere, 96-slot SoA local entities,
 * and optional `@arcward/sim` EcologyGrid damage propagation.
 * Completely inert (`0.000 ms`, zero allocations) when dormant or on non-topopolis worlds.
 */
export function stepTopopolisSim(world: World, dtS: number): void {
  if (!isTopopolisWorld(world)) return;
  const rt = ensureState(world, getOrCreateRuntime(world));
  if (!rt?.biosphere || !rt.ctx) return;

  const nowS = ringNowS(world.clock);
  if (!rt.hasClock) {
    rt.lastClockS = nowS;
    rt.hasClock = true;
  }
  const rawDeltaS =
    Number.isFinite(nowS - rt.lastClockS) && nowS >= rt.lastClockS
      ? nowS - rt.lastClockS
      : Math.max(0, Number.isFinite(dtS) ? dtS : 1 / 60);
  rt.lastClockS = nowS;

  // Map simulated seconds + small tick progression cleanly into bounded frame-sliced macro steps.
  const accelHours = Math.max(0.05, (rawDeltaS / 3600) * 180);
  rt.pendingMacroHours = Math.min(48, rt.pendingMacroHours + accelHours);

  let slices = 0;
  while (rt.pendingMacroHours >= 1 && slices < 2) {
    const stepH = Math.min(6, rt.pendingMacroHours);
    stepTopopolisBiosphere(rt.biosphere, stepH);
    rt.pendingMacroHours -= stepH;
    slices++;
  }

  stepTopopolisLocalEntities(rt.local, rt.ctx, rt.biosphere, world.view.pos, dtS);
  coupleStressToEcologyGrid(world, rt);
}

/** Applies a named fault or policy scenario to the active topopolis world simulation. */
export function setTopopolisSimScenario(world: World, scenarioId: TopopolisScenarioId): boolean {
  if (!isTopopolisWorld(world)) return false;
  const rt = ensureState(world, getOrCreateRuntime(world));
  if (!rt?.biosphere) return false;
  applyTopopolisScenario(rt.biosphere, scenarioId);
  return true;
}

/** Updates manual control overrides on the active topopolis world simulation. */
export function setTopopolisSimControls(
  world: World,
  overrides: Partial<TopopolisControlOverrides>,
): boolean {
  if (!isTopopolisWorld(world)) return false;
  const rt = ensureState(world, getOrCreateRuntime(world));
  if (!rt?.biosphere) return false;
  setTopopolisControls(rt.biosphere, overrides);
  return true;
}

/** Advances the active topopolis biosphere simulation forward by `years`. */
export function jumpTopopolisSimYears(world: World, years: number): boolean {
  if (!isTopopolisWorld(world)) return false;
  const rt = ensureState(world, getOrCreateRuntime(world));
  if (!rt?.biosphere) return false;
  advanceTopopolisYears(rt.biosphere, years);
  return true;
}

/** Returns a diagnostic snapshot of the topopolis simulation, or `null` when dormant. */
export function getTopopolisSimSnapshot(world: World): TopopolisSimSnapshot | null {
  if (!isTopopolisWorld(world)) return null;
  const rt = ensureState(world, getOrCreateRuntime(world));
  if (!rt?.biosphere) return null;
  return {
    active: true,
    generatorId: 'topopolis-v1',
    summary: summarizeTopopolisBiosphere(rt.biosphere),
    state: rt.biosphere,
    localCount: rt.local.count,
    pendingMacroSteps: Math.floor(rt.pendingMacroHours),
    ecologyCoupledDrops: rt.ecologyCoupledDrops,
  };
}

/** Returns the live 96-slot SoA local entity buffer, or `null` when dormant. */
export function getTopopolisLocalEntities(world: World): TopopolisLocalEntityBuffer | null {
  if (!isTopopolisWorld(world)) return null;
  const rt = ensureState(world, getOrCreateRuntime(world));
  return rt ? rt.local : null;
}

/** Clears cached WeakMap runtime state for tests. */
export function resetTopopolisSim(world: World): void {
  runtimes.delete(world);
}
