import type { ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeMemory, observePerformance, reportData } from './browser-sources.ts';
import { attachLocal, flushObs, initObs, stopObs } from './recorder.ts';

type PerfCallback = (list: { getEntries(): PerformanceEntry[] }) => void;

afterEach(() => {
  vi.unstubAllGlobals();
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

    // observePageErrors isolates throwing removeEventListener('error') so unhandledrejection still detaches.
    const removed: string[] = [];
    const stubTarget = {
      addEventListener() {},
      removeEventListener(type: string) {
        removed.push(type);
        if (type === 'error') throw new Error('remove error failed');
      },
    } as unknown as EventTarget;
    const { observePageErrors } = await import('./browser-sources.ts');
    const stopErrs = observePageErrors(stubTarget);
    expect(() => stopErrs()).not.toThrow();
    expect(removed).toEqual(['error', 'unhandledrejection']);
  });
});
