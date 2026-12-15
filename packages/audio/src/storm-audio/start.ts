// AudioDirector-compatible host controller for `WeatherAudioProcessor` (`arcward-weather-audio`).
// Named `startStormFrontAudio` to stay 100% export-disjoint from legacy `weather/start.ts` (`startWeatherAudio`).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
import {
  computeStormThunderModel,
  emptyWeatherAudioParams,
  mergeWeatherAudioParams,
  type StormFrontAudioStats,
  sanitizeWeatherAudioParams,
  WEATHER_AUDIO_PROCESSOR_NAME,
  type WeatherAudioParams,
} from './types.ts';
import WORKLET_URL from './worklet.ts?worker&url';

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
const STATS_TIMEOUT_MS = 500;

export interface StartStormFrontAudioOptions {
  readonly initialParams?: Readonly<Partial<WeatherAudioParams>>;
  readonly workletUrl?: string;
}

export interface StormFrontAudioHandle {
  readonly ready: Promise<void>;
  readonly params: Readonly<WeatherAudioParams>;
  setParams(patch: Readonly<Partial<WeatherAudioParams>>): void;
  /** Triggers a speed-of-sound delayed rolling thunder clap; returns delay in seconds. */
  triggerThunder(distanceM: number, azimuthRad?: number, intensity?: number): number;
  reset(): void;
  stats(): Promise<StormFrontAudioStats>;
  stop(): void;
}

/**
 * Starts `WeatherAudioProcessor` (`arcward-weather-audio`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('weather')` or `ctx.destination`). Never closes `ctx`.
 */
export function startStormFrontAudio(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartStormFrontAudioOptions | null = {},
): StormFrontAudioHandle {
  const safeOpts: StartStormFrontAudioOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const params: WeatherAudioParams = sanitizeWeatherAudioParams(
    safeOpts.initialParams,
    emptyWeatherAudioParams(),
  );
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: StormFrontAudioStats) => void>();

  const isClosed = (): boolean => ctx.state === 'closed';
  const emptyStats = (): StormFrontAudioStats => ({
    blocks: 0,
    activeThunder: 0,
    pendingThunder: 0,
    precipEnvelope: 0,
    peakAbs: 0,
  });

  const url =
    typeof safeOpts.workletUrl === 'string' && safeOpts.workletUrl.length > 0
      ? safeOpts.workletUrl
      : WORKLET_URL;
  const loadModule = (): Promise<void> => {
    if (isClosed()) {
      return Promise.reject(new Error('AudioContext is closed'));
    }
    if (!ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
      return Promise.reject(new Error('AudioWorklet unavailable on AudioContext'));
    }
    let byUrl = loadedModules.get(ctx);
    if (!byUrl) {
      byUrl = new Map<string, Promise<void>>();
      loadedModules.set(ctx, byUrl);
    }
    let promise = byUrl.get(url);
    if (!promise) {
      promise = Promise.resolve()
        .then(() => addTrustedAudioWorkletModule(ctx, url))
        .catch((err: unknown) => {
          byUrl?.delete(url);
          throw err;
        });
      byUrl.set(url, promise);
    }
    return promise;
  };

  const teardownNode = (active: AudioWorkletNode): void => {
    try {
      active.onprocessorerror = null;
    } catch {
      // Ignore handler cleanup error.
    }
    try {
      active.port.onmessage = null;
    } catch {
      // Ignore handler cleanup error.
    }
    try {
      active.port.postMessage({ type: 'stop' });
    } catch {
      // Ignore already-closed port.
    }
    try {
      active.port.close?.();
    } catch {
      // Ignore already-closed port.
    }
    try {
      active.disconnect();
    } catch {
      // Ignore already-disconnected node.
    }
  };

  const postQuietly = (msg: Record<string, unknown>): void => {
    if (!node || stopped) return;
    try {
      node.port.postMessage(msg);
    } catch {
      // Isolate closed-port errors.
    }
  };

  const ready = loadModule()
    .then(() => {
      if (stopped || isClosed()) return;
      const WorkletCtor = (globalThis as { AudioWorkletNode?: typeof AudioWorkletNode })
        .AudioWorkletNode;
      if (typeof WorkletCtor !== 'function') {
        throw new Error('AudioWorkletNode constructor unavailable');
      }
      const created = new WorkletCtor(ctx, WEATHER_AUDIO_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialParams: { ...params },
        },
      });
      created.onprocessorerror = (ev: Event) => {
        try {
          obs.error(ev, { where: 'audio.storm_front.processor' });
        } catch {
          // Isolate telemetry errors.
        }
        if (node === created) {
          node = null;
          for (const resolve of statsWaiters.values()) {
            resolve(emptyStats());
          }
          statsWaiters.clear();
          teardownNode(created);
        }
      };
      created.port.onmessage = (ev: MessageEvent<Record<string, unknown> | null>) => {
        const msg = ev?.data;
        if (!msg || typeof msg !== 'object' || msg.type !== 'stats') return;
        const id = typeof msg.id === 'number' && Number.isFinite(msg.id) ? msg.id : 0;
        const resolve = statsWaiters.get(id);
        if (!resolve) return;
        statsWaiters.delete(id);
        resolve({
          blocks: typeof msg.blocks === 'number' && Number.isFinite(msg.blocks) ? msg.blocks : 0,
          activeThunder:
            typeof msg.activeThunder === 'number' && Number.isFinite(msg.activeThunder)
              ? msg.activeThunder
              : 0,
          pendingThunder:
            typeof msg.pendingThunder === 'number' && Number.isFinite(msg.pendingThunder)
              ? msg.pendingThunder
              : 0,
          precipEnvelope:
            typeof msg.precipEnvelope === 'number' && Number.isFinite(msg.precipEnvelope)
              ? msg.precipEnvelope
              : 0,
          peakAbs:
            typeof msg.peakAbs === 'number' && Number.isFinite(msg.peakAbs) ? msg.peakAbs : 0,
        });
      };

      const target = destination ?? ctx.destination;
      try {
        created.connect(target);
      } catch (err: unknown) {
        teardownNode(created);
        throw err;
      }

      if (stopped || isClosed()) {
        teardownNode(created);
        return;
      }

      node = created;
      try {
        obs.event('audio.storm_front.init', {
          precipitation: params.precipitation,
          mono: params.mono,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.storm_front.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get params(): Readonly<WeatherAudioParams> {
      return params;
    },
    setParams(patch): void {
      if (stopped || !patch || typeof patch !== 'object') return;
      mergeWeatherAudioParams(params, patch);
      postQuietly({ type: 'params', patch: { ...params } });
    },
    triggerThunder(distanceM, azimuthRad = 0, intensity = 1): number {
      if (stopped) return -1;
      const safeDist = Number.isFinite(distanceM) ? Math.max(0, distanceM) : 1_500;
      const safeAz = Number.isFinite(azimuthRad) ? azimuthRad : 0;
      const safeInt = Number.isFinite(intensity) ? Math.max(0, Math.min(2, intensity)) : 1;
      const model = computeStormThunderModel(safeDist, safeAz, params.airDensity);
      if (model.attenuation <= 0) return -1;
      postQuietly({
        type: 'thunder',
        distanceM: safeDist,
        azimuthRad: safeAz,
        intensity: safeInt,
      });
      return model.delayS;
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<StormFrontAudioStats> {
      if (stopped || !node) {
        return Promise.resolve(emptyStats());
      }
      const id = nextStatsId++;
      return new Promise<StormFrontAudioStats>((resolve) => {
        const timeout = setTimeout(() => {
          if (!statsWaiters.delete(id)) return;
          resolve(emptyStats());
        }, STATS_TIMEOUT_MS);
        (timeout as { unref?: () => void }).unref?.();
        statsWaiters.set(id, (res) => {
          clearTimeout(timeout);
          resolve(res);
        });
        try {
          node?.port.postMessage({ type: 'stats', id });
        } catch {
          clearTimeout(timeout);
          statsWaiters.delete(id);
          resolve(emptyStats());
        }
      });
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      for (const resolve of statsWaiters.values()) {
        resolve(emptyStats());
      }
      statsWaiters.clear();
      const active = node;
      node = null;
      if (active) {
        teardownNode(active);
      }
    },
  };
}
