// AudioDirector-compatible host controller for `VolcanicGeothermalProcessor`
// (`arcward-volcanic-geothermal`, 20th registered procedural AudioWorklet).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
import {
  computeVolcanicGeothermalTargets,
  emptyVolcanicGeothermalSample,
  mergeVolcanicGeothermalSample,
  sanitizeVolcanicGeothermalSample,
  VOLCANIC_GEOTHERMAL_PROCESSOR_NAME,
  type VolcanicGeothermalSample,
  type VolcanicGeothermalStats,
  type VolcanicGeothermalTargets,
} from './types.ts';
import WORKLET_URL from './worklet.ts?worker&url';

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
const STATS_TIMEOUT_MS = 500;

export interface StartVolcanicGeothermalOptions {
  readonly initialSample?: Readonly<Partial<VolcanicGeothermalSample>>;
  readonly workletUrl?: string;
}

export interface VolcanicGeothermalHandle {
  readonly ready: Promise<void>;
  readonly sample: Readonly<VolcanicGeothermalSample>;
  readonly targets: Readonly<VolcanicGeothermalTargets>;
  setSample(patch: Readonly<Partial<VolcanicGeothermalSample>>): VolcanicGeothermalTargets;
  reset(): void;
  stats(): Promise<VolcanicGeothermalStats>;
  stop(): void;
}

const EMPTY_STATS: VolcanicGeothermalStats = {
  blocks: 0,
  activeBubbles: 0,
  steamEnv: 0,
  tremorEnv: 0,
  peakAbs: 0,
};

/**
 * Starts `VolcanicGeothermalProcessor` (`arcward-volcanic-geothermal`) on `ctx` and connects
 * directly into `destination` (e.g. `director.categoryInput('ambience')` or `ctx.destination`).
 * Never closes caller `ctx`.
 */
export function startVolcanicGeothermal(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartVolcanicGeothermalOptions | null = {},
): VolcanicGeothermalHandle {
  const safeOpts: StartVolcanicGeothermalOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const sample: VolcanicGeothermalSample = sanitizeVolcanicGeothermalSample(
    safeOpts.initialSample,
    emptyVolcanicGeothermalSample(),
  );
  let targets: VolcanicGeothermalTargets = computeVolcanicGeothermalTargets(sample);
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: VolcanicGeothermalStats) => void>();

  const isClosed = (): boolean => ctx.state === 'closed';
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
      const created = new WorkletCtor(ctx, VOLCANIC_GEOTHERMAL_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialSample: { ...sample },
        },
      });
      created.onprocessorerror = (ev: Event) => {
        try {
          obs.error(ev, { where: 'audio.volcanic_geothermal.processor' });
        } catch {
          // Isolate telemetry errors.
        }
        if (node === created) {
          node = null;
          for (const resolve of statsWaiters.values()) {
            resolve({ ...EMPTY_STATS });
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
          steamEnv:
            typeof msg.steamEnv === 'number' && Number.isFinite(msg.steamEnv) ? msg.steamEnv : 0,
          tremorEnv:
            typeof msg.tremorEnv === 'number' && Number.isFinite(msg.tremorEnv) ? msg.tremorEnv : 0,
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
        obs.event('audio.volcanic_geothermal.init', {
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
          obs.error(err, { where: 'audio.volcanic_geothermal.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get sample(): Readonly<VolcanicGeothermalSample> {
      return sample;
    },
    get targets(): Readonly<VolcanicGeothermalTargets> {
      return targets;
    },
    setSample(patch): VolcanicGeothermalTargets {
      if (stopped || !patch || typeof patch !== 'object') return targets;
      mergeVolcanicGeothermalSample(sample, patch);
      targets = computeVolcanicGeothermalTargets(sample);
      postQuietly({ type: 'sample', patch: { ...sample } });
      return targets;
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<VolcanicGeothermalStats> {
      if (stopped || !node) {
        return Promise.resolve({ ...EMPTY_STATS });
      }
      const id = nextStatsId++;
      return new Promise<VolcanicGeothermalStats>((resolve) => {
        const timeout = setTimeout(() => {
          if (!statsWaiters.delete(id)) return;
          resolve({ ...EMPTY_STATS });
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
      const active = node;
      node = null;
      if (active) {
        teardownNode(active);
      }
    },
  };
}
