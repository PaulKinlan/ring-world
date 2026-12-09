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
  it('wraps out-of-range or fractional ts0 even when 0 <= s < 64 (#662)', () => {
    expect(wrapPos({ ts0: -1, s: 10, u: 0, h: 0 }, C)).toEqual({ ts0: 4095, s: 10, u: 0, h: 0 });
    expect(wrapPos({ ts0: 4096, s: 10, u: 0, h: 0 }, C)).toEqual({ ts0: 0, s: 10, u: 0, h: 0 });
    expect(wrapPos({ ts0: 1.5, s: 0, u: 0, h: 0 }, C)).toEqual({ ts0: 1, s: 32, u: 0, h: 0 });
    // Non-finite inputs or invalid circumference leave pos untouched without NaN corruption.
    const bad = { ts0: 2, s: 12, u: 0, h: 0 };
    expect(wrapPos(bad, 0)).toEqual({ ts0: 2, s: 12, u: 0, h: 0 });
    expect(wrapPos(bad, Number.NaN)).toEqual({ ts0: 2, s: 12, u: 0, h: 0 });
  });

  it('guards subnormal tiny circumferenceM and extreme 1e308 ts0/s without throwing or NaN (#1016)', () => {
    const tiny = { ts0: 5, s: 10, u: 0, h: 0 };
    expect(wrapPos(tiny, Number.MIN_VALUE)).toEqual({ ts0: 5, s: 10, u: 0, h: 0 });

    const huge = wrapPos({ ts0: 1e308, s: 1e308, u: 0, h: 0 }, C);
    expect(Number.isFinite(huge.ts0)).toBe(true);
    expect(Number.isFinite(huge.s)).toBe(true);
    expect(huge.ts0).toBeGreaterThanOrEqual(0);
    expect(huge.ts0).toBeLessThan(C / 64);
    expect(huge.s).toBeGreaterThanOrEqual(0);
    expect(huge.s).toBeLessThan(64);
  });
});
