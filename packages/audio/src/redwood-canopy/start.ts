// Main-thread AudioWorklet lifecycle host for `RedwoodCanopyProcessor` (`arcward-redwood-canopy`).
import { obs } from '@arcward/obs';
import {
  computeRedwoodCanopyTargets,
  emptyRedwoodCanopySample,
  mergeRedwoodCanopySample,
  REDWOOD_CANOPY_PROCESSOR_NAME,
  type RedwoodCanopySample,
  type RedwoodCanopySampleInput,
  type RedwoodCanopyStats,
  type RedwoodCanopyTargets,
} from './types.ts';

export interface StartRedwoodCanopyOptions {
  readonly initialSample?: Readonly<RedwoodCanopySampleInput>;
  readonly workletUrl?: string | URL;
}

export interface RedwoodCanopyHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<RedwoodCanopySample>;
  readonly targets: Readonly<RedwoodCanopyTargets>;
  setSample(patch: Readonly<RedwoodCanopySampleInput> | null | undefined): RedwoodCanopyTargets;
  triggerNeedleDrip(strength?: number, pan?: number, pitchScale?: number): void;
  triggerCanopyCall(strength?: number, pan?: number, pitchScale?: number): void;
  reset(): void;
  stats(): Promise<RedwoodCanopyStats>;
  stop(): void;
}

const loadedModules = new WeakMap<BaseAudioContext, Promise<void>>();

const EMPTY_STATS: RedwoodCanopyStats = {
  blocks: 0,
  activeVoices: 0,
  dripCount: 0,
  callCount: 0,
  needleEnv: 0,
  trunkEnv: 0,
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
 * Starts the procedural ancient redwood grove & cloud-forest canopy AudioWorklet
 * (`arcward-redwood-canopy`), connected into `destination` (e.g. `director.categoryInput('ambience')`).
 * Never closes a caller-owned `AudioContext` on `stop()`.
 */
export function startRedwoodCanopy(
  ctx: BaseAudioContext,
  destination: AudioNode | null = null,
  options: StartRedwoodCanopyOptions = {},
): RedwoodCanopyHandle {
  const sample = mergeRedwoodCanopySample(emptyRedwoodCanopySample(), options.initialSample);
  let targets = computeRedwoodCanopyTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const pendingStats = new Map<number, (stats: RedwoodCanopyStats) => void>();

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
      const created = new NodeCtor(ctx, REDWOOD_CANOPY_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { initialSample: { ...sample } },
      });
      created.port.onmessage = (ev: MessageEvent) => {
        const data = ev?.data as
          | { type?: string; id?: number; stats?: RedwoodCanopyStats }
          | undefined;
        if (data?.type !== 'stats' || typeof data.id !== 'number') return;
        const resolver = pendingStats.get(data.id);
        if (resolver) {
          pendingStats.delete(data.id);
          resolver(data.stats ?? { ...EMPTY_STATS });
        }
      };
      created.onprocessorerror = () => {
        obs.error(new Error('redwood-canopy AudioWorklet processor error'), {
          where: 'audio.redwood_canopy.processor',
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
        obs.error(err, { where: 'audio.redwood_canopy.connect' });
        stop();
        throw err;
      }
      post({ type: 'sample', patch: { ...sample } });
    })
    .catch((err) => {
      obs.error(err, { where: 'audio.redwood_canopy.init' });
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
      mergeRedwoodCanopySample(sample, patch);
      targets = computeRedwoodCanopyTargets(sample);
      post({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerNeedleDrip(strength = 0.72, pan = 0, pitchScale = 1) {
      post({ type: 'drip', strength, pan, pitchScale });
    },
    triggerCanopyCall(strength = 0.68, pan = 0, pitchScale = 1) {
      post({ type: 'call', strength, pan, pitchScale });
    },
    reset() {
      post({ type: 'reset' });
    },
    stats(): Promise<RedwoodCanopyStats> {
      if (stopped || !node) return Promise.resolve({ ...EMPTY_STATS });
      const id = nextStatsId++;
      return new Promise<RedwoodCanopyStats>((resolve) => {
        pendingStats.set(id, resolve);
        post({ type: 'stats', id });
      });
    },
    stop,
  };
}
