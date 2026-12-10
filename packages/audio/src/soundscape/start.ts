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

const MAX_PENDING_STATS = 32;

function isContextClosed(ctx: BaseAudioContext): boolean {
  try {
    return ctx?.state === 'closed';
  } catch {
    return true;
  }
}

function ownOpt<K extends keyof StartSoundscapeOptions>(
  opts: StartSoundscapeOptions,
  key: K,
): StartSoundscapeOptions[K] {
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
      // Ignore closed-context gain fallback errors.
    }
  }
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
    opts !== null && opts !== undefined && typeof opts === 'object' && !Array.isArray(opts)
      ? opts
      : {};
  const optVolume = ownOpt(safeOpts, 'volume');
  const optFixedStrength = ownOpt(safeOpts, 'fixedStrength');
  const optSeed = ownOpt(safeOpts, 'seed');
  const optInitialParams = ownOpt(safeOpts, 'initialParams');
  const optInitialHeightM = ownOpt(safeOpts, 'initialHeightM');
  const optInitialSpeedMps = ownOpt(safeOpts, 'initialSpeedMps');
  const optForceCopyParams = ownOpt(safeOpts, 'forceCopyParams');

  const output = ctx.createGain();
  output.gain.value = optVolume === undefined ? 0.6 : clampFinite(optVolume, 0, 2, 0);
  let outputConnected = false;
  try {
    output.connect(ctx.destination);
    outputConnected = true;
  } catch {
    outputConnected = false;
  }

  const currentParams = sanitizeSoundscapeParams(optInitialParams ?? {}, emptySoundscapeParams());
  const sharedAlloc = optForceCopyParams ? null : createSoundscapeBuffer();
  const sharedParamsBuf = sharedAlloc?.shared ? (sharedAlloc.buffer as SharedArrayBuffer) : null;
  const sharedParamsViews: SoundscapeViews | null =
    sharedParamsBuf && sharedAlloc ? sharedAlloc.views : null;
  if (sharedParamsViews) writeSoundscapeParams(sharedParamsViews, currentParams);

  const seed = ringSeedToAudioSeed(optSeed ?? 0x9e37_79b9);

  let node: AudioWorkletNode | null = null;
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
          if (pendingParamsIndex > firstStatsIdx) pendingParamsIndex--;
          if (pendingMotionIndex > firstStatsIdx) pendingMotionIndex--;
          if (pendingWindOverrideIndex > firstStatsIdx) pendingWindOverrideIndex--;
          if (evicted?.type === 'stats') {
            const w = waiting.get(evicted.id);
            if (w) {
              waiting.delete(evicted.id);
              w.reject(new Error('soundscape stats queue overflow'));
            }
          }
        }
      }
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
      try {
        obs.count('audio.underruns', delta);
        obs.event('audio.underrun', { events: delta, total, source: 'soundscape' });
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
    resetPending();
    const current = node;
    node = null;
    const wasConnected = outputConnected;
    outputConnected = false;
    safeTeardownWorklet(current, output, wasConnected, sendStop);
  };

  const ready = (async () => {
    if (stopped || failed || isContextClosed(ctx)) {
      if (!stopped && !failed) {
        failed = true;
        teardown(false);
        rejectWaiting('soundscape audio context closed');
      }
      return;
    }
    if (!ctx?.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
      throw new Error('AudioWorklet is unavailable on this AudioContext');
    }
    await ctx.audioWorklet.addModule(soundscapeUrl);
    if (stopped || failed || isContextClosed(ctx)) {
      if (!stopped && !failed) {
        failed = true;
        teardown(false);
        rejectWaiting('soundscape audio context closed');
      }
      return;
    }
    const processorOptions: SoundscapeWorkletOptions = {
      view,
      paramsBuffer: sharedParamsBuf,
      initialParams: { ...currentParams },
      seed,
      fixedStrength: clampFinite(optFixedStrength, 0, 1, FIXED_STRENGTH),
      ...(optInitialHeightM !== undefined && Number.isFinite(optInitialHeightM)
        ? { initialHeightM: optInitialHeightM }
        : {}),
      ...(optInitialSpeedMps !== undefined && Number.isFinite(optInitialSpeedMps)
        ? { initialSpeedMps: Math.max(0, optInitialSpeedMps) }
        : {}),
    };
    const workletNode = new AudioWorkletNode(ctx, SOUNDSCAPE_PROCESSOR, {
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
        rejectWaiting('soundscape audio context closed');
      }
      return;
    }
    node = workletNode;
    workletNode.port.onmessage = (ev: MessageEvent<SoundscapeOut>) => {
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
        obs.error(new Error('soundscape audio processor error'));
      } catch {
        // Isolate telemetry failures during error teardown.
      }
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
      (timer as unknown as { unref?: () => void }).unref?.();
    }
    try {
      obs.event('audio.soundscape.start', {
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
        obs.error(err, { where: 'audio.soundscape.start' });
      } catch {
        // Isolate telemetry failures during startup failure handling.
      }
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
      rampGain(ctx, output, safe, 0.05);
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
      rampGain(ctx, output, 0, 0.005);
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
