import { describe, expect, it } from 'vitest';
import {
  buildPhoneReport,
  honestFps,
  type IntervalWindow,
  newRunId,
  PHONE_PATH,
  phoneScene,
  shareOver,
  summariseIntervals,
  windowsInRun,
} from './summary.ts';

// Recorded on a desktop run (60 Hz) with one bad stretch while flying.
const SMOOTH: IntervalWindow = { count: 300, p50: 16.7, p95: 17.2, p99: 18.1, max: 19.4 };
const HITCHY: IntervalWindow = { count: 280, p50: 16.8, p95: 33.4, p99: 41.0, max: 66.9 };
const SLOW: IntervalWindow = { count: 150, p50: 33.3, p95: 34.0, p99: 50.0, max: 83.2 };

describe('shareOver', () => {
  it('is exact at the known quantiles', () => {
    expect(shareOver(HITCHY, 16.8)).toBeCloseTo(0.5, 6);
    expect(shareOver(HITCHY, 33.4)).toBeCloseTo(0.05, 6);
    expect(shareOver(HITCHY, 41.0)).toBeCloseTo(0.01, 6);
    expect(shareOver(HITCHY, 66.9)).toBe(0);
  });

  it('is 0 when nothing reaches the threshold and 1 when everything does', () => {
    expect(shareOver(SMOOTH, 20)).toBe(0);
    expect(shareOver(SLOW, 20)).toBe(1);
    expect(shareOver({ count: 0, p50: 0, p95: 0, p99: 0, max: 0 }, 20)).toBe(0);
  });

  it('interpolates between quantiles', () => {
    const s = shareOver(HITCHY, 20);
    expect(s).toBeGreaterThan(0.05);
    expect(s).toBeLessThan(0.5);
  });
});

describe('summariseIntervals', () => {
  it('keeps a slow window from being averaged away', () => {
    const s = summariseIntervals([SMOOTH, HITCHY, SMOOTH]);
    expect(s.frames).toBe(880);
    expect(s.p50).toBe(16.7);
    expect(s.p95).toBe(33.4);
    expect(s.worst).toBe(66.9);
    expect(s.fps).toBe(59.9);
    // Only the hitchy window has frames over 20 ms.
    expect(s.over20).toBeCloseTo((shareOver(HITCHY, 20) * 280) / 880, 3);
  });

  it('reports a 30 fps phone as 30 fps', () => {
    const s = summariseIntervals([SLOW, SLOW, SMOOTH]);
    expect(s.p50).toBe(33.3);
    expect(s.fps).toBe(30);
    expect(s.over20).toBeCloseTo(300 / 600, 3);
  });

  it('says nothing was measured when there are no frames', () => {
    expect(summariseIntervals([])).toEqual({
      frames: 0,
      p50: 0,
      p95: 0,
      worst: 0,
      over20: 0,
      fps: 0,
    });
  });
});

describe('phone scene', () => {
  it('walks, looks up at the arch, flies up and comes back down in 30 s', () => {
    const s = phoneScene('/r/amber-hollow?class=small&t=0.5', 'high');
    expect(s.durationS).toBe(30);
    expect(s.keyframes.at(-1)?.atS).toBe(30);
    expect(Math.max(...PHONE_PATH.map((k) => k.look[1]))).toBeGreaterThan(0.8);
    expect(Math.max(...PHONE_PATH.map((k) => k.pos.h))).toBeGreaterThan(100);
    expect(PHONE_PATH[0]?.pos.h).toBe(PHONE_PATH.at(-1)?.pos.h);
  });

  it('scales the path to a shorter run', () => {
    const s = phoneScene('/r/x', 'low', 3);
    expect(s.keyframes.at(-1)?.atS).toBe(3);
    expect(s.quality).toBe('low');
  });
});

describe('the bench.phone event', () => {
  it('carries the report and nothing that names the device beyond the adapter', () => {
    const r = buildPhoneReport({
      run: 'abc234',
      scene: phoneScene('/r/amber-hollow?class=small&t=0.5', 'high'),
      windows: [SMOOTH, HITCHY],
      measuredS: 29.04,
      firstFrameMs: 812.345,
      canvas: { width: 1560, height: 720, cssWidth: 780, cssHeight: 360, dpr: 2, rawDpr: 3 },
      adapter: { vendor: 'qualcomm', architecture: 'adreno-7xx', description: '' },
      features: ['texture-compression-astc', 'float32-filterable'],
      grants: { fullscreen: 'granted', wakeLock: 'granted', orientationLock: 'denied' },
      errors: [],
    });
    expect(r).toMatchObject({
      v: 1,
      run: 'abc234',
      scene: 'phone-walk',
      quality: 'high',
      durationS: 30,
      frames: 580,
      p50: 16.7,
      worst: 66.9,
      firstFrameMs: 812.3,
      measuredS: 29,
      avgFps: 20,
      timestamps: false,
      address: '/r/amber-hollow?class=small&t=0.5',
      fullscreen: 'granted',
      orientationLock: 'denied',
      features: ['float32-filterable', 'texture-compression-astc'],
    });
    expect(Object.keys(r).sort()).toEqual(
      [
        'address',
        'adapter',
        'avgFps',
        'measuredS',
        'canvas',
        'durationS',
        'errors',
        'features',
        'firstFrameMs',
        'fps',
        'frames',
        'fullscreen',
        'orientationLock',
        'over20',
        'p50',
        'p95',
        'quality',
        'run',
        'scene',
        'timestamps',
        'v',
        'wakeLock',
        'worst',
      ].sort(),
    );
    // The collector keeps 4 KB of event data.
    expect(JSON.stringify(r).length).toBeLessThan(4096);
  });

  it('scrubs the link as the hub scrubs the telemetry address', () => {
    const r = buildPhoneReport({
      run: 'x',
      scene: phoneScene('/r/a@b.com?class=small&token=secret', 'high'),
      windows: [],
      measuredS: 0,
      firstFrameMs: null,
      canvas: { width: 1, height: 1, cssWidth: 1, cssHeight: 1, dpr: 1, rawDpr: 1 },
      adapter: { vendor: '', architecture: '', description: '' },
      features: [],
      grants: {
        fullscreen: 'unsupported',
        wakeLock: 'unsupported',
        orientationLock: 'unsupported',
      },
      errors: [],
    });
    expect(r.address).not.toMatch(/secret|a@b\.com/);
  });

  it('keeps long error lists inside the collector limit', () => {
    const r = buildPhoneReport({
      run: 'x',
      scene: phoneScene('/r/x', 'high'),
      windows: [],
      measuredS: 0,
      firstFrameMs: null,
      canvas: { width: 1, height: 1, cssWidth: 1, cssHeight: 1, dpr: 1, rawDpr: 1 },
      adapter: { vendor: '', architecture: '', description: '' },
      features: [],
      grants: {
        fullscreen: 'unsupported',
        wakeLock: 'unsupported',
        orientationLock: 'unsupported',
      },
      errors: Array.from({ length: 50 }, () => 'e'.repeat(1000)),
    });
    expect(r.errors).toHaveLength(5);
    expect(JSON.stringify(r).length).toBeLessThan(4096);
  });
});

describe('windowsInRun', () => {
  it('leaves out the window open when the run started, and adds up the time covered', () => {
    const start = 1_000_000;
    const r = windowsInRun(
      [
        { ...HITCHY, t0: start - 3000, t: start + 2000 },
        { ...SMOOTH, t0: start + 2000, t: start + 7000 },
        { ...SMOOTH, t0: start + 7000, t: start + 9500 },
        { ...SMOOTH },
      ],
      start,
    );
    expect(r.windows).toHaveLength(2);
    expect(r.measuredS).toBe(7.5);
  });

  it('drops non-finite or backward-clock windows and guards non-finite phoneScene/summariseIntervals', () => {
    const start = 1_000_000;
    const filtered = windowsInRun(
      [
        { ...SMOOTH, t0: Number.NaN, t: start + 2000 },
        { ...SMOOTH, t0: start + 5000, t: start + 1000 },
        { ...SMOOTH, t0: start + 1000, t: start + 6000 },
      ],
      start,
    );
    expect(filtered.windows).toHaveLength(1);
    expect(filtered.measuredS).toBe(5);
    expect(windowsInRun([{ ...SMOOTH, t0: start, t: start + 5000 }], Number.NaN).measuredS).toBe(0);

    expect(shareOver({ count: 10, p50: Number.NaN, p95: 20, p99: 25, max: 30 }, 20)).toBe(0);
    expect(
      summariseIntervals([
        { count: Number.POSITIVE_INFINITY, p50: Number.NaN, p95: 20, p99: 25, max: 30 },
        SMOOTH,
      ]),
    ).toEqual(summariseIntervals([SMOOTH]));

    const badScene = phoneScene('/r/x', 'high', Number.NaN);
    expect(badScene.durationS).toBe(30);
    expect(badScene.keyframes.every((k) => Number.isFinite(k.atS))).toBe(true);
  });
});

describe('honestFps', () => {
  it('does not let a few quick frames hide a slow run, and guards non-finite values', () => {
    expect(honestFps({ fps: 60, avgFps: 0.2 })).toBe(0.2);
    expect(honestFps({ fps: 59.9, avgFps: 60.1 })).toBe(59.9);
    expect(honestFps({ fps: Number.NaN, avgFps: 60 })).toBe(0);
    expect(honestFps({ fps: 60, avgFps: Number.NEGATIVE_INFINITY })).toBe(0);
  });
});

describe('newRunId', () => {
  it('is six readable characters', () => {
    expect(newRunId(() => new Uint8Array([0, 1, 2, 3, 30, 31]))).toBe('2345z2');
    expect(newRunId()).toMatch(/^[2-9a-hjkmnp-z]{6}$/);
  });
});

describe('defensive summary guards', () => {
  it('handles nullish windows/objects and non-finite report inputs cleanly', () => {
    expect(shareOver(null as unknown as IntervalWindow, 20)).toBe(0);
    expect(windowsInRun(null as unknown as IntervalWindow[], 0)).toEqual({
      windows: [],
      measuredS: 0,
    });
    expect(summariseIntervals(null as unknown as IntervalWindow[]).frames).toBe(0);
    expect(honestFps(null as unknown as { fps: number; avgFps: number })).toBe(0);

    const r = buildPhoneReport({
      run: 'abc',
      scene: phoneScene('/r/x', 'high'),
      windows: [null as unknown as IntervalWindow],
      measuredS: Number.NaN,
      firstFrameMs: Number.POSITIVE_INFINITY,
      canvas: {
        width: 1,
        height: 1,
        cssWidth: 1,
        cssHeight: 1,
        dpr: Number.NaN,
        rawDpr: Number.NaN,
      },
      adapter: null as unknown as { vendor: string; architecture: string; description: string },
      features: null as unknown as string[],
      grants: {
        fullscreen: 'unsupported',
        wakeLock: 'unsupported',
        orientationLock: 'unsupported',
      },
      errors: null as unknown as string[],
    });
    expect(r.measuredS).toBe(0);
    expect(r.firstFrameMs).toBeNull();
    expect(r.canvas.dpr).toBe(1);
    expect(r.features).toEqual([]);
    expect(r.errors).toEqual([]);
  });
});
