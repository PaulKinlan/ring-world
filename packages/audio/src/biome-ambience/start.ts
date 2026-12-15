// AudioDirector-compatible host controller for `BiomeAmbienceProcessor` (`arcward-biome-ambience`).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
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
import WORKLET_URL from './worklet.ts?worker&url';

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
const STATS_TIMEOUT_MS = 500;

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
  opts: StartBiomeAmbienceOptions | null = {},
): BiomeAmbienceHandle {
  const safeOpts: StartBiomeAmbienceOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const sample: BiomeAmbienceSample = sanitizeBiomeAmbienceSample(
    safeOpts.initialSample,
    emptyBiomeAmbienceSample(),
  );
  let targets: BiomeAmbienceTargets = computeBiomeAmbienceTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: BiomeAmbienceStats) => void>();

  const isClosed = (): boolean => ctx.state === 'closed';
  const emptyStats = (): BiomeAmbienceStats => ({
    blocks: 0,
    activeChirps: 0,
    coastalEnv: 0,
    canopyEnv: 0,
    alpineEnv: 0,
    axialEnv: 0,
    peakAbs: 0,
  });

  const url =
    typeof safeOpts.workletUrl === 'string' && safeOpts.workletUrl.length > 0
      ? safeOpts.workletUrl
      : WORKLET_URL;
  const loadModule = (): Promise<void> => {
    if (isClosed()) {
      return Promise.reject(new Error('AudioContext is closed'));
    }
    if (!ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
      return Promise.reject(new Error('AudioWorklet unavailable on AudioContext'));
    }
    let byUrl = loadedModules.get(ctx);
    if (!byUrl) {
      byUrl = new Map<string, Promise<void>>();
      loadedModules.set(ctx, byUrl);
    }
    let promise = byUrl.get(url);
    if (!promise) {
      promise = Promise.resolve()
        .then(() => addTrustedAudioWorkletModule(ctx, url))
        .catch((err: unknown) => {
          byUrl?.delete(url);
          throw err;
        });
      byUrl.set(url, promise);
    }
    return promise;
  };

  const teardownNode = (active: AudioWorkletNode): void => {
    try {
      active.onprocessorerror = null;
    } catch {
      // Ignore handler cleanup error.
    }
    try {
      active.port.onmessage = null;
    } catch {
      // Ignore handler cleanup error.
    }
    try {
      active.port.postMessage({ type: 'stop' });
    } catch {
      // Ignore already-closed port.
    }
    try {
      active.port.close?.();
    } catch {
      // Ignore already-closed port.
    }
    try {
      active.disconnect();
    } catch {
      // Ignore already-disconnected node.
    }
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
      if (stopped || isClosed()) return;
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
      created.onprocessorerror = (ev: Event) => {
        try {
          obs.error(ev, { where: 'audio.biome_ambience.processor' });
        } catch {
          // Isolate telemetry errors.
        }
        if (node === created) {
          node = null;
          for (const resolve of statsWaiters.values()) {
            resolve(emptyStats());
          }
          statsWaiters.clear();
          teardownNode(created);
        }
      };
      created.port.onmessage = (ev: MessageEvent<Record<string, unknown> | null>) => {
        const msg = ev?.data;
        if (!msg || typeof msg !== 'object' || msg.type !== 'stats') return;
        const id = typeof msg.id === 'number' && Number.isFinite(msg.id) ? msg.id : 0;
        const resolve = statsWaiters.get(id);
        if (!resolve) return;
        statsWaiters.delete(id);
        resolve({
          blocks: typeof msg.blocks === 'number' && Number.isFinite(msg.blocks) ? msg.blocks : 0,
          activeChirps:
            typeof msg.activeChirps === 'number' && Number.isFinite(msg.activeChirps)
              ? msg.activeChirps
              : 0,
          coastalEnv:
            typeof msg.coastalEnv === 'number' && Number.isFinite(msg.coastalEnv)
              ? msg.coastalEnv
              : 0,
          canopyEnv:
            typeof msg.canopyEnv === 'number' && Number.isFinite(msg.canopyEnv) ? msg.canopyEnv : 0,
          alpineEnv:
            typeof msg.alpineEnv === 'number' && Number.isFinite(msg.alpineEnv) ? msg.alpineEnv : 0,
          axialEnv:
            typeof msg.axialEnv === 'number' && Number.isFinite(msg.axialEnv) ? msg.axialEnv : 0,
          peakAbs:
            typeof msg.peakAbs === 'number' && Number.isFinite(msg.peakAbs) ? msg.peakAbs : 0,
        });
      };

      const target = destination ?? ctx.destination;
      try {
        created.connect(target);
      } catch (err: unknown) {
        teardownNode(created);
        throw err;
      }

      if (stopped || isClosed()) {
        teardownNode(created);
        return;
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
      if (stopped || !patch || typeof patch !== 'object') return targets;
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
        return Promise.resolve(emptyStats());
      }
      const id = nextStatsId++;
      return new Promise<BiomeAmbienceStats>((resolve) => {
        const timeout = setTimeout(() => {
          if (!statsWaiters.delete(id)) return;
          resolve(emptyStats());
        }, STATS_TIMEOUT_MS);
        (timeout as { unref?: () => void }).unref?.();
        statsWaiters.set(id, (res) => {
          clearTimeout(timeout);
          resolve(res);
        });
        try {
          node?.port.postMessage({ type: 'stats', id });
        } catch {
          clearTimeout(timeout);
          statsWaiters.delete(id);
          resolve(emptyStats());
        }
      });
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      for (const resolve of statsWaiters.values()) {
        resolve(emptyStats());
      }
      statsWaiters.clear();
      const active = node;
      node = null;
      if (active) {
        teardownNode(active);
      }
    },
  };
}
