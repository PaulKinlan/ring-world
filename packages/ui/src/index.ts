// @arcward/ui: HTML overlay on the main thread: preset picker, time, share, performance HUD, errors, survey readout.
// Public entry point. Other packages may import only from here.
export { discoverPanels, type MountOptions, mountUi, UI_UPDATE_MS } from './mount.ts';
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
  type FormattedLiftReadout,
  formatAloftSubline,
  formatLiftReadout,
  formatThermalSourceLabel,
  normalizeThermalDetail,
  RING_THERMALS_EVENT,
  RING_THERMALS_READY_EVENT,
  type RingThermalsHudDetail,
  type ThermalHudSource,
  type ThermalHudTerminatorPhase,
  type ThermalLiftPolarity,
  VARIOMETER_FULL_SCALE_MPS,
} from './panels/thermals/types.ts';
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
