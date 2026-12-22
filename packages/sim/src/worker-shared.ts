// Shared types, constants, and zero-allocation view/telemetry/replay snapshot emitters
// for the sim worker (`packages/sim/src/worker.ts`).
import {
  type CraftTelemetry,
  type CraftTier,
  type HullWalkWireEvent,
  type HullWalkWirePhase,
  type HullWalkWireState,
  type MainToSim,
  type SimToMain,
  VIEW_MODE,
  type ViewState,
  writeView,
} from '@arcward/core';
import { nowEpoch } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { Channel, SnapshotReader, SnapshotWriter } from '@arcward/transport';
import { clockMode, isPreviewing, ringNowS } from './clock/clock.ts';
import type { TickLoop } from './core/loop.ts';
import type { LookConsumed } from './core/sim.ts';
import { TICK_HZ } from './core/sim.ts';
import type { DroppedPackViewAttachHook, LazySystemEntry } from './core/systems-lazy.ts';
import type { System, World } from './core/types.ts';
import { type CraftRuntime, peekCraftRuntime } from './craft/state.ts';

/** `view` messages to main: one every this many ticks (twice a second at 60 Hz). */
export const VIEW_MESSAGE_EVERY = TICK_HZ / 2;

/** `craft` telemetry messages to main while active: one every this many ticks (10 Hz at 60 Hz). */
export const CRAFT_TELEMETRY_EVERY = TICK_HZ / 10;

export const IN_TYPES: readonly MainToSim['type'][] = [
  'init',
  'setRing',
  'setTimeScale',
  'setTime',
  'setClockMode',
  'returnToNow',
  'setSpin',
  'teleport',
  'setMode',
  'setFlySpeed',
  'debugHop',
  'followPath',
  'loadAtlas',
  'setWaypoint',
  'clearWaypoint',
  'repairArtificialSegment',
  'exportCrashReplay',
  'setCraftTier',
  'setCraftOptions',
  'forecastMigrations',
  'hullWalk',
  'sidekickSpawn',
  'sidekickTask',
  'sidekickRecall',
  'sidekickUndo',
  'resolveRefs',
  'snapshot',
];

export interface SimWorkerHandle {
  /** The live world, for tests and tools in the same thread. Null until `init`. */
  readonly world: World | null;
  /** Server minus local wall time for ring time; zero on leaving a shared world. */
  setServerOffsetMs(offsetMs: number): void;
  stop(): void;
}

export interface SimWorkerOptions {
  /** Optional override for lazy flag-gated system descriptors (used by tests). */
  readonly lazySystems?: readonly LazySystemEntry[];
  /** Optional initial trusted private sidekick session (`ownerId: null` revokes). */
  readonly sidekickSession?: { readonly ownerId: string | null; readonly sidekick?: string } | null;
}

export type ReplayModule = typeof import('./replay/index.ts');
export type HullWalkModule = typeof import('./hull-walk/index.ts');
export type SidekickWorkerModule = typeof import('./sidekick-worker.ts');

export const HULL_WALK_FLAG_NAME = 'hull-walk';
export const SIDEKICK_FLAG_NAME = 'sidekick';

export interface Running {
  world: World;
  systems: readonly System[];
  input: SnapshotReader;
  view: SnapshotWriter;
  loop: TickLoop;
  replay: InstanceType<ReplayModule['InputRingBuffer']> | null;
  replayMod: ReplayModule | null;
  hullWalkMod: HullWalkModule | null;
  sidekickBridge: ReturnType<SidekickWorkerModule['createSidekickWorkerBridge']> | null;
  attachDroppedPack: DroppedPackViewAttachHook | null;
  hullWalkLastPhase: HullWalkWirePhase;
  hullWalkLastActive: boolean;
  hullWalkTicksSinceEmit: number;
  craftLastTier: CraftTier;
  craftLastMounted: boolean;
  craftLastBoost: boolean;
  craftTicksSinceEmit: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  stopped: boolean;
}

export type SimWorkerChannel = Channel<MainToSim, SimToMain>;

export function safeRingKeyForDig(spec: Parameters<typeof ringKey>[0]): string | null {
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

export function writeRunViewSnapshot(
  r: Running,
  viewState: ViewState,
  consumed: Readonly<LookConsumed>,
): void {
  const { world } = r;
  const v = world.view;
  viewState.tick = world.tick >>> 0;
  viewState.timeS = Number.isFinite(world.clock.timeS) ? world.clock.timeS : 0;
  viewState.ts0 = v.pos.ts0;
  viewState.s = v.pos.s;
  viewState.u = v.pos.u;
  viewState.h = v.pos.h;
  viewState.prevTs0 = v.prev.ts0;
  viewState.prevS = v.prev.s;
  viewState.prevU = v.prev.u;
  viewState.prevH = v.prev.h;
  viewState.lookConsumedX = consumed.x;
  viewState.lookConsumedY = consumed.y;
  viewState.yaw = Number.isFinite(v.yaw) ? v.yaw : 0;
  viewState.pitch = Number.isFinite(v.pitch) ? v.pitch : 0;
  viewState.fovRad = Number.isFinite(v.fovRad) ? v.fovRad : 0;
  viewState.mode = Object.hasOwn(VIEW_MODE, v.mode) ? VIEW_MODE[v.mode] : 0;
  viewState.tickTimeMs = nowEpoch();
  r.view.write(writeView, viewState);
}

export function sendRunView(r: Running, channel: SimWorkerChannel): void {
  const { world } = r;
  const p = world.view.pos;
  const msg: Extract<SimToMain, { type: 'view' }> = {
    v: 1,
    type: 'view',
    pos: { ts0: p.ts0, s: p.s, u: p.u, h: p.h },
    look: [world.view.yaw, world.view.pitch],
    timeS: world.clock.timeS,
    mode: world.view.mode,
    flySpeedLog10: world.fly.speedLog10,
    spinMps: world.spin.spinMps,
    gravityG: world.spin.gravityG,
    effectiveG: world.spin.effectiveG,
  };
  // Ring time (61): only in the clock's `real` mode, so `free` sends the message as before.
  if (clockMode(world.clock) === 'real') {
    msg.ringNowS = ringNowS(world.clock);
    msg.previewing = isPreviewing(world.clock);
  }
  r.attachDroppedPack?.(world, msg);
  channel.send(msg);
}

export function resetRunReplayAnchor(r: Running, consumed: Readonly<LookConsumed>): void {
  if (!r.replay || !r.replayMod || !r.world.ring) return;
  try {
    r.replay.reset(r.replayMod.captureCrashReplayAnchor(r.world, consumed));
  } catch {
    // Isolate replay anchor capture faults so control messages still complete.
  }
}

export function emitRunReplaySnapshot(r: Running, channel: SimWorkerChannel, id: number): void {
  const safeId = Number.isFinite(id) ? id : 0;
  if (!r.replay?.hasAnchor || !r.replayMod) {
    channel.send({ v: 1, type: 'crashReplay', id: safeId, encoded: '', byteLength: 0 });
    return;
  }
  let encoded = '';
  try {
    encoded = r.replayMod.encodeCrashReplay(r.replay.snapshot());
  } catch {
    encoded = '';
  }
  channel.send({ v: 1, type: 'crashReplay', id: safeId, encoded, byteLength: encoded.length });
}

export function emitRunCraftTelemetry(
  r: Running,
  rt: CraftRuntime,
  channel: SimWorkerChannel,
): void {
  const st = rt.state;
  r.craftLastTier = st.tier;
  r.craftLastMounted = st.mounted;
  r.craftLastBoost = st.boostActive;
  r.craftTicksSinceEmit = 0;
  const rawSpeed = Math.hypot(st.velS, st.velU, st.velH);
  const payload: CraftTelemetry = {
    tier: st.tier,
    mounted: st.mounted,
    speedMps: Number.isFinite(rawSpeed) ? rawSpeed : 0,
    velS: Number.isFinite(st.velS) ? st.velS : 0,
    velU: Number.isFinite(st.velU) ? st.velU : 0,
    velH: Number.isFinite(st.velH) ? st.velH : 0,
    altAglM: Number.isFinite(st.altAglM) ? st.altAglM : 0,
    energy: Number.isFinite(st.energy) ? st.energy : 0,
    boostActive: st.boostActive,
    overWater: st.overWater,
    grounded: st.grounded,
    airDensity: Number.isFinite(st.airDensity) ? st.airDensity : 0,
    effectiveG: Number.isFinite(st.effectiveG) ? st.effectiveG : 1,
    rollRad: Number.isFinite(st.rollRad) ? st.rollRad : 0,
    reducedMotion: rt.reducedMotion,
  };
  channel.send({ v: 1, type: 'craft', ...payload });
}

export function maybeEmitRunCraftTelemetry(r: Running, channel: SimWorkerChannel): void {
  const rt = peekCraftRuntime(r.world);
  if (!rt) return;
  const st = rt.state;
  if (
    st.tier !== r.craftLastTier ||
    st.mounted !== r.craftLastMounted ||
    st.boostActive !== r.craftLastBoost ||
    st.discontinuity
  ) {
    emitRunCraftTelemetry(r, rt, channel);
    return;
  }
  if (st.tier === 'none') {
    r.craftTicksSinceEmit = 0;
    return;
  }
  r.craftTicksSinceEmit += 1;
  if (r.craftTicksSinceEmit >= CRAFT_TELEMETRY_EVERY) {
    emitRunCraftTelemetry(r, rt, channel);
  }
}

export function emitRunHullWalkState(r: Running, channel: SimWorkerChannel, force = false): void {
  const mod = r.hullWalkMod;
  if (!mod) return;
  const raw = mod.getHullWalkState(r.world);
  const drained = mod.drainHullWalkEvents(r.world);
  const phaseChanged = raw.phase !== r.hullWalkLastPhase || raw.active !== r.hullWalkLastActive;
  if (!force && !phaseChanged && drained.length === 0) {
    if (!raw.active) {
      r.hullWalkTicksSinceEmit = 0;
      return;
    }
    r.hullWalkTicksSinceEmit += 1;
    if (r.hullWalkTicksSinceEmit < CRAFT_TELEMETRY_EVERY) return;
  }
  r.hullWalkLastPhase = raw.phase;
  r.hullWalkLastActive = raw.active;
  r.hullWalkTicksSinceEmit = 0;
  const state: HullWalkWireState = {
    active: raw.active,
    phase: raw.phase,
    footPos: raw.footPos,
    eyePos: raw.eyePos,
    deckH: raw.lastHatchPos?.h ?? raw.footPos.h,
    driftElapsedS: raw.driftElapsedS,
    driftDistanceM: raw.driftDistanceM,
    radialSeparationM: raw.radialSeparationM,
    tetherProgress: raw.tetherProgress,
    lastReleaseReason: raw.lastReleaseReason,
    canExitAtHatch: raw.canExitAtHatch,
    outwardGravityG: raw.outwardGravityG,
    holdLoad: raw.holdLoad,
    lastHatchId: raw.lastHatchId,
    surfaceMaterial: raw.surfaceMaterial,
  };
  const events: HullWalkWireEvent[] = drained.map((ev) =>
    ev.type === 'released'
      ? { type: 'released', reason: ev.reason, hatchId: ev.hatchId, timeS: ev.timeS }
      : {
          type: 'tetherReturn',
          stage: ev.stage,
          hatchId: ev.hatchId,
          timeS: ev.timeS,
          maxDriftDistanceM: ev.maxDriftDistanceM,
          driftDurationS: ev.driftDurationS,
          reducedMotion: ev.reducedMotion,
        },
  );
  channel.send({ v: 1, type: 'hullWalkState', state, events });
}
