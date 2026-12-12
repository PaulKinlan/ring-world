import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../env.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { handlePerfRun, MAX_PERF_RUN_BYTES, PERF_RUN_ENDPOINT } from './perf-run.ts';

const here = dirname(fileURLToPath(import.meta.url));
const collectorRoot = join(here, '..', '..');

function makePerfRunsDb(): {
  db: D1Database;
  allRows: () => Record<string, unknown>[];
  close: () => void;
} {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(join(collectorRoot, 'migrations', '2026-12-12-perf-runs.sql'), 'utf8'));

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

  return {
    db,
    allRows: () => sqlite.prepare('SELECT * FROM perf_runs').all() as Record<string, unknown>[],
    close: () => sqlite.close(),
  };
}

function makeEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('') },
    OBS_DB: db,
    RL_TELEMETRY_ID: { limit: async () => ({ success: true }) },
    RL_TELEMETRY_IP: { limit: async () => ({ success: true }) },
    ISOLATION_MODE: 'enforce',
    ENV: 'prod',
    ...overrides,
  };
}

function validPhonePayload(overrides: Record<string, unknown> = {}) {
  return {
    v: 1,
    run: 'ab23cd',
    build: 'deadbeef1234',
    source: 'phone',
    deviceClass: 'phone',
    scene: 'phone-walk',
    address: '/r/amber-hollow?class=small&t=0.5&token=secret123',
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
    adapter: {
      vendor: 'apple',
      architecture: 'apple-gpu',
      description: 'Apple GPU user@example.com',
    },
    errors: ['warn for dev@example.com'],
    ...overrides,
  };
}

describe('POST /_/perf-run', () => {
  it('stores valid phone benchmark payloads with scrubbed address/text in perf_runs (201)', async () => {
    const { db, allRows, close } = makePerfRunsDb();
    try {
      const req = new Request(`https://arcward.app${PERF_RUN_ENDPOINT}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '203.0.113.10',
        },
        body: JSON.stringify(validPhonePayload()),
      });
      const res = await handlePerfRun(req, makeEnv(db), {
        idLimiter: new RateLimiter(10, 1),
        ipLimiter: new RateLimiter(10, 1),
        now: () => 1_700_000_000_000,
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { ok: boolean; id: string; build: string };
      expect(body.ok).toBe(true);
      expect(body.build).toBe('deadbeef1234');

      const rows = allRows();
      expect(rows).toHaveLength(1);
      const row = rows[0] as Record<string, unknown>;
      expect(row.build).toBe('deadbeef1234');
      expect(row.source).toBe('phone');
      expect(row.device_class).toBe('phone');
      expect(row.gpu_vendor).toBe('apple');
      expect(row.gpu_arch).toBe('apple-gpu');
      expect(row.scene_id).toBe('phone-walk');
      expect(row.quality).toBe('low');
      expect(row.fps_p50).toBe(60);
      expect(row.frame_p95_ms).toBe(19.2);
      expect(row.frame_p99_ms).toBe(21.4);
      expect(row.cold_boot_ms).toBe(1420);

      const stored = JSON.parse(String(row.payload_json)) as Record<string, unknown>;
      expect(String(stored.address)).not.toContain('secret123');
      expect(JSON.stringify(stored)).not.toContain('user@example.com');
      expect(JSON.stringify(stored)).not.toContain('dev@example.com');
    } finally {
      close();
    }
  });

  it('returns 204 with zero D1 writes when Sec-GPC: 1 or arcward_telemetry=off is set', async () => {
    const { db, allRows, close } = makePerfRunsDb();
    try {
      const gpcReq = new Request(`https://arcward.app${PERF_RUN_ENDPOINT}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Sec-GPC': '1' },
        body: JSON.stringify(validPhonePayload()),
      });
      expect((await handlePerfRun(gpcReq, makeEnv(db))).status).toBe(204);

      const cookieReq = new Request(`https://arcward.app${PERF_RUN_ENDPOINT}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: 'foo=1; arcward_telemetry=off',
        },
        body: JSON.stringify(validPhonePayload()),
      });
      expect((await handlePerfRun(cookieReq, makeEnv(db))).status).toBe(204);
      expect(allRows()).toHaveLength(0);
    } finally {
      close();
    }
  });

  it('returns 413 for oversized payloads exceeding 64 KiB', async () => {
    const { db, allRows, close } = makePerfRunsDb();
    try {
      const huge = 'a'.repeat(MAX_PERF_RUN_BYTES + 100);
      const req = new Request(`https://arcward.app${PERF_RUN_ENDPOINT}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validPhonePayload({ scene: huge })),
      });
      const res = await handlePerfRun(req, makeEnv(db));
      expect(res.status).toBe(413);
      expect(allRows()).toHaveLength(0);
    } finally {
      close();
    }
  });

  it('rejects NaN, negative numbers, invalid enums, and prototype-pollution keys with 400', async () => {
    const { db, allRows, close } = makePerfRunsDb();
    try {
      const badPayloads = [
        JSON.stringify(validPhonePayload({ p95: -5 })),
        JSON.stringify(validPhonePayload({ over20: 1.5 })),
        JSON.stringify(validPhonePayload({ source: 'malicious' })),
        JSON.stringify(validPhonePayload({ quality: 'invalid-tier' })),
        '{"build":"abc","source":"phone","quality":"low","fps":60,"p50":16,"p95":18,"worst":22,"over20":0,"__proto__":{"admin":true}}',
        '{"build":"abc","source":"phone","quality":"low","fps":60,"p50":16,"p95":18,"worst":22,"over20":0,"nested":{"constructor":{"x":1}}}',
      ];
      for (const body of badPayloads) {
        const req = new Request(`https://arcward.app${PERF_RUN_ENDPOINT}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.11' },
          body,
        });
        const res = await handlePerfRun(req, makeEnv(db), {
          idLimiter: new RateLimiter(50, 10),
          ipLimiter: new RateLimiter(50, 10),
        });
        expect(res.status, body).toBe(400);
      }
      expect(allRows()).toHaveLength(0);
    } finally {
      close();
    }
  });

  it('enforces dual rate limits and fails closed with 429 and zero D1 writes', async () => {
    const batchSpy = vi.fn(async () => []);
    const prepareSpy = vi.fn();
    const fakeDb = { prepare: prepareSpy, batch: batchSpy } as unknown as D1Database;

    const idDenied = makeEnv(fakeDb, {
      RL_TELEMETRY_ID: { limit: async () => ({ success: false }) },
      RL_TELEMETRY_IP: { limit: async () => ({ success: true }) },
    });
    const resId = await handlePerfRun(
      new Request(`https://arcward.app${PERF_RUN_ENDPOINT}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.12' },
        body: JSON.stringify(validPhonePayload()),
      }),
      idDenied,
    );
    expect(resId.status).toBe(429);
    expect(prepareSpy).not.toHaveBeenCalled();

    const ipDenied = makeEnv(fakeDb, {
      RL_TELEMETRY_ID: { limit: async () => ({ success: true }) },
      RL_TELEMETRY_IP: { limit: async () => ({ success: false }) },
    });
    const resIp = await handlePerfRun(
      new Request(`https://arcward.app${PERF_RUN_ENDPOINT}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.12' },
        body: JSON.stringify(validPhonePayload()),
      }),
      ipDenied,
    );
    expect(resIp.status).toBe(429);
    expect(prepareSpy).not.toHaveBeenCalled();
  });
});
