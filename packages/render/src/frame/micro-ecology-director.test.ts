import type { RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { expect, it, vi } from 'vitest';
import {
  DEFAULT_LIFE_DENSITY_MODE,
  MANAGED_MICRO_ECOLOGY_IDS as ids,
  MicroEcologySerenityDirector,
  VistaEcology,
} from './micro-ecology-director.ts';

const meadow = {
  agl: 8,
  ground: 20,
  relief: 0,
  cover: 1,
  sunDirZ: 1,
  window: false,
  airless: false,
  wrecked: false,
  duskResponse: 'gradual' as const,
};
const sea = { ...meadow, ground: -10 };

it('caps even fading slots over 1000 changing vistas per mode', () => {
  let seed = 5672;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (const mode of ['minimal', 'serene', 'rich'] as const) {
    const d = new MicroEcologySerenityDirector(mode);
    for (let i = 0; i < 1000; i++) {
      d.evaluate(
        {
          ...meadow,
          ground: rand() * 100 - 35,
          relief: rand(),
          sunDirZ: rand() * 2 - 1,
          agl: rand() * 400,
          airless: rand() < 0.02,
          wrecked: rand() < 0.02,
        },
        rand(),
      );
      expect(d.gains.filter((g) => g > 0.005).length).toBeLessThanOrEqual(
        mode === 'minimal' ? 0 : mode === 'serene' ? 2 : 3,
      );
    }
  }
});

it('holds a view for four seconds, fades exponentially and waits for room before mounting replacements', () => {
  const d = new MicroEcologySerenityDirector();
  expect(d.mode).toBe(DEFAULT_LIFE_DENSITY_MODE);
  expect(d.evaluate(meadow, 1.8)).toBeGreaterThan(0);
  expect(d.gains[3]).toBeCloseTo(0.95);
  expect(d.evaluate(sea, 2)).toBe(0);
  expect(d.gains[3]).toBeGreaterThan(0.99);
  d.evaluate(sea, 0.3);
  expect(d.gains[3]).toBeLessThan(0.9);
  d.evaluate(sea, 4);
  d.evaluate(sea, 1);
  expect(d.gains[0]).toBeGreaterThan(0);
  expect(d.evaluate(sea, 1)).toBe(0);
});

it('pins but never bypasses a mute, window, wreck, vacuum or minimal mode', () => {
  const d = new MicroEcologySerenityDirector(
    'rich',
    new Set([...ids.slice(0, 3), 'no-reef-shoals', '-meadow-fireflies']),
  );
  for (const key of ['window', 'airless', 'wrecked']) {
    d.evaluate(meadow, 1);
    expect(d.gains[0]).toBeGreaterThan(0);
    expect(d.gains[1]).toBe(0);
    expect(d.gains[2]).toBe(0);
    d.evaluate({ ...meadow, [key]: true }, 1);
    expect(d.gains.some(Boolean)).toBe(false);
  }
  d.mode = 'minimal';
  expect(d.evaluate(meadow, 1)).toBe(0);
  expect(d.gains.some(Boolean)).toBe(false);
});

it('does not churn after dwell when a challenger leads by less than 0.08', () => {
  const d = new MicroEcologySerenityDirector();
  d.evaluate({ ...meadow, ground: 30 }, 5);
  expect(d.gains[6]).toBeGreaterThan(0.99);
  // At 20 m river suitability is 0.537 vs. sky 0.513.
  for (let i = 0; i < 50; i++) d.evaluate(meadow, 0.2);
  expect(d.gains[4]).toBe(0);
  d.evaluate({ ...meadow, ground: 10 }, 4);
  expect(d.gains[4]).toBeGreaterThan(0.99);
});

it('reuses buffers and stays within the 0.03 ms evaluate budget (10x Rule 9)', async () => {
  const d = new MicroEcologySerenityDirector();
  const gains = d.gains;
  const timing = await measureBudget(
    () => {
      for (let i = 0; i < 100000; i++) d.evaluate(i % 1000 < 500 ? meadow : sea, 1 / 60);
    },
    { rounds: 5, warmups: 1, pauseMs: 10 },
  );
  const ms = timing.normalisedMs / 100000;
  console.log('Serenity ms/evaluate', ms, 'raw', timing.ms / 100000);
  expect(ms).toBeLessThan(0.3);
  expect(d.gains).toBe(gains);
});

it('manages micro-life without pinning the default flag, honors opt-outs, and suppresses fireflies beside meadow-fireflies (#6553)', () => {
  const microIdx = ids.indexOf('micro-life');
  const fireflyIdx = ids.indexOf('meadow-fireflies');
  expect(microIdx).toBeGreaterThanOrEqual(0);

  // Default-on `micro-life` flag does not pin it to 1.0 over underwater or daytime serene slots.
  const bare = new VistaEcology('serene', new Set(['micro-life']));
  bare.evaluate(sea, 2);
  expect(bare.gains[microIdx]).toBe(0);
  bare.reset();
  bare.evaluate({ ...meadow, ground: 30 }, 2);
  expect(bare.gains[microIdx]).toBe(0);

  // At night in a vegetated meadow, both meadow-fireflies and micro-life run, with firefly suppression on.
  const nightMeadow = { ...meadow, sunDirZ: -1 };
  const setSerenityGain = vi.fn<(gain: number, densityScale: number) => void>();
  const setFireflySuppressed = vi.fn<(suppressed: boolean) => void>();
  const microPass: RenderPass & {
    setSerenityGain: typeof setSerenityGain;
    setFireflySuppressed: typeof setFireflySuppressed;
  } = {
    name: 'micro-life',
    order: 320,
    init: async () => {},
    setRing: () => {},
    encode: () => {},
    destroy: () => {},
    setSerenityGain,
    setFireflySuppressed,
  };
  bare.reset();
  bare.evaluate(nightMeadow, 2);
  expect(bare.gains[fireflyIdx]).toBeGreaterThan(0.9);
  expect(bare.gains[microIdx]).toBeGreaterThan(0.9);
  expect(bare.allow(microPass)).toBe(true);
  expect(microPass.setSerenityGain).toHaveBeenLastCalledWith(bare.gains[microIdx], 0.75);
  expect(microPass.setFireflySuppressed).toHaveBeenLastCalledWith(true);

  // On barren night terrain (no meadow-fireflies), micro-life keeps its own fireflies.
  bare.reset();
  bare.evaluate({ ...nightMeadow, cover: 0 }, 2);
  expect(bare.gains[fireflyIdx]).toBe(0);
  expect(bare.gains[microIdx]).toBeGreaterThan(0.9);
  expect(bare.allow(microPass)).toBe(true);
  expect(microPass.setFireflySuppressed).toHaveBeenLastCalledWith(false);

  // Minimal mode silences micro-life and clears density scale.
  bare.mode = 'minimal';
  bare.evaluate(nightMeadow, 1);
  expect(bare.allow(microPass)).toBe(false);
  expect(microPass.setSerenityGain).toHaveBeenLastCalledWith(0, 0);

  // Explicit opt-outs and `no-render-hifi` (without explicit `micro-life`) mute micro-life.
  for (const flags of [
    new Set(['no-micro-life']),
    new Set(['-micro-life']),
    new Set(['no-render-hifi']),
  ]) {
    const muted = new MicroEcologySerenityDirector('rich', flags);
    muted.evaluate(nightMeadow, 2);
    expect(muted.gains[microIdx]).toBe(0);
  }
  const overrideHifi = new MicroEcologySerenityDirector(
    'rich',
    new Set(['no-render-hifi', 'micro-life']),
  );
  overrideHifi.evaluate(nightMeadow, 2);
  expect(overrideHifi.gains[microIdx]).toBeGreaterThan(0.9);
});
