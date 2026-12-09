// Lazy gesture-gated AudioWorklet & WCAG directional caption bridge for `?flags=building`
// (docs/tasks/audio-building.md, docs/design/25-audio.md, docs/design/30-accessibility.md).
import {
  type BuildingAudioCueEvent,
  type BuildingAudioHandle,
  type BuildingAudioParams,
  type BuildingPartAudioKind,
  emptyBuildingAudioParams,
  formatBuildingCue,
  type StartBuildingAudioOptions,
  startBuildingAudio,
} from '@arcward/audio';
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  type A11yPreferences,
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  type AudioCaptionCue,
  loadA11yPreferences,
} from '@arcward/ui';
import {
  BUILDING_AUDIO_CUE_EVENT,
  type BuildingPartRecord,
  type EnclosedShelterStatus,
} from './types.ts';

const DEFAULT_BUILDING_VOLUME = 0.55;
const VACUUM_DENSITY_CUTOFF = 0.005;
const BEACON_WARMTH_RANGE_M = 24;
const DEFAULT_ALTITUDE_NORM_M = 8_000;

export type BuildingAudioCreator = (
  spec: RingSpec,
  opts: StartBuildingAudioOptions,
) => BuildingAudioHandle | null;

export interface CreateBuildingAudioControllerOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly enableAudio?: boolean;
  readonly createAudio?: BuildingAudioCreator;
  readonly storage?: Pick<Storage, 'getItem'> | null;
}

export interface BuildingAudioBridge {
  readonly isStarted: () => boolean;
  unlock(): void;
  onRingSwap(spec: RingSpec | undefined): void;
  sync(
    parts: readonly BuildingPartRecord[],
    shelter: EnclosedShelterStatus,
    spec: RingSpec | undefined,
    viewPos: RingPos | undefined,
  ): BuildingAudioParams;
  onPlace(
    kind: BuildingPartAudioKind,
    partPos: RingPos,
    shelter: EnclosedShelterStatus,
    spec: RingSpec,
    viewPos: RingPos | undefined,
    yawRad: number,
  ): void;
  onRemove(
    kind: BuildingPartAudioKind,
    partPos: RingPos,
    shelter: EnclosedShelterStatus,
    spec: RingSpec,
    viewPos: RingPos | undefined,
    yawRad: number,
  ): void;
  stop(): void;
}

function clamp01(v: number): number {
  if (!(v > 0)) return 0;
  return Math.min(v, 1);
}

function clampFinite(v: number, lo: number, hi: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v;
}

function dispatchDocEvent(
  doc: Pick<Document, 'dispatchEvent'>,
  type: string,
  detail: unknown,
): void {
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(type, { detail }));
    } else {
      doc.dispatchEvent({ type, detail } as unknown as Event);
    }
  } catch {
    // Isolate DOM listener faults from audio/sim callbacks.
  }
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate audio handle/context/listener faults.
  }
}

/**
 * Computes viewer-relative stereo pan in `[-1, 1]` from a part's ring coordinates and camera yaw.
 * Matches `@arcward/audio` `computeRimWallPan` polarity (`+u` sits right when facing `+s`).
 */
export function computeBuildingPartPan(
  partPos: RingPos,
  viewPos: RingPos | undefined,
  yawRad: number,
  circumferenceM: number,
): number {
  if (
    !partPos ||
    !viewPos ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(partPos.ts0) ||
    !Number.isFinite(partPos.s) ||
    !Number.isFinite(partPos.u) ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u)
  ) {
    return 0;
  }
  const ds = deltaPosS(viewPos, partPos, circumferenceM);
  const du = partPos.u - viewPos.u;
  const dist = Math.hypot(ds, du);
  if (!Number.isFinite(dist) || dist < 0.05) return 0;
  const safeYaw = Number.isFinite(yawRad) ? yawRad : 0;
  const rightProj = Math.cos(safeYaw) * du - Math.sin(safeYaw) * ds;
  const pan = clampFinite(rightProj / Math.max(2, dist), -1, 1, 0);
  return Object.is(pan, -0) ? 0 : pan;
}

/** Derives smooth building acoustics (`windStrength`, `shelterEnclosure`, `beaconWarmth`, `airDensity`, `mono`). */
export function computeBuildingAcoustics(
  parts: readonly BuildingPartRecord[],
  shelter: EnclosedShelterStatus,
  spec: RingSpec | undefined,
  viewPos: RingPos | undefined,
  mono: boolean,
  out: BuildingAudioParams = emptyBuildingAudioParams(),
): BuildingAudioParams {
  const target = out && typeof out === 'object' ? out : emptyBuildingAudioParams();
  const safeParts = Array.isArray(parts) ? parts : [];
  const safeShelter = shelter && typeof shelter === 'object' ? shelter : null;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity = clampFinite(rawDensity ?? 1, 0, 1.5, 1);
  const rawCirc = spec?.circumferenceM;
  const circumferenceM =
    typeof rawCirc === 'number' && Number.isFinite(rawCirc) && rawCirc > 0 ? rawCirc : 1;

  let shelterEnclosure = 0;
  if (safeShelter?.sheltered) {
    shelterEnclosure = 1;
  } else if (safeParts.length > 0 && safeShelter) {
    const walls = Number.isFinite(safeShelter.wallCount) ? Math.max(0, safeShelter.wallCount) : 0;
    const roofs = Number.isFinite(safeShelter.roofCount) ? Math.max(0, safeShelter.roofCount) : 0;
    shelterEnclosure = clamp01(Math.min(0.7, walls * 0.18 + roofs * 0.25));
  }

  let windStrength = 0;
  if (airDensity > VACUUM_DENSITY_CUTOFF) {
    const h = viewPos && Number.isFinite(viewPos.h) ? Math.max(0, viewPos.h) : 0;
    const altScale = 0.32 + Math.min(0.55, h / DEFAULT_ALTITUDE_NORM_M);
    windStrength = clamp01(altScale * Math.min(1, airDensity));
  }

  let beaconWarmth = 0;
  for (let i = 0; i < safeParts.length; i++) {
    const p = safeParts[i];
    if (p?.kind !== 'shelter-beacon' || !p.pos) continue;
    if (!viewPos) {
      beaconWarmth = 0.65;
      break;
    }
    const ds = deltaPosS(viewPos, p.pos, circumferenceM);
    const du = p.pos.u - viewPos.u;
    const dh = p.pos.h - viewPos.h;
    const d = Math.hypot(ds, du, dh);
    if (!Number.isFinite(d)) continue;
    const warmth = clamp01(1 - d / BEACON_WARMTH_RANGE_M);
    if (warmth > beaconWarmth) beaconWarmth = warmth;
  }

  target.windStrength = windStrength;
  target.shelterEnclosure = shelterEnclosure;
  target.beaconWarmth = beaconWarmth;
  target.airDensity = airDensity;
  target.mono = Boolean(mono);
  return target;
}

function toAudioCaptionCue(cue: BuildingAudioCueEvent): AudioCaptionCue {
  return {
    kind:
      cue.enclosed && cue.action === 'place'
        ? 'building-shelter-enclosed'
        : cue.action === 'place'
          ? 'building-place'
          : 'building-remove',
    label: cue.caption,
    direction: cue.pan < -0.2 ? 'left' : cue.pan > 0.2 ? 'right' : 'center',
    pan: cue.pan,
    intensity: cue.action === 'place' ? 0.85 : 0.7,
  };
}

function readInitialA11y(
  win: Window | undefined,
  storage: Pick<Storage, 'getItem'> | null | undefined,
): Pick<A11yPreferences, 'monoAudio' | 'effectsGain'> {
  let target = storage;
  if (target === undefined) {
    try {
      target = win?.localStorage ?? null;
    } catch {
      target = null;
    }
  }
  const prefs = loadA11yPreferences(target);
  return { monoAudio: prefs.monoAudio, effectsGain: prefs.effectsGain };
}

/** Creates the lazy, gesture-gated building audio & WCAG caption bridge. */
export function createBuildingAudioBridge(
  opts: CreateBuildingAudioControllerOptions = {},
): BuildingAudioBridge {
  const safeOpts: CreateBuildingAudioControllerOptions =
    opts && typeof opts === 'object' ? opts : {};
  const { doc, win } = safeOpts;
  const enableAudio = safeOpts.enableAudio ?? true;

  let stopped = false;
  let gestureUnlocked = false;
  let resumeAfterSwap = false;
  let hasParts = false;
  let activeSpec: RingSpec | undefined;
  let audioStarted = false;
  let ownedCtx: AudioContext | null = null;
  let handle: BuildingAudioHandle | null = null;

  const initialA11y = readInitialA11y(win, safeOpts.storage);
  let monoAudio = initialA11y.monoAudio;
  let effectsGain = clamp01(initialA11y.effectsGain);
  const currentParams = emptyBuildingAudioParams();
  currentParams.mono = monoAudio;

  function volumeNow(): number {
    return DEFAULT_BUILDING_VOLUME * effectsGain;
  }

  function emitCueEvents(cue: BuildingAudioCueEvent): void {
    if (stopped || !doc) return;
    dispatchDocEvent(doc, BUILDING_AUDIO_CUE_EVENT, cue);
    dispatchDocEvent(doc, AUDIO_SOUNDSCAPE_CUE_EVENT, toAudioCaptionCue(cue));
  }

  function teardownAudio(): void {
    if (handle) {
      const h = handle;
      handle = null;
      safeCall(() => h.stop());
    }
    if (ownedCtx) {
      const ctx = ownedCtx;
      ownedCtx = null;
      safeCall(() => {
        void Promise.resolve(ctx.close()).catch(() => {});
      });
    }
    audioStarted = false;
  }

  function ensureStarted(): BuildingAudioHandle | null {
    if (stopped || !enableAudio || !gestureUnlocked || !activeSpec) return null;
    if (audioStarted) {
      if (ownedCtx?.state === 'suspended') {
        const ctx = ownedCtx;
        safeCall(() => {
          void Promise.resolve(ctx.resume()).catch(() => {});
        });
      }
      return handle;
    }
    audioStarted = true;
    const startOpts: StartBuildingAudioOptions = {
      seed: activeSpec.seed,
      volume: volumeNow(),
      active: hasParts || currentParams.shelterEnclosure > 0 || currentParams.beaconWarmth > 0,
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

    const AudioCtxCtor =
      typeof AudioContext !== 'undefined'
        ? AudioContext
        : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxCtor) {
      audioStarted = false;
      return null;
    }
    try {
      const ac = new AudioCtxCtor();
      ownedCtx = ac;
      const created = startBuildingAudio(ac, startOpts);
      handle = created;
      void Promise.resolve(created.ready).catch(() => {
        if (handle === created) teardownAudio();
      });
      if (ac.state === 'suspended') {
        safeCall(() => {
          void Promise.resolve(ac.resume()).catch(() => {});
        });
      }
      return created;
    } catch {
      teardownAudio();
      return null;
    }
  }

  const onUserGesture = (): void => {
    if (stopped) return;
    gestureUnlocked = true;
    ensureStarted();
  };

  const onA11yChange = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<A11yPreferences>>)?.detail;
    if (!detail || typeof detail !== 'object') return;
    if (typeof detail.monoAudio === 'boolean') {
      monoAudio = detail.monoAudio;
      currentParams.mono = monoAudio;
      safeCall(() => handle?.setParams({ mono: monoAudio }));
    }
    if (typeof detail.effectsGain === 'number' && Number.isFinite(detail.effectsGain)) {
      effectsGain = clamp01(detail.effectsGain);
      safeCall(() => handle?.setVolume(volumeNow()));
    }
  };

  const gestureTarget = win ?? doc;
  safeCall(() =>
    gestureTarget?.addEventListener('pointerdown', onUserGesture, { capture: true, passive: true }),
  );
  safeCall(() =>
    gestureTarget?.addEventListener('keydown', onUserGesture, { capture: true, passive: true }),
  );
  safeCall(() => doc?.addEventListener(A11Y_SETTINGS_CHANGE_EVENT, onA11yChange as EventListener));

  return {
    isStarted: () => audioStarted && handle !== null,
    unlock() {
      onUserGesture();
    },
    onRingSwap(spec) {
      activeSpec = spec;
      if (audioStarted) {
        resumeAfterSwap = true;
        teardownAudio();
      } else {
        resumeAfterSwap = false;
      }
    },
    sync(parts, shelter, spec, viewPos) {
      activeSpec = spec;
      const safeParts = Array.isArray(parts) ? parts : [];
      hasParts = safeParts.length > 0;
      computeBuildingAcoustics(safeParts, shelter, spec, viewPos, monoAudio, currentParams);
      if (resumeAfterSwap && spec && gestureUnlocked && !audioStarted) {
        resumeAfterSwap = false;
        ensureStarted();
      }
      if (handle) {
        const h = handle;
        if (hasParts && !h.active) {
          safeCall(() => h.setActive(true));
          safeCall(() => h.setVolume(volumeNow()));
        }
        safeCall(() => h.setParams(currentParams));
      }
      return currentParams;
    },
    onPlace(kind, partPos, shelter, spec, viewPos, yawRad) {
      if (stopped) return;
      const sheltered = Boolean(shelter?.sheltered);
      const pan = computeBuildingPartPan(partPos, viewPos, yawRad, spec?.circumferenceM ?? 1);
      if (handle) {
        const h = handle;
        safeCall(() => h.triggerPlacement(kind, pan, sheltered));
        return;
      }
      emitCueEvents(formatBuildingCue(kind, 'place', pan, sheltered));
    },
    onRemove(kind, partPos, _shelter, spec, viewPos, yawRad) {
      if (stopped) return;
      const pan = computeBuildingPartPan(partPos, viewPos, yawRad, spec?.circumferenceM ?? 1);
      if (handle) {
        const h = handle;
        safeCall(() => h.triggerRemoval(kind, pan));
        return;
      }
      emitCueEvents(formatBuildingCue(kind, 'remove', pan, false));
    },
    stop() {
      if (stopped) return;
      stopped = true;
      safeCall(() => gestureTarget?.removeEventListener('pointerdown', onUserGesture, true));
      safeCall(() => gestureTarget?.removeEventListener('keydown', onUserGesture, true));
      safeCall(() =>
        doc?.removeEventListener(A11Y_SETTINGS_CHANGE_EVENT, onA11yChange as EventListener),
      );
      teardownAudio();
    },
  };
}
