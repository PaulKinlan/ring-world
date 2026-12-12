// The hull walk view (`?flags=hull-walk`, idea G10, design 60, task `render-hull`, #4953).
// Outside the ring the pass draws the whole picture in one fullscreen triangle: the outer hull
// deck, the rim walls, the lit far side of the ring past the band's edges, the star and the stars.
// Inside (no view set) it does nothing at all: no draw, no upload. It holds no textures, only one
// uniform buffer, so going out and back in leaves nothing stale; every change of side resets the
// temporal history of every pass that keeps one (through `HullFrameGate`).
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import hullWgsl from './hull.wgsl?raw';
import { isValidHullSurfacePatch, packHullPatchTexelsInto } from './patch.ts';
import { HullFrameGate } from './policy.ts';
import { buildHullUniformsInto } from './scene.ts';
import {
  HULL_PASS_ORDER,
  HULL_UNIFORM_BYTES,
  HULL_UNIFORM_FLOATS,
  HULL_WALK_FLAG,
  type HullPassStats,
  type HullSurfacePatch,
  type HullView,
} from './types.ts';

export const flag = HULL_WALK_FLAG;

/** The hull shader, exported for tests and inspection. */
export const HULL_SHADER_WGSL: string = hullWgsl;

// Numeric WebGPU flags, so Node tests need no WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_TEX_USAGE_COPY_DST = 0x02;
const GPU_TEX_USAGE_TEXTURE_BINDING = 0x04;

/** Depth attached by a coalescing host is ignored: the outside view replaces every pixel. */
const DEPTH_IGNORED: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'always',
};

const NO_PASSES: readonly RenderPass[] = [];

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // The device may already be lost.
  }
}

export class HullPass implements RenderPass {
  readonly name = 'hull';
  readonly order = HULL_PASS_ORDER;

  readonly stats: HullPassStats = {
    lastActive: false,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastUploadedBytes: 0,
    lastPatchActive: false,
    lastPatchUploadedBytes: 0,
    transitions: 0,
  };

  /** Decides which passes run outside; side changes reset every pass's temporal history. */
  readonly gate = new HullFrameGate();

  #initToken = 0;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #pipelineDepth: GPURenderPipeline | null = null;
  #bindGroupLayout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #patchFallbackTex: GPUTexture | null = null;
  #patchFallbackView: GPUTextureView | null = null;
  #patchTex: GPUTexture | null = null;
  #patchTexSize = 0;
  #patchRgba: Uint8Array<ArrayBuffer> | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #view: HullView | null = null;
  #patch: HullSurfacePatch | null = null;
  #patchRevision = Number.NaN;
  #patchDirty = false;

  readonly #uniforms = new Float32Array(HULL_UNIFORM_FLOATS);
  readonly #uniformsU32 = new Uint32Array(this.#uniforms.buffer);
  readonly #lastUploaded = new Uint32Array(HULL_UNIFORM_FLOATS);
  #hasUploaded = false;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'hull',
    colorAttachments: [this.#colorAttachment],
  };

  /** True while a drawable outside view is set. */
  get outside(): boolean {
    return Boolean(this.#view?.active);
  }

  /**
   * Sets the outside view, or clears it with null when the player goes back in. The same view
   * object may be mutated and passed again each frame.
   */
  setHullView(view: HullView | null): void {
    const wasOutside = this.outside;
    this.#view = view?.active ? view : null;
    if (this.outside !== wasOutside) {
      this.stats.transitions++;
      // Nothing uploaded on one visit outside is trusted on the next.
      this.#hasUploaded = false;
    }
  }

  /**
   * Sets a caller-supplied N×N near-field `hullSurfaceInto` deck patch, or clears it with `null`
   * to draw purely procedurally (#5175). Uploads lazily on the next active outside frame; clearing
   * frees any allocated patch texture immediately.
   */
  setHullPatch(patch: HullSurfacePatch | null): void {
    if (!isValidHullSurfacePatch(patch)) {
      const had = this.#patch !== null || this.#patchTex !== null;
      this.#patch = null;
      this.#patchRevision = Number.NaN;
      this.#patchDirty = false;
      if (this.#patchTex) {
        safeDestroy(this.#patchTex);
        this.#patchTex = null;
        this.#patchTexSize = 0;
        this.#rebuildBindGroup(this.#patchFallbackView);
      }
      if (had) this.#hasUploaded = false;
      return;
    }
    const rev = typeof patch.revision === 'number' ? patch.revision : Number.NaN;
    const unchanged =
      patch === this.#patch &&
      Number.isFinite(rev) &&
      Number.isFinite(this.#patchRevision) &&
      rev === this.#patchRevision;
    this.#patch = patch;
    this.#patchRevision = rev;
    if (!unchanged) {
      this.#patchDirty = true;
      this.#hasUploaded = false;
    }
  }

  #rebuildBindGroup(patchView: GPUTextureView | null): void {
    const device = this.#device;
    const layout = this.#bindGroupLayout;
    const uniformBuffer = this.#uniformBuffer;
    if (!device || !layout || !uniformBuffer || !patchView) return;
    this.#bindGroup = device.createBindGroup({
      label: 'hull',
      layout,
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: patchView },
      ],
    });
  }

  #syncPatchTexture(device: GPUDevice): HullSurfacePatch | null {
    const patch = this.#patch;
    if (!patch) return null;
    if (!this.#patchDirty && this.#patchTex && this.#patchTexSize === patch.size) {
      return patch;
    }
    if (
      typeof device.createTexture !== 'function' ||
      typeof device.queue?.writeTexture !== 'function'
    ) {
      return null;
    }
    const size = patch.size;
    const byteCount = size * size * 4;
    if (!this.#patchRgba || this.#patchRgba.byteLength < byteCount) {
      this.#patchRgba = new Uint8Array(new ArrayBuffer(byteCount));
    }
    if (!packHullPatchTexelsInto(patch, this.#patchRgba)) return null;

    if (!this.#patchTex || this.#patchTexSize !== size) {
      safeDestroy(this.#patchTex);
      const tex = device.createTexture({
        label: 'hull-patch',
        size: { width: size, height: size, depthOrArrayLayers: 1 },
        format: 'rgba8unorm',
        usage: GPU_TEX_USAGE_TEXTURE_BINDING | GPU_TEX_USAGE_COPY_DST,
      });
      this.#patchTex = tex;
      this.#patchTexSize = size;
      this.#rebuildBindGroup(tex.createView());
    }

    device.queue.writeTexture(
      { texture: this.#patchTex },
      this.#patchRgba,
      { offset: 0, bytesPerRow: size * 4, rowsPerImage: size },
      { width: size, height: size, depthOrArrayLayers: 1 },
    );
    this.#patchDirty = false;
    this.stats.lastPatchUploadedBytes = byteCount;
    return patch;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    let uniformBuffer: GPUBuffer | null = null;
    let fallbackTex: GPUTexture | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'hull',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'float' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'hull',
        bindGroupLayouts: [layout],
      });
      const module = device.createShaderModule({ label: 'hull', code: HULL_SHADER_WGSL });
      const desc: GPURenderPipelineDescriptor = {
        label: 'hull',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
      const depthDesc: GPURenderPipelineDescriptor = {
        ...desc,
        label: 'hull (depth attached)',
        depthStencil: DEPTH_IGNORED,
      };
      const [pipeline, pipelineDepth] =
        typeof device.createRenderPipelineAsync === 'function'
          ? await Promise.all([
              device.createRenderPipelineAsync(desc),
              device.createRenderPipelineAsync(depthDesc),
            ])
          : [device.createRenderPipeline(desc), device.createRenderPipeline(depthDesc)];
      if (this.#initToken !== token) return;

      uniformBuffer = device.createBuffer({
        label: 'hull-uniforms',
        size: HULL_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      fallbackTex = device.createTexture({
        label: 'hull-patch-fallback',
        size: { width: 1, height: 1, depthOrArrayLayers: 1 },
        format: 'rgba8unorm',
        usage: GPU_TEX_USAGE_TEXTURE_BINDING | GPU_TEX_USAGE_COPY_DST,
      });
      const fallbackView = fallbackTex.createView();
      const bindGroup = device.createBindGroup({
        label: 'hull',
        layout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: fallbackView },
        ],
      });
      if (this.#initToken !== token) {
        safeDestroy(uniformBuffer);
        safeDestroy(fallbackTex);
        return;
      }
      this.#device = device;
      this.#pipeline = pipeline;
      this.#pipelineDepth = pipelineDepth;
      this.#bindGroupLayout = layout;
      this.#uniformBuffer = uniformBuffer;
      this.#patchFallbackTex = fallbackTex;
      this.#patchFallbackView = fallbackView;
      this.#bindGroup = bindGroup;
      this.#hasUploaded = false;
      this.#patchDirty = this.#patch !== null;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(fallbackTex);
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (ring !== this.#ring) this.#hasUploaded = false;
    this.#ring = ring;
  }

  /** Temporal history reset (teleport, ring change): the next outside frame re-uploads. */
  resetHistory(): void {
    this.#hasUploaded = false;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastActive = false;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastUploadedBytes = 0;
    this.stats.lastPatchActive = false;
    this.stats.lastPatchUploadedBytes = 0;

    const hifi = ctx as HifiFrameContext;
    // Keep the gate on the same side as the view, so leaving or entering resets history once.
    if (this.gate.setOutside(this.outside, hifi?.passes ?? NO_PASSES)) {
      this.#hasUploaded = false;
    }

    const view = this.#view;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const pipelineDepth = this.#pipelineDepth;
    const uniformBuffer = this.#uniformBuffer;
    const ring = ctx?.ring ?? this.#ring;
    if (
      !view ||
      !device ||
      !pipeline ||
      !pipelineDepth ||
      !uniformBuffer ||
      !this.#bindGroup ||
      !ring
    ) {
      return;
    }
    const width = Math.floor(hifi.targets?.internalWidth ?? ctx.width);
    const height = Math.floor(hifi.targets?.internalHeight ?? ctx.height);
    if (!(width >= 1) || !(height >= 1)) return;

    const shared = hifi.sharedColorPass?.encoder ? hifi.sharedColorPass : undefined;
    if (
      !shared &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      return;
    }

    const activePatch = this.#syncPatchTexture(device);
    const bindGroup = this.#bindGroup;
    if (!bindGroup) return;

    const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    if (!buildHullUniformsInto(ring, view, width, height, timeS, this.#uniforms, activePatch)) {
      return;
    }
    this.stats.lastPatchActive = activePatch !== null;

    let dirty = !this.#hasUploaded;
    if (!dirty) {
      for (let i = 0; i < HULL_UNIFORM_FLOATS; i++) {
        if (this.#uniformsU32[i] !== this.#lastUploaded[i]) {
          dirty = true;
          break;
        }
      }
    }
    if (dirty) {
      device.queue.writeBuffer(
        uniformBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        HULL_UNIFORM_BYTES,
      );
      this.#lastUploaded.set(this.#uniformsU32);
      this.#hasUploaded = true;
      this.stats.lastUploadedBytes = HULL_UNIFORM_BYTES;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      if (shared) {
        rp = shared.encoder;
        this.stats.lastCoalesced = true;
        applySharedColorViewport(rp, width, height, ctx.width, ctx.height);
      } else {
        this.#colorAttachment.view = ctx.colorView;
        rp = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(rp, width, height, ctx.width, ctx.height);
      }
      rp.setPipeline(shared?.hasDepth ? pipelineDepth : pipeline);
      rp.setBindGroup(0, bindGroup);
      rp.draw(3);
      this.stats.lastDrawCalls = 1;
      this.stats.lastActive = true;
    } finally {
      if (!shared) {
        try {
          rp?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }
  }

  destroy(): void {
    this.#initToken++;
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#patchFallbackTex);
    safeDestroy(this.#patchTex);
    this.#uniformBuffer = null;
    this.#patchFallbackTex = null;
    this.#patchFallbackView = null;
    this.#patchTex = null;
    this.#patchTexSize = 0;
    this.#bindGroupLayout = null;
    this.#bindGroup = null;
    this.#pipeline = null;
    this.#pipelineDepth = null;
    this.#device = null;
    this.#hasUploaded = false;
    this.#patchDirty = this.#patch !== null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.stats.lastActive = false;
    this.stats.lastDrawCalls = 0;
    this.stats.lastUploadedBytes = 0;
    this.stats.lastPatchActive = false;
    this.stats.lastPatchUploadedBytes = 0;
  }
}

const createHullPass: RenderPassFactory = () => new HullPass();
export default createHullPass;
