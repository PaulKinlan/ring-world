// Real Miniflare / Wrangler Durable Object integration test for `SidekickDO` (#4878).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SidekickSnapshot, SidekickTask } from '@arcward/core';
import { ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { unstable_startWorker } from 'wrangler';
import { testSession } from '../identity/fixtures.ts';
import { ringPosToShardRegion } from '../presence-do/agent-bridge.ts';
import { chunkAndRegionForPos } from '../shared-edits/validate.ts';
import { base64ToArrayBuffer, encodeSidekickSnapshotWire } from './codec.ts';
import {
  bytesEqualArrayBuffer,
  replaySidekickOpLog,
  type SidekickRecordedOp,
  SidekickRunner,
} from './public.ts';

const here = dirname(fileURLToPath(import.meta.url));
const harnessEntry = join(here, 'dev-harness.ts');

async function startSidekickWorker(includeRegionShard = false) {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-sidekick-miniflare-'));
  const stateDir = join(dir, 'state');
  const configPath = join(dir, 'wrangler.jsonc');
  const entry = includeRegionShard ? join(here, 'shared', 'dev-harness.ts') : harnessEntry;
  writeFileSync(
    configPath,
    JSON.stringify(
      {
        name: 'arcward-sidekick-do-test',
        main: entry,
        compatibility_date: '2026-04-01',
        durable_objects: {
          bindings: [
            { name: 'SIDEKICK_DO', class_name: 'SidekickDO' },
            ...(includeRegionShard
              ? [{ name: 'REGION_SHARD_DO', class_name: 'SharedEditRegionShardDO' }]
              : []),
          ],
        },
        migrations: [
          {
            tag: 'v1',
            new_sqlite_classes: includeRegionShard
              ? ['SidekickDO', 'SharedEditRegionShardDO']
              : ['SidekickDO'],
          },
        ],
      },
      null,
      2,
    ),
    'utf8',
  );
  const worker = await unstable_startWorker({
    config: configPath,
    bindings: {
      ENV: { type: 'plain_text', value: 'dev' },
      ISOLATION_MODE: { type: 'plain_text', value: 'enforce' },
      IDENTITY_SECRET: { type: 'plain_text', value: 'miniflare-sidekick-secret-0123456789' },
    },
    dev: {
      persist: stateDir,
      server: { hostname: '127.0.0.1', port: 0 },
      inspector: false,
      logLevel: 'error',
      watch: false,
    },
  });
  await worker.ready;
  const base = await worker.url;
  return {
    base,
    fetch: (path: string, init?: RequestInit) => fetch(new URL(path, base), init),
    async dispose() {
      await worker.dispose().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function connectShardWs(
  base: URL,
  ringKey: string,
  rs: number,
  ru: number,
  authorId: string,
  hideAgents: boolean,
) {
  const wsUrl = new URL(`/shard/${encodeURIComponent(ringKey)}/${rs}/${ru}/ws`, base);
  wsUrl.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  wsUrl.searchParams.set('authorId', authorId);
  wsUrl.searchParams.set('actorKind', 'human');
  wsUrl.searchParams.set('hideAgents', hideAgents ? '1' : '0');
  const messages: Array<Record<string, unknown>> = [];
  let openedResolve!: () => void;
  const opened = new Promise<void>((res) => {
    openedResolve = res;
  });
  const ws = new WebSocket(wsUrl);
  ws.addEventListener('open', () => openedResolve());
  ws.addEventListener('message', (ev) => {
    if (typeof ev.data === 'string') messages.push(JSON.parse(ev.data) as Record<string, unknown>);
  });
  return { ws, opened, messages };
}

describe('SidekickDO Miniflare Durable Object integration (#4878)', () => {
  it('runs real DO handoff, scheduled alarms, stale lease rejection, deterministic replay, and ack purge', async () => {
    const worker = await startSidekickWorker();
    try {
      const alice = await testSession(worker);
      const bob = await testSession(worker);
      const spec = ringSpecFromSeed(7777n, 'sidekick-miniflare', { ringClass: 'small' }).spec;
      const queue: SidekickTask[] = [
        {
          ownerId: alice.playerId,
          sidekick: `${alice.playerId}:1`,
          id: 'mf-flatten-1',
          commandId: 'mf-cmd-1',
          behaviour: { kind: 'terraform', area: '@target', radiusM: 3.2, shape: 'flatten' },
        },
      ];
      const snap: SidekickSnapshot = {
        spec,
        state: {
          ownerId: alice.playerId,
          sidekick: `${alice.playerId}:1`,
          pose: { pos: { ts0: 0, s: 1_024, u: 0, h: 40 }, look: { yaw: 0, pitch: 0 } },
          mode: 'fly',
          queue,
          status: 'running',
        },
        areaEdits: new ArrayBuffer(0),
      };
      const resolvedRefs = { '@target': { ts0: 0, s: 1_024, u: 0, h: 40 } };

      const clientRunner = new SidekickRunner(snap, { resolvedRefs });
      while (!clientRunner.isFinished) clientRunner.stepSlice({ maxOps: 64, maxTicks: 128 });
      const clientExpected = clientRunner.exportAreaEdits();

      // Cross-owner caller rejected 403 by authenticated gateway
      const bobTry = await worker.fetch(`/_/sidekick/${alice.playerId}:1/handoff`, {
        method: 'POST',
        headers: { ...bob.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'private',
          leaseVersion: 0,
          snapshot: encodeSidekickSnapshotWire(snap),
          resolvedRefs,
        }),
      });
      expect(bobTry.status).toBe(403);

      // Valid owner handoff starts real Miniflare DO + schedules real alarm ticks
      const handoff = await worker.fetch(`/_/sidekick/${alice.playerId}:1/handoff`, {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'private',
          leaseVersion: 0,
          snapshot: encodeSidekickSnapshotWire(snap),
          resolvedRefs,
        }),
      });
      expect(handoff.status).toBe(200);

      // Concurrent conflicting handoff rejected 409
      const conflict = await worker.fetch(`/_/sidekick/${alice.playerId}:1/handoff`, {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'private',
          leaseVersion: 1,
          snapshot: encodeSidekickSnapshotWire(snap),
          resolvedRefs,
        }),
      });
      expect(conflict.status).toBe(409);

      // Wait for real workerd DO alarms to drive flatten task to completion
      const deadline = Date.now() + 15_000;
      let statusBody: { active: boolean; stopReason: string; completedOps: number } | null = null;
      while (Date.now() < deadline) {
        const res = await worker.fetch(`/_/sidekick/${alice.playerId}:1/status`, {
          headers: alice.human,
        });
        expect(res.status).toBe(200);
        statusBody = (await res.json()) as {
          active: boolean;
          stopReason: string;
          completedOps: number;
        };
        if (!statusBody.active && statusBody.completedOps > 0) break;
        await new Promise((r) => setTimeout(r, 300));
      }
      expect(statusBody?.active).toBe(false);
      expect(statusBody?.stopReason).toBe('completed');
      expect((statusBody?.completedOps ?? 0) > 0).toBe(true);

      // Stale take-back rejected, valid take-back returns deterministic op log
      const staleTake = await worker.fetch(`/_/sidekick/${alice.playerId}:1/take-back`, {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedLeaseVersion: 0 }),
      });
      expect(staleTake.status).toBe(409);

      const takeBack = await worker.fetch(`/_/sidekick/${alice.playerId}:1/take-back`, {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedLeaseVersion: 1 }),
      });
      expect(takeBack.status).toBe(200);
      const taken = (await takeBack.json()) as {
        lease: { holder: string; version: number };
        ops: SidekickRecordedOp[];
        finalAreaEditsBase64: string;
      };
      expect(taken.lease.holder).toBe('client');
      expect(taken.lease.version).toBe(2);

      const replayed = replaySidekickOpLog(spec, snap.areaEdits, taken.ops);
      expect(bytesEqualArrayBuffer(replayed.packedAreaEdits, clientExpected)).toBe(true);
      expect(
        bytesEqualArrayBuffer(base64ToArrayBuffer(taken.finalAreaEditsBase64), clientExpected),
      ).toBe(true);

      // Ack purges private DO storage
      const ack = await worker.fetch(`/_/sidekick/${alice.playerId}:1/ack`, {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({ leaseVersion: 2 }),
      });
      expect(ack.status).toBe(200);
    } finally {
      await worker.dispose();
    }
  });

  it('executes shared-world /w/ handoff across real Miniflare SidekickDO -> REGION_SHARD_DO alarms, WebSocket broadcasts, hideAgents, and protected-zone stop (#5808)', async () => {
    const worker = await startSidekickWorker(true);
    let visibleWs: WebSocket | undefined;
    let hiddenWs: WebSocket | undefined;
    try {
      const alice = await testSession(worker);
      const bob = await testSession(worker);
      const spec = ringSpecFromSeed(8181n, 'amber-hollow', { ringClass: 'small' }).spec;
      const seamPos = { ts0: spec.circumferenceM / 2048, s: -4, u: 80, h: 16 };
      const { rs, ru } = ringPosToShardRegion(seamPos, spec.circumferenceM);
      const { chunk } = chunkAndRegionForPos(seamPos, spec.circumferenceM);

      const clientVisible = connectShardWs(
        worker.base,
        'amber-hollow',
        rs,
        ru,
        alice.playerId,
        false,
      );
      const clientHidden = connectShardWs(worker.base, 'amber-hollow', rs, ru, bob.playerId, true);
      visibleWs = clientVisible.ws;
      hiddenWs = clientHidden.ws;
      await Promise.all([clientVisible.opened, clientHidden.opened]);
      await new Promise((r) => setTimeout(r, 100));

      const snap: SidekickSnapshot = {
        spec,
        state: {
          ownerId: alice.playerId,
          sidekick: `${alice.playerId}:1`,
          mode: 'fly',
          pose: { pos: seamPos, look: { yaw: 0, pitch: 0 } },
          queue: [
            {
              ownerId: alice.playerId,
              sidekick: `${alice.playerId}:1`,
              id: 'mf-shared-dig',
              commandId: 'mf-shared-cmd-1',
              behaviour: { kind: 'terraform', area: '@target', radiusM: 1.5, shape: 'dig' },
            },
            {
              ownerId: alice.playerId,
              sidekick: `${alice.playerId}:1`,
              id: 'mf-shared-flatten',
              commandId: 'mf-shared-cmd-2',
              behaviour: { kind: 'terraform', area: '@target', radiusM: 1.5, shape: 'flatten' },
            },
          ],
          status: 'running',
        },
        areaEdits: new ArrayBuffer(0),
      };

      const handoff = await worker.fetch(`/_/sidekick/${alice.playerId}:1/handoff`, {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'shared',
          ringKey: 'amber-hollow',
          leaseVersion: 0,
          snapshot: encodeSidekickSnapshotWire(snap),
          resolvedRefs: { '@target': seamPos },
        }),
      });
      expect(handoff.status).toBe(200);
      expect(await handoff.json()).toMatchObject({
        ok: true,
        worldScope: 'shared',
        ringKey: 'amber-hollow',
      });

      interface SharedStatusBody {
        active: boolean;
        stopReason: string;
        completedOps: number;
        worldScope: string;
      }
      const deadline = Date.now() + 15_000;
      let statusBody: SharedStatusBody | null = null;
      while (Date.now() < deadline) {
        const res = await worker.fetch(`/_/sidekick/${alice.playerId}:1/status`, {
          headers: alice.human,
        });
        expect(res.status).toBe(200);
        statusBody = (await res.json()) as SharedStatusBody;
        if (!statusBody.active) break;
        await new Promise((r) => setTimeout(r, 300));
      }
      expect(statusBody?.active).toBe(false);
      expect(statusBody?.worldScope).toBe('shared');
      expect(statusBody?.stopReason).toBe('completed');
      expect((statusBody?.completedOps ?? 0) > 0).toBe(true);

      await new Promise((r) => setTimeout(r, 100));
      const editEvents = clientVisible.messages.filter((m) => m.type === 'shared_edit_accepted');
      expect(editEvents.length).toBeGreaterThan(0);
      expect(clientHidden.messages.filter((m) => m.type === 'shared_edit_accepted')).toHaveLength(
        0,
      );

      const firstBroadcast = editEvents[0] as {
        op?: { chunk?: { chunkX: number; chunkY: number; chunkZ: number } };
      };
      const persistedChunk = firstBroadcast.op?.chunk ?? chunk;
      const persisted = (await (
        await worker.fetch(
          `/shard/amber-hollow/${rs}/${ru}/edits/${persistedChunk.chunkX}/${persistedChunk.chunkY}/${persistedChunk.chunkZ}`,
        )
      ).json()) as { ops: Array<{ authorId: string; action: string }> };
      expect(persisted.ops.length).toBe(statusBody?.completedOps);
      expect(persisted.ops[0]?.authorId).toBe(`agent:${alice.playerId}:1`);
      expect(persisted.ops[0]?.action).toBe('carve');

      // Second sidekick targeting 35 m spawn protected zone stops cleanly with stopReason 'blocked'
      const spawnPos = { ts0: 0, s: 5, u: 0, h: 12 };
      const blockedSnap: SidekickSnapshot = {
        ...snap,
        state: {
          ...snap.state,
          sidekick: `${alice.playerId}:2`,
          pose: { pos: spawnPos, look: { yaw: 0, pitch: 0 } },
          queue: [
            {
              ownerId: alice.playerId,
              sidekick: `${alice.playerId}:2`,
              id: 'mf-shared-prot',
              commandId: 'mf-shared-cmd-prot',
              behaviour: { kind: 'terraform', area: '@target', radiusM: 2.0, shape: 'dig' },
            },
          ],
        },
      };
      const blockedHandoff = await worker.fetch(`/_/sidekick/${alice.playerId}:2/handoff`, {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'shared',
          ringKey: 'amber-hollow',
          leaseVersion: 0,
          snapshot: encodeSidekickSnapshotWire(blockedSnap),
          resolvedRefs: { '@target': spawnPos },
        }),
      });
      expect(blockedHandoff.status).toBe(200);
      let blockedStatus: SharedStatusBody | null = null;
      const blockedDeadline = Date.now() + 15_000;
      while (Date.now() < blockedDeadline) {
        const res = await worker.fetch(`/_/sidekick/${alice.playerId}:2/status`, {
          headers: alice.human,
        });
        expect(res.status).toBe(200);
        blockedStatus = (await res.json()) as SharedStatusBody;
        if (!blockedStatus.active) break;
        await new Promise((r) => setTimeout(r, 300));
      }
      expect(blockedStatus?.active).toBe(false);
      expect(blockedStatus?.stopReason).toBe('blocked');
      expect(blockedStatus?.completedOps).toBe(0);
    } finally {
      visibleWs?.close();
      hiddenWs?.close();
      await worker.dispose();
    }
  });
});
