// Inbound email routing (decision 2026-12-13-inbound-email-routing): forward known
// mailboxes, reject unknown ones, never drop silently, and the /admin/api/email writes.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env.ts';
import { handleAdminEmailApi } from '../routes/admin-email.ts';
import {
  EMAIL_LOG_KEEP,
  handleInboundEmail,
  type InboundEmail,
  listEmailLog,
  listEmailRoutes,
  mailboxFor,
  setEmailRoute,
} from './inbound.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-13-email-routes.sql'),
  'utf8',
);

const open: DatabaseSync[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

function makeDb(): D1Database {
  const sqlite = new DatabaseSync(':memory:');
  open.push(sqlite);
  sqlite.exec(migrationSql);
  const wrap = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind: (...v: unknown[]) => wrap(sql, v as SQLInputValue[]),
      first: async () => sqlite.prepare(sql).get(...params) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...params), success: true, meta: {} }),
      run: async () => {
        const info = sqlite.prepare(sql).run(...params);
        return { results: [], success: true, meta: { changes: Number(info.changes) } };
      },
    }) as unknown as D1PreparedStatement;
  return {
    prepare: (sql: string) => wrap(sql),
    batch: async (stmts: D1PreparedStatement[]) => {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;
}

function makeMessage(to: string, failForward = false) {
  const calls = { rejected: '' as string, forwardedTo: '' as string };
  const msg: InboundEmail = {
    from: 'someone@example.org',
    to,
    rawSize: 1234,
    setReject(reason) {
      calls.rejected = reason;
    },
    async forward(rcpt) {
      if (failForward) throw new Error('destination address not verified');
      calls.forwardedTo = rcpt;
    },
  };
  return { msg, calls };
}

describe('mailboxFor', () => {
  it('folds case and plus tags onto the base mailbox, and refuses other domains', () => {
    expect(mailboxFor('Paul+Games@ArcWard.app')).toBe('paul@arcward.app');
    expect(mailboxFor('paul@arcward.app.evil.com')).toBeUndefined();
    expect(mailboxFor('paul@example.com')).toBeUndefined();
    expect(mailboxFor('+x@arcward.app')).toBeUndefined();
  });
});

describe('handleInboundEmail', () => {
  it('forwards a configured mailbox and logs only the sender domain', async () => {
    const db = makeDb();
    await setEmailRoute(db, 'paul@arcward.app', 'dest@example.net', 'test');
    const { msg, calls } = makeMessage('paul+x@arcward.app');
    expect(await handleInboundEmail(msg, db, 1000)).toBe('forwarded');
    expect(calls.forwardedTo).toBe('dest@example.net');
    expect(calls.rejected).toBe('');
    const [entry] = await listEmailLog(db);
    expect(entry).toMatchObject({ outcome: 'forwarded', senderDomain: 'example.org', size: 1234 });
    expect(JSON.stringify(entry)).not.toContain('someone@');
  });

  it('rejects unknown mailboxes instead of dropping them', async () => {
    const db = makeDb();
    const { msg, calls } = makeMessage('nobody@arcward.app');
    expect(await handleInboundEmail(msg, db)).toBe('rejected-unknown');
    expect(calls.rejected).toBe('No such mailbox');
  });

  it('rejects a failed forward with a stable code and never logs the destination', async () => {
    const db = makeDb();
    const secret = 'private.person@example.net';
    await setEmailRoute(db, 'paul@arcward.app', secret, 'test');
    const { msg, calls } = makeMessage('paul@arcward.app');
    msg.forward = async () => {
      throw new Error(`destination address ${secret} is not verified`);
    };
    const logged: string[] = [];
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error')];
    for (const s of spies) s.mockImplementation((...a: unknown[]) => void logged.push(a.join(' ')));
    try {
      expect(await handleInboundEmail(msg, db)).toBe('failed');
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(calls.rejected).toMatch(/misconfigured/);
    const log = await listEmailLog(db);
    expect(log[0]).toMatchObject({ outcome: 'failed', detail: 'forward-failed' });
    expect(JSON.stringify(log)).not.toContain(secret);
    expect(logged.join('\n')).not.toContain(secret);
    expect(logged.join('\n')).toContain('forward-failed');
  });

  it('rejects with a stable code when the lookup fails', async () => {
    const db = makeDb();
    const broken = {
      ...db,
      prepare: (sql: string) => {
        if (sql.startsWith('SELECT destination')) throw new Error('db down for x@example.net');
        return db.prepare(sql);
      },
      batch: db.batch,
    } as D1Database;
    const { msg, calls } = makeMessage('paul@arcward.app');
    expect(await handleInboundEmail(msg, broken)).toBe('failed');
    expect(calls.rejected).toMatch(/temporarily/);
    expect((await listEmailLog(db))[0]?.detail).toBe('lookup-failed');
  });

  it('keeps only the newest log rows', async () => {
    const db = makeDb();
    for (let i = 0; i < EMAIL_LOG_KEEP + 5; i++) {
      await handleInboundEmail(makeMessage('x@arcward.app').msg, db, i);
    }
    const log = await listEmailLog(db, EMAIL_LOG_KEEP + 50);
    expect(log.length).toBe(EMAIL_LOG_KEEP);
    expect(log[0]?.receivedAt).toBe(EMAIL_LOG_KEEP + 4);
  });
});

describe('/admin/api/email', () => {
  const post = (body: unknown, ct = 'application/json') =>
    new Request('https://arcward.app/admin/api/email', {
      method: 'POST',
      headers: { 'Content-Type': ct },
      body: JSON.stringify(body),
    });

  it('sets, lists and removes a route', async () => {
    const env = { OBS_DB: makeDb() } as Env;
    let res = await handleAdminEmailApi(
      post({ address: 'Paul@arcward.app', destination: 'Dest@Example.net' }),
      env,
      'admin@example.com',
    );
    expect(res.status).toBe(200);
    expect(await listEmailRoutes(env.OBS_DB)).toMatchObject([
      {
        address: 'paul@arcward.app',
        destination: 'dest@example.net',
        updatedBy: 'admin@example.com',
      },
    ]);
    res = await handleAdminEmailApi(new Request('https://arcward.app/admin/api/email'), env, 'a');
    const body = (await res.json()) as { routes: unknown[]; log: unknown[] };
    expect(body.routes).toHaveLength(1);
    res = await handleAdminEmailApi(
      post({ address: 'paul@arcward.app', destination: null }),
      env,
      'a',
    );
    expect(await res.json()).toMatchObject({ removed: true });
    expect(await listEmailRoutes(env.OBS_DB)).toEqual([]);
  });

  it('refuses bad input and non-JSON posts', async () => {
    const env = { OBS_DB: makeDb() } as Env;
    const cases: [unknown, string?][] = [
      [{ address: 'paul@example.com', destination: 'd@example.net' }],
      [{ address: 'paul+x@arcward.app', destination: 'd@example.net' }],
      [{ address: 'paul@arcward.app', destination: 'not an email' }],
      [{ address: 'paul@arcward.app', destination: 'loop@arcward.app' }],
      [{ address: 'paul@arcward.app', destination: 'd@example.net' }, 'text/plain'],
    ];
    for (const [body, ct] of cases) {
      const res = await handleAdminEmailApi(post(body, ct), env, 'a');
      expect(res.status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
    }
    expect(await listEmailRoutes(env.OBS_DB)).toEqual([]);
  });
});
