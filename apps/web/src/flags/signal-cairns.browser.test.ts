import type { MainToSim, RingPos, SimToMain } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { discoverPanels, mountUi, type UiApi } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachSignalCairns, type SignalCairnsController } from '../cairns/boot.ts';
import { createCairnStore } from '../cairns/store.ts';

let activeRoot: HTMLElement | null = null;
let activeUi: { destroy(): void } | null = null;
let activeCtrl: SignalCairnsController | null = null;

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  activeUi?.destroy();
  activeUi = null;
  activeRoot?.remove();
  activeRoot = null;
  document.documentElement.classList.remove('aw-clean');
});

function createFakeApp(initialPos: RingPos) {
  const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
  const viewListeners = new Set<(m: Extract<SimToMain, { type: 'view' }>) => void>();
  const sent: MainToSim[] = [];
  let currentPos = { ...initialPos };
  let currentTick = 600;
  let currentTimeS = 10;
  let exitLockCalls = 0;

  const sim = {
    on(type: string, cb: (m: never) => void) {
      if (type === 'view') {
        viewListeners.add(cb as (m: Extract<SimToMain, { type: 'view' }>) => void);
        return () => viewListeners.delete(cb as (m: Extract<SimToMain, { type: 'view' }>) => void);
      }
      return () => {};
    },
    send(msg: MainToSim) {
      sent.push(msg);
    },
  } as unknown as NonNullable<App['sim']>;

  const app: Pick<
    App,
    | 'spec'
    | 'sim'
    | 'address'
    | 'readLiveView'
    | 'readCurrentView'
    | 'onRingChange'
    | 'exitPointerLock'
  > = {
    spec,
    sim,
    address: { ring: spec.name, overrides: { ringClass: 'ringlet' }, flags: ['signal-cairns'] },
    readLiveView: () => ({ tick: currentTick, pos: currentPos, look: [0, 0] }),
    readCurrentView: () => ({
      pos: currentPos,
      look: [0, 0],
      timeS: currentTimeS,
      mode: 'walk',
    }),
    onRingChange: () => () => {},
    exitPointerLock: () => {
      exitLockCalls++;
    },
  };

  return {
    app,
    spec,
    sent,
    getExitLockCalls: () => exitLockCalls,
    moveTo(pos: RingPos, timeS: number) {
      currentPos = { ...pos };
      currentTimeS = timeS;
      currentTick = Math.floor(timeS * 60);
      const msg: Extract<SimToMain, { type: 'view' }> = {
        v: 1,
        type: 'view',
        pos: currentPos,
        look: [0, 0],
        timeS,
        mode: 'walk',
      };
      for (const cb of viewListeners) cb(msg);
    },
  };
}

function createFakeUiApi(
  harness: ReturnType<typeof createFakeApp>,
  opts?: { omitReadViewSnapshot?: boolean },
): UiApi {
  return {
    presets: [{ id: 'ringlet', name: 'Ringlet' }],
    initial: {
      ring: {
        name: harness.spec.name,
        ringClass: 'ringlet',
        radiusM: harness.spec.radiusM,
        circumferenceM: harness.spec.circumferenceM,
        widthM: harness.spec.widthM,
        dayLengthS: 1440,
        gravityG: harness.spec.gravityG,
      },
      address: harness.app.address,
      dayFraction: 0.3,
      timeScale: 1,
      mode: 'walk',
      survey: null,
    },
    dev: false,
    setTimeScale() {},
    setTimeOfDay() {},
    setMode() {},
    ...(opts?.omitReadViewSnapshot
      ? {}
      : {
          readViewSnapshot(out) {
            const live = harness.app.readLiveView();
            if (!live) return false;
            out.ts0 = live.pos.ts0;
            out.s = live.pos.s;
            out.u = live.pos.u;
            out.h = live.pos.h;
            out.yaw = 0;
            out.pitch = 0;
            out.fovRad = 1.2;
            out.tick = live.tick;
            out.timeS = 100;
            out.mode = 0;
            return true;
          },
        }),
  };
}

describe('flags/signal-cairns end-to-end (Chromium)', () => {
  it('enforces KeyB guards, places and persists a beacon across simulated reload, and tracks it as a waypoint', async () => {
    const spawnPos: RingPos = { ts0: 1, s: 10, u: 0, h: 2 };
    const farPos: RingPos = { ts0: 3, s: 10, u: 25, h: 2 };
    const harness = createFakeApp(spawnPos);

    const root = document.createElement('div');
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.width = '1280px';
    root.style.height = '720px';
    document.body.append(root);
    activeRoot = root;

    const api = createFakeUiApi(harness);

    const cairnsPanel = discoverPanels().find((p) => p.id === 'cairns');
    expect(cairnsPanel).toBeDefined();
    activeUi = mountUi(root, api, { panels: cairnsPanel ? [cairnsPanel] : [] });

    const testDbName = `arcward-cairns-test-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const store1 = createCairnStore({
      dbName: testDbName,
      debounceMs: 0,
      getOpfsRoot: null,
      eventTarget: null,
    });

    activeCtrl = attachSignalCairns(harness.app, {
      store: store1,
      initialSpawnAnchor: spawnPos,
      origin: 'https://arcward.app',
    });
    await activeCtrl.ready;

    document.documentElement.classList.add('aw-clean');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB', bubbles: true }));
    expect(root.querySelector<HTMLDialogElement>('.aw-cairn-dialog')?.open).toBe(false);
    document.documentElement.classList.remove('aw-clean');

    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyB', ctrlKey: true, bubbles: true }),
    );
    expect(root.querySelector<HTMLDialogElement>('.aw-cairn-dialog')?.open).toBe(false);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB', bubbles: true }));
    const dialog = root.querySelector<HTMLDialogElement>('.aw-cairn-dialog');
    expect(dialog).not.toBeNull();
    if (!dialog) return;
    expect(dialog.open).toBe(true);
    expect(harness.getExitLockCalls()).toBe(1);

    dialog.querySelector<HTMLButtonElement>('.aw-cairn-submit')?.click();
    const status = dialog.querySelector<HTMLElement>('.aw-cairn-status');
    expect(status?.dataset.kind).toBe('error');
    expect(status?.textContent).toContain('35 m');
    expect(dialog.open).toBe(true);

    harness.moveTo(farPos, 30);
    dialog.querySelectorAll<HTMLButtonElement>('.aw-cairn-kind-btn')[1]?.click();
    const selects = dialog.querySelectorAll<HTMLSelectElement>('select');
    const [s0, s1, s2, s3] = [selects[0], selects[1], selects[2], selects[3]];
    if (s0 && s1 && s2 && s3) {
      s0.value = 'spinward';
      s0.dispatchEvent(new Event('change'));
      s1.value = 'water';
      s1.dispatchEvent(new Event('change'));
      s2.value = '200m';
      s2.dispatchEvent(new Event('change'));
      s3.value = 'wave';
      s3.dispatchEvent(new Event('change'));
    }
    dialog.querySelector<HTMLButtonElement>('.aw-cairn-submit')?.click();

    expect(dialog.open).toBe(false);
    await activeCtrl.flush();
    activeCtrl.stop();
    store1.dispose();

    harness.moveTo({ ts0: 2, s: 20, u: 25, h: 2 }, 40);
    const store2 = createCairnStore({
      dbName: testDbName,
      debounceMs: 0,
      getOpfsRoot: null,
      eventTarget: null,
    });
    activeCtrl = attachSignalCairns(harness.app, {
      store: store2,
      initialSpawnAnchor: spawnPos,
      origin: 'https://arcward.app',
    });
    await activeCtrl.ready;

    const marker = root.querySelector<HTMLButtonElement>('.aw-cairn-marker[data-kind="beacon"]');
    expect(marker).not.toBeNull();
    expect(marker?.hidden).toBe(false);
    expect(marker?.textContent).toContain('Spinward · Fresh water · 200 m · [Wave]');

    marker?.click();
    const trackBtn = root.querySelector<HTMLButtonElement>(
      '.aw-cairn-inspector button[data-action="track"]',
    );
    expect(trackBtn).not.toBeNull();
    trackBtn?.click();

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]).toEqual({
      v: 1,
      type: 'setWaypoint',
      pos: farPos,
      label: 'Spinward · Fresh water · 200 m · [Wave]',
    });

    activeCtrl.stop();
    activeCtrl = null;
    store2.dispose();
  });

  it('hydrates Place Cairn, persisted cairns, and ?cairn= arrival preview even when attachSignalCairns finishes loadRing() before mountUi() (#959)', async () => {
    const spawnPos: RingPos = { ts0: 1, s: 10, u: 0, h: 2 };
    const harness = createFakeApp(spawnPos);
    const testDbName = `arcward-cairns-race-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

    // Seed a saved cairn first, then mount a fresh boot controller BEFORE mountUi() exists.
    const seedStore = createCairnStore({
      dbName: testDbName,
      debounceMs: 0,
      getOpfsRoot: null,
      eventTarget: null,
    });
    const seedCtrl = attachSignalCairns(harness.app, {
      store: seedStore,
      initialSpawnAnchor: { ts0: 9, s: 0, u: 0, h: 0 },
      origin: 'https://arcward.app',
    });
    await seedCtrl.ready;
    document.dispatchEvent(
      new CustomEvent('arcward:signal-cairns-action', {
        detail: {
          type: 'place',
          kind: 'trail',
          phrase: { direction: 'here', subject: 'shelter', distance: '40m', glyph: 'relay' },
        },
      }),
    );
    await seedCtrl.flush();
    seedCtrl.stop();
    seedStore.dispose();

    const store = createCairnStore({
      dbName: testDbName,
      debounceMs: 0,
      getOpfsRoot: null,
      eventTarget: null,
    });
    activeCtrl = attachSignalCairns(harness.app, {
      store,
      initialSpawnAnchor: spawnPos,
      origin: 'https://arcward.app',
      search: '?flags=signal-cairns&cairn=beacon.0000',
    });
    // Wait until loadRing() and both initial publish() calls complete BEFORE mountUi() runs.
    await activeCtrl.ready;

    const root = document.createElement('div');
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.width = '1280px';
    root.style.height = '720px';
    document.body.append(root);
    activeRoot = root;

    const api = createFakeUiApi(harness);
    const cairnsPanel = discoverPanels().find((p) => p.id === 'cairns');
    expect(cairnsPanel).toBeDefined();
    activeUi = mountUi(root, api, { panels: cairnsPanel ? [cairnsPanel] : [] });

    const section = root.querySelector<HTMLElement>('[data-panel="cairns"]');
    expect(section?.hidden).toBe(false);
    expect(root.querySelector<HTMLButtonElement>('.aw-cairn-open-btn')?.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>('.aw-cairn-arrival')?.hidden).toBe(false);
    const marker = root.querySelector<HTMLButtonElement>('.aw-cairn-marker[data-kind="trail"]');
    expect(marker).not.toBeNull();
    expect(marker?.hidden).toBe(false);
    expect(marker?.textContent).toContain('Here · Shelter · 40 m · [Relay]');

    activeCtrl.stop();
    activeCtrl = null;
    store.dispose();
  });

  it('projects cairn markers standalone without api.readViewSnapshot (readLiveView + readCurrentView fallback) across the full viewport (#988)', async () => {
    const spawnPos: RingPos = { ts0: 1, s: 10, u: 0, h: 2 };
    const placePos: RingPos = { ts0: 3, s: 10, u: 0, h: 2 };
    const harness = createFakeApp(spawnPos);
    let liveEnabled = true;
    const origReadLive = harness.app.readLiveView;
    const standaloneApp = {
      ...harness.app,
      readLiveView: () => (liveEnabled ? origReadLive() : null),
    };

    const root = document.createElement('div');
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.width = '1280px';
    root.style.height = '720px';
    document.body.append(root);
    activeRoot = root;

    // Omit api.readViewSnapshot to mirror standalone ?flags=signal-cairns (without ?flags=ui-atlas-and-waypoints).
    const api = createFakeUiApi(harness, { omitReadViewSnapshot: true });
    expect(api.readViewSnapshot).toBeUndefined();
    const cairnsPanel = discoverPanels().find((p) => p.id === 'cairns');
    expect(cairnsPanel).toBeDefined();
    activeUi = mountUi(root, api, { panels: cairnsPanel ? [cairnsPanel] : [] });

    const testDbName = `arcward-cairns-standalone-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const store = createCairnStore({
      dbName: testDbName,
      debounceMs: 0,
      getOpfsRoot: null,
      eventTarget: null,
    });
    activeCtrl = attachSignalCairns(standaloneApp, {
      store,
      initialSpawnAnchor: spawnPos,
      origin: 'https://arcward.app',
    });
    await activeCtrl.ready;

    // Place a cairn 128 m spinward, then step back to spawn looking straight at it.
    harness.moveTo(placePos, 20);
    document.dispatchEvent(
      new CustomEvent('arcward:signal-cairns-action', {
        detail: {
          type: 'place',
          kind: 'trail',
          phrase: { direction: 'spinward', subject: 'overlook', distance: '200m', glyph: 'star' },
        },
      }),
    );
    harness.moveTo(spawnPos, 25);
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );

    const layer = root.querySelector<HTMLElement>('.aw-cairn-markers-layer');
    expect(layer).not.toBeNull();
    expect(layer?.parentElement).toBe(root.querySelector('.aw-ui'));
    expect(layer?.closest('.aw-panel')).toBeNull();

    const marker = root.querySelector<HTMLButtonElement>('.aw-cairn-marker[data-kind="trail"]');
    expect(marker).not.toBeNull();
    expect(marker?.hidden).toBe(false);
    expect(marker?.dataset.offscreen).toBe('false');
    const liveX = Number(marker?.dataset.x);
    expect(liveX).toBeGreaterThan(window.innerWidth * 0.35);
    expect(liveX).toBeLessThan(window.innerWidth * 0.65);

    // Disable readLiveView (copy-fallback mode) and verify readCurrentView still projects cleanly.
    liveEnabled = false;
    harness.moveTo({ ts0: 2, s: 10, u: 15, h: 2 }, 30);
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    expect(marker?.hidden).toBe(false);
    const fallbackX = Number(marker?.dataset.x);
    expect(Math.abs(fallbackX - liveX)).toBeGreaterThan(20);

    activeCtrl.stop();
    activeCtrl = null;
    store.dispose();
  });
});
