import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachDustDevils, DUST_DEVILS_STYLE_ID, shouldIgnoreDustDevilsKeyEvent } from './boot.ts';
import {
  attachDustDevilsRenderBridge,
  createDustDevilsSender,
  type DustDevilsPassTaker,
  sanitizeDustDevilItem,
} from './render-bridge.ts';
import { computeDustDevilField } from './vortex.ts';

function makeGreatRingSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    gen: 'test',
    name: 'Dust Test Ring',
    seed: 736n,
    ringClass: 'great',
    radiusM: 1.53e11,
    widthM: 1.6e9,
    circumferenceM: 961_327_351_200,
    gravityG: 1,
    spinMps: 1_224_903,
    rotationS: 784_819,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.97, 0.9],
      angularRadiusRad: 0.00465,
    },
    light: {
      kind: 'squares',
      plates: {
        count: 20,
        plateRadiusM: 3.06e10,
        angularLength: 0.15707963267948966,
        periodS: 1_728_000,
        phase: 0,
      },
    },
    oceanFraction: 0.36,
    atmosphere: { density: 1, tintRGB: [0.13, 0.37, 1], haze: 0.24 },
    condition: 'pristine',
    rimWallHeightM: 1_600_000,
    ...overrides,
  };
}

class StubEl {
  readonly tagName: string;
  readonly ownerDocument: StubDoc;
  readonly childNodes: StubEl[] = [];
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly listeners = new Map<string, ((ev: unknown) => void)[]>();
  readonly classList = {
    contains: (cls: string) => this.className.split(/\s+/).includes(cls),
  };
  id = '';
  className = '';
  textContent = '';
  type = '';

  constructor(doc: StubDoc, tag: string) {
    this.ownerDocument = doc;
    this.tagName = tag;
  }

  appendChild<T extends StubEl>(c: T): T {
    this.childNodes.push(c);
    return c;
  }

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }

  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  contains(node: unknown): boolean {
    if (node === this) return true;
    return this.childNodes.some((c) => c.contains(node));
  }

  remove(): void {
    for (const parent of [this.ownerDocument.body, this.ownerDocument.head]) {
      const idx = parent.childNodes.indexOf(this);
      if (idx >= 0) parent.childNodes.splice(idx, 1);
    }
  }
}

class StubDoc {
  readonly head = new StubEl(this, 'head');
  readonly body = new StubEl(this, 'body');
  readonly documentElement = new StubEl(this, 'html');
  activeElement: StubEl | null = null;
  hidden = false;
  cleanView = false;
  queryThrow = false;

  createElement(tag: string): HTMLElement {
    return new StubEl(this, tag) as unknown as HTMLElement;
  }

  getElementById(id: string): HTMLElement | null {
    const all = [...this.head.childNodes, ...this.body.childNodes];
    return (all.find((el) => el.id === id) ?? null) as unknown as HTMLElement | null;
  }

  querySelector(selector: string): HTMLElement | null {
    if (this.queryThrow) throw new Error('querySelector fail');
    if (selector === '.aw-ui.aw-clean' && this.cleanView) {
      return this.createElement('div');
    }
    return null;
  }
}

class StubWin {
  readonly listeners = new Map<string, ((ev: unknown) => void)[]>();

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatchKey(ev: Record<string, unknown>): void {
    const list = this.listeners.get('keydown') ?? [];
    for (const fn of [...list]) fn(ev);
  }
}

describe('dust-devils vortex field & MessageChannel render-bridge', () => {
  it('generates sunlit vortices at noon and suppresses inside vacuum or deep umbra', () => {
    const spec = makeGreatRingSpec();
    const vacuum = makeGreatRingSpec({ atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 } });
    const viewPos = { ts0: 0, s: 0, u: 0, h: 45 };

    // Halfway through 24h day = 43_200s -> solar noon!
    const noon = computeDustDevilField(spec, viewPos, 43_200, false);
    expect(noon.statusLabel).toBe('SUNLIT');
    expect(noon.devils.length).toBe(8);

    // 0s = midnight umbra -> empty!
    const umbra = computeDustDevilField(spec, viewPos, 0, false);
    expect(umbra.statusLabel).toBe('UMBRA');
    expect(umbra.devils.length).toBe(0);

    expect(computeDustDevilField(vacuum, viewPos, 43_200, false).statusLabel).toBe('VACUUM');

    // Sanitizer rejects malformed items & cleans -0.
    expect(sanitizeDustDevilItem({ pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } })).toBeNull();
    const cleaned = sanitizeDustDevilItem({
      pos: { ts0: -0, s: -0, u: 12, h: 4 },
      radiusM: 9999,
      strength: -5,
      tone: 'invalid',
    });
    expect(cleaned).not.toBeNull();
    expect(Object.is(cleaned?.pos.ts0, 0)).toBe(true);
    expect(cleaned?.radiusM).toBe(180);
    expect(cleaned?.tone).toBe('ochre');
  });

  it('delivers vortices asynchronously across real MessageChannel ports to DustDevilsPass taker', async () => {
    const scopeListeners: ((ev: MessageEvent) => void)[] = [];
    const scope: Pick<WorkerScope, 'addEventListener'> = {
      addEventListener: ((type: string, fn: (ev: MessageEvent) => void) => {
        if (type === 'message') scopeListeners.push(fn);
      }) as unknown as WorkerScope['addEventListener'],
    };

    const hooks = attachDustDevilsRenderBridge(scope);
    const spec = makeGreatRingSpec();
    let deliveredCount = 0;
    let deliveredSun = -1;
    let deliveredActive = false;

    const fakePass: DustDevilsPassTaker = {
      name: 'dust-devils',
      order: 354,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setDevils(devils) {
        deliveredCount = devils.length;
      },
      setSunVisible(sun) {
        deliveredSun = sun;
      },
      setActive(active) {
        deliveredActive = active;
      },
    };
    hooks.onPasses?.([fakePass as RenderPass], spec);

    const mc = new MessageChannel();
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardDustDevilsPort: true, port: mc.port2 } } as MessageEvent);
    }

    const sender = createDustDevilsSender(mc.port1);
    const field = computeDustDevilField(spec, { ts0: 0, s: 0, u: 0, h: 40 }, 43_200, false);
    sender.send(ringKey(spec), field.devils, field.sunVisible, { active: true });

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 25);
    });

    expect(deliveredActive).toBe(true);
    expect(deliveredCount).toBe(8);
    expect(deliveredSun).toBeGreaterThan(0.9);
    sender.close();
  });

  it('enforces #5106 hotkey guards, Escape/KeyH passthrough, and full DOM/<style> teardown on stop()', () => {
    const doc = new StubDoc();
    const win = new StubWin();
    const spec = makeGreatRingSpec();
    const sent: unknown[] = [];

    const app = {
      spec,
      readCurrentView: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: 40 },
        look: [0, 0] as [number, number],
        timeS: 43_200,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachDustDevils(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      renderSender: {
        send: (...args) => sent.push(args),
        setReducedMotion: () => {},
        clear: () => {},
        close: () => {},
      },
    });

    expect(doc.getElementById(DUST_DEVILS_STYLE_ID)).not.toBeNull();
    const host = doc.body.childNodes[0];
    if (!host) throw new Error('expected hud host');
    const hostKd = host.listeners.get('keydown')?.[0];

    let stoppedEsc = false;
    hostKd?.({
      code: 'Escape',
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      stopPropagation() {
        stoppedEsc = true;
      },
      preventDefault() {},
    });
    expect(stoppedEsc).toBe(false);

    let stoppedKeyH = false;
    hostKd?.({
      code: 'KeyH',
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      stopPropagation() {
        stoppedKeyH = true;
      },
      preventDefault() {},
    });
    expect(stoppedKeyH).toBe(false);

    let stoppedW = false;
    hostKd?.({
      code: 'KeyW',
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      isComposing: false,
      keyCode: 87,
      defaultPrevented: false,
      repeat: false,
      stopPropagation() {
        stoppedW = true;
      },
      preventDefault() {},
    });
    expect(stoppedW).toBe(true);

    const mkHotkey = (extra: Record<string, unknown> = {}) => ({
      code: 'KeyN',
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      isComposing: false,
      keyCode: 78,
      defaultPrevented: false,
      repeat: false,
      target: null,
      preventDefault() {},
      stopPropagation() {},
      ...extra,
    });

    expect(
      shouldIgnoreDustDevilsKeyEvent(
        mkHotkey({ keyCode: 229 }) as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    doc.queryThrow = true;
    doc.activeElement = new StubEl(doc, 'input');
    doc.activeElement.type = 'text';
    expect(
      shouldIgnoreDustDevilsKeyEvent(
        mkHotkey() as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    doc.queryThrow = false;
    doc.activeElement = null;

    expect(ctrl.visible).toBe(true);
    win.dispatchKey(mkHotkey());
    expect(ctrl.visible).toBe(false);

    ctrl.stop();
    expect(doc.body.childNodes.length).toBe(0);
    expect(doc.getElementById(DUST_DEVILS_STYLE_ID)).toBeNull();
    expect(sent.length).toBeGreaterThanOrEqual(2);
  });
});
