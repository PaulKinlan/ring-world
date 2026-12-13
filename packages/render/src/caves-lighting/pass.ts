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
import {
  applySharedColorViewport,
  type HifiFrameContext,
  READ_ONLY_DEPTH_STENCIL,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import cavesLightingBodyWgsl from './caves-lighting.wgsl?raw';
import cavesLightingCompositeWgsl from './composite.wgsl?raw';
import {
  CAVES_LIGHTING_FLAG,
  CAVES_LIGHTING_PASS_ORDER,
  CAVES_LIGHTING_UNIFORM_FLOATS,
  type CaveLightingPackParams,
  type CavePointLightInput,
  type CaveShaftInput,
  computeSubterraneanSkyVeil,
  createCaveLightingPackResult,
  MAX_CAVE_POINT_LIGHTS,
  MAX_CAVE_SHAFTS,
  packCaveLightingUniformsInto,
  type SuitHeadlampState,
} from './types.ts';

const SOA_UNIFORM_FLOATS = 37 * 4;
const SOA_UNIFORM_BYTES = SOA_UNIFORM_FLOATS * Float32Array.BYTES_PER_ELEMENT;
const SHAFT_ORIGIN_OFFSET = 12;
const SHAFT_META_OFFSET = 44;
const POINT_POS_OFFSET = 76;
const POINT_COLOR_OFFSET = 92;
const SOA_PT_X_OFFSET = 8;
const SOA_PT_Y_OFFSET = 12;
const SOA_PT_Z_OFFSET = 16;
const SOA_PT_INV_R2_OFFSET = 20;
const SOA_PT_R_OFFSET = 24;
const SOA_PT_G_OFFSET = 28;
const SOA_PT_B_OFFSET = 32;
const SOA_PT_MINDIST_OFFSET = 36;
const SOA_BATCH0_OFFSET = 40;
const SOA_BATCH_STRIDE = 48;
const SOA_LAMP_FWD_OFFSET = 136;
const SOA_PT_FOCUS_OFFSET = 140;
const SOA_VEIL_OFFSET = 144;
const LOG2_E = Math.LOG2E;
const TWO_PI = Math.PI * 2;
const MAX_CAVE_LIGHT_DIST_M = 360;
const CAVE_SPEC_SLOT_COUNT = 24;
const CAVE_TIME_WRAP_S = 3600;

// Numeric WebGPU spec bitflags so headless / Node callers without WebGPU globals run cleanly.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_TEXTURE_BINDING = 0x04;
const GPU_USAGE_COPY_DST = 0x8;
const GPU_USAGE_RENDER_ATTACHMENT = 0x10;
const GPU_USAGE_UNIFORM = 0x40;
const HALF_RES_AREA_THRESHOLD = 1280 * 720;

function clampF16Max(v: number, maxVal: number): number {
  return Number.isFinite(v) && v > 0 ? Math.min(v, maxVal) : 0;
}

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

/** Exported bilateral depth-aware upsample WGSL source for standalone >720p frames. */
export const CAVES_LIGHTING_COMPOSITE_SHADER_WGSL = cavesLightingCompositeWgsl;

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
  #compLayout: GPUBindGroupLayout | null = null;
  #compPipeLayout: GPUPipelineLayout | null = null;
  #compModule: GPUShaderModule | null = null;
  #compPipeline: GPURenderPipeline | null = null;
  #compBindGroup: GPUBindGroup | null = null;
  #boundCompDepthView: GPUTextureView | null = null;
  #boundCompHalfView: GPUTextureView | null = null;
  #halfTex: GPUTexture | null = null;
  #halfView: GPUTextureView | null = null;
  #halfW = 0;
  #halfH = 0;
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
  readonly #pointScratch = new Float32Array(MAX_CAVE_POINT_LIGHTS * 9);
  readonly #pointDist = new Float32Array(MAX_CAVE_POINT_LIGHTS);
  readonly #shaftScratch = new Float32Array(MAX_CAVE_SHAFTS * 12);
  readonly #shaftDist = new Float32Array(MAX_CAVE_SHAFTS);
  readonly #orderScratch = new Uint8Array(Math.max(MAX_CAVE_SHAFTS, MAX_CAVE_POINT_LIGHTS));
  readonly #packResult = createCaveLightingPackResult();
  readonly #prepResult = { activeShafts: 0, activePoints: 0, activeStarwells: 0 };
  readonly #packParams: MutableCaveLightingPackParams;
  readonly #lightSample = createLightSample();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #halfAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0, g: 0, b: 0, a: 0 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;
  readonly #halfPassDesc: GPURenderPassDescriptor;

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
    this.#halfPassDesc = {
      label: 'caves-lighting-half',
      colorAttachments: [this.#halfAttachment],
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
        { binding: 2, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

    const compileMain = async (
      useF16: boolean,
    ): Promise<{ module: GPUShaderModule; pipeline: GPURenderPipeline }> => {
      const nextModule = device.createShaderModule({
        label: useF16 ? 'caves-lighting.f16' : 'caves-lighting',
        code: useF16 ? CAVES_LIGHTING_SHADER_F16_WGSL : CAVES_LIGHTING_SHADER_WGSL,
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

  #ensureCompositePipeline(device: GPUDevice): GPURenderPipeline | null {
    if (this.#compPipeline) return this.#compPipeline;
    if (typeof device.createRenderPipeline !== 'function') return null;
    try {
      const compLayout =
        this.#compLayout ??
        device.createBindGroupLayout({
          label: 'caves-lighting-composite',
          entries: [
            { binding: 0, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'depth' } },
            { binding: 1, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
          ],
        });
      const compPipeLayout =
        this.#compPipeLayout ?? device.createPipelineLayout({ bindGroupLayouts: [compLayout] });
      const compModule =
        this.#compModule ??
        device.createShaderModule({
          label: 'caves-lighting-composite',
          code: CAVES_LIGHTING_COMPOSITE_SHADER_WGSL,
        });
      const compPipeline = device.createRenderPipeline({
        label: 'caves-lighting-composite',
        layout: compPipeLayout,
        vertex: { module: compModule, entryPoint: 'vs' },
        fragment: {
          module: compModule,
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
      });
      this.#compLayout = compLayout;
      this.#compPipeLayout = compPipeLayout;
      this.#compModule = compModule;
      this.#compPipeline = compPipeline;
      return compPipeline;
    } catch {
      return null;
    }
  }

  #ensureHalfTarget(device: GPUDevice, halfW: number, halfH: number): GPUTextureView | null {
    if (this.#halfTex && this.#halfView && this.#halfW === halfW && this.#halfH === halfH) {
      return this.#halfView;
    }
    try {
      this.#halfTex?.destroy();
    } catch {
      // Ignore lost-device cleanup error.
    }
    this.#halfTex = null;
    this.#halfView = null;
    this.#halfW = 0;
    this.#halfH = 0;
    this.#compBindGroup = null;
    this.#boundCompHalfView = null;
    try {
      const tex = device.createTexture({
        label: 'caves-lighting-half',
        size: { width: halfW, height: halfH, depthOrArrayLayers: 1 },
        format: SCENE_COLOR_FORMAT,
        usage: GPU_USAGE_TEXTURE_BINDING | GPU_USAGE_RENDER_ATTACHMENT,
      });
      const view = tex.createView();
      this.#halfTex = tex;
      this.#halfView = view;
      this.#halfW = halfW;
      this.#halfH = halfH;
      return view;
    } catch {
      return null;
    }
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

    const prep = this.#prepareGpuUniforms(
      ctx,
      packed.activeShaftCount,
      packed.activePointCount,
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

    let compPipeline: GPURenderPipeline | null = null;
    let halfView: GPUTextureView | null = null;
    let halfW = 0;
    let halfH = 0;
    if (
      !useShared &&
      targetW * targetH > HALF_RES_AREA_THRESHOLD &&
      typeof device.createTexture === 'function'
    ) {
      compPipeline = this.#ensureCompositePipeline(device);
      if (compPipeline) {
        halfW = Math.max(1, (targetW + 1) >> 1);
        halfH = Math.max(1, (targetH + 1) >> 1);
        halfView = this.#ensureHalfTarget(device, halfW, halfH);
      }
    }
    const useHalfRes = Boolean(compPipeline && halfView);
    this.#uniforms[SOA_VEIL_OFFSET + 3] = useHalfRes ? 2 : 1;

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
          { binding: 2, resource: ctx.depthView },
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

    if (useHalfRes && compPipeline && halfView && this.#compLayout) {
      if (
        !this.#compBindGroup ||
        this.#boundCompDepthView !== ctx.depthView ||
        this.#boundCompHalfView !== halfView
      ) {
        this.#compBindGroup = device.createBindGroup({
          label: 'caves-lighting-composite',
          layout: this.#compLayout,
          entries: [
            { binding: 0, resource: ctx.depthView },
            { binding: 1, resource: halfView },
          ],
        });
        this.#boundCompDepthView = ctx.depthView;
        this.#boundCompHalfView = halfView;
      }

      let halfRp: GPURenderPassEncoder | null = null;
      try {
        this.#halfAttachment.view = halfView;
        halfRp = ctx.encoder.beginRenderPass(this.#halfPassDesc);
        applySharedColorViewport(halfRp, halfW, halfH, halfW, halfH);
        halfRp.setPipeline(activePipeline);
        halfRp.setBindGroup(0, this.#bindGroup);
        halfRp.draw(3);
      } finally {
        try {
          halfRp?.end();
        } finally {
          this.#halfAttachment.view = undefined as unknown as GPUTextureView;
        }
      }

      let compRp: GPURenderPassEncoder | null = null;
      try {
        this.#colorAttachment.view = ctx.colorView;
        compRp = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          compRp,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        compRp.setPipeline(compPipeline);
        compRp.setBindGroup(0, this.#compBindGroup);
        compRp.draw(3);
      } finally {
        try {
          compRp?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        }
      }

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

  /**
   * Bakes torch pulse weights, culls frustum-invisible spheres/cylinders conservatively,
   * and sorts surviving point lights and shafts closest-first for early GPU break exits.
   */
  #prepareGpuUniforms(
    ctx: FrameContext,
    rawShaftCount: number,
    rawPointCount: number,
    fx: number,
    fy: number,
    fz: number,
    rx: number,
    ry: number,
    ux: number,
    uy: number,
    uz: number,
  ): { activeShafts: number; activePoints: number; activeStarwells: number } {
    const src = this.#packScratch;
    const dst = this.#uniforms;
    dst.fill(0);

    const rawFov = ctx.view.fovRad;
    const frustumEnabled =
      ctx.width >= 1 &&
      ctx.height >= 1 &&
      Number.isFinite(ctx.width) &&
      Number.isFinite(ctx.height) &&
      Number.isFinite(rawFov) &&
      rawFov > 0 &&
      rawFov < Math.PI;
    let tanHx = 0;
    let tanHy = 0;
    let invNormX = 0;
    let invNormY = 0;
    if (frustumEnabled) {
      const safeFov = Math.min(Math.PI - 0.01, Math.max(0.01, rawFov));
      tanHy = Math.tan(safeFov * 0.5);
      tanHx = tanHy * (ctx.width / ctx.height);
      invNormX = 1 / Math.hypot(1, tanHx);
      invNormY = 1 / Math.hypot(1, tanHy);
    }

    const timeS = this.#reducedMotion ? 0 : (src[3] ?? 0);
    const pulseHz = src[7] ?? 0;
    const pulsePhase = timeS * pulseHz * TWO_PI;
    const headlampFocus = src[6] ?? 0;

    let keptPoints = 0;
    for (let i = 0; i < rawPointCount; i++) {
      const pBase = POINT_POS_OFFSET + i * 4;
      const cBase = POINT_COLOR_OFFSET + i * 4;
      const px = src[pBase] ?? 0;
      const py = src[pBase + 1] ?? 0;
      const pz = src[pBase + 2] ?? 0;
      const invR2 = src[pBase + 3] ?? 0;
      const radiusM = invR2 > 1e-12 ? 1 / Math.sqrt(invR2) : 0;
      if (frustumEnabled) {
        const padR = radiusM + 0.5;
        const vz = px * fx + py * fy + pz * fz;
        if (vz + padR < 0 || vz - padR > MAX_CAVE_LIGHT_DIST_M) continue;
        const vx = px * rx + py * ry;
        if (Math.abs(vx) * invNormX - vz * (tanHx * invNormX) > padR) continue;
        const vy = px * ux + py * uy + pz * uz;
        if (Math.abs(vy) * invNormY - vz * (tanHy * invNormY) > padR) continue;
      }
      const phase = src[cBase + 3] ?? 0;
      const isHeadlamp = phase <= 0.001;
      const pulse =
        !isHeadlamp && !this.#reducedMotion ? 0.88 + 0.12 * Math.sin(pulsePhase + phase) : 1;
      const minDist = Math.max(0, Math.hypot(px, py, pz) - radiusM);

      const sBase = keptPoints * 9;
      this.#pointScratch[sBase] = px;
      this.#pointScratch[sBase + 1] = py;
      this.#pointScratch[sBase + 2] = pz;
      this.#pointScratch[sBase + 3] = invR2;
      this.#pointScratch[sBase + 4] = clampF16Max((src[cBase] ?? 0) * pulse, 1024);
      this.#pointScratch[sBase + 5] = clampF16Max((src[cBase + 1] ?? 0) * pulse, 1024);
      this.#pointScratch[sBase + 6] = clampF16Max((src[cBase + 2] ?? 0) * pulse, 1024);
      this.#pointScratch[sBase + 7] = minDist;
      this.#pointScratch[sBase + 8] = clampF16Max(isHeadlamp ? headlampFocus : 0, 1);
      this.#pointDist[keptPoints] = minDist;
      this.#orderScratch[keptPoints] = keptPoints;
      keptPoints++;
    }

    for (let i = 1; i < keptPoints; i++) {
      const idx = this.#orderScratch[i] ?? i;
      const key = this.#pointDist[idx] ?? 0;
      let j = i - 1;
      while (j >= 0 && (this.#pointDist[this.#orderScratch[j] ?? 0] ?? 0) > key) {
        this.#orderScratch[j + 1] = this.#orderScratch[j] ?? 0;
        j--;
      }
      this.#orderScratch[j + 1] = idx;
    }

    for (let k = 0; k < MAX_CAVE_POINT_LIGHTS; k++) {
      if (k < keptPoints) {
        const idx = (this.#orderScratch[k] ?? k) * 9;
        dst[SOA_PT_X_OFFSET + k] = this.#pointScratch[idx] ?? 0;
        dst[SOA_PT_Y_OFFSET + k] = this.#pointScratch[idx + 1] ?? 0;
        dst[SOA_PT_Z_OFFSET + k] = this.#pointScratch[idx + 2] ?? 0;
        dst[SOA_PT_INV_R2_OFFSET + k] = this.#pointScratch[idx + 3] ?? 0;
        dst[SOA_PT_R_OFFSET + k] = this.#pointScratch[idx + 4] ?? 0;
        dst[SOA_PT_G_OFFSET + k] = this.#pointScratch[idx + 5] ?? 0;
        dst[SOA_PT_B_OFFSET + k] = this.#pointScratch[idx + 6] ?? 0;
        dst[SOA_PT_MINDIST_OFFSET + k] = this.#pointScratch[idx + 7] ?? 0;
        dst[SOA_PT_FOCUS_OFFSET + k] = this.#pointScratch[idx + 8] ?? 0;
      } else {
        dst[SOA_PT_X_OFFSET + k] = 1e6;
        dst[SOA_PT_INV_R2_OFFSET + k] = 1;
        dst[SOA_PT_MINDIST_OFFSET + k] = 1e6;
        dst[SOA_PT_FOCUS_OFFSET + k] = 0;
      }
    }

    let keptShafts = 0;
    let activeStarwells = 0;
    for (let i = 0; i < rawShaftCount; i++) {
      const oBase = SHAFT_ORIGIN_OFFSET + i * 4;
      const mBase = SHAFT_META_OFFSET + i * 4;
      const ds = src[oBase] ?? 0;
      const du = src[oBase + 1] ?? 0;
      const topH = src[oBase + 2] ?? 0;
      const rawR = src[oBase + 3] ?? 0;
      const gain = src[mBase + 3] ?? 0;
      if (rawR <= 1e-4 || !(gain > 0)) continue;
      const bottomH = src[mBase] ?? 0;
      const decayM = Math.max(src[mBase + 1] ?? 0, 1e-3);
      const radiusM = Math.max(rawR, 1e-3);
      const maxBeamR = radiusM * 1.45;
      const maxSpotR = radiusM * 1.35 * 1.8;

      if (frustumEnabled) {
        const midZ = 0.5 * (topH + bottomH);
        const halfH = 0.5 * Math.max(0, topH - bottomH) + 6;
        const sphereR = Math.hypot(maxSpotR, halfH) + 0.5;
        const vz = ds * fx + du * fy + midZ * fz;
        if (vz + sphereR < 0 || vz - sphereR > MAX_CAVE_LIGHT_DIST_M) continue;
        const vx = ds * rx + du * ry;
        if (Math.abs(vx) * invNormX - vz * (tanHx * invNormX) > sphereR) continue;
        const vy = ds * ux + du * uy + midZ * uz;
        if (Math.abs(vy) * invNormY - vz * (tanHy * invNormY) > sphereR) continue;
      }

      const dHoriz = Math.max(0, Math.hypot(ds, du) - maxSpotR);
      const dVert = topH + 6 < 0 ? -(topH + 6) : Math.max(bottomH - 6, 0);
      const minDist = Math.hypot(dHoriz, dVert);
      const sBase = keptShafts * 12;
      this.#shaftScratch[sBase] = ds;
      this.#shaftScratch[sBase + 1] = du;
      this.#shaftScratch[sBase + 2] = topH;
      this.#shaftScratch[sBase + 3] = bottomH;
      this.#shaftScratch[sBase + 4] = radiusM;
      this.#shaftScratch[sBase + 5] = 1 / decayM;
      this.#shaftScratch[sBase + 6] = -LOG2_E / decayM;
      this.#shaftScratch[sBase + 7] = clampF16Max(gain, 1024);
      const isStarwell = (src[mBase + 2] ?? 0) > 0.5 ? 1 : 0;
      activeStarwells += isStarwell;
      this.#shaftScratch[sBase + 8] = isStarwell;
      this.#shaftScratch[sBase + 9] = minDist;
      this.#shaftScratch[sBase + 10] = maxSpotR * maxSpotR;
      this.#shaftScratch[sBase + 11] = maxBeamR * maxBeamR;
      this.#shaftDist[keptShafts] = minDist;
      this.#orderScratch[keptShafts] = keptShafts;
      keptShafts++;
    }

    for (let i = 1; i < keptShafts; i++) {
      const idx = this.#orderScratch[i] ?? i;
      const key = this.#shaftDist[idx] ?? 0;
      let j = i - 1;
      while (j >= 0 && (this.#shaftDist[this.#orderScratch[j] ?? 0] ?? 0) > key) {
        this.#orderScratch[j + 1] = this.#orderScratch[j] ?? 0;
        j--;
      }
      this.#orderScratch[j + 1] = idx;
    }

    for (let s = 0; s < MAX_CAVE_SHAFTS; s++) {
      const batch = s >> 2;
      const lane = s & 3;
      const bOff = SOA_BATCH0_OFFSET + batch * SOA_BATCH_STRIDE;
      if (s < keptShafts) {
        const idx = (this.#orderScratch[s] ?? s) * 12;
        dst[bOff + lane] = this.#shaftScratch[idx] ?? 0;
        dst[bOff + 4 + lane] = this.#shaftScratch[idx + 1] ?? 0;
        dst[bOff + 8 + lane] = this.#shaftScratch[idx + 2] ?? 0;
        dst[bOff + 12 + lane] = this.#shaftScratch[idx + 3] ?? 0;
        dst[bOff + 16 + lane] = this.#shaftScratch[idx + 4] ?? 1;
        dst[bOff + 20 + lane] = this.#shaftScratch[idx + 5] ?? 1;
        dst[bOff + 24 + lane] = this.#shaftScratch[idx + 6] ?? 0;
        dst[bOff + 28 + lane] = this.#shaftScratch[idx + 7] ?? 0;
        dst[bOff + 32 + lane] = this.#shaftScratch[idx + 8] ?? 0;
        dst[bOff + 36 + lane] = this.#shaftScratch[idx + 9] ?? 0;
        dst[bOff + 40 + lane] = this.#shaftScratch[idx + 10] ?? 0;
        dst[bOff + 44 + lane] = this.#shaftScratch[idx + 11] ?? 0;
      } else {
        dst[bOff + 16 + lane] = 1;
        dst[bOff + 20 + lane] = 1;
        dst[bOff + 36 + lane] = 1e6;
      }
    }

    dst[0] = keptShafts;
    dst[1] = keptPoints;
    dst[2] = src[5] ?? 0; // bounceGain
    dst[3] = timeS;
    dst[4] = src[8] ?? 0;
    dst[5] = src[9] ?? 0;
    dst[6] = src[10] ?? 0;
    dst[7] = src[11] ?? 0;
    dst[SOA_LAMP_FWD_OFFSET] = fx;
    dst[SOA_LAMP_FWD_OFFSET + 1] = fy;
    dst[SOA_LAMP_FWD_OFFSET + 2] = fz;
    dst[SOA_LAMP_FWD_OFFSET + 3] = this.#headlamp.enabled ? 1 : 0;
    const enclosure = src[2] ?? 0;
    const depthBelowM = src[11] ?? 0;
    dst[SOA_VEIL_OFFSET] = enclosure;
    dst[SOA_VEIL_OFFSET + 1] = computeSubterraneanSkyVeil(enclosure, depthBelowM);
    dst[SOA_VEIL_OFFSET + 2] = depthBelowM;
    dst[SOA_VEIL_OFFSET + 3] = 1;

    this.#prepResult.activeShafts = keptShafts;
    this.#prepResult.activePoints = keptPoints;
    this.#prepResult.activeStarwells = activeStarwells;
    return this.#prepResult;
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
    try {
      this.#halfTex?.destroy();
    } catch {
      // Ignore lost-device destroy errors so remaining handles still clear.
    }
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
    this.#compLayout = null;
    this.#compPipeLayout = null;
    this.#compModule = null;
    this.#compPipeline = null;
    this.#compBindGroup = null;
    this.#boundCompDepthView = null;
    this.#boundCompHalfView = null;
    this.#halfTex = null;
    this.#halfView = null;
    this.#halfW = 0;
    this.#halfH = 0;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#halfAttachment.view = undefined as unknown as GPUTextureView;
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
