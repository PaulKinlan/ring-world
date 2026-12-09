import assert from 'node:assert/strict';
import test from 'node:test';
import {
  henyeyGreensteinPhase,
  mountSkyOpticsLab,
  renderAtmosphereProfileSvg,
  renderSkyDomePreviewSvg,
  SKY_OPTICS_PRESETS,
  sampleSkyOpticsProfile,
  scaleHeightKmForGravity,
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

test('scale height, Henyey-Greenstein Mie forward scatter, and spectral Rayleigh extinction behave physically', () => {
  assert.equal(scaleHeightKmForGravity(1), 8.5);
  assert.equal(scaleHeightKmForGravity(0.85), 10);

  assert.ok(henyeyGreensteinPhase(0.9) > henyeyGreensteinPhase(0.0));
  assert.ok(henyeyGreensteinPhase(0.0) > henyeyGreensteinPhase(-0.9));

  const seaNoon = sampleSkyOpticsProfile(SKY_OPTICS_PRESETS.great, 0, 0.24, 0.5);
  const stratoNoon = sampleSkyOpticsProfile(SKY_OPTICS_PRESETS.great, 50, 0.24, 0.5);

  assert.ok(seaNoon.selected.rayleighBlue > seaNoon.selected.rayleighRed);
  assert.ok(seaNoon.selected.airDensityNorm > stratoNoon.selected.airDensityNorm);
  assert.ok(stratoNoon.selected.archContrastRatio > seaNoon.selected.archContrastRatio);
  assert.ok(seaNoon.crossoverAltitudeKm !== null && seaNoon.crossoverAltitudeKm > 0);
});

test('Small/Bishop orbital midnight illuminates the opposite Arch overhead while local sky darkens', () => {
  const smallNight = sampleSkyOpticsProfile(SKY_OPTICS_PRESETS.small, 0, 0.2, 0.0);
  const bishopNight = sampleSkyOpticsProfile(SKY_OPTICS_PRESETS.bishop, 0, 0.14, 0.0);

  assert.equal(smallNight.localSunVisible, 0);
  assert.equal(smallNight.zenithArchSunVisible, 1);
  assert.ok(smallNight.selected.archContrastRatio > 1);
  assert.equal(bishopNight.localSunVisible, 0);
  assert.equal(bishopNight.zenithArchSunVisible, 1);
  assert.ok(absDiff(bishopNight.archAngularDeg, 14.32) < 0.2);
});

test('renderAtmosphereProfileSvg and renderSkyDomePreviewSvg produce clean SVG namespace DOM trees', () => {
  const doc = new MockDocument();
  const snap = sampleSkyOpticsProfile(SKY_OPTICS_PRESETS.great, 12, 0.24, 0.5);

  const profileSvg = renderAtmosphereProfileSvg(
    doc as unknown as Document,
    snap,
  ) as unknown as MockNode;
  const domeSvg = renderSkyDomePreviewSvg(doc as unknown as Document, snap) as unknown as MockNode;

  assert.equal(profileSvg.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.equal(domeSvg.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.ok(profileSvg.querySelectorAll('path').length === 4);
  assert.ok(profileSvg.querySelectorAll('circle').length === 1);
  assert.ok(domeSvg.querySelectorAll('rect').length === 4);
});

test('mountSkyOpticsLab updates altitude/preset controls and obeys pagehide/pageshow bfcache lifecycle', () => {
  const doc = new MockDocument();
  const win = new MockWindow();
  doc.defaultView = win;
  const root = doc.createElement('main') as unknown as MockNode;

  const controller = mountSkyOpticsLab(
    root as unknown as HTMLElement,
    win as unknown as Window,
  );

  const statusNodes = root.querySelectorAll('[aria-live]');
  assert.equal(statusNodes.length, 1);
  assert.equal(statusNodes[0].getAttribute('role'), 'status');
  assert.equal(statusNodes[0].getAttribute('aria-live'), 'polite');
  assert.match(statusNodes[0].textContent, /Small Ring/);

  const buttons = root.querySelectorAll('button');
  const bishopBtn = buttons.find((b) => b.dataset.preset === 'bishop');
  const greatBtn = buttons.find((b) => b.dataset.preset === 'great');
  const stratoBtn = buttons.find((b) => b.dataset.altStop === 'strato');
  assert.ok(bishopBtn && greatBtn && stratoBtn);

  bishopBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'bishop');
  stratoBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().altitudeKm, 50);

  win.dispatchEvent('pagehide');
  greatBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'bishop');

  win.dispatchEvent('pageshow');
  greatBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'great');

  controller.dispose();
});
