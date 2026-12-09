import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyBiome,
  computeTransectSample,
  mountEcologyWeatherAtlas,
  RING_PRESETS,
  renderAtlasCrossSectionSvg,
  sampleAtlasTransect,
} from './main.ts';

interface MockListener {
  (event: unknown): void;
}

class MockNode {
  readonly nodeType: number;
  readonly tagName: string;
  readonly namespaceURI: string | null;
  readonly ownerDocument: MockDocument;
  readonly parentNode: MockNode | null = null;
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

  get children(): MockNode[] {
    return this.childNodes.filter((n) => n.nodeType === 1);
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

test('all three ring presets evaluate finite transects with Spill relief and Rimwalls', () => {
  for (const id of ['great', 'small', 'bishop'] as const) {
    const snapshot = sampleAtlasTransect(RING_PRESETS[id], 0.75, -0.34);
    assert.equal(snapshot.samples.length, 65);
    assert.ok(snapshot.dayLengthSeconds > 0, `${id} dayLengthSeconds > 0`);
    assert.ok(snapshot.duskDurationSeconds > 0, `${id} duskDurationSeconds > 0`);
    assert.ok(Number.isFinite(snapshot.peakWindMps) && snapshot.peakWindMps > 0);
    assert.ok(Number.isFinite(snapshot.peakUpdraftMps) && snapshot.peakUpdraftMps > 0);

    const northRim = snapshot.samples[0];
    const center = snapshot.samples[32];
    const southRim = snapshot.samples[64];
    assert.equal(northRim.biomeId, 'rimwall-ice');
    assert.equal(southRim.biomeId, 'rimwall-ice');
    assert.equal(center.biomeId, 'arch-sea');
    assert.ok(northRim.elevationKm > center.elevationKm);
  }
});

test('Great Ring shadow-square dusk terminator drives cooling gradient and stronger wind fronts than noon', () => {
  const dusk = sampleAtlasTransect(RING_PRESETS.great, 0.75, -0.46);
  const noon = sampleAtlasTransect(RING_PRESETS.great, 0.5, -0.46);
  const umbra = sampleAtlasTransect(RING_PRESETS.great, 0.0, -0.46);

  assert.ok(dusk.selected.coolingRate > 0.2, `expected positive dusk coolingRate, got ${dusk.selected.coolingRate}`);
  assert.ok(dusk.selected.sunVisible > 0.3 && dusk.selected.sunVisible < 0.7);
  assert.equal(umbra.selected.sunVisible, 0);
  assert.ok(dusk.peakWindMps > noon.peakWindMps, `expected dusk wind ${dusk.peakWindMps} > noon wind ${noon.peakWindMps}`);
  assert.ok(dusk.peakPrecipitationMmHr > noon.peakPrecipitationMmHr);
  assert.ok(noon.peakUpdraftMps >= RING_PRESETS.great.gliderSinkThresholdMps);
  assert.ok(noon.soaringCoverageFraction > umbra.soaringCoverageFraction);
});

test('Spill-Mountain rain shadow drops moisture leeward and biome classifier maps zones deterministically', () => {
  const windward = computeTransectSample(RING_PRESETS.great, 0.75, -0.48);
  const leeward = computeTransectSample(RING_PRESETS.great, 0.75, -0.82);

  assert.ok(
    windward.moistureNorm > leeward.moistureNorm,
    `expected windward moisture ${windward.moistureNorm} > leeward ${leeward.moistureNorm}`,
  );
  assert.equal(classifyBiome(2.5, 0.72, 16, -0.4, 1600), 'terminator-cloud-forest');
  assert.equal(classifyBiome(3.0, 0.22, 24, -0.82, 1600), 'rain-shadow-scrub');
  assert.equal(classifyBiome(24, 0.5, -12, -0.62, 1600), 'spill-alpine');
});

test('renderAtlasCrossSectionSvg emits clean SVG elements via createElementNS', () => {
  const doc = new MockDocument();
  const snapshot = sampleAtlasTransect(RING_PRESETS.great, 0.75, -0.34);
  const svg = renderAtlasCrossSectionSvg(doc as unknown as Document, snapshot) as unknown as MockNode;

  assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.equal(svg.tagName, 'svg');
  assert.equal(svg.getAttribute('role'), 'img');
  assert.ok(svg.querySelectorAll('path').length >= 3);
  assert.ok(svg.querySelectorAll('circle').length === 1);
  assert.ok(svg.querySelectorAll('text').length >= 5);
});

test('mountEcologyWeatherAtlas updates interactively and obeys pagehide/pageshow bfcache lifecycle', () => {
  const doc = new MockDocument();
  const win = new MockWindow();
  doc.defaultView = win;
  const root = doc.createElement('main') as unknown as MockNode;

  const controller = mountEcologyWeatherAtlas(
    root as unknown as HTMLElement,
    win as unknown as Window,
  );

  const statusNodes = root.querySelectorAll('[aria-live]');
  assert.equal(statusNodes.length, 1);
  assert.equal(statusNodes[0].getAttribute('role'), 'status');
  assert.equal(statusNodes[0].getAttribute('aria-live'), 'polite');
  assert.match(statusNodes[0].textContent, /Great Ring/);

  // Click Bishop preset button.
  const buttons = root.querySelectorAll('button');
  const bishopBtn = buttons.find((b) => b.dataset.preset === 'bishop');
  assert.ok(bishopBtn);
  bishopBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'bishop');
  assert.match(statusNodes[0].textContent, /Bishop Ring/);

  // Simulate bfcache hide -> controls unbind cleanly -> pageshow restores listeners.
  win.dispatchEvent('pagehide');
  const greatBtn = buttons.find((b) => b.dataset.preset === 'great');
  assert.ok(greatBtn);
  greatBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'bishop');

  win.dispatchEvent('pageshow');
  greatBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'great');

  controller.dispose();
});
