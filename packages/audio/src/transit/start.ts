// Main-thread loader & lazy AudioWorklet handle for `'arcward-transit'` (#1598).
// When `active !== true`, zero AudioWorkletNodes are created until activated or triggered.
import { obs } from '@arcward/obs';
import { ringSeedToAudioSeed } from '../ambience/params.ts';
import { nextUnderrunDelta, safeTeardownWorklet } from '../lifecycle.ts';
import { clampFinite } from '../soundscape/dsp.ts';
import { UNDERRUN_POLL_MS } from '../start.ts';
import {
  TRANSIT_PROCESSOR,
  type TransitAudioIn,
  type TransitAudioOut,
  type TransitWorkletOptions,
  type TransitWorkletStats,
} from './protocol.ts';
import {
  emptyTransitAudioParams,
  formatTransitCue,
  isTransitCueKind,
  isTransitStationAudioKind,
  mergeTransitAudioParams,
  sanitizeTransitAudioParams,
  type TransitAudioCueEvent,
  type TransitAudioCueKind,
  type TransitAudioParams,
  type TransitSnapshotAudioInput,
  type TransitStationAudioKind,
  transitParamsFromSnapshot,
} from './types.ts';
import transitWorkletUrl from './worklet.ts?worker&url';

export interface StartTransitAudioOptions {
  /** Linear output gain (`[0, 2]`). Default `0.55`. */
  volume?: number;
  /** Deterministic audio seed (`ring.seed`). */
  seed?: bigint | number;
  /** Initial transit acoustics parameters. */
  initialParams?: Readonly<Partial<TransitAudioParams>>;
  /** When false, stays dormant with 0 AudioWorklet nodes until activated or triggered. */
  active?: boolean;
  /** Optional accessibility caption callback for station/ride cues. */
  onCue?: (cue: TransitAudioCueEvent) => void;
}

export interface TransitAudioStats extends TransitWorkletStats {
  underruns: number | null;
}

export interface TransitAudioHandle {
  readonly ready: Promise<void>;
  readonly output: GainNode | null;
  readonly underruns: number | null;
  readonly active: boolean;
  setActive(active: boolean): void;
  setVolume(v: number): void;
  setParams(patch: Readonly<Partial<TransitAudioParams>>): void;
  applySnapshot(snapshot: Readonly<TransitSnapshotAudioInput>): void;
  triggerCue(
    kind: TransitAudioCueKind,
    pan?: number,
    gain?: number,
    stationKind?: TransitStationAudioKind,
  ): void;
  stats(): Promise<TransitAudioStats>;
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

export function startTransitAudio(
  ctx: BaseAudioContext,
  opts: StartTransitAudioOptions | null = {},
): TransitAudioHandle {
  const safeOpts: StartTransitAudioOptions = opts && typeof opts === 'object' ? opts : {};
  const onCue = typeof safeOpts.onCue === 'function' ? safeOpts.onCue : undefined;
  const initialActive = safeOpts.active ?? safeOpts.initialParams?.active ?? true;
  const currentParams = sanitizeTransitAudioParams(
    { ...(safeOpts.initialParams ?? {}), active: initialActive },
    emptyTransitAudioParams(),
  );
  const seed = ringSeedToAudioSeed(safeOpts.seed ?? 0x71a2_5170);
  let targetVolume =
    safeOpts.volume === undefined ? 0.55 : clampFinite(safeOpts.volume, 0, 2, 0.55);

  let output: GainNode | null = null;
  let node: AudioWorkletNode | null = null;
  let bootPromise: Promise<void> | null = null;
  let outputConnected = false;
  let isActive = initialActive;
  let stopped = false;
  let failed = false;
  let nextId = 1;

  const waiting = new Map<
    number,
    { resolve: (s: TransitWorkletStats) => void; reject: (e: Error) => void }
  >();
  const rejectWaiting = (reason: string) => {
    for (const w of waiting.values()) w.reject(new Error(reason));
    waiting.clear();
  };
  const pending: TransitAudioIn[] = [];
  let pendingParamsIndex = -1;
  const send = (m: TransitAudioIn, allowWhenInactive = false): boolean => {
    if (node) {
      try {
        node.port.postMessage(m);
        return true;
      } catch {
        // Port already closed or worklet terminated.
        return false;
      }
    }
    if (!isActive && !allowWhenInactive) return false;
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

  const isClosed = (): boolean => ctx.state === 'closed';

  const applyOutputGain = (smooth: boolean) => {
    if (!output || isClosed()) return;
    const g = isActive && !stopped && !failed ? targetVolume : 0;
    const rawTime = ctx.currentTime;
    const t = Number.isFinite(rawTime) && rawTime >= 0 ? rawTime : 0;
    const param = output.gain as AudioParam & {
      cancelAndHoldAtTime?: (cancelTime: number) => AudioParam;
      cancelScheduledValues?: (cancelTime: number) => AudioParam;
    };
    if (smooth) {
      try {
        if (typeof param.cancelAndHoldAtTime === 'function') {
          param.cancelAndHoldAtTime(t);
        } else if (typeof param.cancelScheduledValues === 'function') {
          param.cancelScheduledValues(t);
        }
        param.setTargetAtTime(g, t, 0.04);
        return;
      } catch {
        // Fallback below for FakeGainNode without setTargetAtTime.
      }
    }
    try {
      param.value = g;
    } catch {
      // Ignore readonly/detached AudioParam errors.
    }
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
      safeObsEvent('audio.underrun', { events: delta, total, source: 'transit' });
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
    const currentOut = output;
    const wasConnected = outputConnected;
    outputConnected = false;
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
      rejectWaiting('transit audio context closed');
      return Promise.resolve();
    }

    output = ctx.createGain();
    output.gain.value = isActive ? targetVolume : 0;
    output.connect(ctx.destination);
    outputConnected = true;

    const outNode = output;
    bootPromise = (async () => {
      await ctx.audioWorklet.addModule(transitWorkletUrl);
      if (stopped || failed) return;
      if (isClosed()) {
        failed = true;
        isActive = false;
        teardown(false);
        rejectWaiting('transit audio context closed');
        return;
      }
      const processorOptions: TransitWorkletOptions = {
        initialParams: { ...currentParams },
        seed,
      };
      const workletNode = new AudioWorkletNode(ctx, TRANSIT_PROCESSOR, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions,
      });
      if (stopped || failed) {
        safeTeardownWorklet(workletNode, outNode, false, true);
        return;
      }
      node = workletNode;
      workletNode.port.onmessage = (ev: MessageEvent<TransitAudioOut>) => {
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
        safeObsError(new Error('transit audio processor error'));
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
              w.reject(new Error('transit audio port closed'));
            }
          }
        }
      }
      workletNode.connect(outNode);
      applyOutputGain(false);
      if (pStats) {
        baseUnderruns = Number.isFinite(pStats.underrunEvents) ? pStats.underrunEvents : 0;
        timer = setInterval(pollUnderruns, UNDERRUN_POLL_MS);
        (timer as { unref?: () => void }).unref?.();
      }
      safeObsEvent('audio.transit.start', { sampleRate: ctx.sampleRate });
    })();

    bootPromise.catch((err: unknown) => {
      if (!failed && !stopped) {
        failed = true;
        teardown(node !== null);
        safeObsError(err, { where: 'audio.transit.start' });
        rejectWaiting('transit audio failed to start');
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
      currentParams.active = isActive;
      if (isActive) {
        void ensureBooted();
        applyOutputGain(true);
        send({ type: 'params', params: { ...currentParams } });
      } else {
        applyOutputGain(true);
        if (node) {
          send({ type: 'params', params: { ...currentParams, active: false } }, true);
        } else if (bootPromise) {
          // Overwrite any queued pre-boot params so worklet starts muted when addModule resolves.
          send({ type: 'params', params: { ...currentParams, active: false } }, true);
        }
      }
    },
    setVolume(v: number) {
      if (stopped || failed) return;
      targetVolume = clampFinite(v, 0, 2, 0.55);
      applyOutputGain(true);
    },
    setParams(patch: Readonly<Partial<TransitAudioParams>>) {
      if (stopped || failed) return;
      mergeTransitAudioParams(currentParams, patch);
      if (patch.active !== undefined && patch.active !== isActive) {
        isActive = Boolean(patch.active);
        if (isActive) void ensureBooted();
        applyOutputGain(true);
      }
      if (isActive || node || bootPromise) {
        send({ type: 'params', params: { ...currentParams } }, true);
      }
    },
    applySnapshot(snapshot: Readonly<TransitSnapshotAudioInput>) {
      if (stopped || failed) return;
      const prevActive = isActive;
      transitParamsFromSnapshot(snapshot, currentParams);
      if (!prevActive && currentParams.riding) {
        isActive = true;
        void ensureBooted();
      } else if (!currentParams.active) {
        isActive = false;
        applyOutputGain(true);
      }
      if (isActive) {
        applyOutputGain(true);
        send({ type: 'params', params: { ...currentParams } });
      } else if (node || bootPromise) {
        send({ type: 'params', params: { ...currentParams } }, true);
      }
    },
    triggerCue(
      kind: TransitAudioCueKind,
      pan = 0,
      gain = 0.85,
      stationKind?: TransitStationAudioKind,
    ) {
      if (stopped || failed || !isTransitCueKind(kind)) return;
      if (!isActive) {
        isActive = true;
        currentParams.active = true;
        void ensureBooted();
        applyOutputGain(true);
      }
      const clampedPan = clampFinite(pan, -1, 1, 0);
      const clampedGain = clampFinite(gain, 0.05, 1.25, 0.85);
      const safeStation = isTransitStationAudioKind(stationKind) ? stationKind : undefined;
      send({
        type: 'trigger',
        kind,
        pan: clampedPan,
        gain: clampedGain,
        ...(safeStation ? { stationKind: safeStation } : {}),
      });
      try {
        onCue?.(formatTransitCue(kind, clampedPan, clampedGain, safeStation));
      } catch {
        // Ignore caption listener errors so audio playback stays intact.
      }
    },
    stats() {
      if (stopped || failed) return Promise.reject(new Error('audio is not running'));
      if (!isActive) {
        return Promise.resolve({ blocks: 0, activeTriggers: 0, totalTriggers: 0, underruns });
      }
      const id = nextId++;
      return new Promise<TransitAudioStats>((resolve, reject) => {
        waiting.set(id, {
          resolve: (s) => {
            pollUnderruns();
            resolve({ ...s, underruns });
          },
          reject,
        });
        if (!send({ type: 'stats', id })) {
          waiting.delete(id);
          reject(new Error('transit audio port closed'));
        }
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      isActive = false;
      pollUnderruns();
      rejectWaiting('audio stopped');
      teardown(true);
      safeObsEvent('audio.transit.stop', { underruns });
    },
  };
}
