// startAudio: the main-thread side of the sound path (docs/design/14). Called by the app
// shell on the first user gesture, behind `?flags=audio` until Paul has heard it.
import { obs } from '@arcward/obs';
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

/**
 * Starts the wind. `view` is the sim's view snapshot (shared memory), or null when the
 * page is not cross-origin isolated: the wind then plays at a fixed strength.
 */
export function startAudio(
  ctx: BaseAudioContext,
  view: SharedArrayBuffer | null,
  opts: StartAudioOptions = {},
): AudioHandle {
  const output = ctx.createGain();
  output.gain.value = opts.volume ?? 0.6;
  output.connect(ctx.destination);

  let node: AudioWorkletNode | null = null;
  let stopped = false;
  let nextId = 1;
  const waiting = new Map<number, (s: WindStats) => void>();
  const pending: WindIn[] = [];
  const send = (m: WindIn) => {
    if (node) node.port.postMessage(m);
    else pending.push(m);
  };

  // Underruns: Chrome counts them for the whole context; report the change each second.
  const stats = playbackStats(ctx);
  let underruns: number | null = stats ? 0 : null;
  let base = stats?.underrunEvents ?? 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const pollUnderruns = () => {
    if (!stats) return;
    const total = stats.underrunEvents - base;
    const delta = total - (underruns ?? 0);
    if (delta > 0) {
      obs.count('audio.underruns', delta);
      obs.event('audio.underrun', { events: delta, total });
    }
    underruns = total;
  };

  const ready = (async () => {
    await ctx.audioWorklet.addModule(windUrl);
    if (stopped) return;
    const options: WindOptions = {
      view,
      fixedStrength: opts.fixedStrength ?? FIXED_STRENGTH,
    };
    node = new AudioWorkletNode(ctx, WIND_PROCESSOR, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: options,
    });
    node.port.onmessage = (ev: MessageEvent<WindOut>) => {
      const m = ev.data;
      const resolve = waiting.get(m.id);
      if (!resolve) return;
      waiting.delete(m.id);
      resolve(m);
    };
    node.onprocessorerror = () => obs.error(new Error('wind processor failed'));
    for (const m of pending) node.port.postMessage(m);
    pending.length = 0;
    node.connect(output);
    if (stats) {
      base = stats.underrunEvents;
      timer = setInterval(pollUnderruns, UNDERRUN_POLL_MS);
    }
    obs.event('audio.start', {
      shared: view !== null,
      sampleRate: ctx.sampleRate,
      underrunsMeasured: stats !== null,
    });
  })();
  ready.catch((err: unknown) => obs.error(err, { where: 'audio.start' }));

  return {
    ready,
    output,
    get underruns() {
      return underruns;
    },
    setVolume(v: number) {
      output.gain.setTargetAtTime(v, ctx.currentTime, 0.05);
    },
    override(strength: number | null) {
      send({ type: 'override', strength });
    },
    stats() {
      if (stopped && !node) return Promise.reject(new Error('audio stopped before it started'));
      const id = nextId++;
      return new Promise<AudioStats>((resolve) => {
        waiting.set(id, (s) => {
          pollUnderruns();
          resolve({ ...s, underruns });
        });
        send({ type: 'stats', id });
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== undefined) clearInterval(timer);
      pollUnderruns();
      send({ type: 'stop' });
      node?.disconnect();
      output.disconnect();
      obs.event('audio.stop', { underruns });
    },
  };
}
