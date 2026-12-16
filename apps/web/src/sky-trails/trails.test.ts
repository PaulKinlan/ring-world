import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import skyTrailsFlag, { SKY_TRAILS_FLAG } from '../flags/sky-trails.ts';
import {
  attachSkyTrails,
  SKY_TRAILS_CSS,
  SKY_TRAILS_HOTKEY_CODE,
  SKY_TRAILS_HOTKEY_LABEL,
  shouldIgnoreSkyTrailsKeyEvent,
} from './boot.ts';
import {
  attachSkyTrailsRenderBridge,
  isSkyTrailsPortMessage,
  MAX_SKY_TRAILS_RING_KEY_CHARS,
  type SkyTrailsPassTaker,
  type SkyTrailsSender,
  sanitizeSkyTrailItem,
} from './render-bridge.ts';
import { buildSkyTrailsSample, wrapSkyTrailsAbsS } from './traffic.ts';

function makeSpec(seed?: bigint): RingSpec {
  const base = ringSpecFromName('amber-hollow', {}).spec;
  return seed === undefined ? base : { ...base, seed };
}

class FakeEl {
  tagName: string;
  id = '';
  className = '';
  textContent = '';
  type = '';
  children: FakeEl[] = [];
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  listeners = new Map<string, Set<(e: unknown) => void>>();
  removed = false;
  classList = {
    classes: new Set<string>(),
    contains: (name: string) => this.classList.classes.has(name),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  append(...nodes: FakeEl[]): void {
    this.children.push(...nodes);
  }
  appendChild(node: FakeEl): FakeEl {
    this.children.push(node);
    return node;
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, event: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
  }
  remove(): void {
    this.removed = true;
  }
}

class FakeDoc {
  documentElement = new FakeEl('html');
  head = new FakeEl('head');
  body = new FakeEl('body');
  activeElement: unknown = null;
  cleanSelector = false;
  modalSelector = false;
  ariaModalSelector = false;

  createElement(tag: string): FakeEl {
    return new FakeEl(tag);
  }
  getElementById(id: string): FakeEl | null {
    return [...this.head.children, ...this.body.children].find((e) => e.id === id) ?? null;
  }
  querySelector(selector: string): FakeEl | null {
    if (selector === '.aw-ui.aw-clean' && this.cleanSelector) return new FakeEl('div');
    if (selector === 'dialog[open]' && this.modalSelector) return new FakeEl('dialog');
    if (selector === '[aria-modal="true"]:not([hidden])' && this.ariaModalSelector) {
      return new FakeEl('div');
    }
    if (selector === '.aw-st-hud') {
      return (
        this.body.children.find((e) => e.className.includes('aw-st-hud') && !e.removed) ?? null
      );
    }
    return null;
  }
}

describe('Sky Trails (?flags=sky-trails)', () => {
  it('generates deterministic cargo contrails & glider arcs and freezes drift in reducedMotion', () => {
    const spec = makeSpec();
    const pos = { ts0: 0, s: 5_000, u: 0, h: 40 };

    const a = buildSkyTrailsSample(spec, pos, 10, false);
    const b = buildSkyTrailsSample(spec, pos, 10, false);
    const later = buildSkyTrailsSample(spec, pos, 25, false);
    const calmA = buildSkyTrailsSample(spec, pos, 10, true);
    const calmB = buildSkyTrailsSample(spec, pos, 25, true);

    expect(a.cargoCount).toBe(6);
    expect(a.gliderCount).toBe(6);
    expect(a.trails.length).toBe(12);
    expect(a.trails[0]).toEqual(b.trails[0]);
    expect(a.trails[0]?.pos.s).not.toBe(later.trails[0]?.pos.s);
    expect(calmA.trails[0]).toEqual(calmB.trails[0]);
  });

  it('delivers trails over awaited MessageChannel into attachSkyTrailsRenderBridge and drops stale ringKeys', async () => {
    const specA = makeSpec(100n);
    const specB = makeSpec(200n);
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const listeners = new Set<(ev: MessageEvent) => void>();
    const scope = {
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') listeners.add(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const hooks = attachSkyTrailsRenderBridge(scope);
    let receivedNodes: unknown[] = [];
    let receivedActive: boolean | undefined;
    let receivedReduced: boolean | undefined;

    const fakePass: SkyTrailsPassTaker = {
      name: 'sky-trails',
      order: 348,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setNodes(nodes) {
        receivedNodes = [...nodes];
      },
      setActive(v) {
        receivedActive = v;
      },
      setReducedMotion(v) {
        receivedReduced = v;
      },
    };
    hooks.onRing?.(specA);
    hooks.onPasses?.([fakePass as RenderPass], specA);

    const channel = new MessageChannel();
    const sendAndWait = async (emit: () => void): Promise<void> => {
      let delivered = false;
      const onMessage = (): void => {
        delivered = true;
      };
      channel.port2.addEventListener('message', onMessage, { once: true });
      try {
        emit();
        await vi.waitFor(() => expect(delivered).toBe(true), { interval: 1, timeout: 5_000 });
      } finally {
        channel.port2.removeEventListener('message', onMessage);
      }
    };
    for (const fn of listeners) {
      fn({ data: { __arcwardSkyTrailsPort: true, port: channel.port2 } } as MessageEvent);
    }

    await sendAndWait(() => {
      channel.port1.postMessage({
        type: 'setSkyTrails',
        ringKey: keyB, // Stale ringKey must be ignored!
        nodes: [
          {
            pos: { ts0: 0, s: 100, u: 0, h: 2000 },
            tanS: 1,
            tanU: 0,
            tanH: 0,
            lengthM: 8000,
            widthM: 30,
            curveU: 100,
            intensity: 1,
            kind: 'cargo',
          },
        ],
        active: true,
      });
    });
    expect(receivedNodes.length).toBe(0);

    await sendAndWait(() => {
      channel.port1.postMessage({
        type: 'setSkyTrails',
        ringKey: keyA,
        nodes: [
          {
            pos: { ts0: 0, s: 2500, u: 120, h: 4800 },
            tanS: 0.9,
            tanU: 0.3,
            tanH: 0,
            lengthM: 18000,
            widthM: 55,
            curveU: 400,
            intensity: 1.1,
            kind: 'cargo',
          },
        ],
        active: true,
        reducedMotion: true,
      });
    });
    expect(receivedNodes.length).toBe(1);
    expect(receivedActive).toBe(true);
    expect(receivedReduced).toBe(true);

    expect(
      sanitizeSkyTrailItem({
        pos: { ts0: 0, s: 100, u: 0, h: 1000 },
        tanS: 0,
        tanU: 0,
        tanH: 0,
        lengthM: 5000,
        widthM: 20,
        curveU: 0,
        intensity: 1,
        kind: 'glider',
      }),
    ).toBeNull();

    channel.port1.close();
    channel.port2.close();
  });

  it('enforces #5106 hotkey guards (Alt+Shift+], Clean View, modals, scoped host isolation) and ignores Explore Modes Alt+Shift+L (#6934)', () => {
    expect(skyTrailsFlag.name).toBe(SKY_TRAILS_FLAG);
    const doc = new FakeDoc();
    const winListeners = new Map<string, Set<(e: unknown) => void>>();
    const win = {
      addEventListener(type: string, fn: (e: unknown) => void) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (e: unknown) => void) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const sent: unknown[] = [];
    const sender: SkyTrailsSender = {
      send(key, nodes, opts) {
        sent.push({ key, count: nodes.length, opts });
      },
      setReducedMotion() {},
      clear() {},
      close() {},
    };

    const app = {
      spec: makeSpec(),
      readCurrentView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 45 } }),
    } as unknown as App;

    const ctrl = attachSkyTrails(app, {
      doc: doc as unknown as Document,
      win,
      renderSender: sender,
    });
    expect(ctrl.visible).toBe(true);
    const styleEl = doc.getElementById('aw-sky-trails-styles');
    expect(styleEl).not.toBeNull();
    expect(styleEl?.textContent).toContain('.aw-st-hud[hidden]');
    expect(styleEl?.textContent).toContain('html.aw-clean .aw-st-hud');
    expect(styleEl?.textContent).toContain('bottom: 14px;');
    expect(styleEl?.textContent).not.toContain('top: 312px;');
    expect(styleEl?.textContent).not.toContain('html.aw-clean .aw-ui');

    // Verify dedicated collision-free Alt+Shift+] metadata and labels
    expect(SKY_TRAILS_HOTKEY_CODE).toBe('BracketRight');
    expect(SKY_TRAILS_HOTKEY_LABEL).toBe('Alt+Shift+]');
    expect(skyTrailsFlag.turnsOn).toContain('Alt+Shift+]');
    expect(skyTrailsFlag.turnsOn).not.toContain('Alt+Shift+L');

    // Plain BracketRight and Explore Modes Alt+Shift+L must NOT toggle Sky Trails (#6934)
    expect(
      shouldIgnoreSkyTrailsKeyEvent(
        {
          code: 'BracketRight',
          altKey: false,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
        } as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    let legacyDefaultPrevented = false;
    for (const fn of winListeners.get('keydown') ?? []) {
      fn({
        code: 'KeyL',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        isComposing: false,
        keyCode: 76,
        defaultPrevented: false,
        repeat: false,
        preventDefault() {
          legacyDefaultPrevented = true;
        },
      });
    }
    expect(legacyDefaultPrevented).toBe(false);
    expect(ctrl.visible).toBe(true);

    // Alt+Shift+] toggles cleanly
    for (const fn of winListeners.get('keydown') ?? []) {
      fn({
        code: SKY_TRAILS_HOTKEY_CODE,
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        isComposing: false,
        keyCode: 221,
        defaultPrevented: false,
        repeat: false,
        preventDefault() {},
      });
    }
    expect(ctrl.visible).toBe(false);

    // Scoped host keydown stops Space inside pill, lets Escape pass
    const host = doc.body.children.find((c) => c.className.includes('aw-st-hud'));
    const btn = host?.children[1];
    if (!host || !btn) {
      throw new Error('expected sky-trails HUD host and button');
    }
    expect(btn.textContent).toBe('Sky Trails · Alt+Shift+]');
    expect(btn.getAttribute('aria-keyshortcuts')).toBe('Alt+Shift+]');
    expect(btn.getAttribute('aria-label')).toContain('Alt+Shift+]');
    expect(host.className.split(/\s+/)).not.toContain('aw-ui');
    expect(host.dataset.panel).toBe('sky-trails');
    let spaceStopped = false;
    host.dispatch('keydown', {
      code: 'Space',
      target: btn,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation() {
        spaceStopped = true;
      },
    });
    expect(spaceStopped).toBe(true);

    let escStopped = false;
    host.dispatch('keydown', {
      code: 'Escape',
      target: btn,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation() {
        escStopped = true;
      },
    });
    expect(escStopped).toBe(false);

    // Clean view & modal guards
    doc.cleanSelector = true;
    expect(
      shouldIgnoreSkyTrailsKeyEvent(
        {
          code: SKY_TRAILS_HOTKEY_CODE,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
        } as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    doc.cleanSelector = false;
    doc.modalSelector = true;
    expect(
      shouldIgnoreSkyTrailsKeyEvent(
        {
          code: SKY_TRAILS_HOTKEY_CODE,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
        } as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    doc.modalSelector = false;
    doc.ariaModalSelector = true;
    expect(
      shouldIgnoreSkyTrailsKeyEvent(
        {
          code: SKY_TRAILS_HOTKEY_CODE,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
        } as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    doc.ariaModalSelector = false;
    expect(
      shouldIgnoreSkyTrailsKeyEvent(
        {
          code: SKY_TRAILS_HOTKEY_CODE,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          composedPath() {
            throw new Error('synthetic throwing composedPath');
          },
        } as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(false);

    ctrl.stop();
    expect(host.removed).toBe(true);
    expect(doc.getElementById('aw-sky-trails-styles')?.removed).toBe(true);
    expect(sent.length).toBeGreaterThan(0);
  });

  it('hardens wrapSkyTrailsAbsS, own-prop bridge guards, 5 Clean View + mobile CSS, ref-counted style, and visibilitychange + !visible rAF pause', () => {
    const spec = makeSpec();
    const C = spec.circumferenceM;

    const wrapped = wrapSkyTrailsAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 40 }, C);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(C);
    expect(wrapSkyTrailsAbsS([] as never, C)).toBe(0);
    expect(buildSkyTrailsSample([] as never, { ts0: 0, s: 0, u: 0, h: 0 }, 0).trails.length).toBe(
      0,
    );
    const extremeSample = buildSkyTrailsSample(spec, { ts0: 1e305, s: 1e308, u: 0, h: 40 }, 1e308);
    expect(extremeSample.trails.length).toBe(12);
    expect(Number.isFinite(extremeSample.trails[0]?.pos.s)).toBe(true);

    // Prototype-inherited fields rejected.
    expect(
      sanitizeSkyTrailItem(
        Object.create({ pos: { ts0: 0, s: 0, u: 0, h: 10 }, tanS: 1, tanU: 0, tanH: 0 }),
      ),
    ).toBeNull();
    expect(
      isSkyTrailsPortMessage(
        Object.create({ __arcwardSkyTrailsPort: true, port: { addEventListener: () => {} } }),
      ),
    ).toBe(false);
    expect(isSkyTrailsPortMessage({ __arcwardSkyTrailsPort: true, port: {} })).toBe(false);
    expect(MAX_SKY_TRAILS_RING_KEY_CHARS).toBe(256);

    // 5 Clean View selectors + mobile 36px touch targets before forced-colors, zero !important.
    expect(SKY_TRAILS_CSS).toContain('html.aw-clean .aw-st-hud');
    expect(SKY_TRAILS_CSS).toContain('body.aw-clean .aw-st-hud');
    expect(SKY_TRAILS_CSS).toContain('.aw-clean .aw-st-hud');
    expect(SKY_TRAILS_CSS).toContain('.aw-ui.aw-clean .aw-st-hud');
    expect(SKY_TRAILS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-st-hud');
    expect(SKY_TRAILS_CSS).toContain('100dvw');
    expect(SKY_TRAILS_CSS).toContain('min-height: 36px');
    expect(SKY_TRAILS_CSS).not.toContain('!important');
    expect(SKY_TRAILS_CSS.indexOf('max-width: 680px')).toBeLessThan(
      SKY_TRAILS_CSS.indexOf('forced-colors: active'),
    );

    // Headless !doc guard + visibilitychange rAF pause + WeakMap ref-counted style teardown.
    const app = {
      spec,
      readCurrentView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 45 } }),
    } as unknown as App;
    const headlessCtrl = attachSkyTrails(app, [] as never);
    expect(headlessCtrl.visible).toBe(false);
    expect(() => headlessCtrl.stop()).not.toThrow();

    const doc = new FakeDoc();
    let hidden = false;
    const visListeners = new Set<() => void>();
    Object.defineProperty(doc, 'hidden', { get: () => hidden, configurable: true });
    (doc as unknown as Record<string, unknown>).addEventListener = (
      type: string,
      fn: () => void,
    ) => {
      if (type === 'visibilitychange') visListeners.add(fn);
    };
    (doc as unknown as Record<string, unknown>).removeEventListener = (
      type: string,
      fn: () => void,
    ) => {
      if (type === 'visibilitychange') visListeners.delete(fn);
    };

    let rafCount = 0;
    let cancelCount = 0;
    const win = {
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

    const c1 = attachSkyTrails(app, { doc: doc as unknown as Document, win });
    const c2 = attachSkyTrails(app, { doc: doc as unknown as Document, win });
    // Both controllers coalesce onto the single per-window shared rAF loop.
    expect(rafCount).toBe(1);

    hidden = true;
    for (const fn of [...visListeners]) fn();
    expect(cancelCount).toBe(1);

    hidden = false;
    for (const fn of [...visListeners]) fn();
    expect(rafCount).toBe(2);

    // Stopping first controller keeps shared <style> alive; stopping second removes it.
    c1.stop();
    expect(doc.getElementById('aw-sky-trails-styles')?.removed).toBe(false);
    c2.stop();
    expect(doc.getElementById('aw-sky-trails-styles')?.removed).toBe(true);
    expect(visListeners.size).toBe(0);
  });
});
