import type { RingSpec } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { sharedWorldRing } from './ring-spec-header.ts';

/** What the collector does with the header (`apps/collector/src/lib/ring-circumference.ts`). */
function rehash(header: string): { key: string; circumferenceM: number } {
  const b64 = header.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const text = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  const obj = JSON.parse(text) as Record<string, unknown>;
  const spec = { ...obj, seed: BigInt(`0x${obj.seed as string}`) } as unknown as RingSpec;
  return { key: ringKey(spec), circumferenceM: spec.circumferenceM };
}

describe('sharedWorldRing (#5901)', () => {
  it.each([
    ['a named ring', ringSpecFromName('delvor-furraszen').spec],
    [
      'class atmosphere on',
      ringSpecFromName('delvor-furraszen', {}, { classAtmosphere: true }).spec,
    ],
    ['a ring class override', ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec],
  ])('keys %s canonically and its header re-hashes to the same key', (_l, spec) => {
    const ring = sharedWorldRing(spec);
    expect(ring?.ringKey).toBe(ringKey(spec));
    expect(ring?.ringKey).not.toBe(spec.name);
    expect(rehash(ring?.specHeader ?? '')).toEqual({
      key: ringKey(spec),
      circumferenceM: spec.circumferenceM,
    });
  });

  it('leaves the display name out of the header', () => {
    const spec = ringSpecFromName('delvor-furraszen').spec;
    expect(
      atob((sharedWorldRing(spec)?.specHeader ?? '').replace(/-/g, '+').replace(/_/g, '/')),
    ).not.toContain('delvor');
  });

  it('returns null for a missing spec', () => {
    expect(sharedWorldRing(undefined)).toBeNull();
  });
});
