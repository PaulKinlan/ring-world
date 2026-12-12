import { fromAbsS, type WorkerScope } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import rimAuroraFlag from '../flags/rim-aurora.ts';
import { computeRimAuroraActivity } from './activity.ts';
import { attachRimAurora, RIM_AURORA_HOTKEY_CODE, shouldIgnoreRimAuroraKeyEvent } from './boot.ts';
import {
  attachRimAuroraRenderBridge,
  createRimAuroraSender,
  RIM_AURORA_MAX_BRIDGE_ITEMS,
  type RimAuroraSender,
  sanitizeAuroraActivity,
  sanitizeAuroraCurtainItem,
  sanitizeAuroraCurtainItems,
} from './render-bridge.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('rim-aurora activity, render-bridge, and HUD (#5106)', () => {
  it('computes deterministic eclipse/twilight/rimwall aurora activity with extreme ts0 and vacuum guards', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const C = spec.circumferenceM;

    const rimPos = fromAbsS(1200, C, spec.widthM * 0.44, 60);
    const resA = computeRimAuroraActivity(spec, rimPos, 0, false);
    const resB = computeRimAuroraActivity(spec, rimPos, 0, false);
    expect(resA).toEqual(resB);
    expect(resA.activity.activityLevel).toBeGreaterThan(0.2);

    // Extreme ts0 = 1e308 must not yield NaN/Infinity curtains or negative zeros.
    const extremePos = { ts0: 1e308, s: 12, u: 0, h: 40 };
    const extremeRes = computeRimAuroraActivity(spec, extremePos, 15, false);
    expect(Number.isFinite(extremeRes.activity.activityLevel)).toBe(true);
    expect(Object.is(extremeRes.activity.eclipseBoost, -0)).toBe(false);

    // Vacuum ring returns empty quiescent result.
    const vacuumSpec = { ...spec, atmosphere: { ...spec.atmosphere, density: 0 } };
    expect(computeRimAuroraActivity(vacuumSpec, rimPos, 0, false).curtains.length).toBe(0);
    expect(
      computeRimAuroraActivity(spec, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, 0, false).stormPercent,
    ).toBe(0);
  });

  it('sanitizes payloads, guards malformed ports/passes, and delivers async MessageChannel updates', async () => {
    expect(sanitizeAuroraCurtainItem(null)).toBeNull();
    expect(sanitizeAuroraCurtainItem([{ pos: { ts0: 0, s: 0, u: 0, h: 0 } }])).toBeNull();
    expect(sanitizeAuroraCurtainItem({ pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } })).toBeNull();
    expect(sanitizeAuroraActivity(null).activityLevel).toBe(0);
    expect(
      sanitizeAuroraCurtainItems(
        Array.from({ length: 24 }, (_, i) => ({
          pos: { ts0: 0, s: i * 100, u: 500, h: 0 },
          spanS: 2000,
          ribbonHeightM: 1200,
          baseAltitudeM: 1500,
          intensity: 0.8,
          palette: 'emerald-teal',
        })),
      ).length,
    ).toBe(RIM_AURORA_MAX_BRIDGE_ITEMS);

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
      const setCurtains = vi.fn();
      const setActivity = vi.fn();
      const setActive = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const hooks = attachRimAuroraRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
      );
      hooks.onPasses?.(null as never, spec);
      hooks.onPasses?.(
        [
          {
            name: 'rim-aurora',
            order: 340,
            init: async () => {},
            setRing: () => {},
            encode: () => {},
            destroy: () => {},
            setCurtains,
            setActivity,
            setActive,
            setReducedMotion,
          } as never,
        ],
        spec,
      );

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: [{ __arcwardRimAuroraPort: true, port: ch.port2 }] } as MessageEvent);
        fn({
          data: { __arcwardRimAuroraPort: true, port: { invalid: true } },
        } as MessageEvent);
        fn({ data: { __arcwardRimAuroraPort: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createRimAuroraSender(ch.port1);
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
      expect(setCurtains).toHaveBeenCalled();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('enforces #5106 Alt+Shift+A guards, Clean View, host keydown boundary, post-stop safety, and <style> teardown', async () => {
    const baseEv = {
      code: RIM_AURORA_HOTKEY_CODE,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 65,
      target: null,
    } as unknown as KeyboardEvent;

    const cleanDoc = {
      documentElement: { classList: { contains: (cls: string) => cls === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(shouldIgnoreRimAuroraKeyEvent(baseEv, cleanDoc)).toBe(true);

    const awUiCleanDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreRimAuroraKeyEvent(baseEv, awUiCleanDoc)).toBe(true);

    const modalDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === '[aria-modal="true"]:not([hidden])' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreRimAuroraKeyEvent(baseEv, modalDoc)).toBe(true);

    const stubDoc = {
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreRimAuroraKeyEvent(baseEv, stubDoc)).toBe(false);
    expect(
      shouldIgnoreRimAuroraKeyEvent({ ...baseEv, altKey: false } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreRimAuroraKeyEvent({ ...baseEv, shiftKey: false } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreRimAuroraKeyEvent({ ...baseEv, isComposing: true } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreRimAuroraKeyEvent({ ...baseEv, keyCode: 229 } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreRimAuroraKeyEvent(
        {
          ...baseEv,
          composedPath: () => [{ tagName: 'INPUT', isContentEditable: false }],
        } as unknown as KeyboardEvent,
        stubDoc,
      ),
    ).toBe(true);

    // Throwing querySelector must NOT skip editable target checks!
    const throwingQueryDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: () => {
        throw new Error('bad selector');
      },
    } as unknown as Document;
    expect(
      shouldIgnoreRimAuroraKeyEvent(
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
        id === 'aw-rim-aurora-styles' && !styleRemoved && injectedStyleText ? styleEl : null,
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
    const fakeSender: RimAuroraSender = {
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

    const ctrl = attachRimAurora(fakeApp, {
      doc: fakeDoc,
      win: fakeWin,
      renderSender: fakeSender,
    });
    const dispatchWinKey = (ev: KeyboardEvent) => {
      winKeydown?.(ev);
    };
    expect(injectedStyleText).toContain('body:has(.aw-ui.aw-clean) .aw-ra-hud');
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

    // .aw-ui.aw-clean suppresses Alt+Shift+A cleanly.
    cleanAwUi = true;
    let preventedClean = false;
    dispatchWinKey({
      ...baseEv,
      preventDefault: () => {
        preventedClean = true;
      },
    } as unknown as KeyboardEvent);
    expect(preventedClean).toBe(false);
    expect(ctrl.visible).toBe(false);

    ctrl.stop();
    expect(hostRemoved).toBe(true);
    expect(styleRemoved).toBe(true);
    expect(winKeydown).toBeNull();
    expect(clearCalls.length).toBe(1);
    expect(closeCount).toBe(1);

    // Post-stop safety: calling toggleVisible/setVisible/stop again is a safe no-op.
    const sendLenAfterStop = activeSends.length;
    ctrl.toggleVisible();
    ctrl.setVisible(true);
    ctrl.stop();
    expect(activeSends.length).toBe(sendLenAfterStop);
    expect(ctrl.visible).toBe(false);

    expect(rimAuroraFlag.name).toBe('rim-aurora');
    const postedRender: unknown[] = [];
    const postedSim: unknown[] = [];
    const transferredPorts: MessagePort[] = [];
    const cfg = {
      workers: (kind: string, _index: number) =>
        ({
          postMessage: (msg: unknown, transfer?: Transferable[]) => {
            if (kind === 'render') {
              postedRender.push(msg);
              for (const t of transfer ?? []) {
                if (typeof (t as MessagePort).close === 'function') {
                  transferredPorts.push(t as MessagePort);
                }
              }
            } else {
              postedSim.push(msg);
            }
          },
        }) as unknown as Worker,
    };
    const stopCfg = rimAuroraFlag.configure?.(cfg as never);
    cfg.workers('sim', 0);
    cfg.workers('render', 0);
    expect(postedSim.length).toBe(0);
    expect(postedRender.length).toBe(1);
    const stopFlag = rimAuroraFlag.apply?.(fakeApp);
    await Promise.resolve();
    stopFlag?.();
    stopCfg?.();
    for (const p of transferredPorts) {
      p.close();
    }
  });

  it('hardens extreme ts0/s wrap, prototype payloads, Escape/KeyH bubbling & 5-selector Clean View/mobile CSS', async () => {
    const { wrapRimAuroraAbsS } = await import('./activity.ts');
    const {
      isRimAuroraPortMessage,
      MAX_RIM_AURORA_RING_KEY_CHARS,
      sanitizeAuroraActivity,
      sanitizeAuroraCurtainItem,
    } = await import('./render-bridge.ts');
    const { RIM_AURORA_HUD_CSS } = await import('./boot.ts');

    const { spec } = ringSpecFromName('amber-hollow', {});
    const wrappedHuge = wrapRimAuroraAbsS(
      { ts0: 1e305, s: 1e308, u: 0, h: 45 },
      spec.circumferenceM,
    );
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(spec.circumferenceM);

    // Prototype-polluted curtain, activity, and port messages are rejected/defaulted.
    expect(
      sanitizeAuroraCurtainItem(Object.create({ pos: { ts0: 0, s: 0, u: 0, h: 10 } })),
    ).toBeNull();
    const inheritedAct = sanitizeAuroraActivity(
      Object.create({ skyLight: 0.99, eclipseBoost: 0.9, activityLevel: 1.4 }),
    );
    expect(inheritedAct.skyLight).toBe(0.4);
    expect(inheritedAct.eclipseBoost).toBe(0);

    const ch = new MessageChannel();
    try {
      expect(
        isRimAuroraPortMessage(Object.create({ __arcwardRimAuroraPort: true, port: ch.port2 })),
      ).toBe(false);
      expect(isRimAuroraPortMessage({ __arcwardRimAuroraPort: true, port: [] })).toBe(false);

      const posted: unknown[] = [];
      const sender = createRimAuroraSender({
        postMessage: (m: unknown) => posted.push(m),
        close: () => {},
      } as unknown as MessagePort);
      sender.send('a'.repeat(MAX_RIM_AURORA_RING_KEY_CHARS + 1), [], inheritedAct);
      expect(posted).toHaveLength(0);
    } finally {
      ch.port1.close();
      ch.port2.close();
    }

    // Complete 5-selector Clean View, mobile clamp, 36px touch target & forced-color-adjust CSS invariants.
    expect(RIM_AURORA_HUD_CSS).toContain('.aw-clean .aw-ra-hud');
    expect(RIM_AURORA_HUD_CSS).toContain('[data-aw-clean] .aw-ra-hud');
    expect(RIM_AURORA_HUD_CSS).toContain('.aw-photo-mode .aw-ra-hud');
    expect(RIM_AURORA_HUD_CSS).toContain('[data-aw-photo-mode] .aw-ra-hud');
    expect(RIM_AURORA_HUD_CSS).toContain('.aw-hud-hidden .aw-ra-hud');
    expect(RIM_AURORA_HUD_CSS).toContain('@media (max-width: 600px)');
    expect(RIM_AURORA_HUD_CSS).toContain('min-height: 36px');
    expect(RIM_AURORA_HUD_CSS).toContain('forced-color-adjust: auto');
    expect(RIM_AURORA_HUD_CSS).not.toContain('!important');

    // Deep composedPath editable target suppresses Alt+Shift+A.
    expect(
      shouldIgnoreRimAuroraKeyEvent(
        {
          code: 'KeyA',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: false,
          composedPath: () => [
            { tagName: 'SPAN', isContentEditable: false },
            { tagName: 'INPUT', type: 'text', isContentEditable: false },
          ],
          target: null,
        } as unknown as KeyboardEvent,
        { documentElement: { classList: { contains: () => false } } } as unknown as Document,
      ),
    ).toBe(true);
  });
});
