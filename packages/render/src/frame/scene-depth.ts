// render-compat-depth-copy (#7358): what a pass that reads scene depth needs to read it on
// any device. Kept apart from `DepthCopyPass` (`depth-copy.ts`) so that the passes that read
// depth do not carry the copy pass in their chunk: it is loaded only on a compatibility
// device. On a full device every helper here gives exactly what the pass bound before.
import { featureLevelOf } from '../device/device.ts';
import type { FeatureLevel } from '../device/feature-level.ts';

/** The copy's format: one float per pixel, the reversed-Z depth value unchanged. */
export const DEPTH_COPY_FORMAT: GPUTextureFormat = 'r32float';

type SceneDepthAdapter = (code: string, names: readonly string[]) => string;
let compatAdapter: SceneDepthAdapter | undefined;

/** Called by `scene-depth-compat.ts` when it loads. */
export function setCompatSceneDepthAdapter(adapt: SceneDepthAdapter): void {
  compatAdapter = adapt;
}

/**
 * A pass's whole shader, made to read scene depth through the helper on a compatibility
 * device: for each texture in `names`, its `texture_depth_2d` declaration becomes
 * `SceneDepthTexture`, `textureLoad(name, px, level)` becomes `sceneDepthLoad(name, px)` and
 * `textureGather(name, s, uv)` gathers component 0 of the copy. On a full device `code` comes
 * back unchanged, byte for byte, so nothing moves there. The rewrite lives in
 * `scene-depth-compat.ts`, which `createGpu` loads on a compatibility device.
 */
export function adaptSceneDepthWgsl(
  code: string,
  level: FeatureLevel,
  names: readonly string[],
): string {
  if (level !== 'compatibility') return code;
  if (!compatAdapter) {
    throw new Error('scene-depth-compat not loaded');
  }
  return compatAdapter(code, names);
}

/**
 * The bind group layout entry for scene depth on `device`: a depth texture on a full device
 * (as today), an unfilterable float texture (the copy) on a compatibility device.
 */
export function sceneDepthLayoutEntry(
  device: GPUDevice | FeatureLevel,
  binding: number,
  visibility: GPUShaderStageFlags,
): GPUBindGroupLayoutEntry {
  const level = typeof device === 'string' ? device : featureLevelOf(device);
  return {
    binding,
    visibility,
    texture: { sampleType: level === 'compatibility' ? 'unfilterable-float' : 'depth' },
  };
}

/** Depth view -> its copy's view, written by `DepthCopyPass` whenever it (re)allocates. */
const copies = new WeakMap<GPUTextureView, GPUTextureView>();

/** Records `copy` as the copy of `depthView` (`DepthCopyPass` after each allocation). */
export function setSceneDepthCopy(depthView: GPUTextureView, copy: GPUTextureView): void {
  copies.set(depthView, copy);
}

/**
 * The view a pass binds for scene depth: on a compatibility device the copy of `depthView`
 * (once `DepthCopyPass` has made it this frame), else `depthView` itself. The copy is
 * reallocated when the depth target is, so a pass that rebuilds its bind group when
 * `ctx.depthView` changes rebuilds it at the right time.
 */
export function sceneDepthView(device: GPUDevice, depthView: GPUTextureView): GPUTextureView {
  if (featureLevelOf(device) !== 'compatibility') return depthView;
  return copies.get(depthView) ?? depthView;
}
