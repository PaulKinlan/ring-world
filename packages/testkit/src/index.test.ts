import { describe, expect, it } from 'vitest';
import { browserTest } from './index.ts';

describe('browserTest', () => {
  it('sends isolation headers by default and none when asked not to', () => {
    expect(browserTest().server?.headers).toMatchObject({
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    });
    expect(browserTest({ isolated: false }).server?.headers).toBeUndefined();
  });

  it('gives tests and hooks ten times the usual time limit, in both set-ups', () => {
    for (const config of [browserTest(), browserTest({ isolated: false })]) {
      expect(config.test?.testTimeout).toBe(60_000);
      expect(config.test?.hookTimeout).toBe(60_000);
      // Projects inherit the limits; none of them sets a shorter one.
      for (const project of config.test?.projects ?? []) {
        if (typeof project === 'string' || typeof project === 'function') continue;
        expect((project as { extends?: unknown }).extends).toBe(true);
        expect((project as { test?: { testTimeout?: number } }).test?.testTimeout).toBeUndefined();
      }
    }
  });
});
