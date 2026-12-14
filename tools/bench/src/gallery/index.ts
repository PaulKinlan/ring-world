export * from './diff.ts';
export {
  type BlindIdentitySlot,
  buildBlindIdentitySlots,
  IDENTITY_BASELINE_WORLD,
  IDENTITY_PILOT_WORLDS,
  type IdentityPilotFamily,
  type IdentityPilotViewpoint,
  type IdentityPilotWorldSpec,
} from './identity-scenes.ts';
export {
  composeBlindContactSheetPng,
  type IdentityFrameCapturer,
  type IdentityTileResult,
  type RunIdentityGalleryOptions,
  runIdentityGallery,
} from './identity-sheet.ts';
export {
  GALLERY_ENTRIES,
  GALLERY_UNITS_AND_PRECEDENCE,
  PRESERVED_REFERENCE_VIEWS,
} from './manifest.ts';
export * from './report.ts';
export * from './resolve.ts';
export { type GalleryFrameCapturer, type RunGalleryOptions, runGallerySuite } from './runner.ts';
export {
  GALLERY_COVERAGE_AXES,
  GALLERY_MAX_DISTINCT_WORLDS,
  GALLERY_MIN_DISTINCT_WORLDS,
  GALLERY_SCHEMA_VERSION,
  type GalleryBaselineManifest,
  type GalleryBaselineRecord,
  type GalleryCameraSpec,
  type GalleryCaptureConditions,
  type GalleryCaptureMode,
  type GalleryCoverageAxis,
  type GalleryCoverageRow,
  type GalleryDriftMismatch,
  type GalleryEntry,
  type GalleryExpectation,
  type GalleryFailureKind,
  type GalleryFeatureExpectation,
  type GalleryLightKind,
  type GalleryManifestValidation,
  type GalleryResolvedFacts,
  type GalleryResolvedFeature,
  type GalleryRingClass,
  type GalleryRingEnds,
  type GalleryRingOverrides,
  type GalleryRunReport,
  type GallerySubset,
  type GalleryViewResult,
  type GalleryWorldGeneratorId,
  type PreservedReferenceView,
} from './types.ts';
export * from './validate.ts';
