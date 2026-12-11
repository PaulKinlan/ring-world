// Barrel for `packages/ui/src/world-screens` (#4897, design 44).
export {
  detectHtmlInCanvasWorldSupport,
  probeWorldScreenSupport,
} from './html-in-canvas.ts';
export { WORLD_SCREEN_PANEL_CSS } from './panel-fallback.ts';
export { createWorldScreen } from './screen.ts';
export {
  WORLD_SCREEN_UPDATE_BUDGET_MS,
  WORLD_SCREENS_FLAG,
  type WorldScreenApiVariant,
  type WorldScreenGeometryTransform,
  type WorldScreenHandle,
  type WorldScreenOptions,
  type WorldScreenPointerEventType,
  type WorldScreenPointerOptions,
  type WorldScreenRoute,
  type WorldScreenSupportInfo,
  type WorldScreenTextureSource,
  type WorldScreenTransferBitmapPayload,
  type WorldScreenTransferElementImagePayload,
  type WorldScreenTransferFrame,
  type WorldScreenTransferPayload,
  type WorldScreenUpdate,
} from './types.ts';
export { drawSourceToWebGpuTexture, uploadWorldScreenFrame } from './worker.ts';
