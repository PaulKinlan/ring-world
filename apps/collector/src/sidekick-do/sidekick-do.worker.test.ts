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
import { base64ToArrayBuffer, encodeSidekickSnapshotWire } from './codec.ts';
import {
  bytesEqualArrayBuffer,
  replaySidekickOpLog,
  type SidekickRecordedOp,
  SidekickRunner,
} from './public.ts';

const here = dirname(fileURLToPath(import.meta.url));
const harnessEntry = join(here, 'dev-harness.ts');

async function startSidekickWorker() {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-sidekick-miniflare-'));
  const stateDir = join(dir, 'state');
  const configPath = join(dir, 'wrangler.jsonc');
  writeFileSync(
    configPath,
    JSON.stringify(
      {
        name: 'arcward-sidekick-do-test',
        main: harnessEntry,
        compatibility_date: '2026-04-01',
        durable_objects: {
          bindings: [{ name: 'SIDEKICK_DO', class_name: 'SidekickDO' }],
        },
        migrations: [{ tag: 'v1', new_sqlite_classes: ['SidekickDO'] }],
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
    fetch: (path: string, init?: RequestInit) => fetch(new URL(path, base), init),
    async dispose() {
      await worker.dispose().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    },
  };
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
});
