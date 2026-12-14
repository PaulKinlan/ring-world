// Auto-discovered OBB glyph inscription decal pass (`?flags=lore-decoder`, order 255, #1347).
// Zero allocations inside `encode()`, TAA dynamic-resolution safe, and zero-draw skip when empty.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto, SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import { buildFallbackGlyphScript, rasterizeGlyphAtlasInto } from './atlas.ts';
import {
  createInscriptionFrustum,
  createInscriptionPackScratch,
  packVisibleInscriptionsInto,
  updateInscriptionFrustum,
  wrapInscriptionAbsS,
} from './batch.ts';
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
const PARAMS_FLOATS = 8;
const PARAMS_BYTES = PARAMS_FLOATS * 4;
const STORAGE_FLOATS = MAX_VISIBLE_INSCRIPTIONS * (INSCRIPTION_INSTANCE_BYTES / 4);
const STORAGE_BYTES = MAX_VISIBLE_INSCRIPTIONS * INSCRIPTION_INSTANCE_BYTES;
const SPEC_COUNT = 16;
const PULSE_OMEGA = 1.256637;
const PULSE_CELL_STEP = 0.7;
const INSCRIPTION_TIME_WRAP_S = 3600;

// Numeric WebGPU spec bitflags so headless Node unit tests never depend on DOM globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;
const GPU_TEX_USAGE_COPY_DST = 0x02;
const GPU_TEX_USAGE_BINDING = 0x04;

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
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'inscriptions';
  readonly order = INSCRIPTIONS_PASS_ORDER;

  readonly stats: InscriptionPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastAtlasBakes: 0,
    lastBindGroupRebuilds: 0,
    lastUploadedBytes: 0,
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
  /** True when the last active draw coalesced into a read-only-depth `ctx.sharedColorPass`. */
  lastCoalesced = false;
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
  readonly #frustum = createInscriptionFrustum();
  readonly #decalWords = new Uint32Array(
    this.#scratch.instanceData.buffer,
    this.#scratch.instanceData.byteOffset,
    STORAGE_FLOATS,
  );
  readonly #uploadedDecalWords = new Uint32Array(STORAGE_FLOATS);
  #uploadedDecalCount = -1;
  readonly #paramsData = new Float32Array(PARAMS_FLOATS);
  readonly #paramsWords = new Uint32Array(
    this.#paramsData.buffer,
    this.#paramsData.byteOffset,
    PARAMS_FLOATS,
  );
  readonly #uploadedParamsWords = new Uint32Array(PARAMS_FLOATS);
  #hasUploadedParams = false;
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
    this.#items = Array.isArray(items) ? items : [];
  }

  /** Marks which of the 24 concepts have been decoded so their chisel inlay glows subtly. */
  setDecodedConcepts(concepts: Iterable<LoreConceptId | string>): void {
    this.#decodedConcepts.clear();
    if (!concepts || typeof concepts[Symbol.iterator] !== 'function') return;
    for (const c of concepts) {
      if (typeof c === 'string') this.#decodedConcepts.add(c);
    }
  }

  /** Freezes decoded inlay breathing when `prefers-reduced-motion` is enabled. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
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
      const hasF16 = device.features?.has?.('shader-f16') === true;

      const layout = device.createBindGroupLayout({
        label: 'inscriptions',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'read-only-storage' },
          },
          { binding: 2, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'depth' } },
          {
            binding: 3,
            visibility: GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'unfilterable-float' },
          },
          { binding: 4, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 5, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 6, visibility: GPU_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'inscriptions',
        bindGroupLayouts: [layout],
      });

      const compileBase = async (
        useF16: boolean,
      ): Promise<{ mod: GPUShaderModule; pipeline: GPURenderPipeline }> => {
        const mod = device.createShaderModule({
          label: useF16 ? 'inscriptions-f16' : 'inscriptions',
          code: useF16 ? INSCRIPTIONS_SHADER_F16_WGSL : INSCRIPTIONS_SHADER_WGSL,
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: useF16 ? 'inscriptions-f16' : 'inscriptions',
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
        return { mod, pipeline };
      };

      let useF16 = hasF16;
      let compiled: { mod: GPUShaderModule; pipeline: GPURenderPipeline };
      if (hasF16) {
        try {
          compiled = await compileBase(true);
        } catch (err) {
          if (this.#initToken !== token || this.#destroyed) {
            return;
          }
          useF16 = false;
          compiled = await compileBase(false);
          void err;
        }
      } else {
        compiled = await compileBase(false);
      }

      const { mod, pipeline } = compiled;
      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      decalBuffer = device.createBuffer({
        label: 'inscriptions-decals',
        size: STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'inscriptions-params',
        size: PARAMS_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      atlasTex = device.createTexture({
        label: 'inscriptions-glyph-atlas',
        size: [GLYPH_ATLAS_WIDTH, GLYPH_ATLAS_HEIGHT],
        format: 'r8unorm',
        usage: GPU_TEX_USAGE_BINDING | GPU_TEX_USAGE_COPY_DST,
      });
      const atlasView = atlasTex.createView();

      fallbackNrTex = device.createTexture({
        label: 'inscriptions-fallback-nr',
        size: [1, 1],
        format: 'rgba8unorm',
        usage: GPU_TEX_USAGE_BINDING | GPU_TEX_USAGE_COPY_DST,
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
      this.#uploadedDecalCount = -1;
      this.#hasUploadedParams = false;
      this.stats.lastUploadedBytes = 0;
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
    this.stats.lastUploadedBytes = 0;
    this.lastCoalesced = false;

    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext | undefined;
    const shared = hifiCtx?.sharedColorPass;
    // WebGPU forbids sampling `depthTex` in @group(0) unless the active depth attachment is read-only.
    const canCoalesce = Boolean(
      shared?.encoder && shared.hasDepth && shared.hasReadOnlyDepth === true,
    );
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
      !ctx.depthView ||
      !ctx.frameUniforms ||
      (!canCoalesce &&
        (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')) ||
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

    const rawTargetW = hifiCtx?.targets?.internalWidth;
    const rawTargetH = hifiCtx?.targets?.internalHeight;
    const targetW =
      rawTargetW !== undefined && Number.isFinite(rawTargetW) && rawTargetW >= 1
        ? rawTargetW
        : ctx.width;
    const targetH =
      rawTargetH !== undefined && Number.isFinite(rawTargetH) && rawTargetH >= 1
        ? rawTargetH
        : ctx.height;
    updateInscriptionFrustum(
      ctx.view.yaw,
      ctx.view.pitch,
      ctx.view.fovRad,
      targetW / targetH,
      this.#frustum,
    );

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
      this.#frustum,
    );
    if (visible === 0) return;

    this.#uploadAtlasIfDirty();

    const nrView =
      hifiCtx?.prepassRan !== false ? (hifiCtx?.targets?.views?.normalRoughness ?? null) : null;
    const activeNrView = nrView ?? this.#fallbackNrView;
    const hasNr = nrView !== null ? 1 : 0;
    const hasDecoded = this.#decodedConcepts.size > 0;

    const wrappedAbsS = wrapInscriptionAbsS(ctx.view, ring.circumferenceM);
    const camAbsS = Number.isFinite(wrappedAbsS) ? wrappedAbsS : 0;
    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const camUClamped = Math.min(halfW, Math.max(-halfW, safeU));
    const rawTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const wrappedAnimTime = floorMod(rawTimeS, INSCRIPTION_TIME_WRAP_S);
    const animTimeS = this.#reducedMotion ? 0 : wrappedAnimTime === 0 ? 0 : wrappedAnimTime;
    const sunLit =
      frameLightAtInto(
        ring,
        camAbsS,
        camUClamped,
        rawTimeS,
        this.#lightSample,
        this.#cylinderSources,
      ).sunVisible > 1e-4;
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

    const decalWordCount = visible * (INSCRIPTION_INSTANCE_BYTES / 4);
    let decalsChanged = this.#uploadedDecalCount !== visible;
    if (!decalsChanged) {
      for (let i = 0; i < decalWordCount; i++) {
        if (this.#decalWords[i] !== this.#uploadedDecalWords[i]) {
          decalsChanged = true;
          break;
        }
      }
    }
    if (decalsChanged) {
      for (let i = 0; i < decalWordCount; i++) {
        this.#uploadedDecalWords[i] = this.#decalWords[i] as number;
      }
      this.#uploadedDecalCount = visible;
      const byteLength = visible * INSCRIPTION_INSTANCE_BYTES;
      this.#device.queue.writeBuffer(
        this.#decalBuffer,
        0,
        this.#scratch.instanceData.buffer,
        this.#scratch.instanceData.byteOffset,
        byteLength,
      );
      this.stats.lastUploadedBytes += byteLength;
    }

    const pulseActive = hasDecoded && !this.#reducedMotion;
    const pulseWt = pulseActive ? animTimeS * PULSE_OMEGA : 0;
    const trigKey = pulseActive ? pulseWt : Number.NEGATIVE_INFINITY;
    const infoDirty =
      !this.#hasUploadedParams ||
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
      let paramsChanged = !this.#hasUploadedParams;
      if (!paramsChanged) {
        for (let i = 0; i < PARAMS_FLOATS; i++) {
          if (this.#paramsWords[i] !== this.#uploadedParamsWords[i]) {
            paramsChanged = true;
            break;
          }
        }
      }
      if (paramsChanged) {
        this.#uploadedParamsWords.set(this.#paramsWords);
        this.#hasUploadedParams = true;
        this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
        this.stats.lastUploadedBytes += PARAMS_BYTES;
      }
      this.#lastHasNr = hasNr;
      this.#lastVisible = visible;
    }

    if (canCoalesce && shared) {
      const rp = shared.encoder;
      applySharedColorViewport(rp, rawTargetW, rawTargetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(CUBE_VERTEX_COUNT, visible, 0, 0);
      this.lastCoalesced = true;
    } else {
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(pass, rawTargetW, rawTargetH, ctx.width, ctx.height);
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
    this.#uploadedDecalCount = -1;
    this.#hasUploadedParams = false;
    this.stats.lastUploadedBytes = 0;
    this.usingF16 = false;
    this.lastCoalesced = false;
  }
}

const createInscriptionPass: RenderPassFactory = () => new InscriptionPass();

export default createInscriptionPass;
