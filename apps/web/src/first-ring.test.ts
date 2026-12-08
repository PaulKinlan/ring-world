import { describe, expect, it } from 'vitest';
import { FIRST_RING_CLASS, readAddress } from './app.ts';

// Decision 2026-12-08-first-ring-is-small (D1): a new player's first ring is a small one.
describe('the first ring a new player stands on', () => {
  const random = () => 0.42;

  it('is a small ring when they arrive at the home page', () => {
    expect(FIRST_RING_CLASS).toBe('small');
    const { address, error } = readAddress('/', '', random);
    expect(error).toBeUndefined();
    expect(address.overrides.ringClass).toBe('small');
    expect(address.ring.length).toBeGreaterThan(0);
  });

  it('gives way to a class asked for in the link', () => {
    expect(readAddress('/', '?class=great', random).address.overrides.ringClass).toBe('great');
  });

  it('leaves a named ring alone: the name decides its class', () => {
    expect(readAddress('/r/amber-hollow', '', random).address.overrides.ringClass).toBeUndefined();
  });

  it('applies when a broken link falls back to a random ring', () => {
    const { address, error } = readAddress('/nonsense/path', '', random);
    expect(error).toBeDefined();
    expect(address.overrides.ringClass).toBe('small');
  });
});
