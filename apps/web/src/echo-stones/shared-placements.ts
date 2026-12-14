import type { RingEchoStoneLog } from '@arcward/sim';
import type { SharedEchoStonesClient } from './remote.ts';
import type { EchoStoneStore } from './store.ts';

// Both opaque UUID placements (#6069) and legacy es:<author>:<seq> records.
const SHARED_ID = /^es:(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|[a-zA-Z0-9._:-]+:\d+)$/;

// Shared placements also live in the author's optimistic log. Match only the
// shared ID format, never private `es:<seq>` or generated ancient stones.
export function dropModeratedPlacements(
  log: RingEchoStoneLog | null,
  remote: Pick<SharedEchoStonesClient, 'sharedMode' | 'ringKey' | 'isStoneRemoved'>,
  store: EchoStoneStore,
  simTimeS: number,
): void {
  if (!log || !remote.sharedMode || remote.ringKey !== log.ringKey) return;
  let changed = false;
  for (const stone of log.list()) {
    if (!remote.isStoneRemoved(stone.id)) continue;
    if (!SHARED_ID.test(stone.id)) continue;
    log.applyRemove(stone.id, simTimeS, 'moderation', undefined, false);
    changed = true;
  }
  if (changed) store.save(log.exportSnapshot());
}
