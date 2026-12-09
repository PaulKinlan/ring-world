import { describe, expect, it, vi } from 'vitest';
import { setAttr, setText } from './dom.ts';
import { mountUi } from './mount.ts';
import { fakeApi } from './testing.ts';
import type { Panel } from './types.ts';

type Listener = (ev: unknown) => void;

class StubNode {
  tagName: string;
  className = '';
  hidden = false;
  title = '';
  type = '';
  textContent = '';
  dataset: Record<string, string> = {};
  readonly children: StubNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Set<Listener>>();
  readonly styleProps = new Map<string, string>();
  readonly style = {
    setProperty: (k: string, v: string) => {
      this.styleProps.set(k, v);
    },
  };
  readonly classList = {
    classes: new Set<string>(),
    add: (...names: string[]) => {
      for (const n of names) this.classList.classes.add(n);
    },
    remove: (...names: string[]) => {
      for (const n of names) this.classList.classes.delete(n);
    },
    toggle: (name: string, force?: boolean) => {
      const next = force ?? !this.classList.classes.has(name);
      if (next) this.classList.classes.add(name);
      else this.classList.classes.delete(name);
      return next;
    },
    contains: (name: string) => this.classList.classes.has(name),
  };
  parent: StubNode | null = null;
  ownerDocument: StubDoc;

  constructor(tag: string, ownerDocument: StubDoc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  append(...nodes: StubNode[]): void {
    for (const n of nodes) {
      n.parent = this;
      this.children.push(n);
    }
  }

  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }

  contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev: Record<string, unknown>): boolean {
    let defaultPrevented = false;
    const eventObj = {
      ...ev,
      target: ev.target ?? this,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {},
    };
    for (const fn of [...(this.listeners.get(String(ev.type ?? '')) ?? [])]) {
      fn(eventObj);
    }
    return !defaultPrevented;
  }

  querySelectorAll(): StubNode[] {
    return [];
  }

  querySelector(): null {
    return null;
  }
}

class StubDoc {
  modalSelectorHit = false;
  activeElement: unknown = null;
  pointerLockElement: unknown = null;
  documentElement = { dataset: {} as Record<string, string> };
  defaultView = { location: { search: '' } };
  readonly listeners = new Map<string, Set<Listener>>();

  createElement(tag: string): StubNode {
    return new StubNode(tag, this);
  }

  querySelector(selector: string): object | null {
    if (selector.includes('[aria-modal="true"]') && this.modalSelectorHit) return {};
    return null;
  }

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  emit(type: string, ev: Record<string, unknown>): { defaultPrevented: boolean } {
    let defaultPrevented = Boolean(ev.defaultPrevented);
    const eventObj = {
      ...ev,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {},
    };
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(eventObj);
    }
    return { defaultPrevented };
  }
}

describe('mountUi & dom defensive guards', () => {
  it('throws clear TypeError on invalid root/ownerDocument and guards dom helpers', () => {
    expect(() => mountUi(null as unknown as HTMLElement, fakeApi())).toThrow(TypeError);
    expect(() => mountUi({} as unknown as HTMLElement, fakeApi())).toThrow(TypeError);

    expect(() => setText(null as unknown as Node, 'x')).not.toThrow();
    expect(() => setAttr(null as unknown as Element, 'aria-label', 'x')).not.toThrow();
    const doc = new StubDoc();
    const el = doc.createElement('div');
    setAttr(el as unknown as Element, 'data-k', 42 as unknown as string);
    expect(el.getAttribute('data-k')).toBe('42');
  });

  it('isolates throwing panel mount(), render(), setVisible(), records(), and destroy()', () => {
    const doc = new StubDoc();
    const root = doc.createElement('div');
    const calls: string[] = [];

    const badMountPanel: Panel = {
      id: 'bad-mount',
      area: 'top-left',
      order: 0,
      mount() {
        throw new Error('mount boom');
      },
    };
    const badRuntimePanel: Panel = {
      id: 'bad-runtime',
      area: 'top-left',
      order: 1,
      toggled: true,
      mount() {
        return {
          render() {
            throw new Error('render boom');
          },
          setVisible() {
            throw new Error('visible boom');
          },
          records() {
            throw new Error('records boom');
          },
          destroy() {
            throw new Error('destroy boom');
          },
        };
      },
    };
    const healthySibling: Panel = {
      id: 'healthy',
      area: 'top-left',
      order: 2,
      toggled: true,
      mount() {
        return {
          render() {
            calls.push('render');
          },
          setVisible(v) {
            calls.push(`visible:${v}`);
          },
          records() {
            calls.push('records');
          },
          destroy() {
            calls.push('destroy');
          },
        };
      },
    };

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const ui = mountUi(root as unknown as HTMLElement, fakeApi({ dev: true }), {
        panels: [badMountPanel, badRuntimePanel, healthySibling],
      });
      expect(calls).toContain('visible:true');
      expect(calls).toContain('render');

      // Failed panel mount removed its orphaned <section> shell.
      expect(
        root.children[0]?.children.some((c) =>
          c.children.some((p) => p.dataset.panel === 'bad-mount'),
        ),
      ).toBe(false);

      ui.sink.write([{ k: 'error', th: 'main', t: 1, msg: 'test' }]);
      expect(calls).toContain('records');

      ui.destroy();
      // Double destroy is a clean no-op and sibling destroy still executed.
      ui.destroy();
      expect(calls).toContain('destroy');
      expect(root.children.length).toBe(0);
      expect(doc.listeners.get('keydown')?.size ?? 0).toBe(0);
      expect(errSpy).toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });

  it('blocks hotkeys during IME composition, Shadow DOM / ARIA textboxes, and [aria-modal="true"]', () => {
    const doc = new StubDoc();
    const root = doc.createElement('div');
    const switchPreset = vi.fn();
    const ui = mountUi(
      root as unknown as HTMLElement,
      fakeApi({
        presets: [
          { id: 'great', name: 'Great' },
          { id: 'small', name: 'Small' },
        ],
        switchPreset,
      }),
      { panels: [] },
    );

    // IME composing keydown must not toggle clean view or switch presets.
    doc.emit('keydown', { code: 'KeyH', key: 'h', isComposing: true });
    expect(root.children[0]?.classList.contains('aw-clean')).toBe(false);

    // Shadow DOM inner input exposed via composedPath()[0] suppresses hotkeys.
    const innerInput = {
      tagName: 'INPUT',
      type: 'text',
      isContentEditable: false,
      getAttribute: () => null,
    };
    doc.emit('keydown', {
      code: 'Digit1',
      key: '1',
      target: { tagName: 'AW-CUSTOM' },
      composedPath: () => [innerInput],
    });
    expect(switchPreset).not.toHaveBeenCalled();

    // Non-<dialog> [aria-modal="true"] blocks hotkeys.
    doc.modalSelectorHit = true;
    doc.emit('keydown', { code: 'Digit1', key: '1' });
    doc.emit('keydown', { code: 'KeyH', key: 'h' });
    expect(switchPreset).not.toHaveBeenCalled();
    expect(root.children[0]?.classList.contains('aw-clean')).toBe(false);

    doc.modalSelectorHit = false;
    doc.emit('keydown', { code: 'Digit1', key: '1' });
    expect(switchPreset).toHaveBeenCalledTimes(1);

    ui.destroy();
  });
});
