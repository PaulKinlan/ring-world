import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import meteorShowerFlag, { METEOR_SHOWER_FLAG } from '../flags/meteor-shower.ts';
import {
  attachMeteorShower,
  METEOR_SHOWER_HUD_CSS,
  shouldIgnoreMeteorShowerKeyEvent,
} from './boot.ts';
import { buildMeteorRadiantSample, wrapMeteorAbsS } from './radiant.ts';
import {
  attachMeteorShowerRenderBridge,
  createMeteorShowerSender,
  isMeteorShowerPortMessage,
  MAX_METEOR_SHOWER_RING_KEY_CHARS,
  type MeteorShowerPassTaker,
  type MeteorShowerSender,
  sanitizeMeteorStreakItem,
} from './render-bridge.ts';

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
    if (selector === '.aw-ms-hud') {
      return (
        this.body.children.find((e) => e.className.includes('aw-ms-hud') && !e.removed) ?? null
      );
    }
    return null;
  }
}

describe('Meteor Shower (?flags=meteor-shower)', () => {
  it('activates in umbra/dusk, skips bright noon & vacuum, and freezes motion under reducedMotion', () => {
    const spec = makeSpec();
    const pos = { ts0: 0, s: 5_000, u: 0, h: 40 };

    const umbraTimeS = timeForDayFraction(spec, pos.s, 0.0);
    const noonTimeS = timeForDayFraction(spec, pos.s, 0.5);

    const umbraSample = buildMeteorRadiantSample(spec, pos, umbraTimeS, false, false);
    const noonSample = buildMeteorRadiantSample(spec, pos, noonTimeS, false, false);
    const vacuumSample = buildMeteorRadiantSample(
      { ...spec, atmosphere: { ...spec.atmosphere, density: 0 } },
      pos,
      umbraTimeS,
      false,
      false,
    );
    const calmA = buildMeteorRadiantSample(spec, pos, umbraTimeS, false, true);
    const calmB = buildMeteorRadiantSample(spec, pos, umbraTimeS + 30, false, true);

    expect(umbraSample.activeCount).toBe(10);
    expect(umbraSample.daylight).toBeLessThanOrEqual(0.65);
    expect(noonSample.activeCount).toBe(0);
    expect(vacuumSample.activeCount).toBe(0);
    expect(calmA.streaks[0]).toEqual(calmB.streaks[0]);
  });

  it('delivers meteors over awaited MessageChannel into attachMeteorShowerRenderBridge and rejects stale ringKeys', async () => {
    const specA = makeSpec(101n);
    const specB = makeSpec(202n);
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const listeners = new Set<(ev: MessageEvent) => void>();
    const scope = {
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') listeners.add(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const hooks = attachMeteorShowerRenderBridge(scope);
    let receivedNodes: unknown[] = [];
    let receivedDaylight: number | undefined;
    let receivedActive: boolean | undefined;
    let receivedReduced: boolean | undefined;

    const fakePass: MeteorShowerPassTaker = {
      name: 'meteor-shower',
      order: 350,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setNodes(nodes) {
        receivedNodes = [...nodes];
      },
      setDaylight(v) {
        receivedDaylight = v;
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
      fn({ data: { __arcwardMeteorShowerPort: true, port: channel.port2 } } as MessageEvent);
    }

    await sendAndWait(() => {
      channel.port1.postMessage({
        type: 'setMeteorShower',
        ringKey: keyB,
        nodes: [
          {
            pos: { ts0: 0, s: 1_000, u: 0, h: 6_000 },
            dirS: 1,
            dirU: 0,
            dirH: -0.3,
            lengthM: 8_000,
            widthM: 32,
            dropM: 300,
            intensity: 1,
            palette: 'bolide',
          },
        ],
        daylight: 0.1,
        active: true,
      });
    });
    expect(receivedNodes.length).toBe(0);

    await sendAndWait(() => {
      channel.port1.postMessage({
        type: 'setMeteorShower',
        ringKey: keyA,
        nodes: [
          {
            pos: { ts0: 0, s: 4_000, u: 150, h: 5_200 },
            dirS: 0.85,
            dirU: 0.3,
            dirH: -0.4,
            lengthM: 9_000,
            widthM: 44,
            dropM: 360,
            intensity: 1.2,
            palette: 'emerald',
          },
        ],
        daylight: 0.08,
        active: true,
        reducedMotion: true,
      });
    });
    expect(receivedNodes.length).toBe(1);
    expect(receivedDaylight).toBeCloseTo(0.08, 4);
    expect(receivedActive).toBe(true);
    expect(receivedReduced).toBe(true);

    expect(
      sanitizeMeteorStreakItem({
        pos: { ts0: 0, s: 100, u: 0, h: 2000 },
        dirS: 0,
        dirU: 0,
        dirH: 0,
        lengthM: 5000,
        widthM: 20,
        dropM: 200,
        intensity: 1,
        palette: 'bolide',
      }),
    ).toBeNull();

    channel.port1.close();
    channel.port2.close();
  });

  it('enforces #5106 hotkey guards (Alt+Shift+M, Clean View, modals, scoped host isolation) and cleans DOM + <style> on stop()', () => {
    expect(meteorShowerFlag.name).toBe(METEOR_SHOWER_FLAG);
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
    const sender: MeteorShowerSender = {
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

    const ctrl = attachMeteorShower(app, {
      doc: doc as unknown as Document,
      win,
      renderSender: sender,
    });
    expect(ctrl.visible).toBe(true);
    const styleEl = doc.getElementById('aw-meteor-shower-styles');
    expect(styleEl).not.toBeNull();
    expect(styleEl?.textContent).toContain('.aw-ms-hud[hidden]');
    expect(styleEl?.textContent).toContain('html.aw-clean .aw-ms-hud');
    expect(styleEl?.textContent).toContain('bottom: 52px;');
    expect(styleEl?.textContent).not.toContain('top: 348px;');
    expect(styleEl?.textContent).not.toContain('html.aw-clean .aw-ui');

    expect(
      shouldIgnoreMeteorShowerKeyEvent(
        {
          code: 'KeyM',
          altKey: false,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
        } as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);

    for (const fn of winListeners.get('keydown') ?? []) {
      fn({
        code: 'KeyM',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        isComposing: false,
        keyCode: 77,
        defaultPrevented: false,
        repeat: false,
        preventDefault() {},
      });
    }
    expect(ctrl.visible).toBe(false);

    const host = doc.body.children.find((c) => c.className.includes('aw-ms-hud'));
    const btn = host?.children[1];
    if (!host || !btn) {
      throw new Error('expected meteor-shower HUD host and button');
    }
    expect(host.className.split(/\s+/)).not.toContain('aw-ui');
    expect(host.dataset.panel).toBe('meteor-shower');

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

    doc.cleanSelector = true;
    expect(
      shouldIgnoreMeteorShowerKeyEvent(
        {
          code: 'KeyM',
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
      shouldIgnoreMeteorShowerKeyEvent(
        {
          code: 'KeyM',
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
      shouldIgnoreMeteorShowerKeyEvent(
        {
          code: 'KeyM',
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
      shouldIgnoreMeteorShowerKeyEvent(
        {
          code: 'KeyM',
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
    expect(doc.getElementById('aw-meteor-shower-styles')?.removed).toBe(true);
    expect(sent.length).toBeGreaterThan(0);
  });

  it('hardens extreme ts0 = 1e305 wrap, prototype pollution, CSS/ref-counted styles, and visibilitychange rAF', () => {
    const spec = makeSpec();
    const C = spec.circumferenceM;

    const wrappedExtreme = wrapMeteorAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 10 }, C);
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(wrappedExtreme).toBeGreaterThanOrEqual(0);
    expect(wrappedExtreme).toBeLessThan(C);
    expect(Object.is(wrapMeteorAbsS({ ts0: 0, s: -0, u: 0, h: 0 }, C), 0)).toBe(true);
    expect(wrapMeteorAbsS(null, C)).toBe(0);
    expect(
      buildMeteorRadiantSample([] as never, { ts0: 0, s: 0, u: 0, h: 0 }, 0, false).activeCount,
    ).toBe(0);

    // Reject prototype-inherited payload, pos, and port fields, and enforce ringKey cap.
    const inheritedPos = Object.create({ ts0: 0, s: 10, u: 0, h: 10 });
    expect(
      sanitizeMeteorStreakItem({ pos: inheritedPos, dirS: 1, dirU: 0, dirH: -0.2 }),
    ).toBeNull();
    const inheritedItem = Object.create({
      pos: { ts0: 0, s: 10, u: 0, h: 10 },
      dirS: 1,
      dirU: 0,
      dirH: -0.2,
    });
    expect(sanitizeMeteorStreakItem(inheritedItem)).toBeNull();
    const inheritedPort = Object.create({
      __arcwardMeteorShowerPort: true,
      port: { addEventListener: () => {} },
    });
    expect(isMeteorShowerPortMessage(inheritedPort)).toBe(false);
    expect(isMeteorShowerPortMessage([{ __arcwardMeteorShowerPort: true, port: {} }])).toBe(false);
    expect(
      isMeteorShowerPortMessage({
        __arcwardMeteorShowerPort: true,
        port: { addEventListener: () => {} },
      }),
    ).toBe(true);

    const posted: unknown[] = [];
    const sender = createMeteorShowerSender({
      postMessage: (m: unknown) => posted.push(m),
      close: () => {},
    } as unknown as MessagePort);
    sender.send('m'.repeat(MAX_METEOR_SHOWER_RING_KEY_CHARS + 1), []);
    expect(posted.length).toBe(0);
    sender.close();

    // CSS contracts: complete 5-selector Clean View, box-sizing, mobile clamp, forced-colors.
    expect(METEOR_SHOWER_HUD_CSS).toContain('box-sizing: border-box');
    expect(METEOR_SHOWER_HUD_CSS).toContain('html[data-aw-clean] .aw-ms-hud');
    expect(METEOR_SHOWER_HUD_CSS).toContain('@media (max-width: 600px)');
    expect(METEOR_SHOWER_HUD_CSS).toContain('min-height: 36px');
    expect(METEOR_SHOWER_HUD_CSS).toContain('forced-color-adjust: auto');
    expect(METEOR_SHOWER_HUD_CSS).not.toContain('!important');

    // Deep composedPath editable target check.
    const doc = new FakeDoc();
    expect(
      shouldIgnoreMeteorShowerKeyEvent(
        {
          code: 'KeyM',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          target: { tagName: 'DIV' },
          composedPath: () => [
            { tagName: 'SPAN' },
            { tagName: 'TEXTAREA', isContentEditable: false },
          ],
        } as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);

    // Multi-instance WeakMap ref-counted styles + visibilitychange rAF pause/resume.
    const visListeners = new Set<() => void>();
    let visState: DocumentVisibilityState = 'visible';
    let nextRaf = 1;
    const activeRafs = new Set<number>();
    const docWithVis = new FakeDoc() as FakeDoc & {
      visibilityState?: DocumentVisibilityState;
      addEventListener?: (type: string, fn: () => void) => void;
      removeEventListener?: (type: string, fn: () => void) => void;
    };
    Object.defineProperty(docWithVis, 'visibilityState', {
      get: () => visState,
      configurable: true,
    });
    docWithVis.addEventListener = (type: string, fn: () => void) => {
      if (type === 'visibilitychange') visListeners.add(fn);
    };
    docWithVis.removeEventListener = (type: string, fn: () => void) => {
      if (type === 'visibilitychange') visListeners.delete(fn);
    };
    const fakeWin = {
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: () => {
        const id = nextRaf++;
        activeRafs.add(id);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        activeRafs.delete(id);
      },
    } as unknown as Window;
    const fakeApp = {
      spec,
      readCurrentView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 45 } }),
    } as unknown as App;

    const c1 = attachMeteorShower(fakeApp, {
      doc: docWithVis as unknown as Document,
      win: fakeWin,
    });
    const c2 = attachMeteorShower(fakeApp, {
      doc: docWithVis as unknown as Document,
      win: fakeWin,
    });
    expect(activeRafs.size).toBe(2);

    visState = 'hidden';
    for (const fn of visListeners) fn();
    expect(activeRafs.size).toBe(0);
    visState = 'visible';
    for (const fn of visListeners) fn();
    expect(activeRafs.size).toBe(2);

    c1.stop();
    expect(docWithVis.getElementById('aw-meteor-shower-styles')?.removed).toBe(false);
    c2.stop();
    expect(docWithVis.getElementById('aw-meteor-shower-styles')?.removed).toBe(true);
    expect(visListeners.size).toBe(0);
  });
});
