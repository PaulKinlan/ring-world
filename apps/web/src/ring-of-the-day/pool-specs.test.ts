// The check `address-ring-of-the-day` (#4920) could not hold itself: `@arcward/address`
// may not import `@arcward/ringspec`, so "every ring of the pool builds a valid spec" is
// tested here, the first place that may import both.
import { dateOfDay, dayNumber, formatAddress, parseAddress, ringOfTheDay } from '@arcward/address';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { dayRingKey } from './progress.ts';

describe('the ring of the day builds a real ring', () => {
  it('for 1,000 consecutive days: a spec with nothing corrected, never a great ring, distinct keys', () => {
    const first = dayNumber('2026-12-11') as number;
    const keys = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const daily = ringOfTheDay(dateOfDay(first + i));
      // Through the link, as a player would arrive.
      const parsed = parseAddress(formatAddress(daily.address));
      if ('error' in parsed) throw new Error(`${daily.date}: ${parsed.error}`);
      const { spec, corrected } = ringSpecFromName(parsed.ring, parsed.overrides);
      expect(corrected).toEqual(daily.address.overrides);
      expect(spec.ringClass).toBe(daily.address.overrides.ringClass);
      expect(spec.ringClass).not.toBe('great');
      expect(spec.ends ?? 'rim').toBe(daily.kind === 'cylinder' ? 'caps' : 'rim');
      expect(Number.isFinite(spec.radiusM) && spec.radiusM > 0).toBe(true);
      expect(Number.isFinite(spec.widthM) && spec.widthM > 0).toBe(true);
      keys.add(ringKey(spec));
    }
    expect(keys.size).toBe(1000);
  });

  it('dayRingKey is that ring key', () => {
    const daily = ringOfTheDay('2026-12-11');
    const { spec } = ringSpecFromName(daily.address.ring, daily.address.overrides);
    expect(dayRingKey('2026-12-11')).toBe(ringKey(spec));
    expect(dayRingKey('2026-12-11')).not.toBe(dayRingKey('2026-12-12'));
  });
});
