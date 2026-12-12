// Main-thread loader & handle for `'arcward-weather'` procedural rainfall and speed-of-sound
// delayed thunder AudioWorklet (`#1189`, `docs/design/25-audio.md`).
import { obs } from '@arcward/obs';
import { ringSeedToAudioSeed } from '../ambience/params.ts';
import { nextUnderrunDelta, safeTeardownWorklet } from '../lifecycle.ts';
import { clampFinite } from '../soundscape/dsp.ts';
import { UNDERRUN_POLL_MS } from '../start.ts';
import {
  WEATHER_PROCESSOR,
  type WeatherIn,
  type WeatherOut,
  type WeatherWorkletOptions,
  type WeatherWorkletStats,
} from './protocol.ts';
import { createWeatherBuffer, type WeatherViews, writeWeatherParams } from './shared.ts';
import {
  emptyWeatherParams,
  formatThunderCaption,
  MAX_THUNDER_DISTANCE_M,
  mergeWeatherParams,
  sanitizeWeatherParams,
  type ThunderArrivalEvent,
  type WeatherParams,
} from './types.ts';
import weatherUrl from './worklet.ts?worker&url';

const MAX_PENDING_STRIKES = 16;
const MAX_PENDING_STATS = 32;

/** Calmed default linear master volume for standalone weather audio (`#5273`, `Refs #5231`). */
export const DEFAULT_WEATHER_VOLUME = 0.24;

export interface StartWeatherOptions {
  /** Master output volume, linear. Default `DEFAULT_WEATHER_VOLUME` (`0.24`). */
  volume?: number;
  /** Deterministic audio seed (typically `ring.seed`). */
  seed?: bigint | number;
  /** Initial rainfall & atmospheric parameters. */
  initialParams?: Readonly<Partial<WeatherParams>>;
  /** Optional listener invoked when delayed thunder reaches the player (for WCAG captions). */
  onThunderArrive?: (event: ThunderArrivalEvent) => void;
  /** Force the `postMessage` parameter channel even when cross-origin isolated (for tests). */
  forceCopyParams?: boolean;
}

export interface WeatherAudioStats extends WeatherWorkletStats {
  underruns: number | null;
}

export interface WeatherAudioHandle {
  readonly ready: Promise<void>;
  readonly output: GainNode;
  readonly underruns: number | null;
  setVolume(v: number): void;
  setParams(patch: Readonly<Partial<WeatherParams>>): void;
  /** Schedules a lightning strike at `distanceM` (arrives after `distanceM / 343` s). */
  scheduleThunder(distanceM: number, pan?: number, intensity?: number): void;
  stats(): Promise<WeatherAudioStats>;
  stop(): void;
}

interface PlaybackStats {
  underrunEvents: number;
}

function isContextClosed(ctx: BaseAudioContext): boolean {
  try {
    return ctx?.state === 'closed';
  } catch {
    return true;
  }
}

function ownOpt<K extends keyof StartWeatherOptions>(
  opts: StartWeatherOptions,
  key: K,
): StartWeatherOptions[K] {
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
  const t = Number.isFinite(ctx.currentTime) ? Math.max(0, ctx.currentTime) : 0;
  const param = output.gain as AudioParam & {
    cancelAndHoldAtTime?: (cancelTime: number) => AudioParam;
  };
  try {
    if (typeof param.cancelAndHoldAtTime === 'function') {
      param.cancelAndHoldAtTime(t);
    } else if (typeof param.cancelScheduledValues === 'function') {
      param.cancelScheduledValues(t);
    }
  } catch {
    // Ignore non-standard AudioParam cancellation errors.
  }
  try {
    param.setTargetAtTime(target, t, tauS);
  } catch {
    try {
      param.value = target;
    } catch {
      // Ignore InvalidStateError if the AudioContext closed concurrently.
    }
  }
}

/**
 * Starts the procedural rainfall and distance-delayed thunder AudioWorklet on `ctx`.
 */
export function startWeatherAudio(
  ctx: BaseAudioContext,
  opts?: StartWeatherOptions | null,
): WeatherAudioHandle {
  const safeOpts: StartWeatherOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const optVolume = ownOpt(safeOpts, 'volume');
  const optSeed = ownOpt(safeOpts, 'seed');
  const optInitialParams = ownOpt(safeOpts, 'initialParams');
  const optOnThunderArrive = ownOpt(safeOpts, 'onThunderArrive');
  const optForceCopyParams = ownOpt(safeOpts, 'forceCopyParams');
  const output = ctx.createGain();
  output.gain.value =
    optVolume === undefined ? DEFAULT_WEATHER_VOLUME : clampFinite(optVolume, 0, 2, 0);
  let outputConnected = false;
  try {
    output.connect(ctx.destination);
    outputConnected = true;
  } catch {
    outputConnected = false;
  }

  const currentParams = sanitizeWeatherParams(optInitialParams ?? {}, emptyWeatherParams());
  const sharedAlloc = optForceCopyParams ? null : createWeatherBuffer();
  const sharedParamsBuf = sharedAlloc?.shared ? (sharedAlloc.buffer as SharedArrayBuffer) : null;
  const sharedParamsViews: WeatherViews | null =
    sharedParamsBuf && sharedAlloc ? sharedAlloc.views : null;
  if (sharedParamsViews) writeWeatherParams(sharedParamsViews, currentParams);
  const seed = ringSeedToAudioSeed(optSeed ?? 0x9e37_79b9);

  let node: AudioWorkletNode | null = null;
  let stopped = false;
  let failed = false;
  let nextId = 1;
  const waiting = new Map<
    number,
    { resolve: (s: WeatherWorkletStats) => void; reject: (e: Error) => void }
  >();
  const rejectWaiting = (reason: string) => {
    for (const w of waiting.values()) w.reject(new Error(reason));
    waiting.clear();
  };
  const pending: WeatherIn[] = [];
  const send = (m: WeatherIn): boolean => {
    if (node) {
      try {
        node.port.postMessage(m);
        return true;
      } catch {
        return false;
      }
    }
    if (m.type === 'params') {
      const idx = pending.findIndex((item) => item.type === 'params');
      if (idx >= 0) pending[idx] = m;
      else pending.push(m);
      return true;
    }
    if (m.type === 'strike') {
      let strikeCount = 0;
      let firstStrikeIdx = -1;
      for (let i = 0; i < pending.length; i++) {
        if (pending[i]?.type === 'strike') {
          if (firstStrikeIdx < 0) firstStrikeIdx = i;
          strikeCount++;
        }
      }
      if (strikeCount >= MAX_PENDING_STRIKES && firstStrikeIdx >= 0) {
        pending.splice(firstStrikeIdx, 1);
      }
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
            w.reject(new Error('weather stats queue overflow'));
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
        obs.event('audio.underrun', { events: delta, total, source: 'weather' });
      } catch {
        // Isolate telemetry failures.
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
    const wasConnected = outputConnected;
    outputConnected = false;
    safeTeardownWorklet(current, output, wasConnected, sendStop);
  };

  const ready = (async () => {
    if (stopped || failed || isContextClosed(ctx)) {
      if (!stopped && !failed) {
        failed = true;
        teardown(false);
        rejectWaiting('weather audio context closed');
      }
      return;
    }
    if (!ctx?.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
      throw new Error('AudioWorklet is unavailable on this AudioContext');
    }
    await ctx.audioWorklet.addModule(weatherUrl);
    if (stopped || failed || isContextClosed(ctx)) {
      if (!stopped && !failed) {
        failed = true;
        teardown(false);
        rejectWaiting('weather audio context closed');
      }
      return;
    }
    const processorOptions: WeatherWorkletOptions = {
      initialParams: { ...currentParams },
      seed,
      paramsBuffer: sharedParamsBuf,
    };
    const workletNode = new AudioWorkletNode(ctx, WEATHER_PROCESSOR, {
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
        rejectWaiting('weather audio context closed');
      }
      return;
    }
    node = workletNode;
    workletNode.port.onmessage = (ev: MessageEvent<WeatherOut>) => {
      const m = ev?.data;
      if (!m || typeof m !== 'object') return;
      if (m.type === 'thunderArrive') {
        try {
          if (typeof optOnThunderArrive === 'function') {
            optOnThunderArrive(formatThunderCaption(m.distanceM, m.pan, m.intensity));
          }
        } catch {
          // Isolate UI caption listener errors so worklet messages continue cleanly.
        }
        return;
      }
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
        obs.error(new Error('weather audio processor error'));
      } catch {
        // Isolate telemetry failures.
      }
      rejectWaiting('audio processor error');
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
            w.reject(new Error('weather audio port closed'));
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
      obs.event('audio.weather.start', {
        sampleRate: ctx.sampleRate,
        underrunsMeasured: pStats !== null,
      });
    } catch {
      // Isolate telemetry failures.
    }
  })();
  ready.catch((err: unknown) => {
    if (!failed && !stopped) {
      failed = true;
      teardown(node !== null);
      try {
        obs.error(err, { where: 'audio.weather.start' });
      } catch {
        // Isolate telemetry failures.
      }
      rejectWaiting('weather audio failed to start');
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
      const clamped = clampFinite(v, 0, 2, 0);
      rampGain(ctx, output, clamped, 0.05);
    },
    setParams(patch: Readonly<Partial<WeatherParams>>) {
      if (stopped || failed) return;
      mergeWeatherParams(currentParams, patch);
      if (sharedParamsViews) {
        writeWeatherParams(sharedParamsViews, currentParams);
      } else {
        send({ type: 'params', params: { ...currentParams } });
      }
    },
    scheduleThunder(distanceM: number, pan = 0, intensity = 0.85) {
      if (stopped || failed) return;
      if (!Number.isFinite(distanceM) || distanceM < 0 || distanceM > MAX_THUNDER_DISTANCE_M) {
        return;
      }
      send({
        type: 'strike',
        distanceM,
        pan: clampFinite(pan, -1, 1, 0),
        intensity: clampFinite(intensity, 0.1, 1, 0.85),
      });
    },
    stats() {
      if (stopped || failed) return Promise.reject(new Error('audio is not running'));
      const id = nextId++;
      return new Promise<WeatherAudioStats>((resolve, reject) => {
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
        obs.event('audio.weather.stop', { underruns });
      } catch {
        // Isolate telemetry failures during teardown.
      }
    },
  };
}
