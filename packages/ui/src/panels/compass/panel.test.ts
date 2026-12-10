// Pure-Node lifecycle, Clean View, ref-counted style, and malformed-address guards for
// `packages/ui/src/panels/compass/panel.ts`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, { COMPASS_CSS, COMPASS_STYLE_ID } from './panel.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly style: Record<string, string> = {};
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
  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(v: string) {
    this.attrs.set('class', v);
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
  readonly documentElement: FakeNode;
  readonly head: FakeNode;
  readonly body: FakeNode;

  constructor() {
    this.documentElement = new FakeNode(this, 'html');
    this.head = new FakeNode(this, 'head');
    this.body = new FakeNode(this, 'body');
    this.documentElement.append(this.head, this.body);
  }
  createElement(tag: string): FakeNode {
    return new FakeNode(this, tag);
  }
  getElementById(id: string): FakeNode | null {
    return this.documentElement.findAll((n) => n.id === id)[0] ?? null;
  }
}

function makeState(look?: [number, number]): UiState {
  return {
    ring: {
      name: 'brightwater',
      ringClass: 'great',
      radiusM: 95_300_000,
      widthM: 1_600_000,
      dayLengthS: 30 * 3600,
      gravityG: 0.99,
    },
    address: { ring: 'brightwater', overrides: { ringClass: 'great' }, look, flags: [] },
    dayFraction: 0.5,
    timeScale: 1,
    mode: 'walk',
    survey: null,
  };
}

describe('compass/panel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important Clean View, reduced-motion, and trailing forced-colors CSS coverage', () => {
    expect(COMPASS_CSS).not.toContain('!important');
    expect(COMPASS_CSS).toContain('.aw-panel.aw-p-compass[hidden]');
    expect(COMPASS_CSS).toContain('.aw-ui.aw-phone .aw-panel.aw-p-compass');
    expect(COMPASS_CSS).toContain('html.aw-clean .aw-panel.aw-p-compass');
    expect(COMPASS_CSS).toContain('body.aw-clean .aw-panel.aw-p-compass');
    expect(COMPASS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-compass');
    expect(COMPASS_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-compass');
    expect(COMPASS_CSS).toContain('.aw-clean .aw-panel.aw-p-compass');
    expect(COMPASS_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    const fcIndex = COMPASS_CSS.indexOf('@media (forced-colors: active)');
    const rmIndex = COMPASS_CSS.indexOf('@media (prefers-reduced-motion: reduce)');
    expect(fcIndex).toBeGreaterThan(rmIndex);
    const fcBlock = COMPASS_CSS.slice(fcIndex);
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('CanvasText');
    expect(fcBlock).toContain('Highlight');
  });

  it('ref-counts head styles, guards malformed address/look payloads, and ignores render after destroy', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    const state = makeState([90, 5]);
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

    expect(doc.head.findAll((n) => n.id === COMPASS_STYLE_ID)).toHaveLength(1);
    expect(elA.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);
    expect(elB.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);

    const readoutA = elA.findAll((n) => n.className === 'aw-compass-readout')[0];
    const trackA = elA.findAll((n) => n.className === 'aw-compass-track')[0];
    expect(readoutA?.textContent).toBe('090° Rim +u');
    expect(trackA?.style.transform).toContain('translate3d(');

    // Malformed address or non-array / non-finite look values degrade safely to 000° Spinward.
    state.address = null as unknown as UiState['address'];
    instA.render?.(new Set(['address']));
    expect(readoutA?.textContent).toBe('000° Spinward');

    state.address = {
      ring: 'brightwater',
      overrides: {},
      look: 'bad' as unknown as [number, number],
      flags: [],
    };
    instA.render?.(new Set(['address']));
    expect(readoutA?.textContent).toBe('000° Spinward');

    state.address = { ring: 'brightwater', overrides: {}, look: [180, 0], flags: [] };
    instA.render?.(new Set(['address']));
    expect(readoutA?.textContent).toBe('180° Anti-spin');

    // Prototype-inherited `look` and array `address` must be ignored rather than walking the prototype chain.
    const inheritedAddr = Object.create({ look: [270, 0] }) as UiState['address'];
    state.address = inheritedAddr;
    instA.render?.(new Set(['address']));
    expect(readoutA?.textContent).toBe('000° Spinward');

    const arrayAddr = Object.assign([], { look: [90, 0] }) as unknown as UiState['address'];
    state.address = arrayAddr;
    instA.render?.(new Set(['address']));
    expect(readoutA?.textContent).toBe('000° Spinward');

    state.address = { ring: 'brightwater', overrides: {}, look: [180, 0], flags: [] };
    instA.render?.(new Set(['address']));
    expect(readoutA?.textContent).toBe('180° Anti-spin');

    // Destroy is idempotent, releases ref-counted head style only on last unmount, and blocks render.
    instA.destroy?.();
    instA.destroy?.();
    expect(doc.getElementById(COMPASS_STYLE_ID)).not.toBeNull();

    state.address = { ring: 'brightwater', overrides: {}, look: [270, 0], flags: [] };
    instA.render?.(new Set(['address']));
    expect(readoutA?.textContent).toBe('180° Anti-spin');

    instB.destroy?.();
    expect(doc.getElementById(COMPASS_STYLE_ID)).toBeNull();
  });
});
