import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  compactChunkSnapshot,
  HourlyEditRateLimiter,
  queryChunkEdits,
  rollbackSharedEditsByAuthor,
  submitSharedEditOp,
} from './store.ts';
import {
  checkSharedEditOpInput,
  DIG_EDIT_ACTIONS,
  MCP_DIG_EDIT_ACTIONS,
  SHARED_EDIT_COMPACTION_THRESHOLD,
  SHARED_EDIT_HOURLY_LIMIT_AGENT,
  SHARED_EDIT_HOURLY_LIMIT_HUMAN,
  SHARED_EDIT_MAX_DIG_RADIUS_M,
} from './validate.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-edits.sql'),
  'utf8',
);
const smoothMigrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-13-shared-edits-smooth-action.sql'),
  'utf8',
);

const SMALL_CIRC_M = 262_144;

function createSqliteD1(applySmoothMigration = true): {
  db: D1Database;
  sqlite: DatabaseSync;
  close: () => void;
} {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migrationSql);
  if (applySmoothMigration) sqlite.exec(smoothMigrationSql);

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

  const db = {
    prepare(sql: string) {
      return wrap(sql, []);
    },
  } as unknown as D1Database;

  return { db, sqlite, close: () => sqlite.close() };
}

describe('Phase-3 authoritative shared digging & building edits (D1 migration + store)', () => {
  it('enforces dig radius <= 3 m, 35 m wrap-safe protected zones, and agent: anti-spoofing', async () => {
    const { db, close } = createSqliteD1();
    try {
      const tilesAround = SMALL_CIRC_M / TILE_BASE_M;
      const zones = [
        {
          id: 'spawn-seam',
          kind: 'spawn' as const,
          pos: { ts0: 0, s: 5, u: 0, h: 100 },
        },
        {
          id: 'landmark-arch',
          kind: 'landmark' as const,
          pos: { ts0: 10, s: 0, u: 200, h: 100 },
        },
      ];

      // 1. Dig radius > 3.0 m rejected (400).
      const tooBig = await submitSharedEditOp(
        db,
        'amber-hollow',
        {
          kind: 'dig',
          action: 'carve',
          entityId: 'dig-big',
          clientOpId: 'op-big',
          authorId: 'guest:tavu',
          authorKind: 'human',
          simTimeS: 10,
          payload: {
            pos: { ts0: 20, s: 10, u: 500, h: 100 },
            radiusM: SHARED_EDIT_MAX_DIG_RADIUS_M + 0.5,
          },
        },
        { circumferenceM: SMALL_CIRC_M, protectedZones: zones },
      );
      expect(tooBig.ok).toBe(false);
      if (!tooBig.ok) expect(tooBig.status).toBe(400);

      // 2. Edit 15 m before s=0 wrap seam (20 m from spawn at s=+5) blocked by 35 m protected zone (403)!
      const nearSeamSpawn = await submitSharedEditOp(
        db,
        'amber-hollow',
        {
          kind: 'dig',
          action: 'carve',
          entityId: 'dig-spawn',
          clientOpId: 'op-spawn',
          authorId: 'guest:tavu',
          authorKind: 'human',
          simTimeS: 11,
          payload: {
            pos: { ts0: tilesAround - 1, s: TILE_BASE_M - 15, u: 0, h: 100 },
            radiusM: 2.0,
          },
        },
        { circumferenceM: SMALL_CIRC_M, protectedZones: zones },
      );
      expect(nearSeamSpawn.ok).toBe(false);
      if (!nearSeamSpawn.ok) {
        expect(nearSeamSpawn.status).toBe(403);
        expect(nearSeamSpawn.code).toBe('protected_zone');
      }

      // 3. Human spoofing `agent:` prefix rejected; agent missing `agent:` prefix rejected.
      const humanSpoof = await submitSharedEditOp(
        db,
        'amber-hollow',
        {
          kind: 'build',
          action: 'place',
          entityId: 'b-spoof',
          clientOpId: 'op-spoof',
          authorId: 'agent:mcp:fake',
          authorKind: 'human',
          simTimeS: 12,
          payload: {
            pos: { ts0: 20, s: 10, u: 500, h: 100 },
            partKind: 'wall',
            material: 'stone',
            yawDeg: 0,
          },
        },
        { circumferenceM: SMALL_CIRC_M },
      );
      expect(humanSpoof.ok).toBe(false);

      const badAgent = await submitSharedEditOp(
        db,
        'amber-hollow',
        {
          kind: 'build',
          action: 'place',
          entityId: 'b-bad-agent',
          clientOpId: 'op-bad-agent',
          authorId: 'guest:not-agent',
          authorKind: 'agent',
          simTimeS: 12,
          payload: {
            pos: { ts0: 20, s: 10, u: 500, h: 100 },
            partKind: 'wall',
            material: 'stone',
            yawDeg: 0,
          },
        },
        { circumferenceM: SMALL_CIRC_M },
      );
      expect(badAgent.ok).toBe(false);

      // 4. Valid dig outside protected zones succeeds with radius <= 3.0 m!
      const validDig = await submitSharedEditOp(
        db,
        'amber-hollow',
        {
          kind: 'dig',
          action: 'carve',
          entityId: 'dig-ok-1',
          clientOpId: 'op-dig-1',
          authorId: 'guest:tavu',
          authorKind: 'human',
          simTimeS: 15,
          payload: {
            pos: { ts0: 20, s: 10, u: 500, h: 100 },
            radiusM: 2.5,
            strength: 0.8,
          },
        },
        { circumferenceM: SMALL_CIRC_M, protectedZones: zones },
      );
      expect(validDig.ok).toBe(true);
    } finally {
      close();
    }
  });

  it('enforces hourly quotas (256 human vs 128 agent), idempotent retries, and build remove ownership', async () => {
    const { db, close } = createSqliteD1();
    try {
      const limiter = new HourlyEditRateLimiter(
        SHARED_EDIT_HOURLY_LIMIT_HUMAN,
        SHARED_EDIT_HOURLY_LIMIT_AGENT,
      );
      const t0 = 1_700_000_000_000;
      expect(limiter.limitFor('human')).toBe(256);
      expect(limiter.limitFor('agent')).toBe(128);

      // Exhaust agent quota (128 ops/hr) in 1ms, 129th blocked, human still has 256 remaining!
      for (let i = 0; i < 128; i++) {
        expect(limiter.allow('agent:mcp:digger-1', 'agent', t0)).toBe(true);
      }
      expect(limiter.allow('agent:mcp:digger-1', 'agent', t0)).toBe(false);
      expect(limiter.remaining('guest:alice', 'human', t0)).toBe(256);

      // Retry of an existing clientOpId succeeds idempotently even if limiter is exhausted; mismatch returns 409.
      const tightLimiter = new HourlyEditRateLimiter(1, 1);
      const first = await submitSharedEditOp(
        db,
        'amber-hollow',
        {
          kind: 'build',
          action: 'place',
          entityId: 'part-1',
          clientOpId: 'op-p1',
          authorId: 'guest:alice',
          authorKind: 'human',
          simTimeS: 20,
          payload: {
            pos: { ts0: 5, s: 10, u: 60, h: 10 },
            partKind: 'foundation',
            material: 'basalt',
            yawDeg: 90,
          },
        },
        { circumferenceM: SMALL_CIRC_M, limiter: tightLimiter, now: () => t0 },
      );
      expect(first.ok).toBe(true);

      const dup = await submitSharedEditOp(
        db,
        'amber-hollow',
        {
          kind: 'build',
          action: 'place',
          entityId: 'part-1',
          clientOpId: 'op-p1',
          authorId: 'guest:alice',
          authorKind: 'human',
          simTimeS: 20,
          payload: {
            pos: { ts0: 5, s: 10, u: 60, h: 10 },
            partKind: 'foundation',
            material: 'basalt',
            yawDeg: 90,
          },
        },
        { circumferenceM: SMALL_CIRC_M, limiter: tightLimiter, now: () => t0 },
      );
      expect(dup.ok).toBe(true);
      if (dup.ok) expect(dup.duplicate).toBe(true);

      const conflict = await submitSharedEditOp(
        db,
        'amber-hollow',
        {
          kind: 'build',
          action: 'place',
          entityId: 'part-1',
          clientOpId: 'op-p1',
          authorId: 'guest:alice',
          authorKind: 'human',
          simTimeS: 20,
          payload: {
            pos: { ts0: 5, s: 10, u: 60, h: 10 },
            partKind: 'roof',
            material: 'timber',
            yawDeg: 0,
          },
        },
        { circumferenceM: SMALL_CIRC_M, limiter: tightLimiter, now: () => t0 },
      );
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) expect(conflict.status).toBe(409);

      // Different author cannot remove guest:alice's build part (403).
      const stealRemove = await submitSharedEditOp(
        db,
        'amber-hollow',
        {
          chunkX: 10,
          chunkY: 0,
          chunkZ: 1,
          rs: 0,
          ru: 0,
          kind: 'build',
          action: 'remove',
          entityId: 'part-1',
          clientOpId: 'op-steal',
          authorId: 'agent:mcp:griefer',
          authorKind: 'agent',
          simTimeS: 25,
          payload: {},
        },
        { circumferenceM: SMALL_CIRC_M },
      );
      expect(stealRemove.ok).toBe(false);
      if (!stealRemove.ok) {
        expect(stealRemove.status).toBe(403);
        expect(stealRemove.code).toBe('forbidden_owner');
      }
    } finally {
      close();
    }
  });

  it('triggers >256 ops/chunk snapshot compaction, serves snapshot+delta with hideAgents, and invalidates snapshots on 1-action rollback', async () => {
    const { db, close } = createSqliteD1();
    try {
      const pos = { ts0: 4, s: 8, u: 100, h: 10 };
      let lastChunk = { chunkX: 0, chunkY: 0, chunkZ: 0 };

      // Insert 257 ops into one chunk (1 human build + 256 agent digs) -> crosses >256 threshold!
      const humanBuild = await submitSharedEditOp(
        db,
        'amber-hollow',
        {
          kind: 'build',
          action: 'place',
          entityId: 'human-tower',
          clientOpId: 'op-h-tower',
          authorId: 'guest:builder',
          authorKind: 'human',
          simTimeS: 1,
          payload: { pos, partKind: 'pillar', material: 'stone', yawDeg: 0 },
        },
        { circumferenceM: SMALL_CIRC_M },
      );
      expect(humanBuild.ok).toBe(true);
      if (humanBuild.ok) {
        lastChunk = humanBuild.op.chunk;
        expect(humanBuild.needsCompaction).toBe(false);
      }

      let sawCompactionTrigger = false;
      for (let i = 1; i <= SHARED_EDIT_COMPACTION_THRESHOLD; i++) {
        const res = await submitSharedEditOp(
          db,
          'amber-hollow',
          {
            kind: 'dig',
            action: 'carve',
            entityId: `agent-dig-${i}`,
            clientOpId: `op-ad-${i}`,
            authorId: 'agent:mcp:excavator',
            authorKind: 'agent',
            simTimeS: 10 + i,
            payload: { pos, radiusM: 1.5, strength: 0.5 },
          },
          { circumferenceM: SMALL_CIRC_M },
        );
        expect(res.ok).toBe(true);
        if (res.ok && res.needsCompaction) sawCompactionTrigger = true;
      }
      expect(sawCompactionTrigger).toBe(true);

      // Compact chunk snapshot with R2 offload metadata.
      const snap = await compactChunkSnapshot(db, 'amber-hollow', lastChunk, {
        r2Key: 'chunks/amber-hollow/8_0_3/v1.json',
        now: () => 50_000,
      });
      expect(snap).not.toBeNull();
      expect(snap?.opCount).toBe(257);
      expect(snap?.payload.digOpCount).toBe(256);
      expect(snap?.payload.activeBuilds.map((b) => b.entityId)).toEqual(['human-tower']);
      expect(snap?.r2Key).toBe('chunks/amber-hollow/8_0_3/v1.json');

      // Querying since=0 returns the compacted snapshot + 0 delta ops!
      const qAll = await queryChunkEdits(db, 'amber-hollow', lastChunk);
      expect(qAll.snapshot?.snapshotHash).toBe(snap?.snapshotHash);
      expect(qAll.ops).toHaveLength(0);

      // Querying with hideAgents=true returns only the human build op!
      const qHuman = await queryChunkEdits(db, 'amber-hollow', lastChunk, { hideAgents: true });
      expect(qHuman.ops.map((o) => o.entityId)).toEqual(['human-tower']);

      // 1-action rollback of agent:mcp:excavator hides all 256 agent ops AND invalidates the stale chunk snapshot!
      const rb = await rollbackSharedEditsByAuthor(db, 'agent:mcp:excavator', 'amber-hollow');
      expect(rb).toEqual({ hiddenCount: 256, invalidatedChunks: 1 });

      const qAfterRb = await queryChunkEdits(db, 'amber-hollow', lastChunk);
      expect(qAfterRb.snapshot).toBeNull();
      expect(qAfterRb.ops.map((o) => o.entityId)).toEqual(['human-tower']);
    } finally {
      close();
    }
  });

  it('rejects out-of-range RingPos coordinates that would overflow D1 chunk/region integers', () => {
    const baseOp = {
      kind: 'dig',
      action: 'carve',
      entityId: 'overflow-dig',
      clientOpId: 'op-overflow',
      authorId: 'guest:alice',
      authorKind: 'human',
      simTimeS: 5,
      payload: {
        pos: { ts0: 0, s: 10, u: 60, h: 10 },
        radiusM: 1.0,
        strength: 0.5,
      },
    };
    for (const badPos of [
      { ts0: 0x80000000, s: 10, u: 60, h: 10 },
      { ts0: 0, s: 1e300, u: 60, h: 10 },
      { ts0: 0, s: 10, u: 1e300, h: 10 },
      { ts0: 0, s: 10, u: 60, h: 1e300 },
    ]) {
      const checked = checkSharedEditOpInput(
        { ...baseOp, payload: { ...baseOp.payload, pos: badPos } },
        SMALL_CIRC_M,
      );
      expect(checked.ok).toBe(false);
    }

    // Explicit null strength/yawDeg must be rejected (only undefined defaults), and NaN limiter bounds must not bypass quotas.
    expect(
      checkSharedEditOpInput(
        { ...baseOp, payload: { ...baseOp.payload, strength: null } },
        SMALL_CIRC_M,
      ).ok,
    ).toBe(false);
    const nanLimiter = new HourlyEditRateLimiter(Number.NaN, Number.NaN, Number.NaN);
    expect(nanLimiter.limitFor('human')).toBeGreaterThan(0);
    expect(nanLimiter.limitFor('agent')).toBeGreaterThan(0);
    expect(nanLimiter.allow('guest:nan-clock', 'human', Number.NaN)).toBe(true);
  });

  it('compacts only every +threshold uncompacted delta ops and guards monotonic snapshot up_to_seq (#4762)', async () => {
    const { db, close } = createSqliteD1();
    try {
      const pos = { ts0: 6, s: 12, u: 180, h: 12 };
      const submitDig = (i: number) =>
        submitSharedEditOp(
          db,
          'amber-hollow',
          {
            kind: 'dig',
            action: 'carve',
            entityId: `delta-dig-${i}`,
            clientOpId: `op-delta-${i}`,
            authorId: 'guest:delta',
            authorKind: 'human',
            simTimeS: i,
            payload: { pos, radiusM: 1.0, strength: 0.5 },
          },
          { circumferenceM: SMALL_CIRC_M, compactionThreshold: 2 },
        );

      const r1 = await submitDig(1);
      const r2 = await submitDig(2);
      const r3 = await submitDig(3);
      expect(r1.ok && !r1.needsCompaction).toBe(true);
      expect(r2.ok && !r2.needsCompaction).toBe(true);
      expect(r3.ok && r3.needsCompaction).toBe(true);
      if (!r3.ok) return;

      const chunk = r3.op.chunk;
      const snap3 = await compactChunkSnapshot(db, 'amber-hollow', chunk, { now: () => 1000 });
      expect(snap3?.upToSeq).toBe(r3.seq);
      expect(snap3?.opCount).toBe(3);

      // Ops 4 & 5 stay below delta threshold (1, 2 <= 2) so needsCompaction stays false despite chunkOpCount > 2!
      const r4 = await submitDig(4);
      const r5 = await submitDig(5);
      expect(r4.ok && r4.chunkOpCount === 4 && !r4.needsCompaction).toBe(true);
      expect(r5.ok && r5.chunkOpCount === 5 && !r5.needsCompaction).toBe(true);

      // Op 6 crosses +2 delta threshold (3 uncompacted ops since upToSeq=3) -> needsCompaction = true
      const r6 = await submitDig(6);
      expect(r6.ok && r6.chunkOpCount === 6 && r6.needsCompaction).toBe(true);
      if (!r6.ok) return;

      const snap6 = await compactChunkSnapshot(db, 'amber-hollow', chunk, { now: () => 2000 });
      expect(snap6?.upToSeq).toBe(r6.seq);
      expect(snap6?.opCount).toBe(6);

      // Op 7 resets back to delta=1 <= 2 -> needsCompaction = false
      const r7 = await submitDig(7);
      expect(r7.ok && !r7.needsCompaction).toBe(true);

      // Simulate a stale compaction attempt trying to regress up_to_seq backward (e.g. concurrent race):
      // inserting/updating with lower up_to_seq must be rejected by WHERE excluded.up_to_seq >= up_to_seq.
      await db
        .prepare(
          `INSERT INTO shared_chunk_snapshots (
             ring_key, chunk_x, chunk_y, chunk_z, up_to_seq, op_count,
             snapshot_hash, r2_key, payload_json, updated_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, '{}', ?8)
           ON CONFLICT (ring_key, chunk_x, chunk_y, chunk_z) DO UPDATE SET
             up_to_seq = excluded.up_to_seq,
             op_count = excluded.op_count,
             snapshot_hash = excluded.snapshot_hash
           WHERE excluded.up_to_seq >= shared_chunk_snapshots.up_to_seq`,
        )
        .bind('amber-hollow', chunk.chunkX, chunk.chunkY, chunk.chunkZ, 2, 2, 'stale000', 500)
        .run();

      const afterStale = await queryChunkEdits(db, 'amber-hollow', chunk);
      expect(afterStale.snapshot?.upToSeq).toBe(r6.seq);
      expect(afterStale.snapshot?.snapshotHash).toBe(snap6?.snapshotHash);
      expect(afterStale.ops.map((o) => o.entityId)).toEqual(['delta-dig-7']);

      // Verify compactChunkSnapshot() itself preserves a higher concurrent up_to_seq and returns the winning row
      await db
        .prepare(
          `UPDATE shared_chunk_snapshots
              SET up_to_seq = 9999, op_count = 9999, snapshot_hash = 'winner99'
            WHERE ring_key = ?1 AND chunk_x = ?2 AND chunk_y = ?3 AND chunk_z = ?4`,
        )
        .bind('amber-hollow', chunk.chunkX, chunk.chunkY, chunk.chunkZ)
        .run();
      const staleCompact = await compactChunkSnapshot(db, 'amber-hollow', chunk, {
        now: () => 3000,
      });
      expect(staleCompact?.upToSeq).toBe(9999);
      expect(staleCompact?.snapshotHash).toBe('winner99');
    } finally {
      close();
    }
  });

  it('persists literal dig smooth ops (with optional/defaulted targetHM), migrates existing rows safely, and keeps MCP catalog frozen (#5823)', async () => {
    expect(DIG_EDIT_ACTIONS).toEqual(['carve', 'fill', 'flatten', 'smooth']);
    expect(MCP_DIG_EDIT_ACTIONS).toEqual(['carve', 'fill', 'flatten']);
    const pos = { ts0: 4, s: 12, u: 96, h: 18.25 };

    const smoothChecked = checkSharedEditOpInput(
      {
        kind: 'dig',
        action: 'smooth',
        entityId: 'sidekick-1-1',
        clientOpId: 'sk-smooth-1',
        authorId: 'agent:p_0123456789abcdef0123456789abcdef:1',
        authorKind: 'agent',
        simTimeS: 1.5,
        payload: { pos, radiusM: 1.75, strength: 0.65, targetHM: 18.1254 },
      },
      SMALL_CIRC_M,
    );
    expect(smoothChecked.ok).toBe(true);
    if (smoothChecked.ok) {
      expect(smoothChecked.value.action).toBe('smooth');
      expect('targetHM' in smoothChecked.value.payload).toBe(true);
      if ('targetHM' in smoothChecked.value.payload) {
        expect(smoothChecked.value.payload.targetHM).toBe(18.125);
      }
    }

    // Seed pre-migration DB, verify old CHECK rejects 'smooth', run 2026-12-13-shared-edits-smooth-action.sql,
    // and assert existing rows, monotonic AUTOINCREMENT seq, indexes, and literal 'smooth' persistence all hold.
    const { db, sqlite, close } = createSqliteD1(false);
    try {
      const legacyCarve = await submitSharedEditOp(
        db,
        'amber-hollow',
        {
          kind: 'dig',
          action: 'carve',
          entityId: 'legacy-dig-1',
          clientOpId: 'legacy-carve-1',
          authorId: 'guest:alice',
          authorKind: 'human',
          simTimeS: 1.0,
          payload: { pos, radiusM: 1.2, strength: 0.5 },
        },
        { circumferenceM: SMALL_CIRC_M },
      );
      expect(legacyCarve.ok).toBe(true);
      await expect(
        submitSharedEditOp(
          db,
          'amber-hollow',
          {
            kind: 'dig',
            action: 'smooth',
            entityId: 'pre-mig-smooth',
            clientOpId: 'pre-mig-smooth-1',
            authorId: 'agent:p_0123456789abcdef0123456789abcdef:1',
            authorKind: 'agent',
            simTimeS: 1.5,
            payload: { pos, radiusM: 1.5, strength: 0.65 },
          },
          { circumferenceM: SMALL_CIRC_M },
        ),
      ).rejects.toThrow(/CHECK constraint/i);

      sqlite.exec(smoothMigrationSql);

      const persistedSmooth = await submitSharedEditOp(
        db,
        'amber-hollow',
        {
          kind: 'dig',
          action: 'smooth',
          entityId: 'sidekick-1-smooth-d1',
          clientOpId: 'sk-smooth-d1-1',
          authorId: 'agent:p_0123456789abcdef0123456789abcdef:1',
          authorKind: 'agent',
          simTimeS: 2.0,
          payload: { pos, radiusM: 1.5, strength: 0.65 },
        },
        { circumferenceM: SMALL_CIRC_M },
      );
      expect(persistedSmooth.ok).toBe(true);
      if (persistedSmooth.ok) {
        expect(persistedSmooth.seq).toBe(2);
        expect(persistedSmooth.op.action).toBe('smooth');
        expect(persistedSmooth.op.payload.targetHM).toBe(18.25);

        const queried = await queryChunkEdits(db, 'amber-hollow', persistedSmooth.op.chunk);
        expect(queried.ops.map((o) => [o.seq, o.action])).toEqual([
          [1, 'carve'],
          [2, 'smooth'],
        ]);

        // Reusing clientOpId with 'flatten' instead of 'smooth' conflicts (409).
        const conflict = await submitSharedEditOp(
          db,
          'amber-hollow',
          {
            kind: 'dig',
            action: 'flatten',
            entityId: 'sidekick-1-smooth-d1',
            clientOpId: 'sk-smooth-d1-1',
            authorId: 'agent:p_0123456789abcdef0123456789abcdef:1',
            authorKind: 'agent',
            simTimeS: 2.0,
            payload: { pos, radiusM: 1.5, strength: 0.65, targetHM: 18.25 },
          },
          { circumferenceM: SMALL_CIRC_M },
        );
        expect(conflict).toMatchObject({ ok: false, status: 409, code: 'conflict' });

        // All 6 indexes survive rebuild and 1-action rollback hides the 'smooth' op cleanly.
        const idxNames = (
          sqlite
            .prepare(
              "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'shared_edit_ops'",
            )
            .all() as { name: string }[]
        ).map((r) => r.name);
        for (const expectedIdx of [
          'idx_shared_edit_ops_chunk',
          'idx_shared_edit_ops_region',
          'idx_shared_edit_ops_author',
          'idx_shared_edit_ops_ring_kind_entity',
          'idx_shared_edit_ops_hidden_created_seq',
          'idx_shared_edit_ops_hidden_ring_created',
        ]) {
          expect(idxNames).toContain(expectedIdx);
        }
        const rb = await rollbackSharedEditsByAuthor(
          db,
          'agent:p_0123456789abcdef0123456789abcdef:1',
          'amber-hollow',
        );
        expect(rb.hiddenCount).toBe(1);
      }
    } finally {
      close();
    }

    const noTargetChecked = checkSharedEditOpInput(
      {
        kind: 'dig',
        action: 'carve',
        entityId: 'sidekick-1-2',
        clientOpId: 'sk-carve-2',
        authorId: 'guest:alice',
        authorKind: 'human',
        simTimeS: 2,
        payload: { pos, radiusM: 1.2, strength: 0.5 },
      },
      SMALL_CIRC_M,
    );
    expect(noTargetChecked.ok).toBe(true);
    if (noTargetChecked.ok && 'radiusM' in noTargetChecked.value.payload) {
      expect(Object.hasOwn(noTargetChecked.value.payload, 'targetHM')).toBe(false);
    }

    for (const badTargetHM of [Number.NaN, Number.POSITIVE_INFINITY, -2e7, '12.5', null]) {
      const bad = checkSharedEditOpInput(
        {
          kind: 'dig',
          action: 'flatten',
          entityId: 'sidekick-1-3',
          clientOpId: 'sk-bad-thm',
          authorId: 'guest:alice',
          authorKind: 'human',
          simTimeS: 2,
          payload: { pos, radiusM: 1.5, targetHM: badTargetHM },
        },
        SMALL_CIRC_M,
      );
      expect(bad.ok).toBe(false);
    }
  });
});
