import { fromAbsS, type RingSpec } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import eclipseWatchFlag from '../flags/eclipse-watch.ts';
import {
  attachEclipseWatch,
  ECLIPSE_WATCH_HOTKEY_CODE,
  shouldIgnoreEclipseWatchHotkey,
} from './boot.ts';
import { evaluateEclipseWatch, formatCountdownS, wrapEclipseAbsS } from './model.ts';
import { createEclipseWatchUi } from './ui.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('eclipse-watch predictor, SVG ring-orbit UI, and HUD lifecycle (#2283)', () => {
  it('forecasts shadow-plate eclipses, noon countdowns, illumination %, and extreme ts0 deterministically across light schemes', () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great', light: 'squares' });
    const C = spec.circumferenceM;
    const pos = fromAbsS(2400, C, 0, 10);

    const tNoon = timeForDayFraction(spec, 2400, 0.5);
    const noonSnap = evaluateEclipseWatch(spec, pos, tNoon);
    expect(noonSnap.lightKind).toBe('squares');
    expect(noonSnap.phase).toBe('DAYLIGHT');
    expect(noonSnap.archIlluminationPercent).toBeGreaterThanOrEqual(90);
    expect(noonSnap.nextEclipseS).toBeGreaterThan(0);
    expect(noonSnap.plates.length).toBeGreaterThan(0);

    const tMidnight = timeForDayFraction(spec, 2400, 0);
    const eclipseSnap = evaluateEclipseWatch(spec, pos, tMidnight);
    expect(eclipseSnap.phase).toBe('TOTALITY');
    expect(eclipseSnap.sunVisible).toBe(0);
    expect(eclipseSnap.plates.some((p) => p.occultsStar)).toBe(true);
    expect(formatCountdownS(eclipseSnap.timeToNoonS)).toMatch(/^T-/);

    // Orbital & artificial light scheme coverage.
    const orbitalSpec: RingSpec = {
      ...spec,
      light: { kind: 'orbital', orbit: { dayLengthS: 86_400, tiltRad: 0.25, phase: 0 } },
    };
    const orbitalSnap = evaluateEclipseWatch(
      orbitalSpec,
      pos,
      timeForDayFraction(orbitalSpec, 2400, 0),
    );
    expect(orbitalSnap.lightKindLabel).toBe('Orbital Star');
    expect(orbitalSnap.phase).toBe('ARCHLIGHT');

    const artificialSpec: RingSpec = {
      ...spec,
      light: {
        kind: 'artificial',
        artificial: { kind: 'axis-line', dayLengthS: 43_200, phase: 0, condition: 1 },
      },
    };
    const artificialSnap = evaluateEclipseWatch(
      artificialSpec,
      pos,
      timeForDayFraction(artificialSpec, 2400, 0),
    );
    expect(artificialSnap.lightKindLabel).toBe('Axis Illumination');
    expect(artificialSnap.phase).toBe('NIGHTFALL');

    // Extreme ts0 = 1e308 and invalid inputs never produce NaN or -0.
    const wrappedExtreme = wrapEclipseAbsS({ ts0: 1e308, s: 17, u: 0, h: 0 }, C);
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(Object.is(wrappedExtreme, -0)).toBe(false);
    const badSnap = evaluateEclipseWatch(null, null, Number.NaN);
    expect(badSnap.phase).toBe('DAYLIGHT');
    expect(Number.isFinite(badSnap.nextEclipseS)).toBe(true);
  });

  it('meets <= 0.05 ms CPU budget per evaluation (Rule-9 10x CI cap 0.50 ms)', async () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great', light: 'squares' });
    const pos = { ts0: 0, s: 500, u: 120, h: 30 };
    const batch = 200;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) {
          evaluateEclipseWatch(spec, pos, 1234.5 + i);
        }
      },
      { warmups: 1, rounds: 5 },
    );
    const perCallNormalisedMs = m.normalisedMs / batch;
    expect(Number.isFinite(m.ms)).toBe(true);
    expect(perCallNormalisedMs).toBeLessThan(0.5);
  });

  it('builds safe createElementNS SVG diagram, honors Shift+E guards without Alt+Shift+E collision, and tears down cleanly', () => {
    const baseEv = {
      code: ECLIPSE_WATCH_HOTKEY_CODE,
      shiftKey: true,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 69,
      target: null,
    } as unknown as KeyboardEvent;

    const cleanDoc = {
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(shouldIgnoreEclipseWatchHotkey(baseEv, cleanDoc)).toBe(true);

    const modalDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: (s: string) => (s === '[aria-modal="true"]:not([hidden])' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreEclipseWatchHotkey(baseEv, modalDoc)).toBe(true);

    const okDoc = {
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreEclipseWatchHotkey(baseEv, okDoc)).toBe(false);
    // Alt+Shift+E must be ignored so it never collides with rim-lightning / expedition.
    expect(
      shouldIgnoreEclipseWatchHotkey({ ...baseEv, altKey: true } as KeyboardEvent, okDoc),
    ).toBe(true);
    expect(
      shouldIgnoreEclipseWatchHotkey({ ...baseEv, isComposing: true } as KeyboardEvent, okDoc),
    ).toBe(true);
    expect(
      shouldIgnoreEclipseWatchHotkey({ ...baseEv, keyCode: 229 } as KeyboardEvent, okDoc),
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

    const svgNodesCreated: string[] = [];
    const makeFakeNode = (tag: string, ns?: string) => {
      const attrs = new Map<string, string>();
      const listeners = new Map<string, Set<(e: Event) => void>>();
      const node = {
        tagName: tag.toUpperCase(),
        namespaceURI: ns ?? 'http://www.w3.org/1999/xhtml',
        className: '',
        textContent: '',
        type: '',
        dataset: {} as Record<string, string>,
        children: [] as unknown[],
        get firstChild() {
          return node.children[0] ?? null;
        },
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        appendChild(child: unknown) {
          node.children.push(child);
          return child;
        },
        removeChild(child: unknown) {
          const idx = node.children.indexOf(child);
          if (idx >= 0) node.children.splice(idx, 1);
          return child;
        },
        addEventListener(type: string, fn: (e: Event) => void) {
          let s = listeners.get(type);
          if (!s) {
            s = new Set();
            listeners.set(type, s);
          }
          s.add(fn);
        },
        removeEventListener(type: string, fn: (e: Event) => void) {
          listeners.get(type)?.delete(fn);
        },
        listeners,
        remove() {
          hostRemoved = true;
        },
      };
      return node;
    };

    let winKeydown: ((e: KeyboardEvent) => void) | null = null;
    const fakeDoc = {
      head: { appendChild: () => {} },
      body: { appendChild: () => {} },
      documentElement: { classList: { contains: () => false }, appendChild: () => {} },
      getElementById: (id: string) =>
        id === 'aw-eclipse-watch-style' && !styleRemoved && injectedStyleText ? styleEl : null,
      createElement: (tag: string) => (tag === 'style' ? styleEl : makeFakeNode(tag)),
      createElementNS: (ns: string, tag: string) => {
        svgNodesCreated.push(tag);
        return makeFakeNode(tag, ns);
      },
      querySelector: () => null,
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

    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great', light: 'squares' });
    const fakeApp = {
      spec,
      readCurrentView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 30 }, look: [0, 0], timeS: 0 }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ui = createEclipseWatchUi({ doc: fakeDoc });
    const ctrl = attachEclipseWatch(fakeApp, { doc: fakeDoc, win: fakeWin, ui });
    expect(injectedStyleText).toContain('body:has(.aw-ui.aw-clean) .aw-eclipse-watch');
    expect(svgNodesCreated).toContain('svg');
    expect(svgNodesCreated).toContain('circle');
    expect(svgNodesCreated).toContain('line');
    expect(ui.statusEl.getAttribute('role')).toBe('status');
    expect(ui.statusEl.getAttribute('aria-live')).toBe('polite');
    expect(ctrl.open).toBe(true);

    const dispatchWinKey = (ev: KeyboardEvent) => {
      winKeydown?.(ev);
    };
    let prevented = false;
    dispatchWinKey({
      ...baseEv,
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as KeyboardEvent);
    expect(prevented).toBe(true);
    expect(ctrl.open).toBe(false);

    ctrl.stop();
    expect(hostRemoved).toBe(true);
    expect(styleRemoved).toBe(true);
    expect(winKeydown).toBeNull();

    // Post-stop safety.
    ctrl.toggleOpen();
    ctrl.setOpen(true);
    ctrl.stop();
    expect(ctrl.open).toBe(false);

    expect(eclipseWatchFlag.name).toBe('eclipse-watch');
    const stopFlag = eclipseWatchFlag.apply?.(fakeApp);
    stopFlag?.();
  });
});
