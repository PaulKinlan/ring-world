// Lazy gesture-gated Web Audio controller for Wave M6-A/B system-space acoustics (`#1441`).
// Allocates zero Web Audio nodes when dormant (`!active`) or idle in depressurized exterior
// vacuum, evaluates directional WCAG captions cleanly, and never closes caller contexts.
import { obs } from '@arcward/obs';
import { ringSeedToAudioSeed } from '../ambience/params.ts';
import { nextUnderrunDelta, safeTeardownWorklet } from '../lifecycle.ts';
import { clampFinite } from '../soundscape/dsp.ts';
import { UNDERRUN_POLL_MS } from '../start.ts';
import {
  createSystemSpaceCueTracker,
  evaluateSystemSpaceCues,
  formatSystemSpaceEventCue,
  isSystemSpaceEventKind,
  type SystemSpaceCueEvent,
} from './cues.ts';
import {
  SYSTEM_SPACE_PROCESSOR,
  type SystemSpaceWorkletIn,
  type SystemSpaceWorkletOptions,
  type SystemSpaceWorkletOut,
  type SystemSpaceWorkletStats,
} from './protocol.ts';
import {
  computeSystemSpaceMixTargets,
  emptySystemSpaceAudioParams,
  emptySystemSpaceMixTargets,
  isSystemSpaceAudioActive,
  mergeSystemSpaceAudioParams,
  type SystemSpaceAudioEventKind,
  type SystemSpaceAudioParams,
  type SystemSpaceSnapshotAudioInput,
  systemSpaceParamsFromSnapshot,
} from './types.ts';
import workletUrl from './worklet.ts?worker&url';

const MAX_PENDING_MESSAGES = 16;

export interface CreateSystemSpaceAudioOptions {
  /** Master output linear gain in `[0, 2]`. Default `0.75`. */
  readonly volume?: number;
  /** Deterministic audio PRNG & Builders' Gate harmonic palette seed (`ring.seed`). */
  readonly seed?: bigint | number;
  /** Lazy AudioContext factory invoked strictly on `unlock()` when `ctx` is omitted. */
  readonly createContext?: () => BaseAudioContext | null;
  /** Optional target AudioNode (e.g. `director.categoryInput('soundscape')`); defaults to `ctx.destination`. */
  readonly destination?: AudioNode | null;
  /** Optional accessibility callback invoked on continuous or triggered spatial/vacuum cues. */
  readonly onCue?: (cue: SystemSpaceCueEvent) => void;
}

export interface SystemSpaceAudioStats extends SystemSpaceWorkletStats {
  readonly underruns: number | null;
}

export interface SystemSpaceAudioFrame {
  readonly activeVoices: number;
  readonly cabinMix: number;
  readonly launchMix: number;
  readonly plasmaMix: number;
  readonly launchHz: number;
}

export interface SystemSpaceAudioController {
  readonly ready: Promise<void>;
  readonly disposed: boolean;
  readonly unlocked: boolean;
  readonly underruns: number | null;
  unlock(): void;
  setSeed(seed: bigint | number): void;
  update(patch: Readonly<Partial<SystemSpaceAudioParams>>, nowMs?: number): SystemSpaceAudioFrame;
  updateSnapshot(input: SystemSpaceSnapshotAudioInput, nowMs?: number): SystemSpaceAudioFrame;
  triggerEvent(
    kind: SystemSpaceAudioEventKind,
    pan?: number,
    intensity?: number,
    nowMs?: number,
  ): void;
  setVolume(v: number): void;
  stats(): Promise<SystemSpaceAudioStats | null>;
  dispose(): void;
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

function paramsDiffer(
  a: Readonly<SystemSpaceAudioParams>,
  b: Readonly<SystemSpaceAudioParams>,
): boolean {
  return (
    a.active !== b.active ||
    a.phase !== b.phase ||
    a.phaseProgress !== b.phaseProgress ||
    a.cabinPressurized !== b.cabinPressurized ||
    a.cabinLevel !== b.cabinLevel ||
    a.launchDrive !== b.launchDrive ||
    a.launchSpeedFactor !== b.launchSpeedFactor ||
    a.returnPlasma !== b.returnPlasma ||
    a.airDensity !== b.airDensity ||
    a.dockPan !== b.dockPan ||
    a.masterGain !== b.masterGain ||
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

/**
 * Creates a zero-overhead lazy-unlocked AudioWorklet controller for M6 system-space acoustics.
 */
export function createSystemSpaceAudioController(
  ctx?: BaseAudioContext | null,
  opts: CreateSystemSpaceAudioOptions | null = {},
): SystemSpaceAudioController {
  const safeOpts: CreateSystemSpaceAudioOptions = opts && typeof opts === 'object' ? opts : {};
  const createCtxFn =
    typeof safeOpts.createContext === 'function' ? safeOpts.createContext : defaultCreateContext;
  const onCue = typeof safeOpts.onCue === 'function' ? safeOpts.onCue : undefined;
  let seed = ringSeedToAudioSeed(safeOpts.seed ?? 0x9e37_79b9);

  let audioCtx: BaseAudioContext | null = ctx ?? null;
  let ownsContext = false;
  let contextAttempted = Boolean(ctx);
  let unlocked = false;
  let masterVolume = safeOpts.volume === undefined ? 0.75 : clampFinite(safeOpts.volume, 0, 2, 0);

  let output: GainNode | null = null;
  let outputConnected = false;
  let node: AudioWorkletNode | null = null;
  let workletLoading = false;
  let workletFailed = false;
  let startGen = 0;
  let startedAudio = false;
  let readyPromise: Promise<void> = Promise.resolve();
  let disposed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let underruns: number | null = null;
  let baseUnderruns = 0;
  let nextId = 1;

  const waiting = new Map<
    number,
    { resolve: (s: SystemSpaceWorkletStats) => void; reject: (e: Error) => void }
  >();
  const rejectWaiting = (reason: string) => {
    for (const w of waiting.values()) w.reject(new Error(reason));
    waiting.clear();
  };

  const pending: SystemSpaceWorkletIn[] = [];
  const current = emptySystemSpaceAudioParams();
  const lastSent = emptySystemSpaceAudioParams();
  const mixScratch = emptySystemSpaceMixTargets();
  const cueTracker = createSystemSpaceCueTracker();
  const cueBuffer: SystemSpaceCueEvent[] = [];
  let hasSent = false;

  const canAudioRun = (): boolean => {
    if (!audioCtx || audioCtx.state === 'closed') return false;
    return unlocked || audioCtx.state === 'running' || isOfflineAudioContext(audioCtx);
  };

  const estimateFrame = (): SystemSpaceAudioFrame => {
    computeSystemSpaceMixTargets(current, mixScratch);
    const running = !disposed && isSystemSpaceAudioActive(current) && canAudioRun();
    if (!running) {
      return {
        activeVoices: 0,
        cabinMix: 0,
        launchMix: 0,
        plasmaMix: 0,
        launchHz: mixScratch.launchHz,
      };
    }
    let count = 0;
    if (mixScratch.cabinMix > 0.002) count++;
    if (mixScratch.launchMix > 0.002) count++;
    if (mixScratch.plasmaMix > 0.002) count++;
    return {
      activeVoices: count,
      cabinMix: mixScratch.cabinMix,
      launchMix: mixScratch.launchMix,
      plasmaMix: mixScratch.plasmaMix,
      launchHz: mixScratch.launchHz,
    };
  };

  const ensureOutput = (c: BaseAudioContext): GainNode | null => {
    if (c.state === 'closed') {
      output = null;
      outputConnected = false;
      return null;
    }
    if (output) return output;
    try {
      const g = c.createGain();
      g.gain.value = masterVolume;
      g.connect(safeOpts.destination ?? c.destination);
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
    const cur = node;
    node = null;
    workletLoading = false;
    hasSent = false;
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
    rejectWaiting('system-space audio stopped');
  };

  const sendToWorklet = (msg: SystemSpaceWorkletIn): void => {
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

    workletLoading = true;
    startedAudio = true;
    const gen = ++startGen;

    const pStats = playbackStats(c);
    if (pStats) {
      underruns = 0;
      baseUnderruns = Number.isFinite(pStats.underrunEvents) ? pStats.underrunEvents : 0;
    }

    const startup = (async () => {
      await c.audioWorklet.addModule(workletUrl);
      if (disposed || workletFailed || gen !== startGen) return;
      if (c.state === 'closed') {
        teardownWorklet(false);
        return;
      }
      const processorOptions: SystemSpaceWorkletOptions = {
        seed,
        initialParams: { ...current },
      };
      const workletNode = new AudioWorkletNode(c, SYSTEM_SPACE_PROCESSOR, {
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

      workletNode.port.onmessage = (ev: MessageEvent<SystemSpaceWorkletOut>) => {
        const m = ev?.data;
        if (!m || typeof m !== 'object' || typeof m.id !== 'number') return;
        const w = waiting.get(m.id);
        if (!w) return;
        waiting.delete(m.id);
        w.resolve(m);
      };

      workletNode.onprocessorerror = () => {
        if (workletFailed || disposed || gen !== startGen) return;
        workletFailed = true;
        teardownWorklet(true);
        safeObsError(new Error('system-space audio processor error'));
      };

      for (const m of pending) {
        try {
          workletNode.port.postMessage(m);
        } catch {
          // Ignore detached port errors.
        }
      }
      pending.length = 0;
      workletNode.connect(out);

      if (pStats) {
        timer = setInterval(() => {
          const { total, delta } = nextUnderrunDelta(
            pStats.underrunEvents,
            baseUnderruns,
            underruns ?? 0,
          );
          if (delta > 0) {
            safeObsCount('audio.underruns', delta);
            safeObsEvent('audio.underrun', { events: delta, total, source: 'system-space' });
          }
          underruns = total;
        }, UNDERRUN_POLL_MS);
        (timer as { unref?: () => void }).unref?.();
      }

      safeObsEvent('audio.systemSpace.start', {
        sampleRate: c.sampleRate,
        underrunsMeasured: pStats !== null,
      });
    })();

    readyPromise = startup.catch((err: unknown) => {
      if (!workletFailed && !disposed && gen === startGen) {
        workletFailed = true;
        teardownWorklet(node !== null);
        safeObsError(err, { where: 'audio.systemSpace.start' });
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
    let created: BaseAudioContext | null = null;
    try {
      created = createCtxFn();
    } catch {
      created = null;
    }
    if (created) {
      audioCtx = created;
      ownsContext = true;
    }
  };

  const maybeStart = (forceForEvent: boolean, resumeAllowed: boolean): void => {
    if (disposed) return;
    if (!current.active) {
      if (node !== null || workletLoading) teardownWorklet(true);
      return;
    }
    if (!forceForEvent && !isSystemSpaceAudioActive(current)) return;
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
    if (!onCue) return;
    const ts = nowMs ?? Date.now();
    evaluateSystemSpaceCues(cueTracker, current, ts, cueBuffer);
    for (let i = 0; i < cueBuffer.length; i++) {
      const ev = cueBuffer[i];
      if (ev) {
        try {
          onCue(ev);
        } catch {
          // Isolate UI caption listener errors so audio updates continue cleanly.
        }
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
      maybeStart(false, false);
      pushIfChanged();
    },

    setSeed(nextSeed: bigint | number): void {
      if (disposed) return;
      seed = ringSeedToAudioSeed(nextSeed);
      sendToWorklet({ type: 'seed', seed });
    },

    update(
      patch: Readonly<Partial<SystemSpaceAudioParams>>,
      nowMs?: number,
    ): SystemSpaceAudioFrame {
      if (disposed) {
        return { activeVoices: 0, cabinMix: 0, launchMix: 0, plasmaMix: 0, launchHz: 54 };
      }
      mergeSystemSpaceAudioParams(current, patch);
      emitCues(nowMs);
      maybeStart(false, true);
      pushIfChanged();
      return estimateFrame();
    },

    updateSnapshot(input: SystemSpaceSnapshotAudioInput, nowMs?: number): SystemSpaceAudioFrame {
      if (disposed) {
        return { activeVoices: 0, cabinMix: 0, launchMix: 0, plasmaMix: 0, launchHz: 54 };
      }
      systemSpaceParamsFromSnapshot(input, current);
      emitCues(nowMs);
      maybeStart(false, true);
      pushIfChanged();
      return estimateFrame();
    },

    triggerEvent(kind: SystemSpaceAudioEventKind, pan = 0, intensity = 0.85, nowMs?: number): void {
      if (disposed || !current.active || !isSystemSpaceEventKind(kind)) return;
      const safePan = clampFinite(pan, -1, 1, 0);
      const safeIntensity = clampFinite(intensity, 0.05, 1, 0.85);
      if (onCue) {
        try {
          onCue(formatSystemSpaceEventCue(kind, safePan, safeIntensity, nowMs ?? Date.now()));
        } catch {
          // Isolate UI caption listener errors so audio playback stays intact.
        }
      }
      maybeStart(true, true);
      sendToWorklet({
        type: 'trigger',
        kind,
        pan: safePan,
        intensity: safeIntensity,
      });
    },

    setVolume(v: number): void {
      if (disposed) return;
      masterVolume = clampFinite(v, 0, 2, 0);
      if (output && audioCtx && audioCtx.state !== 'closed') {
        const rawTime = audioCtx.currentTime;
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
          param.setTargetAtTime(masterVolume, t, 0.04);
        } catch {
          try {
            param.value = masterVolume;
          } catch {
            // Ignore immutable or closed AudioParam errors.
          }
        }
      }
    },

    async stats(): Promise<SystemSpaceAudioStats | null> {
      if (disposed || workletFailed) return null;
      await readyPromise;
      if (!node || disposed) return null;
      const id = nextId++;
      const s = await new Promise<SystemSpaceWorkletStats>((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        try {
          node?.port.postMessage({ type: 'stats', id } satisfies SystemSpaceWorkletIn);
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
        safeObsEvent('audio.systemSpace.stop', {});
      }
    },
  };
}
