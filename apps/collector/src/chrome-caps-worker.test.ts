import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Env } from './env.ts';
import { handleAdminApi } from './routes/admin-api.ts';
import { batch } from './test/samples.ts';
import { startTestWorker, type TestWorker } from './test/worker.ts';

describe('Chrome Capabilities telemetry in live workerd + D1 & AE', () => {
  let capWorker: TestWorker;

  beforeAll(async () => {
    capWorker = await startTestWorker();
    const postObs = async (
      session: string,
      build: string,
      records: Parameters<typeof batch>[0],
    ) => {
      const payload = batch(records, session);
      payload.ctx.build = build;
      const res = await capWorker.fetch('/_/obs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(204);
    };

    await postObs('cap-s1', 'cap-b1', [
      { k: 'count', th: 'main', t: 10, n: 'storage.persist.attempt', v: 1 },
      { k: 'count', th: 'main', t: 11, n: 'storage.persist.granted', v: 1 },
      {
        k: 'event',
        th: 'main',
        t: 11,
        n: 'storage.persist',
        d: { outcome: 'granted', granted: true, trigger: 'auto', reason: 'world-saved' },
      },
      {
        k: 'event',
        th: 'main',
        t: 12,
        n: 'client.cpu_performance',
        d: { tier: 3, label: 'high', supported: true, hardwareConcurrency: 8 },
      },
      { k: 'count', th: 'main', t: 20, n: 'web.pressure.state', v: 0 },
      { k: 'count', th: 'main', t: 21, n: 'web.pressure.state', v: 0 },
      { k: 'count', th: 'main', t: 22, n: 'web.pressure.state', v: 2 },
      { k: 'count', th: 'main', t: 22, n: 'web.pressure.transitions', v: 1 },
      {
        k: 'event',
        th: 'main',
        t: 20,
        n: 'web.pressure.start',
        d: { state: 'nominal', level: 0, source: 'cpu' },
      },
      {
        k: 'event',
        th: 'main',
        t: 22,
        n: 'web.pressure.change',
        d: { from: 'nominal', to: 'serious', level: 2, source: 'cpu' },
      },
    ]);

    await postObs('cap-s2', 'cap-b1', [
      { k: 'count', th: 'main', t: 10, n: 'storage.persist.attempt', v: 1 },
      { k: 'count', th: 'main', t: 11, n: 'storage.persist.denied', v: 1 },
      {
        k: 'event',
        th: 'main',
        t: 11,
        n: 'storage.persist',
        d: { outcome: 'denied', granted: false, trigger: 'manual', reason: 'player-prompt' },
      },
      {
        k: 'event',
        th: 'main',
        t: 12,
        n: 'client.cpu_performance',
        d: { tier: 1, label: 'low', supported: true, hardwareConcurrency: 4 },
      },
      {
        k: 'event',
        th: 'render',
        t: 15,
        n: 'render.fatal',
        d: { reason: 'No WebGPU adapter', category: 'no-adapter' },
      },
      { k: 'count', th: 'main', t: 16, n: 'web.gpu.compat_only', v: 1 },
      {
        k: 'event',
        th: 'main',
        t: 16,
        n: 'web.gpu.compat',
        d: {
          reason: 'No WebGPU adapter',
          category: 'no-adapter',
          found: true,
          compatOnly: true,
          core: false,
          vendor: 'intel',
          architecture: 'gen-12',
          device: 'iris-xe',
          description: 'Intel Iris Xe GLES compat',
        },
      },
    ]);

    await postObs('cap-s3', 'cap-b2', [
      { k: 'count', th: 'main', t: 10, n: 'storage.persist.already_granted', v: 1 },
      {
        k: 'event',
        th: 'main',
        t: 10,
        n: 'storage.persist',
        d: { outcome: 'already-granted', granted: true, trigger: 'auto', reason: 'boot' },
      },
      {
        k: 'event',
        th: 'main',
        t: 12,
        n: 'client.cpu_performance',
        d: { tier: 0, label: 'unknown', supported: false, hardwareConcurrency: null },
      },
      {
        k: 'event',
        th: 'render',
        t: 15,
        n: 'render.fatal',
        d: { reason: 'requestDevice rejected', category: 'device-create' },
      },
      {
        k: 'event',
        th: 'main',
        t: 16,
        n: 'web.gpu.compat',
        d: {
          reason: 'requestDevice rejected',
          category: 'device-create',
          found: false,
          compatOnly: false,
          core: false,
        },
      },
    ]);
  });

  afterAll(async () => {
    await capWorker?.dispose();
  });

  it('serves Chrome Capabilities on /admin/api/capabilities and /admin/api/summary with build/session filtering', async () => {
    const capRes = await capWorker.fetch('/admin/api/capabilities?db=prod&since=24h');
    expect(capRes.status).toBe(200);
    const cap = (await capRes.json()) as Record<string, unknown>;
    expect(cap.countsSource).toBe('d1');
    expect(cap.storagePersist).toMatchObject({
      attempts: 2,
      granted: 1,
      denied: 1,
      alreadyGranted: 1,
      grantRatePct: 50,
      effectivePersistedPct: 66.7,
    });
    expect(cap.cpuPerformance).toMatchObject({
      samples: 3,
      supportedCount: 2,
      unsupportedCount: 1,
      supportRatePct: 66.7,
      hardwareConcurrency: { samples: 2, min: 4, max: 8, avg: 6 },
    });
    expect(cap.computePressure).toMatchObject({
      sessions: 1,
      startEvents: 1,
      changeEvents: 1,
      transitionsMetric: 1,
      stateSamples: 3,
      avgLevel: 0.67,
      maxLevel: 2,
    });
    expect(cap.webgpuCompat).toMatchObject({
      probes: 2,
      compatOnlyCount: 1,
      coreSupportedCount: 0,
      noneFoundCount: 1,
      renderFatalTotal: 2,
      renderFatalEligible: 2,
      rescuableSharePct: 50,
    });
    expect(Array.isArray(cap.recentEvents)).toBe(true);

    // Filter by build cap-b2
    const b2Res = await capWorker.fetch('/admin/api/capabilities?db=prod&since=24h&build=cap-b2');
    expect(b2Res.status).toBe(200);
    const b2 = (await b2Res.json()) as Record<string, unknown>;
    expect(b2.storagePersist).toMatchObject({
      attempts: 0,
      granted: 0,
      alreadyGranted: 1,
      grantRatePct: null,
      effectivePersistedPct: 100,
    });
    expect(b2.cpuPerformance).toMatchObject({ samples: 1, supportedCount: 0, unsupportedCount: 1 });

    // Filter by session cap-s1
    const s1Res = await capWorker.fetch('/admin/api/capabilities?db=prod&since=24h&session=cap-s1');
    expect(s1Res.status).toBe(200);
    const s1 = (await s1Res.json()) as Record<string, unknown>;
    expect(s1.storagePersist).toMatchObject({ attempts: 1, granted: 1, grantRatePct: 100 });
    expect(s1.webgpuCompat).toMatchObject({ probes: 0, renderFatalEligible: 0 });

    // /admin/api/summary embeds capabilities block cleanly
    const sumRes = await capWorker.fetch('/admin/api/summary?db=prod&since=24h');
    expect(sumRes.status).toBe(200);
    const sum = (await sumRes.json()) as { capabilities: Record<string, unknown> };
    expect(sum.capabilities.storagePersist).toMatchObject({
      grantRatePct: 50,
      effectivePersistedPct: 66.7,
    });
    expect(sum.capabilities.webgpuCompat).toMatchObject({
      compatOnlyCount: 1,
      rescuableSharePct: 50,
    });
    expect((sum.capabilities as { recentEvents?: unknown }).recentEvents).toBeUndefined();

    // Bad query validation
    const badRes = await capWorker.fetch('/admin/api/capabilities?since=bogus');
    expect(badRes.status).toBe(400);
  });

  it('merges Analytics Engine capability counts cleanly and falls back to D1 when AE fails', async () => {
    const now = 1_700_000_000_000;
    const mockDb = {
      prepare: (sql: string) => ({
        bind: (..._args: unknown[]) => ({
          first: async () => ({ n: 0 }),
          all: async () => {
            if (sql.includes('FROM events')) {
              return {
                results: [
                  {
                    received_at: now - 5000,
                    session: 'prod-s1',
                    build: 'prod-b1',
                    name: 'web.gpu.compat',
                    data_json: JSON.stringify({
                      category: 'no-adapter',
                      found: true,
                      compatOnly: true,
                      core: false,
                      vendor: 'amd',
                    }),
                  },
                  {
                    received_at: now - 6000,
                    session: 'prod-s1',
                    build: 'prod-b1',
                    name: 'render.fatal',
                    data_json: JSON.stringify({ category: 'no-adapter', reason: 'no adapter' }),
                  },
                ],
              };
            }
            return { results: [] };
          },
        }),
      }),
    } as unknown as D1Database;

    const prodEnv: Env = {
      ASSETS: {} as Fetcher,
      ISOLATION_MODE: 'enforce',
      ENV: 'prod',
      CF_ACCOUNT_ID: 'acct-test',
      AE_API_TOKEN: 'tok-test',
      OBS_DB: mockDb,
      OBS_DB_PREVIEW: mockDb,
    };

    const aeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          data: [
            { name: 'storage.persist.attempt', bucketValue: 1, samples: 10, total: 10 },
            { name: 'storage.persist.granted', bucketValue: 1, samples: 7, total: 7 },
            { name: 'storage.persist.denied', bucketValue: 1, samples: 3, total: 3 },
            { name: 'web.pressure.state', bucketValue: 0, samples: 8, total: 0 },
            { name: 'web.pressure.state', bucketValue: 2, samples: 2, total: 4 },
            { name: 'web.pressure.transitions', bucketValue: 1, samples: 3, total: 3 },
            { name: 'web.gpu.compat_only', bucketValue: 1, samples: 1, total: 1 },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const aeRes = await handleAdminApi(
      new Request('https://arcward.app/admin/api/capabilities?db=prod&since=24h'),
      prodEnv,
      now,
      aeFetch,
    );
    expect(aeRes.status).toBe(200);
    const aeJson = (await aeRes.json()) as Record<string, unknown>;
    expect(aeJson.countsSource).toBe('analytics-engine');
    expect(aeJson.storagePersist).toMatchObject({
      attempts: 10,
      granted: 7,
      denied: 3,
      grantRatePct: 70,
    });
    expect(aeJson.computePressure).toMatchObject({
      stateSamples: 10,
      transitionsMetric: 3,
      avgLevel: 0.4,
      maxLevel: 2,
    });
    expect(aeJson.webgpuCompat).toMatchObject({
      probes: 1,
      compatOnlyCount: 1,
      renderFatalEligible: 1,
      rescuableSharePct: 100,
    });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failRes = await handleAdminApi(
        new Request('https://arcward.app/admin/api/capabilities?db=prod&since=24h'),
        prodEnv,
        now,
        async () => new Response('AE error', { status: 500 }),
      );
      expect(failRes.status).toBe(200);
      const failJson = (await failRes.json()) as Record<string, unknown>;
      expect(failJson.countsSource).toBe('d1');
      expect(failJson.analyticsFallback).toBe(true);
      expect(failJson.webgpuCompat).toMatchObject({ compatOnlyCount: 1, rescuableSharePct: 100 });
    } finally {
      errSpy.mockRestore();
    }
  });
});
