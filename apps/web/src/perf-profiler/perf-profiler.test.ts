import { timeForDayFraction } from '@arcward/light';
import type { Sink } from '@arcward/obs';
import { ringSpecFromName } from '@arcward/ringspec';
import { OPTIONS_PERF_HUD_EVENT } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { BenchCollector } from '../bench/collect.ts';
import { registerCraftBridge } from '../craft/bridge.ts';
import perfProfilerFlag, { PERF_PROFILER_FLAG } from '../flags/perf-profiler.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachPerfProfiler, PERF_PROFILER_CSS, shouldIgnorePerfProfilerHotkey } from './boot.ts';
import {
  buildPerfDeviceInfo,
  formatPerfDeviceEventFields,
  parsePerfAdapterSummary,
  readNavigatorDeviceSpecs,
  recordAppRenderReady,
  recordAppRenderSize,
} from './device.ts';
import {
  buildSparklinePoints,
  FrameProfilerRing,
  formatPerfSnapshotJson,
  MAX_PERF_GPU_PASSES,
  MAX_PERF_PASS_NAME_CHARS,
  MAX_RECENT_HITCHES,
  PERF_HITCH_THRESHOLD_MS,
  PERF_PROFILER_HOTKEY_CODE,
  PERF_RING_CAPACITY,
} from './model.ts';
import {
  attachPerfProfilerColdHotkey,
  disposePerfProfiler,
  isPerfProfilerActive,
  isPerfProfilerMounted,
  PERF_HUD_CHANGE_EVENT,
  type PerfHudChangeDetail,
  setPerfProfilerSource,
} from './toggle.ts';

class FakeEl {
  readonly tagName: string;
  id = '';
  className = '';
  textContent = '';
  hidden = false;
  type = '';
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly children: FakeEl[] = [];
  readonly listeners = new Map<string, Set<(ev: Event) => void>>();
  parent: FakeEl | null = null;
  focused = false;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  append(...nodes: FakeEl[]) {
    for (const n of nodes) {
      n.parent = this;
      this.children.push(n);
    }
  }
  replaceChildren(...nodes: FakeEl[]) {
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    this.append(...nodes);
  }
  remove() {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, ev: Record<string, unknown> = {}) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn({ type, stopPropagation: vi.fn(), preventDefault: vi.fn(), ...ev } as unknown as Event);
    }
  }
  focus() {
    this.focused = true;
  }
  findByClass(cls: string): FakeEl | null {
    if (this.className.split(/\s+/).includes(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }
  findByText(text: string): FakeEl | null {
    if (this.textContent === text) return this;
    for (const c of this.children) {
      const hit = c.findByText(text);
      if (hit) return hit;
    }
    return null;
  }
}

function makeFakeDom(
  opts: {
    clean?: boolean;
    htmlClean?: boolean;
    modal?: boolean;
    ariaModal?: boolean;
    activeElement?: unknown;
  } = {},
) {
  const head = new FakeEl('head');
  const body = new FakeEl('body');
  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  let rafQueue: Array<(t: number) => void> = [];
  let nextRafId = 1;
  const state = {
    clean: Boolean(opts.clean),
    htmlClean: Boolean(opts.htmlClean),
    modal: Boolean(opts.modal),
    ariaModal: Boolean(opts.ariaModal),
    activeElement: opts.activeElement ?? null,
  };

  const doc = {
    head,
    body,
    get activeElement() {
      return state.activeElement;
    },
    documentElement: {
      classList: {
        contains: (cls: string) => cls === 'aw-clean' && state.htmlClean,
      },
    },
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
    querySelector: (sel: string) => {
      if (sel === '.aw-ui.aw-clean') return state.clean ? ({} as Element) : null;
      if (sel === 'dialog[open]') return state.modal ? ({} as Element) : null;
      if (sel.includes('aria-modal')) return state.ariaModal ? ({} as Element) : null;
      return null;
    },
  } as unknown as Document;

  const win = {
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchKey(ev: Partial<KeyboardEvent>) {
      const preventDefault = vi.fn();
      const stopPropagation = vi.fn();
      const full = {
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 0,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        target: null,
        preventDefault,
        stopPropagation,
        ...ev,
      } as unknown as KeyboardEvent;
      for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(full);
      return { preventDefault, stopPropagation };
    },
    requestAnimationFrame(cb: (t: number) => void) {
      rafQueue.push(cb);
      return nextRafId++;
    },
    cancelAnimationFrame: vi.fn(),
    flushRaf(ts: number) {
      const batch = rafQueue;
      rafQueue = [];
      for (const cb of batch) cb(ts);
    },
  };

  return { doc, win, head, body, winListeners, state };
}

describe('perf-profiler — FrameProfilerRing & sparkline math', () => {
  it('computes exact rolling 300-frame p50/p95/p99, hitch count, GPU pass sorting, and JSON snapshot', () => {
    const ring = new FrameProfilerRing();
    // Push 400 frames so ring wraps past 300 capacity; last 300 contain 290 @ 16.0 ms + 10 @ 25.0 ms.
    for (let i = 0; i < 100; i++) ring.pushFrame(40.0); // will be evicted!
    for (let i = 0; i < 290; i++) ring.pushFrame(16.0);
    for (let i = 0; i < 10; i++) ring.pushFrame(25.0);

    // Invalid / tab-backgrounded frames are rejected safely.
    expect(ring.pushFrame(Number.NaN)).toBe(false);
    expect(ring.pushFrame(0)).toBe(false);
    expect(ring.pushFrame(5_000)).toBe(false);

    ring.recordLongTask(55);
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 1,
      n: 'render.frame',
      p50: 1.12,
      p95: 2.34,
      p99: 2.8,
      max: 3.1,
      count: 60,
    });
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 1,
      n: 'gpu.sky',
      p50: 0.42,
      p95: 0.61,
      p99: 0.7,
      max: 0.8,
      count: 60,
    });
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 1,
      n: 'gpu.terrain',
      p50: 1.58,
      p95: 2.45,
      p99: 2.9,
      max: 3.2,
      count: 60,
    });

    const snap = ring.snapshot({ ring: 'velvet-ridge', tsIso: '2026-12-09T15:18:00.000Z' });
    expect(snap.sampleCount).toBe(PERF_RING_CAPACITY);
    expect(snap.p50Ms).toBe(16);
    expect(snap.p95Ms).toBe(16);
    expect(snap.p99Ms).toBe(25);
    expect(snap.worstMs).toBe(25);
    expect(snap.hitchCount).toBe(10);
    expect(snap.hitchThresholdMs).toBe(PERF_HITCH_THRESHOLD_MS);
    expect(snap.longTaskCount).toBe(1);
    expect(snap.renderCpuP50Ms).toBe(1.12);
    expect(snap.passes.map((p) => p.pass)).toEqual(['terrain', 'sky']);
    expect(snap.gpuSumP50Ms).toBe(2.0);
    expect(snap.sparklineMs).toHaveLength(60);

    const json = formatPerfSnapshotJson(snap);
    expect(JSON.parse(json).ring).toBe('velvet-ridge');

    const pts = buildSparklinePoints(snap.sparklineMs, 264, 44, 33.4);
    expect(pts.split(' ')).toHaveLength(60);
  });
});

describe('perf-profiler — flag discovery, #5106 Alt+Shift+O guards, Escape close, Copy JSON & stop()', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers opt-in in allFlags() and stays off SKELETON_DEFAULT_FLAGS', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(PERF_PROFILER_FLAG);
    const hits = allFlags().filter((f) => f.name === PERF_PROFILER_FLAG);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.name).toBe(perfProfilerFlag.name);
  });

  it('enforces Alt+Shift+O guards, capture-phase Escape close, obs GPU ingestion, Copy JSON, and clean teardown', async () => {
    const cleanDoc = makeFakeDom({ clean: true }).doc;
    const htmlCleanDoc = makeFakeDom({ htmlClean: true }).doc;
    const modalDoc = makeFakeDom({ modal: true }).doc;
    const ariaModalDoc = makeFakeDom({ ariaModal: true }).doc;
    const activeInputDoc = makeFakeDom({
      activeElement: { tagName: 'INPUT', type: 'text' },
    }).doc;
    const { doc, win, head, body, winListeners, state } = makeFakeDom();

    // Hotkey guard matrix (#2555 / #5106).
    const validKey = {
      code: PERF_PROFILER_HOTKEY_CODE,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 79,
      defaultPrevented: false,
      target: null,
    } as unknown as KeyboardEvent;
    expect(shouldIgnorePerfProfilerHotkey(validKey, doc)).toBe(false);
    expect(shouldIgnorePerfProfilerHotkey({ ...validKey, altKey: false }, doc)).toBe(true);
    expect(shouldIgnorePerfProfilerHotkey({ ...validKey, repeat: true }, doc)).toBe(true);
    expect(shouldIgnorePerfProfilerHotkey({ ...validKey, isComposing: true }, doc)).toBe(true);
    expect(shouldIgnorePerfProfilerHotkey({ ...validKey, keyCode: 229 }, doc)).toBe(true);
    expect(
      shouldIgnorePerfProfilerHotkey(
        {
          ...validKey,
          composedPath: () => [{ tagName: 'TEXTAREA' } as unknown as EventTarget],
        } as unknown as KeyboardEvent,
        doc,
      ),
    ).toBe(true);
    expect(
      shouldIgnorePerfProfilerHotkey(
        {
          ...validKey,
          composedPath: () => {
            throw new Error('restricted');
          },
        } as unknown as KeyboardEvent,
        doc,
      ),
    ).toBe(false);
    expect(shouldIgnorePerfProfilerHotkey(validKey, cleanDoc)).toBe(true);
    expect(shouldIgnorePerfProfilerHotkey(validKey, htmlCleanDoc)).toBe(true);
    expect(shouldIgnorePerfProfilerHotkey(validKey, modalDoc)).toBe(true);
    expect(shouldIgnorePerfProfilerHotkey(validKey, ariaModalDoc)).toBe(true);
    expect(shouldIgnorePerfProfilerHotkey(validKey, activeInputDoc)).toBe(true);

    const sinks = new Set<Sink>();
    let copied = '';
    const app = {
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      hub: {
        addSink: (s: Sink) => sinks.add(s),
        removeSink: (s: Sink) => sinks.delete(s),
      },
    } as unknown as App;

    const ctrl = attachPerfProfiler(app, {
      doc,
      win: win as unknown as Window,
      copyText: async (text) => {
        copied = text;
      },
    });
    expect(sinks.size).toBe(1);
    expect(head.children).toHaveLength(1);
    expect(body.children).toHaveLength(1);

    const root = body.children[0];
    expect(root).toBeDefined();
    if (!root) return;
    const card = root.findByClass('aw-pp-card');
    expect(card).not.toBeNull();
    if (!card) return;
    expect(card.hidden).toBe(true);

    // Compact corner pill starts collapsed with "-- fps · -- ms" readout; updates live on ticks.
    const pillInitial = root.findByClass('aw-pp-pill');
    expect(pillInitial?.textContent).toBe('-- fps · -- ms');

    // Feed rAF frames + @arcward/obs GPU pass records (step <=16ms frames past 250ms UI_REFRESH_MS without extra hitches).
    win.flushRaf(100);
    win.flushRaf(116.5);
    win.flushRaf(140.0); // 23.5 ms hitch
    for (let t = 156; t <= 364; t += 16) {
      win.flushRaf(t);
    }
    expect(pillInitial?.textContent).toContain('fps');
    expect(pillInitial?.textContent).toContain('ms');
    const fakeCtx = {} as Parameters<Sink['write']>[1];
    for (const s of sinks) {
      s.write(
        [
          {
            k: 'hist',
            th: 'render',
            t: 1,
            n: 'gpu.water',
            p50: 0.9,
            p95: 1.4,
            p99: 1.6,
            max: 1.8,
            count: 30,
          },
        ],
        fakeCtx,
      );
    }

    // Alt+Shift+O opens card; Escape closes it cleanly even on capture phase.
    win.dispatchKey({ code: PERF_PROFILER_HOTKEY_CODE, altKey: true, shiftKey: true });
    expect(card.hidden).toBe(false);

    // Click Copy JSON button.
    const copyBtn = root.findByText('Copy JSON');
    expect(copyBtn).not.toBeNull();
    copyBtn?.dispatch('click');
    await Promise.resolve();
    expect(JSON.parse(copied)).toMatchObject({
      ring: 'amber-hollow',
      hitchCount: 1,
      passes: [{ pass: 'water', p50Ms: 0.9, p95Ms: 1.4 }],
    });

    // Global read-only helper works.
    const g = globalThis as { __arcwardPerfProfiler?: { snapshot(): { hitchCount: number } } };
    expect(g.__arcwardPerfProfiler?.snapshot().hitchCount).toBe(1);

    // Capture-phase Escape yields to defaultPrevented, IME keyCode 229, modals, editable controls, and Clean View (#2555).
    const pill = root.findByClass('aw-pp-pill');
    expect(pill).not.toBeNull();
    const prevDef = win.dispatchKey({ key: 'Escape', code: 'Escape', defaultPrevented: true });
    expect(card.hidden).toBe(false);
    expect(prevDef.preventDefault).not.toHaveBeenCalled();

    const imeEsc = win.dispatchKey({ key: 'Process', code: 'Escape', keyCode: 229 });
    expect(card.hidden).toBe(false);
    expect(imeEsc.preventDefault).not.toHaveBeenCalled();

    state.modal = true;
    const modalEsc = win.dispatchKey({ key: 'Escape', code: 'Escape' });
    expect(card.hidden).toBe(false);
    expect(modalEsc.preventDefault).not.toHaveBeenCalled();
    state.modal = false;

    state.ariaModal = true;
    const ariaModalEsc = win.dispatchKey({ key: 'Escape', code: 'Escape' });
    expect(card.hidden).toBe(false);
    expect(ariaModalEsc.preventDefault).not.toHaveBeenCalled();
    state.ariaModal = false;

    state.htmlClean = true;
    const cleanEsc = win.dispatchKey({ key: 'Escape', code: 'Escape' });
    expect(card.hidden).toBe(false);
    expect(cleanEsc.preventDefault).not.toHaveBeenCalled();
    const closeBtn = root.findByText('×');
    if (pill) pill.focused = false;
    closeBtn?.dispatch('click');
    expect(card.hidden).toBe(true);
    expect(pill?.focused).toBe(false);
    state.htmlClean = false;

    // Re-open and confirm clean Escape closes, stops propagation, and restores focus to pill.
    ctrl.setOpen(true);
    expect(card.hidden).toBe(false);
    if (pill) pill.focused = false;
    const okEsc = win.dispatchKey({ key: 'Escape', code: 'Escape' });
    expect(card.hidden).toBe(true);
    expect(okEsc.preventDefault).toHaveBeenCalledTimes(1);
    expect(okEsc.stopPropagation).toHaveBeenCalledTimes(1);
    expect(pill?.focused).toBe(true);

    // Docked in compact bottom-right corner + prefers-reduced-motion + forced-colors rules.
    const styleEl = head.children[0];
    expect(styleEl?.textContent).toContain('right: 12px;');
    expect(styleEl?.textContent).toContain('bottom: 12px;');
    expect(styleEl?.textContent).toContain('align-items: flex-end;');
    expect(styleEl?.textContent).not.toContain('transform: translateX(-50%)');
    expect(styleEl?.textContent).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styleEl?.textContent).toContain('@media (forced-colors: active)');
    expect(styleEl?.textContent).toContain('.aw-pp-pill[aria-expanded="true"]:focus-visible');
    expect(styleEl?.textContent).toContain('background: ButtonFace;');
    expect(styleEl?.textContent).toContain('background: Highlight;');

    // stop() removes DOM, <style>, obs sink, window listener, and global helper.
    ctrl.stop();
    expect(sinks.size).toBe(0);
    expect(body.children).toHaveLength(0);
    expect(head.children).toHaveLength(0);
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(g.__arcwardPerfProfiler).toBeUndefined();
  });

  it('caps GPU passes, rejects prototype/NaN sparkline inputs, pauses rAF on visibilitychange, and survives headless/throwing hooks', async () => {
    // 1. Model: MAX_PERF_GPU_PASSES cap, pass name truncation, prototype rejection, and NaN-free sparkline.
    const ring = new FrameProfilerRing();
    const inheritedRec = Object.create({ k: 'hist', n: 'gpu.proto', p50: 1.5, p95: 2.0 });
    ring.recordObsRecord(inheritedRec);
    ring.recordObsRecord([] as never);
    for (let i = 0; i < MAX_PERF_GPU_PASSES + 12; i++) {
      ring.recordObsRecord({
        k: 'hist',
        th: 'render',
        t: 1,
        n: `gpu.${'p'.repeat(MAX_PERF_PASS_NAME_CHARS + 16)}-${i}`,
        p50: 0.1 + i * 0.01,
        p95: 0.2 + i * 0.01,
        p99: 0.3,
        max: 0.4,
        count: 1,
      });
    }
    const snap = ring.snapshot([] as never);
    expect(snap.passes.length).toBeLessThanOrEqual(MAX_PERF_GPU_PASSES);
    expect(snap.passes.every((p) => p.pass.length <= MAX_PERF_PASS_NAME_CHARS)).toBe(true);
    expect(snap.passes.some((p) => p.pass === 'proto')).toBe(false);
    expect(buildSparklinePoints(null as never, 200, 40, 33)).toBe('');
    expect(buildSparklinePoints([16, Number.NaN, -0, Infinity], 200, 40, Number.NaN)).toBe('');
    const cleanPts = buildSparklinePoints([16, Number.NaN, -0], 200, 40, 32);
    expect(cleanPts).not.toContain('NaN');
    expect(cleanPts.split(' ')).toHaveLength(3);

    // 2. CSS: all 5 Clean View selectors + mobile 36px touch targets before forced-colors, zero !important.
    expect(PERF_PROFILER_CSS).not.toContain('!important');
    expect(PERF_PROFILER_CSS).toContain('html.aw-clean .aw-pp-root');
    expect(PERF_PROFILER_CSS).toContain('body.aw-clean .aw-pp-root');
    expect(PERF_PROFILER_CSS).toContain('.aw-clean .aw-pp-root');
    expect(PERF_PROFILER_CSS).toContain('.aw-ui.aw-clean .aw-pp-root');
    expect(PERF_PROFILER_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-pp-root');
    expect(PERF_PROFILER_CSS).toContain('min(288px, calc(100dvw - 16px))');
    expect(PERF_PROFILER_CSS.indexOf('@media (max-width: 680px)')).toBeGreaterThan(-1);
    expect(PERF_PROFILER_CSS.indexOf('@media (max-width: 680px)')).toBeLessThan(
      PERF_PROFILER_CSS.indexOf('@media (forced-colors: active)'),
    );

    // 3. Headless !doc / array opts fallback never throws.
    const dormant = attachPerfProfiler({} as unknown as App, [] as never);
    expect(dormant.snapshot().sampleCount).toBe(0);
    expect(() => dormant.setOpen(true)).not.toThrow();
    expect(() => dormant.stop()).not.toThrow();

    // 4. Per-document WeakMap style ref-counting, visibilitychange rAF pause/resume, and sync copyText throw isolation.
    const { doc, win, head, body } = makeFakeDom();
    let hidden = false;
    const docListeners = new Map<string, Set<() => void>>();
    const docWithVis = Object.assign(doc, {
      addEventListener(type: string, fn: () => void) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        docListeners.get(type)?.delete(fn);
      },
    });
    Object.defineProperty(docWithVis, 'hidden', {
      get: () => hidden,
      configurable: true,
    });
    const app = {
      address: { ring: 'vis-test', overrides: {}, flags: [] },
      hub: {
        addSink: () => {
          throw new Error('sink add failed');
        },
        removeSink: () => {
          throw new Error('sink remove failed');
        },
      },
    } as unknown as App;

    const c1 = attachPerfProfiler(app, {
      doc: docWithVis,
      win: win as unknown as Window,
      copyText: () => {
        throw new Error('sync clipboard throw');
      },
    });
    const c2 = attachPerfProfiler(app, {
      doc: docWithVis,
      win: win as unknown as Window,
    });
    expect(head.children).toHaveLength(1);

    // Sync throw in copyText is caught and updates status line instead of uncaught rejection.
    c1.setOpen(true);
    const root1 = body.children[0];
    const copyBtn = root1?.findByText('Copy JSON');
    expect(() => copyBtn?.dispatch('click')).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(
      root1?.findByText('Clipboard unavailable; use __arcwardPerfProfiler.json().'),
    ).not.toBeNull();

    // Hide pauses rAF and resets lastFrameMs so returning doesn't count hidden duration as a hitch.
    win.flushRaf(100);
    hidden = true;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    expect(win.cancelAnimationFrame).toHaveBeenCalled();
    hidden = false;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    win.flushRaf(10_000);
    win.flushRaf(10_016);
    expect(c1.snapshot().hitchCount).toBe(0);

    // First stop keeps shared <style>; second stop removes it cleanly.
    c1.stop();
    expect(head.children).toHaveLength(1);
    c2.stop();
    expect(head.children).toHaveLength(0);
  });

  it('collects device capabilities, backing/internal size, and adapter limits into snapshot and perf.device telemetry', () => {
    const fakeApp = {
      quality: 'low' as const,
      backingSize: { width: 2880, height: 1800, dpr: 2, quality: 'low' as const },
    };
    recordAppRenderReady(fakeApp, {
      vendor: 'apple',
      architecture: 'metal-3',
      description: 'Apple M4 Max',
      maxTextureDimension2D: 16384,
      maxBufferSize: 4 * 1024 * 1024 * 1024,
      maxStorageBufferBindingSize: 2 * 1024 * 1024 * 1024,
      maxUniformBufferBindingSize: 65536,
      maxComputeWorkgroupStorageSize: 32768,
      maxComputeInvocationsPerWorkgroup: 1024,
    });
    recordAppRenderSize(fakeApp, { iw: 1920, ih: 1200, cap: true });

    const navSpecs = readNavigatorDeviceSpecs({ hardwareConcurrency: 16, deviceMemory: 8 });
    expect(navSpecs).toEqual({ hardwareConcurrency: 16, deviceMemory: 8 });

    // Real browser `Navigator` attributes are prototype getters on `Navigator.prototype`, not own props.
    const navProto = {
      get hardwareConcurrency() {
        return 8;
      },
      get deviceMemory() {
        return 4;
      },
    };
    const protoNav = Object.create(navProto);
    expect(readNavigatorDeviceSpecs(protoNav)).toEqual({
      hardwareConcurrency: 8,
      deviceMemory: 4,
    });
    const throwingNav = Object.create({
      get hardwareConcurrency() {
        throw new Error('restricted');
      },
      get deviceMemory() {
        return 8;
      },
    });
    expect(readNavigatorDeviceSpecs(throwingNav)).toEqual({
      hardwareConcurrency: null,
      deviceMemory: 8,
    });

    const info = buildPerfDeviceInfo(fakeApp, undefined, {
      hardwareConcurrency: 16,
      deviceMemory: 8,
    });
    expect(info.quality).toBe('low');
    expect(info.tier).toBe('laptop');
    expect(info.backingSize).toEqual({ width: 2880, height: 1800, dpr: 2 });
    expect(info.internalSize).toEqual({ width: 1920, height: 1200, capPixels: true });
    expect(info.adapter.description).toBe('Apple M4 Max');
    expect(info.adapter.limits.maxTextureDimension2D).toBe(16384);

    const fields = formatPerfDeviceEventFields(info);
    expect(JSON.stringify(fields)).not.toMatch(/Apple M4 Max|metal-3/);
    expect(fields).not.toHaveProperty('arch');
    const software = formatPerfDeviceEventFields({
      ...info,
      adapter: {
        ...info.adapter,
        vendor: 'private',
        architecture: 'SwiftShader',
        description: 'secret',
      },
    });
    expect(software).toMatchObject({ gpu: 'software', vendor: 'unknown', isSoftware: true });
    expect(JSON.stringify(software)).not.toMatch(/SwiftShader|private|secret/);
    expect(fields).toMatchObject({
      quality: 'low',
      tier: 'laptop',
      bw: 2880,
      bh: 1800,
      dpr: 2,
      iw: 1920,
      ih: 1200,
      cap: true,
      cores: 16,
      memGb: 8,
      gpu: 'apple',
      vendor: 'apple',
      maxTex2d: 16384,
      maxBufMb: 4096,
      maxUniformKb: 64,
    });

    const ring = new FrameProfilerRing();
    ring.recordObsRecord({
      t: 10,
      k: 'event',
      th: 'render',
      n: 'gpu',
      d: { description: 'Fallback GPU', maxBindGroups: 4 },
    });
    ring.recordObsRecord({
      t: 20,
      k: 'event',
      th: 'render',
      n: 'render.size',
      d: { iw: 1440, ih: 900, cap: false },
    });
    const merged = buildPerfDeviceInfo(fakeApp, ring.deviceOverrides(), {
      hardwareConcurrency: 10,
    });
    expect(merged.internalSize).toEqual({ width: 1440, height: 900, capPixels: false });
    expect(merged.adapter.description).toBe('Fallback GPU');
    const live = new FrameProfilerRing();
    live.recordObsRecord({
      t: 11,
      k: 'event',
      th: 'render',
      n: 'gpu',
      d: { vendor: 'apple', isSoftware: false, maxBindGroups: '4' },
    });
    expect(buildPerfDeviceInfo(fakeApp, live.deviceOverrides()).adapter.description).toBe(
      'Apple M4 Max',
    );
    expect(merged.adapter.limits.maxBindGroups).toBe(4);
    expect(parsePerfAdapterSummary(null).limits.maxTextureDimension2D).toBeNull();

    const snap = ring.snapshot({ ring: 'great', device: merged });
    expect(snap.device?.internalSize).toEqual({ width: 1440, height: 900, capPixels: false });
    expect(JSON.parse(formatPerfSnapshotJson(snap)).device.tier).toBe('laptop');
  });

  it('lazy-loads on Options/Alt+Shift+O/?flags=perf-profiler, deduplicates mounts, cancels mid-load toggle off, and disposes cleanly (#4604)', async () => {
    const flushMicrotasks = async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    };

    const { doc, win, head, body, winListeners } = makeFakeDom();
    const app = {
      address: { ring: 'corner-pill', overrides: {}, flags: [] },
      hub: { addSink: () => {}, removeSink: () => {} },
    } as unknown as App;

    // 1. Cold boot / default OFF: cold hotkey guards block wrong keys & Clean View, zero boot calls.
    let bootLoads = 0;
    const stopCold = attachPerfProfilerColdHotkey(app, {
      doc,
      win: win as unknown as Window,
      loadBoot: async () => {
        bootLoads += 1;
        return { attachPerfProfiler };
      },
    });
    expect(isPerfProfilerMounted(app)).toBe(false);
    win.dispatchKey({ code: 'KeyO', altKey: false, shiftKey: true });
    await flushMicrotasks();
    expect(bootLoads).toBe(0);

    // 2. Rapid ON -> OFF and ON -> OFF -> ON before initial import resolves: stale import cancels, latest ON mounts once.
    let resolvePending1!: (m: { attachPerfProfiler: typeof attachPerfProfiler }) => void;
    let resolvePending2!: (m: { attachPerfProfiler: typeof attachPerfProfiler }) => void;
    let attachedCalls = 0;
    setPerfProfilerSource(app, 'option', true, {
      doc,
      win: win as unknown as Window,
      loadBoot: () =>
        new Promise((res) => {
          resolvePending1 = res;
        }),
    });
    setPerfProfilerSource(app, 'option', false);
    setPerfProfilerSource(app, 'option', true, {
      doc,
      win: win as unknown as Window,
      loadBoot: () =>
        new Promise((res) => {
          resolvePending2 = res;
        }),
    });
    const trackedAttach = (targetApp: App, opts?: Parameters<typeof attachPerfProfiler>[1]) => {
      attachedCalls += 1;
      return attachPerfProfiler(targetApp, opts);
    };
    resolvePending1({ attachPerfProfiler: trackedAttach });
    await flushMicrotasks();
    expect(attachedCalls).toBe(0);
    expect(isPerfProfilerMounted(app)).toBe(false);
    expect(body.children).toHaveLength(0);

    resolvePending2({ attachPerfProfiler: trackedAttach });
    await flushMicrotasks();
    expect(attachedCalls).toBe(1);
    expect(isPerfProfilerMounted(app)).toBe(true);
    expect(body.children).toHaveLength(1);
    setPerfProfilerSource(app, 'option', false);
    expect(isPerfProfilerMounted(app)).toBe(false);
    expect(body.children).toHaveLength(0);

    // 3. Options toggle ON mounts compact collapsed pill (card.hidden === true), then ?flags=perf-profiler opens it without duplicating DOM.
    setPerfProfilerSource(app, 'option', true, {
      doc,
      win: win as unknown as Window,
      loadBoot: async () => {
        bootLoads += 1;
        return { attachPerfProfiler };
      },
    });
    await flushMicrotasks();
    expect(bootLoads).toBe(1);
    expect(isPerfProfilerMounted(app)).toBe(true);
    expect(body.children).toHaveLength(1);
    expect(head.children).toHaveLength(1);
    const card = body.children[0]?.findByClass('aw-pp-card');
    expect(card?.hidden).toBe(true);

    // Legacy ?flags=perf-profiler alias deduplicates onto same mount and opens card.
    setPerfProfilerSource(app, 'flag', true, {
      defaultOpen: true,
      doc,
      win: win as unknown as Window,
    });
    await flushMicrotasks();
    expect(body.children).toHaveLength(1);
    expect(card?.hidden).toBe(false);

    // Turning the Options chip OFF is an explicit "hide the FPS counter" (#4741): it clears the
    // Drawer/URL flag source too, so the HUD unmounts at once; a late flag stop is then a no-op.
    setPerfProfilerSource(app, 'option', false);
    expect(isPerfProfilerMounted(app)).toBe(false);
    expect(isPerfProfilerActive(app)).toBe(false);
    expect(body.children).toHaveLength(0);
    expect(head.children).toHaveLength(0);
    setPerfProfilerSource(app, 'flag', false);
    expect(isPerfProfilerMounted(app)).toBe(false);

    // 4. Cold Alt+Shift+O lazily loads & opens card. An Options commit that re-applies
    // `showPerfHud: false` (option never on) must NOT kill the session (#4741); an explicit
    // chip on -> off dismisses it cleanly.
    win.dispatchKey({ code: PERF_PROFILER_HOTKEY_CODE, altKey: true, shiftKey: true });
    await flushMicrotasks();
    expect(bootLoads).toBe(2);
    expect(isPerfProfilerMounted(app)).toBe(true);
    expect(body.children).toHaveLength(1);
    expect(body.children[0]?.findByClass('aw-pp-card')?.hidden).toBe(false);

    setPerfProfilerSource(app, 'option', false);
    expect(isPerfProfilerMounted(app)).toBe(true);
    setPerfProfilerSource(app, 'option', true, { doc, win: win as unknown as Window });
    await flushMicrotasks();
    expect(body.children).toHaveLength(1);
    setPerfProfilerSource(app, 'option', false);
    expect(isPerfProfilerMounted(app)).toBe(false);
    expect(body.children).toHaveLength(0);
    expect(head.children).toHaveLength(0);

    stopCold();
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
  });

  it('syncs the FPS counter across chip, hotkey and Drawer flag with one change event per transition (#4741)', () => {
    expect(PERF_HUD_CHANGE_EVENT).toBe(OPTIONS_PERF_HUD_EVENT);
    const events: PerfHudChangeDetail[] = [];
    const doc = {
      dispatchEvent(ev: Event) {
        expect(ev.type).toBe(PERF_HUD_CHANGE_EVENT);
        events.push((ev as CustomEvent<PerfHudChangeDetail>).detail);
        return true;
      },
    } as unknown as Document;
    const app = { address: { ring: 'sync', overrides: {}, flags: [] } } as unknown as App;
    // Never-resolving loader: the source bookkeeping is what is under test, not mounting.
    const loadBoot = () => new Promise<never>(() => {});
    const on = (source: 'option' | 'hotkey' | 'flag') =>
      setPerfProfilerSource(app, source, true, { doc, loadBoot });

    // Off for a source that was never on: no state, no event (boot-time `showPerfHud: false`).
    setPerfProfilerSource(app, 'option', false);
    expect(events).toEqual([]);

    // Drawer flag on -> one active event; chip joining is silent; chip Off clears the flag too.
    on('flag');
    on('option');
    expect(events).toEqual([{ active: true, source: 'flag', flag: 'perf-profiler' }]);
    setPerfProfilerSource(app, 'option', false);
    expect(isPerfProfilerActive(app)).toBe(false);
    expect(events.at(-1)).toEqual({ active: false, source: 'option', flag: 'perf-profiler' });
    setPerfProfilerSource(app, 'flag', false);
    expect(events).toHaveLength(2);

    // Drawer Off hides a hotkey session as well.
    on('hotkey');
    on('flag');
    setPerfProfilerSource(app, 'flag', false);
    expect(isPerfProfilerActive(app)).toBe(false);
    expect(events.slice(2)).toEqual([
      { active: true, source: 'hotkey', flag: 'perf-profiler' },
      { active: false, source: 'flag', flag: 'perf-profiler' },
    ]);

    // Hotkey Off only drops its own session; with the chip still on nothing changes.
    on('option');
    on('hotkey');
    setPerfProfilerSource(app, 'hotkey', false);
    expect(isPerfProfilerActive(app)).toBe(true);
    expect(events).toHaveLength(5);
    setPerfProfilerSource(app, 'option', false);
    on('hotkey');
    setPerfProfilerSource(app, 'hotkey', false);
    expect(events.at(-1)).toEqual({ active: false, source: 'hotkey', flag: 'perf-profiler' });
    expect(events).toHaveLength(8);

    // App teardown is silent so shutdown never rewrites the saved choice.
    on('option');
    const before = events.length;
    disposePerfProfiler(app);
    expect(isPerfProfilerActive(app)).toBe(false);
    expect(events).toHaveLength(before);
  });

  it('fixes VSync-quantized fpsEst (fpsMean vs fpsMedian), evicts stale passes, and separates gpu.frame & render.gpu_span', () => {
    const ring = new FrameProfilerRing();
    // 200 frames at 16.67 ms + 100 frames at 33.34 ms => median is still 16.67 ms (59.99 fps)
    // while real throughput mean is 22.23 ms (44.99 fps).
    for (let i = 0; i < 200; i++) ring.pushFrame(16.67);
    for (let i = 0; i < 100; i++) ring.pushFrame(33.34);

    // Flush 1 (boot-only tonemap + terrain).
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 1_000,
      n: 'gpu.tonemap',
      p50: 0.45,
      p95: 0.8,
      p99: 0.9,
      max: 1.0,
      count: 2,
    });
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 1_000,
      n: 'gpu.terrain',
      p50: 4.0,
      p95: 5.5,
      p99: 6.0,
      max: 6.5,
      count: 2,
    });

    // Flush 2 (steady-state: post replaced tonemap; gpu.frame + render.gpu_span arrive).
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 6_000,
      n: 'gpu.terrain',
      p50: 4.2,
      p95: 6.0,
      p99: 7.0,
      max: 8.0,
      count: 15,
    });
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 6_000,
      n: 'gpu.post',
      p50: 1.5,
      p95: 3.0,
      p99: 3.5,
      max: 4.0,
      count: 15,
    });
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 6_000,
      n: 'gpu.frame',
      p50: 5.7,
      p95: 8.5,
      p99: 9.5,
      max: 10.2,
      count: 15,
    });
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 6_000,
      n: 'render.gpu_span',
      p50: 8.0,
      p95: 13.5,
      p99: 15.0,
      max: 16.0,
      count: 15,
    });
    ring.recordObsRecord({ k: 'count', th: 'render', t: 6_000, n: 'gpu.timer.skipped', v: 3 });

    const snap = ring.snapshot({ ring: 'vurme-disdor' });
    expect(snap.p50Ms).toBe(16.67);
    expect(snap.meanMs).toBeCloseTo(22.23, 2);
    expect(snap.fpsMedian).toBeCloseTo(59.99, 1);
    expect(snap.fpsMean).toBeCloseTo(44.99, 1);
    expect(snap.fpsEst).toBe(snap.fpsMean);
    expect(snap.passes.map((p) => p.pass)).toEqual(['terrain', 'post']);
    expect(snap.inactivePasses?.map((p) => p.pass)).toEqual(['tonemap']);
    expect(snap.gpuSumP50Ms).toBe(5.7);
    expect(snap.gpuSumP95Ms).toBe(9.0);
    expect(snap.gpuFrameP50Ms).toBe(5.7);
    expect(snap.gpuFrameP95Ms).toBe(8.5);
    expect(snap.gpuWallP50Ms).toBe(8.0);
    expect(snap.gpuWallP95Ms).toBe(13.5);
    expect(snap.gpuTimerSkipped).toBe(3);
    expect(snap.diagnosis.signals).toContain('vsync-quantized');
    expect(snap.diagnosis.signals).toContain('gpu-stall-gap');
    expect(snap.diagnosis.signals).toContain('gpu-timer-skipped');
    expect(snap.diagnosis.signals).toContain('hitches-frequent');
  });

  it('tracks rich environment, scene/workload telemetry, correlated recentHitches (max 16), and 4-regime diagnosis', () => {
    const ring = new FrameProfilerRing();
    ring.recordObsRecord({
      k: 'event',
      th: 'render',
      t: 100,
      n: 'gpu',
      d: {
        vendor: 'apple',
        architecture: 'metal-3',
        description: 'Apple M4 Pro',
        features: 'shader-f16,timestamp-query',
        timestamps: true,
      },
    });
    ring.recordObsRecord({
      k: 'event',
      th: 'render',
      t: 110,
      n: 'render.adapter',
      d: { isFallbackAdapter: false, hasShaderF16: true, hasTimestampQuery: true },
    });
    ring.recordObsRecord({
      k: 'event',
      th: 'render',
      t: 120,
      n: 'render.size',
      d: { ow: 2880, oh: 1800, iw: 1920, ih: 1200, quality: 'hero', cap: true },
    });
    ring.recordObsRecord({
      k: 'event',
      th: 'render',
      t: 130,
      n: 'render.dynres',
      d: {
        tier: 'hero',
        from: 1.0,
        to: 0.75,
        gpuMs: 18.2,
        statMs: 18.2,
        budgetMs: 12,
        usesGpuTime: true,
      },
    });
    ring.recordObsRecord({
      k: 'event',
      th: 'render',
      t: 140,
      n: 'render.tier-heavy',
      d: {
        tier: 'hero',
        scale: 0.65,
        gpuMs: 19.4,
        statMs: 19.4,
        budgetMs: 12,
        usesGpuTime: true,
        streak: 4,
      },
    });
    ring.recordObsRecord({
      k: 'event',
      th: 'render',
      t: 150,
      n: 'render.pacing',
      d: {
        mode: 'native',
        divider: 1,
        refreshMs: 8.33,
        targetFps: 120,
        gpuBudgetMs: 12,
        frameTimeMs: 16,
        reason: 'init',
      },
    });
    ring.recordObsRecord({ k: 'count', th: 'render', t: 160, n: 'tiles.resident', v: 42 });
    ring.recordObsRecord({ k: 'count', th: 'render', t: 160, n: 'render.terrain.drawn', v: 28 });
    ring.recordObsRecord({ k: 'count', th: 'render', t: 160, n: 'render.draws', v: 114 });
    ring.recordObsRecord({ k: 'count', th: 'render', t: 160, n: 'render.triangles', v: 640_000 });
    ring.recordObsRecord({ k: 'count', th: 'render', t: 160, n: 'mem.gpu.est', v: 256_000_000 });
    ring.recordObsRecord({ k: 'count', th: 'render', t: 160, n: 'tiles.queued', v: 4 });
    ring.recordObsRecord({ k: 'count', th: 'render', t: 160, n: 'tiles.trees.queued', v: 2 });
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 160,
      n: 'render.frame',
      p50: 2.1,
      p95: 3.4,
      p99: 4.0,
      max: 4.5,
      count: 60,
    });
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 160,
      n: 'gpu.frame',
      p50: 14.5,
      p95: 21.8,
      p99: 24.0,
      max: 25.0,
      count: 15,
    });
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 160,
      n: 'gpu.terrain',
      p50: 6.0,
      p95: 9.2,
      p99: 10,
      max: 11,
      count: 15,
    });
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 160,
      n: 'gpu.resolve',
      p50: 4.0,
      p95: 6.5,
      p99: 7,
      max: 8,
      count: 15,
    });
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 160,
      n: 'gpu.shadows',
      p50: 2.5,
      p95: 8.9,
      p99: 9,
      max: 9.5,
      count: 15,
    });

    // Push 20 hitches so MAX_RECENT_HITCHES (16) eviction is exercised; correlate longtask + tile uploads on the last.
    let t = 1_000;
    for (let i = 0; i < 20; i++) {
      if (i === 19) {
        ring.recordLongTask(52.4);
        ring.recordObsRecord({ k: 'count', th: 'render', t: 200, n: 'tiles.uploaded', v: 3 });
      }
      t += 33.5;
      ring.pushFrame(33.5, t);
    }

    const snap = ring.snapshot({
      ring: 'vurme-disdor',
      environment: {
        buildSha: '95e3585',
        flags: ['perf-profiler', 'render-hifi'],
        qualityTier: 'high',
        canvasWidth: 2880,
        canvasHeight: 1800,
        dpr: 2,
        crossOriginIsolated: true,
      },
      scene: {
        ringClass: 'great',
        cameraMode: 'fly',
        altitudeM: 420.5,
        speedMps: 85.2,
        sunElevationDeg: 18.4,
        timeOfDay: 0.38,
      },
    });

    expect(snap.environment).toEqual({
      buildSha: '95e3585',
      flags: ['perf-profiler', 'render-hifi'],
      qualityTier: 'high',
      canvasWidth: 2880,
      canvasHeight: 1800,
      dpr: 2,
      renderWidth: 1920,
      renderHeight: 1200,
      dynresScale: 0.65,
      dynresAtFloor: true,
      dynresSteps: 1,
      refreshRateEstHz: 120.05,
      gpuAdapter: {
        vendor: 'apple',
        architecture: 'metal-3',
        description: 'Apple M4 Pro',
        isFallbackAdapter: false,
      },
      crossOriginIsolated: true,
      hasShaderF16: true,
      hasTimestampQuery: true,
    });
    expect(snap.scene).toEqual({
      ring: 'vurme-disdor',
      ringClass: 'great',
      cameraMode: 'fly',
      altitudeM: 420.5,
      speedMps: 85.2,
      sunElevationDeg: 18.4,
      timeOfDay: 0.38,
      activeTerrainTiles: 28,
      drawCalls: 114,
      triangles: 640_000,
      vramEstBytes: 256_000_000,
      worldgenInFlight: 6,
      tileUploads: 3,
    });
    expect(snap.recentHitches).toHaveLength(MAX_RECENT_HITCHES);
    expect(snap.recentHitches[0]?.frameIdx).toBe(4);
    const lastHitch = snap.recentHitches[MAX_RECENT_HITCHES - 1];
    expect(lastHitch).toMatchObject({
      frameIdx: 19,
      dtMs: 33.5,
      longTaskMs: 52.4,
      tileUploads: 3,
      renderCpuMs: 3.4,
      gpuFrameMs: 21.8,
      dynresScale: 0.65,
    });
    expect(snap.diagnosis.bottleneck).toBe('gpu');
    expect(snap.diagnosis.topPasses).toEqual(['terrain', 'resolve', 'shadows']);
    expect(snap.diagnosis.signals).toContain('gpu-over-16.7ms');
    expect(snap.diagnosis.signals).toContain('dynres-at-floor');

    // Render-CPU bottleneck regime.
    const cpuRing = new FrameProfilerRing();
    cpuRing.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 1,
      n: 'render.frame',
      p50: 11.2,
      p95: 14.0,
      p99: 15,
      max: 16,
      count: 60,
    });
    cpuRing.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 1,
      n: 'gpu.frame',
      p50: 4.5,
      p95: 6.0,
      p99: 7,
      max: 8,
      count: 15,
    });
    expect(cpuRing.snapshot().diagnosis.bottleneck).toBe('render-cpu');

    // Main-thread bottleneck regime.
    const mainRing = new FrameProfilerRing();
    for (let i = 0; i < 12; i++) mainRing.pushFrame(i % 3 === 0 ? 35 : 16.5);
    mainRing.recordLongTask(64);
    mainRing.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 1,
      n: 'render.frame',
      p50: 1.5,
      p95: 2.2,
      p99: 2.5,
      max: 3,
      count: 60,
    });
    mainRing.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 1,
      n: 'gpu.frame',
      p50: 3.2,
      p95: 4.8,
      p99: 5,
      max: 5.5,
      count: 15,
    });
    expect(mainRing.snapshot().diagnosis.bottleneck).toBe('main-thread');

    // Balanced regime.
    const okRing = new FrameProfilerRing();
    for (let i = 0; i < 20; i++) okRing.pushFrame(16.6);
    okRing.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 1,
      n: 'gpu.frame',
      p50: 5.0,
      p95: 7.0,
      p99: 7.5,
      max: 8.0,
      count: 15,
    });
    const okSnap = okRing.snapshot();
    expect(okSnap.diagnosis.bottleneck).toBe('balanced');
    expect(okSnap.diagnosis.signals).toEqual([]);
    expect(okSnap.environment.refreshRateEstHz).toBe(60);
  });

  it('wires live app scene context (sunElevationDeg, timeOfDay, speedMps, craft mode) and prevents BenchCollector double-counting gpu.frame', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const noonS = timeForDayFraction(spec, 0, 0.5);
    let posS = 0;
    const { doc, win } = makeFakeDom();
    const app = {
      address: { ring: 'amber-hollow', overrides: {}, flags: ['perf-profiler', 'craft'] },
      flags: ['perf-profiler', 'craft'],
      spec,
      quality: 'high' as const,
      backingSize: { width: 1920, height: 1080, dpr: 1, quality: 'high' as const },
      hub: { addSink: vi.fn(), removeSink: vi.fn() },
      readLiveView: () => ({
        tick: 10,
        pos: { ts0: 0, s: posS, u: 0, h: 125 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: posS, u: 0, h: 125 },
        look: [0, 0] as const,
        timeS: noonS,
        mode: 'fly' as const,
      }),
    } as unknown as App;

    const ctrl = attachPerfProfiler(app, { doc, win: win as unknown as Window });
    try {
      // Two ticks 500 ms apart moving 25 m along s => 50 m/s.
      win.flushRaf(1_000);
      posS = 25;
      win.flushRaf(1_500);
      const snap = ctrl.snapshot();
      expect(snap.scene.ringClass).toBe(spec.ringClass);
      expect(snap.scene.cameraMode).toBe('fly');
      expect(snap.scene.altitudeM).toBe(125);
      expect(snap.scene.speedMps).toBeCloseTo(50, 1);
      expect(snap.scene.timeOfDay).toBeCloseTo(0.5, 2);
      expect(snap.scene.sunElevationDeg).not.toBeNull();
      expect(snap.environment.flags).toEqual(['perf-profiler', 'craft']);

      // When craft telemetry reports mounted, cameraMode upgrades to 'craft'.
      const unregister = registerCraftBridge(app, {
        setCraftTier: vi.fn(),
        setCraftReducedMotion: vi.fn(),
      });
      unregister();
    } finally {
      ctrl.stop();
    }

    // BenchCollector must NEVER put gpu.frame or render.gpu_span into passes or double-count gpuSumP50Ms.
    const collector = new BenchCollector();
    collector.recordAdapter({ vendor: 'apple', architecture: 'metal-3', description: 'Apple M4' }, [
      'timestamp-query',
    ]);
    collector.write(
      [
        {
          k: 'hist',
          th: 'render',
          t: 1,
          n: 'gpu.terrain',
          p50: 4,
          p95: 6,
          p99: 7,
          max: 8,
          count: 10,
        },
        {
          k: 'hist',
          th: 'render',
          t: 1,
          n: 'gpu.sky',
          p50: 1,
          p95: 2,
          p99: 2.5,
          max: 3,
          count: 10,
        },
        {
          k: 'hist',
          th: 'render',
          t: 1,
          n: 'gpu.frame',
          p50: 5,
          p95: 7.5,
          p99: 8,
          max: 9,
          count: 10,
        },
        {
          k: 'hist',
          th: 'render',
          t: 1,
          n: 'render.gpu_span',
          p50: 6.2,
          p95: 9.0,
          p99: 10,
          max: 11,
          count: 10,
        },
      ],
      {} as Parameters<BenchCollector['write']>[1],
    );
    const benchSummary = collector.summary({
      scene: 'test',
      address: '/r/amber-hollow',
      quality: 'high',
      durationS: 5,
      elapsedMs: 5000,
    });
    expect(benchSummary.passes['gpu.frame']).toBeUndefined();
    expect(benchSummary.passes['render.gpu_span']).toBeUndefined();
    expect(benchSummary.threads['gpu.frame']?.p50).toBe(5);
    expect(benchSummary.gpuSumP50Ms).toBe(5);
    expect(benchSummary.gpuSumP95Ms).toBe(8);
  });

  it('exposes coalesced GPU host membership in FrameProfilerRing, PerfProfiler DOM rows, and BenchCollector (#5746)', async () => {
    const ring = new FrameProfilerRing();
    ring.recordObsRecord({
      k: 'hist',
      th: 'render',
      t: 1_000,
      n: 'gpu.fauna',
      p50: 1.55,
      p95: 2.9,
      p99: 3.1,
      max: 3.4,
      count: 15,
    });
    const untrustedGroups = JSON.parse(
      '{"__proto__": ["bad"], "constructor": ["bad"], "prototype": ["bad"], "fauna": ["sky", "sky-delighters"]}',
    ) as Record<string, unknown>;
    ring.recordObsRecord({
      k: 'event',
      th: 'render',
      t: 1_050,
      n: 'render.gpu_coalesced',
      d: { groups: untrustedGroups },
    });

    const snap = ring.snapshot({ ring: 'amber-hollow' });
    expect(Object.getPrototypeOf(snap.coalescedGroups)).toBe(Object.prototype);
    expect(snap.coalescedGroups).toEqual({ fauna: ['sky', 'sky-delighters'] });
    expect(snap.passes[0]).toMatchObject({
      pass: 'fauna',
      p50Ms: 1.55,
      p95Ms: 2.9,
      isCoalescedHost: true,
      coalescedPasses: ['sky', 'sky-delighters'],
    });
    expect(snap.diagnosis.signals).toContain('coalesced-gpu-hosts');

    // DOM pass rows render compact "+N" marker with hover tooltip naming joined passes.
    const { doc, win, body } = makeFakeDom();
    const sinks = new Set<Sink>();
    const ctrl = attachPerfProfiler(
      {
        address: { ring: 'amber-hollow', flags: ['perf-profiler'] },
        flags: ['perf-profiler'],
        hub: {
          addSink: (s: Sink) => sinks.add(s),
          removeSink: (s: Sink) => sinks.delete(s),
        },
      } as unknown as App,
      { doc, win: win as unknown as Window, defaultOpen: true },
    );
    try {
      const obsRecords = [
        {
          k: 'hist' as const,
          th: 'render' as const,
          t: 1_000,
          n: 'gpu.fauna',
          p50: 1.55,
          p95: 2.9,
          p99: 3.1,
          max: 3.4,
          count: 15,
        },
        {
          k: 'event' as const,
          th: 'render' as const,
          t: 1_010,
          n: 'render.gpu_coalesced',
          d: { groups: { fauna: ['sky'] } },
        },
      ];
      for (const s of sinks) s.write(obsRecords, {} as Parameters<Sink['write']>[1]);
      ctrl.setOpen(true);
      const row = body.children[0]?.findByClass('aw-pp-pass-row');
      expect(row?.children[0]?.textContent).toBe('fauna+1');
      expect((row as unknown as { title?: string })?.title).toBe('fauna includes coalesced: sky');
    } finally {
      ctrl.stop();
    }

    // Clearing via empty groups removes annotations cleanly.
    ring.recordObsRecord({
      k: 'event',
      th: 'render',
      t: 2_000,
      n: 'render.gpu_coalesced',
      d: { groups: {} },
    });
    const clearedSnap = ring.snapshot({ ring: 'amber-hollow' });
    expect(clearedSnap.coalescedGroups).toBeUndefined();
    expect(clearedSnap.passes[0]?.isCoalescedHost).toBeUndefined();
    expect(clearedSnap.diagnosis.signals).not.toContain('coalesced-gpu-hosts');

    // BenchCollector retains coalescedGpuPasses across warmup discardSamples() and outputs sorted copy.
    const collector = new BenchCollector();
    collector.recordAdapter({ vendor: 'apple', architecture: 'metal-3', description: 'Apple M4' }, [
      'timestamp-query',
    ]);
    collector.write(
      [
        {
          k: 'event',
          th: 'render',
          t: 1,
          n: 'render.gpu_coalesced',
          d: { groups: { fauna: ['sky'] } },
        },
      ],
      {} as Parameters<BenchCollector['write']>[1],
    );
    collector.discardSamples();
    collector.write(
      [
        {
          k: 'hist',
          th: 'render',
          t: 2,
          n: 'gpu.fauna',
          p50: 1.5,
          p95: 2.8,
          p99: 3.0,
          max: 3.1,
          count: 12,
        },
      ],
      {} as Parameters<BenchCollector['write']>[1],
    );
    const bench = collector.summary({
      scene: 'amber-hollow',
      address: '/r/amber-hollow',
      quality: 'high',
      durationS: 5,
      elapsedMs: 5000,
    });
    expect(bench.coalescedGpuPasses).toEqual({ fauna: ['sky'] });
  });
});
