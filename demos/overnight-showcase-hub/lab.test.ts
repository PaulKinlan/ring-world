import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildShowcaseUrl,
  DEFAULT_SHOWCASE_ORIGIN,
  mountOvernightShowcaseHub,
  renderCapabilitySummarySvg,
  sanitizeShowcaseOrigin,
  SHOWCASE_BUNDLES,
  SHOWCASE_ITEMS,
  VERIFIED_MILESTONE_BUDGETS,
} from './main.ts';

interface MockListener {
  (event: unknown): void;
}

class MockNode {
  readonly nodeType: number;
  readonly tagName: string;
  readonly namespaceURI: string | null;
  readonly ownerDocument: MockDocument;
  readonly childNodes: MockNode[] = [];
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, MockListener[]>();
  textContent = '';
  className = '';
  type = '';
  value = '';
  rel = '';

  constructor(doc: MockDocument, nodeType: number, tagName: string, ns: string | null = null) {
    this.ownerDocument = doc;
    this.nodeType = nodeType;
    this.tagName = tagName;
    this.namespaceURI = ns;
  }

  appendChild<T extends MockNode>(child: T): T {
    this.childNodes.push(child);
    return child;
  }

  append(...nodes: (MockNode | string)[]): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const txt = this.ownerDocument.createTextNode(node);
        this.appendChild(txt as unknown as MockNode);
      } else {
        this.appendChild(node);
      }
    }
  }

  replaceChildren(...nodes: (MockNode | string)[]): void {
    this.childNodes.length = 0;
    this.append(...nodes);
  }

  setAttribute(name: string, val: string): void {
    this.attributes.set(name, val);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(
    type: string,
    listener: MockListener,
    options?: { readonly signal?: AbortSignal },
  ): void {
    const signal = options?.signal;
    if (signal?.aborted) return;
    let list = this.listeners.get(type);
    if (!list) {
      list = [];
      this.listeners.set(type, list);
    }
    list.push(listener);
    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          const cur = this.listeners.get(type);
          if (!cur) return;
          const idx = cur.indexOf(listener);
          if (idx >= 0) cur.splice(idx, 1);
        },
        { once: true },
      );
    }
  }

  dispatchEvent(type: string): void {
    const list = this.listeners.get(type);
    if (!list) return;
    for (const fn of [...list]) {
      fn({ type, target: this });
    }
  }

  querySelectorAll(tagOrAttr: string): MockNode[] {
    const out: MockNode[] = [];
    const visit = (node: MockNode): void => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (
            child.tagName.toLowerCase() === tagOrAttr.toLowerCase() ||
            (tagOrAttr.startsWith('[') &&
              tagOrAttr.endsWith(']') &&
              child.attributes.has(tagOrAttr.slice(1, -1)))
          ) {
            out.push(child);
          }
          visit(child);
        }
      }
    };
    visit(this);
    return out;
  }
}

class MockDocument {
  defaultView: MockWindow | null = null;

  createElement(tag: string): HTMLElement {
    return new MockNode(this, 1, tag) as unknown as HTMLElement;
  }

  createElementNS(ns: string, tag: string): SVGElement {
    return new MockNode(this, 1, tag, ns) as unknown as SVGElement;
  }

  createTextNode(text: string): Text {
    const node = new MockNode(this, 3, '#text');
    node.textContent = text;
    return node as unknown as Text;
  }
}

class MockWindow {
  readonly listeners = new Map<string, MockListener[]>();

  addEventListener(
    type: string,
    listener: MockListener,
    options?: { readonly signal?: AbortSignal },
  ): void {
    const signal = options?.signal;
    if (signal?.aborted) return;
    let list = this.listeners.get(type);
    if (!list) {
      list = [];
      this.listeners.set(type, list);
    }
    list.push(listener);
    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          const cur = this.listeners.get(type);
          if (!cur) return;
          const idx = cur.indexOf(listener);
          if (idx >= 0) cur.splice(idx, 1);
        },
        { once: true },
      );
    }
  }

  dispatchEvent(type: string): void {
    const list = this.listeners.get(type);
    if (!list) return;
    for (const fn of [...list]) {
      fn({ type });
    }
  }
}

test('sanitizeShowcaseOrigin blocks unsafe schemes and preserves valid http/https origins', () => {
  assert.equal(sanitizeShowcaseOrigin('javascript:alert(1)'), DEFAULT_SHOWCASE_ORIGIN);
  assert.equal(sanitizeShowcaseOrigin('data:text/html,<script>'), DEFAULT_SHOWCASE_ORIGIN);
  assert.equal(sanitizeShowcaseOrigin('vbscript:msgbox(1)'), DEFAULT_SHOWCASE_ORIGIN);
  assert.equal(sanitizeShowcaseOrigin('not-a-url'), DEFAULT_SHOWCASE_ORIGIN);
  assert.equal(sanitizeShowcaseOrigin(''), DEFAULT_SHOWCASE_ORIGIN);
  assert.equal(sanitizeShowcaseOrigin('http://localhost:5173/some/path'), 'http://localhost:5173');
  assert.equal(sanitizeShowcaseOrigin('https://arcward.app/extra'), 'https://arcward.app');
});

test('buildShowcaseUrl deduplicates flags, encodes preset class, and routes demo paths cleanly', () => {
  const url = buildShowcaseUrl('https://arcward.app', ['craft', 'craft', 'models', ''], 'bishop');
  assert.equal(url, 'https://arcward.app/?flags=craft%2Cmodels&class=bishop');

  const demoUrl = buildShowcaseUrl('javascript:alert(1)', [], 'great', '/demos/builder-transit-sim/index.html');
  assert.equal(demoUrl, 'https://arcward.app/demos/builder-transit-sim/index.html');

  assert.ok(SHOWCASE_BUNDLES.length >= 4);
  assert.ok(SHOWCASE_ITEMS.length >= 13);
});

test('renderCapabilitySummarySvg renders clean SVG bars for verified capability counts', () => {
  const doc = new MockDocument();
  const svg = renderCapabilitySummarySvg(doc as unknown as Document) as unknown as MockNode;

  assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.equal(svg.tagName, 'svg');
  assert.equal(svg.querySelectorAll('rect').length, VERIFIED_MILESTONE_BUDGETS.length * 2);
});

test('mountOvernightShowcaseHub filters categories, updates deep links, and obeys pagehide/pageshow', () => {
  const doc = new MockDocument();
  const win = new MockWindow();
  doc.defaultView = win;
  const root = doc.createElement('main') as unknown as MockNode;

  const controller = mountOvernightShowcaseHub(
    root as unknown as HTMLElement,
    win as unknown as Window,
  );

  const statusNodes = root.querySelectorAll('[aria-live]');
  assert.equal(statusNodes.length, 1);
  assert.equal(statusNodes[0].getAttribute('role'), 'status');
  assert.equal(statusNodes[0].getAttribute('aria-live'), 'polite');
  assert.match(statusNodes[0].textContent, /https:\/\/arcward\.app/);

  const buttons = root.querySelectorAll('button');
  const labsBtn = buttons.find((b) => b.dataset.category === 'standalone-labs');
  const flightBtn = buttons.find((b) => b.dataset.category === 'flight-boost');
  const bishopBtn = buttons.find((b) => b.dataset.preset === 'bishop');
  assert.ok(labsBtn && flightBtn && bishopBtn);

  labsBtn.dispatchEvent('click');
  assert.ok(controller.getSnapshot().visibleItems.every((it) => it.category === 'standalone-labs'));

  controller.selectItem('demo-orbital-map');
  assert.equal(
    controller.getSnapshot().composedUrl,
    'https://arcward.app/demos/ringworld-orbital-map/index.html',
  );

  win.dispatchEvent('pagehide');
  flightBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().category, 'standalone-labs');

  win.dispatchEvent('pageshow');
  flightBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().category, 'flight-boost');

  bishopBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset, 'bishop');

  controller.dispose();
});
