import { describe, expect, it } from 'vitest';
import { checkBatch, checkReports } from './validate.ts';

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

  it('rejects control characters, whitespace-only session/names, and prototype-inherited properties in checkBatch & checkReports', () => {
    const baseCtx = {
      build: 'test',
      gen: '1',
      gpu: 'mock',
      quality: 'high',
      session: 'sess-1',
      address: '/r/amber-hollow',
    };

    // Whitespace-only session and ANSI/CRLF control characters rejected
    expect(checkBatch({ v: 1, ctx: { ...baseCtx, session: '   ' }, records: [] }).ok).toBe(false);
    expect(
      checkBatch({ v: 1, ctx: { ...baseCtx, session: 'sess\r\ninjected' }, records: [] }).ok,
    ).toBe(false);
    expect(
      checkBatch({
        v: 1,
        ctx: baseCtx,
        records: [{ k: 'event', th: 'main', n: 'bad\x1b[31m', t: 1 }],
      }).ok,
    ).toBe(false);
    expect(
      checkBatch({
        v: 1,
        ctx: baseCtx,
        records: [{ k: 'count', th: 'main', n: '   ', t: 1, v: 1 }],
      }).ok,
    ).toBe(false);

    // Prototype-inherited ctx fields cannot satisfy checkBatch
    const inheritedCtx = Object.create(baseCtx);
    expect(checkBatch({ v: 1, ctx: inheritedCtx, records: [] }).ok).toBe(false);

    // checkReports rejects control chars in url/user_agent and prototype-inherited fields
    expect(checkReports([{ type: 'crash', url: 'https://arcward.app/\r\n', body: {} }]).ok).toBe(
      false,
    );
    expect(
      checkReports([
        { type: 'crash', url: 'https://arcward.app/', user_agent: 'UA\x1b[0m', body: {} },
      ]).ok,
    ).toBe(false);
    const inheritedReport = Object.create({
      type: 'crash',
      url: 'https://arcward.app/',
      body: {},
    });
    expect(checkReports([inheritedReport]).ok).toBe(false);
  });
});
