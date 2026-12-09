import { describe, expect, it } from 'vitest';
import {
  formatScrimAlpha,
  parseDatasetLuminance,
  SCRIM_ALPHA_DEFAULT,
  SCRIM_ALPHA_MAX,
  SCRIM_ALPHA_MIN,
  scrimAlphaForLuminance,
} from './scrim.ts';

describe('scrim luminance mapping (#166)', () => {
  it('falls back to SCRIM_ALPHA_DEFAULT for undefined or non-finite values', () => {
    expect(scrimAlphaForLuminance()).toBe(SCRIM_ALPHA_DEFAULT);
    expect(scrimAlphaForLuminance(Number.NaN)).toBe(SCRIM_ALPHA_DEFAULT);
    expect(scrimAlphaForLuminance(Number.POSITIVE_INFINITY)).toBe(SCRIM_ALPHA_DEFAULT);
    expect(scrimAlphaForLuminance(Number.NEGATIVE_INFINITY)).toBe(SCRIM_ALPHA_DEFAULT);
    expect(formatScrimAlpha(undefined)).toBe('0.78');
  });

  it('clamps luminance to [0, 1] and quantizes to 0.01 steps inside [0.76, 0.88]', () => {
    expect(scrimAlphaForLuminance(-0.5)).toBe(SCRIM_ALPHA_MIN);
    expect(scrimAlphaForLuminance(0)).toBe(SCRIM_ALPHA_MIN);
    expect(scrimAlphaForLuminance(0.5)).toBe(0.82);
    expect(scrimAlphaForLuminance(1)).toBe(SCRIM_ALPHA_MAX);
    expect(scrimAlphaForLuminance(2)).toBe(SCRIM_ALPHA_MAX);
    expect(formatScrimAlpha(0)).toBe('0.76');
    expect(formatScrimAlpha(1)).toBe('0.88');
    expect(scrimAlphaForLuminance(0.01)).toBe(0.76);
  });

  it('parses optional dataset luminance strings safely', () => {
    expect(parseDatasetLuminance(undefined)).toBeUndefined();
    expect(parseDatasetLuminance(null as unknown as string)).toBeUndefined();
    expect(parseDatasetLuminance(123 as unknown as string)).toBeUndefined();
    expect(parseDatasetLuminance('')).toBeUndefined();
    expect(parseDatasetLuminance('NaN')).toBeUndefined();
    expect(parseDatasetLuminance('Infinity')).toBeUndefined();
    expect(parseDatasetLuminance('0.65')).toBe(0.65);
    expect(Object.is(parseDatasetLuminance('-0'), 0)).toBe(true);
    expect(scrimAlphaForLuminance('0.5' as unknown as number)).toBe(SCRIM_ALPHA_DEFAULT);
    expect(scrimAlphaForLuminance(-0)).toBe(SCRIM_ALPHA_MIN);
  });
});
