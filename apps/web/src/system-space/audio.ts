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
} from '../audio/a11y-bridge.ts';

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

function dispatchDocEvent(
  doc: Pick<Document, 'dispatchEvent'>,
  type: string,
  detail: unknown,
): void {
  if (typeof CustomEvent === 'function') {
    doc.dispatchEvent(new CustomEvent(type, { detail }));
  } else {
    doc.dispatchEvent({ type, detail } as unknown as Event);
  }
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

  const ensureController = (): SystemSpaceAudioController | null => {
    if (stopped || !enabled) return null;
    if (ctrl) return ctrl;
    ctrl = factory({
      seed: activeSpec?.seed,
      volume: masterVolume(a11y),
      onCue: emitCue,
    });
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
    if (stopped) return ZERO_FRAME;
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
      scratchSnapshot.masterGain = masterVolume(a11y);
      scratchSnapshot.mono = a11y.monoAudio;
      lastFrame = ctrl.updateSnapshot(scratchSnapshot);
      return lastFrame;
    }

    const activeCtrl = ensureController();
    if (!activeCtrl) {
      lastFrame = ZERO_FRAME;
      return lastFrame;
    }
    started = true;

    scratchSnapshot.active = true;
    scratchSnapshot.dockPan = input.dockPan ?? 0;
    scratchSnapshot.masterGain = masterVolume(a11y);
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
        activeCtrl.triggerEvent('plasma-entry', scratchSnapshot.dockPan, 0.9);
      }
    }

    lastFrame = activeCtrl.updateSnapshot(scratchSnapshot);
    return lastFrame;
  };

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      a11y = prefs;
      if (!ctrl) return;
      ctrl.setVolume(masterVolume(prefs));
      if (started) {
        scratchSnapshot.masterGain = masterVolume(prefs);
        scratchSnapshot.mono = prefs.monoAudio;
        lastFrame = ctrl.updateSnapshot(scratchSnapshot);
      }
    },
    { doc, storage: opts.storage },
  );

  const onGesture = (): void => {
    if (stopped) return;
    unlocked = true;
    win?.removeEventListener('pointerdown', onGesture);
    win?.removeEventListener('keydown', onGesture);
    ensureController()?.unlock();
  };

  win?.addEventListener('pointerdown', onGesture, { passive: true });
  win?.addEventListener('keydown', onGesture, { passive: true });

  return {
    unlocked: () => unlocked,
    lastFrame: () => lastFrame,
    unlock(): void {
      onGesture();
    },
    sync: applySync,
    triggerLaunch(pan = 0, intensity = 1): void {
      const c = ensureController();
      if (!c) return;
      started = true;
      c.triggerEvent('rim-launch', pan, intensity);
    },
    triggerDockSeal(pan = 0, intensity = 0.9): void {
      const c = ctrl;
      if (!c) return;
      c.triggerEvent('dock-seal', pan, intensity);
    },
    triggerGateJump(method: 'gate' | 'jump-drive', pan = 0): void {
      const c = ensureController();
      if (!c) return;
      started = true;
      c.triggerEvent('gate-jump', pan, method === 'gate' ? 1 : 0.8);
    },
    onRingSwap(nextSpec: RingSpec): void {
      activeSpec = nextSpec;
      firedPlasmaForReturn = false;
      lastMode = 'on-ring';
      ctrl?.setSeed(nextSpec.seed);
      if (ctrl && lastMode === 'on-ring') {
        scratchSnapshot.active = false;
        scratchSnapshot.phase = 'on-ring';
        lastFrame = ctrl.updateSnapshot(scratchSnapshot);
      }
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      win?.removeEventListener('pointerdown', onGesture);
      win?.removeEventListener('keydown', onGesture);
      a11ySub.stop();
      const activeCtrl = ctrl;
      ctrl = null;
      activeCtrl?.dispose();
    },
  };
}
