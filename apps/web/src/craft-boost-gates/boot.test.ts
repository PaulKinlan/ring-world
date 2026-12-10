import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions, AppRingUpdate } from '../app.ts';
import craftBoostGatesFlag, { CRAFT_BOOST_GATES_FLAG } from '../flags/craft-boost-gates.ts';
import {
  attachCraftBoostGates,
  CRAFT_BOOST_GATES_CSS,
  shouldIgnoreBoostGateKeyEvent,
} from './boot.ts';
import type { CraftBoostGatesSender } from './render-bridge.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

interface FakeNode {
  tagName: string;
  id: string;
  className: string;
  type?: string;
  textContent: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  parent: FakeNode | null;
  classList: {
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
  };
  contains: (node: FakeNode | null) => boolean;
  setAttribute: (k: string, v: string) => void;
  appendChild: (node: FakeNode) => FakeNode;
  removeChild: (node: FakeNode) => void;
  remove: () => void;
  addEventListener: (type: string, fn: (ev: unknown) => void) => void;
  removeEventListener: (type: string, fn: (ev: unknown) => void) => void;
  click: () => void;
}

function createFakeDom(opts: { uiClean?: boolean; htmlClean?: boolean } = {}) {
  const byId = new Map<string, FakeNode>();
  const styles: FakeNode[] = [];
  let modalOpen = false;
  let ariaModalOpen = false;
  let uiClean = Boolean(opts.uiClean);
  let innerHtmlSets = 0;

  const makeNode = (tagName: string): FakeNode => {
    const classes = new Set<string>();
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const node: FakeNode = {
      tagName: tagName.toLowerCase(),
      id: '',
      get className() {
        return [...classes].join(' ');
      },
      set className(v: string) {
        classes.clear();
        for (const t of v.split(/\s+/)) if (t) classes.add(t);
      },
      textContent: '',
      attrs: {},
      children: [],
      parent: null,
      classList: {
        add: (...c: string[]) => {
          for (const cls of c) classes.add(cls);
        },
        remove: (...c: string[]) => {
          for (const cls of c) classes.delete(cls);
        },
        contains: (c: string) => classes.has(c),
      },
      contains(target: FakeNode | null): boolean {
        let cur = target;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parent;
        }
        return false;
      },
      setAttribute(k: string, v: string) {
        node.attrs[k] = String(v);
      },
      appendChild(child: FakeNode) {
        child.remove();
        child.parent = node;
        node.children.push(child);
        if (child.id) byId.set(child.id, child);
        if (child.tagName === 'style') styles.push(child);
        return child;
      },
      removeChild(child: FakeNode) {
        const i = node.children.indexOf(child);
        if (i >= 0) {
          node.children.splice(i, 1);
          child.parent = null;
        }
      },
      remove() {
        node.parent?.removeChild(node);
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
      click() {
        for (const fn of [...(listeners.get('click') ?? [])]) {
          fn({ type: 'click', target: node });
        }
      },
    };
    Object.defineProperty(node, 'innerHTML', {
      get: () => '',
      set: () => {
        innerHtmlSets++;
      },
    });
    return node;
  };

  const documentElement = makeNode('html');
  if (opts.htmlClean) documentElement.classList.add('aw-clean');
  const head = makeNode('head');
  const body = makeNode('body');
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const doc = {
    documentElement,
    head,
    body,
    activeElement: null as FakeNode | null,
    createElement(tag: string) {
      return makeNode(tag);
    },
    getElementById(id: string) {
      return byId.get(id) ?? null;
    },
    querySelector(sel: string) {
      if (modalOpen && sel.includes('dialog')) return {};
      if (ariaModalOpen && sel.includes('aria-modal')) return {};
      if (uiClean && sel.includes('.aw-ui.aw-clean')) return {};
      return null;
    },
  } as unknown as Document;

  return {
    doc,
    head,
    body,
    styles,
    setUiClean(v: boolean) {
      uiClean = v;
    },
    setModalOpen(v: boolean) {
      modalOpen = v;
    },
    setAriaModalOpen(v: boolean) {
      ariaModalOpen = v;
    },
    get innerHtmlSets() {
      return innerHtmlSets;
    },
  };
}

function makeFakeWin() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  return {
    listeners,
    win: {
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    } as unknown as Window,
    dispatchKey(overrides: Record<string, unknown> = {}) {
      let prevented = false;
      const ev = {
        code: 'KeyH',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 72,
        target: null,
        composedPath: () => [],
        preventDefault() {
          prevented = true;
        },
        ...overrides,
      };
      for (const fn of [...(listeners.get('keydown') ?? [])]) {
        fn(ev);
      }
      return prevented;
    },
  };
}

function makeFakeApp() {
  const { spec } = ringSpecFromName('amber-hollow', {});
  let ringCb: ((next: AppRingUpdate) => void) | null = null;
  const app = {
    spec,
    address: { ring: 'amber-hollow', overrides: {}, flags: [CRAFT_BOOST_GATES_FLAG] },
    flags: [CRAFT_BOOST_GATES_FLAG],
    readCurrentView: () => ({
      pos: { ts0: 0, s: 25, u: 0, h: 45 },
      look: [0, 0] as const,
      timeS: 10,
      mode: 'fly' as const,
    }),
    onRingChange(cb: (next: AppRingUpdate) => void) {
      ringCb = cb;
      return () => {
        if (ringCb === cb) ringCb = null;
      };
    },
  } as unknown as App;
  return { app, getRingCb: () => ringCb };
}

describe('craft-boost-gates boot (#5106 guards & lazy flag)', () => {
  it('mounts #5106 toast with Shift+H, enforces Clean View/modal/editable/IME guards, and cleans up on stop()', () => {
    const dom = createFakeDom();
    const fakeWin = makeFakeWin();
    const { app } = makeFakeApp();
    const send = vi.fn();
    const clear = vi.fn();
    const close = vi.fn();
    const sender: CraftBoostGatesSender = {
      send,
      setReducedMotion: vi.fn(),
      clear,
      close,
    };

    const ctrl = attachCraftBoostGates(app, {
      doc: dom.doc,
      win: fakeWin.win,
      renderSender: sender,
    });

    expect(dom.innerHtmlSets).toBe(0);
    expect(dom.body.children.length).toBe(1);
    const toast = dom.body.children[0];
    const btn = toast?.children[1];
    expect(btn?.textContent).toBe('New Course (Shift+H)');

    const css = dom.styles[0]?.textContent ?? '';
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-cbg-toast');
    expect(css).toContain('html.aw-clean .aw-cbg-toast');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('prefers-reduced-motion');
    expect(css).toContain('forced-colors');
    expect(css).not.toContain('!important');

    const initialSeed = ctrl.session?.courseId;
    // Shift+G (gear) and Shift+R (craft-ghost) must NOT trigger.
    expect(fakeWin.dispatchKey({ code: 'KeyG', shiftKey: true })).toBe(false);
    expect(fakeWin.dispatchKey({ code: 'KeyR', shiftKey: true })).toBe(false);
    expect(ctrl.session?.courseId).toBe(initialSeed);

    // .aw-ui.aw-clean suppresses Shift+H.
    dom.setUiClean(true);
    expect(fakeWin.dispatchKey({ code: 'KeyH', shiftKey: true })).toBe(false);
    expect(ctrl.session?.courseId).toBe(initialSeed);
    dom.setUiClean(false);

    // [aria-modal="true"]:not([hidden]), dialog[open], IME composition, and Shadow DOM inputs suppress Shift+H.
    dom.setAriaModalOpen(true);
    expect(fakeWin.dispatchKey()).toBe(false);
    dom.setAriaModalOpen(false);

    dom.setModalOpen(true);
    expect(fakeWin.dispatchKey()).toBe(false);
    dom.setModalOpen(false);

    expect(fakeWin.dispatchKey({ isComposing: true })).toBe(false);
    const shadowInput = { tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget;
    expect(
      shouldIgnoreBoostGateKeyEvent(
        {
          isComposing: false,
          keyCode: 72,
          target: {},
          composedPath: () => [shadowInput],
        } as unknown as KeyboardEvent,
        dom.doc,
        toast as unknown as HTMLElement,
      ),
    ).toBe(true);
    expect(ctrl.session?.courseId).toBe(initialSeed);

    // Clean Shift+H respawns a new course and pushes updated gates to render bridge.
    send.mockClear();
    expect(fakeWin.dispatchKey()).toBe(true);
    expect(ctrl.session?.courseId).not.toBe(initialSeed);
    expect(send).toHaveBeenCalledTimes(1);

    // Stop removes toast, unregisters keydown listener, and closes sender cleanly.
    ctrl.stop();
    ctrl.stop();
    expect(dom.body.children.length).toBe(0);
    expect(fakeWin.listeners.get('keydown')?.size ?? 0).toBe(0);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('configures MessagePort transfer and tears down cleanly when stopped before dynamic import resolves', async () => {
    expect(CRAFT_BOOST_GATES_FLAG).toBe('craft-boost-gates');
    expect(craftBoostGatesFlag.name).toBe('craft-boost-gates');

    const posted: Array<{ msg: unknown; transfer: unknown[] }> = [];
    const opts = {
      workers: () =>
        ({
          postMessage(msg: unknown, transfer: unknown[]) {
            posted.push({ msg, transfer });
          },
        }) as unknown as Worker,
    } as unknown as AppOptions;

    const cleanupConfig = craftBoostGatesFlag.configure?.(opts);
    const worker = opts.workers?.('render', 0);
    expect(worker).toBeTruthy();
    expect(posted.length).toBe(1);

    const { app } = makeFakeApp();
    const stopApply = craftBoostGatesFlag.apply?.(app);
    expect(typeof stopApply).toBe('function');
    stopApply?.();
    cleanupConfig?.();
    await import('./boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });

  it('exports 5 Clean View + mobile CSS, ref-counts <style> teardown, pauses rAF on hidden tab, and guards array opts', () => {
    expect(CRAFT_BOOST_GATES_CSS).toContain('html.aw-clean .aw-cbg-toast');
    expect(CRAFT_BOOST_GATES_CSS).toContain('body.aw-clean .aw-cbg-toast');
    expect(CRAFT_BOOST_GATES_CSS).toContain('.aw-clean .aw-cbg-toast');
    expect(CRAFT_BOOST_GATES_CSS).toContain('.aw-ui.aw-clean .aw-cbg-toast');
    expect(CRAFT_BOOST_GATES_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-cbg-toast');
    expect(CRAFT_BOOST_GATES_CSS).toContain('100dvw');
    expect(CRAFT_BOOST_GATES_CSS).toContain('min-height: 36px');
    expect(CRAFT_BOOST_GATES_CSS).not.toContain('!important');
    expect(CRAFT_BOOST_GATES_CSS.indexOf('max-width: 680px')).toBeLessThan(
      CRAFT_BOOST_GATES_CSS.indexOf('forced-colors: active'),
    );

    const dom = createFakeDom();
    let hidden = false;
    const visListeners = new Set<() => void>();
    Object.defineProperty(dom.doc, 'hidden', { get: () => hidden, configurable: true });
    (dom.doc as unknown as Record<string, unknown>).addEventListener = (
      type: string,
      fn: () => void,
    ) => {
      if (type === 'visibilitychange') visListeners.add(fn);
    };
    (dom.doc as unknown as Record<string, unknown>).removeEventListener = (
      type: string,
      fn: () => void,
    ) => {
      if (type === 'visibilitychange') visListeners.delete(fn);
    };

    let rafCount = 0;
    let cancelCount = 0;
    const fakeWin = makeFakeWin();
    (fakeWin.win as unknown as Record<string, unknown>).requestAnimationFrame = () => {
      rafCount += 1;
      return rafCount;
    };
    (fakeWin.win as unknown as Record<string, unknown>).cancelAnimationFrame = () => {
      cancelCount += 1;
    };

    const { app } = makeFakeApp();
    // Guard array opts cleanly.
    const arrCtrl = attachCraftBoostGates(app, [] as never);
    arrCtrl.stop();

    const c1 = attachCraftBoostGates(app, { doc: dom.doc, win: fakeWin.win });
    const c2 = attachCraftBoostGates(app, { doc: dom.doc, win: fakeWin.win });
    expect(dom.head.children.length).toBe(1);
    expect(rafCount).toBe(2);

    hidden = true;
    for (const fn of visListeners) fn();
    expect(cancelCount).toBe(2);

    hidden = false;
    for (const fn of visListeners) fn();
    expect(rafCount).toBe(4);

    // Ref-counted style stays mounted while c2 lives, removed when c2 stops.
    c1.stop();
    expect(dom.head.children.length).toBe(1);
    c2.stop();
    expect(dom.head.children.length).toBe(0);
    expect(visListeners.size).toBe(0);
  });
});
