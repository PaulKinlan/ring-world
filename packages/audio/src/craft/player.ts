// Lazy Web Audio playback controller for procedural M2 Craft Audio (`Refs #1099, Refs #331`).
// Allocates zero Web Audio nodes when idle or unflagged (`?flags=craft` OFF by default),
// starts strictly after user gesture (`unlock()`, `25-audio.md`) or on an already-running
// caller AudioContext / OfflineAudioContext, and tears down cleanly without closing caller ctx.

import type { CraftTelemetry } from '@arcward/core';
import { obs } from '@arcward/obs';
import { safeTeardownWorklet } from '../lifecycle.ts';
import { clampFinite } from '../soundscape/dsp.ts';
import { addTrustedAudioWorkletModule } from '../trusted-worklet.ts';
import {
  CRAFT_AUDIO_PROCESSOR,
  type CraftWorkletIn,
  type CraftWorkletOptions,
} from './protocol.ts';
import {
  type CraftAudioFrame,
  type CraftAudioParams,
  computeCraftSlipstreamFactor,
  craftAudioParamsFromTelemetry,
  emptyCraftAudioParams,
  isCraftAudioActive,
  mergeCraftAudioParams,
} from './types.ts';
import workletUrl from './worklet.ts?worker&url';

const MAX_PENDING_MESSAGES = 16;

/** Calmed default linear master volume for standalone craft audio (`#5273`, `Refs #5231`). */
export const DEFAULT_CRAFT_VOLUME = 0.28;

export interface CreateCraftAudioControllerOptions {
  /** Master output linear volume in `[0, 2]`. Default `DEFAULT_CRAFT_VOLUME` (`0.28`). */
  readonly volume?: number;
  /** Lazy AudioContext factory invoked strictly on user gesture (`unlock()`) when `ctx` is omitted. */
  readonly createContext?: () => BaseAudioContext | null;
  /** Whether `dispose()` should close a context created by `createContext` (default `true`). */
  readonly ownsContext?: boolean;
}

export interface CraftAudioController {
  /** Resolves once the underlying worklet (if started) finishes loading, or immediately if idle. */
  readonly ready: Promise<void>;
  /** Whether the controller has been permanently disposed. */
  readonly disposed: boolean;
  /** Whether a user gesture has unlocked Web Audio playback on this controller. */
  readonly unlocked: boolean;
  /** User-gesture hook: lazily creates/resumes AudioContext and starts worklet if a craft is active. */
  unlock(): void;
  /** Updates craft kinematic/acoustic params and returns a lightweight telemetry frame. */
  update(patch: Readonly<Partial<CraftAudioParams>>): CraftAudioFrame;
  /** Direct zero-boilerplate adapter for `@arcward/core` `CraftTelemetry` messages. */
  updateTelemetry(
    telemetry: Readonly<CraftTelemetry>,
    opts?: { readonly mono?: boolean; readonly gain?: number },
  ): CraftAudioFrame;
  /** Updates master linear volume in `[0, 2]`. */
  setVolume(v: number): void;
  /** Returns the current acoustic telemetry summary frame. */
  getFrame(): CraftAudioFrame;
  /** Permanently tears down worklet, output gain, and any self-created AudioContext. Idempotent. */
  dispose(): void;
}

function safeObsEvent(name: string, payload?: Record<string, unknown>): void {
  try {
    obs.event(name, payload);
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

function paramsDiffer(a: Readonly<CraftAudioParams>, b: Readonly<CraftAudioParams>): boolean {
  return (
    a.tier !== b.tier ||
    a.mounted !== b.mounted ||
    a.speedMps !== b.speedMps ||
    a.altAglM !== b.altAglM ||
    a.energy !== b.energy ||
    a.boostActive !== b.boostActive ||
    a.overWater !== b.overWater ||
    a.airDensity !== b.airDensity ||
    a.rollRad !== b.rollRad ||
    a.mono !== b.mono ||
    a.gain !== b.gain
  );
}

/**
 * Creates a lazy-initialized procedural Craft AudioWorklet controller.
 * Keeps zero Web Audio cost when idle (`tier === 'none'` or before user gesture).
 */
export function createCraftAudioController(
  ctx?: BaseAudioContext | null,
  opts: CreateCraftAudioControllerOptions | null = {},
): CraftAudioController {
  const safeOpts: CreateCraftAudioControllerOptions = opts && typeof opts === 'object' ? opts : {};
  const createCtxFn =
    typeof safeOpts.createContext === 'function' ? safeOpts.createContext : defaultCreateContext;

  let audioCtx: BaseAudioContext | null = ctx ?? null;
  let ownsContext = false;
  let contextAttempted = Boolean(ctx);
  let unlocked = false;
  let masterVolume =
    safeOpts.volume === undefined ? DEFAULT_CRAFT_VOLUME : clampFinite(safeOpts.volume, 0, 2, 0);

  let output: GainNode | null = null;
  let outputConnected = false;
  let node: AudioWorkletNode | null = null;
  let startGen = 0;
  let workletLoading = false;
  let workletFailed = false;
  let startedAudio = false;
  let readyPromise: Promise<void> = Promise.resolve();
  let disposed = false;

  const pending: CraftWorkletIn[] = [];
  let pendingParamsIndex = -1;
  const current = emptyCraftAudioParams();
  const lastSent = emptyCraftAudioParams();
  let hasSent = false;

  const estimateFrame = (): CraftAudioFrame => {
    if (disposed || !isCraftAudioActive(current)) {
      return { engineLevel: 0, slipstreamLevel: 0, boostLevel: 0, outputLevel: 0 };
    }
    const slip = computeCraftSlipstreamFactor(current.speedMps, current.airDensity, current.tier);
    const boost = current.boostActive ? 1 : 0;
    const vacScale = current.airDensity <= 0 ? 0.58 : 1;
    const engine = (current.tier === 'suit' ? 0.22 * boost : 0.28 * vacScale) * current.gain;
    const slipLvl = 0.34 * slip * current.gain;
    const out = Math.min(1, engine + slipLvl + 0.18 * boost * current.gain);
    return {
      engineLevel: engine,
      slipstreamLevel: slipLvl,
      boostLevel: boost,
      outputLevel: out,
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
    pending.length = 0;
    pendingParamsIndex = -1;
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
        // Ignore already disconnected node.
      }
    }
  };

  const sendToWorklet = (msg: CraftWorkletIn): void => {
    if (disposed || workletFailed) return;
    if (node) {
      try {
        node.port.postMessage(msg);
      } catch {
        // Ignore detached MessagePort during teardown.
      }
      return;
    }
    if (workletLoading) {
      if (msg.type === 'params') {
        if (pendingParamsIndex >= 0 && pendingParamsIndex < pending.length) {
          pending[pendingParamsIndex] = msg;
          return;
        }
        if (pending.length >= MAX_PENDING_MESSAGES) pending.shift();
        pendingParamsIndex = pending.length;
        pending.push(msg);
        return;
      }
      if (pending.length >= MAX_PENDING_MESSAGES) {
        pending.shift();
        if (pendingParamsIndex >= 0) pendingParamsIndex--;
      }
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

    const startup = (async () => {
      await addTrustedAudioWorkletModule(c, workletUrl);
      if (disposed || workletFailed || gen !== startGen || c.state === 'closed') {
        if (c.state === 'closed' && gen === startGen) {
          teardownWorklet(false);
        }
        return;
      }
      const processorOptions: CraftWorkletOptions = {
        initialParams: { ...current },
      };
      const workletNode = new AudioWorkletNode(c, CRAFT_AUDIO_PROCESSOR, {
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

      workletNode.onprocessorerror = () => {
        if (workletFailed || disposed || gen !== startGen) return;
        workletFailed = true;
        teardownWorklet(true);
        safeObsError(new Error('craft audio processor error'));
      };

      // `initialParams` already carries the latest `current`, so drop superseded pre-boot `params`
      // messages instead of replaying stale tier/boost transitions over the fresh processor.
      for (const m of pending) {
        if (m.type === 'params') continue;
        try {
          workletNode.port.postMessage(m);
        } catch {
          // Ignore detached port errors during flush.
        }
      }
      pending.length = 0;
      pendingParamsIndex = -1;
      workletNode.connect(out);
      safeObsEvent('audio.craft.start', {
        sampleRate: c.sampleRate,
        tier: current.tier,
      });
    })();

    readyPromise = startup.catch((err: unknown) => {
      if (!workletFailed && !disposed && gen === startGen) {
        workletFailed = true;
        teardownWorklet(node !== null);
        safeObsError(err, { where: 'audio.craft.start' });
      }
    });
  };

  const resumeIfSuspended = (c: BaseAudioContext): void => {
    if (c.state !== 'suspended') return;
    const resumable = c as { resume?: () => Promise<void> };
    if (typeof resumable.resume !== 'function') return;
    try {
      void Promise.resolve(resumable.resume()).catch(() => {
        // Ignore autoplay/gesture rejection cleanly.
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
      ownsContext = safeOpts.ownsContext !== false;
    }
  };

  const maybeStartIfActive = (resumeAllowed: boolean): void => {
    if (disposed || !isCraftAudioActive(current)) return;
    if (unlocked) {
      tryCreateContext();
    }
    if (!audioCtx || audioCtx.state === 'closed') return;
    const canStart = unlocked || audioCtx.state === 'running' || isOfflineAudioContext(audioCtx);
    if (!canStart) return;
    if (unlocked && resumeAllowed) {
      resumeIfSuspended(audioCtx);
    }
    ensureWorkletStarted(audioCtx);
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

    update(patch: Readonly<Partial<CraftAudioParams>>): CraftAudioFrame {
      if (disposed) return { engineLevel: 0, slipstreamLevel: 0, boostLevel: 0, outputLevel: 0 };
      mergeCraftAudioParams(current, patch);
      maybeStartIfActive(true);
      pushIfChanged();
      return estimateFrame();
    },

    updateTelemetry(
      telemetry: Readonly<CraftTelemetry>,
      telOpts?: { readonly mono?: boolean; readonly gain?: number },
    ): CraftAudioFrame {
      if (disposed) return { engineLevel: 0, slipstreamLevel: 0, boostLevel: 0, outputLevel: 0 };
      craftAudioParamsFromTelemetry(telemetry, current, telOpts);
      maybeStartIfActive(true);
      pushIfChanged();
      return estimateFrame();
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
          param.setTargetAtTime(masterVolume, t, 0.05);
        } catch {
          try {
            param.value = masterVolume;
          } catch {
            // Ignore readonly/detached AudioParam fallback errors.
          }
        }
      }
    },

    getFrame(): CraftAudioFrame {
      return estimateFrame();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      teardownWorklet(node !== null);

      if (ownsContext && audioCtx) {
        const closable = audioCtx as { close?: () => Promise<void> };
        if (typeof closable.close === 'function') {
          try {
            void Promise.resolve(closable.close()).catch(() => {
              // Ignore close rejections on already-closed contexts.
            });
          } catch {
            // Ignore synchronous close errors.
          }
        }
      }
      audioCtx = null;
      ownsContext = false;

      if (startedAudio) {
        safeObsEvent('audio.craft.stop', { tier: current.tier });
      }
    },
  };
}
