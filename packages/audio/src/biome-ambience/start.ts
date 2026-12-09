// AudioDirector-compatible host controller for `BiomeAmbienceProcessor` (`arcward-biome-ambience`).
import { obs } from '@arcward/obs';
import {
  BIOME_AMBIENCE_PROCESSOR_NAME,
  type BiomeAmbienceSample,
  type BiomeAmbienceStats,
  type BiomeAmbienceTargets,
  computeBiomeAmbienceTargets,
  emptyBiomeAmbienceSample,
  mergeBiomeAmbienceSample,
  sanitizeBiomeAmbienceSample,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export interface StartBiomeAmbienceOptions {
  readonly initialSample?: Readonly<Partial<BiomeAmbienceSample>>;
  readonly workletUrl?: string;
}

export interface BiomeAmbienceHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<BiomeAmbienceSample>;
  readonly targets: Readonly<BiomeAmbienceTargets>;
  setSample(patch: Readonly<Partial<BiomeAmbienceSample>>): BiomeAmbienceTargets;
  reset(): void;
  stats(): Promise<BiomeAmbienceStats>;
  stop(): void;
}

/**
 * Starts `BiomeAmbienceProcessor` (`arcward-biome-ambience`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('ambience')` or `ctx.destination`). Never closes `ctx`.
 */
export function startBiomeAmbience(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartBiomeAmbienceOptions = {},
): BiomeAmbienceHandle {
  const sample: BiomeAmbienceSample = sanitizeBiomeAmbienceSample(
    opts.initialSample,
    emptyBiomeAmbienceSample(),
  );
  let targets: BiomeAmbienceTargets = computeBiomeAmbienceTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: BiomeAmbienceStats) => void>();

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
      const created = new WorkletCtor(ctx, BIOME_AMBIENCE_PROCESSOR_NAME, {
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
          activeChirps: typeof msg.activeChirps === 'number' ? msg.activeChirps : 0,
          coastalEnv: typeof msg.coastalEnv === 'number' ? msg.coastalEnv : 0,
          canopyEnv: typeof msg.canopyEnv === 'number' ? msg.canopyEnv : 0,
          alpineEnv: typeof msg.alpineEnv === 'number' ? msg.alpineEnv : 0,
          axialEnv: typeof msg.axialEnv === 'number' ? msg.axialEnv : 0,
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
        obs.event('audio.biome_ambience.init', {
          ends: sample.ends,
          mono: sample.monoAudio,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.biome_ambience.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<BiomeAmbienceSample> {
      return sample;
    },
    get targets(): Readonly<BiomeAmbienceTargets> {
      return targets;
    },
    setSample(patch): BiomeAmbienceTargets {
      if (stopped) return targets;
      mergeBiomeAmbienceSample(sample, patch);
      targets = computeBiomeAmbienceTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<BiomeAmbienceStats> {
      if (stopped || !node) {
        return Promise.resolve({
          blocks: 0,
          activeChirps: 0,
          coastalEnv: 0,
          canopyEnv: 0,
          alpineEnv: 0,
          axialEnv: 0,
          peakAbs: 0,
        });
      }
      const id = nextStatsId++;
      return new Promise<BiomeAmbienceStats>((resolve) => {
        statsWaiters.set(id, resolve);
        try {
          node?.port.postMessage({ type: 'stats', id });
        } catch {
          statsWaiters.delete(id);
          resolve({
            blocks: 0,
            activeChirps: 0,
            coastalEnv: 0,
            canopyEnv: 0,
            alpineEnv: 0,
            axialEnv: 0,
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
          activeChirps: 0,
          coastalEnv: 0,
          canopyEnv: 0,
          alpineEnv: 0,
          axialEnv: 0,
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
