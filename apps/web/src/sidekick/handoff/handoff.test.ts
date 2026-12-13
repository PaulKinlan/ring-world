import { DEFAULT_RING_BANDS, DEFAULT_RING_ENDS, type RingSpec, type SidekickSnapshot, type SidekickTask } from '@arcward/core';
import { createRingContext, createVolumeStore } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import { createSidekickHandoffController } from './controller.ts';
import { dedupeAndOrderReplayOps, formatSidekickHandoffReport } from './report.ts';
import type { HandoffTransport, SidekickLease, SidekickRecordedOp } from './types.ts';
import {
  bytesToBase64,
  base64ToArrayBuffer,
  exportAreaEditsForTasks,
  packAreaEditsBinary,
  unpackAreaEditsBinary,
} from './wire.ts';

function makeSpec(): RingSpec {
  return {
    v: 1,
    seed: 42n,
    radiusM: 64,
    circumferenceM: 402,
    widthM: 64,
    generator: 'banded',
    lightScheme: 'C',
    condition: 'nominal',
    gravityG: 1,
    bands: DEFAULT_RING_BANDS,
    ends: DEFAULT_RING_ENDS,
    baseRGB: [14, 18, 22],
  };
}

function makeTask(id: string, kind: 'flatten' | 'dig' = 'flatten'): SidekickTask {
  return {
    ownerId: 'p_1234',
    sidekick: 'p_1234:1',
    id,
    commandId: `cmd-${id}`,
    behaviour: { kind: 'terraform', area: '@target', radiusM: 6, shape: kind },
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
      ts0: 0,
      s: 10,
      u: 0,
      h: 0,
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
    const ctx = createRingContext(spec);
    const store = createVolumeStore(ctx);

    // Edit inside task target area (s = 10, u = 0)
    store.applyBrush({ kind: 'dig', ts0: 0, s: 10, u: 0, h: 0, radiusM: 3 });
    // Edit far outside task bounding circle (s = 160, u = 0)
    store.applyBrush({ kind: 'dig', ts0: 0, s: 160, u: 0, h: 0, radiusM: 3 });

    const allKeys = store.listEditedChunks();
    expect(allKeys.length).toBeGreaterThanOrEqual(2);

    const task = makeTask('t1');
    const packed = exportAreaEditsForTasks(
      store,
      ctx,
      [task],
      { '@target': { ts0: 0, s: 10, u: 0, h: 0 } },
      { ts0: 0, s: 10, u: 0, h: 0 },
      16,
    );
    const unpacked = unpackAreaEditsBinary(packed);
    expect(unpacked.chunks.length).toBeGreaterThan(0);
    expect(unpacked.chunks.length).toBeLessThan(allKeys.length);

    const b64 = bytesToBase64(packed);
    const decodedBuf = base64ToArrayBuffer(b64);
    expect(decodedBuf.byteLength).toBe(packed.byteLength);
  });

  it('orders & deduplicates replay ops monotonically across duplicate take-back deliveries', () => {
    const ops = [makeRecordedOp(3, 't2'), makeRecordedOp(1, 't1'), makeRecordedOp(2, 't1'), makeRecordedOp(2, 't1')];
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
        { ownerId: 'p_1234', sidekick: 'p_1234:1', taskId: 't1', commandId: 'c1', event: 'done', reason: 'completed' },
        { ownerId: 'p_1234', sidekick: 'p_1234:1', taskId: 't2', commandId: 'c2', event: 'done', reason: 'completed' },
        { ownerId: 'p_1234', sidekick: 'p_1234:1', taskId: 't3', commandId: 'c3', event: 'done', reason: 'completed' },
        { ownerId: 'p_1234', sidekick: 'p_1234:1', taskId: 't4', commandId: 'c4', event: 'stuck', reason: 'unreachable' },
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
  it('uploads nothing on private /r/ when opt-in switch is off or hide lasts < 1 minute', async () => {
    let nowMs = 1_000;
    const handoffCalls: unknown[] = [];
    const transport: HandoffTransport = {
      handoff: vi.fn(async (_id, body) => {
        handoffCalls.push(body);
        return {
          ok: true,
          lease: { holder: 'server', version: 1, ownerId: 'p_1234', updatedAtMs: nowMs },
          active: true,
          acceptedTasks: 1,
        };
      }),
      status: vi.fn(async () => ({ ok: true, empty: true, active: false })),
      takeBack: vi.fn(async () => ({ ok: false, status: 404, code: 'no_handoff' })),
      ack: vi.fn(async () => ({ ok: true, purged: true })),
    };

    const ctrlOff = createSidekickHandoffController({
      worldScope: 'private',
      optInEnabled: false,
      ownerAuth: { authenticated: true, ownerId: 'p_1234' },
      sidekick: { ownerId: 'p_1234', sidekick: 'p_1234:1' },
      snapshotProvider: async () => ({ ...makeSnapshot(), resolvedRefs: {} }),
      simBridge: { pauseClientRunner: vi.fn(), resumeClientRunner: vi.fn() },
      transport,
      now: () => nowMs,
    });

    const explicitDenied = await ctrlOff.handOffNow('manual');
    expect(explicitDenied.ok).toBe(false);
    await ctrlOff.handlePageHide();
    expect(handoffCalls).toHaveLength(0);

    // Enable opt-in: short hide (< 60 s) followed by visible must cancel upload.
    ctrlOff.setOptInEnabled(true);
    ctrlOff.handleVisibilityChange(true);
    nowMs += 30_000;
    ctrlOff.handleVisibilityChange(false);
    expect(handoffCalls).toHaveLength(0);
    ctrlOff.dispose();
  });

  it('prevents double runners across handoff -> reopen -> take-back -> replay -> ack', async () => {
    let nowMs = 10_000;
    let serverRecord: { lease: SidekickLease; snapshot: SidekickSnapshot; ops: SidekickRecordedOp[] } | null = null;
    const sharedStorage = new Map<string, string>();
    const storageLike = {
      getItem: (k: string) => sharedStorage.get(k) ?? null,
      setItem: (k: string, v: string) => void sharedStorage.set(k, v),
      removeItem: (k: string) => void sharedStorage.delete(k),
    };

    const transport: HandoffTransport = {
      handoff: vi.fn(async (_id, body) => {
        if (serverRecord && body.leaseVersion < serverRecord.lease.version) {
          return { ok: false, status: 409, code: 'stale_lease', lease: serverRecord.lease };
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
        return { ok: true, lease: nextLease, active: true, acceptedTasks: 1 };
      }),
      status: vi.fn(async () =>
        serverRecord
          ? {
              ok: true,
              empty: false,
              active: true,
              lease: serverRecord.lease,
              stopReason: 'completed',
              pendingTasks: 0,
              completedOps: serverRecord.ops.length,
            }
          : { ok: true, empty: true, active: false },
      ),
      takeBack: vi.fn(async (_id, expectedLeaseVersion) => {
        if (!serverRecord) return { ok: false, status: 404, code: 'no_handoff' };
        if (expectedLeaseVersion !== serverRecord.lease.version) {
          return { ok: false, status: 409, code: 'stale_lease', lease: serverRecord.lease };
        }
        const nextLease: SidekickLease = {
          holder: 'client',
          version: serverRecord.lease.version + 1,
          ownerId: 'p_1234',
          updatedAtMs: nowMs,
        };
        serverRecord.lease = nextLease;
        return {
          ok: true,
          lease: nextLease,
          stopReason: 'completed',
          specSeed: '42',
          state: { ...serverRecord.snapshot.state, queue: [], status: 'idle' },
          ops: serverRecord.ops,
          events: [{ ownerId: 'p_1234', sidekick: 'p_1234:1', taskId: 't1', commandId: 'cmd-t1', event: 'done', reason: 'completed' }],
          finalAreaEdits: serverRecord.snapshot.areaEdits,
        };
      }),
      ack: vi.fn(async () => ({ ok: true, purged: true })),
    };

    const pausedA = vi.fn();
    const resumedA = vi.fn();
    const tabA = createSidekickHandoffController({
      worldScope: 'private',
      optInEnabled: true,
      ownerAuth: { authenticated: true, ownerId: 'p_1234' },
      sidekick: { ownerId: 'p_1234', sidekick: 'p_1234:1' },
      snapshotProvider: async () => ({ ...makeSnapshot([makeTask('t1')]), resolvedRefs: {} }),
      simBridge: { pauseClientRunner: pausedA, resumeClientRunner: resumedA },
      transport,
      leaseStorage: storageLike,
      tabId: 'tab-A',
      now: () => nowMs,
    });

    const handoffRes = await tabA.handOffNow('manual');
    expect(handoffRes.ok).toBe(true);
    expect(pausedA).toHaveBeenCalledTimes(1);
    expect(tabA.mode).toBe('server');

    // Tab A disposed (closed) and Tab B reopens later.
    tabA.dispose();

    const reports: string[] = [];
    const pausedB = vi.fn();
    const resumedB = vi.fn();
    const tabB = createSidekickHandoffController({
      worldScope: 'private',
      optInEnabled: true,
      ownerAuth: { authenticated: true, ownerId: 'p_1234' },
      sidekick: { ownerId: 'p_1234', sidekick: 'p_1234:1' },
      snapshotProvider: async () => ({ ...makeSnapshot([]), resolvedRefs: {} }),
      simBridge: { pauseClientRunner: pausedB, resumeClientRunner: resumedB },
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

    // Second call to takeBackIfNeeded must be a safe no-op (zero duplicate replay).
    const secondTakeBack = await tabB.takeBackIfNeeded();
    expect(secondTakeBack.ok).toBe(true);
    expect(resumedB).toHaveBeenCalledTimes(1);
    tabB.dispose();
  });
});
