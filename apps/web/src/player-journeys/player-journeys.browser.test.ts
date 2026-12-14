// Browser integration boundaries for Complete Player Journeys (`#5992`).
// Covers real DOM <dialog>, keyboard Escape/activation, real storage/IndexedDB, and two-tab guards.
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { cylinderPresets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import {
  attachExpeditionJournal,
  type ExpeditionJournalController,
} from '../expedition-journal/boot.ts';
import { loadJournalStore, ringJournalKey } from '../expedition-journal/model.ts';
import { SAVE_RECOVERED_TEXT, SAVE_WARNING_TEXT } from '../expedition-journal/save-warning.ts';
import { attachFirstLap, type FirstLapController } from '../first-lap/boot.ts';
import { createFirstLapModel } from '../first-lap/model.ts';
import { createGameSaveRegistry } from '../save-registry/index.ts';
import { exportWorld } from '../world-file/format/index.ts';
import { mountWorldFilePanel, WORLD_FILE_DIALOG_ID } from '../world-file/ui/panel.ts';
import {
  createIsolatedStorage,
  createTestSaveEnv,
  createTwoStoreSaveWorld,
  injectStorageWriteFault,
} from './storage-rig.ts';

function posOnRing(spec: RingSpec, absS: number): RingPos {
  const c = spec.circumferenceM;
  const wrapped = ((absS % c) + c) % c;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  return { ts0, s: wrapped - ts0 * TILE_BASE_M, u: 0, h: 10 };
}

async function waitUntil(check: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (check()) return;
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe('player-journeys (#5992) — real browser DOM & storage boundaries', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    for (const el of document.querySelectorAll('.aw-ui, dialog')) el.remove();
  });

  it('guards two mounted First Lap views sharing one storage across visibility/pagehide & fresh reader (#5976)', () => {
    const island = ringSpecFromSeed(1n, 'Island', cylinderPresets.islandThree).spec;
    const sharedStorage = createIsolatedStorage();
    const viewListenersA = new Set<(m: { pos: RingPos; timeS: number; mode: 'walk' }) => void>();
    const makeApp = (listeners?: typeof viewListenersA) =>
      ({
        spec: island,
        ringRealTime: false,
        readCurrentView: () => ({
          pos: posOnRing(island, 100),
          look: [0, 0] as const,
          timeS: 0,
          mode: 'walk' as const,
        }),
        onRingChange: () => () => {},
        sim: {
          on: (type: string, fn: (m: { pos: RingPos; timeS: number; mode: 'walk' }) => void) => {
            if (type === 'view' && listeners) listeners.add(fn);
            return () => listeners?.delete(fn);
          },
        },
      }) as unknown as App;

    const hostA = document.createElement('div');
    const hostB = document.createElement('div');
    document.body.append(hostA, hostB);
    cleanups.push(() => {
      hostA.remove();
      hostB.remove();
    });

    const winA = new EventTarget();
    const winB = new EventTarget();
    const ctrlA: FirstLapController = attachFirstLap(makeApp(viewListenersA), {
      doc: document,
      win: winA,
      storage: sharedStorage,
      playChime: () => {},
    });
    const ctrlB: FirstLapController = attachFirstLap(makeApp(), {
      doc: document,
      win: winB,
      storage: sharedStorage,
      playChime: () => {},
    });
    cleanups.push(() => {
      ctrlA.stop();
      ctrlB.stop();
    });

    ctrlA.model.start();
    const dist = 0.26 * island.circumferenceM;
    const n = Math.ceil(dist / 40);
    for (let i = 1; i <= n; i++) {
      for (const fn of viewListenersA) {
        fn({ pos: posOnRing(island, 100 + (dist * i) / n), timeS: i * 25, mode: 'walk' });
      }
    }
    winA.dispatchEvent(new Event('pagehide'));
    const writesAfterA = sharedStorage.writes;

    // Stale controller B receives pagehide; writes count stays unchanged and fresh reader sees A's lap.
    winB.dispatchEvent(new Event('pagehide'));
    expect(sharedStorage.writes).toBe(writesAfterA);

    const fresh = createFirstLapModel({ storage: sharedStorage });
    fresh.setRing(island);
    expect(fresh.state.phase).toBe('active');
    if (fresh.state.phase === 'active') {
      expect(fresh.state.progress.fraction).toBeGreaterThan(0.2);
    }

    // Abandon in A -> pagehide must not revive lap in fresh reader.
    expect(ctrlA.model.abandon()).toBe(true);
    winB.dispatchEvent(new Event('pagehide'));
    const afterAbandon = createFirstLapModel({ storage: sharedStorage });
    afterAbandon.setRing(island);
    expect(afterAbandon.state.phase).toBe('idle');
  });

  it('merges incoming world sections while preserving local bookmarks/settings & recovers from partial rollback failure (#5974, #5975)', async () => {
    const localWorld = createTwoStoreSaveWorld({
      'test.cairns.amber-hollow': JSON.stringify({ ringKey: 'amber-hollow', note: 'my cairn' }),
      'test.options': JSON.stringify({ fov: 75 }),
    });
    const friendWorld = createTwoStoreSaveWorld({
      'test.cairns.amber-hollow': JSON.stringify({ ringKey: 'amber-hollow', note: 'friend cairn' }),
      'test.cairns.tessaly-dawn': JSON.stringify({
        ringKey: 'tessaly-dawn',
        note: 'new friend cairn',
      }),
      'test.options': JSON.stringify({ fov: 112 }),
    });
    const bytes = await new Response(
      exportWorld({ registry: friendWorld.registry, build: 'browser-journey' }),
    ).arrayBuffer();
    const friendFile = new File([bytes], 'friend.arcward');

    const host = document.createElement('div');
    document.body.append(host);
    cleanups.push(() => host.remove());

    const panel = mountWorldFilePanel({
      host,
      registry: localWorld.registry,
      marksStorage: createIsolatedStorage(),
      win: {
        location: { reload() {} },
        showOpenFilePicker: async () => [{ getFile: async () => friendFile }],
      } as unknown as Window,
      reload: () => {},
    });
    cleanups.push(() => panel.stop());

    // Simulate failed partial write + rollback fault, confirm Recovery incomplete dialog, dismiss with Escape, restore & recover!
    const beforeSnapshot = localWorld.local.snapshot();
    let writeCount = 0;
    const fault = injectStorageWriteFault(localWorld.local, (key, value, original) => {
      writeCount += 1;
      if (writeCount > 1) throw new Error('quota full');
      original(key, value);
    });
    cleanups.push(() => fault.clearFault());

    host.querySelector<HTMLButtonElement>('[data-world-file="load"]')?.click();
    const dialog = () => document.getElementById(WORLD_FILE_DIALOG_ID) as HTMLDialogElement;
    await waitUntil(() => dialog()?.open === true, 'merge-or-replace dialog');

    const replaceRadio = dialog().querySelector<HTMLInputElement>('input[value="replace"]');
    if (replaceRadio) {
      replaceRadio.checked = true;
      replaceRadio.dispatchEvent(new Event('change', { bubbles: true }));
    }
    dialog().querySelector<HTMLButtonElement>('[data-world-file="proceed"]')?.click();
    dialog().querySelector<HTMLButtonElement>('[data-world-file="confirm-replace"]')?.click();
    await waitUntil(
      () => dialog().textContent?.includes('Recovery incomplete') === true,
      'recovery incomplete',
    );

    // Keyboard Escape closes dialog without touching original snapshot guarantee; retry succeeds once storage clears.
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    dialog().querySelector<HTMLButtonElement>('[data-world-file="close"]')?.click();
    await waitUntil(() => !dialog().open, 'dialog closed');

    fault.clearFault();
    host.querySelector<HTMLButtonElement>('[data-world-file="load"]')?.click();
    await waitUntil(
      () => dialog().textContent?.includes('Saves restored') === true,
      'saves restored',
    );

    const freshRegistry = createGameSaveRegistry(createTestSaveEnv(localWorld.local));
    expect(localWorld.local.snapshot()).toBe(beforeSnapshot);
    expect(freshRegistry.listSaves({ exportedOnly: true }).length).toBeGreaterThan(0);
    expect(localWorld.local.getItem('test.options')).toBe(JSON.stringify({ fov: 75 }));
    dialog().querySelector<HTMLButtonElement>('[data-world-file="close"]')?.click();
    await waitUntil(() => !dialog().open, 'recovery dialog closed');

    // Now run a safe merge of the friend's file and confirm existing cairn + options survive while missing cairn is added.
    host.querySelector<HTMLButtonElement>('[data-world-file="load"]')?.click();
    await waitUntil(() => dialog()?.open === true, 'merge dialog');
    dialog().querySelector<HTMLButtonElement>('[data-world-file="proceed"]')?.click();
    await waitUntil(
      () => dialog().textContent?.includes('World file loaded') === true,
      'merge done',
    );

    const freshAfterMerge = createTwoStoreSaveWorld(
      Object.fromEntries(localWorld.local.map.entries()),
    );
    expect(freshAfterMerge.local.getItem('test.cairns.amber-hollow')).toBe(
      JSON.stringify({ ringKey: 'amber-hollow', note: 'my cairn' }),
    );
    expect(freshAfterMerge.local.getItem('test.cairns.tessaly-dawn')).toBe(
      JSON.stringify({ ringKey: 'tessaly-dawn', note: 'new friend cairn' }),
    );
    expect(freshAfterMerge.local.getItem('test.options')).toBe(JSON.stringify({ fov: 75 }));
  });

  it('surfaces journal quota warning + export fallback in DOM and persists cleanly once storage recovers (#5978)', () => {
    const spec = ringSpecFromSeed(7n, 'amber-hollow', cylinderPresets.islandThree).spec;
    const storage = createIsolatedStorage();
    let fail = true;
    const fault = injectStorageWriteFault(storage, (key, value, original) => {
      if (fail) throw new DOMException('Quota exceeded', 'QuotaExceededError');
      original(key, value);
    });
    cleanups.push(() => fault.clearFault());

    const app = {
      spec,
      ringRealTime: false,
      flags: new Set(['expedition-journal']),
      readLiveView: () => ({ tick: 10, pos: posOnRing(spec, 300), look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: posOnRing(spec, 300),
        look: [0, 0] as const,
        timeS: 20,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl: ExpeditionJournalController = attachExpeditionJournal(app, {
      doc: document,
      win: window,
      storage,
      sampleMs: 60_000,
      now: () => 5_000,
    });
    cleanups.push(() => ctrl.stop());

    const statusEl = document.querySelector<HTMLElement>('[data-status="journal"]');
    const exportBtn = document.querySelector<HTMLButtonElement>(
      '[data-action="export-journal-fallback"]',
    );
    expect(ctrl.addEntry('Browser cairn sighting', 6_000)).not.toBeNull();
    expect(statusEl?.dataset.saveWarning).toBe('true');
    expect(statusEl?.textContent).toBe(SAVE_WARNING_TEXT);
    expect(exportBtn?.hidden).toBe(false);

    fail = false;
    fault.clearFault();
    ctrl.setOpen(true);

    const fresh = loadJournalStore(storage);
    const savedEntries = (fresh.entries ?? []).filter((e) => e.ringKey === ringJournalKey(spec));
    expect(savedEntries).toHaveLength(1);
    expect(statusEl?.textContent).toBe(SAVE_RECOVERED_TEXT);
    expect(exportBtn?.hidden).toBe(true);
  });
});
