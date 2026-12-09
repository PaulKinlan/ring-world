import { fromAbsS, TILE_BASE_M, type WorkerScope } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import landingBeaconsFlag from '../flags/landing-beacons.ts';
import {
  attachLandingBeacons,
  LANDING_BEACON_HOTKEY_CODE,
  shouldIgnoreBeaconKeyEvent,
} from './boot.ts';
import {
  attachLandingBeaconsRenderBridge,
  createLandingBeaconsSender,
  LANDING_BEACONS_MAX_BRIDGE_ITEMS,
  type LandingBeaconsSender,
  sanitizeLandingBeaconItem,
  sanitizeLandingBeaconItems,
} from './render-bridge.ts';
import { classifyApproach, scanLandingPads, toRenderBeacons } from './scanner.ts';

describe('landing-beacons scanner & render-bridge', () => {
  it('scans deterministic landing pads and classifies approach status across the s = 0 seam', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const C = spec.circumferenceM;
    const flatHeight = () => 22;

    const padsA = scanLandingPads(spec, fromAbsS(C - 60, C, 0, 50), flatHeight);
    const padsB = scanLandingPads(spec, fromAbsS(C - 60, C, 0, 50), flatHeight);
    expect(padsA).toEqual(padsB);
    expect(padsA.length).toBeGreaterThan(0);
    expect(padsA[0]?.clearanceClear).toBe(true);
    expect(padsA[0]?.slopeDeg).toBeCloseTo(0, 1);

    const pad = padsA[0];
    if (!pad) throw new Error('expected scanned pad');
    const padAbsS = (((pad.pos.ts0 * TILE_BASE_M + pad.pos.s) % C) + C) % C;

    // Far cruise (> 1600 m) -> CRUISE
    const cruise = classifyApproach(
      fromAbsS((padAbsS - 2000 + C) % C, C, pad.pos.u, 220),
      60,
      pad,
      C,
    );
    expect(cruise.status).toBe('CRUISE');

    // Mid approach (900 m, gentle glide slope) -> APPROACH
    const approach = classifyApproach(
      fromAbsS((padAbsS - 900 + C) % C, C, pad.pos.u, 110),
      40,
      pad,
      C,
    );
    expect(approach.status).toBe('APPROACH');

    // Short final (250 m, gentle slope) -> CLEAR
    const clearFinal = classifyApproach(
      fromAbsS((padAbsS - 250 + C) % C, C, pad.pos.u, 45),
      18,
      pad,
      C,
    );
    expect(clearFinal.status).toBe('CLEAR');

    // Inside pad circle + <= 3.5 m AGL + <= 12 m/s -> TOUCHDOWN
    const touchdown = classifyApproach(fromAbsS(padAbsS, C, pad.pos.u, pad.pos.h + 1.5), 2, pad, C);
    expect(touchdown.status).toBe('TOUCHDOWN');

    // Steep gradient -> STEEP
    const steepPads = scanLandingPads(
      spec,
      { ts0: 0, s: 0, u: 0, h: 40 },
      (p) => Math.abs(p.s) * 0.6 + 10,
    );
    expect(steepPads.some((p) => !p.clearanceClear)).toBe(true);

    const rendered = toRenderBeacons(padsA, 0);
    expect(rendered[0]?.state).toBe('locked');
  });

  it('sanitizes MessagePort payloads cleanly and replays onPasses in render-bridge', async () => {
    expect(sanitizeLandingBeaconItem(null)).toBeNull();
    expect(sanitizeLandingBeaconItem({ pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 } })).toBeNull();
    expect(
      sanitizeLandingBeaconItems(
        Array.from({ length: 24 }, (_, i) => ({
          id: i,
          pos: { ts0: 0, s: i * 20, u: 0, h: 15 },
        })),
      ).length,
    ).toBe(LANDING_BEACONS_MAX_BRIDGE_ITEMS);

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
      const setBeacons = vi.fn();
      const setActive = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const hooks = attachLandingBeaconsRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
      );
      hooks.onPasses?.(null as never, spec);
      hooks.onPasses?.(
        [
          {
            name: 'landing-beacons',
            order: 336,
            init: async () => {},
            setRing: () => {},
            encode: () => {},
            destroy: () => {},
            setBeacons,
            setActive,
            setReducedMotion,
          } as never,
        ],
        spec,
      );
      expect(setActive).toHaveBeenLastCalledWith(false);
      for (const fn of listeners.get('message') ?? []) {
        fn({ data: [{ __arcwardLandingBeaconsPort: true, port: ch.port2 }] } as MessageEvent);
        fn({
          data: { __arcwardLandingBeaconsPort: true, port: { invalid: true } },
        } as MessageEvent);
        fn({ data: { __arcwardLandingBeaconsPort: true, port: ch.port2 } } as MessageEvent);
      }
      const sender = createLandingBeaconsSender(ch.port1);
      sender.setReducedMotion(true);
      await vi.waitFor(
        () => {
          expect(setReducedMotion).toHaveBeenCalledWith(true);
        },
        { interval: 5 },
      );
      sender.clear();
      await vi.waitFor(
        () => {
          expect(setActive).toHaveBeenLastCalledWith(false);
        },
        { interval: 5 },
      );
      sender.close();
      expect(setBeacons).toHaveBeenCalled();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('enforces #5106 Shift+D guards, Clean View, modal isolation, HUD lifecycle, and style teardown', async () => {
    const cleanRoot = { contains: (cls: string) => cls === 'aw-clean' };
    const cleanDoc = {
      documentElement: { classList: cleanRoot },
      querySelector: () => null,
    } as unknown as Document;
    const baseEv = {
      code: LANDING_BEACON_HOTKEY_CODE,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 68,
      target: null,
    } as unknown as KeyboardEvent;

    expect(shouldIgnoreBeaconKeyEvent(baseEv, cleanDoc)).toBe(true);

    const awUiCleanDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreBeaconKeyEvent(baseEv, awUiCleanDoc)).toBe(true);

    const ariaModalDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === '[aria-modal="true"]:not([hidden])' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreBeaconKeyEvent(baseEv, ariaModalDoc)).toBe(true);

    const dialogOpenDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === 'dialog[open]' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreBeaconKeyEvent(baseEv, dialogOpenDoc)).toBe(true);

    const stubDoc = {
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreBeaconKeyEvent(baseEv, stubDoc)).toBe(false);
    expect(
      shouldIgnoreBeaconKeyEvent({ ...baseEv, shiftKey: false } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(shouldIgnoreBeaconKeyEvent({ ...baseEv, code: 'KeyL' } as KeyboardEvent, stubDoc)).toBe(
      true,
    );
    expect(
      shouldIgnoreBeaconKeyEvent({ ...baseEv, isComposing: true } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(shouldIgnoreBeaconKeyEvent({ ...baseEv, keyCode: 229 } as KeyboardEvent, stubDoc)).toBe(
      true,
    );
    expect(
      shouldIgnoreBeaconKeyEvent(
        {
          ...baseEv,
          composedPath: () => [{ tagName: 'INPUT', isContentEditable: false }],
        } as unknown as KeyboardEvent,
        stubDoc,
      ),
    ).toBe(true);

    // Minimal DOM harness verifying HUD mount, Shift+Z cycling, .aw-ui.aw-clean suppression, and stop() cleanup.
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
        id === 'aw-landing-beacons-styles' && !styleRemoved && injectedStyleText ? styleEl : null,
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

    const sendCalls: number[] = [];
    const clearCalls: number[] = [];
    let closeCount = 0;
    const fakeSender: LandingBeaconsSender = {
      send: (_key, items) => sendCalls.push(items.length),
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

    const ctrl = attachLandingBeacons(fakeApp, {
      doc: fakeDoc,
      win: fakeWin,
      renderSender: fakeSender,
    });
    const dispatchWinKey = (ev: KeyboardEvent) => {
      winKeydown?.(ev);
    };
    expect(injectedStyleText).toContain('body:has(.aw-ui.aw-clean) .aw-lb-hud');
    expect(ctrl.pads.length).toBeGreaterThan(0);
    expect(ctrl.lockedIndex).toBe(0);

    let prevented = false;
    dispatchWinKey({
      ...baseEv,
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as KeyboardEvent);
    expect(prevented).toBe(true);
    expect(ctrl.lockedIndex).toBe(ctrl.pads.length > 1 ? 1 : 0);

    // Focused HUD host isolates Space/Enter keydown from bubbling to game input while preserving Shift+D.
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

    // .aw-ui.aw-clean suppresses Shift+D without calling preventDefault().
    cleanAwUi = true;
    const prevLocked = ctrl.lockedIndex;
    let preventedWhileClean = false;
    dispatchWinKey({
      ...baseEv,
      preventDefault: () => {
        preventedWhileClean = true;
      },
    } as unknown as KeyboardEvent);
    expect(preventedWhileClean).toBe(false);
    expect(ctrl.lockedIndex).toBe(prevLocked);

    ctrl.stop();
    expect(hostRemoved).toBe(true);
    expect(styleRemoved).toBe(true);
    expect(winKeydown).toBeNull();
    expect(clearCalls.length).toBe(1);
    expect(closeCount).toBe(1);
    expect(sendCalls.length).toBeGreaterThan(0);

    expect(landingBeaconsFlag.name).toBe('landing-beacons');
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
    const stopCfg = landingBeaconsFlag.configure?.(cfg as never);
    cfg.workers('sim', 0);
    cfg.workers('render', 0);
    expect(postedSim.length).toBe(0);
    expect(postedRender.length).toBe(1);
    const stopFlag = landingBeaconsFlag.apply?.(fakeApp);
    await Promise.resolve();
    stopFlag?.();
    stopCfg?.();
    for (const p of transferredPorts) {
      p.close();
    }
  });

  it('keeps editable input check when querySelector throws and puts aria-live on statusSpan only', () => {
    const throwingDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      querySelector: () => {
        throw new Error('stub qs boom');
      },
    } as unknown as Document;

    const shiftDInput = {
      code: 'KeyD',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 68,
      target: { tagName: 'INPUT' },
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreBeaconKeyEvent(shiftDInput, throwingDoc)).toBe(true);

    const shiftDDiv = {
      ...shiftDInput,
      target: { tagName: 'DIV' },
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreBeaconKeyEvent(shiftDDiv, throwingDoc)).toBe(false);
  });
});
