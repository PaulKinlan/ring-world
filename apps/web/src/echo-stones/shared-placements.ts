import type { RingEchoStoneLog } from '@arcward/sim';
import type { SharedEchoStonesClient } from './remote.ts';
import type { EchoStoneStore } from './store.ts';

export function buildSharedEchoObjectId(authorId: string, seq: number): string {
  const safeAuthor = authorId.replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 42) || 'explorer';
  const suffix = `:${Math.max(1, Math.floor(seq))}`;
  return `es:${safeAuthor}${suffix}`.slice(0, 64);
}

// Shared placements also live in the author's optimistic log. Match only the
// shared ID format, never private `es:<seq>` or generated ancient stones.
export function dropModeratedPlacements(
  log: RingEchoStoneLog | null,
  remote: SharedEchoStonesClient,
  store: EchoStoneStore,
  simTimeS: number,
): void {
  if (!log || !remote.sharedMode || remote.ringKey !== log.ringKey) return;
  let changed = false;
  for (const stone of log.list()) {
    if (!remote.isStoneRemoved(stone.id)) continue;
    if (stone.id !== buildSharedEchoObjectId(stone.author, stone.seq)) continue;
    log.applyRemove(stone.id, simTimeS, 'moderation', undefined, false);
    changed = true;
  }
  if (changed) store.save(log.exportSnapshot());
}
