// The WGSL text of `shadowAt(...)` for a lit pass to include, and what it needs bound.
import shadowAtBody from './shadow-sample.wgsl?raw';

/**
 * `shadowAt(worldPos, normal) -> f32` and its bindings, at bind group `group` of the
 * including shader. The shader must already declare the frame uniforms as `frame`
 * (FRAME_UNIFORMS_WGSL at group 0, binding 0), as every pass does. Put `ShadowResources.for(device).layout` at that index of the
 * pipeline layout and set `ShadowResources.for(device).bindGroup` there each frame.
 * Pass `useF16 = true` only when the including shader prepends `enable f16;`.
 */
export function shadowAtWgsl(group: number, useF16 = false): string {
  if (!Number.isInteger(group) || group < 0 || group > 3) {
    throw new Error(`shadowAtWgsl: bind group ${group} is not 0..3`);
  }
  const bound = shadowAtBody.replaceAll('@group(1)', `@group(${group})`);
  if (!useF16) return bound;
  return bound
    .replace('alias sh_f = f32;', 'alias sh_f = f16;')
    .replace('alias sh_v2 = vec2<f32>;', 'alias sh_v2 = vec2<f16>;')
    .replace('alias sh_v4 = vec4<f32>;', 'alias sh_v4 = vec4<f16>;');
}
