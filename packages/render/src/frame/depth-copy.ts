// render-compat-depth-copy (#7358, idea W10, design 50, decision
// 2026-12-20-build-a-compatibility-level): scene depth as an `r32float` copy for passes on
// a WebGPU compatibility device, where `textureLoad` on a depth texture and depth with a
// non-comparison sampler are not allowed (37 passes in the 2026-12-11 audit).
//
// `DepthCopyPass` runs right after the prepass and only on a compatibility device. It
// cannot read the depth texture in a shader either, so it copies it with two copies and no
// draw: depth aspect to a buffer, buffer to the `r32float` texture. On a full device it does
// nothing: no draw, no copy, no allocation.
//
// A pass that reads depth uses the helpers in `scene-depth.ts`; on a full device those give
// exactly what it binds today.
import { type FrameContext, PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { featureLevelOf } from '../device/device.ts';
import type { HifiFrameContext } from './hifi-hooks.ts';
import { DEPTH_COPY_FORMAT, setSceneDepthCopy } from './scene-depth.ts';

/** Right after the prepass (150) has written depth, before ambient occlusion (160). */
export const DEPTH_COPY_ORDER = PASS_ORDER.prepass + 5;

/** Bytes per row of a buffer copy must be a multiple of this (WebGPU). */
const ROW_ALIGN = 256;

/** `width * 4` rounded up to the copy row alignment. */
export function depthCopyBytesPerRow(width: number): number {
  const w = Math.max(1, Math.floor(width));
  return Math.ceil((w * 4) / ROW_ALIGN) * ROW_ALIGN;
}

interface DepthCopyPassOptions {
  /** Run on a full device too (tests compare the copy with the depth it came from). */
  readonly force?: boolean;
}

/** Copies scene depth into `r32float` once a frame on a compatibility device. */
export class DepthCopyPass implements RenderPass {
  readonly name = 'depth-copy';
  readonly order = DEPTH_COPY_ORDER;
  readonly #force: boolean;
  #active = false;
  #device: GPUDevice | null = null;
  #buffer: GPUBuffer | null = null;
  #texture: GPUTexture | null = null;
  #view: GPUTextureView | null = null;
  #forDepth: GPUTextureView | null = null;
  #width = 0;
  #height = 0;
  readonly #src: GPUTexelCopyTextureInfo = {
    texture: undefined as unknown as GPUTexture,
    aspect: 'depth-only',
  };
  readonly #buf: GPUTexelCopyBufferInfo = {
    buffer: undefined as unknown as GPUBuffer,
    bytesPerRow: ROW_ALIGN,
  };
  readonly #dst: GPUTexelCopyTextureInfo = { texture: undefined as unknown as GPUTexture };
  readonly #extent: GPUExtent3DDictStrict = { width: 1, height: 1, depthOrArrayLayers: 1 };

  constructor(opts: DepthCopyPassOptions = {}) {
    this.#force = opts.force ?? false;
  }

  /** True when the pass copies on this device. */
  get active(): boolean {
    return this.#active;
  }

  /** The copy's texture, once made (tests and harnesses). */
  get texture(): GPUTexture | null {
    return this.#texture;
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.#device = device;
    this.#active = this.#force || featureLevelOf(device) === 'compatibility';
  }

  setRing(_ring: RingSpec): void {}

  encode(baseCtx: FrameContext): void {
    if (!this.#active || !this.#device) return;
    const ctx = baseCtx as HifiFrameContext;
    const depth = ctx.targets?.sceneDepthTexture;
    if (!depth) return;
    const w = Math.floor(depth.width);
    const h = Math.floor(depth.height);
    if (!(w >= 1 && h >= 1)) return;
    if (!this.#texture || this.#width !== w || this.#height !== h) this.#allocate(w, h);
    if (this.#forDepth !== ctx.depthView && this.#view) {
      this.#forDepth = ctx.depthView;
      setSceneDepthCopy(ctx.depthView, this.#view);
    }
    const buffer = this.#buffer;
    const texture = this.#texture;
    if (!buffer || !texture) return;
    this.#extent.width = w;
    this.#extent.height = h;
    this.#src.texture = depth;
    this.#buf.buffer = buffer;
    this.#buf.bytesPerRow = depthCopyBytesPerRow(w);
    this.#dst.texture = texture;
    try {
      ctx.encoder.copyTextureToBuffer(this.#src, this.#buf, this.#extent);
      ctx.encoder.copyBufferToTexture(this.#buf, this.#dst, this.#extent);
    } finally {
      const none = undefined as unknown;
      this.#src.texture = none as GPUTexture;
      this.#buf.buffer = none as GPUBuffer;
      this.#dst.texture = none as GPUTexture;
    }
  }

  #allocate(w: number, h: number): void {
    const device = this.#device;
    if (!device) return;
    this.#release();
    this.#width = w;
    this.#height = h;
    this.#buffer = device.createBuffer({
      label: 'depth-copy staging',
      size: depthCopyBytesPerRow(w) * h,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.#texture = device.createTexture({
      label: 'depth-copy r32float',
      size: { width: w, height: h },
      format: DEPTH_COPY_FORMAT,
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    this.#view = this.#texture.createView({ label: 'depth-copy r32float' });
    this.#forDepth = null;
  }

  #release(): void {
    this.#buffer?.destroy();
    this.#texture?.destroy();
    this.#buffer = null;
    this.#texture = null;
    this.#view = null;
    this.#forDepth = null;
  }

  destroy(): void {
    this.#release();
    this.#device = null;
    this.#active = false;
  }
}
