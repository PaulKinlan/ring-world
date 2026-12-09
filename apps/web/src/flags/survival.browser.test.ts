import type { emptyViewState, RingPos, WorldAddress } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { discoverPanels, mountUi } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachSurvivalBridge } from '../survival/boot.ts';
import survivalFlag from './survival.ts';

function makeFakeUiApi(
  spec: ReturnType<typeof ringSpecFromName>['spec'],
  address: WorldAddress,
  viewPos: RingPos,
) {
  return {
    presets: [],
    dev: false,
    initial: {
      ring: {
        name: spec.name,
        ringClass: spec.ringClass,
        radiusM: spec.radiusM,
        circumferenceM: spec.circumferenceM,
        widthM: spec.widthM,
        dayLengthS: 30 * 3600,
        gravityG: spec.gravityG,
        totalSectors: 2048,
        spectacles: [],
      },
      address,
      dayFraction: 0.35,
      timeScale: 1,
      mode: 'walk' as const,
      survey: null,
    },
    setTimeScale() {},
    setTimeOfDay() {},
    setMode() {},
    readViewSnapshot(out: ReturnType<typeof emptyViewState>) {
      out.ts0 = viewPos.ts0;
      out.s = viewPos.s;
      out.u = viewPos.u;
      out.h = viewPos.h;
      out.yaw = 0;
      out.pitch = 0;
      out.fovRad = 1.1;
      return true;
    },
  };
}

describe('web-survival-flag Chromium integration (#1379)', () => {
  const cleanups: Array<() => void> = [];
  const roots: HTMLElement[] = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    while (roots.length > 0) roots.pop()?.remove();
  });

  it('stays dormant when off and lazy-boots both ui-survival and ui-inventory on ?flags=survival', async () => {
    const spec = ringSpecFromName('verdant-halo', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    globalThis.localStorage?.removeItem(`arcward.survival.v1.${key}`);
    cleanups.push(() => globalThis.localStorage?.removeItem(`arcward.survival.v1.${key}`));

    const pos: RingPos = { ts0: 1, s: 12, u: 0, h: 15 };
    const address: WorldAddress = {
      ring: spec.name,
      sector: 'basne-gen',
      x: 0,
      y: 0,
      t: 0.35,
      look: [0, 0],
      overrides: {},
      flags: ['survival'],
    };

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);

    const panels = discoverPanels().filter((p) => p.id === 'survival' || p.id === 'inventory');
    expect(panels).toHaveLength(2);

    const ui = mountUi(root, makeFakeUiApi(spec, address, pos), { panels });
    cleanups.push(() => ui.destroy());

    const survHost = root.querySelector('[data-panel="survival"]') as HTMLElement;
    const invHost = root.querySelector('[data-panel="inventory"]') as HTMLElement;
    expect(survHost.hidden).toBe(true);
    expect(survHost.childElementCount).toBe(0);
    expect(invHost.hidden).toBe(true);
    expect(invHost.childElementCount).toBe(0);

    const fakeApp = {
      spec,
      flags: ['survival'],
      readLiveView: () => ({ tick: 1, pos: { ...pos }, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: { ...pos },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const cleanup = survivalFlag.apply?.(fakeApp);
    expect(typeof cleanup).toBe('function');
    if (cleanup) cleanups.push(cleanup);

    await vi.waitFor(() => {
      expect(survHost.hidden).toBe(false);
      expect(invHost.hidden).toBe(false);
    });

    expect(survHost.textContent).toContain('Exploration Vitals');
    expect(survHost.textContent).toContain('Shelter');
    expect(invHost.querySelector('button.aw-inv-open')?.textContent).toContain('Pack ·');
  });

  it('wires HUD actions (drink, craft), KeyB guards, ring isolation, and clean stop', () => {
    const specA = ringSpecFromName('verdant-halo', { ringClass: 'ringlet' }).spec;
    const specB = ringSpecFromName('cedar-halo', { ringClass: 'ringlet' }).spec;
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);
    globalThis.localStorage?.removeItem(`arcward.survival.v1.${keyA}`);
    globalThis.localStorage?.removeItem(`arcward.survival.v1.${keyB}`);
    cleanups.push(() => {
      globalThis.localStorage?.removeItem(`arcward.survival.v1.${keyA}`);
      globalThis.localStorage?.removeItem(`arcward.survival.v1.${keyB}`);
    });

    let curSpec = specA;
    let timeS = 0;
    const pos: RingPos = { ts0: 2, s: 10, u: 0, h: 15 };
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const address: WorldAddress = {
      ring: specA.name,
      sector: 'basne-gen',
      x: 0,
      y: 0,
      t: 0.35,
      look: [0, 0],
      overrides: {},
      flags: ['survival'],
    };

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);

    const panels = discoverPanels().filter((p) => p.id === 'survival' || p.id === 'inventory');
    const ui = mountUi(root, makeFakeUiApi(specA, address, pos), { panels });
    cleanups.push(() => ui.destroy());

    const survHost = root.querySelector('[data-panel="survival"]') as HTMLElement;
    const invHost = root.querySelector('[data-panel="inventory"]') as HTMLElement;

    const fakeApp = {
      get spec() {
        return curSpec;
      },
      flags: ['survival'],
      readLiveView: () => ({ tick: 1, pos: { ...pos }, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: { ...pos },
        look: [0, 0] as const,
        timeS,
        mode: 'walk' as const,
      }),
      onRingChange(fn: (next: AppRingUpdate) => void) {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachSurvivalBridge(fakeApp, {
      intervalMs: 0,
      getGroundHeightM: () => 12,
      waterLevelM: 0,
    });
    cleanups.push(() => ctrl.stop());

    expect(survHost.hidden).toBe(false);
    expect(invHost.hidden).toBe(false);

    // Leave shelter and drain vitals slightly so Drink activates.
    pos.ts0 = 200;
    pos.u = 90;
    timeS = 300;
    const drained = ctrl.sampleNow();
    expect(drained.survival.sheltered).toBe(false);
    expect(drained.survival.hydration).toBeLessThan(100);
    expect(survHost.textContent).toContain('Open Air');

    const drinkBtn = survHost.querySelector<HTMLButtonElement>('button[data-action="drink"]');
    expect(drinkBtn).not.toBeNull();
    expect(drinkBtn?.disabled).toBe(false);
    drinkBtn?.click();
    expect(ctrl.getSnapshot().survival.hydration).toBeGreaterThan(drained.survival.hydration);

    // Open inventory pack dialog and hand-craft a Trail Ration.
    const openPackBtn = invHost.querySelector<HTMLButtonElement>('button.aw-inv-open');
    openPackBtn?.click();
    const dialog = invHost.querySelector<HTMLDialogElement>('dialog.aw-inv-dialog');
    expect(dialog?.open).toBe(true);

    const craftBtn = invHost.querySelector<HTMLButtonElement>(
      'button.aw-inv-craft[data-recipe-id="hand-trail-ration"]',
    );
    expect(craftBtn).not.toBeNull();
    expect(craftBtn?.disabled).toBe(false);
    craftBtn?.click();
    expect(ctrl.getSnapshot().inventory.craftedCount).toBe(1);

    invHost.querySelector<HTMLButtonElement>('button.aw-inv-close')?.click();
    expect(dialog?.open).toBe(false);

    // KeyB guard: Ctrl+KeyB does not toggle; unshifted KeyB hides then restores both panels.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB', ctrlKey: true }));
    expect(survHost.hidden).toBe(false);
    expect(invHost.hidden).toBe(false);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB' }));
    expect(survHost.hidden).toBe(true);
    expect(invHost.hidden).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB' }));
    expect(survHost.hidden).toBe(false);
    expect(invHost.hidden).toBe(false);

    // Switching ring resets vitals cleanly to 100% and uses separate pack storage.
    curSpec = specB;
    pos.ts0 = 0;
    pos.u = 0;
    timeS = 0;
    for (const fn of ringListeners) {
      fn({
        spec: specB,
        address: { ...address, ring: specB.name },
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'ringlet',
        toClass: 'ringlet',
        keepView: false,
      });
    }
    expect(ctrl.getSnapshot().survival.hydration).toBe(100);
    expect(ctrl.getSnapshot().inventory.craftedCount).toBe(0);

    ctrl.stop();
    expect(survHost.hidden).toBe(true);
    expect(invHost.hidden).toBe(true);
  });
});
