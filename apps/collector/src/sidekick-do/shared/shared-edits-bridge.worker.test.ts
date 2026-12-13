// Live Miniflare / workerd Durable Object two-client E2E integration test for #4880
// (SidekickDO -> RegionShardDO shared-edits bridge, SQLite D1 store, real WebSockets, hideAgents, refusals & rollback).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SidekickSnapshot, SidekickTask } from '@arcward/core';
import { ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { unstable_startWorker } from 'wrangler';
import { testSession } from '../../identity/fixtures.ts';
import { ringPosToShardRegion } from '../../presence-do/agent-bridge.ts';
import { chunkAndRegionForPos } from '../../shared-edits/validate.ts';
import { encodeSidekickSnapshotWire } from '../codec.ts';
import {
  bytesEqualArrayBuffer,
  replaySidekickOpLog,
  type SidekickRecordedOp,
  SidekickRunner,
} from '../public.ts';
import type { SidekickSharedJobStepResult } from './types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const harnessEntry = join(here, 'dev-harness.ts');

async function startSharedSidekickWorker() {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-sidekick-shared-'));
  const stateDir = join(dir, 'state');
  const configPath = join(dir, 'wrangler.jsonc');
  writeFileSync(
    configPath,
    JSON.stringify(
      {
        name: 'arcward-sidekick-shared-test',
        main: harnessEntry,
        compatibility_date: '2026-04-01',
        durable_objects: {
          bindings: [
            { name: 'SIDEKICK_DO', class_name: 'SidekickDO' },
            { name: 'REGION_SHARD_DO', class_name: 'SharedEditRegionShardDO' },
          ],
        },
        migrations: [
          {
            tag: 'v1',
            new_sqlite_classes: ['SidekickDO', 'SharedEditRegionShardDO'],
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
      IDENTITY_SECRET: { type: 'plain_text', value: 'miniflare-shared-sidekick-secret-012345' },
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

  const messages: Array<
    { kind: 'text'; data: Record<string, unknown> } | { kind: 'binary'; bytes: number }
  > = [];
  let openedResolve!: () => void;
  const opened = new Promise<void>((res) => {
    openedResolve = res;
  });

  const ws = new WebSocket(wsUrl);
  ws.addEventListener('open', () => openedResolve());
  ws.addEventListener('message', (ev) => {
    if (typeof ev.data === 'string') {
      messages.push({ kind: 'text', data: JSON.parse(ev.data) as Record<string, unknown> });
    } else if (ev.data instanceof ArrayBuffer) {
      messages.push({ kind: 'binary', bytes: ev.data.byteLength });
    } else if (ev.data instanceof Blob) {
      void ev.data
        .arrayBuffer()
        .then((buf) => messages.push({ kind: 'binary', bytes: buf.byteLength }));
    }
  });
  return { ws, opened, messages };
}

describe('SidekickDO -> RegionShardDO Miniflare two-client E2E (#4880)', () => {
  it('routes server-side sidekick ops across seam to RegionShardDO once per op, filters hideAgents, refuses protected/burst, and rolls back', async () => {
    const worker = await startSharedSidekickWorker();
    let aliceWs: WebSocket | undefined;
    let bobWs: WebSocket | undefined;
    try {
      const alice = await testSession(worker);
      const bob = await testSession(worker);
      const spec = ringSpecFromSeed(9191n, 'amber-hollow', { ringClass: 'small' }).spec;

      // Seam-straddling op wraps cleanly onto the last Level-5 shard (rs = regionsAround - 1, ru = 0)
      const seamPos = { ts0: spec.circumferenceM / 2048, s: -4, u: 80, h: 20 };
      const { rs, ru } = ringPosToShardRegion(seamPos, spec.circumferenceM);
      const { chunk } = chunkAndRegionForPos(seamPos, spec.circumferenceM);
      const clientA = connectShardWs(worker.base, 'amber-hollow', rs, ru, alice.playerId, false);
      const clientB = connectShardWs(worker.base, 'amber-hollow', rs, ru, bob.playerId, true);
      aliceWs = clientA.ws;
      bobWs = clientB.ws;
      await Promise.all([clientA.opened, clientB.opened]);
      await new Promise((r) => setTimeout(r, 120));

      // Verify SidekickDO private op generation + parity first
      const task: SidekickTask = {
        ownerId: alice.playerId,
        sidekick: `${alice.playerId}:1`,
        id: 'shared-flatten-seam',
        commandId: 'shared-cmd-1',
        behaviour: { kind: 'terraform', area: '@target', radiusM: 2.5, shape: 'flatten' },
      };
      const snap: SidekickSnapshot = {
        spec,
        state: {
          ownerId: alice.playerId,
          sidekick: `${alice.playerId}:1`,
          pose: { pos: seamPos, look: { yaw: 0, pitch: 0 } },
          mode: 'fly',
          queue: [task],
          status: 'running',
        },
        areaEdits: new ArrayBuffer(0),
      };
      const resolvedRefs = { '@target': seamPos };
      const runner = new SidekickRunner(snap, { resolvedRefs });
      const ops: SidekickRecordedOp[] = [];
      while (!runner.isFinished) {
        ops.push(...runner.stepSlice({ maxOps: 16, maxTicks: 64 }).opsEmitted);
      }
      expect(ops.length).toBeGreaterThan(0);
      const replayed = replaySidekickOpLog(spec, snap.areaEdits, ops);
      expect(bytesEqualArrayBuffer(replayed.packedAreaEdits, runner.exportAreaEdits())).toBe(true);

      // Submit via shared-edit bridge in real workerd DO (plus duplicate replay to assert exact-once broadcast)
      const firstOp = ops.slice(0, 1);
      const dispatch1 = (await (
        await worker.fetch('/internal-test/submit-shared-job', {
          method: 'POST',
          headers: { ...alice.human, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ringKey: 'amber-hollow',
            circumferenceM: spec.circumferenceM,
            sidekick: 1,
            ops: firstOp,
          }),
        })
      ).json()) as SidekickSharedJobStepResult;
      expect(dispatch1.ok).toBe(true);
      expect(dispatch1.acceptedSeqs).toEqual([1]);

      const dispatchRetry = (await (
        await worker.fetch('/internal-test/submit-shared-job', {
          method: 'POST',
          headers: { ...alice.human, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ringKey: 'amber-hollow',
            circumferenceM: spec.circumferenceM,
            sidekick: 1,
            ops: firstOp,
          }),
        })
      ).json()) as SidekickSharedJobStepResult;
      expect(dispatchRetry.ok).toBe(true);
      expect(dispatchRetry.duplicateSeqs).toEqual([1]);

      await new Promise((r) => setTimeout(r, 150));

      const aliceAccepted = clientA.messages.filter(
        (m) => m.kind === 'text' && m.data.type === 'shared_edit_accepted',
      );
      const bobAccepted = clientB.messages.filter(
        (m) => m.kind === 'text' && m.data.type === 'shared_edit_accepted',
      );
      const aliceBinary = clientA.messages.filter((m) => m.kind === 'binary');
      const bobBinary = clientB.messages.filter((m) => m.kind === 'binary');

      expect(aliceAccepted).toHaveLength(1);
      expect(bobAccepted).toHaveLength(0);
      expect(aliceBinary.length).toBeGreaterThanOrEqual(1);
      expect(bobBinary).toHaveLength(0);

      // Protected 35 m spawn zone at origin refuses & stops job cleanly
      const blockedOp: SidekickRecordedOp = {
        ...(firstOp[0] as SidekickRecordedOp),
        seq: 99,
        taskId: 'blocked-zone-task',
        op: { kind: 'dig', centre: { ts0: 0, s: 4, u: 0, h: 12 }, radiusM: 1.5, strength: 0.7 },
      };
      const blocked = (await (
        await worker.fetch('/internal-test/submit-shared-job', {
          method: 'POST',
          headers: { ...alice.human, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ringKey: 'amber-hollow',
            circumferenceM: spec.circumferenceM,
            sidekick: 1,
            ops: [blockedOp],
          }),
        })
      ).json()) as SidekickSharedJobStepResult;
      expect(blocked.ok).toBe(false);
      expect(blocked.stopReason).toBe('blocked');
      expect(blocked.reason).toContain('protected_zone');

      // Ensure chunk read hides agent ops when hideAgents=1, then admin rollback removes for all
      expect(dispatch1.lastResult?.ok).toBe(true);
      if (!dispatch1.lastResult?.ok) return;
      const { chunkX, chunkY, chunkZ } = dispatch1.lastResult.chunk;
      expect(chunkX).toBe(chunk.chunkX);
      expect(chunkZ).toBe(chunk.chunkZ);
      const visibleBefore = (await (
        await worker.fetch(`/shard/amber-hollow/${rs}/${ru}/edits/${chunkX}/${chunkY}/${chunkZ}`)
      ).json()) as { ops: unknown[] };
      const hiddenBefore = (await (
        await worker.fetch(
          `/shard/amber-hollow/${rs}/${ru}/edits/${chunkX}/${chunkY}/${chunkZ}?hideAgents=1`,
        )
      ).json()) as { ops: unknown[] };
      expect(visibleBefore.ops).toHaveLength(1);
      expect(hiddenBefore.ops).toHaveLength(0);

      const rbRes = await worker.fetch(`/shard/amber-hollow/${rs}/${ru}/admin-rollback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorId: `agent:${alice.playerId}:1`,
          ringKey: 'amber-hollow',
          isAdmin: true,
        }),
      });
      expect(rbRes.status).toBe(200);
      const visibleAfter = (await (
        await worker.fetch(`/shard/amber-hollow/${rs}/${ru}/edits/${chunkX}/${chunkY}/${chunkZ}`)
      ).json()) as { ops: unknown[] };
      expect(visibleAfter.ops).toHaveLength(0);

      // Rate-limit burst guard (4 burst + 0.1/s) inside live workerd shard DO halts on 5th distinct op
      const burstBatch = [101, 102, 103, 104, 105, 106].map(
        (seq): SidekickRecordedOp => ({
          ...(firstOp[0] as SidekickRecordedOp),
          seq,
          taskId: `burst-task-${seq}`,
          op: {
            kind: 'dig',
            centre: { ts0: 2, s: 50 + seq * 3, u: 256, h: 12 },
            radiusM: 1.5,
            strength: 0.7,
          },
        }),
      );
      const burstResult = (await (
        await worker.fetch('/internal-test/submit-shared-job', {
          method: 'POST',
          headers: { ...alice.human, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ringKey: 'amber-hollow',
            circumferenceM: spec.circumferenceM,
            sidekick: 1,
            ops: burstBatch,
          }),
        })
      ).json()) as SidekickSharedJobStepResult;
      expect(burstResult.ok).toBe(false);
      expect(burstResult.stopped).toBe(true);
      expect(burstResult.stopReason).toBe('blocked');
      expect(burstResult.reason).toContain('rate_limited');
      expect(burstResult.acceptedSeqs.length).toBeLessThanOrEqual(4);

      // Private /r/ SidekickDO flow stays clean and untouched
      const handoff = await worker.fetch(`/_/sidekick/${alice.playerId}:1/handoff`, {
        method: 'POST',
        headers: { ...alice.human, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          worldScope: 'shared',
          leaseVersion: 0,
          snapshot: encodeSidekickSnapshotWire(snap),
          resolvedRefs,
        }),
      });
      expect(handoff.status).toBe(403);
    } finally {
      aliceWs?.close();
      bobWs?.close();
      await worker.dispose();
    }
  });
});
