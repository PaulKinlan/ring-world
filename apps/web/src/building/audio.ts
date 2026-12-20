// Lazy gesture-gated AudioWorklet & WCAG directional caption bridge for `?flags=building`
// (docs/tasks/audio-building.md, docs/design/25-audio.md, docs/design/30-accessibility.md).
import {
  type BuildingAudioCueEvent,
  type BuildingAudioHandle,
  type BuildingAudioParams,
  type BuildingPartAudioKind,
  emptyBuildingAudioParams,
  formatBuildingCue,
  isBuildingPartAudioKind,
  type StartBuildingAudioOptions,
  startBuildingAudio,
} from '@arcward/audio';
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import type { AudioCaptionCue } from '@arcward/ui';
import {
  AUDIO_CAPTIONS_CUE_EVENT,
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
    // Ignore host DOM listener exceptions cleanly.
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
    typeof partPos !== 'object' ||
    !viewPos ||
    typeof viewPos !== 'object' ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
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
  const safeParts = Array.isArray(parts) ? parts : [];
  const rawDensity = spec?.atmosphere?.density;
  const airDensity = clampFinite(rawDensity ?? 1, 0, 1.5, 1);
  const circumferenceM = spec?.circumferenceM ?? 1;

  const sheltered = shelter?.sheltered === true;
  const safeWalls =
    typeof shelter?.wallCount === 'number' && Number.isFinite(shelter.wallCount)
      ? Math.max(0, shelter.wallCount)
      : 0;
  const safeRoofs =
    typeof shelter?.roofCount === 'number' && Number.isFinite(shelter.roofCount)
      ? Math.max(0, shelter.roofCount)
      : 0;

  let shelterEnclosure = 0;
  if (sheltered) {
    shelterEnclosure = 1;
  } else if (safeParts.length > 0) {
    shelterEnclosure = clamp01(Math.min(0.7, safeWalls * 0.18 + safeRoofs * 0.25));
  }

  let windStrength = 0;
  if (airDensity > VACUUM_DENSITY_CUTOFF) {
    const h = viewPos && Number.isFinite(viewPos.h) ? Math.max(0, viewPos.h) : 0;
    const altScale = 0.32 + Math.min(0.55, h / DEFAULT_ALTITUDE_NORM_M);
    windStrength = clamp01(altScale * Math.min(1, airDensity));
  }

  let beaconWarmth = 0;
  if (Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const validView =
      viewPos !== undefined &&
      viewPos !== null &&
      typeof viewPos === 'object' &&
      Number.isFinite(viewPos.ts0) &&
      Number.isFinite(viewPos.s) &&
      Number.isFinite(viewPos.u) &&
      Number.isFinite(viewPos.h);
    for (let i = 0; i < safeParts.length; i++) {
      const p = safeParts[i];
      if (p?.kind !== 'shelter-beacon') continue;
      if (!validView || !viewPos) {
        beaconWarmth = 0.65;
        break;
      }
      if (
        !p.pos ||
        typeof p.pos !== 'object' ||
        !Number.isFinite(p.pos.ts0) ||
        !Number.isFinite(p.pos.s) ||
        !Number.isFinite(p.pos.u) ||
        !Number.isFinite(p.pos.h)
      ) {
        continue;
      }
      const ds = deltaPosS(viewPos, p.pos, circumferenceM);
      const du = p.pos.u - viewPos.u;
      const dh = p.pos.h - viewPos.h;
      const d = Math.hypot(ds, du, dh);
      if (!Number.isFinite(d)) continue;
      const warmth = clamp01(1 - d / BEACON_WARMTH_RANGE_M);
      if (warmth > beaconWarmth) beaconWarmth = warmth;
    }
  }

  out.windStrength = windStrength;
  out.shelterEnclosure = shelterEnclosure;
  out.beaconWarmth = beaconWarmth;
  out.airDensity = airDensity;
  out.mono = Boolean(mono);
  return out;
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

function resolveA11yStorage(
  win: Window | undefined,
  storage: Pick<Storage, 'getItem'> | null | undefined,
): Pick<Storage, 'getItem'> | null {
  if (storage !== undefined) return storage;
  try {
    return win?.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Creates the lazy, gesture-gated building audio & WCAG caption bridge. */
export function createBuildingAudioBridge(
  opts: CreateBuildingAudioControllerOptions = {},
): BuildingAudioBridge {
  const { doc, win } = opts;
  const enableAudio = opts.enableAudio ?? true;

  let stopped = false;
  let gestureUnlocked = false;
  let resumeAfterSwap = false;
  let hasParts = false;
  let activeSpec: RingSpec | undefined;
  let audioStarted = false;
  let ownedCtx: AudioContext | null = null;
  let handle: BuildingAudioHandle | null = null;

  let monoAudio = false;
  let effectsGain = 1;
  const currentParams = emptyBuildingAudioParams();

  const applyA11yPrefs = (prefs: {
    readonly monoAudio: boolean;
    readonly effectsGain: number;
  }): void => {
    monoAudio = prefs.monoAudio;
    effectsGain = clamp01(prefs.effectsGain);
    currentParams.mono = monoAudio;
    if (!handle) return;
    try {
      handle.setParams({ mono: monoAudio });
      handle.setVolume(volumeNow());
    } catch {
      // Ignore transient AudioWorklet port errors cleanly.
    }
  };

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      if (stopped) return;
      applyA11yPrefs(prefs);
    },
    { doc, storage: resolveA11yStorage(win, opts.storage) },
  );
  const muteSub = subscribeAudioMutePreference(
    () => {
      if (stopped || !handle) return;
      try {
        handle.setVolume(volumeNow());
      } catch {
        // Ignore transient AudioWorklet port errors cleanly.
      }
    },
    { doc, storage: resolveA11yStorage(win, opts.storage) },
  );
  {
    const initial = a11ySub.get();
    monoAudio = initial.monoAudio;
    effectsGain = clamp01(initial.effectsGain);
    currentParams.mono = monoAudio;
  }

  function volumeNow(): number {
    return muteSub.get() ? 0 : DEFAULT_BUILDING_VOLUME * effectsGain;
  }

  function emitCueEvents(cue: BuildingAudioCueEvent): void {
    if (stopped || !doc) return;
    dispatchDocEvent(doc, BUILDING_AUDIO_CUE_EVENT, cue);
    dispatchDocEvent(doc, AUDIO_CAPTIONS_CUE_EVENT, toAudioCaptionCue(cue));
  }

  function teardownAudio(releaseContext = true): void {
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
  }

  function ensureStarted(): BuildingAudioHandle | null {
    if (stopped || !enableAudio || !gestureUnlocked || !activeSpec) return null;
    if (audioStarted) {
      if (ownedCtx && !isAudioContextSettled(ownedCtx)) {
        void ownedCtx.resume().catch(() => {});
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

    if (opts.createAudio) {
      try {
        handle = opts.createAudio(activeSpec, startOpts);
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
      const created = startBuildingAudio(ac, startOpts);
      handle = created;
      void created.ready.catch(() => {
        if (handle === created) teardownAudio(false);
      });
      return handle;
    } catch {
      teardownAudio(false);
      return null;
    }
  }

  const gestureTarget = win ?? doc;
  let sharedGesture: AudioGestureUnlock | null = null;
  let gestureUnlock: AudioGestureRetryHandle | null = null;
  if (opts.createAudio) {
    gestureUnlock = unlockAudioContextOnGesture(
      () => {
        if (stopped) return;
        gestureUnlocked = true;
        ensureStarted();
      },
      {
        target: gestureTarget,
        capture: true,
        getContext: () => ownedCtx,
        isSettled: () => !resumeAfterSwap && audioStarted && isAudioContextSettled(ownedCtx),
      },
    );
  } else {
    const shared = createAudioGestureUnlock('feature.building', enableAudio, {
      target: gestureTarget,
    });
    sharedGesture = shared;
    shared.onUnlock(() => {
      if (stopped) return;
      gestureUnlocked = true;
      if (!ownedCtx) ownedCtx = shared.takeContext();
      ensureStarted();
    });
  }

  return {
    isStarted: () => audioStarted && handle !== null,
    unlock() {
      if (sharedGesture) {
        sharedGesture.trigger?.();
        gestureUnlocked = true;
      } else {
        gestureUnlock?.trigger();
      }
    },
    onRingSwap(spec) {
      if (stopped) return;
      activeSpec = spec;
      if (audioStarted) {
        resumeAfterSwap = true;
        teardownAudio(false);
      } else {
        resumeAfterSwap = false;
      }
    },
    sync(parts, shelter, spec, viewPos) {
      if (stopped) return currentParams;
      activeSpec = spec;
      const safeParts = Array.isArray(parts) ? parts : [];
      hasParts = safeParts.length > 0;
      computeBuildingAcoustics(safeParts, shelter, spec, viewPos, monoAudio, currentParams);
      if (resumeAfterSwap && spec && gestureUnlocked && !audioStarted) {
        resumeAfterSwap = false;
        ensureStarted();
      }
      if (handle) {
        try {
          if (hasParts && !handle.active) {
            handle.setActive(true);
            handle.setVolume(volumeNow());
          }
          handle.setParams(currentParams);
        } catch {
          // Ignore transient AudioWorklet sync failures.
        }
      }
      return currentParams;
    },
    onPlace(kind, partPos, shelter, spec, viewPos, yawRad) {
      if (stopped || !spec || !isBuildingPartAudioKind(kind)) return;
      const pan = computeBuildingPartPan(partPos, viewPos, yawRad, spec.circumferenceM);
      if (handle) {
        try {
          handle.triggerPlacement(kind, pan, shelter.sheltered);
          return;
        } catch {
          // Fall back to caption emission when audio handle fails.
        }
      }
      emitCueEvents(formatBuildingCue(kind, 'place', pan, shelter.sheltered));
    },
    onRemove(kind, partPos, _shelter, spec, viewPos, yawRad) {
      if (stopped || !spec || !isBuildingPartAudioKind(kind)) return;
      const pan = computeBuildingPartPan(partPos, viewPos, yawRad, spec.circumferenceM);
      if (handle) {
        try {
          handle.triggerRemoval(kind, pan);
          return;
        } catch {
          // Fall back to caption emission when audio handle fails.
        }
      }
      emitCueEvents(formatBuildingCue(kind, 'remove', pan, false));
    },
    stop() {
      if (stopped) return;
      stopped = true;
      resumeAfterSwap = false;
      hasParts = false;
      a11ySub.stop();
      muteSub.stop();
      teardownAudio(true);
      gestureUnlock?.dispose();
      sharedGesture?.dispose();
    },
  };
}
