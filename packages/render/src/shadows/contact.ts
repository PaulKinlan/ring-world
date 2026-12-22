// Screen-space contact shadows in compute (hero tier only, `QUALITY_TIERS[level].contactShadows`).
// Marches a short distance towards the star over reversed-Z depth to darken contact points
// under grass, pebbles, and small rocks that fall below shadow-cascade texel resolution.
//
// Intended to run after the depth prepass (`PASS_ORDER.prepass`) and before the lit passes
// (`200/220/240`), binding the resulting `rgba8unorm` texture into `ShadowResources.setContactShadow(...)`.

import { FRAME_UNIFORMS_WGSL, QUALITY_LEVEL_OF, QUALITY_TIERS, type Quality } from '@arcward/core';
import { featureLevelOf } from '../device/device.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
import { DEPTH_RECONSTRUCT_WGSL } from '../wgsl/depth.ts';
import contactBodyWgsl from './contact.wgsl?raw';
import { CONTACT_FADE_END_M, CONTACT_FADE_START_M, CONTACT_SHADOW_FORMAT } from './contact-math.ts';
import type { ShadowResources } from './resources.ts';

/** Builds the ContactShadowPass compute WGSL, enabling `shader-f16` attenuation when supported. */
export function buildContactShaderWgsl(useShaderF16 = false): string {
  const body = useShaderF16
    ? contactBodyWgsl
        .replace('alias hf = f32;', 'alias hf = f16;')
        .replace('alias hvec2 = vec2<f32>;', 'alias hvec2 = vec2<f16>;')
    : contactBodyWgsl;
  return `${useShaderF16 ? 'enable f16;\n' : ''}${FRAME_UNIFORMS_WGSL}\n${DEPTH_RECONSTRUCT_WGSL}\n${body}`;
}

/** Standard `f32` contact shadow compute WGSL. */
export const CONTACT_SHADER_WGSL = buildContactShaderWgsl(false);

/** `shader-f16` attenuation contact shadow compute WGSL. */
export const CONTACT_SHADER_F16_WGSL = buildContactShaderWgsl(true);

export interface ContactShadowPassOptions {
  /** Freezes temporal IGN jitter across frames (`prefers-reduced-motion`). */
  readonly reducedMotion?: boolean;
}

const STAGE_COMPUTE = 0x4;
const TEX_BINDING_COPY_DST = 0x04 | 0x02;
const TEX_STORAGE_BINDING_COPY_SRC = 0x08 | 0x04 | 0x01;

const SPEC_SLOTS = 8;

export class ContactShadowPass {
  readonly #device: GPUDevice;
  readonly #layout: GPUBindGroupLayout;
  readonly #pipeLayout: GPUPipelineLayout;
  readonly #module: GPUShaderModule;
  readonly #pipeline: GPUComputePipeline;
  #reducedPipeline: GPUComputePipeline | null = null;
  readonly #specPipes: Array<GPUComputePipeline | null> = Array.from(
    { length: SPEC_SLOTS },
    () => null,
  );
  readonly #specPending: Array<boolean> = Array.from({ length: SPEC_SLOTS }, () => false);
  readonly #specPromises: Array<Promise<void> | null> = Array.from(
    { length: SPEC_SLOTS },
    () => null,
  );
  readonly #fallbackNr: GPUTexture;
  readonly #fallbackNrView: GPUTextureView;
  readonly #passDesc: GPUComputePassDescriptor = { label: 'contact shadows' };
  #usingF16 = false;
  #reducedMotion = false;
  #tex: GPUTexture | null = null;
  #view: GPUTextureView | null = null;
  #width = 0;
  #height = 0;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrame: GPUBuffer | null = null;
  #boundDepth: GPUTextureView | null = null;
  #boundNr: GPUTextureView | null = null;
  // Two-slot deferred retirement queue matching CloudShadowMap (#1190): any pass running
  // earlier in the same CommandEncoder (e.g. PrepassPass at order 150) may still bind the
  // previous frame's ShadowResources.bindGroup referencing the replaced contact-shadow texture.
  #retirePrev: GPUTexture[] = [];
  #retireNow: GPUTexture[] = [];
  #destroyed = false;

  constructor(device: GPUDevice, options: ContactShadowPassOptions = {}) {
    this.#device = device;
    this.#reducedMotion = Boolean(options.reducedMotion);
    const computeVisibility =
      typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : STAGE_COMPUTE;
    this.#layout = device.createBindGroupLayout({
      label: 'contact shadows',
      entries: [
        { binding: 0, visibility: computeVisibility, buffer: { type: 'uniform' } },
        sceneDepthLayoutEntry(device, 1, computeVisibility),
        {
          binding: 2,
          visibility: computeVisibility,
          texture: { sampleType: 'float', viewDimension: '2d' },
        },
        {
          binding: 3,
          visibility: computeVisibility,
          storageTexture: {
            access: 'write-only',
            format: CONTACT_SHADOW_FORMAT,
            viewDimension: '2d',
          },
        },
      ],
    });
    const requestedF16 = Boolean(device.features?.has('shader-f16'));
    const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [this.#layout] });
    this.#pipeLayout = pipeLayout;
    // Slot 2 (CS_HAS_NR=true, CS_SAME_DIMS=false, CS_REDUCED_MOTION=false) matches WGSL defaults
    // and runs frame 1 synchronously without blocking on optional specialized variants.
    let module: GPUShaderModule;
    let pipeline: GPUComputePipeline;
    let usingF16 = requestedF16;
    if (requestedF16) {
      try {
        module = device.createShaderModule({
          label: 'contact shadows',
          code: adaptSceneDepthWgsl(CONTACT_SHADER_F16_WGSL, featureLevelOf(device), ['depthTex']),
        });
        pipeline = device.createComputePipeline({
          label: 'contact shadows',
          layout: pipeLayout,
          compute: { module, entryPoint: 'csContact' },
        });
      } catch {
        usingF16 = false;
        module = device.createShaderModule({
          label: 'contact shadows',
          code: adaptSceneDepthWgsl(CONTACT_SHADER_WGSL, featureLevelOf(device), ['depthTex']),
        });
        pipeline = device.createComputePipeline({
          label: 'contact shadows',
          layout: pipeLayout,
          compute: { module, entryPoint: 'csContact' },
        });
      }
    } else {
      module = device.createShaderModule({
        label: 'contact shadows',
        code: adaptSceneDepthWgsl(CONTACT_SHADER_WGSL, featureLevelOf(device), ['depthTex']),
      });
      pipeline = device.createComputePipeline({
        label: 'contact shadows',
        layout: pipeLayout,
        compute: { module, entryPoint: 'csContact' },
      });
    }
    this.#module = module;
    this.#pipeline = pipeline;
    this.#specPipes[2] = this.#pipeline;
    this.#usingF16 = usingF16;
    // 1x1 fallback when no normalRoughness target is available (shader detects dim <= 1 and uses +Z).
    const fallbackNr = device.createTexture({
      label: 'contact fallback normalRoughness',
      size: { width: 1, height: 1 },
      format: 'rgba8unorm',
      usage:
        typeof GPUTextureUsage !== 'undefined'
          ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
          : TEX_BINDING_COPY_DST,
    });
    try {
      device.queue.writeTexture(
        { texture: fallbackNr },
        new Uint8Array([128, 128, 255, 0]),
        { bytesPerRow: 4 },
        [1, 1],
      );
      this.#fallbackNrView = fallbackNr.createView();
    } catch (err) {
      fallbackNr.destroy();
      throw err;
    }
    this.#fallbackNr = fallbackNr;
  }

  get texture(): GPUTexture | null {
    return this.#tex;
  }

  get view(): GPUTextureView | null {
    return this.#view;
  }

  /** True when the active compute shader uses WebGPU `shader-f16` attenuation math. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Telemetry mirror of `usingF16` (`false` after `destroy()` or on `f16 -> f32` compile fallback). */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  /** True when temporal IGN jitter is frozen (`prefers-reduced-motion`). */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Toggles temporal IGN jitter freeze (`prefers-reduced-motion`). */
  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
  }

  /** Count of specialized compute pipelines currently compiling asynchronously. */
  get pendingSpecializedPipelineCount(): number {
    let count = 0;
    for (let i = 0; i < this.#specPending.length; i++) {
      if (this.#specPending[i]) count++;
    }
    return count;
  }

  /** Resolves once all currently queued specialized compute pipelines have settled. */
  async waitForPendingPipelines(): Promise<void> {
    while (true) {
      const pending: Promise<void>[] = [];
      for (let i = 0; i < this.#specPromises.length; i++) {
        const p = this.#specPromises[i];
        if (p) pending.push(p);
      }
      if (pending.length === 0) return;
      await Promise.all(pending);
    }
  }

  /**
   * Computes screen-space contact shadows when `QUALITY_TIERS[level].contactShadows` is
   * enabled (`hero`), or clears the attachment on `ShadowResources` (`laptop`).
   * Allocates GPU textures only when output size changes; encodes with zero heap allocations.
   */
  encode(
    encoder: GPUCommandEncoder,
    resources: ShadowResources,
    frameUniforms: GPUBuffer,
    depthView: GPUTextureView,
    width: number,
    height: number,
    quality: Quality,
    normalRoughnessView?: GPUTextureView | null,
    sameDims = false,
  ): void {
    if (
      this.#destroyed ||
      !encoder ||
      !resources ||
      resources.destroyed ||
      !frameUniforms ||
      !depthView
    ) {
      return;
    }
    this.#flushRetired();
    const tier = QUALITY_TIERS[QUALITY_LEVEL_OF[quality]];
    if (!tier.contactShadows) {
      this.#retireCurrentTarget();
      resources.setContactShadow(null);
      resources.flush();
      return;
    }

    const rawMax = this.#device.limits?.maxTextureDimension2D;
    const maxDim = Number.isFinite(rawMax) && rawMax >= 1 ? Math.floor(rawMax) : 8192;
    const w = Number.isFinite(width) && width >= 1 ? Math.min(maxDim, Math.floor(width)) : 1;
    const h = Number.isFinite(height) && height >= 1 ? Math.min(maxDim, Math.floor(height)) : 1;
    if (!this.#tex || w !== this.#width || h !== this.#height) {
      const nextTex = this.#device.createTexture({
        label: 'contact shadows',
        size: { width: w, height: h },
        format: CONTACT_SHADOW_FORMAT,
        usage:
          typeof GPUTextureUsage !== 'undefined'
            ? GPUTextureUsage.STORAGE_BINDING |
              GPUTextureUsage.TEXTURE_BINDING |
              GPUTextureUsage.COPY_SRC
            : TEX_STORAGE_BINDING_COPY_SRC,
      });
      let nextView: GPUTextureView;
      try {
        nextView = nextTex.createView();
      } catch (err) {
        nextTex.destroy();
        throw err;
      }
      const prevTex = this.#tex;
      this.#tex = nextTex;
      this.#view = nextView;
      this.#width = w;
      this.#height = h;
      this.#bindGroup = null;
      // Defer destruction until after this frame's CommandEncoder has been submitted (#1190).
      if (prevTex) this.#retireNow.push(prevTex);
    }

    const nr = normalRoughnessView ?? this.#fallbackNrView;
    if (
      !this.#bindGroup ||
      frameUniforms !== this.#boundFrame ||
      depthView !== this.#boundDepth ||
      nr !== this.#boundNr
    ) {
      this.#boundFrame = frameUniforms;
      this.#boundDepth = depthView;
      this.#boundNr = nr;
      this.#bindGroup = this.#device.createBindGroup({
        label: 'contact shadows',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: sceneDepthView(this.#device, depthView) },
          { binding: 2, resource: nr },
          { binding: 3, resource: this.#view as GPUTextureView },
        ],
      });
    }

    const slot = (this.#reducedMotion ? 4 : 0) | (normalRoughnessView ? 2 : 0) | (sameDims ? 1 : 0);
    const pipeline = this.#selectPipeline(slot);
    const pass = encoder.beginComputePass(this.#passDesc);
    try {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 32));
    } finally {
      pass.end();
    }

    resources.setContactShadow(this.#view, CONTACT_FADE_START_M, CONTACT_FADE_END_M);
    resources.flush();
  }

  /** Retires the screen-space contact shadow texture safely for post-submit cleanup. */
  releaseTarget(): void {
    if (this.#destroyed) return;
    this.#flushRetired();
    this.#retireCurrentTarget();
  }

  destroy(): void {
    this.#destroyed = true;
    this.#usingF16 = false;
    this.#reducedPipeline = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(false);
    this.#specPromises.fill(null);
    this.#tex?.destroy();
    this.#clearTargetState();
    for (let i = 0; i < this.#retireNow.length; i++) {
      this.#retireNow[i]?.destroy();
    }
    this.#retireNow.length = 0;
    for (let i = 0; i < this.#retirePrev.length; i++) {
      this.#retirePrev[i]?.destroy();
    }
    this.#retirePrev.length = 0;
    this.#fallbackNr.destroy();
  }

  #flushRetired(): void {
    for (let i = 0; i < this.#retirePrev.length; i++) {
      this.#retirePrev[i]?.destroy();
    }
    this.#retirePrev.length = 0;
    if (this.#retireNow.length > 0) {
      const tmp = this.#retirePrev;
      this.#retirePrev = this.#retireNow;
      this.#retireNow = tmp;
    }
  }

  #retireCurrentTarget(): void {
    if (this.#tex) this.#retireNow.push(this.#tex);
    this.#clearTargetState();
  }

  #selectPipeline(slot: number): GPUComputePipeline {
    const cached = this.#specPipes[slot];
    if (cached) return cached;
    if ((slot & 4) !== 0) {
      if (!this.#reducedPipeline) {
        this.#reducedPipeline = this.#device.createComputePipeline({
          label: 'contact shadows (reduced-motion)',
          layout: this.#pipeLayout,
          compute: {
            module: this.#module,
            entryPoint: 'csContact',
            constants: { CS_REDUCED_MOTION: 1 },
          },
        });
        this.#specPipes[6] = this.#reducedPipeline;
      }
      if (slot === 6) return this.#reducedPipeline;
      if (!this.#specPending[slot]) {
        this.#requestSpecPipeline(slot);
      }
      return this.#reducedPipeline;
    }
    if (!this.#specPending[slot]) {
      this.#requestSpecPipeline(slot);
    }
    return this.#pipeline;
  }

  #requestSpecPipeline(slot: number): void {
    if (this.#destroyed || this.#specPipes[slot] || this.#specPending[slot]) return;
    const createAsync = this.#device.createComputePipelineAsync;
    if (typeof createAsync !== 'function') return;
    this.#specPending[slot] = true;
    const reduced = (slot & 4) !== 0;
    const hasNr = (slot & 2) !== 0 ? 1 : 0;
    const sameDims = (slot & 1) !== 0 ? 1 : 0;
    const constants: Record<string, number> = reduced
      ? { CS_HAS_NR: hasNr, CS_SAME_DIMS: sameDims, CS_REDUCED_MOTION: 1 }
      : { CS_HAS_NR: hasNr, CS_SAME_DIMS: sameDims };
    const promise = Promise.resolve(
      createAsync.call(this.#device, {
        label: `contact shadows (${hasNr ? 'nr' : 'nonr'},${sameDims ? 'same' : 'gen'}${reduced ? ',rm' : ''})`,
        layout: this.#pipeLayout,
        compute: {
          module: this.#module,
          entryPoint: 'csContact',
          constants,
        },
      }),
    )
      .then((pipe) => {
        this.#specPending[slot] = false;
        if (this.#specPromises[slot] === promise) {
          this.#specPromises[slot] = null;
        }
        if (!this.#destroyed) {
          this.#specPipes[slot] = pipe;
        }
      })
      .catch(() => {
        this.#specPending[slot] = false;
        if (this.#specPromises[slot] === promise) {
          this.#specPromises[slot] = null;
        }
      });
    this.#specPromises[slot] = promise;
  }

  #clearTargetState(): void {
    this.#tex = null;
    this.#view = null;
    this.#width = 0;
    this.#height = 0;
    this.#bindGroup = null;
    this.#boundFrame = null;
    this.#boundDepth = null;
    this.#boundNr = null;
  }
}
