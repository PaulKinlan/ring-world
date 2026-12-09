import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeBrachistochrone,
  computeCoriolisBankDeg,
  mountBuilderTransitSim,
  renderCoriolisBankingSvg,
  renderTransitProfileSvg,
  simulateBuilderTransit,
  TRANSIT_PRESETS,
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
  min = '';
  max = '';
  step = '';
  value = '';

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

function absDiff(a: number, b: number): number {
  const d = a - b;
  return d < 0 ? -d : d;
}

test('brachistochrone solver scales trip duration, peak velocity, and energy consistently across 0.5g/1g/2g', () => {
  const k05 = computeBrachistochrone(100_000_000, 0.5);
  const k10 = computeBrachistochrone(100_000_000, 1.0);
  const k20 = computeBrachistochrone(100_000_000, 2.0);

  // Doubling acceleration from 0.5g -> 2.0g (4x) cuts duration in half and doubles peak speed.
  assert.ok(absDiff(k05.tripDurationS / k20.tripDurationS, 2.0) < 0.001);
  assert.ok(absDiff(k20.peakSpeedMps / k05.peakSpeedMps, 2.0) < 0.001);
  assert.ok(k20.netEnergyKwhPerPax > k10.netEnergyKwhPerPax);
});

test('Coriolis sidewall cant and spinward/anti-spinward weight shifts obey Ringworld rotation physics', () => {
  const smallCross = simulateBuilderTransit(TRANSIT_PRESETS.small, 1.0, 4000, 90);
  const greatCross = simulateBuilderTransit(TRANSIT_PRESETS.great, 1.0, 100_000, 90);
  const smallSpin = simulateBuilderTransit(TRANSIT_PRESETS.small, 1.0, 4000, 0);
  const smallAnti = simulateBuilderTransit(TRANSIT_PRESETS.small, 1.0, 6000, 180);

  assert.ok(smallCross.peakBankDeg > greatCross.peakBankDeg);
  assert.ok(smallCross.peakCoriolisAccelMps2 > 10);
  assert.ok(absDiff(smallSpin.peakBankDeg, 0) < 0.01);
  assert.ok(smallSpin.maxEffectiveG > 1.5);
  assert.equal(smallAnti.spinCancelRisk, true);
  assert.ok(smallAnti.minEffectiveG < 0.1);

  const exact45 = computeCoriolisBankDeg(0.001, 4903.325, 1.0);
  assert.ok(absDiff(exact45.bankAngleDeg, 45) < 0.05);
});

test('renderTransitProfileSvg and renderCoriolisBankingSvg build clean SVG namespace trees', () => {
  const doc = new MockDocument();
  const snap = simulateBuilderTransit(TRANSIT_PRESETS.bishop, 1.0, 1000, 90);

  const profileSvg = renderTransitProfileSvg(doc as unknown as Document, snap) as unknown as MockNode;
  const bankSvg = renderCoriolisBankingSvg(doc as unknown as Document, snap) as unknown as MockNode;

  assert.equal(profileSvg.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.equal(bankSvg.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.ok(profileSvg.querySelectorAll('path').length === 3);
  assert.ok(bankSvg.querySelectorAll('g').length === 1);
  assert.ok(bankSvg.querySelectorAll('rect').length === 2);
});

test('mountBuilderTransitSim updates controls interactively and respects pagehide/pageshow bfcache lifecycle', () => {
  const doc = new MockDocument();
  const win = new MockWindow();
  doc.defaultView = win;
  const root = doc.createElement('main') as unknown as MockNode;

  const controller = mountBuilderTransitSim(
    root as unknown as HTMLElement,
    win as unknown as Window,
  );

  const statusNodes = root.querySelectorAll('[aria-live]');
  assert.equal(statusNodes.length, 1);
  assert.equal(statusNodes[0].getAttribute('role'), 'status');
  assert.equal(statusNodes[0].getAttribute('aria-live'), 'polite');
  assert.match(statusNodes[0].textContent, /Small Ring/);

  const buttons = root.querySelectorAll('button');
  const greatBtn = buttons.find((b) => b.dataset.preset === 'great');
  const bishopBtn = buttons.find((b) => b.dataset.preset === 'bishop');
  const g2Btn = buttons.find((b) => b.dataset.accelG === '2');
  assert.ok(greatBtn && bishopBtn && g2Btn);

  greatBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'great');
  g2Btn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().accelG, 2.0);

  win.dispatchEvent('pagehide');
  bishopBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'great');

  win.dispatchEvent('pageshow');
  bishopBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'bishop');

  controller.dispose();
});
