export {
  ARTIFICIAL_SEGMENTS,
  type ArtificialFlicker,
  type ArtificialSegmentMasks,
  AXIS_CYCLE_HI,
  AXIS_CYCLE_LO,
  artificialDayFractionAt,
  artificialDayLengthS,
  artificialDuskDurationS,
  artificialFlickerAt,
  artificialFlickerInto,
  artificialLightInto,
  artificialPackUniforms,
  artificialSegmentHealth,
  artificialSegmentMasks,
  artificialSegmentMasksInto,
  artificialTimeForDayFraction,
  seedHash32,
  TRACK_BEAM_HI,
  TRACK_BEAM_LO,
  TRACK_DEAD_RAIL_EMBER,
  TRACK_SUN_RADIUS_OVER_R,
} from './artificial.ts';
export {
  artificialSegmentHealthMirror,
  sampleArtificialLightMirror,
} from './artificial-mirror.ts';
export { artificialLightWgsl } from './artificial-wgsl.ts';
export {
  ARTIFICIAL_FAULT_LABELS,
  type ArtificialAxisHit,
  type ArtificialSegmentDiagnostic,
  type ArtificialSegmentFault,
  applyRepairedSegmentsMask,
  artificialSegmentDiagnostic,
  DEFAULT_AXIS_HIT_TOLERANCE_OVER_R,
  inspectArtificialAxisRay,
} from './inspect.ts';
