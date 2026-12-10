import { fromAbsS, type WorkerScope } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import rimLightningFlag from '../flags/rim-lightning.ts';
import { computeRimLightningActivity } from './activity.ts';
import {
  attachRimLightning,
  RIM_LIGHTNING_HOTKEY_CODE,
  shouldIgnoreRimLightningKeyEvent,
} from './boot.ts';
import {
  attachRimLightningRenderBridge,
  createRimLightningSender,
  RIM_LIGHTNING_MAX_BRIDGE_ITEMS,
  RIM_LIGHTNING_WCAG_MAX_HZ,
  type RimLightningSender,
  sanitizeRimLightningActivity,
  sanitizeRimLightningCellItem,
  sanitizeRimLightningCellItems,
} from './render-bridge.ts';

describe('rim-lightning activity, render-bridge, and HUD (#2331)', () => {
  it('computes deterministic twilight/eclipse/rimwall storm activity with WCAG pulse cap and extreme ts0 guards', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const C = spec.circumferenceM;

    const rimPos = fromAbsS(1200, C, spec.widthM * 0.44, 60);
    const resA = computeRimLightningActivity(spec, rimPos, 0);
    const resB = computeRimLightningActivity(spec, rimPos, 0);
    expect(resA).toEqual(resB);
    expect(resA.activity.stormIntensity).toBeGreaterThan(0.2);
    expect(resA.pulseHz).toBeLessThanOrEqual(RIM_LIGHTNING_WCAG_MAX_HZ);
    expect(resA.activity.pulseHz ?? 0).toBeLessThanOrEqual(RIM_LIGHTNING_WCAG_MAX_HZ);

    // Extreme ts0 = 1e308 must not yield NaN/Infinity cells or negative zeros.
    const extremePos = { ts0: 1e308, s: 12, u: 0, h: 40 };
    const extremeRes = computeRimLightningActivity(spec, extremePos, 15);
    expect(Number.isFinite(extremeRes.activity.stormIntensity)).toBe(true);
    expect(Object.is(extremeRes.activity.eclipseBoost, -0)).toBe(false);

    // Vacuum, wrecked, and closed end-cap cylinder rings return empty CALM result.
    const vacuumSpec = { ...spec, atmosphere: { ...spec.atmosphere, density: 0 } };
    expect(computeRimLightningActivity(vacuumSpec, rimPos, 0).cells.length).toBe(0);
    const wreckedSpec = { ...spec, condition: 'wrecked' as const };
    expect(computeRimLightningActivity(wreckedSpec, rimPos, 0).cells.length).toBe(0);
    const cylinderSpec = { ...spec, ends: 'caps' as const };
    expect(computeRimLightningActivity(cylinderSpec, rimPos, 0).cells.length).toBe(0);
    expect(
      computeRimLightningActivity(spec, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, 0).stormPercent,
    ).toBe(0);
  });

  it('sanitizes payloads, caps pulseHz to WCAG 0.22 Hz, and delivers async MessageChannel updates', async () => {
    expect(sanitizeRimLightningCellItem(null)).toBeNull();
    expect(sanitizeRimLightningCellItem([{ pos: { ts0: 0, s: 0, u: 0, h: 0 } }])).toBeNull();
    expect(sanitizeRimLightningCellItem({ pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } })).toBeNull();
    expect(sanitizeRimLightningActivity(null).stormIntensity).toBe(0);
    expect(sanitizeRimLightningActivity({ pulseHz: 60 }).pulseHz).toBe(RIM_LIGHTNING_WCAG_MAX_HZ);
    expect(
      sanitizeRimLightningCellItems(
        Array.from({ length: 24 }, (_, i) => ({
          pos: { ts0: 0, s: i * 100, u: 500, h: 0 },
          spanS: 2000,
          sheetHeightM: 1200,
          baseAltitudeM: 1500,
          intensity: 0.8,
          palette: 'ice-violet',
        })),
      ).length,
    ).toBe(RIM_LIGHTNING_MAX_BRIDGE_ITEMS);

    const ch = new MessageChannel();
    try {
      const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
      const scope = {
        addEventListener(type: string, fn: (ev: MessageEvent) => void) {
          let s = listeners.get(type);
          if (!s) {
            s = new Set();
            listeners.set(type, s);
          }
          s.add(fn);
        },
      };
      const setCells = vi.fn();
      const setActivity = vi.fn();
      const setActive = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const hooks = attachRimLightningRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
      );
      hooks.onPasses?.(null as never, spec);
      hooks.onPasses?.(
        [
          {
            name: 'rim-lightning',
            order: 343,
            init: async () => {},
            setRing: () => {},
            encode: () => {},
            destroy: () => {},
            setCells,
            setActivity,
            setActive,
            setReducedMotion,
          } as never,
        ],
        spec,
      );

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: [{ __arcwardRimLightningPort: true, port: ch.port2 }] } as MessageEvent);
        fn({
          data: { __arcwardRimLightningPort: true, port: { invalid: true } },
        } as MessageEvent);
        fn({ data: { __arcwardRimLightningPort: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createRimLightningSender(ch.port1);
      sender.setReducedMotion(true);
      await vi.waitFor(
        () => {
          expect(setReducedMotion).toHaveBeenCalledWith(true);
        },
        { interval: 5 },
      );

      sender.clear('amber-hollow');
      await vi.waitFor(
        () => {
          expect(setActive).toHaveBeenLastCalledWith(false);
        },
        { interval: 5 },
      );

      sender.close();
      expect(setCells).toHaveBeenCalled();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('enforces Alt+Shift+E guards, Clean View, host keydown boundary, post-stop safety, and <style> teardown', async () => {
    const baseEv = {
      code: RIM_LIGHTNING_HOTKEY_CODE,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 69,
      target: null,
    } as unknown as KeyboardEvent;

    const cleanDoc = {
      documentElement: { classList: { contains: (cls: string) => cls === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(shouldIgnoreRimLightningKeyEvent(baseEv, cleanDoc)).toBe(true);

    const modalDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === '[aria-modal="true"]:not([hidden])' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreRimLightningKeyEvent(baseEv, modalDoc)).toBe(true);

    const stubDoc = {
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreRimLightningKeyEvent(baseEv, stubDoc)).toBe(false);
    expect(
      shouldIgnoreRimLightningKeyEvent({ ...baseEv, altKey: false } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreRimLightningKeyEvent({ ...baseEv, isComposing: true } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreRimLightningKeyEvent({ ...baseEv, keyCode: 229 } as KeyboardEvent, stubDoc),
    ).toBe(true);

    // Throwing querySelector must NOT skip editable target checks.
    const throwingQueryDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: () => {
        throw new Error('bad selector');
      },
    } as unknown as Document;
    expect(
      shouldIgnoreRimLightningKeyEvent(
        {
          ...baseEv,
          target: { tagName: 'INPUT', isContentEditable: false },
        } as unknown as KeyboardEvent,
        throwingQueryDoc,
      ),
    ).toBe(true);

    let styleRemoved = false;
    let hostRemoved = false;
    let injectedStyleText = '';
    const styleEl = {
      id: '',
      set textContent(v: string) {
        injectedStyleText = v;
      },
      get textContent() {
        return injectedStyleText;
      },
      remove() {
        styleRemoved = true;
      },
    };
    const makeEl = (tag: string) => {
      const el = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        type: '',
        dataset: {} as Record<string, string>,
        children: [] as unknown[],
        listeners: new Map<string, Set<() => void>>(),
        setAttribute: () => {},
        appendChild(child: unknown) {
          el.children.push(child);
          return child;
        },
        addEventListener(type: string, fn: () => void) {
          let s = el.listeners.get(type);
          if (!s) {
            s = new Set();
            el.listeners.set(type, s);
          }
          s.add(fn);
        },
        removeEventListener(type: string, fn: () => void) {
          el.listeners.get(type)?.delete(fn);
        },
        remove() {
          hostRemoved = true;
        },
      };
      return el;
    };
    let cleanAwUi = false;
    let winKeydown: ((e: KeyboardEvent) => void) | null = null;
    const createdEls: ReturnType<typeof makeEl>[] = [];
    const fakeDoc = {
      head: { appendChild: () => {} },
      body: { appendChild: () => {} },
      documentElement: { classList: { contains: () => false }, appendChild: () => {} },
      getElementById: (id: string) =>
        id === 'aw-rim-lightning-styles' && !styleRemoved && injectedStyleText ? styleEl : null,
      createElement: (tag: string) => {
        if (tag === 'style') return styleEl;
        const el = makeEl(tag);
        createdEls.push(el);
        return el;
      },
      querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' && cleanAwUi ? {} : null),
    } as unknown as Document;
    const fakeWin = {
      addEventListener(type: string, fn: (e: KeyboardEvent) => void) {
        if (type === 'keydown') winKeydown = fn;
      },
      removeEventListener(type: string, fn: (e: KeyboardEvent) => void) {
        if (type === 'keydown' && winKeydown === fn) winKeydown = null;
      },
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    } as unknown as Window;

    const activeSends: boolean[] = [];
    const clearCalls: number[] = [];
    let closeCount = 0;
    const fakeSender: RimLightningSender = {
      send: (_k, _c, _a, o) => activeSends.push(Boolean(o?.active)),
      setReducedMotion: () => {},
      clear: () => clearCalls.push(1),
      close: () => {
        closeCount += 1;
      },
    };
    const { spec } = ringSpecFromName('amber-hollow', {});
    const fakeApp = {
      spec,
      readCurrentView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 45 }, look: [0, 0], timeS: 0 }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachRimLightning(fakeApp, {
      doc: fakeDoc,
      win: fakeWin,
      renderSender: fakeSender,
    });
    const dispatchWinKey = (ev: KeyboardEvent) => {
      winKeydown?.(ev);
    };
    expect(injectedStyleText).toContain('body:has(.aw-ui.aw-clean) .aw-rl-hud');
    expect(ctrl.visible).toBe(true);

    let prevented = false;
    dispatchWinKey({
      ...baseEv,
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as KeyboardEvent);
    expect(prevented).toBe(true);
    expect(ctrl.visible).toBe(false);
    expect(activeSends.at(-1)).toBe(false);

    // Focused HUD host isolates Space keydown from bubbling to game jump input.
    const hostEl = createdEls[0];
    const hostKeyListeners = [...(hostEl?.listeners.get('keydown') ?? [])] as Array<
      (e: KeyboardEvent) => void
    >;
    let spaceStopped = false;
    for (const fn of hostKeyListeners) {
      fn({
        code: 'Space',
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        defaultPrevented: false,
        stopPropagation: () => {
          spaceStopped = true;
        },
        preventDefault: () => {},
      } as unknown as KeyboardEvent);
    }
    expect(spaceStopped).toBe(true);

    cleanAwUi = true;
    let preventedClean = false;
    dispatchWinKey({
      ...baseEv,
      preventDefault: () => {
        preventedClean = true;
      },
    } as unknown as KeyboardEvent);
    expect(preventedClean).toBe(false);

    ctrl.stop();
    expect(hostRemoved).toBe(true);
    expect(styleRemoved).toBe(true);
    expect(winKeydown).toBeNull();
    expect(clearCalls.length).toBe(1);
    expect(closeCount).toBe(1);

    const sendLenAfterStop = activeSends.length;
    ctrl.toggleVisible();
    ctrl.setVisible(true);
    ctrl.stop();
    expect(activeSends.length).toBe(sendLenAfterStop);
    expect(ctrl.visible).toBe(false);

    expect(rimLightningFlag.name).toBe('rim-lightning');
    const postedRender: unknown[] = [];
    const postedSim: unknown[] = [];
    const cfg: AppOptions = {
      canvas: {} as HTMLCanvasElement,
      message: {} as HTMLElement,
      workers: (kind, _index) =>
        ({
          postMessage: (msg: unknown) => {
            if (kind === 'render') postedRender.push(msg);
            else postedSim.push(msg);
          },
        }) as unknown as Worker,
    };
    const cleanupCfg = rimLightningFlag.configure?.(cfg);
    cfg.workers?.('sim', 0);
    cfg.workers?.('render', 0);
    expect(postedSim.length).toBe(0);
    expect(postedRender.length).toBe(1);
    cleanupCfg?.();
    cleanupCfg?.();
  });
});
