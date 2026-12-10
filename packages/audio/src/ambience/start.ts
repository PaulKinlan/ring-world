// Main-thread loader and handle for the procedural ambience AudioWorklet
// (docs/tasks/audio-ambience.md, gated behind `?flags=audio-ambience`).
import { obs } from '@arcward/obs';
import { nextUnderrunDelta, safeTeardownWorklet } from '../lifecycle.ts';
import { UNDERRUN_POLL_MS } from '../start.ts';
import { FIXED_STRENGTH } from '../wind-params.ts';
import {
  type AmbienceParams,
  emptyAmbienceParams,
  mergeAmbienceParams,
  ringSeedToAudioSeed,
  sanitizeAmbienceParams,
} from './params.ts';
import {
  AMBIENCE_PROCESSOR,
  type AmbienceIn,
  type AmbienceOut,
  type AmbienceWorkletOptions,
  type AmbienceWorkletStats,
} from './protocol.ts';
import { type AmbienceViews, createAmbienceBuffer, writeAmbienceParams } from './shared.ts';
import ambienceUrl from './worklet.ts?worker&url';

export interface StartAmbienceOptions {
  /** Master output volume, linear. Default `0.6`. */
  volume?: number;
  /** Wind strength used when no shared view snapshot has been written yet. */
  fixedStrength?: number;
  /** Deterministic seed (typically `ring.seed`) giving each ring subtle gust variation. */
  seed?: bigint | number;
  /** Initial environmental and accessibility parameter values. */
  initialParams?: Readonly<Partial<AmbienceParams>>;
  /** Force the `postMessage` parameter channel even when cross-origin isolated (for tests). */
  forceCopyParams?: boolean;
}

export interface AmbienceAudioStats extends AmbienceWorkletStats {
  /** Underrun events observed since start, or `null` when unsupported by the host browser. */
  underruns: number | null;
}

export interface AmbienceAudioHandle {
  readonly ready: Promise<void>;
  readonly output: GainNode;
  readonly underruns: number | null;
  setVolume(v: number): void;
  /** Updates one or more environment/accessibility parameters (lock-free when isolated). */
  setParams(patch: Readonly<Partial<AmbienceParams>>): void;
  /** Forces wind exposure in `[0, 1]`; `null` returns control to the shared view snapshot. */
  setWindOverride(strength: number | null): void;
  stats(): Promise<AmbienceAudioStats>;
  stop(): void;
}

interface PlaybackStats {
  underrunEvents: number;
}

const MAX_PENDING_STATS = 32;

function isContextClosed(ctx: BaseAudioContext): boolean {
  try {
    return ctx?.state === 'closed';
  } catch {
    return true;
  }
}

function ownOpt<K extends keyof StartAmbienceOptions>(
  opts: StartAmbienceOptions,
  key: K,
): StartAmbienceOptions[K] {
  return Object.hasOwn(opts, key) ? opts[key] : undefined;
}

function playbackStats(ctx: BaseAudioContext): PlaybackStats | null {
  try {
    const s = (ctx as { playbackStats?: PlaybackStats }).playbackStats;
    return s && typeof s.underrunEvents === 'number' ? s : null;
  } catch {
    return null;
  }
}

function rampGain(ctx: BaseAudioContext, output: GainNode, target: number, tauS: number): void {
  const t = Math.max(0, Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0);
  try {
    const gainParam = output.gain as AudioParam & {
      cancelAndHoldAtTime?: (cancelTime: number) => AudioParam;
    };
    if (typeof gainParam.cancelAndHoldAtTime === 'function') {
      try {
        gainParam.cancelAndHoldAtTime(t);
      } catch {
        if (typeof gainParam.cancelScheduledValues === 'function') {
          gainParam.cancelScheduledValues(t);
        }
      }
    } else if (typeof gainParam.cancelScheduledValues === 'function') {
      gainParam.cancelScheduledValues(t);
    }
    output.gain.setTargetAtTime(target, t, tauS);
  } catch {
    try {
      output.gain.value = target;
    } catch {
      // Ignore InvalidStateError if the AudioContext closed concurrently.
    }
  }
}

function sanitizeStrength(v: number | undefined, fallback: number): number {
  if (v === undefined || !Number.isFinite(v)) return fallback;
  return Math.min(1, Math.max(0, v));
}

/**
 * Starts the procedural ambience AudioWorklet on `ctx`. Reads listener height and speed from
 * `view` when cross-origin isolated, and streams `AmbienceParams` through a lock-free seqlock
 * `SharedArrayBuffer` with an automatic `postMessage` fallback otherwise.
 */
export function startAmbienceAudio(
  ctx: BaseAudioContext,
  view: SharedArrayBuffer | null,
  opts: StartAmbienceOptions = {},
): AmbienceAudioHandle {
  const safeOpts: StartAmbienceOptions =
    opts !== null && opts !== undefined && typeof opts === 'object' && !Array.isArray(opts)
      ? opts
      : {};
  const optVolume = ownOpt(safeOpts, 'volume');
  const optFixedStrength = ownOpt(safeOpts, 'fixedStrength');
  const optSeed = ownOpt(safeOpts, 'seed');
  const optInitialParams = ownOpt(safeOpts, 'initialParams');
  const optForceCopyParams = ownOpt(safeOpts, 'forceCopyParams');

  const output = ctx.createGain();
  output.gain.value =
    optVolume === undefined
      ? 0.6
      : Number.isFinite(optVolume)
        ? Math.min(2, Math.max(0, optVolume))
        : 0;
  let outputConnected = false;
  try {
    output.connect(ctx.destination);
    outputConnected = true;
  } catch {
    outputConnected = false;
  }

  const currentParams = sanitizeAmbienceParams(optInitialParams ?? {}, emptyAmbienceParams());
  const sharedAlloc = optForceCopyParams ? null : createAmbienceBuffer();
  const sharedParamsBuf = sharedAlloc?.shared ? (sharedAlloc.buffer as SharedArrayBuffer) : null;
  const sharedParamsViews: AmbienceViews | null =
    sharedParamsBuf && sharedAlloc ? sharedAlloc.views : null;
  if (sharedParamsViews) writeAmbienceParams(sharedParamsViews, currentParams);

  const seed = ringSeedToAudioSeed(optSeed ?? 0x9e37_79b9);

  let node: AudioWorkletNode | null = null;
  let stopped = false;
  let failed = false;
  let nextId = 1;
  const waiting = new Map<
    number,
    { resolve: (s: AmbienceWorkletStats) => void; reject: (e: Error) => void }
  >();
  const rejectWaiting = (reason: string) => {
    for (const w of waiting.values()) w.reject(new Error(reason));
    waiting.clear();
  };
  const pending: AmbienceIn[] = [];
  const send = (m: AmbienceIn): boolean => {
    if (node) {
      try {
        node.port.postMessage(m);
        return true;
      } catch {
        return false;
      }
    }
    if (m.type === 'params' || m.type === 'windOverride') {
      const idx = pending.findIndex((item) => item.type === m.type);
      if (idx >= 0) pending[idx] = m;
      else pending.push(m);
      return true;
    }
    if (m.type === 'stats') {
      let statsCount = 0;
      let firstStatsIdx = -1;
      for (let i = 0; i < pending.length; i++) {
        if (pending[i]?.type === 'stats') {
          if (firstStatsIdx < 0) firstStatsIdx = i;
          statsCount++;
        }
      }
      if (statsCount >= MAX_PENDING_STATS && firstStatsIdx >= 0) {
        const evicted = pending.splice(firstStatsIdx, 1)[0];
        if (evicted?.type === 'stats') {
          const w = waiting.get(evicted.id);
          if (w) {
            waiting.delete(evicted.id);
            w.reject(new Error('ambience stats queue overflow'));
          }
        }
      }
    }
    pending.push(m);
    return true;
  };

  const pStats = playbackStats(ctx);
  let underruns: number | null = pStats ? 0 : null;
  let baseUnderruns = pStats && Number.isFinite(pStats.underrunEvents) ? pStats.underrunEvents : 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const pollUnderruns = () => {
    if (!pStats) return;
    const { total, delta } = nextUnderrunDelta(
      pStats.underrunEvents,
      baseUnderruns,
      underruns ?? 0,
    );
    if (delta > 0) {
      try {
        obs.count('audio.underruns', delta);
        obs.event('audio.underrun', { events: delta, total, source: 'ambience' });
      } catch {
        // Isolate telemetry failures during underrun polling.
      }
    }
    underruns = total;
  };

  const teardown = (sendStop: boolean) => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    pending.length = 0;
    const current = node;
    node = null;
    const disconnectOutput = outputConnected;
    outputConnected = false;
    safeTeardownWorklet(current, output, disconnectOutput, sendStop);
  };

  const ready = (async () => {
    if (stopped || failed || isContextClosed(ctx)) {
      if (!stopped && !failed) {
        failed = true;
        teardown(false);
        rejectWaiting('ambience audio context closed');
      }
      return;
    }
    if (!ctx?.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
      throw new Error('AudioWorklet is unavailable on this AudioContext');
    }
    await ctx.audioWorklet.addModule(ambienceUrl);
    if (stopped || failed || isContextClosed(ctx)) {
      if (!stopped && !failed) {
        failed = true;
        teardown(false);
        rejectWaiting('ambience audio context closed');
      }
      return;
    }
    const processorOptions: AmbienceWorkletOptions = {
      view,
      paramsBuffer: sharedParamsBuf,
      initialParams: { ...currentParams },
      seed,
      fixedStrength: sanitizeStrength(optFixedStrength, FIXED_STRENGTH),
    };
    const workletNode = new AudioWorkletNode(ctx, AMBIENCE_PROCESSOR, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions,
    });
    if (stopped || failed || isContextClosed(ctx)) {
      safeTeardownWorklet(workletNode, output, false, true);
      if (!stopped && !failed) {
        failed = true;
        teardown(false);
        rejectWaiting('ambience audio context closed');
      }
      return;
    }
    node = workletNode;
    workletNode.port.onmessage = (ev: MessageEvent<AmbienceOut>) => {
      const m = ev?.data;
      if (!m || typeof m !== 'object') return;
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      w.resolve(m);
    };
    workletNode.onprocessorerror = () => {
      if (failed || stopped) return;
      failed = true;
      teardown(true);
      try {
        obs.error(new Error('ambience processor failed'));
      } catch {
        // Isolate telemetry failures during error teardown.
      }
      rejectWaiting('ambience processor failed');
    };
    const queued = pending.splice(0, pending.length);
    for (const m of queued) {
      try {
        workletNode.port.postMessage(m);
      } catch {
        if (m.type === 'stats') {
          const w = waiting.get(m.id);
          if (w) {
            waiting.delete(m.id);
            w.reject(new Error('stats postMessage failed'));
          }
        }
      }
    }
    workletNode.connect(output);
    if (pStats) {
      baseUnderruns = Number.isFinite(pStats.underrunEvents) ? pStats.underrunEvents : 0;
      timer = setInterval(pollUnderruns, UNDERRUN_POLL_MS);
      (timer as unknown as { unref?: () => void }).unref?.();
    }
    try {
      obs.event('audio.ambience.start', {
        sharedView: view !== null,
        sharedParams: sharedParamsBuf !== null,
        sampleRate: ctx.sampleRate,
        underrunsMeasured: pStats !== null,
      });
    } catch {
      // Isolate telemetry failures during audio startup.
    }
  })();
  ready.catch((err: unknown) => {
    if (!failed && !stopped) {
      failed = true;
      teardown(node !== null);
      try {
        obs.error(err, { where: 'audio.ambience.start' });
      } catch {
        // Isolate telemetry failures during startup failure handling.
      }
      rejectWaiting('ambience audio failed to start');
    }
  });

  return {
    ready,
    output,
    get underruns() {
      return underruns;
    },
    setVolume(v: number) {
      if (stopped || failed) return;
      const safe = Number.isFinite(v) ? Math.min(2, Math.max(0, v)) : 0;
      rampGain(ctx, output, safe, 0.05);
    },
    setParams(patch: Readonly<Partial<AmbienceParams>>) {
      if (stopped || failed) return;
      mergeAmbienceParams(currentParams, patch);
      if (sharedParamsViews) {
        writeAmbienceParams(sharedParamsViews, currentParams);
      } else {
        send({ type: 'params', params: { ...currentParams } });
      }
    },
    setWindOverride(strength: number | null) {
      if (stopped || failed) return;
      const safe =
        strength === null || !Number.isFinite(strength) ? null : Math.min(1, Math.max(0, strength));
      send({ type: 'windOverride', strength: safe });
    },
    stats() {
      if (stopped || failed) return Promise.reject(new Error('audio is not running'));
      const id = nextId++;
      return new Promise<AmbienceAudioStats>((resolve, reject) => {
        waiting.set(id, {
          resolve: (s) => {
            pollUnderruns();
            resolve({ ...s, underruns });
          },
          reject,
        });
        if (!send({ type: 'stats', id })) {
          waiting.delete(id);
          reject(new Error('stats postMessage failed'));
        }
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      pollUnderruns();
      rampGain(ctx, output, 0, 0.005);
      rejectWaiting('audio stopped');
      teardown(true);
      try {
        obs.event('audio.ambience.stop', { underruns });
      } catch {
        // Isolate telemetry failures during audio teardown.
      }
    },
  };
}
