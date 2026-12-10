import { PROTOCOL_VERSION, type RingPos, type RingSpec } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flagModule, { FLIGHT_TRIALS_FLAG } from '../flags/flight-trials.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import {
  attachFlightTrials,
  shouldCloseFlightTrialsOnEscape,
  shouldIgnoreFlightTrialHotkey,
} from './boot.ts';
import {
  CURATED_FLIGHT_COURSES,
  FLIGHT_TRIALS_TOGGLE_KEY,
  gateProgressAndBearing,
  isFlightTrialsSFracOnOptionBWindow,
  MAX_FLIGHT_TRIALS_OPTION_B_PAIRS,
  resolveCourseGates,
  resolveFlightTrialsOptionBPairs,
  wrapFlightTrialsAbsS,
  wrapFlightTrialsDeltaS,
} from './courses.ts';
import {
  awardMedalForTime,
  createTrialRunState,
  FLIGHT_TRIALS_STORAGE_KEY,
  loadTrialRecords,
  MAX_FLIGHT_TRIALS_STORAGE_BYTES,
  saveTrialRecords,
} from './timer.ts';
import { FLIGHT_TRIALS_CSS, FLIGHT_TRIALS_STYLE_ID } from './ui.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

class FakeElement {
  readonly tagName: string;
  readonly attrs = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  parent: FakeElement | null = null;
  textContent = '';
  value = '';
  hidden = false;
  isContentEditable = false;

  readonly classList = {
    has: (name: string): boolean => (this.attrs.get('class') ?? '').split(/\s+/).includes(name),
    contains: (name: string): boolean => this.classList.has(name),
    add: (name: string): void => {
      const cur = (this.attrs.get('class') ?? '').split(/\s+/).filter(Boolean);
      if (!cur.includes(name)) cur.push(name);
      this.attrs.set('class', cur.join(' '));
    },
    remove: (name: string): void => {
      const cur = (this.attrs.get('class') ?? '').split(/\s+/).filter((c) => c !== name);
      this.attrs.set('class', cur.join(' '));
    },
  };

  constructor(tag: string) {
    this.tagName = tag;
  }

  get type(): string {
    return this.attrs.get('type') ?? '';
  }

  setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) this.appendChild(node);
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((item) => item !== fn),
    );
  }

  dispatchKey(ev: unknown): void {
    for (const fn of [...(this.listeners.get('keydown') ?? [])]) fn(ev);
  }

  walk(pred: (el: FakeElement) => boolean): FakeElement | null {
    if (pred(this)) return this;
    for (const child of this.children) {
      const hit = child.walk(pred);
      if (hit) return hit;
    }
    return null;
  }

  walkAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const child of this.children) child.walkAll(pred, out);
    return out;
  }
}

class FakeDocument {
  readonly documentElement = new FakeElement('html');
  readonly head = new FakeElement('head');
  readonly body = new FakeElement('body');
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  hidden = false;
  activeElement: FakeElement | null = null;
  dialogOpen = false;
  modalOpen = false;
  cleanPanelOpen = false;
  throwOnQuery = false;

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((item) => item !== fn),
    );
  }

  dispatch(type: string, ev: unknown = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
  }

  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(tag);
  }

  querySelector(selector: string): FakeElement | null {
    if (this.throwOnQuery) {
      throw new Error('querySelector blocked');
    }
    if (selector === 'dialog[open]') return this.dialogOpen ? new FakeElement('dialog') : null;
    if (selector === '[aria-modal="true"]:not([hidden])') {
      return this.modalOpen ? new FakeElement('div') : null;
    }
    if (selector === '.aw-ui.aw-clean') {
      return this.cleanPanelOpen ? new FakeElement('div') : null;
    }
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return this.body.walk((el) => el.classList.has(cls));
    }
    return null;
  }
}

class FakeWindow {
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  readonly rafQueue = new Map<number, () => void>();
  nextRafId = 1;
  location = { search: '' };

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((item) => item !== fn),
    );
  }

  dispatch(type: string, ev: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
  }

  requestAnimationFrame(cb: () => void): number {
    const id = this.nextRafId++;
    this.rafQueue.set(id, cb);
    return id;
  }

  cancelAnimationFrame(id: number): void {
    this.rafQueue.delete(id);
  }

  flushRafFrame(): boolean {
    const next = this.rafQueue.entries().next();
    if (next.done) return false;
    const [id, cb] = next.value;
    this.rafQueue.delete(id);
    cb();
    return true;
  }
}

function makeTrialKeyEvent(overrides: Record<string, unknown> = {}): KeyboardEvent {
  const ev: Record<string, unknown> = {
    type: 'keydown',
    code: FLIGHT_TRIALS_TOGGLE_KEY,
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    isComposing: false,
    keyCode: 84,
    defaultPrevented: false,
    target: null,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    ...overrides,
  };
  return ev as unknown as KeyboardEvent;
}

describe('flight-trials courses, seam telemetry, PB persistence & #5106 guards', () => {
  const bishop = ringSpecFromName('amber-reach', presets.bishop).spec;

  it('resolves 4 curated courses cleanly including ring-seam wrap and NaN/-0 guards', () => {
    expect(CURATED_FLIGHT_COURSES).toHaveLength(4);
    for (const course of CURATED_FLIGHT_COURSES) {
      const resolved = resolveCourseGates(course, bishop);
      expect(resolved).toHaveLength(course.gates.length);
      for (let i = 1; i < resolved.length; i++) {
        expect(resolved[i]?.cumulativeDistM).toBeGreaterThan(resolved[i - 1]?.cumulativeDistM ?? 0);
      }
      expect(awardMedalForTime(course.goldS, course)).toBe('gold');
      expect(awardMedalForTime(course.silverS, course)).toBe('silver');
      expect(awardMedalForTime(course.bronzeS, course)).toBe('bronze');
      expect(awardMedalForTime(course.bronzeS + 10, course)).toBe('none');
    }

    // Supersonic sprint crosses s=0 seam cleanly.
    const sprint = CURATED_FLIGHT_COURSES[3];
    if (!sprint) throw new Error('expected 4th course');
    const gates = resolveCourseGates(sprint, bishop);
    const westGate = gates[0];
    const datumGate = gates[2];
    if (!westGate || !datumGate) throw new Error('missing sprint gates');
    const crossTel = gateProgressAndBearing(westGate.pos, datumGate, bishop);
    expect(crossTel.distanceM).toBeLessThan(bishop.circumferenceM * 0.01);
    expect(crossTel.bearingDeg).toBeGreaterThanOrEqual(0);
    expect(crossTel.bearingDeg).toBeLessThan(360);

    const nanTel = gateProgressAndBearing(
      { ts0: Number.NaN, s: 0, u: -0, h: 10 },
      westGate,
      bishop,
    );
    expect(nanTel.passed).toBe(false);
    expect(nanTel.distanceM).toBe(Number.POSITIVE_INFINITY);
  });

  it('loads/saves PBs safely with throwing localStorage getter and prototype-key rejection', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    expect(
      saveTrialRecords(
        {
          'supersonic-chord-sprint': {
            courseId: 'supersonic-chord-sprint',
            bestTimeS: 21.5,
            medal: 'gold',
            splitsS: [0.1, 7.2, 14.0, 18.2, 21.5],
          },
        },
        storage,
      ),
    ).toBe(true);
    const loaded = loadTrialRecords(storage);
    expect(loaded['supersonic-chord-sprint']?.bestTimeS).toBe(21.5);

    const poisonedStorage = {
      getItem: () =>
        '{"__proto__":{"bestTimeS":1,"medal":"gold","splitsS":[]},"bad":{"bestTimeS":-5}}',
      setItem: () => {},
    };
    const safeLoaded = loadTrialRecords(poisonedStorage);
    expect(Object.keys(safeLoaded)).toHaveLength(0);

    const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    try {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
          throw new Error('SecurityError');
        },
      });
      expect(Object.keys(loadTrialRecords())).toHaveLength(0);
      expect(saveTrialRecords({})).toBe(false);
    } finally {
      if (origDesc) {
        Object.defineProperty(globalThis, 'localStorage', origDesc);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }
  });

  it('enforces collision-free Alt+Shift+T and all #5106 guards including querySelector throw fall-through', () => {
    const doc = new FakeDocument();
    const asDoc = doc as unknown as Document;

    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent(), asDoc)).toBe(false);
    // Unshifted KeyT (Quick Jump/Time) & Shift+T must be ignored.
    expect(
      shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent({ altKey: false, shiftKey: false }), asDoc),
    ).toBe(true);
    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent({ altKey: false }), asDoc)).toBe(true);
    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent({ ctrlKey: true }), asDoc)).toBe(true);
    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent({ isComposing: true }), asDoc)).toBe(
      true,
    );
    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent({ keyCode: 229 }), asDoc)).toBe(true);
    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent({ repeat: true }), asDoc)).toBe(true);

    const editable = new FakeElement('INPUT');
    editable.setAttribute('type', 'text');
    const shadowHost = new FakeElement('DIV');
    expect(
      shouldIgnoreFlightTrialHotkey(
        makeTrialKeyEvent({
          target: shadowHost,
          composedPath: () => [editable, shadowHost],
        }),
        asDoc,
      ),
    ).toBe(true);

    doc.throwOnQuery = true;
    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent(), asDoc)).toBe(false);
    expect(
      shouldIgnoreFlightTrialHotkey(
        makeTrialKeyEvent({
          target: shadowHost,
          composedPath: () => [editable, shadowHost],
        }),
        asDoc,
      ),
    ).toBe(true);
    doc.throwOnQuery = false;

    doc.cleanPanelOpen = true;
    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent(), asDoc)).toBe(true);
    doc.cleanPanelOpen = false;

    doc.dialogOpen = true;
    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent(), asDoc)).toBe(true);
    doc.dialogOpen = false;

    doc.modalOpen = true;
    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent(), asDoc)).toBe(true);
    doc.modalOpen = false;

    doc.documentElement.classList.add('aw-clean');
    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent(), asDoc)).toBe(true);
  });
});

describe('flight-trials controller, SVG profile, split timing & flag lifecycle', () => {
  function makeTestApp() {
    let currentSpec: RingSpec = ringSpecFromName('amber-reach', presets.bishop).spec;
    let currentPos: RingPos = { ts0: 0, s: 0, u: 0, h: 50 };
    const sent: unknown[] = [];
    const ringListeners = new Set<() => void>();

    const app = {
      get spec() {
        return currentSpec;
      },
      sim: {
        send(msg: unknown) {
          sent.push(msg);
          const m = msg as { type?: string; pos?: RingPos };
          if (m.type === 'teleport' && m.pos) {
            currentPos = m.pos;
          }
        },
      },
      readCurrentView: () => ({
        pos: currentPos,
        look: [0, 0] as const,
        timeS: 0,
        mode: 'fly' as const,
      }),
      onRingChange(cb: () => void) {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
      setPos(pos: RingPos) {
        currentPos = pos;
      },
      triggerRingSwap(nextSpec = ringSpecFromName('kulnon-berosrus', presets.great).spec) {
        currentSpec = nextSpec;
        for (const cb of [...ringListeners]) cb();
      },
    } as unknown as App & {
      setPos(pos: RingPos): void;
      triggerRingSwap(nextSpec?: RingSpec): void;
    };
    return { app, sent, ringListeners };
  }

  it('tracks full split-timer Gold finish, SVG elevation profile, Space isolation & post-stop() safety', () => {
    const doc = new FakeDocument();
    const win = new FakeWindow();
    const { app, sent, ringListeners } = makeTestApp();
    let nowSec = 100;
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    const ctrl = attachFlightTrials(app, {
      document: doc as unknown as Document,
      window: win as unknown as Window,
      storage,
      nowS: () => nowSec,
    });

    expect(doc.head.children).toHaveLength(1);
    const css = doc.head.children[0]?.textContent ?? '';
    expect(css).toContain('left: 50%');
    expect(css).toContain('top: 60px');
    expect(css).toContain('transform: translateX(-50%)');
    expect(css).toContain('body:has(.aw-oneill-pill:not([hidden])) .aw-trials-root');
    expect(css).toContain('body:has(.aw-first-light:not([hidden])) .aw-trials-root');
    expect(css).toContain('top: 108px');
    expect(css).not.toMatch(/\.aw-ui\s*\[hidden\]/);
    const root = doc.querySelector('.aw-trials-root');
    const drawer = doc.querySelector('.aw-trials-drawer');
    const status = doc.querySelector('.aw-trials-status');
    expect(root).not.toBeNull();
    expect(root?.getAttribute('data-panel')).toBe('flight-trials');
    expect(drawer?.hidden).toBe(true);
    expect(status?.getAttribute('aria-live')).toBe('polite');
    expect(status?.children).toHaveLength(0);

    // Alt+Shift+T opens drawer and mounts SVG elevation profile.
    win.dispatch('keydown', makeTrialKeyEvent());
    expect(ctrl.snapshot().open).toBe(true);
    expect(drawer?.hidden).toBe(false);
    const svg = root?.walk((el) => el.tagName === 'svg');
    expect(svg).not.toBeNull();
    expect(svg?.walkAll((el) => el.tagName === 'circle').length).toBe(5);

    // Space inside root stops propagation; Escape, KeyH, and Alt+Shift+T pass through.
    let spaceStopped = false;
    root?.dispatchKey({
      code: 'Space',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation() {
        spaceStopped = true;
      },
    });
    expect(spaceStopped).toBe(true);

    for (const ev of [
      { code: 'Escape', shiftKey: false, altKey: false },
      { code: 'KeyH', shiftKey: false, altKey: false },
      { code: FLIGHT_TRIALS_TOGGLE_KEY, shiftKey: true, altKey: true },
    ]) {
      let stopped = false;
      root?.dispatchKey({
        ...ev,
        ctrlKey: false,
        metaKey: false,
        stopPropagation() {
          stopped = true;
        },
      });
      expect(stopped).toBe(false);
    }

    // Select Supersonic Chord Sprint, start run, fly cleanly through all 5 gates.
    expect(ctrl.selectCourse('supersonic-chord-sprint')).toBe(true);
    ctrl.startCourse(true);
    expect((sent[0] as { v: number; type: string }).v).toBe(PROTOCOL_VERSION);
    expect(ctrl.snapshot().run.active).toBe(true);

    const gates = ctrl.snapshot().gates;
    for (let i = 0; i < gates.length; i++) {
      nowSec += 4;
      const g = gates[i];
      if (!g) throw new Error(`missing gate ${i}`);
      app.setPos(g.pos);
      expect(win.flushRafFrame()).toBe(true);
    }

    const fin = ctrl.snapshot();
    expect(fin.run.finished).toBe(true);
    expect(fin.run.medal).toBe('gold');
    expect(fin.run.isNewPb).toBe(true);
    expect(fin.pb?.bestTimeS).toBe(20);
    expect(fin.run.splitsS).toEqual([4, 8, 12, 16, 20]);

    // Ring swap updates resolved gates cleanly.
    app.triggerRingSwap(ringSpecFromName('kulnon-berosrus', presets.great).spec);
    expect(ctrl.snapshot().gates).toHaveLength(5);

    // Escape closes drawer cleanly.
    win.dispatch('keydown', makeTrialKeyEvent({ code: 'Escape', altKey: false, shiftKey: false }));
    expect(ctrl.snapshot().open).toBe(false);

    // stop() cleans head <style>, DOM, listeners, and rejects post-stop mutations.
    ctrl.stop();
    ctrl.stop();
    expect(doc.head.children).toHaveLength(0);
    expect(doc.querySelector('.aw-trials-root')).toBeNull();
    expect(win.listeners.get('keydown') ?? []).toHaveLength(0);
    expect(win.rafQueue.size).toBe(0);
    expect(ringListeners.size).toBe(0);
    ctrl.setOpen(true);
    expect(ctrl.snapshot().open).toBe(false);
  });

  it('skips mounting on ?benchShot=1 and auto-discovers as opt-in flag', async () => {
    const doc = new FakeDocument();
    const win = new FakeWindow();
    win.location.search = '?flags=flight-trials&benchShot=1';
    const { app } = makeTestApp();
    const ctrl = attachFlightTrials(app, {
      document: doc as unknown as Document,
      window: win as unknown as Window,
    });
    expect(doc.querySelector('.aw-trials-root')).toBeNull();
    ctrl.stop();

    expect(flagModule.name).toBe(FLIGHT_TRIALS_FLAG);
    expect(flagModule.configure).toBeUndefined();
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(FLIGHT_TRIALS_FLAG);
    const all = allFlags();
    expect(all.some((f) => f.name === FLIGHT_TRIALS_FLAG)).toBe(true);
    expect(flagsOn([FLIGHT_TRIALS_FLAG], all).map((f) => f.name)).toContain(FLIGHT_TRIALS_FLAG);

    const stop = flagModule.apply?.(app);
    stop?.();
    await Promise.resolve();
    await Promise.resolve();
  });

  it('v2: snaps Option B gates onto land, wraps extreme ts0/s, caps storage bytes, fixes NaN start, resumes on visibilitychange, memoizes SVG, ref-counts style & orders mobile CSS', () => {
    // 1) Option B pair normalization & land-strip snapping across all 4 curated courses
    const banded = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const defaultedBanded: RingSpec = {
      ...banded,
      bands: undefined,
      generator: ' ONEILL-BANDED-V1 ',
    };
    const optionA: RingSpec = { ...banded, bands: 1, generator: 'oneill-habitat-v1' };
    expect(resolveFlightTrialsOptionBPairs(banded)).toBe(3);
    expect(resolveFlightTrialsOptionBPairs(defaultedBanded)).toBe(3);
    expect(resolveFlightTrialsOptionBPairs({ ...banded, bands: 3 })).toBe(3);
    expect(resolveFlightTrialsOptionBPairs({ ...banded, bands: 1e9 })).toBe(
      MAX_FLIGHT_TRIALS_OPTION_B_PAIRS,
    );
    expect(resolveFlightTrialsOptionBPairs(optionA)).toBe(0);

    for (const spec of [banded, defaultedBanded]) {
      for (const course of CURATED_FLIGHT_COURSES) {
        const resolved = resolveCourseGates(course, spec);
        expect(resolved).toHaveLength(course.gates.length);
        for (const g of resolved) {
          const sFrac = wrapFlightTrialsAbsS(g.pos, spec.circumferenceM) / spec.circumferenceM;
          expect(isFlightTrialsSFracOnOptionBWindow(sFrac, spec)).toBe(false);
          expect(g.pos.h).toBeLessThanOrEqual(spec.radiusM * 0.88 + 1e-6);
        }
      }
    }

    // 2) Overflow-safe wrapFlightTrialsAbsS, wrapFlightTrialsDeltaS & gateProgressAndBearing
    const firstCourse = CURATED_FLIGHT_COURSES[0];
    if (!firstCourse) throw new Error('expected first course');
    const sampleGate = resolveCourseGates(firstCourse, banded)[0];
    if (!sampleGate) throw new Error('expected first gate');
    const extremePos: RingPos = { ts0: 1e305, s: 1e308, u: 0, h: 100 };
    const absS = wrapFlightTrialsAbsS(extremePos, banded.circumferenceM);
    expect(Number.isFinite(absS)).toBe(true);
    expect(absS).toBeGreaterThanOrEqual(0);
    expect(absS).toBeLessThan(banded.circumferenceM);
    expect(Object.is(wrapFlightTrialsAbsS({ ts0: -0, s: -0, u: 0, h: 0 }, 12_000), 0)).toBe(true);
    const deltaS = wrapFlightTrialsDeltaS(extremePos, sampleGate.pos, banded.circumferenceM);
    expect(Number.isFinite(deltaS)).toBe(true);
    const extremeTel = gateProgressAndBearing(extremePos, sampleGate, banded);
    expect(Number.isFinite(extremeTel.distanceM)).toBe(true);
    expect(Number.isFinite(extremeTel.bearingDeg)).toBe(true);
    expect(extremeTel.bearingDeg).toBeGreaterThanOrEqual(0);
    expect(extremeTel.bearingDeg).toBeLessThan(360);

    // 3) createTrialRunState rejects non-finite startedAtS (no stuck active+null loop)
    const nanRun = createTrialRunState('spill-mountain-rim-run', Number.NaN);
    expect(nanRun.active).toBe(false);
    expect(nanRun.startedAtS).toBeNull();

    // 4) Pre-JSON.parse byte cap on localStorage PB persistence
    const hugeRaw = JSON.stringify({
      'supersonic-chord-sprint': {
        courseId: 'supersonic-chord-sprint',
        bestTimeS: 20,
        medal: 'gold',
        splitsS: [4, 8, 12, 16, 20],
      },
      pad: 'x'.repeat(MAX_FLIGHT_TRIALS_STORAGE_BYTES + 256),
    });
    expect(hugeRaw.length).toBeGreaterThan(MAX_FLIGHT_TRIALS_STORAGE_BYTES);
    const hugeStore = {
      getItem: (k: string) => (k === FLIGHT_TRIALS_STORAGE_KEY ? hugeRaw : null),
      setItem: () => {},
    };
    expect(Object.keys(loadTrialRecords(hugeStore))).toHaveLength(0);

    // 5) Escape & Hotkey guards: body.aw-clean, ARIA searchbox, IME 229, Shift+Escape, foreign modal
    const gDoc = new FakeDocument();
    const asGDoc = gDoc as unknown as Document;
    expect(
      shouldCloseFlightTrialsOnEscape(
        makeTrialKeyEvent({ code: 'Escape', altKey: false, shiftKey: false }),
        asGDoc,
      ),
    ).toBe(true);
    expect(
      shouldCloseFlightTrialsOnEscape(
        makeTrialKeyEvent({ code: 'Escape', altKey: false, shiftKey: true }),
        asGDoc,
      ),
    ).toBe(false);
    expect(
      shouldCloseFlightTrialsOnEscape(
        makeTrialKeyEvent({ code: 'Escape', altKey: false, shiftKey: false, keyCode: 229 }),
        asGDoc,
      ),
    ).toBe(false);
    const ariaSearch = new FakeElement('DIV');
    ariaSearch.setAttribute('role', 'searchbox');
    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent({ target: ariaSearch }), asGDoc)).toBe(
      true,
    );
    expect(
      shouldCloseFlightTrialsOnEscape(
        makeTrialKeyEvent({ code: 'Escape', altKey: false, shiftKey: false, target: ariaSearch }),
        asGDoc,
      ),
    ).toBe(false);
    gDoc.body.classList.add('aw-clean');
    expect(shouldIgnoreFlightTrialHotkey(makeTrialKeyEvent(), asGDoc)).toBe(true);
    expect(
      shouldCloseFlightTrialsOnEscape(
        makeTrialKeyEvent({ code: 'Escape', altKey: false, shiftKey: false }),
        asGDoc,
      ),
    ).toBe(false);
    gDoc.body.classList.remove('aw-clean');
    gDoc.dialogOpen = true;
    expect(
      shouldCloseFlightTrialsOnEscape(
        makeTrialKeyEvent({ code: 'Escape', altKey: false, shiftKey: false }),
        asGDoc,
      ),
    ).toBe(false);
    gDoc.dialogOpen = false;

    // 6) visibilitychange rAF resume, SVG memoization, ref-counted style, ring-swap run reset & fault isolation
    const doc = new FakeDocument();
    const win = new FakeWindow();
    const { app } = makeTestApp();
    let nowSec = 10;
    const ctrl1 = attachFlightTrials(app, {
      document: doc as unknown as Document,
      window: win as unknown as Window,
      storage: null,
      nowS: () => nowSec,
      initialOpen: true,
    });
    const ctrl2 = attachFlightTrials(app, {
      document: doc as unknown as Document,
      window: win as unknown as Window,
      storage: null,
      nowS: () => nowSec,
    });
    // Ref-counted head <style> shared across concurrent instances
    expect(doc.head.children).toHaveLength(1);
    expect(doc.head.children[0]?.getAttribute('id')).toBe(FLIGHT_TRIALS_STYLE_ID);

    // SVG elevation profile memoized across steady-state stepAt() frames
    const firstSvg = doc.body.walk((el) => el.tagName === 'svg');
    expect(firstSvg).not.toBeNull();
    nowSec += 1;
    ctrl1.stepAt(nowSec);
    nowSec += 1;
    ctrl1.stepAt(nowSec);
    expect(doc.body.walk((el) => el.tagName === 'svg')).toBe(firstSvg);

    // visibilitychange pauses rAF when hidden and resumes cleanly when visible
    ctrl1.startCourse(false);
    expect(win.rafQueue.size).toBeGreaterThan(0);
    doc.hidden = true;
    doc.dispatch('visibilitychange');
    expect(win.rafQueue.size).toBe(0);
    doc.hidden = false;
    doc.dispatch('visibilitychange');
    expect(win.rafQueue.size).toBeGreaterThan(0);

    // Ring swap while active resets active run cleanly
    app.triggerRingSwap(banded);
    expect(ctrl1.snapshot().run.active).toBe(false);

    // First stop keeps shared style; second stop removes style & detaches visibilitychange
    ctrl2.stop();
    expect(doc.head.children).toHaveLength(1);
    ctrl1.stop();
    expect(doc.head.children).toHaveLength(0);
    expect(doc.listeners.get('visibilitychange') ?? []).toHaveLength(0);

    // Fault isolation: throwing readCurrentView, sim.send & unsubscribeRing
    const brokenApp = {
      spec: banded,
      sim: {
        send() {
          throw new Error('sim disconnected');
        },
      },
      readCurrentView() {
        throw new Error('camera fault');
      },
      onRingChange() {
        return () => {
          throw new Error('unsub fault');
        };
      },
    } as unknown as App;
    const faultDoc = new FakeDocument();
    const faultCtrl = attachFlightTrials(brokenApp, {
      document: faultDoc as unknown as Document,
      window: new FakeWindow() as unknown as Window,
      storage: null,
    });
    expect(() => faultCtrl.startCourse(true)).not.toThrow();
    expect(() => faultCtrl.stop()).not.toThrow();
    expect(faultDoc.querySelector('.aw-trials-root')).toBeNull();
    expect(faultDoc.head.children).toHaveLength(0);

    // 7) CSS cascade order & modern dvh/mobile/caption-yield/forced-colors checks
    const btnIdx = FLIGHT_TRIALS_CSS.indexOf('.aw-trials-btn {');
    const mobileIdx = FLIGHT_TRIALS_CSS.indexOf('@media (max-width: 640px)');
    const captionIdx = FLIGHT_TRIALS_CSS.indexOf(
      ':where(body:has(.aw-p-audio-captions:not([hidden])), body:has(.aw-toast.aw-show)) .aw-trials-drawer',
    );
    const forcedIdx = FLIGHT_TRIALS_CSS.indexOf('@media (forced-colors: active)');
    expect(btnIdx).toBeGreaterThan(-1);
    expect(mobileIdx).toBeGreaterThan(btnIdx);
    expect(captionIdx).toBeGreaterThan(mobileIdx);
    expect(forcedIdx).toBeGreaterThan(captionIdx);
    expect(FLIGHT_TRIALS_CSS).toContain('box-sizing: border-box;');
    expect(FLIGHT_TRIALS_CSS).toContain('max-height: min(72dvh, 32rem);');
    expect(FLIGHT_TRIALS_CSS).toContain('min-height: 36px;');
    expect(FLIGHT_TRIALS_CSS).toContain('body.aw-clean .aw-trials-root');
    expect(FLIGHT_TRIALS_CSS).toContain('GrayText');
    expect(FLIGHT_TRIALS_CSS).not.toContain('!important');
  });
});
