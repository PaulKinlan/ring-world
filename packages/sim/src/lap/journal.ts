// The journal entry for a finished lap (#4928). The journal's entry kinds are a closed list
// with no `lap` kind yet (#4964), so a lap is written as a pinned `cairn` entry at the lap cairn,
// tagged `arch-crossing`, with the lap length as its distance. The lap itself (mode, direction,
// times, first or not) lives in the tracker's own records.
import type { FieldJournalLog } from '../journal/log.ts';
import type { RecordJournalEntryOutcome, RecordJournalEntryRequest } from '../journal/types.ts';
import type { LapRecord } from './types.ts';

/** Builds the journal request for a finished lap. */
export function lapJournalEntryRequest(lap: LapRecord): RecordJournalEntryRequest {
  return {
    kind: 'cairn',
    pos: { ts0: lap.cairnPos.ts0, s: lap.cairnPos.s, u: lap.cairnPos.u, h: lap.cairnPos.h },
    distanceM: lap.lapLengthM,
    tags: ['arch-crossing'],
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
