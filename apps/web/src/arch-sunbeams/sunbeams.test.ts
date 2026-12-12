import { fromAbsS, type WorkerScope } from '@arcward/core';
import { dayLengthS } from '@arcward/light';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import archSunbeamsFlag from '../flags/arch-sunbeams.ts';
import {
  ARCH_SUNBEAMS_HOTKEY_CODE,
  attachArchSunbeams,
  shouldIgnoreArchSunbeamsKeyEvent,
} from './boot.ts';
import { computeArchSunbeamShafts } from './rays.ts';
import {
  ARCH_SUNBEAMS_MAX_BRIDGE_ITEMS,
  type ArchSunbeamsSender,
  attachArchSunbeamsRenderBridge,
  createArchSunbeamsSender,
  sanitizeSunbeamLighting,
  sanitizeSunbeamShaftItem,
  sanitizeSunbeamShaftItems,
} from './render-bridge.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('arch-sunbeams rays, render-bridge, and HUD (#5106)', () => {
  it('computes deterministic shafts across extreme ts0 and respects vacuum/NaN guards', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const C = spec.circumferenceM;

    const pos = fromAbsS(400, C, 120, 45);
    const litTimeS = dayLengthS(spec) * 0.45;
    const a = computeArchSunbeamShafts(spec, pos, litTimeS, false);
    const b = computeArchSunbeamShafts(spec, pos, litTimeS, false);
    expect(a).toEqual(b);
    expect(a.lighting.penumbraFactor).toBeGreaterThan(0);
    expect(a.rayCount).toBeGreaterThan(0);

    // Extreme ts0 = 1e308 wraps cleanly with finite sunDirLocal and zero -0.
    const extreme = computeArchSunbeamShafts(spec, { ts0: 1e308, s: 20, u: 0, h: 45 }, 10, false);
    expect(Number.isFinite(extreme.lighting.skyLight)).toBe(true);
    expect(Object.is(extreme.lighting.penumbraFactor, -0)).toBe(false);

    // Vacuum ring emits zero sunbeam shafts cleanly.
    const vacSpec = { ...spec, atmosphere: { ...spec.atmosphere, density: 0 } };
    expect(computeArchSunbeamShafts(vacSpec, pos, 5, false).shafts.length).toBe(0);
    expect(
      computeArchSunbeamShafts(spec, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, 0, false).rayCount,
    ).toBe(0);
  });

  it('sanitizes payloads, guards malformed ports/passes, and delivers async MessageChannel updates', async () => {
    expect(sanitizeSunbeamShaftItem(null)).toBeNull();
    expect(sanitizeSunbeamShaftItem([{ pos: { ts0: 0, s: 0, u: 0, h: 0 } }])).toBeNull();
    expect(sanitizeSunbeamShaftItem({ pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } })).toBeNull();
    expect(sanitizeSunbeamLighting(null).penumbraFactor).toBe(0.5);
    expect(
      sanitizeSunbeamShaftItems(
        Array.from({ length: 24 }, (_, i) => ({
          pos: { ts0: 0, s: i * 100, u: 0, h: 0 },
          radiusM: 40,
          lengthM: 700,
          intensity: 0.8,
          palette: 'amber-gold',
        })),
      ).length,
    ).toBe(ARCH_SUNBEAMS_MAX_BRIDGE_ITEMS);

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
      const setShafts = vi.fn();
      const setLighting = vi.fn();
      const setActive = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const hooks = attachArchSunbeamsRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
      );
      hooks.onPasses?.(null as never, spec);
      hooks.onPasses?.(
        [
          {
            name: 'arch-sunbeams',
            order: 342,
            init: async () => {},
            setRing: () => {},
            encode: () => {},
            destroy: () => {},
            setShafts,
            setLighting,
            setActive,
            setReducedMotion,
          } as never,
        ],
        spec,
      );

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: [{ __arcwardArchSunbeamsPort: true, port: ch.port2 }] } as MessageEvent);
        fn({
          data: { __arcwardArchSunbeamsPort: true, port: { invalid: true } },
        } as MessageEvent);
        fn({ data: { __arcwardArchSunbeamsPort: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createArchSunbeamsSender(ch.port1);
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
            pos: { ts0: 0, s: 120, u: 0, h: 10 },
            radiusM: 40,
            lengthM: 600,
            intensity: 0.9,
            palette: 'amber-gold',
          },
        ],
        { skyLight: 0.5, sunVisible: true, sunDirLocal: [0.2, 0.1, 0.95], penumbraFactor: 0.9 },
      );
      await vi.waitFor(
        () => {
          expect(setShafts).toHaveBeenLastCalledWith(
            expect.arrayContaining([expect.objectContaining({ radiusM: 40, lengthM: 600 })]),
          );
        },
        { interval: 5 },
      );

      sender.clear(ringKey(spec));
      await vi.waitFor(
        () => {
          expect(setActive).toHaveBeenLastCalledWith(false);
        },
        { interval: 5 },
      );

      sender.close();
      expect(setShafts).toHaveBeenCalled();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('enforces #5106 Alt+Shift+B guards, Clean View, host keydown boundary, post-stop safety, and <style> teardown', async () => {
    const baseEv = {
      code: ARCH_SUNBEAMS_HOTKEY_CODE,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 66,
      target: null,
    } as unknown as KeyboardEvent;

    const cleanDoc = {
      documentElement: { classList: { contains: (cls: string) => cls === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(shouldIgnoreArchSunbeamsKeyEvent(baseEv, cleanDoc)).toBe(true);

    const awUiCleanDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreArchSunbeamsKeyEvent(baseEv, awUiCleanDoc)).toBe(true);

    const modalDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === '[aria-modal="true"]:not([hidden])' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreArchSunbeamsKeyEvent(baseEv, modalDoc)).toBe(true);

    const stubDoc = {
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreArchSunbeamsKeyEvent(baseEv, stubDoc)).toBe(false);
    expect(
      shouldIgnoreArchSunbeamsKeyEvent({ ...baseEv, altKey: false } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreArchSunbeamsKeyEvent({ ...baseEv, shiftKey: false } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreArchSunbeamsKeyEvent({ ...baseEv, isComposing: true } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreArchSunbeamsKeyEvent({ ...baseEv, keyCode: 229 } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreArchSunbeamsKeyEvent(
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
      shouldIgnoreArchSunbeamsKeyEvent(
        {
          ...baseEv,
          target: { tagName: 'INPUT', isContentEditable: false },
        } as unknown as KeyboardEvent,
        throwingQueryDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreArchSunbeamsKeyEvent(baseEv, {
        documentElement: { classList: { contains: () => false } },
        querySelector: (sel: string) => (sel === 'dialog[open]' ? {} : null),
      } as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreArchSunbeamsKeyEvent(baseEv, {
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
        id === 'aw-arch-sunbeams-styles' && !styleRemoved && injectedStyleText ? styleEl : null,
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
    const fakeSender: ArchSunbeamsSender = {
      send: (_k, _s, _l, o) => activeSends.push(Boolean(o?.active)),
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

    const ctrl = attachArchSunbeams(fakeApp, {
      doc: fakeDoc,
      win: fakeWin,
      renderSender: fakeSender,
    });
    const dispatchWinKey = (ev: KeyboardEvent) => {
      winKeydown?.(ev);
    };
    expect(injectedStyleText).toContain('body:has(.aw-ui.aw-clean) .aw-sb-hud');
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

    // Focused HUD host isolates Space keydown from bubbling while preserving Escape and KeyH.
    const hostEl = createdEls[0];
    const hostKeyListeners = [...(hostEl?.listeners.get('keydown') ?? [])] as Array<
      (e: KeyboardEvent) => void
    >;
    let spaceStopped = false;
    let escapeStopped = false;
    let keyHStopped = false;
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
          keyHStopped = true;
        },
        preventDefault: () => {},
      } as unknown as KeyboardEvent);
    }
    expect(spaceStopped).toBe(true);
    expect(escapeStopped).toBe(false);
    expect(keyHStopped).toBe(false);

    // .aw-ui.aw-clean suppresses Alt+Shift+B cleanly.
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

    expect(archSunbeamsFlag.name).toBe('arch-sunbeams');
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
    const stopCfg = archSunbeamsFlag.configure?.(cfg as never);
    cfg.workers('sim', 0);
    cfg.workers('render', 0);
    expect(postedSim.length).toBe(0);
    expect(postedRender.length).toBe(1);
    const stopFlag = archSunbeamsFlag.apply?.(fakeApp);
    await Promise.resolve();
    stopFlag?.();
    stopCfg?.();
    for (const p of transferredPorts) {
      p.close();
    }
  });

  it('hardens extreme ts0/s wrapping, prototype payloads, 5-selector Clean View, mobile/forced-colors CSS & visibilitychange rAF', async () => {
    const { wrapArchSunbeamsAbsS } = await import('./rays.ts');
    const {
      isArchSunbeamsPortMessage,
      MAX_ARCH_SUNBEAMS_RING_KEY_CHARS,
      sanitizeSunbeamLighting,
      sanitizeSunbeamShaftItem,
    } = await import('./render-bridge.ts');
    const { ARCH_SUNBEAMS_HUD_CSS } = await import('./boot.ts');

    const { spec } = ringSpecFromName('amber-hollow', {});
    const wrappedHuge = wrapArchSunbeamsAbsS(
      { ts0: 1e305, s: 1e308, u: 0, h: 45 },
      spec.circumferenceM,
    );
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(spec.circumferenceM);

    // Prototype-inherited shaft, lighting & port handoff objects are rejected/defaulted cleanly.
    expect(
      sanitizeSunbeamShaftItem(Object.create({ pos: { ts0: 0, s: 0, u: 0, h: 10 } })),
    ).toBeNull();
    const inheritedLighting = sanitizeSunbeamLighting(
      Object.create({ skyLight: 0.99, sunVisible: false, penumbraFactor: 1.4 }),
    );
    expect(inheritedLighting.skyLight).toBe(0.5);
    expect(inheritedLighting.sunVisible).toBe(true);

    const ch = new MessageChannel();
    try {
      expect(
        isArchSunbeamsPortMessage(
          Object.create({ __arcwardArchSunbeamsPort: true, port: ch.port2 }),
        ),
      ).toBe(false);
      expect(isArchSunbeamsPortMessage({ __arcwardArchSunbeamsPort: true, port: [] })).toBe(false);

      const posted: unknown[] = [];
      const sender = createArchSunbeamsSender({
        postMessage: (m: unknown) => posted.push(m),
        close: () => {},
      } as unknown as MessagePort);
      sender.send('r'.repeat(MAX_ARCH_SUNBEAMS_RING_KEY_CHARS + 1), [], inheritedLighting);
      expect(posted).toHaveLength(0);
    } finally {
      ch.port1.close();
      ch.port2.close();
    }

    // Complete 5-selector Clean View, mobile clamp, touch target & forced-color-adjust CSS invariants.
    expect(ARCH_SUNBEAMS_HUD_CSS).toContain('.aw-clean .aw-sb-hud');
    expect(ARCH_SUNBEAMS_HUD_CSS).toContain('[data-aw-clean] .aw-sb-hud');
    expect(ARCH_SUNBEAMS_HUD_CSS).toContain('.aw-photo-mode .aw-sb-hud');
    expect(ARCH_SUNBEAMS_HUD_CSS).toContain('[data-aw-photo-mode] .aw-sb-hud');
    expect(ARCH_SUNBEAMS_HUD_CSS).toContain('.aw-hud-hidden .aw-sb-hud');
    expect(ARCH_SUNBEAMS_HUD_CSS).toContain('@media (max-width: 600px)');
    expect(ARCH_SUNBEAMS_HUD_CSS).toContain('min-height: 36px');
    expect(ARCH_SUNBEAMS_HUD_CSS).toContain('forced-color-adjust: auto');
    expect(ARCH_SUNBEAMS_HUD_CSS).not.toContain('!important');

    // Deep composedPath editable target & data-aw-photo-mode suppress Alt+Shift+B.
    expect(
      shouldIgnoreArchSunbeamsKeyEvent(
        {
          code: 'KeyB',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: false,
          composedPath: () => [
            { tagName: 'DIV', isContentEditable: false },
            { tagName: 'INPUT', type: 'text', isContentEditable: false },
          ],
          target: null,
        } as unknown as KeyboardEvent,
        { documentElement: { classList: { contains: () => false } } } as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreArchSunbeamsKeyEvent(
        {
          code: 'KeyB',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: false,
          target: null,
        } as unknown as KeyboardEvent,
        {
          body: { hasAttribute: (name: string) => name === 'data-aw-photo-mode' },
        } as unknown as Document,
      ),
    ).toBe(true);
  });
});
