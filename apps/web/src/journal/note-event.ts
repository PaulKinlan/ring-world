import type { RingPos, RingSpec } from '@arcward/core';
import type { JournalEntryKind } from '@arcward/sim';

/**
 * Synchronous request dispatched on `document` by `apps/web/src/journal/boot.ts` when an open
 * journal card renders an entry without inline prose, allowing features (such as `field-notes`)
 * to generate a fresh line from the stored pose and simulation time without persisting it.
 */
export const FIELD_JOURNAL_ENTRY_NOTE_EVENT = 'arcward:field-journal-entry-note';

export interface FieldJournalEntryNoteTarget {
  readonly id: string;
  readonly kind: JournalEntryKind;
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly simTimeS: number;
  readonly provinceId: number;
  readonly sectorCode: string;
  readonly elevationM: number;
}

export interface FieldJournalEntryNoteDetail {
  readonly entry: FieldJournalEntryNoteTarget;
  text: string;
}
