import { describe, expect, it } from 'vitest';
import { parseFlags } from './flags.ts';

describe('parseFlags', () => {
  it('parses comma-separated and repeated ?flags= parameters cleanly (#683)', () => {
    expect([...parseFlags('?flags=hifi,render-water')]).toEqual(['hifi', 'render-water']);
    expect([...parseFlags('?flags=a&flags=b,c')]).toEqual(['a', 'b', 'c']);
    expect([...parseFlags('?flags=UPPER, bad flag ,ok-1')]).toEqual(['upper', 'ok-1']);
    expect([...parseFlags('')]).toEqual([]);
  });
});
