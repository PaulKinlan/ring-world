import { describe, expect, it } from 'vitest';
import { OFFER_CARD_CSS, OFFER_CARD_ID, OFFER_CARD_STYLE_ID, showOfferCard } from './card.ts';

function makeStubDoc(opts: { pointerLocked?: boolean; openModal?: boolean } = {}) {
  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const headChildren: FakeNode[] = [];
  const bodyChildren: FakeNode[] = [];

  interface FakeNode {
    tagName: string;
    id: string;
    className: string;
    hidden: boolean;
    type: string;
    title: string;
    textContent: string;
    dataset: Record<string, string>;
    style: { cssText: string };
    children: FakeNode[];
    parent: FakeNode[] | null;
    listeners: Map<string, Set<(ev: Event) => void>>;
    setAttribute(k: string, v: string): void;
    append(...nodes: FakeNode[]): void;
    addEventListener(type: string, fn: (ev: Event) => void): void;
    remove(): void;
  }

  const makeEl = (tag: string): FakeNode => {
    const node: FakeNode = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      hidden: false,
      type: '',
      title: '',
      textContent: '',
      dataset: {},
      style: { cssText: '' },
      children: [],
      parent: null,
      listeners: new Map(),
      setAttribute() {},
      append(...nodes: FakeNode[]) {
        for (const n of nodes) {
          n.parent = node.children;
          node.children.push(n);
        }
      },
      addEventListener(type: string, fn: (ev: Event) => void) {
        let s = node.listeners.get(type);
        if (!s) {
          s = new Set();
          node.listeners.set(type, s);
        }
        s.add(fn);
      },
      remove() {
        if (!node.parent) return;
        const idx = node.parent.indexOf(node);
        if (idx >= 0) node.parent.splice(idx, 1);
        node.parent = null;
      },
    };
    return node;
  };

  const findById = (id: string): FakeNode | null =>
    [...headChildren, ...bodyChildren].find((n) => n.id === id) ?? null;

  const doc = {
    pointerLockElement: opts.pointerLocked ? ({} as Element) : null,
    documentElement: { classList: { contains: () => false } },
    head: {
      appendChild(n: FakeNode) {
        n.parent = headChildren;
        headChildren.push(n);
        return n;
      },
    },
    body: {
      classList: { contains: () => false },
      append(...nodes: FakeNode[]) {
        for (const n of nodes) {
          n.parent = bodyChildren;
          bodyChildren.push(n);
        }
      },
    },
    defaultView: {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        winListeners.get(type)?.delete(fn);
      },
    },
    createElement: (tag: string) => makeEl(tag),
    getElementById: findById,
    querySelector: (sel: string) =>
      opts.openModal && sel.includes('dialog[open]') ? ({ open: true } as unknown) : null,
    addEventListener(type: string, fn: (ev: Event) => void) {
      let s = docListeners.get(type);
      if (!s) {
        s = new Set();
        docListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      docListeners.get(type)?.delete(fn);
    },
  };

  const dispatchEscape = (): boolean => {
    let prevented = false;
    const ev = {
      key: 'Escape',
      code: 'Escape',
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 27,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {},
    } as unknown as Event;
    for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(ev);
    return prevented;
  };

  return { doc, headChildren, bodyChildren, winListeners, docListeners, dispatchEscape };
}

describe('perf-offer/card (#4734 Clean View, top-center below compass & Escape dismiss)', () => {
  it('defines top-center positioning below compass, max-height, forced-colors, and 5-selector Clean View hiding', () => {
    expect(OFFER_CARD_CSS).not.toContain('!important');
    expect(OFFER_CARD_CSS).toContain('top: max(64px, env(safe-area-inset-top, 0px));');
    expect(OFFER_CARD_CSS).not.toMatch(/(?:^|[;{\s])bottom\s*:/);
    expect(OFFER_CARD_CSS).toContain('max-height: calc(100dvh - 80px);');
    expect(OFFER_CARD_CSS).toContain(`html.aw-clean #${OFFER_CARD_ID}`);
    expect(OFFER_CARD_CSS).toContain(`body.aw-clean #${OFFER_CARD_ID}`);
    expect(OFFER_CARD_CSS).toContain(`.${'aw-clean'} #${OFFER_CARD_ID}`);
    expect(OFFER_CARD_CSS).toContain(`body:has(.aw-ui.aw-clean) #${OFFER_CARD_ID}`);
    expect(OFFER_CARD_CSS).toContain(`.aw-ui.aw-clean #${OFFER_CARD_ID}`);
    expect(OFFER_CARD_CSS).toContain('@media (forced-colors: active)');
  });

  it('ignores Escape while pointer-locked or behind a modal, cleans up on replacement, and calls onDismiss cleanly', () => {
    const locked = makeStubDoc({ pointerLocked: true });
    let dismissed = 0;
    const rmLocked = showOfferCard(locked.doc as unknown as Document, {
      onAccept() {},
      onKeep() {},
      onDismiss: () => void dismissed++,
    });
    expect(locked.dispatchEscape()).toBe(false);
    expect(dismissed).toBe(0);
    expect(locked.bodyChildren).toHaveLength(1);
    rmLocked();
    expect(locked.headChildren).toHaveLength(0);
    expect(locked.winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(locked.docListeners.get('pointerlockchange')?.size ?? 0).toBe(0);

    const modal = makeStubDoc({ openModal: true });
    const rmModal = showOfferCard(modal.doc as unknown as Document, {
      onAccept() {},
      onKeep() {},
      onDismiss: () => void dismissed++,
    });
    expect(modal.dispatchEscape()).toBe(false);
    expect(dismissed).toBe(0);
    rmModal();

    const free = makeStubDoc();
    showOfferCard(free.doc as unknown as Document, {
      onAccept() {},
      onKeep() {},
      onDismiss: () => void dismissed++,
    });
    expect(free.headChildren[0]?.id).toBe(OFFER_CARD_STYLE_ID);
    // Replacing a live card detaches old listeners and leaves a single style + card.
    const rm2 = showOfferCard(free.doc as unknown as Document, {
      onAccept() {},
      onKeep() {},
      onDismiss: () => void dismissed++,
    });
    expect(free.headChildren).toHaveLength(1);
    expect(free.bodyChildren).toHaveLength(1);
    expect(free.winListeners.get('keydown')?.size ?? 0).toBe(1);
    expect(free.dispatchEscape()).toBe(true);
    expect(dismissed).toBe(1);
    expect(free.bodyChildren).toHaveLength(0);
    expect(free.headChildren).toHaveLength(0);
    expect(free.winListeners.get('keydown')?.size ?? 0).toBe(0);
    rm2();
  });
});
