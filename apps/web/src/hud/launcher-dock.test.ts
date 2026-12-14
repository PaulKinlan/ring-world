import { describe, expect, it } from 'vitest';
import {
  attachLauncherDock,
  HUD_DOCK_CSS,
  HUD_DOCK_ID,
  HUD_DOCK_STYLE_ID,
} from './launcher-dock.ts';

interface FakeNode {
  tag: string;
  id: string;
  className: string;
  hidden: boolean;
  textContent: string | null;
  parentElement: FakeNode | null;
  children: FakeNode[];
  attrs: Map<string, string>;
  appendChild: (child: FakeNode) => FakeNode;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  matches: (selector: string) => boolean;
  remove: () => void;
}

function makeFakeDoc(): {
  doc: Document;
  head: FakeNode;
  body: FakeNode;
} {
  const byId = new Map<string, FakeNode>();
  const makeNode = (tag: string): FakeNode => {
    const node: FakeNode = {
      tag: tag.toUpperCase(),
      id: '',
      className: '',
      hidden: false,
      textContent: null,
      parentElement: null,
      children: [],
      attrs: new Map(),
      appendChild(child: FakeNode) {
        if (child.parentElement) {
          const prev = child.parentElement.children;
          const idx = prev.indexOf(child);
          if (idx >= 0) prev.splice(idx, 1);
        }
        child.parentElement = this;
        this.children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      setAttribute(k: string, v: string) {
        this.attrs.set(k, v);
        if (k === 'id') {
          this.id = v;
          byId.set(v, this);
        }
        if (k === 'class') this.className = v;
      },
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null;
      },
      matches(selector: string) {
        if (selector.startsWith('.')) {
          const cls = selector.slice(1);
          return this.className.split(/\s+/).includes(cls);
        }
        return false;
      },
      remove() {
        if (this.parentElement) {
          const idx = this.parentElement.children.indexOf(this);
          if (idx >= 0) this.parentElement.children.splice(idx, 1);
          this.parentElement = null;
        }
        if (this.id && byId.get(this.id) === this) byId.delete(this.id);
      },
    };
    return node;
  };
  const head = makeNode('head');
  const body = makeNode('body');
  const doc = {
    head,
    body,
    defaultView: null,
    createElement: (tag: string) => makeNode(tag),
    getElementById: (id: string) => byId.get(id) ?? null,
  } as unknown as Document;
  return { doc, head, body };
}

describe('launcher-dock (#4734, #4799)', () => {
  it('ships progressive Anchor Positioning, @starting-style, reading-flow, and text-box-trim while keeping forced-colors & reduced-motion intact', () => {
    expect(HUD_DOCK_CSS).not.toContain('!important');
    expect(HUD_DOCK_CSS).toContain(
      '@supports (anchor-name: --a) and (position-anchor: --a) and (position-try-fallbacks: flip-inline)',
    );
    expect(HUD_DOCK_CSS).toContain('@position-try --aw-dock-inline-start');
    expect(HUD_DOCK_CSS).toContain('@position-try --aw-dock-inline-end');
    expect(HUD_DOCK_CSS).toContain('anchor-name: --aw-dock-minimap;');
    expect(HUD_DOCK_CSS).toContain('position-anchor: --aw-dock-minimap;');
    expect(HUD_DOCK_CSS).toContain(
      'position-try-fallbacks: --aw-dock-inline-start, --aw-dock-inline-end, flip-inline;',
    );
    expect(HUD_DOCK_CSS).toContain('@supports (reading-flow: flex-visual)');
    expect(HUD_DOCK_CSS).toContain('reading-flow: flex-visual;');
    expect(HUD_DOCK_CSS).toContain('@supports (text-box: trim-both cap alphabetic)');
    expect(HUD_DOCK_CSS).toContain('text-box: trim-both cap alphabetic;');
    expect(HUD_DOCK_CSS).toContain('@media (prefers-reduced-motion: no-preference)');
    expect(HUD_DOCK_CSS).toContain('@starting-style');

    const rmIdx = HUD_DOCK_CSS.indexOf('@media (prefers-reduced-motion: reduce)');
    const fcIdx = HUD_DOCK_CSS.indexOf('@media (forced-colors: active)');
    const startIdx = HUD_DOCK_CSS.indexOf('@starting-style');
    expect(rmIdx).toBeGreaterThan(startIdx);
    expect(fcIdx).toBeGreaterThan(rmIdx);
    expect(HUD_DOCK_CSS.slice(fcIdx)).toContain('outline: 2px solid Highlight;');
  });

  it('ref-counts dock mount, adopts matching launchers only, and hands them back cleanly on release', () => {
    const { doc, head, body } = makeFakeDoc();
    const opts = doc.createElement('button') as unknown as FakeNode;
    opts.className = 'aw-opt-trigger';
    const survPill = doc.createElement('button') as unknown as FakeNode;
    survPill.className = 'aw-surv-pill';
    const unrelated = doc.createElement('div') as unknown as FakeNode;
    unrelated.className = 'aw-unrelated';
    body.appendChild(opts);
    body.appendChild(survPill);
    body.appendChild(unrelated);

    const rel1 = attachLauncherDock(doc);
    const rel2 = attachLauncherDock(doc);

    const dock = doc.getElementById(HUD_DOCK_ID) as unknown as FakeNode;
    expect(dock).not.toBeNull();
    expect(doc.getElementById(HUD_DOCK_STYLE_ID)).not.toBeNull();
    expect(opts.parentElement).toBe(dock);
    expect(survPill.parentElement).toBe(dock);
    expect(unrelated.parentElement).toBe(body);
    expect(head.children).toHaveLength(1);

    // First release keeps the ref-counted dock alive; second tears it down cleanly.
    rel1();
    rel1();
    expect(doc.getElementById(HUD_DOCK_ID)).not.toBeNull();
    rel2();
    expect(doc.getElementById(HUD_DOCK_ID)).toBeNull();
    expect(doc.getElementById(HUD_DOCK_STYLE_ID)).toBeNull();
    expect(opts.parentElement).toBe(body);
  });
});
