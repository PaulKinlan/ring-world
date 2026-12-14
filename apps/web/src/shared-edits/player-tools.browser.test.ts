import { ringSpecFromName } from '@arcward/ringspec';
import { heightAt, ringContext } from '@arcward/worldgen';
import { expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachBuildingBridge } from '../building/boot.ts';
import { createMemoryBuildingStore } from '../building/store.ts';
import { attachDiggingBridge } from '../digging/boot.ts';
import { createDiggingStore } from '../digging/store.ts';
import { attachSharedEdits } from './boot.ts';

it('B and Q reach a passive peer and a fresh page, without echo or private saves; rolls back rejected edits', async () => {
  const { spec } = ringSpecFromName('build-aim-test', { ringClass: 'small' });
  const pos = { ts0: 0, s: 500, u: 100, h: heightAt(ringContext(spec), 0, 500, 100) + 1.7 };
  const view = { pos, look: [0, -0.5], tick: 1, timeS: 0, mode: 'walk' };
  const ops: { seq: number; action: string }[] = [];
  let reject = false;
  let posts = 0;
  const fetchFn: typeof fetch = async (url, init) => {
    if (init?.method !== 'POST') return Response.json({ ops });
    expect(String(url)).toMatch(/\/edits$/);
    posts++;
    if (reject) return Response.json({ code: 'protected_zone' }, { status: 403 });
    const seq = ops.length + 1;
    const { chunkX, chunkY, chunkZ, ...body } = JSON.parse(String(init.body));
    ops.push({ ...body, chunk: { chunkX, chunkY, chunkZ }, authorId: 'alice', seq });
    return Response.json({ seq });
  };
  const stores = [
    createMemoryBuildingStore(),
    createDiggingStore({ getOpfsRoot: null, indexedDB: null }),
  ] as const;
  const spies = stores.flatMap((store) => [vi.spyOn(store, 'load'), vi.spyOn(store, 'save')]);
  const stops: (() => void)[] = [];
  function join(authorId: string) {
    const app = { spec, readLiveView: () => view, readCurrentView: () => view } as unknown as App;
    const doc = document.implementation.createHTMLDocument();
    const win = Object.assign(new EventTarget(), {
      location: { pathname: '/w/test' },
    }) as unknown as Window;
    const opts = { doc, win, mountHud: false };
    const builds: number[] = [];
    const chunks: number[] = [];
    const sim = {
      applyOp: vi.fn(),
      clear: vi.fn(),
      undo: vi.fn(),
      restore: vi.fn(),
      close: vi.fn(),
    };
    const building = attachBuildingBridge(app, {
      ...opts,
      store: stores[0],
      onRenderSync: (s) => builds.push(s?.count ?? 0),
    });
    const digging = attachDiggingBridge(app, {
      ...opts,
      store: stores[1],
      simSender: sim,
      onRenderSync: (s) => chunks.push(s.upserts.length),
    });
    const edits = attachSharedEdits(app, { ...opts, authorId, fetchFn, pollIntervalMs: 0 });
    stops.push(() => {
      edits.stop();
      building.stop();
      digging.stop();
    });
    const key = (code: string, shiftKey = false) =>
      win.dispatchEvent(new KeyboardEvent('keydown', { code, shiftKey, cancelable: true }));
    return { key, building, digging, edits, builds, chunks, sim };
  }
  try {
    const a = join('alice');
    const b = join('bob');
    a.key('KeyB', true);
    a.key('KeyB');
    expect(a.building.getState().count).toBe(1);
    a.key('KeyQ');
    expect(a.digging.getStats().editCount).toBe(1);
    await vi.waitFor(() => expect(a.edits.status().syncedCount).toBe(2));
    expect(ops.map((op) => op.action)).toEqual(['place', 'carve']);
    for (const peer of [b, join('reloaded')]) {
      await peer.edits.client.syncNow();
      expect(peer.builds.at(-1)).toBe(1);
      expect(peer.chunks.at(-1)).toBeGreaterThan(0);
      expect(peer.digging.getLastSalvageYield()).toBeNull();
      expect(peer.digging.getStats().editCount).toBe(1);
      expect(peer.sim.applyOp.mock.calls).toEqual(a.sim.applyOp.mock.calls);
      expect(peer.building.getState().parts.s[0]).toBe(a.building.getState().parts.s[0]);
      expect(peer.building.undoLastPart()).toBe(false);
      expect(peer.digging.clearAll()).toBe(false);
    }
    expect(posts).toBe(2);
    reject = true;
    expect(a.building.undoLastPart()).toBe(true);
    expect(a.digging.digAtView({ ignoreCadence: true }).applied).toBe(true);
    await vi.waitFor(() => expect(a.edits.status().rolledBackCount).toBe(2));
    expect(a.building.getState().count).toBe(1);
    expect(a.digging.getStats().editCount).toBe(1);
    expect(a.sim.clear).toHaveBeenCalledOnce();
    expect(a.sim.applyOp.mock.calls.at(-1)).toEqual(b.sim.applyOp.mock.calls[0]);
    reject = false;
    expect(a.building.undoLastPart()).toBe(true);
    await vi.waitFor(() => expect(ops.at(-1)?.action).toBe('remove'));
    await b.edits.client.syncNow();
    expect(b.builds.at(-1)).toBe(0);
    expect(posts).toBe(5);
  } finally {
    for (const stop of stops) stop();
    stores[1].dispose();
  }
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
});
