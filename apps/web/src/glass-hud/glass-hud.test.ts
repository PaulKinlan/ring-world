// Unit tests for Track D Slice 2A (`apps/web/src/glass-hud/**`, `#5378`, Design 66):
// panel tracker, Render Worker bridge, controller feature detection, dirty-only `requestPaint`
// throttling, CSS backdrop suppression, accessibility modes, runtime-throw fallback, and steady-state zero-alloc.
import type { RingSpec, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attachGlassHudRenderBridge,
  createGlassHudController,
  createGlassHudPanelTracker,
  GLASS_HUD_CSS,
  GLASS_HUD_HTML_ACTIVE_ATTR,
  GLASS_HUD_MAX_PANELS,
  GLASS_HUD_PANEL_COMPOSITED_ATTR,
  type GlassHudPassLike,
  type GlassHudPassPanelInput,
  type GlassHudPortPayload,
  isGlassHudPortMessage,
} from './index.ts';

const TEST_SPEC: RingSpec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
const TEST_RING_KEY = ringKey(TEST_SPEC);

interface MockAttrMap {
  [key: string]: string;
}

class MockElement {
  tagName: string;
  id = '';
  className = '';
  hidden = false;
  tabIndex = 0;
  textContent = '';
  children: MockElement[] = [];
  parentNode: MockElement | null = null;
  attrs: MockAttrMap = {};
  style: Record<string, string> = {};
  computedStyle: Record<string, string> = {
    display: 'block',
    visibility: 'visible',
    opacity: '1',
    borderTopLeftRadius: '14px',
  };
  rect = { left: 16, top: 20, width: 220, height: 64 };
  ownerDocument: MockDocument;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();

  classList = {
    contains: (name: string) => this.className.split(/\s+/).filter(Boolean).includes(name),
    add: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) set.add(n);
      this.className = [...set].join(' ');
    },
    remove: (...names: string[]) => {
      const drop = new Set(names);
      this.className = this.className
        .split(/\s+/)
        .filter((n) => n && !drop.has(n))
        .join(' ');
    },
  };

  constructor(tagName: string, doc: MockDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = doc;
  }

  getAttribute(name: string): string | null {
    return Object.hasOwn(this.attrs, name) ? (this.attrs[name] ?? null) : null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }

  hasAttribute(name: string): boolean {
    return Object.hasOwn(this.attrs, name);
  }

  removeAttribute(name: string): void {
    delete this.attrs[name];
  }

  append(...nodes: MockElement[]): void {
    for (const n of nodes) {
      n.parentNode = this;
      this.children.push(n);
    }
  }

  appendChild(node: MockElement): MockElement {
    this.append(node);
    return node;
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  getBoundingClientRect() {
    return {
      ...this.rect,
      right: this.rect.left + this.rect.width,
      bottom: this.rect.top + this.rect.height,
    };
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(type: string, ev: unknown = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) fn(ev);
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = [];
    const tokens = selector.split(',').map((s) => s.trim());
    const walk = (node: MockElement): void => {
      for (const child of node.children) {
        if (matchesSimpleSelector(child, tokens)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesSimpleSelector(el: MockElement, tokens: readonly string[]): boolean {
  for (const tok of tokens) {
    if (!tok) continue;
    if (tok.startsWith('.')) {
      const classes = tok.slice(1).split('.');
      if (classes.every((c) => el.classList.contains(c))) return true;
    } else if (tok === '[data-panel]') {
      if (el.hasAttribute('data-panel')) return true;
    } else if (tok === '[data-aw-clean]') {
      if (el.hasAttribute('data-aw-clean')) return true;
    } else if (tok === '[data-aw-photo-mode]') {
      if (el.hasAttribute('data-aw-photo-mode')) return true;
    } else if (tok.startsWith('style[')) {
      const m = /^style\[([^\]]+)\]$/.exec(tok);
      const attr = m?.[1];
      if (attr && el.tagName === 'STYLE' && el.hasAttribute(attr)) return true;
    } else if (tok.startsWith('canvas[')) {
      const m = /^canvas\[([^=\]]+)=?"?([^"\]]*)"?\]$/.exec(tok);
      const attr = m?.[1];
      if (m && attr && el.tagName === 'CANVAS') {
        const val = el.getAttribute(attr);
        if (m[2] ? val === m[2] : val !== null) return true;
      }
    } else if (el.tagName.toLowerCase() === tok.toLowerCase()) {
      return true;
    }
  }
  return false;
}

class MockDocument {
  documentElement: MockElement;
  head: MockElement;
  body: MockElement;
  defaultView: {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
    getComputedStyle: (el: MockElement) => Record<string, string>;
    matchMedia: (query: string) => {
      matches: boolean;
      addEventListener: () => void;
      removeEventListener: () => void;
    };
    addEventListener: () => void;
    removeEventListener: () => void;
  };
  mediaFlags = new Set<string>();

  constructor(dpr = 1) {
    this.documentElement = new MockElement('html', this);
    this.head = new MockElement('head', this);
    this.body = new MockElement('body', this);
    this.documentElement.append(this.head, this.body);
    this.defaultView = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: dpr,
      getComputedStyle: (el) => el.computedStyle,
      matchMedia: (q) => ({
        matches: this.mediaFlags.has(q),
        addEventListener() {},
        removeEventListener() {},
      }),
      addEventListener() {},
      removeEventListener() {},
    };
  }

  createElement(tag: string): MockElement {
    return new MockElement(tag, this);
  }

  querySelectorAll(selector: string): MockElement[] {
    return this.documentElement.querySelectorAll(selector);
  }

  querySelector(selector: string): MockElement | null {
    return this.documentElement.querySelector(selector);
  }
}

class MockMessagePort {
  peer: MockMessagePort | null = null;
  posted: Array<{ data: unknown; transfer?: Transferable[] }> = [];
  private listeners = new Set<(ev: { data: unknown }) => void>();

  addEventListener(_type: string, fn: (ev: { data: unknown }) => void): void {
    this.listeners.add(fn);
  }

  removeEventListener(_type: string, fn: (ev: { data: unknown }) => void): void {
    this.listeners.delete(fn);
  }

  start(): void {}

  postMessage(data: unknown, transfer?: Transferable[]): void {
    this.posted.push({ data, transfer });
    if (this.peer) {
      for (const fn of [...this.peer.listeners]) {
        fn({ data });
      }
    }
  }
}

function createMockPortPair(): [MockMessagePort, MockMessagePort] {
  const a = new MockMessagePort();
  const b = new MockMessagePort();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

function makePanel(
  doc: MockDocument,
  id: string,
  rect = { left: 20, top: 30, width: 180, height: 50 },
  opts: { isPill?: boolean; visor?: boolean; priority?: number; radius?: string } = {},
): MockElement {
  const el = doc.createElement('div');
  el.className = opts.isPill ? 'aw-pill' : 'aw-panel';
  el.setAttribute('data-panel', id);
  if (opts.visor) el.setAttribute('data-glass-visor', 'true');
  if (opts.priority !== undefined) el.setAttribute('data-glass-priority', String(opts.priority));
  el.rect = rect;
  if (opts.radius) el.computedStyle.borderTopLeftRadius = opts.radius;
  return el;
}

function makeSupportedCanvas(
  doc: MockDocument,
  variant: 'chrome-155' | 'chrome-150' = 'chrome-155',
) {
  const requestPaint = vi.fn<() => void>();
  const captureElementImage = vi.fn<
    (el: Element) => Transferable & { close: () => void; closed?: boolean }
  >(() => ({
    closed: false,
    close() {
      this.closed = true;
    },
  }));
  const canvas = doc.createElement('canvas') as MockElement & {
    content?: string;
    layoutSubtree?: boolean;
    requestPaint: typeof requestPaint;
    captureElementImage: typeof captureElementImage;
  };
  if (variant === 'chrome-155') {
    canvas.content = 'drawable';
    canvas.setAttribute('content', 'drawable');
  } else {
    canvas.layoutSubtree = true;
    canvas.setAttribute('layoutsubtree', '');
  }
  canvas.requestPaint = requestPaint;
  canvas.captureElementImage = captureElementImage;
  return canvas;
}

describe('glass-hud panel-tracker (Design 66, #5378)', () => {
  it('tracks up to 8 visible panels with DPR scaling, normalized bounds, radius clamping, and zero-alloc steady sync', () => {
    const doc = new MockDocument(2);
    const ui = doc.createElement('div');
    ui.className = 'aw-ui';
    doc.body.append(ui);

    // Add 10 visible panels + 1 hidden + 1 offscreen + 1 zero-opacity
    for (let i = 0; i < 6; i++) {
      ui.append(
        makePanel(
          doc,
          `panel-${i}`,
          { left: 10 + i * 20, top: 15, width: 100, height: 40 },
          {
            radius: i === 0 ? '999px' : '12px',
            visor: i === 1,
          },
        ),
      );
    }
    for (let i = 0; i < 4; i++) {
      ui.append(
        makePanel(
          doc,
          `pill-${i}`,
          { left: 10, top: 80 + i * 40, width: 80, height: 32 },
          {
            isPill: true,
          },
        ),
      );
    }
    const hiddenEl = makePanel(doc, 'hidden-one');
    hiddenEl.hidden = true;
    const offscreenEl = makePanel(doc, 'offscreen-one', {
      left: 2000,
      top: 20,
      width: 120,
      height: 40,
    });
    const zeroOpacityEl = makePanel(doc, 'zero-alpha');
    zeroOpacityEl.computedStyle.opacity = '0';
    ui.append(hiddenEl, offscreenEl, zeroOpacityEl);

    const tracker = createGlassHudPanelTracker({
      doc: doc as unknown as Document,
      root: ui as unknown as ParentNode,
    });
    const first = tracker.sync();

    expect(first.changed).toBe(true);
    expect(first.panels).toHaveLength(GLASS_HUD_MAX_PANELS);
    // Primary [data-panel] panels keep priority over lower-priority .aw-pill slots.
    expect(first.panels[0]?.id).toBe('panel-0');
    expect(first.panels[0]?.rectPx).toEqual({ x: 20, y: 30, width: 200, height: 80 });
    expect(first.panels[0]?.normalizedBounds.x).toBeCloseTo(10 / 1280, 5);
    expect(first.panels[0]?.normalizedBounds.y).toBeCloseTo(15 / 720, 5);
    expect(first.panels[0]?.cornerRadiusPx).toBe(32); // clamped from 999px to MAX_CORNER_RADIUS_PX
    expect(first.panels[1]?.visorCurvature).toBeCloseTo(0.18, 5);

    // Steady-state sync returns unchanged snapshot with zero reallocations.
    const steady = tracker.sync();
    expect(steady.changed).toBe(false);
    expect(steady.panels).toBe(first.panels);

    // Clean View suppresses all panels immediately and restores on exit.
    doc.documentElement.classList.add('aw-clean');
    tracker.markDirty();
    const cleanSnap = tracker.sync();
    expect(cleanSnap.cleanView).toBe(true);
    expect(cleanSnap.panels).toHaveLength(0);

    doc.documentElement.classList.remove('aw-clean');
    tracker.markDirty();
    const restored = tracker.sync();
    expect(restored.cleanView).toBe(false);
    expect(restored.panels).toHaveLength(GLASS_HUD_MAX_PANELS);

    tracker.dispose();
  });

  it('zeros visor curvature in prefers-reduced-motion and yields completely in forced-colors', () => {
    const doc = new MockDocument(1);
    const ui = doc.createElement('div');
    ui.className = 'aw-ui';
    ui.append(
      makePanel(doc, 'visor-hud', { left: 10, top: 10, width: 200, height: 60 }, { visor: true }),
    );
    doc.body.append(ui);

    doc.mediaFlags.add('(prefers-reduced-motion: reduce)');
    const tracker = createGlassHudPanelTracker({
      doc: doc as unknown as Document,
      root: ui as unknown as ParentNode,
    });
    const reduced = tracker.sync();
    expect(reduced.prefs.reducedMotion).toBe(true);
    expect(reduced.panels[0]?.visorCurvature).toBe(0);

    doc.mediaFlags.add('(forced-colors: active)');
    tracker.markDirty();
    const forced = tracker.sync();
    expect(forced.prefs.forcedColors).toBe(true);
    expect(forced.panels).toHaveLength(0);

    tracker.dispose();
  });
});

describe('glass-hud render-bridge (Design 66, #5378)', () => {
  it('validates port messages strictly and drives GlassHudPass across pre-init queuing, resizing, and upload failures', () => {
    expect(isGlassHudPortMessage(null)).toBe(false);
    expect(isGlassHudPortMessage([])).toBe(false);
    expect(isGlassHudPortMessage({ __arcwardGlassHudPort: true, port: {} })).toBe(false);

    const [mainPort, workerPort] = createMockPortPair();
    expect(
      isGlassHudPortMessage({
        __arcwardGlassHudPort: true,
        port: workerPort as unknown as MessagePort,
      }),
    ).toBe(true);

    const scopeListeners = new Set<(ev: MessageEvent) => void>();
    const scope: Pick<WorkerScope, 'addEventListener'> = {
      addEventListener(_type, fn) {
        scopeListeners.add(fn as (ev: MessageEvent) => void);
      },
    };

    const drawElementImageToTexture = vi.fn();
    const destroyedTextures: string[] = [];
    const mockDevice = {
      createTexture: vi.fn((desc: { label?: string; size: { width: number; height: number } }) => ({
        label: desc.label,
        width: desc.size.width,
        height: desc.size.height,
        destroy: vi.fn(() => destroyedTextures.push(desc.label ?? 'tex')),
        createView: vi.fn(() => ({})),
      })),
      queue: { drawElementImageToTexture },
    } as unknown as GPUDevice;

    let appliedPanels: readonly GlassHudPassPanelInput[] = [];
    let appliedActive = true;
    let appliedReduced = false;
    let appliedContrast = false;

    const mockPass: GlassHudPassLike & {
      order: number;
      init: () => Promise<void>;
      setRing: (spec: RingSpec) => void;
      encode: () => void;
      destroy: () => void;
    } = {
      name: 'glass-hud',
      order: 870,
      device: mockDevice,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setPanels: vi.fn((panels) => {
        appliedPanels = panels;
      }),
      setActive: vi.fn((v) => {
        appliedActive = v;
      }),
      setReducedMotion: vi.fn((v) => {
        appliedReduced = v;
      }),
      setHighContrast: vi.fn((v) => {
        appliedContrast = v;
      }),
    };

    const hooks = attachGlassHudRenderBridge(scope);
    for (const fn of scopeListeners) {
      fn({
        data: { __arcwardGlassHudPort: true, port: workerPort },
      } as unknown as MessageEvent);
    }
    hooks.onRing?.(TEST_SPEC);

    // Queue an uploadPanel BEFORE onPasses runs; must flush cleanly once pass + device attach.
    const closeSpy = vi.fn();
    mainPort.postMessage({
      type: 'uploadPanel',
      ringKey: TEST_RING_KEY,
      panelId: 'telemetry',
      version: 1,
      frame: {
        screenId: 'telemetry',
        version: 1,
        widthPx: 240,
        heightPx: 64,
        captureMs: 0.1,
        payload: {
          kind: 'element-image',
          image: { close: closeSpy } as unknown as Transferable,
          apiVariant: 'chrome-155-draw',
        },
        transferables: [],
      },
    } satisfies GlassHudPortPayload);
    mainPort.postMessage({
      type: 'setPanels',
      ringKey: TEST_RING_KEY,
      panels: [{ id: 'telemetry', rectPx: { x: 12, y: 12, width: 240, height: 64 }, version: 1 }],
      preferences: { active: true, reducedMotion: true, highContrast: true },
    } satisfies GlassHudPortPayload);

    hooks.onPasses?.([mockPass], TEST_SPEC);

    expect(drawElementImageToTexture).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(appliedActive).toBe(true);
    expect(appliedReduced).toBe(true);
    expect(appliedContrast).toBe(true);
    expect(appliedPanels).toHaveLength(1);
    expect(appliedPanels[0]?.id).toBe('telemetry');

    // Upload failure triggers `uploadFailed` feedback back to main thread.
    drawElementImageToTexture.mockImplementationOnce(() => {
      throw new Error('gpu upload rejected');
    });
    mainPort.postMessage({
      type: 'uploadPanel',
      ringKey: TEST_RING_KEY,
      panelId: 'telemetry',
      version: 2,
      frame: {
        screenId: 'telemetry',
        version: 2,
        widthPx: 240,
        heightPx: 64,
        captureMs: 0.1,
        payload: {
          kind: 'element-image',
          image: { close: vi.fn() } as unknown as Transferable,
          apiVariant: 'chrome-155-draw',
        },
        transferables: [],
      },
    } satisfies GlassHudPortPayload);
    expect(
      workerPort.posted.some(
        (m) =>
          typeof m.data === 'object' &&
          m.data !== null &&
          (m.data as { type?: string }).type === 'uploadFailed',
      ),
    ).toBe(true);

    // A resize can fail before queue upload. Never retain the destroyed old
    // texture, leak the transferred image, or leave the DOM backdrop suppressed.
    vi.mocked(mockDevice.createTexture).mockImplementationOnce(() => {
      throw new Error('texture allocation failed');
    });
    const closeResized = vi.fn();
    mainPort.postMessage({
      type: 'uploadPanel',
      ringKey: TEST_RING_KEY,
      panelId: 'telemetry',
      version: 3,
      frame: {
        screenId: 'telemetry',
        version: 3,
        widthPx: 300,
        heightPx: 64,
        captureMs: 0.1,
        payload: {
          kind: 'element-image',
          image: { close: closeResized } as unknown as Transferable,
          apiVariant: 'chrome-155-draw',
        },
        transferables: [],
      },
    } satisfies GlassHudPortPayload);
    expect(closeResized).toHaveBeenCalledOnce();
    expect(workerPort.posted.at(-1)?.data).toMatchObject({
      type: 'uploadFailed',
      panelId: 'telemetry',
      reason: 'texture-allocation-failed',
    });
    expect(appliedPanels).toHaveLength(0);

    // Clear destroys cached textures & sets empty panel list.
    mainPort.postMessage({ type: 'clear' } satisfies GlassHudPortPayload);
    expect(appliedPanels).toHaveLength(0);
    expect(destroyedTextures.length).toBeGreaterThanOrEqual(1);
  });
});

describe('glass-hud controller (Design 66, #5378)', () => {
  const prevGpuQueue = (globalThis as { GPUQueue?: unknown }).GPUQueue;

  afterEach(() => {
    if (prevGpuQueue === undefined) {
      delete (globalThis as { GPUQueue?: unknown }).GPUQueue;
    } else {
      (globalThis as { GPUQueue?: unknown }).GPUQueue = prevGpuQueue;
    }
  });

  it('reuses Chrome HTML-in-Canvas detection, throttles dirty-only requestPaint, suppresses CSS backdrop only while active, and falls back cleanly on runtime throw', () => {
    expect(GLASS_HUD_CSS).not.toMatch(/!\s*important/i);
    (globalThis as { GPUQueue?: unknown }).GPUQueue = {
      prototype: { drawElementImageToTexture: () => {} },
    };

    const doc = new MockDocument(1);
    const ui = doc.createElement('div');
    ui.className = 'aw-ui';
    const panel = makePanel(doc, 'telemetry', { left: 12, top: 12, width: 200, height: 50 });
    ui.append(panel);
    doc.body.append(ui);

    const canvas = makeSupportedCanvas(doc, 'chrome-155');
    const [mainPort, workerPort] = createMockPortPair();
    const ctrl = createGlassHudController({
      doc: doc as unknown as Document,
      root: ui as unknown as ParentNode,
      canvas: canvas as unknown as HTMLCanvasElement,
      renderPort: mainPort as unknown as MessagePort,
      spec: TEST_SPEC,
      minPaintIntervalMs: 16,
    });

    // Initial dirty tick requested 1 paint; composited suppression stays OFF until upload succeeds.
    const s0 = ctrl.getState();
    expect(s0.mode).toBe('active');
    expect(s0.support.apiVariant).toBe('chrome-155-draw');
    expect(s0.paintRequests).toBe(1);
    expect(s0.compositingActive).toBe(false);
    expect(panel.hasAttribute(GLASS_HUD_PANEL_COMPOSITED_ATTR)).toBe(false);

    // Extra dirty marks inside 16ms & while paintQueued coalesce cleanly (no duplicate requestPaint).
    ctrl.markPanelDirty('telemetry');
    ctrl.tick(10);
    expect(ctrl.getState().paintRequests).toBe(1);

    // Paint event fires -> captures dirty panel -> compositing activates and suppresses duplicate CSS backdrop!
    canvas.dispatchEvent('paint');
    const s1 = ctrl.getState();
    expect(s1.paintEvents).toBe(1);
    expect(s1.uploadsCompleted).toBe(1);
    expect(s1.compositingActive).toBe(true);
    expect(doc.documentElement.getAttribute(GLASS_HUD_HTML_ACTIVE_ATTR)).toBe('true');
    expect(panel.getAttribute(GLASS_HUD_PANEL_COMPOSITED_ATTR)).toBe('true');
    expect(
      workerPort.posted.some((m) => (m.data as { type?: string })?.type === 'uploadPanel'),
    ).toBe(false); // workerPort is receiver; mainPort posted to workerPort!
    expect(mainPort.posted.some((m) => (m.data as { type?: string })?.type === 'uploadPanel')).toBe(
      true,
    );

    // Steady-state idle tick returns identical cached state reference with 0 requestPaint calls.
    const steadyA = ctrl.tick(100);
    const steadyB = ctrl.tick(120);
    expect(steadyB).toBe(steadyA);
    expect(steadyB.paintRequests).toBe(1);

    // Dirtying outside 16ms triggers exactly one new requestPaint; throwing inside captureElementImage
    // drops instantaneously to accessible plain-DOM fallback and strips backdrop suppression!
    canvas.captureElementImage.mockImplementationOnce(() => {
      throw new Error('capture failure');
    });
    ctrl.markPanelDirty('telemetry');
    // Wait until throttle expires only if time elapsed — force via explicit tick(nowMs).
    ctrl.tick(defaultFutureMs());
    canvas.dispatchEvent('paint');

    const fallback = ctrl.getState();
    expect(fallback.mode).toBe('dom-fallback');
    expect(fallback.fallbackReason).toBe('runtime-error');
    expect(fallback.compositingActive).toBe(false);
    expect(doc.documentElement.hasAttribute(GLASS_HUD_HTML_ACTIVE_ATTR)).toBe(false);
    expect(panel.hasAttribute(GLASS_HUD_PANEL_COMPOSITED_ATTR)).toBe(false);

    ctrl.dispose();
    expect(ctrl.getState().mode).toBe('disposed');
  });

  it('keeps live DOM panels when direct WebGPU texture creation throws', () => {
    (globalThis as { GPUQueue?: unknown }).GPUQueue = {
      prototype: { drawElementImageToTexture: () => {} },
    };
    const doc = new MockDocument(1);
    const ui = doc.createElement('div');
    ui.className = 'aw-ui';
    const panel = makePanel(doc, 'telemetry');
    ui.append(panel);
    doc.body.append(ui);
    const canvas = makeSupportedCanvas(doc, 'chrome-155');
    const ctrl = createGlassHudController({
      doc: doc as unknown as Document,
      root: ui as unknown as ParentNode,
      canvas: canvas as unknown as HTMLCanvasElement,
      directPass: { name: 'glass-hud', setPanels: vi.fn() },
      directDevice: {
        createTexture() {
          throw new Error('texture allocation failed');
        },
      } as unknown as GPUDevice,
    });
    canvas.dispatchEvent('paint');
    expect(ctrl.getState().mode).toBe('dom-fallback');
    expect(panel.hasAttribute(GLASS_HUD_PANEL_COMPOSITED_ATTR)).toBe(false);
    ctrl.dispose();
  });

  it('falls back gracefully when unsupported, in forced-colors mode, or on worker uploadFailed message', () => {
    const doc = new MockDocument(1);
    const bareCanvas = doc.createElement('canvas');
    const ctrl = createGlassHudController({
      doc: doc as unknown as Document,
      canvas: bareCanvas as unknown as HTMLCanvasElement,
    });
    expect(ctrl.getState().mode).toBe('dom-fallback');
    expect(ctrl.getState().compositingActive).toBe(false);
    expect(doc.documentElement.hasAttribute(GLASS_HUD_HTML_ACTIVE_ATTR)).toBe(false);
    ctrl.dispose();

    // Direct WebGPU pass + Chrome 150 copy route + worker uploadFailed feedback fallback
    (globalThis as { GPUQueue?: unknown }).GPUQueue = {
      prototype: { copyElementImageToTexture: () => {} },
    };
    const doc2 = new MockDocument(1);
    const ui2 = doc2.createElement('div');
    ui2.className = 'aw-ui';
    const compass = makePanel(doc2, 'compass');
    ui2.append(compass);
    doc2.body.append(ui2);
    const c150 = makeSupportedCanvas(doc2, 'chrome-150');
    const [mainPort, workerPort] = createMockPortPair();
    const ctrl2 = createGlassHudController({
      doc: doc2 as unknown as Document,
      root: ui2 as unknown as ParentNode,
      canvas: c150 as unknown as HTMLCanvasElement,
      renderPort: mainPort as unknown as MessagePort,
      spec: TEST_SPEC,
    });
    expect(ctrl2.getState().support.apiVariant).toBe('chrome-150-copy');
    c150.dispatchEvent('paint');
    expect(ctrl2.getState().compositingActive).toBe(true);
    expect(compass.getAttribute(GLASS_HUD_PANEL_COMPOSITED_ATTR)).toBe('true');

    // Simulate worker posting `uploadFailed` -> immediate DOM fallback
    workerPort.postMessage({ type: 'uploadFailed', panelId: 'compass', reason: 'upload-rejected' });
    expect(ctrl2.getState().mode).toBe('dom-fallback');
    expect(ctrl2.getState().compositingActive).toBe(false);
    expect(compass.hasAttribute(GLASS_HUD_PANEL_COMPOSITED_ATTR)).toBe(false);
    ctrl2.dispose();
  });

  it('captures live panels via 2d-bitmap-bridge when Chrome exposes copyElementImageToTexture + 2D drawElementImage without captureElementImage, avoids overlapping captures, and cleans up on dispose (#6604)', async () => {
    const origCtx2d = (globalThis as { CanvasRenderingContext2D?: unknown })
      .CanvasRenderingContext2D;
    const origCreateImageBitmap = (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
    const drawElementImage = vi.fn();
    const clearRect = vi.fn();
    const transferControlToOffscreen = vi.fn(() => {
      throw new Error('must not transfer 2d-bitmap-bridge host to offscreen');
    });

    const resolvers: Array<(bmp: ImageBitmap) => void> = [];
    const closedBitmaps: number[] = [];
    let nextBmp = 0;
    const fakeCreateImageBitmap = vi.fn(
      () =>
        new Promise<ImageBitmap>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const makeBitmap = () => {
      const id = ++nextBmp;
      return {
        width: 200,
        height: 50,
        close: () => closedBitmaps.push(id),
      } as unknown as ImageBitmap;
    };

    (globalThis as { GPUQueue?: unknown }).GPUQueue = {
      prototype: { copyElementImageToTexture: vi.fn() },
    };
    (globalThis as { CanvasRenderingContext2D?: unknown }).CanvasRenderingContext2D = {
      prototype: { drawElementImage },
    };
    (globalThis as { createImageBitmap?: unknown }).createImageBitmap = fakeCreateImageBitmap;

    try {
      const doc = new MockDocument(1);
      const createdHostCanvases: Array<
        MockElement & {
          width?: number;
          height?: number;
          layoutSubtree?: boolean;
          requestPaint?: ReturnType<typeof vi.fn>;
          getContext?: (kind: string) => unknown;
          transferControlToOffscreen?: typeof transferControlToOffscreen;
        }
      > = [];
      const origCreateElement = doc.createElement.bind(doc);
      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag) as MockElement & {
          width?: number;
          height?: number;
          layoutSubtree?: boolean;
          requestPaint?: ReturnType<typeof vi.fn>;
          getContext?: (kind: string) => unknown;
          transferControlToOffscreen?: typeof transferControlToOffscreen;
          cloneNode?: (deep?: boolean) => MockElement;
        };
        el.cloneNode = () => {
          const copy = origCreateElement(el.tagName);
          copy.id = el.id;
          copy.className = el.className;
          copy.textContent = el.textContent;
          for (const [k, v] of Object.entries(el.attrs)) copy.setAttribute(k, v);
          return copy;
        };
        if (tag.toLowerCase() === 'canvas') {
          el.width = 300;
          el.height = 150;
          el.layoutSubtree = true;
          el.requestPaint = vi.fn();
          el.transferControlToOffscreen = transferControlToOffscreen;
          el.getContext = (kind: string) =>
            kind === '2d' ? { clearRect, drawElementImage } : null;
          createdHostCanvases.push(el);
        }
        return el;
      };

      const ui = doc.createElement('div');
      ui.className = 'aw-ui';
      const panelA = makePanel(doc, 'telemetry', { left: 12, top: 12, width: 200, height: 50 });
      panelA.id = 'dup-id-must-be-stripped';
      const panelB = makePanel(doc, 'compass', { left: 12, top: 76, width: 160, height: 40 });
      ui.append(panelA, panelB);
      doc.body.append(ui);

      // Simulate main WebGPU `<canvas id="game">` already transferred to OffscreenCanvas.
      const gameCanvas = origCreateElement('canvas') as MockElement & {
        layoutSubtree?: boolean;
        requestPaint?: () => void;
        getContext?: () => never;
      };
      gameCanvas.layoutSubtree = true;
      gameCanvas.requestPaint = vi.fn();
      gameCanvas.getContext = () => {
        throw new Error('InvalidStateError: transferred to offscreen');
      };

      const [mainPort, workerPort] = createMockPortPair();
      const copyExternalImageToTexture = vi.fn();
      const mockDevice = {
        createTexture: vi.fn((desc: { size: { width: number; height: number } }) => ({
          width: desc.size.width,
          height: desc.size.height,
          destroy: vi.fn(),
          createView: vi.fn(() => ({})),
        })),
        queue: { copyExternalImageToTexture },
      } as unknown as GPUDevice;
      let appliedPanels: readonly GlassHudPassPanelInput[] = [];
      const mockPass: GlassHudPassLike & {
        order: number;
        init: () => Promise<void>;
        setRing: (s: RingSpec) => void;
        encode: () => void;
        destroy: () => void;
      } = {
        name: 'glass-hud',
        order: 870,
        device: mockDevice,
        async init() {},
        setRing() {},
        encode() {},
        destroy() {},
        setPanels: (panels) => {
          appliedPanels = panels;
        },
      };
      const scopeListeners = new Set<(ev: MessageEvent) => void>();
      const hooks = attachGlassHudRenderBridge({
        addEventListener(_type, fn) {
          scopeListeners.add(fn as (ev: MessageEvent) => void);
        },
      });
      for (const fn of scopeListeners) {
        fn({
          data: { __arcwardGlassHudPort: true, port: workerPort },
        } as unknown as MessageEvent);
      }
      hooks.onRing?.(TEST_SPEC);
      hooks.onPasses?.([mockPass], TEST_SPEC);

      const ctrl = createGlassHudController({
        doc: doc as unknown as Document,
        root: ui as unknown as ParentNode,
        canvas: gameCanvas as unknown as HTMLCanvasElement,
        renderPort: mainPort as unknown as MessagePort,
        spec: TEST_SPEC,
        minPaintIntervalMs: 0,
      });

      // Automatically spawned a non-transferred 2D host canvas (no initHostCanvas / offscreen transfer).
      expect(transferControlToOffscreen).not.toHaveBeenCalled();
      expect(
        mainPort.posted.some((m) => (m.data as { type?: string }).type === 'initHostCanvas'),
      ).toBe(false);
      expect(createdHostCanvases).toHaveLength(1);
      const hostCanvas = createdHostCanvases[0];
      if (!hostCanvas) throw new Error('expected dedicated 2D glass-hud host canvas');
      expect(hostCanvas.getAttribute('content')).toBe('drawable');
      expect(hostCanvas.hasAttribute('layoutsubtree')).toBe(true);
      expect(ctrl.getState().support.route).toBe('2d-bitmap-bridge');
      expect(ctrl.getState().support.workerCapable).toBe(true);
      expect(ctrl.getState().compositingActive).toBe(false);

      // Mirror direct children are sanitized (no duplicate `id` or `data-panel`, `aria-hidden="true"`).
      expect(hostCanvas.children).toHaveLength(2);
      expect(hostCanvas.children[0]?.hasAttribute('drawable')).toBe(true);
      expect(hostCanvas.children[0]?.children[0]?.hasAttribute('id')).toBe(false);
      expect(hostCanvas.children[0]?.children[0]?.hasAttribute('data-panel')).toBe(false);
      expect(hostCanvas.children[0]?.children[0]?.getAttribute('aria-hidden')).toBe('true');

      // Paint event queues both dirty panels sequentially: ONLY ONE createImageBitmap in-flight at a time!
      hostCanvas.dispatchEvent('paint');
      expect(fakeCreateImageBitmap).toHaveBeenCalledTimes(1);
      expect(drawElementImage).toHaveBeenCalledTimes(1);
      expect(drawElementImage.mock.calls[0]?.[0]).toBe(hostCanvas.children[0]);

      // Resolve panel 1 -> transfers ImageBitmap to worker bridge -> starts panel 2 capture.
      resolvers.shift()?.(makeBitmap());
      await Promise.resolve();
      await Promise.resolve();
      expect(copyExternalImageToTexture).toHaveBeenCalledTimes(1);
      expect(ctrl.getState().compositingActive).toBe(true);
      expect(ctrl.getState().uploadsCompleted).toBe(1);
      expect(appliedPanels).toHaveLength(1);
      expect(fakeCreateImageBitmap).toHaveBeenCalledTimes(2);

      // Dispose while panel 2 capture is in-flight -> resolved bitmap closes cleanly & host canvas removed.
      ctrl.dispose();
      expect(hostCanvas.parentNode).toBeNull();
      expect(hostCanvas.children).toHaveLength(0);
      resolvers.shift()?.(makeBitmap());
      await Promise.resolve();
      await Promise.resolve();
      expect(closedBitmaps).toContain(2);
      expect(copyExternalImageToTexture).toHaveBeenCalledTimes(1);

      // Runtime failure (drawElementImage throws) drops cleanly to DOM fallback with backdrop restored.
      drawElementImage.mockImplementationOnce(() => {
        throw new Error('drawElementImage failed');
      });
      const ctrlErr = createGlassHudController({
        doc: doc as unknown as Document,
        root: ui as unknown as ParentNode,
        canvas: gameCanvas as unknown as HTMLCanvasElement,
        renderPort: mainPort as unknown as MessagePort,
        spec: TEST_SPEC,
        minPaintIntervalMs: 0,
      });
      const hostCanvas2 = createdHostCanvases[1];
      if (!hostCanvas2) throw new Error('expected second dedicated 2D glass-hud host canvas');
      hostCanvas2.dispatchEvent('paint');
      expect(ctrlErr.getState().mode).toBe('dom-fallback');
      expect(ctrlErr.getState().fallbackReason).toBe('runtime-error');
      expect(ctrlErr.getState().compositingActive).toBe(false);
      expect(panelA.hasAttribute(GLASS_HUD_PANEL_COMPOSITED_ATTR)).toBe(false);
      ctrlErr.dispose();
      expect(hostCanvas2.parentNode).toBeNull();

      // Safari / Firefox (no drawElementImage, no requestPaint): stays in dom-fallback with 0 host canvases appended.
      delete (globalThis as { GPUQueue?: unknown }).GPUQueue;
      delete (globalThis as { CanvasRenderingContext2D?: unknown }).CanvasRenderingContext2D;
      const safariDoc = new MockDocument(1);
      const safariUi = safariDoc.createElement('div');
      safariUi.className = 'aw-ui';
      safariUi.append(makePanel(safariDoc, 'telemetry'));
      safariDoc.body.append(safariUi);
      const safariCtrl = createGlassHudController({
        doc: safariDoc as unknown as Document,
        root: safariUi as unknown as ParentNode,
        renderPort: mainPort as unknown as MessagePort,
        spec: TEST_SPEC,
      });
      expect(safariCtrl.getState().mode).toBe('dom-fallback');
      expect(safariCtrl.getState().compositingActive).toBe(false);
      expect(safariDoc.body.querySelectorAll('canvas')).toHaveLength(0);
      safariCtrl.dispose();
    } finally {
      if (origCtx2d === undefined) {
        delete (globalThis as { CanvasRenderingContext2D?: unknown }).CanvasRenderingContext2D;
      } else {
        (globalThis as { CanvasRenderingContext2D?: unknown }).CanvasRenderingContext2D = origCtx2d;
      }
      if (origCreateImageBitmap === undefined) {
        delete (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
      } else {
        (globalThis as { createImageBitmap?: unknown }).createImageBitmap = origCreateImageBitmap;
      }
    }
  });
});

function defaultFutureMs(): number {
  return Date.now() + 10_000;
}
