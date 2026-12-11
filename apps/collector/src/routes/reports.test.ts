import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../env.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { crash } from '../test/samples.ts';
import { handleReports } from './reports.ts';

function fakeEnv() {
  const batch = vi.fn(async () => []);
  const prepare = vi.fn(() => ({
    bind: vi.fn(() => ({})),
  }));
  const env = {
    ENV: 'dev',
    ISOLATION_MODE: 'enforce',
    OBS_DB: { prepare, batch } as unknown as D1Database,
    ASSETS: { fetch: vi.fn() } as unknown as Fetcher,
  } as Env;
  return { env, batch };
}

function makeReportRequest(ip?: string, extraHeaders: Record<string, string> = {}): Request {
  const headers: Record<string, string> = {
    'Content-Type': 'application/reports+json',
    ...extraHeaders,
  };
  if (ip) headers['CF-Connecting-IP'] = ip;
  return new Request('https://arcward.test/_/reports', {
    method: 'POST',
    headers,
    body: JSON.stringify([crash]),
  });
}

describe('handleReports rate limiting (#1167)', () => {
  it('returns 429 once per-client bucket is exhausted without writing to D1, keeping clients isolated', async () => {
    const { env, batch } = fakeEnv();
    const limiter = new RateLimiter(2, 0.2);

    const r1 = await handleReports(makeReportRequest('203.0.113.10'), env, limiter);
    const r2 = await handleReports(makeReportRequest('203.0.113.10'), env, limiter);
    const r3 = await handleReports(makeReportRequest('203.0.113.10'), env, limiter);
    expect(r1.status).toBe(204);
    expect(r2.status).toBe(204);
    expect(r3.status).toBe(429);
    expect(r3.headers.get('cache-control')).toBe('no-store');
    expect(await r3.json()).toEqual({ error: 'rate limited' });
    expect(batch).toHaveBeenCalledTimes(2);

    // Independent client IP still has its own bucket.
    const rOther = await handleReports(makeReportRequest('203.0.113.11'), env, limiter);
    expect(rOther.status).toBe(204);
    expect(batch).toHaveBeenCalledTimes(3);

    // Opted-out requests return 204 without consuming tokens or writing to D1.
    const rOptOut = await handleReports(
      makeReportRequest('203.0.113.10', { 'Sec-GPC': '1' }),
      env,
      limiter,
    );
    expect(rOptOut.status).toBe(204);
    expect(batch).toHaveBeenCalledTimes(3);
  });

  it('rejects GET with 405 Allow header and strips control characters from client rate-limit keys', async () => {
    const { env } = fakeEnv();
    const getRes = await handleReports(new Request('https://arcward.test/_/reports'), env);
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get('allow')).toBe('POST, OPTIONS');

    const limiter = new RateLimiter(1, 0);
    expect((await handleReports(makeReportRequest('198.51.100.5'), env, limiter)).status).toBe(204);
    expect(
      (await handleReports(makeReportRequest('198.51.100.5\u007f'), env, limiter)).status,
    ).toBe(429);
  });

  it('sets no-store + nosniff on OPTIONS/204/415 and enforces UTF-8 byte cap on multibyte report bodies', async () => {
    const { env } = fakeEnv();
    const optRes = await handleReports(
      new Request('https://arcward.test/_/reports', { method: 'OPTIONS' }),
      env,
    );
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('Cache-Control')).toBe('no-store');
    expect(optRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const badCt = await handleReports(
      new Request('https://arcward.test/_/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: '[]',
      }),
      env,
    );
    expect(badCt.status).toBe(415);
    expect(badCt.headers.get('Cache-Control')).toBe('no-store');
    expect(badCt.headers.get('X-Content-Type-Options')).toBe('nosniff');

    // Multibyte UTF-8 body exceeding 16384 UTF-8 bytes despite < 16384 JS chars is truncated cleanly before D1 insert.
    let boundBodyJson = '';
    const captureEnv = {
      ...env,
      OBS_DB: {
        prepare: () => ({
          bind: (...args: unknown[]) => {
            boundBodyJson = String(args[5] ?? '');
            return {};
          },
        }),
        batch: async () => [],
      } as unknown as D1Database,
    } as Env;
    const bigUtf8Report = {
      type: 'crash',
      url: 'https://arcward.app/',
      body: { a: '€'.repeat(3_000), b: '€'.repeat(3_000) },
    };
    const res = await handleReports(
      new Request('https://arcward.test/_/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/reports+json' },
        body: JSON.stringify([bigUtf8Report]),
      }),
      captureEnv,
      new RateLimiter(10, 1),
    );
    expect(res.status).toBe(204);
    expect(boundBodyJson).toBe('{"truncated":true}');

    // Broken body stream returns 400 JSON instead of unhandled 500.
    const brokenStream = new ReadableStream({
      start(c) {
        c.error(new Error('stream aborted'));
      },
    });
    const brokenRes = await handleReports(
      new Request('https://arcward.test/_/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/reports+json' },
        body: brokenStream,
        duplex: 'half',
      } as RequestInit),
      env,
      new RateLimiter(10, 1),
    );
    expect(brokenRes.status).toBe(400);
  });

  it('normalizes and preserves window.crashReport crash_report_api tags on crash reports (#4796)', async () => {
    const boundRows: string[] = [];
    const { env } = fakeEnv();
    const captureEnv: Env = {
      ...env,
      OBS_DB: {
        prepare: () => ({
          bind: (...args: unknown[]) => {
            boundRows.push(String(args[5] ?? ''));
            return {};
          },
        }),
        batch: async () => [],
      } as unknown as D1Database,
    };

    const crashWithTags = {
      type: 'crash',
      url: 'https://arcward.app/r/amber-hollow?t=0.5&token=secret',
      body: {
        reason: 'oom',
        is_top_level: true,
        page_visibility: 'visible',
        stack: `Error: oom\n${'    at frame (https://arcward.app/assets/sim.js:1:1)\n'.repeat(80)}`,
        extraA: '€'.repeat(2_000),
        extraB: '€'.repeat(2_000),
        extraC: '€'.repeat(2_000),
        crash_report_api: {
          ringClass: 'small',
          habitat: 'Open Ring',
          qualityTier: 'high',
          contact: 'pilot@example.com',
        },
      },
    };
    const res = await handleReports(
      new Request('https://arcward.test/_/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/reports+json' },
        body: JSON.stringify([crashWithTags]),
      }),
      captureEnv,
      new RateLimiter(10, 1),
    );
    expect(res.status).toBe(204);
    const stored = JSON.parse(boundRows[0] ?? '{}') as Record<string, unknown>;
    expect(stored.reason).toBe('oom');
    expect(stored.truncated).toBe(true);
    expect(stored.crash_report_api).toEqual({
      ringClass: 'small',
      habitat: 'Open Ring',
      qualityTier: 'high',
      contact: '<email>',
    });
  });
});
