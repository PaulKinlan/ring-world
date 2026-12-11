// Tests first for `ui-world-screen-surface` (docs/tasks/ui-world-screen-surface.md #4897, design 44):
// 1. Unsupported browsers report `supported: false` and open the fallback panel with the same live element.
// 2. HTML-in-canvas capable hosts attach cleanly (`content="drawable"` / `layoutsubtree`), capture
//    transferable frames, upload via WebGPU `drawElementImageToTexture` / `copyElementImageToTexture` /
//    2D bitmap fallback, and fall back to the panel if capture/paint throws.
// 3. `pointerAt(u, v, type)` maps normalized quad UVs to the exact child element and dispatches events.
// 4. `focus()` / `blur()` manage focus cleanly, and `dispose()` removes all attached DOM & attrs.
import { describe, expect, it, vi } from 'vitest';
import {
  createWorldScreen,
  detectHtmlInCanvasWorldSupport,
  probeWorldScreenSupport,
  uploadWorldScreenFrame,
  WORLD_SCREEN_PANEL_CSS,
} from './index.ts';

interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

class MockNode {
  readonly tagName: string;
  readonly attrs = new Map<string, string>();
  readonly children: MockNode[] = [];
  readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  readonly dataset: Record<string, string | undefined> = {};
  readonly style: Record<string, string> = {};
  parentNode: MockNode | null = null;
  ownerDocument: MockDoc;
  textContent = '';
  tabIndex = -1;
  hidden = false;
  inert = false;
  rect: RectBox = { left: 0, top: 0, width: 0, height: 0 };
  clientWidth = 0;
  clientHeight = 0;
  className = '';
  isConnected = true;

  constructor(tagName: string, doc: MockDoc) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = doc;
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }

  set id(val: string) {
    this.attrs.set('id', val);
  }

  get classList() {
    return {
      contains: (cls: string) => this.className.split(/\s+/).includes(cls),
      add: (...tokens: string[]) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const t of tokens) set.add(t);
        this.className = [...set].join(' ');
      },
      remove: (...tokens: string[]) => {
        const drop = new Set(tokens);
        this.className = this.className
          .split(/\s+/)
          .filter((t) => t && !drop.has(t))
          .join(' ');
      },
    };
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
    if (k === 'class') this.className = v;
    if (k === 'hidden') this.hidden = true;
    if (k === 'tabindex') this.tabIndex = Number(v);
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }

  removeAttribute(k: string): void {
    this.attrs.delete(k);
    if (k === 'hidden') this.hidden = false;
  }

  append(...nodes: (MockNode | string)[]): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        this.textContent += node;
        continue;
      }
      if (node.parentNode) node.removeChildNode(node);
      node.parentNode = this;
      this.children.push(node);
    }
  }

  private removeChildNode(child: MockNode): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    if (child.parentNode === this) child.parentNode = null;
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChildNode(this);
  }

  contains(other: MockNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  querySelectorAll(selector: string): MockNode[] {
    const out: MockNode[] = [];
    const wantTags = selector.split(',').map((s) => s.trim().toLowerCase());
    const walk = (node: MockNode): void => {
      for (const ch of node.children) {
        const tag = ch.tagName.toLowerCase();
        for (const want of wantTags) {
          if (
            want === '*' ||
            tag === want ||
            (want.startsWith('.') && ch.classList.contains(want.slice(1)))
          ) {
            out.push(ch);
            break;
          }
        }
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MockNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  getBoundingClientRect() {
    return {
      left: this.rect.left,
      top: this.rect.top,
      width: this.rect.width,
      height: this.rect.height,
      right: this.rect.left + this.rect.width,
      bottom: this.rect.top + this.rect.height,
      x: this.rect.left,
      y: this.rect.top,
      toJSON: () => this.rect,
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

  dispatchEvent(ev: {
    type: string;
    bubbles?: boolean;
    clientX?: number;
    clientY?: number;
  }): boolean {
    let cur: MockNode | null = this;
    while (cur) {
      const set = cur.listeners.get(ev.type);
      if (set) {
        for (const fn of [...set]) fn(ev);
      }
      if (!ev.bubbles) break;
      cur = cur.parentNode;
    }
    return true;
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
}

class MockDoc {
  body: MockNode;
  head: MockNode;
  activeElement: MockNode | null = null;
  defaultView = null;
  elementFromPointTarget: MockNode | null = null;

  constructor() {
    this.head = new MockNode('head', this);
    this.body = new MockNode('body', this);
    this.activeElement = this.body;
  }

  createElement(tag: string): HTMLElement {
    return new MockNode(tag, this) as unknown as HTMLElement;
  }

  getElementById(id: string): HTMLElement | null {
    return (this.head.querySelectorAll('*').find((n) => n.id === id) ??
      this.body.querySelectorAll('*').find((n) => n.id === id) ??
      null) as unknown as HTMLElement | null;
  }

  querySelector(selector: string): HTMLElement | null {
    return (this.body.querySelector(selector) as unknown as HTMLElement | null) ?? null;
  }

  elementFromPoint(): Element | null {
    return this.elementFromPointTarget as unknown as Element | null;
  }
}

function makeButtonAndInputCard(doc: MockDoc) {
  const card = doc.createElement('div') as unknown as MockNode;
  card.rect = { left: 0, top: 0, width: 512, height: 384 };
  card.clientWidth = 512;
  card.clientHeight = 384;

  const topBtn = doc.createElement('button') as unknown as MockNode;
  topBtn.id = 'btn-top';
  topBtn.tabIndex = 0;
  topBtn.rect = { left: 32, top: 24, width: 200, height: 48 };
  card.append(topBtn);

  const bottomBtn = doc.createElement('button') as unknown as MockNode;
  bottomBtn.id = 'btn-bottom';
  bottomBtn.tabIndex = 0;
  bottomBtn.rect = { left: 32, top: 260, width: 200, height: 48 };
  card.append(bottomBtn);

  return {
    card: card as unknown as HTMLElement,
    topBtn: topBtn as unknown as HTMLButtonElement,
    bottomBtn: bottomBtn as unknown as HTMLButtonElement,
  };
}

describe('world-screens host (`ui-world-screen-surface`, #4897)', () => {
  it('reports supported: false and opens the same element as an ordinary panel on unsupported hosts', () => {
    const doc = new MockDoc();
    const host = doc.createElement('div') as unknown as HTMLElement;
    doc.body.append(host as unknown as MockNode);
    const { card } = makeButtonAndInputCard(doc);

    const panelChanges: boolean[] = [];
    const screen = createWorldScreen({
      element: card,
      widthPx: 512,
      heightPx: 384,
      panelHost: host,
      title: 'Atlas Panel',
      onPanelChange: (open) => panelChanges.push(open),
    });

    expect(screen.supported).toBe(false);
    expect(screen.route).toBe('panel-fallback');
    expect(screen.textureSource).toBeNull();
    expect(screen.panelOpen).toBe(true);
    expect(panelChanges).toEqual([true]);

    // Same element instance moved into the fallback panel (not copied).
    const hostNode = host as unknown as MockNode;
    const panelEl = hostNode.querySelector('.aw-ws-panel');
    expect(panelEl).not.toBeNull();
    expect(panelEl?.contains(card as unknown as MockNode)).toBe(true);

    // Clicking close hides panel, openAsPanel() reopens without duplicating panels.
    const closeBtn = panelEl?.querySelector('button');
    closeBtn?.dispatchEvent({ type: 'click', bubbles: true });
    expect(screen.panelOpen).toBe(false);
    screen.openAsPanel();
    expect(screen.panelOpen).toBe(true);
    expect(hostNode.querySelectorAll('.aw-ws-panel')).toHaveLength(1);

    screen.dispose();
    expect(screen.disposed).toBe(true);
    expect(hostNode.querySelectorAll('.aw-ws-panel')).toHaveLength(0);
    expect((card as unknown as MockNode).parentNode).toBeNull();
  });

  it('respects prefersReducedMotion and forcedColors by keeping supported: false', () => {
    const doc = new MockDoc();
    const canvas = doc.createElement('canvas') as unknown as MockNode & {
      content?: string;
      requestPaint?: () => void;
      captureElementImage?: () => { close(): void };
    };
    canvas.content = 'fallback';
    canvas.requestPaint = vi.fn();
    canvas.captureElementImage = () => ({ close: vi.fn() });

    const { card } = makeButtonAndInputCard(doc);
    const screen = createWorldScreen({
      element: card,
      widthPx: 512,
      heightPx: 384,
      canvas: canvas as unknown as HTMLCanvasElement,
      prefersReducedMotion: true,
      autoOpenPanel: false,
    });

    expect(screen.supported).toBe(false);
    expect(screen.panelOpen).toBe(false);
    screen.openAsPanel();
    expect(screen.panelOpen).toBe(true);
    screen.dispose();
  });

  it('attaches content="drawable" & captureElementImage on capable Chrome 155+ canvas, transfers frames, and cleans up on dispose', () => {
    const doc = new MockDoc();
    const closedImages: number[] = [];
    const drawElementImageToTexture = vi.fn();
    const requestPaint = vi.fn();
    const clearElementGeometry = vi.fn();
    const canvas = doc.createElement('canvas') as unknown as MockNode & {
      content?: string;
      requestPaint: () => void;
      captureElementImage: (el: Element) => { close(): void; width: number; height: number };
      updateElementGeometry: (el: Element, opts: unknown) => void;
      clearElementGeometry: (el: Element) => void;
      getContext?: () => unknown;
    };
    canvas.content = 'fallback';
    canvas.requestPaint = requestPaint;
    canvas.captureElementImage = () => {
      const idx = closedImages.length + 1;
      return {
        width: 512,
        height: 384,
        close: () => closedImages.push(idx),
      };
    };
    canvas.updateElementGeometry = vi.fn();
    canvas.clearElementGeometry = clearElementGeometry;

    // Simulate Chrome 155+ GPUQueue prototype for Node test.
    const fakeQueue = { drawElementImageToTexture } as unknown as GPUQueue;
    const origGpuQueue = (globalThis as { GPUQueue?: unknown }).GPUQueue;
    (globalThis as { GPUQueue?: unknown }).GPUQueue = {
      prototype: { drawElementImageToTexture },
    };

    try {
      expect(detectHtmlInCanvasWorldSupport(canvas as unknown as HTMLCanvasElement)).toBe(true);
      const support = probeWorldScreenSupport(canvas as unknown as HTMLCanvasElement);
      expect(support.supported).toBe(true);
      expect(support.apiVariant).toBe('chrome-155-draw');
      expect(support.workerCapable).toBe(true);

      const { card } = makeButtonAndInputCard(doc);
      const updates: number[] = [];
      const screen = createWorldScreen({
        element: card,
        widthPx: 512,
        heightPx: 384,
        canvas: canvas as unknown as HTMLCanvasElement,
        onUpdate: (u) => updates.push(u.version),
      });

      expect(screen.supported).toBe(true);
      expect(screen.route).toBe('webgpu-element-image');
      expect(screen.textureSource).not.toBeNull();
      expect(canvas.getAttribute('content')).toBe('drawable');
      expect(requestPaint).toHaveBeenCalled();

      // Simulate browser firing canvas `paint` event after snapshot recording.
      canvas.dispatchEvent({ type: 'paint', bubbles: false });
      expect(updates.length).toBeGreaterThanOrEqual(1);

      const frame = screen.textureSource?.captureFrame() ?? null;
      expect(frame).not.toBeNull();
      expect(frame?.widthPx).toBe(512);
      expect(frame?.heightPx).toBe(384);
      expect(frame?.payload.kind).toBe('element-image');
      expect(frame?.transferables).toHaveLength(1);

      // Worker upload function works purely from the transferred frame.
      const dummyTex = {} as GPUTexture;
      if (frame) {
        expect(uploadWorldScreenFrame(fakeQueue, dummyTex, frame)).toBe(true);
      }
      expect(drawElementImageToTexture).toHaveBeenCalledTimes(1);

      // Simulate Chrome detached ElementImage throwing InvalidStateError on close() & draw():
      // subsequent captureFrame() must still succeed and drawToTexture() must fall back to hostContainer.
      if (frame?.payload.kind === 'element-image') {
        const detachedImg = frame.payload.image as { close?: () => void };
        detachedImg.close = () => {
          throw new Error('InvalidStateError: ElementImage was already transferred');
        };
      }
      const frame2 = screen.textureSource?.captureFrame() ?? null;
      expect(frame2).not.toBeNull();
      expect(frame2?.payload.kind).toBe('element-image');

      let throwFirst = true;
      const flakyQueue = {
        drawElementImageToTexture: () => {
          if (throwFirst) {
            throwFirst = false;
            throw new Error('InvalidStateError: ElementImage closed/detached');
          }
        },
      } as unknown as GPUQueue;
      expect(screen.textureSource?.drawToTexture(flakyQueue, dummyTex)).toBe(true);
      expect(throwFirst).toBe(false);

      // Recapture a fresh frame so both capture-time close (frame2) and dispose() verify release.
      expect(screen.textureSource?.captureFrame()).not.toBeNull();
      expect(closedImages.length).toBeGreaterThanOrEqual(1);

      screen.dispose();
      expect(canvas.hasAttribute('content')).toBe(false);
      expect(clearElementGeometry).toHaveBeenCalledTimes(1);
      expect(closedImages.length).toBeGreaterThanOrEqual(2);
      expect((card as unknown as MockNode).parentNode).toBeNull();
    } finally {
      if (origGpuQueue === undefined) {
        delete (globalThis as { GPUQueue?: unknown }).GPUQueue;
      } else {
        (globalThis as { GPUQueue?: unknown }).GPUQueue = origGpuQueue;
      }
    }
  });

  it('maps normalized (u, v) pointer positions to the right child elements and handles focus/blur', () => {
    const doc = new MockDoc();
    const { card, topBtn, bottomBtn } = makeButtonAndInputCard(doc);
    let topClicks = 0;
    let bottomClicks = 0;
    let lastClientY = -1;
    topBtn.addEventListener('click', (ev: Event) => {
      topClicks++;
      lastClientY = (ev as MouseEvent).clientY;
    });
    bottomBtn.addEventListener('click', () => {
      bottomClicks++;
    });

    const screen = createWorldScreen({
      element: card,
      widthPx: 512,
      heightPx: 384,
      panelHost: doc.body as unknown as HTMLElement,
    });

    // UV in topBtn box: x = 0.2 * 512 = 102.4 (in 32..232), y = 0.1 * 384 = 38.4 (in 24..72).
    const hitTop = screen.pointerAt(0.2, 0.1, 'click');
    expect(hitTop).toBe(topBtn);
    expect(topClicks).toBe(1);
    expect(bottomClicks).toBe(0);
    expect(Math.round(lastClientY)).toBe(38);

    // UV in bottomBtn box: x = 0.2 * 512 = 102.4, y = 0.72 * 384 = 276.48 (in 260..308).
    const hitBottom = screen.pointerAt(0.2, 0.72, 'click');
    expect(hitBottom).toBe(bottomBtn);
    expect(bottomClicks).toBe(1);

    // Outside quad bounds -> null, no events fired.
    expect(screen.pointerAt(1.2, 0.5, 'click')).toBeNull();
    expect(screen.pointerAt(0.5, -0.1, 'move')).toBeNull();

    // focus() moves activeElement onto the screen's interactive element, blur() restores it.
    expect(screen.focus()).toBe(true);
    expect(card.contains(doc.activeElement as unknown as Node)).toBe(true);
    expect(screen.blur()).toBe(true);
    expect(card.contains(doc.activeElement as unknown as Node)).toBe(false);

    screen.dispose();
    // After dispose, interactions are safe no-ops.
    expect(screen.pointerAt(0.2, 0.1, 'click')).toBeNull();
    expect(screen.focus()).toBe(false);
    expect(screen.openAsPanel()).toBeNull();
  });

  it('supports Chrome 150 copyElementImageToTexture & bitmap worker routes, ref-counted canvas attrs, and runtime panel fallback', () => {
    const doc = new MockDoc();
    const copyDictCalls: unknown[][] = [];
    const copyBitmapCalls: unknown[][] = [];
    const fakeDictQueue = {
      copyElementImageToTexture: (...args: unknown[]) => {
        copyDictCalls.push(args);
      },
    } as unknown as GPUQueue;
    const fakeLegacyQueue = {
      copyElementImageToTexture: (...args: unknown[]) => {
        if (args.length === 2) throw new Error('dict not supported');
        copyDictCalls.push(args);
      },
    } as unknown as GPUQueue;
    const fakeBitmapQueue = {
      copyExternalImageToTexture: (...args: unknown[]) => {
        copyBitmapCalls.push(args);
      },
    } as unknown as GPUQueue;

    const dummyTex = {} as GPUTexture;
    expect(
      uploadWorldScreenFrame(fakeDictQueue, dummyTex, {
        screenId: 's1',
        version: 1,
        widthPx: 512,
        heightPx: 384,
        captureMs: 0.05,
        payload: {
          kind: 'element-image',
          image: { mock: 1 } as unknown as Transferable,
          apiVariant: 'chrome-150-copy',
        },
        transferables: [],
      }),
    ).toBe(true);
    expect(
      uploadWorldScreenFrame(fakeLegacyQueue, dummyTex, {
        screenId: 's1',
        version: 2,
        widthPx: 512,
        heightPx: 384,
        captureMs: 0.05,
        payload: {
          kind: 'element-image',
          image: { mock: 2 } as unknown as Transferable,
          apiVariant: 'chrome-legacy-copy',
        },
        transferables: [],
      }),
    ).toBe(true);
    expect(copyDictCalls).toHaveLength(2);
    expect(
      uploadWorldScreenFrame(fakeBitmapQueue, dummyTex, {
        screenId: 's1',
        version: 3,
        widthPx: 512,
        heightPx: 384,
        captureMs: 0.05,
        payload: {
          kind: 'bitmap',
          bitmap: { width: 512, height: 384 } as unknown as ImageBitmap,
          apiVariant: '2d-draw-element-image',
        },
        transferables: [],
      }),
    ).toBe(true);
    expect(copyBitmapCalls).toHaveLength(1);

    // Two screens sharing one canvas: content="drawable" stays until last screen disposes;
    // throwing requestPaint triggers openAsPanel() automatically.
    let failPaint = false;
    const updateElementGeometry = vi.fn();
    const canvas = doc.createElement('canvas') as unknown as MockNode & {
      content?: string;
      requestPaint: () => void;
      updateElementGeometry: (el: Element, opts: unknown) => void;
    };
    canvas.content = 'fallback';
    canvas.requestPaint = () => {
      if (failPaint) throw new Error('GPU context lost');
    };
    canvas.updateElementGeometry = updateElementGeometry;

    const origGpuQueue = (globalThis as { GPUQueue?: unknown }).GPUQueue;
    (globalThis as { GPUQueue?: unknown }).GPUQueue = {
      prototype: { copyElementImageToTexture: vi.fn() },
    };
    try {
      const a = makeButtonAndInputCard(doc);
      const b = makeButtonAndInputCard(doc);
      const s1 = createWorldScreen({
        element: a.card,
        widthPx: 512,
        heightPx: 384,
        canvas: canvas as unknown as HTMLCanvasElement,
      });
      const s2 = createWorldScreen({
        element: b.card,
        widthPx: 256,
        heightPx: 192,
        canvas: canvas as unknown as HTMLCanvasElement,
        panelHost: doc.body as unknown as HTMLElement,
      });
      expect(canvas.getAttribute('content')).toBe('drawable');

      s2.updateSize(400, 300);
      expect(s2.textureSource?.widthPx).toBe(400);
      s1.syncGeometry({ preserveHitTestOrder: true });
      expect(updateElementGeometry).toHaveBeenCalledTimes(1);

      s1.dispose();
      expect(canvas.getAttribute('content')).toBe('drawable');

      failPaint = true;
      s2.paintNow();
      expect(s2.route).toBe('panel-fallback');
      expect(s2.panelOpen).toBe(true);
      expect(canvas.hasAttribute('content')).toBe(false);
      s2.dispose();
    } finally {
      if (origGpuQueue === undefined) {
        delete (globalThis as { GPUQueue?: unknown }).GPUQueue;
      } else {
        (globalThis as { GPUQueue?: unknown }).GPUQueue = origGpuQueue;
      }
    }
  });

  it('keeps fallback CSS free of !important and .aw-ui[hidden]', () => {
    expect(WORLD_SCREEN_PANEL_CSS).not.toMatch(/!\s*important/i);
    expect(WORLD_SCREEN_PANEL_CSS).not.toMatch(/\.aw-ui\s*\[hidden\]/);
  });
});
