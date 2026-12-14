// Low-cost overview-driven curved horizon skirt pass (issue #266 PR 2 of 2, M1.5 prepass &
// TBDR pass coalescing in #1090).
// Enabled behind `?flags=overview-skirt` (`discoverPasses()` auto-discovers `src/*/pass.ts`).
// In M1.5 (`render-hifi`), participates in `PrepassPass` (depth + octahedral cylinder normals +
// motion) and coalesces its `depthCompare: 'equal'` colour draw into `ctx.sharedColorPass` so
// `TerrainPass` -> `OverviewSkirtPass` -> `HifiSkyPass` share one TBDR tile pass. In M1 fallback,
// draws strictly behind resident CDLOD terrain (`depthCompare: 'greater'`, reversed Z).
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type OverviewData,
  type PrepassKind,
  RENDER_TARGETS,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { lightWgsl } from '@arcward/light';
import {
  applySharedColorViewport,
  type FrameHookPass,
  type HifiFrameContext,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import {
  buildAlbedoMipLevels,
  type OverviewAlbedoMipLevel,
  type OverviewTexelPatch,
  overviewMipCount,
  prepareOverviewBand,
  writeOverviewTexelPatches,
} from '../sky/overview.ts';
import { OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import {
  buildSkirtIndices,
  horizonSkirtOneillBandPairCount,
  isHorizonSkirtPosInOneillWindow,
  packSkirtUniforms,
  SKIRT_ANGULAR_SEGS,
  SKIRT_FLAG,
  SKIRT_HDR_CAP,
  SKIRT_INDEX_COUNT,
  SKIRT_INNER_MIN_M,
  SKIRT_PASS_ORDER,
  SKIRT_RADIAL_RINGS,
  SKIRT_UNIFORM_BYTES,
  SKIRT_UNIFORM_FLOATS,
  SKIRT_VERTEX_COUNT,
  type SkirtTerrainOcclusion,
} from './geometry.ts';
import skirtBodyWgsl from './skirt.wgsl?raw';

export { horizonSkirtOneillBandPairCount, isHorizonSkirtPosInOneillWindow, SKIRT_HDR_CAP };
export const flag = SKIRT_FLAG;

const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 2;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_INDEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_TEX_COPY_DST = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;

export interface OverviewSkirtOptions {
  /** Override base downward skirt bias in metres (default `SKIRT_BIAS_BASE_M = 18`). */
  readonly biasBaseM?: number;
  /** Override radial bias slope in metres per metre (default `SKIRT_BIAS_SLOPE = 0.008`). */
  readonly biasSlope?: number;
  /** Tracks `prefers-reduced-motion` preference (horizon skirt is statically anchored). */
  readonly reducedMotion?: boolean;
}

/** Composes the horizon skirt shader with optional hardware `shader-f16` sky/reflection math. */
export function buildOverviewSkirtShaderWgsl(enableF16: boolean): string {
  const base = `${FRAME_UNIFORMS_WGSL}\n${lightWgsl}\n${OCTAHEDRAL_WGSL}\n${skirtBodyWgsl}`;
  if (!enableF16) return base;
  return `enable f16;\n${base
    .replace('alias skf16 = f32;', 'alias skf16 = f16;')
    .replace('alias skvec3 = vec3<f32>;', 'alias skvec3 = vec3<f16>;')}`;
}

function hasHifiSkyPass(passes: readonly RenderPass[] | undefined, targets: unknown): boolean {
  if (passes) {
    for (let i = 0; i < passes.length; i++) {
      if (passes[i]?.name === 'hifi-sky') return true;
    }
    return false;
  }
  return targets !== undefined && targets !== null;
}

export const OVERVIEW_SKIRT_SHADER_WGSL = buildOverviewSkirtShaderWgsl(false);
export const OVERVIEW_SKIRT_SHADER_F16_WGSL = buildOverviewSkirtShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore lost-device destroy errors during teardown.
  }
}

/** Forward-cone probe rings (m) for zero-allocation resident terrain occlusion sampling. */
const TERRAIN_PROBE_RADII_M = [500, 1500, 4000, 8000, 14000] as const;
/** Forward-cone yaw offsets (rad) so frustum-culled rear tiles never collapse coverage probes. */
const TERRAIN_PROBE_YAW_OFFSETS = [0, -0.45, 0.45] as const;
const TERRAIN_COMPLETE_MIN_INNER_M = 4000;
const TERRAIN_COMPLETE_MIN_RELEASE_M = 24000;
const TERRAIN_STREAMING_MIN_RELEASE_M = 4000;

interface TerrainCoveragePass {
  readonly name?: string;
  readonly stats?: {
    readonly selectedTiles?: number;
    readonly drawnTiles?: number;
    readonly residentTiles?: number;
  };
  sampleResidentHeight?(ts0: number, sOffsetM: number, uM: number): number | null;
}

interface MutableTerrainOcclusion {
  active: boolean;
  innerMinM: number;
  nearFloorH: number;
  nearReleaseM: number;
}

function findTerrainPass(passes: readonly RenderPass[] | undefined): TerrainCoveragePass | null {
  if (!passes) return null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i] as TerrainCoveragePass | undefined;
    if (p && p.name === 'terrain') return p;
  }
  return null;
}

/**
 * Inspects `TerrainPass` on `ctx.passes` (zero allocations) to compute a safe inner skirt radius
 * and near-field floor ceiling so coarse multi-km overview texels never float above valleys,
 * lakes, or foreground trees while `TerrainPass` is resident.
 */
function sampleTerrainOcclusionInto(
  ctx: FrameContext,
  ring: RingSpec,
  out: MutableTerrainOcclusion,
): void {
  out.active = false;
  out.innerMinM = 0;
  out.nearFloorH = 0;
  out.nearReleaseM = 0;

  const terrain = findTerrainPass((ctx as HifiFrameContext).passes);
  if (!terrain) return;
  const stats = terrain.stats;
  const drawn = stats?.drawnTiles ?? 0;
  const selected = stats?.selectedTiles ?? 0;
  const resident = stats?.residentTiles ?? 0;
  if (!(drawn > 0) && !(resident > 0)) return;

  const view = ctx.view;
  const halfW = ring.widthM * 0.48;
  const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
  const probeFn =
    typeof terrain.sampleResidentHeight === 'function' ? terrain.sampleResidentHeight : null;

  let minSampledH = Number.POSITIVE_INFINITY;
  let sampleCount = 0;
  let farthestCompleteRingM = 0;

  if (probeFn) {
    const under = probeFn.call(terrain, view.ts0, view.s, view.u);
    if (typeof under === 'number' && Number.isFinite(under)) {
      minSampledH = under;
      sampleCount = 1;
    }
    let allPrevRingsComplete = sampleCount > 0;
    for (let ri = 0; ri < TERRAIN_PROBE_RADII_M.length; ri++) {
      const radiusM = TERRAIN_PROBE_RADII_M[ri] as number;
      let inBounds = 0;
      let hits = 0;
      for (let ai = 0; ai < TERRAIN_PROBE_YAW_OFFSETS.length; ai++) {
        const ang = yaw + (TERRAIN_PROBE_YAW_OFFSETS[ai] as number);
        const ds = Math.cos(ang) * radiusM;
        const du = Math.sin(ang) * radiusM;
        const probeU = view.u + du;
        if (Math.abs(probeU) >= halfW) continue;
        inBounds++;
        const h = probeFn.call(terrain, view.ts0, view.s + ds, probeU);
        if (typeof h === 'number' && Number.isFinite(h)) {
          hits++;
          sampleCount++;
          if (h < minSampledH) minSampledH = h;
        }
      }
      if (allPrevRingsComplete && inBounds > 0 && hits === inBounds) {
        farthestCompleteRingM = radiusM;
      } else if (inBounds > 0 && hits < inBounds) {
        allPrevRingsComplete = false;
      }
    }
  }

  const terrainComplete = selected > 0 && drawn >= selected;
  const refFloorH = sampleCount > 0 ? minSampledH : Math.min(0, view.h - 200);

  out.active = true;
  if (terrainComplete) {
    out.innerMinM = Math.max(TERRAIN_COMPLETE_MIN_INNER_M, farthestCompleteRingM);
    out.nearFloorH = Math.min(refFloorH - 150, Math.min(0, refFloorH) - 250);
    out.nearReleaseM = Math.max(TERRAIN_COMPLETE_MIN_RELEASE_M, farthestCompleteRingM * 1.5);
  } else {
    out.innerMinM = Math.max(SKIRT_INNER_MIN_M, farthestCompleteRingM * 0.85);
    out.nearFloorH = Math.min(refFloorH - 120, Math.min(0, refFloorH) - 150);
    out.nearReleaseM = Math.max(TERRAIN_STREAMING_MIN_RELEASE_M, farthestCompleteRingM * 1.25);
  }
}

export class OverviewSkirtPass implements FrameHookPass {
  readonly name = 'horizon-skirt';
  readonly order = SKIRT_PASS_ORDER;
  readonly prepassKind: PrepassKind = 'opaque';
  readonly prepassBackground = true;

  readonly #options: OverviewSkirtOptions | undefined;
  readonly #uniformData = new Float32Array(SKIRT_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniformData.buffer,
    this.#uniformData.byteOffset,
    this.#uniformData.length,
  );
  readonly #lastUploadedUniformU32 = new Uint32Array(SKIRT_UNIFORM_FLOATS);
  #hasUploadedUniform = false;
  #lastUploadedBytes = 0;
  readonly #terrainOcclusion: MutableTerrainOcclusion = {
    active: false,
    innerMinM: 0,
    nearFloorH: 0,
    nearReleaseM: 0,
  };
  readonly #packOptions: {
    biasBaseM?: number;
    biasSlope?: number;
    terrain?: SkirtTerrainOcclusion | null;
    hasHifiSky?: boolean;
  } = {};
  #device: GPUDevice | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #module: GPUShaderModule | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #pipelineEqual: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  readonly #specColor: Array<GPURenderPipeline | null> = [null, null, null, null];
  readonly #specEqual: Array<GPURenderPipeline | null> = [null, null, null, null];
  readonly #specColorPending: boolean[] = [false, false, false, false];
  readonly #specColorPromises: Array<Promise<void> | null> = [null, null, null, null];
  readonly #specPrepass: Array<GPURenderPipeline | null> = [null, null, null, null];
  readonly #specPrepassPending: boolean[] = [false, false, false, false];
  readonly #specPrepassPromises: Array<Promise<void> | null> = [null, null, null, null];
  #usingF16 = false;
  #reducedMotion = false;
  #initToken = 0;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;
  #albedoTex: GPUTexture | null = null;
  #heightsTex: GPUTexture | null = null;
  #albedoView: GPUTextureView | null = null;
  #heightsView: GPUTextureView | null = null;
  #albedoShadow: Uint8Array | null = null;
  #albedoMips: readonly OverviewAlbedoMipLevel[] = [];
  #rowReady: Uint8Array | null = null;
  #uploadedRows = 0;
  #overviewWidth = 0;
  #overviewHeight = 0;
  #sourceOverviewWidth = 0;
  #overviewMaxMip = 0;
  #ringKey: string | null = null;
  #hasCompleteOverview = false;
  #hasWater = true;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #preparedFrameSeq = -1;
  #preparedReady = false;
  #destroyed = false;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: null as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: null as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #depthReadOnly: GPURenderPassDepthStencilAttachment = {
    view: null as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;
  readonly #passDescEqual: GPURenderPassDescriptor;

  constructor(options?: OverviewSkirtOptions) {
    this.#options = options;
    this.#reducedMotion = Boolean(options?.reducedMotion);
    this.#passDesc = {
      label: 'horizon-skirt',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
    this.#passDescEqual = {
      label: 'horizon-skirt.equal',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthReadOnly,
    };
  }

  /** True once every row band of the current ring's overview has been uploaded. */
  get ready(): boolean {
    return this.#hasCompleteOverview;
  }

  /** True when active skirt pipelines compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Mirror of `usingF16` matching other core render passes' diagnostic interface. */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  /** Byte count uploaded to the skirt uniform buffer on the most recent uniform sync (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** True when `prefers-reduced-motion` is enabled (horizon skirt has zero animated sway). */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Number of asynchronous specialized pipeline compilations currently in flight. */
  get pendingSpecializedPipelineCount(): number {
    let n = 0;
    for (let i = 0; i < this.#specColorPending.length; i++) {
      if (this.#specColorPending[i]) n++;
    }
    for (let i = 0; i < this.#specPrepassPending.length; i++) {
      if (this.#specPrepassPending[i]) n++;
    }
    return n;
  }

  /** Resolves once all currently queued specialized pipeline compilations settle. */
  async waitForPendingPipelines(): Promise<void> {
    const pending: Promise<void>[] = [];
    for (let i = 0; i < this.#specColorPromises.length; i++) {
      const p = this.#specColorPromises[i];
      if (p) pending.push(p);
    }
    for (let i = 0; i < this.#specPrepassPromises.length; i++) {
      const p = this.#specPrepassPromises[i];
      if (p) pending.push(p);
    }
    if (pending.length > 0) {
      await Promise.allSettled(pending);
    }
  }

  /** Latest terrain-aware skirt occlusion bounds (null when standalone without TerrainPass). */
  get lastTerrainOcclusion(): Readonly<SkirtTerrainOcclusion> | null {
    if (!this.#terrainOcclusion.active) return null;
    return {
      innerMinM: this.#terrainOcclusion.innerMinM,
      nearFloorH: this.#terrainOcclusion.nearFloorH,
      nearReleaseM: this.#terrainOcclusion.nearReleaseM,
    };
  }

  /** Tells `PrepassPass` whether the skirt has geometry to draw into the shared opaque prepass. */
  get hasPrepassWork(): boolean {
    return (
      !this.#destroyed &&
      this.#hasCompleteOverview &&
      this.#preparedReady &&
      this.#prepassPipeline !== null
    );
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.destroy();
    this.#initToken++;
    this.#destroyed = false;
    try {
      this.#layout = device.createBindGroupLayout({
        label: 'horizon-skirt layout',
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
          {
            binding: 2,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'float' },
          },
          {
            binding: 3,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'float' },
          },
          {
            binding: 4,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            sampler: { type: 'filtering' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.#layout] });
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const vertBaseConstants = {
        ANGULAR_SEGS: SKIRT_ANGULAR_SEGS,
        RADIAL_RINGS: SKIRT_RADIAL_RINGS,
        SKIRT_USE_SPEC: 0,
      };
      const fragBaseConstants = {
        SKIRT_USE_SPEC: 0,
      };
      // Equal-depth pass only runs after fsPrepass populated depth, so discard is redundant and
      // disabling it restores hardware Early-Z/HSR (#6149).
      const fragEqualBaseConstants = {
        SKIRT_USE_SPEC: 0,
        SKIRT_ALLOW_DISCARD: 0,
      };
      const primitiveState: GPUPrimitiveState = {
        topology: 'triangle-list',
        frontFace: 'ccw',
        cullMode: 'none',
      };
      const buildBasePipelines = (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'horizon-skirt wgsl.f16' : 'horizon-skirt wgsl',
          code: useF16 ? OVERVIEW_SKIRT_SHADER_F16_WGSL : OVERVIEW_SKIRT_SHADER_WGSL,
        });
        const vertexState: GPUVertexState = {
          module,
          entryPoint: 'vs',
          constants: vertBaseConstants,
        };
        const pipeline = device.createRenderPipeline({
          label: 'horizon-skirt pipeline',
          layout: pipelineLayout,
          vertex: vertexState,
          fragment: {
            module,
            entryPoint: 'fs',
            constants: fragBaseConstants,
            targets: [{ format: SCENE_COLOR_FORMAT }],
          },
          primitive: primitiveState,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        });
        const pipelineEqual = device.createRenderPipeline({
          label: 'horizon-skirt pipeline.equal',
          layout: pipelineLayout,
          vertex: vertexState,
          fragment: {
            module,
            entryPoint: 'fs',
            constants: fragEqualBaseConstants,
            targets: [{ format: SCENE_COLOR_FORMAT }],
          },
          primitive: primitiveState,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'equal',
          },
        });
        const prepassPipeline = device.createRenderPipeline({
          label: 'horizon-skirt pipeline.prepass',
          layout: pipelineLayout,
          vertex: {
            module,
            entryPoint: 'vsPrepass',
            constants: vertBaseConstants,
          },
          fragment: {
            module,
            entryPoint: 'fsPrepass',
            constants: fragBaseConstants,
            targets: [
              { format: RENDER_TARGETS.normalRoughness.format },
              { format: RENDER_TARGETS.motion.format },
            ],
          },
          primitive: primitiveState,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        });
        return { module, pipeline, pipelineEqual, prepassPipeline };
      };
      let usedF16 = hasF16;
      let compiled: ReturnType<typeof buildBasePipelines>;
      if (!hasF16) {
        compiled = buildBasePipelines(false);
      } else {
        try {
          compiled = buildBasePipelines(true);
        } catch {
          usedF16 = false;
          compiled = buildBasePipelines(false);
        }
      }
      this.#pipelineLayout = pipelineLayout;
      this.#module = compiled.module;
      this.#pipeline = compiled.pipeline;
      this.#pipelineEqual = compiled.pipelineEqual;
      this.#prepassPipeline = compiled.prepassPipeline;
      this.#hasUploadedUniform = false;
      this.#lastUploadedBytes = 0;
      this.#uniformBuffer = device.createBuffer({
        label: 'horizon-skirt uniforms',
        size: SKIRT_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#sampler = device.createSampler({
        label: 'horizon-skirt sampler',
        addressModeU: 'repeat',
        addressModeV: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
      });
      const indices = buildSkirtIndices();
      const indexBuffer = device.createBuffer({
        label: 'horizon-skirt indices',
        size: indices.byteLength,
        usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
        mappedAtCreation: true,
      });
      if (
        typeof indexBuffer.getMappedRange === 'function' &&
        typeof indexBuffer.unmap === 'function'
      ) {
        new Uint16Array(indexBuffer.getMappedRange()).set(indices);
        indexBuffer.unmap();
      } else {
        device.queue.writeBuffer(indexBuffer, 0, indices as Uint16Array<ArrayBuffer>);
      }
      this.#indexBuffer = indexBuffer;
      this.#usingF16 = usedF16;
      this.#device = device;
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  setRing(_ring: RingSpec): void {
    // Wait for the incoming ring's full overview bands (instant on 2-ring LRU cache hits) so the
    // previous ring's silhouette or half-filled uninitialised bands never flash during switches.
    this.#ringKey = null;
    this.#hasCompleteOverview = false;
    this.#hasWater = true;
    this.#preparedFrameSeq = -1;
    this.#preparedReady = false;
    this.#terrainOcclusion.active = false;
    this.#terrainOcclusion.innerMinM = 0;
    this.#terrainOcclusion.nearFloorH = 0;
    this.#terrainOcclusion.nearReleaseM = 0;
    this.#uploadedRows = 0;
    this.#rowReady?.fill(0);
    this.#albedoMips = [];
    this.#sourceOverviewWidth = 0;
  }

  /**
   * Patches individual RGB overview texels (preserving alpha) via `1x1` `writeTexture` calls
   * and updates only their ancestor mip texels without rebuilding the full mip chain (#5202).
   * Returns `false` until the full overview is uploaded or if horizontally downsampled, so
   * callers fall back cleanly to `uploadOverview(band)`.
   */
  patchOverview(patches: readonly OverviewTexelPatch[]): boolean {
    const device = this.#device;
    const albedoTex = this.#albedoTex;
    const shadow = this.#albedoShadow;
    if (
      !device ||
      this.#destroyed ||
      !this.#hasCompleteOverview ||
      !albedoTex ||
      !shadow ||
      !Array.isArray(patches) ||
      this.#overviewWidth <= 0 ||
      this.#overviewHeight <= 0 ||
      this.#sourceOverviewWidth !== this.#overviewWidth
    ) {
      return false;
    }
    if (patches.length === 0) return true;
    const expectedMips = overviewMipCount(this.#overviewWidth, this.#overviewHeight) - 1;
    if (this.#albedoMips.length !== expectedMips) {
      this.#albedoMips = buildAlbedoMipLevels(shadow, this.#overviewWidth, this.#overviewHeight);
    }
    writeOverviewTexelPatches(
      device.queue,
      albedoTex,
      shadow,
      this.#albedoMips,
      this.#overviewWidth,
      this.#overviewHeight,
      patches,
    );
    return true;
  }

  /** Receives a whole `OverviewData` map or a streamed row band from `linkWorldgen`. */
  uploadOverview(data: OverviewData): void {
    const device = this.#device;
    if (!device || this.#destroyed || !data) return;
    const band = prepareOverviewBand(data, device.limits?.maxTextureDimension2D ?? 8192);
    if (band.rowCount <= 0) return;

    if (this.#ringKey !== null && this.#ringKey !== data.ringKey) {
      this.#hasCompleteOverview = false;
      this.#hasWater = true;
      this.#preparedFrameSeq = -1;
      this.#preparedReady = false;
      this.#uploadedRows = 0;
      this.#rowReady?.fill(0);
      this.#albedoMips = [];
      this.#sourceOverviewWidth = 0;
    }
    this.#ringKey = data.ringKey;

    const resized =
      !this.#albedoTex ||
      !this.#heightsTex ||
      this.#overviewWidth !== band.width ||
      this.#overviewHeight !== band.height;
    if (resized) {
      const mipCount = overviewMipCount(band.width, band.height);
      const nextAlbedoTex = device.createTexture({
        label: 'horizon-skirt overview albedo',
        size: { width: band.width, height: band.height },
        mipLevelCount: mipCount,
        format: 'rgba8unorm',
        usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
      });
      let nextHeightsTex: GPUTexture | undefined;
      let nextAlbedoView: GPUTextureView;
      let nextHeightsView: GPUTextureView;
      try {
        nextHeightsTex = device.createTexture({
          label: 'horizon-skirt overview heights',
          size: { width: band.width, height: band.height },
          format: 'r16float',
          usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
        });
        nextAlbedoView = nextAlbedoTex.createView();
        nextHeightsView = nextHeightsTex.createView();
      } catch (err) {
        safeDestroy(nextHeightsTex);
        safeDestroy(nextAlbedoTex);
        throw err;
      }
      const prevAlbedo = this.#albedoTex;
      const prevHeights = this.#heightsTex;
      this.#albedoTex = nextAlbedoTex;
      this.#heightsTex = nextHeightsTex;
      this.#albedoView = nextAlbedoView;
      this.#heightsView = nextHeightsView;
      this.#albedoShadow = new Uint8Array(band.width * band.height * 4);
      this.#albedoMips = [];
      this.#sourceOverviewWidth = 0;
      this.#rowReady = new Uint8Array(band.height);
      this.#uploadedRows = 0;
      this.#hasCompleteOverview = false;
      this.#hasWater = true;
      this.#preparedFrameSeq = -1;
      this.#preparedReady = false;
      this.#overviewWidth = band.width;
      this.#overviewHeight = band.height;
      this.#overviewMaxMip = mipCount - 1;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      try {
        prevAlbedo?.destroy();
      } catch {
        // Ignore lost-device destroy errors on superseded textures.
      }
      try {
        prevHeights?.destroy();
      } catch {
        // Ignore lost-device destroy errors on superseded textures.
      }
    }

    const albedoTex = this.#albedoTex;
    const heightsTex = this.#heightsTex;
    const shadow = this.#albedoShadow;
    const rowReady = this.#rowReady;
    if (!albedoTex || !heightsTex || !shadow || !rowReady) return;

    device.queue.writeTexture(
      { texture: albedoTex, mipLevel: 0, origin: { x: 0, y: band.rowStart } },
      band.albedo as Uint8Array<ArrayBuffer>,
      { bytesPerRow: band.width * 4, rowsPerImage: band.rowCount },
      { width: band.width, height: band.rowCount },
    );
    device.queue.writeTexture(
      { texture: heightsTex, origin: { x: 0, y: band.rowStart } },
      band.heightsF16 as Uint16Array<ArrayBuffer>,
      { bytesPerRow: band.width * 2, rowsPerImage: band.rowCount },
      { width: band.width, height: band.rowCount },
    );
    shadow.set(band.albedo, band.rowStart * band.width * 4);

    const rowEnd = Math.min(band.height, band.rowStart + band.rowCount);
    for (let y = band.rowStart; y < rowEnd; y++) {
      if (rowReady[y] === 0) {
        rowReady[y] = 1;
        this.#uploadedRows++;
      }
    }
    if (this.#uploadedRows < band.height) return;

    const mips = buildAlbedoMipLevels(shadow, band.width, band.height);
    this.#albedoMips = mips;
    this.#sourceOverviewWidth = Number.isFinite(data.width) ? Math.floor(data.width) : band.width;
    for (let i = 0; i < mips.length; i++) {
      const m = mips[i];
      if (!m) continue;
      device.queue.writeTexture(
        { texture: albedoTex, mipLevel: i + 1 },
        m.data as Uint8Array<ArrayBuffer>,
        { bytesPerRow: m.width * 4, rowsPerImage: m.height },
        { width: m.width, height: m.height },
      );
    }
    this.#hasWater = false;
    for (let i = 3; i < shadow.length; i += 4) {
      if ((shadow[i] ?? 0) > 0) {
        this.#hasWater = true;
        break;
      }
    }
    this.#hasCompleteOverview = true;
  }

  /**
   * Validates inputs, packs & uploads skirt uniforms, and refreshes the bind group once per frame.
   * Returns true when ready to draw in either `prepass()` or `encode()`.
   */
  #prepareFrame(ctx: FrameContext): boolean {
    const device = this.#device;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const sampler = this.#sampler;
    const albedoView = this.#albedoView;
    const heightsView = this.#heightsView;
    const ring = ctx?.ring;
    const view = ctx?.view;
    if (
      this.#destroyed ||
      !this.#hasCompleteOverview ||
      !device ||
      !this.#pipeline ||
      !layout ||
      !uniformBuffer ||
      !sampler ||
      !albedoView ||
      !heightsView ||
      !ring ||
      !view ||
      !ctx.frameUniforms ||
      !(ring.circumferenceM > 0) ||
      !Number.isFinite(ring.circumferenceM) ||
      !(ring.widthM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !Number.isFinite(view.ts0) ||
      !Number.isFinite(view.s) ||
      !Number.isFinite(view.u) ||
      !Number.isFinite(view.h)
    ) {
      return false;
    }

    sampleTerrainOcclusionInto(ctx, ring, this.#terrainOcclusion);
    const hifiCtx = ctx as HifiFrameContext;
    this.#packOptions.biasBaseM = this.#options?.biasBaseM;
    this.#packOptions.biasSlope = this.#options?.biasSlope;
    this.#packOptions.terrain = this.#terrainOcclusion.active ? this.#terrainOcclusion : null;
    this.#packOptions.hasHifiSky = hasHifiSkyPass(hifiCtx.passes, hifiCtx.targets);
    packSkirtUniforms(
      ring,
      ctx.view,
      this.#overviewWidth,
      this.#overviewHeight,
      this.#overviewMaxMip,
      this.#uniformData,
      this.#packOptions,
    );
    this.#flushUniforms(device, uniformBuffer);

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'horizon-skirt bind group',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: albedoView },
          { binding: 3, resource: heightsView },
          { binding: 4, resource: sampler },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }
    return true;
  }

  preparePrepass(ctx: FrameContext): void {
    if (!ctx) {
      this.#preparedReady = false;
      this.#preparedFrameSeq = -1;
      return;
    }
    const seq = (ctx as HifiFrameContext).frameSeq;
    const ok = this.#prepassPipeline !== null && this.#prepareFrame(ctx);
    this.#preparedReady = ok;
    this.#preparedFrameSeq = ok ? (seq !== undefined ? seq : -2) : -1;
  }

  #drawSkirt(pass: GPURenderPassEncoder): void {
    const indexBuffer = this.#indexBuffer;
    if (
      indexBuffer &&
      typeof pass.setIndexBuffer === 'function' &&
      typeof pass.drawIndexed === 'function'
    ) {
      pass.setIndexBuffer(indexBuffer, 'uint16');
      pass.drawIndexed(SKIRT_INDEX_COUNT);
      return;
    }
    pass.draw(SKIRT_VERTEX_COUNT);
  }

  #prepassPipelineFor(
    device: GPUDevice,
    fallback: GPURenderPipeline,
    hasWater: boolean,
    hasBands: boolean,
  ): GPURenderPipeline {
    const idx = (hasBands ? 2 : 0) | (hasWater ? 1 : 0);
    const cached = this.#specPrepass[idx];
    if (cached) return cached;
    if (this.#specPrepassPending[idx] || typeof device.createRenderPipelineAsync !== 'function') {
      return fallback;
    }
    const pipelineLayout = this.#pipelineLayout;
    const module = this.#module;
    if (!pipelineLayout || !module) return fallback;
    this.#specPrepassPending[idx] = true;
    const token = this.#initToken;
    const hasWaterBit = hasWater ? 1 : 0;
    const vertConstants = {
      ANGULAR_SEGS: SKIRT_ANGULAR_SEGS,
      RADIAL_RINGS: SKIRT_RADIAL_RINGS,
      SKIRT_USE_SPEC: 1,
      SKIRT_HAS_WATER: hasWaterBit,
    };
    const fragConstants: Record<string, number> = hasBands
      ? {
          SKIRT_USE_SPEC: 1,
          SKIRT_HAS_WATER: hasWaterBit,
        }
      : {
          SKIRT_USE_SPEC: 1,
          SKIRT_HAS_WATER: hasWaterBit,
          SKIRT_ALLOW_DISCARD: 0,
        };
    try {
      const p = device
        .createRenderPipelineAsync({
          label: `horizon-skirt pipeline.prepass.spec(${idx})`,
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vsPrepass', constants: vertConstants },
          fragment: {
            module,
            entryPoint: 'fsPrepass',
            constants: fragConstants,
            targets: [
              { format: RENDER_TARGETS.normalRoughness.format },
              { format: RENDER_TARGETS.motion.format },
            ],
          },
          primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'none' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        })
        .then(
          (pipe) => {
            if (this.#initToken !== token) return;
            this.#specPrepassPending[idx] = false;
            if (this.#specPrepassPromises[idx] === p) this.#specPrepassPromises[idx] = null;
            if (this.#destroyed) return;
            this.#specPrepass[idx] = pipe;
          },
          () => {
            if (this.#initToken !== token) return;
            this.#specPrepassPending[idx] = false;
            if (this.#specPrepassPromises[idx] === p) this.#specPrepassPromises[idx] = null;
          },
        );
      this.#specPrepassPromises[idx] = p;
    } catch {
      this.#specPrepassPending[idx] = false;
      this.#specPrepassPromises[idx] = null;
    }
    return fallback;
  }

  #colorPipelineFor(
    device: GPUDevice,
    fallbackColor: GPURenderPipeline,
    fallbackEqual: GPURenderPipeline | null,
    hasAir: boolean,
    hasWater: boolean,
    useEqual: boolean,
  ): GPURenderPipeline {
    const idx = (hasAir ? 2 : 0) | (hasWater ? 1 : 0);
    const cached = useEqual ? this.#specEqual[idx] : this.#specColor[idx];
    if (cached) return cached;
    const fallback = useEqual && fallbackEqual ? fallbackEqual : fallbackColor;
    if (this.#specColorPending[idx] || typeof device.createRenderPipelineAsync !== 'function') {
      return fallback;
    }
    const pipelineLayout = this.#pipelineLayout;
    const module = this.#module;
    if (!pipelineLayout || !module) return fallback;
    this.#specColorPending[idx] = true;
    const token = this.#initToken;
    const hasWaterBit = hasWater ? 1 : 0;
    const vertConstants = {
      ANGULAR_SEGS: SKIRT_ANGULAR_SEGS,
      RADIAL_RINGS: SKIRT_RADIAL_RINGS,
      SKIRT_USE_SPEC: 1,
      SKIRT_HAS_WATER: hasWaterBit,
    };
    const fragConstants = {
      SKIRT_USE_SPEC: 1,
      SKIRT_HAS_AIR: hasAir ? 1 : 0,
      SKIRT_HAS_WATER: hasWaterBit,
    };
    const fragEqualConstants = {
      ...fragConstants,
      SKIRT_ALLOW_DISCARD: 0,
    };
    const vertex: GPUVertexState = { module, entryPoint: 'vs', constants: vertConstants };
    const fragment: GPUFragmentState = {
      module,
      entryPoint: 'fs',
      constants: fragConstants,
      targets: [{ format: SCENE_COLOR_FORMAT }],
    };
    const fragmentEqual: GPUFragmentState = {
      module,
      entryPoint: 'fs',
      constants: fragEqualConstants,
      targets: [{ format: SCENE_COLOR_FORMAT }],
    };
    const primitive: GPUPrimitiveState = {
      topology: 'triangle-list',
      frontFace: 'ccw',
      cullMode: 'none',
    };
    try {
      const p = Promise.all([
        device.createRenderPipelineAsync({
          label: `horizon-skirt pipeline.spec(${idx})`,
          layout: pipelineLayout,
          vertex,
          fragment,
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        }),
        device.createRenderPipelineAsync({
          label: `horizon-skirt pipeline.equal.spec(${idx})`,
          layout: pipelineLayout,
          vertex,
          fragment: fragmentEqual,
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'equal',
          },
        }),
      ]).then(
        ([pipeColor, pipeEqual]) => {
          if (this.#initToken !== token) return;
          this.#specColorPending[idx] = false;
          if (this.#specColorPromises[idx] === p) this.#specColorPromises[idx] = null;
          if (this.#destroyed) return;
          this.#specColor[idx] = pipeColor;
          this.#specEqual[idx] = pipeEqual;
        },
        () => {
          if (this.#initToken !== token) return;
          this.#specColorPending[idx] = false;
          if (this.#specColorPromises[idx] === p) this.#specColorPromises[idx] = null;
        },
      );
      this.#specColorPromises[idx] = p;
    } catch {
      this.#specColorPending[idx] = false;
      this.#specColorPromises[idx] = null;
    }
    return fallback;
  }

  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    const prepassPipeline = this.#prepassPipeline;
    if (!prepassPipeline || !ctx || !pass) return;
    const seq = (ctx as HifiFrameContext).frameSeq;
    const reused =
      this.#preparedReady &&
      ((seq !== undefined && this.#preparedFrameSeq === seq) ||
        (seq === undefined && this.#preparedFrameSeq === -2));
    if (!reused) {
      if (!this.#prepareFrame(ctx)) {
        this.#preparedReady = false;
        this.#preparedFrameSeq = -1;
        return;
      }
      this.#preparedReady = true;
      this.#preparedFrameSeq = seq !== undefined ? seq : -2;
    } else if (this.#device && this.#uniformBuffer && ctx.ring) {
      // TerrainPass.prepass() runs in Phase (b) between preparePrepass() and Phase (d): refresh
      // uniform occlusion bounds only if terrain coverage changed (0 extra writes in steady state).
      const prevActive = this.#terrainOcclusion.active;
      const prevInner = this.#terrainOcclusion.innerMinM;
      const prevFloor = this.#terrainOcclusion.nearFloorH;
      const prevRelease = this.#terrainOcclusion.nearReleaseM;
      const prevHifi = this.#packOptions.hasHifiSky === true;
      const hifiCtx = ctx as HifiFrameContext;
      const nextHifi = hasHifiSkyPass(hifiCtx.passes, hifiCtx.targets);
      sampleTerrainOcclusionInto(ctx, ctx.ring, this.#terrainOcclusion);
      if (
        nextHifi !== prevHifi ||
        this.#terrainOcclusion.active !== prevActive ||
        this.#terrainOcclusion.innerMinM !== prevInner ||
        this.#terrainOcclusion.nearFloorH !== prevFloor ||
        this.#terrainOcclusion.nearReleaseM !== prevRelease
      ) {
        this.#packOptions.biasBaseM = this.#options?.biasBaseM;
        this.#packOptions.biasSlope = this.#options?.biasSlope;
        this.#packOptions.terrain = this.#terrainOcclusion.active ? this.#terrainOcclusion : null;
        this.#packOptions.hasHifiSky = nextHifi;
        packSkirtUniforms(
          ctx.ring,
          ctx.view,
          this.#overviewWidth,
          this.#overviewHeight,
          this.#overviewMaxMip,
          this.#uniformData,
          this.#packOptions,
        );
        this.#flushUniforms(this.#device, this.#uniformBuffer);
      }
    }
    if (!this.#bindGroup || !this.#device) return;
    const hasBands = (this.#uniformData[20] ?? 0) > 0;
    const activePrepass = this.#prepassPipelineFor(
      this.#device,
      prepassPipeline,
      this.#hasWater,
      hasBands,
    );
    pass.setPipeline(activePrepass);
    pass.setBindGroup(0, this.#bindGroup);
    this.#drawSkirt(pass);
  }

  encode(ctx: FrameContext): void {
    const pipeline = this.#pipeline;
    if (!pipeline || !ctx) return;
    const hifiCtx = ctx as HifiFrameContext;
    const useEqual = !!hifiCtx.prepassRan && this.#pipelineEqual !== null;
    // Coalesce into TerrainPass's open read-only-depth TBDR pass when prepass populated depth (#1090).
    const shared = hifiCtx.sharedColorPass;
    const canCoalesce = Boolean(useEqual && shared?.hasDepth && shared.encoder);
    if (
      !canCoalesce &&
      (!ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function' ||
        !ctx.colorView ||
        !ctx.depthView)
    ) {
      return;
    }

    const seq = hifiCtx.frameSeq;
    const reusedPrepass =
      this.#preparedReady &&
      ((seq !== undefined && this.#preparedFrameSeq === seq) ||
        (seq === undefined && this.#preparedFrameSeq === -2));
    this.#preparedFrameSeq = -1;
    this.#preparedReady = false;

    if (!reusedPrepass && !this.#prepareFrame(ctx)) {
      this.#terrainOcclusion.active = false;
      this.#terrainOcclusion.innerMinM = 0;
      this.#terrainOcclusion.nearFloorH = 0;
      this.#terrainOcclusion.nearReleaseM = 0;
      return;
    }
    if (!this.#bindGroup || !this.#device) return;

    const hasAir = (this.#uniformData[15] ?? 0) > 0.5;
    const activePipeline = this.#colorPipelineFor(
      this.#device,
      pipeline,
      this.#pipelineEqual,
      hasAir,
      this.#hasWater,
      useEqual,
    );

    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(activePipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      this.#drawSkirt(shared.encoder);
      return;
    }

    const desc = useEqual ? this.#passDescEqual : this.#passDesc;
    try {
      this.#colorAttachment.view = ctx.colorView;
      if (useEqual) {
        this.#depthReadOnly.view = ctx.depthView;
      } else {
        this.#depthAttachment.view = ctx.depthView;
      }
      const pass = ctx.encoder.beginRenderPass(desc);
      try {
        applySharedColorViewport(
          pass,
          hifiCtx.targets?.internalWidth,
          hifiCtx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        pass.setPipeline(activePipeline);
        pass.setBindGroup(0, this.#bindGroup);
        this.#drawSkirt(pass);
      } finally {
        pass.end();
      }
    } finally {
      const none = undefined as unknown as GPUTextureView;
      this.#colorAttachment.view = none;
      this.#depthAttachment.view = none;
      this.#depthReadOnly.view = none;
    }
  }

  #flushUniforms(device: GPUDevice, uniformBuffer: GPUBuffer): void {
    let unchanged = this.#hasUploadedUniform;
    if (unchanged) {
      for (let i = 0; i < this.#uniformU32.length; i++) {
        if (this.#uniformU32[i] !== this.#lastUploadedUniformU32[i]) {
          unchanged = false;
          break;
        }
      }
    }
    if (unchanged) {
      this.#lastUploadedBytes = 0;
      return;
    }
    this.#lastUploadedUniformU32.set(this.#uniformU32);
    this.#hasUploadedUniform = true;
    this.#lastUploadedBytes = SKIRT_UNIFORM_BYTES;
    device.queue.writeBuffer(uniformBuffer, 0, this.#uniformData);
  }

  destroy(): void {
    this.#destroyed = true;
    this.#initToken++;
    this.#hasUploadedUniform = false;
    this.#lastUploadedBytes = 0;
    this.#hasCompleteOverview = false;
    this.#hasWater = true;
    this.#preparedFrameSeq = -1;
    this.#preparedReady = false;
    this.#terrainOcclusion.active = false;
    this.#terrainOcclusion.innerMinM = 0;
    this.#terrainOcclusion.nearFloorH = 0;
    this.#terrainOcclusion.nearReleaseM = 0;
    this.#uploadedRows = 0;
    this.#ringKey = null;
    this.#overviewWidth = 0;
    this.#overviewHeight = 0;
    this.#overviewMaxMip = 0;
    this.#sourceOverviewWidth = 0;
    this.#specColor.fill(null);
    this.#specEqual.fill(null);
    this.#specColorPending.fill(false);
    this.#specColorPromises.fill(null);
    this.#specPrepass.fill(null);
    this.#specPrepassPending.fill(false);
    this.#specPrepassPromises.fill(null);
    this.#usingF16 = false;
    const uniformBuffer = this.#uniformBuffer;
    const indexBuffer = this.#indexBuffer;
    const albedoTex = this.#albedoTex;
    const heightsTex = this.#heightsTex;
    this.#uniformBuffer = null;
    this.#indexBuffer = null;
    this.#albedoTex = null;
    this.#heightsTex = null;
    this.#albedoView = null;
    this.#heightsView = null;
    const none = undefined as unknown as GPUTextureView;
    this.#colorAttachment.view = none;
    this.#depthAttachment.view = none;
    this.#depthReadOnly.view = none;
    this.#albedoShadow = null;
    this.#albedoMips = [];
    this.#rowReady = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipelineLayout = null;
    this.#module = null;
    this.#pipeline = null;
    this.#pipelineEqual = null;
    this.#prepassPipeline = null;
    this.#layout = null;
    this.#sampler = null;
    this.#device = null;
    safeDestroy(uniformBuffer);
    safeDestroy(indexBuffer);
    safeDestroy(albedoTex);
    safeDestroy(heightsTex);
  }
}

export function createOverviewSkirtPass(options?: OverviewSkirtOptions): OverviewSkirtPass {
  return new OverviewSkirtPass(options);
}

export default function create(): RenderPass {
  return new OverviewSkirtPass();
}
