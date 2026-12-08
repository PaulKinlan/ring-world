// @arcward/ui: HTML overlay on the main thread: preset picker, time, share, performance HUD, errors, survey readout.
// Public entry point. Other packages may import only from here.
export { discoverPanels, type MountOptions, mountUi, UI_UPDATE_MS } from './mount.ts';
export type {
  DebugHopKind,
  Panel,
  PanelArea,
  PanelContext,
  PanelInstance,
  UiApi,
  UiHandle,
  UiPreset,
  UiQualityInfo,
  UiRing,
  UiSpectacle,
  UiState,
  UiTouchStick,
  UiVirtualAction,
} from './types.ts';
