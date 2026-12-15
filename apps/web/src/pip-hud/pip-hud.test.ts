// Unit tests for the lazy, strictly feature-detected Document Picture-in-Picture
// Telemetry / Compass / Ring Coordinates mini-HUD (`Refs #4800`).
import {
  absS,
  fromAbsS,
  type RingOverrides,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import {
  CYLINDER_LIGHT_SOURCES_FLAG,
  frameDayFractionAt,
  frameTimeForDayFraction,
} from '@arcward/light';
import { buildOneillCylinderRingSpec } from '@arcward/render';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate, AppViewSnapshot, LiveViewPose } from '../app.ts';
import { getSharedRafStats, type SharedRafWindowLike } from '../shared/raf-loop.ts';
import { buildRing } from '../world.ts';
import {
  createPipHudController,
  createPipHudTrigger,
  DEFAULT_PIP_HEIGHT,
  DEFAULT_PIP_WIDTH,
  formatAltitude,
  formatLocalSolarClock,
  formatRimOffset,
  formatSpeed,
  habitatLabelForSpec,
  headingFromYawRad,
  isDocumentPipSupported,
  MAX_PIP_HEIGHT,
  MAX_PIP_WIDTH,
  MIN_PIP_HEIGHT,
  MIN_PIP_WIDTH,
  PIP_HUD_CSS,
  PIP_HUD_STYLE_ATTR,
  PIP_TRIGGER_CSS,
  PIP_TRIGGER_STYLE_ATTR,
  resolveDocumentPipApi,
  samplePipTelemetry,
} from './index.ts';
import type {
  DocumentPictureInPictureLike,
  DocumentPictureInPictureRequestOptions,
  PipHudRestoreReason,
  PipHudState,
  PipOpenerWindowLike,
  PipWindowLike,
} from './types.ts';

// ---------------------------------------------------------------------------
// Minimal deterministic fake DOM & Document Picture-in-Picture test harness
// ---------------------------------------------------------------------------

class FakeElement {
  readonly tagName: string;
  ownerDocument: FakeDocument;
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Set<EventListener>>();
  className = '';
  type = '';
  disabled = false;
  hidden = false;
  title = '';
  private _text = '';

  constructor(tag: string, ownerDocument: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  get textContent(): string {
    return this._text;
  }

  set textContent(value: string) {
    this._text = String(value);
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  appendChild(child: FakeElement): FakeElement {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  addEventListener(type: string, listener: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  click(): void {
    const set = this.listeners.get('click');
    if (!set) return;
    for (const fn of [...set]) {
      fn({ type: 'click', target: this } as unknown as Event);
    }
  }

  matchesSelector(selector: string): boolean {
    const attrMatch = /^([a-z0-9-]+)?\[([a-z0-9-]+)\]$/i.exec(selector);
    if (attrMatch) {
      const tag = attrMatch[1];
      const attr = attrMatch[2] as string;
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      return this.attrs.has(attr);
    }
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return this.className.split(/\s+/).includes(cls);
    }
    return this.tagName === selector.toUpperCase();
  }

  querySelector(selector: string): FakeElement | null {
    for (const child of this.children) {
      if (child.matchesSelector(selector)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    for (const child of this.children) {
      if (child.matchesSelector(selector)) out.push(child);
      out.push(...child.querySelectorAll(selector));
    }
    return out;
  }
}

class FakeDocument {
  title = '';
  hidden = false;
  visibilityState: DocumentVisibilityState = 'visible';
  readonly documentElement: FakeElement;
  readonly head: FakeElement;
  readonly body: FakeElement;
  readonly listeners = new Map<string, Set<EventListener>>();

  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.head = new FakeElement('head', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  adoptNode(node: FakeElement): FakeElement {
    const walk = (el: FakeElement): void => {
      el.ownerDocument = this;
      for (const child of el.children) walk(child);
    };
    walk(node);
    return node;
  }

  addEventListener(type: string, listener: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }
}

interface FakePipWindow extends PipWindowLike {
  readonly fakeDoc: FakeDocument;
  readonly listeners: Map<string, Set<EventListener>>;
  closed: boolean;
  closeCalls: number;
  focusCalls: number;
  readonly rafQueue: Map<number, FrameRequestCallback>;
  fire(type: string): void;
  stepRaf(nowMs: number): void;
}

function createFakePipWindow(opts?: {
  withRaf?: boolean;
  emitPageHideOnClose?: boolean;
}): FakePipWindow {
  const withRaf = opts?.withRaf ?? true;
  const emitPageHideOnClose = opts?.emitPageHideOnClose ?? true;
  const fakeDoc = new FakeDocument();
  const listeners = new Map<string, Set<EventListener>>();
  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;

  const fire = (type: string): void => {
    const set = listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      fn({ type } as Event);
    }
  };

  const win: FakePipWindow = {
    fakeDoc,
    document: fakeDoc as unknown as Document,
    listeners,
    closed: false,
    closeCalls: 0,
    focusCalls: 0,
    rafQueue,
    close() {
      win.closeCalls += 1;
      if (win.closed) return;
      win.closed = true;
      if (emitPageHideOnClose) {
        fire('pagehide');
      }
    },
    focus() {
      win.focusCalls += 1;
    },
    addEventListener(type: string, listener: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
    ...(withRaf
      ? {
          requestAnimationFrame(cb: FrameRequestCallback): number {
            const id = nextRafId++;
            rafQueue.set(id, cb);
            return id;
          },
          cancelAnimationFrame(id: number): void {
            rafQueue.delete(id);
          },
        }
      : {}),
    fire,
    stepRaf(nowMs: number) {
      const pending = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of pending) {
        cb(nowMs);
      }
    },
  };
  return win;
}

interface FakeOpenerWindow extends PipOpenerWindowLike {
  readonly fakeDoc: FakeDocument;
  readonly listeners: Map<string, Set<EventListener>>;
  focusCalls: number;
  fire(type: string): void;
}

function createFakeOpenerWindow(pipApi?: DocumentPictureInPictureLike | null): FakeOpenerWindow {
  const fakeDoc = new FakeDocument();
  const listeners = new Map<string, Set<EventListener>>();
  const win: FakeOpenerWindow = {
    fakeDoc,
    document: fakeDoc as unknown as Document,
    listeners,
    focusCalls: 0,
    ...(pipApi !== undefined ? { documentPictureInPicture: pipApi } : {}),
    focus() {
      win.focusCalls += 1;
    },
    addEventListener(type: string, listener: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
    fire(type: string) {
      const set = listeners.get(type);
      if (!set) return;
      for (const fn of [...set]) {
        fn({ type } as Event);
      }
    },
  };
  return win;
}

interface FakeAppHarness {
  readonly app: App;
  spec: RingSpec;
  liveView: LiveViewPose | null;
  currentView: AppViewSnapshot | null;
  readonly viewListeners: Set<() => void>;
  readonly ringListeners: Set<(next: AppRingUpdate) => void>;
  emitSimView(): void;
  emitRingSwap(nextSpec: RingSpec): void;
}

function makeSpec(name: string, overrides: RingOverrides = {}): RingSpec {
  return buildRing(name, overrides).spec;
}

function createFakeApp(name = 'Alder'): FakeAppHarness {
  const initialSpec = makeSpec(name);
  const viewListeners = new Set<() => void>();
  const ringListeners = new Set<(next: AppRingUpdate) => void>();

  const harness: FakeAppHarness = {
    spec: initialSpec,
    liveView: {
      tick: 1,
      pos: { ts0: 10, s: 120, u: 12_500, h: 420 },
      look: [Math.PI / 2, 0],
    },
    currentView: {
      pos: { ts0: 10, s: 120, u: 12_500, h: 420 },
      look: [Math.PI / 2, 0],
      timeS: 0,
      mode: 'fly',
    },
    viewListeners,
    ringListeners,
    emitSimView() {
      for (const fn of [...viewListeners]) fn();
    },
    emitRingSwap(nextSpec: RingSpec) {
      harness.spec = nextSpec;
      const update = {
        spec: nextSpec,
        address: { ring: nextSpec.name, overrides: {}, flags: [] },
        spawn: { ts0: 0, s: 0, u: 0, h: 120 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
        fromClass: initialSpec.ringClass,
        toClass: nextSpec.ringClass,
        keepView: false,
      };
      for (const fn of [...ringListeners]) fn(update);
    },
    app: null as unknown as App,
  };

  (harness as { app: App }).app = {
    get spec() {
      return harness.spec;
    },
    get address() {
      return { ring: harness.spec.name, overrides: {}, flags: [] };
    },
    sim: {
      on(type: string, fn: () => void) {
        if (type === 'view') {
          viewListeners.add(fn);
          return () => {
            viewListeners.delete(fn);
          };
        }
        return () => {};
      },
    },
    readLiveView() {
      return harness.liveView;
    },
    readCurrentView() {
      return harness.currentView;
    },
    onRingChange(fn: (next: AppRingUpdate) => void) {
      ringListeners.add(fn);
      return () => {
        ringListeners.delete(fn);
      };
    },
  } as unknown as App;

  return harness;
}

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// 1. Feature detection & pure telemetry formatting
// ---------------------------------------------------------------------------

describe('Document Picture-in-Picture feature detection', () => {
  it('detects support strictly and never throws on null/restricted windows', () => {
    expect(isDocumentPipSupported(null)).toBe(false);
    expect(isDocumentPipSupported(undefined)).toBe(false);
    expect(isDocumentPipSupported({})).toBe(false);
    expect(isDocumentPipSupported({ documentPictureInPicture: null })).toBe(false);
    expect(
      isDocumentPipSupported({
        documentPictureInPicture: {} as unknown as DocumentPictureInPictureLike,
      }),
    ).toBe(false);

    const throwingWin = Object.defineProperty({}, 'documentPictureInPicture', {
      get() {
        throw new Error('blocked');
      },
      enumerable: true,
    }) as PipOpenerWindowLike;
    expect(isDocumentPipSupported(throwingWin)).toBe(false);
    expect(resolveDocumentPipApi(throwingWin)).toBeNull();

    const api: DocumentPictureInPictureLike = {
      requestWindow: async () => createFakePipWindow(),
    };
    expect(isDocumentPipSupported({ documentPictureInPicture: api })).toBe(true);
    expect(resolveDocumentPipApi({ documentPictureInPicture: api })).toBe(api);
  });
});

describe('PiP telemetry formatting & seam-wrapped speed sampling', () => {
  it('formats headings, local solar clocks, habitat labels, altitude, speed, and rim offsets', () => {
    expect(headingFromYawRad(0)).toEqual({
      headingDeg: 0,
      cardinal: 'N',
      ringDirection: 'Spinward',
    });
    expect(headingFromYawRad(Math.PI / 2)).toEqual({
      headingDeg: 90,
      cardinal: 'E',
      ringDirection: 'North Rim',
    });
    expect(headingFromYawRad(-Math.PI / 2)).toEqual({
      headingDeg: 270,
      cardinal: 'W',
      ringDirection: 'South Rim',
    });
    expect(headingFromYawRad(Number.NaN).headingDeg).toBe(0);

    expect(formatLocalSolarClock(0)).toEqual({ localTimeLabel: '00:00 LT', solarPhase: 'Night' });
    expect(formatLocalSolarClock(0.25)).toEqual({ localTimeLabel: '06:00 LT', solarPhase: 'Dawn' });
    expect(formatLocalSolarClock(0.5)).toEqual({ localTimeLabel: '12:00 LT', solarPhase: 'Day' });
    expect(formatLocalSolarClock(0.75)).toEqual({ localTimeLabel: '18:00 LT', solarPhase: 'Dusk' });
    expect(formatLocalSolarClock(-0.25)).toEqual({
      localTimeLabel: '18:00 LT',
      solarPhase: 'Dusk',
    });

    const openRing = makeSpec('Alder');
    const banded = makeSpec('Banded', { generator: 'oneill-banded-v1', ends: 'caps', bands: 3 });
    const closedCyl = makeSpec('Cylinder', { ends: 'caps', bands: 1 });
    const topopolis = makeSpec('Loop', { generator: 'topopolis-v1' });
    expect(habitatLabelForSpec(openRing)).toBe('Open Ring');
    expect(habitatLabelForSpec(banded)).toBe('Banded Cylinder');
    expect(habitatLabelForSpec(closedCyl)).toBe('Closed Cylinder');
    expect(habitatLabelForSpec(topopolis)).toBe('Topopolis Loop');
    expect(habitatLabelForSpec(undefined)).toBe('Open Ring');

    expect(formatAltitude(-12.4)).toBe('-12 m');
    expect(formatAltitude(450)).toBe('450 m');
    expect(formatAltitude(1_250)).toBe('1.25 km');
    expect(formatAltitude(12_540)).toBe('12.5 km');
    expect(formatAltitude(Number.NaN)).toBe('0 m');

    expect(formatSpeed(-5)).toBe('0.0 m/s');
    expect(formatSpeed(42.34)).toBe('42.3 m/s');
    expect(formatSpeed(150.4)).toBe('150 m/s');
    expect(formatSpeed(2_500)).toBe('2.50 km/s');

    expect(formatRimOffset(0.01)).toBe('0.0 km (Axis)');
    expect(formatRimOffset(12.54)).toBe('+12.5 km');
    expect(formatRimOffset(-8.44)).toBe('-8.4 km');
  });

  it('computes seam-wrapped velocity cleanly and resets stale (>10s) samples', () => {
    const harness = createFakeApp('Alder');
    const tiles = Math.round(harness.spec.circumferenceM / TILE_BASE_M);
    const beforeSeam: RingPos = { ts0: tiles - 1, s: TILE_BASE_M - 20, u: 0, h: 100 };
    const afterSeam: RingPos = { ts0: 0, s: 30, u: 0, h: 100 };

    harness.liveView = { tick: 1, pos: beforeSeam, look: [0, 0] };
    const first = samplePipTelemetry(harness.app, null, 1_000, 0);
    expect(first.snapshot.speedMps).toBe(0);

    // Moved +50 m across the ring seam in 0.5 s => 100 m/s (NOT circumference/0.5!).
    harness.liveView = { tick: 2, pos: afterSeam, look: [0, 0] };
    const second = samplePipTelemetry(
      harness.app,
      first.nextHistory,
      1_500,
      first.snapshot.speedMps,
    );
    expect(second.snapshot.speedMps).toBeCloseTo(100, 1);

    // Same timestamp keeps previous speed instead of dividing by zero.
    const sameTs = samplePipTelemetry(
      harness.app,
      second.nextHistory,
      1_500,
      second.snapshot.speedMps,
    );
    expect(sameTs.snapshot.speedMps).toBeCloseTo(100, 1);

    // Stale >10 s gap resets velocity to 0 instead of keeping stale speed forever.
    const stale = samplePipTelemetry(
      harness.app,
      second.nextHistory,
      15_000,
      second.snapshot.speedMps,
    );
    expect(stale.snapshot.speedMps).toBe(0);
  });

  it('samples physical light-source solar clock on glasshouse cylinders (#6271)', () => {
    const bandedSpec = buildOneillCylinderRingSpec(makeSpec('glasshouse'), 'banded-cylinder');
    const pos = fromAbsS(bandedSpec.circumferenceM / 12, bandedSpec.circumferenceM, 0, 20);
    const sAbs = absS(pos);
    const sourceNoonS = frameTimeForDayFraction(bandedSpec, sAbs, 0.5, true);
    expect(
      Math.abs(frameDayFractionAt(bandedSpec, sAbs, sourceNoonS, false) - 0.5),
    ).toBeGreaterThan(0.05);

    const { snapshot } = samplePipTelemetry(
      {
        spec: bandedSpec,
        flags: ['oneill-cylinder', CYLINDER_LIGHT_SOURCES_FLAG],
        readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
        readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: sourceNoonS, mode: 'fly' }),
      } as unknown as App,
      null,
      1_000,
      0,
    );
    expect(snapshot.localTimeLabel).toBe('12:00 LT');
    expect(snapshot.solarPhase).toBe('Day');
  });
});

// ---------------------------------------------------------------------------
// 2. Unsupported browser fallback (Safari / Firefox)
// ---------------------------------------------------------------------------

describe('Unsupported browser fallback', () => {
  it('returns unsupported handle and null trigger with zero DOM or listeners', async () => {
    const harness = createFakeApp('Alder');
    const openerWin = createFakeOpenerWindow();
    const ctrl = createPipHudController(harness.app, { win: openerWin });

    expect(ctrl.supported).toBe(false);
    expect(ctrl.state).toBe('unsupported');
    expect(ctrl.pipWindow).toBeNull();
    expect(await ctrl.open()).toBe(false);
    expect(await ctrl.toggle()).toBe(false);
    ctrl.close();
    ctrl.dispose();

    const snap = ctrl.update();
    expect(snap.ringName).toBe('Alder');
    expect(harness.viewListeners.size).toBe(0);
    expect(harness.ringListeners.size).toBe(0);

    const trigger = createPipHudTrigger(harness.app, {
      win: openerWin,
      host: openerWin.fakeDoc.body as unknown as HTMLElement,
    });
    expect(trigger).toBeNull();
    expect(openerWin.fakeDoc.head.children).toHaveLength(0);
    expect(openerWin.fakeDoc.body.children).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 3. Document PiP lifecycle, synchronous activation, live updates & restore
// ---------------------------------------------------------------------------

describe('createPipHudController lifecycle', () => {
  it('calls requestWindow synchronously inside open(), clamps options, and deduplicates opens', async () => {
    const harness = createFakeApp('Alder');
    const receivedOpts: Array<DocumentPictureInPictureRequestOptions | undefined> = [];
    let resolveWin!: (w: PipWindowLike) => void;
    let syncCalled = false;

    const pipApi: DocumentPictureInPictureLike = {
      requestWindow(opts) {
        syncCalled = true;
        receivedOpts.push(opts);
        return new Promise<PipWindowLike>((resolve) => {
          resolveWin = resolve;
        });
      },
    };
    const openerWin = createFakeOpenerWindow(pipApi);
    const states: PipHudState[] = [];
    const ctrl = createPipHudController(harness.app, {
      win: openerWin,
      width: 9_999,
      height: 10,
      disallowReturnToOpener: true,
      preferInitialWindowPlacement: true,
      onStateChange: (s) => states.push(s),
    });

    expect(ctrl.supported).toBe(true);
    expect(ctrl.state).toBe('closed');
    expect(harness.viewListeners.size).toBe(0);
    expect(harness.ringListeners.size).toBe(0);

    const p1 = ctrl.open();
    // MUST be invoked synchronously before any `await` so user activation is preserved!
    expect(syncCalled).toBe(true);
    expect(ctrl.state).toBe('opening');
    expect(receivedOpts).toEqual([
      {
        width: MAX_PIP_WIDTH,
        height: MIN_PIP_HEIGHT,
        disallowReturnToOpener: true,
        preferInitialWindowPlacement: true,
      },
    ]);

    // Concurrent open() while opening deduplicates to the exact same promise.
    const p2 = ctrl.open();
    expect(p2).toBe(p1);
    expect(receivedOpts).toHaveLength(1);

    const pipWin = createFakePipWindow();
    resolveWin(pipWin);
    expect(await p1).toBe(true);
    expect(ctrl.state).toBe('open');
    expect(ctrl.pipWindow).toBe(pipWin);
    expect(states).toEqual(['opening', 'open']);

    // Calling open() while already open focuses existing PiP window instead of opening another.
    expect(await ctrl.open()).toBe(true);
    expect(receivedOpts).toHaveLength(1);
    expect(pipWin.focusCalls).toBe(1);

    ctrl.dispose();
  });

  it('mounts standalone styles/DOM, updates via sim/ring/rAF, and tears down cleanly on pagehide', async () => {
    const harness = createFakeApp('Alder');
    const pipWin = createFakePipWindow({ withRaf: true });
    let clockMs = 1_000;

    const pipApi: DocumentPictureInPictureLike = {
      requestWindow: async () => pipWin,
    };
    const openerWin = createFakeOpenerWindow(pipApi);
    const restoreHost = openerWin.fakeDoc.createElement('div');
    openerWin.fakeDoc.body.appendChild(restoreHost);

    const restores: PipHudRestoreReason[] = [];
    const ctrl = createPipHudController(harness.app, {
      win: openerWin,
      restoreHost: restoreHost as unknown as HTMLElement,
      intervalMs: 200,
      nowMs: () => clockMs,
      onRestore: (reason) => restores.push(reason),
    });

    expect(await ctrl.open()).toBe(true);

    // Stylesheet injected once into PiP <head>, never into opener <head>.
    expect(pipWin.fakeDoc.head.querySelectorAll(`style[${PIP_HUD_STYLE_ATTR}]`)).toHaveLength(1);
    expect(openerWin.fakeDoc.head.querySelectorAll(`style[${PIP_HUD_STYLE_ATTR}]`)).toHaveLength(0);
    expect(pipWin.fakeDoc.title).toBe('Arcward — Telemetry HUD');

    const root = pipWin.fakeDoc.body.querySelector('.aw-pip-root');
    expect(root).not.toBeNull();
    expect(root?.querySelector('.aw-pip-ring')?.textContent).toBe('Alder');
    expect(root?.querySelector('.aw-pip-heading')?.textContent).toBe('090° E');
    expect(root?.querySelector('.aw-pip-bearing')?.textContent).toBe('North Rim');
    expect(harness.viewListeners.size).toBe(1);
    expect(harness.ringListeners.size).toBe(1);
    expect(getSharedRafStats(pipWin as SharedRafWindowLike).running).toBe(true);

    // Live update via sim 'view' event.
    clockMs = 1_500;
    harness.liveView = {
      tick: 2,
      pos: { ts0: 10, s: 220, u: 12_500, h: 1_500 },
      look: [Math.PI, 0],
    };
    harness.emitSimView();
    expect(root?.querySelector('.aw-pip-heading')?.textContent).toBe('180° S');
    expect(root?.querySelector('.aw-pip-bearing')?.textContent).toBe('Antispinward');

    // Live update via PiP window's own rAF (even when opener tab is hidden!).
    openerWin.fakeDoc.hidden = true;
    openerWin.fakeDoc.visibilityState = 'hidden';
    clockMs = 1_800;
    harness.liveView = {
      tick: 3,
      pos: { ts0: 10, s: 250, u: 0, h: 800 },
      look: [0, 0],
    };
    pipWin.stepRaf(1_000);
    pipWin.stepRaf(1_250);
    expect(root?.querySelector('.aw-pip-heading')?.textContent).toBe('000° N');

    // Live ring hot-swap updates ring name and resets speed cleanly.
    const nextSpec = makeSpec('Beryl', { generator: 'topopolis-v1' });
    clockMs = 2_000;
    harness.liveView = { tick: 4, pos: { ts0: 500, s: 0, u: 0, h: 100 }, look: [0, 0] };
    harness.emitRingSwap(nextSpec);
    expect(root?.querySelector('.aw-pip-ring')?.textContent).toBe('Beryl');
    expect(root?.querySelector('.aw-pip-meta')?.textContent).toContain('Topopolis Loop');

    // Simulate OS closing the PiP window (`pagehide`).
    pipWin.closed = true;
    pipWin.fire('pagehide');

    expect(ctrl.state).toBe('closed');
    expect(ctrl.pipWindow).toBeNull();
    expect(restores).toEqual(['user-close']);
    expect(harness.viewListeners.size).toBe(0);
    expect(harness.ringListeners.size).toBe(0);
    expect(getSharedRafStats(pipWin as SharedRafWindowLike).running).toBe(false);
    expect(getSharedRafStats(pipWin as SharedRafWindowLike).subscriberCount).toBe(0);
    expect(pipWin.listeners.get('pagehide')?.size ?? 0).toBe(0);
    expect(openerWin.listeners.get('pagehide')?.size ?? 0).toBe(0);

    // Restored cleanly into `restoreHost`, Return button hidden while docked.
    expect(restoreHost.children).toHaveLength(1);
    expect(restoreHost.children[0]).toBe(root);
    expect(root?.ownerDocument).toBe(openerWin.fakeDoc);
    expect(root?.querySelector('.aw-pip-return')?.hidden).toBe(true);

    // Re-opening cleans up previously docked view (no duplicate DOM nodes!).
    const pipWin2 = createFakePipWindow({ withRaf: true });
    pipApi.requestWindow = async () => pipWin2;
    expect(await ctrl.open()).toBe(true);
    expect(restoreHost.children).toHaveLength(0);
    expect(pipWin2.fakeDoc.body.querySelector('.aw-pip-root')).not.toBeNull();

    // Clicking the in-PiP "Return" button focuses opener, closes pipWin2, and fires `onRestore` ONCE
    // even though `pipWin2.close()` synchronously fires `pagehide`!
    const returnBtn = pipWin2.fakeDoc.body.querySelector('.aw-pip-return');
    expect(returnBtn?.hidden).toBe(false);
    returnBtn?.click();
    expect(openerWin.focusCalls).toBe(1);
    expect(pipWin2.closeCalls).toBe(1);
    expect(ctrl.state).toBe('closed');
    expect(restores).toEqual(['user-close', 'user-close']);
    expect(restoreHost.children).toHaveLength(1);

    // `dispose()` destroys the restored view inside `restoreHost` cleanly.
    ctrl.dispose();
    expect(restoreHost.children).toHaveLength(0);
    expect(await ctrl.open()).toBe(false);
  });

  it('uses setInterval fallback when pipWin lacks rAF, and handles opener pagehide & programmatic close', async () => {
    vi.useFakeTimers();
    const harness = createFakeApp('Alder');
    const pipWin1 = createFakePipWindow({ withRaf: false });
    const pipWin2 = createFakePipWindow({ withRaf: false });
    let nextWin = pipWin1;

    const pipApi: DocumentPictureInPictureLike = {
      requestWindow: async () => nextWin,
    };
    const openerWin = createFakeOpenerWindow(pipApi);
    const restores: PipHudRestoreReason[] = [];

    const ctrl = createPipHudController(harness.app, {
      win: openerWin,
      intervalMs: 100,
      onRestore: (r) => restores.push(r),
    });

    expect(await ctrl.open()).toBe(true);
    harness.liveView = { tick: 2, pos: { ts0: 10, s: 120, u: 0, h: 100 }, look: [Math.PI, 0] };
    vi.advanceTimersByTime(100);
    expect(pipWin1.fakeDoc.body.querySelector('.aw-pip-heading')?.textContent).toBe('180° S');

    // Programmatic close stops interval and closes pipWin1.
    ctrl.close();
    expect(ctrl.state).toBe('closed');
    expect(pipWin1.closeCalls).toBe(1);
    expect(restores).toEqual(['programmatic']);
    expect(vi.getTimerCount()).toBe(0);

    // Second open + opener tab `pagehide` closes pipWin2 with `'opener-hide'`.
    nextWin = pipWin2;
    expect(await ctrl.open()).toBe(true);
    openerWin.fire('pagehide');
    expect(ctrl.state).toBe('closed');
    expect(pipWin2.closeCalls).toBe(1);
    expect(restores).toEqual(['programmatic', 'opener-hide']);
    expect(vi.getTimerCount()).toBe(0);

    ctrl.dispose();
  });

  it('closes late-resolving PiP window if close() or dispose() raced pending requestWindow()', async () => {
    const harness = createFakeApp('Alder');
    let resolveWin!: (w: PipWindowLike) => void;
    const pipApi: DocumentPictureInPictureLike = {
      requestWindow: () =>
        new Promise<PipWindowLike>((resolve) => {
          resolveWin = resolve;
        }),
    };
    const openerWin = createFakeOpenerWindow(pipApi);
    const restores: PipHudRestoreReason[] = [];
    const ctrl = createPipHudController(harness.app, {
      win: openerWin,
      onRestore: (r) => restores.push(r),
    });

    // Race #1: close() cancels pending open, late window is closed, and retry still works.
    const pendingClose = ctrl.open();
    expect(ctrl.state).toBe('opening');
    ctrl.close();
    expect(ctrl.state).toBe('closed');
    const lateWin1 = createFakePipWindow();
    resolveWin(lateWin1);
    expect(await pendingClose).toBe(false);
    expect(lateWin1.closeCalls).toBe(1);
    expect(lateWin1.fakeDoc.body.children).toHaveLength(0);
    expect(restores).toEqual([]);

    // Retry after cancelled open works cleanly, and closing without pagehide is caught on rAF.
    const retryPending = ctrl.open();
    const okWin = createFakePipWindow({ withRaf: true });
    resolveWin(okWin);
    expect(await retryPending).toBe(true);
    expect(ctrl.state).toBe('open');
    const overridden = ctrl.update({ modeLabel: 'Hover' });
    expect(overridden.modeLabel).toBe('Hover');
    expect(
      okWin.fakeDoc.body.querySelectorAll('.aw-pip-value').some((el) => el.textContent === 'Hover'),
    ).toBe(true);

    okWin.closed = true;
    okWin.stepRaf(500);
    expect(ctrl.state).toBe('closed');
    expect(restores).toEqual(['user-close']);

    // Race #2: dispose() cancels pending open permanently.
    const pendingDispose = ctrl.open();
    expect(ctrl.state).toBe('opening');
    ctrl.dispose();

    const lateWin2 = createFakePipWindow();
    resolveWin(lateWin2);
    expect(await pendingDispose).toBe(false);
    expect(lateWin2.closeCalls).toBe(1);
    expect(lateWin2.fakeDoc.body.children).toHaveLength(0);
    expect(ctrl.pipWindow).toBeNull();
    expect(restores).toEqual(['user-close']);
  });

  it('recovers cleanly when requestWindow rejects or throws synchronously', async () => {
    const harness = createFakeApp('Alder');
    const errors: unknown[] = [];
    let mode: 'reject' | 'throw' | 'ok' = 'reject';
    const okWin = createFakePipWindow();
    const pipApi: DocumentPictureInPictureLike = {
      requestWindow() {
        if (mode === 'throw') throw new Error('sync denied');
        if (mode === 'reject') return Promise.reject(new Error('NotAllowedError'));
        return Promise.resolve(okWin);
      },
    };
    const openerWin = createFakeOpenerWindow(pipApi);
    const ctrl = createPipHudController(harness.app, {
      win: openerWin,
      onError: (e) => errors.push(e),
    });

    expect(await ctrl.open()).toBe(false);
    expect(ctrl.state).toBe('closed');

    mode = 'throw';
    expect(await ctrl.open()).toBe(false);
    expect(ctrl.state).toBe('closed');
    expect(errors).toHaveLength(2);

    mode = 'ok';
    expect(await ctrl.open()).toBe(true);
    expect(ctrl.state).toBe('open');
    ctrl.dispose();
  });
});

// ---------------------------------------------------------------------------
// 4. Progressive trigger button & CSS / cold-boot guards
// ---------------------------------------------------------------------------

describe('createPipHudTrigger & zero-cold-boot contract', () => {
  it('mounts accessible progressive button, toggles PiP cleanly, and syncs aria-pressed', async () => {
    const harness = createFakeApp('Alder');
    const pipWin = createFakePipWindow();
    let seenOpts: DocumentPictureInPictureRequestOptions | undefined;
    const pipApi: DocumentPictureInPictureLike = {
      requestWindow: async (opts) => {
        seenOpts = opts;
        return pipWin;
      },
    };
    const openerWin = createFakeOpenerWindow(pipApi);

    const trigger = createPipHudTrigger(harness.app, {
      win: openerWin,
      host: openerWin.fakeDoc.body as unknown as HTMLElement,
    });
    expect(trigger).not.toBeNull();
    if (!trigger) return;

    const btn = trigger.button as unknown as FakeElement;
    expect(
      openerWin.fakeDoc.head.querySelectorAll(`style[${PIP_TRIGGER_STYLE_ATTR}]`),
    ).toHaveLength(1);
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.textContent).toBe('Pop out HUD');

    btn.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(seenOpts).toEqual({
      width: DEFAULT_PIP_WIDTH,
      height: DEFAULT_PIP_HEIGHT,
      disallowReturnToOpener: false,
    });
    expect(trigger.controller.state).toBe('open');
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(btn.textContent).toBe('Return HUD');

    // OS close resets trigger button state cleanly.
    pipWin.closed = true;
    pipWin.fire('pagehide');
    expect(trigger.controller.state).toBe('closed');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.textContent).toBe('Pop out HUD');

    trigger.dispose();
    expect(openerWin.fakeDoc.body.children).toHaveLength(0);
    expect(btn.listeners.get('click')?.size ?? 0).toBe(0);
  });

  it('keeps styles clean (no !important, no aw-ui, reduced-motion & forced-colors) and 0 cold-boot static imports', () => {
    for (const css of [PIP_HUD_CSS, PIP_TRIGGER_CSS]) {
      expect(css).not.toMatch(/!\s*important/i);
      expect(css).not.toContain('aw-ui');
      expect(css).toContain('prefers-reduced-motion: reduce');
      expect(css).toContain('forced-colors: active');
    }
    expect(PIP_TRIGGER_CSS).not.toMatch(/\bhtml\b|\bbody\b/);
    expect(MIN_PIP_WIDTH).toBeLessThan(DEFAULT_PIP_WIDTH);
    expect(DEFAULT_PIP_WIDTH).toBeLessThan(MAX_PIP_WIDTH);
    expect(MIN_PIP_HEIGHT).toBeLessThan(DEFAULT_PIP_HEIGHT);
    expect(DEFAULT_PIP_HEIGHT).toBeLessThan(MAX_PIP_HEIGHT);

    // Cold-boot entry modules MUST NOT statically import `pip-hud` (0 B bare `/` impact, #4765).
    const coldBootSources = import.meta.glob(
      ['../main.ts', '../app.ts', '../skeleton/wire.ts', '../skeleton/flags.ts'],
      { query: '?raw', import: 'default', eager: true },
    ) as Record<string, string>;
    expect(Object.keys(coldBootSources).length).toBeGreaterThanOrEqual(4);
    for (const [path, src] of Object.entries(coldBootSources)) {
      expect(src, `${path} must not statically import pip-hud`).not.toMatch(
        /^\s*import\s+[^'"]*['"][^'"]*pip-hud/m,
      );
    }
  });
});
