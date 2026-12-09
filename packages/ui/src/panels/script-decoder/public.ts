// Public exports for packages/ui/src/panels/script-decoder (#1495, #2049).
export { mountScriptDecoderPanel, type ScriptDecoderPanelHandle } from './panel.ts';
export {
  formatScriptBearing,
  formatScriptHistoryAge,
  normalizeScriptDecoderDetail,
  SCRIPT_DECODER_ACTION_EVENT,
  SCRIPT_DECODER_EVENT,
  SCRIPT_DECODER_READY_EVENT,
  type ScriptDecoderActionDetail,
  type ScriptDecoderPanelDetail,
  sanitizeBuilderGlyph,
  UI_BUILDER_STYLE_FAMILIES,
  UI_BUILDER_STYLE_LABELS,
  UI_LORE_CONCEPT_IDS,
  UI_LORE_CONCEPT_LABELS,
  type UiBuilderGlyph,
  type UiBuilderStyleFamily,
  type UiDecodedInscription,
  type UiDecodedToken,
  type UiGlyphStroke,
  type UiHistoryEvent,
  type UiLoreConceptId,
} from './types.ts';
