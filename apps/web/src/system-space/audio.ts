// Lazy gesture-gated AudioWorklet & WCAG directional caption bridge for `?flags=system-space`
// (#1646, consumes `@arcward/audio` `audio-system-space` #1457).
// Zero Web Audio nodes while dormant on the ring surface (`mode === 'on-ring'`), strict zero
// exterior sound in vacuum, live `arcward.a11y.v1` sync, and non-destructive teardown.
import {
  AUDIO_SYSTEM_SPACE_CUE_EVENT,
  type CreateSystemSpaceAudioOptions,
  createSystemSpaceAudioController,
  type SystemSpaceAudioController,
  type SystemSpaceAudioFrame,
  type SystemSpaceCueEvent,
  type SystemSpaceSnapshotAudioInput,
} from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import type { UniverseFlightMode } from '@arcward/ui';
import {
  AUDIO_CAPTIONS_CUE_EVENT,
  type AudioA11yPreferences,
  readStoredAudioA11yPreferences,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import { unlockAudioContextOnGesture } from '../audio/gesture-unlock.ts';

const DEFAULT_SYSTEM_SPACE_VOLUME = 0.72;

export type SystemSpaceAudioCreator = (
  opts: CreateSystemSpaceAudioOptions,
) => SystemSpaceAudioController | null;

export interface CreateSystemSpaceAudioBridgeOptions {
  readonly spec?: RingSpec;
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: Pick<Storage, 'getItem'> | null;
  readonly enableAudio?: boolean;
  readonly createAudioController?: SystemSpaceAudioCreator;
}

export interface SystemSpaceAudioSyncInput {
  readonly mode: UniverseFlightMode;
  readonly phaseProgress: number;
  readonly dockPan?: number;
  readonly spec?: RingSpec;
}

export interface SystemSpaceAudioBridge {
  readonly unlocked: () => boolean;
  readonly lastFrame: () => SystemSpaceAudioFrame;
  unlock(): void;
  sync(input: SystemSpaceAudioSyncInput): SystemSpaceAudioFrame;
  triggerLaunch(pan?: number, intensity?: number): void;
  triggerDockSeal(pan?: number, intensity?: number): void;
  triggerGateJump(method: 'gate' | 'jump-drive', pan?: number): void;
  onRingSwap(spec: RingSpec): void;
  stop(): void;
}

const ZERO_FRAME: SystemSpaceAudioFrame = {
  activeVoices: 0,
  cabinMix: 0,
  launchMix: 0,
  plasmaMix: 0,
  launchHz: 54,
};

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
    // Isolate audio/listener seam errors so bridge state remains consistent.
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

function surfaceAirDensity(spec: RingSpec | undefined): number {
  const raw = spec?.atmosphere?.density;
  return typeof raw === 'number' && Number.isFinite(raw) ? clamp01(raw) : 1;
}

/**
 * Bridges `?flags=system-space` flight transitions onto `@arcward/audio` `audio-system-space`
 * and forwards directional accessibility cues onto `AUDIO_CAPTIONS_CUE_EVENT`.
 */
export function createSystemSpaceAudioBridge(
  opts: CreateSystemSpaceAudioBridgeOptions = {},
): SystemSpaceAudioBridge {
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const enabled =
    opts.enableAudio ?? (typeof window !== 'undefined' && typeof AudioContext === 'function');

  let activeSpec: RingSpec | undefined = opts.spec;
  let stopped = false;
  let started = false;
  let unlocked = false;
  let firedPlasmaForReturn = false;
  let lastMode: UniverseFlightMode = 'on-ring';
  let lastFrame: SystemSpaceAudioFrame = ZERO_FRAME;

  let a11y: AudioA11yPreferences = readStoredAudioA11yPreferences(opts.storage);

  const masterVolume = (prefs: AudioA11yPreferences): number =>
    clamp01(DEFAULT_SYSTEM_SPACE_VOLUME * prefs.effectsGain);

  const emitCue = (cue: SystemSpaceCueEvent): void => {
    if (stopped || !doc) return;
    dispatchDocEvent(doc, AUDIO_SYSTEM_SPACE_CUE_EVENT, cue);
    dispatchDocEvent(doc, AUDIO_CAPTIONS_CUE_EVENT, {
      kind: cue.kind,
      label: cue.label,
      direction: cue.direction,
      pan: cue.pan,
      intensity: cue.intensity,
      tsMs: cue.tsMs,
    });
  };

  let ctrl: SystemSpaceAudioController | null = null;
  const factory: SystemSpaceAudioCreator =
    opts.createAudioController ?? ((o) => createSystemSpaceAudioController(null, o));

  const effectiveMasterVolume = (prefs: AudioA11yPreferences): number =>
    muteSub.get() ? 0 : masterVolume(prefs);

  const ensureController = (): SystemSpaceAudioController | null => {
    if (stopped || !enabled) return null;
    if (ctrl) return ctrl;
    try {
      ctrl = factory({
        seed: activeSpec?.seed,
        volume: effectiveMasterVolume(a11y),
        onCue: emitCue,
      });
    } catch {
      ctrl = null;
    }
    return ctrl;
  };

  const scratchSnapshot: {
    active: boolean;
    phase: SystemSpaceSnapshotAudioInput['phase'];
    phaseProgress: number;
    cabinPressurized: boolean;
    airDensity: number;
    dockPan: number;
    masterGain: number;
    mono: boolean;
  } = {
    active: false,
    phase: 'on-ring',
    phaseProgress: 0,
    cabinPressurized: false,
    airDensity: 1,
    dockPan: 0,
    masterGain: masterVolume(a11y),
    mono: a11y.monoAudio,
  };

  const applySync = (input: SystemSpaceAudioSyncInput): SystemSpaceAudioFrame => {
    if (stopped || !input || typeof input !== 'object') return ZERO_FRAME;
    if (input.spec) activeSpec = input.spec;

    const mode = input.mode;
    const progress = clamp01(input.phaseProgress);
    const surfAir = surfaceAirDensity(activeSpec);

    if (mode !== 'system-space') {
      firedPlasmaForReturn = false;
    }
    lastMode = mode;

    if (mode === 'on-ring') {
      if (!ctrl) {
        lastFrame = ZERO_FRAME;
        return lastFrame;
      }
      scratchSnapshot.active = false;
      scratchSnapshot.phase = 'on-ring';
      scratchSnapshot.phaseProgress = 0;
      scratchSnapshot.cabinPressurized = false;
      scratchSnapshot.airDensity = surfAir;
      scratchSnapshot.dockPan = 0;
      scratchSnapshot.masterGain = effectiveMasterVolume(a11y);
      scratchSnapshot.mono = a11y.monoAudio;
      try {
        lastFrame = ctrl.updateSnapshot(scratchSnapshot);
      } catch {
        lastFrame = ZERO_FRAME;
      }
      return lastFrame;
    }

    const activeCtrl = ensureController();
    if (!activeCtrl) {
      lastFrame = ZERO_FRAME;
      return lastFrame;
    }
    started = true;

    scratchSnapshot.active = true;
    scratchSnapshot.dockPan = clampFinite(input.dockPan ?? 0, -1, 1, 0);
    scratchSnapshot.masterGain = effectiveMasterVolume(a11y);
    scratchSnapshot.mono = a11y.monoAudio;

    if (mode === 'rim-launch') {
      scratchSnapshot.phase = 'launching';
      scratchSnapshot.phaseProgress = progress;
      scratchSnapshot.cabinPressurized = true;
      scratchSnapshot.airDensity = Math.max(0.02, surfAir * (1 - progress));
    } else if (mode === 'whole-ring-reveal') {
      scratchSnapshot.phase = 'orbital';
      scratchSnapshot.phaseProgress = 1;
      scratchSnapshot.cabinPressurized = false;
      scratchSnapshot.airDensity = 0;
    } else {
      scratchSnapshot.phase = 'returning';
      scratchSnapshot.phaseProgress = progress;
      scratchSnapshot.cabinPressurized = true;
      const reentryAir = progress > 0.2 ? surfAir * Math.min(1, (progress - 0.2) / 0.7) : 0;
      scratchSnapshot.airDensity = reentryAir;
      if (!firedPlasmaForReturn && reentryAir > 0.12 && progress >= 0.3) {
        firedPlasmaForReturn = true;
        safeCall(() => activeCtrl.triggerEvent('plasma-entry', scratchSnapshot.dockPan, 0.9));
      }
    }

    try {
      lastFrame = activeCtrl.updateSnapshot(scratchSnapshot);
    } catch {
      lastFrame = ZERO_FRAME;
    }
    return lastFrame;
  };

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      a11y = prefs;
      if (!ctrl) return;
      const activeCtrl = ctrl;
      const vol = effectiveMasterVolume(prefs);
      safeCall(() => activeCtrl.setVolume(vol));
      if (started) {
        scratchSnapshot.masterGain = vol;
        scratchSnapshot.mono = prefs.monoAudio;
        try {
          lastFrame = activeCtrl.updateSnapshot(scratchSnapshot);
        } catch {
          lastFrame = ZERO_FRAME;
        }
      }
    },
    { doc, storage: opts.storage },
  );
  const muteSub = subscribeAudioMutePreference(
    () => {
      if (!ctrl) return;
      const activeCtrl = ctrl;
      const vol = effectiveMasterVolume(a11y);
      safeCall(() => activeCtrl.setVolume(vol));
      if (started) {
        scratchSnapshot.masterGain = vol;
        try {
          lastFrame = activeCtrl.updateSnapshot(scratchSnapshot);
        } catch {
          lastFrame = ZERO_FRAME;
        }
      }
    },
    { doc, storage: opts.storage },
  );

  const gestureUnlock = unlockAudioContextOnGesture(
    () => {
      if (stopped) return true;
      unlocked = true;
      const c = ensureController();
      if (c) safeCall(() => c.unlock());
    },
    { target: win },
  );

  return {
    unlocked: () => unlocked,
    lastFrame: () => lastFrame,
    unlock(): void {
      gestureUnlock.trigger();
    },
    sync: applySync,
    triggerLaunch(pan = 0, intensity = 1): void {
      const c = ensureController();
      if (!c) return;
      started = true;
      safeCall(() =>
        c.triggerEvent('rim-launch', clampFinite(pan, -1, 1, 0), clampFinite(intensity, 0, 1.5, 1)),
      );
    },
    triggerDockSeal(pan = 0, intensity = 0.9): void {
      const c = ctrl;
      if (!c) return;
      safeCall(() =>
        c.triggerEvent(
          'dock-seal',
          clampFinite(pan, -1, 1, 0),
          clampFinite(intensity, 0, 1.5, 0.9),
        ),
      );
    },
    triggerGateJump(method: 'gate' | 'jump-drive', pan = 0): void {
      const c = ensureController();
      if (!c) return;
      started = true;
      safeCall(() =>
        c.triggerEvent('gate-jump', clampFinite(pan, -1, 1, 0), method === 'gate' ? 1 : 0.8),
      );
    },
    onRingSwap(nextSpec: RingSpec): void {
      if (!nextSpec || typeof nextSpec !== 'object') return;
      activeSpec = nextSpec;
      firedPlasmaForReturn = false;
      lastMode = 'on-ring';
      const activeCtrl = ctrl;
      if (!activeCtrl) return;
      safeCall(() => activeCtrl.setSeed(nextSpec.seed));
      if (lastMode === 'on-ring') {
        scratchSnapshot.active = false;
        scratchSnapshot.phase = 'on-ring';
        try {
          lastFrame = activeCtrl.updateSnapshot(scratchSnapshot);
        } catch {
          lastFrame = ZERO_FRAME;
        }
      }
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      gestureUnlock.dispose();
      safeCall(() => a11ySub.stop());
      safeCall(() => muteSub.stop());
      const activeCtrl = ctrl;
      ctrl = null;
      safeCall(() => activeCtrl?.dispose());
    },
  };
}
