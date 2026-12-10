import { fromAbsS, type WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import type { UiCraftState } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import craftSlipstreamFlag from '../flags/craft-slipstream.ts';
import {
  attachCraftSlipstream,
  CRAFT_SLIPSTREAM_CSS,
  CRAFT_SLIPSTREAM_HOTKEY_CODE,
  shouldIgnoreCraftSlipstreamKeyEvent,
} from './boot.ts';
import {
  attachCraftSlipstreamRenderBridge,
  CRAFT_SLIPSTREAM_MAX_BRIDGE_ITEMS,
  type CraftSlipstreamSender,
  createCraftSlipstreamSender,
  isCraftSlipstreamPortMessage,
  MAX_CRAFT_SLIPSTREAM_RING_KEY_CHARS,
  sanitizeSlipstreamCraft,
  sanitizeSlipstreamNodeItem,
  sanitizeSlipstreamNodeItems,
} from './render-bridge.ts';
import { buildCraftSlipstreamSample, wrapSlipstreamAbsS } from './wake.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('craft-slipstream wake, render-bridge, and HUD (#5106)', () => {
  it('builds deterministic Flycycle/Ship wake nodes across s = 0 & extreme ts0 and skips stationary craft', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const C = spec.circumferenceM;

    const stationary: UiCraftState = {
      tier: 'flycycle',
      mounted: true,
      speedMps: 0.4,
      velS: 0.4,
      velU: 0,
      velH: 0,
      altAglM: 1,
      energy: 1,
      boostActive: false,
      overWater: false,
      grounded: true,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: false,
    };
    const pos = fromAbsS(C - 10, C, 0, 50);
    expect(buildCraftSlipstreamSample(spec, pos, stationary).nodes.length).toBe(0);

    const boostingShip: UiCraftState = {
      ...stationary,
      tier: 'ship',
      speedMps: 420,
      velS: 420,
      boostActive: true,
      rollRad: 0.2,
    };
    const sampleA = buildCraftSlipstreamSample(spec, pos, boostingShip);
    const sampleB = buildCraftSlipstreamSample(spec, pos, boostingShip);
    expect(sampleA).toEqual(sampleB);
    expect(sampleA.machActive).toBe(true);
    expect(sampleA.nodes.length).toBe(4);
    expect(sampleA.nodes[0]?.boostFactor).toBeGreaterThan(0.5);

    const extreme = buildCraftSlipstreamSample(
      spec,
      { ts0: 1e308, s: 12, u: 0, h: 60 },
      boostingShip,
    );
    expect(extreme.nodes.length).toBe(4);
    expect(Object.is(extreme.nodes[0]?.rollRad, -0)).toBe(false);
    expect(
      buildCraftSlipstreamSample(spec, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, boostingShip).nodes
        .length,
    ).toBe(0);
  });

  it('sanitizes payloads, guards malformed ports/passes, and delivers async MessageChannel updates', async () => {
    expect(sanitizeSlipstreamNodeItem(null)).toBeNull();
    expect(sanitizeSlipstreamNodeItem([{ pos: { ts0: 0, s: 0, u: 0, h: 0 } }])).toBeNull();
    expect(sanitizeSlipstreamNodeItem({ pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } })).toBeNull();
    expect(sanitizeSlipstreamCraft(null).tier).toBe('none');
    expect(
      sanitizeSlipstreamNodeItems(
        Array.from({ length: 24 }, (_, i) => ({
          pos: { ts0: 0, s: i * 10, u: 0, h: 40 },
          velS: 100,
          velU: 0,
          velH: 0,
          rollRad: 0,
          widthM: 5,
          lengthM: 40,
          intensity: 0.8,
          boostFactor: 0.5,
        })),
      ).length,
    ).toBe(CRAFT_SLIPSTREAM_MAX_BRIDGE_ITEMS);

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
      const setNodes = vi.fn();
      const setCraftState = vi.fn();
      const setActive = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const specKey = ringKey(spec);
      const hooks = attachCraftSlipstreamRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
      );
      hooks.onPasses?.(null as never, spec);
      hooks.onPasses?.(
        [
          {
            name: 'craft-slipstream',
            order: 346,
            init: async () => {},
            setRing: () => {},
            encode: () => {},
            destroy: () => {},
            setNodes,
            setCraftState,
            setActive,
            setReducedMotion,
          } as never,
        ],
        spec,
      );

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: [{ __arcwardCraftSlipstreamPort: true, port: ch.port2 }] } as MessageEvent);
        fn({
          data: { __arcwardCraftSlipstreamPort: true, port: { invalid: true } },
        } as MessageEvent);
        fn({ data: { __arcwardCraftSlipstreamPort: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createCraftSlipstreamSender(ch.port1);
      sender.setReducedMotion(true);
      await vi.waitFor(
        () => {
          expect(setReducedMotion).toHaveBeenCalledWith(true);
        },
        { interval: 5 },
      );

      sender.send(
        specKey,
        [
          {
            pos: { ts0: 0, s: 100, u: 0, h: 60 },
            velS: 200,
            velU: 0,
            velH: 0,
            rollRad: 0.1,
            widthM: 9.5,
            lengthM: 60,
            intensity: 1.0,
            boostFactor: 0.9,
          },
        ],
        { tier: 'ship', speedMps: 200, boostActive: true },
      );
      await vi.waitFor(
        () => {
          expect(setNodes).toHaveBeenLastCalledWith(
            expect.arrayContaining([expect.objectContaining({ widthM: 9.5, lengthM: 60 })]),
          );
        },
        { interval: 5 },
      );

      sender.clear(specKey);
      await vi.waitFor(
        () => {
          expect(setActive).toHaveBeenLastCalledWith(false);
        },
        { interval: 5 },
      );

      sender.close();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('enforces #5106 Alt+Shift+S guards, Clean View, host keydown boundary, post-stop safety, and <style> teardown', async () => {
    const baseEv = {
      code: CRAFT_SLIPSTREAM_HOTKEY_CODE,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 83,
      target: null,
    } as unknown as KeyboardEvent;

    const cleanDoc = {
      documentElement: { classList: { contains: (cls: string) => cls === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(shouldIgnoreCraftSlipstreamKeyEvent(baseEv, cleanDoc)).toBe(true);

    const awUiCleanDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreCraftSlipstreamKeyEvent(baseEv, awUiCleanDoc)).toBe(true);

    const modalDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === '[aria-modal="true"]:not([hidden])' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreCraftSlipstreamKeyEvent(baseEv, modalDoc)).toBe(true);

    const stubDoc = {
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreCraftSlipstreamKeyEvent(baseEv, stubDoc)).toBe(false);
    expect(
      shouldIgnoreCraftSlipstreamKeyEvent({ ...baseEv, altKey: false } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreCraftSlipstreamKeyEvent({ ...baseEv, shiftKey: false } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreCraftSlipstreamKeyEvent(
        { ...baseEv, isComposing: true } as KeyboardEvent,
        stubDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreCraftSlipstreamKeyEvent({ ...baseEv, keyCode: 229 } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreCraftSlipstreamKeyEvent(
        {
          ...baseEv,
          composedPath: () => [{ tagName: 'INPUT', isContentEditable: false }],
        } as unknown as KeyboardEvent,
        stubDoc,
      ),
    ).toBe(true);

    // Throwing querySelector must fall through to editable checks cleanly.
    const throwingQueryDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: () => {
        throw new Error('bad selector');
      },
    } as unknown as Document;
    expect(
      shouldIgnoreCraftSlipstreamKeyEvent(
        {
          ...baseEv,
          target: { tagName: 'INPUT', isContentEditable: false },
        } as unknown as KeyboardEvent,
        throwingQueryDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreCraftSlipstreamKeyEvent(baseEv, {
        documentElement: { classList: { contains: () => false } },
        querySelector: (sel: string) => (sel === 'dialog[open]' ? {} : null),
      } as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreCraftSlipstreamKeyEvent(baseEv, {
        documentElement: { classList: { contains: () => false } },
        activeElement: { tagName: 'TEXTAREA', isContentEditable: false },
      } as unknown as Document),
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
      const attrs = new Map<string, string>();
      const el = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        type: '',
        dataset: {} as Record<string, string>,
        children: [] as unknown[],
        listeners: new Map<string, Set<() => void>>(),
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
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
        id === 'aw-craft-slipstream-styles' && !styleRemoved && injectedStyleText ? styleEl : null,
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
    const fakeSender: CraftSlipstreamSender = {
      send: (_k, _n, _c, o) => activeSends.push(Boolean(o?.active)),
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

    const ctrl = attachCraftSlipstream(fakeApp, {
      doc: fakeDoc,
      win: fakeWin,
      renderSender: fakeSender,
    });
    const dispatchWinKey = (ev: KeyboardEvent) => {
      winKeydown?.(ev);
    };
    expect(injectedStyleText).toContain('body:has(.aw-ui.aw-clean) .aw-cs-hud');
    expect(injectedStyleText).toContain('top: 60px;');
    expect(injectedStyleText).not.toContain('top: 276px;');
    expect(createdEls[0]?.getAttribute('data-panel')).toBe('craft-slipstream');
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

    // Focused HUD host isolates Space while allowing Escape and plain KeyH through cleanly.
    const hostEl = createdEls[0];
    const hostKeyListeners = [...(hostEl?.listeners.get('keydown') ?? [])] as Array<
      (e: KeyboardEvent) => void
    >;
    let spaceStopped = false;
    let escapeStopped = false;
    let hStopped = false;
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
      fn({
        code: 'Escape',
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        defaultPrevented: false,
        stopPropagation: () => {
          escapeStopped = true;
        },
        preventDefault: () => {},
      } as unknown as KeyboardEvent);
      fn({
        code: 'KeyH',
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        defaultPrevented: false,
        stopPropagation: () => {
          hStopped = true;
        },
        preventDefault: () => {},
      } as unknown as KeyboardEvent);
    }
    expect(spaceStopped).toBe(true);
    expect(escapeStopped).toBe(false);
    expect(hStopped).toBe(false);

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

    // Post-stop safety.
    const sendLenAfterStop = activeSends.length;
    ctrl.toggleVisible();
    ctrl.setVisible(true);
    ctrl.stop();
    expect(activeSends.length).toBe(sendLenAfterStop);
    expect(ctrl.visible).toBe(false);

    expect(craftSlipstreamFlag.name).toBe('craft-slipstream');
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
    const stopCfg = craftSlipstreamFlag.configure?.(cfg as never);
    cfg.workers('sim', 0);
    cfg.workers('render', 0);
    expect(postedSim.length).toBe(0);
    expect(postedRender.length).toBe(1);
    const stopFlag = craftSlipstreamFlag.apply?.(fakeApp);
    await Promise.resolve();
    stopFlag?.();
    stopCfg?.();
    for (const p of transferredPorts) {
      p.close();
    }
  });

  it('hardens wrapSlipstreamAbsS, NaN rollRad, own-prop bridge guards, 5 Clean View + mobile CSS, ref-counted style, and visibilitychange rAF pause', async () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const C = spec.circumferenceM;

    // Overflow-safe wrapSlipstreamAbsS and non-finite rollRad guard.
    const wrapped = wrapSlipstreamAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 50 }, C);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(C);
    expect(wrapSlipstreamAbsS([] as never, C)).toBe(0);

    const nanRollSample = buildCraftSlipstreamSample(
      spec,
      { ts0: 1e305, s: 10, u: 0, h: 60 },
      {
        tier: 'ship',
        mounted: true,
        speedMps: 300,
        velS: 300,
        velU: 0,
        velH: 0,
        altAglM: 40,
        energy: 1,
        boostActive: true,
        overWater: false,
        grounded: false,
        airDensity: 1,
        effectiveG: 1,
        rollRad: Number.NaN,
        reducedMotion: false,
      },
    );
    expect(nanRollSample.nodes.length).toBeGreaterThan(0);
    for (const n of nanRollSample.nodes) {
      expect(Number.isFinite(n.rollRad)).toBe(true);
      expect(n.rollRad).toBe(0);
    }
    expect(
      buildCraftSlipstreamSample([] as never, { ts0: 0, s: 0, u: 0, h: 0 }, null).nodes.length,
    ).toBe(0);

    // Prototype-inherited fields rejected by sanitize + port guard.
    expect(
      sanitizeSlipstreamNodeItem(Object.create({ pos: { ts0: 0, s: 0, u: 0, h: 10 }, widthM: 5 })),
    ).toBeNull();
    expect(sanitizeSlipstreamCraft(Object.create({ tier: 'ship', speedMps: 100 })).tier).toBe(
      'none',
    );
    expect(
      isCraftSlipstreamPortMessage(
        Object.create({ __arcwardCraftSlipstreamPort: true, port: { addEventListener: () => {} } }),
      ),
    ).toBe(false);
    expect(MAX_CRAFT_SLIPSTREAM_RING_KEY_CHARS).toBe(256);

    // CSS exports all 5 Clean View selectors + mobile 36px touch targets before forced-colors, zero !important.
    expect(CRAFT_SLIPSTREAM_CSS).toContain('html.aw-clean .aw-cs-hud');
    expect(CRAFT_SLIPSTREAM_CSS).toContain('body.aw-clean .aw-cs-hud');
    expect(CRAFT_SLIPSTREAM_CSS).toContain('.aw-clean .aw-cs-hud');
    expect(CRAFT_SLIPSTREAM_CSS).toContain('.aw-ui.aw-clean .aw-cs-hud');
    expect(CRAFT_SLIPSTREAM_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-cs-hud');
    expect(CRAFT_SLIPSTREAM_CSS).toContain('100dvw');
    expect(CRAFT_SLIPSTREAM_CSS).toContain('min-height: 36px');
    expect(CRAFT_SLIPSTREAM_CSS).not.toContain('!important');
    expect(CRAFT_SLIPSTREAM_CSS.indexOf('max-width: 680px')).toBeLessThan(
      CRAFT_SLIPSTREAM_CSS.indexOf('forced-colors: active'),
    );

    // Visibility-aware rAF pause/resume + WeakMap ref-counted style removal.
    let docHidden = false;
    let styleRemoveCount = 0;
    let rafCount = 0;
    let cancelCount = 0;
    const visListeners = new Set<() => void>();
    const styleEl = {
      id: '',
      textContent: '',
      remove() {
        styleRemoveCount += 1;
      },
    };
    let styleMounted = false;
    const makeSimpleEl = () => {
      const attrs = new Map<string, string>();
      return {
        className: '',
        textContent: '',
        type: '',
        dataset: {} as Record<string, string>,
        setAttribute: (k: string, v: string) => {
          attrs.set(k, v);
        },
        getAttribute: (k: string) => attrs.get(k) ?? null,
        appendChild: (c: unknown) => c,
        addEventListener: () => {},
        removeEventListener: () => {},
        remove: () => {},
      };
    };
    const docVis = {
      head: {
        appendChild: (el: unknown) => {
          if (el === styleEl) styleMounted = true;
          return el;
        },
      },
      body: { classList: { contains: () => false }, appendChild: (el: unknown) => el },
      documentElement: { classList: { contains: () => false }, appendChild: (el: unknown) => el },
      getElementById: (id: string) =>
        id === 'aw-craft-slipstream-styles' && styleMounted && styleRemoveCount === 0
          ? styleEl
          : null,
      createElement: (tag: string) => (tag === 'style' ? styleEl : makeSimpleEl()),
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') visListeners.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') visListeners.delete(fn);
      },
    };
    Object.defineProperty(docVis, 'hidden', { get: () => docHidden, configurable: true });
    const winVis = {
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: () => {
        rafCount += 1;
        return rafCount;
      },
      cancelAnimationFrame: () => {
        cancelCount += 1;
      },
    } as unknown as Window;
    const fakeApp = {
      spec,
      readCurrentView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 45 }, look: [0, 0], timeS: 0 }),
      onRingChange: () => () => {},
    } as unknown as App;

    const c1 = attachCraftSlipstream(fakeApp, { doc: docVis as unknown as Document, win: winVis });
    const c2 = attachCraftSlipstream(fakeApp, { doc: docVis as unknown as Document, win: winVis });
    expect(rafCount).toBe(2);

    // Hiding tab cancels active rAFs; showing resumes them.
    docHidden = true;
    for (const fn of visListeners) fn();
    expect(cancelCount).toBe(2);

    docHidden = false;
    for (const fn of visListeners) fn();
    expect(rafCount).toBe(4);

    // Stopping first controller keeps shared <style> alive; stopping second removes it.
    c1.stop();
    expect(styleRemoveCount).toBe(0);
    c2.stop();
    expect(styleRemoveCount).toBe(1);
    expect(visListeners.size).toBe(0);
  });
});
