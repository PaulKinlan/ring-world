import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../env.ts';
import { handleAdmin } from './admin.ts';
import { buildPerfCommandCenterData, renderAdminPerfPage } from './admin-perf.ts';

const here = dirname(fileURLToPath(import.meta.url));
const collectorRoot = join(here, '..', '..');

function makeDb(): { db: D1Database; sqlite: DatabaseSync; close: () => void } {
  const sqlite = new DatabaseSync(':memory:');
  for (const mig of [
    '2026-12-08-initial.sql',
    '2026-12-08-resolved-stack.sql',
    '2026-12-09-shared-world.sql',
    '2026-12-09-shared-edits.sql',
    '2026-12-10-collector-perf-indexes.sql',
    '2026-12-12-perf-runs.sql',
  ]) {
    sqlite.exec(readFileSync(join(collectorRoot, 'migrations', mig), 'utf8'));
  }

  const wrap = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind(...values: unknown[]) {
        return wrap(
          sql,
          values.map((v) => (v === undefined ? null : (v as SQLInputValue))),
        );
      },
      async run() {
        const res = sqlite.prepare(sql).run(...params);
        return {
          success: true,
          meta: { changes: Number(res.changes), last_row_id: Number(res.lastInsertRowid) },
          results: [],
        };
      },
      async first<T>() {
        return (sqlite.prepare(sql).get(...params) as T | undefined) ?? null;
      },
      async all<T>() {
        return { success: true, meta: {}, results: sqlite.prepare(sql).all(...params) as T[] };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare(sql: string) {
      return wrap(sql);
    },
    async batch(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;

  return { db, sqlite, close: () => sqlite.close() };
}

function makeEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('') },
    OBS_DB: db,
    RL_TELEMETRY_ID: { limit: async () => ({ success: true }) },
    RL_TELEMETRY_IP: { limit: async () => ({ success: true }) },
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
    ...overrides,
  };
}

function seedPerfTelemetry(sqlite: DatabaseSync): void {
  const t1 = 1_700_000_000_000;
  const t2 = 1_700_000_600_000;

  const insHist = sqlite.prepare(
    'INSERT INTO hists (id, received_at, session, thread, name, t, count, p50, p95, p99, max, build, gpu, address) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  // Build A (baseline) + Build B (>5% p95 regression on render.interval)
  insHist.run(
    'h1',
    t1,
    's1',
    'render',
    'render.interval',
    t1,
    300,
    16.0,
    18.0,
    21.0,
    25.0,
    'build-aaa',
    'apple',
    '/',
  );
  insHist.run(
    'h2',
    t2,
    's2',
    'render',
    'render.interval',
    t2,
    300,
    16.5,
    22.0,
    27.0,
    32.0,
    'build-bbb',
    'apple',
    '/',
  );
  // Cold-boot stages
  insHist.run(
    'h3',
    t1,
    's1',
    'main',
    'boot.wasm',
    t1,
    10,
    42.0,
    68.0,
    80.0,
    90.0,
    'build-aaa',
    'apple',
    '/',
  );
  insHist.run(
    'h4',
    t2,
    's2',
    'main',
    'boot.first_frame',
    t2,
    10,
    520.0,
    740.0,
    810.0,
    890.0,
    'build-bbb',
    'apple',
    '/',
  );
  // GPU passes
  insHist.run(
    'h5',
    t2,
    's2',
    'render',
    'gpu.terrain',
    t2,
    300,
    1.4,
    2.4,
    3.0,
    3.8,
    'build-bbb',
    'apple',
    '/',
  );
  insHist.run(
    'h6',
    t2,
    's2',
    'render',
    'gpu.sky',
    t2,
    300,
    0.4,
    0.9,
    1.1,
    1.4,
    'build-bbb',
    'apple',
    '/',
  );

  const insCount = sqlite.prepare(
    'INSERT INTO counts (id, received_at, session, thread, name, t, value, build, address) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  insCount.run('c1', t2, 's2', 'render', 'quality.downshift', t2, 3, 'build-bbb', '/');
  insCount.run('c2', t2, 's2', 'main', 'pressure.memory', t2, 1, 'build-bbb', '/');

  const insRun = sqlite.prepare(
    'INSERT INTO perf_runs (id, received_at, build, source, device_class, gpu_vendor, gpu_arch, scene_id, quality, fps_p50, frame_p50_ms, frame_p95_ms, frame_p99_ms, worst_ms, over20_ratio, cold_boot_ms, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  insRun.run(
    'r1',
    t1 + 50,
    'build-aaa',
    'phone',
    'phone',
    'apple',
    'apple-gpu',
    'phone-walk',
    'low',
    60,
    16.6,
    18.5,
    20.1,
    24.0,
    0.03,
    1100,
    '{"scene":"phone-walk"}',
  );
  insRun.run(
    'r2',
    t2 + 50,
    'build-bbb',
    'phone',
    'desktop',
    'nvidia',
    'ada',
    'phone-walk',
    'high',
    58,
    17.2,
    22.5,
    26.0,
    31.0,
    0.12,
    980,
    '{"scene":"phone-walk"}',
  );
}

describe('buildPerfCommandCenterData', () => {
  it('aggregates D1 hists, counts, and perf_runs by build/gpu/device and flags >5% p95 regressions', async () => {
    const { db, sqlite, close } = makeDb();
    try {
      seedPerfTelemetry(sqlite);

      const byBuild = await buildPerfCommandCenterData(db, makeEnv(db), {
        db: 'prod',
        limit: 50,
        groupBy: 'build',
      });
      expect(byBuild.source).toBe('d1');
      expect(byBuild.builds.length).toBeGreaterThanOrEqual(2);
      const bbb = byBuild.builds.find((b) => b.key === 'build-bbb');
      const aaa = byBuild.builds.find((b) => b.key === 'build-aaa');
      expect(aaa).toBeDefined();
      expect(bbb).toBeDefined();
      expect(bbb?.regressed).toBe(true);
      expect((bbb?.regressionPct ?? 0) > 5).toBe(true);

      expect(byBuild.coldBootWaterfall.map((s) => s.stage)).toContain('boot.wasm');
      expect(byBuild.coldBootWaterfall.map((s) => s.stage)).toContain('boot.first_frame');
      expect(byBuild.gpuPasses.find((g) => g.pass === 'gpu.terrain')?.budgetMs).toBeGreaterThan(0);
      expect(byBuild.qualityDownshifts.totalDownshifts).toBe(3);
      expect(byBuild.qualityDownshifts.pressureEvents).toBe(1);
      expect(byBuild.recentRuns).toHaveLength(2);

      const byGpu = await buildPerfCommandCenterData(db, makeEnv(db), {
        db: 'prod',
        limit: 50,
        groupBy: 'gpu',
      });
      expect(byGpu.groupBy).toBe('gpu');
      expect(byGpu.builds.map((b) => b.key)).toEqual(expect.arrayContaining(['apple', 'nvidia']));

      const byDevice = await buildPerfCommandCenterData(db, makeEnv(db), {
        db: 'prod',
        limit: 50,
        groupBy: 'device',
      });
      expect(byDevice.groupBy).toBe('device');
      expect(byDevice.builds.map((b) => b.key)).toEqual(
        expect.arrayContaining(['phone', 'desktop']),
      );
    } finally {
      close();
    }
  });

  it('queries Analytics Engine in prod and falls back cleanly to D1 when AE errors or is unconfigured', async () => {
    const { db, sqlite, close } = makeDb();
    try {
      seedPerfTelemetry(sqlite);
      const prodEnv = makeEnv(db, {
        ENV: 'prod',
        CF_ACCOUNT_ID: 'acc-123',
        AE_API_TOKEN: 'tok-xyz',
      });

      const okFetch = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: [
                {
                  build: 'build-ae-1',
                  gpu: 'apple',
                  name: 'render.interval',
                  thread: 'render',
                  windows: 12,
                  samples: 3600,
                  p50: 15.8,
                  p95: 17.5,
                  p99: 19.2,
                  max: 24.0,
                },
                {
                  build: 'build-ae-1',
                  gpu: 'apple',
                  name: 'gpu.terrain',
                  thread: 'render',
                  windows: 12,
                  samples: 3600,
                  p50: 1.2,
                  p95: 1.9,
                  p99: 2.3,
                  max: 3.1,
                },
              ],
            }),
            { status: 200 },
          ),
      );

      const aeData = await buildPerfCommandCenterData(
        db,
        prodEnv,
        { db: 'prod', limit: 50, groupBy: 'build' },
        okFetch as unknown as typeof fetch,
      );
      expect(aeData.source).toBe('analytics-engine');
      expect(okFetch).toHaveBeenCalled();
      expect(aeData.builds.some((b) => b.key === 'build-ae-1')).toBe(true);

      const failingFetch = vi.fn(async () => new Response('boom', { status: 503 }));
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const fallbackData = await buildPerfCommandCenterData(
        db,
        prodEnv,
        { db: 'prod', limit: 50, groupBy: 'build' },
        failingFetch as unknown as typeof fetch,
      );
      errSpy.mockRestore();
      expect(fallbackData.source).toBe('d1');
      expect(fallbackData.builds.some((b) => b.key === 'build-bbb')).toBe(true);
    } finally {
      close();
    }
  });
});

describe('GET /admin/perf and /admin/api/perf/center access control', () => {
  it('returns 404 with X-Robots-Tag: noindex outside ENV=dev when Access JWT is absent', async () => {
    const { db, close } = makeDb();
    try {
      const prodEnv = makeEnv(db, {
        ENV: 'prod',
        ACCESS_TEAM_DOMAIN: 'example.cloudflareaccess.com',
        ACCESS_AUD: 'aud-123',
      });
      const res = await handleAdmin(new Request('https://arcward.app/admin/perf'), prodEnv);
      expect(res.status).toBe(404);
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex');

      const apiRes = await handleAdmin(
        new Request('https://arcward.app/admin/api/perf/center'),
        prodEnv,
      );
      expect(apiRes.status).toBe(404);
      expect(apiRes.headers.get('X-Robots-Tag')).toBe('noindex');
    } finally {
      close();
    }
  });

  it('serves /admin/perf HTML and /admin/api/perf/center JSON in ENV=dev', async () => {
    const { db, sqlite, close } = makeDb();
    try {
      seedPerfTelemetry(sqlite);
      const devEnv = makeEnv(db, { ENV: 'dev' });

      const htmlRes = await handleAdmin(new Request('https://arcward.app/admin/perf'), devEnv);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('Content-Type')).toContain('text/html');
      expect(htmlRes.headers.get('X-Robots-Tag')).toBe('noindex');
      const html = await htmlRes.text();
      expect(html).toContain('/admin/api/perf/center');
      expect(renderAdminPerfPage('local dev', 'dev')).toContain('Cold-Boot Waterfall');

      const apiRes = await handleAdmin(
        new Request('https://arcward.app/admin/api/perf/center?groupBy=build'),
        devEnv,
      );
      expect(apiRes.status).toBe(200);
      const data = (await apiRes.json()) as { source: string; builds: unknown[] };
      expect(data).toMatchObject({ untrusted: expect.stringMatching(/untrusted telemetry/i) });
      expect(data.source).toBe('d1');
      expect(data.builds.length).toBeGreaterThanOrEqual(2);

      const perfGrouped = await handleAdmin(
        new Request('https://arcward.app/admin/api/perf?groupBy=gpu'),
        devEnv,
      );
      expect(perfGrouped.status).toBe(200);
      const gpuData = (await perfGrouped.json()) as { groupBy: string; builds: unknown[] };
      expect(gpuData).toMatchObject({ untrusted: expect.stringMatching(/untrusted telemetry/i) });
      expect(gpuData.groupBy).toBe('gpu');
      expect(gpuData.builds.length).toBeGreaterThanOrEqual(2);
    } finally {
      close();
    }
  });
});
