// The WGSL text of `shadowAt(...)` for a lit pass to include, and what it needs bound.
import { SHADOW_UNIFORMS_WGSL } from './layout.ts';
import shadowAtBody from './shadow-at.wgsl?raw';

/**
 * `shadowAt(worldPos, normal) -> f32` and its bindings, at bind group `group` of the
 * including shader. Put `ShadowResources.for(device).layout` at that index of the
 * pipeline layout and set `ShadowResources.for(device).bindGroup` there each frame.
 */
export function shadowAtWgsl(group: number): string {
  if (!Number.isInteger(group) || group < 0 || group > 3) {
    throw new Error(`shadowAtWgsl: bind group ${group} is not 0..3`);
  }
  return `${SHADOW_UNIFORMS_WGSL}\n${shadowAtBody.replaceAll('@group(1)', `@group(${group})`)}`;
}
