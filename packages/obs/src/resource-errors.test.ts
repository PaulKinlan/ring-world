import type { ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachLocal, flushObs, initObs, stopObs } from './recorder.ts';
import {
  createResourceHttpErrorHandler,
  createResourceLoadErrorHandler,
  RESOURCE_ERROR_EVENTS_PER_MIN,
} from './resource-errors.ts';

function startCapture(): ObsRecord[] {
  initObs({ thread: 'main', dev: false });
  const got: ObsRecord[] = [];
  attachLocal((rs) => got.push(...rs));
  return got;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  stopObs();
});

describe('createResourceLoadErrorHandler (#5506)', () => {
  it('captures <script>, <link>, <img>, <audio>, and <video> load failures with scrubbed paths', () => {
    const got = startCapture();
    const handle = createResourceLoadErrorHandler();

    handle({
      target: {
        tagName: 'SCRIPT',
        src: 'https://user:secret@arcward.app/assets/chunk-abc.js?token=xyz#hash',
      },
    } as unknown as Event);
    handle({
      target: {
        tagName: 'LINK',
        href: '/styles/theme.css?session=abc#top',
      },
    } as unknown as Event);
    handle({
      target: {
        tagName: 'img',
        currentSrc: 'https://cdn.example.com/avatars/alice@example.com/photo.png?auth=1',
        src: 'https://cdn.example.com/fallback.png',
      },
    } as unknown as Event);
    handle({
      target: {
        tagName: 'AUDIO',
        getAttribute: (name: string) =>
          name === 'src' ? '//media.example.com/wind.ogg?k=1' : null,
      },
    } as unknown as Event);
    handle({
      target: {
        tagName: 'VIDEO',
        src: 'https://arcward.app/clips/intro.mp4?expires=999',
      },
    } as unknown as Event);

    flushObs();

    const events = got.filter((r) => r.k === 'event' && r.n === 'resource.load_error');
    const count = got.find((r) => r.k === 'count' && r.n === 'resource.load_error');
    expect(events).toHaveLength(5);
    expect(events.map((e) => (e.k === 'event' ? e.d : undefined))).toEqual([
      { tag: 'script', url: '/assets/chunk-abc.js' },
      { tag: 'link', url: '/styles/theme.css' },
      { tag: 'img', url: '/avatars/<email>/photo.png' },
      { tag: 'audio', url: '/wind.ogg' },
      { tag: 'video', url: '/clips/intro.mp4' },
    ]);
    expect(count?.k === 'count' ? count.v : 0).toBe(5);
  });

  it('ignores non-resource elements, empty urls, and ErrorEvent instances without double-counting', () => {
    const got = startCapture();
    const handle = createResourceLoadErrorHandler();

    // Non-resource targets and empty src/href
    handle({ target: { tagName: 'DIV', src: 'https://arcward.app/x.js' } } as unknown as Event);
    handle({ target: { tagName: 'SPAN' } } as unknown as Event);
    handle({ target: { tagName: 'IMG', src: '   ' } } as unknown as Event);
    handle({ target: null } as unknown as Event);

    // Structural ErrorEvent-like event dispatched at globalThis
    handle({
      target: globalThis,
      message: 'Uncaught ReferenceError: x is not defined',
      lineno: 12,
      error: new ReferenceError('x'),
    } as unknown as Event);

    // Real ErrorEvent when supported in runtime
    if (typeof ErrorEvent === 'function') {
      handle(
        new ErrorEvent('error', {
          message: 'Uncaught TypeError',
          filename: 'https://arcward.app/assets/main.js',
          lineno: 42,
        }),
      );
    }

    flushObs();
    expect(got).toHaveLength(0);
  });

  it('deduplicates repeated failures after URL scrubbing and caps distinct bursts at 20/min', () => {
    vi.useFakeTimers();
    const got = startCapture();
    const handle = createResourceLoadErrorHandler();

    // Two different secret tokens on the same underlying script path count only once
    // and must NOT consume quota for subsequent distinct paths.
    handle({
      target: { tagName: 'SCRIPT', src: 'https://arcward.app/assets/a.js?token=one' },
    } as unknown as Event);
    handle({
      target: { tagName: 'SCRIPT', src: 'https://arcward.app/assets/a.js?token=two' },
    } as unknown as Event);

    // 25 more distinct URLs in the same minute -> remaining 19 fit under RESOURCE_ERROR_EVENTS_PER_MIN (20)
    for (let i = 0; i < 25; i++) {
      handle({
        target: { tagName: 'IMG', src: `https://arcward.app/img/p-${i}.png?v=${i}` },
      } as unknown as Event);
    }

    flushObs();
    const firstWindowEvents = got.filter((r) => r.k === 'event' && r.n === 'resource.load_error');
    const firstWindowCount = got
      .filter((r) => r.k === 'count' && r.n === 'resource.load_error')
      .reduce((sum, r) => sum + (r.k === 'count' ? r.v : 0), 0);
    expect(RESOURCE_ERROR_EVENTS_PER_MIN).toBe(20);
    expect(firstWindowEvents).toHaveLength(20);
    expect(firstWindowCount).toBe(20);

    // After 60 seconds, rate limit window resets for new distinct URLs while preserving session dedup.
    vi.advanceTimersByTime(60_000);
    handle({
      target: { tagName: 'SCRIPT', src: 'https://arcward.app/assets/a.js?token=three' },
    } as unknown as Event);
    handle({
      target: { tagName: 'SCRIPT', src: 'https://arcward.app/assets/fresh.js' },
    } as unknown as Event);

    flushObs();
    const allEvents = got.filter((r) => r.k === 'event' && r.n === 'resource.load_error');
    expect(allEvents).toHaveLength(21);
    const last = allEvents.at(-1);
    expect(last?.k === 'event' ? last.d : undefined).toEqual({
      tag: 'script',
      url: '/assets/fresh.js',
    });
  });
});

describe('createResourceHttpErrorHandler (#5506)', () => {
  const origin = () => 'https://arcward.app';

  it('captures same-origin PerformanceResourceTiming responses with status >= 400 and scrubs fields', () => {
    const got = startCapture();
    const handle = createResourceHttpErrorHandler(origin);

    handle({
      name: 'https://arcward.app/api/worlds/alice@example.com?token=secret',
      entryType: 'resource',
      startTime: 10,
      duration: 42.6,
      initiatorType: 'fetch?leak=1&aaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      responseStatus: 404,
      toJSON: () => ({}),
    } as unknown as PerformanceEntry);

    handle({
      name: 'https://arcward.app/assets/chunk.wasm',
      entryType: 'resource',
      startTime: 20,
      duration: 120.2,
      initiatorType: 'other',
      responseStatus: 503,
      toJSON: () => ({}),
    } as unknown as PerformanceEntry);

    flushObs();
    const events = got.filter((r) => r.k === 'event' && r.n === 'resource.http_error');
    const count = got.find((r) => r.k === 'count' && r.n === 'resource.http_error');
    expect(events).toHaveLength(2);
    expect(events[0]?.k === 'event' ? events[0].d : undefined).toEqual({
      status: 404,
      path: '/api/worlds/<email>',
      initiator: 'fetch?<q>',
      ms: 43,
    });
    expect(events[1]?.k === 'event' ? events[1].d : undefined).toEqual({
      status: 503,
      path: '/assets/chunk.wasm',
      initiator: 'other',
      ms: 120,
    });
    expect(count?.k === 'count' ? count.v : 0).toBe(2);

    // Clamps initiator to <= 32 chars cleanly.
    handle({
      name: 'https://arcward.app/assets/long-initiator',
      entryType: 'resource',
      startTime: 0,
      duration: 1,
      initiatorType: 'x'.repeat(64),
      responseStatus: 500,
      toJSON: () => ({}),
    } as unknown as PerformanceEntry);
    flushObs();
    const third = got.filter((r) => r.k === 'event' && r.n === 'resource.http_error')[2];
    expect(third?.k === 'event' ? String(third.d?.initiator).length : 0).toBeLessThanOrEqual(32);
  });

  it('ignores non-error statuses, telemetry loop endpoints, cross-origin, data/blob/extension, and null origins', () => {
    const got = startCapture();
    const handle = createResourceHttpErrorHandler(origin);

    const ignored: Array<Record<string, unknown>> = [
      // Healthy or opaque responses
      { name: 'https://arcward.app/ok.js', duration: 10, responseStatus: 200 },
      { name: 'https://arcward.app/redirect', duration: 10, responseStatus: 304 },
      { name: 'https://arcward.app/opaque', duration: 10, responseStatus: 0 },
      { name: 'https://arcward.app/no-status', duration: 10 },
      { name: 'https://arcward.app/nan-status', duration: 10, responseStatus: Number.NaN },
      // Collector / telemetry feedback loop guards
      { name: 'https://arcward.app/_/obs', duration: 12, responseStatus: 500 },
      { name: 'https://arcward.app/_/obs?v=1', duration: 12, responseStatus: 503 },
      { name: 'https://arcward.app/_/obs/batch', duration: 12, responseStatus: 429 },
      { name: 'https://arcward.app/_/reports', duration: 12, responseStatus: 502 },
      { name: 'https://arcward.app/_/reports/crash', duration: 12, responseStatus: 500 },
      // Cross-origin & non-HTTP schemes
      { name: 'https://cdn.example.com/lib.js', duration: 15, responseStatus: 404 },
      { name: 'data:text/plain,hello', duration: 1, responseStatus: 500 },
      { name: 'blob:https://arcward.app/1234-5678', duration: 1, responseStatus: 404 },
      { name: 'chrome-extension://abcdef/hook.js', duration: 1, responseStatus: 500 },
      { name: '/relative-without-origin.js', duration: 1, responseStatus: 404 },
    ];

    for (const entry of ignored) {
      handle({
        entryType: 'resource',
        initiatorType: 'fetch',
        ...entry,
      } as unknown as PerformanceEntry);
    }

    // Sandboxed / null origin must reject as well
    const nullOriginHandle = createResourceHttpErrorHandler(() => null);
    nullOriginHandle({
      name: 'https://arcward.app/missing.js',
      entryType: 'resource',
      duration: 5,
      initiatorType: 'script',
      responseStatus: 404,
    } as unknown as PerformanceEntry);

    flushObs();
    expect(got).toHaveLength(0);
  });

  it('deduplicates by status + path (allowing distinct statuses) and caps at 20/min', () => {
    vi.useFakeTimers();
    const got = startCapture();
    const handle = createResourceHttpErrorHandler(origin);

    // Same path, different secret query -> deduplicated
    handle({
      name: 'https://arcward.app/api/state?sig=secret1',
      duration: 10,
      initiatorType: 'fetch',
      responseStatus: 404,
    } as unknown as PerformanceEntry);
    handle({
      name: 'https://arcward.app/api/state?sig=secret2',
      duration: 10,
      initiatorType: 'fetch',
      responseStatus: 404,
    } as unknown as PerformanceEntry);
    // Same path, different HTTP status -> distinct error
    handle({
      name: 'https://arcward.app/api/state',
      duration: 10,
      initiatorType: 'fetch',
      responseStatus: 500,
    } as unknown as PerformanceEntry);

    // Burst 25 more distinct routes (first 18 fit inside 20/min window alongside the 2 emitted above)
    for (let i = 0; i < 25; i++) {
      handle({
        name: `https://arcward.app/assets/f-${i}.bin`,
        duration: 5,
        initiatorType: 'fetch',
        responseStatus: 404,
      } as unknown as PerformanceEntry);
    }

    flushObs();
    const firstWindow = got.filter((r) => r.k === 'event' && r.n === 'resource.http_error');
    expect(firstWindow).toHaveLength(20);

    vi.advanceTimersByTime(60_000);
    handle({
      name: 'https://arcward.app/assets/after-window.bin',
      duration: 9,
      initiatorType: 'fetch',
      responseStatus: 502,
    } as unknown as PerformanceEntry);
    flushObs();

    const all = got.filter((r) => r.k === 'event' && r.n === 'resource.http_error');
    expect(all).toHaveLength(21);
  });
});
