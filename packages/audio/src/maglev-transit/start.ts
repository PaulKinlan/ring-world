// AudioDirector-compatible host controller for `TransitMaglevProcessor`
// (`arcward-transit-maglev`, M4 Under-Floor Tube & Rim-Wall Maglev Transit AudioWorklet).
import { obs } from '@arcward/obs';
import {
  computeTransitMaglevTargets,
  emptyTransitMaglevSample,
  mergeTransitMaglevSample,
  sanitizeTransitMaglevSample,
  TRANSIT_MAGLEV_PROCESSOR_NAME,
  type TransitMaglevSample,
  type TransitMaglevSampleInput,
  type TransitMaglevStats,
  type TransitMaglevTargets,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export interface StartTransitMaglevOptions {
  readonly initialSample?: Readonly<TransitMaglevSampleInput>;
  readonly workletUrl?: string;
}

export interface TransitMaglevHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<TransitMaglevSample>;
  readonly targets: Readonly<TransitMaglevTargets>;
  setSample(patch: Readonly<TransitMaglevSampleInput>): TransitMaglevTargets;
  triggerStationDetent(strength?: number, pan?: number): void;
  reset(): void;
  stats(): Promise<TransitMaglevStats>;
  stop(): void;
}

const EMPTY_STATS: TransitMaglevStats = {
  blocks: 0,
  activeDetents: 0,
  detentCount: 0,
  coilEnv: 0,
  tubeEnv: 0,
  rimEnv: 0,
  peakAbs: 0,
};

/**
 * Starts `TransitMaglevProcessor` (`arcward-transit-maglev`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('craft')` or `ctx.destination`).
 * Never closes caller `ctx`.
 */
export function startTransitMaglev(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartTransitMaglevOptions = {},
): TransitMaglevHandle {
  const sample: TransitMaglevSample = sanitizeTransitMaglevSample(
    opts.initialSample,
    emptyTransitMaglevSample(),
  );
  let targets: TransitMaglevTargets = computeTransitMaglevTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: TransitMaglevStats) => void>();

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
      const created = new WorkletCtor(ctx, TRANSIT_MAGLEV_PROCESSOR_NAME, {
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
          activeDetents: typeof msg.activeDetents === 'number' ? msg.activeDetents : 0,
          detentCount: typeof msg.detentCount === 'number' ? msg.detentCount : 0,
          coilEnv: typeof msg.coilEnv === 'number' ? msg.coilEnv : 0,
          tubeEnv: typeof msg.tubeEnv === 'number' ? msg.tubeEnv : 0,
          rimEnv: typeof msg.rimEnv === 'number' ? msg.rimEnv : 0,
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
        obs.event('audio.transit_maglev.init', {
          lineMode: sample.lineMode,
          cabinPressurized: sample.cabinPressurized,
          mono: sample.monoAudio,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.transit_maglev.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<TransitMaglevSample> {
      return sample;
    },
    get targets(): Readonly<TransitMaglevTargets> {
      return targets;
    },
    setSample(patch): TransitMaglevTargets {
      if (stopped) return targets;
      mergeTransitMaglevSample(sample, patch);
      targets = computeTransitMaglevTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerStationDetent(strength = 0.8, pan = 0): void {
      if (stopped) return;
      postQuietly({ type: 'detent', strength, pan });
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<TransitMaglevStats> {
      if (stopped || !node) {
        return Promise.resolve({ ...EMPTY_STATS });
      }
      const id = nextStatsId++;
      return new Promise<TransitMaglevStats>((resolve) => {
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
