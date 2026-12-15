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

  it('detects mobile UAs, iPadOS desktop-mode touch, software fallback adapters, and saved low preset (#6297)', () => {
    const ipadDesktop: LowStartEnv = {
      coarsePointer: false,
      platform: 'MacIntel',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
      maxTouchPoints: 5,
      storage: null,
      nowMs: 1_000,
    };
    const androidDesktopMode: LowStartEnv = {
      coarsePointer: false,
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36',
      storage: null,
      nowMs: 1_000,
    };
    const fallbackGpu: LowStartEnv = {
      coarsePointer: false,
      isFallbackAdapter: true,
      storage: null,
      nowMs: 1_000,
    };
    const savedLow: LowStartEnv = {
      coarsePointer: false,
      nowMs: 1_000,
      storage: {
        getItem: (k) => (k === 'arcward.quality-preset.v1' ? 'low' : null),
      },
    };
    const savedMedium: LowStartEnv = {
      coarsePointer: true,
      nowMs: 1_000,
      storage: {
        getItem: (k) => (k === 'arcward.quality-preset.v1' ? 'medium' : null),
      },
    };
    expect(startsOnLowQuality('', none, ipadDesktop)).toBe(true);
    expect(startsOnLowQuality('', none, androidDesktopMode)).toBe(true);
    expect(startsOnLowQuality('', none, fallbackGpu)).toBe(true);
    expect(startsOnLowQuality('', none, savedLow)).toBe(true);
    expect(startsOnLowQuality('', none, savedMedium)).toBe(false);
    expect(startsOnLowQuality('', new Set(['no-mobile-quality-tier']), ipadDesktop)).toBe(false);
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
