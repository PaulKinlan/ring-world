// AudioDirector-compatible host controller for `BeaconChimesProcessor` (`arcward-beacon-chimes`).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
import {
  BEACON_CHIMES_PROCESSOR_NAME,
  type BeaconChimeParams,
  type BeaconChimeSourceInput,
  type BeaconChimesStats,
  emptyBeaconChimeParams,
  mergeBeaconChimeParams,
  sanitizeBeaconChimeParams,
} from './types.ts';
import WORKLET_URL from './worklet.ts?worker&url';

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
const STATS_TIMEOUT_MS = 500;

export interface StartBeaconChimesOptions {
  readonly initialParams?: Readonly<Partial<BeaconChimeParams>>;
  readonly workletUrl?: string;
}

export interface BeaconChimesHandle {
  readonly ready: Promise<void>;
  readonly params: Readonly<BeaconChimeParams>;
  setParams(patch: Readonly<Partial<BeaconChimeParams>>): void;
  setSources(sources: readonly BeaconChimeSourceInput[]): void;
  reset(): void;
  stats(): Promise<BeaconChimesStats>;
  stop(): void;
}

/**
 * Starts `BeaconChimesProcessor` (`arcward-beacon-chimes`) on `ctx` and connects directly into
 * `destination` (e.g. `director.categoryInput('echoStones')` or `ctx.destination`). Never closes `ctx`.
 */
export function startBeaconChimes(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartBeaconChimesOptions | null = {},
): BeaconChimesHandle {
  const safeOpts: StartBeaconChimesOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const params: BeaconChimeParams = sanitizeBeaconChimeParams(
    safeOpts.initialParams,
    emptyBeaconChimeParams(),
  );
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: BeaconChimesStats) => void>();

  const isClosed = (): boolean => ctx.state === 'closed';
  const emptyStats = (): BeaconChimesStats => ({
    blocks: 0,
    activeSources: 0,
    ringingChimes: 0,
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
      const created = new WorkletCtor(ctx, BEACON_CHIMES_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialParams: { ...params, sources: [...params.sources] },
        },
      });
      created.onprocessorerror = (ev: Event) => {
        try {
          obs.error(ev, { where: 'audio.beacon_chimes.processor' });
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
          activeSources:
            typeof msg.activeSources === 'number' && Number.isFinite(msg.activeSources)
              ? msg.activeSources
              : 0,
          ringingChimes:
            typeof msg.ringingChimes === 'number' && Number.isFinite(msg.ringingChimes)
              ? msg.ringingChimes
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
        obs.event('audio.beacon_chimes.init', {
          mono: params.monoAudio,
          sources: params.sources.length,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.beacon_chimes.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get params(): Readonly<BeaconChimeParams> {
      return params;
    },
    setParams(patch): void {
      if (stopped || !patch || typeof patch !== 'object') return;
      mergeBeaconChimeParams(params, patch);
      postQuietly({ type: 'params', patch: { ...params, sources: [...params.sources] } });
    },
    setSources(sources): void {
      if (stopped) return;
      mergeBeaconChimeParams(params, { sources });
      postQuietly({ type: 'params', patch: { ...params, sources: [...params.sources] } });
    },
    reset(): void {
      if (stopped) return;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<BeaconChimesStats> {
      if (stopped || !node) {
        return Promise.resolve(emptyStats());
      }
      const id = nextStatsId++;
      return new Promise<BeaconChimesStats>((resolve) => {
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
