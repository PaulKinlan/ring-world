// Host controller for the Unified Multi-Voice AudioWorklet Mixer (`packages/audio/src/unified-worklet/`).
// Uses a lock-free `SharedArrayBuffer` seqlock + SPSC trigger ring-buffer on COOP/COEP hosts,
// automatically falling back to 1-per-microtask coalesced `postMessage` batching on non-COOP/COEP
// hosts, and surfaces underrun telemetry cleanly through `@arcward/obs`.
import { obs } from '@arcward/obs';
import {
  canUseUnifiedSharedBuffer,
  createUnifiedSharedBuffer,
  pushUnifiedTrigger,
  readUnifiedDroppedTriggers,
  type UnifiedSharedViews,
  unifiedSharedViews,
  writeUnifiedParams,
} from './shared.ts';
import {
  createScratchVoiceTrigger,
  emptyUnifiedMixerParams,
  isUnifiedQualityTier,
  sanitizeUnifiedMixerParams,
  sanitizeUnifiedVoiceTriggerInto,
  UNIFIED_VOICE_BUDGETS,
  UNIFIED_WORKLET_PROCESSOR_NAME,
  type UnifiedMixerParams,
  type UnifiedQualityTier,
  type UnifiedVoiceTrigger,
  type UnifiedWorkletStats,
} from './types.ts';

const WORKLET_URL = new URL('./worklet.ts', import.meta.url).href;
const loadedContexts = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();

interface PlaybackStatsLike {
  readonly fallbackFramesEvents?: number;
}

function readPlaybackUnderruns(ctx: BaseAudioContext | null): number | null {
  if (!ctx) return null;
  const ps = (ctx as { playbackStats?: PlaybackStatsLike }).playbackStats;
  if (!ps || typeof ps !== 'object' || typeof ps.fallbackFramesEvents !== 'number') return null;
  return Number.isFinite(ps.fallbackFramesEvents) && ps.fallbackFramesEvents >= 0
    ? ps.fallbackFramesEvents
    : null;
}

function safeObsEvent(name: string, data: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, data);
  } catch {
    // Isolate telemetry errors from real-time audio paths.
  }
}

function safeObsCount(name: string, n: number): void {
  try {
    obs.count(name, n);
  } catch {
    // Isolate telemetry errors.
  }
}

export interface StartUnifiedAudioWorkletOptions {
  /** Quality tier determining polyphonic voice ceiling (`low = 32`, `high = 64`). Default `'high'`. */
  readonly tier?: UnifiedQualityTier;
  /** Deterministic uint32 seed for continuous noise & harmonic pad root. */
  readonly seed?: number;
  /** Initial continuous bed & mix parameters. */
  readonly initialParams?: Readonly<Partial<UnifiedMixerParams>>;
  /** Optional pre-allocated shared buffer (defaults to SAB when cross-origin isolated). */
  readonly sharedBuffer?: SharedArrayBuffer | ArrayBuffer | null;
  /** Force `postMessage` coalesced fallback even when `SharedArrayBuffer` is available. */
  readonly forcePostMessage?: boolean;
  /** Optional custom worklet URL override (for bundlers/tests). */
  readonly workletUrl?: string;
  /** Optional periodic underrun poll interval in ms (`0` disables automatic timer; default `0`). */
  readonly underrunPollMs?: number;
}

export interface UnifiedAudioWorkletHandle {
  /** Resolves once the AudioWorklet module is loaded and connected (or rejects on fatal failure). */
  readonly ready: Promise<void>;
  /** True when live cross-thread `SharedArrayBuffer` seqlock + SPSC trigger ring is active. */
  readonly sabActive: boolean;
  /** Current quality tier (`'low'` or `'high'`). */
  readonly tier: UnifiedQualityTier;
  /** Maximum simultaneous polyphonic cue voices for the current tier (`32` or `64`). */
  readonly maxVoices: number;
  /** Updates continuous bed & mix parameters (lock-free SAB write or coalesced microtask message). */
  setParams(patch: Readonly<Partial<UnifiedMixerParams>>): void;
  /** Triggers a procedural one-shot cue voice (lock-free SPSC ring push or coalesced batch). */
  trigger(trigger: Readonly<Partial<UnifiedVoiceTrigger>>): boolean;
  /** Switches voice budget dynamically between `'low'` (32) and `'high'` (64). */
  setTier(tier: UnifiedQualityTier): void;
  /** Polls `ctx.playbackStats.fallbackFramesEvents` and reports any new underruns via `obs`. */
  pollUnderruns(): number | null;
  /** Queries live worklet counters & underrun telemetry. */
  stats(): Promise<UnifiedWorkletStats>;
  /** Stops the worklet, disconnects nodes, clears timers (never closes caller's `AudioContext`). */
  stop(): void;
}

/**
 * Starts the Unified Multi-Voice AudioWorklet Mixer on `ctx`, routing output into `destination`
 * (or `ctx.destination` if omitted — e.g. `director.categoryInput('soundscape')`).
 */
export function startUnifiedAudioWorklet(
  ctx: BaseAudioContext,
  destination?: AudioNode | null,
  opts: StartUnifiedAudioWorkletOptions | null = {},
): UnifiedAudioWorkletHandle {
  const safeOpts: StartUnifiedAudioWorkletOptions = opts && typeof opts === 'object' ? opts : {};
  let tier: UnifiedQualityTier = isUnifiedQualityTier(safeOpts.tier) ? safeOpts.tier : 'high';
  let params: UnifiedMixerParams = sanitizeUnifiedMixerParams(
    safeOpts.initialParams,
    emptyUnifiedMixerParams(),
  );

  // Select lock-free SAB transport when available and not disabled.
  let sharedViews: UnifiedSharedViews | null = null;
  if (!safeOpts.forcePostMessage) {
    if (safeOpts.sharedBuffer !== undefined) {
      sharedViews = unifiedSharedViews(safeOpts.sharedBuffer);
    } else if (canUseUnifiedSharedBuffer()) {
      sharedViews = unifiedSharedViews(createUnifiedSharedBuffer(true));
    }
  }
  const sabActive = Boolean(sharedViews?.isShared);

  if (sharedViews) {
    writeUnifiedParams(sharedViews, params);
  }

  let stopped = false;
  let node: AudioWorkletNode | null = null;
  let pendingStatsId = 1;
  const statsWaiters = new Map<number, (s: UnifiedWorkletStats) => void>();
  const triggerScratch = createScratchVoiceTrigger();

  // Coalesced microtask fallback queues (used when `!sabActive` or before worklet connects).
  let pendingParamPatch: Partial<UnifiedMixerParams> | null = null;
  const pendingTriggers: UnifiedVoiceTrigger[] = [];
  let flushScheduled = false;
  let lastReportedUnderruns = readPlaybackUnderruns(ctx) ?? 0;
  let underrunTimer: ReturnType<typeof setInterval> | undefined;

  const pollUnderruns = (): number | null => {
    const current = readPlaybackUnderruns(ctx);
    if (current === null) return null;
    if (current > lastReportedUnderruns) {
      const delta = current - lastReportedUnderruns;
      lastReportedUnderruns = current;
      safeObsCount('audio.unified.underrun', delta);
      safeObsEvent('audio.unified.underrun', {
        delta,
        total: current,
        sabActive,
        tier,
      });
    }
    return current;
  };

  const flushFallbackMessages = () => {
    flushScheduled = false;
    if (stopped || !node) return;
    if (pendingParamPatch) {
      const patch = pendingParamPatch;
      pendingParamPatch = null;
      try {
        node.port.postMessage({ type: 'params', patch });
      } catch {
        // Ignore closed port.
      }
    }
    if (pendingTriggers.length > 0) {
      const batch = pendingTriggers.splice(0, pendingTriggers.length);
      try {
        node.port.postMessage({ type: 'triggerBatch', triggers: batch });
      } catch {
        // Ignore closed port.
      }
    }
  };

  const scheduleFallbackFlush = () => {
    if (flushScheduled || stopped || !node) return;
    flushScheduled = true;
    queueMicrotask(flushFallbackMessages);
  };

  const url =
    typeof safeOpts.workletUrl === 'string' && safeOpts.workletUrl
      ? safeOpts.workletUrl
      : WORKLET_URL;
  const loadModule = (): Promise<void> => {
    if (!ctx || ctx.state === 'closed') {
      return Promise.reject(new Error('AudioContext is closed'));
    }
    if (!ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
      return Promise.reject(new Error('AudioWorklet unavailable on AudioContext'));
    }
    let byUrl = loadedContexts.get(ctx);
    if (!byUrl) {
      byUrl = new Map<string, Promise<void>>();
      loadedContexts.set(ctx, byUrl);
    }
    let promise = byUrl.get(url);
    if (!promise) {
      const cache = byUrl;
      promise = ctx.audioWorklet.addModule(url).catch((err: unknown) => {
        cache.delete(url);
        throw err;
      });
      cache.set(url, promise);
    }
    return promise;
  };

  const teardownNode = (active: AudioWorkletNode | null, sendStop: boolean) => {
    if (!active) return;
    if (sendStop) {
      try {
        active.port?.postMessage({ type: 'stop' });
      } catch {
        // Ignore closed port.
      }
    }
    try {
      if (active.port) {
        active.port.onmessage = null;
        if (typeof active.port.close === 'function') active.port.close();
      }
    } catch {
      // Ignore closed port.
    }
    try {
      active.onprocessorerror = null;
    } catch {
      // Ignore readonly handler.
    }
    try {
      active.disconnect();
    } catch {
      // Ignore already-disconnected node.
    }
  };

  const resolveStatsWaitersFallback = () => {
    const underruns = pollUnderruns();
    for (const [, resolve] of statsWaiters) {
      resolve({
        blocks: 0,
        activeVoices: 0,
        maxVoices: UNIFIED_VOICE_BUDGETS[tier],
        stolenVoices: 0,
        droppedTriggers: sharedViews ? readUnifiedDroppedTriggers(sharedViews) : 0,
        seqlockTornReads: 0,
        sabActive,
        underruns,
        peakAbs: 0,
      });
    }
    statsWaiters.clear();
  };

  const ready = loadModule()
    .then(() => {
      if (stopped || ctx.state === 'closed') return;
      const WorkletCtor = (globalThis as { AudioWorkletNode?: typeof AudioWorkletNode })
        .AudioWorkletNode;
      if (typeof WorkletCtor !== 'function') {
        throw new Error('AudioWorkletNode constructor unavailable');
      }
      const created = new WorkletCtor(ctx, UNIFIED_WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          sharedBuffer: sabActive ? sharedViews?.buffer : undefined,
          seed: safeOpts.seed,
          tier,
          initialParams: params,
        },
      });
      created.port.onmessage = (ev: MessageEvent<Record<string, unknown> | null>) => {
        const msg = ev?.data;
        if (!msg || typeof msg !== 'object' || msg.type !== 'stats') return;
        const id = typeof msg.id === 'number' ? msg.id : 0;
        const resolve = statsWaiters.get(id);
        if (!resolve) return;
        statsWaiters.delete(id);
        const underruns = pollUnderruns();
        resolve({
          blocks: typeof msg.blocks === 'number' ? msg.blocks : 0,
          activeVoices: typeof msg.activeVoices === 'number' ? msg.activeVoices : 0,
          maxVoices:
            typeof msg.maxVoices === 'number' ? msg.maxVoices : UNIFIED_VOICE_BUDGETS[tier],
          stolenVoices: typeof msg.stolenVoices === 'number' ? msg.stolenVoices : 0,
          droppedTriggers: typeof msg.droppedTriggers === 'number' ? msg.droppedTriggers : 0,
          seqlockTornReads: typeof msg.seqlockTornReads === 'number' ? msg.seqlockTornReads : 0,
          sabActive: Boolean(msg.sabActive),
          underruns,
          peakAbs: typeof msg.peakAbs === 'number' ? msg.peakAbs : 0,
        });
      };
      created.onprocessorerror = () => {
        if (stopped || node !== created) return;
        stopped = true;
        if (underrunTimer !== undefined) {
          clearInterval(underrunTimer);
          underrunTimer = undefined;
        }
        node = null;
        teardownNode(created, true);
        resolveStatsWaitersFallback();
        try {
          obs.error(new Error('unified audio processor error'), {
            where: 'audio.unified-worklet.processor',
          });
        } catch {
          // Ignore telemetry error.
        }
      };

      const target = destination ?? ctx.destination;
      try {
        created.connect(target);
      } catch (err: unknown) {
        teardownNode(created, true);
        throw err;
      }

      node = created;
      safeObsEvent('audio.unified.init', {
        sabActive,
        tier,
        maxVoices: UNIFIED_VOICE_BUDGETS[tier],
      });

      // Flush any fallback params/triggers queued while the worklet module was loading.
      if (!sabActive && (pendingParamPatch !== null || pendingTriggers.length > 0)) {
        flushFallbackMessages();
      }
      if (
        typeof safeOpts.underrunPollMs === 'number' &&
        Number.isFinite(safeOpts.underrunPollMs) &&
        safeOpts.underrunPollMs >= 250
      ) {
        underrunTimer = setInterval(pollUnderruns, safeOpts.underrunPollMs);
        (underrunTimer as { unref?: () => void }).unref?.();
      }
    })
    .catch((err: unknown) => {
      if (!stopped) {
        try {
          obs.error(err, { where: 'audio.unified-worklet.start' });
        } catch {
          // Ignore telemetry error.
        }
      }
      throw err;
    });

  return {
    ready,
    get sabActive() {
      return sabActive;
    },
    get tier() {
      return tier;
    },
    get maxVoices() {
      return UNIFIED_VOICE_BUDGETS[tier];
    },
    setParams(patch) {
      if (stopped || !patch || typeof patch !== 'object') return;
      params = sanitizeUnifiedMixerParams(patch, params);
      if (sabActive && sharedViews) {
        writeUnifiedParams(sharedViews, params);
        return;
      }
      pendingParamPatch = { ...(pendingParamPatch ?? {}), ...params };
      scheduleFallbackFlush();
    },
    trigger(raw) {
      if (stopped || !raw || typeof raw !== 'object') return false;
      if (sabActive && sharedViews) {
        return pushUnifiedTrigger(sharedViews, raw, triggerScratch);
      }
      const copy = sanitizeUnifiedVoiceTriggerInto(raw, createScratchVoiceTrigger());
      if (copy.gain <= 1e-4) return false;
      if (pendingTriggers.length >= 64) return false;
      pendingTriggers.push(copy);
      scheduleFallbackFlush();
      return true;
    },
    setTier(nextTier) {
      if (stopped || !isUnifiedQualityTier(nextTier) || nextTier === tier) return;
      tier = nextTier;
      if (node) {
        try {
          node.port.postMessage({ type: 'tier', tier });
        } catch {
          // Ignore closed port.
        }
      }
    },
    pollUnderruns,
    stats() {
      const underruns = pollUnderruns();
      if (stopped || !node) {
        return Promise.resolve({
          blocks: 0,
          activeVoices: 0,
          maxVoices: UNIFIED_VOICE_BUDGETS[tier],
          stolenVoices: 0,
          droppedTriggers: sharedViews ? readUnifiedDroppedTriggers(sharedViews) : 0,
          seqlockTornReads: 0,
          sabActive,
          underruns,
          peakAbs: 0,
        });
      }
      const id = pendingStatsId++;
      return new Promise<UnifiedWorkletStats>((resolve) => {
        const timeout = setTimeout(() => {
          if (!statsWaiters.delete(id)) return;
          resolve({
            blocks: 0,
            activeVoices: 0,
            maxVoices: UNIFIED_VOICE_BUDGETS[tier],
            stolenVoices: 0,
            droppedTriggers: sharedViews ? readUnifiedDroppedTriggers(sharedViews) : 0,
            seqlockTornReads: 0,
            sabActive,
            underruns: pollUnderruns(),
            peakAbs: 0,
          });
        }, 500);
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
          resolve({
            blocks: 0,
            activeVoices: 0,
            maxVoices: UNIFIED_VOICE_BUDGETS[tier],
            stolenVoices: 0,
            droppedTriggers: sharedViews ? readUnifiedDroppedTriggers(sharedViews) : 0,
            seqlockTornReads: 0,
            sabActive,
            underruns,
            peakAbs: 0,
          });
        }
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (underrunTimer !== undefined) {
        clearInterval(underrunTimer);
        underrunTimer = undefined;
      }
      pendingParamPatch = null;
      pendingTriggers.length = 0;
      resolveStatsWaitersFallback();
      const active = node;
      node = null;
      teardownNode(active, true);
    },
  };
}
