import { describe, expect, it } from 'vitest';
import {
  buildCompassTicks,
  COMPASS_PX_PER_DEG,
  COMPASS_VIEW_WIDTH_PX,
  compassSectorLabel,
  compassTapeOffsetPx,
  formatCompassReadout,
  normaliseHeadingDeg,
} from './format.ts';

describe('spinward compass tape math (#301)', () => {
  it('normalises arbitrary and negative headings into [0, 360)', () => {
    expect(normaliseHeadingDeg(0)).toBe(0);
    expect(normaliseHeadingDeg(-90)).toBe(270);
    expect(normaliseHeadingDeg(360)).toBe(0);
    expect(normaliseHeadingDeg(450)).toBe(90);
    expect(normaliseHeadingDeg(Number.NaN)).toBe(0);
  });

  it('formats ring-relative sector names and compact 3-digit heading readouts', () => {
    expect(compassSectorLabel(0)).toBe('Spinward');
    expect(compassSectorLabel(90)).toBe('Rim +u');
    expect(compassSectorLabel(180)).toBe('Anti-spin');
    expect(compassSectorLabel(270)).toBe('Rim -u');
    expect(formatCompassReadout(0)).toBe('000° Spinward');
    expect(formatCompassReadout(359.6)).toBe('000° Spinward');
    expect(formatCompassReadout(90)).toBe('090° Rim +u');
    expect(formatCompassReadout(180)).toBe('180° Anti-spin');
    expect(formatCompassReadout(270)).toBe('270° Rim -u');
  });

  it('builds a seamless two-cycle tick ruler and computes exact center translate offsets', () => {
    const ticks = buildCompassTicks(15);
    expect(ticks[0]?.deg).toBe(-180);
    expect(ticks[ticks.length - 1]?.deg).toBe(540);
    expect(ticks.find((t) => t.deg === 0)).toEqual({ deg: 0, label: 'SPIN', major: true });
    expect(ticks.find((t) => t.deg === 90)).toEqual({ deg: 90, label: '+RIM', major: true });
    expect(ticks.find((t) => t.deg === 180)).toEqual({ deg: 180, label: 'ANTI', major: true });
    expect(ticks.find((t) => t.deg === 270)).toEqual({ deg: 270, label: '-RIM', major: true });

    // Heading 0° places tick deg=0 (x = 180 * pxPerDeg) at viewWidthPx / 2.
    const x0 = 180 * COMPASS_PX_PER_DEG + compassTapeOffsetPx(0);
    expect(x0).toBeCloseTo(COMPASS_VIEW_WIDTH_PX * 0.5, 9);
    // Heading 90° places tick deg=90 (x = 270 * pxPerDeg) at viewWidthPx / 2.
    const x90 = 270 * COMPASS_PX_PER_DEG + compassTapeOffsetPx(90);
    expect(x90).toBeCloseTo(COMPASS_VIEW_WIDTH_PX * 0.5, 9);
  });

  it('guards non-positive or non-finite stepDeg and non-finite tape geometry (#717)', () => {
    expect(buildCompassTicks(0)).toEqual([]);
    expect(buildCompassTicks(-15)).toEqual([]);
    expect(buildCompassTicks(Number.NaN)).toEqual([]);
    expect(buildCompassTicks(Number.POSITIVE_INFINITY)).toEqual([]);
    expect(compassTapeOffsetPx(0, Number.NaN, 0)).toBe(compassTapeOffsetPx(0));
    expect(compassTapeOffsetPx(Number.POSITIVE_INFINITY, -2, Number.NaN)).toBe(
      compassTapeOffsetPx(0),
    );
  });
});
