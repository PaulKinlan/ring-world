// Auto-discovered M3-D cave interior skylight shafts, bounce, and torch/suit-lamp lighting pass
// (`?flags=caves-lighting`, docs/tasks/render-caves-lighting.md, docs/design/16-caves-and-underground.md).

import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { featureLevelOf } from '../device/device.ts';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  READ_ONLY_DEPTH_STENCIL,
} from '../frame/hifi-hooks.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import cavesLightingBodyWgsl from './caves-lighting.wgsl?raw';
import {
  createCaveGpuUniformPrepScratch,
  prepareCaveGpuUniforms,
  SOA_UNIFORM_BYTES,
  SOA_UNIFORM_FLOATS,
  SOA_VEIL_OFFSET,
} from './gpu-uniforms.ts';
import { CAVES_LIGHTING_COMPOSITE_SHADER_WGSL, HalfResCompositeState } from './half-res.ts';
import {
  CAVES_LIGHTING_FLAG,
  CAVES_LIGHTING_PASS_ORDER,
  CAVES_LIGHTING_UNIFORM_FLOATS,
  type CaveLightingPackParams,
  type CavePointLightInput,
  type CaveShaftInput,
  createCaveLightingPackResult,
  packCaveLightingUniformsInto,
  type SuitHeadlampState,
} from './types.ts';

const CAVE_SPEC_SLOT_COUNT = 24;
const CAVE_TIME_WRAP_S = 3600;

// Numeric WebGPU spec bitflags so headless / Node callers without WebGPU globals run cleanly.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x8;
const GPU_USAGE_UNIFORM = 0x40;

export { CAVES_LIGHTING_COMPOSITE_SHADER_WGSL };

/**
 * Overflow-safe along-ring arc coordinate wrapped into `[0, circ)` using `TILE_BASE_M` modular
 * arithmetic so extreme tile indices (`ts0 = 5 * 2 ** 1018`) stay exact without `absS` overflow.
 */
export function wrapCavesLightingAbsS(
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circ: number,
): number {
  if (
    !(circ > 0) ||
    !Number.isFinite(circ) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return 0;
  }
  const tilesPerCirc = circ / TILE_BASE_M;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0 && Number.isInteger(tilesPerCirc)) {
    const wrappedTiles = floorMod(pos.ts0, tilesPerCirc);
    const wrapped = floorMod(wrappedTiles * TILE_BASE_M + pos.s, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
  }
  const direct = absS(pos as RingPos);
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
  }
  const reducedTiles = floorMod(pos.ts0, circ);
  const wrapped = floorMod(reducedTiles * TILE_BASE_M + pos.s, circ);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
}

const CL_F32_ALIASES = [
  'alias clf = f32;',
  'alias clv3 = vec3<f32>;',
  'alias clv4 = vec4<f32>;',
].join('\n');
const CL_F16_ALIASES = [
  'enable f16;',
  'alias clf = f16;',
  'alias clv3 = vec3<f16>;',
  'alias clv4 = vec4<f16>;',
].join('\n');

/** Feature flag gating this pass (`?flags=caves-lighting`, OFF by default). */
export const flag = CAVES_LIGHTING_FLAG;

/** Builds `CavesLightingPass` WGSL source with optional `shader-f16` color-ALU precision. */
export function buildCavesLightingShaderWgsl(useF16 = false): string {
  return `${useF16 ? CL_F16_ALIASES : CL_F32_ALIASES}\n${FRAME_UNIFORMS_WGSL}\n${cavesLightingBodyWgsl}`;
}

/** Exported composed `f32` WGSL source for static shader checks and diagnostics. */
export const CAVES_LIGHTING_SHADER_WGSL = buildCavesLightingShaderWgsl(false);

/** Exported composed `shader-f16` WGSL source for hardware f16 diagnostics. */
export const CAVES_LIGHTING_SHADER_F16_WGSL = buildCavesLightingShaderWgsl(true);

export { CAVES_LIGHTING_PASS_ORDER };

export interface CavesLightingPassOptions {
  readonly reducedMotion?: boolean;
}

interface MutableCaveLightingPackParams {
  camAbsS: number;
  camU: number;
  camH: number;
  camFwdX: number;
  camFwdY: number;
  camFwdZ: number;
  circumferenceM: number;
  ringRadiusM: number;
  timeS: number;
  depthBelowM: number;
  enclosure: number;
  skyLight: number;
  sunVisible: number;
  sunRgb: readonly [number, number, number];
  shafts: readonly CaveShaftInput[];
  pointLights: readonly CavePointLightInput[];
  headlamp: SuitHeadlampState;
}

export class CavesLightingPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'caves-lighting';
  readonly order = CAVES_LIGHTING_PASS_ORDER;

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #module: GPUShaderModule | null = null;
  #pipeLayout: GPUPipelineLayout | null = null;
  readonly #specPipelines: Array<GPURenderPipeline | null> = new Array(CAVE_SPEC_SLOT_COUNT).fill(
    null,
  );
  readonly #specPending: boolean[] = new Array(CAVE_SPEC_SLOT_COUNT).fill(false);
  readonly #roSpecPipelines: Array<GPURenderPipeline | null> = new Array(CAVE_SPEC_SLOT_COUNT).fill(
    null,
  );
  readonly #roSpecPending: boolean[] = new Array(CAVE_SPEC_SLOT_COUNT).fill(false);
  readonly #pendingSpecPromises = new Set<Promise<void>>();
  #destroyWaiter: Promise<void> | null = null;
  #resolveDestroyWaiter: (() => void) | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  readonly #halfRes = new HalfResCompositeState();
  #ring: RingSpec | null = null;
  #initGen = 0;
  #usingF16 = false;
  #reducedMotion: boolean;

  #surfaceHeightM: number | null = null;
  #enclosure = 0;
  #shafts: readonly CaveShaftInput[] = [];
  #pointLights: readonly CavePointLightInput[] = [];
  #headlamp: SuitHeadlampState = {
    enabled: false,
    radiusM: 28,
    intensity: 1.4,
    colorRgb: [1.0, 0.94, 0.85],
    focus: 0.4,
  };

  // Pre-allocated scratch (zero per-frame heap allocations).
  readonly #packScratch = new Float32Array(CAVES_LIGHTING_UNIFORM_FLOATS);
  readonly #uniforms = new Float32Array(SOA_UNIFORM_FLOATS);
  readonly #uniformWords = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    this.#uniforms.length,
  );
  readonly #uploadedUniformWords = new Uint32Array(SOA_UNIFORM_FLOATS);
  #uploadedUniformValid = false;
  readonly #prepScratch = createCaveGpuUniformPrepScratch();
  readonly #packResult = createCaveLightingPackResult();
  readonly #packParams: MutableCaveLightingPackParams;
  readonly #lightSample = createLightSample();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** True when the last encoded frame emitted draw calls; false when fast-path skipped. */
  lastActive = false;

  /** Number of active shafts + point lights submitted on the last drawn frame. */
  lastActiveShafts = 0;
  lastActivePointLights = 0;
  lastCoalesced = false;
  lastHalfRes = false;
  lastUploadedBytes = 0;

  constructor(opts: CavesLightingPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#packParams = {
      camAbsS: 0,
      camU: 0,
      camH: 0,
      camFwdX: 1,
      camFwdY: 0,
      camFwdZ: 0,
      circumferenceM: 1,
      ringRadiusM: 1,
      timeS: 0,
      depthBelowM: 0,
      enclosure: 0,
      skyLight: 0,
      sunVisible: 0,
      sunRgb: [1, 1, 1],
      shafts: this.#shafts,
      pointLights: this.#pointLights,
      headlamp: this.#headlamp,
    };
    this.#passDesc = {
      label: 'caves-lighting',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Waits for any in-flight specialized pipeline compilations to settle cleanly. */
  async waitForPendingPipelines(): Promise<void> {
    const gen = this.#initGen;
    while (this.#pendingSpecPromises.size > 0 && gen === this.#initGen) {
      if (!this.#destroyWaiter) {
        this.#destroyWaiter = new Promise<void>((resolve) => {
          this.#resolveDestroyWaiter = resolve;
        });
      }
      await Promise.race([Promise.all([...this.#pendingSpecPromises]), this.#destroyWaiter]);
    }
  }

  /** Pushes current surface height (m) and cave enclosure `[0, 1]` (`null` falls back to `h = 0`). */
  setCaveContext(surfaceHeightM: number | null, enclosure = 0): void {
    this.#surfaceHeightM =
      surfaceHeightM !== null && Number.isFinite(surfaceHeightM) ? surfaceHeightM : null;
    this.#enclosure = Number.isFinite(enclosure) ? Math.max(0, Math.min(1, enclosure)) : 0;
  }

  /** Updates active sinkhole/mouth/starwell skylight shafts (`[]` clears). */
  setShafts(shafts: readonly CaveShaftInput[]): void {
    this.#shafts = shafts;
  }

  /** Updates placed cave torches, flares, or beacons (`[]` clears). */
  setPointLights(lights: readonly CavePointLightInput[]): void {
    this.#pointLights = lights;
  }

  /** Enables or configures the player's camera-attached suit headlamp. */
  setSuitHeadlamp(state: Partial<SuitHeadlampState> & { readonly enabled: boolean }): void {
    this.#headlamp = {
      enabled: state.enabled,
      radiusM: state.radiusM ?? this.#headlamp.radiusM,
      intensity: state.intensity ?? this.#headlamp.intensity,
      colorRgb: state.colorRgb ?? this.#headlamp.colorRgb,
      focus: state.focus ?? this.#headlamp.focus,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;
    this.#ring = ring;

    const wantsF16 =
      typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const layout = device.createBindGroupLayout({
      label: 'caves-lighting',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        sceneDepthLayoutEntry(device, 2, GPU_STAGE_FRAGMENT),
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

    const compileMain = async (
      useF16: boolean,
    ): Promise<{ module: GPUShaderModule; pipeline: GPURenderPipeline }> => {
      const nextModule = device.createShaderModule({
        label: useF16 ? 'caves-lighting.f16' : 'caves-lighting',
        code: adaptSceneDepthWgsl(
          useF16 ? CAVES_LIGHTING_SHADER_F16_WGSL : CAVES_LIGHTING_SHADER_WGSL,
          featureLevelOf(device),
          ['depthTex'],
        ),
      });
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'caves-lighting',
        layout: pipelineLayout,
        vertex: { module: nextModule, entryPoint: 'vs' },
        fragment: {
          module: nextModule,
          entryPoint: 'fs',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };
      const nextPipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(pipelineDesc)
          : device.createRenderPipeline(pipelineDesc);
      return { module: nextModule, pipeline: nextPipeline };
    };

    let usingF16 = wantsF16;
    let compiled: { module: GPUShaderModule; pipeline: GPURenderPipeline };
    try {
      compiled = await compileMain(wantsF16);
    } catch (err) {
      if (!wantsF16 || gen !== this.#initGen) {
        throw err;
      }
      usingF16 = false;
      compiled = await compileMain(false);
    }
    const { module, pipeline } = compiled;

    if (gen !== this.#initGen) return;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'caves-lighting-uniforms',
        size: SOA_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      try {
        paramsBuffer?.destroy();
      } catch {
        // Ignore lost-device cleanup error.
      }
      this.destroy();
      throw err;
    }

    if (gen !== this.#initGen) {
      try {
        paramsBuffer.destroy();
      } catch {
        // Ignore lost-device cleanup error.
      }
      return;
    }

    this.#device = device;
    this.#layout = layout;
    this.#module = module;
    this.#pipeLayout = pipelineLayout;
    this.#paramsBuffer = paramsBuffer;
    this.#pipeline = pipeline;
    this.#usingF16 = usingF16;
    this.#uploadedUniformValid = false;
    this.lastUploadedBytes = 0;
  }

  #selectPipeline(
    hasPoints: boolean,
    shaftMode: 0 | 1 | 2,
    hasBounce: boolean,
    hasStarwell: boolean,
    readOnlyDepth: boolean,
  ): GPURenderPipeline | null {
    const base = this.#pipeline;
    const sw = shaftMode > 0 && hasStarwell ? 1 : 0;
    const slot = ((((hasPoints ? 1 : 0) * 3 + shaftMode) * 2 + (hasBounce ? 1 : 0)) << 1) | sw;
    const cache = readOnlyDepth ? this.#roSpecPipelines : this.#specPipelines;
    const pending = readOnlyDepth ? this.#roSpecPending : this.#specPending;
    const cached = cache[slot];
    if (cached) return cached;

    const device = this.#device;
    const mod = this.#module;
    const pipeLayout = this.#pipeLayout;
    if (device && mod && pipeLayout && !pending[slot]) {
      pending[slot] = true;
      const gen = this.#initGen;
      const suffix = readOnlyDepth ? '-ro' : '';
      const desc: GPURenderPipelineDescriptor = {
        label: `caves-lighting-${hasPoints ? 1 : 0}-${shaftMode}-${hasBounce ? 1 : 0}-${sw}${suffix}`,
        layout: pipeLayout,
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          constants: {
            CL_USE_SPEC: 1,
            CL_HAS_POINTS: hasPoints ? 1 : 0,
            CL_SHAFT_MODE: shaftMode,
            CL_HAS_BOUNCE: hasBounce ? 1 : 0,
            CL_HAS_STARWELL: sw,
          },
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        ...(readOnlyDepth ? { depthStencil: READ_ONLY_DEPTH_STENCIL } : {}),
      };
      if (typeof device.createRenderPipelineAsync === 'function') {
        const specPromise: Promise<void> = device.createRenderPipelineAsync(desc).then(
          (pipe) => {
            this.#pendingSpecPromises.delete(specPromise);
            if (this.#initGen === gen) {
              cache[slot] = pipe;
              pending[slot] = false;
            }
          },
          () => {
            this.#pendingSpecPromises.delete(specPromise);
            if (this.#initGen === gen) {
              pending[slot] = false;
            }
            // Retain base / standalone fallback safely if async specialization fails.
          },
        );
        this.#pendingSpecPromises.add(specPromise);
      } else {
        cache[slot] = device.createRenderPipeline(desc);
        pending[slot] = false;
        return cache[slot];
      }
    }
    return readOnlyDepth ? null : base;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastActive = false;
    this.lastActiveShafts = 0;
    this.lastActivePointLights = 0;
    this.lastCoalesced = false;
    this.lastHalfRes = false;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring ?? ctx?.ring;
    if (
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !Number.isFinite(ring.circumferenceM) ||
      ring.circumferenceM <= 0 ||
      !Number.isFinite(ring.widthM) ||
      ring.widthM <= 0
    ) {
      return;
    }

    const camAbsS = wrapCavesLightingAbsS(ctx.view, ring.circumferenceM);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const rawTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const safeTimeS = this.#reducedMotion ? 0 : floorMod(rawTimeS, CAVE_TIME_WRAP_S);

    const depthBelowM =
      this.#surfaceHeightM !== null ? Math.max(0, this.#surfaceHeightM - camH) : Math.max(0, -camH);

    const light = frameLightAtInto(
      ring,
      camAbsS,
      camU,
      safeTimeS,
      this.#lightSample,
      this.#cylinderSources,
    );
    const starTint = ring.star.colorRGB;
    const yaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
    const pitch = Number.isFinite(ctx.view.pitch) ? ctx.view.pitch : 0;
    const cp = Math.cos(pitch);

    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const sp = Math.sin(pitch);

    const packParams = this.#packParams;
    packParams.camAbsS = camAbsS;
    packParams.camU = camU;
    packParams.camH = camH;
    packParams.camFwdX = cp * cy;
    packParams.camFwdY = cp * sy;
    packParams.camFwdZ = sp;
    packParams.circumferenceM = ring.circumferenceM;
    packParams.ringRadiusM = ring.radiusM;
    packParams.timeS = safeTimeS;
    packParams.depthBelowM = depthBelowM;
    packParams.enclosure = this.#enclosure;
    packParams.skyLight = light.skyLight;
    packParams.sunVisible = light.sunVisible;
    packParams.sunRgb = starTint;
    packParams.shafts = this.#shafts;
    packParams.pointLights = this.#pointLights;
    packParams.headlamp = this.#headlamp;

    const packed = packCaveLightingUniformsInto(
      this.#packScratch,
      packParams as CaveLightingPackParams,
      this.#packResult,
    );

    if (!packed.shouldDraw) {
      return;
    }

    const prep = prepareCaveGpuUniforms(
      this.#packScratch,
      this.#uniforms,
      this.#prepScratch,
      ctx,
      packed.activeShaftCount,
      packed.activePointCount,
      this.#reducedMotion,
      this.#headlamp.enabled,
      cp * cy,
      cp * sy,
      sp,
      -sy,
      cy,
      -sp * cy,
      -sp * sy,
      cp,
    );
    const activeShafts = prep.activeShafts;
    const activePoints = prep.activePoints;
    const activeStarwells = prep.activeStarwells;

    const hasBounce = (this.#uniforms[2] ?? 0) > 0.002;
    const hasVeil = (this.#uniforms[SOA_VEIL_OFFSET + 1] ?? 0) > 0.001;
    if (activeShafts === 0 && activePoints === 0 && !hasBounce && !hasVeil) {
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const shaftMode: 0 | 1 | 2 = activeShafts === 0 ? 0 : activeShafts <= 4 ? 1 : 2;
    const sharedHasEncoder = Boolean(shared?.encoder);
    const sharedNeedsRo = Boolean(shared?.hasDepth && shared.hasReadOnlyDepth);
    const sharedCanCoalesce = Boolean(sharedHasEncoder && (!shared?.hasDepth || sharedNeedsRo));
    let roPipeline: GPURenderPipeline | null = null;
    if (sharedCanCoalesce && sharedNeedsRo) {
      roPipeline = this.#selectPipeline(
        activePoints > 0,
        shaftMode,
        hasBounce,
        activeStarwells > 0,
        true,
      );
    }
    const useShared = Boolean(sharedCanCoalesce && (!sharedNeedsRo || roPipeline));
    if (
      !ctx.frameUniforms ||
      !ctx.depthView ||
      !this.#layout ||
      (!useShared && (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function'))
    ) {
      return;
    }

    const activePipeline =
      (sharedNeedsRo && useShared
        ? roPipeline
        : this.#selectPipeline(
            activePoints > 0,
            shaftMode,
            hasBounce,
            activeStarwells > 0,
            false,
          )) ?? pipeline;

    const targets = hifiCtx.targets;
    const rawInternalW = targets?.internalWidth;
    const rawInternalH = targets?.internalHeight;
    const targetW =
      rawInternalW !== undefined && Number.isFinite(rawInternalW) && rawInternalW >= 1
        ? Math.floor(rawInternalW)
        : Number.isFinite(ctx.width) && ctx.width >= 1
          ? Math.floor(ctx.width)
          : 0;
    const targetH =
      rawInternalH !== undefined && Number.isFinite(rawInternalH) && rawInternalH >= 1
        ? Math.floor(rawInternalH)
        : Number.isFinite(ctx.height) && ctx.height >= 1
          ? Math.floor(ctx.height)
          : 0;

    const halfInfo = !useShared ? this.#halfRes.prepare(device, targetW, targetH) : null;
    this.#uniforms[SOA_VEIL_OFFSET + 3] = halfInfo ? 2 : 1;

    let uniformDirty = !this.#uploadedUniformValid;
    if (!uniformDirty) {
      for (let i = 0; i < SOA_UNIFORM_FLOATS; i++) {
        if (this.#uniformWords[i] !== this.#uploadedUniformWords[i]) {
          uniformDirty = true;
          break;
        }
      }
    }
    if (uniformDirty) {
      device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);
      this.#uploadedUniformWords.set(this.#uniformWords);
      this.#uploadedUniformValid = true;
      this.lastUploadedBytes = SOA_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      this.#bindGroup = device.createBindGroup({
        label: 'caves-lighting',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: sceneDepthView(device, ctx.depthView) },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    if (useShared && shared) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(activePipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3);
      this.lastActive = true;
      this.lastActiveShafts = activeShafts;
      this.lastActivePointLights = activePoints;
      this.lastCoalesced = true;
      return;
    }

    if (halfInfo) {
      this.#halfRes.encode(
        device,
        ctx.encoder,
        ctx.colorView,
        ctx.depthView,
        this.#passDesc,
        this.#colorAttachment,
        activePipeline,
        this.#bindGroup,
        halfInfo,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      this.lastActive = true;
      this.lastActiveShafts = activeShafts;
      this.lastActivePointLights = activePoints;
      this.lastHalfRes = true;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(activePipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastActive = true;
    this.lastActiveShafts = activeShafts;
    this.lastActivePointLights = activePoints;
  }

  destroy(): void {
    this.#initGen++;
    this.#pendingSpecPromises.clear();
    this.#resolveDestroyWaiter?.();
    this.#resolveDestroyWaiter = null;
    this.#destroyWaiter = null;
    try {
      this.#paramsBuffer?.destroy();
    } catch {
      // Ignore lost-device destroy errors so remaining handles still clear.
    }
    this.#halfRes.destroy();
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#module = null;
    this.#pipeLayout = null;
    this.#specPipelines.fill(null);
    this.#specPending.fill(false);
    this.#roSpecPipelines.fill(null);
    this.#roSpecPending.fill(false);
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.#uploadedUniformValid = false;
    this.lastActive = false;
    this.lastActiveShafts = 0;
    this.lastActivePointLights = 0;
    this.lastCoalesced = false;
    this.lastHalfRes = false;
    this.lastUploadedBytes = 0;
  }
}

const createCavesLightingPass: RenderPassFactory = () => new CavesLightingPass();
export default createCavesLightingPass;
