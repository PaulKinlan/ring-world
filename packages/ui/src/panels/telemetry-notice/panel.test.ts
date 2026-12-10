// Pure-Node accessibility, ref-counted head style, same-origin URL, and IME Escape tests for
// `packages/ui/src/panels/telemetry-notice/panel.ts`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, {
  syncTelemetryUrl,
  TELEMETRY_NOTICE_CSS,
  TELEMETRY_NOTICE_STYLE_ID,
} from './panel.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Set<(ev: FakeKeyEvent) => void>>();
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
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) {
      if (typeof n === 'string') this.textContent += n;
      else {
        if (n.parent) {
          const i = n.parent.children.indexOf(n);
          if (i >= 0) n.parent.children.splice(i, 1);
        }
        n.parent = this;
        this.children.push(n);
      }
    }
  }
  remove(): void {
    if (!this.parent) return;
    const i = this.parent.children.indexOf(this);
    if (i >= 0) this.parent.children.splice(i, 1);
    this.parent = null;
  }
  addEventListener(type: string, fn: (ev: FakeKeyEvent) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: FakeKeyEvent) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: FakeKeyEvent): void {
    for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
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

class FakeKeyEvent {
  readonly type: string;
  readonly key: string;
  readonly isComposing: boolean;
  readonly keyCode: number;
  defaultPrevented: boolean;
  constructor(
    type: string,
    init?: { key?: string; isComposing?: boolean; keyCode?: number; defaultPrevented?: boolean },
  ) {
    this.type = type;
    this.key = init?.key ?? '';
    this.isComposing = init?.isComposing ?? false;
    this.keyCode = init?.keyCode ?? 0;
    this.defaultPrevented = init?.defaultPrevented ?? false;
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

class FakeDocument {
  readonly rootNode: FakeNode;
  readonly documentElement: FakeNode;
  readonly head: FakeNode;
  readonly body: FakeNode;
  readonly defaultView = null;
  activeElement: FakeNode | null = null;
  cookie = '';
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

const BASE_STATE: UiState = {
  ring: {
    name: 'amber-reach',
    ringClass: 'great',
    radiusM: 95_300_000,
    widthM: 1_600_000,
    dayLengthS: 30 * 3600,
    gravityG: 0.99,
  },
  address: { ring: 'amber-reach', overrides: {}, look: [0, 0], flags: [] },
  dayFraction: 0.25,
  timeScale: 1,
  mode: 'walk',
  survey: null,
};

describe('telemetry-notice/panel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important 5-selector Clean View, focus-visible, reduced-motion, and complete forced-colors CSS', () => {
    expect(TELEMETRY_NOTICE_CSS).not.toContain('!important');
    expect(TELEMETRY_NOTICE_CSS).toContain(':focus-visible');
    expect(TELEMETRY_NOTICE_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(TELEMETRY_NOTICE_CSS).toContain('html.aw-clean .aw-panel.aw-p-telemetry-notice');
    expect(TELEMETRY_NOTICE_CSS).toContain('body.aw-clean .aw-panel.aw-p-telemetry-notice');
    expect(TELEMETRY_NOTICE_CSS).toContain(
      'body:has(.aw-ui.aw-clean) .aw-panel.aw-p-telemetry-notice',
    );
    expect(TELEMETRY_NOTICE_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-telemetry-notice');
    expect(TELEMETRY_NOTICE_CSS).toContain('.aw-clean .aw-panel.aw-p-telemetry-notice');
    expect(TELEMETRY_NOTICE_CSS).toContain('overflow-wrap: anywhere');
    expect(TELEMETRY_NOTICE_CSS).toContain('@media (forced-colors: active)');
    const fc = TELEMETRY_NOTICE_CSS.slice(
      TELEMETRY_NOTICE_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fc).toContain('forced-color-adjust: auto');
    expect(fc).toContain('Canvas');
    expect(fc).toContain('ButtonFace');
    expect(fc).toContain('GrayText');
    expect(fc).toContain('Highlight');
  });

  it('validates same-origin http(s) URLs and collapses protocol-relative paths in syncTelemetryUrl', () => {
    const doc = new FakeDocument();
    expect(
      syncTelemetryUrl(false, doc as unknown as Document, {
        href: 'https://arcward.app//evil.example/r/amber?foo=1#cam',
        pathname: '//evil.example/r/amber',
        search: '?foo=1',
        hash: '#cam',
      }),
    ).toBe('/evil.example/r/amber?foo=1&telemetry=off#cam');

    expect(
      syncTelemetryUrl(false, doc as unknown as Document, {
        href: 'javascript:alert(1)',
        pathname: '',
        search: '',
        hash: '',
      }),
    ).toBeNull();
    expect(
      syncTelemetryUrl(false, doc as unknown as Document, {
        href: 'about:srcdoc',
        pathname: '',
        search: '',
        hash: '',
      }),
    ).toBeNull();
    expect(syncTelemetryUrl(false, doc as unknown as Document, null)).toBeNull();
  });

  it('ref-counts head styles with zero inline <style>, guards IME Escape, and tears down idempotently', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);
    const store = new Map<string, string>();
    const api: UiApi = {
      presets: [],
      initial: BASE_STATE,
      dev: false,
      telemetry: true,
      gpc: false,
      storage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
      },
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
    };

    const elA = doc.createElement('section');
    const elB = doc.createElement('section');
    doc.body.append(elA, elB);

    const instA = panel.mount({
      api,
      state: BASE_STATE,
      el: elA as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);
    const instB = panel.mount({
      api,
      state: BASE_STATE,
      el: elB as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);

    expect(doc.head.findAll((n) => n.id === TELEMETRY_NOTICE_STYLE_ID)).toHaveLength(1);
    expect(elA.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);

    const cardA = elA.findAll((n) => n.getAttribute('class') === 'aw-privacy-card')[0] as FakeNode;
    expect(cardA.hidden).toBe(false);

    // Escape during IME composition or defaultPrevented must not close the privacy card.
    elA.dispatchEvent(new FakeKeyEvent('keydown', { key: 'Escape', isComposing: true }));
    expect(cardA.hidden).toBe(false);
    elA.dispatchEvent(new FakeKeyEvent('keydown', { key: 'Escape', keyCode: 229 }));
    expect(cardA.hidden).toBe(false);
    elA.dispatchEvent(new FakeKeyEvent('keydown', { key: 'Escape', defaultPrevented: true }));
    expect(cardA.hidden).toBe(false);

    // Normal Escape closes the card cleanly.
    elA.dispatchEvent(new FakeKeyEvent('keydown', { key: 'Escape' }));
    expect(cardA.hidden).toBe(true);

    instA.destroy?.();
    instA.destroy?.();
    expect(doc.getElementById(TELEMETRY_NOTICE_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.getElementById(TELEMETRY_NOTICE_STYLE_ID)).toBeNull();
  });
});
