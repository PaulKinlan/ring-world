import type { MainToSim, SimToMain, WorkerScope } from '@arcward/core';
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
import { Channel } from '@arcward/transport';
import { heightAt, ringContext } from '@arcward/worldgen';
import { expect, it, vi } from 'vitest';
import type { App } from '../../app.ts';
import { attachSidekick } from '../boot.ts';
import { mountBuild } from './panel.ts';

it('places a tower through the real sim worker session and rolls it back by author', async () => {
  const flags = ['sidekick', 'sidekick-build', 'building'];
  const { spec } = ringSpecFromName('selected-ring-a', presets.small);
  const { port1, port2 } = new MessageChannel();
  const snapshots = new MessageChannel();
  const obs = new MessageChannel();
  const worker = startSimWorker(port1 as unknown as WorkerScope);
  const sim = new Channel<SimToMain, MainToSim>(port2);
  port1.start();
  port2.start();
  const app = { sim, flags, spec, address: { shared: false } } as unknown as App;
  const ready = new Promise<void>((resolve) => sim.on('ready', () => resolve()));
  const h = heightAt(ringContext(spec), 0, 2, 0);
  sim.send(
    {
      v: 1,
      type: 'init',
      flags,
      snapshots: { input: null, view: null },
      snapshotPort: snapshots.port1,
      obs: obs.port1,
    },
    [snapshots.port1, obs.port1],
  );
  sim.send({ v: 1, type: 'setRing', spec, spawn: { ts0: 0, s: 120, u: 0, h }, look: [0, 0] });
  await ready;
  const world = worker.world;
  if (!world) throw Error('No sim world');
  const ground = createHeightFieldGround(() => h, spec.circumferenceM);
  setPlayerGround(world, ground);
  setBuildingGround(world, ground);
  teleport(world, { ts0: 0, s: 2, u: 0, h: h + 1.5 }, [0, -0.7]);
  const simWorker = port2 as unknown as Worker;
  const controller = attachSidekick(app, { simWorker, ownerId: `p_${'1'.repeat(32)}` });
  const off = mountBuild(app, { controller, simWorker });
  const panel = controller.getPanelElement();
  const input = panel?.querySelector<HTMLInputElement>('[name=wish]');
  const phases: string[] = [];
  sim.on('sidekickJobState', (m) => phases.push(`${m.phase}:${m.partsPlaced}:${m.reason ?? ''}`));
  try {
    if (!input || !panel) throw Error('Missing build form');
    input.value = 'Build a tower';
    input.form?.requestSubmit();
    await vi.waitFor(() => expect(phases).toContain('done:32:'));
    expect(getBuildingLog(world).parts).toHaveLength(32);
    expect(phases).toContain('building:8:');
    const undo = panel.querySelector<HTMLButtonElement>('[aria-label="Undo: Build a tower"]');
    if (!undo) throw Error('Missing Undo');
    undo.click();
    await vi.waitFor(() => expect(getBuildingLog(world).parts).toHaveLength(0));
  } finally {
    off();
    controller.stop();
    sim.close();
    worker.stop();
    port1.close();
    port2.close();
    snapshots.port2.close();
    obs.port2.close();
    await flushAll();
    stopObs();
  }
});
