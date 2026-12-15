// Unit & SQLite-backed D1 tests for `GET /_/benchmarks/summary` (#5628, Design 69 §3.4).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../env.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import {
  BENCHMARKS_SUMMARY_ENDPOINT,
  type BenchmarksSummaryOptions,
  CANONICAL_GPU_VENDORS,
  type CanonicalGpuVendor,
  canonicalizeGpuVendor,
  handleBenchmarksSummary,
  MIN_AE_SAMPLES,
  MIN_AE_WINDOWS,
  MIN_ANONYMITY_K,
  type PublicBenchmarksSummaryResponse,
} from './benchmarks-summary.ts';

const here = dirname(fileURLToPath(import.meta.url));
const collectorRoot = join(here, '..', '..');

const FIXED_NOW = Date.UTC(2026, 11, 13, 18, 0, 0);
const DAY_MS = 86_400_000;

interface SqliteD1Harness {
  sqlite: DatabaseSync;
  db: D1Database;
  prepareSpy: ReturnType<typeof vi.fn>;
  close: () => void;
}

function makeSqliteD1(
  migrations: readonly string[] = ['2026-12-08-initial.sql', '2026-12-12-perf-runs.sql'],
): SqliteD1Harness {
  const sqlite = new DatabaseSync(':memory:');
  for (const mig of migrations) {
    sqlite.exec(readFileSync(join(collectorRoot, 'migrations', mig), 'utf8'));
  }

  const wrap = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind(...values: unknown[]) {
        return wrap(sql, values as SQLInputValue[]);
      },
      async first<T>() {
        const row = sqlite.prepare(sql).get(...params) as T | undefined;
        return row ?? null;
      },
      async all<T>() {
        const results = sqlite.prepare(sql).all(...params) as T[];
        return { results, success: true, meta: { changes: 0 } };
      },
      async run() {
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

  const prepareSpy = vi.fn((sql: string) => wrap(sql));
  const db = {
    prepare: prepareSpy,
  } as unknown as D1Database;

  return {
    sqlite,
    db,
    prepareSpy,
    close: () => sqlite.close(),
  };
}

function makeEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: {} as Fetcher,
    OBS_DB: db,
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
    ...overrides,
  };
}

function insertPerfRun(
  sqlite: DatabaseSync,
  overrides: Partial<{
    id: string;
    received_at: number;
    build: string;
    source: string;
    device_class: string;
    gpu_vendor: string;
    gpu_arch: string;
    scene_id: string;
    quality: string;
    fps_p50: number;
    frame_p50_ms: number;
    frame_p95_ms: number;
    frame_p99_ms: number;
    worst_ms: number;
    over20_ratio: number;
    cold_boot_ms: number | null;
    payload_json: string;
  }> = {},
): void {
  const row = {
    id: overrides.id ?? crypto.randomUUID(),
    received_at: overrides.received_at ?? FIXED_NOW - DAY_MS,
    build: overrides.build ?? 'abc1234',
    source: overrides.source ?? 'phone',
    device_class: overrides.device_class ?? 'phone',
    gpu_vendor: overrides.gpu_vendor ?? 'apple',
    gpu_arch: overrides.gpu_arch ?? 'metal-3',
    scene_id: overrides.scene_id ?? 'arrival-lake',
    quality: overrides.quality ?? 'low',
    fps_p50: overrides.fps_p50 ?? 59.84,
    frame_p50_ms: overrides.frame_p50_ms ?? 16.74,
    frame_p95_ms: overrides.frame_p95_ms ?? 18.42,
    frame_p99_ms: overrides.frame_p99_ms ?? 19.9,
    worst_ms: overrides.worst_ms ?? 22.1,
    over20_ratio: overrides.over20_ratio ?? 0.01234,
    cold_boot_ms: overrides.cold_boot_ms === undefined ? 1820.44 : overrides.cold_boot_ms,
    payload_json: overrides.payload_json ?? '{"secret":"never-select-me"}',
  };
  sqlite
    .prepare(
      `INSERT INTO perf_runs (
         id, received_at, build, source, device_class, gpu_vendor, gpu_arch,
         scene_id, quality, fps_p50, frame_p50_ms, frame_p95_ms, frame_p99_ms,
         worst_ms, over20_ratio, cold_boot_ms, payload_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      row.received_at,
      row.build,
      row.source,
      row.device_class,
      row.gpu_vendor,
      row.gpu_arch,
      row.scene_id,
      row.quality,
      row.fps_p50,
      row.frame_p50_ms,
      row.frame_p95_ms,
      row.frame_p99_ms,
      row.worst_ms,
      row.over20_ratio,
      row.cold_boot_ms,
      row.payload_json,
    );
}

function insertHist(
  sqlite: DatabaseSync,
  overrides: Partial<{
    id: string;
    received_at: number;
    session: string;
    thread: string;
    name: string;
    t: number;
    count: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
    build: string;
    gpu: string;
    address: string;
  }> = {},
): void {
  const row = {
    id: overrides.id ?? crypto.randomUUID(),
    received_at: overrides.received_at ?? FIXED_NOW - DAY_MS,
    session: overrides.session ?? 'sess-1',
    thread: overrides.thread ?? 'render',
    name: overrides.name ?? 'render.interval',
    t: overrides.t ?? 1000,
    count: overrides.count ?? 40,
    p50: overrides.p50 ?? 16.67,
    p95: overrides.p95 ?? 18.25,
    p99: overrides.p99 ?? 19.5,
    max: overrides.max ?? 24.0,
    build: overrides.build ?? 'abc1234',
    gpu: overrides.gpu ?? 'apple · metal-3',
    address: overrides.address ?? '/r/delvor-furraszen/ba-bil/0,0',
  };
  sqlite
    .prepare(
      `INSERT INTO hists (
         id, received_at, session, thread, name, t, count, p50, p95, p99, max, build, gpu, address
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      row.received_at,
      row.session,
      row.thread,
      row.name,
      row.t,
      row.count,
      row.p50,
      row.p95,
      row.p99,
      row.max,
      row.build,
      row.gpu,
      row.address,
    );
}

describe('canonicalizeGpuVendor', () => {
  it('maps known vendor variants into the closed 9-value allowlist and folds unknowns to other', () => {
    const allowed: readonly CanonicalGpuVendor[] = CANONICAL_GPU_VENDORS;
    expect(allowed).toEqual([
      'apple',
      'nvidia',
      'amd',
      'intel',
      'qualcomm',
      'arm',
      'google',
      'mesa',
      'other',
    ]);
    expect(canonicalizeGpuVendor('apple · metal-3')).toBe('apple');
    expect(canonicalizeGpuVendor('Apple M4 Max')).toBe('apple');
    expect(canonicalizeGpuVendor('NVIDIA GeForce RTX 4080')).toBe('nvidia');
    expect(canonicalizeGpuVendor('Google Inc. (NVIDIA)')).toBe('nvidia');
    expect(canonicalizeGpuVendor('AMD Radeon RX 7900 XTX')).toBe('amd');
    expect(canonicalizeGpuVendor('ANGLE (Intel, Intel(R) Iris(R) Xe Graphics)')).toBe('intel');
    expect(canonicalizeGpuVendor('Qualcomm Adreno (TM) 740')).toBe('qualcomm');
    expect(canonicalizeGpuVendor('ARM Mali-G715')).toBe('arm');
    expect(canonicalizeGpuVendor('Google SwiftShader')).toBe('google');
    expect(canonicalizeGpuVendor('Mesa/X.org llvmpipe')).toBe('mesa');
    expect(canonicalizeGpuVendor('unknown-gpu-123')).toBe('other');
    expect(canonicalizeGpuVendor('warm-desert-card')).toBe('other');
    expect(canonicalizeGpuVendor('')).toBe('other');
    expect(canonicalizeGpuVendor(null)).toBe('other');
    expect(canonicalizeGpuVendor(42)).toBe('other');
  });
});

describe('GET /_/benchmarks/summary', () => {
  it('enforces GET/HEAD only (405 with Allow header) and rejects invalid window values', async () => {
    const h = makeSqliteD1();
    try {
      const env = makeEnv(h.db);
      const opts: BenchmarksSummaryOptions = {
        now: () => FIXED_NOW,
        ipLimiter: new RateLimiter(60, 1),
      };
      const postRes = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`, { method: 'POST' }),
        env,
        opts,
      );
      expect(postRes.status).toBe(405);
      expect(postRes.headers.get('Allow')).toBe('GET, HEAD');
      expect(postRes.headers.get('Cache-Control')).toBe('no-store');

      const badWindow = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}?window=14d`),
        env,
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
      );
      expect(badWindow.status).toBe(400);
      expect(badWindow.headers.get('Cache-Control')).toBe('no-store');
      expect(h.prepareSpy).not.toHaveBeenCalled();

      const headRes = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`, { method: 'HEAD' }),
        env,
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
      );
      expect(headRes.status).toBe(200);
      expect(await headRes.text()).toBe('');
      expect(headRes.headers.get('Cache-Control')).toBe(
        'public, max-age=300, stale-while-revalidate=60',
      );
      expect(headRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(headRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
      expect(headRes.headers.get('Vary')).toBeNull();
    } finally {
      h.close();
    }
  });

  it('aggregates perf_runs and hists by window (7d/30d/90d) with exact medians and rounding', async () => {
    const h = makeSqliteD1();
    try {
      // 5 recent Apple phone low runs (within 7d) with varied raw gpu_vendor strings
      const recentMetrics = [
        { fps: 58.12, p50: 17.24, p95: 19.12, over20: 0.0204, boot: 1700.2, vendor: 'Apple M3' },
        { fps: 59.04, p50: 16.95, p95: 18.61, over20: 0.0151, boot: 1800.4, vendor: 'apple' },
        {
          fps: 59.86,
          p50: 16.71,
          p95: 18.44,
          over20: 0.0124,
          boot: 1820.6,
          vendor: 'apple · metal-3',
        },
        { fps: 60.01, p50: 16.66, p95: 18.1, over20: 0.0089, boot: 1900.8, vendor: 'Apple GPU' },
        { fps: 60.11, p50: 16.62, p95: 17.95, over20: 0.0052, boot: null, vendor: 'APPLE' },
      ];
      for (const [i, m] of recentMetrics.entries()) {
        insertPerfRun(h.sqlite, {
          received_at: FIXED_NOW - (i + 1) * DAY_MS,
          device_class: 'phone',
          gpu_vendor: m.vendor,
          quality: 'low',
          fps_p50: m.fps,
          frame_p50_ms: m.p50,
          frame_p95_ms: m.p95,
          over20_ratio: m.over20,
          cold_boot_ms: m.boot,
        });
      }

      // 5 older NVIDIA desktop high runs (20 days ago -> included in 30d/90d, excluded from 7d)
      for (let i = 0; i < 5; i++) {
        insertPerfRun(h.sqlite, {
          received_at: FIXED_NOW - 20 * DAY_MS,
          device_class: 'desktop',
          gpu_vendor: 'NVIDIA RTX 4070',
          quality: 'high',
          fps_p50: 118.44,
          frame_p50_ms: 8.44,
          frame_p95_ms: 10.12,
          over20_ratio: 0.0014,
          cold_boot_ms: 1200.0,
        });
      }

      // 5 very old AMD desktop ultra runs (60 days ago -> included in 90d only)
      for (let i = 0; i < 5; i++) {
        insertPerfRun(h.sqlite, {
          received_at: FIXED_NOW - 60 * DAY_MS,
          device_class: 'desktop',
          gpu_vendor: 'AMD Radeon RX 7800',
          quality: 'ultra',
          fps_p50: 90.0,
          frame_p50_ms: 11.1,
          frame_p95_ms: 13.5,
          over20_ratio: 0.004,
          cold_boot_ms: 1450.0,
        });
      }

      // 5 distinct sessions in hists for Apple (total samples = 150 >= 100)
      for (let i = 0; i < 5; i++) {
        insertHist(h.sqlite, {
          received_at: FIXED_NOW - 2 * DAY_MS,
          session: `sess-apple-${i}`,
          name: i % 2 === 0 ? 'render.interval' : 'render.frame',
          count: 30,
          p50: 16.666,
          p95: 18.234,
          gpu: i % 2 === 0 ? 'Apple M3' : 'apple · metal-3',
        });
      }

      const env = makeEnv(h.db);
      const res7 = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}?window=7d`),
        env,
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
      );
      expect(res7.status).toBe(200);
      expect(res7.headers.get('Cache-Control')).toBe(
        'public, max-age=300, stale-while-revalidate=60',
      );
      const body7 = (await res7.json()) as PublicBenchmarksSummaryResponse;
      expect(body7).toEqual({
        v: 1,
        generatedAt: new Date(FIXED_NOW).toISOString(),
        windowDays: 7,
        minK: MIN_ANONYMITY_K,
        source: 'd1',
        communityTiers: [
          {
            gpuVendor: 'apple',
            deviceClass: 'phone',
            quality: 'low',
            runs: 5,
            fpsP50: 59.9,
            frameP50Ms: 16.7,
            frameP95Ms: 18.4,
            over20Ratio: 0.012,
            coldBootP50Ms: 1810.5, // median of [1700.2, 1800.4, 1820.6, 1900.8]
          },
        ],
        rumGpuTiers: [
          {
            gpuVendor: 'apple',
            windows: 5,
            samples: 150,
            fpsP50: 60,
            frameP50Ms: 16.7,
            frameP95Ms: 18.2,
          },
        ],
        suppressedBuckets: 0,
      });

      const res30 = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`),
        env,
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
      );
      const body30 = (await res30.json()) as PublicBenchmarksSummaryResponse;
      expect(body30.windowDays).toBe(30);
      expect(body30.communityTiers.map((t) => t.gpuVendor)).toEqual(['apple', 'nvidia']);

      const res90 = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}?window=90d`),
        env,
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
      );
      const body90 = (await res90.json()) as PublicBenchmarksSummaryResponse;
      expect(body90.windowDays).toBe(90);
      expect(body90.communityTiers.map((t) => t.gpuVendor)).toEqual(['amd', 'apple', 'nvidia']);
    } finally {
      h.close();
    }
  });

  it('survives missing D1 tables (no such table) cleanly without 500', async () => {
    const h = makeSqliteD1([]); // empty sqlite DB with zero tables
    try {
      const res = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`),
        makeEnv(h.db),
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1) },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as PublicBenchmarksSummaryResponse;
      expect(body.communityTiers).toEqual([]);
      expect(body.rumGpuTiers).toEqual([]);
      expect(body.suppressedBuckets).toBe(0);
      expect(body.source).toBe('d1');
    } finally {
      h.close();
    }
  });

  it('merges production OBS_AE GPU tiers with strict windows>=25 & samples>=500 floor and falls back on AE error', async () => {
    const h = makeSqliteD1();
    try {
      for (let i = 0; i < 5; i++) {
        insertPerfRun(h.sqlite, {
          received_at: FIXED_NOW - DAY_MS,
          device_class: 'desktop',
          gpu_vendor: 'apple',
          quality: 'high',
          fps_p50: 60.0,
          frame_p50_ms: 16.6,
          frame_p95_ms: 17.5,
          over20_ratio: 0.002,
          cold_boot_ms: 1500,
        });
      }

      const prodEnv = makeEnv(h.db, {
        ENV: 'prod',
        CF_ACCOUNT_ID: 'acct-123',
        AE_API_TOKEN: 'tok-secret',
        AE_DATASET: 'arcward_obs',
      });

      const seenSql: string[] = [];
      const okFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        seenSql.push(String(init?.body ?? ''));
        return new Response(
          JSON.stringify({
            data: [
              // Merges two Apple raw strings into one canonical tier meeting MIN_AE_WINDOWS & MIN_AE_SAMPLES
              { gpu: 'Apple M3', windows: 15, samples: 300, p50: 16.5, p95: 17.8 },
              { gpu: 'apple · metal-3', windows: 15, samples: 300, p50: 16.7, p95: 18.2 },
              // Below MIN_AE_WINDOWS (24 < 25) -> suppressed
              {
                gpu: 'NVIDIA RTX 4090',
                windows: MIN_AE_WINDOWS - 1,
                samples: 1200,
                p50: 8.2,
                p95: 9.4,
              },
              // Below MIN_AE_SAMPLES (499 < 500) -> suppressed
              { gpu: 'AMD Radeon', windows: 30, samples: MIN_AE_SAMPLES - 1, p50: 12.1, p95: 14.0 },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as unknown as typeof fetch;

      const res = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}?window=30d`),
        prodEnv,
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1), fetchFn: okFetch },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as PublicBenchmarksSummaryResponse;
      expect(body.source).toBe('d1+ae');
      expect(body.communityTiers).toHaveLength(1);
      expect(body.rumGpuTiers).toEqual([
        {
          gpuVendor: 'apple',
          windows: 30,
          samples: 600,
          fpsP50: 60.2,
          frameP50Ms: 16.6,
          frameP95Ms: 18,
        },
      ]);
      // NVIDIA + AMD AE tiers were suppressed
      expect(body.suppressedBuckets).toBe(2);
      // Verify AE SQL never groups by or selects build (blob4) or ring (blob6)
      expect(seenSql).toHaveLength(1);
      expect(seenSql[0]).not.toMatch(/blob4|blob6|\bbuild\b|\bring\b/i);

      // AE failure / timeout gracefully falls back to D1-only without failing the endpoint
      const failFetch = vi.fn(async () => {
        throw new Error('AE upstream 503');
      }) as unknown as typeof fetch;
      const fallbackRes = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}?window=30d`),
        prodEnv,
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1), fetchFn: failFetch },
      );
      expect(fallbackRes.status).toBe(200);
      const fallbackBody = (await fallbackRes.json()) as PublicBenchmarksSummaryResponse;
      expect(fallbackBody.source).toBe('d1');
      expect(fallbackBody.communityTiers).toHaveLength(1);
      expect(fallbackBody.rumGpuTiers).toEqual([]);
    } finally {
      h.close();
    }
  });

  it('enforces per-IP rate limiting (in-memory & RL_TELEMETRY_IP binding) with 429 before touching D1 or AE', async () => {
    const h = makeSqliteD1();
    try {
      const fetchSpy = vi.fn();
      const limitSpy = vi.fn(async () => ({ success: false }));
      const envBindingDenied = makeEnv(h.db, {
        ENV: 'prod',
        CF_ACCOUNT_ID: 'acct-123',
        AE_API_TOKEN: 'tok-secret',
        RL_TELEMETRY_IP: { limit: limitSpy } as unknown as RateLimit,
      });

      const deniedByBinding = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`, {
          headers: { 'CF-Connecting-IP': '203.0.113.42' },
        }),
        envBindingDenied,
        {
          now: () => FIXED_NOW,
          ipLimiter: new RateLimiter(60, 1),
          fetchFn: fetchSpy as unknown as typeof fetch,
        },
      );
      expect(deniedByBinding.status).toBe(429);
      expect(deniedByBinding.headers.get('Cache-Control')).toBe('no-store');
      expect(limitSpy).toHaveBeenCalledWith({ key: 'bench-summary:ip:ip:203.0.113.42' });
      expect(h.prepareSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();

      // In-memory limiter exhaustion also denies with 429 without touching D1 or binding
      const allowBindingSpy = vi.fn(async () => ({ success: true }));
      const envMemoryTest = makeEnv(h.db, {
        RL_TELEMETRY_IP: { limit: allowBindingSpy } as unknown as RateLimit,
      });
      const tinyLimiter = new RateLimiter(1, 0);
      const first = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`, {
          headers: { 'CF-Connecting-IP': '198.51.100.7' },
        }),
        envMemoryTest,
        { now: () => FIXED_NOW, ipLimiter: tinyLimiter },
      );
      expect(first.status).toBe(200);
      h.prepareSpy.mockClear();
      allowBindingSpy.mockClear();

      const second = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`, {
          headers: { 'CF-Connecting-IP': '198.51.100.7' },
        }),
        envMemoryTest,
        { now: () => FIXED_NOW, ipLimiter: tinyLimiter },
      );
      expect(second.status).toBe(429);
      expect(second.headers.get('Cache-Control')).toBe('no-store');
      expect(h.prepareSpy).not.toHaveBeenCalled();
      expect(allowBindingSpy).not.toHaveBeenCalled();
    } finally {
      h.close();
    }
  });

  it('uses canonical POP caches.default for GET/HEAD, returns 304 on ETag match, and skips D1 on cache hits', async () => {
    const h = makeSqliteD1();
    try {
      for (let i = 0; i < MIN_ANONYMITY_K; i++) {
        insertPerfRun(h.sqlite, {
          device_class: 'desktop',
          gpu_vendor: 'nvidia',
          quality: 'high',
          frame_p50_ms: 8.5,
          frame_p95_ms: 10.2,
          fps_p50: 117.6,
        });
      }

      const store = new Map<string, { body: ArrayBuffer; init: ResponseInit }>();
      const matchSpy = vi.fn(async (req: RequestInfo | URL) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        const entry = store.get(key);
        return entry ? new Response(entry.body.slice(0), entry.init) : undefined;
      });
      const putSpy = vi.fn(async (req: RequestInfo | URL, res: Response) => {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        const body = await res.arrayBuffer();
        store.set(key, { body, init: { status: res.status, headers: new Headers(res.headers) } });
      });
      const mockCache = { match: matchSpy, put: putSpy } as unknown as Cache;
      const env = makeEnv(h.db);

      const first = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`),
        env,
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(60, 1), cache: mockCache },
      );
      expect(first.status).toBe(200);
      const etag = first.headers.get('ETag');
      expect(etag).toMatch(/^W\/"bs-[0-9a-f]{16}"$/);
      expect(putSpy).toHaveBeenCalledTimes(1);
      expect(store.has(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}?window=30d`)).toBe(true);
      expect(h.prepareSpy).toHaveBeenCalled();
      const firstBody = await first.text();

      h.prepareSpy.mockClear();

      // Second GET (`?window=30d` canonical alias) serves from cache with 0 D1 queries.
      const hitGet = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}?window=30d`),
        env,
        { now: () => FIXED_NOW + 60_000, ipLimiter: new RateLimiter(60, 1), cache: mockCache },
      );
      expect(hitGet.status).toBe(200);
      expect(hitGet.headers.get('ETag')).toBe(etag);
      expect(h.prepareSpy).not.toHaveBeenCalled();
      expect(await hitGet.text()).toBe(firstBody);

      // HEAD hits cache with 0 D1 queries and empty body.
      const hitHead = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}?window=30d`, {
          method: 'HEAD',
        }),
        env,
        { now: () => FIXED_NOW + 60_000, ipLimiter: new RateLimiter(60, 1), cache: mockCache },
      );
      expect(hitHead.status).toBe(200);
      expect(hitHead.headers.get('ETag')).toBe(etag);
      expect(h.prepareSpy).not.toHaveBeenCalled();
      expect((await hitHead.arrayBuffer()).byteLength).toBe(0);

      // Conditional GET matching ETag returns 304 Not Modified without querying D1.
      const cond304 = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}?window=30d`, {
          headers: { 'If-None-Match': etag as string },
        }),
        env,
        { now: () => FIXED_NOW + 60_000, ipLimiter: new RateLimiter(60, 1), cache: mockCache },
      );
      expect(cond304.status).toBe(304);
      expect(cond304.headers.get('ETag')).toBe(etag);
      expect(h.prepareSpy).not.toHaveBeenCalled();
      expect((await cond304.arrayBuffer()).byteLength).toBe(0);

      // Revalidation after cache eviction with unchanged D1 data preserves deterministic weak ETag -> 304.
      store.clear();
      const miss304 = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`, {
          headers: { 'If-None-Match': etag as string },
        }),
        env,
        { now: () => FIXED_NOW + 600_000, ipLimiter: new RateLimiter(60, 1), cache: mockCache },
      );
      expect(miss304.status).toBe(304);
      expect(miss304.headers.get('ETag')).toBe(etag);

      // Rate limit exhaustion denies BEFORE consulting POP cache.
      matchSpy.mockClear();
      const limited = await handleBenchmarksSummary(
        new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`, {
          headers: { 'CF-Connecting-IP': '198.51.100.99' },
        }),
        env,
        { now: () => FIXED_NOW, ipLimiter: new RateLimiter(0, 0), cache: mockCache },
      );
      expect(limited.status).toBe(429);
      expect(matchSpy).not.toHaveBeenCalled();
    } finally {
      h.close();
    }
  });
});
