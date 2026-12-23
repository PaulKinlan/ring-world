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
  emptyInputState,
  emptyViewState,
  INPUT_SNAPSHOT_BYTES,
  type InputState,
  isCraftTier,
  type MainToSim,
  readInput,
  type SimInit,
  type SimToMain,
  tickMetric,
  VIEW_SNAPSHOT_BYTES,
  type ViewState,
  type WorkerScope,
} from '@arcward/core';
import { initObs, installWorkerErrorHooks, obs } from '@arcward/obs';
import { Channel, type PortLike, SnapshotReader, SnapshotWriter } from '@arcward/transport';
import {
  type ClockMode,
  clockMode,
  enterFreeTime,
  enterRealTime,
  isPreviewing,
  returnToNow,
  setTime,
  setTimeScale,
  syncRingClock,
} from './clock/clock.ts';
import { type LoopStep, TickLoop } from './core/loop.ts';
import { startPath } from './core/path.ts';
import { copyInput, type LookConsumed, stepWorld, TICK_HZ, TICK_S } from './core/sim.ts';
import {
  discoverCoreSystems,
  discoverLazySystems,
  enabledLazySystems,
} from './core/systems-lazy.ts';
import {
  handleLazyAtlasLoad,
  handleLazyClearWaypoint,
  handleLazyForecastMigrations,
  handleLazyWaypoint,
} from './core/worker-lazy.ts';
import {
  type CameraFovSimMessage,
  createChannelPortSkippingSideband,
  type DiggingSimPortMessage,
  type DiggingSimPortPayload,
  isCameraFovSimMessage,
  isDiggingSimPortMessage,
  isServerOffsetMessage,
  isSidekickPlaceSimMessage,
  isSidekickSelectSimMessage,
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
  setSpin,
  teleport,
} from './core/world.ts';
import {
  getOrCreateCraftRuntime,
  peekCraftRuntime,
  setCraftReducedMotion,
  setCraftTier,
} from './craft/state.ts';
import { createLazyDiggingPortHost } from './digging/worker-port-lazy.ts';
import { setFlySpeed } from './fly/fly.ts';
import { CRASH_REPLAY_FLAG } from './replay/types.ts';
import { repairArtificialSegment } from './survey/artificial-state.ts';
import {
  applyDebugHopOnRun,
  handleHullWalkMessage,
  handleSetRingMessage,
  loadWorkerOptionalModules,
} from './worker-actions.ts';
import {
  CRAFT_TELEMETRY_EVERY,
  emitRunCraftTelemetry,
  emitRunHullWalkState,
  emitRunReplaySnapshot,
  HULL_WALK_FLAG_NAME,
  IN_TYPES,
  maybeEmitRunCraftTelemetry,
  type Running,
  resetRunReplayAnchor,
  SIDEKICK_FLAG_NAME,
  type SimWorkerHandle,
  type SimWorkerOptions,
  sendRunView,
  VIEW_MESSAGE_EVERY,
  writeRunViewSnapshot,
} from './worker-shared.ts';

export {
  type CameraFovSimMessage,
  CRAFT_TELEMETRY_EVERY,
  type DiggingSimPortMessage,
  type DiggingSimPortPayload,
  isCameraFovSimMessage,
  isDiggingSimPortMessage,
  isSidekickPlaceSimMessage,
  isSidekickSessionSimMessage,
  type SidekickPlaceSimMessage,
  type SidekickSessionSimMessage,
  type SimWorkerHandle,
  type SimWorkerOptions,
  type TrustedSidekickSession,
  VIEW_MESSAGE_EVERY,
};

export function startSimWorker(scope: WorkerScope, opts: SimWorkerOptions = {}): SimWorkerHandle {
  const channel = new Channel<MainToSim, SimToMain>(createChannelPortSkippingSideband(scope), {
    types: IN_TYPES,
  });
  let run: Running | null = null;
  let disposed = false;
  const digHost = createLazyDiggingPortHost(
    () => run?.world ?? null,
    () => disposed,
  );
  let pendingFovRad: number | null = null;
  let pendingSidekickSession: TrustedSidekickSession | null = normalizeTrustedSidekickSession(
    opts.sidekickSession,
  );
  const inputState: InputState = emptyInputState();
  const scratchInput: InputState = emptyInputState();
  const viewState: ViewState = emptyViewState();
  const consumed: LookConsumed = { x: 0, y: 0 };
  const step: LoopStep = { ticks: 0, droppedMs: 0 };
  const tickHist = obs.hist(tickMetric('sim'));

  const onDiggingPortMessage = (ev: MessageEvent): void => {
    const clean = sanitizeDigSimPayload(ev?.data);
    if (clean) digHost.handlePayload(clean);
  };

  const onDiggingPortHandoff = (ev: MessageEvent): void => {
    if (disposed || !isDiggingSimPortMessage(ev?.data)) return;
    digHost.bindPort(ev.data.port, onDiggingPortMessage);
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
      writeRunViewSnapshot(run, viewState, consumed);
    }
  };

  const onSidekickSessionMessage = (ev: MessageEvent): void => {
    if (disposed || !isSidekickSessionSimMessage(ev?.data)) return;
    pendingSidekickSession = normalizeTrustedSidekickSession(ev.data);
    if (run && !run.stopped) {
      run.sidekickBridge?.setSession(run.world, pendingSidekickSession);
    }
  };

  const onSidekickSelectMessage = (ev: MessageEvent): void => {
    if (disposed || !run || run.stopped || !isSidekickSelectSimMessage(ev?.data)) return;
    run.sidekickBridge?.handleSelect(run.world, ev.data);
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
    scope.addEventListener('message', onServerOffset as EventListener);
    scope.addEventListener('message', onSidekickSessionMessage as EventListener);
    scope.addEventListener('message', onSidekickPlaceMessage as EventListener);
    scope.addEventListener('message', onSidekickSelectMessage as EventListener);
  } catch {
    // Isolate worker scope listener registration failures.
  }

  /** The mode main asked for (61). Kept here so a ring set later, or swapped, enters it too. */
  let wantedClockMode: ClockMode = 'free';

  let serverOffsetMs = 0;
  const realNowMs = (): number => Date.now() + serverOffsetMs;

  function onServerOffset(ev: MessageEvent): void {
    if (disposed || !isServerOffsetMessage(ev?.data)) return;
    if (serverOffsetMs === ev.data.__arcwardServerOffsetMs) return;
    serverOffsetMs = ev.data.__arcwardServerOffsetMs;
    if (!run || wantedClockMode !== 'real') return;
    const clock = run.world.clock;
    const preview = isPreviewing(clock) ? clock.timeS : null;
    if (!syncRingClock(clock, realNowMs(), 0)) return;
    // Keep a link's requested sky time and the user's preview speed across calibration.
    if (preview !== null) setTime(clock, preview);
    writeRunViewSnapshot(run, viewState, consumed);
    if (run.world.ring) sendRunView(run, channel);
    resetRunReplayAnchor(run, consumed);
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

  const flushOutbox = (world: Running['world']): void => {
    digHost.relayIfNeeded(world, SIDEKICK_FLAG_NAME);
    for (let i = 0; i < world.outbox.length; i++) channel.send(world.outbox[i] as SimToMain);
    world.outbox.length = 0;
  };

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
          if (replay.hasAnchor) emitRunReplaySnapshot(r, channel, 0);
          throw err;
        }
        if (world.ring) {
          if (!replay.hasAnchor) {
            resetRunReplayAnchor(r, consumed);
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
    } finally {
      obs.end(span);
    }
    tickHist.add(performance.now() - t0);
    writeRunViewSnapshot(r, viewState, consumed);
    flushOutbox(world);
    if (world.ring && world.tick % VIEW_MESSAGE_EVERY === 0) sendRunView(r, channel);
    if (world.flags.has(CRAFT_FLAG)) maybeEmitRunCraftTelemetry(r, channel);
    if (r.hullWalkMod && world.flags.has(HULL_WALK_FLAG_NAME)) emitRunHullWalkState(r, channel);
    obs.frame();
  }

  function pump(): void {
    const r = run;
    if (!r || r.stopped) return;
    // Ring time follows the real clock (61): correct it after a hidden tab or dropped ticks.
    if (wantedClockMode === 'real' && syncRingClock(r.world.clock, realNowMs())) {
      resetRunReplayAnchor(r, consumed);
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
      attachDroppedPack: null,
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

    loadWorkerOptionalModules(
      currentRun,
      coreSystems,
      pendingLazy,
      needReplay,
      needHullWalk,
      needSidekick,
      consumed,
      () => pendingSidekickSession,
      () => !disposed && run === currentRun && !currentRun.stopped,
      finishStart,
      (message) => (scope as unknown as PortLike).postMessage(message),
    );
  }

  channel.on('init', init);
  channel.on('snapshot', (m) => {
    if (m.name === 'input') run?.input.receive(m);
  });
  let ringLoadSeq = 0;

  channel.on('setRing', (m) => {
    const targetRun = run;
    handleSetRingMessage(
      targetRun,
      m,
      () => ++ringLoadSeq,
      (seq) =>
        !disposed &&
        targetRun !== null &&
        run === targetRun &&
        !targetRun.stopped &&
        ringLoadSeq === seq,
      wantedClockMode,
      applyClockMode,
      (targetRing, nextDigKey) => digHost.onRingChanged(targetRing, nextDigKey),
      channel,
      viewState,
      consumed,
    );
  });
  channel.on('setTimeScale', (m) => {
    if (!run) return;
    setTimeScale(run.world.clock, m.x);
    resetRunReplayAnchor(run, consumed);
  });
  channel.on('setTime', (m) => {
    if (!run) return;
    setTime(run.world.clock, m.timeS);
    resetRunReplayAnchor(run, consumed);
  });
  channel.on('setClockMode', (m) => {
    wantedClockMode = m.mode === 'real' ? 'real' : 'free';
    if (!run) return;
    applyClockMode(run, m.nowMs);
    writeRunViewSnapshot(run, viewState, consumed);
    if (run.world.ring) sendRunView(run, channel);
    resetRunReplayAnchor(run, consumed);
  });
  channel.on('returnToNow', () => {
    if (!run) return;
    returnToNow(run.world.clock);
    writeRunViewSnapshot(run, viewState, consumed);
    if (run.world.ring) sendRunView(run, channel);
    resetRunReplayAnchor(run, consumed);
  });
  channel.on('setSpin', (m) => {
    if (!run || !Number.isFinite(m.spinMps)) return;
    setSpin(run.world, m.spinMps);
    writeRunViewSnapshot(run, viewState, consumed);
    sendRunView(run, channel);
    resetRunReplayAnchor(run, consumed);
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
    resetRunReplayAnchor(run, consumed);
  });
  channel.on('setMode', (m) => {
    if (!run || (m.mode !== 'walk' && m.mode !== 'fly')) return;
    setMode(run.world, m.mode);
    resetRunReplayAnchor(run, consumed);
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
    resetRunReplayAnchor(run, consumed);
  });
  channel.on('debugHop', (m) => {
    if (!run) return;
    if (applyDebugHopOnRun(run, m, channel, viewState, consumed)) {
      resetRunReplayAnchor(run, consumed);
    }
  });
  channel.on('followPath', (m) => {
    if (!run || !Array.isArray(m.keyframes)) return;
    startPath(run.world, m.keyframes);
    resetRunReplayAnchor(run, consumed);
  });
  channel.on('loadAtlas', (m) => handleLazyAtlasLoad(run, m, () => run, channel));
  channel.on('setWaypoint', (m) => handleLazyWaypoint(run, m, () => run));
  channel.on('clearWaypoint', (m) => handleLazyClearWaypoint(run, m.id, () => run));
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
    emitRunReplaySnapshot(run, channel, safeId);
  });
  channel.on('setCraftTier', (m) => {
    if (!run?.world.flags.has(CRAFT_FLAG) || !isCraftTier(m.tier)) return;
    setCraftTier(run.world, m.tier);
    writeRunViewSnapshot(run, viewState, consumed);
    sendRunView(run, channel);
    const rt = peekCraftRuntime(run.world);
    if (rt) emitRunCraftTelemetry(run, rt, channel);
    resetRunReplayAnchor(run, consumed);
  });
  // #5053: Upcoming panel asks when migrations pass watched places (`available: false` when ecology is off).
  channel.on('forecastMigrations', (m) => handleLazyForecastMigrations(run, m, () => run, channel));
  channel.on('hullWalk', (m) => handleHullWalkMessage(run, m, channel, viewState, consumed));
  channel.on('setCraftOptions', (m) => {
    if (!run?.world.flags.has(CRAFT_FLAG)) return;
    if (typeof m.reducedMotion === 'boolean') {
      setCraftReducedMotion(run.world, m.reducedMotion);
    }
    const rt = getOrCreateCraftRuntime(run.world);
    emitRunCraftTelemetry(run, rt, channel);
  });
  channel.on('sidekickBuildJob', (m) => {
    if (run?.world.ring) run.sidekickBridge?.handleCommand(run.world, m, flushOutbox);
  });
  channel.on('sidekickJobStop', (m) => {
    if (run?.world.ring) run.sidekickBridge?.handleCommand(run.world, m, flushOutbox);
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
      digHost.dispose(onDiggingPortMessage);
      try {
        const removable = scope as WorkerScope & {
          removeEventListener?: (type: string, listener: EventListener) => void;
        };
        removable.removeEventListener?.('message', onDiggingPortHandoff as EventListener);
        removable.removeEventListener?.('message', onCameraFovMessage as EventListener);
        removable.removeEventListener?.('message', onServerOffset as EventListener);
        removable.removeEventListener?.('message', onSidekickSessionMessage as EventListener);
        removable.removeEventListener?.('message', onSidekickPlaceMessage as EventListener);
        removable.removeEventListener?.('message', onSidekickSelectMessage as EventListener);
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
