// Main-thread AudioWorklet lifecycle host for `TidalEstuaryProcessor` (`arcward-tidal-estuary`).
import { obs } from '@arcward/obs';
import {
  computeTidalEstuaryTargets,
  emptyTidalEstuarySample,
  mergeTidalEstuarySample,
  TIDAL_ESTUARY_PROCESSOR_NAME,
  type TidalEstuarySample,
  type TidalEstuarySampleInput,
  type TidalEstuaryStats,
  type TidalEstuaryTargets,
} from './types.ts';

export interface StartTidalEstuaryOptions {
  readonly initialSample?: Readonly<TidalEstuarySampleInput>;
  readonly workletUrl?: string | URL;
}

export interface TidalEstuaryHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<TidalEstuarySample>;
  readonly targets: Readonly<TidalEstuaryTargets>;
  setSample(patch: Readonly<TidalEstuarySampleInput> | null | undefined): TidalEstuaryTargets;
  triggerMudBubble(strength?: number, pan?: number, pitchScale?: number): void;
  triggerMarshCall(strength?: number, pan?: number, pitchScale?: number): void;
  reset(): void;
  stats(): Promise<TidalEstuaryStats>;
  stop(): void;
}

const loadedModules = new WeakMap<BaseAudioContext, Promise<void>>();

const EMPTY_STATS: TidalEstuaryStats = {
  blocks: 0,
  activeVoices: 0,
  bubbleCount: 0,
  callCount: 0,
  tideEnv: 0,
  reedEnv: 0,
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
 * Starts the procedural coastal wetland, mangrove delta & tidal estuary AudioWorklet
 * (`arcward-tidal-estuary`), connected into `destination` (e.g. `director.categoryInput('ambience')`).
 * Never closes a caller-owned `AudioContext` on `stop()`.
 */
export function startTidalEstuary(
  ctx: BaseAudioContext,
  destination: AudioNode | null = null,
  options: StartTidalEstuaryOptions = {},
): TidalEstuaryHandle {
  const sample = mergeTidalEstuarySample(emptyTidalEstuarySample(), options.initialSample);
  let targets = computeTidalEstuaryTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const pendingStats = new Map<number, (stats: TidalEstuaryStats) => void>();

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
      const created = new NodeCtor(ctx, TIDAL_ESTUARY_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { initialSample: { ...sample } },
      });
      created.port.onmessage = (ev: MessageEvent) => {
        const data = ev?.data as
          | { type?: string; id?: number; stats?: TidalEstuaryStats }
          | undefined;
        if (data?.type !== 'stats' || typeof data.id !== 'number') return;
        const resolver = pendingStats.get(data.id);
        if (resolver) {
          pendingStats.delete(data.id);
          resolver(data.stats ?? { ...EMPTY_STATS });
        }
      };
      created.onprocessorerror = () => {
        obs.error(new Error('tidal-estuary AudioWorklet processor error'), {
          where: 'audio.tidal_estuary.processor',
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
        obs.error(err, { where: 'audio.tidal_estuary.connect' });
        stop();
        throw err;
      }
      post({ type: 'sample', patch: { ...sample } });
    })
    .catch((err) => {
      obs.error(err, { where: 'audio.tidal_estuary.init' });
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
      mergeTidalEstuarySample(sample, patch);
      targets = computeTidalEstuaryTargets(sample);
      post({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    triggerMudBubble(strength = 0.75, pan = 0, pitchScale = 1) {
      post({ type: 'bubble', strength, pan, pitchScale });
    },
    triggerMarshCall(strength = 0.7, pan = 0, pitchScale = 1) {
      post({ type: 'call', strength, pan, pitchScale });
    },
    reset() {
      post({ type: 'reset' });
    },
    stats(): Promise<TidalEstuaryStats> {
      if (stopped || !node) return Promise.resolve({ ...EMPTY_STATS });
      const id = nextStatsId++;
      return new Promise<TidalEstuaryStats>((resolve) => {
        pendingStats.set(id, resolve);
        post({ type: 'stats', id });
      });
    },
    stop,
  };
}
