// AudioDirector-compatible host controller for `AlpineGlacierProcessor`
// (`arcward-alpine-glacier`, 21st registered procedural AudioWorklet).
import { obs } from '@arcward/obs';
import {
  ALPINE_GLACIER_PROCESSOR_NAME,
  type AlpineGlacierSample,
  type AlpineGlacierSampleInput,
  type AlpineGlacierStats,
  type AlpineGlacierTargets,
  computeAlpineGlacierTargets,
  emptyAlpineGlacierSample,
  mergeAlpineGlacierSample,
  sanitizeAlpineGlacierSample,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export interface StartAlpineGlacierOptions {
  readonly initialSample?: Readonly<AlpineGlacierSampleInput>;
  readonly workletUrl?: string;
}

export interface AlpineGlacierHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<AlpineGlacierSample>;
  readonly targets: Readonly<AlpineGlacierTargets>;
  setSample(patch: Readonly<AlpineGlacierSampleInput>): AlpineGlacierTargets;
  triggerCalving(strength?: number, pan?: number): void;
  reset(): void;
  stats(): Promise<AlpineGlacierStats>;
  stop(): void;
}

const EMPTY_STATS: AlpineGlacierStats = {
  blocks: 0,
  calvingCount: 0,
  activeRivulets: 0,
  spindriftEnv: 0,
  creakEnv: 0,
  peakAbs: 0,
};

/**
 * Starts `AlpineGlacierProcessor` (`arcward-alpine-glacier`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('ambience')` or `ctx.destination`). Never closes `ctx`.
 */
export function startAlpineGlacier(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartAlpineGlacierOptions = {},
): AlpineGlacierHandle {
  const sample: AlpineGlacierSample = sanitizeAlpineGlacierSample(
    opts.initialSample,
    emptyAlpineGlacierSample(),
  );
  let targets: AlpineGlacierTargets = computeAlpineGlacierTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: AlpineGlacierStats) => void>();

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
      const created = new WorkletCtor(ctx, ALPINE_GLACIER_PROCESSOR_NAME, {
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
          calvingCount: typeof msg.calvingCount === 'number' ? msg.calvingCount : 0,
          activeRivulets: typeof msg.activeRivulets === 'number' ? msg.activeRivulets : 0,
          spindriftEnv: typeof msg.spindriftEnv === 'number' ? msg.spindriftEnv : 0,
          creakEnv: typeof msg.creakEnv === 'number' ? msg.creakEnv : 0,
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
        obs.event('audio.alpine_glacier.init', {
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
          obs.error(err, { where: 'audio.alpine_glacier.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<AlpineGlacierSample> {
      return sample;
    },
    get targets(): Readonly<AlpineGlacierTargets> {
      return targets;
    },
    setSample(patch): AlpineGlacierTargets {
      if (stopped) return targets;
      mergeAlpineGlacierSample(sample, patch);
      targets = computeAlpineGlacierTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerCalving(strength = 0.85, pan = 0): void {
      if (stopped) return;
      postQuietly({ type: 'calving', strength, pan });
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<AlpineGlacierStats> {
      if (stopped || !node) {
        return Promise.resolve({ ...EMPTY_STATS });
      }
      const id = nextStatsId++;
      return new Promise<AlpineGlacierStats>((resolve) => {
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
