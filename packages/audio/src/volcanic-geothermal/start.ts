// AudioDirector-compatible host controller for `VolcanicGeothermalProcessor`
// (`arcward-volcanic-geothermal`, 20th registered procedural AudioWorklet).
import { obs } from '@arcward/obs';
import {
  computeVolcanicGeothermalTargets,
  emptyVolcanicGeothermalSample,
  mergeVolcanicGeothermalSample,
  sanitizeVolcanicGeothermalSample,
  VOLCANIC_GEOTHERMAL_PROCESSOR_NAME,
  type VolcanicGeothermalSample,
  type VolcanicGeothermalStats,
  type VolcanicGeothermalTargets,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export interface StartVolcanicGeothermalOptions {
  readonly initialSample?: Readonly<Partial<VolcanicGeothermalSample>>;
  readonly workletUrl?: string;
}

export interface VolcanicGeothermalHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<VolcanicGeothermalSample>;
  readonly targets: Readonly<VolcanicGeothermalTargets>;
  setSample(patch: Readonly<Partial<VolcanicGeothermalSample>>): VolcanicGeothermalTargets;
  reset(): void;
  stats(): Promise<VolcanicGeothermalStats>;
  stop(): void;
}

const EMPTY_STATS: VolcanicGeothermalStats = {
  blocks: 0,
  activeBubbles: 0,
  steamEnv: 0,
  tremorEnv: 0,
  peakAbs: 0,
};

/**
 * Starts `VolcanicGeothermalProcessor` (`arcward-volcanic-geothermal`) on `ctx` and connects
 * directly into `destination` (e.g. `director.categoryInput('ambience')` or `ctx.destination`).
 * Never closes caller `ctx`.
 */
export function startVolcanicGeothermal(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartVolcanicGeothermalOptions = {},
): VolcanicGeothermalHandle {
  const sample: VolcanicGeothermalSample = sanitizeVolcanicGeothermalSample(
    opts.initialSample,
    emptyVolcanicGeothermalSample(),
  );
  let targets: VolcanicGeothermalTargets = computeVolcanicGeothermalTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: VolcanicGeothermalStats) => void>();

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
      const created = new WorkletCtor(ctx, VOLCANIC_GEOTHERMAL_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialSample: { ...sample },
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
          activeBubbles: typeof msg.activeBubbles === 'number' ? msg.activeBubbles : 0,
          steamEnv: typeof msg.steamEnv === 'number' ? msg.steamEnv : 0,
          tremorEnv: typeof msg.tremorEnv === 'number' ? msg.tremorEnv : 0,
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
        obs.event('audio.volcanic_geothermal.init', {
          generatorId: sample.generatorId,
          biomeMode: targets.biomeMode,
          mono: sample.monoAudio,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.volcanic_geothermal.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<VolcanicGeothermalSample> {
      return sample;
    },
    get targets(): Readonly<VolcanicGeothermalTargets> {
      return targets;
    },
    setSample(patch): VolcanicGeothermalTargets {
      if (stopped) return targets;
      mergeVolcanicGeothermalSample(sample, patch);
      targets = computeVolcanicGeothermalTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<VolcanicGeothermalStats> {
      if (stopped || !node) {
        return Promise.resolve({ ...EMPTY_STATS });
      }
      const id = nextStatsId++;
      return new Promise<VolcanicGeothermalStats>((resolve) => {
        statsWaiters.set(id, resolve);
        try {
          node?.port.postMessage({ type: 'stats', id });
        } catch {
          statsWaiters.delete(id);
          resolve({ ...EMPTY_STATS });
        }
      });
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      for (const resolve of statsWaiters.values()) {
        resolve({ ...EMPTY_STATS });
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
