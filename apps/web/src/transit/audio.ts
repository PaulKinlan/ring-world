// Lazy gesture-gated AudioWorklet & WCAG directional caption bridge for `?flags=transit`
// (feeds `@arcward/audio` `audio-transit` #1607 once merged into `apps/web/src/transit/boot.ts`).
// Zero AudioContext/AudioWorkletNode allocations on bare `/` or while dormant above ground,
// smooth vacuum attenuation at orbital rim altitude, live `arcward.a11y.v1` sync, and clean disposal.
import { airDensityScale, DEFAULT_AIR_THICKNESS_M } from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import type { TransitStation } from '@arcward/worldgen';
import {
  AUDIO_CAPTIONS_CUE_EVENT,
  type AudioA11yPreferences,
  readStoredAudioA11yPreferences,
  subscribeAudioA11yPreferences,
} from '../audio/a11y-bridge.ts';
import type { UiTransitDirection } from './contract.ts';

// Temporary interface mirror matching `packages/audio/src/transit/{index,types,start}.ts` (PR #1607);
// swapped directly to `@arcward/audio` imports as soon as #1607 merges onto `origin/main`.
export const TRANSIT_AUDIO_CUE_EVENT = 'arcward:audio-transit-cue';

export type TransitAudioCueKind =
  | 'departure-chime'
  | 'arrival-chime'
  | 'tunnel-entry'
  | 'rim-express'
  | 'station-beacon';

export type TransitStationAudioKind = 'surface-halt' | 'undercroft-vault' | 'rim-wall-terminal';

export interface TransitAudioCueEvent {
  readonly kind: TransitAudioCueKind;
  readonly pan: number;
  readonly intensity: number;
  readonly direction: 'left' | 'center' | 'right';
  readonly stationKind?: TransitStationAudioKind;
  readonly caption: string;
}

export interface TransitSnapshotAudioInput {
  enabled?: boolean;
  nearestDistanceM?: number;
  nearestStation?: { kind?: string } | null;
  airDensity?: number;
  mono?: boolean;
  ride?: {
    phase?: 'idle' | 'riding' | string;
    direction?: 'spinward' | 'anti-spinward' | 'cross-ring' | string;
    isRimExpress?: boolean;
    physicalSpeedMps?: number;
    visualSpeedMps?: number;
    altitudeM?: number;
  } | null;
}

export interface StartTransitAudioOptions {
  volume?: number;
  seed?: bigint | number;
  active?: boolean;
  onCue?: (cue: TransitAudioCueEvent) => void;
}

export interface TransitAudioHandle {
  readonly active: boolean;
  setActive(active: boolean): void;
  setVolume(v: number): void;
  applySnapshot(snapshot: Readonly<TransitSnapshotAudioInput>): void;
  triggerCue(
    kind: TransitAudioCueKind,
    pan?: number,
    gain?: number,
    stationKind?: TransitStationAudioKind,
  ): void;
  stop(): void;
}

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
  if (!spec || !Number.isFinite(spec.atmosphere.density) || !(spec.atmosphere.density > 0)) {
    return 0;
  }
  const h = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const slabM = computeSlabThicknessM(spec);
  if (slabM <= 0) return 0;
  return airDensityScale(spec.atmosphere.density, h, slabM);
}

function masterVolume(prefs: AudioA11yPreferences): number {
  return Math.max(0, Math.min(2, DEFAULT_TRANSIT_VOLUME * prefs.effectsGain));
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
  if (typeof maybeResume === 'function' && ctx.state === 'suspended') {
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
  doc.dispatchEvent(new CustomEvent(type, { detail }));
}

export function createTransitAudioBridge(
  opts: CreateTransitAudioBridgeOptions = {},
): TransitAudioBridge {
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const nowFn = opts.nowMs ?? (() => Date.now());
  const enabled =
    opts.enableAudio ?? (typeof window !== 'undefined' && typeof AudioContext === 'function');
  const createCtxFn = opts.createAudioContext ?? defaultCreateContext;

  let activeSpec: RingSpec | undefined = opts.spec;
  let stopped = false;
  let unlocked = false;
  let firedTunnelForRide = false;
  let lastRiding = false;
  let ownedCtx: BaseAudioContext | null = null;
  let handle: TransitAudioHandle | null = null;
  let a11y: AudioA11yPreferences = readStoredAudioA11yPreferences(opts.storage);

  const emitCue = (cue: TransitAudioCueEvent): void => {
    if (stopped) return;
    dispatchDocEvent(doc, TRANSIT_AUDIO_CUE_EVENT, cue);
    dispatchDocEvent(doc, AUDIO_CAPTIONS_CUE_EVENT, {
      kind: cue.kind,
      label: cue.caption,
      direction: cue.direction,
      pan: cue.pan,
      intensity: cue.intensity,
      tsMs: nowFn(),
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
    const creator = opts.createAudioHandle;
    if (!creator) return null;
    if (!ownedCtx) {
      ownedCtx = createCtxFn();
      if (!ownedCtx) return null;
    }
    resumeContextQuietly(ownedCtx);
    handle = creator(ownedCtx, {
      volume: masterVolume(a11y),
      seed: activeSpec?.seed,
      active: false,
      onCue: emitCue,
    });
    return handle;
  };

  const pushSnapshot = (h: TransitAudioHandle): void => {
    scratchSnapshot.mono = a11y.monoAudio;
    h.applySnapshot(scratchSnapshot);
  };

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      a11y = prefs;
      if (!handle) return;
      handle.setVolume(masterVolume(prefs));
      if (lastRiding) pushSnapshot(handle);
    },
    { doc, storage: opts.storage },
  );

  const onGesture = (): void => {
    if (stopped) return;
    unlocked = true;
    win?.removeEventListener('pointerdown', onGesture);
    win?.removeEventListener('keydown', onGesture);
    // Resume or initialize synchronously inside the user activation turn when audio is enabled,
    // staying dormant (`active: false`) with zero AudioWorkletNode until riding or triggering a chime.
    if (ownedCtx) resumeContextQuietly(ownedCtx);
    if (enabled && !handle && opts.createAudioHandle) {
      ensureHandle();
    } else if (enabled && !ownedCtx) {
      ownedCtx = createCtxFn();
      if (ownedCtx) resumeContextQuietly(ownedCtx);
    }
  };

  win?.addEventListener('pointerdown', onGesture, { passive: true });
  win?.addEventListener('keydown', onGesture, { passive: true });

  return {
    unlocked: () => unlocked,
    hasHandle: () => handle !== null,
    unlock(): void {
      onGesture();
    },
    onDeparture(
      from: TransitStation,
      direction: UiTransitDirection,
      isRimExpress: boolean,
      spec?: RingSpec,
    ): void {
      if (spec) activeSpec = spec;
      firedTunnelForRide = false;
      lastRiding = true;
      const h = ensureHandle();
      if (!h) return;
      const pan = directionToPan(direction);
      const stKind = toAudioStationKind(from.kind);
      h.triggerCue('departure-chime', pan, 0.9, stKind);
      if (isRimExpress) {
        h.triggerCue('rim-express', pan, 0.75, stKind);
      }
    },
    syncRide(input: TransitRideAudioSyncInput): void {
      activeSpec = input.spec;
      lastRiding = true;
      const h = ensureHandle();
      if (!h) return;
      const airDensity = computeTransitAirDensity(input.spec, input.altitudeM);
      if (
        !firedTunnelForRide &&
        input.altitudeM <= TUNNEL_ALTITUDE_THRESHOLD_M &&
        airDensity > 0.005
      ) {
        firedTunnelForRide = true;
        h.triggerCue(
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
      scratchRide.isRimExpress = input.isRimExpress;
      scratchRide.physicalSpeedMps = input.physicalSpeedMps;
      scratchRide.visualSpeedMps = input.visualSpeedMps;
      scratchRide.altitudeM = input.altitudeM;

      scratchSnapshot.enabled = true;
      scratchSnapshot.nearestStation = stKind ? scratchStation : null;
      scratchSnapshot.airDensity = airDensity;
      scratchSnapshot.ride = scratchRide;
      pushSnapshot(h);
    },
    syncIdle(pos: RingPos, nearestStation?: TransitStation, spec?: RingSpec): void {
      if (spec) activeSpec = spec;
      lastRiding = false;
      const h = handle;
      if (!h) return;
      const stKind = toAudioStationKind(nearestStation?.kind);
      scratchStation.kind = stKind;
      scratchRide.phase = 'idle';
      scratchSnapshot.enabled = false;
      scratchSnapshot.nearestStation = stKind ? scratchStation : null;
      scratchSnapshot.airDensity = computeTransitAirDensity(activeSpec, pos.h);
      scratchSnapshot.ride = null;
      pushSnapshot(h);
    },
    onArrival(to: TransitStation, direction: UiTransitDirection, spec?: RingSpec): void {
      if (spec) activeSpec = spec;
      firedTunnelForRide = false;
      lastRiding = false;
      const h = handle;
      if (!h) return;
      scratchSnapshot.enabled = false;
      scratchSnapshot.airDensity = computeTransitAirDensity(activeSpec, to.surfacePos.h);
      scratchSnapshot.ride = null;
      pushSnapshot(h);
      h.triggerCue('arrival-chime', directionToPan(direction), 0.95, toAudioStationKind(to.kind));
    },
    onAbort(pos: RingPos, spec?: RingSpec): void {
      if (spec) activeSpec = spec;
      firedTunnelForRide = false;
      lastRiding = false;
      const h = handle;
      if (!h) return;
      scratchSnapshot.enabled = false;
      scratchSnapshot.airDensity = computeTransitAirDensity(activeSpec, pos.h);
      scratchSnapshot.ride = null;
      pushSnapshot(h);
    },
    onStationDiscovered(station: TransitStation): void {
      const h = ensureHandle();
      if (!h) return;
      h.triggerCue('station-beacon', 0, 0.6, toAudioStationKind(station.kind));
    },
    onRingSwap(nextSpec: RingSpec): void {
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
      win?.removeEventListener('pointerdown', onGesture);
      win?.removeEventListener('keydown', onGesture);
      a11ySub.stop();
      const activeHandle = handle;
      handle = null;
      activeHandle?.stop();
      const ctxToClose = ownedCtx;
      ownedCtx = null;
      if (ctxToClose) closeContextQuietly(ctxToClose);
    },
  };
}
