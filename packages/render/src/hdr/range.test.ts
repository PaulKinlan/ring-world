import { describe, expect, it } from 'vitest';
import { outputRangeFor } from './range.ts';

describe('outputRangeFor', () => {
  it('is standard unless the page asks for extended', () => {
    expect(outputRangeFor(undefined, 'high', 'ultra')).toBe('standard');
    expect(outputRangeFor('standard', 'high', 'high')).toBe('standard');
    expect(outputRangeFor('bogus' as 'extended', 'high', 'high')).toBe('standard');
  });

  it('gives extended at Medium and above, never at Low', () => {
    expect(outputRangeFor('extended', 'low', 'low')).toBe('standard');
    expect(outputRangeFor('extended', 'low', 'medium')).toBe('extended');
    expect(outputRangeFor('extended', 'high', 'high')).toBe('extended');
    expect(outputRangeFor('extended', 'high', 'ultra')).toBe('extended');
    // Without a preset the old two-level quality decides: low is Low, high is High.
    expect(outputRangeFor('extended', 'low')).toBe('standard');
    expect(outputRangeFor('extended', 'high')).toBe('extended');
  });
});
