// Main-thread loader and handle for the procedural macro-space soundscape AudioWorklet
// (`docs/tasks/audio-soundscape.md`, gated behind `?flags=audio-soundscape`).
import { obs } from '@arcward/obs';
import { nextUnderrunDelta, safeTeardownWorklet } from '../lifecycle.ts';
import { UNDERRUN_POLL_MS } from '../start.ts';
import { FIXED_STRENGTH } from '../wind-params.ts';
import { clamp01, clampFinite } from './dsp.ts';
import {
  emptySoundscapeParams,
  mergeSoundscapeParams,
  ringSeedToAudioSeed,
  type SoundscapeParams,
  sanitizeSoundscapeParams,
} from './params.ts';
import {
  SOUNDSCAPE_PROCESSOR,
  type SoundscapeIn,
  type SoundscapeOut,
  type SoundscapeWorkletOptions,
  type SoundscapeWorkletStats,
} from './protocol.ts';
import { createSoundscapeBuffer, type SoundscapeViews, writeSoundscapeParams } from './shared.ts';
import soundscapeUrl from './worklet.ts?worker&url';

export interface StartSoundscapeOptions {
  /** Master output volume, linear. Default `0.6`. */
  volume?: number;
  /** Wind strength used before a shared view snapshot has been written. */
  fixedStrength?: number;
  /** Deterministic seed (typically `ring.seed`) giving each ring subtle gust variation. */
  seed?: bigint | number;
  /** Initial soundscape & accessibility parameter values. */
  initialParams?: Readonly<Partial<SoundscapeParams>>;
  /** Optional initial listener altitude above datum (metres) when `view === null`. */
  initialHeightM?: number;
  /** Optional initial listener speed (m/s) when `view === null`. */
  initialSpeedMps?: number;
  /** Force the `postMessage` parameter channel even when cross-origin isolated (for tests). */
  forceCopyParams?: boolean;
}

export interface SoundscapeAudioStats extends SoundscapeWorkletStats {
  /** Underrun events observed since start, or `null` when unsupported by the host browser. */
  underruns: number | null;
}

export interface SoundscapeAudioHandle {
  readonly ready: Promise<void>;
  readonly output: GainNode;
  readonly underruns: number | null;
  setVolume(v: number): void;
  /** Updates one or more soundscape / accessibility parameters (lock-free when isolated). */
  setParams(patch: Readonly<Partial<SoundscapeParams>>): void;
  /** Updates listener altitude (`heightM`) and speed (`speedMps`) when `view === null`. */
  setMotion(heightM: number, speedMps: number): void;
  /** Forces wind exposure in `[0, 1]`; `null` returns control to the shared view snapshot. */
  setWindOverride(strength: number | null): void;
  stats(): Promise<SoundscapeAudioStats>;
  stop(): void;
}

interface PlaybackStats {
  underrunEvents: number;
}

function playbackStats(ctx: BaseAudioContext): PlaybackStats | null {
  const s = (ctx as { playbackStats?: PlaybackStats }).playbackStats;
  return s && typeof s.underrunEvents === 'number' ? s : null;
}

/**
 * Starts the macro-space procedural soundscape AudioWorklet on `ctx`. Reads listener height and
 * speed from `view` when cross-origin isolated, and streams `SoundscapeParams` over a lock-free
 * seqlock `SharedArrayBuffer` with automatic `postMessage` fallback otherwise.
 */
export function startSoundscapeAudio(
  ctx: BaseAudioContext,
  view: SharedArrayBuffer | null,
  opts: StartSoundscapeOptions = {},
): SoundscapeAudioHandle {
  const safeOpts: StartSoundscapeOptions =
    opts !== null && opts !== undefined && typeof opts === 'object' ? opts : {};
  const output = ctx.createGain();
  output.gain.value = safeOpts.volume === undefined ? 0.6 : clampFinite(safeOpts.volume, 0, 2, 0);
  output.connect(ctx.destination);

  const currentParams = sanitizeSoundscapeParams(
    safeOpts.initialParams ?? {},
    emptySoundscapeParams(),
  );
  const sharedAlloc = safeOpts.forceCopyParams ? null : createSoundscapeBuffer();
  const sharedParamsBuf = sharedAlloc?.shared ? (sharedAlloc.buffer as SharedArrayBuffer) : null;
  const sharedParamsViews: SoundscapeViews | null =
    sharedParamsBuf && sharedAlloc ? sharedAlloc.views : null;
  if (sharedParamsViews) writeSoundscapeParams(sharedParamsViews, currentParams);

  const seed = ringSeedToAudioSeed(safeOpts.seed ?? 0x9e37_79b9);

  let node: AudioWorkletNode | null = null;
  let outputConnected = true;
  let stopped = false;
  let failed = false;
  let nextId = 1;
  const waiting = new Map<
    number,
    { resolve: (s: SoundscapeWorkletStats) => void; reject: (e: Error) => void }
  >();
  const rejectWaiting = (reason: string) => {
    for (const w of waiting.values()) w.reject(new Error(reason));
    waiting.clear();
  };
  const pending: SoundscapeIn[] = [];
  let pendingParamsIndex = -1;
  let pendingMotionIndex = -1;
  let pendingWindOverrideIndex = -1;
  const resetPending = () => {
    pending.length = 0;
    pendingParamsIndex = -1;
    pendingMotionIndex = -1;
    pendingWindOverrideIndex = -1;
  };
  const send = (m: SoundscapeIn): boolean => {
    if (node) {
      try {
        node.port.postMessage(m);
        return true;
      } catch {
        return false;
      }
    }
    if (m.type === 'params') {
      if (pendingParamsIndex >= 0) pending[pendingParamsIndex] = m;
      else {
        pendingParamsIndex = pending.length;
        pending.push(m);
      }
    } else if (m.type === 'motion') {
      if (pendingMotionIndex >= 0) pending[pendingMotionIndex] = m;
      else {
        pendingMotionIndex = pending.length;
        pending.push(m);
      }
    } else if (m.type === 'windOverride') {
      if (pendingWindOverrideIndex >= 0) pending[pendingWindOverrideIndex] = m;
      else {
        pendingWindOverrideIndex = pending.length;
        pending.push(m);
      }
    } else {
      pending.push(m);
    }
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
      obs.event('audio.underrun', { events: delta, total, source: 'soundscape' });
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
    const wasConnected = outputConnected;
    outputConnected = false;
    safeTeardownWorklet(current, output, wasConnected, sendStop);
  };

  const ready = (async () => {
    await ctx.audioWorklet.addModule(soundscapeUrl);
    if (stopped || failed) return;
    const processorOptions: SoundscapeWorkletOptions = {
      view,
      paramsBuffer: sharedParamsBuf,
      initialParams: { ...currentParams },
      seed,
      fixedStrength: clampFinite(safeOpts.fixedStrength, 0, 1, FIXED_STRENGTH),
      ...(safeOpts.initialHeightM !== undefined && Number.isFinite(safeOpts.initialHeightM)
        ? { initialHeightM: safeOpts.initialHeightM }
        : {}),
      ...(safeOpts.initialSpeedMps !== undefined && Number.isFinite(safeOpts.initialSpeedMps)
        ? { initialSpeedMps: Math.max(0, safeOpts.initialSpeedMps) }
        : {}),
    };
    const workletNode = new AudioWorkletNode(ctx, SOUNDSCAPE_PROCESSOR, {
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
    workletNode.port.onmessage = (ev: MessageEvent<SoundscapeOut>) => {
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
      obs.error(new Error('soundscape audio processor error'));
      rejectWaiting('audio processor error');
    };
    const queued = pending.splice(0, pending.length);
    pendingParamsIndex = -1;
    pendingMotionIndex = -1;
    pendingWindOverrideIndex = -1;
    for (const m of queued) {
      try {
        workletNode.port.postMessage(m);
      } catch {
        if (m.type === 'stats') {
          const w = waiting.get(m.id);
          if (w) {
            waiting.delete(m.id);
            w.reject(new Error('soundscape audio port closed'));
          }
        }
      }
    }
    workletNode.connect(output);
    if (pStats) {
      baseUnderruns = Number.isFinite(pStats.underrunEvents) ? pStats.underrunEvents : 0;
      timer = setInterval(pollUnderruns, UNDERRUN_POLL_MS);
    }
    obs.event('audio.soundscape.start', {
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
      obs.error(err, { where: 'audio.soundscape.start' });
      rejectWaiting('soundscape audio failed to start');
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
      const safe = clampFinite(v, 0, 2, 0);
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
    setParams(patch: Readonly<Partial<SoundscapeParams>>) {
      if (stopped || failed) return;
      mergeSoundscapeParams(currentParams, patch);
      if (sharedParamsViews) {
        writeSoundscapeParams(sharedParamsViews, currentParams);
      } else {
        send({ type: 'params', params: { ...currentParams } });
      }
    },
    setMotion(heightM: number, speedMps: number) {
      if (stopped || failed) return;
      if (!Number.isFinite(heightM) || !Number.isFinite(speedMps)) return;
      send({ type: 'motion', heightM, speedMps: Math.max(0, speedMps) });
    },
    setWindOverride(strength: number | null) {
      if (stopped || failed) return;
      const safe = strength === null || !Number.isFinite(strength) ? null : clamp01(strength);
      send({ type: 'windOverride', strength: safe });
    },
    stats() {
      if (stopped || failed) return Promise.reject(new Error('audio is not running'));
      const id = nextId++;
      return new Promise<SoundscapeAudioStats>((resolve, reject) => {
        waiting.set(id, {
          resolve: (s) => {
            pollUnderruns();
            resolve({ ...s, underruns });
          },
          reject,
        });
        if (!send({ type: 'stats', id })) {
          waiting.delete(id);
          reject(new Error('soundscape audio port closed'));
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
        obs.event('audio.soundscape.stop', { underruns });
      } catch {
        // Isolate telemetry failures during audio teardown.
      }
    },
  };
}
