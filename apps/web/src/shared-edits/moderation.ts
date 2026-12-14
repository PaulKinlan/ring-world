// A moderator's removal of a reported build (task launch-player-reports, #5898;
// docs/ops/moderation.md). The collector appends one `build/remove` op by author `moderation`;
// a client syncing deltas drops every entry for that part, as the server's snapshot does.
import { isReported } from '../echo-stones/report-visibility.ts';
import type { SharedEditDeltaEventDetail, SharedEditOverlayEntry } from './types.ts';

/** A local filter, unlike a moderator removal: never alter the authoritative op log. */
export function reportedBuild(ring: string, op: SharedEditOverlayEntry): boolean {
  return op.kind === 'build' && isReported('build', ring, op.entityId);
}

/** Author id the collector writes on a moderator's `remove` op (`admin-reports.ts`). */
export const MODERATION_AUTHOR_ID = 'moderation';

type DeltaPartial = Omit<SharedEditDeltaEventDetail, 'ringKey' | 'activeCount'>;

/**
 * When `entry` is a moderator removal, deletes that part's entries from `confirmed`, reports
 * each through `emit` and returns true (the removal itself is not kept). Otherwise false.
 */
function dropModeratedBuild(
  entry: SharedEditOverlayEntry,
  confirmed: Map<string, SharedEditOverlayEntry>,
  emit: (detail: DeltaPartial) => void,
): boolean {
  if (entry.kind !== 'build' || entry.action !== 'remove') return false;
  if (entry.authorId !== MODERATION_AUTHOR_ID) return false;
  for (const [id, op] of confirmed) {
    if (op.kind !== 'build' || op.entityId !== entry.entityId) continue;
    confirmed.delete(id);
    emit({ reason: 'rollback', op, code: 'moderated', message: 'Removed by a moderator.' });
  }
  return true;
}

/**
 * Applies one confirmed op from a chunk pull: a moderator removal drops the part (returns false,
 * nothing more to do); anything else replaces its optimistic entry (returns true).
 */
export function keepOp(
  entry: SharedEditOverlayEntry,
  confirmed: Map<string, SharedEditOverlayEntry>,
  optimistic: Map<string, SharedEditOverlayEntry>,
  emit: (detail: DeltaPartial) => void,
): boolean {
  if (dropModeratedBuild(entry, confirmed, emit)) return false;
  optimistic.delete(entry.clientOpId);
  confirmed.set(entry.clientOpId, entry);
  return true;
}
