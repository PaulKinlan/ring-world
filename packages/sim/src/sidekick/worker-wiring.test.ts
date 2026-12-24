// Flag-gated sim worker wiring tests for sidekick entity (#5761) & resolveRefs (#5762).
import {
  INPUT_SNAPSHOT_BYTES,
  type MainToSim,
  type RingPos,
  type SidekickRef,
  type SimToMain,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
} from '@arcward/core';
import { flushAll, stopObs } from '@arcward/obs';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { heightAt } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getBuildingLog, placeWorldBuildingPart, setBuildingGround } from '../building/system.ts';
import { discoverLazySystems } from '../core/systems-lazy.ts';
import { TICK_S } from '../core/tick-hz.ts';
import { teleport } from '../core/world.ts';
import { drainDirtyChunks, getDiggingState } from '../digging/state.ts';
import { createHeightFieldGround } from '../player/capsule.ts';
import { setPlayerGround } from '../player/system.ts';
import {
  bindSidekickBuild,
  drainSidekickBuildStates,
  enqueueSidekickBuild,
  getSidekickBuildInstances,
  getSidekickBuildJobState,
  stepWorldSidekickBuild,
} from '../sidekick-build/index.ts';
import { SIDEKICK_BUILD_FLIGHT_MPS } from '../sidekick-build/types.ts';
import { ringContextForSpec } from '../sidekick-terraform/guards.ts';
import { SIDEKICK_CADENCE_TICKS } from '../sidekick-terraform/types.ts';
import { createSidekickWorkerBridge } from '../sidekick-worker.ts';
import {
  isSidekickPlaceSimMessage,
  isSidekickSessionSimMessage,
  type SimWorkerHandle,
  startSimWorker,
} from '../worker.ts';
import { system } from './entity.ts';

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
      for (const fn of [...listeners]) fn({ data } as MessageEvent);
    },
  };
}

function fakePort(): MessagePort {
  return {
    postMessage() {},
    addEventListener() {},
    removeEventListener() {},
    start() {},
    close() {},
  } as unknown as MessagePort;
}

function makeInit(flags: string[]): Extract<MainToSim, { type: 'init' }> {
  return {
    v: 1,
    type: 'init',
    flags,
    snapshots: {
      input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
      view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
    },
    snapshotPort: fakePort(),
    obs: fakePort(),
  };
}

async function waitForReady(posted: unknown[]): Promise<void> {
  await vi.waitFor(() => {
    expect(
      posted.some((m) => (m as { type?: string } | null)?.type === 'ready'),
      'worker did not emit ready',
    ).toBe(true);
  });
}

describe('sim worker sidekick & resolveRefs wiring (#5761, #5762)', () => {
  const handles: SimWorkerHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) handles.pop()?.stop();
    vi.useRealTimers();
    await flushAll();
    stopObs();
  });

  it('undoes a committed build by job id and refuses a second undo', async () => {
    const { scope, posted, deliver } = fakeScope();
    const handle = startSimWorker(scope);
    handles.push(handle);
    deliver(makeInit(['sidekick', 'sidekick-build', 'building']));
    await waitForReady(posted);
    const { spec } = ringSpecFromName('undo-build', presets.small);
    const address = { ownerId: 'alice', sidekick: 'alice:1' };
    const h = heightAt(ringContextForSpec(spec), 0, 2, 0);
    const spawn = { ts0: 0, s: 2, u: 0, h };
    deliver({ v: 1, type: 'setRing', spec, spawn, look: [0, 0] });
    deliver({ __arcwardSidekickSession: true, ...address });
    deliver({ v: 1, type: 'sidekickSpawn', ...address });
    const world = handle.world;
    if (!world) throw new Error('worker did not initialise');
    teleport(world, spawn, [0, 0]);
    const ground = createHeightFieldGround(() => h, spec.circumferenceM);
    setBuildingGround(world, ground);
    setPlayerGround(world, ground);
    bindSidekickBuild(world, {
      ...address,
      spawnAnchor: { ...spawn, ts0: 40 },
      featureSource: { featuresNear: () => [] },
    });
    const at = { ...spawn, s: 10 };
    enqueueSidekickBuild(world, {
      ...address,
      id: 'tower',
      taskId: 'task-tower',
      at,
      blueprint: {
        v: 1,
        parts: [{ kind: 'stone-wall', s: 0, u: 0, h: 0, rot: 0 }],
        footprintM: [2, 2],
      },
    });
    stepWorldSidekickBuild(world, TICK_S, { pos: at, grounded: true });
    drainSidekickBuildStates(world);
    const ids = getBuildingLog(world).parts.map((part) => part.id);
    expect(ids, JSON.stringify(getSidekickBuildJobState(world, 'tower'))).toHaveLength(1);
    const undo = { v: 1, type: 'sidekickUndo', ...address, taskId: 'tower' };
    const event = { type: 'sidekickEvent', ...address, taskId: 'tower', commandId: 'tower' };
    posted.length = 0;
    deliver({ ...undo, ownerId: 'bob' });
    deliver({ ...undo, sidekick: 'alice:2' });
    expect(posted).toHaveLength(0);
    expect(getBuildingLog(world).ops).toHaveLength(1);
    deliver(undo);
    expect(getBuildingLog(world).ops).toHaveLength(0);
    expect(getBuildingLog(world).parts).toHaveLength(0);
    expect(posted).toMatchObject([
      { type: 'sidekickJobState', receipt: { removedPartIds: ids } },
      { ...event, event: 'done', reason: 'completed' },
    ]);
    posted.length = 0;
    deliver(undo);
    expect(posted).toMatchObject([{ ...event, event: 'refused', reason: 'invalid' }]);
  });

  it('relays the first sidekick stroke even if it ticks immediately after a cold player edit', async () => {
    const { scope, posted, deliver } = fakeScope();
    const handle = startSimWorker(scope);
    handles.push(handle);
    deliver(makeInit(['sidekick', 'digging']));
    await waitForReady(posted);
    const { port1, port2 } = new MessageChannel();
    const patches: unknown[] = [];
    port1.onmessage = ({ data }) => patches.push(data);
    try {
      deliver({ __arcwardDiggingSimPort: true, port: port2 });
      const { spec } = ringSpecFromName('terraform-test-ring', presets.small);
      const pos = { ts0: 1, s: 20, u: -2000, h: heightAt(ringContextForSpec(spec), 1, 20, -2000) };
      deliver({ v: 1, type: 'setRing', spec, spawn: { ...pos, s: 120 }, look: [0, 0] });
      const world = handle.world;
      if (!world) throw new Error('worker did not initialise');
      teleport(world, pos, [0, 0]);
      const address = { ownerId: 'alice', sidekick: 'alice:1' };
      deliver({ __arcwardSidekickSession: true, ...address });
      deliver({ v: 1, type: 'sidekickSpawn', ...address });
      // Dispatch without yielding: no dynamic import can settle between the edit and tick.
      const op = { kind: 'dig', centre: { ...pos, s: 22 }, radiusM: 1, strength: 1 };
      port2.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'applyOp', op, command: 1, revision: 0 },
        }),
      );
      const behaviour = { kind: 'terraform', area: '@player', radiusM: 1, shape: 'dig' };
      deliver({
        v: 1,
        type: 'sidekickTask',
        task: { ...address, id: 'terrain', commandId: 'cmd', behaviour },
      });
      system.tick(world, TICK_S);
      await vi.waitFor(() => expect(getDiggingState(world).log.entries).toHaveLength(2));
      await vi.waitFor(() =>
        expect(patches).toMatchObject([
          { type: 'digPatch', command: 1, revision: 1, keep: 1, ops: [{ kind: 'dig' }] },
        ]),
      );
    } finally {
      port1.close();
      port2.close();
    }
  });

  it.each([
    { kind: 'terraform', area: '@player', radiusM: 1, shape: 'dig' },
    { kind: 'dig_down', at: '@player', depthM: 4 },
  ])('executes $kind and rolls back only for the bound drone', async (behaviour) => {
    const { scope, posted, deliver } = fakeScope();
    const handle = startSimWorker(scope);
    handles.push(handle);
    deliver(makeInit(['sidekick', 'digging']));
    await waitForReady(posted);
    const { spec } = ringSpecFromName('terraform-test-ring', presets.small);
    const pos = { ts0: 1, s: 20, u: -2000, h: heightAt(ringContextForSpec(spec), 1, 20, -2000) };
    deliver({ v: 1, type: 'setRing', spec, spawn: { ...pos, s: 120 }, look: [0, 0] });
    const world = handle.world;
    if (!world) throw new Error('worker did not initialise');
    teleport(world, pos, [0, 0]);
    const address = { ownerId: 'alice', sidekick: 'alice:1' };
    deliver({ __arcwardSidekickSession: true, ...address });
    deliver({ v: 1, type: 'sidekickSpawn', ...address });
    const task = { ...address, id: 'terrain', commandId: 'cmd', behaviour };
    deliver({ v: 1, type: 'sidekickTask', task });
    system.tick(world, TICK_S);
    const state = getDiggingState(world);
    expect(state.log.entries).toMatchObject([
      { author: 'agent:sidekick:alice:1', taskId: task.id },
    ]);
    expect(state.store?.editedChunkCount).toBeGreaterThan(0);
    for (let i = 1; i < SIDEKICK_CADENCE_TICKS; i++) system.tick(world, TICK_S);
    expect(state.log.entries).toHaveLength(1);
    if (behaviour.kind === 'dig_down') {
      system.tick(world, TICK_S);
      expect(state.log.entries).toHaveLength(2);
    }
    const dirty = drainDirtyChunks(world);
    expect(dirty.length).toBeGreaterThan(0);
    const undo = { v: 1, type: 'sidekickUndo', ...address, taskId: task.id };
    const beforeSpoofs = posted.length;
    deliver({ ...undo, ownerId: 'bob' });
    deliver({ ...undo, sidekick: 'alice:2' });
    expect(posted).toHaveLength(beforeSpoofs);
    expect(state.log.entries).toHaveLength(behaviour.kind === 'dig_down' ? 2 : 1);
    expect(drainDirtyChunks(world)).toEqual([]);
    deliver(undo);
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'sidekickEvent',
        taskId: task.id,
        commandId: task.id,
        event: 'done',
        reason: 'completed',
      }),
    );
    expect(drainDirtyChunks(world)).toEqual(dirty);
    // An undo during a shaft must also stop future strokes.
    for (let i = 0; i < SIDEKICK_CADENCE_TICKS; i++) system.tick(world, TICK_S);
    expect(state.log.entries).toHaveLength(0);
    expect(state.store?.editedChunkCount).toBe(0);
  });

  it('validates sideband session & place type guards strictly', () => {
    expect(isSidekickSessionSimMessage({ __arcwardSidekickSession: true, ownerId: 'alice' })).toBe(
      true,
    );
    expect(
      isSidekickSessionSimMessage({
        __arcwardSidekickSession: true,
        ownerId: 'alice',
        sidekick: 'alice:2',
      }),
    ).toBe(true);
    expect(isSidekickSessionSimMessage({ __arcwardSidekickSession: true, ownerId: null })).toBe(
      true,
    );
    expect(isSidekickSessionSimMessage({ __arcwardSidekickSession: true, ownerId: '' })).toBe(
      false,
    );
    expect(
      isSidekickSessionSimMessage({
        __arcwardSidekickSession: true,
        ownerId: 'alice',
        sidekick: 'bob:1',
      }),
    ).toBe(false);

    expect(
      isSidekickPlaceSimMessage({
        __arcwardSidekickPlace: true,
        op: 'name',
        name: 'Camp',
        pos: { ts0: 0, s: 10, u: 0, h: 5 },
      }),
    ).toBe(true);
    expect(isSidekickPlaceSimMessage({ __arcwardSidekickPlace: true, op: 'list', id: 7 })).toBe(
      true,
    );
    expect(
      isSidekickPlaceSimMessage({ __arcwardSidekickPlace: true, op: 'forget', name: '' }),
    ).toBe(false);
    expect(
      isSidekickPlaceSimMessage({
        __arcwardSidekickPlace: true,
        op: 'name',
        name: 'Bad',
        pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
      }),
    ).toBe(false);
  });

  it('stays completely dormant when sidekick flag is disabled (zero lazy load, zero replies)', async () => {
    const spyLoad = vi.fn(async () => ({ system: { name: 'sidekick', order: 130, tick() {} } }));
    const lazyEntries = discoverLazySystems().map((e) =>
      e.id === 'sidekick' ? { ...e, load: spyLoad } : e,
    );
    const { scope, posted, deliver } = fakeScope();
    const handle = startSimWorker(scope, {
      lazySystems: lazyEntries,
      sidekickSession: { ownerId: 'alice', sidekick: 'alice:1' },
    });
    handles.push(handle);

    deliver(makeInit([]));
    await waitForReady(posted);

    const { spec } = ringSpecFromName('delvor-furraszen', presets.small);
    deliver({
      v: 1,
      type: 'setRing',
      spec,
      spawn: { ts0: 0, s: 0, u: 0, h: 0 },
      look: [0, 0],
    });
    deliver({ v: 1, type: 'sidekickSpawn', ownerId: 'alice', sidekick: 'alice:1' });
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: 1,
      refs: ['@player'],
    });
    deliver({ __arcwardSidekickPlace: true, op: 'list', id: 1 });

    expect(spyLoad).not.toHaveBeenCalled();
    const sidekickReplies = posted.filter((m) => {
      const t = (m as { type?: string; __arcwardSidekickPlaces?: boolean } | null)?.type;
      return (
        t === 'sidekickState' ||
        t === 'sidekickEvent' ||
        t === 'refsResolved' ||
        Boolean((m as { __arcwardSidekickPlaces?: boolean } | null)?.__arcwardSidekickPlaces)
      );
    });
    expect(sidekickReplies).toEqual([]);
  });

  it('rejects untrusted spawn/resolveRefs without a trusted session and refuses spoofed owners', async () => {
    const { scope, posted, deliver } = fakeScope();
    const handle = startSimWorker(scope);
    handles.push(handle);

    deliver(makeInit(['sidekick']));
    await waitForReady(posted);

    const { spec } = ringSpecFromName('delvor-furraszen', presets.small);
    deliver({
      v: 1,
      type: 'setRing',
      spec,
      spawn: { ts0: 0, s: 0, u: 0, h: 0 },
      look: [0, 0],
    });

    // No trusted session yet — worker must NEVER trust ownerId from sidekickSpawn or resolveRefs!
    deliver({ v: 1, type: 'sidekickSpawn', ownerId: 'mallory', sidekick: 'mallory:1' });
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'mallory',
      sidekick: 'mallory:1',
      id: 9,
      refs: ['@player'],
    });
    expect(
      posted.filter((m) => {
        const t = (m as { type?: string } | null)?.type;
        return t === 'refsResolved' || t === 'sidekickState' || t === 'sidekickEvent';
      }),
    ).toEqual([]);

    // Bind trusted private session for alice:1 — bob & alice:2 must still be rejected!
    deliver({ __arcwardSidekickSession: true, ownerId: 'alice', sidekick: 'alice:1' });
    deliver({ v: 1, type: 'sidekickSpawn', ownerId: 'bob', sidekick: 'bob:1' });
    deliver({ v: 1, type: 'sidekickSpawn', ownerId: 'alice', sidekick: 'alice:2' });
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'bob',
      sidekick: 'bob:1',
      id: 10,
      refs: ['@player'],
    });
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'alice',
      sidekick: 'alice:2',
      id: 11,
      refs: ['@player'],
    });
    expect(
      posted.filter((m) => {
        const t = (m as { type?: string } | null)?.type;
        return t === 'refsResolved' || t === 'sidekickState' || t === 'sidekickEvent';
      }),
    ).toEqual([]);
  });

  it('handles trusted spawn, task/recall, overlapping resolveRefs ids, ring-local places, and null revocation', async () => {
    const { scope, posted, deliver } = fakeScope();
    const handle = startSimWorker(scope);
    handles.push(handle);

    deliver(makeInit(['sidekick']));
    await waitForReady(posted);

    const { spec: specA } = ringSpecFromName('delvor-furraszen', presets.small);
    const { spec: specB } = ringSpecFromName('amber-hollow', presets.small);
    deliver({
      v: 1,
      type: 'setRing',
      spec: specA,
      spawn: { ts0: 0, s: 120, u: 0, h: 0 },
      look: [0, 0],
    });
    deliver({ __arcwardSidekickSession: true, ownerId: 'alice', sidekick: 'alice:1' });

    const campPos: RingPos = {
      ts0: handle.world?.view.pos.ts0 ?? 0,
      s: (handle.world?.view.pos.s ?? 120) + 1.5,
      u: handle.world?.view.pos.u ?? 0,
      h: handle.world?.view.pos.h ?? 0,
    };
    deliver({ __arcwardSidekickPlace: true, op: 'name', name: 'Camp', pos: campPos });
    deliver({ __arcwardSidekickPlace: true, op: 'list', id: 1 });

    const listReply = posted.find(
      (m) => (m as { __arcwardSidekickPlaces?: boolean } | null)?.__arcwardSidekickPlaces === true,
    ) as
      | {
          __arcwardSidekickPlaces: true;
          id?: number;
          ringKey: string;
          places: Array<{ name: string; pos: RingPos }>;
        }
      | undefined;
    expect(listReply?.id).toBe(1);
    expect(listReply?.ringKey).toBe(ringKey(specA));
    expect(listReply?.places.map((p) => p.name)).toEqual(['Camp']);

    // Overlapping resolveRefs requests preserve independent ids and resolve @player + @place:Camp
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: 101,
      refs: ['@player', '@place:Camp'],
    });
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: 102,
      refs: ['@target', 'feature:nearest'],
    });
    // > 6 refs must be rejected cleanly (null reply)
    const tooManyRefs: SidekickRef[] = [
      '@player',
      '@target',
      '@place:Camp',
      '@place:A',
      '@place:B',
      '@place:C',
      '@place:D',
    ];
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: 103,
      refs: tooManyRefs,
    });

    const refReplies = posted.filter(
      (m): m is Extract<SimToMain, { type: 'refsResolved' }> =>
        (m as { type?: string } | null)?.type === 'refsResolved',
    );
    expect(refReplies.map((r) => r.id)).toEqual([101, 102]);
    expect(refReplies[0]?.refs.map((r) => r.ref)).toEqual(['@player', '@place:Camp']);

    // Spawn + queue wait & go_to @place:Camp + recall -> emits sidekickState & sidekickEvent!
    deliver({ v: 1, type: 'sidekickSpawn', ownerId: 'alice', sidekick: 'alice:1' });
    deliver({
      v: 1,
      type: 'sidekickTask',
      task: {
        id: 't-wait',
        commandId: 'cmd-1',
        ownerId: 'alice',
        sidekick: 'alice:1',
        behaviour: { kind: 'wait' },
      },
    });
    deliver({
      v: 1,
      type: 'sidekickTask',
      task: {
        id: 't-camp',
        commandId: 'cmd-2',
        ownerId: 'alice',
        sidekick: 'alice:1',
        behaviour: { kind: 'go_to', to: '@place:Camp' },
      },
    });

    await vi.waitFor(() => {
      const events = posted.filter(
        (m): m is Extract<SimToMain, { type: 'sidekickEvent' }> =>
          (m as { type?: string } | null)?.type === 'sidekickEvent',
      );
      const waitDone = events.find((e) => e.taskId === 't-wait');
      const campDone = events.find((e) => e.taskId === 't-camp');
      expect(waitDone?.event).toBe('done');
      expect(campDone?.event).toBe('done');
      expect(posted.some((m) => (m as { type?: string } | null)?.type === 'sidekickState')).toBe(
        true,
      );
    });

    deliver({ v: 1, type: 'sidekickRecall', ownerId: 'alice', sidekick: 'alice:1' });

    // Forgetting Camp removes it from specA place memory cleanly
    deliver({ __arcwardSidekickPlace: true, op: 'forget', name: 'Camp' });
    deliver({ __arcwardSidekickPlace: true, op: 'list', id: 2 });
    const listAfterForget = posted.find(
      (m) =>
        (m as { __arcwardSidekickPlaces?: boolean; id?: number } | null)
          ?.__arcwardSidekickPlaces === true && (m as { id?: number }).id === 2,
    ) as { places: Array<{ name: string }> } | undefined;
    expect(listAfterForget?.places).toEqual([]);
    // Re-name Camp on specA to verify ring-local isolation against specB
    deliver({ __arcwardSidekickPlace: true, op: 'name', name: 'Camp', pos: campPos });

    // Switching ring keeps Camp isolated to specA (not visible on specB!)
    deliver({
      v: 1,
      type: 'setRing',
      spec: specB,
      spawn: { ts0: 0, s: 10, u: 0, h: 0 },
      look: [0, 0],
    });
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: 201,
      refs: ['@place:Camp', '@player'],
    });
    const replyB = posted.find(
      (m): m is Extract<SimToMain, { type: 'refsResolved' }> =>
        (m as { type?: string; id?: number } | null)?.type === 'refsResolved' &&
        (m as { id?: number }).id === 201,
    );
    expect(replyB?.refs.map((r) => r.ref)).toEqual(['@player']);

    // Revoking with ownerId: null drops active session & resolver cleanly
    deliver({ __arcwardSidekickSession: true, ownerId: null });
    const countBeforeRevoked = posted.length;
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: 301,
      refs: ['@player'],
    });
    deliver({ v: 1, type: 'sidekickSpawn', ownerId: 'alice', sidekick: 'alice:1' });
    const afterRevoked = posted.slice(countBeforeRevoked).filter((m) => {
      const t = (m as { type?: string } | null)?.type;
      return t === 'refsResolved' || t === 'sidekickState' || t === 'sidekickEvent';
    });
    expect(afterRevoked).toEqual([]);

    // Re-binding to a different owner (bob) creates a fresh resolver with zero inherited places!
    deliver({
      v: 1,
      type: 'setRing',
      spec: specA,
      spawn: { ts0: 0, s: 120, u: 0, h: 0 },
      look: [0, 0],
    });
    deliver({ __arcwardSidekickSession: true, ownerId: 'bob', sidekick: 'bob:1' });
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'bob',
      sidekick: 'bob:1',
      id: 401,
      refs: ['@place:Camp', '@player'],
    });
    const replyBob = posted.find(
      (m): m is Extract<SimToMain, { type: 'refsResolved' }> =>
        (m as { type?: string; id?: number } | null)?.type === 'refsResolved' &&
        (m as { id?: number }).id === 401,
    );
    expect(replyBob?.refs.map((r) => r.ref)).toEqual(['@player']);
  });

  async function buildWorker(extraFlags: string[] = []) {
    vi.useFakeTimers();
    const { scope, posted, deliver } = fakeScope();
    const handle = startSimWorker(scope);
    handles.push(handle);
    deliver(makeInit(['sidekick', 'sidekick-build', 'building', ...extraFlags]));
    // setRing can precede the lazy bridge: the protected spawn is still s=120.
    const { spec } = ringSpecFromName('selected-ring-a', presets.small);
    const h = heightAt(ringContextForSpec(spec), 0, 2, 0);
    const site = { ts0: 0, s: 10, u: 0, h };
    deliver({ v: 1, type: 'setRing', spec, spawn: { ...site, s: 120 }, look: [0, 0] });
    await waitForReady(posted);
    const world = handle.world;
    if (!world) throw new Error('worker did not initialise');
    const ground = createHeightFieldGround(() => h, spec.circumferenceM);
    setPlayerGround(world, ground);
    setBuildingGround(world, ground);
    teleport(world, { ...site, s: 30, h: h + 1.5 }, [0, 0]);
    const address = { ownerId: 'alice', sidekick: 'alice:1' };
    const job = { ...address, id: 'tower', taskId: 'task-tower' };
    const build = {
      v: 1,
      type: 'sidekickBuildJob',
      job,
      step: {
        kind: 'place',
        at: '@place:camp',
        blueprint: {
          v: 1,
          footprintM: [2, 2],
          parts: [{ kind: 'stone-wall', s: 0, u: 0, h: 0, rot: 0 }],
        },
      },
    } satisfies MainToSim;
    const states = () =>
      posted.filter(
        (m): m is Extract<SimToMain, { type: 'sidekickJobState' }> =>
          (m as SimToMain).type === 'sidekickJobState',
      );
    deliver(build);
    deliver({ __arcwardSidekickSession: true, ...address });
    deliver(build);
    deliver({ v: 1, type: 'sidekickSpawn', ...address });
    deliver({ __arcwardSidekickPlace: true, op: 'name', name: 'camp', pos: site });
    deliver({ ...build, step: { ...build.step, at: site } });
    expect(states()).toEqual([]);
    const batches = () =>
      posted.filter((m) => (m as { type: string }).type === '__arcwardSidekickParts');
    return { deliver, posted, states, batches, build, world, address, job, site, spec };
  }

  it('publishes only committed geometry, before completion, and clears on undo', async () => {
    const { deliver, posted, batches, build, world, address, spec } = await buildWorker();
    deliver(build);
    vi.advanceTimersByTime(50);
    expect(batches()).toEqual([]);
    vi.advanceTimersByTime(400);
    const parts = structuredClone(getBuildingLog(world).parts);
    expect(parts).toHaveLength(1);
    expect(batches()).toMatchObject([{ ...address, ringKey: ringKey(spec), parts }]);
    expect(posted.indexOf(batches()[0])).toBeLessThan(
      posted.findIndex((m) => (m as { phase?: string }).phase === 'done'),
    );
    deliver({ v: 1, type: 'sidekickUndo', ...address, taskId: build.job.id });
    expect(batches()).toMatchObject([{ parts }, { parts: [] }]);
  });

  it('flies, builds and stops on worker ticks, discarding stale commands and jobs', async () => {
    const { deliver, posted, states, batches, build, world, address, job } = await buildWorker();
    deliver(build);
    expect(states()).toMatchObject([{ ...job, phase: 'waiting' }]);
    vi.advanceTimersByTime(50);
    expect(states().at(-1)).toMatchObject({ ...job, phase: 'checking' });
    expect(getBuildingLog(world).ops).toHaveLength(0);
    expect(posted).toContainEqual(
      expect.objectContaining({ type: 'sidekickState', mode: 'fly', status: 'running' }),
    );
    vi.advanceTimersByTime(400);
    expect(states().at(-1)).toMatchObject({ ...job, phase: 'done', partsPlaced: 1 });
    const poses = posted
      .filter(
        (m): m is Extract<SimToMain, { type: 'sidekickState' }> =>
          (m as SimToMain).type === 'sidekickState',
      )
      .map((m) => m.pose.pos);
    for (const [i, pos] of poses.entries()) {
      const prev = poses[i - 1];
      if (prev)
        expect(Math.hypot(pos.s - prev.s, pos.u - prev.u)).toBeLessThanOrEqual(
          SIDEKICK_BUILD_FLIGHT_MPS * TICK_S + 1e-9,
        );
    }
    expect(getBuildingLog(world).ops).toHaveLength(1);
    deliver({ ...build, job: { ...job, id: 'cancel' } });
    deliver({ v: 1, type: 'sidekickJobStop', jobId: 'cancel', ...address });
    expect(states().at(-1)).toMatchObject({ id: 'cancel', phase: 'stopped' });
    deliver({ ...build, job: { ...job, id: 'stale' } });
    const before = states();
    deliver({ __arcwardSidekickSession: true, ownerId: 'bob', sidekick: 'bob:1' });
    deliver({ v: 1, type: 'sidekickSpawn', ownerId: 'bob', sidekick: 'bob:1' });
    deliver(build);
    vi.advanceTimersByTime(100);
    expect(states()).toEqual(before);
    expect(batches().at(-1)).toMatchObject({ ...address, parts: [] });
    expect(getBuildingLog(world).ops).toHaveLength(1);
  });

  it.each(['taller', 'wider'])('bounds %s expansion of the selected build', async (op) => {
    const { deliver, states, build, world, job, site } = await buildWorker();
    // A 25-part layer or edge repeated 20 times would make 525 parts.
    const parts = Array.from({ length: 25 }, (_, i) => ({
      ...build.step.blueprint.parts[0],
      s: op === 'taller' ? Math.floor(i / 5) - 2 : 0,
      u: (i % 5) - 2,
      h: op === 'wider' ? Math.floor(i / 5) : 0,
    }));
    deliver({
      ...build,
      step: { ...build.step, blueprint: { v: 1, footprintM: [10, 10], parts } },
    });
    vi.advanceTimersByTime(800);
    expect(states().at(-1)).toMatchObject({ phase: 'done', partsPlaced: 25 });
    teleport(world, { ...site, s: 2, h: site.h + 1.5 }, [0, 0]);
    deliver({
      ...build,
      job: { ...job, id: op },
      step: { kind: 'modify', target: '@selected', op, cells: 20 },
    });
    vi.advanceTimersByTime(50);
    expect(states().at(-1)).toMatchObject({ id: op, phase: 'failed', reason: 'too-many-parts' });
    expect(getBuildingLog(world).ops).toHaveLength(25);
  });

  it('uses live selection for modify and drops the old queue on ring change', async () => {
    const { deliver, states, batches, build, world, address, job, site, spec } =
      await buildWorker();
    deliver(build);
    vi.advanceTimersByTime(450);
    teleport(world, { ...site, s: 2, h: site.h + 1.5 }, [0, 0]);
    const modify = {
      ...build,
      job: { ...job, id: 'raise' },
      step: { kind: 'modify', target: '@selected', op: 'taller', cells: 1 },
    };
    deliver(modify);
    expect(states().at(-1), JSON.stringify(states())).toMatchObject({
      id: 'raise',
      phase: 'waiting',
    });
    vi.advanceTimersByTime(50);
    expect(states().at(-1)).toMatchObject({ id: 'raise', phase: 'done' });
    expect(getBuildingLog(world).parts).toHaveLength(2);
    expect(batches().at(-1)).toMatchObject({ parts: getBuildingLog(world).parts });
    deliver({ ...modify, job: { ...job, id: 'again' } });
    const before = states();
    deliver({ v: 1, type: 'setRing', spec: { ...spec }, spawn: site, look: [0, 0] });
    deliver({ v: 1, type: 'sidekickSpawn', ...address });
    vi.advanceTimersByTime(100);
    expect(states()).toEqual(before);
    expect(batches().at(-1)).toMatchObject({ parts: [] });
    deliver(modify);
    expect(states().at(-1)).toMatchObject({ phase: 'failed', reason: 'unknown-instance' });
  });

  it('requires live shared permissions and respects the agent burst across ticks', async () => {
    const { deliver, states, batches, build, world, address, job } = await buildWorker([
      'shared-edits',
    ]);
    deliver(build);
    vi.advanceTimersByTime(450);
    expect(states().at(-1)).toMatchObject({ phase: 'failed', reason: 'claimed' });
    world.canBuildOnLand = (_, owner) => owner === address.ownerId;
    const parts = Array.from({ length: 9 }, (_, i) => ({
      kind: 'stone-wall',
      s: i % 3,
      u: Math.floor(i / 3),
      h: 0,
      rot: 0,
    }));
    deliver({
      ...build,
      job: { ...job, id: 'block' },
      step: { ...build.step, blueprint: { v: 1, footprintM: [6, 6], parts } },
    });
    vi.advanceTimersByTime(200);
    expect(getBuildingLog(world).ops).toHaveLength(8);
    deliver({ v: 1, type: 'sidekickRecall', ...address });
    expect(states().at(-1)).toMatchObject({ id: 'block', phase: 'stopped', partsPlaced: 8 });
    vi.advanceTimersByTime(1100);
    expect(getBuildingLog(world).ops).toHaveLength(8);
    expect(batches().at(-1)).toMatchObject({ parts: getBuildingLog(world).parts });
  });

  it('round-trips @selected through the sidekick worker with owner/ring isolation and no new edit authority (#7298)', async () => {
    const { scope, posted, deliver } = fakeScope();
    const handle = startSimWorker(scope);
    handles.push(handle);
    deliver(makeInit(['sidekick', 'sidekick-build', 'building']));
    await waitForReady(posted);

    const { spec: specA } = ringSpecFromName('selected-ring-a', presets.small);
    const { spec: specB } = ringSpecFromName('selected-ring-b', presets.small);
    const flatH = heightAt(ringContextForSpec(specA), 0, 2, 0);
    const flatGround = createHeightFieldGround(() => flatH, specA.circumferenceM);
    const viewPos = { ts0: 0, s: 2, u: 0, h: flatH + 1.5 };

    deliver({ v: 1, type: 'setRing', spec: specA, spawn: viewPos, look: [0, 0] });
    const world = handle.world;
    if (!world) throw new Error('worker did not initialise');
    teleport(world, viewPos, [0, 0]);
    setPlayerGround(world, flatGround);
    setBuildingGround(world, flatGround);

    // A loose player part is not a tracked build, so @selected never names it.
    expect(
      placeWorldBuildingPart(world, {
        kind: 'stone-wall',
        pos: { ts0: 0, s: 6, u: 6, h: flatH },
        yawRad: 0,
        author: 'other-player',
      }).placed,
    ).toBe(true);

    // Unbound worker drops @selected requests.
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: 500,
      refs: ['@selected'],
    });
    expect(posted.some((m) => (m as { type?: string; id?: number } | null)?.id === 500)).toBe(
      false,
    );

    // Establish both test controllers before seeding their shared world queue.
    deliver({ __arcwardSidekickSession: true, ownerId: 'alice', sidekick: 'alice:1' });
    const bridge = createSidekickWorkerBridge();
    bridge.setSession(world, { ownerId: 'alice', sidekick: 'alice:1' });
    // A two-storey sidekick build ahead of the player: @selected covers the whole instance.
    const site = { ts0: 0, s: 10, u: 0, h: flatH };
    bindSidekickBuild(world, {
      ownerId: 'alice',
      sidekick: 'alice:1',
      featureSource: { featuresNear: () => [] },
      // Keep the spawn protection zone away from the test site.
      spawnAnchor: { ts0: 40, s: 0, u: 0, h: flatH },
    });
    enqueueSidekickBuild(world, {
      id: 'tower',
      taskId: 'task-tower',
      ownerId: 'alice',
      sidekick: 'alice:1',
      blueprint: {
        v: 1,
        parts: [
          { kind: 'stone-wall', s: 0, u: 0, h: 0, rot: 0 },
          { kind: 'stone-wall', s: 0, u: 0, h: 1, rot: 0 },
        ],
        footprintM: [2, 2],
      },
      at: site,
    });
    stepWorldSidekickBuild(world, TICK_S, { pos: { ...site }, grounded: true });
    const built = getSidekickBuildInstances(world);
    expect(built.size, JSON.stringify(getSidekickBuildJobState(world, 'tower'))).toBe(1);
    const [, towerParts] = [...built][0] ?? [];
    const placed = { part: towerParts?.[0] };
    if (!placed.part) throw new Error('expected a tracked build');
    const opsBefore = getBuildingLog(world).ops.length;

    // Refreshing the same session preserves the build; no instanceId crosses the channel.
    deliver({ __arcwardSidekickSession: true, ownerId: 'alice', sidekick: 'alice:1' });
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: 501,
      refs: ['@selected'],
    });
    const workerReply = posted.find(
      (m): m is Extract<SimToMain, { type: 'refsResolved' }> =>
        (m as { type?: string; id?: number } | null)?.type === 'refsResolved' &&
        (m as { id?: number }).id === 501,
    );
    expect(workerReply?.refs).toHaveLength(1);
    expect(workerReply?.refs[0]?.ref).toBe('@selected');
    expect(workerReply?.refs[0]?.selected).toEqual({
      bounds: {
        sizeS: expect.closeTo(2.0, 6),
        sizeU: expect.closeTo(0.45, 6),
        heightM: expect.closeTo(2.4 + 1.5, 6),
      },
      partCount: 2,
    });
    expect('instanceId' in (workerReply?.refs[0] ?? {})).toBe(false);

    const select = {
      __arcwardSidekickSelect: true,
      ownerId: 'alice',
      sidekick: 'alice:1',
      ringKey: ringKey(specA),
      op: 'select',
    };
    const readSelection = (id: number) => {
      deliver({
        v: 1,
        type: 'resolveRefs',
        ownerId: 'alice',
        sidekick: 'alice:1',
        id,
        refs: ['@selected'],
      });
      return posted.find(
        (m): m is Extract<SimToMain, { type: 'refsResolved' }> =>
          (m as { id?: number } | null)?.id === id,
      )?.refs;
    };
    const stale = [
      { ownerId: 'bob', sidekick: 'bob:1' },
      { sidekick: 'alice:2' },
      { sidekick: undefined },
      { ringKey: ringKey(specB) },
    ];
    for (const address of stale) deliver({ ...select, ...address });
    const flags = world.flags;
    for (const missing of ['sidekick', 'sidekick-build']) {
      world.flags = new Set([...flags].filter((flag) => flag !== missing));
      deliver(select);
    }
    world.flags = flags;
    teleport(world, viewPos, [Math.PI, 0]);
    expect(readSelection(503)).toEqual([]);
    teleport(world, viewPos, [0, 0]);
    deliver(select);
    teleport(world, viewPos, [Math.PI, 0]);
    for (const address of stale) deliver({ ...select, ...address, op: 'clear' });
    deliver({ ...select, op: 'unknown' });
    expect(readSelection(504)).toEqual(workerReply?.refs);
    deliver({ ...select, op: 'clear' });
    expect(readSelection(505)).toEqual([]);

    // Selecting empty space must not resolve the old pin, even with a supplied part ID.
    teleport(world, viewPos, [0, 0]);
    deliver(select);
    teleport(world, viewPos, [Math.PI, 0]);
    deliver({ ...select, partId: placed.part.id });
    expect(readSelection(506)).toEqual([]);

    // Cross-owner resolveRefs is rejected
    deliver({
      v: 1,
      type: 'resolveRefs',
      ownerId: 'mallory',
      sidekick: 'alice:1',
      id: 502,
      refs: ['@selected'],
    });
    expect(posted.some((m) => (m as { type?: string; id?: number } | null)?.id === 502)).toBe(
      false,
    );

    // Direct bridge explicit selection, ring-change clearing, owner switch isolation, and zero mutations
    teleport(world, viewPos, [Math.PI, 0]);
    expect(bridge.selectBuild(world, placed.part.id)).toBe(true);
    const selectedReply = bridge.handleResolveRefs(world, {
      v: 1,
      type: 'resolveRefs',
      ownerId: 'alice',
      sidekick: 'alice:1',
      id: 601,
      refs: ['@selected'],
    });
    expect(selectedReply?.refs[0]?.selected?.partCount).toBe(2);

    // Switching owner clears alice's selection
    bridge.setSession(world, { ownerId: 'bob', sidekick: 'bob:1' });
    const bobReply = bridge.handleResolveRefs(world, {
      v: 1,
      type: 'resolveRefs',
      ownerId: 'bob',
      sidekick: 'bob:1',
      id: 602,
      refs: ['@selected'],
    });
    expect(bobReply?.refs).toEqual([]);

    // Re-select as bob then clear on ring change
    expect(bridge.selectBuild(world, placed.part.id)).toBe(true);
    world.ring = specB;
    bridge.onRingChanged(world);
    world.ring = specA;
    const afterRing = bridge.handleResolveRefs(world, {
      v: 1,
      type: 'resolveRefs',
      ownerId: 'bob',
      sidekick: 'bob:1',
      id: 603,
      refs: ['@selected'],
    });
    expect(afterRing?.refs).toEqual([]);
    expect(getBuildingLog(world).ops.length).toBe(opsBefore);
    bridge.dispose(world);
  });
});
