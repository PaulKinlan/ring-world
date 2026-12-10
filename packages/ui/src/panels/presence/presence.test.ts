import { describe, expect, it } from 'vitest';
import {
  formatActivityLabel,
  formatAngularOffsetDeg,
  formatChordDistance,
  formatExplorerCount,
  formatVisibilityLabel,
  MAX_PRESENCE_MARKERS,
  SKY_ARCH_BEACONS_ACTION_EVENT,
  SKY_ARCH_BEACONS_EVENT,
} from './types.ts';

describe('ui/panels/presence helpers', () => {
  it('exports stable event names and marker cap', () => {
    expect(SKY_ARCH_BEACONS_EVENT).toBe('arcward:sky-arch-beacons');
    expect(SKY_ARCH_BEACONS_ACTION_EVENT).toBe('arcward:sky-arch-beacons-action');
    expect(MAX_PRESENCE_MARKERS).toBe(24);
  });

  it('formats explorer counts, angular offsets, chord distances, and closed labels', () => {
    expect(formatExplorerCount(1)).toBe('1 explorer');
    expect(formatExplorerCount(12)).toBe('12 explorers');
    expect(formatExplorerCount(Number.NaN)).toBe('1 explorer');

    expect(formatAngularOffsetDeg(0)).toBe('0°');
    expect(formatAngularOffsetDeg(Math.PI * 0.5)).toBe('+90°');
    expect(formatAngularOffsetDeg(-Math.PI * 0.25)).toBe('-45°');

    expect(formatChordDistance(450)).toBe('450 m');
    expect(formatChordDistance(12_400)).toBe('12.4 km');
    expect(formatChordDistance(420_000)).toBe('420 km');
    expect(formatChordDistance(254_000_000_000)).toBe('2.54 × 10⁸ km');
    expect(formatChordDistance(Number.NaN)).toBe('—');

    expect(formatActivityLabel('rally')).toBe('Rally Beacon');
    expect(formatActivityLabel('unknown' as unknown as 'walking')).toBe('Exploring');
    expect(formatVisibilityLabel('stealth')).toBe('Stealth (hidden)');
    expect(formatVisibilityLabel('public')).toBe('Visible on ring');
    expect(formatVisibilityLabel('unknown' as unknown as 'public')).toBe('Stealth (hidden)');

    // Extreme angular offset and chord distance edge cases never emit Infinity or NaN.
    expect(formatAngularOffsetDeg(1e308)).toBe('0°');
    expect(formatAngularOffsetDeg(-1e308)).toBe('0°');
    expect(formatChordDistance(999.9)).toBe('1.0 km');
    expect(formatChordDistance(1e308)).not.toContain('NaN');
    expect(formatChordDistance(1e308)).not.toContain('Infinity');
  });
});
