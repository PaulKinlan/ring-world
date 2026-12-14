// Public DOM event and payload types for `?flags=lore-decoder` (Wave M4-D, #1353),
// re-exporting `@arcward/ui`'s authoritative `script-decoder` contract (#1297) directly.
export {
  SCRIPT_DECODER_ACTION_EVENT,
  SCRIPT_DECODER_EVENT,
  SCRIPT_DECODER_READY_EVENT,
  type ScriptDecoderActionDetail,
  type ScriptDecoderPanelDetail,
  type UiBuilderGlyph,
  type UiBuilderStyleFamily,
  type UiDecodedInscription,
  type UiDecodedToken,
  type UiGlyphStroke,
  type UiHistoryEvent,
  type UiLoreConceptId,
} from '@arcward/ui';

import type { RingPos } from '@arcward/core';
import type { SiteInscription } from '@arcward/worldgen';

/** Dispatched on `document` with nearby worldgen site inscriptions for GPU decal/overlay layers. */
export const LORE_INSCRIPTIONS_EVENT = 'arcward:lore-inscriptions';

/** Dispatched on `document` when approaching within 45 m of an unstudied carved Builder site. */
export const LORE_WHISPER_EVENT = 'arcward:lore-whisper';

/** Dispatched on `document` / `window` whenever a connected Builder journey clue changes state. */
export const LORE_JOURNEY_CLUE_EVENT = 'arcward:journey-clue';

/** Dispatched on `document` / `window` to reopen a saved Builder journey clue card cleanly. */
export const LORE_OPEN_CLUE_EVENT = 'arcward:open-journey-clue';

/** Dispatched when the player explicitly sets a waypoint toward the current clue's destination. */
export const LORE_SET_WAYPOINT_EVENT = 'arcward:set-journey-waypoint';

/** Passive live milestone events consumed by `expedition-journal` (`#5979`). */
export const LORE_CLUE_RECORDED_EVENT = 'arcward:lore-clue-recorded';
export const LORE_CLUE_DISCOVERED_EVENT = 'arcward:lore-clue-discovered';

export type LoreJourneyCluePhase = 'offered' | 'active' | 'discovered';

export interface LoreJourneyClueSummary {
  readonly clueId: string;
  readonly ringKey: string;
  readonly anchorSiteId: string;
  readonly targetSiteId: string;
  readonly targetKind: string;
  readonly targetLabel: string;
  readonly targetPos: RingPos;
  readonly anchorPos: RingPos;
  readonly bearing: string;
  readonly distanceM: number;
  readonly clueText: string;
  readonly historyFact: string;
  readonly returnHref: string;
  readonly status: 'active' | 'discovered';
  readonly journalRecorded: boolean;
}

export interface LoreJourneyClueEventDetail {
  readonly active: boolean;
  readonly phase: LoreJourneyCluePhase;
  readonly ringKey: string;
  readonly clue?: LoreJourneyClueSummary;
}

export interface LoreInscriptionsSyncDetail {
  readonly active: boolean;
  readonly ringKey: string;
  readonly inscriptions: readonly SiteInscription[];
}

export interface LoreWhisperDetail {
  readonly siteId: string;
  readonly ringLabel: string;
  readonly decodedLine: string;
  readonly newlyDecodedCount: number;
  readonly decodedTotal: number;
  readonly totalConcepts: number;
}

/** Dispatched on `document` / `window` whenever the three-site Builder expedition changes (#5985). */
export const LORE_EXPEDITION_EVENT = 'arcward:lore-expedition';

export interface LoreExpeditionEventDetail {
  readonly ringKey: string;
  readonly active: boolean;
  readonly incidentId?: string;
  readonly title?: string;
  readonly found: readonly string[];
  readonly resolved: boolean;
}
