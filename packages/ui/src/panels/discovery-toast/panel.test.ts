// Pure-Node tests for `packages/ui/src/panels/discovery-toast/panel.ts`: ref-counted head style,
// 5-selector Clean View / forced-colors CSS, malformed/non-finite discovery entry guards,
// and idempotent teardown.
import type { AtlasEntry } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, { DISCOVERY_TOAST_CSS, DISCOVERY_TOAST_STYLE_ID } from './panel.ts';

class FakeClassList {
  readonly set = new Set<string>();
  add(c: string): void {
    this.set.add(c);
  }
  remove(c: string): void {
    this.set.delete(c);
  }
  contains(c: string): boolean {
    return this.set.has(c);
  }
}

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly classList = new FakeClassList();
  readonly tagName: string;
  parent: FakeNode | null = null;
  textContent = '';

  constructor(doc: FakeDocument, tagName: string) {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(v: string) {
    this.setAttribute('id', v);
  }
  get hidden(): boolean {
    return this.attrs.has('hidden');
  }
  set hidden(v: boolean) {
    if (v) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) {
      if (typeof n === 'string') {
        this.textContent += n;
      } else {
        if (n.parent) {
          const idx = n.parent.children.indexOf(n);
          if (idx >= 0) n.parent.children.splice(idx, 1);
        }
        n.parent = this;
        this.children.push(n);
      }
    }
  }
  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }
  findAll(pred: (n: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    const visit = (n: FakeNode) => {
      if (pred(n)) out.push(n);
      for (const c of n.children) visit(c);
    };
    visit(this);
    return out;
  }
}

class FakeDocument {
  readonly rootNode: FakeNode;
  readonly documentElement: FakeNode;
  readonly head: FakeNode;
  readonly body: FakeNode;

  constructor() {
    this.rootNode = new FakeNode(this, 'html');
    this.documentElement = this.rootNode;
    this.head = new FakeNode(this, 'head');
    this.body = new FakeNode(this, 'body');
    this.rootNode.append(this.head, this.body);
  }
  createElement(tag: string): FakeNode {
    return new FakeNode(this, tag);
  }
  getElementById(id: string): FakeNode | null {
    return this.rootNode.findAll((n) => n.id === id)[0] ?? null;
  }
}

function makeState(latestDiscovery?: AtlasEntry | null): UiState {
  return {
    ring: {
      name: 'brightwater',
      ringClass: 'class-b',
      radiusM: 1e6,
      widthM: 1e4,
      dayLengthS: 86_400,
      gravityG: 1,
    },
    address: { ring: 'brightwater', overrides: {}, flags: [] },
    dayFraction: 0.25,
    timeScale: 1,
    mode: 'walk',
    survey: null,
    latestDiscovery,
  };
}

describe('discovery-toast/panel hardening', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important 5-selector Clean View, prefers-reduced-motion, and forced-colors CSS', () => {
    expect(DISCOVERY_TOAST_CSS).not.toContain('!important');
    expect(DISCOVERY_TOAST_CSS).toContain('html.aw-clean .aw-panel.aw-p-discovery-toast');
    expect(DISCOVERY_TOAST_CSS).toContain('body.aw-clean .aw-panel.aw-p-discovery-toast');
    expect(DISCOVERY_TOAST_CSS).toContain(
      'body:has(.aw-ui.aw-clean) .aw-panel.aw-p-discovery-toast',
    );
    expect(DISCOVERY_TOAST_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-discovery-toast');
    expect(DISCOVERY_TOAST_CSS).toContain('.aw-clean .aw-panel.aw-p-discovery-toast');
    expect(DISCOVERY_TOAST_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(DISCOVERY_TOAST_CSS).toContain('@media (forced-colors: active)');
    expect(DISCOVERY_TOAST_CSS).toContain('forced-color-adjust: auto');
  });

  it('hoists ref-counted head style lazily, handles non-finite/array discoveries safely, and tears down idempotently', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    const state = makeState(null);
    const api: UiApi = {
      presets: [],
      initial: state,
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
    };

    const elA = doc.createElement('section');
    const elB = doc.createElement('section');
    doc.body.append(elA, elB);

    const instA = panel.mount({
      api,
      state,
      el: elA as unknown as HTMLElement,
      set() {},
      toast() {},
    } as unknown as PanelContext);
    const instB = panel.mount({
      api,
      state,
      el: elB as unknown as HTMLElement,
      set() {},
      toast() {},
    } as unknown as PanelContext);

    // Explore disabled -> zero style injected.
    instA.render?.(new Set(['latestDiscovery']));
    expect(doc.getElementById(DISCOVERY_TOAST_STYLE_ID)).toBeNull();

    // Enable explore -> ref-counted head style injected once, zero inline <style>.
    state.address = { ...state.address, flags: ['ui-atlas-and-waypoints'] };
    instA.render?.(new Set(['address']));
    instB.render?.(new Set(['address']));
    expect(doc.head.findAll((n) => n.id === DISCOVERY_TOAST_STYLE_ID)).toHaveLength(1);
    expect(elA.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);

    // Array payload ignored safely without throwing.
    state.latestDiscovery = [] as unknown as AtlasEntry;
    expect(() => instA.render?.(new Set(['latestDiscovery']))).not.toThrow();

    // Non-finite nameSeed / atMs still render a valid name cleanly.
    state.latestDiscovery = {
      ref: { i: 1, j: 2, id: 3 },
      kind: 'peak',
      nameSeed: Number.NaN,
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      atMs: Number.NaN,
      how: 'arrived',
    };
    expect(() => instA.render?.(new Set(['latestDiscovery']))).not.toThrow();
    const card = elA.findAll((n) => n.getAttribute('class') === 'aw-disc-card')[0];
    expect(card?.hidden).toBe(false);

    // Idempotent destroy preserves shared head style until last instance destroys.
    instA.destroy?.();
    instA.destroy?.();
    expect(doc.getElementById(DISCOVERY_TOAST_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.getElementById(DISCOVERY_TOAST_STYLE_ID)).toBeNull();
  });
});
