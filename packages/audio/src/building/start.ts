// Main-thread loader & lazy AudioWorklet handle for `'arcward-building'` (#1453).
// When `active !== true`, zero AudioWorkletNodes are created until activated or triggered.
import { obs } from '@arcward/obs';
import { ringSeedToAudioSeed } from '../ambience/params.ts';
import { nextUnderrunDelta, safeTeardownWorklet } from '../lifecycle.ts';
import { clampFinite } from '../soundscape/dsp.ts';
import { UNDERRUN_POLL_MS } from '../start.ts';
import {
  BUILDING_PROCESSOR,
  type BuildingAudioIn,
  type BuildingAudioOut,
  type BuildingWorkletOptions,
  type BuildingWorkletStats,
} from './protocol.ts';
import {
  type BuildingAudioCueEvent,
  type BuildingAudioParams,
  type BuildingAudioTriggerAction,
  type BuildingPartAudioKind,
  emptyBuildingAudioParams,
  formatBuildingCue,
  isBuildingPartAudioKind,
  mergeBuildingAudioParams,
  sanitizeBuildingAudioParams,
} from './types.ts';
import buildingWorkletUrl from './worklet.ts?worker&url';

export interface StartBuildingAudioOptions {
  /** Linear output gain (`[0, 2]`). Default `0.55`. */
  volume?: number;
  /** Deterministic audio seed (`ring.seed`). */
  seed?: bigint | number;
  /** Initial acoustics parameters. */
  initialParams?: Readonly<Partial<BuildingAudioParams>>;
  /** When false, stays dormant with 0 AudioWorklet nodes until activated or triggered. */
  active?: boolean;
  /** Optional accessibility caption callback for part placement/removal cues. */
  onCue?: (cue: BuildingAudioCueEvent) => void;
}

export interface BuildingAudioStats extends BuildingWorkletStats {
  underruns: number | null;
}

export interface BuildingAudioHandle {
  readonly ready: Promise<void>;
  readonly output: GainNode | null;
  readonly underruns: number | null;
  readonly active: boolean;
  setActive(active: boolean): void;
  setVolume(v: number): void;
  setParams(patch: Readonly<Partial<BuildingAudioParams>>): void;
  triggerPlacement(
    kind: BuildingPartAudioKind,
    pan?: number,
    enclosed?: boolean,
    gain?: number,
  ): void;
  triggerRemoval(kind: BuildingPartAudioKind, pan?: number, gain?: number): void;
  stats(): Promise<BuildingAudioStats>;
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

export function startBuildingAudio(
  ctx: BaseAudioContext,
  opts: StartBuildingAudioOptions | null = {},
): BuildingAudioHandle {
  const safeOpts: StartBuildingAudioOptions = opts && typeof opts === 'object' ? opts : {};
  const onCue = typeof safeOpts.onCue === 'function' ? safeOpts.onCue : undefined;
  const currentParams = sanitizeBuildingAudioParams(
    safeOpts.initialParams ?? {},
    emptyBuildingAudioParams(),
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
  let nextId = 1;

  const waiting = new Map<
    number,
    { resolve: (s: BuildingWorkletStats) => void; reject: (e: Error) => void }
  >();
  const rejectWaiting = (reason: string) => {
    for (const w of waiting.values()) w.reject(new Error(reason));
    waiting.clear();
  };
  const pending: BuildingAudioIn[] = [];
  let pendingParamsIndex = -1;
  const send = (m: BuildingAudioIn): boolean => {
    if (node) {
      try {
        node.port.postMessage(m);
        return true;
      } catch {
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
      safeObsEvent('audio.underrun', { events: delta, total, source: 'building' });
    }
    underruns = total;
  };

  const applyOutputGain = (gain: number, tauS = 0.05) => {
    if (!output || ctx.state === 'closed') return;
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
    output = null;
    const wasConnected = outputConnected;
    outputConnected = false;
    if (currentOut) {
      safeTeardownWorklet(current, currentOut, wasConnected, sendStop);
    }
  };

  const ensureBooted = (): Promise<void> => {
    if (bootPromise) return bootPromise;
    if (stopped || failed || !isActive) return Promise.resolve();
    if (ctx.state === 'closed') {
      failed = true;
      isActive = false;
      rejectWaiting('building audio context closed');
      return Promise.resolve();
    }

    output = ctx.createGain();
    output.gain.value = targetVolume;
    output.connect(ctx.destination);
    outputConnected = true;

    const outNode = output;
    bootPromise = (async () => {
      await ctx.audioWorklet.addModule(buildingWorkletUrl);
      if (stopped || failed || ctx.state === 'closed') return;
      const processorOptions: BuildingWorkletOptions = {
        initialParams: { ...currentParams },
        seed,
      };
      const workletNode = new AudioWorkletNode(ctx, BUILDING_PROCESSOR, {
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
      workletNode.port.onmessage = (ev: MessageEvent<BuildingAudioOut>) => {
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
        safeObsError(new Error('building audio processor error'));
        rejectWaiting('audio processor error');
      };
      const queued = pending.splice(0);
      pendingParamsIndex = -1;
      for (const m of queued) {
        try {
          workletNode.port.postMessage(m);
        } catch {
          if (m.type === 'stats') {
            const w = waiting.get(m.id);
            if (w) {
              waiting.delete(m.id);
              w.reject(new Error('building audio port closed'));
            }
          }
        }
      }
      workletNode.connect(outNode);
      if (pStats) {
        baseUnderruns = Number.isFinite(pStats.underrunEvents) ? pStats.underrunEvents : 0;
        timer = setInterval(pollUnderruns, UNDERRUN_POLL_MS);
      }
      safeObsEvent('audio.building.start', { sampleRate: ctx.sampleRate });
    })();

    bootPromise.catch((err: unknown) => {
      if (!failed && !stopped) {
        failed = true;
        teardown(node !== null);
        safeObsError(err, { where: 'audio.building.start' });
        rejectWaiting('building audio failed to start');
      }
    });
    return bootPromise;
  };

  if (isActive) void ensureBooted();

  const emitCue = (
    kind: BuildingPartAudioKind,
    action: BuildingAudioTriggerAction,
    pan: number,
    enclosed: boolean,
    gain: number,
  ) => {
    if (stopped || failed || !isBuildingPartAudioKind(kind)) return;
    const wasActive = isActive;
    if (!wasActive) {
      isActive = true;
      void ensureBooted();
      applyOutputGain(targetVolume, 0.02);
      if (node !== null) send({ type: 'params', params: { ...currentParams } });
    }
    const clampedPan = clampFinite(pan, -1, 1, 0);
    const clampedGain = clampFinite(gain, 0.05, 1.25, 0.85);
    send({ type: 'trigger', kind, action, pan: clampedPan, gain: clampedGain });
    try {
      onCue?.(formatBuildingCue(kind, action, clampedPan, enclosed));
    } catch {
      // Isolate user/UI caption callback errors from audio triggering.
    }
  };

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
      const wasActive = isActive;
      isActive = Boolean(active);
      if (isActive) {
        void ensureBooted();
        applyOutputGain(targetVolume, 0.02);
        if (!wasActive && node !== null) send({ type: 'params', params: { ...currentParams } });
      } else {
        applyOutputGain(0, 0.02);
      }
    },
    setVolume(v: number) {
      if (stopped || failed) return;
      targetVolume = clampFinite(v, 0, 2, 0);
      if (!isActive) return;
      applyOutputGain(targetVolume, 0.05);
    },
    setParams(patch: Readonly<Partial<BuildingAudioParams>>) {
      if (stopped || failed) return;
      mergeBuildingAudioParams(currentParams, patch);
      if (isActive) send({ type: 'params', params: { ...currentParams } });
    },
    triggerPlacement(kind: BuildingPartAudioKind, pan = 0, enclosed = false, gain = 0.85) {
      emitCue(kind, 'place', pan, enclosed, gain);
    },
    triggerRemoval(kind: BuildingPartAudioKind, pan = 0, gain = 0.7) {
      emitCue(kind, 'remove', pan, false, gain);
    },
    stats() {
      if (stopped || failed) return Promise.reject(new Error('audio is not running'));
      if (!isActive) {
        return Promise.resolve({ blocks: 0, activeTriggers: 0, totalTriggers: 0, underruns });
      }
      const id = nextId++;
      return new Promise<BuildingAudioStats>((resolve, reject) => {
        waiting.set(id, {
          resolve: (s) => {
            pollUnderruns();
            resolve({ ...s, underruns });
          },
          reject,
        });
        if (!send({ type: 'stats', id })) {
          waiting.delete(id);
          reject(new Error('building audio port closed'));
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
      safeObsEvent('audio.building.stop', { underruns });
    },
  };
}
