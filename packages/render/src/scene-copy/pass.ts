// Scene colour (and optional depth) snapshot pass (PASS_ORDER.sceneCopy = 270, gated behind
// `?flags=render-hifi`). Copies internal HDR colour after the opaque passes into `sceneCopy` so
// reflections (275) and water refraction (280) can sample it without feedback hazards.
// When any pass invokes `ctx.targets.requestDepthCopy()`, also copies internal `depth32float`
// into `ctx.targets.depthCopyTexture`. Allocates nothing per frame.
import {
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { HIFI_FLAG, type HifiFrameContext } from '../frame/hifi-hooks.ts';

export const flag = HIFI_FLAG;

export class SceneCopyPass implements RenderPass {
  readonly name = 'scene-copy';
  readonly order = PASS_ORDER.sceneCopy;

  readonly #colorSrc: GPUTexelCopyTextureInfo = {
    texture: undefined as unknown as GPUTexture,
  };
  readonly #colorDst: GPUTexelCopyTextureInfo = {
    texture: undefined as unknown as GPUTexture,
  };
  readonly #depthSrc: GPUTexelCopyTextureInfo = {
    texture: undefined as unknown as GPUTexture,
  };
  readonly #depthDst: GPUTexelCopyTextureInfo = {
    texture: undefined as unknown as GPUTexture,
  };
  readonly #extent: GPUExtent3DDictStrict = {
    width: 1,
    height: 1,
    depthOrArrayLayers: 1,
  };

  async init(_device: GPUDevice, _ring: RingSpec): Promise<void> {}

  setRing(_ring: RingSpec): void {}

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    const targets = ctx.targets;
    if (!targets) return;

    const srcColor = targets.sceneColorTexture;
    const dstColor = targets.textures.sceneCopy;
    if (!srcColor || !dstColor || srcColor === dstColor) return;

    this.#extent.width = Math.min(srcColor.width, dstColor.width);
    this.#extent.height = Math.min(srcColor.height, dstColor.height);
    if (this.#extent.width <= 0 || this.#extent.height <= 0) return;

    this.#colorSrc.texture = srcColor;
    this.#colorDst.texture = dstColor;
    ctx.encoder.copyTextureToTexture(this.#colorSrc, this.#colorDst, this.#extent);

    const srcDepth = targets.sceneDepthTexture;
    const dstDepth = targets.depthCopyTexture;
    if (
      srcDepth &&
      dstDepth &&
      srcDepth !== dstDepth &&
      srcDepth.width > 0 &&
      srcDepth.height > 0 &&
      srcDepth.width === dstDepth.width &&
      srcDepth.height === dstDepth.height
    ) {
      this.#extent.width = srcDepth.width;
      this.#extent.height = srcDepth.height;
      this.#depthSrc.texture = srcDepth;
      this.#depthDst.texture = dstDepth;
      ctx.encoder.copyTextureToTexture(this.#depthSrc, this.#depthDst, this.#extent);
    }
  }

  destroy(): void {
    const none = undefined as unknown as GPUTexture;
    this.#colorSrc.texture = none;
    this.#colorDst.texture = none;
    this.#depthSrc.texture = none;
    this.#depthDst.texture = none;
  }
}

const factory: RenderPassFactory = () => new SceneCopyPass();
export default factory;
