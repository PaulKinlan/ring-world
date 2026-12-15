// Lazy gesture-gated AudioWorklet & WCAG directional caption bridge for `?flags=transit`
// (consumes `@arcward/audio` `audio-transit` #1607 inside `apps/web/src/transit/boot.ts`).
// Zero AudioContext/AudioWorkletNode allocations on bare `/` or while dormant above ground,
// smooth vacuum attenuation at orbital rim altitude, live `arcward.a11y.v1` sync, and clean disposal.
import {
  airDensityScale,
  DEFAULT_AIR_THICKNESS_M,
  type StartTransitAudioOptions,
  startTransitAudio,
  TRANSIT_AUDIO_CUE_EVENT,
  type TransitAudioCueEvent,
  type TransitAudioCueKind,
  type TransitAudioHandle,
  type TransitSnapshotAudioInput,
  type TransitStationAudioKind,
} from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import type { TransitStation } from '@arcward/worldgen';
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
  runAudioPostUnlock,
  unlockAudioContextOnGesture,
} from '../audio/gesture-unlock.ts';
import type { UiTransitDirection } from './contract.ts';

export {
  type StartTransitAudioOptions,
  TRANSIT_AUDIO_CUE_EVENT,
  type TransitAudioCueEvent,
  type TransitAudioCueKind,
  type TransitAudioHandle,
  type TransitSnapshotAudioInput,
  type TransitStationAudioKind,
};

export type TransitAudioCreator = (
  ctx: BaseAudioContext,
  opts: StartTransitAudioOptions,
) => TransitAudioHandle | null;

export interface CreateTransitAudioBridgeOptions {
  readonly spec?: RingSpec;
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: Pick<Storage, 'getItem'> | null;
  readonly nowMs?: () => number;
  readonly enableAudio?: boolean;
  readonly createAudioContext?: () => BaseAudioContext | null;
  readonly createAudioHandle?: TransitAudioCreator;
}

export interface TransitRideAudioSyncInput {
  readonly spec: RingSpec;
  readonly altitudeM: number;
  readonly visualSpeedMps: number;
  readonly physicalSpeedMps: number;
  readonly direction: UiTransitDirection;
  readonly isRimExpress: boolean;
  readonly nearestStation?: TransitStation;
}

export interface TransitAudioBridge {
  readonly unlocked: () => boolean;
  readonly hasHandle: () => boolean;
  unlock(): void;
  onDeparture(
    from: TransitStation,
    direction: UiTransitDirection,
    isRimExpress: boolean,
    spec?: RingSpec,
  ): void;
  syncRide(input: TransitRideAudioSyncInput): void;
  syncIdle(pos: RingPos, nearestStation?: TransitStation, spec?: RingSpec): void;
  onArrival(to: TransitStation, direction: UiTransitDirection, spec?: RingSpec): void;
  onAbort(pos: RingPos, spec?: RingSpec): void;
  onStationDiscovered(station: TransitStation): void;
  onRingSwap(nextSpec: RingSpec): void;
  stop(): void;
}

const DEFAULT_TRANSIT_VOLUME = 0.55;
const TUNNEL_ALTITUDE_THRESHOLD_M = -2.5;

export function toAudioStationKind(
  kind: TransitStation['kind'] | undefined,
): TransitStationAudioKind | undefined {
  if (kind === 'buried-undercroft') return 'undercroft-vault';
  if (kind === 'rim-terminal') return 'rim-wall-terminal';
  if (kind === 'surface-hub') return 'surface-halt';
  return undefined;
}

function directionToPan(direction: UiTransitDirection): number {
  if (direction === 'spinward') return 0.35;
  if (direction === 'antispin') return -0.35;
  return 0;
}

function directionToSnapshotString(
  direction: UiTransitDirection,
): 'spinward' | 'anti-spinward' | 'cross-ring' {
  if (direction === 'spinward') return 'spinward';
  if (direction === 'antispin') return 'anti-spinward';
  return 'cross-ring';
}

function computeSlabThicknessM(spec: RingSpec | undefined): number {
  if (!spec) return DEFAULT_AIR_THICKNESS_M;
  if (!Number.isFinite(spec.atmosphere.density) || !(spec.atmosphere.density > 0)) return 0;
  const g = Number.isFinite(spec.gravityG) ? Math.max(0.1, spec.gravityG) : 1;
  const ideal = DEFAULT_AIR_THICKNESS_M / g;
  const rimCap = Number.isFinite(spec.rimWallHeightM)
    ? Math.max(100, spec.rimWallHeightM * 0.95)
    : ideal;
  return Math.min(ideal, rimCap);
}

export function computeTransitAirDensity(spec: RingSpec | undefined, altitudeM: number): number {
  if (!spec || !Number.isFinite(spec.atmosphere?.density) || !(spec.atmosphere.density > 0)) {
    return 0;
  }
  const h = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const slabM = computeSlabThicknessM(spec);
  if (slabM <= 0) return 0;
  const density = airDensityScale(spec.atmosphere.density, h, slabM);
  if (!Number.isFinite(density)) return 0;
  return density === 0 ? 0 : density;
}

function masterVolume(prefs: AudioA11yPreferences): number {
  const gain = Number.isFinite(prefs?.effectsGain) ? prefs.effectsGain : 1;
  const clamped = Math.max(0, Math.min(2, DEFAULT_TRANSIT_VOLUME * gain));
  return clamped === 0 ? 0 : clamped;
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

function resumeContextQuietly(ctx: BaseAudioContext): void {
  const maybeResume = (ctx as { resume?: () => Promise<void> }).resume;
  if (typeof maybeResume === 'function' && !isAudioContextSettled(ctx)) {
    void Promise.resolve(maybeResume.call(ctx)).catch(() => {});
  }
}

function closeContextQuietly(ctx: BaseAudioContext): void {
  const maybeClose = (ctx as { close?: () => Promise<void> }).close;
  if (typeof maybeClose === 'function' && ctx.state !== 'closed') {
    void Promise.resolve(maybeClose.call(ctx)).catch(() => {});
  }
}

function dispatchDocEvent(doc: Document | null, type: string, detail: unknown): void {
  if (!doc || typeof CustomEvent !== 'function') return;
  try {
    doc.dispatchEvent(new CustomEvent(type, { detail }));
  } catch {
    // Isolate DOM listener throws from transit audio state transitions.
  }
}

export function createTransitAudioBridge(
  opts: CreateTransitAudioBridgeOptions = {},
): TransitAudioBridge {
  const safeOpts: CreateTransitAudioBridgeOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc =
    safeOpts.doc !== undefined ? safeOpts.doc : typeof document !== 'undefined' ? document : null;
  const win =
    safeOpts.win !== undefined ? safeOpts.win : typeof window !== 'undefined' ? window : null;
  const nowFn = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
  const enabled =
    safeOpts.enableAudio ?? (typeof window !== 'undefined' && typeof AudioContext === 'function');
  const useSharedHub =
    typeof safeOpts.createAudioContext !== 'function' &&
    typeof safeOpts.createAudioHandle !== 'function';
  const createCtxFn =
    typeof safeOpts.createAudioContext === 'function'
      ? safeOpts.createAudioContext
      : defaultCreateContext;

  let activeSpec: RingSpec | undefined = safeOpts.spec;
  let stopped = false;
  let unlocked = false;
  let firedTunnelForRide = false;
  let lastRiding = false;
  let ownedCtx: BaseAudioContext | null = null;
  let handle: TransitAudioHandle | null = null;
  let a11y: AudioA11yPreferences = readStoredAudioA11yPreferences(safeOpts.storage);

  const safeNowMs = (): number => {
    try {
      const v = nowFn();
      return typeof v === 'number' && Number.isFinite(v) ? v : 0;
    } catch {
      return 0;
    }
  };

  const emitCue = (cue: TransitAudioCueEvent): void => {
    if (stopped) return;
    dispatchDocEvent(doc, TRANSIT_AUDIO_CUE_EVENT, cue);
    dispatchDocEvent(doc, AUDIO_CAPTIONS_CUE_EVENT, {
      kind: cue.kind,
      label: cue.caption,
      direction: cue.direction,
      pan: cue.pan,
      intensity: cue.intensity,
      tsMs: safeNowMs(),
    });
  };

  // Preallocated snapshot scratch objects avoid per-frame allocations during tick().
  const scratchStation: { kind?: TransitStationAudioKind } = {};
  const scratchRide = {
    phase: 'idle' as 'idle' | 'riding',
    direction: 'cross-ring' as 'spinward' | 'anti-spinward' | 'cross-ring',
    isRimExpress: false,
    physicalSpeedMps: 0,
    visualSpeedMps: 0,
    altitudeM: 0,
  };
  const scratchSnapshot: {
    enabled: boolean;
    nearestStation: { kind?: TransitStationAudioKind } | null;
    airDensity: number;
    mono: boolean;
    ride: typeof scratchRide | null;
  } = {
    enabled: false,
    nearestStation: null,
    airDensity: 1,
    mono: a11y.monoAudio,
    ride: null,
  };

  const ensureHandle = (): TransitAudioHandle | null => {
    if (stopped || !enabled || !unlocked) return null;
    if (handle) return handle;
    const creator =
      typeof safeOpts.createAudioHandle === 'function'
        ? safeOpts.createAudioHandle
        : startTransitAudio;
    if (!ownedCtx) {
      if (useSharedHub) return null;
      try {
        ownedCtx = createCtxFn();
      } catch {
        ownedCtx = null;
      }
      if (!ownedCtx) return null;
    }
    if (ownedCtx.state === 'closed') return null;
    resumeContextQuietly(ownedCtx);
    try {
      handle = creator(ownedCtx, {
        volume: muteSub.get() ? 0 : masterVolume(a11y),
        seed: activeSpec?.seed,
        active: false,
        onCue: emitCue,
      });
    } catch {
      handle = null;
    }
    return handle;
  };

  const pushSnapshot = (h: TransitAudioHandle): void => {
    scratchSnapshot.mono = a11y.monoAudio;
    try {
      h.applySnapshot(scratchSnapshot);
    } catch {
      // Isolate worklet snapshot throws from live ride updates.
    }
  };

  const safeTriggerCue = (
    h: TransitAudioHandle,
    kind: TransitAudioCueKind,
    pan: number,
    intensity: number,
    stationKind?: TransitStationAudioKind,
  ): void => {
    try {
      h.triggerCue(kind, pan, intensity, stationKind);
    } catch {
      // Isolate cue throws from live ride transitions.
    }
  };

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      a11y = prefs;
      if (!handle) return;
      try {
        handle.setVolume(muteSub.get() ? 0 : masterVolume(prefs));
      } catch {
        // Isolate setVolume throws on closing audio contexts.
      }
      if (lastRiding) pushSnapshot(handle);
    },
    { doc, storage: safeOpts.storage },
  );
  const muteSub = subscribeAudioMutePreference(
    () => {
      if (!handle) return;
      try {
        handle.setVolume(muteSub.get() ? 0 : masterVolume(a11y));
      } catch {
        // Isolate setVolume throws on closing audio contexts.
      }
    },
    { doc, storage: safeOpts.storage },
  );

  let sharedGesture: AudioGestureUnlock | null = null;
  let gestureUnlock: AudioGestureRetryHandle | null = null;
  if (useSharedHub) {
    const shared = createAudioGestureUnlock('feature.transit', enabled, { target: win });
    sharedGesture = shared;
    shared.onUnlock(() => {
      if (stopped) return;
      unlocked = true;
      if (enabled && !ownedCtx) ownedCtx = shared.takeContext();
      if (enabled && !handle) ensureHandle();
    });
  } else {
    gestureUnlock = unlockAudioContextOnGesture(
      (ev) => {
        if (stopped) return true;
        unlocked = true;
        if (enabled && !ownedCtx) {
          try {
            ownedCtx = createCtxFn();
          } catch {
            ownedCtx = null;
          }
        }
        if (ownedCtx) resumeContextQuietly(ownedCtx);
        if (enabled && !handle) {
          runAudioPostUnlock(
            ev,
            () => {
              if (!stopped && enabled && !handle) ensureHandle();
            },
            {
              forceSync: Boolean(safeOpts.createAudioHandle),
              isDisposed: () => stopped,
            },
          );
        }
      },
      {
        target: win,
        getContext: () => ownedCtx,
      },
    );
  }

  return {
    unlocked: () => unlocked,
    hasHandle: () => handle !== null,
    unlock(): void {
      if (sharedGesture) {
        sharedGesture.trigger?.();
        unlocked = true;
      } else {
        gestureUnlock?.trigger();
      }
    },
    onDeparture(
      from: TransitStation,
      direction: UiTransitDirection,
      isRimExpress: boolean,
      spec?: RingSpec,
    ): void {
      if (stopped) return;
      if (spec) activeSpec = spec;
      firedTunnelForRide = false;
      lastRiding = true;
      const h = ensureHandle();
      if (!h) return;
      const pan = directionToPan(direction);
      const stKind = toAudioStationKind(from?.kind);
      safeTriggerCue(h, 'departure-chime', pan, 0.9, stKind);
      if (isRimExpress) {
        safeTriggerCue(h, 'rim-express', pan, 0.75, stKind);
      }
    },
    syncRide(input: TransitRideAudioSyncInput): void {
      if (stopped || !input) return;
      activeSpec = input.spec;
      lastRiding = true;
      const h = ensureHandle();
      if (!h) return;
      const altM = Number.isFinite(input.altitudeM) ? input.altitudeM : 0;
      const airDensity = computeTransitAirDensity(input.spec, altM);
      if (!firedTunnelForRide && altM <= TUNNEL_ALTITUDE_THRESHOLD_M && airDensity > 0.005) {
        firedTunnelForRide = true;
        safeTriggerCue(
          h,
          'tunnel-entry',
          directionToPan(input.direction),
          0.85,
          toAudioStationKind(input.nearestStation?.kind),
        );
      }
      const stKind = toAudioStationKind(input.nearestStation?.kind);
      scratchStation.kind = stKind;
      scratchRide.phase = 'riding';
      scratchRide.direction = directionToSnapshotString(input.direction);
      scratchRide.isRimExpress = Boolean(input.isRimExpress);
      scratchRide.physicalSpeedMps = Number.isFinite(input.physicalSpeedMps)
        ? input.physicalSpeedMps
        : 0;
      scratchRide.visualSpeedMps = Number.isFinite(input.visualSpeedMps) ? input.visualSpeedMps : 0;
      scratchRide.altitudeM = altM;

      scratchSnapshot.enabled = true;
      scratchSnapshot.nearestStation = stKind ? scratchStation : null;
      scratchSnapshot.airDensity = airDensity;
      scratchSnapshot.ride = scratchRide;
      pushSnapshot(h);
    },
    syncIdle(pos: RingPos, nearestStation?: TransitStation, spec?: RingSpec): void {
      if (stopped) return;
      if (spec) activeSpec = spec;
      lastRiding = false;
      const h = handle;
      if (!h) return;
      const stKind = toAudioStationKind(nearestStation?.kind);
      scratchStation.kind = stKind;
      scratchRide.phase = 'idle';
      scratchSnapshot.enabled = false;
      scratchSnapshot.nearestStation = stKind ? scratchStation : null;
      scratchSnapshot.airDensity = computeTransitAirDensity(activeSpec, pos?.h ?? 0);
      scratchSnapshot.ride = null;
      pushSnapshot(h);
    },
    onArrival(to: TransitStation, direction: UiTransitDirection, spec?: RingSpec): void {
      if (stopped) return;
      if (spec) activeSpec = spec;
      firedTunnelForRide = false;
      lastRiding = false;
      const h = handle;
      if (!h) return;
      scratchSnapshot.enabled = false;
      scratchSnapshot.airDensity = computeTransitAirDensity(activeSpec, to?.surfacePos?.h ?? 0);
      scratchSnapshot.ride = null;
      pushSnapshot(h);
      safeTriggerCue(
        h,
        'arrival-chime',
        directionToPan(direction),
        0.95,
        toAudioStationKind(to?.kind),
      );
    },
    onAbort(pos: RingPos, spec?: RingSpec): void {
      if (stopped) return;
      if (spec) activeSpec = spec;
      firedTunnelForRide = false;
      lastRiding = false;
      const h = handle;
      if (!h) return;
      scratchSnapshot.enabled = false;
      scratchSnapshot.airDensity = computeTransitAirDensity(activeSpec, pos?.h ?? 0);
      scratchSnapshot.ride = null;
      pushSnapshot(h);
    },
    onStationDiscovered(station: TransitStation): void {
      if (stopped) return;
      const h = ensureHandle();
      if (!h) return;
      safeTriggerCue(h, 'station-beacon', 0, 0.6, toAudioStationKind(station?.kind));
    },
    onRingSwap(nextSpec: RingSpec): void {
      if (stopped) return;
      activeSpec = nextSpec;
      firedTunnelForRide = false;
      lastRiding = false;
      const h = handle;
      if (!h) return;
      scratchSnapshot.enabled = false;
      scratchSnapshot.nearestStation = null;
      scratchSnapshot.airDensity = computeTransitAirDensity(nextSpec, 0);
      scratchSnapshot.ride = null;
      pushSnapshot(h);
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      lastRiding = false;
      gestureUnlock?.dispose();
      try {
        a11ySub.stop();
        muteSub.stop();
      } catch {
        // Ignore teardown errors.
      }
      const activeHandle = handle;
      handle = null;
      try {
        activeHandle?.stop();
      } catch {
        // Ignore teardown errors.
      }
      const ctxToClose = ownedCtx;
      ownedCtx = null;
      if (ctxToClose) {
        if (sharedGesture) releaseUnlockedAudioContext(ctxToClose as AudioContext, sharedGesture);
        else closeContextQuietly(ctxToClose);
      }
      sharedGesture?.dispose();
    },
  };
}
