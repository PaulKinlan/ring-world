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
});
