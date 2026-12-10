// Public barrel for deterministic ring history, builder culture, procedural glyph script,
// and site inscriptions (docs/tasks/worldgen-lore.md, #1266).
export { generateCultureGlyphs } from './glyphs.ts';
export { generateRingHistory } from './history.ts';
export { decodeInscription, generateSiteInscription } from './inscriptions.ts';
export {
  type GroundedLoreSite,
  groundLoreSitePos,
  isLorePosInOneillOptionBWindow,
  isLoreRingPosInOneillOptionBWindow,
  LORE_ONEILL_SEAM_MARGIN_PHASE,
  resolveLoreOptionBBandPairs,
  snapLoreAbsSToOneillLandStrip,
} from './option-b.ts';
export {
  type GeneratorLoreProfile,
  hasCuratedLoreProfile,
  listGeneratorLoreProfiles,
  resolveGeneratorLoreProfile,
  resolveLoreProfileForSpec,
} from './profiles.ts';
export {
  type AffectedRingSystem,
  BUILDER_STYLE_FAMILIES,
  type BuilderGlyph,
  type BuilderStyleFamily,
  type DecodedInscription,
  type DecodedToken,
  type GenerateSiteInscriptionOptions,
  type GlyphStroke,
  type GlyphSymmetry,
  type HistoryEvent,
  type HistoryEventKind,
  LORE_CONCEPT_IDS,
  type LoreBearing,
  type LoreConceptId,
  type LoreLandmarkKind,
  RING_LORE_FLAG,
  type RingHistory,
  type SiteInscription,
} from './types.ts';
