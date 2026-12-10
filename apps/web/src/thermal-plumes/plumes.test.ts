import { type Feature, fromAbsS, type WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import thermalPlumesFlag from '../flags/thermal-plumes.ts';
import {
  attachThermalPlumes,
  shouldIgnoreThermalPlumesKeyEvent,
  THERMAL_PLUMES_HOTKEY_CODE,
  THERMAL_PLUMES_HUD_CSS,
} from './boot.ts';
import {
  attachThermalPlumesRenderBridge,
  createThermalPlumesSender,
  isThermalPlumesPortMessage,
  MAX_THERMAL_PLUMES_RING_KEY_CHARS,
  sanitizeThermalPlumeItem,
  sanitizeThermalPlumeItems,
  THERMAL_PLUMES_MAX_BRIDGE_ITEMS,
  type ThermalPlumesSender,
} from './render-bridge.ts';
import { safeThermalPlumeDeltaS, sampleNearbyThermalPlumes } from './sampler.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('thermal-plumes sampler, render-bridge, and HUD (#5106)', () => {
  it('samples deterministic sorted spire/waterfall plumes across the s = 0 seam and detects updraft core', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const C = spec.circumferenceM;

    const features: Feature[] = [
      {
        id: 1,
        kind: 'peak',
        pos: fromAbsS(240, C, 0, 20),
        score: 0.96,
        sizeM: 60,
        nameSeed: 101,
      },
      {
        id: 2,
        kind: 'waterfall',
        pos: fromAbsS(10, C, 0, 10),
        score: 0.9,
        sizeM: 45,
        nameSeed: 202,
      },
    ];

    // View at C - 8 is 18 m across the s = 0 seam from waterfall:2 and ~248 m from peak:1.
    const viewPos = fromAbsS(C - 8, C, 0, 30);
    const sampleA = sampleNearbyThermalPlumes(spec, null, viewPos, 3500, features);
    const sampleB = sampleNearbyThermalPlumes(spec, null, viewPos, 3500, features);
    expect(sampleA).toEqual(sampleB);
    expect(sampleA.plumes.length).toBeGreaterThanOrEqual(2);
    expect(sampleA.nearestKind).toBe('waterfall');
    expect(sampleA.insideId).toMatch(/^waterfall:/);
    expect(sampleA.insideLiftMps).toBeGreaterThan(0);

    // Vacuum ring returns empty sample cleanly.
    const vacuumSpec = { ...spec, atmosphere: { ...spec.atmosphere, density: 0 } };
    const vacSample = sampleNearbyThermalPlumes(vacuumSpec, null, viewPos, 3500, features);
    expect(vacSample.plumes.length).toBe(0);
  });

  it('sanitizes payloads, guards malformed ports/passes, and delivers async MessageChannel updates', async () => {
    expect(sanitizeThermalPlumeItem(null)).toBeNull();
    expect(sanitizeThermalPlumeItem([{ pos: { ts0: 0, s: 0, u: 0, h: 0 } }])).toBeNull();
    expect(sanitizeThermalPlumeItem({ pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } })).toBeNull();
    expect(
      sanitizeThermalPlumeItems(
        Array.from({ length: 20 }, (_, i) => ({
          pos: { ts0: 0, s: i * 40, u: 0, h: 10 },
          radiusM: 25,
          heightM: 140,
          peakLiftMps: 4,
          kind: 'spire',
        })),
      ).length,
    ).toBe(THERMAL_PLUMES_MAX_BRIDGE_ITEMS);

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
      const setPlumes = vi.fn();
      const setActive = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const hooks = attachThermalPlumesRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
      );
      hooks.onPasses?.(null as never, spec);
      hooks.onPasses?.(
        [
          {
            name: 'thermal-plumes',
            order: 338,
            init: async () => {},
            setRing: () => {},
            encode: () => {},
            destroy: () => {},
            setPlumes,
            setActive,
            setReducedMotion,
          } as never,
        ],
        spec,
      );

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: [{ __arcwardThermalPlumesPort: true, port: ch.port2 }] } as MessageEvent);
        fn({
          data: { __arcwardThermalPlumesPort: true, port: { invalid: true } },
        } as MessageEvent);
        fn({ data: { __arcwardThermalPlumesPort: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createThermalPlumesSender(ch.port1);
      sender.setReducedMotion(true);
      await vi.waitFor(
        () => {
          expect(setReducedMotion).toHaveBeenCalledWith(true);
        },
        { interval: 5 },
      );

      sender.send(
        ringKey(spec),
        [
          {
            pos: { ts0: 0, s: 12, u: 4, h: 40 },
            radiusM: 42,
            heightM: 280,
            peakLiftMps: 3.8,
            kind: 'spire',
            phaseOffset: 0.25,
          },
        ],
        { active: true },
      );
      await vi.waitFor(
        () => {
          expect(setPlumes).toHaveBeenLastCalledWith(
            expect.arrayContaining([expect.objectContaining({ kind: 'spire', peakLiftMps: 3.8 })]),
          );
          expect(setActive).toHaveBeenLastCalledWith(true);
        },
        { interval: 5 },
      );

      // Mismatched departing ringKey must not overwrite active ring batch.
      sender.send(
        'departing-ring',
        [
          {
            pos: { ts0: 0, s: 1, u: 0, h: 10 },
            radiusM: 20,
            heightM: 120,
            peakLiftMps: 1.5,
            kind: 'cascade',
          },
        ],
        { active: true },
      );

      sender.clear(ringKey(spec));
      await vi.waitFor(
        () => {
          expect(setActive).toHaveBeenLastCalledWith(false);
        },
        { interval: 5 },
      );

      sender.close();
      expect(setPlumes).toHaveBeenCalled();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('enforces #5106 Shift+S guards, Clean View, modal isolation, host keydown boundary, and stop() teardown', async () => {
    const baseEv = {
      code: THERMAL_PLUMES_HOTKEY_CODE,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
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
    expect(shouldIgnoreThermalPlumesKeyEvent(baseEv, cleanDoc)).toBe(true);

    const awUiCleanDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreThermalPlumesKeyEvent(baseEv, awUiCleanDoc)).toBe(true);

    const modalDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === '[aria-modal="true"]:not([hidden])' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreThermalPlumesKeyEvent(baseEv, modalDoc)).toBe(true);

    const dialogOpenDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === 'dialog[open]' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreThermalPlumesKeyEvent(baseEv, dialogOpenDoc)).toBe(true);

    const activeEditableDoc = {
      activeElement: { tagName: 'TEXTAREA', isContentEditable: false },
      documentElement: { classList: { contains: () => false } },
      querySelector: () => null,
    } as unknown as Document;
    expect(shouldIgnoreThermalPlumesKeyEvent(baseEv, activeEditableDoc)).toBe(true);

    const throwingQsDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      querySelector: () => {
        throw new Error('stub querySelector error');
      },
    } as unknown as Document;
    expect(shouldIgnoreThermalPlumesKeyEvent(baseEv, throwingQsDoc)).toBe(false);
    expect(
      shouldIgnoreThermalPlumesKeyEvent(
        {
          ...baseEv,
          target: { tagName: 'INPUT', isContentEditable: false },
        } as unknown as KeyboardEvent,
        throwingQsDoc,
      ),
    ).toBe(true);

    const stubDoc = {
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreThermalPlumesKeyEvent(baseEv, stubDoc)).toBe(false);
    expect(
      shouldIgnoreThermalPlumesKeyEvent({ ...baseEv, shiftKey: false } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreThermalPlumesKeyEvent({ ...baseEv, isComposing: true } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreThermalPlumesKeyEvent({ ...baseEv, keyCode: 229 } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreThermalPlumesKeyEvent(
        {
          ...baseEv,
          composedPath: () => [{ tagName: 'INPUT', isContentEditable: false }],
        } as unknown as KeyboardEvent,
        stubDoc,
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
        id === 'aw-thermal-plumes-styles' && !styleRemoved && injectedStyleText ? styleEl : null,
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
    const fakeSender: ThermalPlumesSender = {
      send: (_k, _p, o) => activeSends.push(Boolean(o?.active)),
      setReducedMotion: () => {},
      clear: () => clearCalls.push(1),
      close: () => {
        closeCount += 1;
      },
    };
    const { spec } = ringSpecFromName('amber-hollow', {});
    const fakeApp = {
      spec,
      readCurrentView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 45 }, look: [0, 0] }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachThermalPlumes(fakeApp, {
      doc: fakeDoc,
      win: fakeWin,
      renderSender: fakeSender,
      featuresOverride: [],
    });
    const dispatchWinKey = (ev: KeyboardEvent) => {
      winKeydown?.(ev);
    };
    expect(injectedStyleText).toContain('body:has(.aw-ui.aw-clean) .aw-tp-hud');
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
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        stopPropagation: () => {
          spaceStopped = true;
        },
        preventDefault: () => {},
      } as unknown as KeyboardEvent);
    }
    expect(spaceStopped).toBe(true);

    let escStopped = false;
    for (const fn of hostKeyListeners) {
      fn({
        code: 'Escape',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        stopPropagation: () => {
          escStopped = true;
        },
        preventDefault: () => {},
      } as unknown as KeyboardEvent);
    }
    expect(escStopped).toBe(false);

    // .aw-ui.aw-clean suppresses Shift+S cleanly.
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

    // Post-stop idempotency and no-op safety.
    ctrl.stop();
    ctrl.setVisible(true);
    ctrl.toggleVisible();
    expect(ctrl.visible).toBe(false);
    expect(clearCalls.length).toBe(1);

    expect(thermalPlumesFlag.name).toBe('thermal-plumes');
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
    const stopCfg = thermalPlumesFlag.configure?.(cfg as never);
    cfg.workers('sim', 0);
    cfg.workers('render', 0);
    expect(postedSim.length).toBe(0);
    expect(postedRender.length).toBe(1);
    const stopFlag = thermalPlumesFlag.apply?.(fakeApp);
    await Promise.resolve();
    stopFlag?.();
    stopCfg?.();
    for (const p of transferredPorts) {
      p.close();
    }
  });

  it('hardens extreme ts0 = 1e305 deltaS, prototype pollution, CSS/ref-counted styles, and visibilitychange rAF', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const C = spec.circumferenceM;

    // Extreme ts0 = 1e305 stays finite and bounded within (-C/2, C/2], with -0 normalized.
    const dsExtreme = safeThermalPlumeDeltaS(
      { ts0: 1e305, s: 12, u: 0, h: 10 },
      { ts0: 0, s: 20, u: 0, h: 10 },
      C,
    );
    expect(Number.isFinite(dsExtreme)).toBe(true);
    expect(Math.abs(dsExtreme)).toBeLessThanOrEqual(C * 0.5);
    const dsSame = safeThermalPlumeDeltaS(
      { ts0: 1e305, s: -0, u: 0, h: 10 },
      { ts0: 1e305, s: 0, u: 0, h: 10 },
      C,
    );
    expect(Object.is(dsSame, 0)).toBe(true);
    expect(
      sampleNearbyThermalPlumes([] as never, null, { ts0: 0, s: 0, u: 0, h: 0 }).plumes,
    ).toEqual([]);

    // Reject prototype-inherited payload, pos, and port fields, and enforce ringKey cap.
    const inheritedPos = Object.create({ ts0: 0, s: 10, u: 0, h: 10 });
    expect(sanitizeThermalPlumeItem({ pos: inheritedPos })).toBeNull();
    const inheritedItem = Object.create({
      pos: { ts0: 0, s: 10, u: 0, h: 10 },
      kind: 'waterfall',
    });
    expect(sanitizeThermalPlumeItem(inheritedItem)).toBeNull();
    const inheritedPortMsg = Object.create({
      __arcwardThermalPlumesPort: true,
      port: { addEventListener: () => {} },
    });
    expect(isThermalPlumesPortMessage(inheritedPortMsg)).toBe(false);

    const posted: unknown[] = [];
    const sender = createThermalPlumesSender({
      postMessage: (m: unknown) => posted.push(m),
      close: () => {},
    } as unknown as MessagePort);
    sender.send('z'.repeat(MAX_THERMAL_PLUMES_RING_KEY_CHARS + 1), []);
    expect(posted.length).toBe(0);
    sender.close();

    // CSS contracts: complete 5-selector Clean View, box-sizing, mobile clamp, forced-colors.
    expect(THERMAL_PLUMES_HUD_CSS).toContain('box-sizing: border-box');
    expect(THERMAL_PLUMES_HUD_CSS).toContain('html[data-aw-clean] .aw-tp-hud');
    expect(THERMAL_PLUMES_HUD_CSS).toContain('.aw-clean .aw-tp-hud');
    expect(THERMAL_PLUMES_HUD_CSS).toContain('@media (max-width: 600px)');
    expect(THERMAL_PLUMES_HUD_CSS).toContain('min-height: 36px');
    expect(THERMAL_PLUMES_HUD_CSS).toContain('forced-color-adjust: auto');
    expect(THERMAL_PLUMES_HUD_CSS).not.toContain('!important');

    // Deep composedPath editable target check.
    expect(
      shouldIgnoreThermalPlumesKeyEvent(
        {
          code: THERMAL_PLUMES_HOTKEY_CODE,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: false,
          keyCode: 83,
          target: { tagName: 'DIV' },
          composedPath: () => [{ tagName: 'SPAN' }, { tagName: 'INPUT', isContentEditable: false }],
        } as unknown as KeyboardEvent,
        {
          documentElement: { classList: { contains: () => false } },
          querySelector: () => null,
        } as unknown as Document,
      ),
    ).toBe(true);

    // Multi-instance WeakMap ref-counted style + visibilitychange rAF pause/resume.
    let styleRemoveCount = 0;
    let styleMounted = false;
    const styleEl = {
      id: '',
      textContent: '',
      remove() {
        styleRemoveCount += 1;
        styleMounted = false;
      },
    };
    const visListeners = new Set<() => void>();
    let visState: DocumentVisibilityState = 'visible';
    let nextRafId = 1;
    const activeRafs = new Set<number>();
    const makeNode = (tag: string) => ({
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      type: '',
      dataset: {} as Record<string, string>,
      setAttribute: () => {},
      appendChild: (c: unknown) => c,
      addEventListener: () => {},
      removeEventListener: () => {},
      remove: () => {},
    });
    const fakeDoc = {
      get visibilityState() {
        return visState;
      },
      head: {
        appendChild: () => {
          styleMounted = true;
        },
      },
      body: { appendChild: () => {} },
      documentElement: { classList: { contains: () => false } },
      getElementById: (id: string) =>
        id === 'aw-thermal-plumes-styles' && styleMounted ? styleEl : null,
      createElement: (tag: string) => (tag === 'style' ? styleEl : makeNode(tag)),
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') visListeners.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') visListeners.delete(fn);
      },
      querySelector: () => null,
    } as unknown as Document;
    const fakeWin = {
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: () => {
        const id = nextRafId++;
        activeRafs.add(id);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        activeRafs.delete(id);
      },
    } as unknown as Window;
    const fakeApp = {
      spec,
      readCurrentView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 45 }, look: [0, 0] }),
      onRingChange: () => () => {},
    } as unknown as App;

    const c1 = attachThermalPlumes(fakeApp, {
      doc: fakeDoc,
      win: fakeWin,
      featuresOverride: [],
    });
    const c2 = attachThermalPlumes(fakeApp, {
      doc: fakeDoc,
      win: fakeWin,
      featuresOverride: [],
    });
    // Both controllers coalesce onto the single per-window shared rAF loop.
    expect(activeRafs.size).toBe(1);

    // Tab hidden pauses shared rAF; visible resumes shared rAF.
    visState = 'hidden';
    for (const fn of [...visListeners]) fn();
    expect(activeRafs.size).toBe(0);
    visState = 'visible';
    for (const fn of [...visListeners]) fn();
    expect(activeRafs.size).toBe(1);

    // First stop keeps shared <style>; second stop removes it.
    c1.stop();
    expect(styleRemoveCount).toBe(0);
    expect(styleMounted).toBe(true);
    c2.stop();
    expect(styleRemoveCount).toBe(1);
    expect(styleMounted).toBe(false);
    expect(visListeners.size).toBe(0);
  });
});
