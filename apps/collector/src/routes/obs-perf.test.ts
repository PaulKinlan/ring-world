// Differential parity & security regression tests for `/_/obs`, `privacy.ts`, `obs-sql.ts`, and `body.ts` (#6654).
import type { ObsBatch } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { readLimited, readLimitedBytes, TooLarge } from '../lib/body.ts';
import {
  isCleanScrubbedJson,
  scrubFreeText,
  scrubFreeTextSync,
  scrubJsonValue,
  scrubJsonValueSync,
} from '../lib/privacy.ts';
import { checkBatch } from '../lib/validate.ts';
import { analyticsIndex, insertStatement, planBatch } from './obs.ts';

function makeBatch(
  records: ObsBatch['records'],
  ctxOverrides: Partial<ObsBatch['ctx']> = {},
): ObsBatch {
  return {
    v: 1,
    ctx: {
      build: '2026.12.15',
      gen: 'ring-v3',
      gpu: 'Apple M3 Pro',
      quality: 'high',
      session: 'sess-parity-1',
      address: '/r/amber-hollow?t=0.5',
      ...ctxOverrides,
    },
    records,
  };
}

it('keeps identical errors in distinct human and agent groups even without a start event', async () => {
  const error = { k: 'error', th: 'main', t: 42, msg: 'shared error' } as const;
  const plan = await planBatch(
    makeBatch([false, true, false].map((automated) => ({ ...error, d: { automated } }))),
    'prod',
    100,
  );
  const keys = plan.rows.map((row) => row.values.fingerprint);
  expect(keys[0]).toBe(keys[2]);
  expect(keys[0]).not.toBe(keys[1]);
});

describe('privacy.ts sync fast-path differential parity (#6654)', () => {
  it('matches async scrubFreeText & scrubJsonValue bit-for-bit across clean, dirty, URL-keyed, nested, and oversized payloads', async () => {
    const texts = [
      '',
      'banded-reach',
      'plain telemetry message 123',
      'contact alice@example.com for details',
      'encoded user%40example.com in path',
      'token ?secret=abc123&other=1',
      'at fn (https://arcward.app/assets/sim-abc12345.js:42:19)',
      'visit https://arcward.app/r/amber-hollow?t=0.5&token=secret&look=10,20#frag now',
      'https://example.com/private?key=xyz and bob@test.org',
      '12:34:56 colon without scheme',
      'x'.repeat(200),
    ];
    for (const t of texts) {
      expect(scrubFreeTextSync(t, 80)).toBe(await scrubFreeText(t, 80));
      expect(scrubFreeTextSync(t, 4096)).toBe(await scrubFreeText(t, 4096));
    }

    const cleanPayloads = [
      { province: 'banded-reach', lod: 2, tile: 7, ok: true, empty: null },
      { list: [1, 'two', 'three-four', false, null], nested: { a: { b: 'clean-leaf' } } },
    ];
    for (const p of cleanPayloads) {
      expect(isCleanScrubbedJson(p, '', 0, 4096)).toBe(true);
      expect(JSON.stringify(p)).toBe(JSON.stringify(scrubJsonValueSync(p, '', 0, 4096)));
      expect(JSON.stringify(p)).toBe(JSON.stringify(await scrubJsonValue(p, '', 0, 4096)));
    }

    // Dirty / URL-keyed / deep / wide / custom-proto payloads MUST reject clean fast path and scrub identically.
    const customProto = Object.create({ inherited: 'x' }) as Record<string, unknown>;
    customProto.own = 'ok';
    const wideObj: Record<string, number> = {};
    for (let i = 0; i < 260; i++) wideObj[`k${i}`] = i;
    const dirtyPayloads: unknown[] = [
      { province: 'alice@example.com' },
      { msg: 'has?query=1' },
      { msg: 'has%40encoded' },
      { msg: 'https://arcward.app/r/kestrel?t=1&secret=2' },
      { url: 'https://arcward.app/r/kestrel?t=1&secret=2' },
      { sourceFile: 'javascript:alert(1)' },
      { referrer: '//evil.test/track' },
      { scriptSource: 'https://arcward.app/assets/a.js' },
      { src: 'clean-value-under-url-key' },
      { ['k'.repeat(130)]: 'long-key' },
      { list: new Array(260).fill('a') },
      wideObj,
      customProto,
      { a: { b: { c: { d: { e: { f: { g: { h: { i: 'deep' } } } } } } } } },
      { s: 'z'.repeat(5000) },
    ];
    for (const p of dirtyPayloads) {
      expect(isCleanScrubbedJson(p, '', 0, 4096)).toBe(false);
      expect(JSON.stringify(scrubJsonValueSync(p, '', 0, 4096))).toBe(
        JSON.stringify(await scrubJsonValue(p, '', 0, 4096)),
      );
    }
  });
});

describe('obs.ts / obs-sql.ts canonical SQL, UTF-8 bounds & automated-session parity (#6654)', () => {
  it('enforces exact 96-byte UTF-8 boundary in analyticsIndex and 4096-byte UTF-8 boundary in planBatch', async () => {
    const ascii96 = 'a'.repeat(96);
    const ascii97 = 'a'.repeat(97);
    const euro32 = '€'.repeat(32); // 96 UTF-8 bytes
    const euro33 = '€'.repeat(33); // 99 UTF-8 bytes
    expect(await analyticsIndex(ascii96)).toBe(ascii96);
    expect(await analyticsIndex(ascii97)).toMatch(/^#[0-9a-f]{32}$/);
    expect(await analyticsIndex(euro32)).toBe(euro32);
    expect(await analyticsIndex(euro33)).toMatch(/^#[0-9a-f]{32}$/);

    // 1,365 euros = 4,095 bytes + `{"s":""}` (8 bytes) = 4,103 > 4,096 (truncated);
    // 1,362 euros = 4,086 bytes + 8 = 4,094 <= 4,096 (preserved intact).
    const plan = await planBatch(
      makeBatch([
        { k: 'event', th: 'main', n: 'utf8.fit', t: 1, d: { s: '€'.repeat(1_362) } },
        { k: 'event', th: 'main', n: 'utf8.over', t: 2, d: { s: '€'.repeat(1_365) } },
      ]),
      'dev',
      100,
    );
    const fit = JSON.parse(String(plan.rows[0]?.values.data_json)) as {
      s?: string;
      truncated?: boolean;
    };
    const over = JSON.parse(String(plan.rows[1]?.values.data_json)) as { truncated?: boolean };
    expect(fit.truncated).toBeUndefined();
    expect(fit.s?.length).toBe(1_362);
    expect(over.truncated).toBe(true);
  });

  it('produces exact canonical parameterized SQL for all 5 tables and rejects injected/polluting columns', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const fakeDb = {
      prepare: vi.fn((sql: string) => ({
        bind: vi.fn((...params: unknown[]) => {
          calls.push({ sql, params });
          return { sql, params };
        }),
      })),
    } as unknown as D1Database;

    const plan = await planBatch(
      makeBatch([
        { k: 'span', th: 'render', n: 'frame', t0: 0, d: 20 },
        { k: 'hist', th: 'render', n: 'h', t: 1, count: 2, p50: 1, p95: 2, p99: 3, max: 4 },
        { k: 'count', th: 'sim', n: 'c', t: 2, v: 5 },
        { k: 'event', th: 'main', n: 'e', t: 3, d: { ok: 1 } },
        { k: 'error', th: 'gen1', t: 4, msg: 'boom' },
      ]),
      'dev',
      999,
    );
    expect(plan.rows).toHaveLength(5);
    for (const row of plan.rows) {
      insertStatement(fakeDb, row);
    }
    expect(calls[0]?.sql).toBe(
      'INSERT INTO spans (id, received_at, session, build, address, thread, name, t0, dur) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    expect(calls[1]?.sql).toContain('INSERT INTO hists (id, received_at, session, build, address');
    expect(calls[2]?.sql).toBe(
      'INSERT INTO counts (id, received_at, session, build, address, thread, name, t, value) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    expect(calls[3]?.sql).toBe(
      'INSERT INTO events (id, received_at, session, build, address, thread, name, t, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    expect(calls[4]?.sql).toContain('ON CONFLICT(fingerprint) DO UPDATE SET');

    // Extra malicious column added onto a canonical row must NOT take canonical fast path and must throw.
    const poisoned = {
      table: 'events' as const,
      values: { ...plan.rows[3]?.values, 'bad; DROP TABLE events': 'x' },
    };
    expect(() => insertStatement(fakeDb, poisoned)).toThrow(RangeError);
  });

  it('detects automated sessions identically whether opts.automated is omitted or passed explicitly', async () => {
    const autoBatch = makeBatch([
      { k: 'span', th: 'render', n: 'frame', t0: 0, d: 25 },
      { k: 'event', th: 'main', n: 'obs.start', t: 1, d: { automated: true } },
    ]);
    const prodAutoOmitted = await planBatch(autoBatch, 'prod', 100);
    const prodAutoTrue = await planBatch(autoBatch, 'prod', 100, undefined, { automated: true });
    expect(prodAutoOmitted.rows.filter((r) => r.table === 'spans')).toHaveLength(0);
    expect(prodAutoTrue.rows.filter((r) => r.table === 'spans')).toHaveLength(0);

    const previewAutoOmitted = await planBatch(autoBatch, 'preview', 100);
    expect(previewAutoOmitted.rows.filter((r) => r.table === 'spans')).toHaveLength(0);

    // checkBatch preserves exact thread validation across fast-path and genN regex threads.
    expect(checkBatch(makeBatch([{ k: 'count', th: 'gen12', n: 'ok', t: 1, v: 2 }])).ok).toBe(true);
    expect(checkBatch(makeBatch([{ k: 'count', th: 'gen1234', n: 'ok', t: 1, v: 2 }])).ok).toBe(
      false,
    );
    expect(checkBatch(makeBatch([{ k: 'count', th: 'main', n: '   ', t: 1, v: 2 }])).ok).toBe(
      false,
    );
    expect(checkBatch(makeBatch([{ k: 'count', th: 'main', n: '\u00a0', t: 1, v: 2 }])).ok).toBe(
      false,
    );
    expect(
      checkBatch(makeBatch([{ k: 'count', th: 'main', n: '\u3000\ufeff', t: 1, v: 2 }])).ok,
    ).toBe(false);
    expect(checkBatch(makeBatch([], { session: '\u00a0' })).ok).toBe(false);
    expect(checkBatch(makeBatch([], { session: '\u3000' })).ok).toBe(false);
    expect(checkBatch(makeBatch([{ k: 'count', th: 'main', n: 'a\x00b', t: 1, v: 2 }])).ok).toBe(
      false,
    );
  });

  it('readLimited handles single-chunk zero-copy, multi-chunk concat, and TooLarge bounds identically', async () => {
    const singleReq = new Request('https://arcward.app/_/obs', {
      method: 'POST',
      body: 'hello world',
    });
    expect(await readLimited(singleReq, 64)).toBe('hello world');

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('chunk-1-'));
        controller.enqueue(new TextEncoder().encode('chunk-2'));
        controller.close();
      },
    });
    const multiReq = new Request('https://arcward.app/_/obs', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect(new TextDecoder().decode(await readLimitedBytes(multiReq, 64))).toBe('chunk-1-chunk-2');

    const tooBig = new Request('https://arcward.app/_/obs', {
      method: 'POST',
      body: 'x'.repeat(100),
    });
    await expect(readLimited(tooBig, 32)).rejects.toBeInstanceOf(TooLarge);
  });
});
