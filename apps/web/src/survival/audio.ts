// Lazy gesture-gated AudioWorklet & WCAG directional caption bridge for `?flags=survival`
// (#1819, consumes `@arcward/audio` `startSurvivalAudio` #1679 & `a11y-bridge`).
// Zero Web Audio nodes while dormant/muted/vacuum, live `arcward.a11y.v1` volume & mono sync,
// finite sanitization, cooldown-gated transition cues, and non-destructive ring-swap teardown.
import {
  emptySurvivalAudioParams,
  formatSurvivalCue,
  mergeSurvivalAudioParams,
  type StartSurvivalAudioOptions,
  SURVIVAL_VACUUM_DENSITY,
  type SurvivalAudioCueEvent,
  type SurvivalAudioHandle,
  type SurvivalAudioParams,
  type SurvivalCueKind,
  startSurvivalAudio,
} from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import {
  AUDIO_CAPTIONS_CUE_EVENT,
  type AudioA11yPreferences,
  readStoredAudioA11yPreferences,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import {
  type AudioGestureRetryHandle,
  type AudioGestureUnlock,
  createAudioGestureUnlock,
  isAudioContextSettled,
  releaseUnlockedAudioContext,
  unlockAudioContextOnGesture,
} from '../audio/gesture-unlock.ts';

/** Custom document event dispatched when survival audio fires a suit/shelter/hazard cue. */
export const SURVIVAL_AUDIO_CUE_EVENT = 'arcward:survival-audio-cue';

const DEFAULT_SURVIVAL_VOLUME = 0.55;
const CUE_COOLDOWN_MS = 8_000;
const HYPO_COOLDOWN_MS = 12_000;

export type SurvivalAudioCreator = (
  spec: RingSpec | undefined,
  opts: StartSurvivalAudioOptions,
) => SurvivalAudioHandle | null;

export interface CreateSurvivalAudioBridgeOptions {
  readonly spec?: RingSpec;
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: Pick<Storage, 'getItem'> | null;
  readonly enableAudio?: boolean;
  readonly volume?: number;
  readonly createAudio?: SurvivalAudioCreator;
}

export interface SurvivalAudioSyncInput {
  readonly airDensity: number;
  readonly pressurized: boolean;
  readonly sheltered: boolean;
  /** Thermal comfort on HUD `0..100` scale. */
  readonly warmth: number;
  /** Ambient/suit air on HUD `0..100` scale. */
  readonly oxygen: number;
  /** Normalized physical exertion `[0, 1]`. */
  readonly exertion: number;
  readonly chilled?: boolean;
  readonly hypoxic?: boolean;
  readonly active?: boolean;
  readonly nowMs?: number;
}

export interface SurvivalAudioBridge {
  readonly isStarted: () => boolean;
  readonly lastParams: () => Readonly<SurvivalAudioParams>;
  unlock(): void;
  sync(input: SurvivalAudioSyncInput): SurvivalAudioParams;
  triggerActionCue(kind: SurvivalCueKind, pan?: number, gain?: number): void;
  onRingSwap(spec: RingSpec | undefined): void;
  stop(): void;
}

function clamp01(v: number): number {
  if (!(v > 0)) return 0;
  return Math.min(1, v);
}

function clampFinite(v: number, lo: number, hi: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v;
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate listener / audio-handle seam errors so bridge state stays consistent.
  }
}

function safePromiseVoid(fn: () => unknown): void {
  try {
    void Promise.resolve(fn()).catch(() => {});
  } catch {
    // Ignore synchronous AudioContext stub errors.
  }
}

function dispatchDocEvent(
  doc: Pick<Document, 'dispatchEvent'>,
  type: string,
  detail: unknown,
): void {
  safeCall(() => {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(type, { detail }));
    } else {
      doc.dispatchEvent({ type, detail } as unknown as Event);
    }
  });
}

function shouldHandleBeActive(params: Readonly<SurvivalAudioParams>, flagActive: boolean): boolean {
  if (!flagActive) return false;
  if (params.pressurized) return true;
  const hasAir = params.airDensity > SURVIVAL_VACUUM_DENSITY;
  if (!hasAir) return false;
  if (params.shelterEnclosure > 0.05) return true;
  const coldStress =
    clamp01((0.45 - params.warmth) * 1.8) * 0.85 + clamp01((0.35 - params.oxygen) * 2.2) * 0.9;
  return coldStress > 0.25;
}

/**
 * Bridges `?flags=survival` vitals/shelter/pressurization telemetry onto `@arcward/audio`'s
 * procedural `startSurvivalAudio` worklet with gesture gating, `arcward.a11y.v1` sync,
 * vacuum/dormant fast-silence, and WCAG directional captions.
 */
export function createSurvivalAudioBridge(
  opts: CreateSurvivalAudioBridgeOptions = {},
): SurvivalAudioBridge {
  const safeOpts: CreateSurvivalAudioBridgeOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc =
    safeOpts.doc !== undefined ? safeOpts.doc : typeof document !== 'undefined' ? document : null;
  const win =
    safeOpts.win !== undefined ? safeOpts.win : typeof window !== 'undefined' ? window : null;
  const AudioCtxCtor =
    typeof AudioContext !== 'undefined'
      ? AudioContext
      : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  const enableAudio =
    safeOpts.enableAudio ?? (typeof AudioCtxCtor === 'function' || Boolean(safeOpts.createAudio));
  const baseVolume =
    safeOpts.volume === undefined
      ? DEFAULT_SURVIVAL_VOLUME
      : clampFinite(safeOpts.volume, 0, 2, DEFAULT_SURVIVAL_VOLUME);

  let activeSpec: RingSpec | undefined = safeOpts.spec;
  let stopped = false;
  let gestureUnlocked = false;
  let audioStarted = false;
  let resumeAfterSwap = false;
  let ownedCtx: AudioContext | null = null;
  let handle: SurvivalAudioHandle | null = null;
  let a11y: AudioA11yPreferences = readStoredAudioA11yPreferences(safeOpts.storage);

  const currentParams: SurvivalAudioParams = emptySurvivalAudioParams();
  currentParams.mono = a11y.monoAudio;
  let flagActive = true;

  let hasBaseline = false;
  let prevPressurized = false;
  let prevSheltered = false;
  let prevChilled = false;
  let prevHighExertion = false;
  let syntheticNowMs = 0;
  const lastCueMs = new Map<SurvivalCueKind, number>();

  const volumeNow = (prefs: AudioA11yPreferences = a11y): number =>
    muteSub.get() ? 0 : clamp01(baseVolume * prefs.effectsGain);

  const emitCueEvents = (cue: SurvivalAudioCueEvent): void => {
    if (stopped || !doc) return;
    dispatchDocEvent(doc, SURVIVAL_AUDIO_CUE_EVENT, cue);
    dispatchDocEvent(doc, AUDIO_CAPTIONS_CUE_EVENT, {
      kind: cue.kind,
      label: cue.label,
      direction: cue.direction,
      pan: cue.pan,
      intensity: 0.75,
      tsMs: Date.now(),
    });
  };

  const teardownAudio = (releaseContext = true): void => {
    if (handle) {
      try {
        handle.stop();
      } catch {
        // Ignore teardown errors on mocked or closed handles.
      }
      handle = null;
    }
    if (releaseContext && ownedCtx) {
      const ctx = ownedCtx;
      ownedCtx = null;
      releaseUnlockedAudioContext(ctx, sharedGesture);
    }
    audioStarted = false;
  };

  const desiredActiveNow = (): boolean =>
    !stopped && volumeNow() > 0 && shouldHandleBeActive(currentParams, flagActive);

  const ensureStarted = (forceCueWake = false): SurvivalAudioHandle | null => {
    if (stopped || !enableAudio || !gestureUnlocked) return null;
    const vol = volumeNow();
    if (vol <= 0) return null;
    if (!forceCueWake && !shouldHandleBeActive(currentParams, flagActive)) return null;

    if (audioStarted) {
      if (ownedCtx && !isAudioContextSettled(ownedCtx)) {
        const ctx = ownedCtx;
        safePromiseVoid(() => ctx.resume());
      }
      return handle;
    }

    audioStarted = true;
    const startOpts: StartSurvivalAudioOptions = {
      seed: activeSpec?.seed,
      volume: vol,
      active: forceCueWake || shouldHandleBeActive(currentParams, flagActive),
      initialParams: { ...currentParams },
      onCue: emitCueEvents,
    };

    if (safeOpts.createAudio) {
      try {
        handle = safeOpts.createAudio(activeSpec, startOpts);
      } catch {
        handle = null;
      }
      if (!handle) audioStarted = false;
      return handle;
    }

    const ac = ownedCtx;
    if (!ac || ac.state === 'closed') {
      audioStarted = false;
      return null;
    }
    try {
      const created = startSurvivalAudio(ac, startOpts);
      handle = created;
      void Promise.resolve(created.ready).catch(() => {
        if (handle === created) teardownAudio(false);
      });
      return handle;
    } catch {
      teardownAudio(false);
      return null;
    }
  };

  const fireCue = (kind: SurvivalCueKind, pan = 0, gain = 0.85, nowMs?: number): void => {
    if (stopped || !flagActive) return;
    const hasAir = currentParams.airDensity > SURVIVAL_VACUUM_DENSITY;
    if (!hasAir && !currentParams.pressurized) {
      return;
    }

    const cooldown = kind === 'hypothermia-chime' ? HYPO_COOLDOWN_MS : CUE_COOLDOWN_MS;
    if (nowMs !== undefined && Number.isFinite(nowMs)) {
      const prevAt = lastCueMs.get(kind);
      if (prevAt !== undefined) {
        const elapsed = nowMs - prevAt;
        if (elapsed >= 0 && elapsed < cooldown) return;
      }
      lastCueMs.set(kind, nowMs);
    }

    const muted = volumeNow() <= 0;
    const activeHandle = muted ? null : ensureStarted(true);
    if (activeHandle) {
      try {
        activeHandle.triggerCue(kind, pan, gain);
        return;
      } catch {
        // Fall through to caption emission if the audio handle fails.
      }
    }
    emitCueEvents(formatSurvivalCue(kind, pan));
  };

  const syncHandleState = (): void => {
    const active = desiredActiveNow();
    if (handle) {
      const currentHandle = handle;
      safeCall(() => currentHandle.setVolume(volumeNow()));
      safeCall(() => currentHandle.setActive(active));
      if (active) {
        safeCall(() => currentHandle.setParams(currentParams));
      }
    } else if (active) {
      ensureStarted();
    }
  };

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      a11y = prefs;
      currentParams.mono = prefs.monoAudio;
      syncHandleState();
    },
    { doc, storage: safeOpts.storage },
  );

  const gestureTarget = win ?? doc;
  const muteSub = subscribeAudioMutePreference(
    () => {
      if (stopped) return;
      const activeHandle = handle;
      if (activeHandle) safeCall(() => activeHandle.setVolume(volumeNow()));
    },
    { doc, storage: safeOpts.storage },
  );

  let sharedGesture: AudioGestureUnlock | null = null;
  let gestureUnlock: AudioGestureRetryHandle | null = null;
  if (safeOpts.createAudio) {
    gestureUnlock = unlockAudioContextOnGesture(
      () => {
        if (stopped) return;
        gestureUnlocked = true;
        ensureStarted(false);
      },
      {
        target: gestureTarget,
        capture: true,
        getContext: () => ownedCtx,
        isSettled: () => gestureUnlocked && (!audioStarted || isAudioContextSettled(ownedCtx)),
      },
    );
  } else {
    const shared = createAudioGestureUnlock('feature.survival', enableAudio, {
      target: gestureTarget,
    });
    sharedGesture = shared;
    shared.onUnlock(() => {
      if (stopped) return;
      gestureUnlocked = true;
      if (!ownedCtx) ownedCtx = shared.takeContext();
      ensureStarted(false);
    });
  }

  return {
    isStarted: () => audioStarted && handle !== null,
    lastParams: () => ({ ...currentParams }),
    unlock(): void {
      if (sharedGesture) sharedGesture.trigger?.();
      else gestureUnlock?.trigger();
    },
    sync(input: SurvivalAudioSyncInput): SurvivalAudioParams {
      if (stopped || !input || typeof input !== 'object') return { ...currentParams };
      flagActive = input.active ?? true;

      const airDensity = clampFinite(input.airDensity, 0, 5, 1.2);
      const pressurized = Boolean(input.pressurized);
      const sheltered = Boolean(input.sheltered);
      const warmthNorm = Number.isFinite(input.warmth) ? clamp01(input.warmth / 100) : 0.75;
      const oxygenNorm = Number.isFinite(input.oxygen) ? clamp01(input.oxygen / 100) : 1;
      const exertion = clamp01(Number.isFinite(input.exertion) ? input.exertion : 0);

      mergeSurvivalAudioParams(currentParams, {
        airDensity,
        pressurized,
        shelterEnclosure: sheltered ? 1 : 0,
        warmth: warmthNorm,
        exertion,
        oxygen: oxygenNorm,
        mono: a11y.monoAudio,
      });

      if (resumeAfterSwap && flagActive && gestureUnlocked && !audioStarted) {
        resumeAfterSwap = false;
        ensureStarted();
      }
      syncHandleState();

      syntheticNowMs += 500;
      const clockMs =
        input.nowMs !== undefined && Number.isFinite(input.nowMs) ? input.nowMs : syntheticNowMs;

      const isChilled = Boolean(input.chilled) || warmthNorm <= 0.25;
      const isHighExertion = exertion >= 0.55;
      const hasAir = airDensity > SURVIVAL_VACUUM_DENSITY;

      if (!hasBaseline) {
        hasBaseline = true;
        prevPressurized = pressurized;
        prevSheltered = sheltered;
        prevChilled = isChilled;
        prevHighExertion = isHighExertion;
        return { ...currentParams };
      }

      if (!prevPressurized && pressurized) {
        fireCue('pressurize', 0, 0.85, clockMs);
      } else if (prevPressurized && !pressurized && hasAir) {
        fireCue('depressurize', 0, 0.8, clockMs);
      }

      if (!prevSheltered && sheltered && (hasAir || pressurized)) {
        fireCue('shelter-warmth', 0, 0.78, clockMs);
      }

      if (!prevChilled && isChilled && (hasAir || pressurized)) {
        fireCue('hypothermia-chime', 0, 0.85, clockMs);
      }

      if (prevHighExertion && exertion < 0.25 && (hasAir || pressurized)) {
        fireCue('stamina-recover', 0, 0.72, clockMs);
      }

      prevPressurized = pressurized;
      prevSheltered = sheltered;
      prevChilled = isChilled;
      prevHighExertion = exertion >= 0.55 ? true : exertion < 0.25 ? false : prevHighExertion;
      return { ...currentParams };
    },
    triggerActionCue(kind: SurvivalCueKind, pan = 0, gain = 0.85): void {
      fireCue(kind, clampFinite(pan, -1, 1, 0), clampFinite(gain, 0.05, 1.25, 0.85));
    },
    onRingSwap(spec: RingSpec | undefined): void {
      activeSpec = spec;
      hasBaseline = false;
      prevPressurized = false;
      prevSheltered = false;
      prevChilled = false;
      prevHighExertion = false;
      lastCueMs.clear();
      if (audioStarted) {
        resumeAfterSwap = Boolean(spec);
        teardownAudio(false);
      } else {
        resumeAfterSwap = false;
      }
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      gestureUnlock?.dispose();
      safeCall(() => a11ySub.stop());
      safeCall(() => muteSub.stop());
      teardownAudio(true);
      sharedGesture?.dispose();
    },
  };
}
