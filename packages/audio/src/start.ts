// startAudio: the main-thread side of the sound path (docs/design/14). Called by the app
// shell on the first user gesture, behind `?flags=audio` until Paul has heard it.
import { obs } from '@arcward/obs';
import { nextUnderrunDelta, safeTeardownWorklet } from './lifecycle.ts';
import { FIXED_STRENGTH } from './wind-params.ts';
import {
  WIND_PROCESSOR,
  type WindIn,
  type WindOptions,
  type WindOut,
  type WindStats,
} from './worklet/protocol.ts';
import windUrl from './worklet/wind.ts?worker&url';

/** The flag that switches sound on: `?flags=audio`. */
export const AUDIO_FLAG = 'audio';
/** How often the underrun counter is read, ms (the browser updates it about once a second). */
export const UNDERRUN_POLL_MS = 1000;

export interface StartAudioOptions {
  /** Master volume, linear. Default 0.6. */
  volume?: number;
  /** Strength when there is no shared memory. Default `FIXED_STRENGTH`. */
  fixedStrength?: number;
}

export interface AudioStats extends WindStats {
  /** Underrun events since start, from `AudioContext.playbackStats`; null where the browser does not report them. */
  underruns: number | null;
}

export interface AudioHandle {
  /** Settles when the worklet is loaded and playing. Rejects (and reports through obs) if it fails. */
  readonly ready: Promise<void>;
  /** Master gain, connected to the context's destination. */
  readonly output: GainNode;
  /** Underrun events counted since start (null if unmeasurable here). */
  readonly underruns: number | null;
  setVolume(v: number): void;
  /** Force a wind strength in [0, 1]; null goes back to following the sim. */
  override(strength: number | null): void;
  stats(): Promise<AudioStats>;
  stop(): void;
}

/** The parts of Chrome's `AudioContext.playbackStats` read here. */
interface PlaybackStats {
  underrunEvents: number;
}

function playbackStats(ctx: BaseAudioContext): PlaybackStats | null {
  const s = (ctx as { playbackStats?: PlaybackStats }).playbackStats;
  return s && typeof s.underrunEvents === 'number' ? s : null;
}

function sanitizeVolume(v: number | undefined, fallback: number): number {
  if (v === undefined) return fallback;
  return Number.isFinite(v) ? Math.min(2, Math.max(0, v)) : 0;
}

function sanitizeStrength(v: number | undefined, fallback: number): number {
  if (v === undefined || !Number.isFinite(v)) return fallback;
  return Math.min(1, Math.max(0, v));
}

/**
 * Starts the wind. `view` is the sim's view snapshot (shared memory), or null when the
 * page is not cross-origin isolated: the wind then plays at a fixed strength.
 */
export function startAudio(
  ctx: BaseAudioContext,
  view: SharedArrayBuffer | null,
  opts: StartAudioOptions = {},
): AudioHandle {
  const safeOpts: StartAudioOptions =
    opts !== null && opts !== undefined && typeof opts === 'object' ? opts : {};
  const output = ctx.createGain();
  output.gain.value = sanitizeVolume(safeOpts.volume, 0.6);
  output.connect(ctx.destination);

  let node: AudioWorkletNode | null = null;
  let outputConnected = true;
  let stopped = false;
  let failed = false;
  let nextId = 1;
  const waiting = new Map<
    number,
    { resolve: (s: WindStats) => void; reject: (e: Error) => void }
  >();
  /** Fails every outstanding `stats()` request; nothing will answer them now. */
  const rejectWaiting = (reason: string) => {
    for (const w of waiting.values()) w.reject(new Error(reason));
    waiting.clear();
  };
  const pending: WindIn[] = [];
  let pendingOverrideIndex = -1;
  const resetPending = () => {
    pending.length = 0;
    pendingOverrideIndex = -1;
  };
  const send = (m: WindIn): boolean => {
    if (node) {
      try {
        node.port.postMessage(m);
        return true;
      } catch {
        return false;
      }
    }
    if (m.type === 'override') {
      if (pendingOverrideIndex >= 0) pending[pendingOverrideIndex] = m;
      else {
        pendingOverrideIndex = pending.length;
        pending.push(m);
      }
    } else {
      pending.push(m);
    }
    return true;
  };

  // Underruns: Chrome counts them for the whole context; report the change each second.
  const stats = playbackStats(ctx);
  let underruns: number | null = stats ? 0 : null;
  let base = stats && Number.isFinite(stats.underrunEvents) ? stats.underrunEvents : 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const pollUnderruns = () => {
    if (!stats) return;
    const { total, delta } = nextUnderrunDelta(stats.underrunEvents, base, underruns ?? 0);
    if (delta > 0) {
      obs.count('audio.underruns', delta);
      obs.event('audio.underrun', { events: delta, total });
    }
    underruns = total;
  };

  const teardown = (sendStop: boolean) => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    resetPending();
    const current = node;
    node = null;
    const disconnectOutput = outputConnected;
    outputConnected = false;
    safeTeardownWorklet(current, output, disconnectOutput, sendStop);
  };

  const ready = (async () => {
    await ctx.audioWorklet.addModule(windUrl);
    if (stopped || failed) return;
    const options: WindOptions = {
      view,
      fixedStrength: sanitizeStrength(safeOpts.fixedStrength, FIXED_STRENGTH),
    };
    const workletNode = new AudioWorkletNode(ctx, WIND_PROCESSOR, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: options,
    });
    if (stopped || failed) {
      safeTeardownWorklet(workletNode, output, false, true);
      return;
    }
    node = workletNode;
    workletNode.port.onmessage = (ev: MessageEvent<WindOut>) => {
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
      obs.error(new Error('wind processor failed'));
      rejectWaiting('wind processor failed');
    };
    const queued = pending.splice(0, pending.length);
    pendingOverrideIndex = -1;
    for (const m of queued) {
      try {
        workletNode.port.postMessage(m);
      } catch {
        if (m.type === 'stats') {
          const w = waiting.get(m.id);
          if (w) {
            waiting.delete(m.id);
            w.reject(new Error('audio port closed'));
          }
        }
      }
    }
    workletNode.connect(output);
    if (stats) {
      base = Number.isFinite(stats.underrunEvents) ? stats.underrunEvents : 0;
      timer = setInterval(pollUnderruns, UNDERRUN_POLL_MS);
    }
    obs.event('audio.start', {
      shared: view !== null,
      sampleRate: ctx.sampleRate,
      underrunsMeasured: stats !== null,
    });
  })();
  ready.catch((err: unknown) => {
    if (!failed && !stopped) {
      failed = true;
      teardown(node !== null);
      obs.error(err, { where: 'audio.start' });
      rejectWaiting('audio failed to start');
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
      const safe = sanitizeVolume(v, 0);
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
          // Ignore closed-context gain fallback errors.
        }
      }
    },
    override(strength: number | null) {
      if (stopped || failed) return;
      const safe =
        strength === null || !Number.isFinite(strength) ? null : Math.min(1, Math.max(0, strength));
      send({ type: 'override', strength: safe });
    },
    stats() {
      if (stopped || failed) return Promise.reject(new Error('audio is not running'));
      const id = nextId++;
      return new Promise<AudioStats>((resolve, reject) => {
        waiting.set(id, {
          resolve: (s) => {
            pollUnderruns();
            resolve({ ...s, underruns });
          },
          reject,
        });
        if (!send({ type: 'stats', id })) {
          waiting.delete(id);
          reject(new Error('audio port closed'));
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
        obs.event('audio.stop', { underruns });
      } catch {
        // Isolate telemetry failures during audio teardown.
      }
    },
  };
}
