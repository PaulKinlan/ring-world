// Headless/Node fallback acoustic prober loaded ONLY when `typeof Worker !== 'function'` or
// worker creation fails. Never imported on the browser main thread when Web Workers exist.
import type { RingPos, RingSpec } from '@arcward/core';
import {
  type BuildersHallQueries,
  computeBuildersHallResonance,
  createBuildersHallCache,
  createWorldgenBuildersHallQueries,
  type WorldgenBuildersHallModule,
} from './builders-hall.ts';
import {
  type AcousticWorldQueries,
  createWorldgenAcousticQueries,
  probeWorldAcoustics,
  type WorldAcousticProbe,
  type WorldgenAcousticModule,
} from './world-probe.ts';

export interface FallbackAcousticProber {
  probe(
    spec: RingSpec,
    pos: RingPos,
    yawRad: number,
    airDensity: number,
    airThicknessM: number,
  ): { readonly probe: WorldAcousticProbe | undefined; readonly hallResonance: number };
  reset(): void;
}

export async function createFallbackAcousticProber(): Promise<FallbackAcousticProber> {
  const worldgen: WorldgenAcousticModule & WorldgenBuildersHallModule = await import(
    './world-probe-fallback-shim.ts'
  );
  let cachedSpec: RingSpec | undefined;
  let cachedQueries: AcousticWorldQueries | null = null;
  let cachedHallQueries: BuildersHallQueries | null = null;
  const hallCache = createBuildersHallCache();

  return {
    probe(spec, pos, yawRad, airDensity, airThicknessM) {
      if (cachedSpec !== spec) {
        cachedSpec = spec;
        try {
          cachedQueries = createWorldgenAcousticQueries(worldgen, spec);
        } catch {
          cachedQueries = null;
        }
        try {
          cachedHallQueries = createWorldgenBuildersHallQueries(worldgen, spec);
        } catch {
          cachedHallQueries = null;
        }
      }
      let probe: WorldAcousticProbe | undefined;
      if (cachedQueries) {
        try {
          probe = probeWorldAcoustics(spec, pos, yawRad, cachedQueries);
        } catch {
          probe = undefined;
        }
      }
      let hallResonance = 0;
      if (cachedHallQueries) {
        try {
          hallResonance = computeBuildersHallResonance({
            spec,
            pos,
            airDensity,
            airThicknessM,
            groundH: probe?.groundH,
            queries: cachedHallQueries,
            cache: hallCache,
          });
        } catch {
          hallResonance = 0;
        }
      }
      return { probe, hallResonance };
    },
    reset() {
      cachedSpec = undefined;
      cachedQueries = null;
      cachedHallQueries = null;
    },
  };
}
