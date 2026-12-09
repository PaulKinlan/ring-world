// AudioDirector-compatible host controller for `WeatherAudioProcessor` (`arcward-weather-audio`).
// Named `startStormFrontAudio` to stay 100% export-disjoint from legacy `weather/start.ts` (`startWeatherAudio`).
import { obs } from '@arcward/obs';
import {
  computeStormThunderModel,
  emptyWeatherAudioParams,
  mergeWeatherAudioParams,
  type StormFrontAudioStats,
  sanitizeWeatherAudioParams,
  WEATHER_AUDIO_PROCESSOR_NAME,
  type WeatherAudioParams,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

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
  opts: StartStormFrontAudioOptions = {},
): StormFrontAudioHandle {
  const params: WeatherAudioParams = sanitizeWeatherAudioParams(
    opts.initialParams,
    emptyWeatherAudioParams(),
  );
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: StormFrontAudioStats) => void>();

  const url = opts.workletUrl ?? WORKLET_URL;
  const loadModule = (): Promise<void> => {
    if (!ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
      return Promise.reject(new Error('AudioWorklet unavailable on AudioContext'));
    }
    let promise = loadedContexts.get(ctx);
    if (!promise) {
      promise = ctx.audioWorklet.addModule(url).catch((err: unknown) => {
        loadedContexts.delete(ctx);
        throw err;
      });
      loadedContexts.set(ctx, promise);
    }
    return promise;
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
      if (stopped) return;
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
      created.port.onmessage = (ev: MessageEvent<Record<string, unknown> | null>) => {
        const msg = ev?.data;
        if (!msg || typeof msg !== 'object' || msg.type !== 'stats') return;
        const id = typeof msg.id === 'number' ? msg.id : 0;
        const resolve = statsWaiters.get(id);
        if (!resolve) return;
        statsWaiters.delete(id);
        resolve({
          blocks: typeof msg.blocks === 'number' ? msg.blocks : 0,
          activeThunder: typeof msg.activeThunder === 'number' ? msg.activeThunder : 0,
          pendingThunder: typeof msg.pendingThunder === 'number' ? msg.pendingThunder : 0,
          precipEnvelope: typeof msg.precipEnvelope === 'number' ? msg.precipEnvelope : 0,
          peakAbs: typeof msg.peakAbs === 'number' ? msg.peakAbs : 0,
        });
      };

      const target = destination ?? ctx.destination;
      try {
        created.connect(target);
      } catch (err: unknown) {
        try {
          created.port.postMessage({ type: 'stop' });
        } catch {
          // Ignore close error.
        }
        throw err;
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
      if (stopped) return;
      mergeWeatherAudioParams(params, patch);
      postQuietly({ type: 'params', patch: { ...params } });
    },
    triggerThunder(distanceM, azimuthRad = 0, intensity = 1): number {
      if (stopped) return -1;
      const model = computeStormThunderModel(distanceM, azimuthRad, params.airDensity);
      if (model.attenuation <= 0) return -1;
      postQuietly({ type: 'thunder', distanceM, azimuthRad, intensity });
      return model.delayS;
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<StormFrontAudioStats> {
      if (stopped || !node) {
        return Promise.resolve({
          blocks: 0,
          activeThunder: 0,
          pendingThunder: 0,
          precipEnvelope: 0,
          peakAbs: 0,
        });
      }
      const id = nextStatsId++;
      return new Promise<StormFrontAudioStats>((resolve) => {
        statsWaiters.set(id, resolve);
        try {
          node?.port.postMessage({ type: 'stats', id });
        } catch {
          statsWaiters.delete(id);
          resolve({
            blocks: 0,
            activeThunder: 0,
            pendingThunder: 0,
            precipEnvelope: 0,
            peakAbs: 0,
          });
        }
      });
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      for (const resolve of statsWaiters.values()) {
        resolve({
          blocks: 0,
          activeThunder: 0,
          pendingThunder: 0,
          precipEnvelope: 0,
          peakAbs: 0,
        });
      }
      statsWaiters.clear();
      if (node) {
        try {
          node.port.postMessage({ type: 'stop' });
        } catch {
          // Ignore already-closed port.
        }
        try {
          node.disconnect();
        } catch {
          // Ignore already-disconnected node.
        }
        node = null;
      }
    },
  };
}
