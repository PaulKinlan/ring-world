import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { testSession } from '../identity/fixtures.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { handleWorld, type WorldOpsTiming } from './world.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-world.sql'),
  'utf8',
);

function wrapRawSqliteD1(raw: DatabaseSync): {
  db: D1Database;
  getCallCount: () => number;
  resetCallCount: () => void;
} {
  let d1Calls = 0;
  const makeStmt = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind(...values: unknown[]) {
        return makeStmt(sql, values as SQLInputValue[]);
      },
      async all<T>() {
        d1Calls += 1;
        const results = raw.prepare(sql).all(...params) as T[];
        return { results, success: true, meta: { changes: 0 } };
      },
      async run() {
        d1Calls += 1;
        const info = raw.prepare(sql).run(...params);
        return { results: [], success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare(sql: string) {
      return makeStmt(sql);
    },
  } as unknown as D1Database;

  return {
    db,
    getCallCount: () => d1Calls,
    resetCallCount: () => {
      d1Calls = 0;
    },
  };
}

function makeEnv(db: D1Database, extra: Partial<Env> = {}): Env {
  return {
    ASSETS: {} as Fetcher,
    OBS_DB: db,
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
    ...extra,
  };
}

function markingOpBody(i: number, action: 'stamp' | 'erase' = 'stamp', clientOpId?: string) {
  return {
    rs: 0,
    ru: 0,
    kind: 'marking',
    action,
    entityId: `mark-${i}`,
    clientOpId: clientOpId ?? `op-${action}-${i}`,
    simTimeS: 10 + i,
    payload:
      action === 'stamp'
        ? {
            pos: { ts0: 0, s: 96 + i, u: 128, h: 12 },
            normal: [0, 1, 0],
            tangent: [1, 0, 0],
            radiusM: 0.75,
            stampId: 'glyph-water',
            pigment: 'spore-ink',
            sheltered: false,
          }
        : {},
  };
}

describe('handleOpsPost D1 round-trip reduction and Server-Timing (#5999)', () => {
  it('commits fresh human, agent, and non-create ops in 1 D1 round trip with Server-Timing headers', async () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec(migrationSql);
    try {
      const wrapped = wrapRawSqliteD1(raw);
      const env = makeEnv(wrapped.db);
      const session = await testSession(env);
      const timings: WorldOpsTiming[] = [];
      let clock = 1_733_745_000_000;
      const opts = {
        humanLimiter: new RateLimiter(100, 10),
        agentLimiter: new RateLimiter(100, 10),
        now: () => ++clock,
        onTiming: (t: WorldOpsTiming) => timings.push(t),
      };

      // 1. Fresh human marking stamp -> 1 D1 call (down from 4).
      wrapped.resetCallCount();
      const humanCreate = await handleWorld(
        new Request('https://arcward.app/_/w/amber-hollow/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.human },
          body: JSON.stringify(markingOpBody(1, 'stamp')),
        }),
        env,
        opts,
      );
      expect(humanCreate.status).toBe(201);
      expect(wrapped.getCallCount()).toBe(1);
      expect(timings.at(-1)).toMatchObject({ status: 201, outcome: 'created', dbRoundTrips: 1 });
      const stHeader = humanCreate.headers.get('server-timing') ?? '';
      expect(stHeader).toContain('auth;dur=');
      expect(stHeader).toContain('parse;dur=');
      expect(stHeader).toContain('rl;dur=');
      expect(stHeader).toContain('desc="trips=1"');
      expect(stHeader).toContain('notify;dur=');
      expect(stHeader).toContain('total;dur=');

      // 2. Fresh agent marking stamp -> 1 D1 call (down from 5).
      wrapped.resetCallCount();
      const agentCreate = await handleWorld(
        new Request('https://arcward.app/_/w/amber-hollow/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.agent },
          body: JSON.stringify(markingOpBody(2, 'stamp')),
        }),
        env,
        opts,
      );
      expect(agentCreate.status).toBe(201);
      expect(wrapped.getCallCount()).toBe(1);
      expect(timings.at(-1)).toMatchObject({ status: 201, outcome: 'created', dbRoundTrips: 1 });

      // 3. Non-create erase op by owner -> 1 D1 call (down from 3).
      wrapped.resetCallCount();
      const eraseRes = await handleWorld(
        new Request('https://arcward.app/_/w/amber-hollow/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.human },
          body: JSON.stringify(markingOpBody(1, 'erase')),
        }),
        env,
        opts,
      );
      expect(eraseRes.status).toBe(201);
      expect(wrapped.getCallCount()).toBe(1);
      expect(timings.at(-1)).toMatchObject({ status: 201, outcome: 'created', dbRoundTrips: 1 });
    } finally {
      raw.close();
    }
  });

  it('serves same-isolate retries at 0 D1 trips even after burst exhaustion and rejects floods with 0 D1 calls', async () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec(migrationSql);
    try {
      const wrapped = wrapRawSqliteD1(raw);
      const env = makeEnv(wrapped.db);
      const session = await testSession(env);
      const timings: WorldOpsTiming[] = [];
      const clock = 1_733_745_000_000;
      const agentLimiter = new RateLimiter(4, 0.1);
      const opts = {
        humanLimiter: new RateLimiter(100, 10),
        agentLimiter,
        now: () => clock,
        onTiming: (t: WorldOpsTiming) => timings.push(t),
      };

      // Exhaust agent's 4-token burst (`1` D1 trip per fresh create).
      for (let i = 1; i <= 4; i++) {
        wrapped.resetCallCount();
        const res = await handleWorld(
          new Request('https://arcward.app/_/w/bishop-vista/ops', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...session.agent },
            body: JSON.stringify(markingOpBody(i, 'stamp')),
          }),
          env,
          opts,
        );
        expect(res.status).toBe(201);
        expect(wrapped.getCallCount()).toBe(1);
      }

      // Safe idempotent retry of the 4th op succeeds with 200 duplicate at 0 D1 trips even at 0 tokens.
      wrapped.resetCallCount();
      const retryRes = await handleWorld(
        new Request('https://arcward.app/_/w/bishop-vista/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.agent },
          body: JSON.stringify(markingOpBody(4, 'stamp')),
        }),
        env,
        opts,
      );
      expect(retryRes.status).toBe(200);
      expect((await retryRes.json()) as { duplicate: boolean }).toMatchObject({ duplicate: true });
      expect(wrapped.getCallCount()).toBe(0);
      expect(timings.at(-1)).toMatchObject({ status: 200, outcome: 'duplicate', dbRoundTrips: 0 });

      // New 5th op is rate-limited in memory with 0 D1 calls.
      wrapped.resetCallCount();
      const limitedRes = await handleWorld(
        new Request('https://arcward.app/_/w/bishop-vista/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.agent },
          body: JSON.stringify(markingOpBody(5, 'stamp')),
        }),
        env,
        opts,
      );
      expect(limitedRes.status).toBe(429);
      expect(wrapped.getCallCount()).toBe(0);
      expect(timings.at(-1)).toMatchObject({
        status: 429,
        outcome: 'rate_limited',
        dbRoundTrips: 0,
      });

      // Binding-level 429 also executes 0 D1 calls.
      const denyEnv = makeEnv(wrapped.db, {
        RL_WORLD_WRITE_ID: {
          async limit() {
            return { success: false };
          },
        },
        RL_WORLD_WRITE_IP: {
          async limit() {
            return { success: true };
          },
        },
      });
      wrapped.resetCallCount();
      const bindingDenied = await handleWorld(
        new Request('https://arcward.app/_/w/bishop-vista/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.human },
          body: JSON.stringify(markingOpBody(6, 'stamp')),
        }),
        denyEnv,
        opts,
      );
      expect(bindingDenied.status).toBe(429);
      expect(wrapped.getCallCount()).toBe(0);
    } finally {
      raw.close();
    }
  });

  it('preserves exact cross-isolate duplicate, conflict, capacity (409), and ownership (403) semantics', async () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec(migrationSql);
    try {
      const isolateA = wrapRawSqliteD1(raw);
      const envA = makeEnv(isolateA.db);
      const session = await testSession(envA);
      const opts = {
        humanLimiter: new RateLimiter(100, 10),
        agentLimiter: new RateLimiter(100, 10),
      };

      // Seed 16 agent markings from isolate A -> reaches agent marking region cap (16).
      for (let i = 1; i <= 16; i++) {
        const res = await handleWorld(
          new Request('https://arcward.app/_/w/solstice/ops', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...session.agent },
            body: JSON.stringify(markingOpBody(i, 'stamp')),
          }),
          envA,
          opts,
        );
        expect(res.status).toBe(201);
      }

      // Simulate a cold second isolate (`isolateB` wrapper -> WeakMap miss) hitting the same DB.
      const isolateB = wrapRawSqliteD1(raw);
      const envB = makeEnv(isolateB.db);

      // Cross-isolate duplicate retry succeeds at capacity (200 duplicate, original seq 16).
      isolateB.resetCallCount();
      const dupB = await handleWorld(
        new Request('https://arcward.app/_/w/solstice/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.agent },
          body: JSON.stringify(markingOpBody(16, 'stamp')),
        }),
        envB,
        opts,
      );
      expect(dupB.status).toBe(200);
      expect(isolateB.getCallCount()).toBe(2);
      expect(((await dupB.json()) as { op: { seq: number } }).op.seq).toBe(16);

      // Cross-isolate clientOpId conflict returns 409.
      const conflictB = await handleWorld(
        new Request('https://arcward.app/_/w/solstice/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.agent },
          body: JSON.stringify(markingOpBody(99, 'stamp', 'op-stamp-16')),
        }),
        envB,
        opts,
      );
      expect(conflictB.status).toBe(409);

      // 17th agent marking hits agent capacity cap (409).
      isolateB.resetCallCount();
      const capB = await handleWorld(
        new Request('https://arcward.app/_/w/solstice/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.agent },
          body: JSON.stringify(markingOpBody(17, 'stamp')),
        }),
        envB,
        opts,
      );
      expect(capB.status).toBe(409);
      expect(((await capB.json()) as { error: string }).error).toBe(
        'region agent marking capacity reached (16)',
      );
      expect(isolateB.getCallCount()).toBe(2);

      // Human still has human capacity (32 total) in the same region -> 201 in 1 D1 trip.
      isolateB.resetCallCount();
      const humanOk = await handleWorld(
        new Request('https://arcward.app/_/w/solstice/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.human },
          body: JSON.stringify(markingOpBody(100, 'stamp')),
        }),
        envB,
        opts,
      );
      expect(humanOk.status).toBe(201);
      expect(isolateB.getCallCount()).toBe(1);

      // Erasing someone else's marking fails with 403 ownership error.
      const stealErr = await handleWorld(
        new Request('https://arcward.app/_/w/solstice/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.agent },
          body: JSON.stringify(markingOpBody(100, 'erase', 'op-steal-100')),
        }),
        envB,
        opts,
      );
      expect(stealErr.status).toBe(403);

      // Non-create erase/remove on a nonexistent entity fails with 403 (SQLite IS NOT NULL guard).
      const missingErase = await handleWorld(
        new Request('https://arcward.app/_/w/solstice/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.human },
          body: JSON.stringify(markingOpBody(999, 'erase', 'op-erase-missing-999')),
        }),
        envB,
        opts,
      );
      expect(missingErase.status).toBe(403);

      // Non-create remove on a moderation-hidden entity also fails with 403.
      raw.prepare('UPDATE world_ops SET hidden = 1 WHERE entity_id = ?').run('mark-100');
      const hiddenErase = await handleWorld(
        new Request('https://arcward.app/_/w/solstice/ops', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...session.human },
          body: JSON.stringify(markingOpBody(100, 'erase', 'op-erase-hidden-100')),
        }),
        envB,
        opts,
      );
      expect(hiddenErase.status).toBe(403);
    } finally {
      raw.close();
    }
  });
});
