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

export interface StartWeatherOptions {
  /** Master output volume, linear. Default `0.6`. */
  volume?: number;
  /** Deterministic audio seed (typically `ring.seed`). */
  seed?: bigint | number;
  /** Initial rainfall & atmospheric parameters. */
  initialParams?: Readonly<Partial<WeatherParams>>;
  /** Optional listener invoked when delayed thunder reaches the player (for WCAG captions). */
  onThunderArrive?: (event: ThunderArrivalEvent) => void;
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

function playbackStats(ctx: BaseAudioContext): PlaybackStats | null {
  const s = (ctx as { playbackStats?: PlaybackStats }).playbackStats;
  return s && typeof s.underrunEvents === 'number' ? s : null;
}

/**
 * Starts the procedural rainfall and distance-delayed thunder AudioWorklet on `ctx`.
 */
export function startWeatherAudio(
  ctx: BaseAudioContext,
  opts?: StartWeatherOptions | null,
): WeatherAudioHandle {
  const safeOpts: StartWeatherOptions = opts && typeof opts === 'object' ? opts : {};
  const output = ctx.createGain();
  output.gain.value = safeOpts.volume === undefined ? 0.6 : clampFinite(safeOpts.volume, 0, 2, 0);
  output.connect(ctx.destination);

  const currentParams = sanitizeWeatherParams(safeOpts.initialParams ?? {}, emptyWeatherParams());
  const seed = ringSeedToAudioSeed(safeOpts.seed ?? 0x9e37_79b9);

  let node: AudioWorkletNode | null = null;
  let outputConnected = true;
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
    await ctx.audioWorklet.addModule(weatherUrl);
    if (stopped || failed) return;
    const processorOptions: WeatherWorkletOptions = {
      initialParams: { ...currentParams },
      seed,
    };
    const workletNode = new AudioWorkletNode(ctx, WEATHER_PROCESSOR, {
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
    workletNode.port.onmessage = (ev: MessageEvent<WeatherOut>) => {
      const m = ev?.data;
      if (!m || typeof m !== 'object') return;
      if (m.type === 'thunderArrive') {
        try {
          safeOpts.onThunderArrive?.(formatThunderCaption(m.distanceM, m.pan, m.intensity));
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
        param.setTargetAtTime(clamped, t, 0.05);
      } catch {
        try {
          param.value = clamped;
        } catch {
          // Ignore InvalidStateError if the AudioContext closed concurrently.
        }
      }
    },
    setParams(patch: Readonly<Partial<WeatherParams>>) {
      if (stopped || failed) return;
      mergeWeatherParams(currentParams, patch);
      send({ type: 'params', params: { ...currentParams } });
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
