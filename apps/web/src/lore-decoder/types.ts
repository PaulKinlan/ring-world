// Public DOM event and payload types for `?flags=lore-decoder` (Wave M4-D, #1353).
// Mirrors `@arcward/ui` `panels/script-decoder/types.ts` (#1297 / PR #1314) cleanly until
// #1314 merges onto `main`, plus emits render inscription sync batches.
import type { LoreConceptId, SiteInscription } from '@arcward/worldgen';

/** Dispatched on `document` by web runtime to hydrate/open the Script Decoder panel. */
export const SCRIPT_DECODER_EVENT = 'arcward:script-decoder';

/** Dispatched synchronously on `document` by the UI panel on mount for late-mount replay. */
export const SCRIPT_DECODER_READY_EVENT = 'arcward:script-decoder-ready';

/** Dispatched on `document` when the player inspects a concept or studies an inscription. */
export const SCRIPT_DECODER_ACTION_EVENT = 'arcward:script-decoder-action';

/** Dispatched on `document` with nearby worldgen site inscriptions for GPU decal/overlay layers. */
export const LORE_INSCRIPTIONS_EVENT = 'arcward:lore-inscriptions';

export type UiLoreConceptId = LoreConceptId;
export type UiBuilderStyleFamily = 'monolith' | 'lattice' | 'terraced' | 'radial';

export type UiGlyphStroke =
  | {
      readonly kind: 'line';
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    }
  | {
      readonly kind: 'arc';
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
      readonly startRad: number;
      readonly endRad: number;
    }
  | {
      readonly kind: 'dot';
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
    };

export interface UiBuilderGlyph {
  readonly concept: UiLoreConceptId;
  readonly strokes: readonly UiGlyphStroke[];
  readonly decoded: boolean;
  readonly sightings: number;
  readonly signature?: string;
}

export interface UiHistoryEvent {
  readonly id: string;
  readonly yearsAgoB: number;
  readonly headline: string;
  readonly concept: UiLoreConceptId;
}

export interface UiDecodedToken {
  readonly concept: UiLoreConceptId;
  readonly decoded: boolean;
  readonly label: string;
  readonly glyph?: UiBuilderGlyph;
}

export interface UiDecodedInscription {
  readonly siteId: string;
  readonly bearing: 'spinward' | 'antispin' | 'north' | 'south' | 'depth' | 'local';
  readonly distanceKm: number;
  readonly targetKind: string;
  readonly tokens: readonly UiDecodedToken[];
  readonly text: string;
}

export interface ScriptDecoderPanelDetail {
  readonly active: boolean;
  readonly openDialog?: boolean;
  readonly ringLabel?: string;
  readonly styleFamily?: UiBuilderStyleFamily;
  readonly ageBillionsY?: number;
  readonly glyphs?: readonly UiBuilderGlyph[];
  readonly inscriptions?: readonly UiDecodedInscription[];
  readonly events?: readonly UiHistoryEvent[];
}

export type ScriptDecoderActionDetail =
  | { readonly action: 'study-inscription'; readonly siteId: string }
  | { readonly action: 'select-concept'; readonly concept: UiLoreConceptId }
  | { readonly action: 'close' };

export interface LoreInscriptionsSyncDetail {
  readonly active: boolean;
  readonly ringKey: string;
  readonly inscriptions: readonly SiteInscription[];
}
