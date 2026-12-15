// Lazy gesture-gated Web Audio controller for procedural wildlife soundscapes (`#1309`).
// Allocates zero Web Audio nodes when idle (`!isFaunaAudioActive`) or before user unlock,
// computes directional accessibility caption cues cleanly, and never closes caller contexts.
import { obs } from '@arcward/obs';
import { ringSeedToAudioSeed } from '../ambience/params.ts';
import { nextUnderrunDelta, safeTeardownWorklet } from '../lifecycle.ts';
import { clampFinite } from '../soundscape/dsp.ts';
import { UNDERRUN_POLL_MS } from '../start.ts';
import { createFaunaCueTracker, evaluateFaunaCues, type FaunaCueEvent } from './cues.ts';
import {
  FAUNA_PROCESSOR,
  type FaunaCallKind,
  type FaunaWorkletIn,
  type FaunaWorkletOptions,
  type FaunaWorkletOut,
  type FaunaWorkletStats,
} from './protocol.ts';
import { createFaunaBuffer, type FaunaViews, writeFaunaParams } from './shared.ts';
import {
  computeFaunaActivityWeights,
  emptyFaunaActivityWeights,
  emptyFaunaAudioParams,
  type FaunaAudioParams,
  type FaunaWorldAudioInput,
  faunaParamsFromWorldState,
  isFaunaAudioActive,
  mergeFaunaAudioParams,
} from './types.ts';
import workletUrl from './worklet.ts?worker&url';

const MAX_PENDING_MESSAGES = 16;
const IDLE_FAUNA_FRAME: FaunaAudioFrame = {
  activeVoices: 0,
  birdMix: 0,
  insectMix: 0,
  gliderMix: 0,
  herdMix: 0,
  envScale: 0,
};

/** Calmed default linear master volume for standalone wildlife audio (`#5273`, `Refs #5231`). */
export const DEFAULT_FAUNA_VOLUME = 0.24;

export interface CreateFaunaAudioControllerOptions {
  /** Master output linear gain in `[0, 2]`. Default `DEFAULT_FAUNA_VOLUME` (`0.24`). */
  readonly volume?: number;
  /** Deterministic audio PRNG seed (`ring.seed`). */
  readonly seed?: bigint | number;
  /** Lazy AudioContext factory invoked strictly on `unlock()` when `ctx` is omitted. */
  readonly createContext?: () => BaseAudioContext | null;
  /** Optional accessibility callback invoked when directional fauna cues trigger. */
  readonly onCue?: (cue: FaunaCueEvent) => void;
  /** Force the `postMessage` parameter channel even when cross-origin isolated (for tests). */
  readonly forceCopyParams?: boolean;
}

export interface FaunaAudioStats extends FaunaWorkletStats {
  readonly underruns: number | null;
}

export interface FaunaAudioFrame {
  readonly activeVoices: number;
  readonly birdMix: number;
  readonly insectMix: number;
  readonly gliderMix: number;
  readonly herdMix: number;
  readonly envScale: number;
}

export interface FaunaAudioController {
  readonly ready: Promise<void>;
  readonly disposed: boolean;
  readonly unlocked: boolean;
  readonly underruns: number | null;
  unlock(opts?: { readonly deferStart?: boolean }): void;
  startUnlocked?(): void;
  update(patch: Readonly<Partial<FaunaAudioParams>>, nowMs?: number): FaunaAudioFrame;
  updateWorldState(input: FaunaWorldAudioInput, nowMs?: number): FaunaAudioFrame;
  triggerCall(kind: FaunaCallKind, pan?: number, intensity?: number): void;
  setVolume(v: number): void;
  stats(): Promise<FaunaAudioStats | null>;
  dispose(): void;
}

function defaultCreateContext(): BaseAudioContext | null {
  const Ctor = (globalThis as { AudioContext?: new () => AudioContext }).AudioContext;
  if (typeof Ctor !== 'function') return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

function isOfflineAudioContext(ctx: BaseAudioContext): boolean {
  return (
    typeof globalThis.OfflineAudioContext === 'function' &&
    ctx instanceof globalThis.OfflineAudioContext
  );
}

function paramsDiffer(a: Readonly<FaunaAudioParams>, b: Readonly<FaunaAudioParams>): boolean {
  return (
    a.faunaDensity !== b.faunaDensity ||
    a.ecologyHealth !== b.ecologyHealth ||
    a.birdActivity !== b.birdActivity ||
    a.insectActivity !== b.insectActivity ||
    a.gliderActivity !== b.gliderActivity ||
    a.gliderPan !== b.gliderPan ||
    a.herdProximity !== b.herdProximity ||
    a.herdPan !== b.herdPan ||
    a.daylight !== b.daylight ||
    a.dawnDuskFactor !== b.dawnDuskFactor ||
    a.shelter !== b.shelter ||
    a.submerged !== b.submerged ||
    a.airDensity !== b.airDensity ||
    a.airThicknessM !== b.airThicknessM ||
    a.heightM !== b.heightM ||
    a.faunaGain !== b.faunaGain ||
    a.mono !== b.mono
  );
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

function ownOpt<K extends keyof CreateFaunaAudioControllerOptions>(
  opts: CreateFaunaAudioControllerOptions,
  key: K,
): CreateFaunaAudioControllerOptions[K] {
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
      // Ignore read-only/closed AudioParam fallback errors.
    }
  }
}

function isFaunaCallKind(kind: unknown): kind is FaunaCallKind {
  return kind === 'bird' || kind === 'glider' || kind === 'herd';
}

/**
 * Creates a zero-overhead lazy-unlocked procedural wildlife audio controller (`?flags=fauna`).
 */
export function createFaunaAudioController(
  ctx?: BaseAudioContext | null,
  opts?: CreateFaunaAudioControllerOptions | null,
): FaunaAudioController {
  const safeOpts: CreateFaunaAudioControllerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const optCreateContext = ownOpt(safeOpts, 'createContext');
  const optSeed = ownOpt(safeOpts, 'seed');
  const optVolume = ownOpt(safeOpts, 'volume');
  const optOnCue = ownOpt(safeOpts, 'onCue');
  const optForceCopyParams = ownOpt(safeOpts, 'forceCopyParams');
  const createCtxFn =
    typeof optCreateContext === 'function' ? optCreateContext : defaultCreateContext;
  const seed = ringSeedToAudioSeed(optSeed ?? 0x9e37_79b9);

  let audioCtx: BaseAudioContext | null = ctx ?? null;
  let ownsContext = false;
  let contextAttempted = Boolean(ctx);
  let unlocked = false;
  let masterVolume =
    optVolume === undefined ? DEFAULT_FAUNA_VOLUME : clampFinite(optVolume, 0, 2, 0);

  let output: GainNode | null = null;
  let outputConnected = false;
  let node: AudioWorkletNode | null = null;
  let startGen = 0;
  let workletLoading = false;
  let workletFailed = false;
  let startedAudio = false;
  let readyPromise: Promise<void> = Promise.resolve();
  let disposed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let underruns: number | null = null;
  let baseUnderruns = 0;
  let nextId = 1;

  const waiting = new Map<
    number,
    { resolve: (s: FaunaWorkletStats) => void; reject: (e: Error) => void }
  >();
  const rejectWaiting = (reason: string) => {
    for (const w of waiting.values()) w.reject(new Error(reason));
    waiting.clear();
  };

  const pending: FaunaWorkletIn[] = [];
  const current = emptyFaunaAudioParams();
  const lastSent = emptyFaunaAudioParams();
  const sharedAlloc = optForceCopyParams ? null : createFaunaBuffer();
  const sharedParamsBuf = sharedAlloc?.shared ? (sharedAlloc.buffer as SharedArrayBuffer) : null;
  const sharedParamsViews: FaunaViews | null =
    sharedParamsBuf && sharedAlloc ? sharedAlloc.views : null;
  if (sharedParamsViews) writeFaunaParams(sharedParamsViews, current);
  const weights = emptyFaunaActivityWeights();
  const cueTracker = createFaunaCueTracker();
  const cueBuffer: FaunaCueEvent[] = [];
  let hasSent = false;

  const canAudioRun = (): boolean => {
    if (!audioCtx || isContextClosed(audioCtx)) return false;
    return unlocked || audioCtx.state === 'running' || isOfflineAudioContext(audioCtx);
  };

  const estimateFrame = (): FaunaAudioFrame => {
    computeFaunaActivityWeights(current, weights);
    const active = !disposed && isFaunaAudioActive(current) && canAudioRun();
    if (!active) return IDLE_FAUNA_FRAME;
    let count = 0;
    if (weights.birdMix > 0.02) count++;
    if (weights.insectMix > 0.02) count++;
    if (weights.gliderMix > 0.04) count++;
    if (weights.herdMix > 0.05) count++;
    return {
      activeVoices: count,
      birdMix: weights.birdMix,
      insectMix: weights.insectMix,
      gliderMix: weights.gliderMix,
      herdMix: weights.herdMix,
      envScale: weights.envScale,
    };
  };

  const ensureOutput = (c: BaseAudioContext): GainNode | null => {
    if (output) return output;
    try {
      const g = c.createGain();
      g.gain.value = masterVolume;
      g.connect(c.destination);
      output = g;
      outputConnected = true;
      return g;
    } catch {
      return null;
    }
  };

  const teardownWorklet = (sendStop: boolean): void => {
    startGen++;
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    pending.length = 0;
    hasSent = false;
    const cur = node;
    node = null;
    workletLoading = false;
    const out = output;
    const wasConnected = outputConnected;
    outputConnected = false;
    if (out) {
      if (audioCtx && !isContextClosed(audioCtx)) {
        rampGain(audioCtx, out, 0, 0.005);
      }
      safeTeardownWorklet(cur, out, wasConnected, sendStop);
      output = null;
    } else if (cur) {
      safeTeardownWorklet(cur, null, false, sendStop);
    }
    rejectWaiting('fauna audio stopped');
  };

  const sendToWorklet = (msg: FaunaWorkletIn): void => {
    if (disposed || workletFailed) return;
    if (node) {
      try {
        node.port.postMessage(msg);
      } catch {
        // Ignore detached port.
      }
      return;
    }
    if (workletLoading) {
      // `ensureWorkletStarted` reads latest `current` into `processorOptions.initialParams`
      // right when constructing `AudioWorkletNode`, so skip queuing stale pre-boot `'params'`.
      if (msg.type === 'params') return;
      if (pending.length >= MAX_PENDING_MESSAGES) pending.shift();
      pending.push(msg);
    }
  };

  const pushIfChanged = (): void => {
    if (sharedParamsViews) {
      if (hasSent && !paramsDiffer(current, lastSent)) return;
      Object.assign(lastSent, current);
      hasSent = true;
      writeFaunaParams(sharedParamsViews, current);
      return;
    }
    if (!node && !workletLoading) return;
    if (hasSent && !paramsDiffer(current, lastSent)) return;
    Object.assign(lastSent, current);
    hasSent = true;
    sendToWorklet({ type: 'params', params: { ...current } });
  };

  const canUseWorklet = (c: BaseAudioContext): boolean => {
    if (workletFailed || isContextClosed(c)) return false;
    const aw = (c as { audioWorklet?: { addModule?: unknown } }).audioWorklet;
    return (
      Boolean(aw && typeof aw.addModule === 'function') &&
      typeof globalThis.AudioWorkletNode === 'function'
    );
  };

  const ensureWorkletStarted = (c: BaseAudioContext): void => {
    if (disposed || !canUseWorklet(c)) return;
    if (node || workletLoading) return;
    const out = ensureOutput(c);
    if (!out) return;

    const gen = ++startGen;
    workletLoading = true;
    startedAudio = true;

    const pStats = playbackStats(c);
    if (pStats) {
      underruns = 0;
      baseUnderruns = Number.isFinite(pStats.underrunEvents) ? pStats.underrunEvents : 0;
    }

    const startup = (async () => {
      await c.audioWorklet.addModule(workletUrl);
      if (disposed || workletFailed || gen !== startGen || isContextClosed(c)) {
        if (!disposed && !workletFailed && gen === startGen) {
          workletFailed = true;
          teardownWorklet(false);
        }
        return;
      }
      if (sharedParamsViews) writeFaunaParams(sharedParamsViews, current);
      const processorOptions: FaunaWorkletOptions = {
        seed,
        initialParams: { ...current },
        paramsBuffer: sharedParamsBuf,
      };
      const workletNode = new AudioWorkletNode(c, FAUNA_PROCESSOR, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions,
      });
      if (disposed || workletFailed || gen !== startGen || isContextClosed(c)) {
        safeTeardownWorklet(workletNode, out, false, true);
        if (!disposed && !workletFailed && gen === startGen) {
          workletFailed = true;
          teardownWorklet(false);
        }
        return;
      }
      node = workletNode;
      workletLoading = false;
      Object.assign(lastSent, current);
      hasSent = true;

      workletNode.port.onmessage = (ev: MessageEvent<FaunaWorkletOut>) => {
        const m = ev?.data;
        if (!m || typeof m !== 'object') return;
        const w = waiting.get(m.id);
        if (!w) return;
        waiting.delete(m.id);
        w.resolve(m);
      };

      workletNode.onprocessorerror = () => {
        if (workletFailed || disposed || gen !== startGen) return;
        workletFailed = true;
        teardownWorklet(true);
        try {
          obs.error(new Error('fauna audio processor error'));
        } catch {
          // Isolate telemetry failures.
        }
      };

      const queued = pending.splice(0, pending.length);
      for (const m of queued) {
        if (m.type === 'params') continue;
        try {
          workletNode.port.postMessage(m);
        } catch {
          // Ignore detached port errors.
        }
      }
      workletNode.connect(out);

      if (pStats) {
        timer = setInterval(() => {
          const { total, delta } = nextUnderrunDelta(
            pStats.underrunEvents,
            baseUnderruns,
            underruns ?? 0,
          );
          if (delta > 0) {
            try {
              obs.count('audio.underruns', delta);
              obs.event('audio.underrun', { events: delta, total, source: 'fauna' });
            } catch {
              // Isolate telemetry failures.
            }
          }
          underruns = total;
        }, UNDERRUN_POLL_MS);
        (timer as unknown as { unref?: () => void }).unref?.();
      }

      try {
        obs.event('audio.fauna.start', {
          sampleRate: c.sampleRate,
          underrunsMeasured: pStats !== null,
        });
      } catch {
        // Isolate telemetry failures.
      }
    })();

    readyPromise = startup.catch((err: unknown) => {
      if (!workletFailed && !disposed && gen === startGen) {
        workletFailed = true;
        teardownWorklet(node !== null);
        try {
          obs.error(err, { where: 'audio.fauna.start' });
        } catch {
          // Isolate telemetry failures.
        }
      }
    });
  };

  const resumeIfSuspended = (c: BaseAudioContext): void => {
    if (c.state !== 'suspended') return;
    const resumable = c as { resume?: () => Promise<void> };
    if (typeof resumable.resume !== 'function') return;
    try {
      void Promise.resolve(resumable.resume()).catch(() => {
        // Ignore gesture policy rejections cleanly.
      });
    } catch {
      // Ignore synchronous resume errors.
    }
  };

  const tryCreateContext = (): void => {
    if (audioCtx || contextAttempted) return;
    contextAttempted = true;
    try {
      const created = createCtxFn();
      if (created) {
        audioCtx = created;
        ownsContext = true;
      }
    } catch {
      // Isolate throwing AudioContext factories.
    }
  };

  const maybeStartIfActive = (resumeAllowed: boolean): void => {
    if (disposed || !isFaunaAudioActive(current)) return;
    if (unlocked) {
      tryCreateContext();
    }
    if (!canAudioRun() || !audioCtx) return;
    if (unlocked && resumeAllowed) {
      resumeIfSuspended(audioCtx);
    }
    ensureWorkletStarted(audioCtx);
  };

  const emitCues = (nowMs?: number): void => {
    if (typeof optOnCue !== 'function') return;
    const ts = nowMs ?? (typeof performance !== 'undefined' ? performance.now() : 0);
    evaluateFaunaCues(cueTracker, current, ts, cueBuffer);
    for (let i = 0; i < cueBuffer.length; i++) {
      const ev = cueBuffer[i];
      if (!ev) continue;
      try {
        optOnCue(ev);
      } catch {
        // Isolate UI caption listener throws from audio updates.
      }
    }
  };

  return {
    get ready(): Promise<void> {
      return readyPromise;
    },
    get disposed(): boolean {
      return disposed;
    },
    get unlocked(): boolean {
      return unlocked;
    },
    get underruns(): number | null {
      return underruns;
    },

    unlock(unlockOpts?: { readonly deferStart?: boolean }): void {
      if (disposed) return;
      unlocked = true;
      tryCreateContext();
      if (audioCtx) resumeIfSuspended(audioCtx);
      if (unlockOpts?.deferStart) return;
      maybeStartIfActive(false);
      pushIfChanged();
    },

    startUnlocked(): void {
      if (disposed || !unlocked) return;
      maybeStartIfActive(false);
      pushIfChanged();
    },

    update(patch: Readonly<Partial<FaunaAudioParams>>, nowMs?: number): FaunaAudioFrame {
      if (disposed) return IDLE_FAUNA_FRAME;
      mergeFaunaAudioParams(current, patch);
      emitCues(nowMs);
      maybeStartIfActive(true);
      pushIfChanged();
      return estimateFrame();
    },

    updateWorldState(input: FaunaWorldAudioInput, nowMs?: number): FaunaAudioFrame {
      if (disposed) return IDLE_FAUNA_FRAME;
      faunaParamsFromWorldState(input, current);
      emitCues(nowMs);
      maybeStartIfActive(true);
      pushIfChanged();
      return estimateFrame();
    },

    triggerCall(kind: FaunaCallKind, pan = 0, intensity = 0.75): void {
      if (disposed || !isFaunaCallKind(kind) || !isFaunaAudioActive(current)) return;
      maybeStartIfActive(true);
      sendToWorklet({
        type: 'trigger',
        kind,
        pan: clampFinite(pan, -1, 1, 0),
        intensity: clampFinite(intensity, 0.05, 1, 0.75),
      });
    },

    setVolume(v: number): void {
      if (disposed) return;
      masterVolume = clampFinite(v, 0, 2, 0);
      if (output && audioCtx && !isContextClosed(audioCtx)) {
        rampGain(audioCtx, output, masterVolume, 0.04);
      }
    },

    async stats(): Promise<FaunaAudioStats | null> {
      if (disposed || workletFailed) return null;
      await readyPromise;
      if (!node || disposed) return null;
      const id = nextId++;
      const s = await new Promise<FaunaWorkletStats>((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        try {
          node?.port.postMessage({ type: 'stats', id } satisfies FaunaWorkletIn);
        } catch (err) {
          waiting.delete(id);
          reject(err instanceof Error ? err : new Error('stats postMessage failed'));
        }
      });
      return { ...s, underruns };
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      teardownWorklet(node !== null);
      // Strictly close only an AudioContext created internally; never close caller contexts.
      if (ownsContext && audioCtx) {
        const closable = audioCtx as { close?: () => Promise<void> };
        if (typeof closable.close === 'function') {
          try {
            void Promise.resolve(closable.close()).catch(() => {});
          } catch {
            // Ignore synchronous close errors.
          }
        }
      }
      audioCtx = null;
      ownsContext = false;
      if (startedAudio) {
        try {
          obs.event('audio.fauna.stop', {});
        } catch {
          // Isolate telemetry failures during teardown.
        }
      }
    },
  };
}
