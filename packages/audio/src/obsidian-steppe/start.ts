// Main-thread AudioWorklet lifecycle host for `ObsidianSteppeProcessor` (`arcward-obsidian-steppe`).
import { obs } from '@arcward/obs';
import {
  computeObsidianSteppeTargets,
  emptyObsidianSteppeSample,
  mergeObsidianSteppeSample,
  OBSIDIAN_STEPPE_PROCESSOR_NAME,
  type ObsidianSteppeSample,
  type ObsidianSteppeSampleInput,
  type ObsidianSteppeStats,
  type ObsidianSteppeTargets,
} from './types.ts';

export interface StartObsidianSteppeOptions {
  readonly initialSample?: Readonly<ObsidianSteppeSampleInput>;
  readonly workletUrl?: string | URL;
}

export interface ObsidianSteppeHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<ObsidianSteppeSample>;
  readonly targets: Readonly<ObsidianSteppeTargets>;
  setSample(patch: Readonly<ObsidianSteppeSampleInput> | null | undefined): ObsidianSteppeTargets;
  triggerShardClink(strength?: number, pan?: number, pitchScale?: number): void;
  triggerColumnResonance(strength?: number, pan?: number, pitchScale?: number): void;
  reset(): void;
  stats(): Promise<ObsidianSteppeStats>;
  stop(): void;
}

const loadedModules = new WeakMap<BaseAudioContext, Promise<void>>();

const EMPTY_STATS: ObsidianSteppeStats = {
  blocks: 0,
  activeVoices: 0,
  shardCount: 0,
  columnCount: 0,
  harpEnv: 0,
  humEnv: 0,
  peakAbs: 0,
};

function defaultWorkletUrl(): string {
  return new URL('./worklet.ts', import.meta.url).href;
}

function loadModule(ctx: BaseAudioContext, url: string | URL): Promise<void> {
  const existing = loadedModules.get(ctx);
  if (existing) return existing;
  if (!ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
    return Promise.reject(new Error('AudioWorklet is unavailable on this AudioContext'));
  }
  const href = typeof url === 'string' ? url : url.href;
  const p = Promise.resolve(ctx.audioWorklet.addModule(href)).catch((err: unknown) => {
    loadedModules.delete(ctx);
    throw err;
  });
  loadedModules.set(ctx, p);
  return p;
}

/**
 * Starts the procedural obsidian steppe & basalt wind-harp AudioWorklet
 * (`arcward-obsidian-steppe`), connected into `destination` (e.g. `director.categoryInput('ambience')`).
 * Never closes a caller-owned `AudioContext` on `stop()`.
 */
export function startObsidianSteppe(
  ctx: BaseAudioContext,
  destination: AudioNode | null = null,
  options: StartObsidianSteppeOptions = {},
): ObsidianSteppeHandle {
  const sample = mergeObsidianSteppeSample(emptyObsidianSteppeSample(), options.initialSample);
  let targets = computeObsidianSteppeTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const pendingStats = new Map<number, (stats: ObsidianSteppeStats) => void>();

  const post = (msg: Record<string, unknown>): void => {
    if (stopped || !node) return;
    try {
      node.port.postMessage(msg);
    } catch {
      // Port may already be detached during teardown.
    }
  };

  const resolvePendingStats = (): void => {
    for (const resolve of pendingStats.values()) {
      try {
        resolve({ ...EMPTY_STATS });
      } catch {
        // Ignore consumer callback errors.
      }
    }
    pendingStats.clear();
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    const active = node;
    node = null;
    if (active) {
      try {
        active.port.onmessage = null;
        active.port.postMessage({ type: 'stop' });
      } catch {
        // Ignore closed-port errors.
      }
      try {
        active.disconnect();
      } catch {
        // Ignore already-disconnected errors.
      }
    }
    resolvePendingStats();
  };

  const workletUrl = options.workletUrl ?? defaultWorkletUrl();
  const ready = loadModule(ctx, workletUrl)
    .then(() => {
      if (stopped) return;
      const NodeCtor = (globalThis as { AudioWorkletNode?: typeof AudioWorkletNode })
        .AudioWorkletNode;
      if (typeof NodeCtor !== 'function') {
        throw new Error('AudioWorkletNode constructor is unavailable');
      }
      const created = new NodeCtor(ctx, OBSIDIAN_STEPPE_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { initialSample: { ...sample } },
      });
      created.port.onmessage = (ev: MessageEvent) => {
        const data = ev?.data as
          | { type?: string; id?: number; stats?: ObsidianSteppeStats }
          | undefined;
        if (data?.type !== 'stats' || typeof data.id !== 'number') return;
        const resolver = pendingStats.get(data.id);
        if (resolver) {
          pendingStats.delete(data.id);
          resolver(data.stats ?? { ...EMPTY_STATS });
        }
      };
      created.onprocessorerror = () => {
        obs.error(new Error('obsidian-steppe AudioWorklet processor error'), {
          where: 'audio.obsidian_steppe.processor',
        });
        stop();
      };
      if (stopped) {
        try {
          created.port.onmessage = null;
          created.port.postMessage({ type: 'stop' });
          created.disconnect();
        } catch {
          // Ignore teardown errors.
        }
        return;
      }
      node = created;
      try {
        created.connect(destination ?? ctx.destination);
      } catch (err) {
        obs.error(err, { where: 'audio.obsidian_steppe.connect' });
        stop();
        throw err;
      }
      post({ type: 'sample', patch: { ...sample } });
    })
    .catch((err) => {
      obs.error(err, { where: 'audio.obsidian_steppe.init' });
      stop();
      throw err;
    });

  return {
    ready,
    get sample() {
      return sample;
    },
    get targets() {
      return targets;
    },
    setSample(patch) {
      mergeObsidianSteppeSample(sample, patch);
      targets = computeObsidianSteppeTargets(sample);
      post({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerShardClink(strength = 0.72, pan = 0, pitchScale = 1) {
      post({ type: 'shard', strength, pan, pitchScale });
    },
    triggerColumnResonance(strength = 0.7, pan = 0, pitchScale = 1) {
      post({ type: 'column', strength, pan, pitchScale });
    },
    reset() {
      post({ type: 'reset' });
    },
    stats(): Promise<ObsidianSteppeStats> {
      if (stopped || !node) return Promise.resolve({ ...EMPTY_STATS });
      const id = nextStatsId++;
      return new Promise<ObsidianSteppeStats>((resolve) => {
        pendingStats.set(id, resolve);
        post({ type: 'stats', id });
      });
    },
    stop,
  };
}
