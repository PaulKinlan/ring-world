// Lazy feature loader, player ring placement, debug hop handler, and hull-walk
// message routing for the sim worker (`packages/sim/src/worker.ts`).
import type { DebugHop, MainToSim, ViewState } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ensureGeneratorForSpec, needsWorldGeneratorLoad } from '@arcward/worldgen';
import { type ClockMode, clockMode, isSameRingForClock } from './clock/clock.ts';
import { wrapPos } from './core/pos.ts';
import { isSameRingSpec } from './core/ring-spec-eq.ts';
import type { LookConsumed } from './core/sim.ts';
import { type LazySystemEntry, sortSystems } from './core/systems-lazy.ts';
import type { System } from './core/types.ts';
import type { TrustedSidekickSession } from './core/worker-sideband.ts';
import { setMode, setRing, teleport } from './core/world.ts';
import { dismountCraft, isCraftMounted } from './craft/state.ts';
import { loadWorkerPortModule } from './digging/worker-port-lazy.ts';
import { sampleFlyFloorH } from './fly/fly.ts';
import { clampInside, interiorBoundsInto } from './fly/interior.ts';
import {
  defaultGroundForRing,
  getPlayerGround,
  isFullRingSpec,
  placePlayer,
} from './player/system.ts';
import { getArtificialRepairedMask } from './survey/artificial-state.ts';
import { activeWater, dryWaterState, getWaterState, waterEnabled } from './water/state.ts';
import {
  emitRunHullWalkState,
  HULL_WALK_FLAG_NAME,
  type HullWalkModule,
  type ReplayModule,
  type Running,
  resetRunReplayAnchor,
  type SidekickWorkerModule,
  type SimWorkerChannel,
  safeRingKeyForDig,
  sendRunView,
  writeRunViewSnapshot,
} from './worker-shared.ts';

type SetRingMessage = Extract<MainToSim, { type: 'setRing' }>;
type HullWalkMessage = Extract<MainToSim, { type: 'hullWalk' }>;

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

export function handleSetRingMessage(
  targetRun: Running | null,
  m: SetRingMessage,
  nextRingLoadSeq: () => number,
  isLatestLoadSeq: (seq: number) => boolean,
  wantedClockMode: ClockMode,
  applyClockMode: (r: Running) => void,
  onDigRingChanged: (ring: SetRingMessage['spec'], digKey: string | null) => void,
  channel: SimWorkerChannel,
  viewState: ViewState,
  consumed: Readonly<LookConsumed>,
): void {
  if (
    !targetRun ||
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
  const seq = nextRingLoadSeq();
  const prevRepairs = getArtificialRepairedMask(targetRun.world);
  const prevRing = targetRun.world.ring;
  const sameRingSpec = prevRing !== null && isSameRingSpec(prevRing, m.spec);
  const targetRing = sameRingSpec ? prevRing : m.spec;
  setRing(targetRun.world, targetRing, m.spawn, m.look, m.altM);
  // Re-anchor clock only when ring timing/geometry differs (#5322, #6336).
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
  const deferGround = needsWorldGeneratorLoad(targetRing);
  if (!deferGround) {
    placePlayerOnRing(targetRun, m);
    if (reanchoredRealClock) {
      writeRunViewSnapshot(targetRun, viewState, consumed);
      sendRunView(targetRun, channel);
    }
  }
  const nextDigKey = isFullRingSpec(targetRing) ? safeRingKeyForDig(targetRing) : null;
  targetRun.sidekickBridge?.onRingChanged(targetRun.world);
  onDigRingChanged(targetRing, nextDigKey);
  resetRunReplayAnchor(targetRun, consumed);

  if (deferGround) {
    void ensureGeneratorForSpec(m.spec)
      .catch((err: unknown) => {
        obs.error(err, { kind: 'sim.generator.load', generator: m.spec.generator ?? 'auto' });
      })
      .then(() => {
        if (!isLatestLoadSeq(seq)) return;
        // `setRing` already ended any earlier path (its teleport), so a path here was started for this ring while its generator loaded (a benchmark's `followPath`); the deferred ground placement teleports too, and must not end that path without `pathDone`.
        const path = targetRun.world.path;
        placePlayerOnRing(targetRun, m);
        targetRun.world.path = path;
        writeRunViewSnapshot(targetRun, viewState, consumed);
        sendRunView(targetRun, channel);
        resetRunReplayAnchor(targetRun, consumed);
      });
  }
}

export function loadWorkerOptionalModules(
  currentRun: Running,
  coreSystems: readonly System[],
  pendingLazy: readonly LazySystemEntry[],
  needReplay: boolean,
  needHullWalk: boolean,
  needSidekick: boolean,
  consumed: Readonly<LookConsumed>,
  getPendingSidekickSession: () => TrustedSidekickSession | null,
  canApply: () => boolean,
  finishStart: (r: Running) => void,
  postParts: (message: unknown) => void,
): void {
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
  // Sidekick ticks write directly to the dig log. Make port commands synchronous
  // before the first tick, or a deferred player edit can drain both edits as local.
  const sidekickLoad: Promise<SidekickWorkerModule | null> = needSidekick
    ? Promise.all([import('./sidekick-worker.ts'), loadWorkerPortModule()])
        .then(([bridge]) => bridge)
        .catch((err: unknown) => {
          obs.error(err, { kind: 'sim.sidekick.load' });
          return null;
        })
    : Promise.resolve(null);

  void Promise.all([Promise.all(systemLoads), replayLoad, hullWalkLoad, sidekickLoad]).then(
    ([loadedResults, replayMod, hullWalkMod, sidekickMod]) => {
      if (!canApply()) return;
      const seenNames = new Set(coreSystems.map((s) => s.name));
      const extras: System[] = [];
      for (const res of loadedResults) {
        if (res.error !== null) {
          obs.error(res.error, { kind: 'sim.system.load', system: res.entry.id });
          continue;
        }
        const sys = res.mod?.system;
        if (!sys || typeof sys !== 'object' || typeof sys.tick !== 'function') {
          obs.error(new Error(`sim system "${res.entry.id}" does not export a valid \`system\``), {
            kind: 'sim.system.load',
            system: res.entry.id,
          });
          continue;
        }
        if (typeof res.mod?.attachDroppedPackViewMarker === 'function')
          currentRun.attachDroppedPack = res.mod.attachDroppedPackViewMarker;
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
        const bridge = sidekickMod.createSidekickWorkerBridge({ postParts });
        currentRun.sidekickBridge = bridge;
        if (currentRun.world.ring) bridge.onRingChanged(currentRun.world);
        const pendingSession = getPendingSidekickSession();
        if (pendingSession) bridge.setSession(currentRun.world, pendingSession);
      }
      if (extras.length > 0) currentRun.systems = sortSystems([...coreSystems, ...extras]);
      if (replayMod) {
        currentRun.replayMod = replayMod;
        currentRun.replay = new replayMod.InputRingBuffer();
        if (currentRun.world.ring) resetRunReplayAnchor(currentRun, consumed);
      }
      finishStart(currentRun);
    },
  );
}

export function applyDebugHopOnRun(
  r: Running,
  hop: DebugHop,
  channel: SimWorkerChannel,
  viewState: ViewState,
  consumed: Readonly<LookConsumed>,
): boolean {
  if (!hop || typeof hop !== 'object') return false;
  const { world } = r;
  const ring = world.ring;
  if (!ring) return false;
  const cur = world.view.pos;
  const look: readonly [number, number] = [world.view.yaw, world.view.pitch];
  const bounds = interiorBoundsInto(ring, { maxAbsU: 0, maxH: 0 });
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
      clampInside(target, bounds);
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
      clampInside(target, bounds);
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
  writeRunViewSnapshot(r, viewState, consumed);
  sendRunView(r, channel);
  return true;
}

export function handleHullWalkMessage(
  r: Running | null,
  m: HullWalkMessage,
  channel: SimWorkerChannel,
  viewState: ViewState,
  consumed: Readonly<LookConsumed>,
): void {
  // #4954: route hull-walk hatch cycling, tether recall, and comfort settings lazily.
  if (!r?.world.flags.has(HULL_WALK_FLAG_NAME) || !r.hullWalkMod) return;
  const mod = r.hullWalkMod;
  const world = r.world;
  if (m.op === 'setComfort') {
    mod.setHullWalkComfort(world, m.comfort);
    emitRunHullWalkState(r, channel, mod.isHullWalkActive(world));
    return;
  }
  if (m.op === 'recall') {
    if (mod.triggerTetherReturn(world)) {
      emitRunHullWalkState(r, channel, true);
    }
    return;
  }
  if (m.op === 'exit') {
    if (mod.exitHullWalk(world)) {
      writeRunViewSnapshot(r, viewState, consumed);
      sendRunView(r, channel);
      emitRunHullWalkState(r, channel, true);
      resetRunReplayAnchor(r, consumed);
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
      writeRunViewSnapshot(r, viewState, consumed);
      sendRunView(r, channel);
      emitRunHullWalkState(r, channel, true);
      resetRunReplayAnchor(r, consumed);
    }
  }
}
