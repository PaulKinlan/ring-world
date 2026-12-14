// Real Chromium DOM + MessagePort + Clean View integration test for `?flags=pump-basin` (#5988).
// Verifies lazy configure(boot) worker handoff into `composeRenderWorkerBridges`, save/reload
// continuity across real localStorage + Sim Worker port, ridge overlook teleport, Clean View
// hiding, and full teardown without leaking DOM or listeners.
import type {
  MainToSim,
  RenderPass,
  RingPos,
  RingSpec,
  TileData,
  WorkerScope,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  createPumpBasinController,
  createWorld,
  PUBLISHED_PUMP_PROTOTYPE,
  PUMP_BASIN_FLAG,
  PUMP_BASIN_STEP_DURATION_S,
  setRing,
} from '@arcward/sim';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppOptions, WorkerKind } from '../app.ts';
import pumpBasinFlag from '../flags/pump-basin.ts';
import { composeLazyRenderWorkerBridges } from '../workers/render-bridges-lazy.ts';
import { attachPumpBasin } from './boot.ts';
import { attachPumpBasinSimPort } from './sim-worker-bridge.ts';
import { resolveBaseWorldgenForBasin } from './tiles.ts';
import { storageKeyForPumpBasin } from './types.ts';
import { PUMP_BASIN_STYLE_ID } from './ui.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.getElementById(PUMP_BASIN_STYLE_ID)?.remove();
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
  document.body.replaceChildren();
});

function protoSpec(): RingSpec {
  const base = ringSpecFromName(
    PUBLISHED_PUMP_PROTOTYPE.ringName,
    presets[PUBLISHED_PUMP_PROTOTYPE.ringClass],
  ).spec;
  return { ...base, condition: PUBLISHED_PUMP_PROTOTYPE.condition };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for async pump-basin port delivery');
}

describe('web pump-basin Chromium integration (#5988)', () => {
  it('lazily delivers Sim & Render MessagePorts, hides cleanly in Clean View, and tears down', async () => {
    const spec = protoSpec();
    const simWorld = createWorld([PUMP_BASIN_FLAG]);
    setRing(simWorld, spec, { ts0: 8, s: 32, u: 0, h: 10 }, [0, 0]);

    const renderListeners = new Set<(ev: MessageEvent) => void>();
    const fakeRenderScope: Pick<WorkerScope, 'addEventListener'> = {
      addEventListener: (_type, fn) => {
        renderListeners.add(fn as (ev: MessageEvent) => void);
      },
    };
    const renderHooks = composeLazyRenderWorkerBridges(fakeRenderScope, {});

    const simListeners = new Set<(ev: MessageEvent) => void>();
    const fakeWorker = (kind: WorkerKind) =>
      ({
        postMessage(data: unknown) {
          if (kind === 'render') {
            for (const fn of renderListeners) fn({ data } as MessageEvent);
          } else if (kind === 'sim') {
            for (const fn of simListeners) fn({ data } as MessageEvent);
            const rec = data as { __arcwardPumpBasinSimPort?: boolean; port?: MessagePort };
            if (rec?.__arcwardPumpBasinSimPort && rec.port) {
              const stopSimBridge = attachPumpBasinSimPort(rec.port, () => simWorld);
              cleanups.push(stopSimBridge);
            }
          }
        },
        terminate() {},
      }) as unknown as Worker;

    const bootOpts: AppOptions = {
      canvas: document.createElement('canvas'),
      message: document.createElement('div'),
      workers: fakeWorker as AppOptions['workers'],
    };
    const stopConfig = pumpBasinFlag.configure?.(bootOpts);
    if (stopConfig) cleanups.push(stopConfig);

    bootOpts.workers?.('render', 0);
    bootOpts.workers?.('sim', 0);

    const terrainPreloads: TileData[] = [];
    const waterUpserts: TileData[] = [];
    const fakeTerrainPass: RenderPass & { preloadTile(tile: TileData): boolean } = {
      name: 'terrain',
      order: 10,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      preloadTile(tile: TileData): boolean {
        terrainPreloads.push(tile);
        return true;
      },
    };
    const fakeWaterPass: RenderPass & { upsertTile(tile: TileData): boolean } = {
      name: 'water',
      order: 20,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      upsertTile(tile: TileData): boolean {
        waterUpserts.push(tile);
        return true;
      },
    };
    renderHooks.onRing?.(spec);
    renderHooks.onPasses?.([fakeTerrainPass, fakeWaterPass], spec);

    const simSent: MainToSim[] = [];
    const viewListeners = new Set<(v: { pos: RingPos; timeS: number }) => void>();
    const fakeApp = {
      spec,
      sim: {
        send: (m: MainToSim) => simSent.push(m),
        on: (ev: string, fn: (v: { pos: RingPos; timeS: number }) => void) => {
          if (ev === 'view') viewListeners.add(fn);
          return () => viewListeners.delete(fn);
        },
      },
      onRingChange: () => () => {},
    } as unknown as App;

    const stopApply = pumpBasinFlag.apply?.(fakeApp);
    if (stopApply) cleanups.push(stopApply);

    await waitUntil(() => document.querySelector('.aw-pump-basin') !== null);
    await waitUntil(() => terrainPreloads.length > 0 && waterUpserts.length > 0);
    const host = document.querySelector<HTMLElement>('.aw-pump-basin');
    expect(host).not.toBeNull();
    expect(host?.hidden).toBe(false);

    // Clicking Ridge view sends deterministic overlook teleport command.
    const buttons = host?.querySelectorAll<HTMLButtonElement>('button') ?? [];
    const ridgeBtn = Array.from(buttons).find((b) => b.textContent?.includes('Ridge view'));
    expect(ridgeBtn).toBeDefined();
    ridgeBtn?.click();
    expect(simSent.some((m) => m.type === 'teleport')).toBe(true);

    // Clean View (`aw-clean`) hides all HUD cleanly so shoreline change reads without HUD.
    document.documentElement.classList.add('aw-clean');
    expect(host && getComputedStyle(host).display).toBe('none');
    document.documentElement.classList.remove('aw-clean');

    stopApply?.();
    await waitUntil(() => document.querySelector('.aw-pump-basin') === null);
  });

  it('mounts local controller end-to-end across repair, localStorage reload, and stop()', () => {
    const spec = protoSpec();
    const env = resolveBaseWorldgenForBasin(spec);
    const ctrl = createPumpBasinController(spec, {
      baseGround: env.baseGround,
      baseWater: env.baseWater,
    });
    const simSent: MainToSim[] = [];
    const viewListeners = new Set<(v: { pos: RingPos; timeS: number }) => void>();
    const fakeApp = {
      spec,
      sim: {
        send: (m: MainToSim) => simSent.push(m),
        on: (ev: string, fn: (v: { pos: RingPos; timeS: number }) => void) => {
          if (ev === 'view') viewListeners.add(fn);
          return () => viewListeners.delete(fn);
        },
      },
      onRingChange: () => () => {},
    } as unknown as App;

    localStorage.removeItem(storageKeyForPumpBasin(ctrl.ringKey));
    const h = attachPumpBasin(fakeApp, { storage: localStorage });
    cleanups.push(() => {
      h.stop();
      localStorage.removeItem(storageKeyForPumpBasin(ctrl.ringKey));
    });

    for (let i = 0; i < 4; i++) {
      const tS = 5 + i * PUMP_BASIN_STEP_DURATION_S;
      for (const fn of viewListeners) {
        fn({ pos: ctrl.site.workSitePos, timeS: tS });
      }
      const repairBtn = document.querySelector<HTMLButtonElement>('.aw-pump-basin button');
      repairBtn?.click();
    }

    const persisted = localStorage.getItem(storageKeyForPumpBasin(ctrl.ringKey));
    expect(persisted).toBeTruthy();
    expect(JSON.parse(persisted ?? '{}').completedAtS).toBeGreaterThanOrEqual(5);

    // Reloading onto the same ring restores completed pumping state from localStorage cleanly.
    h.stop();
    const h2 = attachPumpBasin(fakeApp, { storage: localStorage });
    cleanups.push(() => h2.stop());
    for (const fn of viewListeners) {
      fn({ pos: ctrl.site.workSitePos, timeS: 5 + 4 * PUMP_BASIN_STEP_DURATION_S + 24 });
    }
    const summaryText = document.querySelector('.aw-pump-basin summary')?.textContent ?? '';
    expect(summaryText).toContain('Pump Basin #1 (Filling');
  });

  it('re-parents into .aw-area.aw-bottom-right above telemetry-notice with zero click overlap', async () => {
    const spec = protoSpec();
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    uiRoot.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10';
    const area = document.createElement('div');
    area.className = 'aw-area aw-bottom-right';
    area.style.cssText =
      'position:absolute;bottom:12px;right:12px;display:flex;flex-direction:column;gap:8px;align-items:flex-end';
    const privacy = document.createElement('section');
    privacy.className = 'aw-panel';
    privacy.dataset.panel = 'telemetry-notice';
    privacy.style.cssText = 'pointer-events:auto;padding:8px 12px';
    privacy.textContent = 'Telemetry notice';
    area.appendChild(privacy);
    uiRoot.appendChild(area);
    document.body.appendChild(uiRoot);

    const fakeApp = {
      spec,
      sim: {
        send: () => {},
        on: () => () => {},
      },
      onRingChange: () => () => {},
    } as unknown as App;

    const h = attachPumpBasin(fakeApp, { storage: null });
    cleanups.push(() => h.stop());

    const host = area.querySelector<HTMLElement>('.aw-pump-basin');
    expect(host).not.toBeNull();
    expect(host?.getAttribute('data-hud-slot')).toBe('area');
    expect(host?.nextElementSibling).toBe(privacy);

    const hostRect = host?.getBoundingClientRect();
    const privRect = privacy.getBoundingClientRect();
    expect(hostRect).toBeDefined();
    expect(hostRect && privRect ? hostRect.bottom <= privRect.top : false).toBe(true);
  });

  it('starts collapsed at pill z-index (15), elevates to 50 when open, and uses 44px mobile targets (#6082)', async () => {
    const spec = protoSpec();
    const fakeApp = {
      spec,
      sim: {
        send: () => {},
        on: () => () => {},
      },
      onRingChange: () => () => {},
    } as unknown as App;

    const h = attachPumpBasin(fakeApp, { storage: null });
    cleanups.push(() => h.stop());

    const details = document.querySelector<HTMLDetailsElement>('.aw-pump-basin');
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details ? getComputedStyle(details).zIndex : '').toBe('15');

    const summary = details?.querySelector<HTMLElement>('summary');
    summary?.click();
    expect(details?.open).toBe(true);
    expect(details ? getComputedStyle(details).zIndex : '').toBe('50');

    try {
      await page.viewport(390, 844);
      const actionBtn = details?.querySelector<HTMLButtonElement>('button');
      expect(summary?.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
      expect(actionBtn?.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
    } finally {
      await page.viewport(1280, 720);
    }
  });
});
