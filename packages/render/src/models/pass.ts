// Model pass (render-model-pass, #1102), behind `?flags=models`: draws placed model
// instances (ruins, props, stations, craft) with one draw per model and level of detail,
// into the shared prepass (depth, normal, roughness, motion), the lit pass (depth 'equal'
// after the prepass, 'greater' without it) and the cascaded shadow maps. Raw WebGPU.
//
// - Instances come from `setInstances(packed, count)`: MODEL_INSTANCE_STRIDE floats each,
//   camera-relative metres in the local frame (core models.ts).
// - Models come from an injected `getModel(index, lod)`, so this pass does not wait for the
//   model store; tests pass a cube built in memory. Each DecodedModel is uploaded once.
// - Level of detail by size on screen (lod.ts), with a dithered cross-fade band.
// - Once a frame (whichever of shadow, prepass or lit runs first) the instances are sorted
//   on the CPU into buckets by model, level and class, and uploaded in one writeBuffer.
//   GPU-driven culling is out of scope (task file); the CPU culls by the camera frustum
//   for the screen, never for shadows.
// - Zero instances: no render pass is opened and nothing is uploaded, so the frame is the
//   same as without this pass. `encode` allocates nothing in steady state.
import {
  type FrameContext,
  MODEL_INSTANCE_STRIDE,
  type ModelManifest,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import {
  applySharedColorViewport,
  type FrameHookPass,
  type HifiFrameContext,
} from '../frame/hifi-hooks.ts';
import type { CascadeFrame } from '../shadows/cascades.ts';
import type { ShadowCaster } from '../shadows/casters.ts';
import { type BatchOrigin, WorldOffsets } from './batch-origin.ts';
import { MODEL_LOD_BAND_OCTAVES, MODEL_LOD_THRESHOLDS_PX } from './lod.ts';
import type { ModelMaterialParams } from './material/index.ts';
import { modelMaterialRolesWord } from './material/names.ts';
import {
  MODEL_AMBIENT_GROUP,
  MODEL_GROUP,
  MODEL_MATERIAL_GROUP,
  MODEL_SHADOW_GROUP,
} from './model.wgsl.ts';
import {
  createModelCullState,
  drainRetiredModelBuffers,
  flushRetiredModelBuffers,
  type ModelCullState,
  type ModelRoleState,
  prepareModelsFrame,
} from './pass-cull.ts';
import {
  computeModelShadowCascadeMask,
  computePassShadowMask,
  drawModelsScreen,
  drawModelsScreenLit,
  drawModelsShadow,
} from './pass-draw.ts';
import {
  createModelMeshState,
  destroyModelMeshResources,
  interleaveModelVertices,
  type ModelMeshState,
  rebuildModelStore,
  resolveModelRadius,
} from './pass-mesh.ts';
import {
  createModelPipelineState,
  initModelPipelines,
  type ModelPipelineState,
  registerModelPassCaster,
  releaseModelPipelines,
  uploadModelMaterial,
} from './pass-pipelines.ts';
import {
  clearModelPassViews,
  createEmptyModelPassStats,
  createModelPassDescriptors,
  MAX_MODEL_INSTANCES,
  MAX_MODELS,
  MODEL_ROLES_WORDS,
  MODELS_PASS_ORDER,
  type ModelDrawState,
  type ModelManifestOptions,
  type ModelPassDescriptors,
  type ModelPassOptions,
  type ModelPassStats,
  type ModelSource,
  writeCraftAttitudeRoles,
} from './pass-shared.ts';

export {
  flag,
  isModelPlacementInOneillWindow,
  MAX_MODEL_INSTANCES,
  MAX_MODELS,
  MODEL_ONEILL_SEAM_MARGIN,
  MODELS_PASS_ORDER,
  type ModelManifestOptions,
  type ModelPassOptions,
  type ModelPassStats,
  type ModelSource,
  modelOneillBandPairCount,
} from './pass-shared.ts';
export { computeModelShadowCascadeMask, interleaveModelVertices };

export class ModelPass implements FrameHookPass {
  readonly name = 'models';
  readonly order = MODELS_PASS_ORDER;
  readonly prepassKind = 'opaque' as const;
  /** Most copies draw without discard; the dithered ones are few. */
  readonly prepassHasDiscard = false;

  readonly #thresholds: readonly number[];
  readonly #band: number;
  #device: GPUDevice | null = null;
  #initGen = 0;
  #ring: RingSpec | null = null;
  #materialOverride: Partial<ModelMaterialParams> | null;

  readonly #mesh: ModelMeshState;
  readonly #pipelines: ModelPipelineState = createModelPipelineState();
  readonly #cull: ModelCullState = createModelCullState();
  readonly #drawState: ModelDrawState = { vb: null, ib: null };
  readonly #rolesState: ModelRoleState = {
    roles: new Uint32Array(MODEL_ROLES_WORDS),
    rolesAny: false,
    rolesDirty: true,
    rolesBuffer: null,
  };

  #instances = new Float32Array(0);
  readonly #worldOffsets = new WorldOffsets();
  #count = 0;
  readonly #resolveRadius = (mi: number): number => resolveModelRadius(this.#mesh, mi);
  #preparedFor: GPUCommandEncoder | null = null;
  #preparedSeq: number | undefined = undefined;
  #reducedMotion = false;

  #stats: ModelPassStats = createEmptyModelPassStats();
  readonly #descs: ModelPassDescriptors = createModelPassDescriptors();

  #shadowCascadeMask = 0;
  readonly #shadowDrawable = new Uint8Array(MAX_MODELS);
  readonly #caster: ShadowCaster = this.#makeCaster();

  #makeCaster(): ShadowCaster {
    const self = this;
    return {
      name: 'models',
      get activeCascadeMask(): number {
        return self.#shadowCascadeMask;
      },
      prepareShadow: (ctx, cascades) => self.#prepareShadow(ctx, cascades),
      drawShadow: (pass, cascade) => self.#drawShadow(pass, cascade),
    };
  }

  constructor(opts: ModelPassOptions = {}) {
    this.#mesh = createModelMeshState(opts.getModel ?? null);
    this.#thresholds = opts.lodThresholdsPx ?? MODEL_LOD_THRESHOLDS_PX;
    this.#band = opts.lodBandOctaves ?? MODEL_LOD_BAND_OCTAVES;
    this.#materialOverride = opts.material ?? null;
    this.#reducedMotion = opts.reducedMotion === true;
  }

  /** Whether reduced-motion accessibility mode is enabled. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Updates reduced-motion accessibility mode (rigid models remain static). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Whether the active model shader module compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#pipelines.usingF16;
  }

  /** Number of async specialized pipeline masks currently compiling in the background. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pipelines.specPending.size;
  }

  /** Resolves once all in-flight specialized async pipeline compiles settle (or pass is destroyed). */
  waitForPendingPipelines(): Promise<void> {
    if (this.#pipelines.specPending.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.#pipelines.specWaiters.add(resolve);
    });
  }

  /**
   * Overrides colour-free material parameters (culture seed/palette, condition, province).
   * Pass `null` to revert to the active ring's seed and condition. Writes the uniform block
   * once on change, never per frame.
   */
  setMaterial(params: Partial<ModelMaterialParams> | null): void {
    this.#materialOverride = params;
    this.#uploadMaterial();
  }

  /**
   * Binds a published `ModelManifest` backed by a VRAM-capped `ModelStore` (`store.ts`).
   * Instances whose `modelIndex` addresses `manifest.models[modelIndex]` trigger lazy fetches
   * on first sight and draw directly from the store's GPU buffers with zero double-upload.
   */
  setManifest(manifest: ModelManifest | null, opts?: ModelManifestOptions): void {
    this.#mesh.manifest = manifest;
    this.#mesh.manifestOpts = opts ?? null;
    this.setModelMaterials(manifest ? manifest.models : null);
    rebuildModelStore(this.#mesh);
  }

  /**
   * Each model's material names by model index (`ModelEntry.materials`; local id i is
   * `materials[i]`), mapped to looks by material/names.ts. `setManifest` calls this; callers
   * of `setModelSource` call it themselves. Null, or a model left out, keeps the base order.
   */
  setModelMaterials(models: readonly { readonly materials: readonly string[] }[] | null): void {
    this.#rolesState.roles.fill(0, 0, MAX_MODELS + 1);
    let any = false;
    const n = models ? Math.min(models.length, MAX_MODELS) : 0;
    for (let m = 0; m < n; m++) {
      const word = modelMaterialRolesWord(models?.[m]?.materials ?? []);
      this.#rolesState.roles[m + 1] = word;
      if (word !== 0) any = true;
    }
    this.#rolesState.rolesAny = any;
    this.#rolesState.rolesDirty = true;
    this.#preparedFor = null;
  }

  /** Sets optional 3D pitch/roll/yawOffset attitude for the mounted craft model (`< 0` clears). */
  setCraftAttitude(modelIndex: number, pitchRad: number, rollRad: number, yawOffsetRad = 0): void {
    if (
      writeCraftAttitudeRoles(
        this.#rolesState.roles,
        modelIndex,
        pitchRad,
        rollRad,
        yawOffsetRad,
        this.#mesh.manifest?.models[modelIndex]?.id === 'craft/wing-suit',
      )
    ) {
      this.#rolesState.rolesDirty = true;
      this.#preparedFor = null;
    }
  }

  /** Where models come from. Clears the cached model sizes; uploaded meshes stay. */
  setModelSource(getModel: ModelSource | null): void {
    this.#mesh.getModel = getModel;
    this.#mesh.radiusKnown.fill(0);
    this.#mesh.wasmRadii.fill(-1);
  }

  /**
   * The instances to draw from now on: `count` records of MODEL_INSTANCE_STRIDE floats.
   * Copied, so the caller may reuse `packed`. Grows internal arrays only when `count`
   * exceeds what was seen before.
   */
  setInstances(packed: Float32Array, count: number, origin?: BatchOrigin): void {
    const n = Math.max(0, Math.min(Math.floor(count), MAX_MODEL_INSTANCES));
    const floats = n * MODEL_INSTANCE_STRIDE;
    if (packed.length < floats) {
      throw new Error(`setInstances: ${packed.length} floats hold fewer than ${n} instances`);
    }
    if (this.#instances.length < floats) {
      this.#instances = new Float32Array(floats);
    }
    this.#instances.set(packed.subarray(0, floats));
    this.#count = n;
    this.#worldOffsets.capture(packed, n, origin);
    this.#preparedFor = null;
    if (n === 0) this.#shadowCascadeMask = 0;
  }

  get instanceCount(): number {
    return this.#count;
  }

  /** Bitmask of shadow cascades this pass will cast into on the current frame. */
  get shadowCascadeMask(): number {
    return this.#shadowCascadeMask;
  }

  get stats(): Readonly<ModelPassStats> {
    return this.#stats;
  }

  /** Bytes of vertex and index buffers uploaded for models. */
  get meshBytes(): number {
    return this.#mesh.meshBytes + (this.#mesh.store?.stats.residentBytes ?? 0);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;
    this.#device = device;
    this.#mesh.device = device;
    this.#ring = ring;
    const isStale = (): boolean => this.#initGen !== gen || this.#device !== device;
    const ready = await initModelPipelines(
      device,
      this.#pipelines,
      this.#rolesState.roles.byteLength,
      isStale,
      () => this.destroy(),
    );
    if (!ready || isStale()) return;
    try {
      this.#rolesState.rolesBuffer = this.#pipelines.rolesBuffer;
      this.#rolesState.rolesDirty = true;
      this.#uploadMaterial();
      rebuildModelStore(this.#mesh);
      registerModelPassCaster(device, this.#pipelines, this.#caster);
    } catch (err) {
      if (this.#initGen === gen) this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#uploadMaterial();
  }

  #uploadMaterial(): void {
    const device = this.#device;
    const gen = this.#initGen;
    uploadModelMaterial(
      device,
      this.#pipelines,
      this.#ring,
      this.#materialOverride,
      () => this.#initGen !== gen || this.#device !== device,
    );
  }

  get hasPrepassWork(): boolean {
    return this.#cull.entries > 0 && this.#cull.visibleEntries > 0;
  }

  preparePrepass(ctx: FrameContext): void {
    this.#prepare(ctx);
  }

  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    this.#prepare(ctx);
    const pipes = this.#pipelines;
    const spec = pipes.specPipes.get(pipes.materialSpecMask);
    const pPrepass = spec?.pPrepass ?? pipes.pPrepass;
    const pPrepassFade = spec?.pPrepassFade ?? pipes.pPrepassFade;
    if (this.#cull.visibleEntries === 0 || !pPrepass || !pPrepassFade) return;
    const shadows = pipes.shadows;
    const ambient = pipes.ambient;
    const materialBindGroup = pipes.materialBindGroup;
    if (!shadows || !ambient || !this.#cull.bindGroup || !materialBindGroup) return;
    shadows.flush();
    pass.setBindGroup(MODEL_GROUP, this.#cull.bindGroup);
    pass.setBindGroup(MODEL_SHADOW_GROUP, shadows.bindGroup);
    // The prepass runs before the ambient pass: bind the permanent fallback (as terrain).
    pass.setBindGroup(MODEL_AMBIENT_GROUP, ambient.fallbackBindGroup);
    pass.setBindGroup(MODEL_MATERIAL_GROUP, materialBindGroup);
    drawModelsScreen(pass, pPrepass, pPrepassFade, this.#cull, this.#mesh, this.#drawState);
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    if (!ctx.frameUniforms) return;
    const useEqual = ctx.prepassRan === true;
    const shared = ctx.sharedColorPass;
    const canCoalesce = Boolean(useEqual && shared?.encoder && shared.hasDepth);
    const canStandalone = Boolean(
      ctx.colorView &&
        ctx.depthView &&
        ctx.encoder &&
        typeof ctx.encoder.beginRenderPass === 'function',
    );
    const seq = ctx.frameSeq;
    const preparedAlready = this.#preparedFor === ctx.encoder && this.#preparedSeq === seq;
    if (!preparedAlready && !canCoalesce && !canStandalone) return;

    this.#prepare(ctx);
    if (this.#cull.visibleEntries === 0) return;
    const pipes = this.#pipelines;
    const shadows = pipes.shadows;
    const ambient = pipes.ambient;
    const bindGroup = this.#cull.bindGroup;
    const materialBindGroup = pipes.materialBindGroup;
    if (!shadows || !ambient || !bindGroup || !materialBindGroup) return;
    const spec = pipes.specPipes.get(pipes.materialSpecMask);
    const solid = useEqual ? (spec?.pLitEqual ?? pipes.pLitEqual) : (spec?.pLit ?? pipes.pLit);
    // After the prepass dithered the depth, 'equal' keeps exactly its pixels: no discard.
    const fade = useEqual
      ? (spec?.pLitEqual ?? pipes.pLitEqual)
      : (spec?.pLitFade ?? pipes.pLitFade);
    if (!solid || !fade) return;
    const solidMacro = useEqual ? (spec?.pLitMacroEqual ?? null) : (spec?.pLitMacro ?? null);
    const fadeMacro = useEqual ? (spec?.pLitMacroEqual ?? null) : (spec?.pLitMacroFade ?? null);

    if (!canCoalesce && !canStandalone) return;

    shadows.flush();
    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setBindGroup(MODEL_GROUP, bindGroup);
      shared.encoder.setBindGroup(MODEL_SHADOW_GROUP, shadows.bindGroup);
      shared.encoder.setBindGroup(MODEL_AMBIENT_GROUP, ambient.bindGroup);
      shared.encoder.setBindGroup(MODEL_MATERIAL_GROUP, materialBindGroup);
      this.#stats.drawsLit = drawModelsScreenLit(
        shared.encoder,
        solid,
        fade,
        solidMacro,
        fadeMacro,
        this.#cull,
        this.#mesh,
        this.#drawState,
      );
      return;
    }

    if (!canStandalone) return;
    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#descs.color.view = ctx.colorView;
      let desc: GPURenderPassDescriptor;
      if (useEqual) {
        this.#descs.depthReadOnly.view = ctx.depthView;
        desc = this.#descs.passDescEqual;
      } else {
        this.#descs.depth.view = ctx.depthView;
        desc = this.#descs.passDesc;
      }
      pass = ctx.encoder.beginRenderPass(desc);
      applySharedColorViewport(
        pass,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setBindGroup(MODEL_GROUP, bindGroup);
      pass.setBindGroup(MODEL_SHADOW_GROUP, shadows.bindGroup);
      pass.setBindGroup(MODEL_AMBIENT_GROUP, ambient.bindGroup);
      pass.setBindGroup(MODEL_MATERIAL_GROUP, materialBindGroup);
      this.#stats.drawsLit = drawModelsScreenLit(
        pass,
        solid,
        fade,
        solidMacro,
        fadeMacro,
        this.#cull,
        this.#mesh,
        this.#drawState,
      );
    } finally {
      try {
        pass?.end();
      } finally {
        clearModelPassViews(this.#descs);
      }
    }
  }

  destroy(): void {
    this.#initGen++;
    destroyModelMeshResources(this.#mesh);
    this.#mesh.device = null;
    drainRetiredModelBuffers(this.#cull);
    this.#rolesState.rolesBuffer = null;
    releaseModelPipelines(this.#pipelines);
    this.#drawState.vb = null;
    this.#drawState.ib = null;
    this.#device = null;
    this.#ring = null;
    this.#preparedFor = null;
    this.#preparedSeq = undefined;
    this.#cull.entries = 0;
    this.#cull.visibleEntries = 0;
    this.#shadowCascadeMask = 0;
    clearModelPassViews(this.#descs);
  }

  /** Sorts the instances into buckets and uploads them, once per frame (per encoder). */
  #prepare(ctx: FrameContext): void {
    const seq = (ctx as HifiFrameContext).frameSeq;
    if (this.#preparedFor === ctx.encoder && this.#preparedSeq === seq) return;
    this.#preparedFor = ctx.encoder;
    this.#preparedSeq = seq;
    flushRetiredModelBuffers(this.#cull);
    this.#stats.drawsShadow = 0;
    this.#cull.entries = 0;
    this.#cull.visibleEntries = 0;
    this.#cull.maxModel = -1;
    this.#cull.hasMacroOnlyBuckets = false;
    const n = this.#count;
    const device = this.#device;
    const groupLayout = this.#pipelines.groupLayout;
    this.#stats.instances = n;
    if (
      n === 0 ||
      !device ||
      (!this.#mesh.getModel && !this.#mesh.store) ||
      !groupLayout ||
      !ctx.frameUniforms
    ) {
      this.#publish(0);
      return;
    }
    // Rebase before culling so shadows, LOD and the screen upload agree.
    this.#worldOffsets.rebase(this.#instances, ctx.view, ctx.ring.circumferenceM);
    const t0 = prepareModelsFrame(
      ctx,
      device,
      groupLayout,
      this.#cull,
      this.#mesh,
      this.#rolesState,
      this.#instances,
      n,
      this.#thresholds,
      this.#band,
      this.#resolveRadius,
    );
    this.#publish(t0);
  }

  #publish(t0: number): void {
    const s = this.#stats;
    s.entries = this.#cull.entries;
    s.visible = this.#cull.visibleEntries;
    s.meshes = this.#mesh.meshes.size + (this.#mesh.store?.stats.residentModels ?? 0);
    s.prepareCpuMs = t0 > 0 ? performance.now() - t0 : 0;
    if (this.#cull.entries === 0) {
      s.drawsLit = 0;
      s.drawsShadow = 0;
    }
  }

  #prepareShadow(ctx: FrameContext, cascades: CascadeFrame): void {
    this.#shadowCascadeMask = 0;
    this.#prepare(ctx);
    if (
      this.#cull.entries === 0 ||
      this.#cull.maxModel < 0 ||
      !this.#pipelines.pShadow ||
      !this.#pipelines.pShadowFade ||
      !this.#cull.bindGroup
    ) {
      return;
    }
    this.#shadowCascadeMask = computePassShadowMask(
      cascades,
      this.#cull,
      this.#mesh,
      this.#instances,
      this.#count,
      this.#shadowDrawable,
    );
  }

  #drawShadow(pass: GPURenderPassEncoder, cascade: number): void {
    if (
      this.#cull.entries === 0 ||
      !this.#pipelines.pShadow ||
      !this.#pipelines.pShadowFade ||
      !this.#cull.bindGroup ||
      (this.#shadowCascadeMask & (1 << cascade)) === 0
    ) {
      return;
    }
    this.#stats.drawsShadow += drawModelsShadow(
      pass,
      this.#pipelines.pShadow,
      this.#pipelines.pShadowFade,
      this.#cull.bindGroup,
      this.#cull,
      this.#mesh,
      this.#drawState,
    );
  }
}

export function createModelPass(opts?: ModelPassOptions): ModelPass {
  return new ModelPass(opts);
}

const factory: RenderPassFactory = () => new ModelPass() as RenderPass;
export default factory;
