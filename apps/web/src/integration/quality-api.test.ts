import { describe, expect, it, vi } from 'vitest';
import type { BackingResolution } from '../quality.ts';
import { qualityUiApi } from './quality-api.ts';

describe('qualityUiApi (#300)', () => {
  it('forwards live backing resolution, subscription lifecycle, and runtime setQuality', () => {
    let current: BackingResolution = { quality: 'high', width: 1920, height: 1080, dpr: 2 };
    const listeners = new Set<(info: BackingResolution) => void>();
    const setQuality = vi.fn((q: 'low' | 'high') => {
      current = {
        quality: q,
        width: q === 'low' ? 1440 : 1920,
        height: q === 'low' ? 810 : 1080,
        dpr: q === 'low' ? 1.5 : 2,
      };
      for (const fn of listeners) fn(current);
    });
    const app = {
      get backingSize() {
        return current;
      },
      setQuality,
      onQualityChange(fn: (info: BackingResolution) => void) {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
    };

    const api = qualityUiApi(app);
    expect(api.getQualityInfo?.()).toEqual({ quality: 'high', width: 1920, height: 1080, dpr: 2 });

    const seen: BackingResolution[] = [];
    const unsub = api.subscribeQuality?.((info) => seen.push(info));
    api.setQuality?.('low');
    expect(setQuality).toHaveBeenCalledWith('low');
    expect(seen).toEqual([{ quality: 'low', width: 1440, height: 810, dpr: 1.5 }]);

    unsub?.();
    api.setQuality?.('high');
    expect(seen).toHaveLength(1);
    expect(api.getQualityInfo?.()).toEqual({ quality: 'high', width: 1920, height: 1080, dpr: 2 });

    // Invalid quality values are ignored, and throwing onQualityChange returns safe noop unsubscriber.
    api.setQuality?.('ultra' as unknown as 'low');
    expect(setQuality).toHaveBeenCalledTimes(2);
    const brokenApi = qualityUiApi({
      backingSize: current,
      setQuality,
      onQualityChange: () => {
        throw new Error('subscribe failed');
      },
    });
    const safeUnsub = brokenApi.subscribeQuality?.(() => {});
    expect(safeUnsub).toBeTypeOf('function');
    expect(() => safeUnsub?.()).not.toThrow();
  });
});
