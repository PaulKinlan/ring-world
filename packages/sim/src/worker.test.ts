import {
  CRAFT_FLAG,
  type CraftTelemetry,
  classifyMetric,
  emptyInputState,
  emptyViewState,
  INPUT_BUTTONS,
  INPUT_SNAPSHOT_BYTES,
  type MainToSim,
  type ObsPortMessage,
  type ObsRecord,
  readView,
  type SimToMain,
  tickMetric,
  VIEW_SNAPSHOT_BYTES,
  type Water,
  type WorkerScope,
  writeInput,
} from '@arcward/core';
import { flushAll, stopObs } from '@arcward/obs';
import { cylinderPresets, presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { SnapshotReader, SnapshotWriter } from '@arcward/transport';
import {
  hasWorldGenerator,
  heightAt,
  ringContext,
  unregisterWorldGenerator,
} from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isSameRingSpec } from './core/ring-spec-eq.ts';
import { DEFAULT_FOV_RAD, getBaseFovRad, horizontalFovDegToVerticalRad } from './core/world.ts';
import {
  getCraftReducedMotion,
  getCraftState,
  isCraftMounted,
  mountCraft,
  setCraftGround,
} from './craft/state.ts';
import { MAX_COMFORT_ROLL_RAD, REDUCED_MOTION_ROLL_SCALE } from './craft/tuning.ts';
import { setEcologySimOptions, stepEcologySim } from './ecology/state.ts';
import { FLY_GROUND_CLEARANCE_M } from './fly/fly.ts';
import { INTERIOR_CLEARANCE_M } from './fly/interior.ts';
import { getInventoryPack, grantPackItem, INVENTORY_FLAG } from './inventory/public.ts';
import { createFlatGround, createHeightFieldGround, EYE_HEIGHT_M } from './player/capsule.ts';
import { FALLBACK_FLIGHT_CLEARANCE_M } from './player/place.ts';
import { getPlayerGround, setPlayerGround } from './player/system.ts';
import {
  CRASH_REPLAY_FLAG,
  CRASH_REPLAY_MAX_ENCODED_BYTES,
  decodeCrashReplay,
} from './replay/index.ts';
import { getSurvivalState, SIM_SURVIVAL_FLAG } from './survival/public.ts';
import {
  DEFAULT_DEATH_OWNER,
  getDroppedPack,
  handleSurvivalBlackout,
  pickUpDroppedPack,
} from './survival-death/public.ts';
import { getWaterState, setWorldWater } from './water/state.ts';
import {
  CRAFT_TELEMETRY_EVERY,
  isCameraFovSimMessage,
  isDiggingSimPortMessage,
  type SimWorkerHandle,
  startSimWorker,
} from './worker.ts';

function fakeScope() {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const posted: unknown[] = [];
  const scope = {
    crossOriginIsolated: true,
    postMessage(data: unknown) {
      posted.push(data);
    },
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.delete(fn);
    },
  } as unknown as WorkerScope;
  return {
    scope,
    posted,
    deliver(data: unknown) {
      for (const fn of listeners) fn({ data } as MessageEvent);
    },
  };
}

describe('sim worker telemetry metrics', () => {
  let handle: SimWorkerHandle | null = null;
  let ports: MessagePort[] = [];

  afterEach(() => {
    handle?.stop();
    handle = null;
    stopObs();
    for (const p of ports) p.close();
    ports = [];
  });

  it('records tick duration under core tickMetric("sim") so the HUD classifies it', async () => {
    const { scope, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    const records: ObsRecord[] = [];
    obsCh.port1.onmessage = (ev: MessageEvent<ObsPortMessage>) => {
      if (ev.data?.type === 'obs') records.push(...ev.data.records);
    };
    obsCh.port1.start();

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });

    // Wait for 60 Hz ticks and histogram flush over MessageChannel without fixed sleeps.
    await vi.waitFor(
      () => {
        flushAll();
        expect(records.some((r) => r.k === 'hist' && r.n === tickMetric('sim'))).toBe(true);
      },
      { timeout: 2_000, interval: 5 },
    );

    const hists = records.filter((r) => r.k === 'hist');
    const simTickHist = hists.find((r) => r.n === tickMetric('sim'));
    expect(simTickHist).toBeDefined();
    expect(simTickHist?.th).toBe('sim');
    expect(simTickHist?.count).toBeGreaterThan(0);
    expect(classifyMetric('hist', tickMetric('sim'), 'sim')).toEqual({
      group: 'thread',
      budget: 'sim',
    });
    expect(hists.find((r) => r.n === 'sim.tickMs')).toBeUndefined();
  });

  it('places the player on generated worldgen terrain on setRing and updates across ring switches', () => {
    const { scope, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: [],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });

    const ringA = ringSpecFromName('tessaly-dawn', {}).spec;
    const ctxA = ringContext(ringA);
    deliver({
      v: 1,
      type: 'setRing',
      spec: ringA,
      spawn: { ts0: 0, s: 0, u: 0, h: 0 },
      look: [0, 0],
    });
    const posA = handle.world?.view.pos;
    expect(handle.world?.view.mode).toBe('walk');
    expect(posA).toBeDefined();
    if (posA) {
      const groundA = heightAt(ctxA, posA.ts0, posA.s, posA.u);
      // Eye must stand at EYE_HEIGHT_M above dry generated terrain (never underground).
      expect(groundA).toBeGreaterThan(0);
      expect(posA.h).toBeCloseTo(groundA + EYE_HEIGHT_M, 0);
    }

    // Every ring preset lands safely above generated terrain (walk on dry land or clear flight).
    for (const [classId, overrides] of Object.entries(presets)) {
      const spec = ringSpecFromName(`arrive-${classId}`, overrides).spec;
      const ctx = ringContext(spec);
      deliver({
        v: 1,
        type: 'setRing',
        spec,
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
      });
      const pos = handle.world?.view.pos;
      expect(pos).toBeDefined();
      if (pos) {
        const g = heightAt(ctx, pos.ts0, pos.s, pos.u);
        expect(pos.h).toBeGreaterThan(g);
      }
    }

    // Switching to another ring with altM clear above terrain enters fly mode at altM.
    const ringB = ringSpecFromName('amber-hollow', presets.great).spec;
    const ctxB = ringContext(ringB);
    const groundB = heightAt(ctxB, 10, 5, 0);
    const highAlt = Math.max(groundB, 0) + 250;
    deliver({
      v: 1,
      type: 'setRing',
      spec: ringB,
      spawn: { ts0: 10, s: 5, u: 0, h: 0 },
      look: [0, 0],
      altM: highAlt,
    });
    expect(handle.world?.view.mode).toBe('fly');
    expect(handle.world?.view.pos.h).toBeCloseTo(highAlt, 6);

    // Setting altM below generated terrain falls back to safe placement above terrain.
    deliver({
      v: 1,
      type: 'setRing',
      spec: ringB,
      spawn: { ts0: 10, s: 5, u: 0, h: 0 },
      look: [0, 0],
      altM: groundB - 50,
    });
    const posB2 = handle.world?.view.pos;
    expect(posB2).toBeDefined();
    if (posB2) {
      const g2 = heightAt(ctxB, posB2.ts0, posB2.s, posB2.u);
      expect(posB2.h).toBeGreaterThanOrEqual(g2 + EYE_HEIGHT_M - 0.1);
    }
  });

  it('handles setFlySpeed clamping and ignores non-finite values (#432)', () => {
    const { scope, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });

    deliver({ v: 1, type: 'setFlySpeed', speedLog10: 4.25 });
    expect(handle.world?.fly.speedLog10).toBe(4.25);
    deliver({ v: 1, type: 'setFlySpeed', speedLog10: -5 });
    expect(handle.world?.fly.speedLog10).toBe(0);
    deliver({ v: 1, type: 'setFlySpeed', speedLog10: 99 });
    expect(handle.world?.fly.speedLog10).toBe(6);
    deliver({ v: 1, type: 'setFlySpeed', speedLog10: Number.NaN });
    deliver({ v: 1, type: 'setFlySpeed', speedLog10: Number.POSITIVE_INFINITY });
    expect(handle.world?.fly.speedLog10).toBe(6);
  });

  it('executes debugHop offset, altitude, and ground against live sim pose while preserving look and clearing water (#432)', () => {
    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: [],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const world = handle.world;
    expect(world).not.toBeNull();
    if (!world) return;

    const ring = {
      circumferenceM: 64 * 1000,
      widthM: 10_000,
      radiusM: 10_000,
      gravityG: 1,
    } as never;
    const dryGround = createFlatGround(64 * 1000, 12);
    deliver({
      v: 1,
      type: 'setRing',
      spec: ring,
      spawn: { ts0: 999, s: 50, u: 25, h: 12 + EYE_HEIGHT_M },
      look: [0.4, -0.15],
    });
    setPlayerGround(world, dryGround);

    // Seed synthetic water state to confirm hops clear stale immersion before the next tick.
    const water = getWaterState(world);
    water.kind = 'river';
    water.depthM = 2.0;
    water.mode = 'swim';

    posted.length = 0;
    deliver({ v: 1, type: 'debugHop', kind: 'offset', ds: 30, du: -10, dh: 200 });
    expect(world.view.mode).toBe('fly');
    expect(world.view.pos).toEqual({ ts0: 0, s: 16, u: 15, h: 212 + EYE_HEIGHT_M });
    expect(world.view.prev).toEqual(world.view.pos);
    expect(world.view.yaw).toBeCloseTo(0.4, 6);
    expect(world.view.pitch).toBeCloseTo(-0.15, 6);
    expect(water.mode).toBe('dry');
    expect(water.kind).toBe('none');
    expect(posted.at(-1)).toMatchObject({ type: 'view', mode: 'fly', pos: world.view.pos });

    // Non-finite deltas/altitudes are ignored cleanly.
    deliver({ v: 1, type: 'debugHop', kind: 'offset', dh: Number.NaN });
    deliver({ v: 1, type: 'debugHop', kind: 'altitude', altM: Number.POSITIVE_INFINITY });
    expect(world.view.pos.h).toBe(212 + EYE_HEIGHT_M);

    deliver({ v: 1, type: 'debugHop', kind: 'altitude', altM: 50_000 });
    expect(world.view.mode).toBe('fly');
    expect(world.view.pos).toEqual({ ts0: 0, s: 16, u: 15, h: 50_000 });
    expect(world.view.yaw).toBeCloseTo(0.4, 6);
    expect(world.view.pitch).toBeCloseTo(-0.15, 6);

    // Ground hop lands on dry custom ground at ground + EYE_HEIGHT_M in walk mode, preserving look.
    posted.length = 0;
    deliver({ v: 1, type: 'debugHop', kind: 'ground' });
    expect(world.view.mode).toBe('walk');
    expect(world.view.pos).toEqual({ ts0: 0, s: 16, u: 15, h: 12 + EYE_HEIGHT_M });
    expect(world.view.prev).toEqual(world.view.pos);
    expect(world.view.yaw).toBeCloseTo(0.4, 6);
    expect(world.view.pitch).toBeCloseTo(-0.15, 6);
    expect(posted.at(-1)).toMatchObject({ type: 'view', mode: 'walk', pos: world.view.pos });

    // Ground hop over submerged terrain stays in fly mode safely above water.
    setPlayerGround(world, createFlatGround(64 * 1000, -20));
    deliver({ v: 1, type: 'debugHop', kind: 'ground' });
    expect(world.view.mode).toBe('fly');
    expect(world.view.pos.h).toBeGreaterThan(0);

    // On a closed cylinder a hop lands short of the axis and the end caps.
    const cylinder = ringSpecFromName('debug-hop-cylinder', cylinderPresets.closedCylinder).spec;
    deliver({
      v: 1,
      type: 'setRing',
      spec: cylinder,
      spawn: { ts0: 0, s: 16, u: 0, h: 500 },
      look: [0, 0],
    });
    deliver({ v: 1, type: 'debugHop', kind: 'altitude', altM: 50_000 });
    expect(world.view.pos.h).toBeCloseTo(cylinder.radiusM - INTERIOR_CLEARANCE_M, 6);
    deliver({ v: 1, type: 'debugHop', kind: 'offset', du: -1_000_000 });
    expect(world.view.pos.u).toBeCloseTo(INTERIOR_CLEARANCE_M - cylinder.widthM / 2, 6);
  });

  it('publishes the unboosted fly speed while hovering through wheel, Shift and preset changes', async () => {
    vi.useFakeTimers();
    try {
      const { scope, posted, deliver } = fakeScope();
      const obs = new MessageChannel();
      const snapshots = new MessageChannel();
      ports.push(obs.port1, obs.port2, snapshots.port1, snapshots.port2);
      const input = new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES);
      const writer = new SnapshotWriter(input, { name: 'input' });
      const state = emptyInputState();
      writer.write(writeInput, state);
      handle = startSimWorker(scope);
      deliver({
        v: 1,
        type: 'init',
        flags: ['fly', 'traversal-feel'],
        snapshots: { input, view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES) },
        snapshotPort: snapshots.port2,
        obs: obs.port2,
      });
      const spawn = { ts0: 0, s: 25, u: 0, h: 50_000 };
      const { spec } = ringSpecFromName('worker-hover', presets.small);
      deliver({ v: 1, type: 'setRing', spec, spawn, look: [0, 0] });

      async function expectHover(speed: number) {
        posted.length = 0;
        await vi.advanceTimersByTimeAsync(550); // Cross a periodic 2 Hz view boundary.
        expect(posted).toContainEqual(
          expect.objectContaining({ type: 'view', mode: 'fly', pos: spawn, flySpeedLog10: speed }),
        );
      }
      const seed = Math.log10(25);
      await expectHover(seed);
      state.wheelAccum = 100;
      writer.write(writeInput, state);
      await expectHover(seed + 0.25);
      state.buttons = INPUT_BUTTONS.run;
      writer.write(writeInput, state);
      await expectHover(seed + 0.25);
      state.wheelAccum = 200;
      writer.write(writeInput, state);
      deliver({ v: 1, type: 'setFlySpeed', speedLog10: 3 });
      await expectHover(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('syncs pending wheelAccum when setFlySpeed arrives so earlier wheel input does not overwrite the preset', async () => {
    const { scope, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    const inputBuf = new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES);
    const writer = new SnapshotWriter(inputBuf, { name: 'input' });
    const state = emptyInputState();
    writer.write(writeInput, state);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: {
        input: inputBuf,
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const world = handle.world;
    expect(world).not.toBeNull();
    if (!world) return;

    await vi.waitFor(() => {
      expect(world.input.primed).toBe(true);
    });

    // Publish +100 px wheel scroll right before setFlySpeed without letting a tick intervene.
    state.wheelAccum = 100;
    writer.write(writeInput, state);
    const tickAtSet = world.tick;
    deliver({ v: 1, type: 'setFlySpeed', speedLog10: 3 });

    await vi.waitFor(() => {
      expect(world.tick).toBeGreaterThanOrEqual(tickAtSet + 2);
    });
    expect(world.fly.speedLog10).toBe(3);

    // Subsequent wheel scrolls apply cleanly relative to the newly set preset.
    state.wheelAccum = 200;
    writer.write(writeInput, state);
    await vi.waitFor(() => {
      expect(world.fly.speedLog10).toBe(3.25);
    });
  });

  it('rejects elevated inland water candidates on ground debugHop and clears the water surface in fallback flight', () => {
    const { scope, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const world = handle.world;
    expect(world).not.toBeNull();
    if (!world) return;

    const ring = {
      circumferenceM: 64 * 1000,
      widthM: 10_000,
      radiusM: 10_000,
      gravityG: 1,
    } as never;
    deliver({
      v: 1,
      type: 'setRing',
      spec: ring,
      spawn: { ts0: 10, s: 0, u: 0, h: 100 },
      look: [0.2, -0.1],
    });

    // Uniform 12 m bed submerged under an elevated 20 m lake must stay in fly mode above 20 m + clearance.
    setPlayerGround(world, createFlatGround(64 * 1000, 12));
    const fullLake: Water = {
      waterAt: () => ({ kind: 'lake', surfaceM: 20, depthM: 8, flowS: 0, flowU: 0 }),
    };
    setWorldWater(world, fullLake);
    deliver({ v: 1, type: 'debugHop', kind: 'ground' });
    expect(world.view.mode).toBe('fly');
    expect(world.view.pos.h).toBeGreaterThanOrEqual(20 + FALLBACK_FLIGHT_CLEARANCE_M);

    // When dry shore (22 m) lies nearby beyond u >= 8 m, ground hop relocates onto the dry shore.
    const shoreGround = {
      heightAt(_ts0: number, _s: number, u: number) {
        return u >= 8 ? 22 : 12;
      },
      sweepCapsule(
        from: { ts0: number; s: number; u: number; h: number },
        to: { ts0: number; s: number; u: number; h: number },
      ) {
        const g = to.u >= 8 ? 22 : 12;
        if (to.h <= g) return { pos: { ...to, h: g }, hitNormal: [0, 0, 1] as const };
        return { pos: to.h < from.h ? to : from };
      },
    };
    const partialLake: Water = {
      waterAt: (_ts0, _s, u) =>
        u >= 8
          ? { kind: 'none', surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 }
          : { kind: 'lake', surfaceM: 20, depthM: 8, flowS: 0, flowU: 0 },
    };
    setPlayerGround(world, shoreGround);
    setWorldWater(world, partialLake);
    deliver({ v: 1, type: 'debugHop', kind: 'ground' });
    expect(world.view.mode).toBe('walk');
    expect(world.view.pos.u).toBeGreaterThanOrEqual(8);
    expect(world.view.pos.h).toBeCloseTo(22 + EYE_HEIGHT_M, 4);
  });

  it('handles repairArtificialSegment and resets repairedMask on setRing (#264)', () => {
    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });

    const base = ringSpecFromName('worker-art-264', presets.small).spec;
    const artSpec = {
      ...base,
      light: {
        kind: 'artificial' as const,
        artificial: { kind: 'axis-line' as const, dayLengthS: 600, phase: 0, condition: 0.4 },
      },
    };

    // Ignored cleanly on non-artificial rings.
    deliver({
      v: 1,
      type: 'setRing',
      spec: base,
      spawn: { ts0: 0, s: 0, u: 0, h: 100 },
      look: [0, 0],
    });
    posted.length = 0;
    deliver({ v: 1, type: 'repairArtificialSegment', segmentIndex: 3 });
    expect(posted).toEqual([]);

    // Active on artificial-light rings, idempotent on repeats, ignored on invalid indices.
    deliver({
      v: 1,
      type: 'setRing',
      spec: artSpec,
      spawn: { ts0: 0, s: 0, u: 0, h: 100 },
      look: [0, 0],
    });
    posted.length = 0;
    deliver({ v: 1, type: 'repairArtificialSegment', segmentIndex: -1 });
    deliver({ v: 1, type: 'repairArtificialSegment', segmentIndex: 24 });
    deliver({ v: 1, type: 'repairArtificialSegment', segmentIndex: Number.NaN });
    expect(posted).toEqual([]);

    deliver({ v: 1, type: 'repairArtificialSegment', segmentIndex: 3 });
    expect(posted).toEqual([{ v: 1, type: 'artificialRepairs', repairedMask: 1 << 3 }]);
    posted.length = 0;
    deliver({ v: 1, type: 'repairArtificialSegment', segmentIndex: 3 });
    expect(posted).toEqual([]);

    // Switching rings resets repairs and broadcasts the cleared mask.
    deliver({
      v: 1,
      type: 'setRing',
      spec: base,
      spawn: { ts0: 0, s: 0, u: 0, h: 100 },
      look: [0, 0],
    });
    expect(posted).toContainEqual({ v: 1, type: 'artificialRepairs', repairedMask: 0 });
  });

  it('records and exports a valid crash replay behind ?flags=crash-replay and stays silent when off (#181)', async () => {
    // 1. Flag off: exportCrashReplay returns an empty payload.
    const offScope = fakeScope();
    const offSnap = new MessageChannel();
    const offObs = new MessageChannel();
    handle = startSimWorker(offScope.scope);
    offScope.deliver({
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: offSnap.port2,
      obs: offObs.port2,
    });
    const spec = ringSpecFromName('worker-replay-181', presets.small).spec;
    offScope.deliver({
      v: 1,
      type: 'setRing',
      spec,
      spawn: { ts0: 2, s: 10, u: 0, h: 120 },
      look: [0.2, 0],
    });
    offScope.posted.length = 0;
    offScope.deliver({ v: 1, type: 'exportCrashReplay', id: 7 });
    expect(offScope.posted).toContainEqual({
      v: 1,
      type: 'crashReplay',
      id: 7,
      encoded: '',
      byteLength: 0,
    });
    handle.stop();
    handle = null;
    offSnap.port1.close();
    offSnap.port2.close();
    offObs.port1.close();
    offObs.port2.close();

    // 2. Flag on: records live ticks, resets cleanly on teleport, and exports a decodable trace <= 3,584 B.
    const onScope = fakeScope();
    const onSnap = new MessageChannel();
    const onObs = new MessageChannel();
    handle = startSimWorker(onScope.scope);
    onScope.deliver({
      v: 1,
      type: 'init',
      flags: ['fly', CRASH_REPLAY_FLAG],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: onSnap.port2,
      obs: onObs.port2,
    });
    onScope.deliver({
      v: 1,
      type: 'setRing',
      spec,
      spawn: { ts0: 5, s: 12, u: -10, h: 150 },
      look: [0.1, -0.05],
    });
    await vi.waitFor(
      () => {
        onScope.posted.length = 0;
        onScope.deliver({ v: 1, type: 'exportCrashReplay', id: 11 });
        const exported = onScope.posted.find(
          (m: unknown) => (m as { type?: string }).type === 'crashReplay',
        ) as { encoded?: string } | undefined;
        expect(exported).toBeDefined();
        expect(decodeCrashReplay(exported?.encoded ?? '').ticks.length).toBeGreaterThan(0);
      },
      { timeout: 2_000, interval: 5 },
    );
    onScope.posted.length = 0;
    onScope.deliver({ v: 1, type: 'exportCrashReplay', id: 11 });
    const msg = onScope.posted.find(
      (m: unknown) => (m as { type?: string }).type === 'crashReplay',
    ) as { v: 1; type: 'crashReplay'; id: number; encoded: string; byteLength: number } | undefined;
    expect(msg).toBeDefined();
    expect(msg?.id).toBe(11);
    expect(msg?.byteLength).toBeGreaterThan(0);
    expect(msg?.byteLength).toBeLessThanOrEqual(CRASH_REPLAY_MAX_ENCODED_BYTES);
    expect(msg?.byteLength).toBe(msg?.encoded.length);
    const decoded = decodeCrashReplay(msg?.encoded ?? '');
    expect(decoded.anchor.spec.name).toBe(spec.name);
    expect(decoded.anchor.spawn.ts0).toBe(5);
    expect(decoded.ticks.length).toBeGreaterThan(0);

    // Discontinuity reset via teleport updates the anchor cleanly.
    onScope.deliver({
      v: 1,
      type: 'teleport',
      pos: { ts0: 42, s: 3, u: 8, h: 200 },
      look: [-0.4, 0.1],
    });
    onScope.posted.length = 0;
    onScope.deliver({ v: 1, type: 'exportCrashReplay', id: 12 });
    const afterTeleport = onScope.posted.find(
      (m: unknown) => (m as { type?: string }).type === 'crashReplay',
    ) as { encoded: string } | undefined;
    const decodedAfter = decodeCrashReplay(afterTeleport?.encoded ?? '');
    expect(decodedAfter.anchor.spawn.ts0).toBe(42);
    expect(decodedAfter.anchor.spawn.h).toBe(200);

    onSnap.port1.close();
    onSnap.port2.close();
    onObs.port1.close();
    onObs.port2.close();
  });

  it('dismounts active craft when debugHop kind ground runs (#798)', async () => {
    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: [CRAFT_FLAG],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const world = handle.world;
    expect(world).not.toBeNull();
    if (!world) return;

    const ring = ringSpecFromName('worker-craft-798', presets.small).spec;
    const flat = createFlatGround(ring.circumferenceM, 12);
    deliver({
      v: 1,
      type: 'setRing',
      spec: ring,
      spawn: { ts0: 0, s: 20, u: 0, h: 12 + EYE_HEIGHT_M },
      look: [0, 0],
    });
    setPlayerGround(world, flat);
    setCraftGround(world, flat);
    mountCraft(world, 'flycycle');
    expect(isCraftMounted(world)).toBe(true);
    expect(world.view.pos.h).toBeGreaterThan(12 + EYE_HEIGHT_M);

    posted.length = 0;
    deliver({ v: 1, type: 'debugHop', kind: 'ground' });
    expect(isCraftMounted(world)).toBe(false);
    expect(world.view.mode).toBe('walk');
    expect(world.view.pos.h).toBeCloseTo(12 + EYE_HEIGHT_M, 3);
    expect(posted.at(-1)).toMatchObject({ type: 'view', mode: 'walk' });
  });

  it('ignores craft commands and emits zero craft telemetry when ?flags=craft is off (#331)', async () => {
    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });

    const ring = ringSpecFromName('worker-craft-off', presets.small).spec;
    deliver({
      v: 1,
      type: 'setRing',
      spec: ring,
      spawn: { ts0: 0, s: 10, u: 0, h: 20 },
      look: [0, 0],
    });
    posted.length = 0;

    deliver({ v: 1, type: 'setCraftTier', tier: 'flycycle' } satisfies MainToSim);
    deliver({ v: 1, type: 'setCraftOptions', reducedMotion: true } satisfies MainToSim);
    await new Promise((r) => setTimeout(r, 35));

    expect(getCraftState(handle.world as NonNullable<typeof handle.world>)).toBeNull();
    expect(getCraftReducedMotion(handle.world as NonNullable<typeof handle.world>)).toBe(false);
    expect(posted.filter((m) => (m as { type?: string }).type === 'craft')).toEqual([]);
  });

  it('handles setCraftTier, setCraftOptions, immediate view sync, and 10 Hz / transition craft telemetry behind ?flags=craft (#331)', async () => {
    vi.useFakeTimers();
    try {
      const { scope, posted, deliver } = fakeScope();
      const obsCh = new MessageChannel();
      const snapCh = new MessageChannel();
      ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

      const inputBuf = new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES);
      const viewBuf = new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES);
      const inWriter = new SnapshotWriter(inputBuf, { name: 'input' });
      const viewReader = new SnapshotReader(viewBuf, {
        name: 'view',
        bytes: VIEW_SNAPSHOT_BYTES,
      });
      const inpState = emptyInputState();
      inWriter.write(writeInput, inpState);
      const snapView = emptyViewState();

      handle = startSimWorker(scope);
      deliver({
        v: 1,
        type: 'init',
        flags: [CRAFT_FLAG],
        snapshots: { input: inputBuf, view: viewBuf },
        snapshotPort: snapCh.port2,
        obs: obsCh.port2,
      });
      const world = handle.world;
      expect(world).not.toBeNull();
      if (!world) return;

      const ring = ringSpecFromName('worker-craft-331', presets.small).spec;
      const flat = createFlatGround(ring.circumferenceM, 10);
      deliver({
        v: 1,
        type: 'setRing',
        spec: ring,
        spawn: { ts0: 0, s: 25, u: 0, h: 10 + EYE_HEIGHT_M },
        look: [0, 0],
      });
      setPlayerGround(world, flat);

      // Zero craft state or telemetry before any tier/options/ground override is set.
      await vi.advanceTimersByTimeAsync(100);
      expect(getCraftState(world)).toBeNull();
      expect(posted.filter((m) => (m as { type?: string }).type === 'craft')).toEqual([]);

      // Invalid tier payloads are ignored cleanly with zero side effects.
      posted.length = 0;
      deliver({ v: 1, type: 'setCraftTier', tier: 'hoverboard' } as never);
      deliver({ v: 1, type: 'setCraftTier', tier: '' } as never);
      deliver({ v: 1, type: 'setCraftTier', tier: null } as never);
      expect(posted).toEqual([]);
      expect(getCraftState(world)).toBeNull();

      setCraftGround(world, flat);

      const craftMsgs = () =>
        posted.filter(
          (m): m is Extract<SimToMain, { type: 'craft' }> =>
            (m as { type?: string }).type === 'craft',
        );

      // Valid tier lifecycle: none -> suit -> flycycle -> ship -> none.
      deliver({ v: 1, type: 'setCraftTier', tier: 'suit' } satisfies MainToSim);
      const suitCraft = craftMsgs();
      expect(suitCraft).toHaveLength(1);
      expect(suitCraft[0]).toMatchObject({
        tier: 'suit',
        mounted: false,
        energy: 1,
        reducedMotion: false,
      });

      // Mounting flycycle immediately updates ViewSnapshot, emits synchronous 'view' + 'craft'.
      posted.length = 0;
      deliver({ v: 1, type: 'setCraftTier', tier: 'flycycle' } satisfies MainToSim);
      expect(viewReader.read(readView, snapView)).toBe(true);
      expect(snapView.h).toBeGreaterThan(10 + EYE_HEIGHT_M);
      expect(posted.some((m) => (m as { type?: string }).type === 'view')).toBe(true);
      const flyMsg: CraftTelemetry | undefined = craftMsgs()[0];
      expect(flyMsg).toMatchObject({
        tier: 'flycycle',
        mounted: true,
        reducedMotion: false,
      });
      expect(Number.isFinite(flyMsg?.speedMps)).toBe(true);
      expect(Number.isFinite(flyMsg?.altAglM)).toBe(true);
      expect(Number.isFinite(flyMsg?.effectiveG)).toBe(true);

      // Non-boolean setCraftOptions ignores mutation; boolean enables reducedMotion immediately.
      posted.length = 0;
      deliver({ v: 1, type: 'setCraftOptions' } satisfies MainToSim);
      expect(getCraftReducedMotion(world)).toBe(false);
      expect(craftMsgs()).toHaveLength(1);

      posted.length = 0;
      deliver({ v: 1, type: 'setCraftOptions', reducedMotion: true } satisfies MainToSim);
      expect(getCraftReducedMotion(world)).toBe(true);
      expect(craftMsgs()[0]).toMatchObject({
        tier: 'flycycle',
        reducedMotion: true,
      });

      // Steady turning under reducedMotion throttles telemetry to <= 10 Hz (every 6 ticks) & attenuates rollRad.
      posted.length = 0;
      inpState.moveY = 1;
      inpState.moveX = 0.7;
      inWriter.write(writeInput, inpState);
      const tickStart = world.tick;
      for (let i = 1; i <= 15; i++) {
        inpState.lookAccumX = i * 16;
        inWriter.write(writeInput, inpState);
        await vi.advanceTimersByTimeAsync(34);
      }
      const steadyTicks = world.tick - tickStart;
      expect(steadyTicks).toBeGreaterThanOrEqual(24);
      const steadyCrafts = craftMsgs();
      const expectedMaxSteady = Math.ceil(steadyTicks / CRAFT_TELEMETRY_EVERY) + 1;
      expect(steadyCrafts.length).toBeGreaterThanOrEqual(2);
      expect(steadyCrafts.length).toBeLessThanOrEqual(expectedMaxSteady);
      for (const c of steadyCrafts) {
        expect(c.reducedMotion).toBe(true);
        expect(Math.abs(c.rollRad)).toBeLessThanOrEqual(
          MAX_COMFORT_ROLL_RAD * REDUCED_MOTION_ROLL_SCALE + 1e-6,
        );
      }

      // Boost press fires an immediate transition telemetry message without waiting for the 6-tick cadence.
      posted.length = 0;
      inpState.buttons = INPUT_BUTTONS.run;
      inWriter.write(writeInput, inpState);
      const tickBeforeBoost = world.tick;
      await vi.advanceTimersByTimeAsync(18);
      expect(world.tick - tickBeforeBoost).toBeLessThan(CRAFT_TELEMETRY_EVERY);
      expect(craftMsgs().some((c) => c.boostActive === true)).toBe(true);

      // Discontinuity (teleport) also triggers immediate telemetry emit.
      inpState.buttons = 0;
      inWriter.write(writeInput, inpState);
      await vi.advanceTimersByTimeAsync(34);
      posted.length = 0;
      deliver({
        v: 1,
        type: 'teleport',
        pos: { ts0: 5, s: 12, u: 0, h: 45 },
        look: [0, 0],
      });
      await vi.advanceTimersByTimeAsync(18);
      expect(craftMsgs().length).toBeGreaterThanOrEqual(1);

      // Switching to ship updates CraftState, preserves reducedMotion, and emits steady-state telemetry.
      posted.length = 0;
      deliver({ v: 1, type: 'setCraftTier', tier: 'ship' } satisfies MainToSim);
      expect(getCraftState(world)?.tier).toBe('ship');
      expect(craftMsgs()[0]).toMatchObject({ tier: 'ship', mounted: true, reducedMotion: true });

      posted.length = 0;
      inpState.moveY = 1;
      inpState.buttons = INPUT_BUTTONS.run;
      inWriter.write(writeInput, inpState);
      await vi.advanceTimersByTimeAsync(250);
      const shipMsgs = craftMsgs();
      expect(shipMsgs.length).toBeGreaterThanOrEqual(1);
      expect(shipMsgs.every((m) => m.tier === 'ship' && m.reducedMotion === true)).toBe(true);
      expect(shipMsgs.at(-1)?.speedMps ?? 0).toBeGreaterThan(15);

      // Returning to 'none' via debugHop kind ground or setCraftTier emits snapshot and stops background telemetry.
      posted.length = 0;
      deliver({ v: 1, type: 'debugHop', kind: 'ground' });
      expect(isCraftMounted(world)).toBe(false);
      expect(posted.at(-1)).toMatchObject({ type: 'view', mode: 'walk' });
      await vi.advanceTimersByTimeAsync(18);
      expect(craftMsgs()).toHaveLength(1);
      expect(craftMsgs()[0]).toMatchObject({ tier: 'none', mounted: false });

      deliver({ v: 1, type: 'setCraftTier', tier: 'suit' } satisfies MainToSim);
      posted.length = 0;
      deliver({ v: 1, type: 'setCraftTier', tier: 'none' } satisfies MainToSim);
      expect(craftMsgs()).toHaveLength(1);
      expect(craftMsgs()[0]).toMatchObject({
        tier: 'none',
        mounted: false,
      });
      posted.length = 0;
      await vi.advanceTimersByTimeAsync(250);
      expect(craftMsgs()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('halts remaining catch-up ticks and does not re-arm timer if stop() runs inside tickOnce (#900)', async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      let ticksAtStop = -1;
      const listeners = new Set<(ev: MessageEvent) => void>();
      const scope = {
        crossOriginIsolated: true,
        postMessage(data: unknown) {
          if ((data as { type?: string })?.type === 'view' && handle && ticksAtStop < 0) {
            ticksAtStop = handle.world?.tick ?? -1;
            handle.stop();
            setTimeoutSpy.mockClear();
          }
        },
        addEventListener(type: string, fn: (ev: MessageEvent) => void) {
          if (type === 'message') listeners.add(fn);
        },
        removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
          if (type === 'message') listeners.delete(fn);
        },
      } as unknown as WorkerScope;

      const obsCh = new MessageChannel();
      const snapCh = new MessageChannel();
      ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

      handle = startSimWorker(scope);
      for (const fn of listeners) {
        fn({
          data: {
            v: 1,
            type: 'init',
            flags: ['fly'],
            snapshots: {
              input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
              view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
            },
            snapshotPort: snapCh.port2,
            obs: obsCh.port2,
          },
        } as MessageEvent);
      }

      const spec = ringSpecFromName('worker-stop-in-tick', presets.small).spec;
      for (const fn of listeners) {
        fn({
          data: {
            v: 1,
            type: 'setRing',
            spec,
            spawn: { ts0: 0, s: 0, u: 0, h: 10 },
            look: [0, 0],
          },
        } as MessageEvent);
      }

      // Advance cleanly up to tick 29, then jump 50ms (~3 catch-up ticks) so stop() triggers on tick 30.
      await vi.advanceTimersByTimeAsync(484);
      expect(ticksAtStop).toBe(-1);
      await vi.advanceTimersByTimeAsync(50);

      expect(ticksAtStop).toBe(30);
      expect(handle.world?.tick).toBe(30);
      expect(setTimeoutSpy).not.toHaveBeenCalled();
    } finally {
      setTimeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('ignores malformed setRing/teleport/followPath/setMode messages and overflowing debugHop offsets (#1812)', () => {
    const { scope, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: [],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const world = handle.world;
    expect(world).not.toBeNull();
    if (!world) return;

    const ring = ringSpecFromName('worker-guards-1812', presets.small).spec;
    deliver({
      v: 1,
      type: 'setRing',
      spec: ring,
      spawn: { ts0: 2, s: 10, u: 5, h: 1e308 },
      look: [0.3, -0.1],
      altM: 1e308,
    });
    const prevMode = world.view.mode;
    const prevPos = { ...world.view.pos };

    // Malformed payloads must not throw or corrupt world state.
    deliver({ v: 1, type: 'setRing', spec: null, spawn: null, look: null } as never);
    deliver({ v: 1, type: 'teleport', pos: null, look: null } as never);
    deliver({ v: 1, type: 'followPath', keyframes: null } as never);
    deliver({ v: 1, type: 'setMode', mode: 'teleport-invalid' } as never);
    expect(world.view.mode).toBe(prevMode);
    expect(world.view.pos).toEqual(prevPos);

    // debugHop offset whose sum overflows float64 must not mutate mode or water state.
    world.view.mode = 'walk';
    const water = getWaterState(world);
    water.mode = 'swim';
    water.kind = 'river';
    deliver({ v: 1, type: 'debugHop', kind: 'offset', dh: 1e308 });
    expect(world.view.mode).toBe('walk');
    expect(water.mode).toBe('swim');
    expect(world.view.pos).toEqual(prevPos);
  });

  it('guards stop()-before-init, non-array init flags, unknown debugHop kinds, non-finite exportCrashReplay id & replay encode throws', () => {
    // 1. Calling stop() before init prevents a late init from creating a world or arming timers.
    const early = fakeScope();
    const earlyObs = new MessageChannel();
    const earlySnap = new MessageChannel();
    ports.push(earlyObs.port1, earlyObs.port2, earlySnap.port1, earlySnap.port2);
    const earlyHandle = startSimWorker(early.scope);
    earlyHandle.stop();
    early.deliver({
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: earlySnap.port2,
      obs: earlyObs.port2,
    });
    expect(earlyHandle.world).toBeNull();
    expect(early.posted).toEqual([]);

    // 2. Live worker tolerates non-array flags, malformed setRing dimensions/arrays, unknown debugHop kind, and non-finite replay id.
    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    // Missing snapshots payload is ignored safely before a valid init arrives.
    deliver({ v: 1, type: 'init', flags: null, snapshots: null } as never);
    expect(handle.world).toBeNull();

    deliver({
      v: 1,
      type: 'init',
      flags: null as unknown as string[],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const world = handle.world;
    expect(world).not.toBeNull();
    if (!world) return;

    const ring = ringSpecFromName('worker-lifecycle-110', presets.small).spec;
    deliver({
      v: 1,
      type: 'setRing',
      spec: { ...ring, circumferenceM: -1 },
      spawn: { ts0: 0, s: 0, u: 0, h: 10 },
      look: [0, 0],
    });
    expect(world.ring).toBeNull();

    deliver({
      v: 1,
      type: 'setRing',
      spec: ring,
      spawn: { ts0: 0, s: 10, u: 0, h: 10 },
      look: [0, 0],
    });
    expect(world.ring).not.toBeNull();

    // Unknown debugHop kind must NOT emit a spurious 'view' message.
    posted.length = 0;
    deliver({ v: 1, type: 'debugHop', kind: 'unknown-kind' } as never);
    expect(posted).toEqual([]);

    // Non-finite exportCrashReplay id sanitizes to 0 and replies cleanly.
    deliver({ v: 1, type: 'exportCrashReplay', id: Number.NaN });
    expect(posted.at(-1)).toMatchObject({
      type: 'crashReplay',
      id: 0,
      encoded: '',
      byteLength: 0,
    });

    // Idempotent double stop().
    handle.stop();
    expect(() => handle?.stop()).not.toThrow();
  });

  it('clamps debugHop offset and altitude above destination terrain so horizontal hops never land underground', () => {
    const { scope, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: [],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const world = handle.world;
    expect(world).not.toBeNull();
    if (!world) return;

    const ring = {
      circumferenceM: 64 * 1000,
      widthM: 10_000,
      radiusM: 10_000,
      gravityG: 1,
    } as never;
    deliver({
      v: 1,
      type: 'setRing',
      spec: ring,
      spawn: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
    });
    const mountainGround = createHeightFieldGround(
      (ts0, s) => (ts0 * 64 + s >= 5000 ? 400 : 10),
      64 * 1000,
    );
    setPlayerGround(world, mountainGround);

    // Horizontal +10 km offset hop from h=12 into a 400 m mountain clamps above the mountain.
    deliver({ v: 1, type: 'debugHop', kind: 'offset', ds: 10_000 });
    expect(world.view.mode).toBe('fly');
    expect(world.view.pos.h).toBeGreaterThanOrEqual(400 + FLY_GROUND_CLEARANCE_M - 1e-6);

    // Low altitude hop below local terrain (altM = 50 on a 400 m mountain) clamps above terrain.
    deliver({ v: 1, type: 'debugHop', kind: 'altitude', altM: 50 });
    expect(world.view.mode).toBe('fly');
    expect(world.view.pos.h).toBeGreaterThanOrEqual(400 + FLY_GROUND_CLEARANCE_M - 1e-6);
  });

  it('syncs digging ops over __arcwardDiggingSimPort so the player physically drops into carved pits, supports undo/clear/restore, and logs zero transport errors', async () => {
    const { scope, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    const digCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2, digCh.port1, digCh.port2);

    expect(isDiggingSimPortMessage({ __arcwardDiggingSimPort: true, port: digCh.port2 })).toBe(
      true,
    );
    expect(
      isDiggingSimPortMessage(Object.create({ __arcwardDiggingSimPort: true, port: digCh.port2 })),
    ).toBe(false);
    expect(isDiggingSimPortMessage({ __arcwardDiggingSimPort: false, port: digCh.port2 })).toBe(
      false,
    );

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      handle = startSimWorker(scope);
      deliver({ __arcwardDiggingSimPort: true, port: digCh.port2 });
      expect(errSpy).not.toHaveBeenCalled();

      deliver({
        v: 1,
        type: 'init',
        flags: ['digging'],
        snapshots: {
          input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
          view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
        },
        snapshotPort: snapCh.port2,
        obs: obsCh.port2,
      });
      const world = handle.world;
      expect(world).not.toBeNull();
      if (!world) return;

      const spec = ringSpecFromName('tessaly-dawn', { ringClass: 'small' }).spec;
      const rk = ringKey(spec);
      const ctx = ringContext(spec);
      let land = { ts0: 0, s: 32, u: 0, h: heightAt(ctx, 0, 32, 0) };
      for (let ts0 = 0; ts0 < ctx.tilesAround0; ts0++) {
        const h = heightAt(ctx, ts0, 32, 0);
        if (h > ctx.waterLevelM + 6) {
          land = { ts0, s: 32, u: 0, h };
          break;
        }
      }

      deliver({
        v: 1,
        type: 'setRing',
        spec,
        spawn: { ts0: land.ts0, s: land.s, u: land.u, h: 0 },
        look: [0, -0.5],
      });
      expect(world.view.mode).toBe('walk');

      const startPos = { ...world.view.pos };
      const initialGroundH = getPlayerGround(world, spec).heightAt(
        startPos.ts0,
        startPos.s,
        startPos.u,
      );
      expect(startPos.h).toBeCloseTo(initialGroundH + EYE_HEIGHT_M, 0);

      // Carve a 3 m pit right beneath the standing player over the digging sim port.
      const digOp = {
        kind: 'dig' as const,
        centre: { ts0: startPos.ts0, s: startPos.s, u: startPos.u, h: initialGroundH - 0.5 },
        radiusM: 3.0,
        strength: 1.0,
      };
      digCh.port1.postMessage({ type: 'applyOp', ringKey: rk, op: digOp });

      // Ground height drops immediately and 60 Hz sim ticks drop the walking player into the pit.
      await vi.waitFor(
        () => {
          const nextGroundH = getPlayerGround(world, spec).heightAt(
            startPos.ts0,
            startPos.s,
            startPos.u,
          );
          expect(nextGroundH).toBeLessThan(initialGroundH - 1.5);
          expect(world.view.pos.h).toBeLessThan(startPos.h - 1.2);
        },
        { timeout: 3_000, interval: 10 },
      );

      // Mismatched ringKey is ignored cleanly.
      digCh.port1.postMessage({ type: 'clear', ringKey: 'wrong-ring-key' });
      await new Promise((r) => setTimeout(r, 25));
      expect(
        getPlayerGround(world, spec).heightAt(startPos.ts0, startPos.s, startPos.u),
      ).toBeLessThan(initialGroundH - 1.5);

      // Undo reverts the carved ground back to unmodified terrain.
      digCh.port1.postMessage({ type: 'undo', ringKey: rk });
      await vi.waitFor(
        () => {
          const restoredH = getPlayerGround(world, spec).heightAt(
            startPos.ts0,
            startPos.s,
            startPos.u,
          );
          expect(restoredH).toBeCloseTo(initialGroundH, 1);
        },
        { timeout: 2_000, interval: 10 },
      );

      // Restore replays an op even far from the player's current position, and clear resets it.
      const farOp = {
        kind: 'dig' as const,
        centre: { ts0: startPos.ts0, s: startPos.s + 24, u: startPos.u, h: initialGroundH - 0.5 },
        radiusM: 3.0,
        strength: 1.0,
      };
      const farBefore = getPlayerGround(world, spec).heightAt(
        farOp.centre.ts0,
        farOp.centre.s,
        farOp.centre.u,
      );
      farOp.centre.h = farBefore - 0.5;
      digCh.port1.postMessage({ type: 'restore', ringKey: rk, ops: [farOp] });
      await vi.waitFor(
        () => {
          const farAfter = getPlayerGround(world, spec).heightAt(
            farOp.centre.ts0,
            farOp.centre.s,
            farOp.centre.u,
          );
          expect(farAfter).toBeLessThan(farBefore - 1.5);
        },
        { timeout: 2_000, interval: 10 },
      );

      digCh.port1.postMessage({ type: 'clear', ringKey: rk });
      await vi.waitFor(
        () => {
          const farCleared = getPlayerGround(world, spec).heightAt(
            farOp.centre.ts0,
            farOp.centre.s,
            farOp.centre.u,
          );
          expect(farCleared).toBeCloseTo(farBefore, 1);
        },
        { timeout: 2_000, interval: 10 },
      );

      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });

  it('lazily loads non-default world generators on setRing while keeping ring-v1 synchronous (#4765)', async () => {
    const { scope, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    unregisterWorldGenerator('topopolis-v1');
    expect(hasWorldGenerator('topopolis-v1')).toBe(false);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: [],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const world = handle.world;
    expect(world).not.toBeNull();
    if (!world) return;

    const topoSpec = ringSpecFromName('sim-lazy-topo', cylinderPresets.heavensRiver).spec;
    deliver({
      v: 1,
      type: 'setRing',
      spec: topoSpec,
      spawn: { ts0: 2, s: 16, u: 0, h: 0 },
      look: [0, 0],
    });

    await vi.waitFor(
      () => {
        expect(hasWorldGenerator('topopolis-v1')).toBe(true);
        expect(world.ring?.generator).toBe('topopolis-v1');
      },
      { timeout: 3_000, interval: 10 },
    );

    const topoGroundH = getPlayerGround(world, topoSpec).heightAt(
      world.view.pos.ts0,
      world.view.pos.s,
      world.view.pos.u,
    );
    const refH = heightAt(
      ringContext(topoSpec),
      world.view.pos.ts0,
      world.view.pos.s,
      world.view.pos.u,
    );
    expect(topoGroundH).toBeCloseTo(refH, 4);

    // Switching back to canonical open ring-v1 applies synchronously with zero async delay.
    const openSpec = ringSpecFromName('sim-sync-open', presets.small).spec;
    deliver({
      v: 1,
      type: 'setRing',
      spec: openSpec,
      spawn: { ts0: 0, s: 16, u: 0, h: 0 },
      look: [0, 0],
    });
    expect(world.ring?.seed).toBe(openSpec.seed);
  });

  it('keeps a followPath sent while a lazily loaded generator loads, through the deferred ground placement', async () => {
    const { scope, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    unregisterWorldGenerator('topopolis-v1');
    expect(hasWorldGenerator('topopolis-v1')).toBe(false);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: [],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const world = handle.world;
    expect(world).not.toBeNull();
    if (!world) return;

    const topoSpec = ringSpecFromName('sim-lazy-topo-path', cylinderPresets.heavensRiver).spec;
    deliver({
      v: 1,
      type: 'setRing',
      spec: topoSpec,
      spawn: { ts0: 2, s: 16, u: 0, h: 0 },
      look: [0, 0],
    });
    const keyframes = [
      { atS: 0, pos: { ts0: 2, s: 0, u: 0, h: 1_400 }, look: [0, 0.2] as [number, number] },
      { atS: 600, pos: { ts0: 2, s: 0, u: 0, h: 1_400 }, look: [1, 0.2] as [number, number] },
    ];
    deliver({ v: 1, type: 'followPath', keyframes });
    expect(world.path?.keyframes).toHaveLength(2);
    const path = world.path;

    await vi.waitFor(
      () => {
        expect(hasWorldGenerator('topopolis-v1')).toBe(true);
        expect(world.ring?.generator).toBe('topopolis-v1');
      },
      { timeout: 3_000, interval: 10 },
    );
    // The deferred placement runs in the `.then` after the generator registers.
    await new Promise((r) => setTimeout(r, 0));
    expect(world.path).toBe(path);
  });

  it('applies __arcwardCameraFov before and after init directly to ViewSnapshot.fovRad with zero transport errors (#4857)', async () => {
    expect(isCameraFovSimMessage({ __arcwardCameraFov: true, fovDeg: 95 })).toBe(true);
    expect(isCameraFovSimMessage({ __arcwardCameraFov: true, fovRad: 1.0 })).toBe(true);
    expect(isCameraFovSimMessage(Object.create({ __arcwardCameraFov: true, fovDeg: 95 }))).toBe(
      false,
    );
    expect(isCameraFovSimMessage({ __arcwardCameraFov: true, fovDeg: Number.NaN })).toBe(false);
    expect(isCameraFovSimMessage({ __arcwardCameraFov: false, fovDeg: 95 })).toBe(false);

    const { scope, deliver } = fakeScope();
    const handle = startSimWorker(scope);
    const snapCh = new MessageChannel();
    const obsCh = new MessageChannel();
    const obsErrors: ObsRecord[] = [];
    obsCh.port1.onmessage = (ev: MessageEvent<ObsPortMessage>) => {
      for (const r of ev.data.records) {
        if (r.k === 'error') obsErrors.push(r);
      }
    };
    const viewSab = new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES);
    const viewReader = new SnapshotReader(viewSab, { name: 'view', bytes: VIEW_SNAPSHOT_BYTES });
    const scratch = emptyViewState();

    try {
      // Pre-init FOV message is buffered and applied as soon as init() constructs the world.
      deliver({ __arcwardCameraFov: true, fovDeg: 102 });
      deliver({
        v: 1,
        type: 'init',
        flags: [],
        snapshots: {
          input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
          view: viewSab,
        },
        snapshotPort: snapCh.port2,
        obs: obsCh.port2,
      });

      const world = handle.world;
      expect(world).not.toBeNull();
      if (!world) return;
      const expected102 = horizontalFovDegToVerticalRad(102);
      expect(getBaseFovRad(world)).toBeCloseTo(expected102, 6);
      expect(world.view.fovRad).toBeCloseTo(expected102, 6);

      // Live FOV update writes ViewSnapshot.fovRad immediately and clamps extremes into [50, 110].
      deliver({ __arcwardCameraFov: true, fovDeg: 55 });
      const expected55 = horizontalFovDegToVerticalRad(55);
      expect(world.view.fovRad).toBeCloseTo(expected55, 6);
      expect(viewReader.read(readView, scratch)).toBe(true);
      expect(scratch.fovRad).toBeCloseTo(expected55, 5);

      deliver({ __arcwardCameraFov: true, fovDeg: 999 });
      const expected110 = horizontalFovDegToVerticalRad(110);
      expect(world.view.fovRad).toBeCloseTo(expected110, 6);
      expect(viewReader.read(readView, scratch)).toBe(true);
      expect(scratch.fovRad).toBeCloseTo(expected110, 5);

      deliver({ __arcwardCameraFov: true, fovDeg: 80 });
      expect(world.view.fovRad).toBeCloseTo(DEFAULT_FOV_RAD, 6);

      await flushAll();
      expect(obsErrors).toEqual([]);
    } finally {
      handle.stop();
      snapCh.port1.close();
      snapCh.port2.close();
      obsCh.port1.close();
      obsCh.port2.close();
    }
  });

  it('answers forecastMigrations with the same id: unavailable without ecology, places with it (#5053)', async () => {
    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);
    handle = startSimWorker(scope);
    const pos = { ts0: 0, s: 1_000, u: 0, h: 0 };
    const ask = (id: number) =>
      deliver({
        v: 1,
        type: 'forecastMigrations',
        id,
        places: [{ id: 'home', pos }],
        fromS: 0,
        toS: 3 * 86_400,
      } satisfies MainToSim);
    const replies = () =>
      posted.filter((m) => (m as { type?: string }).type === 'migrationForecast') as Extract<
        SimToMain,
        { type: 'migrationForecast' }
      >[];

    // Before init: answered at once, so the page never waits on a dead worker.
    ask(1);
    expect(replies()).toEqual([
      { v: 1, type: 'migrationForecast', id: 1, available: false, places: [] },
    ]);

    // After init without `ecology`: also answered synchronously with `available: false`.
    deliver({
      v: 1,
      type: 'init',
      flags: ['craft'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    ask(3);
    expect(replies().at(-1)).toEqual({
      v: 1,
      type: 'migrationForecast',
      id: 3,
      available: false,
      places: [],
    });
    handle.stop();
    handle = startSimWorker(scope);
    posted.length = 0;

    deliver({
      v: 1,
      type: 'init',
      flags: ['ecology'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const spec = ringSpecFromName('worker-forecast-5053', presets.small).spec;
    deliver({ v: 1, type: 'setRing', spec, spawn: { ts0: 0, s: 10, u: 0, h: 120 }, look: [0, 0] });
    const world = handle.world;
    if (!world) throw new Error('no world');
    setEcologySimOptions(world, { maxCells: 2_048 });
    stepEcologySim(world);
    posted.length = 0;
    ask(2);
    await vi.waitFor(() => {
      expect(replies()).toHaveLength(1);
    });
    const [reply] = replies();
    expect(reply?.id).toBe(2);
    expect(reply?.available).toBe(true);
    expect(reply?.places.map((p) => p.id)).toEqual(['home']);
  });

  it('auto-drops carried pack on survival blackout and streams droppedPack marker in view messages (#5965)', async () => {
    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    const inputBuf = new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES);
    const viewBuf = new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES);
    const inWriter = new SnapshotWriter(inputBuf, { name: 'input' });
    inWriter.write(writeInput, emptyInputState());

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: [SIM_SURVIVAL_FLAG, INVENTORY_FLAG],
      snapshots: { input: inputBuf, view: viewBuf },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const world = handle.world;
    expect(world).not.toBeNull();
    if (!world) return;

    const ring = ringSpecFromName('worker-survival-death-5965', presets.small).spec;
    deliver({
      v: 1,
      type: 'setRing',
      spec: ring,
      spawn: { ts0: 0, s: 25, u: 0, h: 10 + EYE_HEIGHT_M },
      look: [0, 0],
    });
    setPlayerGround(world, createFlatGround(ring.circumferenceM, 10));

    const viewMsgs = () =>
      posted.filter(
        (m): m is Extract<SimToMain, { type: 'view' }> => (m as { type?: string }).type === 'view',
      );

    // Alive worker emits no droppedPack marker on view.
    posted.length = 0;
    await vi.waitFor(
      () => {
        expect(viewMsgs().length).toBeGreaterThan(0);
      },
      { timeout: 3_000, interval: 10 },
    );
    expect(viewMsgs().at(-1)?.droppedPack).toBeUndefined();

    const pack = getInventoryPack(world);
    grantPackItem(pack, 'soil', 2, true);
    grantPackItem(pack, 'warm-cloak', 1, true);

    // Trigger survival blackout -> worker stepSurvivalDeath auto-drops carried items and streams marker.
    const surv = getSurvivalState(world);
    surv.health = 0;
    surv.needsRespawn = true;
    posted.length = 0;
    await vi.waitFor(
      () => {
        const latest = viewMsgs().at(-1);
        expect(latest?.droppedPack).toBeDefined();
      },
      { timeout: 3_000, interval: 10 },
    );

    const dropped = getDroppedPack(world);
    expect(dropped).not.toBeNull();
    expect(dropped?.items).toEqual([{ itemId: 'soil', count: 2 }]);
    expect(viewMsgs().at(-1)?.droppedPack).toEqual({ pos: dropped?.pos });

    // Explicit wake preserves the already-dropped pack instead of overwriting it with an empty one.
    const blackout = handleSurvivalBlackout(world);
    expect(blackout.died).toBe(true);
    expect(blackout.droppedItemCount).toBe(2);
    expect(getDroppedPack(world)?.id).toBe(dropped?.id);

    // Picking up the dropped pack clears droppedPack on subsequent view messages.
    expect(pickUpDroppedPack(world, DEFAULT_DEATH_OWNER)).toBe(true);
    posted.length = 0;
    await vi.waitFor(
      () => {
        expect(viewMsgs().length).toBeGreaterThan(0);
      },
      { timeout: 3_000, interval: 10 },
    );
    expect(viewMsgs().at(-1)?.droppedPack).toBeUndefined();
  });

  it('preserves world.ring identity and avoids redundant sim.fauna.init on structurally identical setRing re-anchors (#6336)', async () => {
    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    const records: ObsRecord[] = [];
    obsCh.port1.onmessage = (ev: MessageEvent<ObsPortMessage>) => {
      if (ev.data?.type === 'obs') records.push(...ev.data.records);
    };
    obsCh.port1.start();

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: ['fly', 'fauna'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const world = handle.world;
    expect(world).not.toBeNull();
    if (!world) return;

    const spec = ringSpecFromName('worker-6336-reanchor', presets.small).spec;
    deliver({
      v: 1,
      type: 'setRing',
      spec,
      spawn: { ts0: 0, s: 10, u: 0, h: 120 },
      look: [0.1, 0],
    });
    const firstRingRef = world.ring;
    expect(firstRingRef).toBe(spec);

    const faunaInitCount = () =>
      records.filter((r) => r.k === 'event' && r.n === 'sim.fauna.init').length;
    await vi.waitFor(
      () => {
        flushAll();
        expect(faunaInitCount()).toBe(1);
      },
      { timeout: 3_000, interval: 10 },
    );

    // Send a structured clone of the identical RingSpec with refined landing pose (as boot sector landing does).
    const clonedSpec = structuredClone(spec);
    expect(clonedSpec).not.toBe(spec);
    const ticksBefore = records.length;
    deliver({
      v: 1,
      type: 'setRing',
      spec: clonedSpec,
      spawn: { ts0: 2, s: 25, u: -30, h: 240 },
      look: [0.85, -0.25],
    });
    expect(world.ring).toBe(firstRingRef);
    expect(world.view.pos).toEqual({ ts0: 2, s: 25, u: -30, h: 240 });
    expect(world.view.yaw).toBeCloseTo(0.85, 6);
    expect(world.view.pitch).toBeCloseTo(-0.25, 6);

    await vi.waitFor(
      () => {
        flushAll();
        expect(records.length).toBeGreaterThan(ticksBefore + 1);
      },
      { timeout: 2_000, interval: 10 },
    );
    expect(faunaInitCount()).toBe(1);
    expect(world.ring).toBe(firstRingRef);

    // Changing any field (seed, light, terrainVersion, class, atmosphere, spinMps, geometry) MUST swap world.ring and reset sim systems.
    const variants: Array<{ label: string; spec: typeof spec }> = [
      { label: 'seed', spec: { ...structuredClone(spec), seed: spec.seed + 1n } },
      { label: 'terrainVersion', spec: { ...structuredClone(spec), terrainVersion: 2 } },
      { label: 'ringClass', spec: { ...structuredClone(spec), ringClass: 'orbital' } },
      { label: 'spinMps', spec: { ...structuredClone(spec), spinMps: spec.spinMps + 10 } },
      { label: 'widthM', spec: { ...structuredClone(spec), widthM: spec.widthM + 1000 } },
      {
        label: 'atmosphere',
        spec: {
          ...structuredClone(spec),
          atmosphere: { ...spec.atmosphere, haze: spec.atmosphere.haze + 0.15 },
        },
      },
      {
        label: 'light',
        spec: {
          ...structuredClone(spec),
          light: {
            kind: 'artificial',
            artificial: { kind: 'axis-line', dayLengthS: 600, phase: 0, condition: 0.5 },
          },
        },
      },
    ];
    let expectedInits = 1;
    let prevRef = world.ring;
    for (const v of variants) {
      deliver({
        v: 1,
        type: 'setRing',
        spec: v.spec,
        spawn: { ts0: 0, s: 10, u: 0, h: 120 },
        look: [0, 0],
      });
      expect(world.ring, `expected reset for ${v.label}`).not.toBe(prevRef);
      expect(world.ring).toBe(v.spec);
      prevRef = world.ring;
      expectedInits += 1;
      await vi.waitFor(
        () => {
          flushAll();
          expect(faunaInitCount()).toBe(expectedInits);
        },
        { timeout: 3_000, interval: 10 },
      );
    }

    // Artificial light segment repairs stay preserved on identical clone re-send and still reset on change (#264).
    posted.length = 0;
    deliver({ v: 1, type: 'repairArtificialSegment', segmentIndex: 2 });
    expect(posted).toEqual([{ v: 1, type: 'artificialRepairs', repairedMask: 1 << 2 }]);
    posted.length = 0;
    deliver({
      v: 1,
      type: 'setRing',
      spec: structuredClone(variants[variants.length - 1]?.spec ?? spec),
      spawn: { ts0: 1, s: 15, u: 0, h: 120 },
      look: [0.2, 0],
    });
    expect(posted.some((m) => (m as { type?: string }).type === 'artificialRepairs')).toBe(false);
  });

  it('isSameRingSpec handles partial specs, optional undefined keys, lightSources, and invalid inputs (#6336)', () => {
    const base = ringSpecFromName('spec-eq-test', presets.small).spec;
    const cyl = ringSpecFromName('spec-eq-cyl', cylinderPresets.islandThree).spec;

    expect(isSameRingSpec(base, base)).toBe(true);
    expect(isSameRingSpec(base, structuredClone(base))).toBe(true);
    expect(isSameRingSpec(base, { ...structuredClone(base), ends: undefined })).toBe(true);
    expect(
      isSameRingSpec(base, {
        ...structuredClone(base),
        star: {
          ...base.star,
          colorRGB: [base.star.colorRGB[0] + 0.01, base.star.colorRGB[1], base.star.colorRGB[2]],
        },
      }),
    ).toBe(false);

    expect(isSameRingSpec(cyl, structuredClone(cyl))).toBe(true);
    if (cyl.lightSources && cyl.lightSources.length > 0) {
      const alteredSources = cyl.lightSources.map((src, i) =>
        i === 0 ? { ...src, dayLengthS: src.dayLengthS + 60 } : { ...src },
      );
      expect(isSameRingSpec(cyl, { ...structuredClone(cyl), lightSources: alteredSources })).toBe(
        false,
      );
    }

    const partial = {
      circumferenceM: 64_000,
      widthM: 10_000,
      radiusM: 10_000,
      gravityG: 1,
    } as never;
    expect(isSameRingSpec(partial, { ...(partial as object) } as never)).toBe(true);
    expect(isSameRingSpec(partial, { ...(partial as object), seaLevelM: 4 } as never)).toBe(false);
    expect(
      isSameRingSpec(partial, { ...(partial as object), circumferenceM: Number.NaN } as never),
    ).toBe(false);
    expect(isSameRingSpec(null, base)).toBe(false);
    expect(isSameRingSpec(base, [] as never)).toBe(false);
  });
});
