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

export interface CreateFaunaAudioControllerOptions {
  /** Master output linear gain in `[0, 2]`. Default `0.65`. */
  readonly volume?: number;
  /** Deterministic audio PRNG seed (`ring.seed`). */
  readonly seed?: bigint | number;
  /** Lazy AudioContext factory invoked strictly on `unlock()` when `ctx` is omitted. */
  readonly createContext?: () => BaseAudioContext | null;
  /** Optional accessibility callback invoked when directional fauna cues trigger. */
  readonly onCue?: (cue: FaunaCueEvent) => void;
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
  unlock(): void;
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

function playbackStats(ctx: BaseAudioContext): PlaybackStats | null {
  const s = (ctx as { playbackStats?: PlaybackStats }).playbackStats;
  return s && typeof s.underrunEvents === 'number' ? s : null;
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
  const safeOpts: CreateFaunaAudioControllerOptions = opts && typeof opts === 'object' ? opts : {};
  const createCtxFn =
    typeof safeOpts.createContext === 'function' ? safeOpts.createContext : defaultCreateContext;
  const seed = ringSeedToAudioSeed(safeOpts.seed ?? 0x9e37_79b9);

  let audioCtx: BaseAudioContext | null = ctx ?? null;
  let ownsContext = false;
  let contextAttempted = Boolean(ctx);
  let unlocked = false;
  let masterVolume = safeOpts.volume === undefined ? 0.65 : clampFinite(safeOpts.volume, 0, 2, 0);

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
  const weights = emptyFaunaActivityWeights();
  const cueTracker = createFaunaCueTracker();
  const cueBuffer: FaunaCueEvent[] = [];
  let hasSent = false;

  const canAudioRun = (): boolean => {
    if (!audioCtx || audioCtx.state === 'closed') return false;
    return unlocked || audioCtx.state === 'running' || isOfflineAudioContext(audioCtx);
  };

  const estimateFrame = (): FaunaAudioFrame => {
    computeFaunaActivityWeights(current, weights);
    const active = !disposed && isFaunaAudioActive(current) && canAudioRun();
    if (!active) {
      return {
        activeVoices: 0,
        birdMix: 0,
        insectMix: 0,
        gliderMix: 0,
        herdMix: 0,
        envScale: 0,
      };
    }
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
      safeTeardownWorklet(cur, out, wasConnected, sendStop);
      output = null;
    } else if (cur) {
      try {
        if (sendStop) cur.port.postMessage({ type: 'stop' });
      } catch {
        // Ignore closed port.
      }
      cur.port.onmessage = null;
      cur.onprocessorerror = null;
      try {
        cur.port.close();
      } catch {
        // Ignore closed port.
      }
      try {
        cur.disconnect();
      } catch {
        // Ignore disconnected node.
      }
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
    if (!node && !workletLoading) return;
    if (hasSent && !paramsDiffer(current, lastSent)) return;
    Object.assign(lastSent, current);
    hasSent = true;
    sendToWorklet({ type: 'params', params: { ...current } });
  };

  const canUseWorklet = (c: BaseAudioContext): boolean => {
    if (workletFailed || c.state === 'closed') return false;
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
      if (disposed || workletFailed || gen !== startGen) return;
      const processorOptions: FaunaWorkletOptions = {
        seed,
        initialParams: { ...current },
      };
      const workletNode = new AudioWorkletNode(c, FAUNA_PROCESSOR, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions,
      });
      if (disposed || workletFailed || gen !== startGen) {
        safeTeardownWorklet(workletNode, out, false, true);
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
    if (!safeOpts.onCue) return;
    const ts = nowMs ?? (typeof performance !== 'undefined' ? performance.now() : 0);
    evaluateFaunaCues(cueTracker, current, ts, cueBuffer);
    for (let i = 0; i < cueBuffer.length; i++) {
      const ev = cueBuffer[i];
      if (!ev) continue;
      try {
        safeOpts.onCue(ev);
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

    unlock(): void {
      if (disposed) return;
      unlocked = true;
      tryCreateContext();
      if (audioCtx) {
        resumeIfSuspended(audioCtx);
      }
      maybeStartIfActive(false);
      pushIfChanged();
    },

    update(patch: Readonly<Partial<FaunaAudioParams>>, nowMs?: number): FaunaAudioFrame {
      if (disposed) {
        return { activeVoices: 0, birdMix: 0, insectMix: 0, gliderMix: 0, herdMix: 0, envScale: 0 };
      }
      mergeFaunaAudioParams(current, patch);
      emitCues(nowMs);
      maybeStartIfActive(true);
      pushIfChanged();
      return estimateFrame();
    },

    updateWorldState(input: FaunaWorldAudioInput, nowMs?: number): FaunaAudioFrame {
      if (disposed) {
        return { activeVoices: 0, birdMix: 0, insectMix: 0, gliderMix: 0, herdMix: 0, envScale: 0 };
      }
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
      if (output && audioCtx && audioCtx.state !== 'closed') {
        const t = Number.isFinite(audioCtx.currentTime) ? Math.max(0, audioCtx.currentTime) : 0;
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
          param.setTargetAtTime(masterVolume, t, 0.04);
        } catch {
          try {
            param.value = masterVolume;
          } catch {
            // Ignore read-only/closed AudioParam fallback errors.
          }
        }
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
            void Promise.resolve(closable.close()).catch(() => {
              // Ignore close errors.
            });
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
