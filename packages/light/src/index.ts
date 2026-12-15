// @arcward/light: Day and night per light scheme: star direction and how lit a place is, plus GPU uniform packing.
// Public entry point. Other packages may import only from here.

export {
  ARTIFICIAL_FAULT_LABELS,
  ARTIFICIAL_SEGMENTS,
  type ArtificialAxisHit,
  type ArtificialFlicker,
  type ArtificialSegmentDiagnostic,
  type ArtificialSegmentFault,
  type ArtificialSegmentMasks,
  applyRepairedSegmentsMask,
  artificialFlickerAt,
  artificialFlickerInto,
  artificialLightWgsl,
  artificialSegmentDiagnostic,
  artificialSegmentHealth,
  artificialSegmentMasks,
  artificialSegmentMasksInto,
  DEFAULT_AXIS_HIT_TOLERANCE_OVER_R,
  inspectArtificialAxisRay,
  sampleArtificialLightMirror,
} from './artificial/index.ts';
export { dayFractionAt, dayLengthS, timeForDayFraction } from './clock.ts';
export {
  LIGHT_KIND_ARTIFICIAL,
  LIGHT_KIND_CYLINDER_SOURCES,
  LIGHT_KIND_ORBITAL,
  LIGHT_KIND_SQUARES,
} from './constants.ts';
export {
  type AxialLine,
  axialLineIrradiance,
  CYLINDER_LAMP_DAYLIGHT_W_M2,
  CYLINDER_LIGHT_SOURCES_FLAG,
  CYLINDER_NIGHT_DIRECTION_SHARE,
  CYLINDER_SKY_NIGHT_FLOOR,
  CYLINDER_SOURCE_ROW_FLOATS,
  type CylinderLightSource,
  cylinderSourceDayFraction,
  cylinderSourcesIrradiance,
  cylinderSourcesLightInto,
  cylinderSourcesUniforms,
  frameDayFractionAt,
  frameLightAtInto,
  frameTimeForDayFraction,
  hasCylinderLightSources,
  MAX_CYLINDER_LAMP_SOURCES,
  MAX_CYLINDER_WINDOW_SOURCES,
  packCylinderSourceRows,
  type SunThroughWindows,
  sampleCylinderSourcesBlock,
  sunThroughWindowsIrradiance,
  WINDOW_STRIP_EDGE_FRACTION,
  type WindowMirrorState,
  windowBeamCoverage,
  windowMirrorState,
  windowMirrorStateInto,
} from './cylinder-sources/index.ts';
export {
  type CompiledRingFaults,
  compileRingFaults,
  evaluateLightWithFaults,
  evaluateLightWithFaultsInto,
  FAULT_BUCKET_COUNT,
  isCompiledRingFaults,
  lightAtBatchWithFaultsInto,
  lightAtWithFaultsInto,
  lightUniformsWithFaults,
  packLightUniformsWithFaults,
} from './faults/index.ts';
export {
  createLightSample,
  duskDurationS,
  lightAt,
  lightAtInto,
  lightUniforms,
} from './light.ts';
export { cylinderSourcesWgsl } from './shader/cylinder-sources-wgsl.ts';
export { sampleLightMirror } from './shader/light-mirror.ts';
export { lightWgsl } from './shader/light-wgsl.ts';
export {
  DEFAULT_SPECTACLE_LEAD_S,
  nextSpectacle,
  ringSpectacles,
  SPECTACLE_KINDS,
  type SpectacleDescriptor,
  type SpectacleEvent,
  type SpectacleKind,
  spectacleDayFraction,
  spectacleLabel,
} from './spectacle.ts';
