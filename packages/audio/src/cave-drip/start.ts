// Main-thread AudioWorklet lifecycle host for `CaveDripProcessor` (`arcward-cave-drip`).
import { obs } from '@arcward/obs';
import {
  CAVE_DRIP_PROCESSOR_NAME,
  type CaveDripSample,
  type CaveDripSampleInput,
  type CaveDripStats,
  type CaveDripTargets,
  computeCaveDripTargets,
  emptyCaveDripSample,
  mergeCaveDripSample,
} from './types.ts';

export interface StartCaveDripOptions {
  readonly initialSample?: Readonly<CaveDripSampleInput>;
  readonly workletUrl?: string | URL;
}

export interface CaveDripHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<CaveDripSample>;
  readonly targets: Readonly<CaveDripTargets>;
  setSample(patch: Readonly<CaveDripSampleInput> | null | undefined): CaveDripTargets;
  triggerCaveDrip(strength?: number, pan?: number, pitchScale?: number): void;
  triggerRockfallRumble(strength?: number, pan?: number): void;
  reset(): void;
  stats(): Promise<CaveDripStats>;
  stop(): void;
}

const loadedModules = new WeakMap<BaseAudioContext, Promise<void>>();

const EMPTY_STATS: CaveDripStats = {
  blocks: 0,
  activeVoices: 0,
  dripCount: 0,
  rumbleCount: 0,
  draftEnv: 0,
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
 * Starts the procedural subterranean cavern & stalactite drip AudioWorklet (`arcward-cave-drip`),
 * connected into `destination` (e.g. `director.categoryInput('ambience')`). Never closes a
 * caller-owned `AudioContext` on `stop()`.
 */
export function startCaveDrip(
  ctx: BaseAudioContext,
  destination: AudioNode | null = null,
  options: StartCaveDripOptions = {},
): CaveDripHandle {
  const sample = mergeCaveDripSample(emptyCaveDripSample(), options.initialSample);
  let targets = computeCaveDripTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const pendingStats = new Map<number, (stats: CaveDripStats) => void>();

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
        // Ignore disconnect errors.
      }
    }
    resolvePendingStats();
  };

  const url = options.workletUrl ?? defaultWorkletUrl();
  const ready = loadModule(ctx, url)
    .then(() => {
      if (stopped) return;
      const NodeCtor = (globalThis as { AudioWorkletNode?: typeof AudioWorkletNode })
        .AudioWorkletNode;
      if (typeof NodeCtor !== 'function') {
        throw new Error('AudioWorkletNode constructor is unavailable');
      }
      const created = new NodeCtor(ctx, CAVE_DRIP_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { initialSample: { ...sample } },
      });
      created.port.onmessage = (ev: MessageEvent) => {
        const data = ev?.data as { type?: string; id?: number; stats?: CaveDripStats } | undefined;
        if (data?.type !== 'stats' || typeof data.id !== 'number') return;
        const resolver = pendingStats.get(data.id);
        if (resolver) {
          pendingStats.delete(data.id);
          resolver(data.stats ?? { ...EMPTY_STATS });
        }
      };
      try {
        const targetDest = destination ?? ctx.destination;
        if (targetDest) created.connect(targetDest);
      } catch (err: unknown) {
        try {
          created.port.postMessage({ type: 'stop' });
        } catch {
          // Ignore port errors on connect failure cleanup.
        }
        try {
          created.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
        throw err;
      }
      if (stopped) {
        try {
          created.port.postMessage({ type: 'stop' });
          created.disconnect();
        } catch {
          // Ignore teardown errors.
        }
        return;
      }
      node = created;
      post({ type: 'sample', patch: { ...sample } });
    })
    .catch((err: unknown) => {
      obs.error(err, { where: 'audio.cave_drip.init' });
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
      mergeCaveDripSample(sample, patch);
      targets = computeCaveDripTargets(sample);
      post({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerCaveDrip(strength = 0.72, pan = 0, pitchScale = 1) {
      post({ type: 'drip', strength, pan, pitchScale });
    },
    triggerRockfallRumble(strength = 0.68, pan = 0) {
      post({ type: 'rumble', strength, pan });
    },
    reset() {
      post({ type: 'reset' });
    },
    stats() {
      if (stopped || !node) return Promise.resolve({ ...EMPTY_STATS });
      const id = nextStatsId++;
      return new Promise<CaveDripStats>((resolve) => {
        pendingStats.set(id, resolve);
        post({ type: 'stats', id });
      });
    },
    stop,
  };
}
