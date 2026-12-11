// In-isolate Server-Sent Events (SSE) completion notice broadcaster for connected players (#4937).
// Delivers live `repairComplete` events immediately to all open `GET /r/:ring/repairs/events`
// streams on the same ring; cross-isolate / reconnecting clients catch up via monotonic `seq`.
import type { RingFaultId, RingFaultKind, RingKey } from '@arcward/core';

export interface RingRepairCompletionNotice {
  readonly seq: number;
  readonly ringKey: RingKey;
  readonly faultId: RingFaultId;
  readonly faultKind: RingFaultKind;
  readonly completedAt: number;
  /** Canonical sorted list of all permanently repaired fault ids on this ring. */
  readonly repaired: readonly RingFaultId[];
}

export type RepairNoticeSubscriber = (notice: RingRepairCompletionNotice) => void;

const subscribersByRing = new Map<RingKey, Set<RepairNoticeSubscriber>>();

/** Subscribes to live completion notices for `ringKey`. Returns an idempotent unsubscribe handle. */
export function subscribeRepairNotices(
  ringKey: RingKey,
  listener: RepairNoticeSubscriber,
): () => void {
  let set = subscribersByRing.get(ringKey);
  if (!set) {
    set = new Set();
    subscribersByRing.set(ringKey, set);
  }
  set.add(listener);
  return () => {
    const cur = subscribersByRing.get(ringKey);
    if (!cur) return;
    cur.delete(listener);
    if (cur.size === 0) subscribersByRing.delete(ringKey);
  };
}

/** Broadcasts a newly recorded completion notice to every connected subscriber on `notice.ringKey`. */
export function publishRepairNotice(notice: RingRepairCompletionNotice): number {
  const set = subscribersByRing.get(notice.ringKey);
  if (!set || set.size === 0) return 0;
  let delivered = 0;
  for (const listener of Array.from(set)) {
    try {
      listener(notice);
      delivered += 1;
    } catch {
      // Isolate broken stream writers so healthy subscribers still receive the notice.
    }
  }
  return delivered;
}

/** Active subscriber count for `ringKey` (used by tests to verify clean teardown). */
export function repairNoticeSubscriberCount(ringKey: RingKey): number {
  return subscribersByRing.get(ringKey)?.size ?? 0;
}

/** Formats one Server-Sent Event frame (`id`, `event`, JSON `data`). */
export function formatSseFrame(event: string, data: unknown, id?: number): string {
  const lines: string[] = [];
  if (id !== undefined) lines.push(`id: ${id}`);
  lines.push(`event: ${event}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  return `${lines.join('\n')}\n\n`;
}
