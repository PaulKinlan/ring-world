import type { RingSpec, SidekickSnapshot, SidekickTask } from '@arcward/core';
import { ringSpecFromSeed } from '@arcward/ringspec';
import { createVolumeStore, groundFor, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import { createSidekickHandoffController } from './controller.ts';
import { dedupeAndOrderReplayOps, formatSidekickHandoffReport } from './report.ts';
import type { HandoffTransport, SidekickLease, SidekickRecordedOp } from './types.ts';
import {
  base64ToArrayBuffer,
  bytesToBase64,
  encodeHandoffRequestBody,
  exportAreaEditsForTasks,
  packAreaEditsBinary,
  unpackAreaEditsBinary,
} from './wire.ts';

function makeSpec(seed = 42n): RingSpec {
  return ringSpecFromSeed(seed, 'handoff-test').spec;
}

function makeTask(id: string, shape: 'flatten' | 'dig' = 'flatten'): SidekickTask {
  return {
    ownerId: 'p_1234',
    sidekick: 'p_1234:1',
    id,
    commandId: `cmd-${id}`,
    behaviour: { kind: 'terraform', area: '@target', radiusM: 6, shape },
  };
}

function makeSnapshot(queue: readonly SidekickTask[] = [makeTask('t1')]): SidekickSnapshot {
  return {
    spec: makeSpec(),
    state: {
      ownerId: 'p_1234',
      sidekick: 'p_1234:1',
      pose: { pos: { ts0: 0, s: 10, u: 0, h: 2 }, look: { yaw: 0, pitch: 0 } },
      mode: 'walk',
      queue,
      status: queue.length > 0 ? 'running' : 'idle',
    },
    areaEdits: packAreaEditsBinary([]),
  };
}

function makeRecordedOp(seq: number, taskId: string): SidekickRecordedOp {
  return {
    seq,
    tick: seq * 2,
    taskId,
    commandId: `cmd-${taskId}`,
    author: 'agent:sidekick:p_1234:1',
    authorKind: 'agent',
    op: {
      kind: 'flatten',
      centre: { ts0: 0, s: 10, u: 0, h: 0 },
      radiusM: 4,
      targetHM: 0,
    },
    hitFoundation: false,
    clampedVoxels: 0,
  };
}

describe('sidekick handoff wire codecs & area-scoped edit filtering (#4879)', () => {
  it('round-trips AKED v1 binary chunks and filters volume edits strictly to task area + margin', () => {
    const spec = makeSpec();
    const ctx = ringContext(spec);
    const ground = groundFor(ctx);
    const store = createVolumeStore(ctx);

    const hNear = ground.heightAt(0, 10, 0);
    const hFar = ground.heightAt(0, 160, 0);
    store.applyBrush({
      kind: 'dig',
      centre: { ts0: 0, s: 10, u: 0, h: hNear },
      radiusM: 4,
    });
    store.applyBrush({
      kind: 'dig',
      centre: { ts0: 0, s: 160, u: 0, h: hFar },
      radiusM: 4,
    });

    const allKeys = store.listEditedChunks();
    expect(allKeys.length).toBeGreaterThanOrEqual(2);

    const task = makeTask('t1');
    const packed = exportAreaEditsForTasks(
      store,
      ctx,
      [task],
      { '@target': { ts0: 0, s: 10, u: 0, h: hNear } },
      { ts0: 0, s: 10, u: 0, h: hNear },
      16,
    );
    const unpacked = unpackAreaEditsBinary(packed);
    expect(unpacked.chunks.length).toBeGreaterThan(0);
    expect(unpacked.chunks.length).toBeLessThan(allKeys.length);

    const b64 = bytesToBase64(packed);
    const decodedBuf = base64ToArrayBuffer(b64);
    expect(decodedBuf.byteLength).toBe(packed.byteLength);

    const wireJson = encodeHandoffRequestBody({
      worldScope: 'private',
      leaseVersion: 0,
      snapshot: makeSnapshot([task]),
      resolvedRefs: { '@target': { ts0: 0, s: 10, u: 0, h: 0 } },
    });
    expect(JSON.parse(wireJson).snapshot.spec.seed).toBe('42');
  });

  it('orders & deduplicates replay ops monotonically across duplicate take-back deliveries', () => {
    const ops = [
      makeRecordedOp(3, 't2'),
      makeRecordedOp(1, 't1'),
      makeRecordedOp(2, 't1'),
      makeRecordedOp(2, 't1'),
    ];
    const firstBatch = dedupeAndOrderReplayOps(ops, 0);
    expect(firstBatch.unseen.map((o) => o.seq)).toEqual([1, 2, 3]);
    expect(firstBatch.nextCursorSeq).toBe(3);

    const duplicateBatch = dedupeAndOrderReplayOps(ops, 3);
    expect(duplicateBatch.unseen).toEqual([]);
    expect(duplicateBatch.nextCursorSeq).toBe(3);
  });

  it('formats clear human-readable handoff reports matching Design 39 §7', () => {
    const stuckReport = formatSidekickHandoffReport(
      makeSnapshot([makeTask('t4')]).state,
      [makeRecordedOp(1, 't1'), makeRecordedOp(2, 't2'), makeRecordedOp(3, 't3')],
      [
        {
          ownerId: 'p_1234',
          sidekick: 'p_1234:1',
          taskId: 't1',
          commandId: 'c1',
          event: 'done',
          reason: 'completed',
        },
        {
          ownerId: 'p_1234',
          sidekick: 'p_1234:1',
          taskId: 't2',
          commandId: 'c2',
          event: 'done',
          reason: 'completed',
        },
        {
          ownerId: 'p_1234',
          sidekick: 'p_1234:1',
          taskId: 't3',
          commandId: 'c3',
          event: 'done',
          reason: 'completed',
        },
        {
          ownerId: 'p_1234',
          sidekick: 'p_1234:1',
          taskId: 't4',
          commandId: 'c4',
          event: 'stuck',
          reason: 'unreachable',
        },
      ],
      'stuck',
      4,
    );
    expect(stuckReport.summaryLine).toContain('Flattened 3 of 4 areas');
    expect(stuckReport.summaryLine).toContain('stuck');
    expect(stuckReport.opsApplied).toBe(3);
  });
});

describe('sidekick handoff controller lifecycle, opt-in gate & single-runner invariant (#4879)', () => {
  it('uploads nothing when opt-in is off, worldScope is shared, auth is missing, or hide < 60s', async () => {
    let nowMs = 1_000;
    let scheduledFn: (() => void) | null = null;
    const handoffCalls: unknown[] = [];

    const transport: HandoffTransport = {
      handoff: vi.fn(async (_id, body) => {
        handoffCalls.push(body);
        return {
          ok: true as const,
          lease: { holder: 'server' as const, version: 1, ownerId: 'p_1234', updatedAtMs: nowMs },
          active: true,
          acceptedTasks: 1,
        };
      }),
      status: vi.fn(async () => ({ ok: true as const, empty: true, active: false })),
      takeBack: vi.fn(async () => ({ ok: false as const, status: 404, code: 'no_handoff' })),
      ack: vi.fn(async () => ({ ok: true as const, purged: true })),
    };

    const ctrl = createSidekickHandoffController({
      worldScope: 'private',
      optInEnabled: false,
      ownerAuth: { authenticated: true, ownerId: 'p_1234' },
      sidekick: { ownerId: 'p_1234', sidekick: 'p_1234:1' },
      snapshotProvider: async () => ({ ...makeSnapshot(), resolvedRefs: {} }),
      simBridge: { pauseClientRunner: vi.fn(), resumeClientRunner: vi.fn() },
      transport,
      leaseStorage: null,
      now: () => nowMs,
      setTimer: (fn) => {
        scheduledFn = fn;
        return 1;
      },
      clearTimer: () => {
        scheduledFn = null;
      },
    });

    expect(await ctrl.handOffNow('manual')).toEqual({ ok: false, reason: 'opt_in_required' });
    await ctrl.handlePageHide();
    expect(handoffCalls).toHaveLength(0);

    ctrl.setOptInEnabled(true);
    ctrl.setWorldScope('shared');
    expect(await ctrl.handOffNow('manual')).toEqual({
      ok: false,
      reason: 'shared_world_unsupported',
    });

    ctrl.setWorldScope('private');
    ctrl.setOwnerAuth({ authenticated: false, ownerId: null });
    expect(await ctrl.handOffNow('manual')).toEqual({ ok: false, reason: 'owner_auth_required' });

    // Authenticated + opt-in on: short hide (< 60 s) followed by visible cancels upload.
    ctrl.setOwnerAuth({ authenticated: true, ownerId: 'p_1234' });
    ctrl.handleVisibilityChange(true);
    expect(scheduledFn).not.toBeNull();
    nowMs += 30_000;
    ctrl.handleVisibilityChange(false);
    expect(scheduledFn).toBeNull();
    expect(handoffCalls).toHaveLength(0);

    // Long hide (> 60 s) fires handoff automatically; ring change also cancels pending timers.
    ctrl.handleVisibilityChange(true);
    expect(scheduledFn).not.toBeNull();
    ctrl.onRingChange();
    expect(scheduledFn).toBeNull();

    ctrl.handleVisibilityChange(true);
    (scheduledFn as (() => void) | null)?.();
    await vi.waitFor(() => expect(handoffCalls).toHaveLength(1));
    ctrl.dispose();
  });

  it('prevents double runners across handoff -> reopen -> stale lease reconcile -> replay -> ack', async () => {
    const nowMs = 10_000;
    let serverRecord: {
      lease: SidekickLease;
      snapshot: SidekickSnapshot;
      ops: SidekickRecordedOp[];
    } | null = null;
    const sharedStorage = new Map<string, string>();
    const storageLike = {
      getItem: (k: string) => sharedStorage.get(k) ?? null,
      setItem: (k: string, v: string) => void sharedStorage.set(k, v),
      removeItem: (k: string) => void sharedStorage.delete(k),
    };

    const transport: HandoffTransport = {
      handoff: vi.fn(async (_id, body) => {
        if (serverRecord && body.leaseVersion < serverRecord.lease.version) {
          return {
            ok: false as const,
            status: 409,
            code: 'stale_lease',
            lease: serverRecord.lease,
          };
        }
        const nextLease: SidekickLease = {
          holder: 'server',
          version: (serverRecord?.lease.version ?? 0) + 1,
          ownerId: 'p_1234',
          updatedAtMs: nowMs,
        };
        serverRecord = {
          lease: nextLease,
          snapshot: body.snapshot,
          ops: [makeRecordedOp(1, 't1'), makeRecordedOp(2, 't1')],
        };
        return { ok: true as const, lease: nextLease, active: true, acceptedTasks: 1 };
      }),
      status: vi.fn(async () =>
        serverRecord
          ? {
              ok: true as const,
              empty: false,
              active: true,
              lease: serverRecord.lease,
              stopReason: 'completed' as const,
              pendingTasks: 0,
              completedOps: serverRecord.ops.length,
            }
          : { ok: true as const, empty: true, active: false },
      ),
      takeBack: vi.fn(async (_id, expectedLeaseVersion) => {
        if (!serverRecord) return { ok: false as const, status: 404, code: 'no_handoff' };
        if (expectedLeaseVersion !== serverRecord.lease.version) {
          return {
            ok: false as const,
            status: 409,
            code: 'stale_lease',
            lease: serverRecord.lease,
          };
        }
        const nextLease: SidekickLease = {
          holder: 'client',
          version: serverRecord.lease.version + 1,
          ownerId: 'p_1234',
          updatedAtMs: nowMs,
        };
        serverRecord.lease = nextLease;
        return {
          ok: true as const,
          lease: nextLease,
          stopReason: 'completed' as const,
          specSeed: '42',
          state: { ...serverRecord.snapshot.state, queue: [], status: 'idle' as const },
          ops: serverRecord.ops,
          events: [
            {
              ownerId: 'p_1234',
              sidekick: 'p_1234:1',
              taskId: 't1',
              commandId: 'cmd-t1',
              event: 'done' as const,
              reason: 'completed' as const,
            },
          ],
          finalAreaEdits: serverRecord.snapshot.areaEdits,
        };
      }),
      ack: vi.fn(async () => ({ ok: true as const, purged: true })),
    };

    const pausedA = vi.fn();
    const tabA = createSidekickHandoffController({
      worldScope: 'private',
      optInEnabled: true,
      ownerAuth: { authenticated: true, ownerId: 'p_1234' },
      sidekick: { ownerId: 'p_1234', sidekick: 'p_1234:1' },
      snapshotProvider: async () => ({ ...makeSnapshot([makeTask('t1')]), resolvedRefs: {} }),
      simBridge: { pauseClientRunner: pausedA, resumeClientRunner: vi.fn() },
      transport,
      leaseStorage: storageLike,
      tabId: 'tab-A',
      now: () => nowMs,
    });

    const handoffRes = await tabA.handOffNow('manual');
    expect(handoffRes.ok).toBe(true);
    expect(pausedA).toHaveBeenCalledTimes(1);
    expect(tabA.mode).toBe('server');
    tabA.dispose();

    const reports: string[] = [];
    const resumedB = vi.fn();
    const tabB = createSidekickHandoffController({
      worldScope: 'private',
      optInEnabled: true,
      ownerAuth: { authenticated: true, ownerId: 'p_1234' },
      sidekick: { ownerId: 'p_1234', sidekick: 'p_1234:1' },
      snapshotProvider: async () => ({ ...makeSnapshot([]), resolvedRefs: {} }),
      simBridge: { pauseClientRunner: vi.fn(), resumeClientRunner: resumedB },
      transport,
      leaseStorage: storageLike,
      tabId: 'tab-B',
      onReport: (r) => reports.push(r.summaryLine),
      now: () => nowMs,
    });

    const takeBackRes = await tabB.takeBackIfNeeded();
    expect(takeBackRes.ok).toBe(true);
    expect(tabB.mode).toBe('client');
    expect(resumedB).toHaveBeenCalledTimes(1);
    const replayedOps = resumedB.mock.calls[0]?.[1] as SidekickRecordedOp[];
    expect(replayedOps.map((o) => o.seq)).toEqual([1, 2]);
    expect(transport.ack).toHaveBeenCalledWith('p_1234:1', 2, expect.any(Object));
    expect(reports[0]).toContain('Flattened 1 of 1 area');

    // Repeat take-back call must be a safe no-op (zero duplicate replay).
    const secondTakeBack = await tabB.takeBackIfNeeded();
    expect(secondTakeBack).toEqual({ ok: true, restored: false, report: null, opsApplied: 0 });
    expect(resumedB).toHaveBeenCalledTimes(1);
    tabB.dispose();
  });

  it('recovers cleanly to client mode when uncertain unload beacon was dropped before reaching DO', async () => {
    const resumed = vi.fn();
    const transport: HandoffTransport = {
      handoff: vi.fn(async () => ({
        ok: true as const,
        active: true,
        acceptedTasks: 1,
        queuedViaBeacon: true,
      })),
      status: vi.fn(async () => ({ ok: true as const, empty: true, active: false })),
      takeBack: vi.fn(async () => ({ ok: false as const, status: 404, code: 'no_handoff' })),
      ack: vi.fn(async () => ({ ok: true as const, purged: true })),
    };

    const ctrl = createSidekickHandoffController({
      worldScope: 'private',
      optInEnabled: true,
      ownerAuth: { authenticated: true, ownerId: 'p_1234' },
      sidekick: { ownerId: 'p_1234', sidekick: 'p_1234:1' },
      snapshotProvider: async () => ({ ...makeSnapshot([makeTask('t1')]), resolvedRefs: {} }),
      simBridge: { pauseClientRunner: vi.fn(), resumeClientRunner: resumed },
      transport,
      leaseStorage: null,
    });

    await ctrl.stageSnapshot();
    await ctrl.handlePageHide();
    expect(ctrl.mode).toBe('server');

    const res = await ctrl.takeBackIfNeeded();
    expect(res).toEqual({ ok: true, restored: false, report: null, opsApplied: 0 });
    expect(ctrl.mode).toBe('client');
    expect(resumed).toHaveBeenCalledWith(null, []);
    ctrl.dispose();
  });
});
