// Live Cloudflare Workers (`workerd`) + local D1 E2E test for Phase-3 shared-edits HTTP routes:
//   - `POST /_/w/:ringKey/edits`
//   - `GET  /_/w/:ringKey/edits/:chunkX/:chunkY/:chunkZ`
//   - `POST /_/w/:ringKey/edits/rollback`
//   - `POST /admin/api/world/rollback-edits`
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cookieFrom, testSession } from '../identity/fixtures.ts';
import { startTestWorker, type TestWorker } from '../test/worker.ts';

let w: TestWorker;
beforeAll(async () => {
  w = await startTestWorker();
});
afterAll(async () => {
  await w?.dispose();
});

describe('Phase-3 shared-edits HTTP routes in live workerd + D1', () => {
  it('supports submit, idempotency, conflict, protected spawn zone, chunk sync, hideAgents, and rollback', async () => {
    const pos = { ts0: 6, s: 64, u: 96, h: 16 };
    const digBody = {
      kind: 'dig',
      action: 'carve',
      entityId: 'e2e-dig-1',
      clientOpId: 'e2e-op-dig-1',
      authorId: 'e2e-human-1',
      authorKind: 'human',
      simTimeS: 12.5,
      payload: { pos, radiusM: 1.5, strength: 0.8 },
    };

    // 1. Protected 35 m spawn zone rejects near-origin edit with 403 code: protected_zone
    const spawnRes = await w.fetch('/_/w/amber-hollow/edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...digBody,
        clientOpId: 'e2e-op-spawn-blocked',
        payload: { pos: { ts0: 0, s: 5, u: 0, h: 2 }, radiusM: 1.0, strength: 0.5 },
      }),
    });
    expect(spawnRes.status).toBe(403);
    expect(await spawnRes.json()).toMatchObject({ ok: false, code: 'protected_zone' });

    // 2. Valid dig op persists in D1 -> 201 with COOP/COEP headers & top-level seq
    const createRes = await w.fetch('/_/w/amber-hollow/edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(digBody),
    });
    expect(createRes.status).toBe(201);
    expect(createRes.headers.get('cross-origin-opener-policy')).toBeTruthy();
    expect(createRes.headers.get('cache-control')).toBe('no-store');
    const created = (await createRes.json()) as {
      ok: boolean;
      duplicate: boolean;
      seq: number;
      op: { chunk: { chunkX: number; chunkY: number; chunkZ: number } };
    };
    expect(created.ok).toBe(true);
    expect(created.duplicate).toBe(false);
    expect(created.seq).toBeGreaterThan(0);
    const { chunkX, chunkY, chunkZ } = created.op.chunk;

    // 3. Idempotent retry -> 200 duplicate: true, conflicting payload -> 409 conflict
    const Cookie = cookieFrom(createRes);
    const playerId = Cookie.slice('arcward_id='.length).split('.')[0];
    const dupRes = await w.fetch('/_/w/amber-hollow/edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie },
      body: JSON.stringify(digBody),
    });
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toMatchObject({ ok: true, duplicate: true, seq: created.seq });

    const conflictRes = await w.fetch('/_/w/amber-hollow/edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie },
      body: JSON.stringify({ ...digBody, entityId: 'e2e-dig-conflict' }),
    });
    expect(conflictRes.status).toBe(409);
    expect(await conflictRes.json()).toMatchObject({ ok: false, code: 'conflict' });

    // 4. Agent build op in the same chunk -> 201
    const session = await testSession(w);
    const agentRes = await w.fetch('/_/w/amber-hollow/edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...session.agent },
      body: JSON.stringify({
        kind: 'build',
        action: 'place',
        entityId: 'e2e-agent-pillar',
        clientOpId: 'e2e-op-agent-1',
        authorId: 'agent:claude:builder-1',
        authorKind: 'agent',
        simTimeS: 15,
        payload: { pos, partKind: 'pillar', material: 'basalt', yawDeg: 45 },
      }),
    });
    expect(agentRes.status).toBe(201);

    // 5. GET chunk returns both ops; hideAgents=1 hides the agent op
    const syncRes = await w.fetch(`/_/w/amber-hollow/edits/${chunkX}/${chunkY}/${chunkZ}?since=0`);
    expect(syncRes.status).toBe(200);
    const synced = (await syncRes.json()) as {
      nextSeq: number;
      ops: { authorKind: string }[];
    };
    expect(synced.ops).toHaveLength(2);

    const humanOnlyRes = await w.fetch(
      `/_/w/amber-hollow/edits/${chunkX}/${chunkY}/${chunkZ}?since=0&hideAgents=1`,
    );
    expect(humanOnlyRes.status).toBe(200);
    const humanOnly = (await humanOnlyRes.json()) as { ops: { authorKind: string }[] };
    expect(humanOnly.ops).toHaveLength(1);
    expect(humanOnly.ops[0]?.authorKind).toBe('human');

    // 6. Anonymous public rollback is rejected (403 forbidden) and leaves edits untouched (#2584)
    const anonRb = await w.fetch('/_/w/amber-hollow/edits/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authorId: 'e2e-human-1' }),
    });
    expect(anonRb.status).toBe(403);
    expect(await anonRb.json()).toMatchObject({ ok: false, code: 'forbidden' });

    const stillPresentRes = await w.fetch(
      `/_/w/amber-hollow/edits/${chunkX}/${chunkY}/${chunkZ}?since=0`,
    );
    expect(stillPresentRes.status).toBe(200);
    expect(((await stillPresentRes.json()) as { ops: unknown[] }).ops).toHaveLength(2);

    // 7. Admin rollback-edits hides human & agent ops behind /admin (open in ENV=dev)
    const adminHumanRb = await w.fetch('/admin/api/world/rollback-edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authorId: playerId, ringKey: 'amber-hollow' }),
    });
    expect(adminHumanRb.status).toBe(200);
    expect(await adminHumanRb.json()).toMatchObject({
      ok: true,
      authorId: playerId,
      ringKey: 'amber-hollow',
      hiddenCount: 1,
    });

    const adminRb = await w.fetch('/admin/api/world/rollback-edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authorId: session.agentId, ringKey: 'amber-hollow' }),
    });
    expect(adminRb.status).toBe(200);
    expect(adminRb.headers.get('x-robots-tag')).toBe('noindex');
    expect(await adminRb.json()).toMatchObject({
      ok: true,
      authorId: session.agentId,
      ringKey: 'amber-hollow',
      hiddenCount: 1,
    });

    // 8. Chunk is now clean
    const finalSync = await w.fetch(
      `/_/w/amber-hollow/edits/${chunkX}/${chunkY}/${chunkZ}?since=0`,
    );
    expect(finalSync.status).toBe(200);
    expect(((await finalSync.json()) as { ops: unknown[] }).ops).toHaveLength(0);

    // 9. Verify 2026-12-10-collector-perf-indexes.sql applied in live D1 and covers hot lookups (#4762)
    const indexes = w
      .query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'")
      .map((r) => r.name);
    for (const expectedIdx of [
      'idx_shared_edit_ops_ring_kind_entity',
      'idx_shared_edit_ops_hidden_created_seq',
      'idx_world_ops_hidden_created_seq',
      'idx_shared_edit_ops_hidden_ring_created',
      'idx_world_ops_hidden_ring_created',
      'idx_errors_session',
      'idx_reports_session',
      'idx_events_name_received_at',
    ]) {
      expect(indexes).toContain(expectedIdx);
    }

    const plan = w
      .query<{ detail: string }>(
        "EXPLAIN QUERY PLAN SELECT author_id FROM shared_edit_ops WHERE ring_key = ? AND kind = 'build' AND action = 'place' AND entity_id = ? AND hidden = 0 ORDER BY seq DESC LIMIT 1",
        'amber-hollow',
        'e2e-agent-pillar',
      )
      .map((r) => r.detail)
      .join(' ');
    expect(plan).toContain('idx_shared_edit_ops_ring_kind_entity');

    // 10. Literal 'smooth' dig ops persist through live wrangler-migrated D1 and roundtrip on chunk GET (#5823)
    const smoothPos = { ts0: 6, s: 12, u: 96, h: 19.5 };
    const smoothRes = await w.fetch('/_/w/amber-hollow/edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'dig',
        action: 'smooth',
        entityId: 'e2e-smooth-1',
        clientOpId: 'e2e-op-smooth-1',
        authorId: 'e2e-human-1',
        authorKind: 'human',
        simTimeS: 14.0,
        payload: { pos: smoothPos, radiusM: 1.5, strength: 0.65 },
      }),
    });
    expect(smoothRes.status).toBe(201);
    const smoothBody = (await smoothRes.json()) as {
      ok: boolean;
      seq: number;
      op: {
        action: string;
        chunk: { chunkX: number; chunkY: number; chunkZ: number };
        payload: { targetHM?: number };
      };
    };
    expect(smoothBody.ok).toBe(true);
    expect(smoothBody.op.action).toBe('smooth');
    expect(smoothBody.op.payload.targetHM).toBe(19.5);

    const smoothReadRes = await w.fetch(
      `/_/w/amber-hollow/edits/${smoothBody.op.chunk.chunkX}/${smoothBody.op.chunk.chunkY}/${smoothBody.op.chunk.chunkZ}?since=${smoothBody.seq - 1}`,
    );
    expect(smoothReadRes.status).toBe(200);
    const smoothChunk = (await smoothReadRes.json()) as {
      ops: { action: string; payload: { targetHM?: number } }[];
    };
    expect(smoothChunk.ops).toHaveLength(1);
    expect(smoothChunk.ops[0]?.action).toBe('smooth');
    expect(smoothChunk.ops[0]?.payload.targetHM).toBe(19.5);
  });
});
