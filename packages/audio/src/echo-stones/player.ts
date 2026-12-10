// Lazy Web Audio playback controller for Procedural Resonance Echo-Stones
// (`docs/tasks/audio-echo-stones.md`, `docs/design/25-audio.md`, Refs #193).
// Starts strictly after a user gesture (or on an already-running caller AudioContext),
// incurs zero cost when idle, and falls back gracefully when AudioWorklet is unavailable.
import { obs } from '@arcward/obs';
import { airDensityScale, DEFAULT_AIR_THICKNESS_M } from '../ambience/params.ts';
import { safeTeardownWorklet } from '../lifecycle.ts';
import { cueDirectionFromPan } from '../soundscape/cues.ts';
import { clamp01, clampFinite, safeSampleRate } from '../soundscape/dsp.ts';
import {
  ECHO_STONE_PROCESSOR,
  type EchoStoneWorkletIn,
  type EchoStoneWorkletOptions,
  type EchoStoneWorkletTrigger,
} from './protocol.ts';
import {
  ECHO_AUDIBLE_RANGE_M,
  ECHO_DUCK_ATTACK_S,
  ECHO_DUCK_GAIN,
  ECHO_DUCK_RELEASE_S,
  ECHO_HUM_MAX_LINEAR,
  ECHO_PLAYBACK_DURATION_S,
  ECHO_PROXIMITY_HUM_RANGE_M,
  type EchoCadence,
  type EchoStonePlaybackParams,
  type EchoStoneRenderFrame,
  type EchoTimbre,
  echoDistanceAttenuation,
  emptyEchoStoneParams,
  isEchoCadence,
  isEchoTimbre,
  mergeEchoStoneParams,
  sanitizeEchoSeed,
} from './types.ts';
import { EchoStoneVoice } from './voice.ts';
import workletUrl from './worklet.ts?worker&url';

const MAX_PENDING_MESSAGES = 32;
const FALLBACK_RENDER_BLOCK = 128;

export interface EchoStoneTriggerRequest {
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  readonly seed: number;
  readonly patina?: number;
  readonly distanceM?: number;
  readonly pan?: number;
  readonly airDensity?: number;
  readonly mono?: boolean;
  readonly gain?: number;
}

export interface CreateEchoStonePlayerOptions {
  /** Master output linear volume in `[0, 2]`. Default `0.85`. */
  readonly volume?: number;
  /** Lazy AudioContext factory invoked strictly on user gesture when `ctx` is omitted. */
  readonly createContext?: () => BaseAudioContext | null;
  /** Monotonic clock in milliseconds (defaults to `performance.now`). */
  readonly nowMs?: () => number;
  /** Disable AudioWorklet loading and use `AudioBufferSourceNode` fallback (primarily for tests). */
  readonly disableWorklet?: boolean;
}

export interface EchoStonePlayer {
  /** Resolves once the underlying worklet (if started) finishes loading, or immediately if idle. */
  readonly ready: Promise<void>;
  /** Whether an Echo-Stone cadence or preview is currently active. */
  readonly isPlaying: boolean;
  /** Whether this player has been permanently disposed. */
  readonly disposed: boolean;
  /** Plays a spatial Echo-Stone cadence (starts lazy Web Audio on this user-gesture call). */
  play(req: EchoStoneTriggerRequest): void;
  play(timbre: EchoTimbre, cadence: EchoCadence, seed?: number, patina?: number): void;
  /** Plays a centered composer preview (`distanceM = 0`, `pan = 0`, `airDensity = 1`). */
  preview(req: EchoStoneTriggerRequest): void;
  preview(timbre: EchoTimbre, cadence: EchoCadence, seed?: number, patina?: number): void;
  /** Stops active cadence playback with a click-free `60 ms` fadeout. */
  stop(): void;
  /** Updates spatial proximity/environment state and returns the current telemetry frame. */
  updateSpatial(params: Readonly<Partial<EchoStonePlaybackParams>>): EchoStoneRenderFrame;
  /** Updates master linear output volume in `[0, 2]`. */
  setVolume(v: number): void;
  /** Returns the current smooth ambient-wind ducking multiplier in `[ECHO_DUCK_GAIN, 1]`. */
  getDuckGain(): number;
  /** Returns the latest telemetry/accessibility frame (`duckGain`, `humLevel`, `activeProgress`, `direction`). */
  getFrame(): EchoStoneRenderFrame;
  /** Permanently tears down audio nodes, worklet port, and any player-owned AudioContext. Idempotent. */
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

function defaultNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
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

function normalizeTriggerArgs(
  first: EchoStoneTriggerRequest | EchoTimbre,
  cadence?: EchoCadence,
  seed?: number,
  patina?: number,
): EchoStoneTriggerRequest {
  if (typeof first === 'object' && first !== null) {
    return {
      timbre: isEchoTimbre(first.timbre) ? first.timbre : 'crystal',
      cadence: isEchoCadence(first.cadence) ? first.cadence : 'beacon',
      seed: sanitizeEchoSeed(first.seed),
      patina: clampFinite(first.patina, 0, 1, 0),
      distanceM: first.distanceM,
      pan: first.pan,
      airDensity: first.airDensity,
      mono: first.mono,
      gain: first.gain,
    };
  }
  return {
    timbre: isEchoTimbre(first) ? first : 'crystal',
    cadence: isEchoCadence(cadence) ? cadence : 'beacon',
    seed: sanitizeEchoSeed(seed),
    patina: clampFinite(patina, 0, 1, 0),
  };
}

function paramsDiffer(
  a: Readonly<EchoStonePlaybackParams>,
  b: Readonly<EchoStonePlaybackParams>,
): boolean {
  return (
    a.active !== b.active ||
    a.timbre !== b.timbre ||
    a.cadence !== b.cadence ||
    a.seed !== b.seed ||
    a.patina !== b.patina ||
    a.distanceM !== b.distanceM ||
    a.pan !== b.pan ||
    a.airDensity !== b.airDensity ||
    a.mono !== b.mono ||
    a.gain !== b.gain
  );
}

/**
 * Creates a lightweight lazy-initialized Resonance Echo-Stone Web Audio playback controller.
 * Allocates zero Web Audio nodes until a user gesture triggers `play()` / `preview()` (or an
 * already-running caller `AudioContext` enters active proximity hum range).
 */
export function createEchoStonePlayer(
  ctx?: BaseAudioContext | null,
  opts: CreateEchoStonePlayerOptions | null = {},
): EchoStonePlayer {
  const safeOpts: CreateEchoStonePlayerOptions = opts && typeof opts === 'object' ? opts : {};
  const nowFn = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : defaultNowMs;
  const createCtxFn =
    typeof safeOpts.createContext === 'function' ? safeOpts.createContext : defaultCreateContext;
  const disableWorklet = Boolean(safeOpts.disableWorklet);

  let audioCtx: BaseAudioContext | null = ctx ?? null;
  let ownsContext = false;
  let masterVolume = safeOpts.volume === undefined ? 0.85 : clampFinite(safeOpts.volume, 0, 2, 0);

  let output: GainNode | null = null;
  let outputConnected = false;
  let node: AudioWorkletNode | null = null;
  let workletLoading = false;
  let workletFailed = false;
  let startedAudio = false;
  let activeBufferSource: AudioBufferSourceNode | null = null;
  let readyPromise: Promise<void> = Promise.resolve();
  let disposed = false;

  const pending: EchoStoneWorkletIn[] = [];
  let pendingInitialTrigger: EchoStoneWorkletTrigger | null = null;
  const spatial = emptyEchoStoneParams();
  const lastSentSpatial = emptyEchoStoneParams();
  let hasSentSpatial = false;
  let hasSpatialUpdate = false;

  const duckAttackRate = (1 - ECHO_DUCK_GAIN) / ECHO_DUCK_ATTACK_S;
  const duckReleaseRate = (1 - ECHO_DUCK_GAIN) / ECHO_DUCK_RELEASE_S;

  const safeNowMs = (fallback: number): number => {
    try {
      const raw = nowFn();
      return Number.isFinite(raw) ? raw : fallback;
    } catch {
      return fallback;
    }
  };
  let lastClockMs = safeNowMs(0);
  let playing = false;
  let playElapsedS = 0;
  let duckGain = 1;

  const isAudibleNow = (): { audible: boolean; airScale: number } => {
    const rawAir = airDensityScale(spatial.airDensity, 0, DEFAULT_AIR_THICKNESS_M);
    const airScale = Math.min(rawAir, 1.25);
    const cadAtten = echoDistanceAttenuation(spatial.distanceM, ECHO_AUDIBLE_RANGE_M);
    return { audible: airScale > 0 && spatial.gain > 0 && cadAtten > 0, airScale };
  };

  const advanceClock = (): void => {
    const safeNow = safeNowMs(lastClockMs);
    const dtS = clampFinite((safeNow - lastClockMs) / 1000, 0, 10, 0);
    lastClockMs = safeNow;

    if (playing) {
      playElapsedS += dtS;
      if (playElapsedS >= ECHO_PLAYBACK_DURATION_S) {
        playing = false;
        playElapsedS = 0;
      }
    }

    const { audible } = isAudibleNow();
    const duckActive = !disposed && playing && audible;
    if (duckActive) {
      duckGain = Math.max(ECHO_DUCK_GAIN, duckGain - duckAttackRate * dtS);
    } else {
      duckGain = Math.min(1, duckGain + duckReleaseRate * dtS);
    }
  };

  const buildFrame = (): EchoStoneRenderFrame => {
    advanceClock();
    const { audible, airScale } = isAudibleNow();
    const humAtten = spatial.active
      ? echoDistanceAttenuation(spatial.distanceM, ECHO_PROXIMITY_HUM_RANGE_M)
      : 0;
    const humLevel =
      !disposed && audible && humAtten > 0
        ? Math.min(
            ECHO_HUM_MAX_LINEAR,
            ECHO_HUM_MAX_LINEAR * humAtten * airScale * spatial.gain * (playing ? 0.35 : 1),
          )
        : 0;
    return {
      duckGain: disposed ? 1 : duckGain,
      humLevel,
      activeProgress: !disposed && playing ? clamp01(playElapsedS / ECHO_PLAYBACK_DURATION_S) : 0,
      direction: cueDirectionFromPan(spatial.pan),
    };
  };

  const stopFallbackSource = (): void => {
    const src = activeBufferSource;
    activeBufferSource = null;
    if (!src) return;
    src.onended = null;
    try {
      src.stop();
    } catch {
      // Source may have already finished naturally.
    }
    try {
      src.disconnect();
    } catch {
      // Ignore InvalidStateError if already disconnected.
    }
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
    pending.length = 0;
    pendingInitialTrigger = null;
    hasSentSpatial = false;
    const current = node;
    node = null;
    workletLoading = false;
    const out = output;
    const wasConnected = outputConnected;
    outputConnected = false;
    if (out) {
      safeTeardownWorklet(current, out, wasConnected, sendStop);
      output = null;
    } else if (current) {
      try {
        if (sendStop) current.port.postMessage({ type: 'stop' });
      } catch {
        // Ignore closed port.
      }
      current.port.onmessage = null;
      current.onprocessorerror = null;
      try {
        current.port.close();
      } catch {
        // Ignore closed port.
      }
      try {
        current.disconnect();
      } catch {
        // Ignore already disconnected.
      }
    }
  };

  const sendToWorklet = (msg: EchoStoneWorkletIn): void => {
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
      if (pending.length >= MAX_PENDING_MESSAGES) pending.shift();
      pending.push(msg);
    }
  };

  const pushSpatialIfChanged = (): void => {
    if (!node && !workletLoading) return;
    if (hasSentSpatial && !paramsDiffer(spatial, lastSentSpatial)) return;
    Object.assign(lastSentSpatial, spatial);
    hasSentSpatial = true;
    sendToWorklet({ type: 'params', params: { ...spatial } });
  };

  const canUseWorklet = (c: BaseAudioContext): boolean => {
    if (disableWorklet || workletFailed || c.state === 'closed') return false;
    const aw = (c as { audioWorklet?: { addModule?: unknown } }).audioWorklet;
    return (
      Boolean(aw && typeof aw.addModule === 'function') &&
      typeof globalThis.AudioWorkletNode === 'function'
    );
  };

  const ensureWorkletStarted = (c: BaseAudioContext): boolean => {
    if (disposed || !canUseWorklet(c)) return false;
    if (node || workletLoading) return true;
    const out = ensureOutput(c);
    if (!out) return false;

    workletLoading = true;
    startedAudio = true;

    const startup = (async () => {
      await c.audioWorklet.addModule(workletUrl);
      if (disposed || workletFailed) return;
      if (c.state === 'closed') {
        teardownWorklet(false);
        return;
      }
      const initialTrigger = pendingInitialTrigger;
      pendingInitialTrigger = null;
      const processorOptions: EchoStoneWorkletOptions = {
        initialParams: { ...spatial },
        ...(initialTrigger ? { initialTrigger } : {}),
      };
      const workletNode = new AudioWorkletNode(c, ECHO_STONE_PROCESSOR, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions,
      });
      if (disposed || workletFailed) {
        safeTeardownWorklet(workletNode, out, false, true);
        return;
      }
      node = workletNode;
      workletLoading = false;
      Object.assign(lastSentSpatial, spatial);
      hasSentSpatial = true;

      workletNode.onprocessorerror = () => {
        if (workletFailed || disposed) return;
        workletFailed = true;
        teardownWorklet(true);
        safeObsError(new Error('echo-stones audio processor error'));
      };

      const queued = pending.splice(0, pending.length);
      for (const m of queued) {
        // `processorOptions.initialParams` already carries the latest `spatial` state; skip
        // superseded pre-boot `params` messages so older spatial updates never revert it.
        if (m.type === 'params') continue;
        try {
          workletNode.port.postMessage(m);
        } catch {
          // Ignore detached port errors during startup flush.
        }
      }
      workletNode.connect(out);
      safeObsEvent('audio.echo_stones.start', {
        sampleRate: c.sampleRate,
        worklet: true,
      });
    })();

    readyPromise = startup.catch((err: unknown) => {
      if (!workletFailed && !disposed) {
        workletFailed = true;
        teardownWorklet(node !== null);
        safeObsError(err, { where: 'audio.echo_stones.start' });
      }
    });
    return true;
  };

  const playFallbackBuffer = (
    c: BaseAudioContext,
    timbre: EchoTimbre,
    cadence: EchoCadence,
    seed: number,
    patina: number,
  ): void => {
    if (typeof c.createBuffer !== 'function' || typeof c.createBufferSource !== 'function') {
      return;
    }
    const out = ensureOutput(c);
    if (!out) return;
    stopFallbackSource();

    const sr = safeSampleRate(c.sampleRate);
    const totalFrames = Math.max(1, Math.round(ECHO_PLAYBACK_DURATION_S * sr));
    try {
      const buffer = c.createBuffer(2, totalFrames, sr);
      const chL = buffer.getChannelData(0);
      const chR = buffer.getChannelData(1);
      const offlineVoice = new EchoStoneVoice(sr, spatial);
      offlineVoice.trigger(timbre, cadence, seed, patina);

      const blockL = new Float32Array(FALLBACK_RENDER_BLOCK);
      const blockR = new Float32Array(FALLBACK_RENDER_BLOCK);
      const renderParams: EchoStonePlaybackParams = { ...spatial, active: false };
      for (let offset = 0; offset < totalFrames; offset += FALLBACK_RENDER_BLOCK) {
        const count = Math.min(FALLBACK_RENDER_BLOCK, totalFrames - offset);
        offlineVoice.render(blockL, blockR, count, renderParams);
        chL.set(count === FALLBACK_RENDER_BLOCK ? blockL : blockL.subarray(0, count), offset);
        chR.set(count === FALLBACK_RENDER_BLOCK ? blockR : blockR.subarray(0, count), offset);
      }

      const src = c.createBufferSource();
      src.buffer = buffer;
      src.connect(out);
      src.onended = () => {
        if (activeBufferSource === src) activeBufferSource = null;
        try {
          src.disconnect();
        } catch {
          // Ignore already disconnected source.
        }
      };
      activeBufferSource = src;
      src.start();
      if (!startedAudio) {
        startedAudio = true;
        safeObsEvent('audio.echo_stones.start', {
          sampleRate: sr,
          worklet: false,
        });
      }
    } catch (err) {
      stopFallbackSource();
      safeObsError(err, { where: 'audio.echo_stones.fallback' });
    }
  };

  const ensureContextOnGesture = (): BaseAudioContext | null => {
    if (disposed) return null;
    if (!audioCtx) {
      try {
        const created = createCtxFn();
        if (created) {
          audioCtx = created;
          ownsContext = true;
        }
      } catch {
        return null;
      }
    }
    if (!audioCtx) return null;
    if (audioCtx.state === 'closed') return null;
    const resumable = audioCtx as { resume?: () => Promise<void> };
    if (audioCtx.state === 'suspended' && typeof resumable.resume === 'function') {
      try {
        void Promise.resolve(resumable.resume()).catch(() => {
          // Ignore autoplay/gesture rejection cleanly.
        });
      } catch {
        // Ignore synchronous resume errors.
      }
    }
    return audioCtx;
  };

  const triggerPlayback = (req: EchoStoneTriggerRequest, isPreview: boolean): void => {
    if (disposed) return;
    advanceClock();

    const safeTimbre: EchoTimbre = isEchoTimbre(req.timbre) ? req.timbre : 'crystal';
    const safeCadence: EchoCadence = isEchoCadence(req.cadence) ? req.cadence : 'beacon';
    const safeSeed = sanitizeEchoSeed(req.seed);
    const safePatina = clampFinite(req.patina, 0, 1, 0);

    if (isPreview) {
      mergeEchoStoneParams(spatial, {
        active: false,
        timbre: safeTimbre,
        cadence: safeCadence,
        seed: safeSeed,
        patina: safePatina,
        distanceM: 0,
        pan: 0,
        airDensity: 1,
        gain: req.gain ?? 1,
        mono: req.mono ?? spatial.mono,
      });
    } else {
      const effectiveDistance =
        req.distanceM !== undefined ? req.distanceM : hasSpatialUpdate ? spatial.distanceM : 0;
      if (req.distanceM !== undefined) hasSpatialUpdate = true;
      mergeEchoStoneParams(spatial, {
        timbre: safeTimbre,
        cadence: safeCadence,
        seed: safeSeed,
        patina: safePatina,
        distanceM: effectiveDistance,
        ...(req.pan !== undefined ? { pan: req.pan } : {}),
        ...(req.airDensity !== undefined ? { airDensity: req.airDensity } : {}),
        ...(req.mono !== undefined ? { mono: req.mono } : {}),
        ...(req.gain !== undefined ? { gain: req.gain } : {}),
      });
    }

    playing = true;
    playElapsedS = 0;

    const c = ensureContextOnGesture();
    if (!c) return;

    if (ensureWorkletStarted(c)) {
      if (node) {
        pushSpatialIfChanged();
        sendToWorklet({
          type: 'trigger',
          timbre: safeTimbre,
          cadence: safeCadence,
          seed: safeSeed,
          patina: safePatina,
        });
      } else {
        // Clear any stale pre-boot fadeStop/params queued before this cold-start trigger so a
        // prior `stop()` during `addModule()` cannot kill this newly requested playback.
        pending.length = 0;
        // Deliver cold-start trigger synchronously via processorOptions so OfflineAudioContext
        // and live AudioContext begin cleanly from sample 0 without MessagePort startup lag.
        pendingInitialTrigger = {
          timbre: safeTimbre,
          cadence: safeCadence,
          seed: safeSeed,
          patina: safePatina,
        };
      }
    } else {
      playFallbackBuffer(c, safeTimbre, safeCadence, safeSeed, safePatina);
    }
  };

  return {
    get ready(): Promise<void> {
      return readyPromise;
    },
    get isPlaying(): boolean {
      if (disposed) return false;
      advanceClock();
      return playing;
    },
    get disposed(): boolean {
      return disposed;
    },

    play(
      first: EchoStoneTriggerRequest | EchoTimbre,
      cadence?: EchoCadence,
      seed?: number,
      patina?: number,
    ): void {
      triggerPlayback(normalizeTriggerArgs(first, cadence, seed, patina), false);
    },

    preview(
      first: EchoStoneTriggerRequest | EchoTimbre,
      cadence?: EchoCadence,
      seed?: number,
      patina?: number,
    ): void {
      triggerPlayback(normalizeTriggerArgs(first, cadence, seed, patina), true);
    },

    stop(): void {
      if (disposed) return;
      advanceClock();
      playing = false;
      playElapsedS = 0;
      pendingInitialTrigger = null;
      stopFallbackSource();
      sendToWorklet({ type: 'fadeStop' });
    },

    updateSpatial(patch: Readonly<Partial<EchoStonePlaybackParams>>): EchoStoneRenderFrame {
      if (disposed) {
        return {
          duckGain: 1,
          humLevel: 0,
          activeProgress: 0,
          direction: 'center',
        };
      }
      if (patch && typeof patch === 'object') {
        if (patch.distanceM !== undefined) hasSpatialUpdate = true;
        mergeEchoStoneParams(spatial, patch);
      }
      const frame = buildFrame();

      // If a caller-provided AudioContext is already running (post-gesture) and a nearby stone
      // should emit a proximity hum, lazily attach the worklet without blocking idle startup.
      if (
        !node &&
        !workletLoading &&
        audioCtx !== null &&
        audioCtx.state === 'running' &&
        frame.humLevel > 0
      ) {
        ensureWorkletStarted(audioCtx);
      }
      pushSpatialIfChanged();
      return frame;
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
            // Ignore closed or immutable AudioParam errors.
          }
        }
      }
    },

    getDuckGain(): number {
      if (disposed) return 1;
      advanceClock();
      return duckGain;
    },

    getFrame(): EchoStoneRenderFrame {
      return buildFrame();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      playing = false;
      playElapsedS = 0;
      duckGain = 1;

      stopFallbackSource();
      const hadWorklet = node !== null || workletLoading;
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
        safeObsEvent('audio.echo_stones.stop', { worklet: hadWorklet });
      }
    },
  };
}
