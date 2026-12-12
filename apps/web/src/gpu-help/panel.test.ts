// Node tests for GPU help CSS hygiene, alertdialog focus, inert HUD siblings, and Tab containment (#5331).
import { describe, expect, it } from 'vitest';
import { GPU_HELP_CSS, GPU_HELP_ID, GPU_HELP_STYLE_ID, showGpuHelpPanel } from './panel.ts';

interface FakeNode {
  tagName: string;
  id: string;
  className: string;
  nodeType: number;
  tabIndex: number;
  hidden: boolean;
  inert: boolean;
  textContent: string;
  href?: string;
  type?: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  attrs: Map<string, string>;
  listeners: Map<string, Array<(ev: unknown) => void>>;
  children: FakeNode[];
  parentNode: FakeNode | null;
  doc: FakeDoc;
  readonly isConnected: boolean;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  append(...nodes: FakeNode[]): void;
  remove(): void;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  removeEventListener(type: string, fn: (ev: unknown) => void): void;
  dispatchEvent(ev: {
    type?: string;
    key?: string;
    shiftKey?: boolean;
    preventDefault?: () => void;
  }): boolean;
  contains(node: unknown): boolean;
  focus(): void;
  showPopover?(): void;
  querySelectorAll<T = FakeNode>(sel: string): T[];
  getClientRects(): unknown[];
}

interface FakeDoc {
  head: FakeNode;
  body: FakeNode;
  activeElement: FakeNode | null;
  createElement(tag: string): FakeNode;
  getElementById(id: string): FakeNode | null;
}

function makeFakeDoc(): FakeDoc {
  let head!: FakeNode;
  let body!: FakeNode;

  const makeNode = (tag: string, doc: FakeDoc): FakeNode => {
    const node: FakeNode = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      nodeType: 1,
      tabIndex: -1,
      hidden: false,
      inert: false,
      textContent: '',
      style: {},
      dataset: {},
      attrs: new Map(),
      listeners: new Map(),
      children: [],
      parentNode: null,
      doc,
      get isConnected(): boolean {
        let cur: FakeNode | null = node;
        while (cur) {
          if (cur === head || cur === body) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      setAttribute(k: string, v: string) {
        if (k === 'id') node.id = v;
        node.attrs.set(k, v);
      },
      getAttribute(k: string) {
        return node.attrs.get(k) ?? null;
      },
      removeAttribute(k: string) {
        node.attrs.delete(k);
      },
      append(...nodes: FakeNode[]) {
        for (const child of nodes) {
          if (child.parentNode) child.remove();
          child.parentNode = node;
          node.children.push(child);
        }
      },
      remove() {
        if (!node.parentNode) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = node.listeners.get(type) ?? [];
        list.push(fn);
        node.listeners.set(type, list);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        const list = node.listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const list = node.listeners.get(ev.type ?? 'keydown') ?? [];
        for (const fn of [...list]) fn(ev);
        return true;
      },
      contains(other: unknown) {
        let cur = other as FakeNode | null;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      focus() {
        doc.activeElement = node;
      },
      showPopover() {},
      querySelectorAll(sel: string) {
        const out: FakeNode[] = [];
        const walk = (n: FakeNode) => {
          for (const c of n.children) {
            const isInteractive =
              (c.tagName === 'A' && Boolean(c.href)) ||
              c.tagName === 'BUTTON' ||
              (c.tagName === 'PRE' && c.tabIndex >= 0);
            if (sel.includes('button') && isInteractive) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out as never;
      },
      getClientRects() {
        return node.hidden ? [] : [{ width: 100, height: 44 }];
      },
    };
    return node;
  };

  const doc: FakeDoc = {
    get head() {
      return head;
    },
    get body() {
      return body;
    },
    activeElement: null,
    createElement(tag: string) {
      return makeNode(tag, doc);
    },
    getElementById(id: string) {
      const find = (n: FakeNode): FakeNode | null => {
        if (n.id === id) return n;
        for (const c of n.children) {
          const hit = find(c);
          if (hit) return hit;
        }
        return null;
      };
      return find(head) ?? find(body);
    },
  };
  head = makeNode('head', doc);
  body = makeNode('body', doc);
  return doc;
}

describe('GPU_HELP_CSS (#5331, #5332, #5333)', () => {
  it('hides competing HUD chrome, preserves unwrapped command lines, keeps sticky actions, and keeps styles hygiene-clean', () => {
    expect(GPU_HELP_CSS).toContain(`body:has(#${GPU_HELP_ID}) #arcward-ui`);
    expect(GPU_HELP_CSS).toContain(`body:has(#${GPU_HELP_ID}) .aw-first-light`);
    expect(GPU_HELP_CSS).toContain(`body:has(#${GPU_HELP_ID}) .aw-p-telemetry-notice`);
    expect(GPU_HELP_CSS).toContain(`body:has(#${GPU_HELP_ID}) #boot-message`);
    const preRule = GPU_HELP_CSS.match(/#aw-gpu-help pre \{[^}]+\}/)?.[0] ?? '';
    expect(preRule).toContain('white-space: pre;');
    expect(preRule).toContain('overflow-x: auto;');
    expect(preRule).not.toContain('pre-wrap');
    expect(preRule).not.toContain('overflow-wrap: anywhere');
    expect(GPU_HELP_CSS).toContain('@media (max-width: 480px), (max-height: 700px)');
    expect(GPU_HELP_CSS).toContain(`#${GPU_HELP_ID} pre { font-size: 12px;`);
    expect(GPU_HELP_CSS).toContain(`#${GPU_HELP_ID} .aw-gh-actions`);
    expect(GPU_HELP_CSS).toContain('position: sticky;');
    expect(GPU_HELP_CSS).toContain(`#${GPU_HELP_ID} .aw-gh-actions { background: Canvas; }`);
    expect(GPU_HELP_CSS).not.toContain('!important');
    expect(GPU_HELP_CSS).not.toContain('.aw-ui[hidden]');
  });
});

describe('showGpuHelpPanel action hierarchy (#5333)', () => {
  it('places primary action row right after steps and before platform note, shell command, and detail', () => {
    const doc = makeFakeDoc();
    const panel = showGpuHelpPanel(doc as unknown as Document, {
      reason: 'no WebGPU adapter',
      category: 'no-adapter',
      platform: 'linux',
      userAgent: 'Linux x86_64',
    });
    const el = panel?.element as unknown as FakeNode;
    const actionsIdx = el.children.findIndex((c) => c.className.includes('aw-gh-actions'));
    const stepsIdx = el.children.findIndex((c) => c.tagName === 'OL');
    const preIdx = el.children.findIndex((c) => c.tagName === 'PRE');
    const detailIdx = el.children.findIndex((c) => c.className.includes('aw-gh-detail'));
    expect(stepsIdx).toBeGreaterThan(-1);
    expect(actionsIdx).toBe(stepsIdx + 1);
    expect(preIdx).toBeGreaterThan(actionsIdx);
    expect(detailIdx).toBeGreaterThan(preIdx);
    panel?.remove();
  });
});

describe('showGpuHelpPanel focus and inert lifecycle (#5331)', () => {
  it('focuses root after showPopover, inerts siblings, traps Tab without eating Escape, and restores focus', () => {
    const doc = makeFakeDoc();
    const opener = doc.createElement('button');
    opener.id = 'opener';
    const hudRoot = doc.createElement('div');
    hudRoot.id = 'arcward-ui';
    const staleNotice = doc.createElement('div');
    staleNotice.id = 'aw-stale-chunk-notice';
    doc.body.append(opener, hudRoot, staleNotice);
    opener.focus();

    let retried = 0;
    const panel = showGpuHelpPanel(doc as unknown as Document, {
      reason: 'no WebGPU adapter',
      category: 'no-adapter',
      platform: 'mac',
      userAgent: 'Macintosh',
      onRetry: () => retried++,
    });

    expect(panel).not.toBeNull();
    const el = panel?.element as unknown as FakeNode;
    expect(el.getAttribute('role')).toBe('alertdialog');
    expect(el.getAttribute('aria-modal')).toBe('true');
    expect(doc.activeElement).toBe(el);
    expect(doc.getElementById(GPU_HELP_STYLE_ID)).not.toBeNull();
    expect(opener.inert).toBe(true);
    expect(hudRoot.inert).toBe(true);
    expect(staleNotice.inert).toBe(false);

    // Tab and Shift+Tab stay trapped inside the alertdialog.
    const focusables = el.querySelectorAll<FakeNode>('button');
    const first = focusables[0] as FakeNode;
    const last = focusables[focusables.length - 1] as FakeNode;
    last.focus();
    let prevented = false;
    el.dispatchEvent({
      type: 'keydown',
      key: 'Tab',
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);
    expect(doc.activeElement).toBe(first);

    // Escape is not intercepted or swallowed; Retry still executes.
    let escPrevented = false;
    el.dispatchEvent({
      type: 'keydown',
      key: 'Escape',
      preventDefault: () => {
        escPrevented = true;
      },
    });
    expect(escPrevented).toBe(false);
    const retryBtn = focusables.find((b) => b.dataset.action === 'retry');
    retryBtn?.dispatchEvent({ type: 'click' });
    expect(retried).toBe(1);

    // Replacement cleans up cleanly, then final remove restores focus & sibling interactivity.
    const second = showGpuHelpPanel(doc as unknown as Document, {
      reason: 'no WebGPU device',
      category: 'device-create',
      platform: 'windows',
      userAgent: 'Windows',
    });
    expect(doc.activeElement).toBe(second?.element as unknown as FakeNode);
    panel?.remove();
    expect(doc.getElementById(GPU_HELP_ID)).not.toBeNull();

    second?.remove();
    expect(doc.getElementById(GPU_HELP_ID)).toBeNull();
    expect(opener.inert).toBe(false);
    expect(hudRoot.inert).toBe(false);
    expect(doc.activeElement).toBe(opener);
  });
});
