// AudioDirector-compatible host controller for `TraversalAudioProcessor` (`arcward-traversal-audio`).

import { obs } from '@arcward/obs';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
import {
  advanceTraversalCadence,
  createTraversalCadence,
  emptyTraversalAudioParams,
  mergeTraversalAudioParams,
  sanitizeTraversalAudioParams,
  sanitizeTraversalTrigger,
  TRAVERSAL_AUDIO_PROCESSOR_NAME,
  type TraversalAudioParams,
  type TraversalAudioStats,
  type TraversalCadenceInput,
  type TraversalImpulseTrigger,
} from './types.ts';
import WORKLET_URL from './worklet.ts?worker&url';

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
const STATS_TIMEOUT_MS = 500;

export interface StartTraversalAudioOptions {
  readonly initialParams?: Readonly<Partial<TraversalAudioParams>>;
  readonly workletUrl?: string;
}

export interface TraversalAudioHandle {
  readonly ready: Promise<void>;
  readonly params: Readonly<TraversalAudioParams>;
  setParams(patch: Readonly<Partial<TraversalAudioParams>>): void;
  trigger(ev: Readonly<Partial<TraversalImpulseTrigger>>): void;
  advanceCadence(input: TraversalCadenceInput): TraversalImpulseTrigger | null;
  reset(): void;
  stats(): Promise<TraversalAudioStats>;
  stop(): void;
}

/**
 * Starts `TraversalAudioProcessor` on `ctx` and connects directly into `destination`
 * (e.g. `director.categoryInput('footsteps')` or `ctx.destination`). Never closes `ctx` on `stop()`.
 */
export function startTraversalAudio(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartTraversalAudioOptions | null = {},
): TraversalAudioHandle {
  const safeOpts: StartTraversalAudioOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const params: TraversalAudioParams = sanitizeTraversalAudioParams(
    safeOpts.initialParams,
    emptyTraversalAudioParams(),
  );
  const cadence = createTraversalCadence();
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: TraversalAudioStats) => void>();

  const isClosed = (): boolean => ctx.state === 'closed';
  const emptyStats = (): TraversalAudioStats => ({
    blocks: 0,
    activeVoices: 0,
    aeroEnvelope: 0,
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
      const created = new WorkletCtor(ctx, TRAVERSAL_AUDIO_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialParams: { ...params },
        },
      });
      created.onprocessorerror = (ev: Event) => {
        try {
          obs.error(ev, { where: 'audio.traversal.processor' });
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
          activeVoices:
            typeof msg.activeVoices === 'number' && Number.isFinite(msg.activeVoices)
              ? msg.activeVoices
              : 0,
          aeroEnvelope:
            typeof msg.aeroEnvelope === 'number' && Number.isFinite(msg.aeroEnvelope)
              ? msg.aeroEnvelope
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
        obs.event('audio.traversal.init', {
          surface: params.surface,
          mode: params.mode,
          mono: params.mono,
        });
      } catch {
        // Isolate telemetry errors.
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.traversal.init' });
        } catch {
          // Isolate telemetry errors.
        }
      }
      throw err;
    });

  return {
    ready,
    get params(): Readonly<TraversalAudioParams> {
      return params;
    },
    setParams(patch): void {
      if (stopped || !patch || typeof patch !== 'object') return;
      mergeTraversalAudioParams(params, patch);
      postQuietly({ type: 'params', patch: { ...params } });
    },
    trigger(ev): void {
      if (stopped) return;
      const sanitized = sanitizeTraversalTrigger(ev);
      postQuietly({ type: 'trigger', trigger: sanitized });
    },
    advanceCadence(input): TraversalImpulseTrigger | null {
      if (stopped) return null;
      const fired = advanceTraversalCadence(cadence, input);
      if (fired) {
        postQuietly({ type: 'trigger', trigger: fired });
      }
      return fired;
    },
    reset(): void {
      if (stopped) return;
      cadence.distanceAccumM = 0;
      cadence.initialized = false;
      postQuietly({ type: 'reset' });
    },
    stats(): Promise<TraversalAudioStats> {
      if (stopped || !node) {
        return Promise.resolve(emptyStats());
      }
      const id = nextStatsId++;
      return new Promise<TraversalAudioStats>((resolve) => {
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
