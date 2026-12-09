import { describe, expect, it } from 'vitest';
import { checkBatch } from './validate.ts';

describe('validate checkBatch numeric safety', () => {
  it('rejects unsafe integer hist.count values that would overflow SQLite/D1 int64', () => {
    const baseCtx = {
      build: 'test',
      gen: '1',
      gpu: 'mock',
      quality: 'high',
      session: 'sess-1',
      address: '/r/amber-hollow',
    };

    const unsafe = checkBatch({
      v: 1,
      ctx: baseCtx,
      records: [
        {
          k: 'hist',
          th: 'render',
          n: 'frame',
          t: 1_700_000_000_000,
          count: 1e30,
          p50: 4,
          p95: 8,
          p99: 10,
          max: 12,
        },
      ],
    });
    expect(unsafe.ok).toBe(false);
    if (!unsafe.ok) expect(unsafe.error).toContain('count invalid');

    const safe = checkBatch({
      v: 1,
      ctx: baseCtx,
      records: [
        {
          k: 'hist',
          th: 'render',
          n: 'frame',
          t: 1_700_000_000_000,
          count: Number.MAX_SAFE_INTEGER,
          p50: 4,
          p95: 8,
          p99: 10,
          max: 12,
        },
      ],
    });
    expect(safe.ok).toBe(true);
  });
});
