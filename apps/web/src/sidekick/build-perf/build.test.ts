import { BUDGET_BUILDING_TICK_MS } from '@arcward/sim';
import { expect, it, vi } from 'vitest';
import { assess, build, layout, p95 } from './build.ts';
import { runBuildBench, sampleWorkers } from './index.ts';

it('gives pending frames a task boundary before each launch and waits for each reply', async () => {
  const events: string[] = [];
  let frames = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    events.push('frame');
    callback(0);
  });
  vi.stubGlobal('scheduler', { yield: async () => events.push('yield') });
  try {
    const dispatch = await sampleWorkers(
      () => frames,
      async () => {
        events.push('launch');
        await Promise.resolve();
        frames += 64;
        events.push('reply');
      },
    );
    expect(events).toEqual(['yield', 'launch', 'reply', 'frame', 'yield', 'launch', 'reply']);
    expect(dispatch).toHaveLength(2);
    expect(dispatch.every(Number.isFinite)).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('defers worker construction to a timer task without the scheduling API', async () => {
  vi.stubGlobal('scheduler', undefined);
  vi.useFakeTimers();
  try {
    const launch = vi.fn(async () => {});
    const sampling = sampleWorkers(() => 65, launch);
    await Promise.resolve();
    expect(launch).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    await sampling;
    expect(launch).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('refuses to start without both flags or with an explicit opt-out', async () => {
  try {
    for (const search of [
      '',
      '?flags=sidekick',
      '?flags=sidekick-build',
      '?flags=sidekick,sidekick-build,no-sidekick',
    ]) {
      vi.stubGlobal('location', { search });
      await expect(runBuildBench()).rejects.toThrow('Open ?flags=sidekick,sidekick-build');
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it('places the entire layout in 64 eight-part sim ticks', () => {
  const result = build(layout());
  expect(result.parts).toBe(512);
  expect(result.ticks).toHaveLength(64);
  expect(() => build({ ...layout(), parts: [] })).toThrow();
});

it('takes nearest-rank p95 and refuses missing or invalid samples', () => {
  expect(p95([50, ...Array<number>(19).fill(16)])).toBe(16);
  expect(() => p95([])).toThrow();
  expect(() => p95([Number.NaN])).toThrow();
});

it('checks both paired frame deltas and the actual sim and validation budgets', () => {
  const ok = { tick: BUDGET_BUILDING_TICK_MS, validation: 1.99, idle: 16, stream: 17, sandbox: 17 };
  expect(assess(ok)).toEqual([]);
  expect(assess({ ...ok, stream: 17.01 })).toEqual(['stream']);
  expect(assess({ ...ok, sandbox: 17.01 })).toEqual(['sandbox']);
  expect(assess({ ...ok, validation: 2, tick: ok.tick + 0.01 })).toEqual(['tick', 'validation']);
});
