import { describe, expect, it, vi } from 'vitest';
import { h, setAttr, setText } from './dom.ts';
import { mountUi } from './mount.ts';
import type { UiApi } from './types.ts';

class StubClassList {
  private readonly set = new Set<string>();
  add(...names: string[]) {
    for (const n of names) this.set.add(n);
  }
  remove(...names: string[]) {
    for (const n of names) this.set.delete(n);
  }
  toggle(name: string, force?: boolean) {
    if (force === undefined) {
      if (this.set.has(name)) this.set.delete(name);
      else this.set.add(name);
    } else if (force) {
      this.set.add(name);
    } else {
      this.set.delete(name);
    }
  }
  contains(name: string) {
    return this.set.has(name);
  }
}

class StubElement extends EventTarget {
  readonly classList = new StubClassList();
  readonly style = { setProperty: () => {} };
  readonly dataset: Record<string, string> = {};
  readonly children: StubElement[] = [];
  private readonly attrs = new Map<string, string>();
  className = '';
  textContent = '';
  hidden = false;
  type = '';
  readonly tagName: string;
  ownerDocument: StubDocument;
  constructor(tagName: string, doc: StubDocument) {
    super();
    this.tagName = tagName;
    this.ownerDocument = doc;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
  append(...nodes: (Node | string)[]) {
    for (const n of nodes) {
      if (n && typeof n === 'object') this.children.push(n as unknown as StubElement);
    }
  }
  remove() {}
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  closest() {
    return null;
  }
  contains(node: unknown) {
    return node === this;
  }
}

class StubDocument extends EventTarget {
  modalSelectorHit: string | null = null;
  activeElement: unknown = null;
  pointerLockElement: unknown = null;
  readonly documentElement = { dataset: {} };
  readonly defaultView = { location: { search: '' } };
  createElement(tag: string) {
    return new StubElement(tag.toUpperCase(), this);
  }
  querySelector(sel: string) {
    if (this.modalSelectorHit && sel === this.modalSelectorHit) {
      return new StubElement('DIV', this);
    }
    return null;
  }
}

function makeApi(overrides: Partial<UiApi> = {}): UiApi {
  return {
    initial: {
      view: null,
      ring: null,
      timeScale: 1,
      paused: false,
      dayFraction: 0.5,
      telemetry: undefined,
      address: undefined,
    } as unknown as UiApi['initial'],
    setTimeScale: vi.fn(),
    setPaused: vi.fn(),
    switchPreset: vi.fn(),
    toggleDev: vi.fn(),
    releaseGameInput: vi.fn(),
    ...overrides,
  } as unknown as UiApi;
}

describe('ui core dom & mount guards', () => {
  it('guards nullish elements and coerces primitive text/attrs in dom.ts', () => {
    const attrs = new Map<string, string>();
    const fakeEl = {
      textContent: 'init',
      getAttribute: (k: string) => attrs.get(k) ?? null,
      setAttribute: (k: string, v: string) => {
        attrs.set(k, v);
      },
    } as unknown as HTMLElement;
    setText(null as unknown as Node, 'x');
    setAttr(null as unknown as Element, 'role', 'status');
    setText(fakeEl, 42 as unknown as string);
    setAttr(fakeEl, 'tabindex', -1 as unknown as string);
    expect(fakeEl.textContent).toBe('42');
    expect(attrs.get('tabindex')).toBe('-1');

    const origDoc = globalThis.document;
    globalThis.document = new StubDocument() as unknown as Document;
    try {
      const el = h('div', null as never);
      expect(el.tagName).toBe('DIV');
    } finally {
      globalThis.document = origDoc;
    }
  });

  it('rejects nullish root/doc, filters bad panel options, and enforces compose/modal/ARIA hotkey & destroy guards', () => {
    expect(() => mountUi(null as unknown as HTMLElement, makeApi())).toThrow(TypeError);
    expect(() => mountUi({ ownerDocument: null } as unknown as HTMLElement, makeApi())).toThrow(
      TypeError,
    );

    const doc = new StubDocument();
    const root = doc.createElement('div');
    const api = makeApi({
      setCraftTier: vi.fn(),
    });
    const handle = mountUi(root as unknown as HTMLElement, api, {
      panels: [null as never],
    });

    // IME composition must suppress overlay hotkeys.
    const composing = Object.assign(new Event('keydown'), {
      code: 'KeyH',
      isComposing: true,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
    });
    doc.dispatchEvent(composing);

    // Visible [aria-modal="true"]:not([hidden]) blocks KeyG, while hidden modal (not matched) does not.
    doc.modalSelectorHit = '[aria-modal="true"]:not([hidden])';
    doc.dispatchEvent(
      Object.assign(new Event('keydown'), {
        code: 'KeyG',
        isComposing: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
      }),
    );
    expect(api.setCraftTier).not.toHaveBeenCalled();

    // Shadow DOM target via composedPath()[0] and ARIA role="textbox" block hotkeys.
    doc.modalSelectorHit = null;
    doc.dispatchEvent(
      Object.assign(new Event('keydown'), {
        code: 'KeyG',
        composedPath: () => [{ getAttribute: (k: string) => (k === 'role' ? 'textbox' : null) }],
        isComposing: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
      }),
    );
    expect(api.setCraftTier).not.toHaveBeenCalled();

    // Valid KeyG reaches setCraftTier, and throwing removeEventListener during destroy() stays isolated.
    doc.dispatchEvent(
      Object.assign(new Event('keydown'), {
        code: 'KeyG',
        isComposing: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
      }),
    );
    expect(api.setCraftTier).toHaveBeenCalledTimes(1);

    doc.removeEventListener = () => {
      throw new Error('removeListener boom');
    };
    expect(() => handle.destroy()).not.toThrow();
    expect(() => handle.destroy()).not.toThrow();
  });
});
