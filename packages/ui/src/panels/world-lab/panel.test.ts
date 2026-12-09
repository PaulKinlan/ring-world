import { describe, expect, it, vi } from 'vitest';
import worldLabPanel, { WORLD_LAB_CSS } from './panel.ts';
import {
  buildWorldLabUrl,
  normalizeWorldLabDetail,
  parseWorldLabSelectionFromHref,
  WORLD_LAB_EVENT,
} from './types.ts';

describe('world-lab URL builder, parser, and a11y CSS', () => {
  it('builds shareable URLs preserving /r/ and /w/ paths, quality, hash, and oneill-cylinder flag', () => {
    // Switching from Open Ring (/r/) -> Island Three Option A
    const islandA = buildWorldLabUrl(
      'https://arcward.app/r/solace-band/ko-ra?q=high&flags=world-lab#v1',
      {
        preset: 'island-three',
        ends: 'caps',
        bands: 1,
        generator: 'oneill-habitat-v1',
      },
    );
    expect(islandA).toBe(
      '/r/solace-band?q=high&ends=caps&bands=1&gen=oneill-habitat-v1&radius=3200&width=32000&flags=world-lab%2Coneill-cylinder#v1',
    );

    // Switching /w/ shared world -> Rama Option B (bands=6, oneill-banded-v1)
    const ramaB = buildWorldLabUrl(
      'https://arcward.app/w/amber-hollow?flags=world-lab,no-oneill-cylinder',
      {
        preset: 'rama',
        ends: 'caps',
        bands: 6,
        generator: 'oneill-banded-v1',
      },
    );
    expect(ramaB).toBe(
      '/w/amber-hollow?ends=caps&bands=6&gen=oneill-banded-v1&radius=8000&width=50000&flags=world-lab%2Coneill-cylinder',
    );

    // Switching back to Open Ring strips cylinder params & oneill-cylinder flag cleanly
    const backToRing = buildWorldLabUrl(`https://arcward.app${ramaB}`, {
      preset: 'open-ring',
      ends: 'rim',
      bands: 1,
      generator: 'ring-v1',
    });
    expect(backToRing).toBe('/w/amber-hollow?flags=world-lab');
  });

  it('round-trips selection from href and normalizes malformed details safely', () => {
    expect(
      parseWorldLabSelectionFromHref(
        'https://arcward.app/r/amber?ends=caps&bands=6&gen=oneill-banded-v1&radius=8000&width=50000',
      ),
    ).toEqual({
      preset: 'rama',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });

    expect(parseWorldLabSelectionFromHref('https://arcward.app/r/amber')).toEqual({
      preset: 'open-ring',
      ends: 'rim',
      bands: 1,
      generator: 'ring-v1',
    });

    const norm = normalizeWorldLabDetail({
      active: true,
      currentHref: '/r/amber',
      selection: { preset: 'island-three', ends: 'caps', bands: 6, generator: 'custom-gen-2' },
      generators: [
        { id: 'custom-gen-2', label: 'Custom Gen 2', description: 'Experimental' },
        { id: 'BAD ID!', label: 'Rejected' },
      ],
    });
    expect(norm.active).toBe(true);
    expect(norm.selection).toEqual({
      preset: 'island-three',
      ends: 'caps',
      bands: 6,
      generator: 'custom-gen-2',
    });
    expect(norm.generators).toHaveLength(1);
  });

  it('includes focus-visible, prefers-reduced-motion, Clean View, and forced-colors CSS rules without !important', () => {
    expect(WORLD_LAB_CSS).toContain(':focus-visible');
    expect(WORLD_LAB_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(WORLD_LAB_CSS).toContain('@media (forced-colors: active)');
    expect(WORLD_LAB_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-world-lab');
    expect(WORLD_LAB_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-world-lab');
    expect(WORLD_LAB_CSS).toContain('forced-color-adjust: auto');
    expect(WORLD_LAB_CSS).not.toContain('!important');
  });

  it('guards Alt+Shift+0 hotkeys against Alt+Shift+W, IME 229, throwing DOM hooks, and syncs native dialog close (#2541)', () => {
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const makeEl = (tag: string): Record<string, unknown> => {
      const attrs = new Map<string, string>();
      const elListeners = new Map<string, Set<(ev: unknown) => void>>();
      const node: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        style: {},
        children: [] as unknown[],
        className: '',
        hidden: false,
        disabled: false,
        open: false,
        value: '',
        isConnected: true,
        textContent: '',
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k: string) {
          attrs.delete(k);
        },
        append(...items: unknown[]) {
          (node.children as unknown[]).push(...items);
        },
        replaceChildren(...items: unknown[]) {
          node.children = [...items];
        },
        addEventListener(type: string, fn: (ev: unknown) => void) {
          let set = elListeners.get(type);
          if (!set) {
            set = new Set();
            elListeners.set(type, set);
          }
          set.add(fn);
        },
        dispatch(type: string, ev: unknown = {}) {
          for (const fn of elListeners.get(type) ?? []) fn(ev);
        },
        focus() {
          node._focused = true;
        },
        showModal() {
          node.open = true;
        },
        close() {
          node.open = false;
          (node.dispatch as (t: string, ev?: unknown) => void)('close', {});
        },
        remove() {},
      };
      return node;
    };

    const head = makeEl('head');
    let throwQuerySelector = false;
    const dispatchDoc = (ev: Record<string, unknown>) => {
      for (const fn of listeners.get(String(ev.type ?? '')) ?? []) fn(ev);
      return true;
    };
    const fakeDoc: Record<string, unknown> = {
      head,
      body: makeEl('body'),
      documentElement: { classList: { contains: () => false } },
      activeElement: null,
      createElement: (tag: string) => makeEl(tag),
      createDocumentFragment: () => makeEl('fragment'),
      getElementById: () => null,
      querySelector: () => {
        if (throwQuerySelector) throw new Error('boom selector');
        return null;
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
      dispatchEvent: dispatchDoc,
    };
    const rootEl = makeEl('div');
    rootEl.ownerDocument = fakeDoc;
    rootEl.closest = () => {
      if (throwQuerySelector) throw new Error('boom closest');
      return null;
    };

    const origCustomEvent = globalThis.CustomEvent;
    vi.stubGlobal('document', fakeDoc);
    vi.stubGlobal(
      'CustomEvent',
      class {
        type: string;
        detail: unknown;
        constructor(type: string, init?: { detail?: unknown }) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
    );

    try {
      const mounted = worldLabPanel.mount({
        el: rootEl as unknown as HTMLElement,
        api: {} as never,
        toast: () => {},
        state: {} as never,
        invalidate: () => {},
        set: () => {},
      });
      dispatchDoc({
        type: WORLD_LAB_EVENT,
        detail: {
          active: true,
          currentHref: 'https://arcward.app/w/brightwater?flags=world-lab',
          selection: { preset: 'open-ring', ends: 'rim', bands: 1, generator: 'ring-v1' },
        },
      });

      const [openBtn, dialog] = rootEl.children as [
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      expect((openBtn.getAttribute as (k: string) => string)('aria-keyshortcuts')).toBe(
        'Alt+Shift+0',
      );

      // Old Alt+Shift+W does NOT open World Lab (reserved for starwell-beams).
      dispatchDoc({
        type: 'keydown',
        code: 'KeyW',
        key: 'W',
        altKey: true,
        shiftKey: true,
        preventDefault() {},
      });
      expect(dialog.open).toBe(false);

      // IME keyCode 229 is ignored even on Digit0.
      dispatchDoc({
        type: 'keydown',
        code: 'Digit0',
        key: '0',
        keyCode: 229,
        altKey: true,
        shiftKey: true,
        preventDefault() {},
      });
      expect(dialog.open).toBe(false);

      // Throwing composedPath() and throwing querySelector/closest do not throw or break Alt+Shift+0.
      throwQuerySelector = true;
      let prevented = false;
      dispatchDoc({
        type: 'keydown',
        code: 'Digit0',
        key: '0',
        altKey: true,
        shiftKey: true,
        composedPath() {
          throw new Error('detached');
        },
        preventDefault() {
          prevented = true;
        },
      });
      expect(prevented).toBe(true);
      expect(dialog.open).toBe(true);
      expect((openBtn.getAttribute as (k: string) => string)('aria-expanded')).toBe('true');

      // Direct dialog.close() fires 'close' event -> clears aria-expanded and restores focus.
      openBtn._focused = false;
      (dialog.close as () => void)();
      expect((openBtn.getAttribute as (k: string) => string)('aria-expanded')).toBe('false');
      expect(openBtn._focused).toBe(true);

      mounted?.destroy?.();
    } finally {
      vi.unstubAllGlobals();
      void origCustomEvent;
    }
  });
});
