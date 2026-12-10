import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { ECOLOGY_Q_MAX } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachEcologyHud,
  ECOLOGY_HUD_CSS,
  ECOLOGY_HUD_EVENT,
  isEcologyCleanViewActive,
  shouldCloseEcologyOnEscape,
  shouldIgnoreEcologyHotkey,
} from './boot.ts';
import type { EcologyPortPayload } from './render-bridge.ts';

function makeFakeApp(initialName = 'amber-arc') {
  let spec = ringSpecFromName(initialName).spec;
  let timeS = 0;
  let ringListener: ((next: AppRingUpdate) => void) | null = null;
  const app = {
    get spec() {
      return spec;
    },
    flags: ['ecology'],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 12, u: 0, h: 10 },
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 12, u: 0, h: 10 },
      look: [0, 0] as const,
      timeS,
      mode: 'walk' as const,
    }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    setTimeS(next: number) {
      timeS = next;
    },
    swapRing(name: string) {
      spec = ringSpecFromName(name).spec;
      ringListener?.({
        spec,
        address: {
          ring: name,
          overrides: {},
          flags: ['ecology'],
        } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
        timeS,
        mode: 'walk',
        fromClass: 'great',
        toClass: 'great',
        keepView: false,
      });
    },
  };
}

describe('ecology/boot (#1261)', () => {
  it('samples local ecology, advances sliced steps with clock time, applies local damage, and resets on ring swap', () => {
    const { app, setTimeS, swapRing } = makeFakeApp('verdant-halo');
    const ctrl = attachEcologyHud(app, {
      intervalMs: 0,
      maxCells: 128,
      warmupSteps: 2,
      colsPerPoll: 4,
    });

    const s0 = ctrl.sampleNow();
    expect(s0).not.toBeNull();
    if (!s0) throw new Error('expected initial snapshot');
    expect(s0.stepIndex).toBe(0);
    expect(Number.isFinite(s0.totalProducer)).toBe(true);
    expect(Number.isFinite(s0.totalConsumer)).toBe(true);
    expect(s0.damage).toBe(0);

    // Apply local damage and verify immediate readout change.
    expect(ctrl.applyLocalDamage(ECOLOGY_Q_MAX)).toBe(true);
    const sDmg = ctrl.sampleNow();
    expect(sDmg?.damage).toBeCloseTo(1, 3);

    // Restore cell damage cleanly.
    expect(ctrl.applyLocalDamage(0)).toBe(true);
    expect(ctrl.sampleNow()?.damage).toBe(0);

    // Advance game clock by 1 ecology step (60 s) and step slices to completion.
    setTimeS(60);
    let reachedStep1 = false;
    for (let i = 0; i < 64; i++) {
      const snap = ctrl.sampleNow();
      if (snap && snap.stepIndex >= 1) {
        reachedStep1 = true;
        break;
      }
    }
    expect(reachedStep1).toBe(true);

    // Hot-swap ring -> ringKey updates cleanly.
    const firstKey = s0.ringKey;
    swapRing('lapis-reef');
    const sSwapped = ctrl.sampleNow();
    expect(sSwapped?.ringKey).toBeTruthy();
    expect(sSwapped?.ringKey).not.toBe(firstKey);
    expect(sSwapped?.stepIndex).toBe(0);

    // Toggle visibility & idempotent stop.
    expect(ctrl.visible).toBe(true);
    ctrl.toggleVisible();
    expect(ctrl.visible).toBe(false);
    ctrl.setVisible(true);
    expect(ctrl.visible).toBe(true);
    ctrl.stop();
    ctrl.stop();
    expect(ctrl.sampleNow()).toBeNull();
    expect(ctrl.applyLocalDamage(1000)).toBe(false);
  });

  it('guards Shift+E hotkey against wrong modifiers, repeats, inputs, modals, and Clean View', () => {
    const cleanDoc = (clean: boolean, modal = false) =>
      ({
        activeElement: null,
        documentElement: {
          classList: { contains: (c: string) => clean && c === 'aw-clean' },
        },
        querySelector: (sel: string) => {
          if (modal && sel.includes('dialog')) return {};
          if (clean && sel.includes('aw-clean')) return {};
          return null;
        },
      }) as unknown as Document;

    const mkKey = (overrides: Partial<KeyboardEvent> = {}) =>
      ({
        code: 'KeyE',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        target: null,
        ...overrides,
      }) as KeyboardEvent;

    expect(shouldIgnoreEcologyHotkey(mkKey(), cleanDoc(false))).toBe(false);
    expect(shouldIgnoreEcologyHotkey(mkKey({ shiftKey: false }), cleanDoc(false))).toBe(true);
    expect(shouldIgnoreEcologyHotkey(mkKey({ ctrlKey: true }), cleanDoc(false))).toBe(true);
    expect(shouldIgnoreEcologyHotkey(mkKey({ repeat: true }), cleanDoc(false))).toBe(true);
    expect(shouldIgnoreEcologyHotkey(mkKey({ code: 'KeyL' }), cleanDoc(false))).toBe(true);
    expect(shouldIgnoreEcologyHotkey(mkKey(), cleanDoc(true))).toBe(true);
    expect(shouldIgnoreEcologyHotkey(mkKey(), cleanDoc(false, true))).toBe(true);
    expect(ECOLOGY_HUD_EVENT).toBe('arcward:ecology');
  });

  it('stays well inside its 0.5 ms per-poll CPU budget while stepping slices', {
    retry: 0,
  }, async () => {
    const { app, setTimeS } = makeFakeApp('amber-arc');
    const ctrl = attachEcologyHud(app, {
      intervalMs: 0,
      maxCells: 1024,
      warmupSteps: 4,
      colsPerPoll: 8,
    });

    const polls = 40;
    let clock = 60;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < polls; i++) {
          if (i % 5 === 0) {
            clock += 60;
            setTimeS(clock);
          }
          ctrl.sampleNow();
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const perPollMs = m.normalisedMs / polls;
    console.log(
      `web ecology HUD poll (1024 cells, 8 cols/poll): ${(perPollMs * 1000).toFixed(1)} us/poll ` +
        `(runner factor ${m.runnerFactor.toFixed(2)})`,
    );
    ctrl.stop();
    // Budget 0.5 ms/poll; fails only at 10x (5.0 ms) per AGENTS.md rule 9.
    expect(perPollMs).toBeLessThan(5.0);
  });

  it('streams sanitized ecology vitality & reducedMotion updates across MessagePort and clears on ring swap & stop()', async () => {
    const { app, swapRing } = makeFakeApp('verdant-halo');
    const channel = new MessageChannel();
    const received: EcologyPortPayload[] = [];
    channel.port2.addEventListener('message', (ev: MessageEvent) => {
      received.push(ev.data as EcologyPortPayload);
    });
    channel.port2.start();

    let motionListener: ((ev: MediaQueryListEvent) => void) | null = null;
    const fakeWin = {
      matchMedia: () => ({
        matches: true,
        addEventListener: (_t: string, fn: (ev: MediaQueryListEvent) => void) => {
          motionListener = fn;
        },
        removeEventListener: (_t: string, fn: (ev: MediaQueryListEvent) => void) => {
          if (motionListener === fn) motionListener = null;
        },
      }),
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true;
      },
    } as unknown as Window;

    const ctrl = attachEcologyHud(app, {
      win: fakeWin,
      intervalMs: 0,
      maxCells: 128,
      warmupSteps: 2,
      colsPerPoll: 4,
      renderPort: channel.port1,
    });

    await vi.waitFor(() => expect(received.length).toBeGreaterThanOrEqual(1), {
      interval: 1,
      timeout: 5_000,
    });
    const first = received[0];
    expect(first?.type).toBe('setState');
    if (first?.type === 'setState') {
      expect(first.reducedMotion).toBe(true);
      expect(Number.isFinite(first.state.totalProducer)).toBe(true);
    }

    // Reduced-motion media query flip propagates immediately.
    const beforeMotion = received.length;
    const fireMotion = motionListener as ((ev: MediaQueryListEvent) => void) | null;
    fireMotion?.({ matches: false } as MediaQueryListEvent);
    await vi.waitFor(() => expect(received.length).toBeGreaterThan(beforeMotion), {
      interval: 1,
      timeout: 5_000,
    });
    const toggled = received.at(-1);
    expect(toggled?.type).toBe('setState');
    if (toggled?.type === 'setState') {
      expect(toggled.reducedMotion).toBe(false);
    }

    // Ring hot-swap clears prior ring state before streaming the new ring.
    const oldKey = ringKey(app.spec as NonNullable<App['spec']>);
    swapRing('lapis-reef');
    await vi.waitFor(
      () => {
        expect(
          received.some((m) => m.type === 'clear' && m.ringKey === oldKey && !m.deactivate),
        ).toBe(true);
        expect(received.at(-1)?.type).toBe('setState');
      },
      { interval: 1, timeout: 5_000 },
    );
    const afterSwap = received.at(-1);
    expect(afterSwap?.type).toBe('setState');
    if (afterSwap?.type === 'setState') {
      expect(afterSwap.ringKey).toBe(ringKey(app.spec as NonNullable<App['spec']>));
    }

    // Teardown clears and deactivates the render pass cleanly.
    ctrl.stop();
    await vi.waitFor(() => expect(received.at(-1)).toEqual({ type: 'clear', deactivate: true }), {
      interval: 1,
      timeout: 5_000,
    });
    expect(motionListener).toBeNull();
    channel.port2.close();
  });

  it('sanitizes NaN/Inf poll options, clamps negative applyLocalDamage, guards degenerate specs/hotkeys, and isolates stop() (#2010)', () => {
    const { app, setTimeS } = makeFakeApp('verdant-halo');

    // Non-finite colsPerPoll/maxCells/warmupSteps must fall back cleanly so stepping completes.
    const ctrl = attachEcologyHud(app, {
      intervalMs: 0,
      colsPerPoll: Number.NaN,
      maxCells: Number.POSITIVE_INFINITY,
      warmupSteps: Number.NaN,
    });
    expect(ctrl.sampleNow()?.stepIndex).toBe(0);

    // Negative damageQ16 must clamp to 0 (not wrap Uint16Array to 60536 / ~92% damage!).
    expect(ctrl.applyLocalDamage(-5000)).toBe(true);
    expect(ctrl.sampleNow()?.damage).toBe(0);
    // Excessive damageQ16 must clamp to 1.0 (not wrap modulo 65536 to 0!).
    expect(ctrl.applyLocalDamage(ECOLOGY_Q_MAX + 5000)).toBe(true);
    expect(ctrl.sampleNow()?.damage).toBeCloseTo(1, 3);

    // Stepping still advances to step 1 despite opts.colsPerPoll === NaN.
    setTimeS(60);
    let advanced = false;
    for (let i = 0; i < 64; i++) {
      const s = ctrl.sampleNow();
      if (s && s.stepIndex >= 1) {
        advanced = true;
        break;
      }
    }
    expect(advanced).toBe(true);
    ctrl.stop();

    // Degenerate RingSpec, missing readLiveView, and throwing unsubRing must not crash attach/stop.
    let ringCb: ((next: AppRingUpdate) => void) | null = null;
    const hostileApp = {
      spec: { circumferenceM: 0, widthM: -10, seed: 1n } as unknown as App['spec'],
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringCb = fn;
        return () => {
          throw new Error('unsub boom');
        };
      },
    } as unknown as App;
    const ctrl2 = attachEcologyHud(hostileApp, { intervalMs: 0 });
    expect(ctrl2.sampleNow()).toBeNull();
    expect(() => ringCb?.(null as unknown as AppRingUpdate)).not.toThrow();
    expect(() => ctrl2.stop()).not.toThrow();

    // Nullish event/doc and .aw-ui.aw-clean suppress Shift+E cleanly while .aw-ui[hidden] alone does not.
    expect(shouldIgnoreEcologyHotkey(null as unknown as KeyboardEvent, {} as Document)).toBe(true);
    const ecoKeyEv = {
      code: 'KeyE',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      target: null,
    } as KeyboardEvent;
    expect(
      shouldIgnoreEcologyHotkey(ecoKeyEv, {
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        querySelector: (sel: string) => (sel === '.aw-ui[hidden]' ? {} : null),
      } as unknown as Document),
    ).toBe(false);
    expect(
      shouldIgnoreEcologyHotkey(ecoKeyEv, {
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? {} : null),
      } as unknown as Document),
    ).toBe(true);

    // IME composition, Shadow DOM editable composedPath, and visible aria-modal guard Shift+E; hidden modal allows it.
    const makeDoc = (visibleModal: boolean) =>
      ({
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        querySelector: (sel: string) =>
          sel === '[aria-modal="true"]:not([hidden])' && visibleModal ? {} : null,
      }) as unknown as Document;

    expect(
      shouldIgnoreEcologyHotkey(
        {
          code: 'KeyE',
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: true,
          target: null,
        } as KeyboardEvent,
        makeDoc(false),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreEcologyHotkey(
        {
          code: 'KeyE',
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          defaultPrevented: false,
          composedPath: () => [{ tagName: 'INPUT', type: 'text' } as unknown as EventTarget],
          target: { tagName: 'MY-SHADOW-HOST' } as unknown as EventTarget,
        } as unknown as KeyboardEvent,
        makeDoc(false),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreEcologyHotkey(
        {
          code: 'KeyE',
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          defaultPrevented: false,
          target: null,
        } as KeyboardEvent,
        makeDoc(true),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreEcologyHotkey(
        {
          code: 'KeyE',
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          defaultPrevented: false,
          target: null,
        } as KeyboardEvent,
        makeDoc(false),
      ),
    ).toBe(false);

    // v3: body.aw-clean, IME keyCode 229, capture-phase Escape & zero-!important forced-colors CSS parity.
    const bodyCleanDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(isEcologyCleanViewActive(bodyCleanDoc)).toBe(true);
    expect(shouldIgnoreEcologyHotkey(ecoKeyEv, bodyCleanDoc)).toBe(true);
    expect(
      shouldIgnoreEcologyHotkey(
        { ...ecoKeyEv, keyCode: 229 } as unknown as KeyboardEvent,
        makeDoc(false),
      ),
    ).toBe(true);

    const escEv = {
      code: 'Escape',
      key: 'Escape',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      target: null,
    } as KeyboardEvent;
    expect(shouldCloseEcologyOnEscape(escEv, makeDoc(false), true)).toBe(true);
    expect(shouldCloseEcologyOnEscape(escEv, makeDoc(false), false)).toBe(false);
    expect(shouldCloseEcologyOnEscape(escEv, makeDoc(true), true)).toBe(false);
    expect(shouldCloseEcologyOnEscape(escEv, bodyCleanDoc, true)).toBe(false);
    expect(
      shouldCloseEcologyOnEscape(
        { ...escEv, keyCode: 229 } as unknown as KeyboardEvent,
        makeDoc(false),
        true,
      ),
    ).toBe(false);
    expect(
      shouldCloseEcologyOnEscape(
        { ...escEv, target: { tagName: 'INPUT' } as unknown as EventTarget },
        makeDoc(false),
        true,
      ),
    ).toBe(false);

    expect(ECOLOGY_HUD_CSS).not.toContain('!important');
    expect(ECOLOGY_HUD_CSS).toContain('html.aw-clean .aw-eco-pill');
    expect(ECOLOGY_HUD_CSS).toContain('body.aw-clean .aw-eco-pill');
    expect(ECOLOGY_HUD_CSS).toContain('forced-color-adjust: auto');
    expect(ECOLOGY_HUD_CSS).toContain('background: Canvas;');
    expect(ECOLOGY_HUD_CSS).toContain('color: GrayText;');
    expect(ECOLOGY_HUD_CSS).toContain('opacity: 1;');
  });

  it('supports clean multi-cycle boot -> stop -> boot -> stop toggling without listener, timer, or DOM leaks (#10443)', () => {
    const { app } = makeFakeApp('verdant-halo');
    const winListeners = new Map<string, number>();
    const docNodes: Array<{ id: string; className: string; removed: boolean }> = [];
    const makeNode = (tag: string) => {
      const node = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        className: '',
        textContent: '',
        hidden: false,
        removed: false,
        children: [] as unknown[],
        setAttribute() {},
        addEventListener() {},
        removeEventListener() {},
        append(...kids: unknown[]) {
          this.children.push(...kids);
        },
        remove() {
          this.removed = true;
        },
      };
      docNodes.push(node);
      return node;
    };
    const doc = {
      head: makeNode('head'),
      body: makeNode('body'),
      createElement: (tag: string) => makeNode(tag),
      getElementById: (id: string) => docNodes.find((n) => n.id === id && !n.removed) ?? null,
      querySelector: () => null,
    } as unknown as Document;
    const win = {
      addEventListener(type: string, _fn: unknown, opts?: boolean | AddEventListenerOptions) {
        const k = `${type}:${typeof opts === 'boolean' ? opts : Boolean(opts?.capture)}`;
        winListeners.set(k, (winListeners.get(k) ?? 0) + 1);
      },
      removeEventListener(type: string, _fn: unknown, opts?: boolean | AddEventListenerOptions) {
        const k = `${type}:${typeof opts === 'boolean' ? opts : Boolean(opts?.capture)}`;
        winListeners.set(k, Math.max(0, (winListeners.get(k) ?? 0) - 1));
      },
      dispatchEvent: () => true,
    } as unknown as Window;

    for (let cycle = 0; cycle < 2; cycle++) {
      const ctrl = attachEcologyHud(app, { doc, win, intervalMs: 0 });
      expect(winListeners.get('keydown:false')).toBe(1);
      expect(winListeners.get('keydown:true')).toBe(1);
      expect(docNodes.filter((n) => n.id === 'aw-ecology-hud-style' && !n.removed)).toHaveLength(1);
      expect(docNodes.filter((n) => n.className === 'aw-eco-pill' && !n.removed)).toHaveLength(1);

      ctrl.setVisible(false);
      expect(ctrl.visible).toBe(false);
      ctrl.stop();
      ctrl.stop();

      // Post-stop mutations are strict no-ops and every listener + DOM node is released.
      ctrl.setVisible(true);
      ctrl.toggleVisible();
      expect(ctrl.visible).toBe(false);
      expect(winListeners.get('keydown:false')).toBe(0);
      expect(winListeners.get('keydown:true')).toBe(0);
      expect(docNodes.filter((n) => n.id === 'aw-ecology-hud-style' && !n.removed)).toHaveLength(0);
      expect(docNodes.filter((n) => n.className === 'aw-eco-pill' && !n.removed)).toHaveLength(0);
    }
  });
});
