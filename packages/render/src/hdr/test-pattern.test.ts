import { describe, expect, it } from 'vitest';
import {
  PATTERN_BANDS,
  PATTERN_PATCH_BOOST,
  PATTERN_PEAK,
  PATTERN_WEDGE_STEPS,
  TEST_PATTERN_WGSL,
  testPatternLinear,
} from './test-pattern.ts';

describe('HDR test pattern', () => {
  it('ramps grey from black to four times white', () => {
    expect(testPatternLinear(0, 0.1)).toEqual([0, 0, 0]);
    expect(testPatternLinear(0.25, 0.1)).toEqual([1, 1, 1]);
    expect(testPatternLinear(1, 0.1)).toEqual([PATTERN_PEAK, PATTERN_PEAK, PATTERN_PEAK]);
    let last = -1;
    for (let u = 0; u <= 1; u += 0.05) {
      const g = testPatternLinear(u, 0.1)[0];
      expect(g).toBeGreaterThan(last);
      last = g;
    }
  });

  it('has colour patches at white and at 2.5 times white', () => {
    expect(testPatternLinear(0.05, 0.35)).toEqual([1, 0, 0]);
    expect(testPatternLinear(0.05, 0.55)).toEqual([PATTERN_PATCH_BOOST, 0, 0]);
    expect(testPatternLinear(0.95, 0.35)).toEqual([1, 0, 1]);
    expect(testPatternLinear(0.75, 0.55)).toEqual([0, 0, PATTERN_PATCH_BOOST]);
  });

  it('steps the wedge from 1 to 4 times white with standard white lines between', () => {
    expect(PATTERN_WEDGE_STEPS).toEqual([1, 1.5, 2, 2.5, 3, 3.5, 4]);
    const n = PATTERN_WEDGE_STEPS.length;
    PATTERN_WEDGE_STEPS.forEach((step, i) => {
      expect(testPatternLinear((i + 0.5) / n, 0.8)[0]).toBe(step);
      // The separator at the left edge of each step.
      expect(testPatternLinear((i + 0.01) / n, 0.8)[0]).toBe(1);
    });
    expect(PATTERN_BANDS.wedge).toBe(1);
  });

  it('carries the encoding and both output paths in its shader', () => {
    expect(TEST_PATTERN_WGSL).toContain('fn hdrEncodeCanvas(');
    expect(TEST_PATTERN_WGSL).toContain('override EXTENDED: bool = false;');
    expect(TEST_PATTERN_WGSL).not.toContain('NaN');
    expect(TEST_PATTERN_WGSL).not.toContain('undefined');
  });
});
