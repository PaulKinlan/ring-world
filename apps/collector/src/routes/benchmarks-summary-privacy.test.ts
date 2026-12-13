// Privacy & red-team regression suite for `GET /_/benchmarks/summary` (#5628, Design 32 & 69 §3.4).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import {
  BENCHMARKS_SUMMARY_ENDPOINT,
  CANONICAL_GPU_VENDORS,
  canonicalizeGpuVendor,
  handleBenchmarksSummary,
  MIN_ANONYMITY_K,
  type PublicBenchmarksSummaryResponse,
} from './benchmarks-summary.ts';

const here = dirname(fileURLToPath(import.meta.url));
const collectorRoot = join(here, '..', '..');

const FIXED_NOW = Date.UTC(2026, 11, 13, 18, 0, 0);
const DAY_MS = 86_400_000;

const FORBIDDEN_RESPONSE_KEYS = new Set([
  'id',
  'session',
  'ip',
  'userAgent',
  'user_agent',
  'address',
  'ring',
  'build',
  'payload_json',
  'payloadJson',
  'error',
  'stack',
  'scene_id',
  'sceneId',
  'gpu_arch',
  'gpuArch',
  'received_at',
  'receivedAt',
]);

function makeSqliteD1(): {
  sqlite: DatabaseSync;
  db: D1Database;
  executedSql: string[];
  close: () => void;
} {
  const sqlite = new DatabaseSync(':memory:');
  for (const mig of ['2026-12-08-initial.sql', '2026-12-12-perf-runs.sql']) {
    sqlite.exec(readFileSync(join(collectorRoot, 'migrations', mig), 'utf8'));
  }
  const executedSql: string[] = [];

  const wrap = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind(...values: unknown[]) {
        return wrap(sql, values as SQLInputValue[]);
      },
      async first<T>() {
        executedSql.push(sql);
        const row = sqlite.prepare(sql).get(...params) as T | undefined;
        return row ?? null;
      },
      async all<T>() {
        executedSql.push(sql);
        const results = sqlite.prepare(sql).all(...params) as T[];
        return { results, success: true, meta: { changes: 0 } };
      },
      async run() {
        executedSql.push(sql);
        const info = sqlite.prepare(sql).run(...params);
        return {
          results: [],
          success: true,
          meta: {
            changed_db: Number(info.changes) > 0,
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
        };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare(sql: string) {
      return wrap(sql);
    },
  } as unknown as D1Database;

  return { sqlite, db, executedSql, close: () => sqlite.close() };
}

function makeEnv(db: D1Database): Env {
  return {
    ASSETS: {} as Fetcher,
    OBS_DB: db,
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
  };
}

function collectKeysAndStrings(value: unknown, keys: string[], strings: string[]): void {
  if (typeof value === 'string') {
    strings.push(value);
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectKeysAndStrings(item, keys, strings);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    keys.push(k);
    collectKeysAndStrings(v, keys, strings);
  }
}

describe('GET /_/benchmarks/summary privacy & red-team guarantees (#5628)', () => {
  it('suppresses perf_runs buckets with 1..4 rows and emits only once count reaches k >= 5', async () => {
    const h = makeSqliteD1();
    try {
      const insert = h.sqlite.prepare(
        `INSERT INTO perf_runs (
           id, received_at, build, source, device_class, gpu_vendor, gpu_arch,
           scene_id, quality, fps_p50, frame_p50_ms, frame_p95_ms, frame_p99_ms,
           worst_ms, over20_ratio, cold_boot_ms, payload_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (let count = 1; count <= 4; count++) {
        insert.run(
          `run-${count}`,
          FIXED_NOW - DAY_MS,
          'build-canary-999',
          'phone',
          'phone',
          'qualcomm',
          'adreno-740-unique-sku',
          'secret-scene-42',
          'low',
          55 + count,
          18.0,
          20.0,
          22.0,
          25.0,
          0.02,
          1900,
          '{"canary":"alice@example.com"}',
        );

        const res = await handleBenchmarksSummary(
          new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`),
          makeEnv(h.db),
          { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as PublicBenchmarksSummaryResponse;
        expect(body.minK).toBe(MIN_ANONYMITY_K);
        expect(body.communityTiers).toEqual([]);
        expect(body.suppressedBuckets).toBe(1);
      }

      // 5th run crosses k >= 5 -> emitted cleanly
      insert.run(
        'run-5',
        FIXED_NOW - DAY_MS,
        'build-canary-999',
        'phone',
        'phone',
        'qualcomm',
        'adreno-740-unique-sku',
        'secret-scene-42',
        'low',
        60,
        16.6,
        18.1,
        19.5,
        21.0,
        0.01,
        1850,
        '{"canary":"alice@example.com"}',
      );
      const res5 = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`),
        makeEnv(h.db),
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
      );
      const body5 = (await res5.json()) as PublicBenchmarksSummaryResponse;
      expect(body5.communityTiers).toHaveLength(1);
      expect(body5.communityTiers[0]?.gpuVendor).toBe('qualcomm');
      expect(body5.communityTiers[0]?.runs).toBe(5);
      expect(body5.suppressedBuckets).toBe(0);
    } finally {
      h.close();
    }
  });

  it('defeats single-device and 4-device flush flooding in hists (requires >= 5 distinct sessions AND >= 100 samples)', async () => {
    const h = makeSqliteD1();
    try {
      const insert = h.sqlite.prepare(
        `INSERT INTO hists (
           id, received_at, session, thread, name, t, count, p50, p95, p99, max, build, gpu, address
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      // 100 windows from 1..4 distinct sessions (even across multiple raw GPU strings for the same vendor)
      for (let i = 0; i < 100; i++) {
        const sessionIndex = (i % 4) + 1; // only 4 distinct sessions!
        insert.run(
          `hist-flood-${i}`,
          FIXED_NOW - DAY_MS,
          `canary-session-${sessionIndex}`,
          'render',
          'render.interval',
          1000 + i,
          50,
          16.5,
          18.0,
          19.0,
          21.0,
          'build-canary-999',
          `Apple M${(i % 5) + 1}`,
          '/r/secret-ring-canary/aa-bb/1,2',
        );
      }

      const floodRes = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`),
        makeEnv(h.db),
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
      );
      const floodBody = (await floodRes.json()) as PublicBenchmarksSummaryResponse;
      expect(floodBody.rumGpuTiers).toEqual([]);
      expect(floodBody.suppressedBuckets).toBe(1);

      // 5 distinct sessions for Intel with only 95 total samples (< 100) -> still suppressed!
      for (let i = 0; i < 5; i++) {
        insert.run(
          `hist-intel-low-${i}`,
          FIXED_NOW - DAY_MS,
          `intel-sess-${i}`,
          'render',
          'render.frame',
          2000 + i,
          19,
          22.0,
          28.0,
          31.0,
          35.0,
          'build-canary-999',
          'Intel Iris Xe',
          '/r/secret-ring-canary/aa-bb/3,4',
        );
      }
      const lowSamplesRes = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`),
        makeEnv(h.db),
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
      );
      const lowSamplesBody = (await lowSamplesRes.json()) as PublicBenchmarksSummaryResponse;
      expect(lowSamplesBody.rumGpuTiers).toEqual([]);
      expect(lowSamplesBody.suppressedBuckets).toBe(2);

      // 5th distinct session for Apple + 5 more samples for Intel -> both now qualify!
      insert.run(
        'hist-apple-5th',
        FIXED_NOW - DAY_MS,
        'canary-session-5',
        'render',
        'render.interval',
        3000,
        50,
        16.5,
        18.0,
        19.0,
        21.0,
        'build-canary-999',
        'Apple M4',
        '/r/secret-ring-canary/aa-bb/5,6',
      );
      insert.run(
        'hist-intel-topup',
        FIXED_NOW - DAY_MS,
        'intel-sess-0',
        'render',
        'render.frame',
        3001,
        5,
        22.0,
        28.0,
        31.0,
        35.0,
        'build-canary-999',
        'Intel Iris Xe',
        '/r/secret-ring-canary/aa-bb/5,6',
      );

      const okRes = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`),
        makeEnv(h.db),
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
      );
      const okBody = (await okRes.json()) as PublicBenchmarksSummaryResponse;
      expect(okBody.suppressedBuckets).toBe(0);
      expect(okBody.rumGpuTiers.map((t) => t.gpuVendor)).toEqual(['apple', 'intel']);
    } finally {
      h.close();
    }
  });

  it('folds crafted XSS, PII emails, and unique hardware gpu_vendor strings into "other" and never echoes them', async () => {
    const crafted = [
      'alice@example.com (Apple M3)',
      '<script>alert("apple")</script>',
      'Custom-FPGA-Serial-99887766',
      'bob.smith@corp.internal',
      'javascript:alert(1)//nvidia',
    ];
    for (const raw of crafted) {
      expect(canonicalizeGpuVendor(raw)).toBe('other');
    }

    const h = makeSqliteD1();
    try {
      const insert = h.sqlite.prepare(
        `INSERT INTO perf_runs (
           id, received_at, build, source, device_class, gpu_vendor, gpu_arch,
           scene_id, quality, fps_p50, frame_p50_ms, frame_p95_ms, frame_p99_ms,
           worst_ms, over20_ratio, cold_boot_ms, payload_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const [i, rawVendor] of crafted.entries()) {
        insert.run(
          `crafted-${i}`,
          FIXED_NOW - DAY_MS,
          'canary-build-deadbeef',
          'phone',
          'phone',
          rawVendor,
          'canary-gpu-arch-xyz',
          'canary-scene-id',
          'low',
          50,
          20,
          24,
          26,
          30,
          0.15,
          2400,
          '{"email":"secret@canary.test","address":"/w/private-ring-99","session":"sess-canary-777"}',
        );
      }

      const res = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`),
        makeEnv(h.db),
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
      );
      expect(res.status).toBe(200);
      const rawText = await res.text();
      const body = JSON.parse(rawText) as PublicBenchmarksSummaryResponse;
      expect(body.communityTiers).toHaveLength(1);
      expect(body.communityTiers[0]?.gpuVendor).toBe('other');
      expect(CANONICAL_GPU_VENDORS).toContain(body.communityTiers[0]?.gpuVendor);

      // Deep recursive key & canary string scan
      const keys: string[] = [];
      const strings: string[] = [];
      collectKeysAndStrings(body, keys, strings);
      for (const k of keys) {
        expect(FORBIDDEN_RESPONSE_KEYS.has(k), `forbidden key leaked: ${k}`).toBe(false);
      }
      for (const canary of [
        'alice@example.com',
        '<script>',
        'Custom-FPGA',
        'bob.smith',
        'javascript:',
        'secret@canary.test',
        'private-ring-99',
        'sess-canary-777',
        'canary-build-deadbeef',
        'canary-gpu-arch-xyz',
        'canary-scene-id',
      ]) {
        expect(rawText).not.toContain(canary);
      }

      // Verify SQL queries never selected PII or sensitive columns from perf_runs or hists
      for (const sql of h.executedSql) {
        expect(sql).not.toMatch(/payload_json|scene_id|gpu_arch|address|\bbuild\b/i);
        const selectPart = sql.split(/\bFROM\b/i)[0] ?? '';
        const withoutCountDistinct = selectPart.replace(
          /COUNT\s*\(\s*DISTINCT\s+session\s*\)/gi,
          '',
        );
        expect(withoutCountDistinct).not.toMatch(/\b(id|session|received_at)\b/i);
      }
    } finally {
      h.close();
    }
  });

  it('rejects differencing and arbitrary filter query parameters with 400', async () => {
    const h = makeSqliteD1();
    try {
      const env = makeEnv(h.db);
      const attacks = [
        '?since=1700000000000',
        '?before=1700000000000',
        '?build=abc1234',
        '?session=sess-1',
        '?gpu=apple',
        '?deviceClass=phone',
        '?address=/r/foo/aa-bb/0,0',
        '?window=30d&since=123',
        '?window=30d&window=7d',
        '?foo=bar',
      ];
      for (const qs of attacks) {
        const res = await handleBenchmarksSummary(
          new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}${qs}`),
          env,
          { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
        );
        expect(res.status, qs).toBe(400);
        expect(res.headers.get('Cache-Control'), qs).toBe('no-store');
      }
      expect(h.executedSql).toEqual([]);
    } finally {
      h.close();
    }
  });

  it('folds crafted XSS/PII gpu strings in OBS_AE responses into "other" and drops below-floor buckets', async () => {
    const h = makeSqliteD1();
    try {
      const env: Env = {
        ...makeEnv(h.db),
        ENV: 'prod',
        CF_ACCOUNT_ID: 'acct-123',
        AE_API_TOKEN: 'tok-secret',
      };
      const fetchFn = (async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                gpu: '<script>alert("apple")</script>',
                windows: 30,
                samples: 600,
                p50: 16.5,
                p95: 18.0,
              },
              {
                gpu: 'alice@example.com',
                windows: 10,
                samples: 200,
                p50: 16.9,
                p95: 19.0,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as unknown as typeof fetch;

      const res = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`),
        env,
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1), fetchFn },
      );
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain('<script>');
      expect(text).not.toContain('alice@example.com');
      const body = JSON.parse(text) as PublicBenchmarksSummaryResponse;
      expect(body.rumGpuTiers).toHaveLength(1);
      expect(body.rumGpuTiers[0]?.gpuVendor).toBe('other');
      expect(body.rumGpuTiers[0]?.windows).toBe(40);
      expect(body.rumGpuTiers[0]?.samples).toBe(800);
    } finally {
      h.close();
    }
  });
});
