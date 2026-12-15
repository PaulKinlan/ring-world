// AudioDirector-compatible host controller for `WaterAcousticsProcessor` (`arcward-water-acoustics`).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
import {
  computeWaterAcousticsTargets,
  emptyWaterAcousticsSample,
  mergeWaterAcousticsSample,
  sanitizeWaterAcousticsSample,
  WATER_ACOUSTICS_PROCESSOR_NAME,
  type WaterAcousticsSample,
  type WaterAcousticsStats,
  type WaterAcousticsTargets,
} from './types.ts';
import WORKLET_URL from './worklet.ts?worker&url';

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
const STATS_TIMEOUT_MS = 500;

export interface StartWaterAcousticsOptions {
  readonly initialSample?: Readonly<Partial<WaterAcousticsSample>>;
  readonly workletUrl?: string;
}

export interface WaterAcousticsHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<WaterAcousticsSample>;
  readonly targets: Readonly<WaterAcousticsTargets>;
  setSample(patch: Readonly<Partial<WaterAcousticsSample>>): WaterAcousticsTargets;
  reset(): void;
  stats(): Promise<WaterAcousticsStats>;
  stop(): void;
}

/**
 * Starts `WaterAcousticsProcessor` (`arcward-water-acoustics`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('soundscape')` or `ctx.destination`). Never closes `ctx`.
 */
export function startWaterAcoustics(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartWaterAcousticsOptions | null = {},
): WaterAcousticsHandle {
  const safeOpts: StartWaterAcousticsOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const sample: WaterAcousticsSample = sanitizeWaterAcousticsSample(
    safeOpts.initialSample,
    emptyWaterAcousticsSample(),
  );
  let targets: WaterAcousticsTargets = computeWaterAcousticsTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: WaterAcousticsStats) => void>();

  const isClosed = (): boolean => ctx.state === 'closed';
  const emptyStats = (): WaterAcousticsStats => ({
    blocks: 0,
    activeBubbles: 0,
    whaleActive: false,
    hydrophoneEnv: 0,
    cascadeEnv: 0,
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
      const created = new WorkletCtor(ctx, WATER_ACOUSTICS_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialSample: { ...sample },
        },
      });
      created.onprocessorerror = (ev: Event) => {
        try {
          obs.error(ev, { where: 'audio.water_acoustics.processor' });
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
          activeBubbles:
            typeof msg.activeBubbles === 'number' && Number.isFinite(msg.activeBubbles)
              ? msg.activeBubbles
              : 0,
          whaleActive: Boolean(msg.whaleActive),
          hydrophoneEnv:
            typeof msg.hydrophoneEnv === 'number' && Number.isFinite(msg.hydrophoneEnv)
              ? msg.hydrophoneEnv
              : 0,
          cascadeEnv:
            typeof msg.cascadeEnv === 'number' && Number.isFinite(msg.cascadeEnv)
              ? msg.cascadeEnv
              : 0,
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
        obs.event('audio.water_acoustics.init', {
          submerged: targets.submerged,
          mono: sample.monoAudio,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.water_acoustics.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<WaterAcousticsSample> {
      return sample;
    },
    get targets(): Readonly<WaterAcousticsTargets> {
      return targets;
    },
    setSample(patch): WaterAcousticsTargets {
      if (stopped || !patch || typeof patch !== 'object') return targets;
      mergeWaterAcousticsSample(sample, patch);
      targets = computeWaterAcousticsTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<WaterAcousticsStats> {
      if (stopped || !node) {
        return Promise.resolve(emptyStats());
      }
      const id = nextStatsId++;
      return new Promise<WaterAcousticsStats>((resolve) => {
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
