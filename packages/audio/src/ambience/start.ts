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

function playbackStats(ctx: BaseAudioContext): PlaybackStats | null {
  const s = (ctx as { playbackStats?: PlaybackStats }).playbackStats;
  return s && typeof s.underrunEvents === 'number' ? s : null;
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
    opts !== null && opts !== undefined && typeof opts === 'object' ? opts : {};
  const output = ctx.createGain();
  output.gain.value =
    safeOpts.volume === undefined
      ? 0.6
      : Number.isFinite(safeOpts.volume)
        ? Math.min(2, Math.max(0, safeOpts.volume))
        : 0;
  output.connect(ctx.destination);

  const currentParams = sanitizeAmbienceParams(safeOpts.initialParams ?? {}, emptyAmbienceParams());
  const sharedAlloc = safeOpts.forceCopyParams ? null : createAmbienceBuffer();
  const sharedParamsBuf = sharedAlloc?.shared ? (sharedAlloc.buffer as SharedArrayBuffer) : null;
  const sharedParamsViews: AmbienceViews | null =
    sharedParamsBuf && sharedAlloc ? sharedAlloc.views : null;
  if (sharedParamsViews) writeAmbienceParams(sharedParamsViews, currentParams);

  const seed = ringSeedToAudioSeed(safeOpts.seed ?? 0x9e37_79b9);

  let node: AudioWorkletNode | null = null;
  let outputConnected = true;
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
      obs.count('audio.underruns', delta);
      obs.event('audio.underrun', { events: delta, total, source: 'ambience' });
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
    await ctx.audioWorklet.addModule(ambienceUrl);
    if (stopped || failed) return;
    const processorOptions: AmbienceWorkletOptions = {
      view,
      paramsBuffer: sharedParamsBuf,
      initialParams: { ...currentParams },
      seed,
      fixedStrength: sanitizeStrength(safeOpts.fixedStrength, FIXED_STRENGTH),
    };
    const workletNode = new AudioWorkletNode(ctx, AMBIENCE_PROCESSOR, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions,
    });
    if (stopped || failed) {
      safeTeardownWorklet(workletNode, output, false, true);
      return;
    }
    node = workletNode;
    workletNode.port.onmessage = (ev: MessageEvent<AmbienceOut>) => {
      const m = ev?.data;
      if (!m) return;
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      w.resolve(m);
    };
    workletNode.onprocessorerror = () => {
      if (failed || stopped) return;
      failed = true;
      teardown(true);
      obs.error(new Error('ambience processor failed'));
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
    }
    obs.event('audio.ambience.start', {
      sharedView: view !== null,
      sharedParams: sharedParamsBuf !== null,
      sampleRate: ctx.sampleRate,
      underrunsMeasured: pStats !== null,
    });
  })();
  ready.catch((err: unknown) => {
    if (!failed && !stopped) {
      failed = true;
      teardown(node !== null);
      obs.error(err, { where: 'audio.ambience.start' });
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
        output.gain.setTargetAtTime(safe, t, 0.05);
      } catch {
        try {
          output.gain.value = safe;
        } catch {
          // Ignore InvalidStateError if the AudioContext closed concurrently.
        }
      }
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
