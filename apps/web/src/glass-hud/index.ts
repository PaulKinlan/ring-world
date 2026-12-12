// Public barrel for Track D Slice 2A (`apps/web/src/glass-hud/**`, `#5378`, Design 66):
// HTML-in-Canvas Frosted-Glass HUD tracker, main-thread controller, and Render Worker bridge.
export {
  createGlassHudController,
  GLASS_HUD_CSS,
  GLASS_HUD_DEFAULT_PAINT_INTERVAL_MS,
  GLASS_HUD_HTML_ACTIVE_ATTR,
  GLASS_HUD_PANEL_COMPOSITED_ATTR,
  GLASS_HUD_STYLE_ATTR,
  type GlassHudController,
  type GlassHudControllerMode,
  type GlassHudControllerOptions,
  type GlassHudControllerState,
  type GlassHudFallbackReason,
} from './controller.ts';
export {
  createGlassHudPanelTracker,
  DEFAULT_HUD_PANEL_SELECTOR,
  GLASS_HUD_DEFAULT_CORNER_RADIUS_PX,
  GLASS_HUD_MAX_CORNER_RADIUS_PX,
  GLASS_HUD_MAX_PANELS,
  type GlassHudAccessibilityPrefs,
  type GlassHudNormalizedBounds,
  type GlassHudPanelTracker,
  type GlassHudPanelTrackerOptions,
  type GlassHudPixelRect,
  isCleanViewActive,
  type PanelTrackerSnapshot,
  readGlassHudAccessibilityPrefs,
  type TrackedHudPanel,
} from './panel-tracker.ts';
export {
  type AttachGlassHudBridgeOptions,
  attachGlassHudRenderBridge,
  GLASS_HUD_BRIDGE_PASS_NAME,
  GLASS_HUD_PORT_FLAG,
  type GlassHudBridgeFeedback,
  type GlassHudBridgePanelDesc,
  type GlassHudBridgeRectPx,
  type GlassHudPassLike,
  type GlassHudPassPanelInput,
  type GlassHudPortMessage,
  type GlassHudPortPayload,
  type GlassHudRenderPreferences,
  isGlassHudPortMessage,
} from './render-bridge.ts';
export {
  capturePanelToPort,
  type DirectTextureEntry,
  type ExperimentalHudCanvas,
  syncDirectPassPanels,
  uploadPanelDirectGpu,
} from './surface-host.ts';
