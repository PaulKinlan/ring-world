// The journal entry for a finished lap (#4928, #4964). Written as a pinned `lap` entry
// at the lap cairn with the lap length as its distance; mode, direction, times, and `first`
// live in the tracker's own records.
import type { FieldJournalLog } from '../journal/log.ts';
import type { RecordJournalEntryOutcome, RecordJournalEntryRequest } from '../journal/types.ts';
import type { LapRecord } from './types.ts';

/** Builds the journal request for a finished lap. */
export function lapJournalEntryRequest(lap: LapRecord): RecordJournalEntryRequest {
  return {
    kind: 'lap',
    pos: { ts0: lap.cairnPos.ts0, s: lap.cairnPos.s, u: lap.cairnPos.u, h: lap.cairnPos.h },
    distanceM: lap.lapLengthM,
    simTimeS: lap.completedSimS,
    pinned: true,
  };
}

/** Writes a finished lap into a ring's field journal. */
export function recordLapInJournal(
  log: FieldJournalLog,
  lap: LapRecord,
): RecordJournalEntryOutcome {
  return log.recordEntry(lapJournalEntryRequest(lap));
}
