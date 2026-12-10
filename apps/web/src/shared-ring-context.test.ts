import type { RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { sharedMainRingContext } from './shared-ring-context.ts';

describe('sharedMainRingContext', () => {
  it('returns the exact same cached RingContext per RingSpec object identity', () => {
    const { spec: specA } = ringSpecFromName('shared-ctx-alpha', { ringClass: 'small' });
    const { spec: specB } = ringSpecFromName('shared-ctx-beta', { ringClass: 'small' });

    const ctxA1 = sharedMainRingContext(specA);
    const ctxA2 = sharedMainRingContext(specA);
    const ctxB = sharedMainRingContext(specB);

    expect(ctxA1).toBe(ctxA2);
    expect(ctxA1.spec).toBe(specA);
    expect(ctxB).not.toBe(ctxA1);
    expect(ctxB.spec).toBe(specB);
  });

  it('rejects nullish, primitive, and array specs with a clean RangeError', () => {
    expect(() => sharedMainRingContext(null as unknown as RingSpec)).toThrow(RangeError);
    expect(() => sharedMainRingContext(undefined as unknown as RingSpec)).toThrow(RangeError);
    expect(() => sharedMainRingContext('dawn-arc' as unknown as RingSpec)).toThrow(RangeError);
    expect(() => sharedMainRingContext([] as unknown as RingSpec)).toThrow(RangeError);
  });
});
