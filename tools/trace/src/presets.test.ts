import { describe, expect, it } from 'vitest';
import { PRESETS, withCategories } from './presets.ts';

describe('presets', () => {
  it('all is the union of every other preset', () => {
    const all = new Set(PRESETS.all.categories);
    for (const p of Object.values(PRESETS)) {
      for (const c of p.categories) expect(all.has(c), `${p.name}: ${c}`).toBe(true);
    }
  });
  it('every preset opens fully in DevTools and has no duplicates', () => {
    for (const p of Object.values(PRESETS)) {
      expect(p.categories).toContain('devtools.timeline');
      expect(p.categories).toContain('disabled-by-default-devtools.timeline');
      expect(p.categories).toContain('blink.user_timing');
      expect(new Set(p.categories).size).toBe(p.categories.length);
    }
  });
  it('gpu and all record Dawn and the GPU process', () => {
    for (const p of [PRESETS.gpu, PRESETS.all]) {
      expect(p.categories).toContain('disabled-by-default-gpu.dawn');
      expect(p.categories).toContain('gpu');
    }
  });
  it('category overrides add and remove', () => {
    expect(withCategories(['a', 'b'], 'c,-a')).toEqual(['b', 'c']);
    expect(withCategories(['a'], undefined)).toEqual(['a']);
    expect(withCategories(null as never, 'a,-b')).toEqual(['a']);
    expect(withCategories(['a'], 42 as unknown as string)).toEqual(['a']);
  });
});
