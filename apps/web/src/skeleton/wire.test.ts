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
});
