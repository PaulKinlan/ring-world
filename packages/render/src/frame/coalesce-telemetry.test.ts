import { flushObs, initObs, stopObs } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import type { ColorPassCoalescer } from './coalesce.ts';
import {
  COALESCED_GPU_PASSES_EVENT,
  type CoalescedGpuGroups,
  CoalescedGpuTelemetry,
  MIN_OBS_EMIT_INTERVAL_FRAMES,
  PERIODIC_REFRESH_FRAMES,
} from './coalesce-telemetry.ts';

interface ObsEventRecord {
  k: string;
  n?: string;
  d?: { groups?: CoalescedGpuGroups };
}

function makeCoalescer(groups: CoalescedGpuGroups): ColorPassCoalescer {
  const entries = Object.entries(groups);
  return {
    activeGroupCount: entries.length,
    groupHostAt(i: number) {
      return entries[i]?.[0] ?? '';
    },
    groupJoinedCountAt(i: number) {
      return entries[i]?.[1].length ?? 0;
    },
    groupJoinedAt(i: number, j: number) {
      return entries[i]?.[1][j] ?? '';
    },
  } as unknown as ColorPassCoalescer;
}

function captureCoalescedEvents(): {
  events: () => CoalescedGpuGroups[];
  cleanup: () => void;
} {
  const records: ObsEventRecord[] = [];
  initObs({
    thread: 'render',
    dev: false,
    port: {
      postMessage(msg: { records?: ObsEventRecord[] }) {
        for (const rec of msg?.records ?? []) records.push(rec);
      },
    } as unknown as MessagePort,
  });
  return {
    events() {
      flushObs();
      return records
        .filter((rec) => rec.k === 'event' && rec.n === COALESCED_GPU_PASSES_EVENT)
        .map((rec) => rec.d?.groups ?? {});
    },
    cleanup() {
      stopObs();
    },
  };
}

describe('CoalescedGpuTelemetry', () => {
  let cleanupObs: (() => void) | undefined;

  afterEach(() => {
    cleanupObs?.();
    cleanupObs = undefined;
  });

  it('emits immediately on first non-empty topology and empty transitions, keeping stats frame-accurate', () => {
    const cap = captureCoalescedEvents();
    cleanupObs = cap.cleanup;

    const telemetry = new CoalescedGpuTelemetry();
    const stats: { coalescedGpuPasses?: CoalescedGpuGroups } = {};

    // Empty initial frames emit nothing.
    telemetry.update(makeCoalescer({}), 0, stats);
    telemetry.update(makeCoalescer({}), 1, stats);
    expect(stats.coalescedGpuPasses).toBeUndefined();
    expect(cap.events()).toEqual([]);

    // First non-empty topology emits immediately.
    telemetry.update(makeCoalescer({ fauna: ['sky'] }), 2, stats);
    expect(stats.coalescedGpuPasses).toEqual({ fauna: ['sky'] });
    expect(cap.events()).toEqual([{ fauna: ['sky'] }]);

    // Transition to empty {} emits immediately (even inside cooldown) for teardown/disable tracking.
    telemetry.update(makeCoalescer({}), 5, stats);
    expect(stats.coalescedGpuPasses).toEqual({});
    expect(cap.events()).toEqual([{ fauna: ['sky'] }, {}]);

    // Transition back from empty {} to non-empty emits immediately (empty -> non-empty boot).
    telemetry.update(makeCoalescer({ fauna: ['sky', 'groundcover'] }), 6, stats);
    expect(stats.coalescedGpuPasses).toEqual({ fauna: ['sky', 'groundcover'] });
    expect(cap.events()).toEqual([{ fauna: ['sky'] }, {}, { fauna: ['sky', 'groundcover'] }]);
  });

  it('rate-limits rapid non-empty frustum-cull oscillations and flushes latest topology at cooldown edge', () => {
    const cap = captureCoalescedEvents();
    cleanupObs = cap.cleanup;

    const telemetry = new CoalescedGpuTelemetry();
    const stats: { coalescedGpuPasses?: CoalescedGpuGroups } = {};

    // Initial boot emission at frame 10.
    telemetry.update(makeCoalescer({ fauna: ['sky'] }), 10, stats);
    expect(cap.events()).toEqual([{ fauna: ['sky'] }]);

    // Simulate 99 frames of camera panning oscillating optional passes inside cooldown.
    for (let f = 11; f < 10 + MIN_OBS_EMIT_INTERVAL_FRAMES; f++) {
      const groups: CoalescedGpuGroups =
        f % 2 === 0 ? { fauna: ['sky', 'inscriptions'] } : { fauna: ['sky', 'groundcover'] };
      telemetry.update(makeCoalescer(groups), f, stats);
      // HUD/stats always reflect the exact current frame topology with zero lag.
      expect(stats.coalescedGpuPasses).toEqual(groups);
    }

    // No extra obs events emitted during the 600-frame cooldown window.
    expect(cap.events()).toEqual([{ fauna: ['sky'] }]);

    // Once cooldown elapses on steady-state frame, trailing-edge flushes the latest topology.
    const flushFrame = 10 + MIN_OBS_EMIT_INTERVAL_FRAMES;
    const latestGroups =
      (flushFrame - 1) % 2 === 0
        ? { fauna: ['sky', 'inscriptions'] }
        : { fauna: ['sky', 'groundcover'] };
    telemetry.update(makeCoalescer(latestGroups), flushFrame, stats);
    expect(cap.events()).toEqual([{ fauna: ['sky'] }, latestGroups]);

    // Subsequent frames within the new cooldown window emit nothing further.
    telemetry.update(makeCoalescer(latestGroups), flushFrame + 100, stats);
    expect(cap.events()).toEqual([{ fauna: ['sky'] }, latestGroups]);
  });

  it('skips trailing-edge flush when topology reverts to last emitted signature before cooldown ends', () => {
    const cap = captureCoalescedEvents();
    cleanupObs = cap.cleanup;

    const telemetry = new CoalescedGpuTelemetry();
    const stats: { coalescedGpuPasses?: CoalescedGpuGroups } = {};

    telemetry.update(makeCoalescer({ fauna: ['sky'] }), 100, stats);
    expect(cap.events()).toEqual([{ fauna: ['sky'] }]);

    // Oscillate to B at frame 110, then back to A at frame 120 inside cooldown.
    telemetry.update(makeCoalescer({ fauna: ['sky', 'inscriptions'] }), 110, stats);
    expect(stats.coalescedGpuPasses).toEqual({ fauna: ['sky', 'inscriptions'] });

    telemetry.update(makeCoalescer({ fauna: ['sky'] }), 120, stats);
    expect(stats.coalescedGpuPasses).toEqual({ fauna: ['sky'] });

    // Cooldown boundary passes with no redundant trailing-edge emit because topology matches last obs emit.
    telemetry.update(makeCoalescer({ fauna: ['sky'] }), 100 + MIN_OBS_EMIT_INTERVAL_FRAMES, stats);
    expect(cap.events()).toEqual([{ fauna: ['sky'] }]);
  });

  it('flushes new topology immediately on frame when change itself occurs after cooldown elapsed', () => {
    const cap = captureCoalescedEvents();
    cleanupObs = cap.cleanup;

    const telemetry = new CoalescedGpuTelemetry();
    const stats: { coalescedGpuPasses?: CoalescedGpuGroups } = {};

    telemetry.update(makeCoalescer({ fauna: ['sky'] }), 0, stats);
    telemetry.update(
      makeCoalescer({ fauna: ['sky', 'groundcover'] }),
      MIN_OBS_EMIT_INTERVAL_FRAMES,
      stats,
    );
    expect(cap.events()).toEqual([{ fauna: ['sky'] }, { fauna: ['sky', 'groundcover'] }]);
  });

  it('refreshes steady-state topology on PERIODIC_REFRESH_FRAMES (3600) and resets cleanly', () => {
    const cap = captureCoalescedEvents();
    cleanupObs = cap.cleanup;

    expect(MIN_OBS_EMIT_INTERVAL_FRAMES).toBe(600);
    expect(PERIODIC_REFRESH_FRAMES).toBe(3600);

    const telemetry = new CoalescedGpuTelemetry();
    const stats: { coalescedGpuPasses?: CoalescedGpuGroups } = {};

    telemetry.update(makeCoalescer({ fauna: ['sky'] }), 0, stats);
    expect(cap.events()).toEqual([{ fauna: ['sky'] }]);

    // Old 300-frame interval and cooldown edge no longer trigger steady-state periodic emits.
    telemetry.update(makeCoalescer({ fauna: ['sky'] }), 300, stats);
    telemetry.update(makeCoalescer({ fauna: ['sky'] }), MIN_OBS_EMIT_INTERVAL_FRAMES, stats);
    telemetry.update(makeCoalescer({ fauna: ['sky'] }), PERIODIC_REFRESH_FRAMES - 1, stats);
    expect(cap.events()).toEqual([{ fauna: ['sky'] }]);

    // Periodic refresh emits once at PERIODIC_REFRESH_FRAMES.
    telemetry.update(makeCoalescer({ fauna: ['sky'] }), PERIODIC_REFRESH_FRAMES, stats);
    expect(cap.events()).toEqual([{ fauna: ['sky'] }, { fauna: ['sky'] }]);

    // Reset clears cached state and lets the next non-empty frame emit immediately.
    telemetry.reset(stats);
    expect(stats.coalescedGpuPasses).toEqual({});
    telemetry.update(makeCoalescer({ fauna: ['sky'] }), PERIODIC_REFRESH_FRAMES + 1, stats);
    expect(cap.events()).toEqual([{ fauna: ['sky'] }, { fauna: ['sky'] }, { fauna: ['sky'] }]);
  });
});
