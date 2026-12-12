// Auto-discovered render pass wrapper for `?flags=glass-hud` (`#5378`, Design 66).
// Kept tiny so `@arcward/render` only loads `glass-hud` chunks when `?flags=glass-hud` is active.
import type { RenderPassFactory } from '@arcward/core';
import { createGlassHudRenderPass } from './render-pass.ts';

/** Feature flag gating shader-composited HTML-in-Canvas frosted-glass HUD (`?flags=glass-hud`). */
export const GLASS_HUD_FLAG = 'glass-hud';
export const flag = GLASS_HUD_FLAG;

const glassHudPassFactory: RenderPassFactory = () => createGlassHudRenderPass();
export default glassHudPassFactory;
