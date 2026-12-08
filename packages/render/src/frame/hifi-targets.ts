// Shared M1.5 render target allocator matching @arcward/core's RENDER_TARGETS table
// (docs/design/34-rendering-pipeline.md, "Targets"). Every target is created once at its
// declared format and resized only when its own extent changes:
// - Targets with tier scale 0 (e.g. `ambient` on `laptop`) are destroyed and omitted from `views`.
// - `history` (count 2, basis `output`) survives internal-resolution and quality changes untouched
//   and is never cleared by the frame loop; `swapHistory()` flips read (`views.history`) and write
//   (`historyWrite`) slots after each frame that resolves into it.
import {
  type QualityLevel,
  RENDER_TARGET_NAMES,
  RENDER_TARGETS,
  type RenderTargetName,
  type RenderTargetSpec,
  renderTargetExtent,
} from '@arcward/core';
import type { HifiFrameTargets } from './hifi-hooks.ts';
import { SCENE_DEPTH_FORMAT } from './targets.ts';

interface SingleSlot {
  width: number;
  height: number;
  texture: GPUTexture | null;
  view: GPUTextureView | null;
}

interface DoubleSlot {
  width: number;
  height: number;
  textures: [GPUTexture | null, GPUTexture | null];
  views: [GPUTextureView | null, GPUTextureView | null];
  readIndex: 0 | 1;
}

/** Bytes per texel for each GPUTextureFormat declared in RENDER_TARGETS and SceneTargets. */
export function formatBytesPerPixel(format: GPUTextureFormat): number {
  switch (format) {
    case 'r8unorm':
    case 'r8snorm':
    case 'r8uint':
    case 'r8sint':
      return 1;
    case 'r16float':
    case 'rg8unorm':
      return 2;
    case 'rgba8unorm':
    case 'rgba8unorm-srgb':
    case 'bgra8unorm':
    case 'bgra8unorm-srgb':
    case 'rg16float':
    case 'r32float':
    case 'depth32float':
      return 4;
    case 'rgba16float':
      return 8;
    case 'rgba32float':
      return 16;
    default:
      return 4;
  }
}

// Standard WebGPU GPUTextureUsage bit values (mirrored numerically so pure-Node tests do not
// require a browser global `GPUTextureUsage` object).
const TEX_COPY_SRC = 0x01;
const TEX_COPY_DST = 0x02;
const TEX_TEXTURE_BINDING = 0x04;
const TEX_STORAGE_BINDING = 0x08;
const TEX_RENDER_ATTACHMENT = 0x10;

/** Baseline WebGPU usages valid for the target's declared format and pipeline role. */
export function targetUsageForSpec(spec: RenderTargetSpec): GPUTextureUsageFlags {
  const base = TEX_RENDER_ATTACHMENT | TEX_TEXTURE_BINDING | TEX_COPY_SRC | TEX_COPY_DST;
  // `rg16float` and `r8unorm` do not allow STORAGE_BINDING in baseline WebGPU.
  if (spec.format === 'rgba16float' || spec.format === 'rgba8unorm') {
    return base | TEX_STORAGE_BINDING;
  }
  return base;
}

export interface TargetMemoryBreakdown {
  readonly byTarget: Readonly<Record<RenderTargetName, number>>;
  /** Sum of all allocated RENDER_TARGETS entries (excluding M1 scene color/depth and optional depthCopy). */
  readonly totalBytes: number;
  readonly depthCopyBytes: number;
}

/** Computes theoretical GPU byte footprint of RENDER_TARGETS for the given tier and dimensions. */
export function computeRenderTargetsBytes(
  quality: QualityLevel,
  internalWidth: number,
  internalHeight: number,
  outputWidth: number,
  outputHeight: number,
): Record<RenderTargetName, number> {
  const out = {} as Record<RenderTargetName, number>;
  for (let i = 0; i < RENDER_TARGET_NAMES.length; i++) {
    const name = RENDER_TARGET_NAMES[i] as RenderTargetName;
    const spec = RENDER_TARGETS[name];
    const scale = spec.scale[quality];
    if (scale <= 0) {
      out[name] = 0;
      continue;
    }
    const bw = spec.basis === 'output' ? outputWidth : internalWidth;
    const bh = spec.basis === 'output' ? outputHeight : internalHeight;
    const w = renderTargetExtent(bw, scale);
    const h = renderTargetExtent(bh, scale);
    out[name] = w * h * formatBytesPerPixel(spec.format) * spec.count;
  }
  return out;
}

/** Minimal device surface needed by `HifiTargets` (allows pure-Node allocation tests). */
export interface TextureCreator {
  createTexture(descriptor: GPUTextureDescriptor): GPUTexture;
}

export class HifiTargets {
  readonly frame: HifiFrameTargets;
  readonly #singles: Partial<Record<RenderTargetName, SingleSlot>> = {};
  readonly #doubles: Partial<Record<RenderTargetName, DoubleSlot>> = {};
  readonly #depthCopy: SingleSlot = { width: 0, height: 0, texture: null, view: null };
  readonly #extents: Partial<Record<RenderTargetName, { width: number; height: number }>> = {};
  #depthCopyRequested = false;

  constructor() {
    for (const name of RENDER_TARGET_NAMES) {
      const spec = RENDER_TARGETS[name];
      if (spec.count === 2) {
        this.#doubles[name] = {
          width: 0,
          height: 0,
          textures: [null, null],
          views: [null, null],
          readIndex: 0,
        };
      } else {
        this.#singles[name] = { width: 0, height: 0, texture: null, view: null };
      }
      this.#extents[name] = { width: 0, height: 0 };
    }
    this.frame = {
      views: {},
      textures: {},
      historyWrite: undefined,
      historyWriteTexture: undefined,
      sceneColorTexture: undefined,
      sceneDepthTexture: undefined,
      depthCopy: undefined,
      depthCopyTexture: undefined,
      internalWidth: 0,
      internalHeight: 0,
      outputWidth: 0,
      outputHeight: 0,
      requestDepthCopy: () => {
        this.#depthCopyRequested = true;
      },
    };
  }

  get depthCopyRequested(): boolean {
    return this.#depthCopyRequested;
  }

  /**
   * Ensures every target in `RENDER_TARGETS` matches `(quality, internal, output)`.
   * Returns the number of textures newly allocated (0 in steady state, zero heap allocation).
   */
  ensure(
    device: TextureCreator,
    quality: QualityLevel,
    internalWidth: number,
    internalHeight: number,
    outputWidth: number,
    outputHeight: number,
  ): number {
    let created = 0;
    const views = this.frame.views;
    const textures = this.frame.textures;
    for (let i = 0; i < RENDER_TARGET_NAMES.length; i++) {
      const name = RENDER_TARGET_NAMES[i] as RenderTargetName;
      const spec = RENDER_TARGETS[name];
      const scale = spec.scale[quality];
      const ext = this.#extents[name] as { width: number; height: number };
      if (scale <= 0) {
        if (spec.count === 2) {
          const slot = this.#doubles[name] as DoubleSlot;
          if (slot.textures[0] || slot.textures[1]) {
            slot.textures[0]?.destroy();
            slot.textures[1]?.destroy();
            slot.textures[0] = null;
            slot.textures[1] = null;
            slot.views[0] = null;
            slot.views[1] = null;
            slot.width = 0;
            slot.height = 0;
            delete views[name];
            delete textures[name];
            if (name === 'history') {
              this.frame.historyWrite = undefined;
              this.frame.historyWriteTexture = undefined;
            }
          }
        } else {
          const slot = this.#singles[name] as SingleSlot;
          if (slot.texture) {
            slot.texture.destroy();
            slot.texture = null;
            slot.view = null;
            slot.width = 0;
            slot.height = 0;
            delete views[name];
            delete textures[name];
          }
        }
        ext.width = 0;
        ext.height = 0;
        continue;
      }

      const bw = spec.basis === 'output' ? outputWidth : internalWidth;
      const bh = spec.basis === 'output' ? outputHeight : internalHeight;
      const w = renderTargetExtent(bw, scale);
      const h = renderTargetExtent(bh, scale);
      ext.width = w;
      ext.height = h;

      if (spec.count === 2) {
        const slot = this.#doubles[name] as DoubleSlot;
        if (!slot.textures[0] || !slot.textures[1] || slot.width !== w || slot.height !== h) {
          slot.textures[0]?.destroy();
          slot.textures[1]?.destroy();
          const usage = targetUsageForSpec(spec);
          slot.textures[0] = device.createTexture({
            label: `hifi.${name}.0`,
            size: { width: w, height: h },
            format: spec.format,
            usage,
          });
          slot.textures[1] = device.createTexture({
            label: `hifi.${name}.1`,
            size: { width: w, height: h },
            format: spec.format,
            usage,
          });
          slot.views[0] = slot.textures[0].createView({ label: `hifi.${name}.0` });
          slot.views[1] = slot.textures[1].createView({ label: `hifi.${name}.1` });
          slot.width = w;
          slot.height = h;
          slot.readIndex = 0;
          created += 2;
        }
        this.#syncDouble(name, slot);
      } else {
        const slot = this.#singles[name] as SingleSlot;
        if (!slot.texture || slot.width !== w || slot.height !== h) {
          slot.texture?.destroy();
          slot.texture = device.createTexture({
            label: `hifi.${name}`,
            size: { width: w, height: h },
            format: spec.format,
            usage: targetUsageForSpec(spec),
          });
          slot.view = slot.texture.createView({ label: `hifi.${name}` });
          slot.width = w;
          slot.height = h;
          created += 1;
        }
        views[name] = slot.view as GPUTextureView;
        textures[name] = slot.texture;
      }
    }

    const iw = Number.isFinite(internalWidth) && internalWidth >= 1 ? Math.floor(internalWidth) : 1;
    const ih =
      Number.isFinite(internalHeight) && internalHeight >= 1 ? Math.floor(internalHeight) : 1;
    const ow = Number.isFinite(outputWidth) && outputWidth >= 1 ? Math.floor(outputWidth) : 1;
    const oh = Number.isFinite(outputHeight) && outputHeight >= 1 ? Math.floor(outputHeight) : 1;

    if (this.#depthCopyRequested) {
      const ds = this.#depthCopy;
      if (!ds.texture || ds.width !== iw || ds.height !== ih) {
        ds.texture?.destroy();
        ds.texture = device.createTexture({
          label: 'hifi.depthCopy',
          size: { width: iw, height: ih },
          format: SCENE_DEPTH_FORMAT,
          usage: TEX_TEXTURE_BINDING | TEX_COPY_DST,
        });
        ds.view = ds.texture.createView({ label: 'hifi.depthCopy' });
        ds.width = iw;
        ds.height = ih;
        created += 1;
      }
      this.frame.depthCopy = ds.view as GPUTextureView;
      this.frame.depthCopyTexture = ds.texture;
    }

    this.frame.internalWidth = iw;
    this.frame.internalHeight = ih;
    this.frame.outputWidth = ow;
    this.frame.outputHeight = oh;
    return created;
  }

  /** Swaps read (`views.history`) and write (`historyWrite`) slots with zero allocation. */
  swapHistory(): void {
    const slot = this.#doubles.history;
    if (!slot?.textures[0] || !slot.textures[1]) return;
    slot.readIndex = slot.readIndex === 0 ? 1 : 0;
    this.#syncDouble('history', slot);
  }

  /** Returns the current allocated pixel dimensions for `name` (`0x0` when omitted on this tier). */
  extentOf(name: RenderTargetName): Readonly<{ width: number; height: number }> {
    return this.#extents[name] as { width: number; height: number };
  }

  /** Computes the allocated byte breakdown for diagnostics, HUDs and GPU checks. */
  memoryBreakdown(): TargetMemoryBreakdown {
    const byTarget = {} as Record<RenderTargetName, number>;
    let totalBytes = 0;
    for (const name of RENDER_TARGET_NAMES) {
      const spec = RENDER_TARGETS[name];
      const ext = this.#extents[name] as { width: number; height: number };
      const bytes =
        ext.width > 0 && ext.height > 0
          ? ext.width * ext.height * formatBytesPerPixel(spec.format) * spec.count
          : 0;
      byTarget[name] = bytes;
      totalBytes += bytes;
    }
    const ds = this.#depthCopy;
    const depthCopyBytes = ds.texture
      ? ds.width * ds.height * formatBytesPerPixel(SCENE_DEPTH_FORMAT)
      : 0;
    return { byTarget, totalBytes, depthCopyBytes };
  }

  /** Destroys all owned GPU textures and clears cached views. */
  destroy(): void {
    for (const name of RENDER_TARGET_NAMES) {
      const single = this.#singles[name];
      if (single) {
        single.texture?.destroy();
        single.texture = null;
        single.view = null;
        single.width = 0;
        single.height = 0;
      }
      const dbl = this.#doubles[name];
      if (dbl) {
        dbl.textures[0]?.destroy();
        dbl.textures[1]?.destroy();
        dbl.textures[0] = null;
        dbl.textures[1] = null;
        dbl.views[0] = null;
        dbl.views[1] = null;
        dbl.width = 0;
        dbl.height = 0;
        dbl.readIndex = 0;
      }
      const ext = this.#extents[name] as { width: number; height: number };
      ext.width = 0;
      ext.height = 0;
      delete this.frame.views[name];
      delete this.frame.textures[name];
    }
    this.#depthCopy.texture?.destroy();
    this.#depthCopy.texture = null;
    this.#depthCopy.view = null;
    this.#depthCopy.width = 0;
    this.#depthCopy.height = 0;
    this.frame.historyWrite = undefined;
    this.frame.historyWriteTexture = undefined;
    this.frame.sceneColorTexture = undefined;
    this.frame.sceneDepthTexture = undefined;
    this.frame.depthCopy = undefined;
    this.frame.depthCopyTexture = undefined;
    this.frame.internalWidth = 0;
    this.frame.internalHeight = 0;
    this.frame.outputWidth = 0;
    this.frame.outputHeight = 0;
  }

  #syncDouble(name: RenderTargetName, slot: DoubleSlot): void {
    const r = slot.readIndex;
    const w: 0 | 1 = r === 0 ? 1 : 0;
    this.frame.views[name] = slot.views[r] as GPUTextureView;
    this.frame.textures[name] = slot.textures[r] as GPUTexture;
    if (name === 'history') {
      this.frame.historyWrite = slot.views[w] as GPUTextureView;
      this.frame.historyWriteTexture = slot.textures[w] as GPUTexture;
    }
  }
}
