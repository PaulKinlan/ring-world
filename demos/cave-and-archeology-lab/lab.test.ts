import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeCaveAndArcheology,
  CAVE_PRESETS,
  computeCaveSpeedOfSound,
  computeChamberModeFrequency,
  mountCaveArcheologyLab,
  renderGeologicalStrataSvg,
  renderResonanceSpectrumSvg,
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

test('all three geological cave presets evaluate valid Scrith thickness, Starwell illumination, and acoustic modes', () => {
  for (const id of ['great', 'small', 'bishop'] as const) {
    const noon = analyzeCaveAndArcheology(CAVE_PRESETS[id], 0.5, 1.0, 0.42);
    const umbra = analyzeCaveAndArcheology(CAVE_PRESETS[id], 0.0, 1.0, 0.42);
    assert.equal(noon.preset.scrithPlateThicknessM, 30);
    assert.equal(noon.scrithExposed, true);
    assert.ok(noon.starwellShaftLux > umbra.starwellShaftLux);
    assert.ok(noon.rt60Seconds > 0.35);
    assert.equal(noon.modes.length, 6);
    assert.equal(noon.glyphs.length, CAVE_PRESETS[id].ruinGlyphCount);
  }
});

test('Sabine RT60, Rayleigh cavity modes, and Echo-Stone glyph intervals scale physically with vault size', () => {
  const smallVault = analyzeCaveAndArcheology(CAVE_PRESETS.great, 0.5, 0.6, 0.4);
  const largeVault = analyzeCaveAndArcheology(CAVE_PRESETS.great, 0.5, 1.8, 0.4);

  assert.ok(largeVault.rt60Seconds > smallVault.rt60Seconds);
  assert.ok(smallVault.modes[0].frequencyHz > largeVault.modes[0].frequencyHz);

  const c = computeCaveSpeedOfSound(11.5, 0.4);
  const exactAxial = computeChamberModeFrequency(c, 64, 38, 22, 1, 0, 0);
  const std = analyzeCaveAndArcheology(CAVE_PRESETS.great, 0.5, 1.0, 0.4);
  assert.ok(absDiff(std.modes[0].frequencyHz, exactAxial) < 0.001);
  // Second glyph is a 3:2 Builder Fifth over fundamental glyph.
  assert.ok(absDiff(std.glyphs[1].frequencyHz / std.glyphs[0].frequencyHz, 1.5) < 0.0001);
});

test('geological strata and acoustic resonance spectrum render clean SVG trees', () => {
  const doc = new MockDocument();
  const snap = analyzeCaveAndArcheology(CAVE_PRESETS.bishop, 0.5, 1.0, 0.42);

  const strata = renderGeologicalStrataSvg(doc as unknown as Document, snap) as unknown as MockNode;
  const spectrum = renderResonanceSpectrumSvg(
    doc as unknown as Document,
    snap,
  ) as unknown as MockNode;

  assert.equal(strata.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.equal(spectrum.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.ok(strata.querySelectorAll('polygon').length === 1);
  assert.ok(strata.querySelectorAll('path').length === 1);
  assert.ok(spectrum.querySelectorAll('rect').length === snap.modes.length + snap.glyphs.length);
});

test('mountCaveArcheologyLab updates controls cleanly and handles pagehide/pageshow bfcache lifecycle', () => {
  const doc = new MockDocument();
  const win = new MockWindow();
  doc.defaultView = win;
  const root = doc.createElement('main') as unknown as MockNode;

  const controller = mountCaveArcheologyLab(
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
  const umbraBtn = buttons.find((b) => b.dataset.phaseStop === 'umbra');
  assert.ok(smallBtn && bishopBtn && umbraBtn);

  smallBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'small');
  umbraBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().dayPhase, 0);

  win.dispatchEvent('pagehide');
  bishopBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'small');

  win.dispatchEvent('pageshow');
  bishopBtn.dispatchEvent('click');
  assert.equal(controller.getSnapshot().preset.id, 'bishop');

  controller.dispose();
});
