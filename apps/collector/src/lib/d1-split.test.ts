import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { testSession } from '../identity/fixtures.ts';
import { handlePush } from '../push/route.ts';
import { handleAdminApi } from '../routes/admin-api.ts';
import { handleAdminEmailApi } from '../routes/admin-email.ts';
import { handleBenchmarksSummary } from '../routes/benchmarks-summary.ts';
import { handleDevRecent } from '../routes/dev-recent.ts';
import { handleHealth } from '../routes/health.ts';
import { handleObs } from '../routes/obs.ts';
import { handlePerfRun } from '../routes/perf-run.ts';
import { handleReports } from '../routes/reports.ts';
import { handleWorld } from '../routes/world.ts';
import { batch, deprecation } from '../test/samples.ts';
import { isTelemetrySplit, telemetryDb, telemetryPreviewDb, worldDb } from './d1.ts';
import {
  D1_MAX_BYTES,
  D1_WARN_BYTES,
  inspectStorageSummary,
  measureD1Bytes,
} from './d1-storage.ts';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..');
function migrations(dir: string) {
  const path = join(collectorDir, dir);
  return readdirSync(path)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => readFileSync(join(path, f), 'utf8'));
}
const telemetrySchemaSql = migrations('migrations-telemetry').join('\n');
const fullMigrationsSql = migrations('migrations');

function createSqliteD1(sqlList: readonly string[]) {
  const sqlite = new DatabaseSync(':memory:');
  for (const sql of sqlList) sqlite.exec(sql);
  const queries: string[] = [];

  const mkStmt = (sql: string, params: unknown[] = []): D1PreparedStatement =>
    ({
      bind(...next: unknown[]) {
        return mkStmt(sql, next);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        queries.push(sql);
        const row = sqlite.prepare(sql).get(...(params as never[])) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        queries.push(sql);
        const results = sqlite.prepare(sql).all(...(params as never[])) as T[];
        return {
          results,
          success: true,
          meta: { duration: 0, changes: 0, changed_db: false, last_row_id: 0 },
        } as unknown as D1Result<T>;
      },
      async run(): Promise<D1Result> {
        queries.push(sql);
        const info = sqlite.prepare(sql).run(...(params as never[]));
        return {
          results: [],
          success: true,
          meta: {
            duration: 0,
            changes: Number(info.changes ?? 0),
            changed_db: Number(info.changes ?? 0) > 0,
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
        } as unknown as D1Result;
      },
      _sql: sql,
      _params: params,
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare: (sql: string) => mkStmt(sql, []),
    async batch(stmts: D1PreparedStatement[]) {
      const out: D1Result[] = [];
      for (const s of stmts) {
        out.push(await s.run());
      }
      return out;
    },
  } as unknown as D1Database;

  return {
    db,
    raw: sqlite,
    queries,
    close: () => sqlite.close(),
  };
}

function tableNames(raw: DatabaseSync): string[] {
  return (
    raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as Array<{ name: string }>
  ).map((r) => r.name);
}

function rowCount(raw: DatabaseSync, table: string): number {
  return (raw.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}

for (const [schema, sql] of [
  ['combined', fullMigrationsSql],
  ['telemetry', [telemetrySchemaSql]],
] as const) {
  it(`classifies small local navigations in both cohorts in ${schema} D1`, () => {
    const { raw, close } = createSqliteD1(sql);
    try {
      const event =
        raw.prepare(`INSERT INTO events (id, received_at, session, thread, name, t, data_json)
        VALUES (?, 1, ?, 'main', ?, 1, ?)`);
      for (const [ttfbMs, dclMs, bytes, automation] of [
        [2, 56, 3638, 'agent'],
        [5, 80, 4999, 'agent'],
        [6, 80, 4999, 'human'],
        [5, 81, 4999, 'human'],
        [5, 80, 5000, 'human'],
        [2, 56, 0, 'human'],
        [false, 56, 3638, 'human'],
        [2, undefined, 3638, 'human'],
      ] as const) {
        const session = `${ttfbMs}-${dclMs}-${bytes}`;
        const data = JSON.stringify({ ttfbMs, dclMs, bytes });
        event.run(session, session, 'navigation', data);
        const client = raw.prepare(
          'SELECT automation, browser FROM session_clients WHERE session = ?',
        );
        if (automation === 'agent') {
          expect(client.all(session)).toEqual([{ automation, browser: null }]);
        }
        event.run(
          `boot-${session}`,
          session,
          'obs.start',
          '{"automated":false,"browser":"Chrome/159"}',
        );
        expect(client.all(session)).toEqual([{ automation, browser: 'Chrome/159' }]);
        expect(
          raw.prepare('SELECT session FROM automated_markers WHERE session = ?').all(session),
        ).toEqual(automation === 'agent' ? [{ session }] : []);
      }
    } finally {
      close();
    }
  });

  it(`excludes high-concurrency probe boots from both player cohorts in ${schema} D1`, () => {
    const { raw, close } = createSqliteD1(sql);
    try {
      const boot =
        raw.prepare(`INSERT INTO events (id, received_at, session, thread, name, t, data_json)
        VALUES (?, 1, ?, 'main', 'obs.start', 1, ?)`);
      for (const [platform, hardwareConcurrency, automation] of [
        ['Android', 108, 'agent'],
        ['Android', 64, 'agent'],
        ['Android', 63, 'human'],
        ['Android', 10, 'human'],
        ['Android', 'unknown', 'human'],
        ['Linux', 128, 'human'],
        ['Windows', 16, 'human'],
        [undefined, 56, 'agent'],
        ['', 32, 'agent'],
        [undefined, 31, 'human'],
        ['', '56', 'human'],
      ] as const) {
        const session = `${platform}-${hardwareConcurrency}`;
        const data = { platform, hardwareConcurrency, automated: false, webdriver: false };
        boot.run(session, session, JSON.stringify(data));
        expect(
          raw.prepare('SELECT automation FROM session_clients WHERE session = ?').get(session),
        ).toEqual({ automation });
        expect(
          raw.prepare('SELECT session FROM automated_markers WHERE session = ?').all(session),
        ).toEqual(automation === 'agent' ? [{ session }] : []);
      }
    } finally {
      close();
    }
  });
}

describe('split telemetry vs world D1 routing (#6166)', () => {
  it('falls back cleanly to OBS_DB when neither TELEMETRY_DB nor WORLD_DB is bound', () => {
    const obs = { tag: 'obs' } as unknown as D1Database;
    const preview = { tag: 'preview' } as unknown as D1Database;
    const env = { ENV: 'prod', OBS_DB: obs, OBS_DB_PREVIEW: preview } as unknown as Env;

    expect(worldDb(env)).toBe(obs);
    expect(telemetryDb(env)).toBe(obs);
    expect(telemetryPreviewDb(env)).toBe(preview);
    expect(isTelemetrySplit(env)).toBe(false);
  });

  it('isolates all raw telemetry writes/reads into TELEMETRY_DB with zero world-DB cross-writes', async () => {
    const telemetry = createSqliteD1([telemetrySchemaSql]);
    const world = createSqliteD1(fullMigrationsSql);
    try {
      // Telemetry-only schema contains only telemetry tables and zero gameplay tables.
      expect(tableNames(telemetry.raw)).toEqual([
        'counts',
        'errors',
        'events',
        'hists',
        'perf_runs',
        'reports',
        'spans',
      ]);

      const env = {
        ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
        OBS_DB: world.db,
        TELEMETRY_DB: telemetry.db,
        ENV: 'dev',
        ISOLATION_MODE: 'enforce',
      } as unknown as Env;

      expect(isTelemetrySplit(env)).toBe(true);
      expect(telemetryDb(env)).toBe(telemetry.db);
      expect(worldDb(env)).toBe(world.db);

      const obsRes = await handleObs(
        new Request('https://arcward.app/_/obs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            batch(
              [
                {
                  k: 'event',
                  n: 'obs.start',
                  th: 'main',
                  t: 10,
                  d: { automated: true, browser: 'Chrome/145' },
                },
                { k: 'span', n: 'frame', th: 'render', t0: 10, d: 4.2 },
                { k: 'error', th: 'main', t: 11, msg: 'split-test-error' },
              ],
              'sess-split-1',
            ),
          ),
        }),
        env,
      );
      expect(obsRes.status).toBe(204);

      const repRes = await handleReports(
        new Request('https://arcward.app/_/reports', {
          method: 'POST',
          headers: { 'Content-Type': 'application/reports+json' },
          body: JSON.stringify([deprecation]),
        }),
        env,
      );
      expect(repRes.status).toBe(204);

      const perfRes = await handlePerfRun(
        new Request('https://arcward.app/_/perf-run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
          body: JSON.stringify({
            v: 1,
            run: 'split1',
            build: 'deadbeef1234',
            source: 'phone',
            deviceClass: 'phone',
            scene: 'phone-walk',
            address: '/r/amber-hollow?class=small&t=0.5',
            quality: 'low',
            durationS: 30,
            frames: 1800,
            fps: 60,
            avgFps: 59.8,
            p50: 16.6,
            p95: 19.2,
            p99: 21.4,
            worst: 25.0,
            over20: 0.04,
            firstFrameMs: 1420,
            adapter: { vendor: 'apple', architecture: 'apple-gpu', description: 'Apple GPU' },
          }),
        }),
        env,
      );
      expect(perfRes.status).toBe(201);

      // Gameplay + push + email writes go ONLY to worldDb (`OBS_DB` here), never `TELEMETRY_DB`.
      const session = await testSession(env);
      const worldRes = await handleWorld(
        new Request('https://arcward.app/_/w/amber-hollow/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.human },
          body: JSON.stringify({
            rs: 3,
            ru: -1,
            kind: 'cairn',
            action: 'place',
            entityId: 'cairn-split-1',
            clientOpId: 'op-split-1',
            authorId: 'guest:tavu-mirel',
            authorKind: 'human',
            simTimeS: 5,
            payload: {
              cairnKind: 'beacon',
              pos: { ts0: 12, s: 32.5, u: -18.25, h: 145.0 },
              phrase: {
                direction: 'spinward',
                subject: 'overlook',
                distance: '200m',
                glyph: 'arch',
              },
            },
          }),
        }),
        env,
      );
      expect(worldRes.status).toBe(201);

      const pushPair = (await crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        ['deriveBits'],
      )) as CryptoKeyPair;
      const pushP256dh = Buffer.from(
        (await crypto.subtle.exportKey('raw', pushPair.publicKey)) as ArrayBuffer,
      ).toString('base64url');
      const pushAuth = Buffer.from(new Uint8Array(16).fill(7)).toString('base64url');
      const pushRes = await handlePush(
        new Request('https://arcward.app/_/push/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            endpoint: 'https://fcm.googleapis.com/fcm/send/split-sub-1',
            expirationTime: null,
            keys: { p256dh: pushP256dh, auth: pushAuth },
          }),
        }),
        env,
      );
      expect(pushRes.status).toBe(201);

      const emailRes = await handleAdminEmailApi(
        new Request('https://arcward.app/admin/api/email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ address: 'ops@arcward.app', destination: 'owner@example.com' }),
        }),
        env,
        'admin@example.com',
      );
      expect(emailRes.status).toBe(200);

      // Zero telemetry rows in world DB; all telemetry rows landed in TELEMETRY_DB.
      expect(rowCount(telemetry.raw, 'events')).toBe(1);
      expect(rowCount(telemetry.raw, 'spans')).toBe(1);
      expect(rowCount(telemetry.raw, 'errors')).toBe(1);
      expect(rowCount(telemetry.raw, 'reports')).toBe(1);
      expect(rowCount(telemetry.raw, 'perf_runs')).toBe(1);

      expect(rowCount(world.raw, 'events')).toBe(0);
      expect(rowCount(world.raw, 'spans')).toBe(0);
      expect(rowCount(world.raw, 'errors')).toBe(0);
      expect(rowCount(world.raw, 'reports')).toBe(0);
      expect(rowCount(world.raw, 'perf_runs')).toBe(0);

      expect(rowCount(world.raw, 'world_ops')).toBe(1);
      expect(rowCount(world.raw, 'push_subscriptions')).toBe(1);
      expect(rowCount(world.raw, 'email_routes')).toBe(1);

      // Admin API, /_/dev/recent, and /health?db=1 work cleanly across split bindings.
      for (const endpoint of ['errors', 'events', 'slow']) {
        const response = await handleAdminApi(
          new Request(`https://arcward.app/admin/api/${endpoint}?automation=agent&budget=1`),
          env,
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          [endpoint === 'slow' ? 'frames' : 'rows']: [
            { session: 'sess-split-1', automation: 'agent', browser: 'Chrome/145' },
          ],
        });
      }

      const summaryRes = await handleAdminApi(
        new Request('https://arcward.app/admin/api/summary?since=all'),
        env,
      );
      expect(summaryRes.status).toBe(200);
      const summary = (await summaryRes.json()) as {
        totals: { events: number; spans: number; errors: number; reports: number };
        storage: {
          split: boolean;
          telemetry: { binding: string; bytes: number | null; overWarn: boolean };
          world?: { binding: string; bytes: number | null; overWarn: boolean };
          warnings: string[];
        };
      };
      expect(summary.totals).toMatchObject({ events: 1, spans: 1, errors: 1, reports: 1 });
      expect(summary.storage.split).toBe(true);
      expect(summary.storage.telemetry.binding).toBe('TELEMETRY_DB');
      expect(summary.storage.telemetry.bytes).toBeGreaterThan(0);
      expect(summary.storage.world?.binding).toBe('OBS_DB');
      expect(summary.storage.world?.bytes).toBeGreaterThan(0);
      expect(summary.storage.warnings).toEqual([]);

      const devRecentRes = await handleDevRecent(env);
      expect(devRecentRes.status).toBe(200);
      expect(await devRecentRes.text()).toContain('split-test-error');

      const healthRes = await handleHealth(new Request('https://arcward.app/health?db=1'), env);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toMatchObject({ ok: true, db: 'ok' });

      // Public /_/benchmarks/summary reads perf_runs and hists from TELEMETRY_DB, not OBS_DB.
      const benchNow = Date.now();
      for (let i = 0; i < 5; i++) {
        telemetry.raw
          .prepare(
            'INSERT INTO perf_runs (id, received_at, build, source, device_class, gpu_vendor, gpu_arch, scene_id, quality, fps_p50, frame_p50_ms, frame_p95_ms, frame_p99_ms, worst_ms, over20_ratio, cold_boot_ms, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            `pr-${i}`,
            benchNow - 1000,
            'deadbeef1234',
            'phone',
            'phone',
            'apple',
            'apple-gpu',
            'phone-walk',
            'low',
            60,
            16.6,
            19.2,
            21.4,
            25,
            0.04,
            1400,
            '{}',
          );
        telemetry.raw
          .prepare(
            'INSERT INTO hists (id, received_at, session, thread, name, t, count, p50, p95, p99, max, build, gpu, address) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            `h-${i}`,
            benchNow - 1000,
            `sess-bench-${i}`,
            'render',
            'render.frame',
            1000,
            120,
            12,
            16,
            18,
            20,
            'deadbeef1234',
            'apple',
            '/r/amber-hollow',
          );
      }
      const benchRes = await handleBenchmarksSummary(
        new Request('https://arcward.app/_/benchmarks/summary?window=7d'),
        env,
        { now: () => benchNow },
      );
      expect(benchRes.status).toBe(200);
      const benchBody = (await benchRes.json()) as {
        source: string;
        communityTiers: Array<{ gpuVendor: string; runs: number }>;
        rumGpuTiers: Array<{ gpuVendor: string; windows: number; samples: number }>;
      };
      expect(benchBody.source).toBe('d1');
      expect(benchBody.communityTiers).toMatchObject([{ gpuVendor: 'apple', runs: 6 }]);
      expect(benchBody.rumGpuTiers).toMatchObject([
        { gpuVendor: 'apple', windows: 5, samples: 600 },
      ]);
    } finally {
      telemetry.close();
      world.close();
    }
  });

  it('also supports WORLD_DB split where OBS_DB holds telemetry and WORLD_DB holds gameplay', async () => {
    const telemetry = createSqliteD1([telemetrySchemaSql]);
    const world = createSqliteD1(fullMigrationsSql);
    try {
      const env = {
        ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
        OBS_DB: telemetry.db,
        WORLD_DB: world.db,
        ENV: 'dev',
        ISOLATION_MODE: 'enforce',
      } as unknown as Env;

      expect(isTelemetrySplit(env)).toBe(true);
      expect(telemetryDb(env)).toBe(telemetry.db);
      expect(worldDb(env)).toBe(world.db);

      const obsRes = await handleObs(
        new Request('https://arcward.app/_/obs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            batch([{ k: 'span', n: 'frame', th: 'render', t0: 0, d: 2 }], 'sess-world-split'),
          ),
        }),
        env,
      );
      expect(obsRes.status).toBe(204);
      const session = await testSession(env);
      const worldRes = await handleWorld(
        new Request('https://arcward.app/_/w/amber-hollow/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.human },
          body: JSON.stringify({
            rs: 3,
            ru: -1,
            kind: 'cairn',
            action: 'place',
            entityId: 'cairn-w-1',
            clientOpId: 'op-w-1',
            authorId: 'guest:tavu-mirel',
            authorKind: 'human',
            simTimeS: 1,
            payload: {
              cairnKind: 'beacon',
              pos: { ts0: 12, s: 32.5, u: -18.25, h: 145.0 },
              phrase: {
                direction: 'spinward',
                subject: 'overlook',
                distance: '200m',
                glyph: 'arch',
              },
            },
          }),
        }),
        env,
      );
      expect(worldRes.status).toBe(201);

      expect(rowCount(telemetry.raw, 'spans')).toBe(1);
      expect(rowCount(world.raw, 'spans')).toBe(0);
      expect(rowCount(world.raw, 'world_ops')).toBe(1);
    } finally {
      telemetry.close();
      world.close();
    }
  });
});

describe('D1 size warning in /admin/api/summary (#6166)', () => {
  it('warns when telemetry or world DB exceeds warnBytes (~5 GiB)', async () => {
    const mockDb = (bytes: number) =>
      ({
        prepare: () => ({
          all: async () => ({ results: [{ bytes }], success: true, meta: {} }),
          first: async () => ({}),
        }),
      }) as unknown as D1Database;

    const env = {
      OBS_DB: mockDb(1_000_000),
      TELEMETRY_DB: mockDb(D1_WARN_BYTES + 1024),
      ENV: 'prod',
      ISOLATION_MODE: 'enforce',
    } as unknown as Env;

    const report = await inspectStorageSummary(env, 'prod', telemetryDb(env));
    expect(D1_WARN_BYTES).toBe(5 * 1024 * 1024 * 1024);
    expect(D1_MAX_BYTES).toBe(10 * 1024 * 1024 * 1024);
    expect(report.telemetry.overWarn).toBe(true);
    expect(report.world?.overWarn).toBe(false);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings[0]).toContain('TELEMETRY_DB');
    expect(report.warnings[0]).toContain('5.00 GiB warning threshold');
  });

  it('returns null bytes safely when a mock DB does not implement PRAGMA sizing', async () => {
    const broken = {
      prepare: () => ({
        all: async () => {
          throw new Error('unsupported pragma');
        },
        first: async () => {
          throw new Error('unsupported pragma');
        },
      }),
    } as unknown as D1Database;
    expect(await measureD1Bytes(broken)).toBeNull();
  });
});
