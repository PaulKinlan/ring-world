// Worker RPC client for migration forecasts (#5053, #5990) plus flag & watched-place helpers.
import {
  MAX_FORECAST_PLACES,
  type MainToSim,
  type MigrationForecastResult,
  type RingSpec,
} from '@arcward/core';
import { TERMINATOR_WEATHER_FLAG, type UpcomingKind } from '@arcward/sim';
import { ECOLOGY_FLAG, WEATHER_FLAG } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { resolveCuratedLandmarks } from '../waypoints/model.ts';
import { loadCustomWaypoints } from '../waypoints/storage.ts';
import type { SourceStatus } from './calendar.ts';
import type { WatchedPlace } from './model.ts';
import type { PlaceRow } from './panel.ts';
import { type StorageLike, sanitizePlaceName } from './store.ts';

export function kindsForFlags(flags: readonly string[] | undefined): UpcomingKind[] {
  const list = Array.isArray(flags) ? flags : [];
  const kinds: UpcomingKind[] = ['eclipse', 'first-light'];
  if (list.includes(WEATHER_FLAG) || list.includes(TERMINATOR_WEATHER_FLAG)) {
    kinds.push('shadow-edge');
  }
  if (list.includes(WEATHER_FLAG) || list.includes(ECOLOGY_FLAG)) {
    kinds.push('season-turn');
  }
  if (list.includes(WEATHER_FLAG)) kinds.push('storm');
  if (list.includes(WEATHER_FLAG) || list.includes(ECOLOGY_FLAG) || list.includes('season-look')) {
    kinds.push('flowering');
  }
  return kinds;
}

export function offeredPlacesFor(
  spec: RingSpec | undefined,
  cairns: readonly WatchedPlace[],
  storage: StorageLike | null,
): WatchedPlace[] {
  if (!spec) return [];
  const out: WatchedPlace[] = [...cairns];
  for (const pin of loadCustomWaypoints(spec.name, spec.ringClass, storage as never)) {
    out.push({
      id: `pin:${pin.id}`,
      name: sanitizePlaceName(pin.name),
      source: 'pin',
      pos: pin.pos,
    });
  }
  for (const lm of resolveCuratedLandmarks(spec)) {
    out.push({ id: lm.id, name: sanitizePlaceName(lm.name), source: 'landmark', pos: lm.pos });
  }
  return out;
}

export function placeCandidateRows(
  watched: readonly WatchedPlace[],
  offered: readonly WatchedPlace[],
): PlaceRow[] {
  const rows = new Map<string, PlaceRow>();
  const add = (p: WatchedPlace, isWatched: boolean): void => {
    if (!rows.has(p.id)) {
      rows.set(p.id, { id: p.id, name: p.name, source: p.source, watched: isWatched });
    }
  };
  for (const p of watched) add(p, true);
  for (const p of offered) add(p, false);
  return [...rows.values()];
}

interface MigrationForecastClient {
  ask(
    sim: App['sim'] | undefined,
    flags: readonly string[],
    places: readonly WatchedPlace[],
    fromS: number,
    toS: number,
  ): Promise<{ readonly result: MigrationForecastResult | null; readonly status: SourceStatus }>;
  cancelPending(): void;
  dispose(): void;
}

export function createMigrationForecastClient(timeoutMs: number): MigrationForecastClient {
  let forecastId = 0;
  let boundSim: App['sim'] | undefined;
  let offListener: (() => void) | undefined;
  const waiting = new Map<
    number,
    {
      resolve: (v: {
        readonly result: MigrationForecastResult | null;
        readonly status: SourceStatus;
      }) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const settle = (
    id: number,
    result: MigrationForecastResult | null,
    status: SourceStatus,
  ): void => {
    const entry = waiting.get(id);
    if (!entry) return;
    waiting.delete(id);
    clearTimeout(entry.timer);
    entry.resolve({ result, status });
  };

  const cancelPending = (): void => {
    for (const id of [...waiting.keys()]) settle(id, null, 'unavailable');
  };

  return {
    ask(sim, flags, places, fromS, toS) {
      if (
        !flags.includes(ECOLOGY_FLAG) ||
        typeof sim?.send !== 'function' ||
        typeof sim.on !== 'function'
      ) {
        return Promise.resolve({ result: null, status: 'disabled' });
      }
      if (places.length === 0) return Promise.resolve({ result: null, status: 'ready' });
      if (boundSim !== sim) {
        offListener?.();
        boundSim = sim;
        offListener = sim.on('migrationForecast', (m) => {
          if (typeof m?.id === 'number') settle(m.id, m, m.available ? 'ready' : 'unavailable');
        });
      }
      const id = ++forecastId;
      return new Promise((resolve) => {
        const timer = setTimeout(() => settle(id, null, 'timeout'), timeoutMs);
        waiting.set(id, { resolve, timer });
        const message: MainToSim = {
          v: 1,
          type: 'forecastMigrations',
          id,
          places: places.slice(0, MAX_FORECAST_PLACES).map((p) => ({ id: p.id, pos: p.pos })),
          fromS,
          toS,
          maxPerPlace: 4,
        };
        try {
          sim.send(message);
        } catch {
          settle(id, null, 'unavailable');
        }
      });
    },
    cancelPending,
    dispose() {
      cancelPending();
      offListener?.();
      offListener = undefined;
      boundSim = undefined;
    },
  };
}
