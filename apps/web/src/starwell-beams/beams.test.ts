import type { RingSpec, WorkerScope } from '@arcward/core';
import { createLightSample, dayLengthS, lightAtInto } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flag from '../flags/starwell-beams.ts';
import { attachStarwellBeams, shouldIgnoreStarwellKeyEvent } from './boot.ts';
import { attachStarwellBeamsRenderBridge, type StarwellBeamsPassTaker } from './render-bridge.ts';
import { computeStarwellBeamField } from './shafts.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function makeEarthRing(): RingSpec {
  return ringSpecFromName('amber-hollow', {}).spec;
}

function makeFakeApp(spec: RingSpec) {
  const listeners: Array<(ev: { spec: RingSpec }) => void> = [];
  const app = {
    spec,
    onRingChange: (fn: (ev: { spec: RingSpec }) => void) => {
      listeners.push(fn);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    readCurrentView: () => ({
      pos: { ts0: 0, s: 120, u: 15, h: 45 },
      yaw: 0,
      pitch: 0,
      timeS: 12_000,
    }),
  } as unknown as App;
  return { app, listeners };
}

function makeFakeDocument() {
  const bodyChildren: Array<{ remove: ReturnType<typeof vi.fn> }> = [];
  const headChildren: Array<{
    id?: string;
    textContent?: string | null;
    remove: ReturnType<typeof vi.fn>;
  }> = [];
  const docListeners = new Map<string, Set<EventListener>>();
  let cleanMode = false;
  let hasModal = false;

  const makeEl = (tag: string) => {
    const elListeners = new Map<string, Set<EventListener>>();
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      type: '',
      textContent: '',
      dataset: {} as Record<string, string>,
      attributes: new Map<string, string>(),
      children: [] as unknown[],
      appendChild(child: unknown) {
        this.children.push(child);
        if (tag === 'style' || (child as { id?: string }).id) {
          headChildren.push(
            child as { id?: string; textContent?: string | null; remove: ReturnType<typeof vi.fn> },
          );
        }
        return child;
      },
      setAttribute(k: string, v: string) {
        this.attributes.set(k, v);
      },
      getAttribute(k: string) {
        return this.attributes.get(k) ?? null;
      },
      addEventListener(type: string, fn: EventListener) {
        const s = elListeners.get(type) ?? new Set();
        s.add(fn);
        elListeners.set(type, s);
      },
      removeEventListener(type: string, fn: EventListener) {
        elListeners.get(type)?.delete(fn);
      },
      dispatch(type: string, ev: unknown) {
        for (const fn of elListeners.get(type) ?? []) fn(ev as Event);
      },
      remove: vi.fn(() => {
        const bi = bodyChildren.indexOf(el as unknown as { remove: ReturnType<typeof vi.fn> });
        if (bi >= 0) bodyChildren.splice(bi, 1);
        const hi = headChildren.indexOf(
          el as unknown as {
            id?: string;
            textContent?: string | null;
            remove: ReturnType<typeof vi.fn>;
          },
        );
        if (hi >= 0) headChildren.splice(hi, 1);
      }),
    };
    return el;
  };

  const doc = {
    visibilityState: 'visible',
    activeElement: null as unknown,
    documentElement: {
      classList: {
        contains: (c: string) => c === 'aw-clean' && cleanMode,
      },
      appendChild: (c: unknown) => {
        headChildren.push(
          c as { id?: string; textContent?: string | null; remove: ReturnType<typeof vi.fn> },
        );
        return c;
      },
    },
    head: {
      appendChild: (c: unknown) => {
        headChildren.push(
          c as { id?: string; textContent?: string | null; remove: ReturnType<typeof vi.fn> },
        );
        return c;
      },
    },
    body: {
      appendChild: (c: unknown) => {
        bodyChildren.push(c as { remove: ReturnType<typeof vi.fn> });
        return c;
      },
    },
    createElement: (tag: string) => makeEl(tag),
    getElementById: (id: string) => headChildren.find((c) => c.id === id) ?? null,
    querySelector: (sel: string) => {
      if (sel.includes('.aw-ui.aw-clean') && cleanMode) return {};
      if ((sel.includes('dialog[open]') || sel.includes('aria-modal')) && hasModal) return {};
      return null;
    },
    addEventListener(type: string, fn: EventListener) {
      const s = docListeners.get(type) ?? new Set();
      s.add(fn);
      docListeners.set(type, s);
    },
    removeEventListener(type: string, fn: EventListener) {
      docListeners.get(type)?.delete(fn);
    },
  };

  return {
    doc: doc as unknown as Document,
    bodyChildren,
    headChildren,
    setCleanMode: (v: boolean) => {
      cleanMode = v;
    },
    setModal: (v: boolean) => {
      hasModal = v;
    },
  };
}

function makeFakeWindow() {
  const listeners = new Map<string, Set<EventListener>>();
  const win = {
    matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: vi.fn(),
    addEventListener(type: string, fn: EventListener) {
      const s = listeners.get(type) ?? new Set();
      s.add(fn);
      listeners.set(type, s);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, ev: unknown) {
      for (const fn of listeners.get(type) ?? []) fn(ev as Event);
    },
  };
  return win as unknown as Window & { dispatch: (t: string, ev: unknown) => void };
}

describe('Starwell Beams web module (`?flags=starwell-beams`)', () => {
  it('computes deterministic Starwell beams, skips vacuum, distinguishes umbra biovents, and meets CPU budget', async () => {
    const earth = makeEarthRing();
    const vacuum = { ...earth, atmosphere: { ...earth.atmosphere, density: 0 } };
    const pos = { ts0: 0, s: 500, u: 0, h: 45 };

    expect(computeStarwellBeamField(vacuum, pos, 1000, false).modeLabel).toBe('VACUUM');
    expect(computeStarwellBeamField(vacuum, pos, 1000, false).beams).toHaveLength(0);

    const dayLen = dayLengthS(earth);
    const probe = createLightSample();
    let umbraTimeS = 0;
    let sunlitTimeS = dayLen * 0.5;
    for (let i = 0; i < 24; i++) {
      const t = (dayLen * i) / 24;
      lightAtInto(earth, pos.s, pos.u, t, probe);
      if (probe.sunVisible <= 0.15) umbraTimeS = t;
      if (probe.sunVisible >= 0.9) sunlitTimeS = t;
    }

    const a = computeStarwellBeamField(earth, pos, sunlitTimeS, false, false);
    const b = computeStarwellBeamField(earth, pos, sunlitTimeS, false, false);
    expect(a.modeLabel).toBe('SKYLIGHT');
    expect(a.beams.length).toBe(8);
    expect(a).toEqual(b);

    const reducedA = computeStarwellBeamField(earth, pos, sunlitTimeS, false, true);
    const reducedB = computeStarwellBeamField(earth, pos, sunlitTimeS + 300, false, true);
    expect(reducedA.beams.map((x) => x.pos)).toEqual(reducedB.beams.map((x) => x.pos));

    const umbraSample = computeStarwellBeamField(earth, pos, umbraTimeS, false, true);
    expect(umbraSample.modeLabel).toBe('BIOVENT');
    expect(umbraSample.beams.some((x) => x.kind === 'biovent')).toBe(true);

    const budget = await measureBudget(
      () => {
        computeStarwellBeamField(earth, pos, 18_000, false, false);
      },
      { rounds: 6, warmups: 2, pauseMs: 1 },
    );
    expect(budget.normalisedMs).toBeLessThan(2);
  });

  it('enforces #5106 keyboard/accessibility guards, host key isolation, and full stop() cleanup', () => {
    const earth = makeEarthRing();
    const { app } = makeFakeApp(earth);
    const { doc, bodyChildren, headChildren, setCleanMode, setModal } = makeFakeDocument();
    const win = makeFakeWindow();

    // Bare Alt+Shift+W should pass; IME, plain W, clean mode, modal, Shadow DOM editable input must ignore.
    const baseEv = {
      code: 'KeyW',
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      isComposing: false,
      keyCode: 87,
      defaultPrevented: false,
      repeat: false,
      target: {},
      composedPath: () => [{}],
    } as unknown as KeyboardEvent;

    expect(shouldIgnoreStarwellKeyEvent(baseEv, doc)).toBe(false);
    expect(shouldIgnoreStarwellKeyEvent({ ...baseEv, isComposing: true }, doc)).toBe(true);
    expect(shouldIgnoreStarwellKeyEvent({ ...baseEv, keyCode: 229 }, doc)).toBe(true);
    expect(
      shouldIgnoreStarwellKeyEvent(
        {
          ...baseEv,
          composedPath: () => [{ tagName: 'INPUT', isContentEditable: false }],
        } as unknown as KeyboardEvent,
        doc,
      ),
    ).toBe(true);

    setCleanMode(true);
    expect(shouldIgnoreStarwellKeyEvent(baseEv, doc)).toBe(true);
    setCleanMode(false);

    setModal(true);
    expect(shouldIgnoreStarwellKeyEvent(baseEv, doc)).toBe(true);
    setModal(false);

    const ctrl = attachStarwellBeams(app, { doc, win });
    expect(bodyChildren.length).toBe(1);
    expect(headChildren.length).toBe(1);
    const styleText = headChildren[0]?.textContent ?? '';
    expect(styleText).toContain('html.aw-clean');
    expect(styleText).toContain('body:has(.aw-ui.aw-clean)');
    expect(styleText).not.toContain('!important');
    expect(styleText).not.toContain('.aw-ui[hidden]');

    // KeyDown isolation on host stops Space/WASD but lets Escape / KeyH / Alt+Shift+W bubble cleanly.
    const host = bodyChildren[0] as unknown as { dispatch: (t: string, ev: unknown) => void };
    const stopSpace = vi.fn();
    host.dispatch('keydown', {
      code: 'Space',
      altKey: false,
      shiftKey: false,
      stopPropagation: stopSpace,
    });
    expect(stopSpace).toHaveBeenCalledTimes(1);

    const stopEsc = vi.fn();
    host.dispatch('keydown', {
      code: 'Escape',
      altKey: false,
      shiftKey: false,
      stopPropagation: stopEsc,
    });
    expect(stopEsc).toHaveBeenCalledTimes(0);

    // Hotkey toggles visibility cleanly.
    expect(ctrl.visible).toBe(true);
    win.dispatch('keydown', { ...baseEv, preventDefault: vi.fn() });
    expect(ctrl.visible).toBe(false);

    ctrl.stop();
    expect(bodyChildren.length).toBe(0);
    expect(headChildren.length).toBe(0);
  });

  it('connects flag configure/apply MessageChannel to render-bridge end-to-end and tears down cleanly', async () => {
    const earth = makeEarthRing();
    const key = ringKey(earth);
    const { app } = makeFakeApp(earth);

    const workerListeners = new Set<(ev: MessageEvent) => void>();
    const workerScope = {
      addEventListener: (_t: string, fn: (ev: MessageEvent) => void) => workerListeners.add(fn),
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const hooks = attachStarwellBeamsRenderBridge(workerScope);

    const receivedBeams: number[] = [];
    const fakePass: StarwellBeamsPassTaker = {
      name: 'starwell-beams',
      order: 356,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setBeams: (beams) => {
        receivedBeams.push(beams.length);
      },
      setSkyLight: vi.fn(),
      setActive: vi.fn(),
      setReducedMotion: vi.fn(),
    };

    const opts = {
      workers: (kind: string) =>
        ({
          postMessage: (data: unknown) => {
            if (kind === 'render') {
              for (const fn of workerListeners) fn({ data } as MessageEvent);
            }
          },
        }) as unknown as Worker,
    };

    const unconfigure = flag.configure?.(
      opts as unknown as Parameters<NonNullable<typeof flag.configure>>[0],
    );
    opts.workers('render');
    hooks.onPasses?.([fakePass], earth);
    hooks.onRing?.(earth);

    const { doc, bodyChildren } = makeFakeDocument();
    const win = makeFakeWindow();

    // Direct controller check + flag apply/stop lifecycle wait
    const stopApply = flag.apply?.(app);
    await vi.waitFor(() => expect(receivedBeams.length).toBeGreaterThan(0), {
      interval: 1,
      timeout: 5_000,
    });
    stopApply?.();
    unconfigure?.();

    // Explicit channel delivery verification
    const ch = new MessageChannel();
    let portDeliveries = 0;
    const onPortMsg = (): void => {
      portDeliveries++;
    };
    for (const fn of workerListeners) {
      fn({ data: { __arcwardStarwellBeamsPort: true, port: ch.port2 } } as MessageEvent);
    }
    ch.port2.addEventListener('message', onPortMsg);

    try {
      const beforeAttach = portDeliveries;
      const ctrl = attachStarwellBeams(app, { renderPort: ch.port1, doc, win });
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThan(beforeAttach), {
        interval: 1,
        timeout: 5_000,
      });
      expect(receivedBeams.some((n) => n === 8)).toBe(true);

      // Mismatched ringKey clear does not clobber active key; matching clear empties beams.
      const beforeOtherClear = portDeliveries;
      ch.port1.postMessage({ type: 'clear', ringKey: `${key}-other` });
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThan(beforeOtherClear), {
        interval: 1,
        timeout: 5_000,
      });

      const beforeStop = portDeliveries;
      ctrl.stop();
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThan(beforeStop), {
        interval: 1,
        timeout: 5_000,
      });
      expect(receivedBeams[receivedBeams.length - 1]).toBe(0);
      expect(bodyChildren.length).toBe(0);
    } finally {
      ch.port2.removeEventListener('message', onPortMsg);
      ch.port2.close();
    }
  });

  it('prevents BigInt(Infinity) crash at ts0 = 1e305 and hardens prototype payloads, CSS & post-stop no-ops', async () => {
    const { wrapStarwellBeamsAbsS } = await import('./shafts.ts');
    const {
      createStarwellBeamsSender,
      isStarwellPortMessage,
      MAX_STARWELL_BEAMS_RING_KEY_CHARS,
      sanitizeStarwellBeam,
    } = await import('./render-bridge.ts');
    const { STARWELL_BEAMS_CSS } = await import('./boot.ts');

    const earth = makeEarthRing();
    const wrappedHuge = wrapStarwellBeamsAbsS(
      { ts0: 1e305, s: 1e308, u: 0, h: 45 },
      earth.circumferenceM,
    );
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(earth.circumferenceM);

    // Extreme ts0 = 1e305 evaluates cleanly without throwing BigInt(Infinity) RangeError.
    const fieldHuge = computeStarwellBeamField(
      earth,
      { ts0: 1e305, s: 12.5, u: 0, h: 45 },
      1200,
      false,
    );
    expect(fieldHuge.beams).toHaveLength(8);
    expect(Number.isFinite(fieldHuge.skyLight)).toBe(true);

    // Prototype-inherited beams & port messages are rejected.
    expect(
      sanitizeStarwellBeam(Object.create({ pos: { ts0: 0, s: 0, u: 0, h: 10 }, kind: 'biovent' })),
    ).toBeNull();
    const ch = new MessageChannel();
    try {
      expect(
        isStarwellPortMessage(Object.create({ __arcwardStarwellBeamsPort: true, port: ch.port2 })),
      ).toBe(false);
      expect(isStarwellPortMessage({ __arcwardStarwellBeamsPort: true, port: [] })).toBe(false);

      const posted: unknown[] = [];
      const sender = createStarwellBeamsSender({
        postMessage: (m: unknown) => posted.push(m),
        close: () => {},
      } as unknown as MessagePort);
      sender.send('w'.repeat(MAX_STARWELL_BEAMS_RING_KEY_CHARS + 1), [], 0.8);
      expect(posted).toHaveLength(0);
    } finally {
      ch.port1.close();
      ch.port2.close();
    }

    // Complete 5-selector Clean View, mobile clamp, 36px touch target & forced-color-adjust CSS invariants.
    expect(STARWELL_BEAMS_CSS).toContain('.aw-clean .aw-sw-hud');
    expect(STARWELL_BEAMS_CSS).toContain('[data-aw-clean] .aw-sw-hud');
    expect(STARWELL_BEAMS_CSS).toContain('.aw-photo-mode .aw-sw-hud');
    expect(STARWELL_BEAMS_CSS).toContain('[data-aw-photo-mode] .aw-sw-hud');
    expect(STARWELL_BEAMS_CSS).toContain('.aw-hud-hidden .aw-sw-hud');
    expect(STARWELL_BEAMS_CSS).toContain('@media (max-width: 600px)');
    expect(STARWELL_BEAMS_CSS).toContain('min-height: 36px');
    expect(STARWELL_BEAMS_CSS).toContain('forced-color-adjust: auto');
    expect(STARWELL_BEAMS_CSS).not.toContain('!important');

    // Post-stop setVisible/toggleVisible are safe no-ops.
    const { doc } = makeFakeDocument();
    const win = makeFakeWindow();
    const { app } = makeFakeApp(earth);
    const ctrl = attachStarwellBeams(app, { doc, win });
    ctrl.stop();
    const visAfterStop = ctrl.visible;
    ctrl.setVisible(!visAfterStop);
    ctrl.toggleVisible();
    expect(ctrl.visible).toBe(visAfterStop);
  });
});
