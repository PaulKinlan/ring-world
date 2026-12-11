import { describe, expect, it } from 'vitest';
import { OFFER_STORAGE_KEY } from '../perf-offer/memory.ts';
import { type LowStartEnv, startsOnLowQuality } from './low-start.ts';

const laptop: LowStartEnv = { coarsePointer: false, storage: null, nowMs: 1_000 };
const phone: LowStartEnv = { coarsePointer: true, storage: null, nowMs: 1_000 };
const tookLighter: LowStartEnv = {
  coarsePointer: false,
  nowMs: 1_000,
  storage: {
    getItem: (k) => (k === OFFER_STORAGE_KEY ? JSON.stringify({ choice: 'low', at: 500 }) : null),
  },
};
const none = new Set<string>();

describe('startsOnLowQuality', () => {
  it('is false for a laptop on a bare link', () => {
    expect(startsOnLowQuality('', none, laptop)).toBe(false);
    expect(startsOnLowQuality('?t=0.4', none, laptop)).toBe(false);
  });

  it('is true for ?q=low, ?quality=low, programmatic low overrides, a phone, the forced phone tier, and a remembered lighter choice', () => {
    expect(startsOnLowQuality('?q=low', none, laptop)).toBe(true);
    expect(startsOnLowQuality('?quality=low', none, laptop)).toBe(true);
    expect(startsOnLowQuality('', none, laptop, { quality: 'low' })).toBe(true);
    expect(startsOnLowQuality('', none, laptop, { preset: 'low' })).toBe(true);
    expect(startsOnLowQuality('', none, phone)).toBe(true);
    expect(startsOnLowQuality('', new Set(['mobile-quality-tier']), laptop)).toBe(true);
    expect(startsOnLowQuality('', none, tookLighter)).toBe(true);
  });

  it('lets an explicit ?q=, ?quality=, or programmatic quality/preset override win over phone and remembered choice', () => {
    expect(startsOnLowQuality('?q=high', none, phone)).toBe(false);
    expect(startsOnLowQuality('?q=medium', none, phone)).toBe(false);
    expect(startsOnLowQuality('?quality=high', none, phone)).toBe(false);
    expect(startsOnLowQuality('?q=low', none, phone, { quality: 'high' })).toBe(false);
    expect(startsOnLowQuality('?q=low', none, phone, { preset: 'medium' })).toBe(false);
    expect(startsOnLowQuality('?q=high', none, tookLighter)).toBe(false);
  });

  it('respects no-mobile-quality-tier on a phone', () => {
    expect(startsOnLowQuality('', new Set(['no-mobile-quality-tier']), phone)).toBe(false);
  });

  it('survives a bad search string and throwing storage', () => {
    const throwing: LowStartEnv = {
      coarsePointer: false,
      nowMs: 1,
      storage: {
        getItem: () => {
          throw new Error('blocked');
        },
      },
    };
    expect(startsOnLowQuality(undefined as unknown as string, none, throwing)).toBe(false);
  });
});
