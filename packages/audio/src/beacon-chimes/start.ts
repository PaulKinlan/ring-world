// AudioDirector-compatible host controller for `BeaconChimesProcessor` (`arcward-beacon-chimes`).
import { obs } from '@arcward/obs';
import {
  BEACON_CHIMES_PROCESSOR_NAME,
  type BeaconChimeParams,
  type BeaconChimeSourceInput,
  type BeaconChimesStats,
  emptyBeaconChimeParams,
  mergeBeaconChimeParams,
  sanitizeBeaconChimeParams,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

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
  opts: StartBeaconChimesOptions = {},
): BeaconChimesHandle {
  const params: BeaconChimeParams = sanitizeBeaconChimeParams(
    opts.initialParams,
    emptyBeaconChimeParams(),
  );
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: BeaconChimesStats) => void>();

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
      const created = new WorkletCtor(ctx, BEACON_CHIMES_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialParams: { ...params, sources: [...params.sources] },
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
          activeSources: typeof msg.activeSources === 'number' ? msg.activeSources : 0,
          ringingChimes: typeof msg.ringingChimes === 'number' ? msg.ringingChimes : 0,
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
      if (stopped) return;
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
        return Promise.resolve({
          blocks: 0,
          activeSources: 0,
          ringingChimes: 0,
          peakAbs: 0,
        });
      }
      const id = nextStatsId++;
      return new Promise<BeaconChimesStats>((resolve) => {
        statsWaiters.set(id, resolve);
        try {
          node?.port.postMessage({ type: 'stats', id });
        } catch {
          statsWaiters.delete(id);
          resolve({
            blocks: 0,
            activeSources: 0,
            ringingChimes: 0,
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
          activeSources: 0,
          ringingChimes: 0,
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
