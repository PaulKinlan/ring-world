// @arcward/ui: HTML overlay on the main thread: preset picker, time, share, performance HUD, errors, survey readout.
// Public entry point. Other packages may import only from here.
export { discoverPanels, type MountOptions, mountUi, UI_UPDATE_MS } from './mount.ts';
export {
  MAX_VISIBLE_ARTIFACT_MARKERS,
  PHYSICAL_ARTIFACTS_ACTION_EVENT,
  PHYSICAL_ARTIFACTS_EVENT,
  PHYSICAL_ARTIFACTS_READY_EVENT,
  type PhysicalArtifactsActionDetail,
  type PhysicalArtifactsArrivalPreview,
  type PhysicalArtifactsCounts,
  type PhysicalArtifactsPanelDetail,
  type PhysicalArtifactsStatus,
  type UiArtifactItem,
  type UiArtifactKind,
  type UiBottleState,
  type UiChimeMaterial,
  type UiChimeScale,
} from './panels/artifacts/types.ts';
export {
  AUDIO_CAPTIONS_STORAGE_KEY,
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  type AudioCaptionCue,
  type AudioCaptionDirection,
} from './panels/audio-captions/captions.ts';
export {
  MAX_VISIBLE_CAIRN_MARKERS,
  SIGNAL_CAIRNS_ACTION_EVENT,
  SIGNAL_CAIRNS_EVENT,
  SIGNAL_CAIRNS_READY_EVENT,
  type SignalCairnsActionDetail,
  type SignalCairnsArrivalPreview,
  type SignalCairnsCounts,
  type SignalCairnsPanelDetail,
  type SignalCairnsStatusMessage,
  type UiCairnItem,
  type UiCairnKind,
  type UiCairnPhrase,
} from './panels/cairns/types.ts';
export {
  MAX_PRESENCE_MARKERS,
  SKY_ARCH_BEACONS_ACTION_EVENT,
  SKY_ARCH_BEACONS_EVENT,
  type SkyArchBeaconsActionDetail,
  type SkyArchBeaconsPanelDetail,
  type UiPresenceActivity,
  type UiPresenceBeacon,
  type UiPresenceDistanceFilter,
  type UiPresenceVisibility,
} from './panels/presence/types.ts';
export {
  buildSurveyCalloutPin,
  resolveSurveyCalloutPos,
} from './panels/survey-callouts/callout.ts';
export {
  type CalloutRenderMode,
  MAX_SURVEY_CALLOUTS,
  SURVEY_CALLOUTS_DATASET_KEY,
  SURVEY_CALLOUTS_EVENT,
  SURVEY_CALLOUTS_FLAG,
  SURVEY_CALLOUTS_READY_EVENT,
  type SurveyCalloutPin,
  type SurveyCalloutsDetail,
} from './panels/survey-callouts/types.ts';
export {
  formatScrimAlpha,
  parseDatasetLuminance,
  SCENE_LUMINANCE_DATASET_KEY,
  SCENE_LUMINANCE_EVENT,
  SCRIM_ALPHA_DEFAULT,
  SCRIM_ALPHA_MAX,
  SCRIM_ALPHA_MIN,
  scrimAlphaForLuminance,
} from './scrim.ts';
export type {
  CraftTier,
  DebugHopKind,
  Panel,
  PanelArea,
  PanelContext,
  PanelInstance,
  UiApi,
  UiCraftState,
  UiHandle,
  UiPreset,
  UiQualityInfo,
  UiRing,
  UiSpectacle,
  UiState,
  UiTouchStick,
  UiVirtualAction,
} from './types.ts';
