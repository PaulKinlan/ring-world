// AudioDirector-compatible host controller for `DesertCanyonProcessor`
// (`arcward-desert-canyon`, 22nd registered procedural AudioWorklet).
import { obs } from '@arcward/obs';
import {
  computeDesertCanyonTargets,
  DESERT_CANYON_PROCESSOR_NAME,
  type DesertCanyonSample,
  type DesertCanyonSampleInput,
  type DesertCanyonStats,
  type DesertCanyonTargets,
  emptyDesertCanyonSample,
  mergeDesertCanyonSample,
  sanitizeDesertCanyonSample,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export interface StartDesertCanyonOptions {
  readonly initialSample?: Readonly<DesertCanyonSampleInput>;
  readonly workletUrl?: string;
}

export interface DesertCanyonHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<DesertCanyonSample>;
  readonly targets: Readonly<DesertCanyonTargets>;
  setSample(patch: Readonly<DesertCanyonSampleInput>): DesertCanyonTargets;
  triggerCrackle(strength?: number, pan?: number): void;
  reset(): void;
  stats(): Promise<DesertCanyonStats>;
  stop(): void;
}

const EMPTY_STATS: DesertCanyonStats = {
  blocks: 0,
  activeCrackles: 0,
  crackleCount: 0,
  duneEnv: 0,
  whistleEnv: 0,
  saltationEnv: 0,
  peakAbs: 0,
};

/**
 * Starts `DesertCanyonProcessor` (`arcward-desert-canyon`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('ambience')` or `ctx.destination`).
 * Never closes caller `ctx`.
 */
export function startDesertCanyon(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartDesertCanyonOptions = {},
): DesertCanyonHandle {
  const sample: DesertCanyonSample = sanitizeDesertCanyonSample(
    opts.initialSample,
    emptyDesertCanyonSample(),
  );
  let targets: DesertCanyonTargets = computeDesertCanyonTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: DesertCanyonStats) => void>();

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
      const created = new WorkletCtor(ctx, DESERT_CANYON_PROCESSOR_NAME, {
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
          activeCrackles: typeof msg.activeCrackles === 'number' ? msg.activeCrackles : 0,
          crackleCount: typeof msg.crackleCount === 'number' ? msg.crackleCount : 0,
          duneEnv: typeof msg.duneEnv === 'number' ? msg.duneEnv : 0,
          whistleEnv: typeof msg.whistleEnv === 'number' ? msg.whistleEnv : 0,
          saltationEnv: typeof msg.saltationEnv === 'number' ? msg.saltationEnv : 0,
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
        obs.event('audio.desert_canyon.init', {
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
          obs.error(err, { where: 'audio.desert_canyon.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<DesertCanyonSample> {
      return sample;
    },
    get targets(): Readonly<DesertCanyonTargets> {
      return targets;
    },
    setSample(patch): DesertCanyonTargets {
      if (stopped) return targets;
      mergeDesertCanyonSample(sample, patch);
      targets = computeDesertCanyonTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerCrackle(strength = 0.75, pan = 0): void {
      if (stopped) return;
      postQuietly({ type: 'crackle', strength, pan });
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<DesertCanyonStats> {
      if (stopped || !node) {
        return Promise.resolve({ ...EMPTY_STATS });
      }
      const id = nextStatsId++;
      return new Promise<DesertCanyonStats>((resolve) => {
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
