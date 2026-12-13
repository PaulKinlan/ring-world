import type { ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deleteCrashReportTag,
  initCrashReport,
  observeMemory,
  observePerformance,
  reportData,
  resetCrashReport,
  setCrashReportTag,
} from './browser-sources.ts';
import { attachLocal, flushAll, flushObs, initObs, stopObs } from './recorder.ts';

type PerfCallback = (list: { getEntries(): PerformanceEntry[] }) => void;

afterEach(() => {
  vi.unstubAllGlobals();
  resetCrashReport();
  stopObs();
});

describe('observePerformance loaf events', () => {
  it('records start as epoch ms alongside ms, blockingMs and top scripts', () => {
    const callbacks = new Map<string, PerfCallback>();
    let disconnected = 0;

    class FakePerformanceObserver {
      static readonly supportedEntryTypes = ['long-animation-frame'];
      readonly #cb: PerfCallback;

      constructor(cb: PerfCallback) {
        this.#cb = cb;
      }

      observe(options: PerformanceObserverInit): void {
        if (options.type) callbacks.set(options.type, this.#cb);
      }

      disconnect(): void {
        disconnected++;
      }
    }

    vi.stubGlobal('PerformanceObserver', FakePerformanceObserver);
    initObs({ thread: 'main', dev: false });
    const got: ObsRecord[] = [];
    attachLocal((rs) => got.push(...rs));

    const stop = observePerformance();
    const cb = callbacks.get('long-animation-frame');
    expect(cb).toBeTypeOf('function');

    const startTime = 1234.6;
    const entry = {
      name: 'long-animation-frame',
      entryType: 'long-animation-frame',
      startTime,
      duration: 82.4,
      blockingDuration: 31.7,
      scripts: [
        {
          sourceURL: 'https://arcward.app/assets/main.js?secret=1',
          invoker: 'RAF',
          duration: 60.2,
        },
      ],
      toJSON: () => ({}),
    } as unknown as PerformanceEntry;

    cb?.({ getEntries: () => [entry] });
    flushObs();
    stop();

    expect(disconnected).toBe(1);
    const loaf = got.find((r) => r.k === 'event' && r.n === 'loaf');
    expect(loaf).toBeDefined();
    expect(loaf?.k).toBe('event');
    if (loaf?.k !== 'event') return;
    expect(loaf.d).toEqual({
      start: Math.round(performance.timeOrigin + startTime),
      ms: 82,
      blockingMs: 32,
      scripts: [{ src: '/assets/main.js', invoker: 'RAF', ms: 60 }],
    });
  });

  it('isolates throwing PerformanceObserver.observe calls without leaking prior observers (#1003)', () => {
    let disconnected = 0;
    let created = 0;
    class PartiallyThrowingPO {
      static supportedEntryTypes = ['longtask', 'event', 'resource'];
      observe(init: { type: string }) {
        created++;
        if (init.type === 'event') throw new TypeError('durationThreshold unsupported');
      }
      disconnect() {
        disconnected++;
      }
    }
    (globalThis as { PerformanceObserver?: unknown }).PerformanceObserver = PartiallyThrowingPO;

    let stop: (() => void) | undefined;
    expect(() => {
      stop = observePerformance();
    }).not.toThrow();
    expect(created).toBe(3);
    stop?.();
    // Both non-throwing observers ('longtask' and 'resource') must be registered and disconnected cleanly.
    expect(disconnected).toBe(2);
  });

  it('observeMemory isolates sync throws and ignores late promises resolving after stop() (#1659)', async () => {
    vi.useFakeTimers();
    const savedIso = globalThis.crossOriginIsolated;
    const perf = performance as Performance & {
      measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
    };
    const savedMeasure = perf.measureUserAgentSpecificMemory;
    try {
      Object.defineProperty(globalThis, 'crossOriginIsolated', {
        configurable: true,
        value: true,
      });

      initObs({ thread: 'main', dev: false });
      const got: ObsRecord[] = [];
      attachLocal((rs) => got.push(...rs));

      // 1. Synchronous throw inside setInterval does not escape.
      perf.measureUserAgentSpecificMemory = () => {
        throw new DOMException('blocked', 'SecurityError');
      };
      const stop1 = observeMemory();
      expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
      stop1();

      // 2. Promise resolving after stop() does not record a stale gauge.
      let resolveMem!: (v: { bytes: number }) => void;
      perf.measureUserAgentSpecificMemory = () =>
        new Promise<{ bytes: number }>((res) => {
          resolveMem = res;
        });
      const stop2 = observeMemory();
      vi.advanceTimersByTime(60_000);
      stop2();
      resolveMem({ bytes: 99_999 });
      await Promise.resolve();
      flushObs();
      expect(got.some((r) => r.k === 'count' && r.n === 'mem.ua.bytes')).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'crossOriginIsolated', {
        configurable: true,
        value: savedIso,
      });
      if (savedMeasure === undefined) delete perf.measureUserAgentSpecificMemory;
      else perf.measureUserAgentSpecificMemory = savedMeasure;
      vi.useRealTimers();
    }
  });

  it('filters prototype keys & non-finite numbers in reportData and disconnects sibling observers if one throws', () => {
    const clean = reportData({
      type: 'deprecation',
      url: 'https://arcward.app/assets/x.js',
      body: {
        toJSON: () =>
          Object.assign(Object.create(null), {
            ['__proto__']: 'evil',
            constructor: 'evil',
            id: 'dep-1',
            lineNumber: Number.NaN,
            columnNumber: 12,
            sourceFile: 'https://user:secret@arcward.app/app.js?token=abc',
          }),
      },
    } as unknown as Report);
    expect(Object.hasOwn(clean, '__proto__')).toBe(false);
    expect(Object.hasOwn(clean, 'constructor')).toBe(false);
    expect(clean.lineNumber).toBeUndefined();
    expect(clean).toEqual({
      id: 'dep-1',
      columnNumber: 12,
      sourceFile: '/app.js',
    });

    let disconnected = 0;
    let count = 0;
    class MixedPO {
      static supportedEntryTypes = ['longtask', 'resource'];
      #idx = count++;
      observe() {}
      disconnect() {
        disconnected++;
        if (this.#idx === 0) throw new Error('first disconnect failed');
      }
    }
    vi.stubGlobal('PerformanceObserver', MixedPO);
    const stop = observePerformance();
    expect(() => stop()).not.toThrow();
    expect(disconnected).toBe(2);
  });

  it('guards nullish/NaN loaf scripts, throwing page-error teardown, and non-finite memory gauges', async () => {
    const callbacks = new Map<string, PerfCallback>();
    class FakePO {
      static readonly supportedEntryTypes = ['long-animation-frame'];
      readonly #cb: PerfCallback;
      constructor(cb: PerfCallback) {
        this.#cb = cb;
      }
      observe(options: PerformanceObserverInit): void {
        if (options.type) callbacks.set(options.type, this.#cb);
      }
      disconnect(): void {}
    }
    vi.stubGlobal('PerformanceObserver', FakePO);
    initObs({ thread: 'main', dev: false });
    const got: ObsRecord[] = [];
    attachLocal((rs) => got.push(...rs));

    const stopPerf = observePerformance();
    callbacks.get('long-animation-frame')?.({
      getEntries: () => [
        {
          name: 'long-animation-frame',
          entryType: 'long-animation-frame',
          startTime: 10,
          duration: 50,
          blockingDuration: 20,
          scripts: [
            null,
            { sourceURL: 'https://arcward.app/a.js', invoker: 'A', duration: Number.NaN },
            { sourceURL: 'https://arcward.app/b.js', invoker: 'B', duration: 40 },
          ],
          toJSON: () => ({}),
        } as unknown as PerformanceEntry,
      ],
    });
    flushObs();
    stopPerf();
    const loaf = got.find((r) => r.k === 'event' && r.n === 'loaf');
    expect(loaf?.k).toBe('event');
    if (loaf?.k === 'event') {
      const scripts = loaf.d?.scripts as Array<{ src: string; ms: number }>;
      expect(scripts[0]).toEqual({ src: '/b.js', invoker: 'B', ms: 40 });
    }

    // observePageErrors isolates throwing removeEventListener('error') so capture + unhandledrejection still detach.
    const removed: Array<{ type: string; capture: boolean }> = [];
    const stubTarget = {
      addEventListener() {},
      removeEventListener(
        type: string,
        _fn: EventListenerOrEventListenerObject,
        capture?: boolean,
      ) {
        removed.push({ type, capture: Boolean(capture) });
        if (type === 'error') throw new Error('remove error failed');
      },
    } as unknown as EventTarget;
    const { observePageErrors } = await import('./browser-sources.ts');
    const stopErrs = observePageErrors(stubTarget);
    expect(() => stopErrs()).not.toThrow();
    expect(removed).toEqual([
      { type: 'error', capture: false },
      { type: 'error', capture: true },
      { type: 'unhandledrejection', capture: false },
    ]);
  });

  it('wires capture-phase DOM resource errors in observePageErrors and HTTP >= 400 in single resource PerformanceObserver (#5506)', async () => {
    const listeners: Array<{
      type: string;
      fn: (ev: Event) => void;
      capture: boolean;
    }> = [];
    const removed: Array<{ type: string; fn: unknown; capture: boolean }> = [];
    const target = {
      addEventListener(type: string, fn: (ev: Event) => void, capture?: boolean) {
        listeners.push({ type, fn, capture: Boolean(capture) });
      },
      removeEventListener(type: string, fn: unknown, capture?: boolean) {
        removed.push({ type, fn, capture: Boolean(capture) });
      },
    } as unknown as EventTarget;

    const callbacks = new Map<string, PerfCallback>();
    let resourceObserverCount = 0;
    class SingleResourcePO {
      static readonly supportedEntryTypes = ['resource'];
      readonly #cb: PerfCallback;
      constructor(cb: PerfCallback) {
        this.#cb = cb;
      }
      observe(options: PerformanceObserverInit): void {
        if (options.type === 'resource') resourceObserverCount++;
        if (options.type) callbacks.set(options.type, this.#cb);
      }
      disconnect(): void {}
    }

    vi.stubGlobal('PerformanceObserver', SingleResourcePO);
    vi.stubGlobal('location', { origin: 'https://arcward.app', search: '' });
    initObs({ thread: 'main', dev: false });
    const got: ObsRecord[] = [];
    attachLocal((rs) => got.push(...rs));

    const { observePageErrors } = await import('./browser-sources.ts');
    const stopErrors = observePageErrors(target);
    const stopPerf = observePerformance();

    expect(resourceObserverCount).toBe(1);
    const captureListener = listeners.find((l) => l.type === 'error' && l.capture);
    const bubbleListener = listeners.find((l) => l.type === 'error' && !l.capture);
    expect(captureListener).toBeDefined();
    expect(bubbleListener).toBeDefined();

    // Capture-phase element load failure produces resource.load_error only.
    captureListener?.fn({
      target: { tagName: 'SCRIPT', src: 'https://arcward.app/assets/missing.js?tok=1' },
    } as unknown as Event);

    // Script ErrorEvent at bubble phase fires uncaught error, ignored by capture handler.
    const scriptErrEvent = {
      target: globalThis,
      message: 'boom',
      lineno: 7,
      colno: 3,
      filename: 'https://arcward.app/assets/main.js?tok=2',
      error: new Error('boom'),
    } as unknown as Event;
    captureListener?.fn(scriptErrEvent);
    bubbleListener?.fn(scriptErrEvent);

    // Same-origin HTTP >= 400 flows through the single 'resource' PerformanceObserver while /_/obs stays excluded.
    callbacks.get('resource')?.({
      getEntries: () => [
        {
          name: 'https://arcward.app/api/missing?token=abc',
          entryType: 'resource',
          startTime: 10,
          duration: 33.4,
          transferSize: 0,
          initiatorType: 'fetch',
          responseStatus: 404,
          toJSON: () => ({}),
        } as unknown as PerformanceEntry,
        {
          name: 'https://arcward.app/_/obs',
          entryType: 'resource',
          startTime: 20,
          duration: 15,
          transferSize: 0,
          initiatorType: 'fetch',
          responseStatus: 500,
          toJSON: () => ({}),
        } as unknown as PerformanceEntry,
      ],
    });

    flushObs();
    stopErrors();
    stopPerf();

    expect(removed).toContainEqual({
      type: 'error',
      fn: captureListener?.fn,
      capture: true,
    });
    expect(got.filter((r) => r.k === 'event' && r.n === 'resource.load_error')).toHaveLength(1);
    expect(got.filter((r) => r.k === 'error')).toHaveLength(1);
    const httpErrors = got.filter((r) => r.k === 'event' && r.n === 'resource.http_error');
    expect(httpErrors).toHaveLength(1);
    expect(httpErrors[0]?.k === 'event' ? httpErrors[0].d : undefined).toEqual({
      status: 404,
      path: '/api/missing',
      initiator: 'fetch',
      ms: 33,
    });
  });

  it('captures LoAF styleDuration, forcedStyleDuration, styleAndLayoutStart, histograms, and same-origin script sanitization (#4796)', () => {
    const callbacks = new Map<string, PerfCallback>();
    class FakePO {
      static readonly supportedEntryTypes = ['long-animation-frame'];
      readonly #cb: PerfCallback;
      constructor(cb: PerfCallback) {
        this.#cb = cb;
      }
      observe(options: PerformanceObserverInit): void {
        if (options.type) callbacks.set(options.type, this.#cb);
      }
      disconnect(): void {}
    }

    vi.stubGlobal('PerformanceObserver', FakePO);
    vi.stubGlobal('location', { origin: 'https://arcward.app', search: '' });
    initObs({ thread: 'main', dev: false });
    const got: ObsRecord[] = [];
    attachLocal((rs) => got.push(...rs));

    const stop = observePerformance();
    const cb = callbacks.get('long-animation-frame');

    // Frame 1: explicit Chrome styleDuration + script forcedStyleAndLayoutDuration + cross-origin/extension URLs
    cb?.({
      getEntries: () => [
        {
          name: 'long-animation-frame',
          entryType: 'long-animation-frame',
          startTime: 100,
          duration: 95,
          blockingDuration: 45,
          styleAndLayoutStart: 170,
          styleDuration: 24.6,
          scripts: [
            {
              sourceURL: 'https://arcward.app/assets/hud.js?token=secret#frag',
              invoker: 'IMG#icon.onload',
              invokerType: 'event-listener',
              duration: 52.3,
              forcedStyleAndLayoutDuration: 14.4,
            },
            {
              sourceURL: 'https://third-party.example/tracker.js?user=alice@example.com',
              invoker: 'https://third-party.example/inject.js?secret=1',
              invokerType: 'classic-script',
              duration: 21.1,
              forcedStyleDuration: 5.8,
            },
            {
              sourceURL: 'chrome-extension://abcdef/content.js',
              invoker: 'chrome-extension://abcdef/bg.js',
              duration: 8.4,
            },
          ],
          toJSON: () => ({}),
        } as unknown as PerformanceEntry,
        // Frame 2: derives styleDuration from styleAndLayoutStart when styleDuration is absent
        {
          name: 'long-animation-frame',
          entryType: 'long-animation-frame',
          startTime: 300,
          duration: 70,
          blockingDuration: 20,
          styleAndLayoutStart: 352,
          forcedStyleDuration: 9.2,
          scripts: [],
          toJSON: () => ({}),
        } as unknown as PerformanceEntry,
      ],
    });

    flushAll();
    stop();

    const loafEvents = got.filter((r) => r.k === 'event' && r.n === 'loaf');
    expect(loafEvents).toHaveLength(2);
    const first = loafEvents[0];
    if (first?.k === 'event') {
      expect(first.d).toEqual({
        start: Math.round(performance.timeOrigin + 100),
        ms: 95,
        blockingMs: 45,
        styleAndLayoutStart: 170,
        styleDuration: 25,
        forcedStyleDuration: 20,
        scripts: [
          {
            src: '/assets/hud.js',
            invoker: 'IMG#icon.onload',
            invokerType: 'event-listener',
            ms: 52,
            forcedStyleDuration: 14,
          },
          {
            src: '',
            invoker: '',
            invokerType: 'classic-script',
            ms: 21,
            forcedStyleDuration: 6,
          },
          {
            src: '',
            invoker: '',
            ms: 8,
          },
        ],
      });
    }

    const second = loafEvents[1];
    if (second?.k === 'event') {
      expect(second.d).toEqual({
        start: Math.round(performance.timeOrigin + 300),
        ms: 70,
        blockingMs: 20,
        styleAndLayoutStart: 352,
        styleDuration: 18,
        forcedStyleDuration: 9,
        scripts: [],
      });
    }

    const styleHist = got.find((r) => r.k === 'hist' && r.n === 'main.loaf.style');
    const forcedHist = got.find((r) => r.k === 'hist' && r.n === 'main.loaf.forcedStyle');
    expect(styleHist?.k).toBe('hist');
    expect(forcedHist?.k).toBe('hist');
    if (styleHist?.k === 'hist') expect(styleHist.count).toBe(2);
    if (forcedHist?.k === 'hist') expect(forcedHist.count).toBe(2);
  });
});

describe('window.crashReport diagnostic tags (#4796)', () => {
  it('initializes window.crashReport asynchronously, queues tags until ready, deduplicates, and enforces bounds', async () => {
    let resolveInit!: () => void;
    const initCalls: number[] = [];
    const setCalls: Array<[string, string]> = [];
    const deleteCalls: string[] = [];

    vi.stubGlobal('crashReport', {
      initialize(bytes: number) {
        initCalls.push(bytes);
        return new Promise<void>((res) => {
          resolveInit = res;
        });
      },
      set(k: string, v: string) {
        setCalls.push([k, v]);
      },
      delete(k: string) {
        deleteCalls.push(k);
      },
    });

    const pending = initCrashReport({
      ringClass: 'great',
      habitat: 'open-ring',
      qualityTier: 'high',
      __proto__: 'evil',
      'bad key!': 'ignored',
    });

    // Tags set while initialize() is still pending queue cleanly and do not call .set() early.
    expect(setCrashReportTag('mode', 'fly')).toBe(true);
    expect(setCrashReportTag('gpuVendor', 'apple?secret=1')).toBe(true);
    expect(initCalls).toEqual([1024]);
    expect(setCalls).toEqual([]);

    resolveInit();
    expect(await pending).toBe(true);
    expect(setCalls).toEqual([
      ['ringClass', 'great'],
      ['habitat', 'open-ring'],
      ['qualityTier', 'high'],
      ['mode', 'fly'],
      ['gpuVendor', 'apple?<q>'],
    ]);

    // Unchanged values are deduplicated; changed values update immediately.
    expect(setCrashReportTag('mode', 'fly')).toBe(true);
    expect(setCalls).toHaveLength(5);
    expect(setCrashReportTag('mode', 'walk')).toBe(true);
    expect(setCalls).toHaveLength(6);
    expect(setCalls[5]).toEqual(['mode', 'walk']);

    // Distinct key cap (16) blocks unbounded high-cardinality tag flooding.
    for (let i = 0; i < 25; i++) {
      setCrashReportTag(`tag_${i}`, String(i));
    }
    const distinctKeys = new Set(setCalls.map(([k]) => k));
    expect(distinctKeys.size).toBe(16);

    deleteCrashReportTag('mode');
    expect(deleteCalls).toEqual(['mode']);
  });

  it('suppresses window.crashReport completely on Sec-GPC: 1, ?telemetry=off, opt-out cookie, and explicit opt-out', async () => {
    const initSpy = vi.fn();
    const setSpy = vi.fn();
    vi.stubGlobal('crashReport', { initialize: initSpy, set: setSpy });

    // 1. Sec-GPC: 1 (navigator.globalPrivacyControl === true)
    vi.stubGlobal('navigator', { globalPrivacyControl: true });
    expect(await initCrashReport({ ringClass: 'small' })).toBe(false);
    expect(setCrashReportTag('mode', 'fly')).toBe(false);
    expect(initSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();

    // 2. ?telemetry=off
    resetCrashReport();
    vi.stubGlobal('navigator', { globalPrivacyControl: false });
    vi.stubGlobal('location', { search: '?telemetry=off' });
    expect(await initCrashReport({ ringClass: 'small' })).toBe(false);
    expect(setCrashReportTag('mode', 'fly')).toBe(false);
    expect(initSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();

    // 3. Opt-out cookie
    resetCrashReport();
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('document', { cookie: 'arcward_telemetry=off' });
    expect(await initCrashReport({ ringClass: 'small' })).toBe(false);
    expect(initSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();

    // 4. Explicit telemetry: false override
    resetCrashReport();
    vi.stubGlobal('document', { cookie: '' });
    expect(await initCrashReport({ ringClass: 'small' }, { telemetry: false })).toBe(false);
    expect(setCrashReportTag('mode', 'fly', { telemetry: false })).toBe(false);
    expect(initSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('no-ops cleanly when window.crashReport is unsupported or throws', async () => {
    vi.stubGlobal('crashReport', undefined);
    expect(await initCrashReport({ ringClass: 'small' })).toBe(false);
    expect(setCrashReportTag('mode', 'walk')).toBe(false);

    vi.stubGlobal('crashReport', {
      initialize: () => Promise.reject(new Error('disallowed')),
      set: () => {
        throw new Error('quota exceeded');
      },
    });
    expect(await initCrashReport({ ringClass: 'small' })).toBe(false);
    expect(setCrashReportTag('mode', 'walk')).toBe(false);
  });
});
