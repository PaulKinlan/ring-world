// AudioDirector-compatible host controller for `WaterAcousticsProcessor` (`arcward-water-acoustics`).
import { obs } from '@arcward/obs';
import {
  computeWaterAcousticsTargets,
  emptyWaterAcousticsSample,
  mergeWaterAcousticsSample,
  sanitizeWaterAcousticsSample,
  WATER_ACOUSTICS_PROCESSOR_NAME,
  type WaterAcousticsSample,
  type WaterAcousticsStats,
  type WaterAcousticsTargets,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export interface StartWaterAcousticsOptions {
  readonly initialSample?: Readonly<Partial<WaterAcousticsSample>>;
  readonly workletUrl?: string;
}

export interface WaterAcousticsHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<WaterAcousticsSample>;
  readonly targets: Readonly<WaterAcousticsTargets>;
  setSample(patch: Readonly<Partial<WaterAcousticsSample>>): WaterAcousticsTargets;
  reset(): void;
  stats(): Promise<WaterAcousticsStats>;
  stop(): void;
}

/**
 * Starts `WaterAcousticsProcessor` (`arcward-water-acoustics`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('soundscape')` or `ctx.destination`). Never closes `ctx`.
 */
export function startWaterAcoustics(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartWaterAcousticsOptions = {},
): WaterAcousticsHandle {
  const sample: WaterAcousticsSample = sanitizeWaterAcousticsSample(
    opts.initialSample,
    emptyWaterAcousticsSample(),
  );
  let targets: WaterAcousticsTargets = computeWaterAcousticsTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: WaterAcousticsStats) => void>();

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
      const created = new WorkletCtor(ctx, WATER_ACOUSTICS_PROCESSOR_NAME, {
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
          whaleActive: Boolean(msg.whaleActive),
          hydrophoneEnv: typeof msg.hydrophoneEnv === 'number' ? msg.hydrophoneEnv : 0,
          cascadeEnv: typeof msg.cascadeEnv === 'number' ? msg.cascadeEnv : 0,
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
        obs.event('audio.water_acoustics.init', {
          submerged: targets.submerged,
          mono: sample.monoAudio,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.water_acoustics.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<WaterAcousticsSample> {
      return sample;
    },
    get targets(): Readonly<WaterAcousticsTargets> {
      return targets;
    },
    setSample(patch): WaterAcousticsTargets {
      if (stopped) return targets;
      mergeWaterAcousticsSample(sample, patch);
      targets = computeWaterAcousticsTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<WaterAcousticsStats> {
      if (stopped || !node) {
        return Promise.resolve({
          blocks: 0,
          activeBubbles: 0,
          whaleActive: false,
          hydrophoneEnv: 0,
          cascadeEnv: 0,
          peakAbs: 0,
        });
      }
      const id = nextStatsId++;
      return new Promise<WaterAcousticsStats>((resolve) => {
        statsWaiters.set(id, resolve);
        try {
          node?.port.postMessage({ type: 'stats', id });
        } catch {
          statsWaiters.delete(id);
          resolve({
            blocks: 0,
            activeBubbles: 0,
            whaleActive: false,
            hydrophoneEnv: 0,
            cascadeEnv: 0,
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
          activeBubbles: 0,
          whaleActive: false,
          hydrophoneEnv: 0,
          cascadeEnv: 0,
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
