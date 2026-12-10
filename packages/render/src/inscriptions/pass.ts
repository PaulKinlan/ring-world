// Auto-discovered OBB glyph inscription decal pass (`?flags=lore-decoder`, order 255, #1347).
// Zero allocations inside `encode()`, TAA dynamic-resolution safe, and zero-draw skip when empty.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import { buildFallbackGlyphScript, rasterizeGlyphAtlasInto } from './atlas.ts';
import { createInscriptionPackScratch, packVisibleInscriptionsInto } from './batch.ts';
import inscriptionsBodyWgsl from './inscriptions.wgsl?raw';
import {
  GLYPH_ATLAS_HEIGHT,
  GLYPH_ATLAS_WIDTH,
  INSCRIPTION_DRAW_DISTANCE_M,
  INSCRIPTION_FADE_START_M,
  INSCRIPTION_INSTANCE_BYTES,
  INSCRIPTIONS_FLAG,
  INSCRIPTIONS_PASS_ORDER,
  type InscriptionPassStats,
  type InscriptionRenderItem,
  type LoreConceptId,
  MAX_VISIBLE_INSCRIPTIONS,
  type RingHistoryRenderSpec,
} from './types.ts';

/** Feature flag gating procedural builders' inscriptions (`?flags=lore-decoder`). */
export const flag = INSCRIPTIONS_FLAG;

/** Builds the inscriptions OBB decal WGSL shader (pure `f32` fallback or optional `shader-f16` hybrid). */
export function buildInscriptionsShaderWgsl(useShaderF16 = false): string {
  const body = useShaderF16
    ? inscriptionsBodyWgsl
        .replace('alias insf16 = f32;', 'alias insf16 = f16;')
        .replace('alias insvec3 = vec3<f32>;', 'alias insvec3 = vec3<f16>;')
    : inscriptionsBodyWgsl;
  const composed = composeWgsl(
    FRAME_UNIFORMS_WGSL,
    DEPTH_RECONSTRUCT_WGSL,
    OCTAHEDRAL_WGSL,
    SKY_LIGHT_WGSL,
    body,
  );
  return useShaderF16 ? `enable f16;\n${composed}` : composed;
}

/** Full composed pure-`f32` WGSL shader source. */
export const INSCRIPTIONS_SHADER_WGSL = buildInscriptionsShaderWgsl(false);

/** Full composed `shader-f16` WGSL shader source for Apple Metal 3 / f16-capable GPUs. */
export const INSCRIPTIONS_SHADER_F16_WGSL = buildInscriptionsShaderWgsl(true);

/** Hue-preserving HDR radiance cap (matches WGSL `INSC_HDR_CAP`). */
export const INSCRIPTIONS_HDR_CAP = 1.65;

const CUBE_VERTEX_COUNT = 36;
const PARAMS_BYTES = 32;
const STORAGE_BYTES = MAX_VISIBLE_INSCRIPTIONS * INSCRIPTION_INSTANCE_BYTES;
const SPEC_COUNT = 16;
const PULSE_OMEGA = 1.256637;
const PULSE_CELL_STEP = 0.7;

const COLOR_TARGET_STATE: GPUColorTargetState = {
  format: SCENE_COLOR_FORMAT,
  blend: {
    color: {
      srcFactor: 'src-alpha',
      dstFactor: 'one-minus-src-alpha',
      operation: 'add',
    },
    alpha: {
      srcFactor: 'one',
      dstFactor: 'one-minus-src-alpha',
      operation: 'add',
    },
  },
};

const PRIMITIVE_STATE: GPUPrimitiveState = {
  topology: 'triangle-list',
  frontFace: 'ccw',
  // `batch.ts` builds `bitangent = cross(normal, tangent)` (det +1, the opposite handedness
  // to world-markings), which flips the cube winding: `cullMode: 'back'` drops the OBB's
  // near faces and keeps its far faces, which pass reversed-Z `less-equal` behind the surface.
  cullMode: 'back',
};

const DEPTH_STENCIL_STATE: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'less-equal',
};

export class InscriptionPass implements RenderPass {
  readonly name = 'inscriptions';
  readonly order = INSCRIPTIONS_PASS_ORDER;

  readonly stats: InscriptionPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastAtlasBakes: 0,
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #module: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #pipeline: GPURenderPipeline | null = null;
  readonly #specPipes: Array<GPURenderPipeline | null> = new Array<GPURenderPipeline | null>(
    SPEC_COUNT,
  ).fill(null);
  readonly #specPending = new Uint8Array(SPEC_COUNT);
  readonly #pendingSpecPromises = new Set<Promise<void>>();
  #destroyWaiter: Promise<void> | null = null;
  #resolveDestroyWaiter: (() => void) | null = null;
  /** True when the active pipeline compiled with `shader-f16`. */
  usingF16 = false;
  #layout: GPUBindGroupLayout | null = null;
  #decalBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #atlasTex: GPUTexture | null = null;
  #atlasView: GPUTextureView | null = null;
  #atlasSampler: GPUSampler | null = null;
  #fallbackNrTex: GPUTexture | null = null;
  #fallbackNrView: GPUTextureView | null = null;

  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #boundNrView: GPUTextureView | null = null;
  #lastHasNr = -1;
  #lastVisible = -1;
  #lastTrigWt = Number.NaN;

  #items: readonly InscriptionRenderItem[] = [];
  #customHistory: RingHistoryRenderSpec | null = null;
  #atlasDirty = true;
  #reducedMotion = false;
  readonly #decodedConcepts = new Set<string>();

  readonly #atlasBytes = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
  readonly #scratch = createInscriptionPackScratch(MAX_VISIBLE_INSCRIPTIONS);
  readonly #paramsData = new Float32Array(8);
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #lightSample = createLightSample();

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'inscriptions',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  /** Sets `worldgen-lore` `RingHistory` script glyphs (or null to use `ring.seed` fallback). */
  setRingHistory(history: RingHistoryRenderSpec | null): void {
    this.#customHistory = history;
    this.#atlasDirty = true;
  }

  /** Updates active inscription plaques near the player (accepts `SiteInscription[]` directly). */
  setInscriptions(items: readonly InscriptionRenderItem[]): void {
    this.#items = items;
  }

  /** Marks which of the 24 concepts have been decoded so their chisel inlay glows subtly. */
  setDecodedConcepts(concepts: Iterable<LoreConceptId | string>): void {
    this.#decodedConcepts.clear();
    for (const c of concepts) this.#decodedConcepts.add(c);
  }

  /** Freezes decoded inlay breathing when `prefers-reduced-motion` is enabled. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#atlasDirty = true;

    let decalBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;
    let atlasTex: GPUTexture | null = null;
    let fallbackNrTex: GPUTexture | null = null;

    try {
      const useF16 = device.features?.has?.('shader-f16') === true;
      const mod = device.createShaderModule({
        label: 'inscriptions',
        code: buildInscriptionsShaderWgsl(useF16),
      });

      const layout = device.createBindGroupLayout({
        label: 'inscriptions',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'read-only-storage' },
          },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
          {
            binding: 3,
            visibility: GPUShaderStage.FRAGMENT,
            texture: { sampleType: 'unfilterable-float' },
          },
          { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 5, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 6, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'inscriptions',
        bindGroupLayouts: [layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'inscriptions',
        layout: pipelineLayout,
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          constants: { INSC_USE_SPEC: 0 },
          targets: [COLOR_TARGET_STATE],
        },
        primitive: PRIMITIVE_STATE,
        depthStencil: DEPTH_STENCIL_STATE,
      };

      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(pipelineDesc)
          : device.createRenderPipeline(pipelineDesc);

      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      decalBuffer = device.createBuffer({
        label: 'inscriptions-decals',
        size: STORAGE_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'inscriptions-params',
        size: PARAMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      atlasTex = device.createTexture({
        label: 'inscriptions-glyph-atlas',
        size: [GLYPH_ATLAS_WIDTH, GLYPH_ATLAS_HEIGHT],
        format: 'r8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      const atlasView = atlasTex.createView();

      fallbackNrTex = device.createTexture({
        label: 'inscriptions-fallback-nr',
        size: [1, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      device.queue.writeTexture(
        { texture: fallbackNrTex },
        new Uint8Array([0, 0, 0, 0]),
        { bytesPerRow: 4 },
        [1, 1],
      );
      const fallbackNrView = fallbackNrTex.createView();

      const atlasSampler = device.createSampler({
        label: 'inscriptions-sampler',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });

      if (this.#initToken !== token || this.#destroyed) {
        try {
          decalBuffer.destroy();
        } catch {}
        try {
          paramsBuffer.destroy();
        } catch {}
        try {
          atlasTex.destroy();
        } catch {}
        try {
          fallbackNrTex.destroy();
        } catch {}
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#module = mod;
      this.#pipelineLayout = pipelineLayout;
      this.#pipeline = pipeline;
      this.#decalBuffer = decalBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#atlasTex = atlasTex;
      this.#atlasView = atlasView;
      this.#atlasSampler = atlasSampler;
      this.#fallbackNrTex = fallbackNrTex;
      this.#fallbackNrView = fallbackNrView;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#boundDepthView = null;
      this.#boundNrView = null;
      this.#lastHasNr = -1;
      this.#lastVisible = -1;
      this.#lastTrigWt = Number.NaN;
      this.usingF16 = useF16;
    } catch (err) {
      try {
        decalBuffer?.destroy();
      } catch {}
      try {
        paramsBuffer?.destroy();
      } catch {}
      try {
        atlasTex?.destroy();
      } catch {}
      try {
        fallbackNrTex?.destroy();
      } catch {}
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (this.#ring?.seed !== ring.seed) {
      this.#atlasDirty = true;
    }
    this.#ring = ring;
  }

  #uploadAtlasIfDirty(): void {
    if (!this.#atlasDirty || !this.#device || !this.#atlasTex || !this.#ring) return;
    const spec = this.#customHistory ?? buildFallbackGlyphScript(this.#ring.seed);
    rasterizeGlyphAtlasInto(spec.glyphs, this.#atlasBytes);
    this.#device.queue.writeTexture(
      { texture: this.#atlasTex },
      this.#atlasBytes,
      { bytesPerRow: GLYPH_ATLAS_WIDTH },
      [GLYPH_ATLAS_WIDTH, GLYPH_ATLAS_HEIGHT],
    );
    this.#atlasDirty = false;
    this.stats.lastAtlasBakes++;
  }

  /** Number of background async specialized pipelines currently compiling. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecPromises.size;
  }

  /** Resolves once all in-flight specialized pipeline compilations settle (or if destroyed). */
  async waitForPendingPipelines(): Promise<void> {
    while (this.#pendingSpecPromises.size > 0) {
      if (!this.#destroyWaiter) {
        this.#destroyWaiter = new Promise<void>((resolve) => {
          this.#resolveDestroyWaiter = resolve;
        });
      }
      await Promise.race([Promise.all(Array.from(this.#pendingSpecPromises)), this.#destroyWaiter]);
      if (this.#destroyed) return;
    }
  }

  #pipelineFor(
    hasNr: boolean,
    hasDecoded: boolean,
    reducedMotion: boolean,
    sunLit: boolean,
  ): GPURenderPipeline {
    const fallback = this.#pipeline as GPURenderPipeline;
    const key = (hasNr ? 8 : 0) | (hasDecoded ? 4 : 0) | (reducedMotion ? 2 : 0) | (sunLit ? 1 : 0);
    const cached = this.#specPipes[key];
    if (cached) return cached;

    const device = this.#device;
    const module = this.#module;
    const layout = this.#pipelineLayout;
    if (
      this.#specPending[key] === 0 &&
      device &&
      module &&
      layout &&
      typeof device.createRenderPipelineAsync === 'function'
    ) {
      this.#specPending[key] = 1;
      const token = this.#initToken;
      try {
        const compilePromise = device
          .createRenderPipelineAsync({
            label: `inscriptions.spec(${key})`,
            layout,
            vertex: { module, entryPoint: 'vs' },
            fragment: {
              module,
              entryPoint: 'fs',
              constants: {
                INSC_USE_SPEC: 1,
                INSC_HAS_NR: hasNr ? 1 : 0,
                INSC_HAS_DECODED: hasDecoded ? 1 : 0,
                INSC_REDUCED_MOTION: reducedMotion ? 1 : 0,
                INSC_SUN_LIT: sunLit ? 1 : 0,
              },
              targets: [COLOR_TARGET_STATE],
            },
            primitive: PRIMITIVE_STATE,
            depthStencil: DEPTH_STENCIL_STATE,
          })
          .then(
            (specPipe) => {
              this.#pendingSpecPromises.delete(compilePromise);
              if (this.#destroyed || this.#initToken !== token) return;
              this.#specPipes[key] = specPipe;
              this.#specPending[key] = 0;
            },
            () => {
              this.#pendingSpecPromises.delete(compilePromise);
              if (this.#initToken === token) {
                this.#specPending[key] = 0;
              }
            },
          );
        this.#pendingSpecPromises.add(compilePromise);
      } catch {
        this.#specPending[key] = 0;
      }
    }
    return fallback;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;

    const ring = ctx.ring ?? this.#ring;
    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#decalBuffer ||
      !this.#paramsBuffer ||
      !this.#atlasView ||
      !this.#atlasSampler ||
      !this.#fallbackNrView ||
      !ring ||
      !ctx?.view ||
      !ctx.colorView ||
      !ctx.depthView ||
      !ctx.frameUniforms ||
      !ctx.encoder ||
      this.#items.length === 0
    ) {
      return;
    }

    if (ring.seed !== this.#ring?.seed) {
      this.#ring = ring;
      this.#atlasDirty = true;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      return;
    }

    const safeTs0 = Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0;
    const safeS = Number.isFinite(ctx.view.s) ? ctx.view.s : 0;
    const safeU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const safeH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    this.#camPos.ts0 = safeTs0;
    this.#camPos.s = safeS;
    this.#camPos.u = safeU;
    this.#camPos.h = safeH;

    const motionScale = this.#reducedMotion ? 0 : 1;
    const visible = packVisibleInscriptionsInto(
      this.#items,
      this.#camPos,
      ring.circumferenceM,
      this.#decodedConcepts,
      this.#scratch,
      motionScale,
      INSCRIPTION_DRAW_DISTANCE_M,
      ring,
    );
    if (visible === 0) return;

    this.#uploadAtlasIfDirty();

    const hifiCtx = ctx as HifiFrameContext;
    const nrView =
      hifiCtx.prepassRan !== false ? (hifiCtx.targets?.views?.normalRoughness ?? null) : null;
    const activeNrView = nrView ?? this.#fallbackNrView;
    const hasNr = nrView !== null ? 1 : 0;
    const hasDecoded = this.#decodedConcepts.size > 0;

    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS) ? rawAbsS : 0;
    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const camUClamped = Math.min(halfW, Math.max(-halfW, safeU));
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const sunLit =
      lightAtInto(ring, camAbsS, camUClamped, safeTimeS, this.#lightSample).sunVisible > 1e-4;
    const pipeline = this.#pipelineFor(hasNr === 1, hasDecoded, this.#reducedMotion, sunLit);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView ||
      this.#boundNrView !== activeNrView
    ) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'inscriptions',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: this.#decalBuffer } },
          { binding: 2, resource: ctx.depthView },
          { binding: 3, resource: activeNrView },
          { binding: 4, resource: this.#atlasView },
          { binding: 5, resource: this.#atlasSampler },
          { binding: 6, resource: { buffer: this.#paramsBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
      this.#boundNrView = activeNrView;
      this.stats.lastBindGroupRebuilds++;
    }

    this.#device.queue.writeBuffer(
      this.#decalBuffer,
      0,
      this.#scratch.instanceData.buffer,
      this.#scratch.instanceData.byteOffset,
      visible * INSCRIPTION_INSTANCE_BYTES,
    );

    const pulseActive = hasDecoded && !this.#reducedMotion;
    const pulseWt = pulseActive ? safeTimeS * PULSE_OMEGA : 0;
    const trigKey = pulseActive ? pulseWt : Number.NEGATIVE_INFINITY;
    const infoDirty =
      this.#lastHasNr !== hasNr ||
      this.#lastVisible !== visible ||
      this.#paramsData[2] !== INSCRIPTION_FADE_START_M ||
      this.#paramsData[3] !== INSCRIPTION_DRAW_DISTANCE_M;
    const trigDirty = trigKey !== this.#lastTrigWt;
    if (infoDirty || trigDirty) {
      this.#paramsData[0] = hasNr;
      this.#paramsData[1] = visible;
      this.#paramsData[2] = INSCRIPTION_FADE_START_M;
      this.#paramsData[3] = INSCRIPTION_DRAW_DISTANCE_M;
      if (trigDirty) {
        if (pulseActive) {
          this.#paramsData[4] = Math.sin(pulseWt);
          this.#paramsData[5] = Math.sin(pulseWt + PULSE_CELL_STEP);
          this.#paramsData[6] = Math.sin(pulseWt + PULSE_CELL_STEP * 2);
          this.#paramsData[7] = Math.sin(pulseWt + PULSE_CELL_STEP * 3);
        } else {
          this.#paramsData[4] = 0;
          this.#paramsData[5] = 0;
          this.#paramsData[6] = 0;
          this.#paramsData[7] = 0;
        }
        this.#lastTrigWt = trigKey;
      }
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
      this.#lastHasNr = hasNr;
      this.#lastVisible = visible;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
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
      pass.draw(CUBE_VERTEX_COUNT, visible, 0, 0);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }

    this.stats.lastVisibleCount = visible;
    this.stats.lastDrawCalls = 1;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    try {
      this.#decalBuffer?.destroy();
    } catch {}
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    try {
      this.#atlasTex?.destroy();
    } catch {}
    try {
      this.#fallbackNrTex?.destroy();
    } catch {}
    this.#decalBuffer = null;
    this.#paramsBuffer = null;
    this.#atlasTex = null;
    this.#atlasView = null;
    this.#atlasSampler = null;
    this.#fallbackNrTex = null;
    this.#fallbackNrView = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#boundNrView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#pipeline = null;
    this.#module = null;
    this.#pipelineLayout = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(0);
    this.#pendingSpecPromises.clear();
    this.#resolveDestroyWaiter?.();
    this.#resolveDestroyWaiter = null;
    this.#destroyWaiter = null;
    this.#layout = null;
    this.#device = null;
    this.#lastHasNr = -1;
    this.#lastVisible = -1;
    this.#lastTrigWt = Number.NaN;
    this.usingF16 = false;
  }
}

const createInscriptionPass: RenderPassFactory = () => new InscriptionPass();

export default createInscriptionPass;
