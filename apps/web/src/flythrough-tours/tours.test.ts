import { deltaPosS, PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import flagModule, { FLYTHROUGH_TOURS_FLAG } from '../flags/flythrough-tours.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachFlythroughTours } from './boot.ts';
import {
  CURATED_FLYTHROUGH_TOURS,
  clampFlythroughSpeed,
  clampTourProgress,
  type FlythroughTourSpec,
  sampleFlythroughTour,
  shouldIgnoreFlythroughHotkey,
  wrapSignedAngleRad,
} from './tours.ts';

interface FakeEvent {
  type: string;
  defaultPrevented: boolean;
  preventDefault(): void;
  [key: string]: unknown;
}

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
  open = false;

  readonly classList = {
    has: (name: string): boolean => {
      const cls = this.attrs.get('class') ?? '';
      return cls.split(/\s+/).includes(name);
    },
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
    this.tagName = tag.toUpperCase();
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

  dispatchKeyDown(ev: unknown): void {
    for (const fn of [...(this.listeners.get('keydown') ?? [])]) fn(ev);
  }

  click(): void {
    for (const fn of this.listeners.get('click') ?? []) fn({});
  }

  triggerInput(nextValue: string): void {
    this.value = nextValue;
    for (const fn of this.listeners.get('input') ?? []) fn({});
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
  activeElement: FakeElement | null = null;
  hidden = false;
  modalOpen = false;
  cleanPanelPresent = false;
  dialogOpen = false;

  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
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

  dispatch(type: string, ev: unknown = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
  }

  querySelector(selector: string): FakeElement | null {
    if (selector === 'dialog[open]') {
      return this.dialogOpen ? new FakeElement('dialog') : null;
    }
    if (selector === '[aria-modal="true"]:not([hidden])') {
      return this.modalOpen ? new FakeElement('div') : null;
    }
    if (selector === '.aw-ui.aw-clean') {
      return this.cleanPanelPresent ? new FakeElement('div') : null;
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

function makeShiftZEvent(overrides: Partial<FakeEvent> = {}): KeyboardEvent {
  const ev: FakeEvent = {
    type: 'keydown',
    code: 'KeyZ',
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    ...overrides,
  };
  return ev as unknown as KeyboardEvent;
}

describe('flythrough-tours math & curated paths', () => {
  const spec = ringSpecFromName('amber-reach', presets.small).spec;

  it('provides 5 distinct curated tours with sorted keyframes', () => {
    expect(CURATED_FLYTHROUGH_TOURS).toHaveLength(5);
    const ids = new Set(CURATED_FLYTHROUGH_TOURS.map((t) => t.id));
    expect(ids.size).toBe(5);
    for (const tour of CURATED_FLYTHROUGH_TOURS) {
      expect(tour.durationS).toBeGreaterThan(0);
      expect(tour.dayFraction).toBeGreaterThanOrEqual(0);
      expect(tour.dayFraction).toBeLessThanOrEqual(1);
      expect(tour.keyframes.length).toBeGreaterThanOrEqual(4);
      for (let i = 1; i < tour.keyframes.length; i++) {
        const prevKf = tour.keyframes[i - 1];
        const curKf = tour.keyframes[i];
        expect(prevKf).toBeDefined();
        expect(curKf).toBeDefined();
        if (prevKf && curKf) {
          expect(curKf.uNormT).toBeGreaterThan(prevKf.uNormT);
        }
      }
      expect(tour.keyframes[0]?.uNormT).toBe(0);
      expect(tour.keyframes[tour.keyframes.length - 1]?.uNormT).toBe(1);
    }
  });

  it('interpolates seamlessly across the ring s-seam and shortest yaw arc', () => {
    const seamTour: FlythroughTourSpec = {
      id: 'seam-wrap',
      title: 'Seam Wrap',
      summary: 'Crosses s=0 smoothly',
      durationS: 20,
      dayFraction: 0.5,
      keyframes: [
        { uNormT: 0, sFrac: 0.999, uFrac: 0, hM: 100, yawDeg: 170, pitchDeg: 0, chapter: 'A' },
        { uNormT: 0.5, sFrac: 0.0, uFrac: 0.1, hM: 120, yawDeg: 180, pitchDeg: -5, chapter: 'B' },
        { uNormT: 1, sFrac: 0.001, uFrac: 0, hM: 100, yawDeg: -170, pitchDeg: 0, chapter: 'C' },
      ],
    };

    const s0 = sampleFlythroughTour(seamTour, spec, 0);
    const sMid = sampleFlythroughTour(seamTour, spec, 0.25);
    const s1 = sampleFlythroughTour(seamTour, spec, 1);

    const stepS = Math.abs(deltaPosS(s0.pos, sMid.pos, spec.circumferenceM));
    expect(stepS).toBeLessThan(spec.circumferenceM * 0.01);
    expect(sMid.look[0]).toBeGreaterThan(2.5);
    expect(s1.progress).toBe(1);
    expect(s1.chapter).toBe('C');
    expect(s1.chapterIndex).toBe(2);
  });

  it('clamps progress, speeds, and signed angles safely', () => {
    expect(clampTourProgress(-0.4)).toBe(0);
    expect(clampTourProgress(Number.NaN)).toBe(0);
    expect(clampTourProgress(2.5)).toBe(1);
    expect(clampFlythroughSpeed(Number.NaN)).toBe(1);
    expect(clampFlythroughSpeed(0.1)).toBe(0.25);
    expect(clampFlythroughSpeed(1.9)).toBe(1.9);
    expect(clampFlythroughSpeed(99)).toBe(4);
    expect(wrapSignedAngleRad(Math.PI * 1.5)).toBeCloseTo(-Math.PI * 0.5, 6);
  });

  it('enforces #5106 Shift+Z hotkey guards', () => {
    const doc = new FakeDocument();
    const asDoc = doc as unknown as Document;

    expect(shouldIgnoreFlythroughHotkey(makeShiftZEvent(), asDoc)).toBe(false);
    expect(shouldIgnoreFlythroughHotkey(makeShiftZEvent({ shiftKey: false }), asDoc)).toBe(true);
    expect(shouldIgnoreFlythroughHotkey(makeShiftZEvent({ ctrlKey: true }), asDoc)).toBe(true);
    expect(shouldIgnoreFlythroughHotkey(makeShiftZEvent({ repeat: true }), asDoc)).toBe(true);
    expect(shouldIgnoreFlythroughHotkey(makeShiftZEvent({ isComposing: true }), asDoc)).toBe(true);
    expect(shouldIgnoreFlythroughHotkey(makeShiftZEvent({ defaultPrevented: true }), asDoc)).toBe(
      true,
    );

    const inputEl = new FakeElement('input');
    inputEl.setAttribute('type', 'text');
    expect(shouldIgnoreFlythroughHotkey(makeShiftZEvent({ target: inputEl }), asDoc)).toBe(true);

    // Shadow DOM inner editable element exposed via composedPath()[0].
    const shadowHost = new FakeElement('div');
    expect(
      shouldIgnoreFlythroughHotkey(
        makeShiftZEvent({
          target: shadowHost,
          composedPath: () => [inputEl, shadowHost],
        }),
        asDoc,
      ),
    ).toBe(true);

    doc.dialogOpen = true;
    expect(shouldIgnoreFlythroughHotkey(makeShiftZEvent(), asDoc)).toBe(true);
    doc.dialogOpen = false;

    doc.modalOpen = true;
    expect(shouldIgnoreFlythroughHotkey(makeShiftZEvent(), asDoc)).toBe(true);
    doc.modalOpen = false;

    doc.cleanPanelPresent = true;
    expect(shouldIgnoreFlythroughHotkey(makeShiftZEvent(), asDoc)).toBe(true);
    doc.cleanPanelPresent = false;

    doc.documentElement.classList.add('aw-clean');
    expect(shouldIgnoreFlythroughHotkey(makeShiftZEvent(), asDoc)).toBe(true);
  });
});

describe('flythrough-tours controller & flag lifecycle', () => {
  function makeTestApp() {
    const sent: unknown[] = [];
    const ringListeners = new Set<() => void>();
    let currentSpec: RingSpec = ringSpecFromName('amber-reach', presets.small).spec;
    const app = {
      get spec() {
        return currentSpec;
      },
      sim: {
        send(msg: unknown) {
          sent.push(msg);
        },
      },
      onRingChange(cb: () => void) {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
      triggerRingSwap(nextSpec = ringSpecFromName('dawn-channel', presets.small).spec) {
        currentSpec = nextSpec;
        for (const cb of [...ringListeners]) cb();
      },
    } as unknown as App & { triggerRingSwap(nextSpec?: RingSpec): void };
    return { app, sent };
  }

  it('controls play/pause/scrub/speed/Shift+Z, mounts accessible UI, and cleans up on stop()', () => {
    const doc = new FakeDocument();
    const win = new FakeWindow();
    const { app, sent } = makeTestApp();
    let now = 1000;

    const controller = attachFlythroughTours(app, {
      document: doc as unknown as Document,
      window: win as unknown as Window,
      nowMs: () => now,
    });

    const root = doc.querySelector('.aw-flythrough-root');
    const caption = doc.querySelector('.aw-flythrough-caption');
    const drawer = doc.querySelector('.aw-flythrough-drawer');
    expect(root).not.toBeNull();
    expect(caption?.getAttribute('aria-live')).toBe('polite');
    expect(drawer?.hidden).toBe(true);

    // Shift+Z opens the drawer.
    win.dispatch('keydown', makeShiftZEvent());
    expect(controller.snapshot().open).toBe(true);
    expect(drawer?.hidden).toBe(false);

    // Selecting the 4th tour starts playback and emits teleport + setTime.
    const fourthTourId = CURATED_FLYTHROUGH_TOURS[3]?.id ?? '';
    const selected = controller.selectTour(fourthTourId);
    expect(selected).toBe(true);
    expect(controller.snapshot().playing).toBe(true);
    expect(sent.some((m) => (m as { type?: string }).type === 'teleport')).toBe(true);
    expect(sent.some((m) => (m as { type?: string }).type === 'setTime')).toBe(true);
    expect((sent[0] as { v: number }).v).toBe(PROTOCOL_VERSION);

    // Speed preset & rAF tick advance tour progress cleanly.
    controller.setSpeed(2);
    now += 100; // 0.1s * 2x = 0.2s of 44s tour
    expect(win.flushRafFrame()).toBe(true);
    const snapAfterTick = controller.snapshot();
    expect(snapAfterTick.speed).toBe(2);
    expect(snapAfterTick.sample.progress).toBeGreaterThan(0);

    // Scrubbing previews that progress.
    controller.scrub(0.5);
    expect(controller.snapshot().sample.progress).toBeCloseTo(0.5, 4);

    // Tab visibility hidden pauses playback.
    doc.hidden = true;
    doc.dispatch('visibilitychange');
    expect(controller.snapshot().playing).toBe(false);
    doc.hidden = false;

    // UI range slider and play/pause button trigger controller callbacks.
    const slider = doc.querySelector('.aw-flythrough-slider');
    slider?.triggerInput('750');
    expect(controller.snapshot().sample.progress).toBeCloseTo(0.75, 4);

    // Space keydown inside HUD stops propagation (prevents game jump), while Shift+Z passes through.
    let spaceStopped = false;
    root?.dispatchKeyDown({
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

    let shiftZStopped = false;
    root?.dispatchKeyDown({
      code: 'KeyZ',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation() {
        shiftZStopped = true;
      },
    });
    expect(shiftZStopped).toBe(false);

    // Ring swap re-evaluates against the updated RingSpec.
    const beforeCount = sent.length;
    app.triggerRingSwap(ringSpecFromName('dawn-channel', presets.small).spec);
    expect(sent.length).toBeGreaterThan(beforeCount);

    // Idempotent stop cleans DOM & listeners.
    controller.stop();
    controller.stop();
    expect(doc.querySelector('.aw-flythrough-root')).toBeNull();
    expect(win.listeners.get('keydown') ?? []).toHaveLength(0);
    expect(doc.listeners.get('visibilitychange') ?? []).toHaveLength(0);
  });

  it('skips mounting and simulation commands when ?benchShot=1 is active', () => {
    const doc = new FakeDocument();
    const win = new FakeWindow();
    win.location.search = '?flags=flythrough-tours&benchShot=1';
    const { app, sent } = makeTestApp();

    const controller = attachFlythroughTours(app, {
      document: doc as unknown as Document,
      window: win as unknown as Window,
    });
    expect(doc.querySelector('.aw-flythrough-root')).toBeNull();
    controller.play();
    expect(sent).toHaveLength(0);
    controller.stop();
  });

  it('is auto-discovered by allFlags(), disabled by default, and safe if stopped early', async () => {
    expect(flagModule.name).toBe(FLYTHROUGH_TOURS_FLAG);
    expect(SKELETON_DEFAULT_FLAGS.includes(FLYTHROUGH_TOURS_FLAG)).toBe(false);
    const all = allFlags();
    const discovered = all.map((f) => f.name);
    expect(discovered).toContain(FLYTHROUGH_TOURS_FLAG);
    expect(flagsOn([], all).map((f) => f.name)).not.toContain(FLYTHROUGH_TOURS_FLAG);
    expect(flagsOn([FLYTHROUGH_TOURS_FLAG], all).map((f) => f.name)).toContain(
      FLYTHROUGH_TOURS_FLAG,
    );

    const { app } = makeTestApp();
    const stop = flagModule.apply?.(app);
    stop?.();
    await Promise.resolve();
    await Promise.resolve();
  });
});
