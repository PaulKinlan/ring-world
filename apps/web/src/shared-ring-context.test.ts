import type { RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { sharedMainRingContext } from './shared-ring-context.ts';

describe('sharedMainRingContext', () => {
  it('memoizes RingContext per RingSpec object and guards nullish/array/primitive inputs', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const ctx1 = sharedMainRingContext(spec);
    const ctx2 = sharedMainRingContext(spec);
    expect(ctx1).toBe(ctx2);

    expect(() => sharedMainRingContext(null as unknown as RingSpec)).toThrow(TypeError);
    expect(() => sharedMainRingContext(undefined as unknown as RingSpec)).toThrow(TypeError);
    expect(() => sharedMainRingContext([] as unknown as RingSpec)).toThrow(TypeError);
    expect(() => sharedMainRingContext('amber-hollow' as unknown as RingSpec)).toThrow(TypeError);
  });
});
