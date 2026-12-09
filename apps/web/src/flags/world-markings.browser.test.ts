import type { RenderPass, RingPos, SimToMain, WorkerScope } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { discoverPanels, mountUi, type UiApi } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachWorldMarkings, type WorldMarkingsController } from '../world-markings/boot.ts';
import { attachWorldMarkingsRenderBridge } from '../world-markings/render-bridge.ts';
import type { WorldMarkingRenderItem } from '../world-markings/sim-mirror.ts';
import { createWorldMarkingStore } from '../world-markings/store.ts';

let activeRoot: HTMLElement | null = null;
let activeUi: { destroy(): void } | null = null;
let activeCtrl: WorldMarkingsController | null = null;
const activePorts: MessagePort[] = [];

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  activeUi?.destroy();
  activeUi = null;
  activeRoot?.remove();
  activeRoot = null;
  for (const p of activePorts.splice(0)) {
    try {
      p.close();
    } catch {
      // Ignore already-closed ports.
    }
  }
  document.documentElement.classList.remove('aw-clean');
});

function createFakeApp(initialPos: RingPos) {
  const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
  const viewListeners = new Set<(m: Extract<SimToMain, { type: 'view' }>) => void>();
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
    address: { ring: spec.name, overrides: { ringClass: 'ringlet' }, flags: ['world-markings'] },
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

async function flushPort(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20));
}

describe('flags/world-markings end-to-end (Chromium)', () => {
  it('handles async panel mount order, KeyX guards, placement -> render bridge -> reload -> erase round-trip', async () => {
    const spawnPos: RingPos = { ts0: 1, s: 10, u: 0, h: 2 };
    const rockPos: RingPos = { ts0: 3, s: 10, u: 30, h: 2 };
    const hitPos: RingPos = { ts0: 3, s: 12, u: 30, h: 2 };
    const harness = createFakeApp(spawnPos);

    // Wire a real MessageChannel into attachWorldMarkingsRenderBridge to verify worker delivery.
    const renderScope = new EventTarget();
    const renderBatches: Array<readonly WorldMarkingRenderItem[]> = [];
    const fakeRenderPass: RenderPass & {
      setMarkings(items: readonly WorldMarkingRenderItem[]): void;
    } = {
      name: 'world-markings',
      order: 245,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setMarkings(items) {
        renderBatches.push(items);
      },
    };
    const renderHooks = attachWorldMarkingsRenderBridge(renderScope as unknown as WorkerScope);
    const ch = new MessageChannel();
    activePorts.push(ch.port1, ch.port2);
    renderScope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardWorldMarkingsPort: true, port: ch.port2 },
      }),
    );
    renderHooks.onRing?.(harness.spec);
    renderHooks.onPasses?.([fakeRenderPass], harness.spec);

    const testDbName = `arcward-markings-test-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const store1 = createWorldMarkingStore({
      dbName: testDbName,
      debounceMs: 0,
      getOpfsRoot: null,
      eventTarget: null,
    });

    // Boot controller BEFORE mounting UI panel to prove the `#959` ready handshake works cleanly!
    activeCtrl = attachWorldMarkings(harness.app, {
      store: store1,
      renderPort: ch.port1,
      initialSpawnAnchor: spawnPos,
      featureSource: { featuresNear: () => [] },
      sampleSurface: (_spec, view) => ({
        hit: true,
        pos: { ts0: view.pos.ts0, s: view.pos.s + 2, u: view.pos.u, h: view.pos.h },
        normal: [-1, 0, 0],
        tangent: [0, 1, 0],
        distM: 2,
        material: 1,
        sheltered: true,
        rejectedWater: false,
      }),
    });
    await activeCtrl.ready;

    const root = document.createElement('div');
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.width = '1280px';
    root.style.height = '720px';
    document.body.append(root);
    activeRoot = root;

    const api: UiApi = {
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
    };

    const markingsPanel = discoverPanels().find((p) => p.id === 'world-markings');
    expect(markingsPanel).toBeDefined();
    activeUi = mountUi(root, api, { panels: markingsPanel ? [markingsPanel] : [] });

    // Panel mounted AFTER boot must already be active via ready handshake!
    const panelEl = root.querySelector<HTMLElement>('.aw-p-world-markings');
    expect(panelEl?.hidden).toBe(false);

    // KeyX ignored in clean view and with modifiers.
    document.documentElement.classList.add('aw-clean');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX', bubbles: true }));
    expect(root.querySelector<HTMLDialogElement>('.aw-markings-dialog')?.open).toBe(false);
    document.documentElement.classList.remove('aw-clean');

    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyX', ctrlKey: true, bubbles: true }),
    );
    expect(root.querySelector<HTMLDialogElement>('.aw-markings-dialog')?.open).toBe(false);

    // Press KeyX -> opens Stamp & Stencil Kit.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX', bubbles: true }));
    const dialog = root.querySelector<HTMLDialogElement>('.aw-markings-dialog');
    expect(dialog).not.toBeNull();
    if (!dialog) return;
    expect(dialog.open).toBe(true);
    expect(harness.getExitLockCalls()).toBe(1);

    // Trying to stamp at spawn anchor must be rejected (25 m protected zone).
    dialog.querySelector<HTMLButtonElement>('button[data-action="stamp"]')?.click();
    const status = dialog.querySelector<HTMLElement>('.aw-markings-status');
    expect(status?.dataset.kind).toBe('error');
    expect(status?.textContent).toContain('25 m');

    // Move outside protected zone, pick glyph-star + spore-ink, and stamp!
    harness.moveTo(rockPos, 30);
    dialog
      .querySelector<HTMLButtonElement>('.aw-markings-stamp-btn[data-stamp-id="glyph-star"]')
      ?.click();
    dialog
      .querySelector<HTMLButtonElement>('.aw-markings-pigment-btn[data-pigment-id="spore-ink"]')
      ?.click();
    dialog.querySelector<HTMLButtonElement>('button[data-action="stamp"]')?.click();

    await flushPort();
    expect(status?.dataset.kind).toBe('info');
    expect(renderBatches.at(-1)).toHaveLength(1);
    expect(renderBatches.at(-1)?.[0]).toMatchObject({
      pos: hitPos,
      stampIndex: 15,
      pigment: 'spore-ink',
      sheltered: true,
    });

    // Persist and simulate reload on the same ring with a fresh store + controller + MessageChannel!
    await activeCtrl.flush();
    activeCtrl.stop();
    store1.dispose();

    const ch2 = new MessageChannel();
    activePorts.push(ch2.port1, ch2.port2);
    renderScope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardWorldMarkingsPort: true, port: ch2.port2 },
      }),
    );

    const store2 = createWorldMarkingStore({
      dbName: testDbName,
      debounceMs: 0,
      getOpfsRoot: null,
      eventTarget: null,
    });
    activeCtrl = attachWorldMarkings(harness.app, {
      store: store2,
      renderPort: ch2.port1,
      initialSpawnAnchor: spawnPos,
      featureSource: { featuresNear: () => [] },
    });
    await activeCtrl.ready;
    await flushPort();

    // Reloaded marking must be pushed back into the render pass and counted in UI badge!
    expect(renderBatches.at(-1)).toHaveLength(1);
    expect(renderBatches.at(-1)?.[0]?.pigment).toBe('spore-ink');
    expect(root.querySelector('.aw-markings-badge')?.textContent).toBe('1');

    // Erase Nearest removes it and clears the render pass!
    const eraseBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="erase-nearest"]');
    expect(eraseBtn?.disabled).toBe(false);
    eraseBtn?.click();
    await flushPort();
    expect(renderBatches.at(-1)).toEqual([]);
    expect(root.querySelector('.aw-markings-badge')?.textContent).toBe('0');

    activeCtrl.stop();
    activeCtrl = null;
    store2.dispose();
  });
});
