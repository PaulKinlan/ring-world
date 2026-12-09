import type { ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { observePerformance } from './browser-sources.ts';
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
});
