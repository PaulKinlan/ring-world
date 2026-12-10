// Pure-Node tests for `packages/ui/src/panels/waypoints/panel.ts`: ref-counted head style,
// Clean View / forced-colors CSS, control-char label sanitization, throwing hook isolation,
// and idempotent teardown.
import { CIRC_QUANTUM_M } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, { MAX_WAYPOINT_LABEL_LEN, WAYPOINTS_CSS, WAYPOINTS_STYLE_ID } from './panel.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly tagName: string;
  parent: FakeNode | null = null;
  textContent = '';
  clientWidth = 1280;
  clientHeight = 720;
  offsetWidth = 80;
  offsetHeight = 24;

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
  toggleAttribute(k: string, force?: boolean): boolean {
    const next = force === undefined ? !this.attrs.has(k) : force;
    if (next) this.attrs.set(k, '');
    else this.attrs.delete(k);
    return next;
  }
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) {
      if (typeof n === 'string') {
        this.textContent += n;
      } else if (n.tagName === '#FRAGMENT') {
        const kids = [...n.children];
        n.children.length = 0;
        for (const c of kids) {
          c.parent = this;
          this.children.push(c);
        }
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
  readonly defaultView = {
    innerWidth: 1280,
    innerHeight: 720,
    requestAnimationFrame: vi.fn(() => 7),
    cancelAnimationFrame: vi.fn(),
  };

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
  createElementNS(_ns: string, tag: string): FakeNode {
    return new FakeNode(this, tag);
  }
  createDocumentFragment(): FakeNode {
    return new FakeNode(this, '#FRAGMENT');
  }
  getElementById(id: string): FakeNode | null {
    return this.rootNode.findAll((n) => n.id === id)[0] ?? null;
  }
}

const C = CIRC_QUANTUM_M * 4;
const R = C / (Math.PI * 2);

function makeState(
  waypoints: UiState['atlas'] extends infer A
    ? A extends { waypoints: infer W }
      ? W
      : never
    : never,
): UiState {
  return {
    ring: {
      name: 'brightwater',
      ringClass: 'class-b',
      radiusM: R,
      circumferenceM: C,
      widthM: 50_000,
      dayLengthS: 86_400,
      gravityG: 1,
    },
    address: { ring: 'brightwater', overrides: {}, flags: [] },
    dayFraction: 0.25,
    timeScale: 1,
    mode: 'walk',
    survey: null,
    atlas: { ringKey: '1:b:1', entries: [], waypoints, sectorsVisited: 1 },
  };
}

describe('waypoints/panel hardening', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important 5-selector Clean View, prefers-reduced-motion, and forced-colors CSS', () => {
    expect(WAYPOINTS_CSS).not.toContain('!important');
    expect(WAYPOINTS_CSS).toContain('html.aw-clean .aw-panel.aw-p-waypoints');
    expect(WAYPOINTS_CSS).toContain('body.aw-clean .aw-panel.aw-p-waypoints');
    expect(WAYPOINTS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-waypoints');
    expect(WAYPOINTS_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-waypoints');
    expect(WAYPOINTS_CSS).toContain('.aw-clean .aw-panel.aw-p-waypoints');
    expect(WAYPOINTS_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(WAYPOINTS_CSS).toContain('@media (forced-colors: active)');
    expect(WAYPOINTS_CSS).toContain('forced-color-adjust: auto');
  });

  it('hoists ref-counted style lazily, sanitizes control-char labels, isolates throwing snapshot hooks, and tears down idempotently', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    let shouldThrow = false;
    const state = makeState([]);
    const api: UiApi = {
      presets: [],
      initial: state,
      dev: false,
      explore: true,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      readViewSnapshot(out) {
        if (shouldThrow) throw new Error('snapshot boom');
        out.ts0 = 0;
        out.s = 0;
        out.u = 0;
        out.h = 0;
        out.yaw = 0;
        out.pitch = 0;
        out.fovRad = Math.PI / 2;
        return true;
      },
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

    // No waypoints yet -> zero style injected.
    instA.render?.(new Set(['atlas']));
    expect(doc.getElementById(WAYPOINTS_STYLE_ID)).toBeNull();

    // Waypoint with control chars & huge length -> sanitized and head style hoisted once.
    state.atlas = {
      ringKey: '1:b:1',
      entries: [],
      sectorsVisited: 1,
      waypoints: [
        {
          id: 1,
          pos: { ts0: 1, s: 36, u: 0, h: 0 },
          label: `  Ridge\u0000\n\u007f${'a'.repeat(150)}  `,
        },
      ],
    };
    instA.render?.(new Set(['atlas']));
    instB.render?.(new Set(['atlas']));
    expect(doc.head.findAll((n) => n.id === WAYPOINTS_STYLE_ID)).toHaveLength(1);
    expect(elA.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);

    const labelEl = elA.findAll((n) => n.getAttribute('class') === 'aw-wp-label')[0];
    expect(labelEl?.textContent.length).toBeLessThanOrEqual(MAX_WAYPOINT_LABEL_LEN);
    expect(labelEl?.textContent.startsWith('Ridge ')).toBe(true);
    expect(
      [...(labelEl?.textContent ?? '')].every((ch) => {
        const code = ch.charCodeAt(0);
        return code >= 0x20 && (code < 0x7f || code > 0x9f);
      }),
    ).toBe(true);

    // Throwing readViewSnapshot is isolated cleanly and hides markers instead of crashing.
    shouldThrow = true;
    expect(() => instA.render?.(new Set(['atlas']))).not.toThrow();
    const visibleA = elA
      .findAll((n) => n.getAttribute('class') === 'aw-wp-marker')
      .filter((n) => !n.hidden);
    expect(visibleA).toHaveLength(0);

    // Idempotent destroy preserves shared style until last instance destroys.
    instA.destroy?.();
    instA.destroy?.();
    expect(doc.getElementById(WAYPOINTS_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.getElementById(WAYPOINTS_STYLE_ID)).toBeNull();
  });
});
