// Cached dynamic loaders for opt-in/panel-only sim subsystems (`upcoming/forecast`, `atlas/state`)
// so `packages/sim/src/worker.ts` keeps them out of `sim-boot` cold boot (#6350).
import type { MainToSim, SimToMain } from '@arcward/core';
import { SIM_ATLAS_FLAG } from '../atlas/survey-hook.ts';
import type { World } from './types.ts';

type ForecastModule = typeof import('../upcoming/forecast.ts');
type AtlasStateModule = typeof import('../atlas/state.ts');
type ForecastRequest = Extract<MainToSim, { type: 'forecastMigrations' }>;
type LoadAtlasRequest = Extract<MainToSim, { type: 'loadAtlas' }>;
type SetWaypointRequest = Extract<MainToSim, { type: 'setWaypoint' }>;

export interface LazyRunHost {
  readonly world: World;
}

export interface LazyChannelSink {
  send(msg: SimToMain): void;
}

let forecastMod: ForecastModule | null = null;
let forecastPromise: Promise<ForecastModule> | null = null;

let atlasStateMod: AtlasStateModule | null = null;
let atlasStatePromise: Promise<AtlasStateModule> | null = null;

function loadForecastModule(): Promise<ForecastModule> {
  if (forecastMod) return Promise.resolve(forecastMod);
  forecastPromise ??= import('../upcoming/forecast.ts').then((mod) => {
    forecastMod = mod;
    return mod;
  });
  return forecastPromise;
}

function loadAtlasStateModule(): Promise<AtlasStateModule> {
  if (atlasStateMod) return Promise.resolve(atlasStateMod);
  atlasStatePromise ??= import('../atlas/state.ts').then((mod) => {
    atlasStateMod = mod;
    return mod;
  });
  return atlasStatePromise;
}

function runWithAtlasState(
  activeRun: LazyRunHost | null,
  getRun: () => LazyRunHost | null,
  fn: (mod: AtlasStateModule, world: World) => void,
): void {
  if (!activeRun?.world.flags.has(SIM_ATLAS_FLAG)) return;
  if (atlasStateMod) {
    fn(atlasStateMod, activeRun.world);
    return;
  }
  void loadAtlasStateModule().then((mod) => {
    if (getRun() !== activeRun) return;
    fn(mod, activeRun.world);
  });
}

/** Handles `loadAtlas` lazily when `?flags=sim-atlas` is active. */
export function handleLazyAtlasLoad(
  activeRun: LazyRunHost | null,
  msg: LoadAtlasRequest,
  getRun: () => LazyRunHost | null,
  channel: LazyChannelSink,
): void {
  runWithAtlasState(activeRun, getRun, (mod, world) => {
    const next = mod.handleLoadAtlas(world, msg.snapshot);
    if (next) channel.send({ v: 1, type: 'atlas', snapshot: next });
  });
}

/** Handles `setWaypoint` lazily when `?flags=sim-atlas` is active. */
export function handleLazyWaypoint(
  activeRun: LazyRunHost | null,
  msg: SetWaypointRequest,
  getRun: () => LazyRunHost | null,
): void {
  runWithAtlasState(activeRun, getRun, (mod, world) => {
    mod.handleSetWaypoint(world, msg.pos, msg.label, msg.feature);
  });
}

/** Handles `clearWaypoint` lazily when `?flags=sim-atlas` is active. */
export function handleLazyClearWaypoint(
  activeRun: LazyRunHost | null,
  id: number,
  getRun: () => LazyRunHost | null,
): void {
  runWithAtlasState(activeRun, getRun, (mod, world) => {
    mod.handleClearWaypoint(world, id);
  });
}

/** Answers `forecastMigrations`, staying synchronous when pre-init or `ecology` is disabled. */
export function handleLazyForecastMigrations(
  activeRun: LazyRunHost | null,
  req: ForecastRequest,
  getRun: () => LazyRunHost | null,
  channel: LazyChannelSink,
): void {
  if (!activeRun?.world.flags.has('ecology')) {
    channel.send({ v: 1, type: 'migrationForecast', id: req.id, available: false, places: [] });
    return;
  }
  if (forecastMod) {
    const ctx = forecastMod.migrationForecastContext(activeRun.world);
    channel.send({ v: 1, type: 'migrationForecast', ...forecastMod.forecastMigrations(ctx, req) });
    return;
  }
  void loadForecastModule().then((mod) => {
    if (getRun() !== activeRun) return;
    const ctx = mod.migrationForecastContext(activeRun.world);
    channel.send({ v: 1, type: 'migrationForecast', ...mod.forecastMigrations(ctx, req) });
  });
}
