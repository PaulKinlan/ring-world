import { formatAddress, parseAddress } from '@arcward/address';
import { describe, expect, it } from 'vitest';
import {
  arrivedWithWindowLook,
  rememberWindowLookArrival,
  wantsWindowLook,
  withWindowLook,
} from './link.ts';

describe('?look=window', () => {
  it('is recognised in a link', () => {
    expect(wantsWindowLook('?look=window')).toBe(true);
    expect(wantsWindowLook('?t=0.4&look=Window&flags=magic-window')).toBe(true);
    expect(wantsWindowLook('?look=120.0,5.0&look=window')).toBe(true);
  });

  it('is not seen in other links', () => {
    expect(wantsWindowLook('')).toBe(false);
    expect(wantsWindowLook(undefined)).toBe(false);
    expect(wantsWindowLook('?look=120.0,5.0')).toBe(false);
    expect(wantsWindowLook('?looks=window')).toBe(false);
    expect(wantsWindowLook('?flags=magic-window')).toBe(false);
  });

  it('is kept out of the saved world address', () => {
    const a = parseAddress('/r/amber-hollow?look=window&t=0.4');
    if ('error' in a) throw new Error(a.error);
    expect(a.look).toBeUndefined();
    const saved = formatAddress(a);
    expect(saved).not.toContain('window');
    expect(saved).toContain('/r/amber-hollow');
    // And a real look direction in the same link is still read.
    const b = parseAddress('/r/amber-hollow?look=120.0,5.0&look=window');
    if ('error' in b) throw new Error(b.error);
    expect(b.look).toEqual([120, 5]);
  });

  it('withWindowLook builds the link to share', () => {
    const out = withWindowLook('https://arcward.app/r/amber-hollow?t=0.4&look=120.0,5.0');
    expect(wantsWindowLook(new URL(out).search)).toBe(true);
    expect(new URL(out).searchParams.getAll('look')).toEqual(['window']);
    expect(new URL(out).searchParams.get('t')).toBe('0.4');
    expect(withWindowLook('/r/amber-hollow', 'https://arcward.app')).toBe(
      'https://arcward.app/r/amber-hollow?look=window',
    );
  });

  it('remembers how the page was arrived at', () => {
    rememberWindowLookArrival(true);
    expect(arrivedWithWindowLook()).toBe(true);
    rememberWindowLookArrival(false);
    expect(arrivedWithWindowLook()).toBe(false);
  });
});
