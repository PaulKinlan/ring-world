// Pure-Node unit tests for core `@arcward/ui` DOM helpers (`packages/ui/src/dom.ts`).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collapsibleHeader, h, setAttr, setText, uid } from './dom.ts';

class FakeEl {
  readonly tagName: string;
  readonly attrs = new Map<string, string>();
  readonly children: (FakeEl | string)[] = [];
  readonly listeners = new Map<string, Set<() => void>>();
  textContent = '';
  setTextCount = 0;
  setAttrCount = 0;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(v: string) {
    this.attrs.set('id', v);
  }
  get hidden(): boolean {
    return this.attrs.has('hidden');
  }
  set hidden(v: boolean) {
    if (v) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }
  setAttribute(k: string, v: string): void {
    this.setAttrCount++;
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  append(...nodes: (FakeEl | string)[]): void {
    for (const n of nodes) {
      this.children.push(n);
      if (typeof n === 'string') this.textContent += n;
    }
  }
  addEventListener(type: string, fn: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  click(): void {
    for (const fn of this.listeners.get('click') ?? []) fn();
  }
}

describe('dom helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds elements safely even on nullish/array attrs, avoids redundant writes, and sanitizes uid prefixes', () => {
    vi.stubGlobal('document', {
      createElement: (tag: string) => new FakeEl(tag),
    } as unknown as Document);

    const el = h(
      'div',
      { id: 'box', hidden: true, disabled: false, title: undefined, tabindex: 0 },
      'hello',
    ) as unknown as FakeEl;
    expect(el.getAttribute('id')).toBe('box');
    expect(el.getAttribute('hidden')).toBe('');
    expect(el.getAttribute('disabled')).toBeNull();
    expect(el.getAttribute('title')).toBeNull();
    expect(el.getAttribute('tabindex')).toBe('0');
    expect(el.textContent).toBe('hello');

    // Nullish/array attrs degrade safely without throwing.
    expect(() => h('span', null as never)).not.toThrow();
    expect(() => h('span', [] as never)).not.toThrow();

    // setText and setAttr skip redundant mutations and ignore nullish nodes.
    const beforeAttr = el.setAttrCount;
    setAttr(el as unknown as Element, 'id', 'box');
    expect(el.setAttrCount).toBe(beforeAttr);
    setAttr(el as unknown as Element, 'id', 'box2');
    expect(el.setAttrCount).toBe(beforeAttr + 1);
    setText(el as unknown as Node, 'hello');
    expect(el.textContent).toBe('hello');
    expect(() => setText(null as never, 'x')).not.toThrow();
    expect(() => setAttr(null as never, 'x', 'y')).not.toThrow();

    // uid sanitizes unsafe prefix tokens and produces strictly unique valid IDs.
    const id1 = uid('bad prefix / \u0007');
    const id2 = uid(null as never);
    expect(id1).toMatch(/^aw-bad-prefix-\d+$/);
    expect(id2).toMatch(/^aw-id-\d+$/);
    expect(id1).not.toBe(id2);
  });

  it('wires accessible collapsibleHeader disclosure state cleanly and coerces non-boolean expanded inputs', () => {
    vi.stubGlobal('document', {
      createElement: (tag: string) => new FakeEl(tag),
    } as unknown as Document);

    const body = h('div') as unknown as FakeEl;
    const header = collapsibleHeader('Controls', body as unknown as HTMLElement, false);
    expect(body.id).toMatch(/^aw-body-\d+$/);
    expect(header.isExpanded()).toBe(false);
    expect(body.hidden).toBe(true);
    expect(header.button.getAttribute('aria-expanded')).toBe('false');
    expect(header.button.getAttribute('aria-controls')).toBe(body.id);

    (header.button as unknown as FakeEl).click();
    expect(header.isExpanded()).toBe(true);
    expect(body.hidden).toBe(false);
    expect(header.button.getAttribute('aria-expanded')).toBe('true');

    header.setExpanded(undefined as unknown as boolean);
    expect(header.isExpanded()).toBe(false);
    expect(header.button.getAttribute('aria-expanded')).toBe('false');
  });
});
