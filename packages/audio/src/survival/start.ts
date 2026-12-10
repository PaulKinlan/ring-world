// Main-thread loader & lazy AudioWorklet handle for `'arcward-survival'` (docs/tasks/audio-survival.md).
// When `active === false`, stays strictly dormant (`0` GainNodes, `0` AudioWorkletNodes) until
// `setActive(true)` or `triggerCue(...)` is called.
import { obs } from '@arcward/obs';
import { ringSeedToAudioSeed } from '../ambience/params.ts';
import { nextUnderrunDelta, safeTeardownWorklet } from '../lifecycle.ts';
import { clampFinite } from '../soundscape/dsp.ts';
import { UNDERRUN_POLL_MS } from '../start.ts';
import {
  SURVIVAL_PROCESSOR,
  type SurvivalAudioIn,
  type SurvivalAudioOut,
  type SurvivalWorkletOptions,
  type SurvivalWorkletStats,
} from './protocol.ts';
import {
  emptySurvivalAudioParams,
  formatSurvivalCue,
  isSurvivalCueKind,
  mergeSurvivalAudioParams,
  type SurvivalAudioCueEvent,
  type SurvivalAudioParams,
  type SurvivalCueKind,
  sanitizeSurvivalAudioParams,
} from './types.ts';
import survivalWorkletUrl from './worklet.ts?worker&url';

export interface StartSurvivalAudioOptions {
  /** Linear output gain (`[0, 2]`). Default `0.55`. */
  volume?: number;
  /** Deterministic audio seed (`ring.seed`). */
  seed?: bigint | number;
  /** Initial physiological & acoustic parameters. */
  initialParams?: Readonly<Partial<SurvivalAudioParams>>;
  /** When false, stays dormant with 0 AudioWorklet nodes until activated or triggered. */
  active?: boolean;
  /** Optional target AudioNode (e.g. `director.categoryInput('ambience')`); defaults to `ctx.destination`. */
  destination?: AudioNode | null;
  /** Optional WCAG directional caption callback for suit/hypothermia/shelter cues. */
  onCue?: (cue: SurvivalAudioCueEvent) => void;
}

export interface SurvivalAudioStats extends SurvivalWorkletStats {
  underruns: number | null;
}

export interface SurvivalAudioHandle {
  readonly ready: Promise<void>;
  readonly output: GainNode | null;
  readonly underruns: number | null;
  readonly active: boolean;
  setActive(active: boolean): void;
  setVolume(v: number): void;
  setParams(patch: Readonly<Partial<SurvivalAudioParams>>): void;
  triggerCue(kind: SurvivalCueKind, pan?: number, gain?: number): void;
  stats(): Promise<SurvivalAudioStats>;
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

export function startSurvivalAudio(
  ctx: BaseAudioContext,
  opts: StartSurvivalAudioOptions | null = {},
): SurvivalAudioHandle {
  const safeOpts: StartSurvivalAudioOptions = opts && typeof opts === 'object' ? opts : {};
  const onCue = typeof safeOpts.onCue === 'function' ? safeOpts.onCue : undefined;
  const currentParams = sanitizeSurvivalAudioParams(
    safeOpts.initialParams ?? {},
    emptySurvivalAudioParams(),
  );
  const seed = ringSeedToAudioSeed(safeOpts.seed ?? 0x517c_c1b7);
  let targetVolume =
    safeOpts.volume === undefined ? 0.55 : clampFinite(safeOpts.volume, 0, 2, 0.55);

  let output: GainNode | null = null;
  let node: AudioWorkletNode | null = null;
  let bootPromise: Promise<void> | null = null;
  let outputConnected = false;
  let isActive = safeOpts.active ?? true;
  let stopped = false;
  let failed = false;
  let startGen = 0;
  let nextId = 1;

  const waiting = new Map<
    number,
    { resolve: (s: SurvivalWorkletStats) => void; reject: (e: Error) => void }
  >();
  const rejectWaiting = (reason: string) => {
    for (const w of waiting.values()) w.reject(new Error(reason));
    waiting.clear();
  };
  const pending: SurvivalAudioIn[] = [];
  let pendingParamsIndex = -1;

  const send = (m: SurvivalAudioIn): boolean => {
    if (node) {
      try {
        node.port.postMessage(m);
        return true;
      } catch {
        // Port already closed or worklet terminated.
        return false;
      }
    }
    if (!isActive) return false;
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
      safeObsEvent('audio.underrun', { events: delta, total, source: 'survival' });
    }
    underruns = total;
  };

  const isClosed = (): boolean => ctx.state === 'closed';

  const applyOutputGain = (gain: number, tauS = 0.05) => {
    if (!output || isClosed()) return;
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
      param.setTargetAtTime(gain, t, tauS);
    } catch {
      try {
        param.value = gain;
      } catch {
        // Ignore readonly/detached AudioParam errors.
      }
    }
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
    const currentOut = output;
    const wasConnected = outputConnected;
    outputConnected = false;
    output = null;
    if (currentOut) {
      safeTeardownWorklet(current, currentOut, wasConnected, sendStop);
    }
  };

  const ensureBooted = (): Promise<void> => {
    if (bootPromise) return bootPromise;
    if (stopped || failed || !isActive) return Promise.resolve();
    if (isClosed()) {
      failed = true;
      isActive = false;
      rejectWaiting('survival audio context closed');
      return Promise.resolve();
    }

    const gen = ++startGen;
    output = ctx.createGain();
    output.gain.value = targetVolume;
    output.connect(safeOpts.destination ?? ctx.destination);
    outputConnected = true;

    const outNode = output;
    bootPromise = (async () => {
      await ctx.audioWorklet.addModule(survivalWorkletUrl);
      if (stopped || failed || gen !== startGen) return;
      if (isClosed()) {
        failed = true;
        isActive = false;
        teardown(false);
        rejectWaiting('survival audio context closed');
        return;
      }
      const processorOptions: SurvivalWorkletOptions = {
        initialParams: { ...currentParams },
        seed,
      };
      const workletNode = new AudioWorkletNode(ctx, SURVIVAL_PROCESSOR, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions,
      });
      if (stopped || failed || gen !== startGen) {
        safeTeardownWorklet(workletNode, outNode, false, true);
        return;
      }
      node = workletNode;
      workletNode.port.onmessage = (ev: MessageEvent<SurvivalAudioOut>) => {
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
        safeObsError(new Error('survival audio processor error'));
        rejectWaiting('survival audio processor error');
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
              w.reject(new Error('survival audio port closed'));
            }
          }
        }
      }
      workletNode.connect(outNode);
      if (pStats) {
        baseUnderruns = Number.isFinite(pStats.underrunEvents) ? pStats.underrunEvents : 0;
        timer = setInterval(pollUnderruns, UNDERRUN_POLL_MS);
        (timer as { unref?: () => void }).unref?.();
      }
      safeObsEvent('audio.survival.start', { sampleRate: ctx.sampleRate });
    })();

    bootPromise.catch((err: unknown) => {
      if (!failed && !stopped) {
        failed = true;
        teardown(node !== null);
        safeObsError(err, { where: 'audio.survival.start' });
        rejectWaiting('survival audio failed to start');
      }
    });
    return bootPromise;
  };

  if (isActive) void ensureBooted();

  return {
    get ready() {
      return bootPromise ?? Promise.resolve();
    },
    get output() {
      return output;
    },
    get underruns() {
      return underruns;
    },
    get active() {
      return isActive && !stopped && !failed;
    },
    setActive(active: boolean) {
      if (stopped || failed) return;
      isActive = Boolean(active);
      if (isActive) {
        void ensureBooted();
        applyOutputGain(targetVolume, 0.02);
        send({ type: 'params', params: { ...currentParams } });
      } else {
        applyOutputGain(0, 0.02);
      }
    },
    setVolume(v: number) {
      if (stopped || failed) return;
      targetVolume = clampFinite(v, 0, 2, targetVolume);
      if (!output || !isActive) return;
      applyOutputGain(targetVolume, 0.05);
    },
    setParams(patch: Readonly<Partial<SurvivalAudioParams>>) {
      if (stopped || failed) return;
      mergeSurvivalAudioParams(currentParams, patch);
      if (isActive) send({ type: 'params', params: { ...currentParams } });
    },
    triggerCue(kind: SurvivalCueKind, pan = 0, gain = 0.85) {
      if (stopped || failed || !isSurvivalCueKind(kind)) return;
      if (!isActive) {
        isActive = true;
        void ensureBooted();
        applyOutputGain(targetVolume, 0.02);
        send({ type: 'params', params: { ...currentParams } });
      }
      const clampedPan = clampFinite(pan, -1, 1, 0);
      const clampedGain = clampFinite(gain, 0.05, 1.25, 0.85);
      send({ type: 'trigger', kind, pan: clampedPan, gain: clampedGain });
      try {
        onCue?.(formatSurvivalCue(kind, clampedPan));
      } catch {
        // Ignore caption callback errors so audio playback stays intact.
      }
    },
    stats() {
      if (stopped || failed) return Promise.reject(new Error('survival audio is not running'));
      if (!isActive) {
        return Promise.resolve({ blocks: 0, activeTriggers: 0, totalTriggers: 0, underruns });
      }
      const id = nextId++;
      return new Promise<SurvivalAudioStats>((resolve, reject) => {
        waiting.set(id, {
          resolve: (s) => {
            pollUnderruns();
            resolve({ ...s, underruns });
          },
          reject,
        });
        if (!send({ type: 'stats', id })) {
          waiting.delete(id);
          reject(new Error('survival audio port closed'));
        }
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      startGen++;
      isActive = false;
      pollUnderruns();
      rejectWaiting('survival audio stopped');
      teardown(true);
      safeObsEvent('audio.survival.stop', { underruns });
    },
  };
}
