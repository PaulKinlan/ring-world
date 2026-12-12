// The journal chapter for a witnessed stage (#4947, #5115). Written as a pinned `journey`
// entry at the stage's place. Which journey and stage it belongs to lives in `JourneyTracker`'s
// own snapshot.
import type { FieldJournalLog } from '../journal/log.ts';
import type { RecordJournalEntryOutcome, RecordJournalEntryRequest } from '../journal/types.ts';
import type { StageWitnessedEvent } from './types.ts';

/** Builds the journal request for a witnessed stage. */
export function journeyChapterRequest(event: StageWitnessedEvent): RecordJournalEntryRequest {
  const { pos } = event.stage;
  return {
    kind: 'journey',
    pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
    elevationM: pos.h,
    // The journal takes no time before zero (a free clock can be set there).
    simTimeS: Math.max(0, event.witnessedS),
    pinned: true,
  };
}

/** Writes a witnessed stage into a ring's field journal as a chapter. */
export function recordChapterInJournal(
  log: FieldJournalLog,
  event: StageWitnessedEvent,
): RecordJournalEntryOutcome {
  return log.recordEntry(journeyChapterRequest(event));
}
