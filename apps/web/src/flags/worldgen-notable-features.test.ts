import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import { allFlags } from '../skeleton/flags.ts';
import flag, {
  clampFeatureLabelPos,
  computeBadgeRect,
  OVERLAY_Z_INDEX,
} from './worldgen-notable-features.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('worldgen-notable-features flag', () => {
  it('registers uniquely in allFlags() under ?flags=worldgen-notable-features', () => {
    const flags = allFlags();
    const matches = flags.filter((f) => f.name === 'worldgen-notable-features');
    expect(matches).toHaveLength(1);
    expect(matches[0]?.task).toBe('worldgen-notable-features');
  });

  it('captures host canvas in configure and safely handles missing document in headless Node', () => {
    const o = {
      canvas: {} as HTMLCanvasElement,
      message: {} as HTMLElement,
      location: { pathname: '/', search: '?flags=worldgen-notable-features', hash: '' },
    } as AppOptions;
    flag.configure?.(o);

    const { spec } = ringSpecFromName('flag-test', presets.small);
    const fakeApp = {
      spec: undefined,
    } as unknown as App;
    expect(flag.apply?.(fakeApp)).toBeUndefined();
    expect(spec.ringClass).toBe('small');
  });

  it('clamps feature labels strictly inside viewport margins on all edges', () => {
    expect(clampFeatureLabelPos(1275, 4, 140, 1280, 720)).toEqual([1132, 17]);
    expect(clampFeatureLabelPos(-20, 750, 140, 1280, 720)).toEqual([8, 703]);
    expect(clampFeatureLabelPos(640, 360, 140, 1280, 720)).toEqual([570, 346]);
    // Oversized label anchors safely at the left/top margin without going negative.
    expect(clampFeatureLabelPos(50, 10, 400, 300, 24)).toEqual([8, 17]);
    // Fractional widths still keep lx + boxW <= cssW - 8.
    const [lx] = clampFeatureLabelPos(1279, 200, 139.6, 1280, 720);
    expect(lx + 139.6).toBeLessThanOrEqual(1272);
  });

  it('centers the density badge along the bottom edge below the interactive HUD layer', () => {
    expect(OVERLAY_Z_INDEX).toBeGreaterThanOrEqual(0);
    expect(OVERLAY_Z_INDEX).toBeLessThan(10);
    const [bx, by, bw, bh] = computeBadgeRect(260, 1280, 720);
    expect([bx, by, bw, bh]).toEqual([510, 686, 260, 22]);
    // Narrow viewport clamps badge cleanly to the left margin.
    expect(computeBadgeRect(400, 320, 400)[0]).toBe(8);
  });

  it('keeps label and badge geometry strictly finite on non-finite inputs', () => {
    const [lx, ly] = clampFeatureLabelPos(
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NaN,
      Number.NaN,
      Number.NaN,
    );
    expect(Number.isFinite(lx)).toBe(true);
    expect(Number.isFinite(ly)).toBe(true);

    const [bx, by, bw, bh] = computeBadgeRect(Number.NaN, Number.NaN, Number.NaN);
    expect(Number.isFinite(bx)).toBe(true);
    expect(Number.isFinite(by)).toBe(true);
    expect(Number.isFinite(bw)).toBe(true);
    expect(Number.isFinite(bh)).toBe(true);
  });
});
