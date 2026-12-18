import { type ObsRecord, tilesMetric } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  createShotSettleTracker,
  resolveShotFirstFrameTimeoutMs,
  SHOT_FIRST_FRAME_BASE_MS,
  SHOT_FIRST_FRAME_MAX_MS,
  SHOT_FIRST_FRAME_MIN_MS,
  SHOT_FIRST_FRAME_SOFTWARE_MS,
  SHOT_SETTLE_BASE_MS,
  SHOT_SETTLE_MAX_UPLOADS,
  SHOT_SETTLE_PROGRESS_GRACE_MS,
  SHOT_SETTLE_STALL_FLUSHES,
} from './settle.ts';

function flushRecords(resident: number, queued: number, uploaded: number, t = 1000): ObsRecord[] {
  return [
    { k: 'count', n: tilesMetric('resident'), th: 'render', t, v: resident },
    { k: 'count', n: tilesMetric('queued'), th: 'render', t, v: queued },
    { k: 'count', n: tilesMetric('uploaded'), th: 'render', t, v: uploaded },
  ];
}

describe('createShotSettleTracker (#858)', () => {
  it('extends past the 120 s base deadline while SwiftShader is actively uploading near softwareUploadedFloor', () => {
    const tracker = createShotSettleTracker({ fullSettle: false });
    tracker.setAdapter({
      vendor: 'google',
      architecture: 'swiftshader',
      description: 'Google SwiftShader',
    });

    // Exact #858 CI flake repro: 109/112 uploaded at 118 s (queued = 0, actively uploading 10 tiles).
    expect(tracker.ingest(flushRecords(99, 0, 99), 110_000)).toBe(false);
    expect(tracker.ingest(flushRecords(109, 0, 10), 118_000)).toBe(false);
    expect(tracker.snapshot().settled).toBe(false);

    // At 120 s base deadline, recent upload (2 s ago) grants a grace extension rather than failing.
    const d1 = tracker.evaluateTimeout(0, SHOT_SETTLE_BASE_MS);
    expect(d1.timedOut).toBe(false);
    expect(d1.retryInMs).toBe(SHOT_SETTLE_PROGRESS_GRACE_MS);

    // Next flush uploads the remaining tiles -> settles immediately via softwareUploadedFloor (119 >= 112).
    expect(tracker.ingest(flushRecords(119, 0, 10), 126_000)).toBe(true);
    expect(tracker.snapshot().settled).toBe(true);
  });

  it('times out at the base deadline when streaming genuinely stalls (flushes with no upload)', () => {
    const tracker = createShotSettleTracker({ fullSettle: false });
    tracker.setAdapter({
      vendor: 'google',
      architecture: 'swiftshader',
      description: 'Google SwiftShader',
    });

    // One upload, then SHOT_SETTLE_STALL_FLUSHES flushes that upload nothing: streaming stopped.
    expect(tracker.ingest(flushRecords(40, 12, 40), 30_000)).toBe(false);
    for (let i = 0; i < SHOT_SETTLE_STALL_FLUSHES; i++) {
      expect(tracker.ingest(flushRecords(40, 12, 0), 40_000 + i * 1_000)).toBe(false);
    }

    const decision = tracker.evaluateTimeout(0, SHOT_SETTLE_BASE_MS);
    expect(decision.timedOut).toBe(true);
    expect(decision.message).toContain('120000 ms');
    expect(decision.message).toContain('resident=40, queued=12, uploaded=0, totalUploaded=40');
  });

  it('keeps waiting through a few quiet flushes: a starved runner flushes rarely', () => {
    const tracker = createShotSettleTracker({ fullSettle: false });
    expect(tracker.ingest(flushRecords(40, 12, 40), 30_000)).toBe(false);
    for (let i = 0; i < SHOT_SETTLE_STALL_FLUSHES - 1; i++) {
      expect(tracker.ingest(flushRecords(40, 12, 0), 60_000 + i * 20_000)).toBe(false);
    }
    // 100 s since the last flush is inside the base window and below the stall count.
    expect(
      tracker.evaluateTimeout(0, 100_000 + (SHOT_SETTLE_STALL_FLUSHES - 2) * 20_000).timedOut,
    ).toBe(false);
  });

  it('distinguishes missing render telemetry from missing terrain samples without granting grace (#7107)', () => {
    const tracker = createShotSettleTracker({ fullSettle: false });
    const now = 625_290; // #7107: even the 120 s deadline callback ran late.
    const queued: ObsRecord = { k: 'count', n: tilesMetric('queued'), th: 'render', t: 1, v: 1 };
    tracker.ingest([{ ...queued, th: 'main' }], now - 50);
    expect(tracker.evaluateTimeout(0, now - 20).message).toContain('lastRenderAgeMs=none');

    // Even a recent render batch is not a terrain flush without the resident gauge.
    expect(tracker.ingest([queued], now - 10)).toBe(false);
    const decision = tracker.evaluateTimeout(0, now);
    expect(decision.timedOut).toBe(true);
    expect(decision.message).toContain('625290 ms (flushes=0');
    expect(decision.message).toContain('lastRenderAgeMs=10');
  });

  it('times out when the renderer stops flushing at all (a hang)', () => {
    const tracker = createShotSettleTracker({ fullSettle: false });
    expect(tracker.ingest(flushRecords(40, 12, 40), 10_000)).toBe(false);
    const decision = tracker.evaluateTimeout(0, 10_000 + SHOT_SETTLE_BASE_MS);
    expect(decision.timedOut).toBe(true);
  });

  it('keeps waiting past 240 s while uploads keep progressing and the work stays bounded', () => {
    const tracker = createShotSettleTracker({ fullSettle: false });
    const longMs = 600_000;
    expect(tracker.ingest(flushRecords(50, 0, 5), longMs - 1_000)).toBe(false);

    const decision = tracker.evaluateTimeout(0, longMs);
    expect(decision.timedOut).toBe(false);
    expect(decision.retryInMs).toBe(SHOT_SETTLE_PROGRESS_GRACE_MS);
  });

  it('gives up when uploads keep trickling past the work bound', () => {
    const tracker = createShotSettleTracker({ fullSettle: false });
    expect(tracker.ingest(flushRecords(50, 5, SHOT_SETTLE_MAX_UPLOADS + 1), 10_000)).toBe(false);

    const decision = tracker.evaluateTimeout(0, 11_000);
    expect(decision.timedOut).toBe(true);
    expect(decision.message).toContain(`totalUploaded=${SHOT_SETTLE_MAX_UPLOADS + 1}`);
  });

  it('respects fullSettle=true by waiting for uploaded===0 even on software adapters', () => {
    const tracker = createShotSettleTracker({ fullSettle: true });
    tracker.setAdapter({
      vendor: 'google',
      architecture: 'swiftshader',
      description: 'Google SwiftShader',
    });

    expect(tracker.ingest(flushRecords(140, 0, 140), 10_000)).toBe(false);
    expect(tracker.snapshot().settled).toBe(false);
    expect(tracker.ingest(flushRecords(140, 0, 0), 11_000)).toBe(true);
    expect(tracker.snapshot().settled).toBe(true);
  });

  it('wakes immediately and records errors on terrain/render/worldgen errors', () => {
    const tracker = createShotSettleTracker({ fullSettle: false });
    const woke = tracker.ingest(
      [{ k: 'error', th: 'render', t: 500, msg: 'device lost', d: { kind: 'terrain.tile' } }],
      500,
    );
    expect(woke).toBe(true);
    expect(tracker.snapshot().settled).toBe(false);
    expect(tracker.snapshot().errors).toEqual(['[render] device lost']);
  });

  it('resolves shot first-frame timeout cleanly for software adapters and query overrides (#2310)', () => {
    expect(resolveShotFirstFrameTimeoutMs(null)).toBe(SHOT_FIRST_FRAME_BASE_MS);
    expect(
      resolveShotFirstFrameTimeoutMs(null, {
        vendor: 'apple',
        architecture: 'metal-3',
        description: 'Apple M3',
      }),
    ).toBe(SHOT_FIRST_FRAME_BASE_MS);
    expect(
      resolveShotFirstFrameTimeoutMs(null, {
        vendor: 'google',
        architecture: 'swiftshader',
        description: 'Google SwiftShader',
      }),
    ).toBe(SHOT_FIRST_FRAME_SOFTWARE_MS);
    expect(resolveShotFirstFrameTimeoutMs('90000')).toBe(90_000);
    expect(resolveShotFirstFrameTimeoutMs('50')).toBe(SHOT_FIRST_FRAME_MIN_MS);
    expect(resolveShotFirstFrameTimeoutMs('999999')).toBe(SHOT_FIRST_FRAME_MAX_MS);
    expect(resolveShotFirstFrameTimeoutMs('NaN')).toBe(SHOT_FIRST_FRAME_BASE_MS);
    expect(resolveShotFirstFrameTimeoutMs('-5000')).toBe(SHOT_FIRST_FRAME_BASE_MS);
  });

  it('guards array opts, non-array/NaN ingest records, and returns defensive snapshot errors', () => {
    const tracker = createShotSettleTracker([] as never);
    expect(tracker.ingest(null as never, 0)).toBe(false);
    expect(
      tracker.ingest(
        [
          { k: 'count', th: 'render', t: 1, n: 'tiles.resident', v: 10 },
          { k: 'count', th: 'render', t: 1, n: 'tiles.uploaded', v: Number.NaN },
        ] as never,
        100,
      ),
    ).toBe(true);
    expect(Number.isFinite(tracker.snapshot().totalUploaded)).toBe(true);
    const snap1 = tracker.snapshot();
    (snap1.errors as string[]).push('mutated');
    expect(tracker.snapshot().errors).toHaveLength(0);
    expect(tracker.evaluateTimeout(Number.NaN, Number.NaN).timedOut).toBe(true);
  });
});
