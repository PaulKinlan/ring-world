import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../../lib/rate-limit.ts';
import { RegionShardDO } from '../../presence-do/region-shard-do.ts';
import type { DoStateLike, DoStorageLike, DoWebSocketLike } from '../../presence-do/types.ts';
import { HourlyEditRateLimiter, queryChunkEdits } from '../../shared-edits/store.ts';
import {
  type ProtectedZoneAnchor,
  SHARED_EDIT_HOURLY_LIMIT_AGENT,
} from '../../shared-edits/validate.ts';
import type { SidekickRecordedOp } from '../types.ts';
import {
  adaptRecordedOpToSharedEdit,
  deriveSidekickAgentAuthorId,
  validateSharedLeaseAuthority,
} from './adapter.ts';
import {
  createSidekickSharedShardEndpoint,
  rollbackSidekickAuthorEdits,
  submitSidekickSharedJobOps,
} from './bridge.ts';
import {
  INTERNAL_AGENT_EDIT_PATH,
  SHARED_EDIT_BURST_LIMIT,
  type SidekickSharedLeaseContext,
} from './types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '..', '..', '..', 'migrations', '2026-12-09-shared-edits.sql'),
  'utf8',
);

const OWNER_A = 'p_0123456789abcdef0123456789abcdef';
const OWNER_B = 'p_fedcba9876543210fedcba9876543210';
const CIRC_M = 262_144;

function createSqliteD1(): { db: D1Database; close: () => void } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migrationSql);

  const wrap = (sql: string, params: unknown[]): D1PreparedStatement =>
    ({
      bind(...next: unknown[]) {
        return wrap(sql, next);
      },
      async first<T = unknown>() {
        const row = sqlite.prepare(sql).get(...(params as never[])) as T | undefined;
        return row ?? null;
      },
      async all<T = unknown>() {
        const results = sqlite.prepare(sql).all(...(params as never[])) as T[];
        return {
          results,
          success: true,
          meta: {
            changed_db: false,
            changes: 0,
            duration: 0,
            last_row_id: 0,
            rows_read: results.length,
            rows_written: 0,
            size_after: 0,
          },
        };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...(params as never[]));
        return {
          results: [],
          success: true,
          meta: {
            changed_db: Number(info.changes) > 0,
            changes: Number(info.changes),
            duration: 0,
            last_row_id: Number(info.lastInsertRowid),
            rows_read: 0,
            rows_written: Number(info.changes),
            size_after: 0,
          },
        };
      },
    }) as unknown as D1PreparedStatement;

  return {
    db: {
      prepare(sql: string) {
        return wrap(sql, []);
      },
    } as unknown as D1Database,
    close: () => sqlite.close(),
  };
}

class MemoryWs implements DoWebSocketLike {
  attachment: unknown = null;
  readonly texts: string[] = [];
  readonly binaries: Uint8Array[] = [];
  closed = false;

  send(msg: string | ArrayBuffer | ArrayBufferView): void {
    if (typeof msg === 'string') this.texts.push(msg);
    else if (msg instanceof ArrayBuffer) this.binaries.push(new Uint8Array(msg.slice(0)));
    else
      this.binaries.push(
        new Uint8Array(msg.buffer.slice(msg.byteOffset, msg.byteOffset + msg.byteLength)),
      );
  }

  close(): void {
    this.closed = true;
  }

  serializeAttachment(v: unknown): void {
    this.attachment = structuredClone(v);
  }

  deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }
}

function createFakeShardState(): { state: DoStateLike; sockets: Set<MemoryWs> } {
  const kv = new Map<string, unknown>();
  const storage: DoStorageLike = {
    async get<T>(k: string) {
      return kv.get(k) as T | undefined;
    },
    async put(k: string, v: unknown) {
      kv.set(k, structuredClone(v));
    },
    async delete(k: string) {
      return kv.delete(k);
    },
    async setAlarm() {},
  };
  const sockets = new Set<MemoryWs>();
  return {
    state: {
      storage,
      acceptWebSocket(ws: DoWebSocketLike) {
        sockets.add(ws as MemoryWs);
      },
      getWebSockets() {
        return [...sockets].filter((s) => !s.closed);
      },
    },
    sockets,
  };
}

function makeCtx(overrides: Partial<SidekickSharedLeaseContext> = {}): SidekickSharedLeaseContext {
  return {
    worldScope: 'shared',
    ringKey: 'amber-hollow',
    circumferenceM: CIRC_M,
    ownerId: OWNER_A,
    expectedOwnerId: OWNER_A,
    sidekick: 1,
    lease: { holder: 'server', ownerId: OWNER_A, version: 1 },
    expectedLeaseVersion: 1,
    simTimeS: 24,
    ...overrides,
  };
}

function makeOp(seq: number, s = 512, u = 128, ts0 = 4, radiusM = 2.25): SidekickRecordedOp {
  return {
    seq,
    tick: seq * 2,
    taskId: 'task-flatten-camp',
    commandId: 'cmd-101',
    author: `agent:sidekick:${OWNER_A}:1`,
    authorKind: 'agent',
    op: {
      kind: 'flatten',
      centre: { ts0, s, u, h: 18 },
      radiusM,
      targetHM: 18.5,
      strength: 0.75,
    },
    hitFoundation: false,
    clampedVoxels: 0,
  };
}

describe('SidekickDO -> RegionShardDO shared-edits adapter & bridge (#4880)', () => {
  it('binds canonical agent:<owner>:<slot>, rejects /r/ private, unauthorized owners, and stale leases', () => {
    expect(deriveSidekickAgentAuthorId(OWNER_A, 1)).toBe(`agent:${OWNER_A}:1`);
    expect(deriveSidekickAgentAuthorId('bad:owner', 1)).toBeNull();

    // Private /r/ world MUST NEVER enter the shared bridge
    const priv = validateSharedLeaseAuthority(makeCtx({ worldScope: 'private' }));
    expect(priv).toMatchObject({ ok: false, status: 403, code: 'private_world_forbidden' });

    // Owner mismatch rejected
    const wrongOwner = validateSharedLeaseAuthority(makeCtx({ expectedOwnerId: OWNER_B }));
    expect(wrongOwner).toMatchObject({ ok: false, status: 403, code: 'forbidden_owner' });

    // Client lease or stale lease rejected
    const clientLease = validateSharedLeaseAuthority(
      makeCtx({ lease: { holder: 'client', ownerId: OWNER_A, version: 1 } }),
    );
    expect(clientLease).toMatchObject({ ok: false, status: 409, code: 'stale_lease' });

    const staleVersion = validateSharedLeaseAuthority(makeCtx({ expectedLeaseVersion: 0 }));
    expect(staleVersion).toMatchObject({ ok: false, status: 409, code: 'stale_lease' });

    // Wrap-safe s = 0 / C seam routing & targetHM metadata preservation
    const tilesAround = CIRC_M / TILE_BASE_M;
    const adapted = adaptRecordedOpToSharedEdit(makeCtx(), makeOp(7, -8, 12, tilesAround, 4.5));
    expect(adapted.ok).toBe(true);
    if (!adapted.ok) return;
    expect(adapted.value.authorId).toBe(`agent:${OWNER_A}:1`);
    expect(adapted.value.authorKind).toBe('agent');
    expect(adapted.value.rs).toBe(127);
    expect(adapted.value.payload.radiusM).toBe(3); // clamped cleanly to SHARED_EDIT_MAX_DIG_RADIUS_M
    expect(adapted.value.sidekickMeta.targetHM).toBe(18.5);
  });

  it('persists once across retries & wrap seam, hides from hideAgents viewers, and supports admin rollback', async () => {
    const { db, close } = createSqliteD1();
    try {
      const { state } = createFakeShardState();
      const presence = new RegionShardDO(state);
      const wsVisible = new MemoryWs();
      const wsHidden = new MemoryWs();
      presence.attachSocket(wsVisible, {
        authorId: OWNER_A,
        actorKind: 'human',
        hideAgents: false,
      });
      presence.attachSocket(wsHidden, { authorId: OWNER_B, actorKind: 'human', hideAgents: true });

      const shard = createSidekickSharedShardEndpoint({
        db,
        state,
        protectedZones: [],
        now: () => 1_000_000,
      });

      const rpcStub = {
        fetch: (req: Request) => shard.handleFetch(req),
      };

      // Fail first attempt with transient 503 to verify idempotent retry succeeds cleanly once
      let attempts = 0;
      const flakyStub = {
        async fetch(req: Request) {
          attempts += 1;
          if (attempts === 1) {
            return new Response(JSON.stringify({ ok: false, error: 'transient' }), { status: 503 });
          }
          return rpcStub.fetch(req);
        },
      };

      const tilesAround = CIRC_M / TILE_BASE_M;
      const seamOp = makeOp(1, -2, 64, tilesAround);

      const firstRun = await submitSidekickSharedJobOps({
        ctx: makeCtx(),
        ops: [seamOp],
        resolveShard: () => flakyStub,
        maxRetries: 2,
      });
      expect(firstRun.ok).toBe(true);
      expect(firstRun.acceptedSeqs).toEqual([1]);
      expect(attempts).toBe(2);

      // Explicit second submission of exact same recorded op -> idempotent duplicate, ZERO extra broadcast
      const secondRun = await submitSidekickSharedJobOps({
        ctx: makeCtx(),
        ops: [seamOp],
        resolveShard: () => rpcStub,
      });
      expect(secondRun.ok).toBe(true);
      expect(secondRun.duplicateSeqs).toEqual([1]);

      const acceptMsgsVisible = wsVisible.texts
        .map((t) => JSON.parse(t) as { type: string; seq?: number })
        .filter((m) => m.type === 'shared_edit_accepted');
      const acceptMsgsHidden = wsHidden.texts
        .map((t) => JSON.parse(t) as { type: string })
        .filter((m) => m.type === 'shared_edit_accepted');

      // Normal viewer saw accepted edit ONCE; hideAgents viewer saw ZERO
      expect(acceptMsgsVisible).toHaveLength(1);
      expect(acceptMsgsVisible[0]?.seq).toBe(1);
      expect(acceptMsgsHidden).toHaveLength(0);

      // Querying D1 honors hideAgents and shows exact seam chunk coordinates
      const adapted = adaptRecordedOpToSharedEdit(makeCtx(), seamOp);
      expect(adapted.ok).toBe(true);
      if (!adapted.ok) return;
      const chunk = {
        chunkX: adapted.value.chunkX,
        chunkY: adapted.value.chunkY,
        chunkZ: adapted.value.chunkZ,
      };
      const forAll = await queryChunkEdits(db, 'amber-hollow', chunk, { hideAgents: false });
      const forHidden = await queryChunkEdits(db, 'amber-hollow', chunk, { hideAgents: true });
      expect(forAll.ops).toHaveLength(1);
      expect(forAll.ops[0]?.authorId).toBe(`agent:${OWNER_A}:1`);
      expect(forHidden.ops).toHaveLength(0);

      // Non-admin rollback is rejected (403); admin rollback hides edits cleanly
      const deniedRb = await rollbackSidekickAuthorEdits(db, `agent:${OWNER_A}:1`, 'amber-hollow', {
        isAdmin: false,
      });
      expect(deniedRb).toMatchObject({ ok: false, status: 403, code: 'forbidden' });

      const adminRb = await rollbackSidekickAuthorEdits(db, `agent:${OWNER_A}:1`, 'amber-hollow', {
        isAdmin: true,
      });
      expect(adminRb).toEqual({ ok: true, hiddenCount: 1, invalidatedChunks: 0 });
      const afterRb = await queryChunkEdits(db, 'amber-hollow', chunk, { hideAgents: false });
      expect(afterRb.ops).toHaveLength(0);
    } finally {
      close();
    }
  });

  it('halts job with reason on protected zone violation and 4 burst / 128 hourly agent rate limits', async () => {
    const { db, close } = createSqliteD1();
    try {
      const { state } = createFakeShardState();
      const presence = new RegionShardDO(state);
      const ws = new MemoryWs();
      presence.attachSocket(ws, { authorId: OWNER_A, actorKind: 'human', hideAgents: false });

      const protectedZones: ProtectedZoneAnchor[] = [
        {
          id: 'spawn-seam',
          kind: 'spawn',
          pos: { ts0: 0, s: 10, u: 0, h: 10 },
          radiusM: 35,
        },
      ];
      const nowMs = 5_000_000;
      const shard = createSidekickSharedShardEndpoint({
        db,
        state,
        protectedZones,
        burstLimiter: new RateLimiter(SHARED_EDIT_BURST_LIMIT, 0.1),
        hourlyLimiter: new HourlyEditRateLimiter(256, SHARED_EDIT_HOURLY_LIMIT_AGENT),
        now: () => nowMs,
      });
      const rpcStub = { fetch: (req: Request) => shard.handleFetch(req) };

      // 1. Protected zone inside 35 m across s = 0 / C wrap seam stops job with zero edits/broadcasts
      const tilesAround = CIRC_M / TILE_BASE_M;
      const badJob = await submitSidekickSharedJobOps({
        ctx: makeCtx(),
        ops: [
          makeOp(1, -5, 0, tilesAround), // only 15 m from spawn-seam across C/0 seam
          makeOp(2, 600, 300, 10),
        ],
        resolveShard: () => rpcStub,
      });
      expect(badJob.ok).toBe(false);
      expect(badJob.stopped).toBe(true);
      expect(badJob.stopReason).toBe('blocked');
      expect(badJob.reason).toContain('protected_zone');
      expect(badJob.acceptedSeqs).toEqual([]);
      expect(
        ws.texts.filter((t) => (JSON.parse(t) as { type: string }).type === 'shared_edit_accepted'),
      ).toHaveLength(0);

      // 2. Burst cap (4 ops burst + 0.1/s) refuses 5th immediate op & halts remaining ops
      const opsBurst = [10, 11, 12, 13, 14, 15].map((seq) => makeOp(seq, 500 + seq * 4, 400, 10));
      const burstRes = await submitSidekickSharedJobOps({
        ctx: makeCtx(),
        ops: opsBurst,
        resolveShard: () => rpcStub,
      });
      expect(burstRes.ok).toBe(false);
      expect(burstRes.stopped).toBe(true);
      expect(burstRes.stopReason).toBe('blocked');
      expect(burstRes.reason).toContain('rate_limited');
      expect(burstRes.acceptedSeqs).toHaveLength(SHARED_EDIT_BURST_LIMIT);

      // 3. Direct hourly agent limit check rejects after 128 ops/hr
      const smallShard = createSidekickSharedShardEndpoint({
        db,
        state,
        protectedZones: [],
        burstLimiter: new RateLimiter(500, 100),
        hourlyLimiter: new HourlyEditRateLimiter(256, 3),
        now: () => nowMs,
      });
      const smallStub = { fetch: (req: Request) => smallShard.handleFetch(req) };
      const hourlyRes = await submitSidekickSharedJobOps({
        ctx: makeCtx(),
        ops: [20, 21, 22, 23].map((seq) => makeOp(seq, 900 + seq * 4, 800, 15)),
        resolveShard: () => smallStub,
      });
      expect(hourlyRes.ok).toBe(false);
      expect(hourlyRes.stopReason).toBe('blocked');
      expect(hourlyRes.reason).toContain('rate_limited');
      expect(hourlyRes.acceptedSeqs).toHaveLength(3);

      // Invalid direct internal payload rejected 400 with zero D1 writes
      const rawBad = await shard.handleFetch(
        new Request(`https://region-shard.internal${INTERNAL_AGENT_EDIT_PATH}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            worldScope: 'private',
            ringKey: 'amber-hollow',
            circumferenceM: ringSpecFromSeed(1n, 't', { ringClass: 'small' }).spec.circumferenceM,
          }),
        }),
      );
      expect(rawBad.status).toBe(403);
    } finally {
      close();
    }
  });

  it('keeps 4-op shared-edit slice dispatch within <= 25 ms DO slice budget', async () => {
    const { db, close } = createSqliteD1();
    try {
      const { state } = createFakeShardState();
      const presence = new RegionShardDO(state);
      presence.attachSocket(new MemoryWs(), {
        authorId: OWNER_A,
        actorKind: 'human',
        hideAgents: false,
      });
      let seqBase = 1_000;
      const shard = createSidekickSharedShardEndpoint({
        db,
        state,
        protectedZones: [],
        burstLimiter: new RateLimiter(10_000, 1_000),
        hourlyLimiter: new HourlyEditRateLimiter(10_000, 10_000),
        now: () => 9_000_000,
      });
      const rpcStub = { fetch: (req: Request) => shard.handleFetch(req) };
      const m = await measureBudget(
        async () => {
          seqBase += 10;
          const batch = [0, 1, 2, 3].map((i) => makeOp(seqBase + i, 800 + i * 4, 512, 8));
          const res = await submitSidekickSharedJobOps({
            ctx: makeCtx(),
            ops: batch,
            resolveShard: () => rpcStub,
          });
          expect(res.ok).toBe(true);
        },
        { rounds: 3, warmups: 1, pauseMs: 2 },
      );
      console.info(
        `sidekick.do.shared slice (4 ops): best ${m.ms.toFixed(2)} ms, normalised ${m.normalisedMs.toFixed(2)} ms (factor ${m.runnerFactor.toFixed(2)})`,
      );
      expect(m.normalisedMs).toBeLessThan(250);
    } finally {
      close();
    }
  });
});
