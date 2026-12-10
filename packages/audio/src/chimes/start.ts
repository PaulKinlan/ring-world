// Main-thread loader and handle for the procedural modal wind-chime AudioWorklet (`#194`).
import { obs } from '@arcward/obs';
import { nextUnderrunDelta, safeTeardownWorklet } from '../lifecycle.ts';
import { clampFinite } from '../soundscape/dsp.ts';
import { UNDERRUN_POLL_MS } from '../start.ts';
import {
  type ChimeParams,
  emptyChimeParams,
  mergeChimeParams,
  sanitizeChimeParams,
} from './params.ts';
import {
  CHIME_PROCESSOR,
  type ChimeIn,
  type ChimeOut,
  type ChimeWorkletOptions,
  type ChimeWorkletStats,
} from './protocol.ts';
import { type ChimeViews, createChimeBuffer, writeChimeParams } from './shared.ts';
import chimesUrl from './worklet.ts?worker&url';

export interface StartChimeOptions {
  /** Master output volume, linear. Default `0.7`. */
  volume?: number;
  /** Initial wind-chime parameters. */
  initialParams?: Readonly<Partial<ChimeParams>>;
  /** Force the `postMessage` parameter channel even when cross-origin isolated (for tests). */
  forceCopyParams?: boolean;
}

export interface ChimeAudioStats extends ChimeWorkletStats {
  /** Underrun events observed since start, or `null` when unsupported by host browser. */
  underruns: number | null;
}

export interface ChimeAudioHandle {
  readonly ready: Promise<void>;
  readonly output: GainNode;
  readonly underruns: number | null;
  setVolume(v: number): void;
  setParams(patch: Readonly<Partial<ChimeParams>>): void;
  stats(): Promise<ChimeAudioStats>;
  stop(): void;
}

interface PlaybackStats {
  underrunEvents: number;
}

function safeObsEvent(name: string, payload?: Record<string, unknown>): void {
  try {
    obs.event(name, payload);
  } catch {
    // Isolate telemetry errors from audio lifecycle.
  }
}

function safeObsCount(name: string, delta: number): void {
  try {
    obs.count(name, delta);
  } catch {
    // Isolate telemetry errors from audio lifecycle.
  }
}

function safeObsError(err: unknown, context?: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Isolate telemetry errors from audio lifecycle.
  }
}

function playbackStats(ctx: BaseAudioContext): PlaybackStats | null {
  const s = (ctx as { playbackStats?: PlaybackStats }).playbackStats;
  return s && typeof s.underrunEvents === 'number' ? s : null;
}

/**
 * Starts the procedural modal wind-chime AudioWorklet on `ctx`, streaming `ChimeParams`
 * over a lock-free `SharedArrayBuffer` seqlock with `postMessage` fallback.
 */
export function startChimeAudio(
  ctx: BaseAudioContext,
  opts: StartChimeOptions | null = {},
): ChimeAudioHandle {
  const safeOpts: StartChimeOptions = opts && typeof opts === 'object' ? opts : {};
  const output = ctx.createGain();
  output.gain.value = safeOpts.volume === undefined ? 0.7 : clampFinite(safeOpts.volume, 0, 2, 0);
  output.connect(ctx.destination);

  const currentParams = sanitizeChimeParams(safeOpts.initialParams ?? {}, emptyChimeParams());
  const sharedAlloc = safeOpts.forceCopyParams ? null : createChimeBuffer();
  const sharedParamsBuf = sharedAlloc?.shared ? (sharedAlloc.buffer as SharedArrayBuffer) : null;
  const sharedParamsViews: ChimeViews | null =
    sharedParamsBuf && sharedAlloc ? sharedAlloc.views : null;
  if (sharedParamsViews) writeChimeParams(sharedParamsViews, currentParams);

  let node: AudioWorkletNode | null = null;
  let outputConnected = true;
  let stopped = false;
  let failed = false;
  let nextId = 1;
  const waiting = new Map<
    number,
    { resolve: (s: ChimeWorkletStats) => void; reject: (e: Error) => void }
  >();
  const rejectWaiting = (reason: string) => {
    for (const w of waiting.values()) w.reject(new Error(reason));
    waiting.clear();
  };
  const pending: ChimeIn[] = [];
  let pendingParamsIndex = -1;
  const send = (m: ChimeIn): boolean => {
    if (node) {
      try {
        node.port.postMessage(m);
        return true;
      } catch {
        // Port already closed or worklet terminated.
        return false;
      }
    }
    if (m.type === 'params') {
      if (pendingParamsIndex >= 0) {
        pending[pendingParamsIndex] = m;
      } else {
        pendingParamsIndex = pending.length;
        pending.push(m);
      }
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
      safeObsCount('audio.underruns', delta);
      safeObsEvent('audio.underrun', { events: delta, total, source: 'chimes' });
    }
    underruns = total;
  };

  const teardown = (sendStop: boolean) => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    pending.length = 0;
    pendingParamsIndex = -1;
    const current = node;
    node = null;
    const wasConnected = outputConnected;
    outputConnected = false;
    safeTeardownWorklet(current, output, wasConnected, sendStop);
  };

  const isClosed = (): boolean => ctx.state === 'closed';

  const ready = (async () => {
    if (isClosed()) {
      throw new Error('chimes audio context closed');
    }
    await ctx.audioWorklet.addModule(chimesUrl);
    if (stopped || failed) return;
    if (isClosed()) {
      throw new Error('chimes audio context closed');
    }
    const processorOptions: ChimeWorkletOptions = {
      paramsBuffer: sharedParamsBuf,
      initialParams: { ...currentParams },
    };
    const workletNode = new AudioWorkletNode(ctx, CHIME_PROCESSOR, {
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
    workletNode.port.onmessage = (ev: MessageEvent<ChimeOut>) => {
      const m = ev?.data;
      if (!m || typeof m !== 'object' || typeof m.id !== 'number') return;
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      w.resolve(m);
    };
    workletNode.onprocessorerror = () => {
      if (failed || stopped) return;
      failed = true;
      teardown(true);
      safeObsError(new Error('chimes audio processor error'));
      rejectWaiting('audio processor error');
    };
    const queued = pending.splice(0, pending.length);
    pendingParamsIndex = -1;
    for (const m of queued) {
      try {
        workletNode.port.postMessage(m);
      } catch {
        if (m.type === 'stats') {
          const w = waiting.get(m.id);
          if (w) {
            waiting.delete(m.id);
            w.reject(new Error('chimes audio port closed'));
          }
        }
      }
    }
    workletNode.connect(output);
    if (pStats) {
      baseUnderruns = Number.isFinite(pStats.underrunEvents) ? pStats.underrunEvents : 0;
      timer = setInterval(pollUnderruns, UNDERRUN_POLL_MS);
      (timer as { unref?: () => void }).unref?.();
    }
    safeObsEvent('audio.chimes.start', {
      sharedParams: sharedParamsBuf !== null,
      sampleRate: ctx.sampleRate,
      underrunsMeasured: pStats !== null,
    });
  })();
  ready.catch((err: unknown) => {
    if (!failed && !stopped) {
      failed = true;
      teardown(node !== null);
      safeObsError(err, { where: 'audio.chimes.start' });
      rejectWaiting('chimes audio failed to start');
    }
  });

  return {
    ready,
    output,
    get underruns() {
      return underruns;
    },
    setVolume(v: number) {
      if (stopped || failed || ctx.state === 'closed') return;
      const safe = clampFinite(v, 0, 2, 0);
      const rawTime = ctx.currentTime;
      const t = Number.isFinite(rawTime) && rawTime >= 0 ? rawTime : 0;
      const param = output.gain as AudioParam & {
        cancelAndHoldAtTime?: (cancelTime: number) => AudioParam;
        cancelScheduledValues?: (cancelTime: number) => AudioParam;
      };
      try {
        if (typeof param.cancelAndHoldAtTime === 'function') {
          param.cancelAndHoldAtTime(t);
        } else if (typeof param.cancelScheduledValues === 'function') {
          param.cancelScheduledValues(t);
        }
        param.setTargetAtTime(safe, t, 0.05);
      } catch {
        try {
          param.value = safe;
        } catch {
          // Ignore InvalidStateError if the AudioContext closed concurrently.
        }
      }
    },
    setParams(patch: Readonly<Partial<ChimeParams>>) {
      if (stopped || failed) return;
      mergeChimeParams(currentParams, patch);
      if (sharedParamsViews) {
        writeChimeParams(sharedParamsViews, currentParams);
      } else {
        send({ type: 'params', params: { ...currentParams } });
      }
    },
    stats() {
      if (stopped || failed) return Promise.reject(new Error('audio is not running'));
      const id = nextId++;
      return new Promise<ChimeAudioStats>((resolve, reject) => {
        waiting.set(id, {
          resolve: (s) => {
            pollUnderruns();
            resolve({ ...s, underruns });
          },
          reject,
        });
        if (!send({ type: 'stats', id })) {
          waiting.delete(id);
          reject(new Error('chimes audio port closed'));
        }
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      pollUnderruns();
      rejectWaiting('audio stopped');
      teardown(true);
      safeObsEvent('audio.chimes.stop', { underruns });
    },
  };
}
