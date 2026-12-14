// Pure-Node regression tests proving `observeAreaHeight` in `mountUi` reads `ResizeObserverEntry`
// box sizes without touching `el.offsetHeight` (avoiding forced full-tree style recalc, #6249).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountUi } from './mount.ts';
import { fakeApi } from './testing.ts';

class FakeStyle {
  readonly props = new Map<string, string>();
  setProperty(name: string, value: string): void {
    this.props.set(name, value);
  }
  getPropertyValue(name: string): string {
    return this.props.get(name) ?? '';
  }
}

class FakeClassList {
  private readonly set = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.set.has(token);
    if (next) this.set.add(token);
    else this.set.delete(token);
    return next;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class FakeNode {
  readonly tagName: string;
  readonly style = new FakeStyle();
  readonly classList = new FakeClassList();
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  private _className = '';
  textContent = '';
  id = '';
  hidden = false;
  dataset: Record<string, string> = {};
  ownerDocument: unknown = null;
  offsetHeightReads = 0;
  mockOffsetHeight = 0;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get className(): string {
    return this._className;
  }
  set className(v: string) {
    this._className = v;
    for (const tok of v.split(/\s+/).filter(Boolean)) {
      this.classList.add(tok);
    }
  }
  get offsetHeight(): number {
    this.offsetHeightReads += 1;
    return this.mockOffsetHeight;
  }
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) {
      if (typeof n !== 'string') this.children.push(n);
    }
  }
  prepend(...nodes: (FakeNode | string)[]): void {
    for (const n of [...nodes].reverse()) {
      if (typeof n !== 'string') this.children.unshift(n);
    }
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  contains(): boolean {
    return false;
  }
  remove(): void {}
  querySelector(): null {
    return null;
  }
  querySelectorAll(): FakeNode[] {
    return [];
  }
}

function createFakeDom() {
  const head = new FakeNode('head');
  const body = new FakeNode('body');
  const documentElement = new FakeNode('html');
  const root = new FakeNode('div');
  const doc = {
    head,
    body,
    documentElement,
    activeElement: null,
    pointerLockElement: null,
    createElement: (tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => text,
    querySelector: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  root.ownerDocument = doc;
  head.ownerDocument = doc;
  body.ownerDocument = doc;
  return { doc, root };
}

describe('mountUi observeAreaHeight ResizeObserver fast path (#6249)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads borderBoxSize / contentRect without triggering el.offsetHeight forced layout', () => {
    const { doc, root } = createFakeDom();
    const observed: Array<{
      target: FakeNode;
      cb: ResizeObserverCallback;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];

    class MockResizeObserver {
      private readonly cb: ResizeObserverCallback;
      readonly disconnect = vi.fn();
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element): void {
        observed.push({
          target: target as unknown as FakeNode,
          cb: this.cb,
          disconnect: this.disconnect,
        });
      }
      unobserve(): void {}
    }

    vi.stubGlobal('document', doc);
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    const ui = mountUi(root as unknown as HTMLElement, fakeApi(), { panels: [] });
    const host = root.children[0] as FakeNode;
    expect(observed).toHaveLength(2);

    const br = observed.find((o) => o.target.classList.contains('aw-bottom-right'));
    const tl = observed.find((o) => o.target.classList.contains('aw-top-left'));
    expect(br).toBeDefined();
    expect(tl).toBeDefined();
    if (!br || !tl) throw new Error('Expected bottom-right and top-left ResizeObservers');

    br.target.mockOffsetHeight = 121;
    tl.target.mockOffsetHeight = 85;

    // 1. borderBoxSize path: zero el.offsetHeight reads across both areas.
    br.cb(
      [{ borderBoxSize: [{ blockSize: 120.2 }] } as unknown as ResizeObserverEntry],
      {} as ResizeObserver,
    );
    tl.cb(
      [{ borderBoxSize: [{ blockSize: 84.7 }] } as unknown as ResizeObserverEntry],
      {} as ResizeObserver,
    );

    expect(br.target.offsetHeightReads).toBe(0);
    expect(tl.target.offsetHeightReads).toBe(0);
    expect(host.style.getPropertyValue('--aw-br-h')).toBe('129px');
    expect(host.style.getPropertyValue('--aw-tl-h')).toBe('99px');

    // 2. contentRect fallback path (no borderBoxSize): still zero el.offsetHeight reads.
    br.cb(
      [{ contentRect: { height: 64.1 } } as unknown as ResizeObserverEntry],
      {} as ResizeObserver,
    );
    expect(br.target.offsetHeightReads).toBe(0);
    expect(host.style.getPropertyValue('--aw-br-h')).toBe('73px');

    // 3. Synthetic empty-entries fallback: reads el.offsetHeight cleanly.
    br.target.mockOffsetHeight = 50;
    br.cb([], {} as ResizeObserver);
    expect(br.target.offsetHeightReads).toBe(1);
    expect(host.style.getPropertyValue('--aw-br-h')).toBe('58px');

    ui.destroy();
    expect(br.disconnect).toHaveBeenCalledTimes(1);
    expect(tl.disconnect).toHaveBeenCalledTimes(1);
  });
});
