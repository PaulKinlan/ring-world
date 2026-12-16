// Aerial perspective pass (order 300; docs/tasks/render-atmosphere.md, plan section 8).
// Discovered automatically by packages/render/src/frame/passes.ts (`src/*/pass.ts`).
//
// Precomputes Hillaire-style flat-slab transmittance and in-scatter LUTs (rebuilt only on
// ring or sun/atmosphere change) using the sky pass's shared `SKY_ATMOS_WGSL`, then applies
// hardware early-Z (`depthCompare: 'less'` at z = 0.0, `depthReadOnly: true`) so open-sky
// pixels (depth == 0.0) never enter the fragment shader, while terrain pixels receive exact
// near-slab + far-shell extinction and in-scatter via single-pass hardware HDR blending.
import {
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { skyVerticalTau } from '../sky/atmosphere.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { ringAirThicknessM } from '../sky/geometry.ts';
import { initAtmosphereGpuResources } from './pass-init.ts';
import {
  ATMOS_HDR_CAP,
  ATMOS_LUT_SHADER_WGSL,
  ATMOS_SHADER_F16_WGSL,
  ATMOS_SHADER_WGSL,
  ATMOS_UNIFORM_BYTES,
  ATMOS_UNIFORM_FLOATS,
  ATMOS_VARIANT_SLOTS,
  type AtmosLightKind,
  type AtmospherePassStats,
  type AtmosSkyMode,
  type AtmosSlabMode,
  atmosLightKindForRing,
  atmosPipelineKey,
  BLEND_UNIFORM_BYTES,
  buildAtmosShaderWgsl,
  createAtmosPassDescriptors,
  DYNAMIC_ATMOS_KEY,
  finiteNonNeg,
  flag,
  LUT_UNIFORM_BYTES,
  LUT_UNIFORM_FLOATS,
  PRECOMPILED_ATMOS_KEYS,
  safeDestroy,
  selectAtmosPipelineKey,
  shouldClampAtmosLut,
  supersededBy,
  wrapAtmosAbsS,
} from './pass-shared.ts';
import {
  computeAtmosWarmthAndLighting,
  hasValidInitAtmosphere,
  packAtmosFrameUniforms,
} from './pass-uniforms.ts';

export {
  ATMOS_HDR_CAP,
  ATMOS_LUT_SHADER_WGSL,
  ATMOS_SHADER_F16_WGSL,
  ATMOS_SHADER_WGSL,
  type AtmosLightKind,
  type AtmospherePassStats,
  type AtmosSkyMode,
  type AtmosSlabMode,
  atmosLightKindForRing,
  atmosPipelineKey,
  buildAtmosShaderWgsl,
  flag,
  PRECOMPILED_ATMOS_KEYS,
  selectAtmosPipelineKey,
  shouldClampAtmosLut,
  supersededBy,
  wrapAtmosAbsS,
};

export class AtmospherePass implements RenderPass {
  readonly name = 'atmosphere';
  readonly order = PASS_ORDER.atmosphere;

  #device: GPUDevice | null = null;
  #initToken = 0;
  #lutPipeline: GPURenderPipeline | null = null;
  #lutBindGroup: GPUBindGroup | null = null;
  #lutParamsBuffer: GPUBuffer | null = null;
  #transmittanceTex: GPUTexture | null = null;
  #dayScatterTex: GPUTexture | null = null;
  #warmDeltaTex: GPUTexture | null = null;
  #blendedScatterTex: GPUTexture | null = null;
  #dayScatterView: GPUTextureView | null = null;
  #blendedScatterView: GPUTextureView | null = null;

  #blendPipeline: GPURenderPipeline | null = null;
  #blendBindGroup: GPUBindGroup | null = null;
  #blendParamsBuffer: GPUBuffer | null = null;

  #pipelinesReady = false;
  readonly #pipelines: (GPURenderPipeline | null)[] = new Array<GPURenderPipeline | null>(
    ATMOS_VARIANT_SLOTS,
  ).fill(null);
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #boundScatterView: GPUTextureView | null = null;

  #lutDirty = true;
  #blendedDirty = true;
  #blendedWarmth = Number.NaN;
  #lutRebuilds = 0;
  #lastEncodeCpuMs = 0;
  #lastUploadedBytes = 0;
  #enabled = true;
  #useShaderF16 = false;

  // Cached LUT key: verticalTau + tintRGB(3) + starColor(3) = 7 floats.
  readonly #lastLutKey = new Float64Array(7);
  readonly #lutUniformData = new Float32Array(LUT_UNIFORM_FLOATS);
  readonly #blendUniformData = new Float32Array(4);
  readonly #uniformData = new Float32Array(ATMOS_UNIFORM_FLOATS);
  readonly #uniformWords = new Uint32Array(
    this.#uniformData.buffer,
    this.#uniformData.byteOffset,
    this.#uniformData.length,
  );
  readonly #uploadedUniformWords = new Uint32Array(ATMOS_UNIFORM_FLOATS);
  #uploadedUniformValid = false;
  readonly #fallbackLight = new Float32Array(16);
  readonly #localLight = createLightSample();
  /** `?flags=cylinder-light-sources`: a closed cylinder's air is lit by its own sources, as the frame light is. */
  #cylinderSources = false;

  // Reusable render pass descriptors (zero per-frame heap allocation).
  readonly #descs = createAtmosPassDescriptors();
  readonly #blendAttachment = this.#descs.blendAttachment;
  readonly #blendPassDesc = this.#descs.blendPassDesc;
  readonly #lutAttachments = this.#descs.lutAttachments;
  readonly #lutPassDesc = this.#descs.lutPassDesc;
  readonly #color = this.#descs.color;
  readonly #depth = this.#descs.depth;
  readonly #passDesc = this.#descs.passDesc;

  /** True when the active device enabled `shader-f16` aerial-perspective color math. */
  get usingF16(): boolean {
    return this.#useShaderF16;
  }

  get stats(): AtmospherePassStats {
    return {
      lutRebuilds: this.#lutRebuilds,
      lastEncodeCpuMs: this.#lastEncodeCpuMs,
      lastUploadedBytes: this.#lastUploadedBytes,
      enabled: this.#enabled,
    };
  }

  /** Enables or bypasses aerial perspective (used by the workbench seam comparison toggle). */
  setEnabled(enabled: boolean): void {
    this.#enabled = enabled;
  }

  /** Forces the precomputed LUTs to rebuild on the next encoded frame. */
  invalidateLuts(): void {
    this.#lutDirty = true;
  }

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#lutDirty = true;
    this.#blendedDirty = true;
    this.#blendedWarmth = Number.NaN;
    this.#lastLutKey.fill(Number.NaN);

    try {
      const res = await initAtmosphereGpuResources(device, token, () => this.#initToken);
      if (!res || this.#initToken !== token) return;

      // Commit all resources atomically.
      this.#device = device;
      this.#useShaderF16 = res.useShaderF16;
      this.#transmittanceTex = res.transmittanceTex;
      this.#dayScatterTex = res.dayScatterTex;
      this.#warmDeltaTex = res.warmDeltaTex;
      this.#blendedScatterTex = res.blendedScatterTex;
      this.#dayScatterView = res.dayScatterView;
      this.#blendedScatterView = res.blendedScatterView;
      this.#lutAttachments[0].view = res.transmittanceView;
      this.#lutAttachments[1].view = res.dayScatterView;
      this.#lutAttachments[2].view = res.warmDeltaView;
      this.#blendAttachment.view = res.blendedScatterView;
      this.#lutParamsBuffer = res.lutParamsBuffer;
      this.#lutBindGroup = res.lutBindGroup;
      this.#lutPipeline = res.lutPipeline;
      this.#blendParamsBuffer = res.blendParamsBuffer;
      this.#blendBindGroup = res.blendBindGroup;
      this.#blendPipeline = res.blendPipeline;
      this.#layout = res.layout;
      this.#paramsBuffer = res.paramsBuffer;
      this.#sampler = res.sampler;
      this.#pipelines.fill(null);
      for (let i = 0; i < PRECOMPILED_ATMOS_KEYS.length; i++) {
        const key = PRECOMPILED_ATMOS_KEYS[i];
        const pipeline = res.compiled[i];
        if (key !== undefined && pipeline) this.#pipelines[key] = pipeline;
      }
      this.#pipelinesReady = true;
      this.#uploadedUniformValid = false;
      this.#lastUploadedBytes = 0;

      // Pre-build LUTs immediately when the initial ring has a valid non-vacuum atmosphere.
      const initTau = finiteNonNeg(skyVerticalTau(ring));
      if (hasValidInitAtmosphere(ring, initTau)) {
        const encoder = device.createCommandEncoder({ label: 'atmosphere init lut' });
        this.#rebuildLutsIfNeeded(device, encoder, ring);
        device.queue.submit([encoder.finish()]);
      }
    } catch (err) {
      if (this.#initToken === token) this.destroy();
      throw err;
    }
  }

  setRing(_ring: RingSpec): void {
    this.#lutDirty = true;
  }

  #rebuildLutsIfNeeded(device: GPUDevice, encoder: GPUCommandEncoder, ring: RingSpec): boolean {
    const lutPipeline = this.#lutPipeline;
    const lutBindGroup = this.#lutBindGroup;
    const lutParamsBuffer = this.#lutParamsBuffer;
    if (!lutPipeline || !lutBindGroup || !lutParamsBuffer) return false;

    const verticalTau = finiteNonNeg(skyVerticalTau(ring));
    const tint = ring.atmosphere.tintRGB;
    const star = ring.star.colorRGB;
    const t0 = finiteNonNeg(tint[0]);
    const t1 = finiteNonNeg(tint[1]);
    const t2 = finiteNonNeg(tint[2]);
    const s0 = finiteNonNeg(star[0], 1);
    const s1 = finiteNonNeg(star[1], 1);
    const s2 = finiteNonNeg(star[2], 1);
    const k = this.#lastLutKey;
    const changed =
      this.#lutDirty ||
      k[0] !== verticalTau ||
      k[1] !== t0 ||
      k[2] !== t1 ||
      k[3] !== t2 ||
      k[4] !== s0 ||
      k[5] !== s1 ||
      k[6] !== s2;
    if (!changed) return false;

    const ld = this.#lutUniformData;
    ld[0] = verticalTau;
    ld[1] = t0;
    ld[2] = t1;
    ld[3] = t2;
    ld[4] = s0;
    ld[5] = s1;
    ld[6] = s2;
    ld[7] = 0;
    device.queue.writeBuffer(lutParamsBuffer, 0, ld.buffer, ld.byteOffset, LUT_UNIFORM_BYTES);
    this.#lastUploadedBytes += LUT_UNIFORM_BYTES;

    let pass: GPURenderPassEncoder | null = null;
    try {
      pass = encoder.beginRenderPass(this.#lutPassDesc);
      pass.setPipeline(lutPipeline);
      pass.setBindGroup(0, lutBindGroup);
      pass.draw(3);
    } finally {
      pass?.end();
    }
    k[0] = verticalTau;
    k[1] = t0;
    k[2] = t1;
    k[3] = t2;
    k[4] = s0;
    k[5] = s1;
    k[6] = s2;
    this.#lutDirty = false;
    this.#lutRebuilds++;
    this.#blendedDirty = true;
    this.#blendedWarmth = Number.NaN;
    return true;
  }

  encode(ctx: FrameContext): void {
    const t0 = performance.now();
    this.#lastUploadedBytes = 0;
    try {
      if (!this.#enabled) return;

      const device = this.#device;
      const layout = this.#layout;
      const paramsBuffer = this.#paramsBuffer;
      const sampler = this.#sampler;
      const dView = this.#dayScatterView;
      const bView = this.#blendedScatterView;
      const blendPipeline = this.#blendPipeline;
      const blendBindGroup = this.#blendBindGroup;
      const blendParamsBuffer = this.#blendParamsBuffer;
      if (
        !device ||
        !this.#pipelinesReady ||
        !layout ||
        !paramsBuffer ||
        !sampler ||
        !dView ||
        !bView ||
        !blendPipeline ||
        !blendBindGroup ||
        !blendParamsBuffer ||
        !ctx?.ring ||
        !ctx.view ||
        !ctx.frameUniforms ||
        !ctx.depthView
      ) {
        return;
      }

      const hifiCtx = ctx as HifiFrameContext;
      const rawW =
        hifiCtx.targets &&
        Number.isFinite(hifiCtx.targets.internalWidth) &&
        hifiCtx.targets.internalWidth >= 1
          ? hifiCtx.targets.internalWidth
          : ctx.width;
      const rawH =
        hifiCtx.targets &&
        Number.isFinite(hifiCtx.targets.internalHeight) &&
        hifiCtx.targets.internalHeight >= 1
          ? hifiCtx.targets.internalHeight
          : ctx.height;
      if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW < 1 || rawH < 1) {
        return;
      }

      const hasEncoder = Boolean(ctx.encoder && typeof ctx.encoder.beginRenderPass === 'function');
      const sharedCand = hifiCtx.sharedColorPass;
      const canCoalesceInitial = Boolean(
        sharedCand?.encoder && sharedCand.hasDepth && sharedCand.hasReadOnlyDepth,
      );
      const canStandalone = Boolean(ctx.colorView && hasEncoder);
      if (!canCoalesceInitial && !canStandalone) {
        return;
      }

      const ring = ctx.ring;
      const R = ring.radiusM;
      const widthM = ring.widthM;
      const circumferenceM = ring.circumferenceM;
      const verticalTau = finiteNonNeg(skyVerticalTau(ring));
      const airThicknessM = finiteNonNeg(ringAirThicknessM(ring));
      if (
        !Number.isFinite(R) ||
        R <= 0 ||
        !Number.isFinite(widthM) ||
        widthM <= 0 ||
        !Number.isFinite(circumferenceM) ||
        circumferenceM <= 0 ||
        Math.fround(verticalTau) <= 0 ||
        Math.fround(airThicknessM) <= 0
      ) {
        return;
      }

      let ranSubPass = hasEncoder ? this.#rebuildLutsIfNeeded(device, ctx.encoder, ring) : false;

      const { warmth, fromSources } = computeAtmosWarmthAndLighting(
        ctx,
        ring,
        this.#localLight,
        this.#cylinderSources,
      );

      let scatterView = dView;
      if (warmth > 1e-4) {
        if (hasEncoder && (this.#blendedDirty || Math.abs(warmth - this.#blendedWarmth) > 5e-4)) {
          this.#blendUniformData[0] = warmth;
          device.queue.writeBuffer(
            blendParamsBuffer,
            0,
            this.#blendUniformData.buffer,
            this.#blendUniformData.byteOffset,
            BLEND_UNIFORM_BYTES,
          );
          this.#lastUploadedBytes += BLEND_UNIFORM_BYTES;
          let blendPass: GPURenderPassEncoder | null = null;
          try {
            ranSubPass = true;
            blendPass = ctx.encoder.beginRenderPass(this.#blendPassDesc);
            blendPass.setPipeline(blendPipeline);
            blendPass.setBindGroup(0, blendBindGroup);
            blendPass.draw(3);
          } finally {
            blendPass?.end();
          }
          this.#blendedWarmth = warmth;
          this.#blendedDirty = false;
        }
        if (!this.#blendedDirty) {
          scatterView = bView;
        }
      }

      const shared = !ranSubPass && canCoalesceInitial ? sharedCand : undefined;
      if (!shared && !canStandalone) {
        return;
      }

      if (
        !this.#bindGroup ||
        this.#boundFrameUniforms !== ctx.frameUniforms ||
        this.#boundDepthView !== ctx.depthView ||
        this.#boundScatterView !== scatterView
      ) {
        this.#bindGroup = device.createBindGroup({
          label: 'atmosphere',
          layout,
          entries: [
            { binding: 0, resource: { buffer: ctx.frameUniforms } },
            { binding: 1, resource: { buffer: paramsBuffer } },
            { binding: 2, resource: ctx.depthView },
            { binding: 3, resource: scatterView },
            { binding: 4, resource: sampler },
          ],
        });
        this.#boundFrameUniforms = ctx.frameUniforms;
        this.#boundDepthView = ctx.depthView;
        this.#boundScatterView = scatterView;
      }

      const packed = packAtmosFrameUniforms(
        ctx,
        ring,
        verticalTau,
        airThicknessM,
        warmth,
        fromSources,
        this.#localLight,
        this.#cylinderSources,
        this.#uniformData,
        this.#fallbackLight,
      );
      if (!packed.valid) return;

      const pipeline = this.#pipelines[packed.variantKey] ?? this.#pipelines[DYNAMIC_ATMOS_KEY];
      if (!pipeline) return;

      let uniformDirty = !this.#uploadedUniformValid;
      if (!uniformDirty) {
        for (let i = 0; i < ATMOS_UNIFORM_FLOATS; i++) {
          if (this.#uniformWords[i] !== this.#uploadedUniformWords[i]) {
            uniformDirty = true;
            break;
          }
        }
      }
      if (uniformDirty) {
        device.queue.writeBuffer(
          paramsBuffer,
          0,
          this.#uniformData.buffer,
          this.#uniformData.byteOffset,
          ATMOS_UNIFORM_BYTES,
        );
        this.#uploadedUniformWords.set(this.#uniformWords);
        this.#uploadedUniformValid = true;
        this.#lastUploadedBytes += ATMOS_UNIFORM_BYTES;
      }

      if (shared?.encoder && shared.hasDepth && shared.hasReadOnlyDepth) {
        applySharedColorViewport(
          shared.encoder,
          hifiCtx.targets?.internalWidth,
          hifiCtx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        shared.encoder.setPipeline(pipeline);
        shared.encoder.setBindGroup(0, this.#bindGroup);
        shared.encoder.draw(3);
      } else {
        let pass: GPURenderPassEncoder | null = null;
        try {
          this.#color.view = ctx.colorView;
          this.#depth.view = ctx.depthView;
          pass = ctx.encoder.beginRenderPass(this.#passDesc);
          applySharedColorViewport(
            pass,
            hifiCtx.targets?.internalWidth,
            hifiCtx.targets?.internalHeight,
            ctx.width,
            ctx.height,
          );
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, this.#bindGroup);
          pass.draw(3);
        } finally {
          try {
            pass?.end();
          } finally {
            this.#color.view = undefined as unknown as GPUTextureView;
            this.#depth.view = undefined as unknown as GPUTextureView;
          }
        }
      }
    } finally {
      this.#lastEncodeCpuMs = performance.now() - t0;
    }
  }

  destroy(): void {
    this.#initToken++;
    safeDestroy(this.#lutParamsBuffer);
    safeDestroy(this.#blendParamsBuffer);
    safeDestroy(this.#paramsBuffer);
    safeDestroy(this.#transmittanceTex);
    safeDestroy(this.#dayScatterTex);
    safeDestroy(this.#warmDeltaTex);
    safeDestroy(this.#blendedScatterTex);
    this.#lutParamsBuffer = null;
    this.#blendParamsBuffer = null;
    this.#paramsBuffer = null;
    this.#transmittanceTex = null;
    this.#dayScatterTex = null;
    this.#warmDeltaTex = null;
    this.#blendedScatterTex = null;
    this.#dayScatterView = null;
    this.#blendedScatterView = null;
    this.#lutAttachments[0].view = undefined as unknown as GPUTextureView;
    this.#lutAttachments[1].view = undefined as unknown as GPUTextureView;
    this.#lutAttachments[2].view = undefined as unknown as GPUTextureView;
    this.#blendAttachment.view = undefined as unknown as GPUTextureView;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#lutPipeline = null;
    this.#lutBindGroup = null;
    this.#blendPipeline = null;
    this.#blendBindGroup = null;
    this.#pipelinesReady = false;
    this.#pipelines.fill(null);
    this.#layout = null;
    this.#sampler = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#boundScatterView = null;
    this.#blendedDirty = true;
    this.#blendedWarmth = Number.NaN;
    this.#uploadedUniformValid = false;
    this.#lastUploadedBytes = 0;
    this.#device = null;
    this.#useShaderF16 = false;
  }
}

export function createAtmospherePass(): AtmospherePass {
  return new AtmospherePass();
}

const factory: RenderPassFactory = () => createAtmospherePass();
export default factory;
