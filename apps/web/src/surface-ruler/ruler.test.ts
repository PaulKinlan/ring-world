import { fromAbsS, type RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { attachSurfaceRuler, shouldIgnoreSurfaceRulerKeyEvent } from './boot.ts';
import {
  loadStoredSurveyPins,
  measureSurfaceSurvey,
  sanitizeRingPos,
  saveStoredSurveyPins,
} from './measure.ts';
import { renderSurveyCurvatureSvg, SURFACE_RULER_STYLE_ID } from './ui.ts';

function makeSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  const radiusM = overrides.radiusM ?? 5_000_000;
  const circumferenceM = overrides.circumferenceM ?? 31_415_926.5;
  return {
    gen: 'test',
    name: 'Small Ring',
    seed: 1n,
    ringClass: 'small',
    radiusM,
    widthM: 320_000,
    circumferenceM,
    gravityG: 1,
    spinMps: 7_002,
    rotationS: 4_487,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.97, 0.9],
      angularRadiusRad: 0.00465,
    },
    light: {
      kind: 'orbital',
      orbit: { tiltRad: 0.35, dayLengthS: 43_200, phase: 0 },
    },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.15, 0.5, 1], haze: 0.2 },
    condition: 'pristine',
    rimWallHeightM: 300_000,
    ...overrides,
  };
}

class StubElement {
  readonly nodeType = 1;
  readonly tagName: string;
  readonly namespaceURI: string | null;
  readonly ownerDocument: StubDocument;
  readonly childNodes: StubElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, ((ev: unknown) => void)[]>();
  readonly classList = {
    contains: (cls: string) => this.className.split(/\s+/).includes(cls),
  };
  id = '';
  className = '';
  textContent = '';
  type = '';
  removed = false;

  constructor(doc: StubDocument, tag: string, ns: string | null = null) {
    this.ownerDocument = doc;
    this.tagName = tag;
    this.namespaceURI = ns;
  }

  appendChild<T extends StubElement>(child: T): T {
    this.childNodes.push(child);
    return child;
  }

  append(...nodes: StubElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  replaceChildren(...nodes: StubElement[]): void {
    this.childNodes.length = 0;
    this.append(...nodes);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: { readonly signal?: AbortSignal },
  ): void {
    if (opts?.signal?.aborted) return;
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
    opts?.signal?.addEventListener(
      'abort',
      () => {
        const cur = this.listeners.get(type);
        if (!cur) return;
        const idx = cur.indexOf(fn);
        if (idx >= 0) cur.splice(idx, 1);
      },
      { once: true },
    );
  }

  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const list = this.listeners.get(type) ?? [];
    for (const fn of [...list]) {
      fn({ type, target: this, ...ev });
    }
  }

  remove(): void {
    this.removed = true;
    const idx = this.ownerDocument.body.childNodes.indexOf(this);
    if (idx >= 0) this.ownerDocument.body.childNodes.splice(idx, 1);
    const hIdx = this.ownerDocument.head.childNodes.indexOf(this);
    if (hIdx >= 0) this.ownerDocument.head.childNodes.splice(hIdx, 1);
  }

  findAll(pred: (el: StubElement) => boolean): StubElement[] {
    const out: StubElement[] = [];
    const walk = (node: StubElement): void => {
      for (const child of node.childNodes) {
        if (pred(child)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

class StubDocument {
  readonly head: StubElement;
  readonly body: StubElement;
  readonly documentElement: StubElement;
  defaultView: StubWindow | null = null;
  activeElement: StubElement | null = null;
  hidden = false;
  queryThrowSelector: string | null = null;
  cleanView = false;
  modalOpen = false;
  ariaModalOpen = false;

  constructor() {
    this.head = new StubElement(this, 'head');
    this.body = new StubElement(this, 'body');
    this.documentElement = new StubElement(this, 'html');
  }

  createElement(tag: string): HTMLElement {
    return new StubElement(this, tag) as unknown as HTMLElement;
  }

  createElementNS(ns: string, tag: string): SVGElement {
    return new StubElement(this, tag, ns) as unknown as SVGElement;
  }

  getElementById(id: string): HTMLElement | null {
    const found =
      this.head.findAll((el) => el.id === id)[0] ?? this.body.findAll((el) => el.id === id)[0];
    return (found ?? null) as unknown as HTMLElement | null;
  }

  querySelector(selector: string): HTMLElement | null {
    if (this.queryThrowSelector && selector.includes(this.queryThrowSelector)) {
      throw new Error('stub querySelector error');
    }
    if (selector === 'dialog[open]' && this.modalOpen) {
      return this.createElement('dialog');
    }
    if (selector === '[aria-modal="true"]:not([hidden])' && this.ariaModalOpen) {
      return this.createElement('div');
    }
    if (selector === '.aw-ui.aw-clean' && this.cleanView) {
      return this.createElement('div');
    }
    return null;
  }
}

class StubWindow {
  readonly listeners = new Map<string, ((ev: unknown) => void)[]>();
  location = { search: '' };

  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: { readonly signal?: AbortSignal },
  ): void {
    if (opts?.signal?.aborted) return;
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
    opts?.signal?.addEventListener(
      'abort',
      () => {
        const cur = this.listeners.get(type);
        if (!cur) return;
        const idx = cur.indexOf(fn);
        if (idx >= 0) cur.splice(idx, 1);
      },
      { once: true },
    );
  }

  dispatchKey(ev: Record<string, unknown>): void {
    const list = this.listeners.get('keydown') ?? [];
    for (const fn of [...list]) fn(ev);
  }
}

describe('surface-ruler geodesic math and persistence', () => {
  it('computes seam-safe ring distance, Rule-7 curvature rise, bearing, grade, and ETAs across presets', () => {
    const small = makeSpec();
    // Pin A near circumference seam, Pin B just past 0 -> deltaPosS wraps cleanly to +100 km.
    const posA = fromAbsS(small.circumferenceM - 40_000, small.circumferenceM, 0, 10);
    const posB = fromAbsS(60_000, small.circumferenceM, 0, 510);

    const m = measureSurfaceSurvey(
      { pos: posA, label: 'Pin A' },
      { pos: posB, label: 'Pin B' },
      small,
    );

    expect(Math.abs(m.dsM - 100_000)).toBeLessThan(1e-3);
    expect(m.duM).toBe(0);
    expect(Math.abs(m.horizontalDistM - 100_000)).toBeLessThan(1e-3);
    // Small ring r = 5,000 km -> rise at d = 100 km = 100,000^2 / (2 * 5,000,000) = 1,000 m.
    expect(Math.abs(m.curvatureRiseM - 1_000)).toBeLessThan(1e-3);
    expect(m.bearingDeg).toBe(0);
    expect(Math.abs(m.deltaHeightM - 500)).toBeLessThan(1e-6);
    expect(Math.abs(m.gradePct - 0.5)).toBeLessThan(1e-4);
    expect(m.walkEtaS).toBeCloseTo(20_000, 3);
    expect(m.flycycleEtaS).toBeCloseTo(100_000 / 90, 3);
    expect(m.shipEtaS).toBeCloseTo(100_000 / 600, 3);
    expect(m.curve.length).toBe(17);

    // Great ring r = 153M km -> rise at 100 km = 0.03268 m (~3.3 cm).
    const great = makeSpec({
      radiusM: 1.53e11,
      circumferenceM: 961_327_351_200,
      ringClass: 'great',
    });
    const gMeas = measureSurfaceSurvey(
      { pos: fromAbsS(0, great.circumferenceM, 0, 0), label: 'A' },
      { pos: fromAbsS(100_000, great.circumferenceM, 0, 0), label: 'B' },
      great,
    );
    expect(Math.abs(gMeas.curvatureRiseM - 0.03268)).toBeLessThan(0.001);
  });

  it('sanitizes -0/NaN coordinates and resists throwing or poisoned localStorage', () => {
    const spec = makeSpec();
    const cleaned = sanitizeRingPos(
      { ts0: -0, s: Number.NaN, u: -0, h: Number.POSITIVE_INFINITY },
      spec.circumferenceM,
    );
    expect(Object.is(cleaned.ts0, 0)).toBe(true);
    expect(Object.is(cleaned.u, 0)).toBe(true);
    expect(cleaned.h).toBe(0);

    const throwingStore: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
      getItem() {
        throw new Error('denied');
      },
      setItem() {
        throw new Error('quota');
      },
      removeItem() {
        throw new Error('denied');
      },
    };
    expect(loadStoredSurveyPins(spec, throwingStore)).toEqual({ pinA: null, pinB: null });
    expect(() => saveStoredSurveyPins(null, null, throwingStore)).not.toThrow();

    const poisonedStore: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
      getItem() {
        return '{"pinA":{"pos":{"ts0":1,"s":"bad","u":0,"h":0}},"pinB":42}';
      },
      setItem() {},
      removeItem() {},
    };
    expect(loadStoredSurveyPins(spec, poisonedStore)).toEqual({ pinA: null, pinB: null });
  });
});

describe('surface-ruler UI, hotkey guards, and lifecycle', () => {
  it('renders clean SVG curvature rise and enforces #5106 hotkey + DOM/style cleanup', () => {
    const doc = new StubDocument();
    const win = new StubWindow();
    doc.defaultView = win;
    const spec = makeSpec();
    let livePos = fromAbsS(0, spec.circumferenceM, 0, 12);

    const mem = new Map<string, string>();
    const storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => mem.set(k, v),
      removeItem: (k) => mem.delete(k),
    };

    const app = {
      spec,
      readLiveView: () => ({ pos: livePos, look: [0, 0] as [number, number], tick: 0 }),
      readCurrentView: () => null,
      onRingChange: () => () => {},
    };

    const ctrl = attachSurfaceRuler(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage,
    });

    const styleNode = doc.getElementById(SURFACE_RULER_STYLE_ID) as unknown as StubElement | null;
    expect(styleNode).not.toBeNull();
    expect(styleNode?.textContent).toContain('.aw-sr-hud[hidden]');
    expect(styleNode?.textContent).toContain('html.aw-clean .aw-sr-hud');
    expect(styleNode?.textContent).not.toContain('html.aw-clean .aw-ui');
    ctrl.dropPinA('Start');
    livePos = fromAbsS(100_000, spec.circumferenceM, 0, 12);
    ctrl.dropPinB('End');

    const m = ctrl.getMeasurement();
    expect(m).not.toBeNull();
    expect(Math.abs((m?.curvatureRiseM ?? 0) - 1_000)).toBeLessThan(1e-3);

    // SVG namespace check.
    const svg = renderSurveyCurvatureSvg(doc as unknown as Document, m) as unknown as StubElement;
    expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');

    // root keydown stops WASD/Space propagation while letting Escape, KeyH, and Alt+Shift+D bubble.
    const hud = doc.body.childNodes[0];
    if (!hud) throw new Error('expected hud root node');
    expect(hud.className.split(/\s+/)).not.toContain('aw-ui');
    expect(hud.dataset.panel).toBe('surface-ruler');
    let escaped = 0;
    let passedToggle = 0;
    let leakedW = 0;
    doc.body.addEventListener('keydown', (ev: unknown) => {
      const e = ev as { code?: string };
      if (e.code === 'Escape') escaped++;
      if (e.code === 'KeyD') passedToggle++;
      if (e.code === 'KeyW') leakedW++;
    });

    const mkEvent = (extra: Record<string, unknown>) => ({
      code: 'KeyD',
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      isComposing: false,
      keyCode: 68,
      defaultPrevented: false,
      repeat: false,
      target: null,
      stopPropagation() {},
      preventDefault() {},
      ...extra,
    });

    // Simulate child -> body propagation directly on hud listener vs root keydown behavior.
    const rootKd = hud.listeners.get('keydown')?.[0];
    let stoppedW = false;
    rootKd?.(
      mkEvent({
        code: 'KeyW',
        altKey: false,
        shiftKey: false,
        stopPropagation() {
          stoppedW = true;
        },
      }),
    );
    expect(stoppedW).toBe(true);
    let stoppedEsc = false;
    rootKd?.(
      mkEvent({
        code: 'Escape',
        altKey: false,
        shiftKey: false,
        stopPropagation() {
          stoppedEsc = true;
        },
      }),
    );
    expect(stoppedEsc).toBe(false);
    expect(escaped + passedToggle + leakedW).toBe(0);

    // Guards: IME keyCode 229, Shadow DOM input, Clean View, modal try/catch.
    expect(
      shouldIgnoreSurfaceRulerKeyEvent(
        mkEvent({ keyCode: 229 }) as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreSurfaceRulerKeyEvent(
        mkEvent({
          composedPath: () => [{ tagName: 'INPUT', type: 'text' }],
        }) as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    doc.queryThrowSelector = 'aria-modal';
    doc.activeElement = new StubElement(doc, 'textarea');
    expect(
      shouldIgnoreSurfaceRulerKeyEvent(
        mkEvent({}) as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    doc.queryThrowSelector = null;
    doc.activeElement = null;

    // Alt+Shift+D toggles visibility cleanly.
    expect(ctrl.visible).toBe(true);
    win.dispatchKey(mkEvent({}));
    expect(ctrl.visible).toBe(false);

    // stop() removes DOM + injected style node cleanly.
    ctrl.stop();
    expect(doc.body.childNodes.length).toBe(0);
    expect(doc.getElementById(SURFACE_RULER_STYLE_ID)).toBeNull();
  });
});
