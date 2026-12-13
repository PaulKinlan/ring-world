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

import type { SiteInscription } from '@arcward/worldgen';

/** Dispatched on `document` with nearby worldgen site inscriptions for GPU decal/overlay layers. */
export const LORE_INSCRIPTIONS_EVENT = 'arcward:lore-inscriptions';

/** Dispatched on `document` when approaching within 45 m of an unstudied carved Builder site. */
export const LORE_WHISPER_EVENT = 'arcward:lore-whisper';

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
