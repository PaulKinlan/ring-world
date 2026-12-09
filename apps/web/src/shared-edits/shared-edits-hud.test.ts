// Regression tests for `#5106` / `#6208` / `#2654` hotkey, Escape, ARIA modal, IME, and Clean View
// hygiene in `apps/web/src/shared-edits/{boot.ts,types.ts}`.
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachSharedEdits } from './boot.ts';
import {
  isSharedEditsCleanViewActive,
  shouldHandleSharedEditsEscape,
  shouldToggleSharedEditsHud,
} from './types.ts';

function makeStubApp(): App {
  return {
    spec: { name: 'amber-hollow', circumferenceM: 262_144 },
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0] as const,
    }),
  } as unknown as App;
}

function makeStubDom() {
  const winListeners = new Map<string, Map<(ev: unknown) => void, boolean>>();
  let pillFocused = false;
  let htmlClean = false;
  let uiClean = false;
  let dialogOpen = false;
  let ariaModalOpen = false;
  let activeElement: unknown = null;

  const makeEl = (tag: string) => {
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      type: '',
      className: '',
      textContent: '',
      hidden: false,
      attrs: new Map<string, string>(),
      children: [] as unknown[],
      setAttribute(k: string, v: string) {
        this.attrs.set(k, v);
      },
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null;
      },
      appendChild(child: unknown) {
        this.children.push(child);
        return child;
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
      dispatch(type: string, ev: Record<string, unknown>) {
        for (const fn of listeners.get(type) ?? []) fn(ev);
      },
      focus() {
        if (this.className === 'aw-se-pill') pillFocused = true;
      },
      remove() {},
    };
    return node;
  };

  const doc = {
    head: makeEl('head'),
    body: makeEl('body'),
    documentElement: {
      classList: {
        contains: (cls: string) => cls === 'aw-clean' && htmlClean,
      },
    },
    get activeElement() {
      return activeElement;
    },
    createElement: (tag: string) => makeEl(tag),
    querySelector: (sel: string) => {
      if (uiClean && sel.includes('.aw-ui.aw-clean')) return { tagName: 'DIV' };
      if (dialogOpen && sel.includes('dialog[open]')) return { tagName: 'DIALOG' };
      if (ariaModalOpen && sel.includes('[aria-modal="true"]:not([hidden])')) {
        return { tagName: 'DIV' };
      }
      return null;
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  };

  const win = {
    location: { pathname: '/r/amber-hollow' },
    addEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      let map = winListeners.get(type);
      if (!map) {
        map = new Map();
        winListeners.set(type, map);
      }
      map.set(fn, Boolean(capture));
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      const map = winListeners.get(type);
      if (map && map.get(fn) === Boolean(capture)) map.delete(fn);
    },
    dispatchKey(over: Partial<KeyboardEvent>) {
      const ev = {
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 0,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: '',
        target: null,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        ...over,
      };
      for (const fn of winListeners.get('keydown')?.keys() ?? []) fn(ev);
      return ev;
    },
  };

  return {
    doc,
    win,
    setHtmlClean: (v: boolean) => {
      htmlClean = v;
    },
    setUiClean: (v: boolean) => {
      uiClean = v;
    },
    setDialogOpen: (v: boolean) => {
      dialogOpen = v;
    },
    setAriaModalOpen: (v: boolean) => {
      ariaModalOpen = v;
    },
    setActiveElement: (v: unknown) => {
      activeElement = v;
    },
    get pillFocused() {
      return pillFocused;
    },
    resetPillFocus: () => {
      pillFocused = false;
    },
  };
}

describe('shared-edits HUD hotkey, Escape, ARIA modal & Clean View guards (#2654)', () => {
  it('enforces html.aw-clean, .aw-ui.aw-clean, doc.activeElement, and [aria-modal] in shouldToggleSharedEditsHud', () => {
    const dom = makeStubDom();
    const toggleKey = {
      code: 'KeyX',
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 88,
      defaultPrevented: false,
    };

    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(true);

    dom.setHtmlClean(true);
    expect(isSharedEditsCleanViewActive(dom.doc)).toBe(true);
    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(false);
    dom.setHtmlClean(false);

    dom.setUiClean(true);
    expect(isSharedEditsCleanViewActive(dom.doc)).toBe(true);
    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(false);
    dom.setUiClean(false);

    dom.setActiveElement({ tagName: 'INPUT' });
    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(false);
    dom.setActiveElement({
      tagName: 'DIV',
      getAttribute: (k: string) => (k === 'role' ? 'textbox' : null),
    });
    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(false);
    dom.setActiveElement(null);

    dom.setAriaModalOpen(true);
    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(false);
    dom.setAriaModalOpen(false);

    dom.setDialogOpen(true);
    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(false);
    dom.setDialogOpen(false);

    // Throwing DOM stubs fail safely without throwing.
    const throwingDoc = {
      get activeElement() {
        throw new Error('blocked');
      },
      documentElement: {
        classList: {
          contains() {
            throw new Error('blocked');
          },
        },
      },
      querySelector() {
        throw new Error('blocked');
      },
    };
    expect(() => shouldToggleSharedEditsHud(toggleKey, throwingDoc)).not.toThrow();
    expect(() => shouldHandleSharedEditsEscape({ code: 'Escape' }, throwingDoc)).not.toThrow();
  });

  it('hardens capture-phase Escape on attachSharedEdits and never focuses hidden pillBtn in Clean View', () => {
    const dom = makeStubDom();
    const ctrl = attachSharedEdits(makeStubApp(), {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      pathname: '/r/amber-hollow',
    });

    // Escape is ignored while closed.
    const closedEsc = dom.win.dispatchKey({ code: 'Escape' });
    expect(closedEsc.defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(false);

    // Open drawer via Alt+Shift+X.
    const opened = dom.win.dispatchKey({ code: 'KeyX', altKey: true, shiftKey: true });
    expect(opened.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(true);

    // Escape blocked by native dialog, ARIA modal, IME, repeat, modifiers, editable target/activeElement, Clean View.
    dom.setDialogOpen(true);
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(true);
    dom.setDialogOpen(false);

    dom.setAriaModalOpen(true);
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(true);
    dom.setAriaModalOpen(false);

    for (const blocked of [
      { code: 'Escape', isComposing: true },
      { code: 'Escape', keyCode: 229 },
      { code: 'Escape', repeat: true },
      { code: 'Escape', ctrlKey: true },
      { code: 'Escape', altKey: true },
      { code: 'Escape', shiftKey: true },
      { code: 'Escape', metaKey: true },
      { code: 'Escape', defaultPrevented: true },
      { code: 'Escape', target: { tagName: 'SELECT' } as unknown as EventTarget },
      {
        code: 'Escape',
        composedPath: () => [{ tagName: 'TEXTAREA' } as unknown as EventTarget],
      },
    ]) {
      dom.win.dispatchKey(blocked);
      expect(ctrl.open).toBe(true);
    }

    dom.setActiveElement({ tagName: 'INPUT' });
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(true);
    dom.setActiveElement(null);

    dom.setHtmlClean(true);
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(true);
    expect(dom.pillFocused).toBe(false);
    dom.setHtmlClean(false);

    dom.setUiClean(true);
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(true);
    expect(dom.pillFocused).toBe(false);
    dom.setUiClean(false);

    // Unblocked Escape closes drawer cleanly and focuses pillBtn.
    const closeEsc = dom.win.dispatchKey({ code: 'Escape' });
    expect(closeEsc.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(false);
    expect(dom.pillFocused).toBe(true);

    ctrl.stop();
  });
});
