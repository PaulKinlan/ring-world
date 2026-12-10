// Public exports for packages/sim/src/survey (#1495, #2049).
export {
  findRepairableRelayNear,
  getArtificialRepairedMask,
  RELAY_SUBSTATION_RADIUS_M,
  relaySubstationPosForSegment,
  repairArtificialSegment,
} from './artificial-state.ts';
export {
  isSurveyPosOnOptionBWindow,
  isSurveySNormOnOptionBWindow,
  normaliseSurveyPosSafe,
  resolveSurveyOptionBBandPairs,
  SURVEY_OPTION_B_WINDOW_MARGIN,
  snapSurveyPosToLandStripInto,
  wrapSurveyAbsS,
  wrapSurveyPosInto,
} from './option-b.ts';
export type { SurveyArtificialOptions, SurveyWater } from './survey.ts';
