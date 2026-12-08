// 6-level threshold-free, energy-conserving dual-filter bloom pyramid with level-0 Karis firefly
// suppression (docs/tasks/render-post.md). Upsamples back into the same pyramid with hardware
// constant-factor blending (`w = k / (k + 1)`) so memory bandwidth is halved and every octave
// contributes exactly 1 / BLOOM_LEVELS of the combined halo energy.
import bloomWgsl from './bloom.wgsl?raw';
import { luminanceRec709 } from './exposure.ts';

export const BLOOM_LEVELS = 6;
export const DEFAULT_FIREFLY_STRENGTH = 0.25;
export const DEFAULT_BLOOM_RADIUS = 1.0;
export const BLOOM_WGSL = bloomWgsl;

const BLOOM_FORMAT: GPUTextureFormat = 'rgba16float';
const BLOOM_PARAMS_BYTES = 16;
const MAX_FP16 = 65504;
const BASE_WEIGHTS = [4, 1, 1, 1, 1] as const;

export type RgbTuple = readonly [number, number, number];

export interface BloomMipSize {
  readonly width: number;
  readonly height: number;
}

/** Computes `levels` progressive half-resolution mip dimensions, each clamped to at least 1×1. */
export function computeBloomMips(
  width: number,
  height: number,
  levels: number = BLOOM_LEVELS,
): BloomMipSize[] {
  const out: BloomMipSize[] = [];
  let w = Math.max(1, width | 0);
  let h = Math.max(1, height | 0);
  for (let i = 0; i < levels; i++) {
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
    out.push({ width: w, height: h });
  }
  return out;
}

/**
 * Source blend weight `w` used when combining upsampled level `levelIndex + 1` into `levelIndex`
 * (`dst = mix(dst, src, w)`). Yields an exact uniform `1 / levels` weight for every mip level.
 */
export function bloomUpsampleWeight(levelIndex: number, levels: number = BLOOM_LEVELS): number {
  const combinedCount = levels - 1 - levelIndex;
  if (combinedCount <= 0) return 0;
  return combinedCount / (combinedCount + 1);
}

/** Evaluates the combined pyramid output for spatially uniform per-level luminances. */
export function simulateUniformBloomEnergy(levelLuminances: readonly number[]): number {
  const n = levelLuminances.length;
  if (n === 0) return 0;
  let acc = levelLuminances[n - 1] ?? 0;
  for (let i = n - 2; i >= 0; i--) {
    const w = bloomUpsampleWeight(i, n);
    acc = (levelLuminances[i] ?? 0) * (1 - w) + acc * w;
  }
  return acc;
}

function sanitizeChannel(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(v, MAX_FP16);
}

/** CPU mirror of level-0 `fsDown` Dual-Kawase downsample with Karis firefly weighting. */
export function karisDownsampleCpu(
  taps: readonly [RgbTuple, RgbTuple, RgbTuple, RgbTuple, RgbTuple],
  fireflyStrength: number = DEFAULT_FIREFLY_STRENGTH,
): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let wSum = 0;
  const k = Math.max(0, fireflyStrength);
  for (let i = 0; i < 5; i++) {
    const tap = taps[i] as RgbTuple;
    const sr = sanitizeChannel(tap[0]);
    const sg = sanitizeChannel(tap[1]);
    const sb = sanitizeChannel(tap[2]);
    const base = BASE_WEIGHTS[i] as number;
    const w = k > 0 ? base / (1 + luminanceRec709(sr, sg, sb) * k) : base;
    r += sr * w;
    g += sg * w;
    b += sb * w;
    wSum += w;
  }
  const invW = 1 / Math.max(wSum, 1e-6);
  return [r * invW, g * invW, b * invW];
}

interface MipSlot {
  readonly width: number;
  readonly height: number;
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  readonly downUniform: GPUBuffer;
  readonly downBindGroup: GPUBindGroup | null;
  readonly downPassDesc: GPURenderPassDescriptor;
  readonly upUniform: GPUBuffer | null;
  readonly upBindGroup: GPUBindGroup | null;
  readonly upPassDesc: GPURenderPassDescriptor | null;
  readonly upBlendColor: GPUColorDict;
}

/** Manages the 6-level HDR bloom textures, cached bind groups and render pass descriptors. */
export class BloomPyramid {
  readonly #device: GPUDevice;
  readonly #levels: number;
  readonly #layout: GPUBindGroupLayout;
  readonly #sampler: GPUSampler;
  readonly #downPipeline: GPURenderPipeline;
  readonly #upPipeline: GPURenderPipeline;
  readonly #scratch = new Float32Array(4);
  #slots: MipSlot[] = [];
  #sourceWidth = 0;
  #sourceHeight = 0;
  #boundSource: GPUTextureView | null = null;
  #level0DownBindGroup: GPUBindGroup | null = null;
  #lastFirefly = -1;
  #lastRadius = -1;

  constructor(device: GPUDevice, levels: number = BLOOM_LEVELS) {
    this.#device = device;
    this.#levels = levels;
    this.#sampler = device.createSampler({
      label: 'post.bloom.linear',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.#layout = device.createBindGroupLayout({
      label: 'post.bloom',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({
      label: 'post.bloom',
      bindGroupLayouts: [this.#layout],
    });
    const module = device.createShaderModule({ label: 'post.bloom', code: BLOOM_WGSL });
    this.#downPipeline = device.createRenderPipeline({
      label: 'post.bloom.down',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vsFull' },
      fragment: { module, entryPoint: 'fsDown', targets: [{ format: BLOOM_FORMAT }] },
      primitive: { topology: 'triangle-list' },
    });
    this.#upPipeline = device.createRenderPipeline({
      label: 'post.bloom.up',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vsFull' },
      fragment: {
        module,
        entryPoint: 'fsUp',
        targets: [
          {
            format: BLOOM_FORMAT,
            blend: {
              color: {
                operation: 'add',
                srcFactor: 'constant',
                dstFactor: 'one-minus-constant',
              },
              alpha: {
                operation: 'add',
                srcFactor: 'one',
                dstFactor: 'zero',
              },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
    });
  }

  get outputView(): GPUTextureView | null {
    return this.#slots[0]?.view ?? null;
  }

  get mipSizes(): readonly BloomMipSize[] {
    return this.#slots;
  }

  /** Reallocates the pyramid only when the source HDR resolution changes. */
  ensure(width: number, height: number): boolean {
    const w = Math.max(1, width | 0);
    const h = Math.max(1, height | 0);
    if (
      this.#slots.length === this.#levels &&
      this.#sourceWidth === w &&
      this.#sourceHeight === h
    ) {
      return false;
    }
    this.#releaseSlots();
    this.#sourceWidth = w;
    this.#sourceHeight = h;

    const sizes = computeBloomMips(w, h, this.#levels);
    const textures: GPUTexture[] = [];
    const views: GPUTextureView[] = [];
    for (let i = 0; i < sizes.length; i++) {
      const sz = sizes[i] as BloomMipSize;
      const tex = this.#device.createTexture({
        label: `post.bloom.mip${i}`,
        size: { width: sz.width, height: sz.height },
        format: BLOOM_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      textures.push(tex);
      views.push(tex.createView());
    }

    const slots: MipSlot[] = [];
    for (let i = 0; i < sizes.length; i++) {
      const sz = sizes[i] as BloomMipSize;
      const view = views[i] as GPUTextureView;
      const downUniform = this.#device.createBuffer({
        label: `post.bloom.down.u${i}`,
        size: BLOOM_PARAMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const downBindGroup =
        i === 0
          ? null
          : this.#device.createBindGroup({
              label: `post.bloom.down.bg${i}`,
              layout: this.#layout,
              entries: [
                { binding: 0, resource: views[i - 1] as GPUTextureView },
                { binding: 1, resource: this.#sampler },
                { binding: 2, resource: { buffer: downUniform } },
              ],
            });
      const downPassDesc: GPURenderPassDescriptor = {
        label: `post.bloom.down.${i}`,
        colorAttachments: [
          {
            view,
            loadOp: 'clear',
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            storeOp: 'store',
          },
        ],
      };

      const hasUp = i < sizes.length - 1;
      const upUniform = hasUp
        ? this.#device.createBuffer({
            label: `post.bloom.up.u${i}`,
            size: BLOOM_PARAMS_BYTES,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
          })
        : null;
      const upBindGroup =
        hasUp && upUniform
          ? this.#device.createBindGroup({
              label: `post.bloom.up.bg${i}`,
              layout: this.#layout,
              entries: [
                { binding: 0, resource: views[i + 1] as GPUTextureView },
                { binding: 1, resource: this.#sampler },
                { binding: 2, resource: { buffer: upUniform } },
              ],
            })
          : null;
      const upPassDesc: GPURenderPassDescriptor | null = hasUp
        ? {
            label: `post.bloom.up.${i}`,
            colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }],
          }
        : null;
      const weight = bloomUpsampleWeight(i, sizes.length);
      slots.push({
        width: sz.width,
        height: sz.height,
        texture: textures[i] as GPUTexture,
        view,
        downUniform,
        downBindGroup,
        downPassDesc,
        upUniform,
        upBindGroup,
        upPassDesc,
        upBlendColor: { r: weight, g: weight, b: weight, a: 1 },
      });
    }
    this.#slots = slots;
    this.#lastFirefly = -1;
    this.#lastRadius = -1;
    return true;
  }

  #uploadStepUniforms(fireflyStrength: number, radius: number): void {
    if (this.#lastFirefly === fireflyStrength && this.#lastRadius === radius) return;
    this.#lastFirefly = fireflyStrength;
    this.#lastRadius = radius;
    const s = this.#scratch;
    for (let i = 0; i < this.#slots.length; i++) {
      const slot = this.#slots[i] as MipSlot;
      const srcW = i === 0 ? this.#sourceWidth : (this.#slots[i - 1] as MipSlot).width;
      const srcH = i === 0 ? this.#sourceHeight : (this.#slots[i - 1] as MipSlot).height;
      s[0] = 1 / srcW;
      s[1] = 1 / srcH;
      s[2] = i === 0 ? fireflyStrength : 0;
      s[3] = i === 0 ? 1 : 0;
      this.#device.queue.writeBuffer(
        slot.downUniform,
        0,
        s.buffer,
        s.byteOffset,
        BLOOM_PARAMS_BYTES,
      );

      if (slot.upUniform) {
        const coarse = this.#slots[i + 1] as MipSlot;
        s[0] = (0.5 / coarse.width) * radius;
        s[1] = (0.5 / coarse.height) * radius;
        s[2] = 0;
        s[3] = 0;
        this.#device.queue.writeBuffer(
          slot.upUniform,
          0,
          s.buffer,
          s.byteOffset,
          BLOOM_PARAMS_BYTES,
        );
      }
    }
  }

  /** Encodes downsample + energy-conserving upsample and returns mip 0's `GPUTextureView`. */
  encode(
    encoder: GPUCommandEncoder,
    sourceView: GPUTextureView,
    width: number,
    height: number,
    fireflyStrength: number = DEFAULT_FIREFLY_STRENGTH,
    radius: number = DEFAULT_BLOOM_RADIUS,
  ): GPUTextureView {
    this.ensure(width, height);
    this.#uploadStepUniforms(Math.max(0, fireflyStrength), Math.max(0.25, radius));
    const level0 = this.#slots[0] as MipSlot;
    if (this.#boundSource !== sourceView || !this.#level0DownBindGroup) {
      this.#level0DownBindGroup = this.#device.createBindGroup({
        label: 'post.bloom.down.bg0',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: sourceView },
          { binding: 1, resource: this.#sampler },
          { binding: 2, resource: { buffer: level0.downUniform } },
        ],
      });
      this.#boundSource = sourceView;
    }

    for (let i = 0; i < this.#slots.length; i++) {
      const slot = this.#slots[i] as MipSlot;
      const bg = i === 0 ? this.#level0DownBindGroup : slot.downBindGroup;
      const pass = encoder.beginRenderPass(slot.downPassDesc);
      pass.setPipeline(this.#downPipeline);
      pass.setBindGroup(0, bg);
      pass.draw(3);
      pass.end();
    }

    for (let i = this.#slots.length - 2; i >= 0; i--) {
      const slot = this.#slots[i] as MipSlot;
      const pass = encoder.beginRenderPass(slot.upPassDesc as GPURenderPassDescriptor);
      pass.setPipeline(this.#upPipeline);
      pass.setBlendConstant(slot.upBlendColor);
      pass.setBindGroup(0, slot.upBindGroup);
      pass.draw(3);
      pass.end();
    }

    return level0.view;
  }

  #releaseSlots(): void {
    for (const slot of this.#slots) {
      slot.texture.destroy();
      slot.downUniform.destroy();
      slot.upUniform?.destroy();
    }
    this.#slots = [];
    this.#boundSource = null;
    this.#level0DownBindGroup = null;
  }

  destroy(): void {
    this.#releaseSlots();
  }
}
