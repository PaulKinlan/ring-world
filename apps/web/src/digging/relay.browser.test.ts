import { INPUT_SNAPSHOT_BYTES, VIEW_SNAPSHOT_BYTES } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { heightAt, ringContext } from '@arcward/worldgen';
import { expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachDiggingBridge } from './boot.ts';
import type { DiggingDensityViewLike } from './render-bridge.ts';
import { createDiggingStore, type DiggingRingSave } from './store.ts';

it.each([false, true])(
  'mirrors a worker task once and restores render-pass buffers and saved strokes on undo (late save: %s)',
  async (lateSave) => {
    const sim = new Worker(new URL('../workers/sim.ts', import.meta.url), { type: 'module' });
    const render = new Worker(new URL('./relay-render.fixture.ts', import.meta.url), {
      type: 'module',
    });
    const { spec } = ringSpecFromName('terraform-test-ring', presets.small);
    const pos = { ts0: 1, s: 20, u: -2000, h: heightAt(ringContext(spec), 1, 20, -2000) };
    const app = { spec, readCurrentView: () => ({ pos, look: [0, 0] }) } as unknown as App;
    const batches: Map<string, DiggingDensityViewLike>[] = [];
    render.onmessage = ({ data }) => batches.push(data);
    const simChannel = new MessageChannel();
    const renderChannel = new MessageChannel();
    const store = createDiggingStore({ indexedDB: null, getOpfsRoot: null });
    let resolveLoad!: (save: DiggingRingSave | null) => void;
    const initial = new Promise<DiggingRingSave | null>((resolve) => {
      resolveLoad = resolve;
    });
    vi.spyOn(store, 'load').mockReturnValueOnce(initial);
    if (!lateSave) resolveLoad(null);
    const ctrl = attachDiggingBridge(app, {
      simPort: simChannel.port1,
      renderPort: renderChannel.port1,
      mountHud: false,
      store,
    });
    const snapshotPort = new MessageChannel();
    const obs = new MessageChannel();
    const saved = async () => {
      await ctrl.store.flush();
      return (await ctrl.store.load(ringKey(spec)))?.entries.map((e) => e.op);
    };
    try {
      const ready = new Promise<void>((resolve, reject) => {
        sim.onerror = reject;
        sim.onmessage = ({ data }) => {
          if (data.type === 'ready') resolve();
        };
      });
      sim.postMessage(
        {
          v: 1,
          type: 'init',
          flags: ['sidekick', 'digging'],
          snapshots: {
            input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
            view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
          },
          snapshotPort: snapshotPort.port2,
          obs: obs.port2,
        },
        [snapshotPort.port2, obs.port2],
      );
      await ready;
      if (!lateSave) await ctrl.ready;
      sim.postMessage({ __arcwardDiggingSimPort: true, port: simChannel.port2 }, [
        simChannel.port2,
      ]);
      render.postMessage({ __arcwardDiggingRenderPort: true, port: renderChannel.port2, spec }, [
        renderChannel.port2,
      ]);
      sim.postMessage({ v: 1, type: 'setRing', spec, spawn: { ...pos, s: 120 }, look: [0, 0] });
      sim.postMessage({ v: 1, type: 'teleport', pos, look: [0, 0] });
      const address = { ownerId: 'alice', sidekick: 'alice:1' };
      sim.postMessage({ __arcwardSidekickSession: true, ...address });
      sim.postMessage({ v: 1, type: 'sidekickSpawn', ...address });
      const player = { kind: 'dig' as const, centre: { ...pos, s: 22 }, radiusM: 1, strength: 1 };
      expect(ctrl.applyOp(player, { ignoreCadence: true }).applied).toBe(true);
      await vi.waitFor(() => expect(batches[0]?.size).toBeGreaterThan(0), { timeout: 5000 });
      const before = batches[0];
      sim.postMessage({
        v: 1,
        type: 'sidekickTask',
        task: {
          ...address,
          id: 'terrain',
          commandId: 'cmd',
          behaviour: { kind: 'terraform', area: '@player', radiusM: 1, shape: 'dig' },
        },
      });
      await vi.waitFor(() => expect(ctrl.getStats().editCount).toBe(2), { timeout: 5000 });
      await vi.waitFor(() => expect(batches).toHaveLength(2));
      expect(batches[1]).not.toEqual(before);
      expect(await saved()).toHaveLength(2);
      const prior = { ...player, centre: { ...pos, s: 24 } };
      if (lateSave) {
        resolveLoad({
          version: 1,
          ringKey: ringKey(spec),
          updatedAtMs: 1,
          entries: [{ seq: 1, tick: 1, op: prior }],
        });
        await ctrl.ready;
        await vi.waitFor(() => expect(batches).toHaveLength(3));
        expect(await saved()).toHaveLength(3);
      }
      sim.postMessage({ v: 1, type: 'sidekickUndo', ...address, taskId: 'terrain' });
      await vi.waitFor(() => expect(ctrl.getStats().editCount).toBe(lateSave ? 2 : 1));
      await vi.waitFor(() => expect(batches).toHaveLength(lateSave ? 4 : 3));
      if (!lateSave) expect(batches[2]).toEqual(before);
      expect(await saved()).toEqual(lateSave ? [prior, player] : [player]);
    } finally {
      ctrl.stop();
      store.dispose();
      sim.terminate();
      render.terminate();
      snapshotPort.port1.close();
      obs.port1.close();
    }
  },
);
