// Unit and in-memory D1 tests for shared ring repairs (`collector-ring-repairs`, #4937):
//   - Forged/unknown fault ids and extra/free-text fields refused (400)
//   - Server-issued HMAC identity cookie verified (`401` tamper, `503` unconfigured outside dev)
//   - Rolling per-identity hourly work cap holds (`429`) and resets after 1 hour
//   - Many players' work totals up permanently (`409 already_repaired` after completion)
//   - Two simultaneous completion requests record strictly ONE completion & ONE notice
//   - Connected SSE clients receive live `repairComplete` notices and clean up on cancel
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env.ts';
import { HourlyQuotaLimiter } from '../lib/rate-limit.ts';
import { repairMembers, testCoordinator } from './members.test-helper.ts';
import { isRingRepairsPath } from './path.ts';
import { resolveRingFaultCatalog } from './ring.ts';
import { handleRingRepairs, type RingRepairsHandlerOptions } from './route.ts';
import { type RingRepairsDocument, recordRingRepairWork } from './store.ts';
import { MAX_WORK_PER_IDENTITY_PER_HOUR, WORK_CAP_WINDOW_MS } from './validate.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-11-ring_repairs.sql'),
  'utf8',
);

const BASE_TIME_MS = Date.UTC(2026, 11, 11, 15, 0, 0);

function makeSqliteD1(): { db: D1Database; sqlite: DatabaseSync; close: () => void } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migrationSql);
  sqlite.exec(
    readFileSync(join(here, '..', '..', 'migrations', '2026-12-16-ring_repairs_ops.sql'), 'utf8'),
  );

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

  const db = {
    prepare(sql: string) {
      return wrap(sql);
    },
    async batch(stmts: { run: () => Promise<unknown> }[]) {
      const results = [];
      for (const s of stmts) results.push(await s.run());
      return results;
    },
  } as unknown as D1Database;

  return { db, sqlite, close: () => sqlite.close() };
}

function makeEnv(db: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('') },
    OBS_DB: db,
    WORLD_DB: db,
    IDENTITY_SECRET: 'test-ring-repairs-hmac-secret-key-0123456789',
    ISOLATION_MODE: 'enforce',
    ENV: 'prod',
    ...overrides,
  };
}

function makeOpts(
  nowMs: number,
  capPerHour = MAX_WORK_PER_IDENTITY_PER_HOUR,
): RingRepairsHandlerOptions {
  return {
    now: () => nowMs,
    capPerHour,
    workIdLimiter: new HourlyQuotaLimiter(500, 500),
    workIpLimiter: new HourlyQuotaLimiter(500, 500),
  };
}

async function grantedEnv(db: D1Database) {
  const env = makeEnv(db);
  const members = await repairMembers(env);
  const { room, namespace } = testCoordinator(env);
  env.RING_REPAIRS_DO = namespace;
  env.RING_REPAIR_GRANTS = members.grants;
  return { env, room, ...members };
}

const openDbs: Array<() => void> = [];
afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.();
});

describe('collector-ring-repairs (#4937)', () => {
  it('matches only repair endpoints and leaves normal /r/:ring SPA links untouched', () => {
    expect(isRingRepairsPath('/r/amber-hollow/repairs')).toBe(true);
    expect(isRingRepairsPath('/r/amber-hollow/repairs/events')).toBe(true);
    expect(isRingRepairsPath('/r/amber-hollow/repairs/tl-0/work')).toBe(true);
    expect(isRingRepairsPath('/r/amber-hollow')).toBe(false);
    expect(isRingRepairsPath('/r/amber-hollow/tavu-mirel')).toBe(false);
    expect(isRingRepairsPath('/r/amber-hollow/tavu-mirel/1,2')).toBe(false);
    expect(isRingRepairsPath('/r/amber-hollow/fires')).toBe(false);
  });

  it('refuses forged fault ids, extra fields, tampered cookies, and unconfigured prod secret', async () => {
    const { db, close } = makeSqliteD1();
    openDbs.push(close);
    const env = makeEnv(db);
    const opts = makeOpts(BASE_TIME_MS);

    // Forged fault id on a real ring -> 400 unknown_fault
    const forged = await handleRingRepairs(
      new Request('https://arcward.app/r/amber-hollow/repairs/forged-99/work?class=small', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 4 }),
      }),
      env,
      opts,
    );
    expect(forged.status).toBe(400);
    expect(await forged.json()).toMatchObject({ ok: false, code: 'unknown_fault' });

    // Forged fault on a pristine ring (0 faults) -> 400 unknown_fault
    const pristineForged = await handleRingRepairs(
      new Request('https://arcward.app/r/pale-span/repairs/tl-0/work?class=small', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 4 }),
      }),
      env,
      opts,
    );
    expect(pristineForged.status).toBe(400);
    expect(await pristineForged.json()).toMatchObject({ ok: false, code: 'unknown_fault' });

    // Extra free-text field refused -> 400 unexpected_field
    const extraField = await handleRingRepairs(
      new Request('https://arcward.app/r/amber-hollow/repairs/tl-0/work?class=small', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 4, author: 'spoofed' }),
      }),
      env,
      opts,
    );
    expect(extraField.status).toBe(400);
    expect(await extraField.json()).toMatchObject({ ok: false, code: 'unexpected_field' });

    // Tampered HMAC cookie refused -> 401 invalid_identity
    const tampered = await handleRingRepairs(
      new Request('https://arcward.app/r/amber-hollow/repairs/tl-0/work?class=small', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `arcward_id=p_${'a'.repeat(32)}.${'0'.repeat(64)}`,
        },
        body: JSON.stringify({ amount: 4 }),
      }),
      env,
      opts,
    );
    expect(tampered.status).toBe(401);
    expect(await tampered.json()).toMatchObject({ ok: false, code: 'invalid_identity' });

    // Unconfigured secret outside dev fails closed -> 503 identity_unconfigured
    const unconfigured = await handleRingRepairs(
      new Request('https://arcward.app/r/amber-hollow/repairs/tl-0/work?class=small', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 4 }),
      }),
      makeEnv(db, { IDENTITY_SECRET: undefined, ENV: 'prod' }),
      opts,
    );
    expect(unconfigured.status).toBe(503);
    expect(await unconfigured.json()).toMatchObject({ ok: false, code: 'identity_unconfigured' });
  });

  it('fails closed before D1 for wrong-ring grants, absent or malformed policy and missing coordinator', async () => {
    const { db, sqlite, close } = makeSqliteD1();
    openDbs.push(close);
    const { env, owner } = await grantedEnv(db);
    const submit = (name: string, overrides: Partial<Env>) => {
      const fault = resolveRingFaultCatalog(name, '?class=small')?.faults[0];
      if (!fault) throw new Error('expected fault');
      return handleRingRepairs(
        new Request(`https://arcward.app/r/${name}/repairs/${fault.id}/work?class=small`, {
          method: 'POST',
          headers: { Cookie: owner, 'Content-Type': 'application/json' },
          body: JSON.stringify({ amount: 1 }),
        }),
        { ...env, ...overrides },
        makeOpts(BASE_TIME_MS),
      );
    };
    expect((await submit('amber-vale', {})).status).toBe(403);
    for (const grants of [undefined, '{', 'null', '{}']) {
      expect((await submit('amber-hollow', { RING_REPAIR_GRANTS: grants })).status).toBe(403);
    }
    expect((await submit('amber-hollow', { RING_REPAIRS_DO: undefined })).status).toBe(503);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM ring_repair_work_log').get()).toMatchObject({
      n: 0,
    });
  });

  it('enforces rolling per-identity hourly work cap and resets after 1 hour', async () => {
    const { db, close } = makeSqliteD1();
    openDbs.push(close);
    const { owner: cookieA, collaborator, env } = await grantedEnv(db);
    // Pick a community fault (`tl-2`, workNeeded > 100) so capping hits before completion.
    const catalog = resolveRingFaultCatalog('amber-hollow', '?class=small');
    const bigFault = catalog?.faults.find((f) => f.workNeeded >= 100);
    if (!bigFault) throw new Error('expected community/party fault');

    const url = `https://arcward.app/r/amber-hollow/repairs/${bigFault.id}/work?class=small`;
    let now = BASE_TIME_MS;
    const opts = (): RingRepairsHandlerOptions => ({
      now: () => now,
      capPerHour: 30,
      workIdLimiter: new HourlyQuotaLimiter(500, 500),
      workIpLimiter: new HourlyQuotaLimiter(500, 500),
    });

    // Identity A contributes 20 work -> accepted (remaining = 10)
    const r1 = await handleRingRepairs(
      new Request(url, {
        method: 'POST',
        headers: {
          Cookie: cookieA,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.1',
        },
        body: JSON.stringify({ amount: 20 }),
      }),
      env,
      opts(),
    );
    expect(r1.status).toBe(201);
    expect(r1.headers.has('Set-Cookie')).toBe(false);
    expect(await r1.json()).toMatchObject({ ok: true, workDone: 20, remainingInHour: 10 });

    // Identity A tries 15 more (> 10 remaining) -> 429 work_cap_exceeded
    const capped = await handleRingRepairs(
      new Request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.1',
          Cookie: cookieA,
        },
        body: JSON.stringify({ amount: 15 }),
      }),
      env,
      opts(),
    );
    expect(capped.status).toBe(429);
    expect(capped.headers.get('retry-after')).toBeTruthy();
    expect(await capped.json()).toMatchObject({
      ok: false,
      code: 'work_cap_exceeded',
      remainingInHour: 10,
      capPerHour: 30,
    });

    // Separate Identity B can still contribute toward the same fault!
    const rB = await handleRingRepairs(
      new Request(url, {
        method: 'POST',
        headers: {
          Cookie: collaborator,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.2',
        },
        body: JSON.stringify({ amount: 20 }),
      }),
      env,
      opts(),
    );
    expect(rB.status).toBe(201);
    expect(await rB.json()).toMatchObject({ ok: true, workDone: 40 });

    // Advance past 1-hour rolling window -> Identity A can contribute again!
    now += WORK_CAP_WINDOW_MS + 1_000;
    const afterWindow = await handleRingRepairs(
      new Request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.1',
          Cookie: cookieA,
        },
        body: JSON.stringify({ amount: 15 }),
      }),
      env,
      opts(),
    );
    expect(afterWindow.status).toBe(201);
    expect(await afterWindow.json()).toMatchObject({ ok: true, workDone: 55, remainingInHour: 15 });
  });

  it('records strictly ONE completion and broadcasts ONE notice across two simultaneous completions', async () => {
    const { db, sqlite, close } = makeSqliteD1();
    openDbs.push(close);
    const { env, owner, collaborator, room } = await grantedEnv(db);

    const catalog = resolveRingFaultCatalog('amber-hollow', '?class=small');
    const soloFault = catalog?.faults.find((f) => f.workNeeded <= 24);
    if (!catalog || !soloFault) throw new Error('expected solo fault');

    // Open TWO simultaneous SSE client streams watching this ring!
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const sse1 = await handleRingRepairs(
      new Request('https://arcward.app/r/amber-hollow/repairs/events?class=small', {
        signal: ac1.signal,
      }),
      env,
      makeOpts(BASE_TIME_MS),
    );
    const sse2 = await handleRingRepairs(
      new Request('https://arcward.app/r/amber-hollow/repairs/events?class=small', {
        signal: ac2.signal,
      }),
      env,
      makeOpts(BASE_TIME_MS),
    );
    expect(sse1.status).toBe(200);
    expect(sse2.status).toBe(200);
    expect(room(catalog.ringKey).subscriberCount).toBe(2);

    const reader1 = sse1.body?.getReader();
    const reader2 = sse2.body?.getReader();
    if (!reader1 || !reader2) throw new Error('expected SSE stream readers');
    const dec = new TextDecoder();

    // Consume initial snapshot frames from both clients.
    const init1 = dec.decode((await reader1.read()).value);
    const init2 = dec.decode((await reader2.read()).value);
    expect(init1).toContain('event: snapshot');
    expect(init2).toContain('event: snapshot');

    // Fire TWO simultaneous completion requests from two different players that both exceed workNeeded!
    const workUrl = `https://arcward.app/r/amber-hollow/repairs/${soloFault.id}/work?class=small`;
    const [resA, resB] = await Promise.all([
      handleRingRepairs(
        new Request(workUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: owner,
            'CF-Connecting-IP': '198.51.100.10',
          },
          body: JSON.stringify({ amount: soloFault.workNeeded }),
        }),
        env,
        makeOpts(BASE_TIME_MS + 100),
      ),
      handleRingRepairs(
        new Request(workUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: collaborator,
            'CF-Connecting-IP': '198.51.100.11',
          },
          body: JSON.stringify({ amount: soloFault.workNeeded }),
        }),
        env,
        makeOpts(BASE_TIME_MS + 100),
      ),
    ]);

    const bodies = [
      { status: resA.status, body: (await resA.json()) as Record<string, unknown> },
      { status: resB.status, body: (await resB.json()) as Record<string, unknown> },
    ];
    // Exactly ONE request wins completion (`201`, `justCompleted: true`), and the concurrent
    // loser gets `409 already_repaired` without burning its hourly cap.
    const winners = bodies.filter((x) => x.status === 201 && x.body.justCompleted === true);
    const conflicts = bodies.filter((x) => x.status === 409 && x.body.code === 'already_repaired');
    expect(winners.length).toBe(1);
    expect(conflicts.length).toBe(1);

    const logCountRow = sqlite
      .prepare(
        'SELECT COUNT(*) AS cnt FROM ring_repair_work_log WHERE ring_key = ? AND fault_id = ?',
      )
      .get(catalog.ringKey, soloFault.id) as { cnt: number };
    expect(logCountRow.cnt).toBe(1);

    // Database contains strictly ONE completion notice row for this fault!
    const noticeCountRow = sqlite
      .prepare(
        'SELECT COUNT(*) AS cnt FROM ring_repair_notices WHERE ring_key = ? AND fault_id = ?',
      )
      .get(catalog.ringKey, soloFault.id) as { cnt: number };
    expect(noticeCountRow.cnt).toBe(1);

    // BOTH connected SSE clients receive the exact completion notice!
    const ev1 = dec.decode((await reader1.read()).value);
    const ev2 = dec.decode((await reader2.read()).value);
    expect(ev1).toContain('event: repairComplete');
    expect(ev1).toContain(`"faultId":"${soloFault.id}"`);
    expect(ev2).toContain('event: repairComplete');
    expect(ev2).toContain(`"faultId":"${soloFault.id}"`);

    // Subsequent work after completion is permanently refused with 409 already_repaired.
    const late = await handleRingRepairs(
      new Request(workUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: owner,
          'CF-Connecting-IP': '198.51.100.12',
        },
        body: JSON.stringify({ amount: 4 }),
      }),
      env,
      makeOpts(BASE_TIME_MS + 200),
    );
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({
      ok: false,
      code: 'already_repaired',
      completed: true,
    });

    // GET /r/:ring/repairs reflects the permanent completion with zero contributor identities.
    const statusRes = await handleRingRepairs(
      new Request('https://arcward.app/r/amber-hollow/repairs?class=small'),
      env,
      makeOpts(BASE_TIME_MS + 300),
    );
    expect(statusRes.status).toBe(200);
    const doc = (await statusRes.json()) as RingRepairsDocument;
    expect(doc.repaired).toContain(soloFault.id);
    expect(doc.notices.length).toBe(1);
    expect(JSON.stringify(doc)).not.toContain('p_');

    // Cleanly tear down both SSE streams -> subscriber count drops to 0.
    await reader1.cancel();
    await reader2.cancel();
    ac1.abort();
    ac2.abort();
    expect(room(catalog.ringKey).subscriberCount).toBe(0);
  });

  it('bounds concurrent subscriptions before snapshot reads and frees cancelled slots', async () => {
    const { db, close } = makeSqliteD1();
    openDbs.push(close);
    const catalog = resolveRingFaultCatalog('amber-hollow', '?class=small');
    if (!catalog) throw new Error('missing fixture ring');
    const coordinator = testCoordinator(makeEnv(db)).room(catalog.ringKey);
    const { name, ringKey, faults, spec } = catalog;
    const body = JSON.stringify({
      catalog: {
        name,
        ringKey,
        faults,
        spec: { condition: spec.condition, light: { kind: spec.light.kind } },
      },
      since: 0,
      once: false,
    });
    const connect = () =>
      coordinator.fetch(new Request('https://repairs.internal/events', { method: 'POST', body }));
    const streams = await Promise.all(Array.from({ length: 128 }, connect));
    try {
      expect(streams.every((res) => res.ok)).toBe(true);
      const prepare = vi.spyOn(db, 'prepare');
      const busy = await connect();
      expect(busy.status).toBe(503);
      expect(Number(busy.headers.get('Retry-After'))).toBeGreaterThan(0);
      expect(prepare).not.toHaveBeenCalled();
      await streams.pop()?.body?.cancel();
      streams.push(await connect());
      expect(coordinator.subscriberCount).toBe(128);
    } finally {
      await Promise.all(streams.map((res) => res.body?.cancel()));
    }
    expect(coordinator.subscriberCount).toBe(0);
  });

  it('expires live streams at five minutes and replays only completions after Last-Event-ID', async () => {
    const { db, close } = makeSqliteD1();
    openDbs.push(close);
    const { env, room } = await grantedEnv(db);
    const catalog = resolveRingFaultCatalog('amber-hollow', '?class=small');
    if (!catalog) throw new Error('missing fixture ring');
    const complete = async (index: number) => {
      const fault = catalog.faults[index];
      if (!fault) throw new Error('missing fault');
      const result = await recordRingRepairWork(
        db,
        catalog.ringKey,
        fault,
        `player-${index}`,
        fault.workNeeded,
        BASE_TIME_MS,
        fault.workNeeded,
        `op-${index}`,
      );
      if (!result.ok || !result.notice) throw new Error('missing notice');
      return result.notice.seq;
    };
    const url = 'https://arcward.app/r/amber-hollow/repairs/events?class=small';
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const ac = new AbortController();
      const aborted = await handleRingRepairs(new Request(url, { signal: ac.signal }), env);
      ac.abort();
      expect(await aborted.text()).toContain('event: snapshot');
      expect(vi.getTimerCount()).toBe(0);
      const cancelled = await handleRingRepairs(new Request(url), env);
      await cancelled.body?.cancel();
      expect(vi.getTimerCount()).toBe(0);
      const first = await complete(0);
      const live = await handleRingRepairs(new Request(url), env);
      vi.advanceTimersByTime(299_999);
      expect(room(catalog.ringKey).subscriberCount).toBe(1);
      vi.advanceTimersByTime(1);
      expect(room(catalog.ringKey).subscriberCount).toBe(0);
      expect(await live.text()).toContain(`id: ${first}\nevent: repairComplete`);
      const second = await complete(1);
      const replay = await handleRingRepairs(
        new Request(`${url}&once=1`, { headers: { 'Last-Event-ID': String(first) } }),
        env,
      );
      const text = await replay.text();
      expect(text).not.toContain(`id: ${first}\nevent: repairComplete`);
      expect(text).toContain(`id: ${second}\nevent: repairComplete`);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never loses a completion notice published while the SSE handshake is reading D1', async () => {
    const { db, close } = makeSqliteD1();
    openDbs.push(close);
    const catalog = resolveRingFaultCatalog('amber-hollow', '?class=small');
    const fault = catalog?.faults[0];
    if (!catalog || !fault) throw new Error('expected a fault');

    // Wrap D1 so a completion is published mid-read (during the `MAX(seq)` round-trip).
    let fired = false;
    const racingDb = {
      prepare(sql: string) {
        const stmt = db.prepare(sql);
        if (!sql.includes('MAX(seq)')) return stmt;
        return {
          bind(...values: unknown[]) {
            const bound = stmt.bind(...values);
            return {
              async first<T>() {
                if (!fired) {
                  fired = true;
                  room(catalog.ringKey).publish({
                    seq: 7,
                    ringKey: catalog.ringKey,
                    faultId: fault.id,
                    faultKind: fault.kind,
                    completedAt: BASE_TIME_MS,
                    repaired: [fault.id],
                  });
                }
                return bound.first<T>();
              },
            };
          },
        };
      },
    } as unknown as D1Database;

    const { env, room } = await grantedEnv(racingDb);
    const ac = new AbortController();
    const sse = await handleRingRepairs(
      new Request('https://arcward.app/r/amber-hollow/repairs/events?class=small', {
        signal: ac.signal,
      }),
      env,
      makeOpts(BASE_TIME_MS),
    );
    expect(fired).toBe(true);
    const reader = sse.body?.getReader();
    if (!reader) throw new Error('expected SSE reader');
    const dec = new TextDecoder();
    let text = '';
    while (!text.includes('event: repairComplete')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += dec.decode(chunk.value);
    }
    expect(text).toContain('event: snapshot');
    expect(text).toContain('event: repairComplete');
    expect(text).toContain(`"faultId":"${fault.id}"`);

    await reader.cancel();
    ac.abort();
    expect(room(catalog.ringKey).subscriberCount).toBe(0);
  });

  it('rejects loose Content-Type headers matching application/json only by substring (#5277)', async () => {
    const { db, close } = makeSqliteD1();
    try {
      const catalog = resolveRingFaultCatalog('amber-hollow', 'small');
      const fault = catalog?.faults[0];
      if (!catalog || !fault) throw new Error('expected at least one fault');
      const res = await handleRingRepairs(
        new Request(`https://arcward.app/r/amber-hollow/repairs/${fault.id}/work?class=small`, {
          method: 'POST',
          headers: {
            'Content-Type': 'text/plain; charset=utf-8; application/json',
            'CF-Connecting-IP': '198.51.100.81',
          },
          body: JSON.stringify({ amount: 4 }),
        }),
        makeEnv(db),
        makeOpts(BASE_TIME_MS),
      );
      expect(res.status).toBe(415);
      expect(await res.json()).toMatchObject({ ok: false, code: 'unsupported_media_type' });
    } finally {
      close();
    }
  });

  it('rolls back the op and quota on notice failure; a retry succeeds even at the cap', async () => {
    const { db, sqlite, close } = makeSqliteD1();
    try {
      const catalog = resolveRingFaultCatalog('amber-hollow', '?class=small');
      const fault = catalog?.faults.find((f) => f.workNeeded <= 24);
      if (!catalog || !fault) throw new Error('missing solo fault');
      const submit = () =>
        recordRingRepairWork(
          db,
          catalog.ringKey,
          fault,
          'id-retry',
          fault.workNeeded,
          BASE_TIME_MS,
          fault.workNeeded,
          'op1',
        );
      sqlite.exec(`CREATE TRIGGER fail_notice BEFORE INSERT ON ring_repair_notices
        BEGIN SELECT RAISE(ABORT, 'notice failed'); END;`);
      await expect(submit()).rejects.toThrow('notice failed');
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM ring_repair_work_log').get()).toMatchObject({
        n: 0,
      });
      sqlite.exec('DROP TRIGGER fail_notice');
      expect(await submit()).toMatchObject({ ok: true, justCompleted: true, remainingInHour: 0 });
      expect(await submit()).toMatchObject({
        ok: true,
        justCompleted: false,
        workAdded: 0,
        remainingInHour: 0,
      });
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM ring_repair_work_log').get()).toMatchObject({
        n: 1,
      });
    } finally {
      close();
    }
  });

  it('enforces rolling hourly work cap atomically under concurrent requests and refunds already_repaired losers (#5277)', async () => {
    const { db, sqlite, close } = makeSqliteD1();
    try {
      // Yield a microtask across every DB call so concurrent requests interleave deterministically
      // without waiting on OS macro-timer queues under loaded workspace checks (#5475).
      const yieldTick = () => new Promise<void>((r) => queueMicrotask(r));
      const wrapStmt = (stmt: D1PreparedStatement): D1PreparedStatement =>
        ({
          bind(...args: unknown[]) {
            return wrapStmt(stmt.bind(...args));
          },
          async first<T>() {
            await yieldTick();
            return stmt.first<T>();
          },
          async all<T>() {
            await yieldTick();
            return stmt.all<T>();
          },
          async run() {
            await yieldTick();
            return stmt.run();
          },
        }) as unknown as D1PreparedStatement;
      const asyncDb = { prepare: (sql: string) => wrapStmt(db.prepare(sql)) } as D1Database;

      const catalog = resolveRingFaultCatalog('amber-hollow', 'small');
      const firstFault = catalog?.faults[0];
      const secondFault = catalog?.faults[1];
      if (!catalog || !firstFault || !secondFault) throw new Error('expected at least two faults');
      const faultA = { ...firstFault, workNeeded: 100 };
      const capRace = await Promise.all(
        Array.from({ length: 4 }, (_, i) =>
          recordRingRepairWork(
            asyncDb,
            catalog.ringKey,
            faultA,
            'id-cap-race',
            4,
            BASE_TIME_MS + i,
            8,
          ),
        ),
      );
      const capAllowed = capRace.filter((r) => r.ok);
      const capDenied = capRace.filter((r) => !r.ok);
      expect(capAllowed).toHaveLength(2);
      expect(capDenied).toHaveLength(2);
      for (const r of capDenied) {
        expect(r).toMatchObject({ ok: false, status: 429, code: 'work_cap_exceeded' });
      }
      const sumCapRow = sqlite
        .prepare(
          'SELECT COALESCE(SUM(amount), 0) AS total FROM ring_repair_work_log WHERE identity_hash = ?',
        )
        .get('id-cap-race') as { total: number };
      expect(sumCapRow.total).toBe(8);

      // Simultaneous completion race: loser gets 409 already_repaired and spends 0 hourly quota.
      const faultB = { ...secondFault, workNeeded: 4 };
      const completionRace = await Promise.all([
        recordRingRepairWork(
          asyncDb,
          catalog.ringKey,
          faultB,
          'id-finish-race',
          4,
          BASE_TIME_MS,
          12,
        ),
        recordRingRepairWork(
          asyncDb,
          catalog.ringKey,
          faultB,
          'id-finish-race',
          4,
          BASE_TIME_MS + 1,
          12,
        ),
      ]);
      expect(completionRace.filter((r) => r.ok)).toHaveLength(1);
      expect(completionRace.filter((r) => !r.ok)).toEqual([
        expect.objectContaining({ ok: false, status: 409, code: 'already_repaired' }),
      ]);
      const sumFinishRow = sqlite
        .prepare(
          'SELECT COALESCE(SUM(amount), 0) AS total FROM ring_repair_work_log WHERE identity_hash = ?',
        )
        .get('id-finish-race') as { total: number };
      expect(sumFinishRow.total).toBe(4);
    } finally {
      close();
    }
  });
});
