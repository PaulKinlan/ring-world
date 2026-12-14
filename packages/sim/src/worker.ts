// The sim worker: the local server of 05 at its smallest. Main sends `init` with the
// snapshot buffers and ports; from then on sim ticks at a fixed 60 Hz on its own timer,
// reads InputSnapshot, writes ViewSnapshot every tick and sends `view` to main at most
// twice a second.
//
//   // apps/web: sim.worker.ts
//   import { startSimWorker } from '@arcward/sim';
//   startSimWorker(self as unknown as WorkerScope);
import {
  CRAFT_FLAG,
  type CraftTelemetry,
  type CraftTier,
  type DebugHop,
  emptyInputState,
  emptyViewState,
  type HullWalkWireEvent,
  type HullWalkWirePhase,
  type HullWalkWireState,
  INPUT_SNAPSHOT_BYTES,
  type InputState,
  isCraftTier,
  type MainToSim,
  readInput,
  type SimInit,
  type SimToMain,
  tickMetric,
  VIEW_MODE,
  VIEW_SNAPSHOT_BYTES,
  type ViewState,
  type WorkerScope,
  writeView,
} from '@arcward/core';
import { initObs, installWorkerErrorHooks, nowEpoch, obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { Channel, type PortLike, SnapshotReader, SnapshotWriter } from '@arcward/transport';
import {
  ensureGeneratorForSpec,
  needsWorldGeneratorLoad,
  type VolumeBrushOp,
} from '@arcward/worldgen';
import { handleClearWaypoint, handleLoadAtlas, handleSetWaypoint } from './atlas/state.ts';
import {
  type ClockMode,
  clockMode,
  enterFreeTime,
  enterRealTime,
  isPreviewing,
  isSameRingForClock,
  returnToNow,
  ringNowS,
  setTime,
  setTimeScale,
  syncRingClock,
} from './clock/clock.ts';
import { type LoopStep, TickLoop } from './core/loop.ts';
import { startPath } from './core/path.ts';
import { wrapPos } from './core/pos.ts';
import { copyInput, type LookConsumed, stepWorld, TICK_HZ, TICK_S } from './core/sim.ts';
import {
  discoverCoreSystems,
  discoverLazySystems,
  enabledLazySystems,
  type LazySystemEntry,
  sortSystems,
} from './core/systems-lazy.ts';
import type { System, World } from './core/types.ts';
import {
  type CameraFovSimMessage,
  createChannelPortSkippingSideband,
  type DiggingSimPortMessage,
  type DiggingSimPortPayload,
  isCameraFovSimMessage,
  isDiggingSimPortMessage,
  isSidekickPlaceSimMessage,
  isSidekickSessionSimMessage,
  normalizeTrustedSidekickSession,
  type SidekickPlaceSimMessage,
  type SidekickSessionSimMessage,
  sanitizeDigSimPayload,
  type TrustedSidekickSession,
} from './core/worker-sideband.ts';
import {
  clampBaseFovRad,
  createWorld,
  horizontalFovDegToVerticalRad,
  setFovRad,
  setMode,
  setRing,
  setSpin,
  teleport,
} from './core/world.ts';
import {
  type CraftRuntime,
  dismountCraft,
  getOrCreateCraftRuntime,
  isCraftMounted,
  peekCraftRuntime,
  setCraftReducedMotion,
  setCraftTier,
} from './craft/state.ts';
import type { DigEditAuthorOptions } from './digging/edit-log.ts';
import { diggingEnabled, getDiggingState, setWorldDigging } from './digging/state.ts';
import { applyDigOp, undoWorldDig } from './digging/system.ts';
import { DiggingWorkerRelay } from './digging/worker-relay.ts';
import { sampleFlyFloorH, setFlySpeed } from './fly/fly.ts';
import {
  defaultGroundForRing,
  getPlayerGround,
  isFullRingSpec,
  placePlayer,
} from './player/system.ts';
import { CRASH_REPLAY_FLAG } from './replay/types.ts';
import { getArtificialRepairedMask, repairArtificialSegment } from './survey/artificial-state.ts';
import { SIM_SURVIVAL_FLAG } from './survival/public.ts';
import { getDroppedPackViewMarker, stepSurvivalDeath } from './survival-death/public.ts';
import { forecastMigrations, migrationForecastContext } from './upcoming/forecast.ts';
import { activeWater, dryWaterState, getWaterState, waterEnabled } from './water/state.ts';

/** `view` messages to main: one every this many ticks (twice a second at 60 Hz). */
export const VIEW_MESSAGE_EVERY = TICK_HZ / 2;

/** `craft` telemetry messages to main while active: one every this many ticks (10 Hz at 60 Hz). */
export const CRAFT_TELEMETRY_EVERY = TICK_HZ / 10;

const IN_TYPES: readonly MainToSim['type'][] = [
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
  stop(): void;
}

export interface SimWorkerOptions {
  /** Optional override for lazy flag-gated system descriptors (used by tests). */
  readonly lazySystems?: readonly LazySystemEntry[];
  /** Optional initial trusted private sidekick session (`ownerId: null` revokes). */
  readonly sidekickSession?: { readonly ownerId: string | null; readonly sidekick?: string } | null;
}

type ReplayModule = typeof import('./replay/index.ts');
type HullWalkModule = typeof import('./hull-walk/index.ts');
type SidekickWorkerModule = typeof import('./sidekick-worker.ts');

const HULL_WALK_FLAG_NAME = 'hull-walk';
const SIDEKICK_FLAG_NAME = 'sidekick';

interface Running {
  world: World;
  systems: readonly System[];
  input: SnapshotReader;
  view: SnapshotWriter;
  loop: TickLoop;
  replay: InstanceType<ReplayModule['InputRingBuffer']> | null;
  replayMod: ReplayModule | null;
  hullWalkMod: HullWalkModule | null;
  sidekickBridge: ReturnType<SidekickWorkerModule['createSidekickWorkerBridge']> | null;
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

export {
  type CameraFovSimMessage,
  type DiggingSimPortMessage,
  type DiggingSimPortPayload,
  isCameraFovSimMessage,
  isDiggingSimPortMessage,
  isSidekickPlaceSimMessage,
  isSidekickSessionSimMessage,
  type SidekickPlaceSimMessage,
  type SidekickSessionSimMessage,
  type TrustedSidekickSession,
};

const MAX_DIG_SIM_PENDING = 512;
const MAX_DIG_SIM_RESTORE_OPS = 2_048;

export function startSimWorker(scope: WorkerScope, opts: SimWorkerOptions = {}): SimWorkerHandle {
  const channel = new Channel<MainToSim, SimToMain>(createChannelPortSkippingSideband(scope), {
    types: IN_TYPES,
  });
  let run: Running | null = null;
  let disposed = false;
  let diggingPort: MessagePort | null = null;
  let activeDigRingKey: string | null = null;
  let digRelay: DiggingWorkerRelay | null = null;

  function relayDigging(world: World, main?: DiggingSimPortPayload): void {
    if (!diggingPort || !activeDigRingKey || !world.flags.has(SIDEKICK_FLAG_NAME)) return;
    digRelay ??= new DiggingWorkerRelay();
    digRelay.sync(world, diggingPort, activeDigRingKey, main);
  }
  let pendingFovRad: number | null = null;
  let pendingSidekickSession: TrustedSidekickSession | null = normalizeTrustedSidekickSession(
    opts.sidekickSession,
  );
  const pendingDigMessages: DiggingSimPortPayload[] = [];
  const inputState: InputState = emptyInputState();
  const scratchInput: InputState = emptyInputState();
  const viewState: ViewState = emptyViewState();
  const consumed: LookConsumed = { x: 0, y: 0 };
  const step: LoopStep = { ticks: 0, droppedMs: 0 };
  const tickHist = obs.hist(tickMetric('sim'));

  const safeRingKeyForDig = (spec: Parameters<typeof ringKey>[0]): string | null => {
    try {
      return ringKey(spec);
    } catch {
      return null;
    }
  };

  function applyDigOpToLiveWorld(
    world: World,
    op: VolumeBrushOp,
    author?: DigEditAuthorOptions,
  ): void {
    if (!world.ring || !isFullRingSpec(world.ring)) return;
    const centre = op?.centre;
    if (
      !centre ||
      typeof centre !== 'object' ||
      !Number.isFinite(centre.ts0) ||
      !Number.isFinite(centre.s) ||
      !Number.isFinite(centre.u) ||
      !Number.isFinite(centre.h)
    ) {
      return;
    }
    if (!diggingEnabled(world)) {
      setWorldDigging(world, true);
    }
    // Restored or already validated strokes need not be near the live camera.
    applyDigOp(world, op, { ...author, ignoreCadence: true, reachOrigin: centre });
  }

  function handleDigSimPayload(msg: DiggingSimPortPayload): void {
    if (disposed) return;
    if (!run?.world.ring || !isFullRingSpec(run.world.ring)) {
      if (pendingDigMessages.length >= MAX_DIG_SIM_PENDING) {
        pendingDigMessages.shift();
      }
      pendingDigMessages.push(msg);
      return;
    }
    if (
      msg.ringKey !== undefined &&
      activeDigRingKey !== null &&
      msg.ringKey !== activeDigRingKey
    ) {
      return;
    }
    const { world } = run;
    switch (msg.type) {
      case 'applyOp':
        applyDigOpToLiveWorld(world, msg.op);
        break;
      case 'undo':
        if (diggingEnabled(world)) {
          undoWorldDig(world);
        }
        break;
      case 'clear':
        setWorldDigging(world, false);
        setWorldDigging(world, true);
        break;
      case 'restore': {
        // Disk IO may finish after a task has started. Replay live edits last,
        // retaining attribution only from this worker, never from the port.
        const rt = getDiggingState(world);
        const live = msg.prepend && rt.ring === world.ring ? rt.log.entries : [];
        setWorldDigging(world, false);
        setWorldDigging(world, true);
        const limit = Math.min(msg.ops.length, MAX_DIG_SIM_RESTORE_OPS);
        for (let i = 0; i < limit; i++) {
          const op = msg.ops[i];
          if (op) applyDigOpToLiveWorld(world, op);
        }
        for (const entry of live) applyDigOpToLiveWorld(world, entry.op, entry);
        break;
      }
    }
    relayDigging(world, msg);
  }

  const onDiggingPortMessage = (ev: MessageEvent): void => {
    const clean = sanitizeDigSimPayload(ev?.data);
    if (clean) handleDigSimPayload(clean);
  };

  const closeDiggingPort = (): void => {
    if (!diggingPort) return;
    const prev = diggingPort;
    diggingPort = null;
    try {
      prev.removeEventListener('message', onDiggingPortMessage);
    } catch {
      // Ignore stale listener removal errors.
    }
    try {
      prev.close();
    } catch {
      // Ignore already-closed ports.
    }
  };

  const bindDiggingPort = (port: MessagePort): void => {
    if (disposed) {
      try {
        port.close();
      } catch {
        // Ignore already-closed ports.
      }
      return;
    }
    if (diggingPort === port) return;
    closeDiggingPort();
    diggingPort = port;
    try {
      port.addEventListener('message', onDiggingPortMessage);
      port.start?.();
    } catch {
      // Isolate stubbed or closed port errors.
    }
  };

  const onDiggingPortHandoff = (ev: MessageEvent): void => {
    if (disposed || !isDiggingSimPortMessage(ev?.data)) return;
    bindDiggingPort(ev.data.port);
  };

  const onCameraFovMessage = (ev: MessageEvent): void => {
    if (disposed || !isCameraFovSimMessage(ev?.data)) return;
    const msg = ev.data;
    const targetRad =
      typeof msg.fovDeg === 'number' && Number.isFinite(msg.fovDeg)
        ? horizontalFovDegToVerticalRad(msg.fovDeg)
        : clampBaseFovRad(msg.fovRad ?? Number.NaN);
    pendingFovRad = targetRad;
    if (run && !run.stopped) {
      setFovRad(run.world, targetRad);
      writeViewSnapshot(run);
    }
  };

  const onSidekickSessionMessage = (ev: MessageEvent): void => {
    if (disposed || !isSidekickSessionSimMessage(ev?.data)) return;
    pendingSidekickSession = normalizeTrustedSidekickSession(ev.data);
    if (run && !run.stopped) {
      run.sidekickBridge?.setSession(run.world, pendingSidekickSession);
    }
  };

  const onSidekickPlaceMessage = (ev: MessageEvent): void => {
    if (disposed || !isSidekickPlaceSimMessage(ev?.data)) return;
    if (!run || run.stopped || !run.world.flags.has(SIDEKICK_FLAG_NAME)) return;
    const reply = run.sidekickBridge?.handlePlace(run.world, ev.data);
    if (reply) (scope as unknown as PortLike).postMessage(reply);
  };

  try {
    scope.addEventListener('message', onDiggingPortHandoff as EventListener);
    scope.addEventListener('message', onCameraFovMessage as EventListener);
    scope.addEventListener('message', onSidekickSessionMessage as EventListener);
    scope.addEventListener('message', onSidekickPlaceMessage as EventListener);
  } catch {
    // Isolate worker scope listener registration failures.
  }

  function writeViewSnapshot(r: Running): void {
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

  function sendView(world: World): void {
    const p = world.view.pos;
    const msg: Extract<SimToMain, { type: 'view' }> = {
      v: 1,
      type: 'view',
      pos: { ts0: p.ts0, s: p.s, u: p.u, h: p.h },
      look: [world.view.yaw, world.view.pitch],
      timeS: world.clock.timeS,
      mode: world.view.mode,
      spinMps: world.spin.spinMps,
      gravityG: world.spin.gravityG,
      effectiveG: world.spin.effectiveG,
    };
    // Ring time (61): only in the clock's `real` mode, so `free` sends the message as before.
    if (clockMode(world.clock) === 'real') {
      msg.ringNowS = ringNowS(world.clock);
      msg.previewing = isPreviewing(world.clock);
    }
    const droppedPack = getDroppedPackViewMarker(world);
    if (droppedPack) {
      msg.droppedPack = {
        pos: {
          ts0: droppedPack.pos.ts0,
          s: droppedPack.pos.s,
          u: droppedPack.pos.u,
          h: droppedPack.pos.h,
        },
      };
    }
    channel.send(msg);
  }

  /** The mode main asked for (61). Kept here so a ring set later, or swapped, enters it too. */
  let wantedClockMode: ClockMode = 'free';

  /** Real time for ring time: the system clock, which keeps running while the tab sleeps. */
  function realNowMs(): number {
    return Date.now();
  }

  /** Put the world's clock in the wanted mode for its current ring. Drops any preview. */
  function applyClockMode(r: Running, nowMs?: number): void {
    if (wantedClockMode === 'real' && r.world.ring) {
      enterRealTime(
        r.world.clock,
        r.world.ring,
        typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : realNowMs(),
      );
    } else if (clockMode(r.world.clock) === 'real') {
      enterFreeTime(r.world.clock);
    }
  }

  function resetReplayAnchor(r: Running): void {
    if (!r.replay || !r.replayMod || !r.world.ring) return;
    try {
      r.replay.reset(r.replayMod.captureCrashReplayAnchor(r.world, consumed));
    } catch {
      // Isolate replay anchor capture faults so control messages still complete.
    }
  }

  function emitReplaySnapshot(r: Running, id: number): void {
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

  function emitCraftTelemetry(r: Running, rt: CraftRuntime): void {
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

  function maybeEmitCraftTelemetry(r: Running): void {
    const rt = peekCraftRuntime(r.world);
    if (!rt) return;
    const st = rt.state;
    if (
      st.tier !== r.craftLastTier ||
      st.mounted !== r.craftLastMounted ||
      st.boostActive !== r.craftLastBoost ||
      st.discontinuity
    ) {
      emitCraftTelemetry(r, rt);
      return;
    }
    if (st.tier === 'none') {
      r.craftTicksSinceEmit = 0;
      return;
    }
    r.craftTicksSinceEmit += 1;
    if (r.craftTicksSinceEmit >= CRAFT_TELEMETRY_EVERY) {
      emitCraftTelemetry(r, rt);
    }
  }

  function emitHullWalkState(r: Running, force = false): void {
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

  function flushOutbox(world: World): void {
    relayDigging(world);
    for (let i = 0; i < world.outbox.length; i++) channel.send(world.outbox[i] as SimToMain);
    world.outbox.length = 0;
  }

  function tickOnce(r: Running): void {
    const { world, replay } = r;
    // Read into scratch and keep it only if the read was consistent: a failed read may
    // leave a partly written (torn) state, and the last good input is better than that.
    if (r.input.read(readInput, scratchInput)) copyInput(scratchInput, inputState);
    const prevConsumedX = replay ? consumed.x : 0;
    const prevConsumedY = replay ? consumed.y : 0;
    const prevWheel = replay
      ? world.input.primed
        ? world.input.cur.wheelAccum
        : inputState.wheelAccum
      : 0;
    const t0 = performance.now();
    const span = obs.begin('sim.tick');
    try {
      if (replay) {
        try {
          stepWorld(world, r.systems, inputState, consumed, TICK_S);
        } catch (err) {
          if (replay.hasAnchor) emitReplaySnapshot(r, 0);
          throw err;
        }
        if (world.ring) {
          if (!replay.hasAnchor) {
            resetReplayAnchor(r);
          } else {
            const wheelDelta = inputState.wheelAccum - prevWheel;
            replay.record(
              world,
              inputState,
              consumed.x - prevConsumedX,
              consumed.y - prevConsumedY,
              Number.isFinite(wheelDelta) ? wheelDelta : 0,
              TICK_S,
            );
          }
        }
      } else {
        stepWorld(world, r.systems, inputState, consumed, TICK_S);
      }
      if (world.flags.has(SIM_SURVIVAL_FLAG)) stepSurvivalDeath(world);
    } finally {
      obs.end(span);
    }
    tickHist.add(performance.now() - t0);
    writeViewSnapshot(r);
    flushOutbox(world);
    if (world.ring && world.tick % VIEW_MESSAGE_EVERY === 0) sendView(world);
    if (world.flags.has(CRAFT_FLAG)) maybeEmitCraftTelemetry(r);
    if (r.hullWalkMod && world.flags.has(HULL_WALK_FLAG_NAME)) emitHullWalkState(r);
    obs.frame();
  }

  function pump(): void {
    const r = run;
    if (!r || r.stopped) return;
    // Ring time follows the real clock (61): correct it after a hidden tab or dropped ticks.
    if (wantedClockMode === 'real' && syncRingClock(r.world.clock, realNowMs())) {
      resetReplayAnchor(r);
    }
    r.loop.advance(performance.now(), step);
    if (step.droppedMs > 0) obs.count('sim.droppedMs', step.droppedMs);
    for (let i = 0; i < step.ticks; i++) {
      if (run !== r || r.stopped) return;
      tickOnce(r);
    }
    if (run !== r || r.stopped) return;
    r.timer = setTimeout(pump, r.loop.msUntilNext());
  }

  function finishStart(currentRun: Running): void {
    if (disposed || run !== currentRun || currentRun.stopped) return;
    obs.event('sim.ready', {
      systems: currentRun.systems.map((s) => s.name),
      shared: currentRun.view.shared,
    });
    channel.send({ v: 1, type: 'ready' });
    pump();
  }

  function init(msg: SimInit): void {
    if (run || disposed) return;
    if (!msg || typeof msg !== 'object' || !msg.snapshots || typeof msg.snapshots !== 'object') {
      return;
    }
    initObs({ thread: 'sim', port: msg.obs, dev: import.meta.env.DEV });
    installWorkerErrorHooks(scope);
    const { snapshots } = msg;
    const input = new SnapshotReader(snapshots.input, {
      name: 'input',
      bytes: INPUT_SNAPSHOT_BYTES,
    });
    const view = snapshots.view
      ? new SnapshotWriter(snapshots.view, { name: 'view' })
      : new SnapshotWriter(new ArrayBuffer(VIEW_SNAPSHOT_BYTES), {
          name: 'view',
          ports: [msg.snapshotPort],
        });
    const flags = Array.isArray(msg.flags)
      ? msg.flags.filter((f): f is string => typeof f === 'string')
      : [];
    const world = createWorld(flags);
    if (pendingFovRad !== null) {
      setFovRad(world, pendingFovRad);
    }
    const coreSystems = discoverCoreSystems();
    const currentRun: Running = {
      world,
      systems: coreSystems,
      input,
      view,
      loop: new TickLoop(TICK_HZ),
      replay: null,
      replayMod: null,
      hullWalkMod: null,
      sidekickBridge: null,
      hullWalkLastPhase: 'inside',
      hullWalkLastActive: false,
      hullWalkTicksSinceEmit: 0,
      craftLastTier: 'none',
      craftLastMounted: false,
      craftLastBoost: false,
      craftTicksSinceEmit: 0,
      timer: undefined,
      stopped: false,
    };
    run = currentRun;

    const lazyEntries = opts.lazySystems ?? discoverLazySystems();
    const pendingLazy = enabledLazySystems(lazyEntries, world.flags);
    const needReplay = world.flags.has(CRASH_REPLAY_FLAG);
    const needHullWalk = world.flags.has(HULL_WALK_FLAG_NAME);
    const needSidekick = world.flags.has(SIDEKICK_FLAG_NAME);

    if (pendingLazy.length === 0 && !needReplay && !needHullWalk && !needSidekick) {
      finishStart(currentRun);
      return;
    }

    const systemLoads = pendingLazy.map((entry) =>
      Promise.resolve()
        .then(() => entry.load())
        .then(
          (mod) => ({ entry, mod, error: null as unknown }),
          (error: unknown) => ({ entry, mod: null, error }),
        ),
    );
    const replayLoad: Promise<ReplayModule | null> = needReplay
      ? import('./replay/index.ts').catch((err: unknown) => {
          obs.error(err, { kind: 'sim.replay.load' });
          return null;
        })
      : Promise.resolve(null);
    const hullWalkLoad: Promise<HullWalkModule | null> = needHullWalk
      ? import('./hull-walk/index.ts').catch((err: unknown) => {
          obs.error(err, { kind: 'sim.hull-walk.load' });
          return null;
        })
      : Promise.resolve(null);
    const sidekickLoad: Promise<SidekickWorkerModule | null> = needSidekick
      ? import('./sidekick-worker.ts').catch((err: unknown) => {
          obs.error(err, { kind: 'sim.sidekick.load' });
          return null;
        })
      : Promise.resolve(null);

    void Promise.all([Promise.all(systemLoads), replayLoad, hullWalkLoad, sidekickLoad]).then(
      ([loadedResults, replayMod, hullWalkMod, sidekickMod]) => {
        if (disposed || run !== currentRun || currentRun.stopped) return;
        const seenNames = new Set(coreSystems.map((s) => s.name));
        const extras: System[] = [];
        for (const res of loadedResults) {
          if (res.error !== null) {
            obs.error(res.error, { kind: 'sim.system.load', system: res.entry.id });
            continue;
          }
          const sys = res.mod?.system;
          if (!sys || typeof sys !== 'object' || typeof sys.tick !== 'function') {
            obs.error(
              new Error(`sim system "${res.entry.id}" does not export a valid \`system\``),
              {
                kind: 'sim.system.load',
                system: res.entry.id,
              },
            );
            continue;
          }
          if (seenNames.has(sys.name)) continue;
          seenNames.add(sys.name);
          extras.push(sys);
        }
        if (hullWalkMod) {
          currentRun.hullWalkMod = hullWalkMod;
          if (!seenNames.has(hullWalkMod.hullWalkSystem.name)) {
            seenNames.add(hullWalkMod.hullWalkSystem.name);
            extras.push(hullWalkMod.hullWalkSystem);
          }
        }
        if (sidekickMod) {
          const bridge = sidekickMod.createSidekickWorkerBridge();
          currentRun.sidekickBridge = bridge;
          if (pendingSidekickSession) bridge.setSession(currentRun.world, pendingSidekickSession);
        }
        if (extras.length > 0) {
          currentRun.systems = sortSystems([...coreSystems, ...extras]);
        }
        if (replayMod) {
          currentRun.replayMod = replayMod;
          currentRun.replay = new replayMod.InputRingBuffer();
          if (currentRun.world.ring) resetReplayAnchor(currentRun);
        }
        finishStart(currentRun);
      },
    );
  }

  channel.on('init', init);
  channel.on('snapshot', (m) => {
    if (m.name === 'input') run?.input.receive(m);
  });
  let ringLoadSeq = 0;

  type SetRingMessage = Extract<MainToSim, { type: 'setRing' }>;

  function placePlayerOnRing(targetRun: Running, m: SetRingMessage): void {
    // Place the player onto generated terrain (or clear flight if altM is above ground)
    // unless `?flags=fly` explicitly requested starting in debug fly mode.
    if (!targetRun.world.flags.has('fly') && isFullRingSpec(m.spec)) {
      // Allow a ring-width coastal search when landing without an explicit alt= so fresh
      // arrivals over a wide sea still land on dry walkable ground (fresh-start-on-the-ground).
      const searchM = Math.max(512, m.spec.widthM * 0.48);
      placePlayer(
        targetRun.world,
        defaultGroundForRing(m.spec),
        m.spawn,
        m.look,
        m.altM === undefined
          ? { maxSearchRadiusM: searchM }
          : { altM: m.altM, maxSearchRadiusM: searchM },
      );
    }
  }

  channel.on('setRing', (m) => {
    if (
      !run ||
      !m.spec ||
      typeof m.spec !== 'object' ||
      Array.isArray(m.spec) ||
      !Number.isFinite(m.spec.circumferenceM) ||
      !(m.spec.circumferenceM > 0) ||
      !Number.isFinite(m.spec.widthM) ||
      !(m.spec.widthM > 0) ||
      !m.spawn ||
      typeof m.spawn !== 'object' ||
      Array.isArray(m.spawn) ||
      !Array.isArray(m.look)
    ) {
      return;
    }
    const seq = ++ringLoadSeq;
    const targetRun = run;
    const prevRepairs = getArtificialRepairedMask(targetRun.world);
    const prevRing = targetRun.world.ring;
    setRing(targetRun.world, m.spec, m.spawn, m.look, m.altM);
    // A new ring (including a same-seed class swap or geometry/light change) gets its own ring
    // time; only an identical ring re-sent keeps its clock and preview (#5322).
    const reanchoredRealClock =
      wantedClockMode === 'real' &&
      (clockMode(targetRun.world.clock) !== 'real' ||
        !isSameRingForClock(prevRing, targetRun.world.ring));
    if (reanchoredRealClock) {
      applyClockMode(targetRun);
    }
    const nextRepairs = getArtificialRepairedMask(targetRun.world);
    if (prevRepairs !== nextRepairs) {
      channel.send({ v: 1, type: 'artificialRepairs', repairedMask: nextRepairs });
    }
    const deferGround = needsWorldGeneratorLoad(m.spec);
    if (!deferGround) {
      placePlayerOnRing(targetRun, m);
      if (reanchoredRealClock) {
        writeViewSnapshot(targetRun);
        sendView(targetRun.world);
      }
    }
    const nextDigKey = isFullRingSpec(m.spec) ? safeRingKeyForDig(m.spec) : null;
    if (nextDigKey !== activeDigRingKey) digRelay = null;
    activeDigRingKey = nextDigKey;
    targetRun.sidekickBridge?.onRingChanged(targetRun.world);
    if (pendingDigMessages.length > 0 && isFullRingSpec(m.spec)) {
      const queued = pendingDigMessages.splice(0);
      for (let i = 0; i < queued.length; i++) {
        const item = queued[i];
        if (item) handleDigSimPayload(item);
      }
    }
    resetReplayAnchor(targetRun);

    if (deferGround) {
      void ensureGeneratorForSpec(m.spec)
        .catch((err: unknown) => {
          obs.error(err, { kind: 'sim.generator.load', generator: m.spec.generator ?? 'auto' });
        })
        .then(() => {
          if (disposed || run !== targetRun || targetRun.stopped || ringLoadSeq !== seq) return;
          // `setRing` already ended any earlier path (its teleport), so a path here was started for this ring while its generator loaded (a benchmark's `followPath`); the deferred ground placement teleports too, and must not end that path without `pathDone`.
          const path = targetRun.world.path;
          placePlayerOnRing(targetRun, m);
          targetRun.world.path = path;
          writeViewSnapshot(targetRun);
          sendView(targetRun.world);
          resetReplayAnchor(targetRun);
        });
    }
  });
  channel.on('setTimeScale', (m) => {
    if (!run) return;
    setTimeScale(run.world.clock, m.x);
    resetReplayAnchor(run);
  });
  channel.on('setTime', (m) => {
    if (!run) return;
    setTime(run.world.clock, m.timeS);
    resetReplayAnchor(run);
  });
  channel.on('setClockMode', (m) => {
    wantedClockMode = m.mode === 'real' ? 'real' : 'free';
    if (!run) return;
    applyClockMode(run, m.nowMs);
    writeViewSnapshot(run);
    if (run.world.ring) sendView(run.world);
    resetReplayAnchor(run);
  });
  channel.on('returnToNow', () => {
    if (!run) return;
    returnToNow(run.world.clock);
    writeViewSnapshot(run);
    if (run.world.ring) sendView(run.world);
    resetReplayAnchor(run);
  });
  channel.on('setSpin', (m) => {
    if (!run || !Number.isFinite(m.spinMps)) return;
    setSpin(run.world, m.spinMps);
    writeViewSnapshot(run);
    sendView(run.world);
    resetReplayAnchor(run);
  });
  channel.on('teleport', (m) => {
    if (
      !run ||
      !m.pos ||
      typeof m.pos !== 'object' ||
      Array.isArray(m.pos) ||
      !Array.isArray(m.look)
    ) {
      return;
    }
    teleport(run.world, m.pos, m.look);
    resetReplayAnchor(run);
  });
  function applyDebugHop(r: Running, hop: DebugHop): boolean {
    if (!hop || typeof hop !== 'object') return false;
    const { world } = r;
    const ring = world.ring;
    if (!ring) return false;
    const cur = world.view.pos;
    const look: readonly [number, number] = [world.view.yaw, world.view.pitch];
    switch (hop.kind) {
      case 'ground':
        if (isCraftMounted(world)) dismountCraft(world);
        dryWaterState(getWaterState(world));
        placePlayer(
          world,
          getPlayerGround(world, ring),
          { ts0: cur.ts0, s: cur.s, u: cur.u, h: 0 },
          look,
          { water: waterEnabled(world) ? activeWater(world) : null },
        );
        break;
      case 'offset': {
        const ds = hop.ds ?? 0;
        const du = hop.du ?? 0;
        const dh = hop.dh ?? 0;
        if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) return false;
        const nextS = cur.s + ds;
        const nextU = cur.u + du;
        const nextH = cur.h + dh;
        if (!Number.isFinite(nextS) || !Number.isFinite(nextU) || !Number.isFinite(nextH)) {
          return false;
        }
        const target = wrapPos({ ts0: cur.ts0, s: nextS, u: nextU, h: nextH }, ring.circumferenceM);
        const floorH = sampleFlyFloorH(
          getPlayerGround(world, ring),
          target,
          ring.circumferenceM,
          target.h,
        );
        if (Number.isFinite(floorH) && target.h < floorH) target.h = floorH;
        setMode(world, 'fly');
        dryWaterState(getWaterState(world));
        teleport(world, target, look);
        break;
      }
      case 'altitude': {
        if (!Number.isFinite(hop.altM)) return false;
        const target = wrapPos(
          { ts0: cur.ts0, s: cur.s, u: cur.u, h: hop.altM },
          ring.circumferenceM,
        );
        const floorH = sampleFlyFloorH(
          getPlayerGround(world, ring),
          target,
          ring.circumferenceM,
          target.h,
        );
        if (Number.isFinite(floorH) && target.h < floorH) target.h = floorH;
        setMode(world, 'fly');
        dryWaterState(getWaterState(world));
        teleport(world, target, look);
        break;
      }
      default:
        return false;
    }
    writeViewSnapshot(r);
    sendView(world);
    return true;
  }

  channel.on('setMode', (m) => {
    if (!run || (m.mode !== 'walk' && m.mode !== 'fly')) return;
    setMode(run.world, m.mode);
    resetReplayAnchor(run);
  });
  channel.on('setFlySpeed', (m) => {
    if (!run || !Number.isFinite(m.speedLog10)) return;
    // Consume any wheel/speed-key accumulator already published before this preset message so
    // the next tick does not apply an earlier delta on top of the explicit preset (#432).
    if (run.input.read(readInput, scratchInput)) copyInput(scratchInput, inputState);
    if (run.world.input.primed) {
      run.world.input.cur.wheelAccum = inputState.wheelAccum;
    }
    setFlySpeed(run.world.fly, m.speedLog10);
    resetReplayAnchor(run);
  });
  channel.on('debugHop', (m) => {
    if (!run) return;
    if (applyDebugHop(run, m)) {
      resetReplayAnchor(run);
    }
  });
  channel.on('followPath', (m) => {
    if (!run || !Array.isArray(m.keyframes)) return;
    startPath(run.world, m.keyframes);
    resetReplayAnchor(run);
  });
  channel.on('loadAtlas', (m) => {
    if (!run) return;
    const snapshot = handleLoadAtlas(run.world, m.snapshot);
    if (snapshot) channel.send({ v: 1, type: 'atlas', snapshot });
  });
  channel.on('setWaypoint', (m) => {
    if (run) handleSetWaypoint(run.world, m.pos, m.label, m.feature);
  });
  channel.on('clearWaypoint', (m) => {
    if (run) handleClearWaypoint(run.world, m.id);
  });
  channel.on('repairArtificialSegment', (m) => {
    if (run?.world.ring?.light?.kind !== 'artificial' || !Number.isSafeInteger(m.segmentIndex)) {
      return;
    }
    const { mask, changed } = repairArtificialSegment(run.world, m.segmentIndex);
    if (changed) channel.send({ v: 1, type: 'artificialRepairs', repairedMask: mask });
  });
  channel.on('exportCrashReplay', (m) => {
    const safeId = Number.isFinite(m.id) ? m.id : 0;
    if (!run) {
      channel.send({ v: 1, type: 'crashReplay', id: safeId, encoded: '', byteLength: 0 });
      return;
    }
    emitReplaySnapshot(run, safeId);
  });
  channel.on('setCraftTier', (m) => {
    if (!run?.world.flags.has(CRAFT_FLAG) || !isCraftTier(m.tier)) return;
    setCraftTier(run.world, m.tier);
    writeViewSnapshot(run);
    sendView(run.world);
    const rt = peekCraftRuntime(run.world);
    if (rt) emitCraftTelemetry(run, rt);
    resetReplayAnchor(run);
  });
  channel.on('forecastMigrations', (m) => {
    // #5053: the Upcoming panel asks when migrations pass its watched places. Always answer,
    // with `available: false` before init or while ecology is off, so the page never waits.
    const ctx = run ? migrationForecastContext(run.world) : null;
    channel.send({ v: 1, type: 'migrationForecast', ...forecastMigrations(ctx, m) });
  });
  channel.on('hullWalk', (m) => {
    // #4954: route hull-walk hatch cycling, tether recall, and comfort settings lazily.
    if (!run?.world.flags.has(HULL_WALK_FLAG_NAME) || !run.hullWalkMod) return;
    const mod = run.hullWalkMod;
    const world = run.world;
    if (m.op === 'setComfort') {
      mod.setHullWalkComfort(world, m.comfort);
      emitHullWalkState(run, mod.isHullWalkActive(world));
      return;
    }
    if (m.op === 'recall') {
      if (mod.triggerTetherReturn(world)) {
        emitHullWalkState(run, true);
      }
      return;
    }
    if (m.op === 'exit') {
      if (mod.exitHullWalk(world)) {
        writeViewSnapshot(run);
        sendView(world);
        emitHullWalkState(run, true);
        resetReplayAnchor(run);
      }
      return;
    }
    if (m.op === 'enter' && world.ring && !mod.isHullWalkActive(world)) {
      const provider = mod.createWorldgenHatchesProvider(world.ring);
      const near = provider
        ? provider(world.view.pos, mod.DEFAULT_HULL_TETHER_CONFIG.hatchCheckpointRadiusM)
        : [];
      const hatch = near[0];
      if (hatch && mod.enterHullWalk(world, hatch)) {
        writeViewSnapshot(run);
        sendView(world);
        emitHullWalkState(run, true);
        resetReplayAnchor(run);
      }
    }
  });
  channel.on('setCraftOptions', (m) => {
    if (!run?.world.flags.has(CRAFT_FLAG)) return;
    if (typeof m.reducedMotion === 'boolean') {
      setCraftReducedMotion(run.world, m.reducedMotion);
    }
    const rt = getOrCreateCraftRuntime(run.world);
    emitCraftTelemetry(run, rt);
  });
  channel.on('sidekickSpawn', (m) => {
    if (run?.world.flags.has(SIDEKICK_FLAG_NAME)) {
      run.sidekickBridge?.handleCommand(run.world, m, flushOutbox);
    }
  });
  channel.on('sidekickTask', (m) => {
    if (run?.world.flags.has(SIDEKICK_FLAG_NAME)) {
      run.sidekickBridge?.handleCommand(run.world, m, flushOutbox);
    }
  });
  channel.on('sidekickUndo', (m) => {
    if (run?.world.flags.has(SIDEKICK_FLAG_NAME)) {
      run.sidekickBridge?.handleCommand(run.world, m, flushOutbox);
    }
  });
  channel.on('sidekickRecall', (m) => {
    if (run?.world.flags.has(SIDEKICK_FLAG_NAME)) {
      run.sidekickBridge?.handleCommand(run.world, m, flushOutbox);
    }
  });
  channel.on('resolveRefs', (m) => {
    if (!run?.world.flags.has(SIDEKICK_FLAG_NAME)) return;
    const reply = run.sidekickBridge?.handleResolveRefs(run.world, m);
    if (reply) channel.send(reply);
  });

  return {
    get world() {
      return run?.world ?? null;
    },
    stop() {
      disposed = true;
      pendingSidekickSession = null;
      pendingDigMessages.length = 0;
      closeDiggingPort();
      try {
        const removable = scope as WorkerScope & {
          removeEventListener?: (type: string, listener: EventListener) => void;
        };
        removable.removeEventListener?.('message', onDiggingPortHandoff as EventListener);
        removable.removeEventListener?.('message', onCameraFovMessage as EventListener);
        removable.removeEventListener?.('message', onSidekickSessionMessage as EventListener);
        removable.removeEventListener?.('message', onSidekickPlaceMessage as EventListener);
      } catch {
        // Isolate scope listener cleanup failures.
      }
      if (run) {
        run.stopped = true;
        run.sidekickBridge?.dispose(run.world);
        clearTimeout(run.timer);
        run.timer = undefined;
      }
      channel.close();
    },
  };
}
