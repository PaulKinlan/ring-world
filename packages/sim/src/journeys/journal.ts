// The journal chapter for a witnessed stage (#4947). Written as a pinned `landmark` entry at
// the stage's place, tagged by what the stage is. Which journey and stage it belongs to lives
// in the tracker's own snapshot: the journal has no entry kind for journeys yet.
import type { FieldJournalLog } from '../journal/log.ts';
import type {
  JournalFieldTag,
  RecordJournalEntryOutcome,
  RecordJournalEntryRequest,
} from '../journal/types.ts';
import type { StageWitnessedEvent } from './types.ts';

function chapterTags(event: StageWitnessedEvent): JournalFieldTag[] {
  const { kind, crossesWater } = event.stage;
  if (kind === 'crossing' || crossesWater) return ['water-source'];
  if (kind === 'pass') return ['high-ridge'];
  if (kind === 'summer-grounds' || kind === 'gathering') return ['flora-cluster'];
  return [];
}

/** Builds the journal request for a witnessed stage. */
export function journeyChapterRequest(event: StageWitnessedEvent): RecordJournalEntryRequest {
  const { pos } = event.stage;
  return {
    kind: 'landmark',
    pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
    elevationM: pos.h,
    tags: chapterTags(event),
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
