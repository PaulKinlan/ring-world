import type { Sink } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import perfProfilerFlag, { PERF_PROFILER_FLAG } from '../flags/perf-profiler.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachPerfProfiler, shouldIgnorePerfProfilerHotkey } from './boot.ts';
import {
  buildSparklinePoints,
  FrameProfilerRing,
  formatPerfSnapshotJson,
  PERF_HITCH_THRESHOLD_MS,
  PERF_PROFILER_HOTKEY_CODE,
  PERF_RING_CAPACITY,
} from './model.ts';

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

function makeFakeDom(opts: { clean?: boolean; modal?: boolean } = {}) {
  const head = new FakeEl('head');
  const body = new FakeEl('body');
  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  let rafQueue: Array<(t: number) => void> = [];
  let nextRafId = 1;

  const doc = {
    head,
    body,
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
    querySelector: (sel: string) => {
      if (sel === '.aw-ui.aw-clean') return opts.clean ? ({} as Element) : null;
      if (sel.includes('dialog[open]') || sel.includes('aria-modal')) {
        return opts.modal ? ({} as Element) : null;
      }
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
      const full = {
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        target: null,
        preventDefault,
        ...ev,
      } as unknown as KeyboardEvent;
      for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(full);
      return { preventDefault };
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

  return { doc, win, head, body, winListeners };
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
    const modalDoc = makeFakeDom({ modal: true }).doc;
    const { doc, win, head, body, winListeners } = makeFakeDom();

    // Hotkey guard matrix.
    const validKey = {
      code: PERF_PROFILER_HOTKEY_CODE,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      target: null,
    } as unknown as KeyboardEvent;
    expect(shouldIgnorePerfProfilerHotkey(validKey, doc)).toBe(false);
    expect(shouldIgnorePerfProfilerHotkey({ ...validKey, altKey: false }, doc)).toBe(true);
    expect(shouldIgnorePerfProfilerHotkey({ ...validKey, repeat: true }, doc)).toBe(true);
    expect(shouldIgnorePerfProfilerHotkey({ ...validKey, isComposing: true }, doc)).toBe(true);
    expect(shouldIgnorePerfProfilerHotkey({ ...validKey, keyCode: 229 }, doc)).toBe(true);
    expect(shouldIgnorePerfProfilerHotkey(validKey, cleanDoc)).toBe(true);
    expect(shouldIgnorePerfProfilerHotkey(validKey, modalDoc)).toBe(true);

    // Shadow DOM composedPath(), doc.activeElement, role="textbox"/"searchbox"/"combobox", html.aw-clean, [aria-modal="true"], and throwing DOM hooks (#2555).
    expect(
      shouldIgnorePerfProfilerHotkey(
        {
          ...validKey,
          target: { tagName: 'DIV' },
          composedPath: () => [{ tagName: 'INPUT', type: 'text' }],
        } as unknown as KeyboardEvent,
        doc,
      ),
    ).toBe(true);
    for (const role of ['textbox', 'searchbox', 'combobox']) {
      expect(
        shouldIgnorePerfProfilerHotkey(
          {
            ...validKey,
            target: { tagName: 'DIV', getAttribute: (n: string) => (n === 'role' ? role : null) },
          } as unknown as KeyboardEvent,
          doc,
        ),
      ).toBe(true);
    }
    expect(
      shouldIgnorePerfProfilerHotkey(validKey, {
        ...doc,
        activeElement: { tagName: 'TEXTAREA' },
      } as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnorePerfProfilerHotkey(validKey, {
        ...doc,
        documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      } as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnorePerfProfilerHotkey(validKey, {
        querySelector: (s: string) => (s.includes('aria-modal') ? ({} as Element) : null),
      } as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnorePerfProfilerHotkey(
        {
          ...validKey,
          composedPath: () => {
            throw new Error('detached');
          },
        } as unknown as KeyboardEvent,
        {
          querySelector: () => {
            throw new Error('boom');
          },
          get activeElement() {
            throw new Error('boom');
          },
        } as unknown as Document,
      ),
    ).toBe(false);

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

    // Feed rAF frames + @arcward/obs GPU pass records.
    win.flushRaf(100);
    win.flushRaf(116.5);
    win.flushRaf(140.0); // 23.5 ms hitch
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

    // Escape respects defaultPrevented and does not steal Escape from open modals (#2555).
    const preventedEsc = win.dispatchKey({ code: 'Escape', defaultPrevented: true });
    expect(preventedEsc.preventDefault).not.toHaveBeenCalled();
    expect(card.hidden).toBe(false);

    // Reopen & verify Escape closes card cleanly when no modal / defaultPrevented is active.
    win.dispatchKey({ code: 'Escape' });
    expect(card.hidden).toBe(true);

    // Modal [aria-modal="true"] blocks capture-phase Escape even when card is open.
    let modalActive = false;
    const modalAware = makeFakeDom();
    (modalAware.doc as unknown as { querySelector: (s: string) => Element | null }).querySelector =
      (s: string) => (modalActive && s.includes('aria-modal') ? ({} as Element) : null);
    const modalCtrl = attachPerfProfiler(app, {
      doc: modalAware.doc,
      win: modalAware.win as unknown as Window,
    });
    const modalRoot = modalAware.body.children[0];
    const modalCard = modalRoot?.findByClass('aw-pp-card');
    expect(modalCard).not.toBeNull();
    if (!modalCard) return;
    modalAware.win.dispatchKey({ code: PERF_PROFILER_HOTKEY_CODE, altKey: true, shiftKey: true });
    expect(modalCard.hidden).toBe(false);
    modalActive = true;
    const escUnderModal = modalAware.win.dispatchKey({ code: 'Escape' });
    expect(escUnderModal.preventDefault).not.toHaveBeenCalled();
    expect(modalCard.hidden).toBe(false);
    modalCtrl.stop();

    // stop() removes DOM, <style>, obs sink, window listener, and global helper.
    ctrl.stop();
    expect(sinks.size).toBe(0);
    expect(body.children).toHaveLength(0);
    expect(head.children).toHaveLength(0);
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(g.__arcwardPerfProfiler).toBeUndefined();
  });
});
