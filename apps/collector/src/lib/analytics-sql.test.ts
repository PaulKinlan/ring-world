import { describe, expect, it } from 'vitest';
import {
  AE_MAX_LIMIT,
  AnalyticsSqlError,
  buildCapabilityCountsSql,
  buildCountsSql,
  buildFramesSql,
  buildNameClause,
  buildPerfSql,
  clampLimit,
  DEFAULT_AE_DATASET,
  escapeSqlString,
  hasAnalyticsEngineConfig,
  queryAnalyticsCapabilityCounts,
  queryAnalyticsCounts,
  queryAnalyticsFrames,
  queryAnalyticsPerf,
  resolveDataset,
} from './analytics-sql.ts';

describe('analytics-sql validation and escaping', () => {
  it('checks production credentials strictly', () => {
    expect(
      hasAnalyticsEngineConfig({
        ENV: 'prod',
        CF_ACCOUNT_ID: 'acct-1',
        AE_API_TOKEN: 'tok-1',
      }),
    ).toBe(true);
    expect(
      hasAnalyticsEngineConfig({ ENV: 'prod', CF_ACCOUNT_ID: 'acct-1', AE_API_TOKEN: '' }),
    ).toBe(false);
    expect(
      hasAnalyticsEngineConfig({ ENV: 'prod', CF_ACCOUNT_ID: '  ', AE_API_TOKEN: 'tok-1' }),
    ).toBe(false);
    expect(
      hasAnalyticsEngineConfig({ ENV: 'preview', CF_ACCOUNT_ID: 'acct-1', AE_API_TOKEN: 'tok-1' }),
    ).toBe(false);
    expect(
      hasAnalyticsEngineConfig({ ENV: 'dev', CF_ACCOUNT_ID: 'acct-1', AE_API_TOKEN: 'tok-1' }),
    ).toBe(false);
  });

  it('validates dataset identifiers and falls back to default', () => {
    expect(resolveDataset(undefined)).toBe(DEFAULT_AE_DATASET);
    expect(resolveDataset('')).toBe(DEFAULT_AE_DATASET);
    expect(resolveDataset('  arcward_obs_2  ')).toBe('arcward_obs_2');
    expect(() => resolveDataset('arcward_obs; DROP TABLE x')).toThrow();
    expect(() => resolveDataset('123bad')).toThrow();
  });

  it('escapes quotes, backslashes, newlines, and rejects NUL bytes and oversized filters', () => {
    expect(escapeSqlString("it's \\ ok\r\nnext")).toBe("'it\\'s \\\\ ok\\r\\nnext'");
    expect(escapeSqlString("a'; DROP TABLE arcward_obs; --")).toBe(
      "'a\\'; DROP TABLE arcward_obs; --'",
    );
    expect(() => escapeSqlString('bad\0value')).toThrow();
    expect(() => escapeSqlString('x'.repeat(1025))).toThrow(AnalyticsSqlError);
  });

  it('builds exact and escaped LIKE prefix name clauses', () => {
    expect(buildNameClause('blob2', 'frame')).toBe("blob2 = 'frame'");
    expect(buildNameClause('blob2', 'frame.*')).toBe("blob2 LIKE 'frame.%'");
    expect(buildNameClause('blob2', 'a_b%c\\d*')).toBe("blob2 LIKE 'a\\\\_b\\\\%c\\\\\\\\d%'");
    expect(buildNameClause('blob2', "x'y*")).toBe("blob2 LIKE 'x\\'y%'");
  });

  it('clamps limit and rejects non-finite numbers', () => {
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(50.9)).toBe(50);
    expect(clampLimit(5000)).toBe(AE_MAX_LIMIT);
    expect(() => clampLimit(Number.NaN)).toThrow();
    expect(() => clampLimit(Number.POSITIVE_INFINITY)).toThrow();
  });
});

describe('analytics-sql query builders', () => {
  it('builds sample-interval weighted frames SQL ordered by p95 DESC', () => {
    const sql = buildFramesSql({
      since: 1_700_000_123_456,
      build: "main'v1",
      budget: 16.6,
      limit: 25,
    });
    expect(sql).toContain('FROM arcward_obs');
    expect(sql).toContain("blob1 = 'hist'");
    expect(sql).toContain('timestamp >= toDateTime(1700000123)');
    expect(sql).toContain("blob4 = 'main\\'v1'");
    expect(sql).toContain('sum(_sample_interval) AS windows');
    expect(sql).toContain('sum(double5 * _sample_interval) AS samples');
    expect(sql).toContain(
      'sum(double1 * double5 * _sample_interval) / if(sum(double5 * _sample_interval) > 1, sum(double5 * _sample_interval), 1) AS p50',
    );
    expect(sql).toContain('max(double2) AS p95');
    expect(sql).toContain('max(double3) AS p99');
    expect(sql).toContain('max(double4) AS max');
    expect(sql).toContain('sum(if(double2 > 16.6, _sample_interval, 0)) AS overBudget');
    expect(sql).toContain('GROUP BY thread, name, quality, platform');
    expect(sql).toContain('blob7 AS quality, blob8 AS platform');
    expect(buildFramesSql({ budget: 16.6, lowBudget: 33, limit: 5 })).toContain(
      "if(blob7 = 'low', 33,",
    );
    expect(sql).toContain('ORDER BY p95 DESC');
    expect(sql).toContain('LIMIT 25');
    expect(sql.trimEnd().endsWith('FORMAT JSON')).toBe(true);
    expect(sql.toLowerCase()).not.toContain('greatest');
  });

  it('builds perf SQL with timestamp paging, thread, build, and wildcard name', () => {
    const sql = buildPerfSql({
      since: 0,
      beforeT: 1_700_000_500_000,
      thread: 'render',
      build: 'sha-abc',
      name: 'gpu.*',
      limit: 100,
      dataset: 'custom_obs',
    });
    expect(sql).toContain('FROM custom_obs');
    expect(sql).toContain("blob1 = 'hist'");
    expect(sql).not.toContain('timestamp >= toDateTime(0)');
    expect(sql).toContain('timestamp < toDateTime(1700000500)');
    expect(sql).toContain("blob3 = 'render'");
    expect(sql).toContain("blob4 = 'sha-abc'");
    expect(sql).toContain("blob2 LIKE 'gpu.%'");
    expect(sql).toContain('toUnixTimestamp(timestamp) * 1000 AS t');
    expect(sql).toContain('ORDER BY timestamp DESC');
    expect(sql).toContain('LIMIT 100');
    expect(sql.trimEnd().endsWith('FORMAT JSON')).toBe(true);
  });

  it('builds counts SQL ordered by timestamp DESC', () => {
    const sql = buildCountsSql({
      since: 1_700_000_000_000,
      name: 'chunks',
      limit: 50,
    });
    expect(sql).toContain("blob1 = 'count'");
    expect(sql).toContain("blob2 = 'chunks'");
    expect(sql).toContain('double1 AS value');
    expect(sql).toContain('ORDER BY timestamp DESC');
    expect(sql).toContain('LIMIT 50');
  });

  it('guards ClickHouse UInt32 toDateTime bounds on far-future timestamps (#901)', () => {
    const maxMs = 4_294_967_295_000;
    const atBoundary = buildPerfSql({ since: maxMs, beforeT: maxMs, limit: 10 });
    expect(atBoundary).toContain('timestamp >= toDateTime(4294967295)');
    expect(atBoundary).toContain('timestamp < toDateTime(4294967295)');

    const farFutureSince = buildPerfSql({ since: 9_999_999_999_000, limit: 10 });
    expect(farFutureSince).toContain('1 = 0');
    expect(farFutureSince).not.toContain('toDateTime(9999999999)');

    const farFutureBefore = buildPerfSql({ beforeT: 9_999_999_999_000, limit: 10 });
    expect(farFutureBefore).not.toContain('toDateTime(');
  });
});

describe('analytics-sql HTTP execution and response mapping', () => {
  it('posts SQL to Cloudflare API with Bearer auth and coerces numeric strings', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;
    const fetchMock: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(
        JSON.stringify({
          data: [
            {
              thread: 'render',
              name: 'frame',
              platform: 'Android',
              quality: 'low',
              budget: 16.6,
              windows: '4',
              samples: '1200',
              p50: 8.5,
              p95: '19.2',
              p99: 25,
              max: 31.4,
              overBudget: '2',
            },
          ],
          rows: 1,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const rows = await queryAnalyticsFrames(
      { accountId: 'acct/1', apiToken: 'secret-token', dataset: 'arcward_obs' },
      { budget: 16.6, limit: 10 },
      fetchMock,
    );

    expect(seenUrl).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct%2F1/analytics_engine/sql',
    );
    expect(seenInit?.method).toBe('POST');
    expect(seenInit?.headers).toEqual({
      Authorization: 'Bearer secret-token',
      'Content-Type': 'text/plain; charset=utf-8',
    });
    expect(rows).toEqual([
      {
        thread: 'render',
        name: 'frame',
        platform: 'Android',
        quality: 'low',
        budget: 16.6,
        windows: 4,
        samples: 1200,
        p50: 8.5,
        p95: 19.2,
        p99: 25,
        max: 31.4,
        overBudget: 2,
      },
    ]);
  });

  it('maps perf and counts rows cleanly', async () => {
    const perfRows = await queryAnalyticsPerf(
      { accountId: 'acct', apiToken: 'tok' },
      { limit: 10 },
      async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                thread: 'render',
                name: 'gpu.sky',
                build: 'b1',
                gpu: 'apple',
                ring: 'great',
                t: '1700000000000',
                count: '300',
                p50: 0.25,
                p95: 0.45,
                p99: 0.6,
                max: 0.9,
              },
            ],
          }),
          { status: 200 },
        ),
    );
    expect(perfRows).toEqual([
      {
        thread: 'render',
        name: 'gpu.sky',
        build: 'b1',
        gpu: 'apple',
        ring: 'great',
        t: 1_700_000_000_000,
        count: 300,
        p50: 0.25,
        p95: 0.45,
        p99: 0.6,
        max: 0.9,
      },
    ]);

    const countRows = await queryAnalyticsCounts(
      { accountId: 'acct', apiToken: 'tok' },
      { limit: 10 },
      async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                thread: 'gen0',
                name: 'chunks',
                build: 'b1',
                gpu: 'apple',
                ring: 'great',
                t: 1_700_000_005_000,
                value: '12',
              },
            ],
          }),
          { status: 200 },
        ),
    );
    expect(countRows).toEqual([
      {
        thread: 'gen0',
        name: 'chunks',
        build: 'b1',
        gpu: 'apple',
        ring: 'great',
        t: 1_700_000_005_000,
        value: 12,
      },
    ]);

    const capSql = buildCapabilityCountsSql({
      since: 1_700_000_000_000,
      build: "main'b1",
      names: ['storage.persist.granted', 'web.pressure.state'],
      limit: 50,
    });
    expect(capSql).toContain("blob1 = 'count'");
    expect(capSql).toContain("blob4 = 'main\\'b1'");
    expect(capSql).toContain("blob2 IN ('storage.persist.granted', 'web.pressure.state')");
    expect(capSql).toContain('sum(_sample_interval) AS samples');
    expect(capSql).toContain('GROUP BY name, bucketValue');

    const capEmptySql = buildCapabilityCountsSql({
      since: 1_700_000_000_000,
      names: [],
      limit: 10,
    });
    expect(capEmptySql).toContain('WHERE 1 = 0');

    const capRows = await queryAnalyticsCapabilityCounts(
      { accountId: 'acct', apiToken: 'tok' },
      { since: 1_700_000_000_000, names: ['web.pressure.state'], limit: 10 },
      async () =>
        new Response(
          JSON.stringify({
            data: [{ name: 'web.pressure.state', bucketValue: '2', samples: '5', total: '10' }],
          }),
          { status: 200 },
        ),
    );
    expect(capRows).toEqual([
      { name: 'web.pressure.state', bucketValue: 2, samples: 5, total: 10 },
    ]);
  });

  it('throws AnalyticsSqlError on non-200 HTTP response or malformed payload', async () => {
    await expect(
      queryAnalyticsFrames(
        { accountId: 'acct', apiToken: 'tok' },
        { budget: 16.6, limit: 10 },
        async () => new Response('unauthorized', { status: 401 }),
      ),
    ).rejects.toThrow(AnalyticsSqlError);

    await expect(
      queryAnalyticsFrames(
        { accountId: 'acct', apiToken: 'tok' },
        { budget: 16.6, limit: 10 },
        async () =>
          new Response(JSON.stringify({ errors: [{ message: 'bad sql' }] }), { status: 200 }),
      ),
    ).rejects.toThrow(AnalyticsSqlError);
  });

  it('aborts the request when timeoutMs elapses', async () => {
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new Error('aborted'));
        });
      });

    await expect(
      queryAnalyticsFrames(
        { accountId: 'acct', apiToken: 'tok', timeoutMs: 20 },
        { budget: 16.6, limit: 10 },
        slowFetch,
      ),
    ).rejects.toThrow(/timed out/i);
  });

  it('clamps oversized timeoutMs instead of overflowing 32-bit timers', async () => {
    const immediateFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ data: [] }), { status: 200 });
    await expect(
      queryAnalyticsFrames(
        { accountId: 'acct', apiToken: 'tok', timeoutMs: 1e15 },
        { budget: 16.6, limit: 10 },
        immediateFetch,
      ),
    ).resolves.toEqual([]);
  });

  it('guards nullish env/config/filter, rejects invalid SQL column identifiers, clamps >32-bit timeoutMs, and skips non-object rows', async () => {
    expect(hasAnalyticsEngineConfig(null as never)).toBe(false);
    expect(() => resolveDataset(123 as unknown as string)).toThrow(AnalyticsSqlError);
    expect(() => escapeSqlString(123 as unknown as string)).toThrow(AnalyticsSqlError);
    expect(() => buildNameClause('blob2; DROP TABLE x', 'frame')).toThrow(AnalyticsSqlError);
    expect(() => buildNameClause('blob2', null as unknown as string)).toThrow(AnalyticsSqlError);
    expect(() => buildFramesSql(null as never)).toThrow(AnalyticsSqlError);
    expect(() => buildPerfSql(null as never)).toThrow(AnalyticsSqlError);
    expect(() => buildCountsSql(null as never)).toThrow(AnalyticsSqlError);

    await expect(queryAnalyticsFrames(null as never, { budget: 16.6, limit: 5 })).rejects.toThrow(
      AnalyticsSqlError,
    );
    await expect(
      queryAnalyticsFrames({ accountId: 'acct', apiToken: 'tok' }, null as never),
    ).rejects.toThrow(AnalyticsSqlError);

    // Sparse / nullish errors entry never throws TypeError on JSON.stringify(undefined).slice().
    await expect(
      queryAnalyticsFrames(
        { accountId: 'acct', apiToken: 'tok' },
        { budget: 16.6, limit: 5 },
        async () => new Response(JSON.stringify({ errors: [null] }), { status: 200 }),
      ),
    ).rejects.toThrow(AnalyticsSqlError);

    // Oversized timeoutMs (> 2^31 - 1 ms) does not overflow Node 32-bit setTimeout to 1 ms,
    // and non-object rows in `data` are filtered cleanly instead of crashing.
    const rows = await queryAnalyticsCounts(
      { accountId: 'acct', apiToken: 'tok', timeoutMs: 1e15 },
      { limit: 10 },
      async () =>
        new Response(
          JSON.stringify({
            data: [
              null,
              'bad',
              ['array'],
              { thread: 'sim', name: 'ticks', build: 'b1', gpu: 'g', ring: 'r', t: 10, value: 4 },
            ],
          }),
          { status: 200 },
        ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.value).toBe(4);

    // Oversized Analytics Engine responses (Content-Length or streamed) must abort cleanly.
    let cancelled = false;
    await expect(
      queryAnalyticsCounts({ accountId: 'acct', apiToken: 'tok' }, { limit: 10 }, async () => {
        const stream = new ReadableStream({
          pull(c) {
            c.enqueue(new Uint8Array(64));
          },
          cancel() {
            cancelled = true;
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Length': String(9 * 1024 * 1024) },
        });
      }),
    ).rejects.toThrow(/exceeds/i);
    expect(cancelled).toBe(true);
    expect(() => buildCountsSql([] as never)).toThrow(AnalyticsSqlError);
  });
});
