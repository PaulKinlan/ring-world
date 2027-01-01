import {
  INPUT_SNAPSHOT_BYTES,
  type MainToSim,
  type SidekickJobStateMessage,
  type SimToMain,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
} from '@arcward/core';
import { flushAll, stopObs } from '@arcward/obs';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  createHeightFieldGround,
  getBuildingLog,
  setBuildingGround,
  setPlayerGround,
  startSimWorker,
  teleport,
} from '@arcward/sim';
import { heightAt, ringContext } from '@arcward/worldgen';
import { expect, it, vi } from 'vitest';

it('rejects an unprompted shared build, throttles the owner and isolates the next player', async () => {
  vi.useFakeTimers();
  let onReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    onReady = resolve;
  });
  const states: SidekickJobStateMessage[] = [];
  const events = new EventTarget();
  const scope: WorkerScope = {
    crossOriginIsolated: true,
    addEventListener(type, listener) {
      events.addEventListener(type, listener as EventListener);
    },
    postMessage(data: unknown) {
      const message = data as SimToMain;
      if (message.type === 'ready') onReady();
      if (message.type === 'sidekickJobState') states.push(message);
    },
  };
  const send = (data: unknown) => events.dispatchEvent(new MessageEvent('message', { data }));
  const snapshots = new MessageChannel();
  const obs = new MessageChannel();
  const handle = startSimWorker(scope);
  try {
    send({
      v: 1,
      type: 'init',
      flags: ['sidekick', 'sidekick-build', 'building', 'shared-edits'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapshots.port1,
      obs: obs.port1,
    } satisfies MainToSim);
    const { spec } = ringSpecFromName('selected-ring-a', presets.small);
    const h = heightAt(ringContext(spec), 0, 2, 0);
    const site = { ts0: 0, s: 10, u: 0, h };
    send({
      v: 1,
      type: 'setRing',
      spec,
      spawn: { ...site, s: 120 },
      look: [0, 0],
    } satisfies MainToSim);
    await ready;
    const world = handle.world;
    if (!world) throw new Error('No sim world');
    const ground = createHeightFieldGround(() => h, spec.circumferenceM);
    setPlayerGround(world, ground);
    setBuildingGround(world, ground);
    world.canBuildOnLand = () => true;
    teleport(world, { ...site, s: 30, h: h + 1.5 }, [0, 0]);
    function spawn(ownerId: string) {
      const address = { ownerId, sidekick: `${ownerId}:1` };
      send({ __arcwardSidekickSession: true, ...address });
      send({ v: 1, type: 'sidekickSpawn', ...address } satisfies MainToSim);
      return address;
    }
    const alice = spawn('alice');
    send({ __arcwardSidekickPlace: true, op: 'name', name: 'camp', pos: site });
    const parts = Array.from(
      { length: 9 },
      (_, i) =>
        ({
          kind: 'stone-wall',
          s: i % 3,
          u: Math.floor(i / 3),
          h: 0,
          rot: 0,
        }) as const,
    );
    const build = {
      v: 1,
      type: 'sidekickBuildJob',
      job: { ...alice, id: 'walls', taskId: 'owner-input' },
      step: { kind: 'place', at: '@place:camp', blueprint: { v: 1, footprintM: [6, 6], parts } },
    } satisfies MainToSim;
    send({ ...build, job: { ...alice, id: 'unsolicited', taskId: '' } });
    vi.advanceTimersByTime(500);
    expect(states.at(-1)).toMatchObject({ phase: 'failed', reason: 'missing-task-id' });
    expect(getBuildingLog(world).ops).toHaveLength(0);
    send(build);
    vi.advanceTimersByTime(600);
    expect(getBuildingLog(world).ops).toHaveLength(8);
    vi.advanceTimersByTime(1000);
    expect(states.at(-1)).toMatchObject({ phase: 'done', partsPlaced: 9 });
    // Verify the same sightline and edit resolve for the owner before changing sessions.
    const view = { ...site, s: 2, h: h + 1.5 };
    teleport(world, view, [0, 0]);
    const modify = {
      ...build,
      job: { ...alice, id: 'preview', taskId: 'alice-edit' },
      step: { kind: 'modify', target: '@selected', op: 'taller', cells: 1 },
    } satisfies MainToSim;
    send(modify);
    expect(states.at(-1)).toMatchObject({ id: 'preview', phase: 'waiting' });
    send({ v: 1, type: 'sidekickJobStop', jobId: 'preview', ...alice } satisfies MainToSim);
    expect(states.at(-1)).toMatchObject({ id: 'preview', phase: 'stopped' });
    const before = structuredClone(getBuildingLog(world).ops);
    const bob = spawn('bob');
    teleport(world, view, [0, 0]);
    send({ ...modify, job: { ...bob, id: 'raise', taskId: 'bob-input' } });
    vi.advanceTimersByTime(500);
    expect(states.at(-1)).toMatchObject({
      id: 'raise',
      phase: 'failed',
      reason: 'unknown-instance',
    });
    expect(getBuildingLog(world).ops).toEqual(before);
  } finally {
    handle.stop();
    vi.useRealTimers();
    await flushAll();
    stopObs();
    for (const channel of [snapshots, obs]) {
      channel.port1.close();
      channel.port2.close();
    }
  }
});
