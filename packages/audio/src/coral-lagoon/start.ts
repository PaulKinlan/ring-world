// Main-thread AudioWorklet lifecycle host for `CoralLagoonProcessor` (`arcward-coral-lagoon`).
import { obs } from '@arcward/obs';
import {
  CORAL_LAGOON_PROCESSOR_NAME,
  type CoralLagoonSample,
  type CoralLagoonSampleInput,
  type CoralLagoonStats,
  type CoralLagoonTargets,
  computeCoralLagoonTargets,
  emptyCoralLagoonSample,
  mergeCoralLagoonSample,
} from './types.ts';

export interface StartCoralLagoonOptions {
  readonly initialSample?: Readonly<CoralLagoonSampleInput>;
  readonly workletUrl?: string | URL;
}

export interface CoralLagoonHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<CoralLagoonSample>;
  readonly targets: Readonly<CoralLagoonTargets>;
  setSample(patch: Readonly<CoralLagoonSampleInput> | null | undefined): CoralLagoonTargets;
  triggerShrimpSnap(strength?: number, pan?: number, pitchScale?: number): void;
  triggerReefBubble(strength?: number, pan?: number, pitchScale?: number): void;
  reset(): void;
  stats(): Promise<CoralLagoonStats>;
  stop(): void;
}

const loadedModules = new WeakMap<BaseAudioContext, Promise<void>>();

const EMPTY_STATS: CoralLagoonStats = {
  blocks: 0,
  activeVoices: 0,
  shrimpCount: 0,
  bubbleCount: 0,
  surfEnv: 0,
  swellEnv: 0,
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
 * Starts the procedural coral lagoon & reef snapping-shrimp AudioWorklet
 * (`arcward-coral-lagoon`), connected into `destination` (e.g. `director.categoryInput('ambience')`).
 * Never closes a caller-owned `AudioContext` on `stop()`.
 */
export function startCoralLagoon(
  ctx: BaseAudioContext,
  destination: AudioNode | null = null,
  options: StartCoralLagoonOptions | null | undefined = {},
): CoralLagoonHandle {
  const safeOpts: StartCoralLagoonOptions = options && typeof options === 'object' ? options : {};
  const sample = mergeCoralLagoonSample(emptyCoralLagoonSample(), safeOpts.initialSample);
  let targets = computeCoralLagoonTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const pendingStats = new Map<number, (stats: CoralLagoonStats) => void>();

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

  const workletUrl = safeOpts.workletUrl ?? defaultWorkletUrl();
  const ready = loadModule(ctx, workletUrl)
    .then(() => {
      if (stopped) return;
      if (typeof AudioWorkletNode !== 'function') {
        throw new Error('AudioWorkletNode is unavailable in this environment');
      }
      const created = new AudioWorkletNode(ctx, CORAL_LAGOON_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { initialSample: { ...sample } },
      });
      if (stopped) {
        try {
          created.port.postMessage({ type: 'stop' });
          created.disconnect();
        } catch {
          // Ignore teardown errors.
        }
        return;
      }
      created.port.onmessage = (ev: MessageEvent<unknown>) => {
        const msg = ev?.data as { type?: string; id?: number; stats?: CoralLagoonStats } | null;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'stats' && typeof msg.id === 'number') {
          const resolve = pendingStats.get(msg.id);
          if (resolve) {
            pendingStats.delete(msg.id);
            resolve(msg.stats ?? { ...EMPTY_STATS });
          }
        }
      };
      if (destination) {
        created.connect(destination);
      }
      node = created;
      post({ type: 'sample', patch: { ...sample } });
    })
    .catch((err: unknown) => {
      try {
        obs.error('audio.coral-lagoon', {
          message: err instanceof Error ? err.message : String(err),
        });
      } catch {
        // Isolate telemetry failures.
      }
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
    setSample(patch: Readonly<CoralLagoonSampleInput> | null | undefined): CoralLagoonTargets {
      mergeCoralLagoonSample(sample, patch);
      targets = computeCoralLagoonTargets(sample);
      if (patch && typeof patch === 'object') {
        post({ type: 'sample', patch: { ...sample } });
      }
      return targets;
    },
    triggerShrimpSnap(strength = 0.72, pan = 0, pitchScale = 1): void {
      post({ type: 'shrimp', strength, pan, pitchScale });
    },
    triggerReefBubble(strength = 0.7, pan = 0, pitchScale = 1): void {
      post({ type: 'bubble', strength, pan, pitchScale });
    },
    reset(): void {
      post({ type: 'reset' });
    },
    stats(): Promise<CoralLagoonStats> {
      if (stopped || !node) return Promise.resolve({ ...EMPTY_STATS });
      const id = nextStatsId++;
      return new Promise<CoralLagoonStats>((resolve) => {
        pendingStats.set(id, resolve);
        post({ type: 'stats', id });
      });
    },
    stop,
  };
}
