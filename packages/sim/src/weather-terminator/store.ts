// Dependency-free per-world WeakMap store for `?flags=terminator-weather` (#5751).
// Kept separate from `state.ts` and `field.ts` so read-only callers like `fauna/state.ts`
// never transitively pull `weather-terminator/wasm`, `craft/physics.ts`, or `craft/tuning.ts`.
import type { RingPos, RingSpec } from '@arcward/core';
import type { ClimateSample } from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import {
  TERMINATOR_WEATHER_FLAG,
  type TerminatorClimateProvider,
  type TerminatorMicroclimateOptions,
  type TerminatorMicroclimateSample,
  type TerminatorWeatherPhase,
} from './types.ts';

export interface TerminatorWeatherRuntime {
  sample: TerminatorMicroclimateSample;
  hasSample: boolean;
  climate: ClimateSample;
  hasClimate: boolean;
  climateOrigin: RingPos;
  surfaceH: number;
  lastRing: RingSpec | null;
  lastPhase: TerminatorWeatherPhase;
  climateProvider: TerminatorClimateProvider | null;
  evalOpts: TerminatorMicroclimateOptions;
}

export const terminatorWeatherRuntimes = new WeakMap<World, TerminatorWeatherRuntime>();

/** True when `?flags=terminator-weather` is enabled on `world`. */
export function terminatorWeatherEnabled(
  world: { flags: ReadonlySet<string> } | null | undefined,
): boolean {
  return Boolean(
    world?.flags &&
      typeof world.flags.has === 'function' &&
      world.flags.has(TERMINATOR_WEATHER_FLAG),
  );
}

/**
 * Latest evaluated `TerminatorMicroclimateSample` for `world`, or `null` when
 * `?flags=terminator-weather` is absent, no ring is attached, ring switched, or no tick has run yet.
 */
export function getTerminatorWeatherState(
  world: World,
): Readonly<TerminatorMicroclimateSample> | null {
  if (!terminatorWeatherEnabled(world) || !world.ring) return null;
  const rt = terminatorWeatherRuntimes.get(world);
  if (!rt?.hasSample || rt.lastRing !== world.ring) return null;
  return rt.sample;
}
