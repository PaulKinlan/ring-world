import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeOrbitalSnapshot,
  computeSpinPhysics,
  effectiveSpinGravityG,
  mountRingworldOrbitalMap,
  ORBITAL_PRESETS,
  renderGravityCurveSvg,
  renderOrbitalMapSvg,
  shortestAngularDeltaDeg,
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

test('spin speed and rotation period match Rule 7 physics formulas across all presets', () => {
  const greatSpin = computeSpinPhysics(ORBITAL_PRESETS.great.spec);
  assert.ok(absDiff(greatSpin.spinSpeedMps / 1000, 1224.9) < 0.2);
  assert.ok(absDiff(greatSpin.rotationPeriodS / 86_400, 9.08) < 0.05);

  const smallSpin = computeSpinPhysics(ORBITAL_PRESETS.small.spec);
  assert.ok(absDiff(smallSpin.spinSpeedMps / 1000, 7.002) < 0.01);
  assert.ok(absDiff(smallSpin.rotationPeriodS / 60, 74.78) < 0.1);

  const bishopSpin = computeSpinPhysics(ORBITAL_PRESETS.bishop.spec);
  assert.ok(absDiff(bishopSpin.spinSpeedMps / 1000, 3.132) < 0.01);
  assert.ok(absDiff(bishopSpin.rotationPeriodS / 60, 33.43) < 0.1);
});

test('ballistic chord distance, apex drop, and star grazing follow circular geometry', () => {
  assert.equal(shortestAngularDeltaDeg(350, 10), 20);
  const quadrant = computeOrbitalSnapshot(ORBITAL_PRESETS.small, 0, 90, 0.5);
  const [surface, flycycle, chord] = quadrant.routes;

  assert.equal(flycycle.speedMps, 90);
  assert.ok(absDiff(surface.distanceKm, 7853.98) < 0.2);
  assert.ok(absDiff(chord.distanceKm, 7071.07) < 0.2);
  assert.ok(absDiff(chord.apexDropKm, 1464.47) < 0.2);
  assert.equal(chord.minEffectiveG, 0);
  assert.ok(chord.transitSeconds < surface.transitSeconds);
  assert.ok(surface.transitSeconds < flycycle.transitSeconds);

  // Bishop 90 m/s prograde flycycle noticeably bumps spin gravity (+5.8%) whereas Great is ~0.01%.
  const bishopSpin = computeSpinPhysics(ORBITAL_PRESETS.bishop.spec);
  const bishopProgradeG = effectiveSpinGravityG(
    ORBITAL_PRESETS.bishop.spec.radiusM,
    bishopSpin.spinSpeedMps,
    90,
  );
  assert.ok(bishopProgradeG > 1.05);

  // Near-antipodal Great Ring chord grazes the central G-type star.
  const antipodal = computeOrbitalSnapshot(ORBITAL_PRESETS.great, 0, 179.6, 0.5);
  assert.equal(antipodal.grazesCentralStar, true);
  assert.equal(quadrant.grazesCentralStar, false);
});

test('orbital map and effective-g curve render clean SVG namespace trees', () => {
  const doc = new MockDocument();
  const snap = computeOrbitalSnapshot(ORBITAL_PRESETS.great, 18, 112, 0.75);
  assert.equal(snap.sectors.length, 72);

  const mapSvg = renderOrbitalMapSvg(doc as unknown as Document, snap) as unknown as MockNode;
  const gravSvg = renderGravityCurveSvg(doc as unknown as Document, snap) as unknown as MockNode;

  assert.equal(mapSvg.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.equal(gravSvg.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.ok(mapSvg.querySelectorAll('path').length >= 72);
  assert.ok(mapSvg.querySelectorAll('line').length === 1);
  assert.ok(gravSvg.querySelectorAll('path').length === 3);
});

test('mountRingworldOrbitalMap drives controls, polite status, and pagehide/pageshow bfcache lifecycle', () => {
  const doc = new MockDocument();
  const win = new MockWindow();
  doc.defaultView = win;
  const root = doc.createElement('main') as unknown as MockNode;

  const controller = mountRingworldOrbitalMap(
    root as unknown as HTMLElement,
    win as unknown as Window,
  );

  const statusNodes = root.querySelectorAll('[aria-live]');
  assert.equal(statusNodes.length, 1);
  assert.equal(statusNodes[0].getAttribute('role'), 'status');
  assert.equal(statusNodes[0].getAttribute('aria-live'), 'polite');
  assert.match(statusNodes[0].textContent, /Great Ring/);

  const buttons = root.querySelectorAll('button');
  const smallBtn = buttons.find((b) => b.dataset.preset === 'small');
  const bishopBtn = buttons.find((b) => b.dataset.preset === 'bishop');
  const grazingBtn = buttons.find((b) => b.dataset.chordPreset === 'grazing');
  assert.ok(smallBtn && bishopBtn && grazingBtn);

  smallBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'small');
  grazingBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().deltaDeg, 174);

  // Verify pagehide drops button bindings cleanly until pageshow restores them.
  win.dispatchEvent('pagehide');
  bishopBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'small');

  win.dispatchEvent('pageshow');
  bishopBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'bishop');

  controller.dispose();
});
