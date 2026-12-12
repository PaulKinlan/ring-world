// Main-thread loader & handle for `'arcward-footsteps'` procedural material footsteps (`#1172`).
import { obs } from '@arcward/obs';
import { ringSeedToAudioSeed } from '../ambience/params.ts';
import { nextUnderrunDelta, safeTeardownWorklet } from '../lifecycle.ts';
import { clampFinite } from '../soundscape/dsp.ts';
import { UNDERRUN_POLL_MS } from '../start.ts';
import {
  FOOTSTEP_PROCESSOR,
  type FootstepIn,
  type FootstepOut,
  type FootstepWorkletOptions,
  type FootstepWorkletStats,
} from './protocol.ts';
import { createFootstepBuffer, type FootstepViews, writeFootstepParams } from './shared.ts';
import {
  emptyFootstepParams,
  type FootstepKind,
  type FootstepMaterial,
  type FootstepParams,
  isFootstepMaterial,
  mergeFootstepParams,
  sanitizeFootstepParams,
} from './types.ts';
import footstepUrl from './worklet.ts?worker&url';

const MAX_PENDING_TRIGGERS = 16;
const MAX_PENDING_STATS = 32;

/** Calmed default linear master volume for standalone footstep audio (`#5273`, `Refs #5231`). */
export const DEFAULT_FOOTSTEP_VOLUME = 0.3;

export interface StartFootstepOptions {
  /** Master output volume, linear. Default `DEFAULT_FOOTSTEP_VOLUME` (`0.3`). */
  volume?: number;
  /** Deterministic audio seed (typically `ring.seed`). */
  seed?: bigint | number;
  /** Initial acoustic & accessibility parameters. */
  initialParams?: Readonly<Partial<FootstepParams>>;
  /** Force the `postMessage` parameter channel even when cross-origin isolated (for tests). */
  forceCopyParams?: boolean;
}

export interface FootstepAudioStats extends FootstepWorkletStats {
  underruns: number | null;
}

export interface FootstepAudioHandle {
  readonly ready: Promise<void>;
  readonly output: GainNode;
  readonly underruns: number | null;
  setVolume(v: number): void;
  setParams(patch: Readonly<Partial<FootstepParams>>): void;
  trigger(material: FootstepMaterial, kind?: FootstepKind, intensity?: number, pan?: number): void;
  stats(): Promise<FootstepAudioStats>;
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

function ownOpt<K extends keyof StartFootstepOptions>(
  opts: StartFootstepOptions,
  key: K,
): StartFootstepOptions[K] {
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
      // Ignore InvalidStateError if the AudioContext closed concurrently.
    }
  }
}

/**
 * Starts the procedural material-aware footstep AudioWorklet on `ctx`.
 */
export function startFootstepAudio(
  ctx: BaseAudioContext,
  opts: StartFootstepOptions = {},
): FootstepAudioHandle {
  const safeOpts: StartFootstepOptions =
    opts !== null && opts !== undefined && typeof opts === 'object' && !Array.isArray(opts)
      ? opts
      : {};
  const optVolume = ownOpt(safeOpts, 'volume');
  const optSeed = ownOpt(safeOpts, 'seed');
  const optInitialParams = ownOpt(safeOpts, 'initialParams');
  const optForceCopyParams = ownOpt(safeOpts, 'forceCopyParams');

  const output = ctx.createGain();
  output.gain.value =
    optVolume === undefined ? DEFAULT_FOOTSTEP_VOLUME : clampFinite(optVolume, 0, 2, 0);
  let outputConnected = false;
  try {
    output.connect(ctx.destination);
    outputConnected = true;
  } catch {
    outputConnected = false;
  }

  const currentParams = sanitizeFootstepParams(optInitialParams ?? {}, emptyFootstepParams());
  const sharedAlloc = optForceCopyParams ? null : createFootstepBuffer();
  const sharedParamsBuf = sharedAlloc?.shared ? (sharedAlloc.buffer as SharedArrayBuffer) : null;
  const sharedParamsViews: FootstepViews | null =
    sharedParamsBuf && sharedAlloc ? sharedAlloc.views : null;
  if (sharedParamsViews) writeFootstepParams(sharedParamsViews, currentParams);
  const seed = ringSeedToAudioSeed(optSeed ?? 0x9e37_79b9);

  let node: AudioWorkletNode | null = null;
  let stopped = false;
  let failed = false;
  let nextId = 1;
  const waiting = new Map<
    number,
    { resolve: (s: FootstepWorkletStats) => void; reject: (e: Error) => void }
  >();
  const rejectWaiting = (reason: string) => {
    for (const w of waiting.values()) w.reject(new Error(reason));
    waiting.clear();
  };
  const pending: FootstepIn[] = [];
  const send = (m: FootstepIn): boolean => {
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
    if (m.type === 'trigger') {
      let triggerCount = 0;
      let firstTriggerIdx = -1;
      for (let i = 0; i < pending.length; i++) {
        if (pending[i]?.type === 'trigger') {
          if (firstTriggerIdx < 0) firstTriggerIdx = i;
          triggerCount++;
        }
      }
      if (triggerCount >= MAX_PENDING_TRIGGERS && firstTriggerIdx >= 0) {
        pending.splice(firstTriggerIdx, 1);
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
            w.reject(new Error('footstep stats queue overflow'));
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
        obs.event('audio.underrun', { events: delta, total, source: 'footsteps' });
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
        rejectWaiting('footstep audio context closed');
      }
      return;
    }
    if (!ctx?.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
      throw new Error('AudioWorklet is unavailable on this AudioContext');
    }
    await ctx.audioWorklet.addModule(footstepUrl);
    if (stopped || failed || isContextClosed(ctx)) {
      if (!stopped && !failed) {
        failed = true;
        teardown(false);
        rejectWaiting('footstep audio context closed');
      }
      return;
    }
    const processorOptions: FootstepWorkletOptions = {
      initialParams: { ...currentParams },
      seed,
      paramsBuffer: sharedParamsBuf,
    };
    const workletNode = new AudioWorkletNode(ctx, FOOTSTEP_PROCESSOR, {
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
        rejectWaiting('footstep audio context closed');
      }
      return;
    }
    node = workletNode;
    workletNode.port.onmessage = (ev: MessageEvent<FootstepOut>) => {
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
        obs.error(new Error('footstep audio processor error'));
      } catch {
        // Isolate telemetry failures during error teardown.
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
            w.reject(new Error('footstep audio port closed'));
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
      obs.event('audio.footsteps.start', {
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
        obs.error(err, { where: 'audio.footsteps.start' });
      } catch {
        // Isolate telemetry failures during startup failure handling.
      }
      rejectWaiting('footstep audio failed to start');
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
      rampGain(ctx, output, safe, 0.03);
    },
    setParams(patch: Readonly<Partial<FootstepParams>>) {
      if (stopped || failed) return;
      mergeFootstepParams(currentParams, patch);
      if (sharedParamsViews) {
        writeFootstepParams(sharedParamsViews, currentParams);
      } else {
        send({ type: 'params', params: { ...currentParams } });
      }
    },
    trigger(material: FootstepMaterial, kind: FootstepKind = 'step', intensity = 0.65, pan = 0) {
      if (stopped || failed) return;
      const safeMat: FootstepMaterial = isFootstepMaterial(material) ? material : 'grass';
      const safeKind: FootstepKind = kind === 'land' ? 'land' : 'step';
      send({
        type: 'trigger',
        material: safeMat,
        kind: safeKind,
        intensity: clampFinite(intensity, 0.1, 1, 0.65),
        pan: safeKind === 'land' ? 0 : clampFinite(pan, -1, 1, 0),
      });
    },
    stats() {
      if (stopped || failed) return Promise.reject(new Error('audio is not running'));
      const id = nextId++;
      return new Promise<FootstepAudioStats>((resolve, reject) => {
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
        obs.event('audio.footsteps.stop', { underruns });
      } catch {
        // Isolate telemetry failures during audio teardown.
      }
    },
  };
}
