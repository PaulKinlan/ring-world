import {
  FRAME_INTERVAL_METRIC,
  type ObsContext,
  type ObsRecord,
  type Quality,
  type QualityPreset,
} from '@arcward/core';
import { type Hub, obs, type Sink } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import flag, { PRESSURE_GOVERNOR_FLAG } from '../flags/web-pressure-governor.ts';
import { OFFER_STORAGE_KEY } from '../perf-offer/memory.ts';
import type { PressureSample } from '../pressure/watch.ts';
import type { BackingResolution } from '../quality.ts';
import { attachPressureGovernor, configurePressureGovernor } from './boot.ts';
import { PRESSURE_NOTE_ID, PRESSURE_NOTE_STYLE_ID } from './note.ts';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    map,
  };
}

function createFakeClock(startMs = 1_000) {
  let now = startMs;
  const intervals = new Set<() => void>();
  return {
    now: () => now,
    advance(ms: number) {
      const target = now + ms;
      while (now + 1_000 <= target) {
        now += 1_000;
        for (const fn of [...intervals]) fn();
      }
      if (now < target) {
        now = target;
        for (const fn of [...intervals]) fn();
      }
    },
    every(fn: () => void) {
      intervals.add(fn);
      return () => {
        intervals.delete(fn);
      };
    },
    intervalCount: () => intervals.size,
  };
}

interface FakeEl {
  tagName: string;
  id: string;
  type: string;
  textContent: string;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  parent: FakeEl[] | null;
  listeners: Map<string, Set<(ev: Event) => void>>;
  popoverOpen: boolean;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  showPopover(): void;
  append(...nodes: FakeEl[]): void;
  addEventListener(type: string, fn: (ev: Event) => void): void;
  click(): void;
  remove(): void;
}

function makeStubDoc() {
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const headChildren: FakeEl[] = [];
  const bodyChildren: FakeEl[] = [];
  let visibilityState: DocumentVisibilityState = 'visible';

  const makeEl = (tag: string): FakeEl => {
    const node: FakeEl = {
      tagName: tag.toUpperCase(),
      id: '',
      type: '',
      textContent: '',
      dataset: {},
      attrs: {},
      children: [],
      parent: null,
      listeners: new Map(),
      popoverOpen: false,
      setAttribute(k: string, v: string) {
        node.attrs[k] = v;
      },
      getAttribute(k: string) {
        return Object.hasOwn(node.attrs, k) ? (node.attrs[k] ?? null) : null;
      },
      removeAttribute(k: string) {
        delete node.attrs[k];
      },
      showPopover() {
        node.popoverOpen = true;
      },
      append(...nodes: FakeEl[]) {
        for (const n of nodes) {
          n.parent = node.children;
          node.children.push(n);
        }
      },
      addEventListener(type: string, fn: (ev: Event) => void) {
        let s = node.listeners.get(type);
        if (!s) {
          s = new Set();
          node.listeners.set(type, s);
        }
        s.add(fn);
      },
      click() {
        const set = node.listeners.get('click');
        if (!set) return;
        for (const fn of [...set]) fn({ type: 'click', stopPropagation() {} } as unknown as Event);
      },
      remove() {
        if (!node.parent) return;
        const idx = node.parent.indexOf(node);
        if (idx >= 0) node.parent.splice(idx, 1);
        node.parent = null;
      },
    };
    return node;
  };

  const optionsBtn = makeEl('button');
  optionsBtn.attrs['data-panel'] = 'options';

  const walk = (list: FakeEl[], pred: (n: FakeEl) => boolean): FakeEl | null => {
    for (const n of list) {
      if (pred(n)) return n;
      const found = walk(n.children, pred);
      if (found) return found;
    }
    return null;
  };

  const getAllText = (n: FakeEl): string =>
    n.textContent + n.children.map((c) => getAllText(c)).join(' ');

  const dispatchedEvents: Array<{ type: string; detail?: unknown }> = [];

  const doc = {
    get visibilityState() {
      return visibilityState;
    },
    set visibilityState(next: DocumentVisibilityState) {
      visibilityState = next;
    },
    head: {
      append(...nodes: FakeEl[]) {
        for (const n of nodes) {
          n.parent = headChildren;
          headChildren.push(n);
        }
      },
    },
    body: {
      append(...nodes: FakeEl[]) {
        for (const n of nodes) {
          n.parent = bodyChildren;
          bodyChildren.push(n);
        }
      },
    },
    createElement: (tag: string) => makeEl(tag),
    getElementById(id: string) {
      return (
        walk(bodyChildren, (n) => n.id === id) ?? walk(headChildren, (n) => n.id === id) ?? null
      );
    },
    querySelector(selector: string) {
      if (selector === '[data-panel="options"]') return optionsBtn;
      const btnPrefix = `#${PRESSURE_NOTE_ID} button[data-action="`;
      if (selector.startsWith(btnPrefix) && selector.endsWith('"]')) {
        const action = selector.slice(btnPrefix.length, -2);
        const note = walk(bodyChildren, (n) => n.id === PRESSURE_NOTE_ID);
        return note
          ? walk(note.children, (n) => n.tagName === 'BUTTON' && n.dataset.action === action)
          : null;
      }
      return null;
    },
    addEventListener(type: string, fn: (ev: Event) => void) {
      let s = docListeners.get(type);
      if (!s) {
        s = new Set();
        docListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      dispatchedEvents.push(ev);
      const set = docListeners.get(ev.type);
      if (!set) return true;
      for (const fn of [...set]) fn(ev as unknown as Event);
      return true;
    },
    dispatchedEvents,
    optionsBtn,
    getAllText,
    cleanup() {
      for (const n of [...bodyChildren]) n.remove();
      for (const n of [...headChildren]) n.remove();
    },
  };
  return doc;
}

function createMockApp(opts: { initialPreset?: QualityPreset; flags?: readonly string[] } = {}) {
  const initialPreset = opts.initialPreset ?? 'high';
  const flags = opts.flags ?? ['pressure-governor'];
  const sinks = new Set<Sink>();
  const qualityListeners = new Set<(info: BackingResolution) => void>();
  const presetHistory: Array<{ preset: QualityPreset; persist?: boolean }> = [];
  let qualityPreset: QualityPreset = initialPreset;
  let quality: Quality = initialPreset === 'low' || initialPreset === 'medium' ? 'low' : 'high';

  const emitQuality = (info: BackingResolution) => {
    for (const cb of [...qualityListeners]) cb(info);
  };

  const app = {
    flags: [...flags],
    address: { ring: 'test', overrides: {}, flags: [...flags] },
    get quality() {
      return quality;
    },
    get qualityPreset() {
      return qualityPreset;
    },
    hub: {
      addSink(s: Sink) {
        sinks.add(s);
      },
      removeSink(s: Sink) {
        sinks.delete(s);
      },
    } as unknown as Hub,
    onQualityChange(cb: (info: BackingResolution) => void) {
      qualityListeners.add(cb);
      return () => {
        qualityListeners.delete(cb);
      };
    },
    setQuality(next: Quality) {
      const nextPreset: QualityPreset = next === 'low' ? 'low' : 'high';
      app.setQualityPreset(nextPreset);
    },
    setQualityPreset(next: QualityPreset, setOpts?: { readonly persist?: boolean }) {
      if (next === qualityPreset) return;
      qualityPreset = next;
      quality = next === 'low' || next === 'medium' ? 'low' : 'high';
      presetHistory.push({ preset: next, persist: setOpts?.persist });
      emitQuality({ quality, preset: next, width: 1280, height: 720, dpr: 1.5 });
    },
    emitResize() {
      emitQuality({ quality, preset: qualityPreset, width: 1920, height: 1080, dpr: 2 });
    },
    emitIntervals(windows: Array<{ t: number; p95: number; count?: number }>) {
      const ctx: ObsContext = {
        build: 'test',
        gen: '1',
        address: 'boot',
        quality,
        gpu: 'unknown',
        session: 'test',
      };
      const records: ObsRecord[] = windows.map((w) => ({
        k: 'hist',
        n: FRAME_INTERVAL_METRIC,
        th: 'render',
        t: w.t,
        count: w.count ?? 300,
        p50: w.p95 * 0.8,
        p95: w.p95,
        p99: w.p95,
        max: w.p95,
      }));
      for (const s of sinks) s.write(records, ctx);
    },
    presetHistory,
    sinkCount: () => sinks.size,
  };
  return app;
}

function createFakeWatch() {
  let cb: ((sample: PressureSample) => void) | undefined;
  let stopped = false;
  return {
    watch: (listener: (sample: PressureSample) => void) => {
      cb = listener;
      return () => {
        stopped = true;
        cb = undefined;
      };
    },
    emit(sample: Omit<PressureSample, 'source'>) {
      cb?.({ ...sample, source: 'cpu' });
    },
    get active() {
      return cb !== undefined && !stopped;
    },
  };
}

describe('web-pressure-governor (#4903)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(async () => {
    await vi.dynamicImportSettled();
    vi.restoreAllMocks();
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it('registers opt-in ?flags=pressure-governor cleanly without static heavy imports', () => {
    expect(flag.name).toBe(PRESSURE_GOVERNOR_FLAG);
    expect(flag.defaultEnabled).toBeUndefined();
    expect(typeof flag.configure).toBe('function');
    expect(typeof flag.apply).toBe('function');
  });

  it('never alters hand-picked quality (?q=, ?quality=, opts, offer memory, or manual Options click)', () => {
    const manualUrls = ['?q=high', '?q=ultra', '?q=medium', '?q=low', '?quality=high'];
    for (const search of manualUrls) {
      const clock = createFakeClock(0);
      const watcher = createFakeWatch();
      const doc = makeStubDoc();
      cleanups.push(() => doc.cleanup());
      const mock = createMockApp({
        initialPreset: 'high',
        flags: ['four-tier-quality', 'pressure-governor'],
      });
      const config = configurePressureGovernor(
        { location: { search } as Location },
        { storage: createMemoryStorage(), nowMs: () => 500 },
      );
      expect(config.manual).toBe(true);
      const handle = attachPressureGovernor(mock as unknown as App, {
        config,
        watch: watcher.watch,
        every: clock.every,
        now: clock.now,
        doc: doc as unknown as Document,
      });
      expect(watcher.active).toBe(false);
      watcher.emit({ state: 'critical', at: 0 });
      clock.advance(5_000);
      expect(mock.presetHistory).toEqual([]);
      handle.stop();
    }

    const optConfig = configurePressureGovernor(
      { quality: 'high', location: { search: '' } as Location },
      { storage: createMemoryStorage(), nowMs: () => 500 },
    );
    expect(optConfig.manual).toBe(true);

    const offerStore = createMemoryStorage({
      [OFFER_STORAGE_KEY]: JSON.stringify({ choice: 'keep', at: 100 }),
    });
    const offerConfig = configurePressureGovernor(
      { location: { search: '' } as Location },
      { storage: offerStore, nowMs: () => 500 },
    );
    expect(offerConfig.manual).toBe(true);

    const fixedConfig = configurePressureGovernor(
      { location: { search: '?scale=fixed' } as Location },
      { storage: createMemoryStorage(), nowMs: () => 500 },
    );
    expect(fixedConfig.disabled).toBe(true);

    const clock = createFakeClock(0);
    const watcher = createFakeWatch();
    const doc = makeStubDoc();
    cleanups.push(() => doc.cleanup());
    const mock = createMockApp({
      initialPreset: 'high',
      flags: ['four-tier-quality', 'pressure-governor'],
    });
    const autoConfig = configurePressureGovernor(
      { location: { search: '' } as Location },
      { storage: createMemoryStorage(), nowMs: () => 500 },
    );
    expect(autoConfig.manual).toBe(false);
    expect(autoConfig.disabled).toBe(false);
    const handle = attachPressureGovernor(mock as unknown as App, {
      config: autoConfig,
      watch: watcher.watch,
      every: clock.every,
      now: clock.now,
      doc: doc as unknown as Document,
    });
    expect(watcher.active).toBe(true);

    mock.emitResize();
    mock.setQualityPreset('ultra');
    expect(watcher.active).toBe(false);
    watcher.emit({ state: 'critical', at: 0 });
    clock.advance(5_000);
    expect(mock.qualityPreset).toBe('ultra');
    expect(mock.presetHistory).toEqual([{ preset: 'ultra', persist: undefined }]);
    handle.stop();
  });

  it('steps down in 4-tier mode (-1 on 10 s serious, -2 on 3 s critical), avoids waterfalls & square-wave oscillation, and requires 60 s calm + frame headroom to recover toward baseline', () => {
    const clock = createFakeClock(0);
    const watcher = createFakeWatch();
    const doc = makeStubDoc();
    cleanups.push(() => doc.cleanup());
    const mock = createMockApp({
      initialPreset: 'high',
      flags: ['four-tier-quality', 'pressure-governor'],
    });
    const config = configurePressureGovernor(
      { location: { search: '' } as Location },
      { storage: createMemoryStorage(), nowMs: () => 500 },
    );

    const handle = attachPressureGovernor(mock as unknown as App, {
      config,
      watch: watcher.watch,
      every: clock.every,
      now: clock.now,
      doc: doc as unknown as Document,
    });

    for (let cycle = 0; cycle < 4; cycle++) {
      watcher.emit({ state: 'critical', at: clock.now() });
      clock.advance(2_000);
      watcher.emit({ state: 'nominal', at: clock.now() });
      clock.advance(2_000);
    }
    expect(mock.presetHistory).toEqual([]);

    watcher.emit({ state: 'serious', at: clock.now() });
    clock.advance(9_000);
    expect(mock.qualityPreset).toBe('high');
    clock.advance(1_000);
    expect(mock.qualityPreset).toBe('medium');
    expect(mock.presetHistory).toEqual([{ preset: 'medium', persist: false }]);

    const note = doc.getElementById(PRESSURE_NOTE_ID);
    const noteStyle = doc.getElementById(PRESSURE_NOTE_STYLE_ID);
    expect(note).not.toBeNull();
    expect(note?.getAttribute('role')).toBe('status');
    expect(note ? doc.getAllText(note) : '').toContain('Medium');
    expect(note ? doc.getAllText(note) : '').toContain('Options');
    expect(noteStyle?.textContent).toContain('html.aw-clean');
    expect(noteStyle?.textContent).toContain('body.aw-clean');
    expect(noteStyle?.textContent).toContain('.aw-clean');

    clock.advance(1_000);
    expect(mock.qualityPreset).toBe('medium');

    watcher.emit({ state: 'critical', at: clock.now() });
    clock.advance(2_000);
    expect(mock.qualityPreset).toBe('medium');
    clock.advance(1_000);
    expect(mock.qualityPreset).toBe('low');

    watcher.emit({ state: 'nominal', at: clock.now() });
    clock.advance(60_000);
    expect(mock.qualityPreset).toBe('low');

    mock.emitIntervals([
      { t: 100_000, p95: 25 },
      { t: 105_000, p95: 25 },
      { t: 110_000, p95: 25 },
    ]);
    clock.advance(1_000);
    expect(mock.qualityPreset).toBe('low');

    mock.emitIntervals([
      { t: 115_000, p95: 10 },
      { t: 120_000, p95: 10 },
      { t: 125_000, p95: 10 },
    ]);
    clock.advance(1_000);
    expect(mock.qualityPreset).toBe('medium');

    // Needs another 60 s calm AND fresh headroom on medium before medium -> high
    clock.advance(59_000);
    expect(mock.qualityPreset).toBe('medium');
    mock.emitIntervals([
      { t: 175_000, p95: 11 },
      { t: 180_000, p95: 11 },
      { t: 185_000, p95: 11 },
    ]);
    clock.advance(1_000);
    expect(mock.qualityPreset).toBe('high');

    // Never climbs above initial baseline ('high' -> never becomes 'ultra')
    mock.emitIntervals([
      { t: 245_000, p95: 10 },
      { t: 250_000, p95: 10 },
    ]);
    clock.advance(120_000);
    expect(mock.qualityPreset).toBe('high');

    handle.stop();
    expect(mock.sinkCount()).toBe(0);
    expect(clock.intervalCount()).toBe(0);
    expect(doc.getElementById(PRESSURE_NOTE_ID)).toBeNull();
  });

  it('drops 2 levels on 3 s critical from ultra -> medium when four-tier-quality is active', () => {
    const clock = createFakeClock(0);
    const watcher = createFakeWatch();
    const doc = makeStubDoc();
    cleanups.push(() => doc.cleanup());
    const mock = createMockApp({
      initialPreset: 'ultra',
      flags: ['four-tier-quality', 'pressure-governor'],
    });
    const config = configurePressureGovernor(
      { location: { search: '' } as Location },
      { storage: createMemoryStorage(), nowMs: () => 500 },
    );

    const handle = attachPressureGovernor(mock as unknown as App, {
      config,
      watch: watcher.watch,
      every: clock.every,
      now: clock.now,
      doc: doc as unknown as Document,
    });

    watcher.emit({ state: 'critical', at: 0 });
    clock.advance(3_000);
    expect(mock.qualityPreset).toBe('medium');
    const note = doc.getElementById(PRESSURE_NOTE_ID);
    expect(note ? doc.getAllText(note) : '').toContain('Medium');
    handle.stop();
  });

  it('feeds today High/Low 2-tier switch cleanly when four-tier-quality is not active', () => {
    const clock = createFakeClock(0);
    const watcher = createFakeWatch();
    const doc = makeStubDoc();
    cleanups.push(() => doc.cleanup());
    const mock = createMockApp({ initialPreset: 'high', flags: ['pressure-governor'] });
    const config = configurePressureGovernor(
      { location: { search: '' } as Location },
      { storage: createMemoryStorage(), nowMs: () => 500 },
    );

    const handle = attachPressureGovernor(mock as unknown as App, {
      config,
      watch: watcher.watch,
      every: clock.every,
      now: clock.now,
      doc: doc as unknown as Document,
    });

    watcher.emit({ state: 'serious', at: 0 });
    clock.advance(10_000);
    expect(mock.qualityPreset).toBe('low');
    expect(mock.quality).toBe('low');
    const note = doc.getElementById(PRESSURE_NOTE_ID);
    expect(note ? doc.getAllText(note) : '').toContain('Low');

    // Stale headroom from before the calm wait does not trigger recovery
    watcher.emit({ state: 'fair', at: clock.now() });
    mock.emitIntervals([
      { t: 20_000, p95: 11 },
      { t: 25_000, p95: 11 },
      { t: 30_000, p95: 11 },
    ]);
    clock.advance(60_000);
    expect(mock.qualityPreset).toBe('low');

    // Fresh frame headroom after 60 s calm restores High
    mock.emitIntervals([
      { t: 80_000, p95: 11 },
      { t: 85_000, p95: 11 },
      { t: 90_000, p95: 11 },
    ]);
    clock.advance(1_000);
    expect(mock.qualityPreset).toBe('high');
    expect(mock.quality).toBe('high');
    handle.stop();
  });

  it('resets pressure history when tab becomes hidden and triggers arcward:options-open from note action', () => {
    const clock = createFakeClock(0);
    const watcher = createFakeWatch();
    const doc = makeStubDoc();
    cleanups.push(() => doc.cleanup());
    const mock = createMockApp({ initialPreset: 'high', flags: ['pressure-governor'] });
    const config = configurePressureGovernor(
      { location: { search: '' } as Location },
      { storage: createMemoryStorage(), nowMs: () => 500 },
    );

    const handle = attachPressureGovernor(mock as unknown as App, {
      config,
      watch: watcher.watch,
      every: clock.every,
      now: clock.now,
      doc: doc as unknown as Document,
    });

    watcher.emit({ state: 'serious', at: 0 });
    clock.advance(8_000);
    doc.visibilityState = 'hidden';
    doc.dispatchEvent({ type: 'visibilitychange' });
    doc.visibilityState = 'visible';
    doc.dispatchEvent({ type: 'visibilitychange' });
    clock.advance(3_000);
    expect(mock.qualityPreset).toBe('high');

    watcher.emit({ state: 'serious', at: clock.now() });
    clock.advance(10_000);
    expect(mock.qualityPreset).toBe('low');

    const openBtn = doc.querySelector(`#${PRESSURE_NOTE_ID} button[data-action="open-options"]`);
    expect(doc.optionsBtn.getAttribute('data-aw-attention')).toBe('');
    openBtn?.click();
    expect(doc.dispatchedEvents.some((e) => e.type === 'arcward:options-open')).toBe(true);
    expect(doc.getElementById(PRESSURE_NOTE_ID)).toBeNull();
    expect(doc.optionsBtn.getAttribute('data-aw-attention')).toBeNull();
    handle.stop();
  });

  it('supports Got it note dismissal and safe flag.configure / flag.apply teardown race', async () => {
    const clock = createFakeClock(0);
    const watcher = createFakeWatch();
    const doc = makeStubDoc();
    cleanups.push(() => doc.cleanup());
    const mock = createMockApp({ initialPreset: 'high', flags: ['pressure-governor'] });
    const config = configurePressureGovernor(
      { location: { search: '' } as Location },
      { storage: createMemoryStorage(), nowMs: () => 500 },
    );

    const handle = attachPressureGovernor(mock as unknown as App, {
      config,
      watch: watcher.watch,
      every: clock.every,
      now: clock.now,
      doc: doc as unknown as Document,
    });
    watcher.emit({ state: 'critical', at: 0 });
    clock.advance(3_000);
    expect(doc.getElementById(PRESSURE_NOTE_ID)).not.toBeNull();
    doc.querySelector(`#${PRESSURE_NOTE_ID} button[data-action="close"]`)?.click();
    expect(doc.getElementById(PRESSURE_NOTE_ID)).toBeNull();
    handle.stop();

    const undoConfigure = flag.configure?.({
      location: { search: '?flags=pressure-governor' } as Location,
    } as unknown as AppOptions);
    const stopEarly = flag.apply?.(mock as unknown as App);
    stopEarly?.();
    await vi.dynamicImportSettled();
    undoConfigure?.();
    expect(mock.sinkCount()).toBe(0);
  });

  it('records a single pressure.unavailable event when policy blocks Compute Pressure, and stays silent when missing', () => {
    class FakeObserver {
      static knownSources = ['cpu'];
      observe() {}
      disconnect() {}
    }
    const clock = createFakeClock(0);
    const doc = makeStubDoc();
    cleanups.push(() => doc.cleanup());
    const mock = createMockApp({ initialPreset: 'high', flags: ['pressure-governor'] });
    const config = configurePressureGovernor(
      { location: { search: '' } as Location },
      { storage: createMemoryStorage(), nowMs: () => 500 },
    );
    const spy = vi.spyOn(obs, 'event').mockImplementation(() => {});
    try {
      const blocked = attachPressureGovernor(mock as unknown as App, {
        config,
        env: {
          PressureObserver: FakeObserver,
          doc: { permissionsPolicy: { allowsFeature: () => false } },
        },
        every: clock.every,
        now: clock.now,
        doc: doc as unknown as Document,
      });
      blocked.stop();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith('pressure.unavailable', { reason: 'policy' });

      spy.mockClear();
      const missing = attachPressureGovernor(mock as unknown as App, {
        config,
        env: {},
        every: clock.every,
        now: clock.now,
        doc: doc as unknown as Document,
      });
      missing.stop();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
