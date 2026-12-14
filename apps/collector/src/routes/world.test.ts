import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { testSession } from '../identity/fixtures.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import {
  handleAdminWorldRollback,
  handleWorld,
  rollbackAuthorOps,
  WORLD_REGION_EDGE_M,
} from './world.ts';
import { checkWorldOpInput, parseRegionCoord, parseRingKey } from './world-validate.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-world.sql'),
  'utf8',
);

/** Minimal real-SQLite D1 adapter running the actual shared-world migration SQL. */
function makeSqliteD1(): { db: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  raw.exec(migrationSql);
  raw.exec(
    readFileSync(join(here, '..', '..', 'migrations', '2026-12-14-world-tombstones.sql'), 'utf8'),
  );

  const makeStatement = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind(...values: unknown[]) {
        return makeStatement(sql, values as SQLInputValue[]);
      },
      async all<T>() {
        const stmt = raw.prepare(sql);
        const results = stmt.all(...params) as T[];
        return { results, success: true, meta: { changes: 0 } };
      },
      async run() {
        const stmt = raw.prepare(sql);
        const info = stmt.run(...params);
        return {
          results: [],
          success: true,
          meta: { changes: Number(info.changes ?? 0) },
        };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    batch: (statements: D1PreparedStatement[]) => Promise.all(statements.map((s) => s.all())),
    prepare(sql: string) {
      return makeStatement(sql);
    },
  } as unknown as D1Database;

  return { db, raw };
}

function makeEnv(db: D1Database, useWorldDb = false): Env {
  return {
    ASSETS: {} as Fetcher,
    OBS_DB: useWorldDb ? ({} as D1Database) : db,
    ...(useWorldDb ? { WORLD_DB: db } : {}),
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
  };
}

function postAs(headers: Record<string, string>) {
  return (ringKey: string, body: unknown, contentType = 'application/json'): Request => {
    return new Request(`https://arcward.app/_/w/${ringKey}/ops`, {
      method: 'POST',
      headers: { 'Content-Type': contentType, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  };
}
const VALID_POS = { ts0: 12, s: 32.5, u: -18.25, h: 145.0 };
const VALID_PHRASE = {
  direction: 'spinward',
  subject: 'overlook',
  distance: '200m',
  glyph: 'arch',
};

describe('world-validate strict MP2 zero-free-text guards', () => {
  it('validates ringKey and region coordinates safely', () => {
    expect(parseRingKey('Amber-Hollow')).toBe('amber-hollow');
    expect(parseRingKey('ring:1234abcd')).toBe('ring:1234abcd');
    expect(parseRingKey('../etc/passwd')).toBeNull();
    expect(parseRingKey('a..b')).toBeNull();
    expect(parseRingKey('bad%20space')).toBeNull();
    expect(parseRingKey('%E0%A4%A')).toBeNull();

    expect(parseRegionCoord('0')).toBe(0);
    expect(parseRegionCoord('-42')).toBe(-42);
    expect(parseRegionCoord(-0)).toBe(0);
    expect(parseRegionCoord('1.5')).toBeNull();
    expect(parseRegionCoord('1000000001')).toBeNull();
    expect(parseRegionCoord(Number.NaN)).toBeNull();
  });

  it('rejects prototype keys, arbitrary free-text phrases, and spoofed agent identities', () => {
    const protoPhrase = checkWorldOpInput({
      rs: 0,
      ru: 0,
      kind: 'cairn',
      action: 'place',
      entityId: 'c1',
      clientOpId: 'op1',
      authorId: 'guest:tavu',
      authorKind: 'human',
      simTimeS: 10,
      payload: {
        cairnKind: 'trail',
        pos: VALID_POS,
        phrase: {
          direction: 'toString',
          subject: 'overlook',
          distance: 'near',
          glyph: 'arch',
        },
      },
    });
    expect(protoPhrase.ok).toBe(false);

    // Agent must carry `agent:` prefix; human cannot use `agent:` or `AGENT:` prefix.
    const badAgent = checkWorldOpInput({
      rs: 0,
      ru: 0,
      kind: 'cairn',
      action: 'recharge',
      entityId: 'c1',
      clientOpId: 'op2',
      authorId: 'sneaky-bot',
      authorKind: 'agent',
      simTimeS: 10,
      payload: {},
    });
    expect(badAgent.ok).toBe(false);

    const spoofedHuman = checkWorldOpInput({
      rs: 0,
      ru: 0,
      kind: 'cairn',
      action: 'recharge',
      entityId: 'c1',
      clientOpId: 'op3',
      authorId: 'AGENT:spoof',
      authorKind: 'human',
      simTimeS: 10,
      payload: {},
    });
    expect(spoofedHuman.ok).toBe(false);

    // Extra free-text fields in payload are stripped when canonicalized.
    const extraText = checkWorldOpInput({
      rs: 1,
      ru: -2,
      kind: 'cairn',
      action: 'place',
      entityId: 'c1',
      clientOpId: 'op4',
      authorId: 'guest:tavu',
      authorKind: 'human',
      simTimeS: 10,
      payload: {
        cairnKind: 'beacon',
        pos: VALID_POS,
        phrase: VALID_PHRASE,
        freeText: '<script>alert(1)</script>',
        message: 'buy spam',
      },
    });
    expect(extraText.ok).toBe(true);
    if (extraText.ok) {
      expect(extraText.value.payload).not.toHaveProperty('freeText');
      expect(extraText.value.payload).not.toHaveProperty('message');
    }
  });
});

describe('Phase-1 shared-world async persistence routes (/_/w/)', () => {
  it('persists cairn, echo-stone, marking, and craft-ghost ops with WORLD_DB preference and paginated region queries', async () => {
    const { db, raw } = makeSqliteD1();
    try {
      const env = makeEnv(db, true);
      const session = await testSession(env);
      const postOp = postAs(session.human);
      let clock = 1_733_745_000_000;
      const opts = {
        humanLimiter: new RateLimiter(100, 10),
        agentLimiter: new RateLimiter(100, 10),
        now: () => ++clock,
      };

      // 1. Cairn (human)
      const r1 = await handleWorld(
        postOp('amber-hollow', {
          rs: 3,
          ru: -1,
          kind: 'cairn',
          action: 'place',
          entityId: 'cairn-1',
          clientOpId: 'op-cairn-1',
          authorId: 'guest:tavu-mirel',
          authorKind: 'human',
          simTimeS: 42.5,
          payload: { cairnKind: 'trail', pos: VALID_POS, phrase: VALID_PHRASE },
        }),
        env,
        opts,
      );
      expect(r1.status).toBe(201);
      const b1 = (await r1.json()) as { ok: boolean; duplicate: boolean; op: { seq: number } };
      expect(b1.ok).toBe(true);
      expect(b1.duplicate).toBe(false);
      expect(b1.op.seq).toBe(1);

      // 2. Echo-stone (agent explorer)
      const r2 = await handleWorld(
        postAs(session.agent)('amber-hollow', {
          rs: 3,
          ru: -1,
          kind: 'echo-stone',
          action: 'place',
          entityId: 'echo-1',
          clientOpId: 'op-echo-1',
          authorId: 'agent:mcp:scout-7',
          authorKind: 'agent',
          simTimeS: 50,
          payload: {
            pos: VALID_POS,
            timbre: 'crystal',
            cadence: 'welcome',
            phrase: VALID_PHRASE,
          },
        }),
        env,
        opts,
      );
      expect(r2.status).toBe(201);

      // 3. World marking (human)
      const r3 = await handleWorld(
        postOp('amber-hollow', {
          rs: 3,
          ru: -1,
          kind: 'marking',
          action: 'stamp',
          entityId: 'mark-1',
          clientOpId: 'op-mark-1',
          authorId: 'guest:tavu-mirel',
          authorKind: 'human',
          simTimeS: 60,
          payload: {
            pos: VALID_POS,
            normal: [0, 1, 0],
            tangent: [1, 0, 0],
            radiusM: 0.55,
            stampId: 'glyph-water',
            pigment: 'spore-ink',
            sheltered: true,
          },
        }),
        env,
        opts,
      );
      expect(r3.status).toBe(201);

      // 4. Craft ghost (human)
      const r4 = await handleWorld(
        postOp('amber-hollow', {
          rs: 3,
          ru: -1,
          kind: 'craft-ghost',
          action: 'publish',
          entityId: 'ghost-1',
          clientOpId: 'op-ghost-1',
          authorId: 'guest:tavu-mirel',
          authorKind: 'human',
          simTimeS: 75,
          payload: {
            craftTier: 'flycycle',
            durationMs: 12_400,
            courseId: 'velvet-canyon-01',
            samples: [
              {
                tMs: 0,
                sM: 100,
                uM: 0,
                hM: 25,
                yaw: 0,
                pitch: 0,
                roll: 0,
                speed: 35,
                boostActive: false,
              },
              {
                tMs: 100,
                sM: 104,
                uM: 0.2,
                hM: 26,
                yaw: 0.05,
                pitch: 0.02,
                roll: 0.1,
                speed: 60,
                boostActive: true,
              },
            ],
          },
        }),
        env,
        opts,
      );
      expect(r4.status).toBe(201);

      // Idempotent retry returns 200 with duplicate: true and original seq.
      const dup = await handleWorld(
        postOp('amber-hollow', {
          rs: 3,
          ru: -1,
          kind: 'cairn',
          action: 'place',
          entityId: 'cairn-1',
          clientOpId: 'op-cairn-1',
          authorId: 'guest:tavu-mirel',
          authorKind: 'human',
          simTimeS: 42.5,
          payload: { cairnKind: 'trail', pos: VALID_POS, phrase: VALID_PHRASE },
        }),
        env,
        opts,
      );
      expect(dup.status).toBe(200);
      const dupBody = (await dup.json()) as { duplicate: boolean; op: { seq: number } };
      expect(dupBody.duplicate).toBe(true);
      expect(dupBody.op.seq).toBe(1);

      // Reusing clientOpId for a different entity returns 409 conflict.
      const conflict = await handleWorld(
        postOp('amber-hollow', {
          rs: 3,
          ru: -1,
          kind: 'cairn',
          action: 'place',
          entityId: 'cairn-DIFFERENT',
          clientOpId: 'op-cairn-1',
          authorId: 'guest:tavu-mirel',
          authorKind: 'human',
          simTimeS: 42.5,
          payload: { cairnKind: 'trail', pos: VALID_POS, phrase: VALID_PHRASE },
        }),
        env,
        opts,
      );
      expect(conflict.status).toBe(409);

      // Paginated region GET (`limit=2` -> `hasMore: true`, then `since=nextSeq`).
      const page1 = await handleWorld(
        new Request('https://arcward.app/_/w/amber-hollow/region/3/-1?since=0&limit=2'),
        env,
      );
      expect(page1.status).toBe(200);
      expect(page1.headers.get('cache-control')).toBe('no-store');
      const p1 = (await page1.json()) as {
        region: { rs: number; ru: number; edgeM: number };
        nextSeq: number;
        hasMore: boolean;
        ops: { seq: number; kind: string; authorKind: string }[];
      };
      expect(p1.region).toEqual({ rs: 3, ru: -1, edgeM: WORLD_REGION_EDGE_M });
      expect(p1.ops.map((o) => o.kind)).toEqual(['cairn', 'echo-stone']);
      expect(p1.hasMore).toBe(true);

      const page2 = await handleWorld(
        new Request(`https://arcward.app/_/w/amber-hollow/region/3/-1?since=${p1.nextSeq}&limit=5`),
        env,
      );
      const p2 = (await page2.json()) as { hasMore: boolean; ops: { kind: string }[] };
      expect(p2.ops.map((o) => o.kind)).toEqual(['marking', 'craft-ghost']);
      expect(p2.hasMore).toBe(false);

      // `hideAgents=1` filters out AI agent ops cleanly; `kind=marking` filters by kind.
      const noAgents = await handleWorld(
        new Request('https://arcward.app/_/w/amber-hollow/region/3/-1?hideAgents=1'),
        env,
      );
      const naBody = (await noAgents.json()) as { ops: { authorKind: string }[] };
      expect(naBody.ops).toHaveLength(3);
      expect(naBody.ops.every((o) => o.authorKind === 'human')).toBe(true);

      const onlyMarkings = await handleWorld(
        new Request('https://arcward.app/_/w/amber-hollow/region/3/-1?kind=marking'),
        env,
      );
      const omBody = (await onlyMarkings.json()) as { ops: { kind: string }[] };
      expect(omBody.ops).toHaveLength(1);
      expect(omBody.ops[0]?.kind).toBe('marking');

      // Different author cannot remove another author's cairn (403).
      const hijackRemove = await handleWorld(
        postAs(session.agent)('amber-hollow', {
          rs: 3,
          ru: -1,
          kind: 'cairn',
          action: 'remove',
          entityId: 'cairn-1',
          clientOpId: 'op-hijack',
          authorId: 'agent:mcp:scout-7',
          authorKind: 'agent',
          simTimeS: 90,
          payload: {},
        }),
        env,
        opts,
      );
      expect(hijackRemove.status).toBe(403);
      // Rollback of the player includes their delegated slot, without granting it human ownership.
      expect(await rollbackAuthorOps(db, session.playerId, 'amber-hollow')).toBe(4);
    } finally {
      raw.close();
    }
  });

  it('enforces stricter agent rate limits, region density caps, and 1-action admin rollback-by-author', async () => {
    const { db, raw } = makeSqliteD1();
    try {
      const env = makeEnv(db, false); // falls back cleanly to OBS_DB
      let clock = 1_733_745_000_000;
      const session = await testSession(env);
      const postOp = postAs(session.agent);
      const agentLim = new RateLimiter(4, 0.1);
      const opts = {
        humanLimiter: new RateLimiter(100, 10),
        agentLimiter: agentLim,
        now: () => clock,
      };

      // Agent places 4 cairns -> hits agent per-region density cap (4) on the 5th.
      for (let i = 1; i <= 4; i++) {
        const res = await handleWorld(
          postOp('bishop-vista', {
            rs: 0,
            ru: 0,
            kind: 'cairn',
            action: 'place',
            entityId: `agent-cairn-${i}`,
            clientOpId: `agent-op-${i}`,
            authorId: 'agent:mcp:rover-1',
            authorKind: 'agent',
            simTimeS: i * 10,
            payload: { cairnKind: 'trail', pos: VALID_POS, phrase: VALID_PHRASE },
          }),
          env,
          opts,
        );
        expect(res.status).toBe(201);
      }

      // Immediate 5th op from same agent hits 429 rate limit first.
      const rateLimited = await handleWorld(
        postOp('bishop-vista', {
          rs: 0,
          ru: 0,
          kind: 'cairn',
          action: 'place',
          entityId: 'agent-cairn-5',
          clientOpId: 'agent-op-5',
          authorId: 'agent:mcp:rover-1',
          authorKind: 'agent',
          simTimeS: 50,
          payload: { cairnKind: 'trail', pos: VALID_POS, phrase: VALID_PHRASE },
        }),
        env,
        opts,
      );
      expect(rateLimited.status).toBe(429);

      // Advance clock so rate limit refills -> hits agent per-region density cap (409).
      clock += 60_000;
      const capped = await handleWorld(
        postOp('bishop-vista', {
          rs: 0,
          ru: 0,
          kind: 'cairn',
          action: 'place',
          entityId: 'agent-cairn-5',
          clientOpId: 'agent-op-5',
          authorId: 'agent:mcp:rover-1',
          authorKind: 'agent',
          simTimeS: 60,
          payload: { cairnKind: 'trail', pos: VALID_POS, phrase: VALID_PHRASE },
        }),
        env,
        opts,
      );
      expect(capped.status).toBe(409);

      // 1-action admin rollback hides all 4 ops from agent:mcp:rover-1 and frees region capacity.
      const rb = await handleAdminWorldRollback(
        new Request('https://arcward.app/admin/api/world/rollback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ authorId: session.agentId, ringKey: 'bishop-vista' }),
        }),
        env,
      );
      expect(rb.status).toBe(200);
      const rbBody = (await rb.json()) as { ok: boolean; hiddenCount: number };
      expect(rbBody.ok).toBe(true);
      expect(rbBody.hiddenCount).toBe(4);

      const afterRollback = await handleWorld(
        new Request('https://arcward.app/_/w/bishop-vista/region/0/0'),
        env,
      );
      const arBody = (await afterRollback.json()) as { ops: unknown[] };
      expect(arBody.ops).toEqual(
        [1, 2, 3, 4].map((i) =>
          expect.objectContaining({
            action: 'remove',
            entityId: `agent-cairn-${i}`,
            authorId: 'moderation',
            payload: {},
          }),
        ),
      );
      expect(await rollbackAuthorOps(db, session.playerId)).toBe(0);
    } finally {
      raw.close();
    }
  });

  it('rejects unsupported methods, bad content-types, malformed paths, and invalid query params', async () => {
    const { db, raw } = makeSqliteD1();
    try {
      const env = makeEnv(db);
      expect(
        (await handleWorld(new Request('https://arcward.app/_/w/amber-hollow/ops'), env)).status,
      ).toBe(405);
      expect(
        (
          await handleWorld(
            new Request('https://arcward.app/_/w/amber-hollow/region/0/0', { method: 'POST' }),
            env,
          )
        ).status,
      ).toBe(405);
      const postOp = postAs({});
      expect((await handleWorld(postOp('amber-hollow', '{}', 'text/plain'), env)).status).toBe(415);
      expect((await handleWorld(postOp('amber-hollow', '{bad-json'), env)).status).toBe(400);
      expect(
        (await handleWorld(new Request('https://arcward.app/_/w/amber-hollow/region/bad/0'), env))
          .status,
      ).toBe(400);
      expect(
        (
          await handleWorld(
            new Request('https://arcward.app/_/w/amber-hollow/region/0/0?since=-5'),
            env,
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await handleWorld(
            new Request('https://arcward.app/_/w/amber-hollow/region/0/0?kind=unknown'),
            env,
          )
        ).status,
      ).toBe(400);
      expect(
        (await handleWorld(new Request('https://arcward.app/_/w/amber-hollow/other'), env)).status,
      ).toBe(404);

      // Admin world rollback rejects non-JSON Content-Type (415) with no-store + nosniff.
      const badRb = await handleAdminWorldRollback(
        new Request('https://arcward.app/admin/api/world/rollback', {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify({ authorId: 'guest:alice' }),
        }),
        env,
      );
      expect(badRb.status).toBe(415);
      expect(badRb.headers.get('Cache-Control')).toBe('no-store');
      expect(badRb.headers.get('X-Content-Type-Options')).toBe('nosniff');

      // world-validate rejects int32-overflow ts0 and bare 'agent:' missing provider/slug.
      const overflowPos = checkWorldOpInput({
        rs: 0,
        ru: 0,
        kind: 'cairn',
        action: 'place',
        entityId: 'c1',
        clientOpId: 'op-overflow-ts0',
        authorId: 'guest:tavu',
        authorKind: 'human',
        simTimeS: 10,
        payload: {
          cairnKind: 'trail',
          pos: { ts0: 0x80000000, s: 10, u: 10, h: 5 },
          phrase: VALID_PHRASE,
        },
      });
      expect(overflowPos.ok).toBe(false);

      const bareAgent = checkWorldOpInput({
        rs: 0,
        ru: 0,
        kind: 'cairn',
        action: 'place',
        entityId: 'c2',
        clientOpId: 'op-bare-agent',
        authorId: 'agent:',
        authorKind: 'agent',
        simTimeS: 10,
        payload: {
          cairnKind: 'trail',
          pos: VALID_POS,
          phrase: VALID_PHRASE,
        },
      });
      expect(bareAgent.ok).toBe(false);

      // Secondary IP bucket blocks rotated authorIds from the same CF-Connecting-IP (#4763).
      const sharedIpLimiter = new RateLimiter(2, 0);
      for (let i = 1; i <= 3; i++) {
        const res = await handleWorld(
          new Request('https://arcward.app/_/w/bishop-vista/ops', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'CF-Connecting-IP': '198.51.100.42',
            },
            body: JSON.stringify({
              rs: 0,
              ru: 0,
              kind: 'cairn',
              action: 'place',
              entityId: `ip-cairn-${i}`,
              clientOpId: `ip-op-${i}`,
              authorId: `guest:rot-${i}`,
              authorKind: 'human',
              simTimeS: i,
              payload: { cairnKind: 'trail', pos: VALID_POS, phrase: VALID_PHRASE },
            }),
          }),
          env,
          { ipLimiter: sharedIpLimiter },
        );
        expect(res.status).toBe(i <= 2 ? 201 : 429);
      }

      // Non-TooLarge stream failure & malformed request URL map cleanly to 400 (#4763).
      const brokenReq = new Request('https://arcward.app/_/w/bishop-vista/ops', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: new ReadableStream<Uint8Array>({
          pull() {
            throw new Error('stream aborted');
          },
        }),
        duplex: 'half',
      } as RequestInit);
      expect((await handleWorld(brokenReq, env)).status).toBe(400);
      expect((await handleWorld({ url: '::bad::' } as Request, env)).status).toBe(400);
    } finally {
      raw.close();
    }
  });
});
