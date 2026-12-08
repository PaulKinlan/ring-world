import { describe, expect, it } from 'vitest';
import { wrapPos } from './pos.ts';

describe('wrapPos', () => {
  const C = 262144;
  it('carries tiles both ways and wraps round the ring', () => {
    expect(wrapPos({ ts0: 0, s: -1, u: 0, h: 0 }, C)).toEqual({ ts0: 4095, s: 63, u: 0, h: 0 });
    expect(wrapPos({ ts0: 4095, s: 65, u: 0, h: 0 }, C)).toEqual({ ts0: 0, s: 1, u: 0, h: 0 });
  });
  it('never leaves s equal to 64 after a tiny negative step', () => {
    const p = wrapPos({ ts0: 0, s: -1e-15, u: 0, h: 0 }, C);
    expect(p.s).toBeGreaterThanOrEqual(0);
    expect(p.s).toBeLessThan(64);
    expect(p.ts0 * 64 + p.s).toBe(0);
  });
});
