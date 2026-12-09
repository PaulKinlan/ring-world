// AudioDirector-compatible host controller for `TraversalAudioProcessor` (`arcward-traversal-audio`).
import { obs } from '@arcward/obs';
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

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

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
  opts: StartTraversalAudioOptions = {},
): TraversalAudioHandle {
  const params: TraversalAudioParams = sanitizeTraversalAudioParams(
    opts.initialParams,
    emptyTraversalAudioParams(),
  );
  const cadence = createTraversalCadence();
  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let nextStatsId = 1;
  const statsWaiters = new Map<number, (s: TraversalAudioStats) => void>();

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
      const created = new WorkletCtor(ctx, TRAVERSAL_AUDIO_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          initialParams: { ...params },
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
          activeVoices: typeof msg.activeVoices === 'number' ? msg.activeVoices : 0,
          aeroEnvelope: typeof msg.aeroEnvelope === 'number' ? msg.aeroEnvelope : 0,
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
      if (stopped) return;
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
        return Promise.resolve({ blocks: 0, activeVoices: 0, aeroEnvelope: 0, peakAbs: 0 });
      }
      const id = nextStatsId++;
      return new Promise<TraversalAudioStats>((resolve) => {
        statsWaiters.set(id, resolve);
        try {
          node?.port.postMessage({ type: 'stats', id });
        } catch {
          statsWaiters.delete(id);
          resolve({ blocks: 0, activeVoices: 0, aeroEnvelope: 0, peakAbs: 0 });
        }
      });
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      for (const resolve of statsWaiters.values()) {
        resolve({ blocks: 0, activeVoices: 0, aeroEnvelope: 0, peakAbs: 0 });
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
