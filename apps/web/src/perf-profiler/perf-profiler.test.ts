import type { Sink } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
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
  PERF_HITCH_THRESHOLD_MS,
  PERF_PROFILER_HOTKEY_CODE,
  PERF_RING_CAPACITY,
} from './model.ts';
import {
  attachPerfProfilerColdHotkey,
  isPerfProfilerMounted,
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
      gpu: 'Apple M4 Max',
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

    // Turning Options toggle OFF keeps flag alive while flag is still active, then clearing flag tears down completely.
    setPerfProfilerSource(app, 'option', false);
    expect(isPerfProfilerMounted(app)).toBe(true);
    setPerfProfilerSource(app, 'flag', false);
    expect(isPerfProfilerMounted(app)).toBe(false);
    expect(body.children).toHaveLength(0);
    expect(head.children).toHaveLength(0);

    // 4. Cold Alt+Shift+O lazily loads & opens card; turning Options toggle OFF dismisses session hotkey instance cleanly.
    win.dispatchKey({ code: PERF_PROFILER_HOTKEY_CODE, altKey: true, shiftKey: true });
    await flushMicrotasks();
    expect(bootLoads).toBe(2);
    expect(isPerfProfilerMounted(app)).toBe(true);
    expect(body.children).toHaveLength(1);
    expect(body.children[0]?.findByClass('aw-pp-card')?.hidden).toBe(false);

    setPerfProfilerSource(app, 'option', false);
    expect(isPerfProfilerMounted(app)).toBe(false);
    expect(body.children).toHaveLength(0);
    expect(head.children).toHaveLength(0);

    stopCold();
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
  });
});
