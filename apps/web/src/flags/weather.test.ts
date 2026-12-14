import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import weatherFlag, { WEATHER_FLAG } from './weather.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeApp(spec = ringSpecFromName('amber-arc').spec): App {
  return {
    spec,
    flags: [WEATHER_FLAG],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
    }),
  } as unknown as App;
}

describe('flags/weather (#1369)', () => {
  it('registers the canonical weather feature flag metadata', () => {
    expect(weatherFlag.name).toBe('weather');
    expect(weatherFlag.task).toBe('worldgen-weather');
    expect(weatherFlag.turnsOn).toMatch(/weather/i);
  });

  it('is a no-op when app.spec is missing', () => {
    const cleanup = weatherFlag.apply?.({ spec: undefined } as unknown as App);
    expect(cleanup).toBeUndefined();
  });

  it('lazy-loads boot controller and stops cleanly on immediate or deferred teardown', async () => {
    const cleanupImmediate = weatherFlag.apply?.(fakeApp());
    expect(typeof cleanupImmediate).toBe('function');
    cleanupImmediate?.();

    const cleanup = weatherFlag.apply?.(fakeApp());
    expect(typeof cleanup).toBe('function');
    await import('../weather/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    cleanup?.();
    cleanup?.();
  });

  it('transfers a dedicated weather MessagePort to the render worker in configure(boot)', () => {
    const sent: Array<{ msg: unknown; transfer: unknown }> = [];
    const boot: { workers: (kind: string, index: number) => Worker } = {
      workers: () =>
        ({
          postMessage(msg: unknown, transfer?: unknown) {
            sent.push({ msg, transfer });
          },
        }) as unknown as Worker,
    };
    const cleanup = configureDeclarativeBoot(weatherFlag, boot as unknown as AppOptions);
    expect(typeof cleanup).toBe('function');

    boot.workers('sim', 0);
    expect(sent).toHaveLength(0);

    boot.workers('render', 0);
    expect(sent).toHaveLength(1);
    const first = sent[0]?.msg as { __arcwardWeatherPort?: unknown; port?: unknown };
    expect(first?.__arcwardWeatherPort).toBe(true);
    expect(first?.port).toBeDefined();

    cleanup?.();
    const applyCleanup = weatherFlag.apply?.({ spec: undefined } as unknown as App);
    expect(applyCleanup).toBeUndefined();
  });
});
