// Deterministic op-log deduplication and Design 39 §7 human-readable report builder (#4879).
import type { SidekickEvent, SidekickState } from '@arcward/core';
import type { SidekickHandoffReport, SidekickRecordedOp, SidekickStopReason } from './types.ts';

/** Filters and orders ops strictly above `lastAppliedSeq` so duplicate deliveries replay once. */
export function dedupeAndOrderReplayOps(
  ops: readonly SidekickRecordedOp[],
  lastAppliedSeq: number,
): { readonly unseen: readonly SidekickRecordedOp[]; readonly nextCursorSeq: number } {
  const bySeq = new Map<number, SidekickRecordedOp>();
  let maxSeq = lastAppliedSeq;
  for (const op of ops) {
    if (op.seq <= lastAppliedSeq) continue;
    if (!bySeq.has(op.seq)) bySeq.set(op.seq, op);
    if (op.seq > maxSeq) maxSeq = op.seq;
  }
  const unseen = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  return { unseen, nextCursorSeq: maxSeq };
}

function stopSuffix(stopReason: SidekickStopReason, events: readonly SidekickEvent[]): string {
  const lastProblem = [...events].reverse().find((e) => e.event !== 'done');
  if (lastProblem) {
    if (lastProblem.reason === 'protected') return ', blocked by protected ground';
    if (lastProblem.reason === 'unreachable') return ', stuck at target';
    if (lastProblem.reason === 'unresolved') return ', target unresolved';
    if (lastProblem.reason === 'budget') return ', stopped at budget limit';
  }
  if (stopReason === 'stuck') return ', stuck at target';
  if (stopReason === 'blocked') return ', blocked by protected ground';
  if (stopReason === 'cap_cpu') return ', stopped at daily CPU cap';
  if (stopReason === 'cap_wall') return ', stopped at 8-hour wall cap';
  if (stopReason === 'expired') return ', expired after retention window';
  return '';
}

/**
 * Formats a concise report line on take-back (e.g. "Flattened 3 of 4 areas, stuck at target").
 */
export function formatSidekickHandoffReport(
  stateAfter: SidekickState | null,
  opsAppliedList: readonly SidekickRecordedOp[],
  events: readonly SidekickEvent[],
  stopReason: SidekickStopReason,
  initialTaskCount?: number,
): SidekickHandoffReport {
  const completedIds = new Set<string>();
  for (const ev of events) {
    if (ev.event === 'done') completedIds.add(ev.taskId);
  }
  const remainingCount = stateAfter?.queue.length ?? 0;
  const inferredTotal = Math.max(
    initialTaskCount ?? 0,
    completedIds.size + remainingCount,
    events.length > 0 ? new Set(events.map((e) => e.taskId)).size : 0,
  );
  const completedTasks = completedIds.size;
  const opsApplied = opsAppliedList.length;

  const hasFlatten = opsAppliedList.some((o) => o.op.kind === 'flatten');
  const hasDig = opsAppliedList.some((o) => o.op.kind === 'dig');
  const suffix = stopSuffix(stopReason, events);

  let summaryLine: string;
  if (inferredTotal > 0 && hasFlatten) {
    const noun = inferredTotal === 1 ? 'area' : 'areas';
    summaryLine = `Flattened ${completedTasks} of ${inferredTotal} ${noun}${suffix}`;
  } else if (inferredTotal > 0 && hasDig) {
    const noun = inferredTotal === 1 ? 'dig task' : 'dig tasks';
    summaryLine = `Completed ${completedTasks} of ${inferredTotal} ${noun}${suffix}`;
  } else if (inferredTotal > 0) {
    const noun = inferredTotal === 1 ? 'job' : 'jobs';
    summaryLine = `Finished ${completedTasks} of ${inferredTotal} ${noun}${suffix}`;
  } else if (opsApplied > 0) {
    summaryLine = `Applied ${opsApplied} server ops${suffix}`;
  } else {
    summaryLine = suffix ? `Sidekick stopped${suffix}` : 'Sidekick returned idle (0 server ops)';
  }

  return {
    summaryLine,
    completedTasks,
    totalTasks: inferredTotal,
    opsApplied,
    stopReason,
    events,
  };
}
