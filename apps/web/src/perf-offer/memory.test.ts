import { describe, expect, it } from 'vitest';
import {
  KEEP_FOR_MS,
  loadOfferMemory,
  OFFER_STORAGE_KEY,
  rememberedStartQuality,
  saveOfferMemory,
} from './memory.ts';

function store(initial?: string) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set(OFFER_STORAGE_KEY, initial);
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe('offer memory', () => {
  it('round-trips an answer', () => {
    const s = store();
    saveOfferMemory(s, 'low', 1000);
    expect(loadOfferMemory(s, 2000)).toEqual({ choice: 'low', at: 1000 });
  });

  it('forgets "keep current" after 30 days but never forgets "low"', () => {
    const s = store();
    saveOfferMemory(s, 'keep', 0);
    expect(loadOfferMemory(s, KEEP_FOR_MS)?.choice).toBe('keep');
    expect(loadOfferMemory(s, KEEP_FOR_MS + 1)).toBeUndefined();
    saveOfferMemory(s, 'low', 0);
    expect(loadOfferMemory(s, KEEP_FOR_MS * 10)?.choice).toBe('low');
  });

  it('ignores missing, malformed and hostile values', () => {
    expect(loadOfferMemory(null, 0)).toBeUndefined();
    expect(loadOfferMemory(store(), 0)).toBeUndefined();
    for (const bad of [
      '',
      'x',
      '[]',
      '{"choice":"high","at":1}',
      '{"choice":"low"}',
      '{"choice":"low","at":"1"}',
      `{"choice":"low","at":1,"pad":"${'x'.repeat(300)}"}`,
    ]) {
      expect(loadOfferMemory(store(bad), 0)).toBeUndefined();
    }
    const throwing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {},
    };
    expect(loadOfferMemory(throwing, 0)).toBeUndefined();
    expect(() => saveOfferMemory(throwing, 'low', 0)).not.toThrow();
  });

  it('starts at low only for a remembered "low" and a link without ?q=', () => {
    const low = { choice: 'low', at: 0 } as const;
    expect(rememberedStartQuality(low, '')).toBe('low');
    expect(rememberedStartQuality(low, '?flags=fly')).toBe('low');
    expect(rememberedStartQuality(low, '?q=high')).toBeUndefined();
    expect(rememberedStartQuality(low, '?q=low')).toBeUndefined();
    expect(rememberedStartQuality({ choice: 'keep', at: 0 }, '')).toBeUndefined();
    expect(rememberedStartQuality(undefined, '')).toBeUndefined();
  });
});
