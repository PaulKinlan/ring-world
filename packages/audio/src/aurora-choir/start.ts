// Main-thread AudioWorklet lifecycle host for `AuroraChoirProcessor` (`arcward-aurora-choir`).
import { obs } from '@arcward/obs';
import {
  AURORA_CHOIR_PROCESSOR_NAME,
  type AuroraChoirSample,
  type AuroraChoirSampleInput,
  type AuroraChoirStats,
  type AuroraChoirTargets,
  computeAuroraChoirTargets,
  emptyAuroraChoirSample,
  mergeAuroraChoirSample,
} from './types.ts';

export interface StartAuroraChoirOptions {
  readonly initialSample?: Readonly<AuroraChoirSampleInput>;
  readonly workletUrl?: string | URL;
}

export interface AuroraChoirHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<AuroraChoirSample>;
  readonly targets: Readonly<AuroraChoirTargets>;
  setSample(patch: Readonly<AuroraChoirSampleInput> | null | undefined): AuroraChoirTargets;
  triggerCoronaGlint(strength?: number, pan?: number, pitchScale?: number): void;
  triggerEclipseChime(strength?: number, pan?: number): void;
  reset(): void;
  stats(): Promise<AuroraChoirStats>;
  stop(): void;
}

const loadedModules = new WeakMap<BaseAudioContext, Promise<void>>();

const EMPTY_STATS: AuroraChoirStats = {
  blocks: 0,
  activeVoices: 0,
  glintCount: 0,
  chimeCount: 0,
  choirEnv: 0,
  whisperEnv: 0,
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
 * Starts the procedural polar aurora & shadow-square eclipse choir AudioWorklet
 * (`arcward-aurora-choir`), connected into `destination` (e.g. `director.categoryInput('ambience')`).
 * Never closes a caller-owned `AudioContext` on `stop()`.
 */
export function startAuroraChoir(
  ctx: BaseAudioContext,
  destination: AudioNode | null = null,
  options: StartAuroraChoirOptions = {},
): AuroraChoirHandle {
  const sample = mergeAuroraChoirSample(emptyAuroraChoirSample(), options.initialSample);
  let targets = computeAuroraChoirTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const pendingStats = new Map<number, (stats: AuroraChoirStats) => void>();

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
      const created = new NodeCtor(ctx, AURORA_CHOIR_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { initialSample: { ...sample } },
      });
      created.port.onmessage = (ev: MessageEvent) => {
        const data = ev?.data as
          | { type?: string; id?: number; stats?: AuroraChoirStats }
          | undefined;
        if (data?.type !== 'stats' || typeof data.id !== 'number') return;
        const resolver = pendingStats.get(data.id);
        if (resolver) {
          pendingStats.delete(data.id);
          resolver(data.stats ?? { ...EMPTY_STATS });
        }
      };
      created.onprocessorerror = () => {
        obs.error(new Error('aurora-choir AudioWorklet processor error'), {
          where: 'audio.aurora_choir.processor',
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
        obs.error(err, { where: 'audio.aurora_choir.connect' });
        stop();
        throw err;
      }
      post({ type: 'sample', patch: { ...sample } });
    })
    .catch((err) => {
      obs.error(err, { where: 'audio.aurora_choir.init' });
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
      mergeAuroraChoirSample(sample, patch);
      targets = computeAuroraChoirTargets(sample);
      post({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerCoronaGlint(strength = 0.75, pan = 0, pitchScale = 1) {
      post({ type: 'glint', strength, pan, pitchScale });
    },
    triggerEclipseChime(strength = 0.85, pan = 0) {
      post({ type: 'chime', strength, pan });
    },
    reset() {
      post({ type: 'reset' });
    },
    stats(): Promise<AuroraChoirStats> {
      if (stopped || !node) return Promise.resolve({ ...EMPTY_STATS });
      const id = nextStatsId++;
      return new Promise<AuroraChoirStats>((resolve) => {
        pendingStats.set(id, resolve);
        post({ type: 'stats', id });
      });
    },
    stop,
  };
}
