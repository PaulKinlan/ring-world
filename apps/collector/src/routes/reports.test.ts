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
});
