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
import { Channel, type PortLike, SnapshotReader, SnapshotWriter } from '@arcward/transport';
import { handleClearWaypoint, handleLoadAtlas, handleSetWaypoint } from './atlas/state.ts';
import { setTime, setTimeScale } from './clock/clock.ts';
import { type LoopStep, TickLoop } from './core/loop.ts';
import { startPath } from './core/path.ts';
import { copyInput, type LookConsumed, stepWorld, TICK_HZ, TICK_S } from './core/sim.ts';
import { discoverSystems } from './core/systems.ts';
import type { System, World } from './core/types.ts';
import { createWorld, setMode, setRing, teleport } from './core/world.ts';
import {
  type CraftRuntime,
  dismountCraft,
  getOrCreateCraftRuntime,
  isCraftMounted,
  peekCraftRuntime,
  setCraftReducedMotion,
  setCraftTier,
} from './craft/state.ts';
import { setFlySpeed } from './fly/fly.ts';
import {
  defaultGroundForRing,
  getPlayerGround,
  isFullRingSpec,
  placePlayer,
} from './player/system.ts';
import {
  CRASH_REPLAY_FLAG,
  captureCrashReplayAnchor,
  encodeCrashReplay,
  InputRingBuffer,
} from './replay/index.ts';
import { getArtificialRepairedMask, repairArtificialSegment } from './survey/artificial-state.ts';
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
  'snapshot',
];

export interface SimWorkerHandle {
  /** The live world, for tests and tools in the same thread. Null until `init`. */
  readonly world: World | null;
  stop(): void;
}

interface Running {
  world: World;
  systems: readonly System[];
  input: SnapshotReader;
  view: SnapshotWriter;
  loop: TickLoop;
  replay: InputRingBuffer | null;
  craftLastTier: CraftTier;
  craftLastMounted: boolean;
  craftLastBoost: boolean;
  craftTicksSinceEmit: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  stopped: boolean;
}

export function startSimWorker(scope: WorkerScope): SimWorkerHandle {
  const channel = new Channel<MainToSim, SimToMain>(scope as unknown as PortLike, {
    types: IN_TYPES,
  });
  let run: Running | null = null;
  const inputState: InputState = emptyInputState();
  const scratchInput: InputState = emptyInputState();
  const viewState: ViewState = emptyViewState();
  const consumed: LookConsumed = { x: 0, y: 0 };
  const step: LoopStep = { ticks: 0, droppedMs: 0 };
  const tickHist = obs.hist(tickMetric('sim'));

  function writeViewSnapshot(r: Running): void {
    const { world } = r;
    const v = world.view;
    viewState.tick = world.tick >>> 0;
    viewState.timeS = world.clock.timeS;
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
    viewState.yaw = v.yaw;
    viewState.pitch = v.pitch;
    viewState.fovRad = v.fovRad;
    viewState.mode = VIEW_MODE[v.mode];
    viewState.tickTimeMs = nowEpoch();
    r.view.write(writeView, viewState);
  }

  function sendView(world: World): void {
    const p = world.view.pos;
    channel.send({
      v: 1,
      type: 'view',
      pos: { ts0: p.ts0, s: p.s, u: p.u, h: p.h },
      look: [world.view.yaw, world.view.pitch],
      timeS: world.clock.timeS,
      mode: world.view.mode,
    });
  }

  function resetReplayAnchor(r: Running): void {
    if (!r.replay || !r.world.ring) return;
    r.replay.reset(captureCrashReplayAnchor(r.world, consumed));
  }

  function emitReplaySnapshot(r: Running, id: number): void {
    if (!r.replay?.hasAnchor) {
      channel.send({ v: 1, type: 'crashReplay', id, encoded: '', byteLength: 0 });
      return;
    }
    const encoded = encodeCrashReplay(r.replay.snapshot());
    channel.send({ v: 1, type: 'crashReplay', id, encoded, byteLength: encoded.length });
  }

  function finiteZero(v: number, fallback: number): number {
    const n = Number.isFinite(v) ? v : fallback;
    return n === 0 ? 0 : n;
  }

  function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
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
      speedMps: finiteZero(rawSpeed, 0),
      velS: finiteZero(st.velS, 0),
      velU: finiteZero(st.velU, 0),
      velH: finiteZero(st.velH, 0),
      altAglM: finiteZero(st.altAglM, 0),
      energy: finiteZero(st.energy, 0),
      boostActive: st.boostActive,
      overWater: st.overWater,
      grounded: st.grounded,
      airDensity: finiteZero(st.airDensity, 0),
      effectiveG: finiteZero(st.effectiveG, 1),
      rollRad: finiteZero(st.rollRad, 0),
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
    } finally {
      obs.end(span);
    }
    tickHist.add(performance.now() - t0);
    writeViewSnapshot(r);
    for (let i = 0; i < world.outbox.length; i++) channel.send(world.outbox[i] as SimToMain);
    world.outbox.length = 0;
    if (world.ring && world.tick % VIEW_MESSAGE_EVERY === 0) sendView(world);
    if (world.flags.has(CRAFT_FLAG)) maybeEmitCraftTelemetry(r);
    obs.frame();
  }

  function pump(): void {
    const r = run;
    if (!r || r.stopped) return;
    r.loop.advance(performance.now(), step);
    if (step.droppedMs > 0) obs.count('sim.droppedMs', step.droppedMs);
    for (let i = 0; i < step.ticks; i++) {
      if (run !== r || r.stopped) return;
      tickOnce(r);
    }
    if (run !== r || r.stopped) return;
    r.timer = setTimeout(pump, r.loop.msUntilNext());
  }

  let channelClosed = false;

  function init(msg: SimInit): void {
    if (run || channelClosed) return;
    if (!isPlainObject(msg) || !isPlainObject(msg.snapshots) || !msg.snapshots.input) return;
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
    const flags = Array.isArray(msg.flags) ? msg.flags : [];
    const replayEnabled = flags.includes(CRASH_REPLAY_FLAG);
    run = {
      world: createWorld(flags),
      systems: discoverSystems(),
      input,
      view,
      loop: new TickLoop(TICK_HZ),
      replay: replayEnabled ? new InputRingBuffer() : null,
      craftLastTier: 'none',
      craftLastMounted: false,
      craftLastBoost: false,
      craftTicksSinceEmit: 0,
      timer: undefined,
      stopped: false,
    };
    obs.event('sim.ready', { systems: run.systems.map((s) => s.name), shared: view.shared });
    channel.send({ v: 1, type: 'ready' });
    pump();
  }

  channel.on('init', init);
  channel.on('snapshot', (m) => {
    if (isPlainObject(m) && m.name === 'input') run?.input.receive(m);
  });
  channel.on('setRing', (m) => {
    if (
      !run ||
      !isPlainObject(m) ||
      !isPlainObject(m.spec) ||
      !isPlainObject(m.spawn) ||
      !Array.isArray(m.look) ||
      m.look.length < 2
    ) {
      return;
    }
    const altM = m.altM !== undefined && Number.isFinite(m.altM) ? m.altM : undefined;
    const prevRepairs = getArtificialRepairedMask(run.world);
    setRing(run.world, m.spec, m.spawn, m.look, altM);
    const nextRepairs = getArtificialRepairedMask(run.world);
    if (prevRepairs !== nextRepairs) {
      channel.send({ v: 1, type: 'artificialRepairs', repairedMask: nextRepairs });
    }
    // Place the player onto generated terrain (or clear flight if altM is above ground)
    // unless `?flags=fly` explicitly requested starting in debug fly mode.
    if (!run.world.flags.has('fly') && isFullRingSpec(m.spec)) {
      // Allow a ring-width coastal search when landing without an explicit alt= so fresh
      // arrivals over a wide sea still land on dry walkable ground (fresh-start-on-the-ground).
      const searchM =
        Number.isFinite(m.spec.widthM) && m.spec.widthM > 0
          ? Math.max(512, m.spec.widthM * 0.48)
          : 512;
      placePlayer(
        run.world,
        defaultGroundForRing(m.spec),
        m.spawn,
        m.look,
        altM === undefined ? { maxSearchRadiusM: searchM } : { altM, maxSearchRadiusM: searchM },
      );
    }
    resetReplayAnchor(run);
  });
  channel.on('setTimeScale', (m) => {
    if (!run || !isPlainObject(m)) return;
    setTimeScale(run.world.clock, m.x);
    resetReplayAnchor(run);
  });
  channel.on('setTime', (m) => {
    if (!run || !isPlainObject(m)) return;
    setTime(run.world.clock, m.timeS);
    resetReplayAnchor(run);
  });
  channel.on('teleport', (m) => {
    if (
      !run ||
      !isPlainObject(m) ||
      !isPlainObject(m.pos) ||
      !Array.isArray(m.look) ||
      m.look.length < 2 ||
      !Number.isFinite(m.look[0]) ||
      !Number.isFinite(m.look[1])
    ) {
      return;
    }
    teleport(run.world, m.pos, m.look);
    resetReplayAnchor(run);
  });
  function applyDebugHop(r: Running, hop: DebugHop): void {
    const { world } = r;
    const ring = world.ring;
    if (!ring || !isPlainObject(hop)) return;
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
        if (
          !Number.isFinite(cur.ts0) ||
          !Number.isFinite(cur.s) ||
          !Number.isFinite(cur.u) ||
          !Number.isFinite(ds) ||
          !Number.isFinite(du) ||
          !Number.isFinite(dh)
        ) {
          return;
        }
        const nextS = cur.s + ds;
        const nextU = cur.u + du;
        const nextH = cur.h + dh;
        if (!Number.isFinite(nextS) || !Number.isFinite(nextU) || !Number.isFinite(nextH)) return;
        setMode(world, 'fly');
        dryWaterState(getWaterState(world));
        teleport(world, { ts0: cur.ts0, s: nextS, u: nextU, h: nextH }, look);
        break;
      }
      case 'altitude':
        if (
          !Number.isFinite(cur.ts0) ||
          !Number.isFinite(cur.s) ||
          !Number.isFinite(cur.u) ||
          !Number.isFinite(hop.altM)
        ) {
          return;
        }
        setMode(world, 'fly');
        dryWaterState(getWaterState(world));
        teleport(world, { ts0: cur.ts0, s: cur.s, u: cur.u, h: hop.altM }, look);
        break;
      default:
        return;
    }
    writeViewSnapshot(r);
    sendView(world);
  }

  channel.on('setMode', (m) => {
    if (!run || !isPlainObject(m) || (m.mode !== 'walk' && m.mode !== 'fly')) return;
    setMode(run.world, m.mode);
    resetReplayAnchor(run);
  });
  channel.on('setFlySpeed', (m) => {
    if (!run || !isPlainObject(m) || !Number.isFinite(m.speedLog10)) return;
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
    applyDebugHop(run, m);
    resetReplayAnchor(run);
  });
  channel.on('followPath', (m) => {
    if (!run || !isPlainObject(m) || !Array.isArray(m.keyframes)) return;
    startPath(run.world, m.keyframes);
    resetReplayAnchor(run);
  });
  channel.on('loadAtlas', (m) => {
    if (!run || !isPlainObject(m)) return;
    const snapshot = handleLoadAtlas(run.world, m.snapshot);
    if (snapshot) channel.send({ v: 1, type: 'atlas', snapshot });
  });
  channel.on('setWaypoint', (m) => {
    if (run && isPlainObject(m)) handleSetWaypoint(run.world, m.pos, m.label, m.feature);
  });
  channel.on('clearWaypoint', (m) => {
    if (run && isPlainObject(m)) handleClearWaypoint(run.world, m.id);
  });
  channel.on('repairArtificialSegment', (m) => {
    if (!isPlainObject(m) || run?.world.ring?.light?.kind !== 'artificial') return;
    const { mask, changed } = repairArtificialSegment(run.world, m.segmentIndex);
    if (changed) channel.send({ v: 1, type: 'artificialRepairs', repairedMask: mask });
  });
  channel.on('exportCrashReplay', (m) => {
    const id = isPlainObject(m) && Number.isFinite(m.id) ? m.id : 0;
    if (!run) {
      channel.send({ v: 1, type: 'crashReplay', id, encoded: '', byteLength: 0 });
      return;
    }
    emitReplaySnapshot(run, id);
  });
  channel.on('setCraftTier', (m) => {
    if (!run?.world.flags.has(CRAFT_FLAG) || !isPlainObject(m) || !isCraftTier(m.tier)) return;
    setCraftTier(run.world, m.tier);
    writeViewSnapshot(run);
    sendView(run.world);
    const rt = peekCraftRuntime(run.world);
    if (rt) emitCraftTelemetry(run, rt);
    resetReplayAnchor(run);
  });
  channel.on('setCraftOptions', (m) => {
    if (!run?.world.flags.has(CRAFT_FLAG) || !isPlainObject(m)) return;
    if (typeof m.reducedMotion === 'boolean') {
      setCraftReducedMotion(run.world, m.reducedMotion);
    }
    const rt = getOrCreateCraftRuntime(run.world);
    emitCraftTelemetry(run, rt);
  });

  return {
    get world() {
      return run?.world ?? null;
    },
    stop() {
      if (run) {
        run.stopped = true;
        clearTimeout(run.timer);
        run.timer = undefined;
      }
      if (!channelClosed) {
        channelClosed = true;
        channel.close();
      }
    },
  };
}
