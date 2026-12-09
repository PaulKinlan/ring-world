import type { ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  observeMemory,
  observePageErrors,
  observePerformance,
  reportData,
} from './browser-sources.ts';
import { attachLocal, flushObs, initObs, stopObs } from './recorder.ts';
import { consoleSink } from './sinks/console.ts';
import { userTimingSink } from './sinks/user-timing.ts';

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

  it('guards nullish reportData/toJSON throws, nullish observePageErrors target, consoleSink groupEnd & userTimingSink clamping', () => {
    expect(reportData(null as unknown as Report)).toEqual({});
    expect(
      reportData({
        type: 'deprecation',
        url: 'https://x.test/',
        body: {
          toJSON() {
            throw new Error('toJSON boom');
          },
        },
      } as unknown as Report),
    ).toEqual({});
    expect(() => observePageErrors(null as unknown as EventTarget)()).not.toThrow();

    let groupEnds = 0;
    const throwingConsole = {
      error() {},
      groupCollapsed() {},
      info() {
        throw new Error('info boom');
      },
      debug() {},
      groupEnd() {
        groupEnds++;
      },
    } as unknown as Console;
    const cs = consoleSink('all', throwingConsole);
    expect(() => cs.write([{ k: 'event', n: 'a', th: 'main', t: 1 }], {} as never)).toThrow();
    expect(groupEnds).toBe(1);

    const measured: Array<{ start: number; duration: number }> = [];
    const fakePerf = {
      timeOrigin: 1000,
      measure(_name: string, opts: { start: number; duration: number }) {
        measured.push(opts);
      },
      mark() {},
      clearMeasures() {},
      clearMarks() {},
    } as unknown as Performance;
    const ut = userTimingSink(fakePerf);
    ut.write([{ k: 'span', n: 'neg', th: 'main', t0: 500, d: -5 }], {} as never);
    expect(measured).toMatchObject([{ start: 0, duration: 0 }]);
  });
});
