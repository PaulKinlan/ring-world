import { describe, expect, it } from 'vitest';
import {
  buildGpuBudgetRows,
  formatDistanceM,
  formatProbeReadout,
} from '../integration/shader-debug-overlay.ts';
import { allFlags } from '../skeleton/flags.ts';

describe('shader-debug flag & formatting helpers', () => {
  it('registers uniquely in allFlags() under ?flags=shader-debug', () => {
    const flags = allFlags();
    const matches = flags.filter((f) => f.name === 'shader-debug');
    expect(matches).toHaveLength(1);
    expect(matches[0]?.task).toBe('shader-debug');
  });

  it('formats distances and pixel probe readouts cleanly for sky and terrain hits', () => {
    expect(formatDistanceM(Number.POSITIVE_INFINITY)).toBe('sky (inf)');
    expect(formatDistanceM(4.25)).toBe('4.25 m');
    expect(formatDistanceM(142.34)).toBe('142.3 m');
    expect(formatDistanceM(1850)).toBe('1.85 km');

    expect(
      formatProbeReadout({
        normX: 0.5,
        normY: 0.25,
        depth: 0,
        distanceM: Number.POSITIVE_INFINITY,
        worldPos: null,
        normal: null,
      }),
    ).toEqual({
      pixel: '0.500, 0.250',
      depth: '0.000000 (sky)',
      distance: 'sky (inf)',
      worldPos: '—',
      normal: '—',
    });

    expect(
      formatProbeReadout({
        normX: 0.5,
        normY: 0.8,
        depth: 0.004,
        distanceM: 12.5,
        worldPos: [10, 5, -5],
        normal: [0, 0, 1],
      }),
    ).toEqual({
      pixel: '0.500, 0.800',
      depth: '0.004000',
      distance: '12.5 m',
      worldPos: '(10.00, 5.00, -5.00) m',
      normal: '(0.000, 0.000, 1.000)',
    });

    expect(
      formatProbeReadout({
        normX: Number.NaN,
        normY: Number.POSITIVE_INFINITY,
        depth: 0.01,
        distanceM: Number.NaN,
        worldPos: [Number.NaN, 1, 2],
        normal: [0, Number.POSITIVE_INFINITY, 1],
      }),
    ).toEqual({
      pixel: '—, —',
      depth: '0.010000',
      distance: 'sky (inf)',
      worldPos: '—',
      normal: 'degenerate',
    });
  });

  it('orders core GPU passes and classifies ok/warn/over budget rows', () => {
    const map = new Map([
      ['shader-debug', { p50: 0.1, p95: 0.15 }],
      ['sky', { p50: 0.5, p95: 0.8 }],
      ['terrain', { p50: 2.0, p95: 8.5 }],
      ['tonemap', { p50: 3.0, p95: 10.5 }],
    ]);
    const rows = buildGpuBudgetRows(map, 10);
    expect(rows.map((r) => [r.pass, r.status])).toEqual([
      ['sky', 'ok'],
      ['terrain', 'warn'],
      ['atmosphere', 'pending'],
      ['tonemap', 'over'],
      ['shader-debug', 'ok'],
    ]);
  });
});
