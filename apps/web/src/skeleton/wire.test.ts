// Unit tests for default M1.5 visual stack resolution & `render-hifi` umbrella preset
// (decision 2026-12-08-default-m15-visual-stack).
import { parseFlags } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { AppOptions } from '../app.ts';
import atmoHifiFlag from '../flags/atmo-hifi.ts';
import renderHifiFlag from '../flags/render-hifi.ts';
import {
  isFlagDisabled,
  M15_HIFI_VISUAL_FLAGS,
  resolveSkeletonDefaultFlags,
  SKELETON_DEFAULT_FLAGS,
  statusText,
  viewSpeedMps,
} from './wire.ts';

describe('default M1.5 visual stack & render-hifi umbrella', () => {
  it('enables all 16 M1.5 visual flags by default alongside render-terrain and UI/mobile defaults', () => {
    const defaults = resolveSkeletonDefaultFlags(parseFlags(''));
    for (const f of M15_HIFI_VISUAL_FLAGS) {
      expect(defaults).toContain(f);
      expect(SKELETON_DEFAULT_FLAGS).toContain(f);
    }
    expect(defaults).toContain('render-terrain');
    expect(defaults).toContain('ui-onboarding-and-privacy');
    // atmo-hifi strips legacy M1 sky & atmosphere when active so they never double-render.
    const opts = { workerFlags: [...defaults] } as unknown as AppOptions;
    atmoHifiFlag.configure?.(opts);
    expect(opts.workerFlags).toContain('atmo-hifi');
    expect(opts.workerFlags).not.toContain('render-sky');
    expect(opts.workerFlags).not.toContain('render-atmosphere');
  });

  it('disables the entire M1.5 bundle with no-render-hifi or -render-hifi and restores M1 sky/atmo', () => {
    for (const search of ['?flags=no-render-hifi', '?flags=-render-hifi']) {
      const defaults = resolveSkeletonDefaultFlags(parseFlags(search));
      for (const f of M15_HIFI_VISUAL_FLAGS) {
        expect(defaults).not.toContain(f);
      }
      expect(defaults).toContain('render-sky');
      expect(defaults).toContain('render-atmosphere');
      expect(defaults).toContain('render-terrain');
      expect(defaults).toContain('ui-onboarding-and-privacy');
    }
  });

  it('expands ?flags=render-hifi as a true umbrella preset while honoring individual opt-outs', () => {
    const full = resolveSkeletonDefaultFlags(parseFlags('?flags=render-hifi'));
    for (const f of M15_HIFI_VISUAL_FLAGS) {
      expect(full).toContain(f);
    }
    const partial = resolveSkeletonDefaultFlags(
      parseFlags('?flags=render-hifi,no-render-clouds,-taa'),
    );
    expect(partial).not.toContain('render-clouds');
    expect(partial).not.toContain('taa');
    expect(partial).toContain('render-hifi');
    expect(partial).toContain('atmo-hifi');
    expect(partial).toContain('render-water');
    expect(partial).toContain('render-trees');
    expect(partial).toContain('render-ground-cover');
  });

  it('supports individual no-<flag> and -<flag> opt-outs and restores M1 sky/atmo on no-atmo-hifi', () => {
    expect(isFlagDisabled(parseFlags('?flags=no-render-clouds'), 'render-clouds')).toBe(true);
    expect(isFlagDisabled(parseFlags('?flags=-render-clouds'), 'render-clouds')).toBe(true);
    expect(isFlagDisabled(parseFlags('?flags=render-clouds'), 'render-clouds')).toBe(false);

    const noAtmoHifi = resolveSkeletonDefaultFlags(parseFlags('?flags=no-atmo-hifi'));
    expect(noAtmoHifi).not.toContain('atmo-hifi');
    expect(noAtmoHifi).toContain('render-sky');
    expect(noAtmoHifi).toContain('render-atmosphere');
    expect(noAtmoHifi).toContain('render-water');
    expect(noAtmoHifi).toContain('render-trees');

    const minusClouds = resolveSkeletonDefaultFlags(parseFlags('?flags=-render-clouds'));
    expect(minusClouds).not.toContain('render-clouds');
    expect(minusClouds).toContain('render-water');
    expect(minusClouds).toContain('atmo-hifi');
  });

  it('registers render-hifi flag metadata cleanly', () => {
    expect(renderHifiFlag.name).toBe('render-hifi');
    expect(renderHifiFlag.task).toBe('render-hifi-integration');
    expect(renderHifiFlag.turnsOn.length).toBeGreaterThan(0);
  });

  it('guards non-finite inputs, subnormal dtMs overflow, and extreme ts0 in statusText() and viewSpeedMps()', () => {
    expect(statusText('fly', Number.NaN, Number.POSITIVE_INFINITY, 'kalo')).toBe(
      'Flying 0 m/s · height 0.0 m · kalo · scroll changes speed, F walks',
    );
    expect(statusText('fly', -50, 12.34, 'kalo')).toBe(
      'Flying 0 m/s · height 12.3 m · kalo · scroll changes speed, F walks',
    );
    expect(statusText('walk', 0, 0, null as unknown as string)).toBe('Walking ·  · F flies');

    // Normal motion and wrap around circumference.
    const p0 = { ts0: 0, s: 10, u: 0, h: 0 };
    const p1 = { ts0: 0, s: 60, u: 0, h: 0 };
    expect(viewSpeedMps({ pos: p0, t: 1000 }, { pos: p1, t: 1500 }, 65536)).toBeCloseTo(100, 6);

    // Subnormal dtMs must not overflow (d / dtMs) * 1000 to Infinity.
    expect(viewSpeedMps({ pos: p0, t: 0 }, { pos: p1, t: 1e-308 }, 65536)).toBe(0);

    // Extreme finite ts0 = 1e308 with same ts0 (unwrapped) or wrapped circumference stays finite.
    expect(
      viewSpeedMps(
        { pos: { ts0: 1e308, s: 10, u: 0, h: 0 }, t: 0 },
        { pos: { ts0: 1e308, s: 35, u: 0, h: 0 }, t: 500 },
      ),
    ).toBeCloseTo(50, 6);
    const wrappedExtreme = viewSpeedMps(
      { pos: { ts0: 1e308, s: 10, u: 0, h: 0 }, t: 0 },
      { pos: { ts0: 1e308, s: 35, u: 0, h: 0 }, t: 500 },
      65536,
    );
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(wrappedExtreme).toBeCloseTo(50, 6);

    // Nullish / non-finite pos or t returns 0 cleanly.
    expect(
      viewSpeedMps(null as unknown as { pos: typeof p0; t: number }, { pos: p1, t: 1000 }, 65536),
    ).toBe(0);
    expect(
      viewSpeedMps(
        { pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 }, t: 0 },
        { pos: p1, t: 1000 },
        65536,
      ),
    ).toBe(0);

    // Non-quantised circumference must not throw RangeError from deltaPosS inside viewSpeedMps.
    expect(viewSpeedMps({ pos: p0, t: 1000 }, { pos: p1, t: 1500 }, 1000)).toBeCloseTo(100, 6);
    expect(isFlagDisabled(null as unknown as ReadonlySet<string>, 'render-clouds')).toBe(false);
    expect(
      resolveSkeletonDefaultFlags(null as unknown as ReadonlySet<string>).length,
    ).toBeGreaterThan(0);

    // Extreme near-MAX_VALUE circumference + ts0/s wrap stays finite (no Float64 sum overflow).
    const nearMaxSpeed = viewSpeedMps(
      { pos: { ts0: 1e306, s: 9e307, u: 0, h: 0 }, t: 0 },
      { pos: { ts0: 1e306, s: 9e307, u: 0, h: 50 }, t: 500 },
      1e308,
    );
    expect(Number.isFinite(nearMaxSpeed)).toBe(true);
    expect(nearMaxSpeed).toBeCloseTo(100, 6);

    // Negative zero height normalizes cleanly to 0.0 m and array pos degrades cleanly to 0.
    expect(statusText('fly', 0, -0, 'kalo')).toBe(
      'Flying 0 m/s · height 0.0 m · kalo · scroll changes speed, F walks',
    );
    expect(
      viewSpeedMps({ pos: [] as unknown as typeof p0, t: 0 }, { pos: p1, t: 1000 }, 65536),
    ).toBe(0);
  });
});
